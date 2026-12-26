import type {
  AnnotationRecord,
  AnnotationScope,
  AnnotationTag,
  DiffLine,
  DiffRangeMode,
  DiffSide,
  DiffViewMode,
  FileDiffPayload,
  RangeFilesPayload,
  SessionRecord,
  ViewerFocusPayload,
  WorkspaceSnapshotView
} from '../src/types'
import '../src/protocol'
import { alignHunkToSplitRows, type InlineSpan, type SplitCell } from '../src/core/side-by-side'
import { tokenizeCodeLine } from '../panel/syntax-highlight'
import {
  getUiText,
  resolveUiLang,
  STATUS_LABELS_BY_LANG,
  TAG_LABELS_BY_LANG,
  type UiLang
} from '../src/core/i18n'

const TAG_ORDER: AnnotationTag[] = ['change', 'delete', 'question', 'risk', 'note']

function currentLang(): UiLang {
  return resolveUiLang(orca.locale)
}

function tr() {
  return getUiText(currentLang())
}

let lastAppliedLang: UiLang | null = null

type ComposerState = {
  scope: AnnotationScope
  filePath: string | null
  side: DiffSide | null
  startLine: number | null
  endLine: number | null
  snippetLines: string[]
  tag: AnnotationTag
  body: string
  showSuggestion: boolean
  suggestedCode: string
  editingId: string | null
}

type EditorState = {
  view: WorkspaceSnapshotView | null
  session: SessionRecord | null
  workspaceId: string | null
  sessionId: string | null
  rangeMode: DiffRangeMode
  viewMode: DiffViewMode
  selectedTurnId: string | null
  fromTurnId: string | null
  toTurnId: string | null
  rangeFiles: RangeFilesPayload | null
  selectedFilePath: string | null
  fileDiff: FileDiffPayload | null
  loadingDiff: boolean
  drawerOpen: boolean
  selectedDraftIds: Set<string>
  selectedTerminalId: string
  approvalNote: string
  composer: ComposerState | null
  selectionAnchor: { side: DiffSide; line: number } | null
  guardrail: { code: string; message: string; prompt: string; mode: 'request-changes' | 'approve' } | null
  bootstrapped: boolean
  pendingFocus: ViewerFocusPayload | null
  lastFocusSeq: number
  loadGeneration: number
  renderedFileKey: string | null
  manuallyUnviewedFile: string | null
  pendingScrollTarget: {
    annotationId: string | null
    filePath: string | null
    side: DiffSide | null
    line: number | null
  } | null
}

const state: EditorState = {
  view: null,
  session: null,
  workspaceId: null,
  sessionId: null,
  rangeMode: 'turn',
  viewMode: 'split',
  selectedTurnId: null,
  fromTurnId: null,
  toTurnId: null,
  rangeFiles: null,
  selectedFilePath: null,
  fileDiff: null,
  loadingDiff: false,
  drawerOpen: false,
  selectedDraftIds: new Set<string>(),
  selectedTerminalId: '',
  approvalNote: '',
  composer: null,
  selectionAnchor: null,
  guardrail: null,
  bootstrapped: false,
  pendingFocus: null,
  lastFocusSeq: 0,
  loadGeneration: 0,
  renderedFileKey: null,
  manuallyUnviewedFile: null,
  pendingScrollTarget: null
}

const els = {
  wsName: document.getElementById('ed-ws-name')!,
  branch: document.getElementById('ed-branch')!,
  sessionBadge: document.getElementById('ed-session-badge')!,
  scopeBar: document.getElementById('ed-scope-bar')!,
  btnSplit: document.getElementById('btn-mode-split') as HTMLButtonElement,
  btnUnified: document.getElementById('btn-mode-unified') as HTMLButtonElement,
  btnTurnComment: document.getElementById('btn-turn-comment') as HTMLButtonElement,
  btnCheckpoint: document.getElementById('btn-checkpoint') as HTMLButtonElement,
  toast: document.getElementById('ed-toast')!,
  canvas: document.getElementById('ed-canvas')!,
  initialLoading: document.getElementById('ed-initial-loading'),
  footer: document.getElementById('ed-footer')!
}

function syncStaticI18n(): void {
  const lang = currentLang()
  if (lang === lastAppliedLang) return
  lastAppliedLang = lang
  const t = getUiText(lang)
  document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en'
  els.btnTurnComment.textContent = t.edTurnCommentBtn
  els.btnCheckpoint.textContent = t.panelCheckpointBtn
  els.btnCheckpoint.title = t.panelCheckpointTitle
  if (els.initialLoading && els.initialLoading.isConnected) {
    els.initialLoading.textContent = t.loadingDiff
  }
}

let toastTimer: ReturnType<typeof setTimeout> | null = null

type GutterDragState = {
  filePath: string
  side: DiffSide
  startLine: number
  endLine: number
  allHunkLines: DiffLine[]
}

let activeGutterDrag: GutterDragState | null = null
let floatSelectBtn: HTMLButtonElement | null = null

function hideFloatSelectBtn(): void {
  if (floatSelectBtn) {
    floatSelectBtn.remove()
    floatSelectBtn = null
  }
}

function collectSnippetFromLines(
  allHunkLines: DiffLine[],
  side: DiffSide,
  start: number,
  end: number
): string[] {
  const lo = Math.min(start, end)
  const hi = Math.max(start, end)
  return allHunkLines
    .filter((l) => {
      const n = side === 'old' ? l.oldLine : l.newLine
      return n !== null && n >= lo && n <= hi
    })
    .map((l) => l.content)
}

function applyDragHighlightToDom(side: DiffSide, start: number, end: number): void {
  const lo = Math.min(start, end)
  const hi = Math.max(start, end)
  const cells = els.canvas.querySelectorAll<HTMLElement>('[data-side][data-line]')
  for (const cell of cells) {
    const cellSide = cell.getAttribute('data-side')
    const lineNum = Number(cell.getAttribute('data-line'))
    const hit = cellSide === side && lineNum >= lo && lineNum <= hi
    cell.classList.toggle('cell-selected', hit)
  }
}

function focusComposerWithoutJump(target: 'body' | 'suggestion' = 'body'): void {
  requestAnimationFrame(() => {
    const box = els.canvas.querySelector<HTMLElement>('.composer-box')
    if (!box) return
    const canvasRect = els.canvas.getBoundingClientRect()
    const boxRect = box.getBoundingClientRect()
    // Keep the clicked code line anchored right under the mouse; only nudge gently if the composer clips the bottom edge.
    if (boxRect.bottom > canvasRect.bottom - 10) {
      els.canvas.scrollTop += boxRect.bottom - canvasRect.bottom + 14
    } else if (boxRect.top < canvasRect.top + 42) {
      els.canvas.scrollTop -= canvasRect.top + 42 - boxRect.top
    }
    const selector =
      target === 'suggestion'
        ? 'textarea[data-role="suggestion-input"]'
        : 'textarea[data-role="body-input"]'
    const textarea =
      box.querySelector<HTMLTextAreaElement>(selector) ??
      box.querySelector<HTMLTextAreaElement>('textarea')
    textarea?.focus({ preventScroll: true })
  })
}

function cancelComposer(): void {
  if (!state.composer) return
  state.composer = null
  state.selectionAnchor = null
  renderAll()
}

function toggleComposerSuggestion(): void {
  const c = state.composer
  if (!c || c.scope !== 'line') return
  c.showSuggestion = !c.showSuggestion
  if (c.showSuggestion && !c.suggestedCode) {
    c.suggestedCode = c.snippetLines.join('\n')
  }
  renderAll()
  focusComposerWithoutJump(c.showSuggestion ? 'suggestion' : 'body')
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable
}

async function navigateFileByDelta(delta: -1 | 1): Promise<void> {
  const files = state.rangeFiles?.files ?? []
  if (files.length <= 1 || !state.selectedFilePath) return
  const idx = files.findIndex((f) => f.path === state.selectedFilePath)
  const nextIdx = idx + delta
  if (idx < 0 || nextIdx < 0 || nextIdx >= files.length) return
  const targetPath = files[nextIdx].path
  void markPreviousFileViewedOnSwitch(state.selectedFilePath, targetPath)
  state.selectedFilePath = targetPath
  state.selectionAnchor = null
  syncFocusToWorker()
  await loadSelectedFileDiff()
  renderAll()
}

async function toggleCurrentFileViewed(): Promise<void> {
  const sess = state.session
  const wsId = state.workspaceId
  const filePath = state.selectedFilePath
  if (!wsId || !sess || !filePath || sess.status !== 'active') return

  const nextViewed = !Boolean(sess.viewedFiles[filePath])
  if (!nextViewed) {
    state.manuallyUnviewedFile = filePath
  } else if (state.manuallyUnviewedFile === filePath) {
    state.manuallyUnviewedFile = null
  }
  const fileSummary = state.rangeFiles?.files.find((f) => f.path === filePath)
  const turnId = state.selectedTurnId ?? sess.turns[sess.turns.length - 1]?.id ?? 'baseline'
  await orca.plugin.request('file.toggleViewed', {
    workspaceId: wsId,
    sessionId: sess.id,
    filePath,
    viewed: nextViewed,
    turnId,
    fileHash: fileSummary?.fileHash ?? null
  })
  if (nextViewed) {
    sess.viewedFiles[filePath] = {
      viewedAtTurnId: turnId,
      viewedFileHash: fileSummary?.fileHash ?? null,
      viewedAt: Date.now()
    }
  } else {
    delete sess.viewedFiles[filePath]
  }
  renderAll()
}

