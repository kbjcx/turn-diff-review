import type {
  AnnotationRecord,
  ArchiveMode,
  DiffRangeMode,
  DiffSide,
  SessionRecord,
  TurnRecord,
  WorkspaceSnapshotView
} from '../src/types'
import '../src/protocol'
import {
  formatRelativeTime,
  getUiText,
  resolveUiLang,
  TAG_LABELS_BY_LANG,
  type UiLang
} from '../src/core/i18n'

function currentLang(): UiLang {
  return resolveUiLang(orca.locale)
}

function tr() {
  return getUiText(currentLang())
}

let lastAppliedLang: UiLang | null = null

type SidebarState = {
  view: WorkspaceSnapshotView | null
  activeTab: 'active' | 'archived'
  selectedTurnId: string | null
  selectedFilePath: string | null
  manuallyUnviewedFile: string | null
}

const state: SidebarState = {
  view: null,
  activeTab: 'active',
  selectedTurnId: null,
  selectedFilePath: null,
  manuallyUnviewedFile: null
}

const els = {
  workspaceName: document.getElementById('workspace-name')!,
  workspaceBranch: document.getElementById('workspace-branch')!,
  btnCheckpoint: document.getElementById('btn-checkpoint') as HTMLButtonElement,
  btnArchive: document.getElementById('btn-archive') as HTMLButtonElement,
  tabActive: document.getElementById('tab-active') as HTMLButtonElement,
  tabActiveLabel: document.getElementById('tab-active-label')!,
  tabArchived: document.getElementById('tab-archived') as HTMLButtonElement,
  tabArchivedLabel: document.getElementById('tab-archived-label')!,
  archivedCount: document.getElementById('archived-count')!,
  cacheSizeLabel: document.getElementById('cache-size-label')!,
  toastBanner: document.getElementById('toast-banner')!,
  mainContent: document.getElementById('main-content')!,
  initialLoading: document.getElementById('initial-loading'),
  archiveDialog: document.getElementById('archive-dialog') as HTMLDialogElement,
  archiveDialogTitle: document.getElementById('archive-dialog-title')!,
  archiveStats: document.getElementById('archive-dialog-stats')!,
  archiveWarning: document.getElementById('archive-dialog-warning')!,
  archiveTitleLabel: document.getElementById('archive-title-label')!,
  archiveTitleInput: document.getElementById('archive-title-input') as HTMLInputElement,
  archiveLegend: document.getElementById('archive-legend')!,
  archiveModeClearTitle: document.getElementById('archive-mode-clear-title')!,
  archiveModeClearDesc: document.getElementById('archive-mode-clear-desc')!,
  archiveModeKeepTitle: document.getElementById('archive-mode-keep-title')!,
  archiveModeKeepDesc: document.getElementById('archive-mode-keep-desc')!,
  archiveModeDeleteTitle: document.getElementById('archive-mode-delete-title')!,
  archiveModeDeleteDesc: document.getElementById('archive-mode-delete-desc')!,
  archiveCancelBtn: document.getElementById('archive-cancel-btn') as HTMLButtonElement,
  archiveConfirmBtn: document.getElementById('archive-confirm-btn') as HTMLButtonElement
}

function syncStaticI18n(): void {
  const lang = currentLang()
  if (lang === lastAppliedLang) return
  lastAppliedLang = lang
  const t = getUiText(lang)
  document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en'

  els.btnCheckpoint.textContent = t.panelCheckpointBtn
  els.btnCheckpoint.title = t.panelCheckpointTitle
  els.btnArchive.textContent = t.panelArchiveBtn
  els.btnArchive.title = t.panelArchiveTitle
  els.tabActiveLabel.textContent = t.panelTabActive
  els.tabArchivedLabel.textContent = t.panelTabArchived
  if (els.initialLoading && els.initialLoading.isConnected) {
    els.initialLoading.textContent = t.loading
  }

  els.archiveDialogTitle.textContent = t.archiveDialogTitle
  els.archiveTitleLabel.textContent = t.archiveTitleLabel
  els.archiveTitleInput.placeholder = t.archiveTitlePlaceholder
  els.archiveLegend.textContent = t.archiveLegend
  els.archiveModeClearTitle.textContent = t.archiveModeClearTitle
  els.archiveModeClearDesc.textContent = t.archiveModeClearDesc
  els.archiveModeKeepTitle.textContent = t.archiveModeKeepTitle
  els.archiveModeKeepDesc.textContent = t.archiveModeKeepDesc
  els.archiveModeDeleteTitle.textContent = t.archiveModeDeleteTitle
  els.archiveModeDeleteDesc.textContent = t.archiveModeDeleteDesc
  els.archiveCancelBtn.textContent = t.cancel
  els.archiveConfirmBtn.textContent = t.archiveConfirmBtn
}

