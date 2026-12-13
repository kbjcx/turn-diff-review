import type { AnnotationRecord, AnnotationTag } from '../types'

export type UiLang = 'zh' | 'en'

export function resolveUiLang(locale?: string | null): UiLang {
  if (typeof locale === 'string' && locale.trim().toLowerCase().startsWith('zh')) {
    return 'zh'
  }
  return 'en'
}

export function formatRelativeTime(ts: number, lang: UiLang): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000))
  if (lang === 'zh') {
    if (diffSec < 60) return '刚刚'
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`
    return new Date(ts).toLocaleString('zh-CN')
  }
  if (diffSec < 60) return 'just now'
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`
  return new Date(ts).toLocaleString('en-US')
}

export const TAG_LABELS_BY_LANG: Record<UiLang, Record<AnnotationTag, string>> = {
  zh: {
    change: '修改要求',
    delete: '建议删除',
    question: '疑问',
    risk: '风险',
    note: '非阻塞备注'
  },
  en: {
    change: 'Change',
    delete: 'Delete',
    question: 'Question',
    risk: 'Risk',
    note: 'Note'
  }
}

export const STATUS_LABELS_BY_LANG: Record<UiLang, Record<AnnotationRecord['status'], string>> = {
  zh: {
    draft: '草稿',
    sent: '已发送',
    resolved: '已解决',
    dismissed: '已忽略'
  },
  en: {
    draft: 'Draft',
    sent: 'Sent',
    resolved: 'Resolved',
    dismissed: 'Dismissed'
  }
}

