import { randomUUID } from 'node:crypto'
import type {
  PluginSettings,
  SessionRecord,
  TurnRecord,
  TurnSource,
  WorkspaceStore
} from '../types'
import {
  captureSnapshot,
  computeRangeDiffSummary,
  getSessionCacheDir,
  writeTurnPatchFile
} from './snapshot-engine'
import { buildFallbackTurnTitle, extractLatestPrompt } from './transcript-adapters'

export type AgentStatusInput = {
  workspaceId: string
  terminalId: string | null
  paneKey: string
  agent: string | null
  state: 'working' | 'blocked' | 'waiting' | 'done'
  sessionId: string | null
  receivedAt: number
}

export type TurnStateMachineHooks = {
  getSettings(): Promise<PluginSettings>
  getOrCreateWorkspaceStore(
    workspaceId: string,
    workspacePath: string,
    workspaceName: string,
    branch: string | null
  ): Promise<WorkspaceStore>
  saveWorkspaceStore(store: WorkspaceStore): Promise<void>
  onTurnRecorded(workspaceId: string, session: SessionRecord, turn: TurnRecord): Promise<void>
  extractPrompt?: typeof extractLatestPrompt
}

type WorkspaceRuntime = {
  workspacePath: string
  workspaceName: string
  branch: string | null
  activeTerminals: Set<string>
  sawConcurrent: boolean
  turnStartedAt: number | null
  lastAgent: string | null
  lastTerminalId: string | null
  lastSessionId: string | null
  pendingTools: string[]
  debounceTimer: ReturnType<typeof setTimeout> | null
  queue: Promise<void>
}

export class TurnStateMachine {
  private readonly runtimes = new Map<string, WorkspaceRuntime>()

  constructor(
    private readonly cacheRoot: string,
    private readonly hooks: TurnStateMachineHooks
  ) {}

  dispose(): void {
    for (const rt of this.runtimes.values()) {
      if (rt.debounceTimer) {
        clearTimeout(rt.debounceTimer)
        rt.debounceTimer = null
      }
    }
    this.runtimes.clear()
  }

  private getOrInitRuntime(
    workspaceId: string,
    workspacePath: string,
    workspaceName: string,
    branch: string | null
  ): WorkspaceRuntime {
    let rt = this.runtimes.get(workspaceId)
    if (!rt) {
      rt = {
        workspacePath,
        workspaceName,
        branch,
        activeTerminals: new Set<string>(),
        sawConcurrent: false,
        turnStartedAt: null,
        lastAgent: null,
        lastTerminalId: null,
        lastSessionId: null,
        pendingTools: [],
        debounceTimer: null,
        queue: Promise.resolve()
      }
      this.runtimes.set(workspaceId, rt)
    } else {
      rt.workspacePath = workspacePath
      rt.workspaceName = workspaceName
      rt.branch = branch
    }
    return rt
  }

  private enqueue(workspaceId: string, task: () => Promise<void>): Promise<void> {
    const rt = this.runtimes.get(workspaceId)
    if (!rt) return task()
    const next = rt.queue.then(task, task)
    rt.queue = next.catch(() => {})
    return next
  }

  isWorkspaceBusy(workspaceId: string): boolean {
    const rt = this.runtimes.get(workspaceId)
    return rt ? rt.activeTerminals.size > 0 : false
  }

  recordToolAfter(workspaceId: string, tool: string, input: unknown): void {
    const rt = this.runtimes.get(workspaceId)
    if (!rt) return
    let detail = tool
    if (input && typeof input === 'object') {
      const obj = input as Record<string, unknown>
      const fileCandidate = obj.file_path ?? obj.path ?? obj.filePath ?? obj.command
      if (typeof fileCandidate === 'string' && fileCandidate.trim().length > 0) {
        const short = fileCandidate.trim().slice(0, 60)
        detail = `${tool}: ${short}`
      }
    }
    if (!rt.pendingTools.includes(detail) && rt.pendingTools.length < 12) {
      rt.pendingTools.push(detail)
    }
  }

  async ensureBaseline(
    workspaceId: string,
    workspacePath: string,
    workspaceName: string,
    branch: string | null
  ): Promise<WorkspaceStore> {
    const rt = this.getOrInitRuntime(workspaceId, workspacePath, workspaceName, branch)
    let resultStore!: WorkspaceStore
    await this.enqueue(workspaceId, async () => {
      const settings = await this.hooks.getSettings()
      const store = await this.hooks.getOrCreateWorkspaceStore(
        workspaceId,
        rt.workspacePath,
        rt.workspaceName,
        rt.branch
      )
      const active = store.sessions.find((s) => s.id === store.activeSessionId)
      if (active && !active.baselineSnapshotId) {
        const cacheDir = getSessionCacheDir(this.cacheRoot, workspaceId, active.id)
        const snap = await captureSnapshot(rt.workspacePath, cacheDir, settings.ignorePatterns)
        active.snapshots[snap.snapshotId] = snap
        active.baselineSnapshotId = snap.snapshotId
        active.latestSnapshotId = snap.snapshotId
        active.updatedAt = Date.now()
        await this.hooks.saveWorkspaceStore(store)
      }
      resultStore = store
    })
    return resultStore
  }