let toastTimer: ReturnType<typeof setTimeout> | null = null
let clearDraftsConfirming = false
let clearDraftsTimer: ReturnType<typeof setTimeout> | null = null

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
  els.toastBanner.textContent = message
  els.toastBanner.className = `toast-banner${kind === 'warn' ? ' is-warn' : kind === 'error' ? ' is-error' : ''}`
  els.toastBanner.hidden = false
  toastTimer = setTimeout(() => {
    els.toastBanner.hidden = true
  }, 4000)
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function formatTimeShort(ts: number): string {
  return formatRelativeTime(ts, currentLang())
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

async function openInDiffTab(params: {
  sessionId?: string
  mode?: DiffRangeMode
  turnId?: string | null
  filePath?: string | null
  annotationId?: string | null
  side?: DiffSide | null
  line?: number | null
}): Promise<void> {
  const view = state.view
  const wsId = view?.workspaceId
  const sessionId = params.sessionId ?? view?.activeSession?.id
  if (!wsId || !sessionId) return

  try {
    await orca.plugin.request('diff.openInTab', {
      workspaceId: wsId,
      sessionId,
      mode: params.mode ?? 'turn',
      turnId: params.turnId ?? state.selectedTurnId,
      filePath: params.filePath ?? null,
      annotationId: params.annotationId ?? null,
      side: params.side ?? null,
      line: params.line ?? null
    })
  } catch (err) {
    showToast(tr().openTabFailed(err instanceof Error ? err.message : String(err)), 'error')
  }
}

async function refreshWorkspaceState(preserveTurn = true): Promise<void> {
  try {
    const view = await orca.plugin.request('workspace.getState', stripUndefined({ locale: orca.locale }))
    state.view = view
    const active = view.activeSession
    if (active) {
      if (
        !preserveTurn ||
        !state.selectedTurnId ||
        !active.turns.some((t) => t.id === state.selectedTurnId)
      ) {
        state.selectedTurnId = active.turns[active.turns.length - 1]?.id ?? null
      }
    } else {
      state.selectedTurnId = null
    }
    renderAll()
  } catch (err) {
    showToast(tr().loadFailed(err instanceof Error ? err.message : String(err)), 'error')
  }
}

function renderSummaryStrip(sess: SessionRecord): HTMLElement {
  const t = tr()
  const uniqueFiles = new Set<string>()
  let totalAdd = 0
  let totalDel = 0
  for (const turn of sess.turns) {
    totalAdd += turn.totalAdditions
    totalDel += turn.totalDeletions
    for (const f of turn.files) uniqueFiles.add(f.path)
  }
  const drafts = sess.annotations.filter((a) => a.status === 'draft').length
  const outdated = sess.annotations.filter((a) => a.outdated !== null).length

  const sessionDiffBtn = el('button', {
    className: 'btn btn-ghost btn-xs',
    text: t.panelSessionBtn,
    title: t.panelSessionBtnTitle,
    attrs: { type: 'button' }
  })
  sessionDiffBtn.disabled = sess.turns.length === 0
  sessionDiffBtn.addEventListener('click', () => {
    void openInDiffTab({ mode: 'cumulative' })
  })

  return el(
    'div',
    { className: 'summary-strip' },
    el(
      'div',
      { className: 'summary-stats' },
      el('strong', { text: t.panelTurnsCount(sess.turns.length) }),
      el('span', { text: t.panelFilesCount(uniqueFiles.size) }),
      el('span', { className: 'stat-add', text: `+${totalAdd}` }),
      el('span', { className: 'stat-del', text: `-${totalDel}` }),
      drafts > 0 ? el('span', { className: 'badge badge-accent', text: t.panelDraftsBadge(drafts) }) : null,
      outdated > 0 ? el('span', { className: 'badge badge-warn', text: t.panelOutdatedBadge(outdated) }) : null
    ),
    sessionDiffBtn
  )
}

async function markPreviousFileViewedIfNeeded(
  sess: SessionRecord,
  turn: TurnRecord,
  prevFilePath: string | null,
  nextFilePath: string | null
): Promise<void> {
  const view = state.view
  if (!view?.workspaceId || !view.settings.autoMarkViewedOnSwitch) return
  if (sess.status !== 'active' || sess.diffCleared) return
  if (!prevFilePath || prevFilePath === nextFilePath) return
  if (state.manuallyUnviewedFile === prevFilePath) return
  if (sess.viewedFiles[prevFilePath]) return

  const prevFile = turn.files.find((item) => item.path === prevFilePath)
  if (!prevFile) return

  sess.viewedFiles[prevFilePath] = {
    viewedAtTurnId: turn.id,
    viewedFileHash: prevFile.fileHash,
    viewedAt: Date.now()
  }
  try {
    await orca.plugin.request('file.toggleViewed', {
      workspaceId: view.workspaceId,
      sessionId: sess.id,
      filePath: prevFilePath,
      viewed: true,
      turnId: turn.id,
      fileHash: prevFile.fileHash
    })
  } catch {
    // ignore background sync error
  }
}

function renderTurnCard(turn: TurnRecord, sess: SessionRecord): HTMLElement {
  const t = tr()
  const wsId = state.view!.workspaceId!
  const isSelected = state.selectedTurnId === turn.id
  const annCount = sess.annotations.filter((a) => a.turnId === turn.id && a.status !== 'resolved').length
  const sourceLabel =
    turn.source === 'manual-edit'
      ? 'Manual'
      : turn.source === 'checkpoint'
        ? 'Checkpoint'
        : turn.agent || 'Agent'

  const titleSpan = el('span', {
    className: 'turn-title',
    text: `#${turn.index} ${turn.title}`,
    title: t.panelTurnTitleTooltip
  })
  titleSpan.addEventListener('dblclick', async (ev) => {
    ev.stopPropagation()
    const next = window.prompt(t.panelRenamePrompt, turn.title)
    if (next && next.trim() && next.trim() !== turn.title) {
      await orca.plugin.request('turn.rename', {
        workspaceId: wsId,
        sessionId: sess.id,
        turnId: turn.id,
        title: next.trim()
      })
      await refreshWorkspaceState(true)
    }
  })

  const reviewDecision =
    turn.reviewDecision ??
    (sess.lastReviewedTurnId === turn.id
      ? 'approved'
      : sess.annotations.some((a) => a.turnId === turn.id && (a.status === 'sent' || a.sentAt !== null))
        ? 'changes-requested'
        : null)

  const reviewBadge =
    reviewDecision === 'approved'
      ? el('span', { className: 'badge badge-add', text: t.turnApproved })
      : reviewDecision === 'changes-requested'
        ? el('span', { className: 'badge badge-warn', text: t.turnChangesRequested })
        : null

  const card = el(
    'div',
    { className: `turn-card${isSelected ? ' is-selected' : ''}` },
    el(
      'div',
      { className: 'turn-row-top' },
      el('span', {
        className: `badge ${turn.source === 'manual-edit' ? 'badge-warn' : ''}`,
        text: sourceLabel
      }),
      titleSpan,
      turn.concurrent ? el('span', { className: 'badge badge-warn', text: t.concurrent }) : null,
      reviewBadge
    ),
    el(
      'div',
      { className: 'turn-row-meta' },
      el('span', { text: t.panelFilesCount(turn.files.length) }),
      el('span', { className: 'stat-add', text: `+${turn.totalAdditions}` }),
      el('span', { className: 'stat-del', text: `-${turn.totalDeletions}` }),
      el('span', { text: formatTimeShort(turn.endedAt) }),
      annCount > 0 ? el('span', { className: 'badge badge-accent', text: t.panelAnnsBadge(annCount) }) : null
    )
  )

  card.addEventListener('click', () => {
    state.selectedTurnId = turn.id
    state.selectedFilePath = turn.files[0]?.path ?? null
    state.manuallyUnviewedFile = null
    renderAll()
    void openInDiffTab({
      mode: 'turn',
      turnId: turn.id,
      filePath: state.selectedFilePath
    })
  })

  // Show compact file jump list directly under the selected turn (with Viewed toggle & annotation count)
  if (isSelected && turn.files.length > 0) {
    const viewedCount = turn.files.filter((f) => Boolean(sess.viewedFiles[f.path])).length
    const filesWrap = el(
      'div',
      { className: 'turn-files-list' },
      el('div', { className: 'turn-files-summary', text: t.panelFileListProgress(viewedCount, turn.files.length) })
    )
    for (const f of turn.files) {
      const isViewed = Boolean(sess.viewedFiles[f.path])
      const isFileActive = state.selectedFilePath === f.path
      const fileAnnCount = sess.annotations.filter((a) => a.anchor.filePath === f.path && a.status !== 'resolved').length
      const statusChar = f.status === 'added' ? 'A' : f.status === 'deleted' ? 'D' : 'M'
      const statusCls = f.status === 'added' ? 'badge-add' : f.status === 'deleted' ? 'badge-del' : 'badge-accent'

      const viewedCb = el('input', {
        attrs: { type: 'checkbox', 'aria-label': t.panelMarkFileViewedAria(f.path) },
        title: t.panelMarkFileViewedTitle
      })
      viewedCb.checked = isViewed
      viewedCb.addEventListener('click', (ev) => ev.stopPropagation())
      viewedCb.addEventListener('change', async () => {
        if (!viewedCb.checked && state.selectedFilePath === f.path) {
          state.manuallyUnviewedFile = f.path
        } else if (viewedCb.checked && state.manuallyUnviewedFile === f.path) {
          state.manuallyUnviewedFile = null
        }
        await orca.plugin.request('file.toggleViewed', {
          workspaceId: wsId,
          sessionId: sess.id,
          filePath: f.path,
          viewed: viewedCb.checked,
          turnId: turn.id,
          fileHash: f.fileHash
        })
        if (viewedCb.checked) {
          sess.viewedFiles[f.path] = { viewedAtTurnId: turn.id, viewedFileHash: f.fileHash, viewedAt: Date.now() }
        } else {
          delete sess.viewedFiles[f.path]
        }
        renderAll()
      })

      const chip = el(
        'div',
        {
          className: `turn-file-chip${isViewed ? ' is-viewed' : ''}${isFileActive ? ' is-active-file' : ''}`,
          title: t.panelOpenFileDiffTitle(f.path)
        },
        viewedCb,
        el('span', { className: `badge ${statusCls}`, text: statusChar }),
        el('span', { className: 'file-path', text: f.path }),
        fileAnnCount > 0 ? el('span', { className: 'badge badge-accent', text: `${fileAnnCount}` }) : null,
        el('span', { className: 'stat-add', text: `+${f.additions}` }),
        el('span', { className: 'stat-del', text: `-${f.deletions}` })
      )
      chip.addEventListener('click', (ev) => {
        ev.stopPropagation()
        const prevFilePath = state.selectedFilePath
        void markPreviousFileViewedIfNeeded(sess, turn, prevFilePath, f.path)
        state.selectedFilePath = f.path
        state.manuallyUnviewedFile = null
        renderAll()
        void openInDiffTab({ mode: 'turn', turnId: turn.id, filePath: f.path })
      })
      filesWrap.append(chip)
    }
    card.append(filesWrap)
  }

  return card
}

function renderTimelineSection(sess: SessionRecord): HTMLElement {
  const t = tr()
  const card = el(
    'section',
    { className: 'section-card' },
    el(
      'div',
      { className: 'section-header' },
      el('div', { className: 'section-title' }, el('span', { text: t.panelTimelineTitle(sess.title) })),
      el('span', { className: 'count-pill', text: `${sess.turns.length}` })
    )
  )

  if (sess.turns.length === 0) {
    card.append(
      el('div', {
        className: 'empty-box',
        text: t.panelNoTurns
      })
    )
    return card
  }

  for (const turn of [...sess.turns].reverse()) {
    card.append(renderTurnCard(turn, sess))
  }
  return card
}

function renderPendingAnnotationsSection(sess: SessionRecord): HTMLElement | null {
  const t = tr()
  const pending = sess.annotations.filter((a) => a.status === 'draft' || a.outdated !== null)
  if (pending.length === 0) {
    clearDraftsConfirming = false
    return null
  }

  const drafts = sess.annotations.filter((a) => a.status === 'draft')
  let headerRight: HTMLElement = el('span', { className: 'turn-row-meta', text: t.panelPendingHint })

  if (sess.status === 'active' && drafts.length >= 2) {
    const clearBtn = el('button', {
      className: `btn btn-ghost btn-xs${clearDraftsConfirming ? ' btn-danger-text' : ''}`,
      text: clearDraftsConfirming ? t.panelClearDraftsConfirm(drafts.length) : t.panelClearDraftsBtn,
      attrs: { type: 'button' }
    })
    clearBtn.addEventListener('click', async () => {
      if (!clearDraftsConfirming) {
        clearDraftsConfirming = true
        if (clearDraftsTimer) clearTimeout(clearDraftsTimer)
        clearDraftsTimer = setTimeout(() => {
          clearDraftsConfirming = false
          renderAll()
        }, 4000)
        renderAll()
        return
      }
      clearDraftsConfirming = false
      if (clearDraftsTimer) {
        clearTimeout(clearDraftsTimer)
        clearDraftsTimer = null
      }
      const wsId = state.view?.workspaceId
      if (!wsId) return
      const targetIds = drafts.map((d) => d.id)
      for (const id of targetIds) {
        await orca.plugin.request('annotation.delete', {
          workspaceId: wsId,
          sessionId: sess.id,
          annotationId: id
        })
      }
      sess.annotations = sess.annotations.filter((a) => !targetIds.includes(a.id))
      showToast(tr().panelClearDraftsDone(targetIds.length))
      renderAll()
    })
    headerRight = clearBtn
  }

  const card = el(
    'section',
    { className: 'section-card' },
    el(
      'div',
      { className: 'section-header' },
      el('div', { className: 'section-title' }, el('span', { text: t.panelPendingTitle }), el('span', { className: 'count-pill', text: `${pending.length}` })),
      headerRight
    )
  )

  for (const ann of pending) {
    card.append(renderMiniAnnotation(ann, sess))
  }
  return card
}

function resolveAnnotationNavigationTarget(
  ann: AnnotationRecord,
  sess: SessionRecord
): { mode: DiffRangeMode; turnId: string | null } {
  const preferredTurnId = ann.outdated?.changedInTurnId ?? ann.turnId
  if (!ann.anchor.filePath) {
    return { mode: 'turn', turnId: preferredTurnId }
  }
  const preferredTurn = sess.turns.find((item) => item.id === preferredTurnId)
  if (preferredTurn?.files.some((f) => f.path === ann.anchor.filePath)) {
    return { mode: 'turn', turnId: preferredTurn.id }
  }
  for (let i = sess.turns.length - 1; i >= 0; i--) {
    if (sess.turns[i].files.some((f) => f.path === ann.anchor.filePath)) {
      return { mode: 'turn', turnId: sess.turns[i].id }
    }
  }
  return { mode: 'cumulative', turnId: preferredTurnId }
}

function renderMiniAnnotation(ann: AnnotationRecord, sess: SessionRecord): HTMLElement {
  const lang = currentLang()
  const t = getUiText(lang)
  const tagLabels = TAG_LABELS_BY_LANG[lang]
  const lineRange =
    ann.anchor.startLine !== null
      ? ann.anchor.endLine && ann.anchor.endLine !== ann.anchor.startLine
        ? `:L${ann.anchor.startLine}-L${ann.anchor.endLine}`
        : `:L${ann.anchor.startLine}`
      : ''
  const loc =
    ann.scope === 'turn'
      ? t.panelTurnScope
      : `${ann.anchor.filePath ?? ''}${lineRange}`

  const delBtn =
    sess.status === 'active'
      ? el('button', {
          className: 'ann-mini-del',
          text: '×',
          title: t.panelDeleteAnnTitle,
          attrs: { type: 'button', 'aria-label': t.panelDeleteAnnTitle }
        })
      : null

  if (delBtn) {
    delBtn.addEventListener('click', async (ev) => {
      ev.stopPropagation()
      const wsId = state.view?.workspaceId
      if (!wsId) return
      await orca.plugin.request('annotation.delete', {
        workspaceId: wsId,
        sessionId: sess.id,
        annotationId: ann.id
      })
      sess.annotations = sess.annotations.filter((a) => a.id !== ann.id)
      showToast(tr().panelDeleteAnnDone)
      renderAll()
    })
  }

  const item = el(
    'div',
    { className: 'ann-mini-item' },
    el(
      'div',
      { className: 'ann-mini-head' },
      el('span', {
        className: `badge ${ann.tag === 'delete' || ann.tag === 'risk' ? 'badge-del' : 'badge-accent'}`,
        text: tagLabels[ann.tag]
      }),
      el('span', { className: 'file-path', text: loc }),
      ann.outdated
        ? el('span', { className: 'badge badge-warn', text: t.panelOutdatedMini(ann.outdated.changedInTurnIndex) })
        : el('span', { className: 'badge', text: t.draft }),
      delBtn
    ),
    el('div', { className: 'ann-mini-body', text: ann.body || t.panelDeleteDefaultBody })
  )

  item.addEventListener('click', () => {
    const target = resolveAnnotationNavigationTarget(ann, sess)
    if (target.turnId) state.selectedTurnId = target.turnId
    if (ann.anchor.filePath) state.selectedFilePath = ann.anchor.filePath
    renderAll()
    void openInDiffTab({
      mode: target.mode,
      turnId: target.turnId,
      filePath: ann.anchor.filePath,
      annotationId: ann.id,
      side: ann.anchor.side,
      line: ann.anchor.endLine ?? ann.anchor.startLine
    })
  })
  return item
}

function renderArchivedView(): HTMLElement[] {
  const t = tr()
  const view = state.view!
  const wsId = view.workspaceId!
  const nodes: HTMLElement[] = []

  const clearAllBtn = el('button', {
    className: 'btn btn-secondary btn-xs',
    text: t.panelClearAllArchived,
    attrs: { type: 'button' }
  })
  clearAllBtn.disabled = !view.archivedSessions.some((s) => !s.diffCleared)
  clearAllBtn.addEventListener('click', async () => {
    const res = await orca.plugin.request('cache.clearAllArchived', { workspaceId: wsId })
    showToast(tr().panelClearAllArchivedDone(res.clearedSessions, formatBytes(res.freedBytes)))
    await refreshWorkspaceState(true)
  })

  nodes.push(
    el(
      'div',
      { className: 'archived-toolbar' },
      el('span', { className: 'turn-row-meta', text: t.panelTotalCache(formatBytes(view.totalCacheBytes)) }),
      clearAllBtn
    )
  )

  if (view.archivedSessions.length === 0) {
    nodes.push(el('div', { className: 'empty-box', text: t.panelNoArchived }))
    return nodes
  }

  for (const s of view.archivedSessions) {
    const openBtn = el('button', {
      className: 'btn btn-secondary btn-xs',
      text: t.panelOpenInTab,
      attrs: { type: 'button' }
    })
    openBtn.addEventListener('click', () => {
      void openInDiffTab({ sessionId: s.id, mode: 'turn' })
    })

    const actions = el('div', { className: 'topbar-actions' }, openBtn)

    if (!s.diffCleared) {
      const clearBtn = el('button', {
        className: 'btn btn-ghost btn-xs',
        text: t.panelClearDiffBtn(formatBytes(s.cacheBytes)),
        attrs: { type: 'button' }
      })
      clearBtn.addEventListener('click', async () => {
        const res = await orca.plugin.request('session.clearDiff', {
          workspaceId: wsId,
          sessionId: s.id
        })
        showToast(tr().panelFreedToast(formatBytes(res.freedBytes)))
        await refreshWorkspaceState(true)
      })
      actions.append(clearBtn)
    }

    const delBtn = el('button', {
      className: 'btn btn-ghost btn-xs',
      text: t.delete,
      attrs: { type: 'button' }
    })
    delBtn.addEventListener('click', async () => {
      const res = await orca.plugin.request('session.deleteArchived', {
        workspaceId: wsId,
        sessionId: s.id
      })
      showToast(tr().panelDeletedArchivedToast(formatBytes(res.freedBytes)))
      await refreshWorkspaceState(true)
    })
    actions.append(delBtn)

    nodes.push(
      el(
        'div',
        { className: 'archived-card' },
        el(
          'div',
          { className: 'archived-head' },
          el('strong', { text: s.title }),
          s.diffCleared
            ? el('span', { className: 'badge badge-warn', text: t.diffCleared })
            : el('span', { className: 'badge badge-accent', text: formatBytes(s.cacheBytes) })
        ),
        el(
          'div',
          { className: 'turn-row-meta' },
          el('span', { text: t.panelTurnsCount(s.turnCount) }),
          el('span', { text: t.panelFilesCount(s.fileCount) }),
          el('span', { text: t.panelAnnsBadge(s.annotationCount) }),
          s.archivedAt ? el('span', { text: formatTimeShort(s.archivedAt) }) : null
        ),
        actions
      )
    )
  }

  return nodes
}

function renderAll(): void {
  syncStaticI18n()
  const t = tr()
  const view = state.view
  els.mainContent.replaceChildren()

  if (!view) {
    els.mainContent.append(el('div', { className: 'empty-box', text: t.loading }))
    return
  }

  els.workspaceName.textContent = view.workspaceName ?? 'Turn Diff'
  if (view.branch) {
    els.workspaceBranch.textContent = view.branch
    els.workspaceBranch.hidden = false
  } else {
    els.workspaceBranch.hidden = true
  }

  els.archivedCount.textContent = String(view.archivedSessions.length)
  els.cacheSizeLabel.textContent = t.panelCacheLabel(formatBytes(view.totalCacheBytes))
  els.btnCheckpoint.disabled = !view.supported
  els.btnArchive.disabled = !view.supported || !view.activeSession

  els.tabActive.classList.toggle('is-active', state.activeTab === 'active')
  els.tabActive.setAttribute('aria-selected', String(state.activeTab === 'active'))
  els.tabArchived.classList.toggle('is-active', state.activeTab === 'archived')
  els.tabArchived.setAttribute('aria-selected', String(state.activeTab === 'archived'))

  if (!view.supported) {
    els.mainContent.append(
      el('div', {
        className: 'empty-box',
        text: view.unsupportedReason ?? t.unsupportedWorkspace
      })
    )
    return
  }

  if (state.activeTab === 'archived') {
    for (const node of renderArchivedView()) els.mainContent.append(node)
    return
  }

  const active = view.activeSession
  if (!active) {
    els.mainContent.append(el('div', { className: 'empty-box', text: t.panelInitializing }))
    return
  }

  els.mainContent.append(renderSummaryStrip(active))
  els.mainContent.append(renderTimelineSection(active))
  const pendingSec = renderPendingAnnotationsSection(active)
  if (pendingSec) els.mainContent.append(pendingSec)
}

// --- Archive Modal & Events ---

function openArchiveDialog(): void {
  syncStaticI18n()
  const t = tr()
  const view = state.view
  const active = view?.activeSession
  if (!view || !active) return

  const uniqueFiles = new Set<string>()
  for (const turn of active.turns) {
    for (const f of turn.files) uniqueFiles.add(f.path)
  }
  const drafts = active.annotations.filter((a) => a.status === 'draft').length
  const anyWorking = view.liveAgents.some((a) => a.state === 'working')

  els.archiveStats.textContent = t.archiveStats(
    active.turns.length,
    uniqueFiles.size,
    active.annotations.length,
    formatBytes(view.activeCacheBytes)
  )

  const warnings: string[] = []
  if (drafts > 0) warnings.push(t.archiveWarnDrafts(drafts))
  if (anyWorking) warnings.push(t.archiveWarnWorking)
  if (warnings.length > 0) {
    els.archiveWarning.textContent = t.archiveWarnPrefix(warnings)
    els.archiveWarning.hidden = false
  } else {
    els.archiveWarning.hidden = true
  }

  els.archiveTitleInput.value = ''
  const defaultMode: ArchiveMode = view.settings.clearDiffOnArchiveDefault
    ? 'archive-clear-diff'
    : 'archive-keep-diff'
  const radio = els.archiveDialog.querySelector<HTMLInputElement>(
    `input[name="archive-mode"][value="${defaultMode}"]`
  )
  if (radio) radio.checked = true

  els.archiveDialog.returnValue = ''
  els.archiveDialog.showModal()
}

els.archiveDialog.addEventListener('close', async () => {
  const choice = els.archiveDialog.returnValue
  els.archiveDialog.returnValue = ''
  if (choice !== 'confirm') return

  const wsId = state.view?.workspaceId
  if (!wsId) return
  const selectedRadio = els.archiveDialog.querySelector<HTMLInputElement>(
    'input[name="archive-mode"]:checked'
  )
  const mode = (selectedRadio?.value as ArchiveMode) || 'archive-clear-diff'
  const title = els.archiveTitleInput.value.trim() || undefined

  try {
    const res = await orca.plugin.request(
      'session.archive',
      stripUndefined({
        workspaceId: wsId,
        mode,
        title
      })
    )
    state.selectedTurnId = null
    showToast(
      mode === 'archive-keep-diff'
        ? tr().archiveDoneKeep
        : tr().archiveDoneCleared(formatBytes(res.freedBytes))
    )
    await refreshWorkspaceState(false)
  } catch (err) {
    showToast(tr().archiveFailed(err instanceof Error ? err.message : String(err)), 'error')
  }
})

if (!('closedBy' in HTMLDialogElement.prototype)) {
  const isOutside = (ev: PointerEvent, dialog: HTMLDialogElement) => {
    const r = dialog.getBoundingClientRect()
    return ev.clientX < r.left || ev.clientX > r.right || ev.clientY < r.top || ev.clientY > r.bottom
  }
  let pressedOutside = false
  els.archiveDialog.addEventListener('pointerdown', (ev) => {
    pressedOutside = isOutside(ev, els.archiveDialog)
  })
  els.archiveDialog.addEventListener('pointerup', (ev) => {
    if (pressedOutside && isOutside(ev, els.archiveDialog)) {
      els.archiveDialog.close()
    }
  })
}

els.btnArchive.addEventListener('click', openArchiveDialog)

els.btnCheckpoint.addEventListener('click', async () => {
  const wsId = state.view?.workspaceId
  if (!wsId) return
  const res = await orca.plugin.request('turn.captureCheckpoint', { workspaceId: wsId })
  if (res.captured) {
    showToast(tr().checkpointCaptured)
    await refreshWorkspaceState(false)
  } else {
    showToast(res.reason ?? tr().checkpointNoChanges, 'warn')
  }
})

els.tabActive.addEventListener('click', () => {
  state.activeTab = 'active'
  renderAll()
})

els.tabArchived.addEventListener('click', () => {
  state.activeTab = 'archived'
  renderAll()
})

orca.plugin.on('state.changed', () => {
  void refreshWorkspaceState(true)
})

orca.on('workspace.changed', ({ context }) => {
  const nextWsId = context?.workspaceId ?? null
  const sameWorkspace = Boolean(nextWsId && state.view?.workspaceId && nextWsId === state.view.workspaceId)
  if (!sameWorkspace) {
    state.selectedTurnId = null
    void refreshWorkspaceState(false)
  } else {
    void refreshWorkspaceState(true)
  }
})

orca.on('theme', () => {
  // CSS variables update automatically
})

syncStaticI18n()
void refreshWorkspaceState(false)