export const UI_TEXT = {
  zh: {
    // Common
    loading: '正在加载…',
    loadingWorkspace: '正在加载工作区状态…',
    loadingDiff: '正在加载 Turn Diff…',
    cancel: '取消',
    confirm: '确认',
    edit: '编辑',
    delete: '删除',
    close: '关闭',
    concurrent: '并发',
    reviewed: '已审阅',
    turnApproved: '已通过',
    turnChangesRequested: '已反馈',
    viewed: '已阅',
    draft: '草稿',
    diffCleared: 'Diff 已清理',
    archivedReadOnly: '已归档(只读)',
    copiedPrompt: '已复制结构化批注 Prompt 到剪贴板',
    checkpointCaptured: '已捕获手动检查点快照',
    checkpointNoChanges: '自上次快照以来没有代码改动',
    loadFailed: (msg: string) => `加载失败: ${msg}`,
    openTabFailed: (msg: string) => `打开 Diff 标签页失败: ${msg}`,
    archiveFailed: (msg: string) => `归档失败: ${msg}`,
    unsupportedWorkspace: '当前工作区不支持逐轮 Diff 审阅。',

    // Sidebar Panel
    panelCheckpointBtn: '+ 检查点',
    panelCheckpointTitle: '手动拍一个检查点快照',
    panelArchiveBtn: '归档',
    panelArchiveTitle: '归档当前 Session 并可选择清理 Diff 缓存',
    panelOpenTabBtn: '在主标签页打开 Diff',
    panelOpenTabTitle: '在主编辑区打开宽屏 Diff 审阅标签页',
    panelTabActive: '当前',
    panelTabArchived: '已归档',
    panelCacheLabel: (size: string) => `缓存 ${size}`,
    panelTotalCache: (size: string) => `总缓存: ${size}`,
    panelSessionBtn: 'Session ↗',
    panelSessionBtnTitle: '在主标签页查看整个当前 Session 的累计改动',
    panelTurnsCount: (n: number) => `${n} 轮`,
    panelFilesCount: (n: number) => `${n} 文件`,
    panelDraftsBadge: (n: number) => `${n} 待发`,
    panelOutdatedBadge: (n: number) => `${n} 待核验`,
    panelAnnsBadge: (n: number) => `${n} 批注`,
    panelTimelineTitle: (sessionTitle: string) => `${sessionTitle} · 对话轮次`,
    panelNoTurns: '尚未捕获对话轮次。Agent 完成一轮修改后会自动记录，或点击右上角「+ 检查点」。',
    panelTurnTitleTooltip: '点击打开此轮 Diff 标签页；双击重命名',
    panelRenamePrompt: '编辑轮次标题',
    panelFileListProgress: (viewed: number, total: number) => `文件列表 · 已阅 ${viewed}/${total}`,
    panelMarkFileViewedAria: (path: string) => `标记 ${path} 已阅`,
    panelMarkFileViewedTitle: '标记此文件已阅',
    panelOpenFileDiffTitle: (path: string) => `在主标签页查看 ${path}`,
    panelPendingTitle: '待处理批注',
    panelPendingHint: '点击在标签页定位',
    panelDeleteAnnTitle: '删除此批注',
    panelDeleteAnnDone: '已删除批注',
    panelClearDraftsBtn: '清空草稿',
    panelClearDraftsConfirm: (n: number) => `确认清空 (${n})`,
    panelClearDraftsDone: (n: number) => `已清空 ${n} 条草稿批注`,
    panelTurnScope: '轮次级',
    panelFileScope: '文件级',
    panelOutdatedMini: (turnIdx: number) => `Turn #${turnIdx} 已改`,
    panelDeleteDefaultBody: '建议删除所选代码行',
    panelClearAllArchived: '一键清理已归档 Diff',
    panelClearAllArchivedDone: (count: number, size: string) => `已清理 ${count} 个归档 Diff，释放 ${size}`,
    panelNoArchived: '暂无已归档的 Session。',
    panelOpenInTab: '在标签页查看',
    panelClearDiffBtn: (size: string) => `清除 Diff (${size})`,
    panelFreedToast: (size: string) => `已释放 ${size}`,
    panelDeletedArchivedToast: (size: string) => `已删除归档记录并释放 ${size}`,
    panelArchivedAt: (rel: string) => rel,
    panelInitializing: '正在初始化 Session…',

    // Archive Dialog
    archiveDialogTitle: '归档当前 Session',
    archiveTitleLabel: '归档名称（可选）',
    archiveTitlePlaceholder: '留空则自动使用首轮标题',
    archiveLegend: 'Diff 文件清理策略',
    archiveModeClearTitle: '归档并清除 Diff 文件（推荐）',
    archiveModeClearDesc: '立即删除磁盘上的 Diff 与快照文件释放空间，保留文字摘要和全部历史批注。',
    archiveModeKeepTitle: '仅归档，暂保留 Diff 文件',
    archiveModeKeepDesc: '移入「已归档」列表只读保留，之后可随时单项点击清除 Diff 释放空间。',
    archiveModeDeleteTitle: '彻底删除（含记录与批注）',
    archiveModeDeleteDesc: '删除此 Session 的所有 Diff 缓存与历史批注记录，不可恢复。',
    archiveConfirmBtn: '确认归档',
    archiveStats: (turns: number, files: number, anns: number, size: string) =>
      `共 ${turns} 轮 · ${files} 个改动文件 · ${anns} 条批注 · Diff 缓存占用 ${size}`,
    archiveWarnDrafts: (n: number) => `当前还有 ${n} 条未发送的草稿批注`,
    archiveWarnWorking: '检测到有 Agent 正在运行中，建议等待本轮结束再归档',
    archiveWarnPrefix: (items: string[]) => `提醒：${items.join('；')}。`,
    archiveDoneKeep: '已归档当前 Session（Diff 文件暂保留），并开启新 Session',
    archiveDoneCleared: (size: string) => `已归档并释放 ${size} 空间，已开启新 Session`,

    // Editor Tab
    edTurnCommentBtn: '+ 轮次批注',
    edFileCommentBtn: '+ 文件批注',
    edOpenSourceBtn: '在源码中打开',
    edPrevFileBtn: '‹ 上一个',
    edNextFileBtn: '下一个 ›',
    edPrevFileTitle: '上一个文件 (快捷键 [)',
    edNextFileTitle: '下一个文件 (快捷键 ])',
    edViewedTitle: '标记已阅 (快捷键 v)',
    edNoActiveSession: '当前工作区暂无活跃 Session。',
    edNoTurnsCanvas:
      '当前 Session 尚未捕获对话轮次。当 Agent 完成一轮修改后会自动记录，或点击右上角「+ 检查点」手动拍快照。',
    edNoFilesInScope: '当前范围没有可展示的文件变更，请在侧边栏切换其他轮次或范围。',
    edArchivedDiffCleared:
      '此已归档 Session 的 Diff 缓存文件已清除释放空间。历史批注与锚定代码片段保存在下方。',
    edNoDiffContent: '无可用 Diff 内容。',
    edBinarySkipped: (size: string) => `二进制文件已变更（${size}），跳过文本 Diff。`,
    edTooLargeSkipped: (size: string) => `文件超过 500 KB（${size}），已跳过全文 Diff。`,
    edNoTextDiffInScope: '该文件在当前对比范围内无文本改动。',
    edDiffTruncated: 'Diff 内容过大已截断展示（遵循 1 MiB RPC 限制），可点击「在源码中打开」查看完整文件。',
    edSessionBadgeTurns: (title: string, turns: number) => `${title} · ${turns} 轮`,
    edGutterTitle: '点击添加单行批注；按住拖拽行号或 Shift+点击选中多行',
    edGutterAria: (oldSide: boolean, line: number) => `在${oldSide ? '旧' : '新'}第 ${line} 行添加批注`,
    edOldSidePrefix: '旧 ',
    edFloatSelectMulti: (lo: number, hi: number, count: number) => `+ 批注所选 L${lo}-L${hi} (${count} 行)`,
    edFloatSelectSingle: (line: number) => `+ 批注所选 L${line}`,

    // Composer & Annotation Cards
    composerNeedContent: '请输入批注内容或填写建议代码',
    composerUpdated: '批注已更新',
    composerSaved: '批注草稿已保存',
    composerTitleTurn: '添加轮次级批注',
    composerTitleFile: (path: string) => `添加文件级批注 · ${path}`,
    composerTitleLine: (path: string, oldSide: boolean, start: number, end: number, count: number) => {
      const range = end !== start ? `L${start}-L${end} · 共 ${count} 行` : `L${start}`
      return `批注 ${path} (${oldSide ? '旧 ' : ''}${range})`
    },
    composerPlaceholderDelete: '可选：说明为什么建议删除此段代码…',
    composerPlaceholderBody: '输入批注说明（支持 Markdown）…',
    composerSuggestionTitle: 'Suggested Code（建议替换代码 · Tab 缩进）',
    composerAddSuggestion: '+ 插入建议代码',
    composerRemoveSuggestion: '移除建议代码',
    composerHintsLine: 'Ctrl+Enter 保存 · Esc 取消 · Alt+1~5 标签 · Ctrl+Shift+S 建议代码',
    composerHintsSimple: 'Ctrl+Enter 保存 · Esc 取消 · Alt+1~5 标签',
    composerSaveBtn: '保存草稿',
    composerUpdateBtn: '更新批注',
    composerAltTagTitle: (idx: number) => `快捷键 Alt+${idx}`,
    composerCancelTitle: '快捷键 Esc',
    composerSaveTitle: '快捷键 Ctrl+Enter',
    composerSugTitle: '快捷键 Ctrl+Shift+S',
    annMarkResolved: '标记已解决',
    annOutdatedText: (turnIdx: number) => `已在 Turn #${turnIdx} 修改，建议核验`,
    annViewTurnBtn: (turnIdx: number) => `查看 Turn #${turnIdx}`,
    annDeleteBodyFallback: '建议删除所选代码行。',

    // Review Footer & Guardrails
    footerPendingToggle: (open: boolean, selected: number, total: number) =>
      `${open ? '▼' : '▶'} 待发送批注 (${selected}/${total})`,
    footerTerminalAria: '目标 Agent 终端',
    footerNoTerminals: '无在线终端（可复制 Prompt）',
    footerApproveNotePlaceholder: '可选：通过时附带的非阻塞指导备注（Approve with Notes）…',
    footerSendChanges: (n: number) => `发送修改要求 (${n})`,
    footerSendChangesTitle: '快捷键 Ctrl+Shift+Enter',
    footerApprove: '本轮通过',
    footerApproveWithNotes: '通过并附备注',
    footerCopyPrompt: '复制 Prompt',
    footerCopyPromptBtn: '一键复制 Prompt',
    footerForceSendBtn: '仍然发送',
    footerSendBlockedFallback: '发送受阻',
    footerSendFailedFallback: '发送失败',
    footerApprovedWithNotesDone: '已标记本轮通过并附带备注发送给 Agent',
    footerApprovedDone: '已标记本轮通过并更新审阅基线',
    footerSentDone: (n: number) => `已将 ${n} 条批注发送到目标终端`,

    // Status Bar & Worker
    statusDrafts: (n: number) => `${n} 批注`,
    statusOutdated: (n: number) => `${n} 待核验`,
    workerNoGit: '当前工作区不是 Git 仓库，Turn Diff Review 仅支持本地 Git worktree。',
    workerNoWorkspace: '请在 Orca 中打开一个本地 Git worktree 以开始记录每轮 Diff。',
    workerTerminalClosed: '目标 Agent 终端已关闭。草稿批注已完整保留，请切换在线终端或一键复制 Prompt。',
    workerAgentWorking: (title: string) => `Agent「${title}」正在运行中，请确认是否仍然发送或等待其结束。`,
    workerNoAnnotations: '请至少勾选一条待发送批注后再发送修改要求。',
    workerArchivedReadOnly: '已归档 Session 为只读状态，不能向 Agent 发送批注。',
    workerSendNotAccepted: '目标终端未接受发送请求，请确认终端可输入或点击一键复制 Prompt。'
  },

  en: {
    // Common
    loading: 'Loading…',
    loadingWorkspace: 'Loading workspace state…',
    loadingDiff: 'Loading Turn Diff…',
    cancel: 'Cancel',
    confirm: 'Confirm',
    edit: 'Edit',
    delete: 'Delete',
    close: 'Close',
    concurrent: 'Concurrent',
    reviewed: 'Reviewed',
    turnApproved: 'Approved',
    turnChangesRequested: 'Requested',
    viewed: 'Viewed',
    draft: 'Draft',
    diffCleared: 'Diff cleared',
    archivedReadOnly: 'Archived (Read-only)',
    copiedPrompt: 'Copied structured review prompt to clipboard',
    checkpointCaptured: 'Captured manual checkpoint snapshot',
    checkpointNoChanges: 'No file changes since last snapshot',
    loadFailed: (msg: string) => `Failed to load: ${msg}`,
    openTabFailed: (msg: string) => `Failed to open Diff tab: ${msg}`,
    archiveFailed: (msg: string) => `Archive failed: ${msg}`,
    unsupportedWorkspace: 'Turn Diff Review is not available for this workspace.',

    // Sidebar Panel
    panelCheckpointBtn: '+ Checkpoint',
    panelCheckpointTitle: 'Capture a manual checkpoint snapshot',
    panelArchiveBtn: 'Archive',
    panelArchiveTitle: 'Archive current session and optionally clear diff cache',
    panelOpenTabBtn: 'Open Diff in Main Tab',
    panelOpenTabTitle: 'Open wide Side-by-Side / Unified diff tab in editor area',
    panelTabActive: 'Active',
    panelTabArchived: 'Archived',
    panelCacheLabel: (size: string) => `Cache ${size}`,
    panelTotalCache: (size: string) => `Total cache: ${size}`,
    panelSessionBtn: 'Session ↗',
    panelSessionBtnTitle: 'View cumulative changes for the entire current session in main tab',
    panelTurnsCount: (n: number) => `${n} ${n === 1 ? 'turn' : 'turns'}`,
    panelFilesCount: (n: number) => `${n} ${n === 1 ? 'file' : 'files'}`,
    panelDraftsBadge: (n: number) => `${n} draft`,
    panelOutdatedBadge: (n: number) => `${n} outdated`,
    panelAnnsBadge: (n: number) => `${n} ${n === 1 ? 'note' : 'notes'}`,
    panelTimelineTitle: (sessionTitle: string) => `${sessionTitle} · Turns`,
    panelNoTurns: 'No turns captured yet. Turns record automatically when an agent finishes, or click "+ Checkpoint".',
    panelTurnTitleTooltip: 'Click to open diff tab; double-click to rename',
    panelRenamePrompt: 'Rename turn title',
    panelFileListProgress: (viewed: number, total: number) => `Files · Viewed ${viewed}/${total}`,
    panelMarkFileViewedAria: (path: string) => `Mark ${path} as viewed`,
    panelMarkFileViewedTitle: 'Mark file as viewed',
    panelOpenFileDiffTitle: (path: string) => `Inspect ${path} in main Diff tab`,
    panelPendingTitle: 'Pending Annotations',
    panelPendingHint: 'Click to jump in tab',
    panelDeleteAnnTitle: 'Delete annotation',
    panelDeleteAnnDone: 'Annotation deleted',
    panelClearDraftsBtn: 'Clear drafts',
    panelClearDraftsConfirm: (n: number) => `Confirm (${n})`,
    panelClearDraftsDone: (n: number) => `Cleared ${n} draft annotation(s)`,
    panelTurnScope: 'Turn-level',
    panelFileScope: 'File-level',
    panelOutdatedMini: (turnIdx: number) => `Changed in #${turnIdx}`,
    panelDeleteDefaultBody: 'Suggest removing selected lines',
    panelClearAllArchived: 'Clear all archived diffs',
    panelClearAllArchivedDone: (count: number, size: string) => `Cleared ${count} archived session(s), freed ${size}`,
    panelNoArchived: 'No archived sessions yet.',
    panelOpenInTab: 'Open in tab',
    panelClearDiffBtn: (size: string) => `Clear diff (${size})`,
    panelFreedToast: (size: string) => `Freed ${size}`,
    panelDeletedArchivedToast: (size: string) => `Deleted archived session, freed ${size}`,
    panelArchivedAt: (rel: string) => rel,
    panelInitializing: 'Initializing session…',

    // Archive Dialog
    archiveDialogTitle: 'Archive Current Session',
    archiveTitleLabel: 'Archive name (optional)',
    archiveTitlePlaceholder: 'Leave empty to use first turn title',
    archiveLegend: 'Diff Cache Cleanup Policy',
    archiveModeClearTitle: 'Archive & Clear Diff Files (Recommended)',
    archiveModeClearDesc: 'Delete cached diff/snapshot files immediately to free disk space, keeping summary and annotations.',
    archiveModeKeepTitle: 'Archive Only (Keep Diff Files)',
    archiveModeKeepDesc: 'Move to Archived as read-only; you can clear diff files later anytime.',
    archiveModeDeleteTitle: 'Delete Everything (Including Notes)',
    archiveModeDeleteDesc: 'Permanently delete all diff files, summaries, and annotations for this session.',
    archiveConfirmBtn: 'Confirm Archive',
    archiveStats: (turns: number, files: number, anns: number, size: string) =>
      `${turns} turns · ${files} changed files · ${anns} annotations · Diff cache ${size}`,
    archiveWarnDrafts: (n: number) => `${n} unsent draft annotation(s) remaining`,
    archiveWarnWorking: 'An agent is currently working — consider waiting until the turn finishes',
    archiveWarnPrefix: (items: string[]) => `Notice: ${items.join('; ')}.`,
    archiveDoneKeep: 'Session archived (diff files kept). Started a fresh session.',
    archiveDoneCleared: (size: string) => `Session archived and freed ${size}. Started a fresh session.`,

    // Editor Tab
    edTurnCommentBtn: '+ Turn note',
    edFileCommentBtn: '+ File note',
    edOpenSourceBtn: 'Open source',
    edPrevFileBtn: '‹ Prev',
    edNextFileBtn: 'Next ›',
    edPrevFileTitle: 'Previous file (shortcut [)',
    edNextFileTitle: 'Next file (shortcut ])',
    edViewedTitle: 'Toggle viewed (shortcut v)',
    edNoActiveSession: 'No active session in this workspace.',
    edNoTurnsCanvas:
      'No turns captured yet. Turns record automatically when an agent finishes, or click "+ Checkpoint".',
    edNoFilesInScope: 'No changed files in this scope. Select another turn or scope.',
    edArchivedDiffCleared:
      'Diff cache files for this archived session were cleared to save disk space. Preserved annotations and code anchors appear below.',
    edNoDiffContent: 'No diff content available.',
    edBinarySkipped: (size: string) => `Binary file changed (${size}) — text diff skipped.`,
    edTooLargeSkipped: (size: string) => `File exceeds 500 KB (${size}) — full diff skipped.`,
    edNoTextDiffInScope: 'No textual diff for this file in the selected scope.',
    edDiffTruncated: 'Diff output truncated (1 MiB RPC safeguard). Click "Open source" to inspect the full file.',
    edSessionBadgeTurns: (title: string, turns: number) => `${title} · ${turns} ${turns === 1 ? 'turn' : 'turns'}`,
    edGutterTitle: 'Click for single line; drag gutter or Shift+Click for multi-line range',
    edGutterAria: (oldSide: boolean, line: number) => `Add annotation on ${oldSide ? 'old' : 'new'} line ${line}`,
    edOldSidePrefix: 'old ',
    edFloatSelectMulti: (lo: number, hi: number, count: number) => `+ Comment L${lo}-L${hi} (${count} lines)`,
    edFloatSelectSingle: (line: number) => `+ Comment L${line}`,

    // Composer & Annotation Cards
    composerNeedContent: 'Enter a comment or suggested code before saving',
    composerUpdated: 'Annotation updated',
    composerSaved: 'Draft annotation saved',
    composerTitleTurn: 'Add Turn-level Annotation',
    composerTitleFile: (path: string) => `Add File-level Annotation · ${path}`,
    composerTitleLine: (path: string, oldSide: boolean, start: number, end: number, count: number) => {
      const range = end !== start ? `L${start}-L${end} · ${count} lines` : `L${start}`
      return `Annotate ${path} (${oldSide ? 'old ' : ''}${range})`
    },
    composerPlaceholderDelete: 'Optional: explain why these lines should be removed…',
    composerPlaceholderBody: 'Write your review annotation (Markdown supported)…',
    composerSuggestionTitle: 'Suggested Code (Tab to indent)',
    composerAddSuggestion: '+ Suggest code',
    composerRemoveSuggestion: 'Remove suggestion',
    composerHintsLine: 'Ctrl+Enter Save · Esc Cancel · Alt+1~5 Tag · Ctrl+Shift+S Suggest code',
    composerHintsSimple: 'Ctrl+Enter Save · Esc Cancel · Alt+1~5 Tag',
    composerSaveBtn: 'Save draft',
    composerUpdateBtn: 'Update',
    composerAltTagTitle: (idx: number) => `Shortcut Alt+${idx}`,
    composerCancelTitle: 'Shortcut Esc',
    composerSaveTitle: 'Shortcut Ctrl+Enter',
    composerSugTitle: 'Shortcut Ctrl+Shift+S',
    annMarkResolved: 'Resolve',
    annOutdatedText: (turnIdx: number) => `Modified in Turn #${turnIdx} — verify & resolve`,
    annViewTurnBtn: (turnIdx: number) => `View Turn #${turnIdx}`,
    annDeleteBodyFallback: 'Suggest removing the referenced lines.',

    // Review Footer & Guardrails
    footerPendingToggle: (open: boolean, selected: number, total: number) =>
      `${open ? '▼' : '▶'} Pending (${selected}/${total})`,
    footerTerminalAria: 'Target agent terminal',
    footerNoTerminals: 'No live terminal (use Copy Prompt)',
    footerApproveNotePlaceholder: 'Optional non-blocking note for Approve with Notes…',
    footerSendChanges: (n: number) => `Request Changes (${n})`,
    footerSendChangesTitle: 'Shortcut Ctrl+Shift+Enter',
    footerApprove: 'Approve',
    footerApproveWithNotes: 'Approve with Notes',
    footerCopyPrompt: 'Copy Prompt',
    footerCopyPromptBtn: 'Copy Prompt',
    footerForceSendBtn: 'Send anyway',
    footerSendBlockedFallback: 'Send blocked',
    footerSendFailedFallback: 'Failed to send',
    footerApprovedWithNotesDone: 'Approved with notes and sent guidance to agent',
    footerApprovedDone: 'Turn approved and review baseline updated',
    footerSentDone: (n: number) => `Sent ${n} annotation(s) to target terminal`,

    // Status Bar & Worker
    statusDrafts: (n: number) => `${n} ${n === 1 ? 'note' : 'notes'}`,
    statusOutdated: (n: number) => `${n} outdated`,
    workerNoGit: 'This workspace is not a Git repository. Turn Diff Review requires a local Git worktree.',
    workerNoWorkspace: 'Open a local Git worktree in Orca to start tracking per-turn diffs.',
    workerTerminalClosed:
      'Target agent terminal is no longer open. Your drafts are preserved — pick another terminal or copy the prompt.',
    workerAgentWorking: (title: string) =>
      `Agent "${title}" is currently working. Confirm to send anyway or wait until it finishes.`,
    workerNoAnnotations: 'Select at least one annotation before sending change requests.',
    workerArchivedReadOnly: 'Archived sessions are read-only and cannot send feedback to an agent.',
    workerSendNotAccepted: 'Target terminal did not accept the input. Check if the terminal is writable or use Copy Prompt.'
  }
} as const

export type UiTextPack = (typeof UI_TEXT)[UiLang]

export function getUiText(lang: UiLang): UiTextPack {
  return UI_TEXT[lang]
}