  async handleAgentStatus(
    event: AgentStatusInput,
    workspaceInfo: { path: string; name: string; branch: string | null }
  ): Promise<void> {
    const settings = await this.hooks.getSettings()
    if (settings.captureMode !== 'auto') return

    const rt = this.getOrInitRuntime(
      event.workspaceId,
      workspaceInfo.path,
      workspaceInfo.name,
      workspaceInfo.branch
    )
    const key = event.terminalId ?? event.paneKey

    if (event.state === 'working') {
      const wasIdle = rt.activeTerminals.size === 0
      if (rt.debounceTimer) {
        clearTimeout(rt.debounceTimer)
        rt.debounceTimer = null
      }
      rt.activeTerminals.add(key)
      if (rt.activeTerminals.size >= 2) {
        rt.sawConcurrent = true
      }
      if (event.agent) rt.lastAgent = event.agent
      if (event.terminalId) rt.lastTerminalId = event.terminalId
      if (event.sessionId) rt.lastSessionId = event.sessionId

      if (wasIdle) {
        rt.turnStartedAt = event.receivedAt || Date.now()
        rt.pendingTools = []
        await this.enqueue(event.workspaceId, async () => {
          await this.captureManualEditsIfAny(event.workspaceId, rt)
        })
      }
      return
    }

    const isTurnEnd =
      event.state === 'waiting' ||
      event.state === 'done' ||
      (event.state === 'blocked' && settings.treatBlockedAsTurnEnd)

    if (!isTurnEnd) return

    rt.activeTerminals.delete(key)
    if (event.agent) rt.lastAgent = event.agent
    if (event.terminalId) rt.lastTerminalId = event.terminalId
    if (event.sessionId) rt.lastSessionId = event.sessionId

    if (rt.activeTerminals.size > 0) {
      // Another agent in this workspace is still working; wait until all settle.
      return
    }

    if (rt.debounceTimer) {
      clearTimeout(rt.debounceTimer)
    }

    const delay = Math.max(0, settings.debounceMs)
    if (delay === 0) {
      await this.enqueue(event.workspaceId, async () => {
        await this.finalizeAgentTurn(event.workspaceId, rt)
      })
    } else {
      rt.debounceTimer = setTimeout(() => {
        rt.debounceTimer = null
        void this.enqueue(event.workspaceId, async () => {
          if (rt.activeTerminals.size > 0) return
          await this.finalizeAgentTurn(event.workspaceId, rt)
        })
      }, delay)
    }
  }

  async flushDebounceForTests(workspaceId: string): Promise<void> {
    const rt = this.runtimes.get(workspaceId)
    if (!rt) return
    if (rt.debounceTimer) {
      clearTimeout(rt.debounceTimer)
      rt.debounceTimer = null
      await this.enqueue(workspaceId, async () => {
        if (rt.activeTerminals.size > 0) return
        await this.finalizeAgentTurn(workspaceId, rt)
      })
    }
    await rt.queue
  }

  async captureCheckpoint(
    workspaceId: string,
    workspacePath: string,
    workspaceName: string,
    branch: string | null,
    customTitle?: string
  ): Promise<{ captured: boolean; turnId: string | null; reason?: string }> {
    const rt = this.getOrInitRuntime(workspaceId, workspacePath, workspaceName, branch)
    let outcome: { captured: boolean; turnId: string | null; reason?: string } = {
      captured: false,
      turnId: null
    }

    await this.enqueue(workspaceId, async () => {
      const turn = await this.captureDeltaTurn(workspaceId, rt, {
        source: 'checkpoint',
        customTitle,
        agent: null,
        terminalId: null,
        sessionId: null,
        concurrent: false,
        startedAt: Date.now(),
        toolSummary: []
      })
      if (turn) {
        outcome = { captured: true, turnId: turn.id }
      } else {
        outcome = { captured: false, turnId: null, reason: 'No file changes since last snapshot.' }
      }
    })
    return outcome
  }

  private async captureManualEditsIfAny(
    workspaceId: string,
    rt: WorkspaceRuntime
  ): Promise<void> {
    await this.captureDeltaTurn(workspaceId, rt, {
      source: 'manual-edit',
      agent: null,
      terminalId: null,
      sessionId: null,
      concurrent: false,
      startedAt: Date.now(),
      toolSummary: []
    })
  }