function jumpToHunk(direction: 'prev' | 'next'): void {
  const hunkRows = Array.from(els.canvas.querySelectorAll<HTMLTableRowElement>('tr.diff-hunk-row'))
  if (hunkRows.length === 0) return

  const canvasRect = els.canvas.getBoundingClientRect()
  const stickyOffset = 44
  const currentTop = els.canvas.scrollTop
  const targets = hunkRows.map((row) => ({
    row,
    top: Math.max(0, Math.round(row.getBoundingClientRect().top - canvasRect.top + currentTop - stickyOffset))
  }))

  let chosen: { row: HTMLTableRowElement; top: number } | null = null
  if (direction === 'next') {
    chosen = targets.find((t) => t.top > currentTop + 6) ?? null
  } else {
    for (let i = targets.length - 1; i >= 0; i--) {
      if (targets[i].top < currentTop - 6) {
        chosen = targets[i]
        break
      }
    }
  }

  if (!chosen) return
  els.canvas.scrollTo({ top: chosen.top, behavior: 'smooth' })
  chosen.row.classList.remove('is-hunk-flash')
  void chosen.row.offsetWidth
  chosen.row.classList.add('is-hunk-flash')
  setTimeout(() => {
    chosen?.row.classList.remove('is-hunk-flash')
  }, 550)
}

function getCurrentFileKey(): string | null {
  if (!state.session || !state.selectedFilePath) return null
  const scopeId =
    state.rangeMode === 'turn'
      ? state.selectedTurnId ?? 'latest'
      : state.rangeMode === 'range'
        ? `${state.fromTurnId ?? ''}:${state.toTurnId ?? ''}`
        : state.rangeMode
  return `${state.session.id}::${scopeId}::${state.selectedFilePath}`
}

async function markPreviousFileViewedOnSwitch(prevFilePath: string | null, nextFilePath: string | null): Promise<void> {
  const view = state.view
  const sess = state.session
  const wsId = state.workspaceId
  if (!view || !sess || !wsId || !view.settings.autoMarkViewedOnSwitch) return
  if (sess.status !== 'active' || sess.diffCleared) return
  if (!prevFilePath || prevFilePath === nextFilePath) return
  if (state.manuallyUnviewedFile === prevFilePath) return
  if (sess.viewedFiles[prevFilePath]) return

  const prevSummary = state.rangeFiles?.files.find((f) => f.path === prevFilePath)
  const turnId = state.selectedTurnId ?? sess.turns[sess.turns.length - 1]?.id ?? 'baseline'
  sess.viewedFiles[prevFilePath] = {
    viewedAtTurnId: turnId,
    viewedFileHash: prevSummary?.fileHash ?? null,
    viewedAt: Date.now()
  }
  try {
    await orca.plugin.request('file.toggleViewed', {
      workspaceId: wsId,
      sessionId: sess.id,
      filePath: prevFilePath,
      viewed: true,
      turnId,
      fileHash: prevSummary?.fileHash ?? null
    })
  } catch {
    // ignore background sync error
  }
}

function stripUndefined<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefined(item)) as unknown as T
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = stripUndefined(v)
      }
    }
    return out as T
  }
  return value
}

function showToast(message: string, kind: 'info' | 'warn' | 'error' = 'info'): void {
  if (toastTimer) clearTimeout(toastTimer)
  els.toast.textContent = message
  els.toast.className = `toast-banner${kind === 'warn' ? ' is-warn' : kind === 'error' ? ' is-error' : ''}`
  els.toast.hidden = false
  toastTimer = setTimeout(() => {
    els.toast.hidden = true
  }, 4000)
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  opts?: { className?: string; text?: string; title?: string; attrs?: Record<string, string> },
  ...children: (Node | string | null | undefined)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (opts?.className) node.className = opts.className
  if (opts?.text !== undefined) node.textContent = opts.text
  if (opts?.title) node.title = opts.title
  if (opts?.attrs) {
    for (const [k, v] of Object.entries(opts.attrs)) {
      node.setAttribute(k, v)
    }
  }
  for (const child of children) {
    if (child === null || child === undefined) continue
    node.append(typeof child === 'string' ? document.createTextNode(child) : child)
  }
  return node
}

async function copyToClipboard(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
    showToast(tr().copiedPrompt)
  } catch {
    const area = document.createElement('textarea')
    area.value = text
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.append(area)
    area.select()
    document.execCommand('copy')
    area.remove()
    showToast(tr().copiedPrompt)
  }
}

function applyTypography(typo: { cssFontFamily: string; fontSize: number; lineHeight: number }): void {
  const root = document.documentElement.style
  if (typo.cssFontFamily) root.setProperty('--editor-code-font', typo.cssFontFamily)
  if (typo.fontSize) root.setProperty('--editor-code-size', `${Math.max(11, Math.min(18, typo.fontSize))}px`)
  if (typo.lineHeight) root.setProperty('--editor-code-lh', String(typo.lineHeight))
}

function applyFocusFields(focus: Partial<ViewerFocusPayload>, preserveViewMode = true): boolean {
  if (typeof focus.seq === 'number') {
    if (focus.seq < state.lastFocusSeq) return false
    state.lastFocusSeq = focus.seq
  }
  if (focus.workspaceId) state.workspaceId = focus.workspaceId
  if (focus.sessionId) state.sessionId = focus.sessionId
  if (focus.mode) {
    state.rangeMode = focus.mode === 'cumulative' ? 'cumulative' : 'turn'
  }
  if (focus.turnId !== undefined) state.selectedTurnId = focus.turnId
  if (focus.fromTurnId !== undefined) state.fromTurnId = focus.fromTurnId
  if (focus.toTurnId !== undefined) state.toTurnId = focus.toTurnId
  if (focus.filePath !== undefined) state.selectedFilePath = focus.filePath
  if (!preserveViewMode && focus.viewMode) {
    state.viewMode = focus.viewMode
  }
  if (focus.annotationId || focus.line !== undefined && focus.line !== null) {
    state.pendingScrollTarget = {
      annotationId: focus.annotationId ?? null,
      filePath: focus.filePath ?? null,
      side: focus.side ?? null,
      line: focus.line ?? null
    }
  } else {
    state.pendingScrollTarget = null
  }
  return true
}

function syncFocusToWorker(): void {
  if (!state.workspaceId || !state.sessionId) return
  void orca.plugin
    .request('viewer.setFocus', {
      workspaceId: state.workspaceId,
      sessionId: state.sessionId,
      mode: state.rangeMode,
      turnId: state.selectedTurnId,
      fromTurnId: state.fromTurnId,
      toTurnId: state.toTurnId,
      filePath: state.selectedFilePath,
      viewMode: state.viewMode
    })
    .then(({ seq }) => {
      if (seq > state.lastFocusSeq) state.lastFocusSeq = seq
    })
    .catch(() => {})
}

async function hydrateFromFocus(focus: Partial<ViewerFocusPayload>, preserveViewMode = true): Promise<void> {
  if (!applyFocusFields(focus, preserveViewMode)) return
  await refreshState(true)
}

async function refreshState(
  preserveSelection = true,
  opts?: { applyServerFocus?: boolean }
): Promise<void> {
  const gen = ++state.loadGeneration
  try {
    const view = await orca.plugin.request(
      'workspace.getState',
      stripUndefined({
        workspaceId: state.workspaceId ?? undefined,
        locale: orca.locale
      })
    )
    if (gen !== state.loadGeneration) return
    state.view = view
    state.workspaceId = view.workspaceId

    if (opts?.applyServerFocus) {
      state.viewMode = view.settings.defaultDiffViewMode
      const serverFocus = view.viewerFocus
      const pending = state.pendingFocus
      state.pendingFocus = null
      const chosen =
        pending && (!serverFocus || (pending.seq ?? 0) >= (serverFocus.seq ?? 0))
          ? pending
          : serverFocus
      if (chosen) {
        applyFocusFields(chosen, true)
      }
    }

    if (!state.viewMode && view.settings.defaultDiffViewMode) {
      state.viewMode = view.settings.defaultDiffViewMode
    }

    let session: SessionRecord | null = view.activeSession
    if (
      state.sessionId &&
      view.workspaceId &&
      (!session || session.id !== state.sessionId)
    ) {
      try {
        const detail = await orca.plugin.request('session.getDetail', {
          workspaceId: view.workspaceId,
          sessionId: state.sessionId
        })
        if (gen !== state.loadGeneration) return
        session = detail.session
      } catch {
        // Fallback to active session if archived session was deleted
        session = view.activeSession
      }
    }

    if (
      state.session &&
      session &&
      state.session.id === session.id &&
      state.selectedFilePath &&
      state.session.viewedFiles[state.selectedFilePath] &&
      !session.viewedFiles[state.selectedFilePath]
    ) {
      state.manuallyUnviewedFile = state.selectedFilePath
    }

    state.session = session
    state.sessionId = session?.id ?? null

    if (session) {
      const validDrafts = new Set(session.annotations.filter((a) => a.status === 'draft').map((a) => a.id))
      if (!preserveSelection || state.selectedDraftIds.size === 0) {
        state.selectedDraftIds = new Set(validDrafts)
      } else {
        for (const id of validDrafts) state.selectedDraftIds.add(id)
        for (const id of Array.from(state.selectedDraftIds)) {
          if (!validDrafts.has(id)) state.selectedDraftIds.delete(id)
        }
      }

      if (!state.selectedTurnId || !session.turns.some((t) => t.id === state.selectedTurnId)) {
        state.selectedTurnId = session.turns[session.turns.length - 1]?.id ?? null
      }
      if (!state.fromTurnId || !session.turns.some((t) => t.id === state.fromTurnId)) {
        state.fromTurnId = session.turns[0]?.id ?? null
      }
      if (!state.toTurnId || !session.turns.some((t) => t.id === state.toTurnId)) {
        state.toTurnId = session.turns[session.turns.length - 1]?.id ?? null
      }

      if (
        !state.selectedTerminalId ||
        !view.liveAgents.some((a) => a.terminalId === state.selectedTerminalId)
      ) {
        const lastTerm = session.turns[session.turns.length - 1]?.terminalId
        state.selectedTerminalId =
          (lastTerm && view.liveAgents.some((a) => a.terminalId === lastTerm)
            ? lastTerm
            : view.liveAgents[0]?.terminalId) ?? ''
      }
    }

    await loadRangeFilesAndDiff(gen)
    if (gen !== state.loadGeneration) return
    state.bootstrapped = true
    renderAll()
  } catch (err) {
    if (gen !== state.loadGeneration) return
    state.bootstrapped = true
    showToast(tr().loadFailed(err instanceof Error ? err.message : String(err)), 'error')
  }
}

