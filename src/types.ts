export type DiffViewMode = 'split' | 'unified'

export type PluginSettings = {
  captureMode: 'auto' | 'manual'
  treatBlockedAsTurnEnd: boolean
  debounceMs: number
  defaultDiffViewMode: DiffViewMode
  autoMarkViewedOnSwitch: boolean
  sendMode: 'paste-only' | 'send-immediately'
  clearDiffOnArchiveDefault: boolean
  cleanupOnWorkspaceRemove: boolean
  ignorePatterns: string
  promptTemplate: string
}

export const DEFAULT_SETTINGS: PluginSettings = {
  captureMode: 'auto',
  treatBlockedAsTurnEnd: false,
  debounceMs: 1500,
  defaultDiffViewMode: 'split',
  autoMarkViewedOnSwitch: true,
  sendMode: 'send-immediately',
  clearDiffOnArchiveDefault: true,
  cleanupOnWorkspaceRemove: true,
  ignorePatterns: '',
  promptTemplate: 'Please review and address the following code review annotations:'
}

export type ViewerFocusPayload = {
  seq?: number
  workspaceId: string
  sessionId: string
  mode: DiffRangeMode
  turnId: string | null
  fromTurnId: string | null
  toTurnId: string | null
  filePath: string | null
  viewMode?: DiffViewMode
  annotationId?: string | null
  side?: DiffSide | null
  line?: number | null
}

export type FileSnapKind = 'text' | 'binary' | 'too_large' | 'deleted'

export type FileSnap = {
  kind: FileSnapKind
  blobHash: string | null
  size: number
}

export type SnapshotManifest = {
  snapshotId: string
  createdAt: number
  headOid: string | null
  dirtyFiles: Record<string, FileSnap>
  /**
   * Optional cached HEAD blobs for paths that were dirty at snapshot time,
   * so comparisons remain valid even if HEAD moves later.
   */
  headBlobs: Record<string, FileSnap>
}

export type FileChangeStatus = 'added' | 'modified' | 'deleted'

export type TurnFileSummary = {
  path: string
  status: FileChangeStatus
  additions: number
  deletions: number
  binary: boolean
  tooLarge: boolean
  size: number
  fileHash: string | null
}

export type TurnSource = 'agent' | 'manual-edit' | 'checkpoint'

export type TurnReviewDecision = 'approved' | 'changes-requested'

export type TurnRecord = {
  id: string
  index: number
  source: TurnSource
  title: string
  titleAutoExtracted: boolean
  agent: string | null
  terminalId: string | null
  sessionId: string | null
  concurrent: boolean
  startedAt: number
  endedAt: number
  fromSnapshotId: string
  toSnapshotId: string
  patchFile: string | null
  files: TurnFileSummary[]
  totalAdditions: number
  totalDeletions: number
  toolSummary: string[]
  reviewDecision?: TurnReviewDecision | null
}

export type AnnotationScope = 'line' | 'file' | 'turn'
export type AnnotationTag = 'change' | 'delete' | 'question' | 'risk' | 'note'
export type AnnotationStatus = 'draft' | 'sent' | 'resolved' | 'dismissed'
export type DiffSide = 'old' | 'new'

export type AnnotationAnchor = {
  filePath: string | null
  side: DiffSide | null
  startLine: number | null
  endLine: number | null
  snippetLines: string[]
  snippetHash: string | null
}

export type AnnotationOutdatedInfo = {
  changedInTurnId: string
  changedInTurnIndex: number
  changedAt: number
}

export type AnnotationRecord = {
  id: string
  sessionId: string
  turnId: string
  scope: AnnotationScope
  tag: AnnotationTag
  body: string
  suggestedCode: string | null
  anchor: AnnotationAnchor
  status: AnnotationStatus
  createdAt: number
  updatedAt: number
  sentAt: number | null
  sentTerminalId: string | null
  outdated: AnnotationOutdatedInfo | null
}

export type ViewedFileRecord = {
  viewedAtTurnId: string
  viewedFileHash: string | null
  viewedAt: number
}

export type SessionStatus = 'active' | 'archived'

export type SessionRecord = {
  id: string
  workspaceId: string
  title: string
  status: SessionStatus
  createdAt: number
  updatedAt: number
  archivedAt: number | null
  diffCleared: boolean
  baselineSnapshotId: string | null
  latestSnapshotId: string | null
  lastReviewedTurnId: string | null
  lastReviewedSnapshotId: string | null
  snapshots: Record<string, SnapshotManifest>
  turns: TurnRecord[]
  annotations: AnnotationRecord[]
  viewedFiles: Record<string, ViewedFileRecord>
}

export type WorkspaceStore = {
  workspaceId: string
  workspacePath: string
  workspaceName: string
  branch: string | null
  activeSessionId: string
  sessions: SessionRecord[]
}

export type DiffRangeMode = 'turn' | 'since-review' | 'range' | 'cumulative'

export type DiffLineType = 'context' | 'add' | 'del'

export type DiffLine = {
  type: DiffLineType
  oldLine: number | null
  newLine: number | null
  content: string
}

export type DiffHunk = {
  header: string
  oldStart: number
  oldCount: number
  newStart: number
  newCount: number
  lines: DiffLine[]
}

export type FileDiffPayload = {
  path: string
  status: FileChangeStatus
  additions: number
  deletions: number
  binary: boolean
  tooLarge: boolean
  truncated: boolean
  size: number
  hunks: DiffHunk[]
}

export type RangeFilesPayload = {
  fromSnapshotId: string | null
  toSnapshotId: string | null
  diffCleared: boolean
  files: TurnFileSummary[]
  totalAdditions: number
  totalDeletions: number
}

export type LiveAgentTarget = {
  terminalId: string
  title: string
  agent: string | null
  state: 'working' | 'blocked' | 'waiting' | 'done' | 'unknown'
  sessionId: string | null
}

export type SessionSummaryView = {
  id: string
  title: string
  status: SessionStatus
  createdAt: number
  updatedAt: number
  archivedAt: number | null
  diffCleared: boolean
  cacheBytes: number
  turnCount: number
  fileCount: number
  annotationCount: number
  draftAnnotationCount: number
  lastReviewedTurnId: string | null
}

export type WorkspaceSnapshotView = {
  supported: boolean
  unsupportedReason: string | null
  workspaceId: string | null
  workspaceName: string | null
  workspacePath: string | null
  branch: string | null
  activeSession: SessionRecord | null
  archivedSessions: SessionSummaryView[]
  activeCacheBytes: number
  totalCacheBytes: number
  liveAgents: LiveAgentTarget[]
  settings: PluginSettings
  viewerFocus: ViewerFocusPayload | null
}

export type ArchiveMode = 'archive-clear-diff' | 'archive-keep-diff' | 'delete-all'

export type SubmitMode = 'request-changes' | 'approve'

export type SubmitAnnotationsResult = {
  ok: boolean
  errorCode?: 'terminal_closed' | 'agent_working' | 'no_annotations' | 'send_failed'
  errorMessage?: string
  prompt: string
  sentCount: number
  mode: SubmitMode
  lastReviewedTurnId: string | null
}
