import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import type { JsonValue } from 'orca/host'
import './protocol'
import {
  DEFAULT_SETTINGS,
  type LiveAgentTarget,
  type PluginSettings,
  type SessionRecord,
  type ViewerFocusPayload,
  type WorkspaceSnapshotView,
  type WorkspaceStore
} from './types'
import { ensureLocalGitExclude, isGitRepo, isLocalSupportedPath } from './core/git-cli'
import { getUiText, resolveUiLang, type UiLang } from './core/i18n'
import {
  computeFileDiff,
  computeRangeDiffSummary,
  getDefaultCacheRoot,
  getDirectorySizeBytes,
  getSessionCacheDir,
  hashWorkspaceKey,
  removeWorkspaceCacheDir
} from './core/snapshot-engine'
import { TurnStateMachine } from './core/turn-state-machine'
import {
  buildReviewPrompt,
  createAnnotationRecord,
  markOutdatedAnnotationsForTurn,
  resolveRangeSnapshots,
  updateAnnotationRecord
} from './core/review-service'
import {
  archiveActiveSession,
  buildSessionSummaryView,
  clearArchivedSessionDiff,
  createFreshSession,
  deleteArchivedSession,
  getSessionDiskBytes
} from './core/archive-service'

const WS_INDEX_KEY = 'turnDiff.workspaceIndex'
const UI_LANG_KEY = 'turnDiff.uiLang'
const wsStorageKey = (workspaceId: string) => `turnDiff.ws.${hashWorkspaceKey(workspaceId)}`
const VIEWER_REL_DIR = '.orca-turn-diff'
const VIEWER_REL_PATH = '.orca-turn-diff/Turn-Diff.turn-diff'

type WorkspaceMeta = {
  id: string
  name: string
  path: string
  kind: 'worktree' | 'folder'
  branch: string | null
  hostId: string | null
}

let activeMachine: TurnStateMachine | null = null

export function deactivate(): void {
  activeMachine?.dispose()
  activeMachine = null
}

function getCacheRoot(): string {
  return process.env.ORCA_TURN_DIFF_CACHE_DIR || getDefaultCacheRoot()
}

function coerceSettings(raw: Record<string, JsonValue>): PluginSettings {
  return {
    captureMode: raw.captureMode === 'manual' ? 'manual' : 'auto',
    treatBlockedAsTurnEnd: Boolean(raw.treatBlockedAsTurnEnd),
    debounceMs:
      typeof raw.debounceMs === 'number' && Number.isFinite(raw.debounceMs)
        ? Math.max(0, Math.min(15000, Math.round(raw.debounceMs)))
        : DEFAULT_SETTINGS.debounceMs,
    defaultDiffViewMode: raw.defaultDiffViewMode === 'unified' ? 'unified' : 'split',
    autoMarkViewedOnSwitch:
      typeof raw.autoMarkViewedOnSwitch === 'boolean'
        ? raw.autoMarkViewedOnSwitch
        : DEFAULT_SETTINGS.autoMarkViewedOnSwitch,
    sendMode: raw.sendMode === 'send-immediately' ? 'send-immediately' : 'paste-only',
    clearDiffOnArchiveDefault:
      typeof raw.clearDiffOnArchiveDefault === 'boolean'
        ? raw.clearDiffOnArchiveDefault
        : DEFAULT_SETTINGS.clearDiffOnArchiveDefault,
    cleanupOnWorkspaceRemove:
      typeof raw.cleanupOnWorkspaceRemove === 'boolean'
        ? raw.cleanupOnWorkspaceRemove
        : DEFAULT_SETTINGS.cleanupOnWorkspaceRemove,
    ignorePatterns: typeof raw.ignorePatterns === 'string' ? raw.ignorePatterns : '',
    promptTemplate:
      typeof raw.promptTemplate === 'string' && raw.promptTemplate.trim().length > 0
        ? raw.promptTemplate
        : DEFAULT_SETTINGS.promptTemplate
  }
}