async function loadRangeFilesAndDiff(expectedGen?: number): Promise<void> {
  const gen = expectedGen ?? ++state.loadGeneration
  if (!state.workspaceId || !state.session) {
    state.rangeFiles = null
    state.fileDiff = null
    return
  }

  let rangeFiles = await orca.plugin.request(
    'diff.listFiles',
    stripUndefined({
      workspaceId: state.workspaceId,
      sessionId: state.session.id,
      mode: state.rangeMode,
      turnId: state.selectedTurnId ?? undefined,
      fromTurnId: state.fromTurnId ?? undefined,
      toTurnId: state.toTurnId ?? undefined
    })
  )
  if (gen !== state.loadGeneration) return

  // If jumping to an annotation whose file isn't in the selected single turn, expand to Session scope automatically.
  if (
    state.rangeMode === 'turn' &&
    state.pendingScrollTarget?.filePath &&
    !rangeFiles.files.some((f) => f.path === state.pendingScrollTarget!.filePath)
  ) {
    state.rangeMode = 'cumulative'
    rangeFiles = await orca.plugin.request(
      'diff.listFiles',
      stripUndefined({
        workspaceId: state.workspaceId,
        sessionId: state.session.id,
        mode: 'cumulative',
        turnId: state.selectedTurnId ?? undefined,
        fromTurnId: state.fromTurnId ?? undefined,
        toTurnId: state.toTurnId ?? undefined
      })
    )
    if (gen !== state.loadGeneration) return
  }

  state.rangeFiles = rangeFiles

  if (rangeFiles.files.length === 0) {
    state.selectedFilePath = null
    state.fileDiff = null
    return
  }

  if (!state.selectedFilePath || !rangeFiles.files.some((f) => f.path === state.selectedFilePath)) {
    state.selectedFilePath = rangeFiles.files[0].path
  }

  if (rangeFiles.diffCleared) {
    state.fileDiff = null
    return
  }

  await loadSelectedFileDiff(gen)
  if (gen !== state.loadGeneration) return

  // If jumping to a line annotation that isn't inside the current single turn's hunks, expand to Session diff so it can anchor.
  if (
    state.rangeMode === 'turn' &&
    state.pendingScrollTarget?.line !== null &&
    state.pendingScrollTarget?.line !== undefined &&
    state.pendingScrollTarget?.side &&
    state.fileDiff
  ) {
    const targetSide = state.pendingScrollTarget.side
    const targetLine = state.pendingScrollTarget.line
    const hasLineInHunks = state.fileDiff.hunks.some((h) =>
      h.lines.some((l) => (targetSide === 'old' ? l.oldLine : l.newLine) === targetLine)
    )
    if (!hasLineInHunks) {
      state.rangeMode = 'cumulative'
      const cumFiles = await orca.plugin.request(
        'diff.listFiles',
        stripUndefined({
          workspaceId: state.workspaceId,
          sessionId: state.session.id,
          mode: 'cumulative',
          turnId: state.selectedTurnId ?? undefined,
          fromTurnId: state.fromTurnId ?? undefined,
          toTurnId: state.toTurnId ?? undefined
        })
      )
      if (gen !== state.loadGeneration) return
      state.rangeFiles = cumFiles
      await loadSelectedFileDiff(gen)
    }
  }
}

async function loadSelectedFileDiff(expectedGen?: number): Promise<void> {
  const gen = expectedGen ?? ++state.loadGeneration
  if (!state.workspaceId || !state.session || !state.selectedFilePath || state.session.diffCleared) {
    state.fileDiff = null
    return
  }
  // Never blank the canvas with an intermediate loading paint; swap atomically once the new diff arrives.
  try {
    const nextDiff = await orca.plugin.request(
      'diff.getFile',
      stripUndefined({
        workspaceId: state.workspaceId,
        sessionId: state.session.id,
        mode: state.rangeMode,
        filePath: state.selectedFilePath,
        turnId: state.selectedTurnId ?? undefined,
        fromTurnId: state.fromTurnId ?? undefined,
        toTurnId: state.toTurnId ?? undefined
      })
    )
    if (gen !== state.loadGeneration) return
    state.fileDiff = nextDiff
  } catch {
    if (gen !== state.loadGeneration) return
    state.fileDiff = null
  } finally {
    if (gen === state.loadGeneration) {
      state.loadingDiff = false
    }
  }
}

function openLineComposer(
  filePath: string,
  side: DiffSide,
  startLine: number,
  endLine: number,
  snippetLines: string[]
): void {
  hideFloatSelectBtn()
  const lo = Math.min(startLine, endLine)
  const hi = Math.max(startLine, endLine)
  state.composer = {
    scope: 'line',
    filePath,
    side,
    startLine: lo,
    endLine: hi,
    snippetLines,
    tag: 'change',
    body: '',
    showSuggestion: false,
    suggestedCode: snippetLines.join('\n'),
    editingId: null
  }
  renderAll()
  focusComposerWithoutJump()
}

function openFileComposer(filePath: string): void {
  state.composer = {
    scope: 'file',
    filePath,
    side: null,
    startLine: null,
    endLine: null,
    snippetLines: [],
    tag: 'change',
    body: '',
    showSuggestion: false,
    suggestedCode: '',
    editingId: null
  }
  renderAll()
  focusComposerWithoutJump('body')
}

function openTurnComposer(): void {
  state.composer = {
    scope: 'turn',
    filePath: null,
    side: null,
    startLine: null,
    endLine: null,
    snippetLines: [],
    tag: 'change',
    body: '',
    showSuggestion: false,
    suggestedCode: '',
    editingId: null
  }
  renderAll()
  focusComposerWithoutJump('body')
}

async function saveComposer(): Promise<void> {
  const c = state.composer
  if (!c || !state.workspaceId || !state.session) return
  if (c.tag !== 'delete' && !c.body.trim() && !(c.showSuggestion && c.suggestedCode.trim())) {
    showToast(tr().composerNeedContent, 'warn')
    return
  }
  let targetTurnId = state.selectedTurnId ?? state.session.turns[state.session.turns.length - 1]?.id ?? 'baseline'
  if (c.filePath) {
    const selectedTurnObj = state.session.turns.find((item) => item.id === targetTurnId)
    if (!selectedTurnObj?.files.some((f) => f.path === c.filePath)) {
      for (let i = state.session.turns.length - 1; i >= 0; i--) {
        if (state.session.turns[i].files.some((f) => f.path === c.filePath)) {
          targetTurnId = state.session.turns[i].id
          break
        }
      }
    }
  }
  if (c.editingId) {
    await orca.plugin.request('annotation.update', {
      workspaceId: state.workspaceId,
      sessionId: state.session.id,
      annotationId: c.editingId,
      tag: c.tag,
      body: c.body,
      suggestedCode: c.showSuggestion ? c.suggestedCode : null
    })
    showToast(tr().composerUpdated)
  } else {
    const created = await orca.plugin.request('annotation.create', {
      workspaceId: state.workspaceId,
      sessionId: state.session.id,
      turnId: targetTurnId,
      scope: c.scope,
      tag: c.tag,
      body: c.body,
      suggestedCode: c.showSuggestion ? c.suggestedCode : null,
      anchor: {
        filePath: c.filePath,
        side: c.side,
        startLine: c.startLine,
        endLine: c.endLine,
        snippetLines: c.snippetLines,
        snippetHash: null
      }
    })
    state.selectedDraftIds.add(created.id)
    showToast(tr().composerSaved)
  }
  state.composer = null
  state.selectionAnchor = null
  await refreshState(true)
}