  private async finalizeAgentTurn(
    workspaceId: string,
    rt: WorkspaceRuntime
  ): Promise<void> {
    const startedAt = rt.turnStartedAt ?? Date.now()
    const concurrent = rt.sawConcurrent
    const toolSummary = [...rt.pendingTools]
    const agent = rt.lastAgent
    const terminalId = rt.lastTerminalId
    const sessionId = rt.lastSessionId

    rt.sawConcurrent = false
    rt.turnStartedAt = null
    rt.pendingTools = []

    await this.captureDeltaTurn(workspaceId, rt, {
      source: 'agent',
      agent,
      terminalId,
      sessionId,
      concurrent,
      startedAt,
      toolSummary
    })
  }

  private async captureDeltaTurn(
    workspaceId: string,
    rt: WorkspaceRuntime,
    meta: {
      source: TurnSource
      customTitle?: string
      agent: string | null
      terminalId: string | null
      sessionId: string | null
      concurrent: boolean
      startedAt: number
      toolSummary: string[]
    }
  ): Promise<TurnRecord | null> {
    const settings = await this.hooks.getSettings()
    const store = await this.hooks.getOrCreateWorkspaceStore(
      workspaceId,
      rt.workspacePath,
      rt.workspaceName,
      rt.branch
    )
    const active = store.sessions.find((s) => s.id === store.activeSessionId)
    if (!active) return null

    const cacheDir = getSessionCacheDir(this.cacheRoot, workspaceId, active.id)
    const nextSnap = await captureSnapshot(rt.workspacePath, cacheDir, settings.ignorePatterns)

    if (!active.baselineSnapshotId || !active.latestSnapshotId) {
      active.snapshots[nextSnap.snapshotId] = nextSnap
      active.baselineSnapshotId = nextSnap.snapshotId
      active.latestSnapshotId = nextSnap.snapshotId
      active.updatedAt = Date.now()
      await this.hooks.saveWorkspaceStore(store)
      return null
    }

    const prevSnap = active.snapshots[active.latestSnapshotId]
    if (!prevSnap) {
      active.snapshots[nextSnap.snapshotId] = nextSnap
      active.latestSnapshotId = nextSnap.snapshotId
      await this.hooks.saveWorkspaceStore(store)
      return null
    }

    const delta = await computeRangeDiffSummary(rt.workspacePath, cacheDir, prevSnap, nextSnap)
    if (delta.files.length === 0) {
      // No actual content change (even if git commit occurred); advance latest head pointer cleanly.
      if (prevSnap.headOid !== nextSnap.headOid) {
        active.snapshots[nextSnap.snapshotId] = nextSnap
        active.latestSnapshotId = nextSnap.snapshotId
        await this.hooks.saveWorkspaceStore(store)
      }
      return null
    }

    const nextIndex = active.turns.length + 1
    const patchFile = await writeTurnPatchFile(cacheDir, nextIndex, delta.diffs)

    let extractedPrompt: string | null = null
    if (meta.source === 'agent' && !meta.customTitle) {
      const extractor = this.hooks.extractPrompt ?? extractLatestPrompt
      extractedPrompt = await extractor({
        agent: meta.agent,
        workspacePath: rt.workspacePath,
        sessionId: meta.sessionId,
        sinceTs: meta.startedAt
      })
    }

    const title =
      meta.customTitle?.trim() ||
      extractedPrompt ||
      buildFallbackTurnTitle(
        meta.source,
        delta.files.map((f) => f.path)
      )

    const turn: TurnRecord = {
      id: `turn_${randomUUID().slice(0, 10)}`,
      index: nextIndex,
      source: meta.source,
      title,
      titleAutoExtracted: Boolean(extractedPrompt && !meta.customTitle),
      agent: meta.agent,
      terminalId: meta.terminalId,
      sessionId: meta.sessionId,
      concurrent: meta.concurrent,
      startedAt: meta.startedAt,
      endedAt: Date.now(),
      fromSnapshotId: prevSnap.snapshotId,
      toSnapshotId: nextSnap.snapshotId,
      patchFile,
      files: delta.files,
      totalAdditions: delta.totalAdditions,
      totalDeletions: delta.totalDeletions,
      toolSummary: meta.toolSummary
    }

    active.snapshots[nextSnap.snapshotId] = nextSnap
    active.latestSnapshotId = nextSnap.snapshotId
    active.turns.push(turn)
    active.updatedAt = turn.endedAt

    // Reset Viewed state for files modified again in this turn.
    for (const file of delta.files) {
      const viewed = active.viewedFiles[file.path]
      if (viewed && viewed.viewedFileHash !== file.fileHash) {
        delete active.viewedFiles[file.path]
      }
    }

    await this.hooks.saveWorkspaceStore(store)
    await this.hooks.onTurnRecorded(workspaceId, active, turn)
    return turn
  }
}