function formatBytesShort(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export default function activate(orca: OrcaWorkerApi): void {
  const cacheRoot = getCacheRoot()
  const storeCache = new Map<string, WorkspaceStore>()
  const workspaceMetaCache = new Map<string, WorkspaceMeta>()
  const viewerFocusByWorkspace = new Map<string, ViewerFocusPayload>()
  let focusSeq = 0
  let focusedWorkspaceId: string | null = null
  let currentUiLang: UiLang = 'en'

  async function syncUiLang(locale?: string): Promise<void> {
    if (locale) {
      const next = resolveUiLang(locale)
      if (next !== currentUiLang) {
        currentUiLang = next
        await orca.storage.set(UI_LANG_KEY, next)
        await updateStatusBar(focusedWorkspaceId)
      }
      return
    }
    try {
      const stored = await orca.storage.get(UI_LANG_KEY)
      if (stored === 'zh' || stored === 'en') {
        currentUiLang = stored
      }
    } catch {
      // ignore
    }
  }

  async function readSettings(): Promise<PluginSettings> {
    try {
      const all = await orca.settings.get()
      return coerceSettings(all)
    } catch {
      return { ...DEFAULT_SETTINGS }
    }
  }

  async function readWorkspaceIndex(): Promise<string[]> {
    const raw = await orca.storage.get(WS_INDEX_KEY)
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : []
  }

  async function addToWorkspaceIndex(workspaceId: string): Promise<void> {
    const ids = await readWorkspaceIndex()
    if (!ids.includes(workspaceId)) {
      ids.push(workspaceId)
      await orca.storage.set(WS_INDEX_KEY, ids)
    }
  }

  async function removeFromWorkspaceIndex(workspaceId: string): Promise<void> {
    const ids = await readWorkspaceIndex()
    const next = ids.filter((id) => id !== workspaceId)
    await orca.storage.set(WS_INDEX_KEY, next)
  }

  async function loadStore(workspaceId: string): Promise<WorkspaceStore | null> {
    const cached = storeCache.get(workspaceId)
    if (cached) return cached
    const raw = await orca.storage.get(wsStorageKey(workspaceId))
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const store = raw as unknown as WorkspaceStore
      storeCache.set(workspaceId, store)
      return store
    }
    return null
  }

  async function saveStore(store: WorkspaceStore): Promise<void> {
    storeCache.set(store.workspaceId, store)
    await orca.storage.set(wsStorageKey(store.workspaceId), store as unknown as JsonValue)
    await addToWorkspaceIndex(store.workspaceId)
  }

  async function getOrCreateStore(
    workspaceId: string,
    workspacePath: string,
    workspaceName: string,
    branch: string | null
  ): Promise<WorkspaceStore> {
    const existing = await loadStore(workspaceId)
    if (existing) {
      existing.workspacePath = workspacePath
      existing.workspaceName = workspaceName
      existing.branch = branch
      return existing
    }
    const freshSession = createFreshSession(workspaceId, 1)
    const store: WorkspaceStore = {
      workspaceId,
      workspacePath,
      workspaceName,
      branch,
      activeSessionId: freshSession.id,
      sessions: [freshSession]
    }
    await saveStore(store)
    return store
  }

  async function refreshWorkspaceList(): Promise<WorkspaceMeta[]> {
    try {
      const { workspaces } = await orca.host.call('workspace.list', { includeStatus: false })
      const metas: WorkspaceMeta[] = workspaces.map((w) => ({
        id: w.id,
        name: w.name,
        path: w.path,
        kind: w.kind,
        branch: w.branch,
        hostId: w.hostId
      }))
      workspaceMetaCache.clear()
      for (const m of metas) {
        workspaceMetaCache.set(m.id, m)
      }
      return metas
    } catch {
      return Array.from(workspaceMetaCache.values())
    }
  }

  async function resolveWorkspaceMeta(
    candidateId?: string | null,
    fallbackListId?: string | null
  ): Promise<WorkspaceMeta | null> {
    const lookupIds = [fallbackListId, candidateId].filter(
      (id): id is string => typeof id === 'string' && id.length > 0
    )

    for (const id of lookupIds) {
      const cached = workspaceMetaCache.get(id)
      if (cached) return cached
    }

    const metas = await refreshWorkspaceList()
    for (const id of lookupIds) {
      const hit = metas.find((m) => m.id === id)
      if (hit) return hit
    }

    // Fallback to focused workspace context
    try {
      const ctx = await orca.host.call('workspace.readContext', {})
      if (ctx) {
        if (ctx.workspaceId) {
          const hit = metas.find((m) => m.id === ctx.workspaceId)
          if (hit) return hit
        }
        const byNameBranch = metas.find(
          (m) => m.name === ctx.displayName && (m.branch ?? '') === (ctx.branch ?? '')
        )
        if (byNameBranch) return byNameBranch
      }
    } catch {
      // ignore
    }

    return null
  }

  async function listLiveAgents(workspaceId: string): Promise<LiveAgentTarget[]> {
    const targets: LiveAgentTarget[] = []
    const seen = new Set<string>()

    try {
      const { agents } = await orca.host.call('agents.list', { workspaceId })
      for (const a of agents) {
        if (!a.terminalId) continue
        seen.add(a.terminalId)
        targets.push({
          terminalId: a.terminalId,
          title: a.title || a.agent || a.terminalId,
          agent: a.agent,
          state: a.state,
          sessionId: a.sessionId ?? null
        })
      }
    } catch {
      // Fallback for older host or unfocused workspace
      try {
        const { agents } = await orca.host.call('agents.list')
        for (const a of agents) {
          if (!a.terminalId) continue
          seen.add(a.terminalId)
          targets.push({
            terminalId: a.terminalId,
            title: a.title || a.agent || a.terminalId,
            agent: a.agent,
            state: a.state,
            sessionId: a.sessionId ?? null
          })
        }
      } catch {
        // ignore
      }
    }

    try {
      const { terminals } = await orca.host.call('terminal.list', { workspaceId })
      for (const term of terminals) {
        if (seen.has(term.id)) continue
        seen.add(term.id)
        targets.push({
          terminalId: term.id,
          title: term.title || term.id,
          agent: null,
          state: 'unknown',
          sessionId: null
        })
      }
    } catch {
      // ignore
    }

    return targets
  }

  async function updateStatusBar(workspaceId: string | null): Promise<void> {
    if (!orca.host.has('statusBar.update')) return
    try {
      if (!workspaceId) {
        await orca.host.call('statusBar.update', {
          id: 'summary',
          text: 'Turn Diff',
          tone: 'neutral',
          tooltip: 'Turn Diff Review — No active Git workspace'
        })
        return
      }
      const store = await loadStore(workspaceId)
      const active = store?.sessions.find((s) => s.id === store.activeSessionId)
      if (!active || active.turns.length === 0) {
        await orca.host.call('statusBar.update', {
          id: 'summary',
          text: 'Turn Diff',
          tone: 'neutral',
          tooltip: 'Turn Diff Review — Ready (0 turns recorded)'
        })
        return
      }

      const lastTurn = active.turns[active.turns.length - 1]
      const draftCount = active.annotations.filter((a) => a.status === 'draft').length
      const outdatedCount = active.annotations.filter((a) => a.outdated !== null).length
      const t = getUiText(currentUiLang)
      const parts = [`Turn #${lastTurn.index} (+${lastTurn.totalAdditions}/-${lastTurn.totalDeletions})`]
      if (draftCount > 0) parts.push(t.statusDrafts(draftCount))
      if (outdatedCount > 0) parts.push(t.statusOutdated(outdatedCount))

      await orca.host.call('statusBar.update', {
        id: 'summary',
        text: parts.join(' · '),
        tone: draftCount > 0 ? 'accent' : outdatedCount > 0 ? 'warning' : 'neutral',
        tooltip: `Turn Diff Review (${store?.workspaceName ?? workspaceId})`
      })
    } catch {
      // ignore status bar update failure in headless contexts
    }
  }

  function notifyPanels(workspaceId: string | null, reason: string): void {
    try {
      orca.panels.post('state.changed', { workspaceId, reason })
    } catch {
      // ignore
    }
  }

  async function ensureStaticViewerFile(repoPath: string, workspaceId: string): Promise<void> {
    await ensureLocalGitExclude(repoPath, `${VIEWER_REL_DIR}/`)
    const dirAbs = path.join(repoPath, VIEWER_REL_DIR)
    const fileAbs = path.join(repoPath, ...VIEWER_REL_PATH.split('/'))
    const staticBody = JSON.stringify({ workspaceId }, null, 2) + '\n'
    try {
      const existing = await fs.readFile(fileAbs, 'utf8')
      if (existing === staticBody) return
    } catch {
      // file does not exist yet
    }
    await fs.mkdir(dirAbs, { recursive: true })
    await fs.writeFile(fileAbs, staticBody, 'utf8')
  }

  async function openDiffViewerTab(
    repoPath: string,
    payload: ViewerFocusPayload
  ): Promise<{ opened: boolean; tabPath: string }> {
    const stamped: ViewerFocusPayload = {
      ...payload,
      seq: ++focusSeq
    }
    viewerFocusByWorkspace.set(payload.workspaceId, stamped)

    await ensureStaticViewerFile(repoPath, payload.workspaceId)

    try {
      orca.panels.post('viewer.focus', stamped)
    } catch {
      // ignore if editor is not open yet
    }

    if (orca.host.has('editor.open')) {
      await orca.host.call('editor.open', {
        workspaceId: payload.workspaceId,
        path: VIEWER_REL_PATH
      })
    }

    return { opened: true, tabPath: VIEWER_REL_PATH }
  }

  const stateMachine = new TurnStateMachine(cacheRoot, {
    getSettings: readSettings,
    getOrCreateWorkspaceStore: getOrCreateStore,
    saveWorkspaceStore: saveStore,
    onTurnRecorded: async (workspaceId, session, turn) => {
      const store = await loadStore(workspaceId)
      if (store) {
        const fromSnap = session.snapshots[turn.fromSnapshotId]
        const toSnap = session.snapshots[turn.toSnapshotId]
        if (fromSnap && toSnap) {
          const cacheDir = getSessionCacheDir(cacheRoot, workspaceId, session.id)
          const range = await computeRangeDiffSummary(
            store.workspacePath,
            cacheDir,
            fromSnap,
            toSnap
          )
          const marked = markOutdatedAnnotationsForTurn(session, turn, range.diffs)
          if (marked > 0) {
            await saveStore(store)
          }
        }
      }
      await updateStatusBar(workspaceId)
      notifyPanels(workspaceId, `turn:${turn.id}`)
    }
  })
  activeMachine = stateMachine

  async function buildWorkspaceSnapshotView(requestedWorkspaceId?: string): Promise<WorkspaceSnapshotView> {
    const settings = await readSettings()
    const totalCacheBytes = await getDirectorySizeBytes(cacheRoot)
    const meta = await resolveWorkspaceMeta(requestedWorkspaceId ?? focusedWorkspaceId)

    if (!meta) {
      return {
        supported: false,
        unsupportedReason: getUiText(currentUiLang).workerNoWorkspace,
        workspaceId: null,
        workspaceName: null,
        workspacePath: null,
        branch: null,
        activeSession: null,
        archivedSessions: [],
        activeCacheBytes: 0,
        totalCacheBytes,
        liveAgents: [],
        settings,
        viewerFocus: null
      }
    }

    const support = isLocalSupportedPath(meta.path, meta.hostId)
    if (!support.supported) {
      return {
        supported: false,
        unsupportedReason: support.reason,
        workspaceId: meta.id,
        workspaceName: meta.name,
        workspacePath: meta.path,
        branch: meta.branch,
        activeSession: null,
        archivedSessions: [],
        activeCacheBytes: 0,
        totalCacheBytes,
        liveAgents: [],
        settings,
        viewerFocus: null
      }
    }

    const gitOk = await isGitRepo(meta.path)
    if (!gitOk) {
      return {
        supported: false,
        unsupportedReason: getUiText(currentUiLang).workerNoGit,
        workspaceId: meta.id,
        workspaceName: meta.name,
        workspacePath: meta.path,
        branch: meta.branch,
        activeSession: null,
        archivedSessions: [],
        activeCacheBytes: 0,
        totalCacheBytes,
        liveAgents: [],
        settings,
        viewerFocus: null
      }
    }

    const store = await stateMachine.ensureBaseline(meta.id, meta.path, meta.name, meta.branch)
    const activeSession = store.sessions.find((s) => s.id === store.activeSessionId) ?? null
    const archivedRecords = store.sessions.filter((s) => s.status === 'archived')

    const activeCacheBytes = activeSession
      ? await getSessionDiskBytes(cacheRoot, meta.id, activeSession.id)
      : 0

    const archivedSessions = await Promise.all(
      archivedRecords.map(async (s) =>
        buildSessionSummaryView(s, await getSessionDiskBytes(cacheRoot, meta.id, s.id))
      )
    )

    const liveAgents = await listLiveAgents(meta.id)

    return {
      supported: true,
      unsupportedReason: null,
      workspaceId: meta.id,
      workspaceName: meta.name,
      workspacePath: meta.path,
      branch: meta.branch,
      activeSession,
      archivedSessions,
      activeCacheBytes,
      totalCacheBytes,
      liveAgents,
      settings,
      viewerFocus: viewerFocusByWorkspace.get(meta.id) ?? null
    }
  }

  function findSessionOrThrow(store: WorkspaceStore | null, sessionId: string): SessionRecord {
    if (!store) {
      const err = new Error('Workspace store not found') as Error & { code?: string }
      err.code = 'invalid_params'
      throw err
    }
    const session = store.sessions.find((s) => s.id === sessionId)
    if (!session) {
      const err = new Error(`Session ${sessionId} not found`) as Error & { code?: string }
      err.code = 'invalid_params'
      throw err
    }
    return session
  }

  // --- Events & Hooks ---

  orca.events.on('workspace.changed', async ({ context }) => {
    const prevFocused = focusedWorkspaceId
    if (!context) {
      focusedWorkspaceId = null
      await updateStatusBar(null)
      if (prevFocused !== null) {
        notifyPanels(null, 'workspace.changed')
      }
      return
    }
    const meta = await resolveWorkspaceMeta(context.workspaceId)
    focusedWorkspaceId = meta?.id ?? context.workspaceId ?? null
    if (meta) {
      const support = isLocalSupportedPath(meta.path, meta.hostId)
      if (support.supported && (await isGitRepo(meta.path))) {
        await stateMachine.ensureBaseline(meta.id, meta.path, meta.name, meta.branch)
      }
    }
    await updateStatusBar(focusedWorkspaceId)
    if (focusedWorkspaceId !== prevFocused) {
      notifyPanels(focusedWorkspaceId, 'workspace.changed')
    }
  })

  orca.events.on('workspace.created', async (payload) => {
    const id = payload.workspaceListId ?? payload.workspaceId
    workspaceMetaCache.set(id, {
      id,
      name: payload.branch || id,
      path: payload.path,
      kind: payload.kind,
      branch: payload.branch,
      hostId: 'local'
    })
    const support = isLocalSupportedPath(payload.path, 'local')
    if (support.supported && (await isGitRepo(payload.path))) {
      await stateMachine.ensureBaseline(id, payload.path, payload.branch || id, payload.branch)
    }
  })

  orca.events.on('workspace.removed', async (payload) => {
    const settings = await readSettings()
    if (!settings.cleanupOnWorkspaceRemove) return
    const candidateIds = [payload.workspaceListId, payload.workspaceId].filter(
      (id): id is string => typeof id === 'string' && id.length > 0
    )
    for (const id of candidateIds) {
      storeCache.delete(id)
      workspaceMetaCache.delete(id)
      await removeWorkspaceCacheDir(cacheRoot, id)
      await orca.storage.delete(wsStorageKey(id))
      await removeFromWorkspaceIndex(id)
    }
    if (focusedWorkspaceId && candidateIds.includes(focusedWorkspaceId)) {
      focusedWorkspaceId = null
      await updateStatusBar(null)
    }
    notifyPanels(null, 'workspace.removed')
  })

  orca.events.on('agent.status.changed', async (payload) => {
    const meta = await resolveWorkspaceMeta(payload.workspaceId, payload.workspaceListId)
    if (!meta) return
    const support = isLocalSupportedPath(meta.path, meta.hostId)
    if (!support.supported || !(await isGitRepo(meta.path))) return

    let agentKind: string | null = null
    if (payload.terminalId) {
      const agents = await listLiveAgents(meta.id)
      const matched = agents.find((a) => a.terminalId === payload.terminalId)
      agentKind = matched?.agent ?? payload.title ?? null
    } else {
      agentKind = payload.title ?? null
    }

    await stateMachine.handleAgentStatus(
      {
        workspaceId: meta.id,
        terminalId: payload.terminalId ?? null,
        paneKey: payload.paneKey,
        agent: agentKind,
        state: payload.state,
        sessionId: payload.sessionId ?? null,
        receivedAt: payload.receivedAt
      },
      { path: meta.path, name: meta.name, branch: meta.branch }
    )
  })

  orca.hooks.on('agent.tool.after', (event) => {
    if (!event.workspaceId) return
    stateMachine.recordToolAfter(event.workspaceId, event.tool, event.input)
  })

  // --- Commands ---

  orca.commands.register('toggleSidebar', async () => {
    if (orca.host.has('commands.run')) {
      await orca.host.call('commands.run', { action: 'sidebar.right.toggle' })
    }
    return 'Toggled sidebar'
  })

  orca.commands.register('openDiffTab', async () => {
    const meta = await resolveWorkspaceMeta(focusedWorkspaceId)
    if (!meta) return 'No active workspace.'
    const support = isLocalSupportedPath(meta.path, meta.hostId)
    if (!support.supported || !(await isGitRepo(meta.path))) {
      return support.reason ?? 'Active workspace is not a local Git repository.'
    }
    const settings = await readSettings()
    const store = await stateMachine.ensureBaseline(meta.id, meta.path, meta.name, meta.branch)
    const active = store.sessions.find((s) => s.id === store.activeSessionId)
    if (!active) return 'No active session.'
    const latestTurn = active.turns[active.turns.length - 1]
    await openDiffViewerTab(meta.path, {
      workspaceId: meta.id,
      sessionId: active.id,
      mode: 'turn',
      turnId: latestTurn?.id ?? null,
      fromTurnId: active.turns[0]?.id ?? null,
      toTurnId: latestTurn?.id ?? null,
      filePath: latestTurn?.files[0]?.path ?? null,
      viewMode: settings.defaultDiffViewMode
    })
    return 'Opened Turn Diff Viewer tab.'
  })

  orca.commands.register('checkpoint', async () => {
    const meta = await resolveWorkspaceMeta(focusedWorkspaceId)
    if (!meta) return 'No active workspace.'
    const res = await stateMachine.captureCheckpoint(meta.id, meta.path, meta.name, meta.branch)
    if (res.captured) {
      return `Captured checkpoint turn (${res.turnId}).`
    }
    return res.reason ?? 'No changes to capture.'
  })

  orca.commands.register('archive', async () => {
    const meta = await resolveWorkspaceMeta(focusedWorkspaceId)
    if (!meta) return 'No active workspace.'
    const store = await loadStore(meta.id)
    if (!store) return 'No active session to archive.'
    const settings = await readSettings()
    const result = await archiveActiveSession({
      store,
      cacheRoot,
      mode: settings.clearDiffOnArchiveDefault ? 'archive-clear-diff' : 'archive-keep-diff',
      ignorePatterns: settings.ignorePatterns
    })
    await saveStore(store)
    await updateStatusBar(meta.id)
    notifyPanels(meta.id, 'session.archived')
    return `Archived session and freed ${formatBytesShort(result.freedBytes)}.`
  })

  orca.commands.register('clearArchivedDiffs', async () => {
    const ids = await readWorkspaceIndex()
    let clearedSessions = 0
    let freedBytes = 0
    for (const id of ids) {
      const store = await loadStore(id)
      if (!store) continue
      let changed = false
      for (const s of store.sessions) {
        if (s.status === 'archived' && !s.diffCleared) {
          freedBytes += await clearArchivedSessionDiff(store, s.id, cacheRoot)
          clearedSessions++
          changed = true
        }
      }
      if (changed) {
        await saveStore(store)
      }
    }
    notifyPanels(focusedWorkspaceId, 'cache.cleared')
    return `Cleared ${clearedSessions} archived session(s), freed ${formatBytesShort(freedBytes)}.`
  })

  // --- Panel RPC Handlers ---

  orca.panels.handle('workspace.getState', async (input) => {
    if (input?.locale) {
      await syncUiLang(input.locale)
    }
    return buildWorkspaceSnapshotView(input?.workspaceId)
  })

  orca.panels.handle('session.getDetail', async (input) => {
    const store = await loadStore(input.workspaceId)
    const session = findSessionOrThrow(store, input.sessionId)
    const cacheBytes = await getSessionDiskBytes(cacheRoot, input.workspaceId, session.id)
    return { session, cacheBytes }
  })

  orca.panels.handle('turn.captureCheckpoint', async (input) => {
    const meta = await resolveWorkspaceMeta(input.workspaceId)
    if (!meta) {
      return { captured: false, turnId: null, reason: 'Workspace not found.' }
    }
    return stateMachine.captureCheckpoint(meta.id, meta.path, meta.name, meta.branch, input.title)
  })

  orca.panels.handle('turn.rename', async (input) => {
    const store = await loadStore(input.workspaceId)
    const session = findSessionOrThrow(store, input.sessionId)
    const turn = session.turns.find((t) => t.id === input.turnId)
    if (!turn) {
      const err = new Error('Turn not found') as Error & { code?: string }
      err.code = 'invalid_params'
      throw err
    }
    const trimmed = input.title.trim()
    if (trimmed.length > 0) {
      turn.title = trimmed
      turn.titleAutoExtracted = false
      session.updatedAt = Date.now()
      await saveStore(store!)
      notifyPanels(input.workspaceId, 'turn.renamed')
    }
    return { ok: true as const }
  })

  orca.panels.handle('diff.listFiles', async (input) => {
    const store = await loadStore(input.workspaceId)
    const session = findSessionOrThrow(store, input.sessionId)

    if (session.diffCleared) {
      // Fall back to saved file summaries from turn records so archived summaries remain inspectable.
      if (input.mode === 'turn') {
        const turn = input.turnId
          ? session.turns.find((t) => t.id === input.turnId)
          : session.turns[session.turns.length - 1]
        return {
          fromSnapshotId: null,
          toSnapshotId: null,
          diffCleared: true,
          files: turn ? turn.files : [],
          totalAdditions: turn?.totalAdditions ?? 0,
          totalDeletions: turn?.totalDeletions ?? 0
        }
      }
      const merged = new Map<string, (typeof session.turns)[number]['files'][number]>()
      for (const turn of session.turns) {
        for (const f of turn.files) {
          merged.set(f.path, f)
        }
      }
      const files = Array.from(merged.values())
      return {
        fromSnapshotId: null,
        toSnapshotId: null,
        diffCleared: true,
        files,
        totalAdditions: files.reduce((s, f) => s + f.additions, 0),
        totalDeletions: files.reduce((s, f) => s + f.deletions, 0)
      }
    }

    const { fromSnapshotId, toSnapshotId } = resolveRangeSnapshots(session, input.mode, input)
    if (!fromSnapshotId || !toSnapshotId || fromSnapshotId === toSnapshotId) {
      return {
        fromSnapshotId,
        toSnapshotId,
        diffCleared: false,
        files: [],
        totalAdditions: 0,
        totalDeletions: 0
      }
    }

    if (input.mode === 'turn') {
      const turn = input.turnId
        ? session.turns.find((t) => t.id === input.turnId)
        : session.turns[session.turns.length - 1]
      if (turn) {
        return {
          fromSnapshotId: turn.fromSnapshotId,
          toSnapshotId: turn.toSnapshotId,
          diffCleared: false,
          files: turn.files,
          totalAdditions: turn.totalAdditions,
          totalDeletions: turn.totalDeletions
        }
      }
    }

    const snapA = session.snapshots[fromSnapshotId]
    const snapB = session.snapshots[toSnapshotId]
    if (!snapA || !snapB) {
      return {
        fromSnapshotId,
        toSnapshotId,
        diffCleared: false,
        files: [],
        totalAdditions: 0,
        totalDeletions: 0
      }
    }

    const cacheDir = getSessionCacheDir(cacheRoot, input.workspaceId, session.id)
    const summary = await computeRangeDiffSummary(store!.workspacePath, cacheDir, snapA, snapB)
    return {
      fromSnapshotId,
      toSnapshotId,
      diffCleared: false,
      files: summary.files,
      totalAdditions: summary.totalAdditions,
      totalDeletions: summary.totalDeletions
    }
  })

  orca.panels.handle('diff.getFile', async (input) => {
    const store = await loadStore(input.workspaceId)
    const session = findSessionOrThrow(store, input.sessionId)
    if (session.diffCleared) {
      const err = new Error('Diff files have been cleared for this archived session.') as Error & {
        code?: string
      }
      err.code = 'unavailable'
      throw err
    }

    const { fromSnapshotId, toSnapshotId } = resolveRangeSnapshots(session, input.mode, input)
    if (!fromSnapshotId || !toSnapshotId) {
      return {
        path: input.filePath,
        status: 'modified' as const,
        additions: 0,
        deletions: 0,
        binary: false,
        tooLarge: false,
        truncated: false,
        size: 0,
        hunks: []
      }
    }

    const snapA = session.snapshots[fromSnapshotId]
    const snapB = session.snapshots[toSnapshotId]
    if (!snapA || !snapB) {
      return {
        path: input.filePath,
        status: 'modified' as const,
        additions: 0,
        deletions: 0,
        binary: false,
        tooLarge: false,
        truncated: false,
        size: 0,
        hunks: []
      }
    }

    const cacheDir = getSessionCacheDir(cacheRoot, input.workspaceId, session.id)
    const diff = await computeFileDiff(
      store!.workspacePath,
      cacheDir,
      snapA,
      snapB,
      input.filePath
    )

    return (
      diff ?? {
        path: input.filePath,
        status: 'modified' as const,
        additions: 0,
        deletions: 0,
        binary: false,
        tooLarge: false,
        truncated: false,
        size: 0,
        hunks: []
      }
    )
  })

  orca.panels.handle('diff.openInTab', async (input) => {
    const store = await loadStore(input.workspaceId)
    if (!store) {
      const err = new Error('Workspace store not found') as Error & { code?: string }
      err.code = 'invalid_params'
      throw err
    }
    const settings = await readSettings()
    return openDiffViewerTab(store.workspacePath, {
      workspaceId: input.workspaceId,
      sessionId: input.sessionId,
      mode: input.mode,
      turnId: input.turnId ?? null,
      fromTurnId: input.fromTurnId ?? null,
      toTurnId: input.toTurnId ?? null,
      filePath: input.filePath ?? null,
      viewMode: input.viewMode ?? settings.defaultDiffViewMode,
      annotationId: input.annotationId ?? null,
      side: input.side ?? null,
      line: input.line ?? null
    })
  })

  orca.panels.handle('viewer.getFocus', async (input) => {
    return viewerFocusByWorkspace.get(input.workspaceId) ?? null
  })

  orca.panels.handle('viewer.setFocus', async (input) => {
    const seq = ++focusSeq
    viewerFocusByWorkspace.set(input.workspaceId, { ...input, seq })
    return { seq }
  })

  orca.panels.handle('file.openInEditor', async (input) => {
    await orca.host.call('editor.open', {
      workspaceId: input.workspaceId,
      path: input.filePath
    })
    return { opened: true }
  })

  orca.panels.handle('file.toggleViewed', async (input) => {
    const store = await loadStore(input.workspaceId)
    const session = findSessionOrThrow(store, input.sessionId)
    if (input.viewed) {
      session.viewedFiles[input.filePath] = {
        viewedAtTurnId: input.turnId,
        viewedFileHash: input.fileHash,
        viewedAt: Date.now()
      }
    } else {
      delete session.viewedFiles[input.filePath]
    }
    session.updatedAt = Date.now()
    await saveStore(store!)
    notifyPanels(input.workspaceId, 'file.viewed')
    return { viewed: input.viewed }
  })

  orca.panels.handle('annotation.create', async (input) => {
    const store = await loadStore(input.workspaceId)
    const session = findSessionOrThrow(store, input.sessionId)
    const record = createAnnotationRecord({
      sessionId: session.id,
      turnId: input.turnId,
      scope: input.scope,
      tag: input.tag,
      body: input.body,
      suggestedCode: input.suggestedCode,
      anchor: input.anchor
    })
    session.annotations.push(record)
    session.updatedAt = Date.now()
    await saveStore(store!)
    await updateStatusBar(input.workspaceId)
    notifyPanels(input.workspaceId, 'annotation.created')
    return record
  })

  orca.panels.handle('annotation.update', async (input) => {
    const store = await loadStore(input.workspaceId)
    const session = findSessionOrThrow(store, input.sessionId)
    const record = session.annotations.find((a) => a.id === input.annotationId)
    if (!record) {
      const err = new Error('Annotation not found') as Error & { code?: string }
      err.code = 'invalid_params'
      throw err
    }
    updateAnnotationRecord(record, {
      body: input.body,
      tag: input.tag,
      suggestedCode: input.suggestedCode,
      status: input.status
    })
    session.updatedAt = Date.now()
    await saveStore(store!)
    await updateStatusBar(input.workspaceId)
    notifyPanels(input.workspaceId, 'annotation.updated')
    return record
  })

  orca.panels.handle('annotation.delete', async (input) => {
    const store = await loadStore(input.workspaceId)
    const session = findSessionOrThrow(store, input.sessionId)
    session.annotations = session.annotations.filter((a) => a.id !== input.annotationId)
    session.updatedAt = Date.now()
    await saveStore(store!)
    await updateStatusBar(input.workspaceId)
    notifyPanels(input.workspaceId, 'annotation.deleted')
    return { ok: true as const }
  })

  orca.panels.handle('review.buildPrompt', async (input) => {
    const store = await loadStore(input.workspaceId)
    const session = findSessionOrThrow(store, input.sessionId)
    const settings = await readSettings()
    const selected = session.annotations.filter((a) => input.annotationIds.includes(a.id))
    const prompt = buildReviewPrompt({
      session,
      mode: input.mode,
      annotations: selected,
      approvalNote: input.approvalNote,
      promptHeader: settings.promptTemplate
    })
    return { prompt }
  })

  orca.panels.handle('review.submit', async (input) => {
    const store = await loadStore(input.workspaceId)
    const session = findSessionOrThrow(store, input.sessionId)
    const t = getUiText(currentUiLang)
    if (session.status !== 'active') {
      return {
        ok: false,
        errorCode: 'send_failed' as const,
        errorMessage: t.workerArchivedReadOnly,
        prompt: '',
        sentCount: 0,
        mode: input.mode,
        lastReviewedTurnId: session.lastReviewedTurnId
      }
    }

    const settings = await readSettings()
    const selected = session.annotations.filter((a) => input.annotationIds.includes(a.id))
    if (input.mode === 'request-changes' && selected.length === 0) {
      return {
        ok: false,
        errorCode: 'no_annotations' as const,
        errorMessage: t.workerNoAnnotations,
        prompt: '',
        sentCount: 0,
        mode: input.mode,
        lastReviewedTurnId: session.lastReviewedTurnId
      }
    }

    const prompt = buildReviewPrompt({
      session,
      mode: input.mode,
      annotations: selected,
      approvalNote: input.approvalNote,
      promptHeader: settings.promptTemplate
    })

    const hasNotesToSend =
      input.mode === 'request-changes' ||
      selected.length > 0 ||
      Boolean(input.approvalNote && input.approvalNote.trim().length > 0)

    if (!input.copyOnly && hasNotesToSend) {
      const liveAgents = await listLiveAgents(input.workspaceId)
      const targetId = input.terminalId || liveAgents[0]?.terminalId || null
      const target = targetId ? liveAgents.find((a) => a.terminalId === targetId) : null

      if (!target) {
        return {
          ok: false,
          errorCode: 'terminal_closed' as const,
          errorMessage: t.workerTerminalClosed,
          prompt,
          sentCount: 0,
          mode: input.mode,
          lastReviewedTurnId: session.lastReviewedTurnId
        }
      }

      if (target.state === 'working' && !input.forceWhileWorking) {
        return {
          ok: false,
          errorCode: 'agent_working' as const,
          errorMessage: t.workerAgentWorking(target.title),
          prompt,
          sentCount: 0,
          mode: input.mode,
          lastReviewedTurnId: session.lastReviewedTurnId
        }
      }

      const shouldEnter =
        input.sendEnter !== undefined ? input.sendEnter : settings.sendMode === 'send-immediately'
      try {
        const sendRes = await orca.host.call('terminal.sendText', {
          terminalId: target.terminalId,
          text: prompt,
          enter: shouldEnter
        })
        if (sendRes && sendRes.accepted === false) {
          return {
            ok: false,
            errorCode: 'send_failed' as const,
            errorMessage: t.workerSendNotAccepted,
            prompt,
            sentCount: 0,
            mode: input.mode,
            lastReviewedTurnId: session.lastReviewedTurnId
          }
        }
        if (orca.host.has('terminal.focus')) {
          await orca.host.call('terminal.focus', { terminalId: target.terminalId }).catch(() => {})
        }
      } catch (err) {
        return {
          ok: false,
          errorCode: 'send_failed' as const,
          errorMessage: err instanceof Error ? err.message : 'Failed to send text to terminal.',
          prompt,
          sentCount: 0,
          mode: input.mode,
          lastReviewedTurnId: session.lastReviewedTurnId
        }
      }

      const now = Date.now()
      for (const ann of selected) {
        ann.status = 'sent'
        ann.sentAt = now
        ann.sentTerminalId = target.terminalId
        ann.updatedAt = now
      }
    } else if (input.copyOnly && selected.length > 0 && input.mode === 'request-changes') {
      const now = Date.now()
      for (const ann of selected) {
        ann.status = 'sent'
        ann.sentAt = now
        ann.updatedAt = now
      }
    }

    if (input.mode === 'request-changes') {
      const affectedTurnIds = new Set<string>()
      for (const ann of selected) {
        if (ann.turnId) affectedTurnIds.add(ann.turnId)
      }
      if (input.turnId) {
        affectedTurnIds.add(input.turnId)
      }
      if (affectedTurnIds.size === 0) {
        const latestTurn = session.turns[session.turns.length - 1]
        if (latestTurn) affectedTurnIds.add(latestTurn.id)
      }
      for (const turn of session.turns) {
        if (affectedTurnIds.has(turn.id)) {
          turn.reviewDecision = 'changes-requested'
        }
      }
    }

    if (input.mode === 'approve') {
      const targetTurn =
        (input.turnId ? session.turns.find((item) => item.id === input.turnId) : undefined) ??
        session.turns[session.turns.length - 1]
      if (targetTurn) {
        targetTurn.reviewDecision = 'approved'
        session.lastReviewedTurnId = targetTurn.id
        session.lastReviewedSnapshotId = targetTurn.toSnapshotId
      } else {
        session.lastReviewedSnapshotId = session.latestSnapshotId
      }
      const now = Date.now()
      for (const ann of selected) {
        ann.status = 'sent'
        ann.sentAt = now
        ann.updatedAt = now
      }
    }

    session.updatedAt = Date.now()
    await saveStore(store!)
    await updateStatusBar(input.workspaceId)
    notifyPanels(input.workspaceId, 'review.submitted')

    return {
      ok: true,
      prompt,
      sentCount: selected.length,
      mode: input.mode,
      lastReviewedTurnId: session.lastReviewedTurnId
    }
  })

  orca.panels.handle('session.archive', async (input) => {
    const store = await loadStore(input.workspaceId)
    if (!store) {
      const err = new Error('Workspace store not found') as Error & { code?: string }
      err.code = 'invalid_params'
      throw err
    }
    const settings = await readSettings()
    const result = await archiveActiveSession({
      store,
      cacheRoot,
      mode: input.mode,
      title: input.title,
      ignorePatterns: settings.ignorePatterns
    })
    await saveStore(store)
    await updateStatusBar(input.workspaceId)
    notifyPanels(input.workspaceId, 'session.archived')
    return result
  })

  orca.panels.handle('session.clearDiff', async (input) => {
    const store = await loadStore(input.workspaceId)
    if (!store) return { freedBytes: 0 }
    const freedBytes = await clearArchivedSessionDiff(store, input.sessionId, cacheRoot)
    await saveStore(store)
    notifyPanels(input.workspaceId, 'session.diffCleared')
    return { freedBytes }
  })

  orca.panels.handle('session.deleteArchived', async (input) => {
    const store = await loadStore(input.workspaceId)
    if (!store) return { freedBytes: 0 }
    const freedBytes = await deleteArchivedSession(store, input.sessionId, cacheRoot)
    await saveStore(store)
    notifyPanels(input.workspaceId, 'session.deleted')
    return { freedBytes }
  })

  orca.panels.handle('cache.clearAllArchived', async (input) => {
    const ids = input?.workspaceId ? [input.workspaceId] : await readWorkspaceIndex()
    let clearedSessions = 0
    let freedBytes = 0
    for (const id of ids) {
      const store = await loadStore(id)
      if (!store) continue
      let changed = false
      for (const s of store.sessions) {
        if (s.status === 'archived' && !s.diffCleared) {
          freedBytes += await clearArchivedSessionDiff(store, s.id, cacheRoot)
          clearedSessions++
          changed = true
        }
      }
      if (changed) {
        await saveStore(store)
      }
    }
    notifyPanels(focusedWorkspaceId, 'cache.cleared')
    return { clearedSessions, freedBytes }
  })

  // Kick off initial context hydration cleanly on startup.
  void (async () => {
    try {
      await syncUiLang()
      const meta = await resolveWorkspaceMeta()
      focusedWorkspaceId = meta?.id ?? null
      if (meta) {
        const support = isLocalSupportedPath(meta.path, meta.hostId)
        if (support.supported && (await isGitRepo(meta.path))) {
          await stateMachine.ensureBaseline(meta.id, meta.path, meta.name, meta.branch)
        }
      }
      await updateStatusBar(focusedWorkspaceId)
    } catch (err) {
      orca.log(`Startup hydration skipped: ${err instanceof Error ? err.message : String(err)}`)
    }
  })()
}