function renderComposer(): HTMLElement {
  const lang = currentLang()
  const t = getUiText(lang)
  const tagLabels = TAG_LABELS_BY_LANG[lang]
  const c = state.composer!
  const lineCount =
    c.startLine !== null && c.endLine !== null ? Math.abs(c.endLine - c.startLine) + 1 : 1
  const titleText =
    c.scope === 'turn'
      ? t.composerTitleTurn
      : c.scope === 'file'
        ? t.composerTitleFile(c.filePath ?? '')
        : t.composerTitleLine(
            c.filePath ?? '',
            c.side === 'old',
            c.startLine ?? 0,
            c.endLine ?? c.startLine ?? 0,
            lineCount
          )

  const tagPills = el('div', { className: 'tag-pills' })
  const tagButtons: { value: AnnotationTag; btn: HTMLButtonElement }[] = []
  for (let idx = 0; idx < TAG_ORDER.length; idx++) {
    const tagVal = TAG_ORDER[idx]
    const btn = el('button', {
      className: `tag-pill-btn${c.tag === tagVal ? ' is-active' : ''}`,
      text: `${idx + 1}. ${tagLabels[tagVal]}`,
      title: t.composerAltTagTitle(idx + 1),
      attrs: { type: 'button', 'data-tag': tagVal }
    })
    btn.addEventListener('click', () => {
      applyTagInPlace(tagVal)
    })
    tagButtons.push({ value: tagVal, btn })
    tagPills.append(btn)
  }

  const bodyInput = el('textarea', {
    className: 'textarea-input',
    attrs: {
      'data-role': 'body-input',
      placeholder: c.tag === 'delete' ? t.composerPlaceholderDelete : t.composerPlaceholderBody
    }
  })
  bodyInput.value = c.body
  bodyInput.addEventListener('input', () => {
    c.body = bodyInput.value
  })

  function applyTagInPlace(nextTag: AnnotationTag): void {
    c.tag = nextTag
    for (const item of tagButtons) {
      item.btn.classList.toggle('is-active', item.value === nextTag)
    }
    bodyInput.placeholder =
      nextTag === 'delete' ? tr().composerPlaceholderDelete : tr().composerPlaceholderBody
  }

  const box = el(
    'div',
    { className: 'composer-box' },
    el('div', { className: 'composer-title', text: titleText }),
    tagPills,
    bodyInput
  )

  if (c.scope === 'line' && c.showSuggestion) {
    const sugInput = el('textarea', {
      className: 'textarea-input textarea-code',
      attrs: {
        'data-role': 'suggestion-input',
        rows: String(Math.max(3, c.suggestedCode.split('\n').length + 1))
      }
    })
    sugInput.value = c.suggestedCode
    sugInput.addEventListener('input', () => {
      c.suggestedCode = sugInput.value
    })
    sugInput.addEventListener('keydown', (ev) => {
      if (ev.key === 'Tab') {
        ev.preventDefault()
        const start = sugInput.selectionStart
        const end = sugInput.selectionEnd
        const val = sugInput.value
        if (ev.shiftKey) {
          const lineStart = val.lastIndexOf('\n', start - 1) + 1
          if (val.slice(lineStart, lineStart + 2) === '  ') {
            sugInput.value = val.slice(0, lineStart) + val.slice(lineStart + 2)
            sugInput.selectionStart = Math.max(lineStart, start - 2)
            sugInput.selectionEnd = Math.max(lineStart, end - 2)
            c.suggestedCode = sugInput.value
          }
        } else {
          sugInput.value = val.slice(0, start) + '  ' + val.slice(end)
          sugInput.selectionStart = start + 2
          sugInput.selectionEnd = start + 2
          c.suggestedCode = sugInput.value
        }
      }
    })
    box.append(el('div', { className: 'composer-title', text: t.composerSuggestionTitle }), sugInput)
  }

  box.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') {
      ev.preventDefault()
      ev.stopPropagation()
      cancelComposer()
      return
    }
    if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') {
      ev.preventDefault()
      ev.stopPropagation()
      void saveComposer()
      return
    }
    if ((ev.ctrlKey || ev.metaKey) && ev.shiftKey && ev.key.toLowerCase() === 's') {
      if (c.scope === 'line') {
        ev.preventDefault()
        ev.stopPropagation()
        toggleComposerSuggestion()
      }
      return
    }
    if (ev.altKey && !ev.ctrlKey && !ev.metaKey && ev.key >= '1' && ev.key <= '5') {
      const tagVal = TAG_ORDER[Number(ev.key) - 1]
      if (tagVal) {
        ev.preventDefault()
        ev.stopPropagation()
        applyTagInPlace(tagVal)
      }
    }
  })

  const leftTools = el('div', { className: 'topbar-left' })
  if (c.scope === 'line') {
    const sugToggle = el('button', {
      className: 'btn btn-ghost btn-xs',
      text: c.showSuggestion ? t.composerRemoveSuggestion : t.composerAddSuggestion,
      title: t.composerSugTitle,
      attrs: { type: 'button' }
    })
    sugToggle.addEventListener('click', toggleComposerSuggestion)
    leftTools.append(sugToggle)
  }
  leftTools.append(
    el('span', {
      className: 'composer-hints',
      text: c.scope === 'line' ? t.composerHintsLine : t.composerHintsSimple
    })
  )

  const cancelBtn = el('button', {
    className: 'btn btn-ghost btn-xs',
    text: t.cancel,
    title: t.composerCancelTitle,
    attrs: { type: 'button' }
  })
  cancelBtn.addEventListener('click', cancelComposer)

  const saveBtn = el('button', {
    className: 'btn btn-primary btn-xs',
    text: c.editingId ? t.composerUpdateBtn : t.composerSaveBtn,
    title: t.composerSaveTitle,
    attrs: { type: 'button' }
  })
  saveBtn.addEventListener('click', () => void saveComposer())

  box.append(
    el('div', { className: 'composer-actions' }, leftTools, el('div', { className: 'topbar-right' }, cancelBtn, saveBtn))
  )
  return box
}

function renderAnnotationCard(ann: AnnotationRecord, sess: SessionRecord): HTMLElement {
  const lang = currentLang()
  const t = getUiText(lang)
  const tagLabel = TAG_LABELS_BY_LANG[lang][ann.tag] ?? ann.tag
  const statusLabel = STATUS_LABELS_BY_LANG[lang][ann.status]
  const readOnly = sess.status !== 'active'

  const card = el('div', {
    className: `ann-card${ann.status === 'resolved' ? ' is-resolved' : ''}`,
    attrs: { 'data-ann-id': ann.id }
  })
  const actions = el('div', { className: 'ann-card-actions' })

  if (!readOnly && state.workspaceId) {
    if (ann.status !== 'resolved') {
      const resolveBtn = el('button', { className: 'btn btn-ghost btn-xs', text: t.annMarkResolved, attrs: { type: 'button' } })
      resolveBtn.addEventListener('click', async () => {
        await orca.plugin.request('annotation.update', {
          workspaceId: state.workspaceId!,
          sessionId: sess.id,
          annotationId: ann.id,
          status: 'resolved'
        })
        await refreshState(true)
      })
      actions.append(resolveBtn)
    }

    const editBtn = el('button', { className: 'btn btn-ghost btn-xs', text: t.edit, attrs: { type: 'button' } })
    editBtn.addEventListener('click', () => {
      state.composer = {
        scope: ann.scope,
        filePath: ann.anchor.filePath,
        side: ann.anchor.side,
        startLine: ann.anchor.startLine,
        endLine: ann.anchor.endLine,
        snippetLines: ann.anchor.snippetLines,
        tag: ann.tag,
        body: ann.body,
        showSuggestion: Boolean(ann.suggestedCode),
        suggestedCode: ann.suggestedCode ?? '',
        editingId: ann.id
      }
      renderAll()
    })
    actions.append(editBtn)

    const delBtn = el('button', { className: 'btn btn-ghost btn-xs', text: t.delete, attrs: { type: 'button' } })
    delBtn.addEventListener('click', async () => {
      await orca.plugin.request('annotation.delete', {
        workspaceId: state.workspaceId!,
        sessionId: sess.id,
        annotationId: ann.id
      })
      state.selectedDraftIds.delete(ann.id)
      await refreshState(true)
    })
    actions.append(delBtn)
  }

  const locLabel =
    ann.scope === 'line' && ann.anchor.startLine !== null
      ? `${ann.anchor.side === 'old' ? t.edOldSidePrefix : ''}L${ann.anchor.startLine}${
          ann.anchor.endLine && ann.anchor.endLine !== ann.anchor.startLine ? `-L${ann.anchor.endLine}` : ''
        }`
      : ann.scope === 'file'
        ? t.panelFileScope
        : t.panelTurnScope

  card.append(
    el(
      'div',
      { className: 'ann-card-head' },
      el('span', {
        className: `badge ${ann.tag === 'delete' || ann.tag === 'risk' ? 'badge-del' : 'badge-accent'}`,
        text: tagLabel
      }),
      el('span', { className: 'badge', text: locLabel }),
      el('span', { className: 'badge', text: statusLabel }),
      actions
    )
  )

  if (ann.outdated) {
    const jumpBtn = el('button', {
      className: 'btn btn-ghost btn-xs',
      text: t.annViewTurnBtn(ann.outdated.changedInTurnIndex),
      attrs: { type: 'button' }
    })
    jumpBtn.addEventListener('click', async () => {
      state.rangeMode = 'turn'
      state.selectedTurnId = ann.outdated!.changedInTurnId
      if (ann.anchor.filePath) state.selectedFilePath = ann.anchor.filePath
      await loadRangeFilesAndDiff()
      renderAll()
    })
    card.append(
      el(
        'div',
        { className: 'outdated-banner' },
        el('span', { text: t.annOutdatedText(ann.outdated.changedInTurnIndex) }),
        jumpBtn
      )
    )
  }

  if (ann.tag === 'delete' && !ann.body) {
    card.append(el('div', { className: 'ann-body', text: t.annDeleteBodyFallback }))
  } else if (ann.body) {
    card.append(el('div', { className: 'ann-body', text: ann.body }))
  }

  if (ann.suggestedCode) {
    card.append(el('pre', { className: 'ann-suggestion', text: ann.suggestedCode }))
  }

  return card
}

function appendHighlightedTokens(target: Node, text: string, filePath: string): void {
  const tokens = tokenizeCodeLine(text, filePath)
  for (const tok of tokens) {
    if (tok.kind === 'plain') {
      target.appendChild(document.createTextNode(tok.text))
    } else {
      target.appendChild(el('span', { className: `tok-${tok.kind}`, text: tok.text }))
    }
  }
}

function renderInlineSpans(spans: InlineSpan[], filePath: string, changeClass: string): DocumentFragment {
  const frag = document.createDocumentFragment()
  if (spans.length === 0) {
    frag.append(document.createTextNode(' '))
    return frag
  }
  for (const span of spans) {
    if (span.changed) {
      const mark = el('span', { className: changeClass })
      appendHighlightedTokens(mark, span.text, filePath)
      frag.append(mark)
    } else {
      appendHighlightedTokens(frag, span.text, filePath)
    }
  }
  return frag
}

function renderTopbar(): void {
  const view = state.view
  const sess = state.session

  els.wsName.textContent = view?.workspaceName ?? 'Turn Diff Viewer'
  if (view?.branch) {
    els.branch.textContent = view.branch
    els.branch.hidden = false
  } else {
    els.branch.hidden = true
  }

  if (sess) {
    const t = tr()
    const activeTurn =
      state.rangeMode === 'turn' && state.selectedTurnId
        ? sess.turns.find((item) => item.id === state.selectedTurnId)
        : null
    if (sess.status === 'archived') {
      els.sessionBadge.textContent = `${sess.title} · ${t.archivedReadOnly}`
    } else if (activeTurn) {
      const shortTitle = activeTurn.title.length > 28 ? `${activeTurn.title.slice(0, 28)}…` : activeTurn.title
      els.sessionBadge.textContent = `#${activeTurn.index} ${shortTitle}`
    } else {
      els.sessionBadge.textContent = t.edSessionBadgeTurns(sess.title, sess.turns.length)
    }
    els.sessionBadge.hidden = false
  } else {
    els.sessionBadge.hidden = true
  }

  els.btnSplit.classList.toggle('is-active', state.viewMode === 'split')
  els.btnUnified.classList.toggle('is-active', state.viewMode === 'unified')
  const readOnly = !sess || sess.status !== 'active'
  els.btnTurnComment.disabled = readOnly
  els.btnCheckpoint.disabled = !view?.supported || readOnly

  // Scope bar: only Last turn and Session changes
  els.scopeBar.replaceChildren()
  const scopes: { mode: DiffRangeMode; label: string }[] = [
    { mode: 'turn', label: 'Last turn' },
    { mode: 'cumulative', label: 'Session' }
  ]
  for (const s of scopes) {
    const btn = el('button', {
      className: `seg-btn${state.rangeMode === s.mode ? ' is-active' : ''}`,
      text: s.label,
      attrs: { type: 'button' }
    })
    btn.addEventListener('click', async () => {
      if (state.rangeMode === s.mode) return
      state.rangeMode = s.mode
      syncFocusToWorker()
      await loadRangeFilesAndDiff()
      renderAll()
    })
    els.scopeBar.append(btn)
  }
}

function renderSplitDiffTable(diff: FileDiffPayload, sess: SessionRecord): HTMLElement {
  const filePath = diff.path
  const readOnly = sess.status !== 'active'
  const lineAnns = sess.annotations.filter((a) => a.scope === 'line' && a.anchor.filePath === filePath)
  const allHunkLines: DiffLine[] = diff.hunks.flatMap((h) => h.lines)

  function collectSnippet(side: DiffSide, start: number, end: number): string[] {
    const lo = Math.min(start, end)
    const hi = Math.max(start, end)
    return allHunkLines
      .filter((l) => {
        const n = side === 'old' ? l.oldLine : l.newLine
        return n !== null && n >= lo && n <= hi
      })
      .map((l) => l.content)
  }

  const isLineSelected = (side: DiffSide, lineNum: number | null): boolean =>
    Boolean(
      lineNum !== null &&
        state.composer?.scope === 'line' &&
        state.composer.filePath === filePath &&
        state.composer.side === side &&
        state.composer.startLine !== null &&
        state.composer.endLine !== null &&
        lineNum >= state.composer.startLine &&
        lineNum <= state.composer.endLine
    )

  const startGutterSelection = (side: DiffSide, cell: SplitCell | null, ev: PointerEvent) => {
    if (readOnly || !cell || ev.button !== 0) return
    ev.preventDefault()
    hideFloatSelectBtn()
    if (ev.shiftKey && state.selectionAnchor && state.selectionAnchor.side === side) {
      const snippet = collectSnippet(side, state.selectionAnchor.line, cell.lineNum)
      openLineComposer(filePath, side, state.selectionAnchor.line, cell.lineNum, snippet)
      return
    }
    state.selectionAnchor = { side, line: cell.lineNum }
    activeGutterDrag = {
      filePath,
      side,
      startLine: cell.lineNum,
      endLine: cell.lineNum,
      allHunkLines
    }
    applyDragHighlightToDom(side, cell.lineNum, cell.lineNum)
  }

  const extendGutterSelection = (side: DiffSide, cell: SplitCell | null) => {
    if (!activeGutterDrag || !cell || activeGutterDrag.side !== side) return
    if (activeGutterDrag.endLine === cell.lineNum) return
    activeGutterDrag.endLine = cell.lineNum
    applyDragHighlightToDom(side, activeGutterDrag.startLine, activeGutterDrag.endLine)
  }

  const table = el('table', { className: 'diff-table' })
  const colgroup = el(
    'colgroup',
    undefined,
    el('col', { className: 'col-num' }),
    el('col', { className: 'col-plus' }),
    el('col', { className: 'col-code-half' }),
    el('col', { className: 'col-num' }),
    el('col', { className: 'col-plus' }),
    el('col', { className: 'col-code-half' })
  )
  const tbody = el('tbody')
  table.append(colgroup, tbody)

  for (const hunk of diff.hunks) {
    tbody.append(
      el('tr', { className: 'diff-hunk-row' }, el('td', { text: hunk.header, attrs: { colspan: '6' } }))
    )

    const splitRows = alignHunkToSplitRows(hunk.lines)
    for (const row of splitRows) {
      const tableRow = el('tr')

      const renderHalf = (cell: SplitCell | null, side: DiffSide, isLeft: boolean) => {
        const divider = isLeft ? ' split-divider' : ''
        if (!cell) {
          tableRow.append(
            el('td', { className: 'diff-cell-num cell-empty' }),
            el('td', { className: 'diff-cell-plus cell-empty' }),
            el('td', { className: `diff-cell-code cell-empty${divider}` })
          )
          return
        }

        const kindCls = cell.type === 'del' ? ' cell-del' : cell.type === 'add' ? ' cell-add' : ''
        const selCls = isLineSelected(side, cell.lineNum) ? ' cell-selected' : ''

        const lineAttrs = { 'data-side': side, 'data-line': String(cell.lineNum) }

        const numTd = el('td', {
          className: `diff-cell-num${kindCls}${selCls}`,
          text: String(cell.lineNum),
          attrs: lineAttrs
        })
        numTd.addEventListener('pointerdown', (ev) => startGutterSelection(side, cell, ev))
        numTd.addEventListener('pointerenter', () => extendGutterSelection(side, cell))

        const plusTd = el('td', { className: `diff-cell-plus${kindCls}${selCls}`, attrs: lineAttrs })
        plusTd.addEventListener('pointerenter', () => extendGutterSelection(side, cell))
        if (!readOnly) {
          const t = tr()
          const btn = el('button', {
            className: 'line-comment-trigger',
            text: '+',
            title: t.edGutterTitle,
            attrs: { type: 'button', 'aria-label': t.edGutterAria(side === 'old', cell.lineNum) }
          })
          btn.addEventListener('pointerdown', (ev) => startGutterSelection(side, cell, ev))
          plusTd.append(btn)
        }

        const codeTd = el('td', { className: `diff-cell-code${kindCls}${selCls}${divider}`, attrs: lineAttrs })
        codeTd.addEventListener('pointerenter', () => extendGutterSelection(side, cell))
        const wordCls = side === 'old' ? 'word-del' : 'word-add'
        codeTd.append(renderInlineSpans(cell.spans, filePath, wordCls))

        tableRow.append(numTd, plusTd, codeTd)
      }

      renderHalf(row.left, 'old', true)
      renderHalf(row.right, 'new', false)
      tbody.append(tableRow)

      // Inline annotations & composer anchored to either side of this row
      const matchingAnns = lineAnns.filter((a) => {
        const end = a.anchor.endLine ?? a.anchor.startLine
        if (a.anchor.side === 'old' && row.left && end === row.left.lineNum) return true
        if (a.anchor.side === 'new' && row.right && end === row.right.lineNum) return true
        return false
      })
      const composerHere =
        state.composer?.scope === 'line' &&
        state.composer.filePath === filePath &&
        ((state.composer.side === 'old' && row.left && state.composer.endLine === row.left.lineNum) ||
          (state.composer.side === 'new' && row.right && state.composer.endLine === row.right.lineNum))

      if (matchingAnns.length > 0 || composerHere) {
        const cell = el('td', { className: 'inline-ann-cell', attrs: { colspan: '6' } })
        for (const ann of matchingAnns) cell.append(renderAnnotationCard(ann, sess))
        if (composerHere) cell.append(renderComposer())
        tbody.append(el('tr', undefined, cell))
      }
    }
  }

  return el('div', { className: 'diff-table-wrap' }, table)
}

function renderUnifiedDiffTable(diff: FileDiffPayload, sess: SessionRecord): HTMLElement {
  const filePath = diff.path
  const readOnly = sess.status !== 'active'
  const lineAnns = sess.annotations.filter((a) => a.scope === 'line' && a.anchor.filePath === filePath)
  const allHunkLines: DiffLine[] = diff.hunks.flatMap((h) => h.lines)

  function collectSnippet(side: DiffSide, start: number, end: number): string[] {
    const lo = Math.min(start, end)
    const hi = Math.max(start, end)
    return allHunkLines
      .filter((l) => {
        const n = side === 'old' ? l.oldLine : l.newLine
        return n !== null && n >= lo && n <= hi
      })
      .map((l) => l.content)
  }

  const table = el('table', { className: 'diff-table is-unified' })
  const tbody = el('tbody')
  table.append(tbody)

  for (const hunk of diff.hunks) {
    tbody.append(el('tr', { className: 'diff-hunk-row' }, el('td', { text: hunk.header, attrs: { colspan: '4' } })))

    for (const line of hunk.lines) {
      const side: DiffSide = line.type === 'del' ? 'old' : 'new'
      const lineNum = side === 'old' ? line.oldLine : line.newLine
      const kindCls = line.type === 'add' ? ' cell-add' : line.type === 'del' ? ' cell-del' : ''
      const selCls =
        lineNum !== null &&
        state.composer?.scope === 'line' &&
        state.composer.filePath === filePath &&
        state.composer.side === side &&
        state.composer.startLine !== null &&
        state.composer.endLine !== null &&
        lineNum >= state.composer.startLine &&
        lineNum <= state.composer.endLine
          ? ' cell-selected'
          : ''

      const startGutterSelection = (ev: PointerEvent) => {
        if (readOnly || lineNum === null || ev.button !== 0) return
        ev.preventDefault()
        hideFloatSelectBtn()
        if (ev.shiftKey && state.selectionAnchor && state.selectionAnchor.side === side) {
          const snippet = collectSnippet(side, state.selectionAnchor.line, lineNum)
          openLineComposer(filePath, side, state.selectionAnchor.line, lineNum, snippet)
          return
        }
        state.selectionAnchor = { side, line: lineNum }
        activeGutterDrag = {
          filePath,
          side,
          startLine: lineNum,
          endLine: lineNum,
          allHunkLines
        }
        applyDragHighlightToDom(side, lineNum, lineNum)
      }

      const extendGutterSelection = () => {
        if (!activeGutterDrag || lineNum === null || activeGutterDrag.side !== side) return
        if (activeGutterDrag.endLine === lineNum) return
        activeGutterDrag.endLine = lineNum
        applyDragHighlightToDom(side, activeGutterDrag.startLine, activeGutterDrag.endLine)
      }

      const lineAttrs = lineNum !== null ? { 'data-side': side, 'data-line': String(lineNum) } : undefined

      const oldTd = el('td', { className: `diff-cell-num${kindCls}${selCls}`, text: line.oldLine !== null ? String(line.oldLine) : '', attrs: lineAttrs })
      const newTd = el('td', { className: `diff-cell-num${kindCls}${selCls}`, text: line.newLine !== null ? String(line.newLine) : '', attrs: lineAttrs })
      oldTd.addEventListener('pointerdown', startGutterSelection)
      newTd.addEventListener('pointerdown', startGutterSelection)
      oldTd.addEventListener('pointerenter', extendGutterSelection)
      newTd.addEventListener('pointerenter', extendGutterSelection)

      const plusTd = el('td', { className: `diff-cell-plus${kindCls}${selCls}`, attrs: lineAttrs })
      plusTd.addEventListener('pointerenter', extendGutterSelection)
      if (!readOnly && lineNum !== null) {
        const t = tr()
        const trigger = el('button', {
          className: 'line-comment-trigger',
          text: '+',
          title: t.edGutterTitle,
          attrs: { type: 'button', 'aria-label': t.edGutterAria(side === 'old', lineNum) }
        })
        trigger.addEventListener('pointerdown', startGutterSelection)
        plusTd.append(trigger)
      }

      const prefix = line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' '
      const codeTd = el('td', { className: `diff-cell-code${kindCls}${selCls}`, attrs: lineAttrs })
      codeTd.addEventListener('pointerenter', extendGutterSelection)
      codeTd.append(document.createTextNode(prefix))
      appendHighlightedTokens(codeTd, line.content, filePath)

      tbody.append(el('tr', undefined, oldTd, newTd, plusTd, codeTd))

      const matchingAnns = lineAnns.filter((a) => a.anchor.side === side && (a.anchor.endLine ?? a.anchor.startLine) === lineNum)
      const composerHere =
        state.composer?.scope === 'line' &&
        state.composer.filePath === filePath &&
        state.composer.side === side &&
        state.composer.endLine === lineNum

      if (matchingAnns.length > 0 || composerHere) {
        const cell = el('td', { className: 'inline-ann-cell', attrs: { colspan: '4' } })
        for (const ann of matchingAnns) cell.append(renderAnnotationCard(ann, sess))
        if (composerHere) cell.append(renderComposer())
        tbody.append(el('tr', undefined, cell))
      }
    }
  }

  return el('div', { className: 'diff-table-wrap' }, table)
}

let pendingScrollTimer: ReturnType<typeof setTimeout> | null = null

function scrollToPendingTarget(retries = 12): void {
  const target = state.pendingScrollTarget
  if (!target) return
  if (pendingScrollTimer) {
    clearTimeout(pendingScrollTimer)
    pendingScrollTimer = null
  }

  requestAnimationFrame(() => {
    const activeTarget = state.pendingScrollTarget
    if (!activeTarget) return

    if (els.canvas.clientHeight === 0) {
      if (retries > 0) {
        pendingScrollTimer = setTimeout(() => scrollToPendingTarget(retries - 1), 60)
      }
      return
    }

    let domTarget: HTMLElement | null = null
    if (activeTarget.annotationId) {
      const cards = els.canvas.querySelectorAll<HTMLElement>('.ann-card[data-ann-id]')
      for (const card of cards) {
        if (card.getAttribute('data-ann-id') === activeTarget.annotationId) {
          domTarget = card
          break
        }
      }
    }

    if (!domTarget && activeTarget.side && activeTarget.line !== null) {
      domTarget = els.canvas.querySelector<HTMLElement>(
        `[data-side="${activeTarget.side}"][data-line="${activeTarget.line}"]`
      )
      if (!domTarget) {
        // Fallback to the closest visible line on the same side when line shifted
        const sameSideCells = els.canvas.querySelectorAll<HTMLElement>(`[data-side="${activeTarget.side}"][data-line]`)
        let bestDist = Infinity
        for (const cell of sameSideCells) {
          const n = Number(cell.getAttribute('data-line'))
          const dist = Math.abs(n - activeTarget.line)
          if (Number.isFinite(dist) && dist < bestDist) {
            bestDist = dist
            domTarget = cell
          }
        }
      }
    }

    state.pendingScrollTarget = null
    if (!domTarget) return

    const canvasRect = els.canvas.getBoundingClientRect()
    const targetRect = domTarget.getBoundingClientRect()
    const currentTop = els.canvas.scrollTop
    const desiredOffset = Math.max(56, Math.round(els.canvas.clientHeight * 0.32))
    const nextTop = Math.max(0, Math.round(targetRect.top - canvasRect.top + currentTop - desiredOffset))
    els.canvas.scrollTo({ top: nextTop, behavior: 'smooth' })

    const flashEl = domTarget.classList.contains('ann-card')
      ? domTarget
      : (domTarget.closest('tr') ?? domTarget)
    flashEl.classList.remove('is-ann-flash')
    void flashEl.offsetWidth
    flashEl.classList.add('is-ann-flash')
    setTimeout(() => {
      flashEl.classList.remove('is-ann-flash')
    }, 1200)
  })
}

function renderCanvas(): void {
  const nextFileKey = getCurrentFileKey()
  const isSameFile = nextFileKey !== null && nextFileKey === state.renderedFileKey
  const prevScrollTop = isSameFile ? els.canvas.scrollTop : 0
  if (!isSameFile) {
    hideFloatSelectBtn()
    state.renderedFileKey = nextFileKey
    state.manuallyUnviewedFile = null
  }

  els.canvas.replaceChildren()
  const t = tr()
  const view = state.view
  const sess = state.session

  if (!view || !view.supported) {
    els.canvas.append(el('div', { className: 'empty-box', text: view?.unsupportedReason ?? t.loadingWorkspace }))
    return
  }

  if (!sess) {
    els.canvas.append(el('div', { className: 'empty-box', text: t.edNoActiveSession }))
    return
  }

  const readOnly = sess.status !== 'active'

  // Turn-level annotations strip
  const turnAnns = sess.annotations.filter(
    (a) => a.scope === 'turn' && (!state.selectedTurnId || a.turnId === state.selectedTurnId)
  )
  if (turnAnns.length > 0 || state.composer?.scope === 'turn') {
    const strip = el('div', { className: 'canvas-ann-strip' })
    for (const a of turnAnns) strip.append(renderAnnotationCard(a, sess))
    if (state.composer?.scope === 'turn') strip.append(renderComposer())
    els.canvas.append(strip)
  }

  if (!state.selectedFilePath) {
    els.canvas.append(
      el('div', {
        className: 'empty-box',
        text: sess.turns.length === 0 ? t.edNoTurnsCanvas : t.edNoFilesInScope
      })
    )
    scrollToPendingTarget()
    return
  }

  const filePath = state.selectedFilePath
  const files = state.rangeFiles?.files ?? []
  const fileIndex = files.findIndex((f) => f.path === filePath)
  const fileSummary = fileIndex >= 0 ? files[fileIndex] : undefined
  const isViewed = Boolean(sess.viewedFiles[filePath])

  const viewedCb = el('input', { attrs: { type: 'checkbox', 'data-role': 'viewed-checkbox' } })
  viewedCb.checked = isViewed
  viewedCb.addEventListener('change', async () => {
    if (!state.workspaceId) return
    if (!viewedCb.checked) {
      state.manuallyUnviewedFile = filePath
    } else if (state.manuallyUnviewedFile === filePath) {
      state.manuallyUnviewedFile = null
    }
    const turnId = state.selectedTurnId ?? sess.turns[sess.turns.length - 1]?.id ?? 'baseline'
    await orca.plugin.request('file.toggleViewed', {
      workspaceId: state.workspaceId,
      sessionId: sess.id,
      filePath,
      viewed: viewedCb.checked,
      turnId,
      fileHash: fileSummary?.fileHash ?? null
    })
    if (viewedCb.checked) {
      sess.viewedFiles[filePath] = { viewedAtTurnId: turnId, viewedFileHash: fileSummary?.fileHash ?? null, viewedAt: Date.now() }
    } else {
      delete sess.viewedFiles[filePath]
    }
    renderAll()
  })

  const openSourceBtn = el('button', { className: 'btn btn-ghost btn-xs', text: t.edOpenSourceBtn, attrs: { type: 'button' } })
  openSourceBtn.addEventListener('click', async () => {
    if (!state.workspaceId) return
    await orca.plugin.request('file.openInEditor', { workspaceId: state.workspaceId, filePath })
  })

  const fileNav = el('div', { className: 'file-nav-group' })
  if (files.length > 1 && fileIndex >= 0) {
    const prevBtn = el('button', {
      className: 'btn btn-ghost btn-xs',
      text: t.edPrevFileBtn,
      title: t.edPrevFileTitle,
      attrs: { type: 'button' }
    })
    prevBtn.disabled = fileIndex <= 0
    prevBtn.addEventListener('click', () => void navigateFileByDelta(-1))

    const nextBtn = el('button', {
      className: 'btn btn-ghost btn-xs',
      text: t.edNextFileBtn,
      title: t.edNextFileTitle,
      attrs: { type: 'button' }
    })
    nextBtn.disabled = fileIndex >= files.length - 1
    nextBtn.addEventListener('click', () => void navigateFileByDelta(1))

    fileNav.append(
      prevBtn,
      el('span', { className: 'file-nav-index', text: `${fileIndex + 1}/${files.length}` }),
      nextBtn
    )
  }

  const barRight = el(
    'div',
    { className: 'topbar-right' },
    fileNav,
    el('label', { className: 'check-toggle', title: t.edViewedTitle }, viewedCb, t.viewed)
  )
  if (!readOnly) {
    const fileAnnBtn = el('button', { className: 'btn btn-ghost btn-xs', text: t.edFileCommentBtn, attrs: { type: 'button' } })
    fileAnnBtn.addEventListener('click', () => openFileComposer(filePath))
    barRight.append(fileAnnBtn)
  }
  barRight.append(openSourceBtn)

  els.canvas.append(
    el(
      'div',
      { className: 'canvas-file-bar' },
      el(
        'div',
        { className: 'canvas-file-path', title: filePath },
        el('span', { text: filePath }),
        fileSummary ? el('span', { className: 'stat-add', text: `+${fileSummary.additions}` }) : null,
        fileSummary ? el('span', { className: 'stat-del', text: `-${fileSummary.deletions}` }) : null
      ),
      barRight
    )
  )

  // File-level annotations strip
  const fileAnns = sess.annotations.filter((a) => a.scope === 'file' && a.anchor.filePath === filePath)
  if (fileAnns.length > 0 || (state.composer?.scope === 'file' && state.composer.filePath === filePath)) {
    const strip = el('div', { className: 'canvas-ann-strip' })
    for (const a of fileAnns) strip.append(renderAnnotationCard(a, sess))
    if (state.composer?.scope === 'file' && state.composer.filePath === filePath) strip.append(renderComposer())
    els.canvas.append(strip)
  }

  if (sess.diffCleared) {
    els.canvas.append(
      el('div', {
        className: 'empty-box',
        text: t.edArchivedDiffCleared
      })
    )
    const preserved = sess.annotations.filter((a) => a.scope === 'line' && a.anchor.filePath === filePath)
    if (preserved.length > 0) {
      const strip = el('div', { className: 'canvas-ann-strip' })
      for (const a of preserved) {
        const c = renderAnnotationCard(a, sess)
        if (a.anchor.snippetLines.length > 0) {
          c.prepend(el('pre', { className: 'ann-suggestion', text: a.anchor.snippetLines.join('\n') }))
        }
        strip.append(c)
      }
      els.canvas.append(strip)
    }
    scrollToPendingTarget()
    return
  }

  if (state.loadingDiff) {
    els.canvas.append(el('div', { className: 'empty-box', text: t.loadingDiff }))
    return
  }

  const diff = state.fileDiff
  if (!diff) {
    els.canvas.append(el('div', { className: 'empty-box', text: t.edNoDiffContent }))
    return
  }

  if (diff.binary) {
    els.canvas.append(el('div', { className: 'empty-box', text: t.edBinarySkipped(formatBytes(diff.size)) }))
    return
  }

  if (diff.tooLarge) {
    els.canvas.append(el('div', { className: 'empty-box', text: t.edTooLargeSkipped(formatBytes(diff.size)) }))
    return
  }

  if (diff.hunks.length === 0) {
    els.canvas.append(el('div', { className: 'empty-box', text: t.edNoTextDiffInScope }))
    return
  }

  els.canvas.append(
    state.viewMode === 'split' ? renderSplitDiffTable(diff, sess) : renderUnifiedDiffTable(diff, sess)
  )

  if (diff.truncated) {
    els.canvas.append(
      el('div', {
        className: 'empty-box',
        text: t.edDiffTruncated
      })
    )
  }

  if (isSameFile) {
    els.canvas.scrollTop = prevScrollTop
  } else {
    els.canvas.scrollTop = 0
  }
  scrollToPendingTarget()
}

async function handleSubmit(
  mode: 'request-changes' | 'approve',
  opts?: { forceWhileWorking?: boolean; copyOnly?: boolean }
): Promise<void> {
  if (!state.workspaceId || !state.session || state.session.status !== 'active') return
  let res: Awaited<ReturnType<typeof orca.plugin.request<'review.submit'>>>
  try {
    res = await orca.plugin.request(
      'review.submit',
      stripUndefined({
        workspaceId: state.workspaceId,
        sessionId: state.session.id,
        mode,
        turnId: state.selectedTurnId ?? undefined,
        annotationIds: Array.from(state.selectedDraftIds),
        approvalNote: state.approvalNote,
        terminalId: state.selectedTerminalId || undefined,
        forceWhileWorking: opts?.forceWhileWorking,
        copyOnly: opts?.copyOnly
      })
    )
  } catch (err) {
    showToast(
      `${tr().footerSendFailedFallback}: ${err instanceof Error ? err.message : String(err)}`,
      'error'
    )
    return
  }

  if (!res.ok) {
    if (
      res.errorCode === 'terminal_closed' ||
      res.errorCode === 'agent_working' ||
      (res.errorCode === 'send_failed' && res.prompt)
    ) {
      state.guardrail = {
        code: res.errorCode,
        message: res.errorMessage ?? tr().footerSendBlockedFallback,
        prompt: res.prompt,
        mode
      }
      renderFooter()
      return
    }
    showToast(res.errorMessage ?? tr().footerSendFailedFallback, 'error')
    return
  }

  state.guardrail = null
  state.approvalNote = ''
  if (opts?.copyOnly) {
    await copyToClipboard(res.prompt)
  } else if (mode === 'approve') {
    showToast(
      res.sentCount > 0 || res.prompt.includes('Approved with Notes')
        ? tr().footerApprovedWithNotesDone
        : tr().footerApprovedDone
    )
  } else {
    showToast(tr().footerSentDone(res.sentCount))
  }
  await refreshState(true)
}

function renderFooter(): void {
  const lang = currentLang()
  const t = getUiText(lang)
  const tagLabels = TAG_LABELS_BY_LANG[lang]
  const view = state.view
  const sess = state.session
  els.footer.replaceChildren()
  if (!view || !sess || sess.status !== 'active') {
    els.footer.hidden = true
    return
  }
  els.footer.hidden = false
  const drafts = sess.annotations.filter((a) => a.status === 'draft')

  if (state.guardrail) {
    const g = state.guardrail
    const actions = el('div', { className: 'topbar-right' })
    const copyBtn = el('button', { className: 'btn btn-secondary btn-xs', text: t.footerCopyPromptBtn, attrs: { type: 'button' } })
    copyBtn.addEventListener('click', async () => {
      await copyToClipboard(g.prompt)
      state.guardrail = null
      renderFooter()
    })
    actions.append(copyBtn)
    if (g.code === 'agent_working') {
      const forceBtn = el('button', { className: 'btn btn-primary btn-xs', text: t.footerForceSendBtn, attrs: { type: 'button' } })
      forceBtn.addEventListener('click', () => void handleSubmit(g.mode, { forceWhileWorking: true }))
      actions.append(forceBtn)
    }
    const dismissBtn = el('button', { className: 'btn btn-ghost btn-xs', text: t.close, attrs: { type: 'button' } })
    dismissBtn.addEventListener('click', () => {
      state.guardrail = null
      renderFooter()
    })
    actions.append(dismissBtn)
    els.footer.append(el('div', { className: 'guardrail-box' }, el('span', { text: g.message }), actions))
  }

  if (state.drawerOpen && drafts.length > 0) {
    const list = el('div', { className: 'drawer-list' })
    for (const d of drafts) {
      const cb = el('input', { attrs: { type: 'checkbox' } })
      cb.checked = state.selectedDraftIds.has(d.id)
      cb.addEventListener('change', () => {
        if (cb.checked) state.selectedDraftIds.add(d.id)
        else state.selectedDraftIds.delete(d.id)
        renderFooter()
      })
      const loc = d.scope === 'turn' ? t.panelTurnScope : `${d.anchor.filePath}${d.anchor.startLine ? `:${d.anchor.startLine}` : ''}`
      list.append(
        el(
          'label',
          { className: 'drawer-item' },
          cb,
          el('span', { text: `[${tagLabels[d.tag] ?? d.tag}] ${loc} — ${d.body || tagLabels.delete}` })
        )
      )
    }
    els.footer.append(list)
  }

  const drawerToggle = el('button', {
    className: 'btn btn-ghost btn-xs',
    text: t.footerPendingToggle(state.drawerOpen, state.selectedDraftIds.size, drafts.length),
    attrs: { type: 'button' }
  })
  drawerToggle.addEventListener('click', () => {
    state.drawerOpen = !state.drawerOpen
    renderFooter()
  })

  const termSel = el('select', { className: 'select-input', attrs: { 'aria-label': t.footerTerminalAria } })
  if (view.liveAgents.length === 0) {
    termSel.append(el('option', { text: t.footerNoTerminals, attrs: { value: '' } }))
  } else {
    for (const a of view.liveAgents) {
      const opt = el('option', { text: `${a.title} (${a.state})`, attrs: { value: a.terminalId } })
      if (a.terminalId === state.selectedTerminalId) opt.selected = true
      termSel.append(opt)
    }
  }
  termSel.addEventListener('change', () => {
    state.selectedTerminalId = termSel.value
  })

  const noteInput = el('input', {
    className: 'text-input note-input',
    attrs: { type: 'text', placeholder: t.footerApproveNotePlaceholder }
  })
  noteInput.value = state.approvalNote
  noteInput.addEventListener('input', () => {
    state.approvalNote = noteInput.value
  })

  const sendReqBtn = el('button', {
    className: 'btn btn-primary btn-xs',
    text: t.footerSendChanges(state.selectedDraftIds.size),
    title: t.footerSendChangesTitle,
    attrs: { type: 'button' }
  })
  sendReqBtn.disabled = state.selectedDraftIds.size === 0
  sendReqBtn.addEventListener('click', () => void handleSubmit('request-changes'))

  const approveLabel =
    state.approvalNote.trim() || state.selectedDraftIds.size > 0 ? t.footerApproveWithNotes : t.footerApprove
  const approveBtn = el('button', {
    className: 'btn btn-approve',
    text: `✓ ${approveLabel}`,
    attrs: { type: 'button' }
  })
  approveBtn.addEventListener('click', () => void handleSubmit('approve'))

  const copyBtn = el('button', {
    className: 'btn btn-ghost btn-xs',
    text: t.footerCopyPrompt,
    attrs: { type: 'button' }
  })
  copyBtn.addEventListener('click', async () => {
    const mode = state.selectedDraftIds.size > 0 ? 'request-changes' : 'approve'
    const { prompt } = await orca.plugin.request('review.buildPrompt', {
      workspaceId: state.workspaceId!,
      sessionId: sess.id,
      mode,
      annotationIds: Array.from(state.selectedDraftIds),
      approvalNote: state.approvalNote
    })
    await copyToClipboard(prompt)
  })

  els.footer.append(
    el('div', { className: 'footer-bar-row' }, drawerToggle, termSel, noteInput, sendReqBtn, approveBtn, copyBtn)
  )
}

function renderAll(): void {
  syncStaticI18n()
  renderTopbar()
  renderCanvas()
  renderFooter()
}

// --- Wiring ---

function setViewMode(nextMode: DiffViewMode): void {
  if (state.viewMode === nextMode) return
  state.viewMode = nextMode
  renderAll()
  syncFocusToWorker()
  void orca.settings.set('defaultDiffViewMode', nextMode).catch(() => {})
}

els.btnSplit.addEventListener('click', () => {
  setViewMode('split')
})

els.btnUnified.addEventListener('click', () => {
  setViewMode('unified')
})

els.btnTurnComment.addEventListener('click', openTurnComposer)

els.btnCheckpoint.addEventListener('click', async () => {
  if (!state.workspaceId) return
  const res = await orca.plugin.request('turn.captureCheckpoint', { workspaceId: state.workspaceId })
  if (res.captured) {
    showToast(tr().checkpointCaptured)
    await refreshState(false)
  } else {
    showToast(res.reason ?? tr().checkpointNoChanges, 'warn')
  }
})

window.addEventListener('pointerup', () => {
  if (!activeGutterDrag) return
  const drag = activeGutterDrag
  activeGutterDrag = null
  const snippet = collectSnippetFromLines(drag.allHunkLines, drag.side, drag.startLine, drag.endLine)
  openLineComposer(drag.filePath, drag.side, drag.startLine, drag.endLine, snippet)
})

function findCodeCellFromNode(node: Node | null): HTMLElement | null {
  let cur: Node | null = node
  while (cur) {
    if (cur instanceof HTMLElement && cur.classList.contains('diff-cell-code') && cur.hasAttribute('data-side')) {
      return cur
    }
    cur = cur.parentNode
  }
  return null
}

els.canvas.addEventListener('mouseup', (ev) => {
  if (activeGutterDrag) return
  const sess = state.session
  const diff = state.fileDiff
  if (!sess || sess.status !== 'active' || !diff) {
    hideFloatSelectBtn()
    return
  }

  const sel = window.getSelection()
  if (!sel || sel.isCollapsed || !sel.toString().trim()) {
    hideFloatSelectBtn()
    return
  }

  const startCell = findCodeCellFromNode(sel.anchorNode)
  const endCell = findCodeCellFromNode(sel.focusNode)
  if (!startCell || !endCell) {
    hideFloatSelectBtn()
    return
  }

  const sideA = startCell.getAttribute('data-side') as DiffSide | null
  const sideB = endCell.getAttribute('data-side') as DiffSide | null
  if (!sideA || sideA !== sideB) {
    hideFloatSelectBtn()
    return
  }

  const lineA = Number(startCell.getAttribute('data-line'))
  const lineB = Number(endCell.getAttribute('data-line'))
  if (!Number.isFinite(lineA) || !Number.isFinite(lineB)) {
    hideFloatSelectBtn()
    return
  }

  const lo = Math.min(lineA, lineB)
  const hi = Math.max(lineA, lineB)
  const count = hi - lo + 1
  const label =
    count > 1 ? tr().edFloatSelectMulti(lo, hi, count) : tr().edFloatSelectSingle(lo)

  hideFloatSelectBtn()
  const btn = el('button', {
    className: 'selection-float-btn',
    text: label,
    attrs: { type: 'button' }
  })
  const x = Math.min(window.innerWidth - 190, Math.max(12, ev.clientX + 10))
  const y = Math.min(window.innerHeight - 90, Math.max(48, ev.clientY - 34))
  btn.style.left = `${x}px`
  btn.style.top = `${y}px`
  btn.addEventListener('mousedown', (e) => e.preventDefault())
  btn.addEventListener('click', (e) => {
    e.stopPropagation()
    const allLines = diff.hunks.flatMap((h) => h.lines)
    const snippet = collectSnippetFromLines(allLines, sideA, lo, hi)
    window.getSelection()?.removeAllRanges()
    openLineComposer(diff.path, sideA, lo, hi, snippet)
  })
  document.body.append(btn)
  floatSelectBtn = btn
})

document.addEventListener('mousedown', (ev) => {
  if (floatSelectBtn && ev.target !== floatSelectBtn) {
    hideFloatSelectBtn()
  }
})

document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape') {
    hideFloatSelectBtn()
    if (state.composer) {
      ev.preventDefault()
      cancelComposer()
    }
    return
  }

  // Global submit shortcut: Ctrl/Cmd + Shift + Enter (when composer is closed)
  if ((ev.ctrlKey || ev.metaKey) && ev.shiftKey && ev.key === 'Enter') {
    if (!state.composer && state.session?.status === 'active' && state.selectedDraftIds.size > 0) {
      ev.preventDefault()
      void handleSubmit('request-changes')
    }
    return
  }

  // Navigation shortcuts only run when focus is NOT in an input / textarea / select
  if (isEditableElement(ev.target)) return
  if (ev.ctrlKey || ev.metaKey || ev.altKey) return

  if (ev.key === '[') {
    ev.preventDefault()
    void navigateFileByDelta(-1)
  } else if (ev.key === ']') {
    ev.preventDefault()
    void navigateFileByDelta(1)
  } else if (ev.key === 'j' || ev.key === 'J') {
    ev.preventDefault()
    jumpToHunk('prev')
  } else if (ev.key === 'l' || ev.key === 'L') {
    ev.preventDefault()
    jumpToHunk('next')
  } else if (ev.key === 'v' || ev.key === 'V') {
    ev.preventDefault()
    void toggleCurrentFileViewed()
  }
})

orca.plugin.on('viewer.focus', (payload) => {
  if (state.workspaceId && payload.workspaceId !== state.workspaceId) return
  if (!state.bootstrapped) {
    if (!state.pendingFocus || (payload.seq ?? 0) >= (state.pendingFocus.seq ?? 0)) {
      state.pendingFocus = payload
    }
    return
  }
  void hydrateFromFocus(payload, true)
})

orca.settings.onDidChange(({ key }) => {
  if (key === 'defaultDiffViewMode') {
    void orca.settings
      .get('defaultDiffViewMode')
      .then((val) => {
        const next: DiffViewMode = val === 'unified' ? 'unified' : 'split'
        if (state.viewMode !== next) {
          state.viewMode = next
          renderAll()
        }
      })
      .catch(() => {})
  } else if (key === 'autoMarkViewedOnSwitch') {
    void orca.settings
      .get('autoMarkViewedOnSwitch')
      .then((val) => {
        if (state.view) {
          state.view.settings.autoMarkViewedOnSwitch = Boolean(val)
        }
      })
      .catch(() => {})
  }
})

orca.plugin.on('state.changed', (payload) => {
  // Never let a background state.changed event hijack initial bootstrap before viewerFocus is applied.
  if (!state.bootstrapped) return
  if (!payload.workspaceId || !state.workspaceId || payload.workspaceId === state.workspaceId) {
    void refreshState(true)
  }
})

orca.on('editor.typography.changed', (typo) => {
  applyTypography(typo)
})

orca.on('theme', () => {
  // CSS tokens update automatically
})

function bootstrap(): void {
  syncStaticI18n()
  // Subscribe synchronously once: the pointer file only holds `{ workspaceId }`,
  // and `workspace.getState` returns `viewerFocus` atomically in a single RPC
  // so fresh-tab open lands directly on the clicked checkpoint with zero flicker.
  if (orca.document) {
    let boundWorkspaceId: string | null = null
    orca.document.onDidChange((doc) => {
      if (doc.content.kind !== 'text' || !doc.content.text.trim()) {
        return
      }
      let docWsId: string | null = null
      let legacyFocus: Partial<ViewerFocusPayload> | null = null
      if (doc.content.text.trim().startsWith('{')) {
        try {
          const parsed = JSON.parse(doc.content.text) as Partial<ViewerFocusPayload>
          docWsId = parsed.workspaceId ?? null
          if (parsed.sessionId || parsed.turnId) {
            legacyFocus = parsed
          }
        } catch {
          // ignore malformed pointer JSON
        }
      }

      if (boundWorkspaceId !== null && docWsId === boundWorkspaceId) {
        return
      }
      boundWorkspaceId = docWsId ?? '__default__'
      if (docWsId) state.workspaceId = docWsId
      if (legacyFocus) {
        applyFocusFields(legacyFocus, false)
      }
      void refreshState(true, { applyServerFocus: true })
    })
  } else {
    void refreshState(true, { applyServerFocus: true })
  }

  if (orca.host.has('editor.readTypography')) {
    void orca.host
      .call('editor.readTypography', {})
      .then((typo) => applyTypography(typo))
      .catch(() => {})
  }
}

bootstrap()
