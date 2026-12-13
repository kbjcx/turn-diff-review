import { randomUUID } from 'node:crypto'
import type {
  ArchiveMode,
  SessionRecord,
  SessionSummaryView,
  WorkspaceStore
} from '../types'
import {
  captureSnapshot,
  getDirectorySizeBytes,
  getSessionCacheDir,
  removeSessionCacheDir,
  removeSessionDiffFiles
} from './snapshot-engine'

export function createFreshSession(workspaceId: string, sequence = 1): SessionRecord {
  const now = Date.now()
  return {
    id: `sess_${randomUUID().slice(0, 10)}`,
    workspaceId,
    title: `Session #${sequence}`,
    status: 'active',
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    diffCleared: false,
    baselineSnapshotId: null,
    latestSnapshotId: null,
    lastReviewedTurnId: null,
    lastReviewedSnapshotId: null,
    snapshots: {},
    turns: [],
    annotations: [],
    viewedFiles: {}
  }
}

export function buildSessionSummaryView(
  session: SessionRecord,
  cacheBytes: number
): SessionSummaryView {
  const uniqueFiles = new Set<string>()
  for (const turn of session.turns) {
    for (const file of turn.files) {
      uniqueFiles.add(file.path)
    }
  }
  const draftAnnotationCount = session.annotations.filter((a) => a.status === 'draft').length
  return {
    id: session.id,
    title: session.title,
    status: session.status,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    archivedAt: session.archivedAt,
    diffCleared: session.diffCleared,
    cacheBytes,
    turnCount: session.turns.length,
    fileCount: uniqueFiles.size,
    annotationCount: session.annotations.length,
    draftAnnotationCount,
    lastReviewedTurnId: session.lastReviewedTurnId
  }
}

export async function getSessionDiskBytes(
  cacheRoot: string,
  workspaceId: string,
  sessionId: string
): Promise<number> {
  return getDirectorySizeBytes(getSessionCacheDir(cacheRoot, workspaceId, sessionId))
}

export async function archiveActiveSession(input: {
  store: WorkspaceStore
  cacheRoot: string
  mode: ArchiveMode
  title?: string
  ignorePatterns: string
  captureBaseline?: boolean
}): Promise<{
  archivedSessionId: string
  newActiveSessionId: string
  freedBytes: number
}> {
  const { store, cacheRoot, mode, title, ignorePatterns, captureBaseline = true } = input
  const currentIdx = store.sessions.findIndex((s) => s.id === store.activeSessionId)
  const current = currentIdx >= 0 ? store.sessions[currentIdx] : null
  const archivedSessionId = current?.id ?? ''
  let freedBytes = 0

  if (current) {
    const cacheDir = getSessionCacheDir(cacheRoot, store.workspaceId, current.id)
    if (title && title.trim().length > 0) {
      current.title = title.trim()
    } else if (current.turns.length > 0) {
      const firstTitle = current.turns[0].title
      current.title = `${current.title} — ${firstTitle.slice(0, 48)}`
    }

    if (mode === 'delete-all') {
      freedBytes = await removeSessionCacheDir(cacheDir)
      store.sessions.splice(currentIdx, 1)
    } else {
      current.status = 'archived'
      current.archivedAt = Date.now()
      current.updatedAt = current.archivedAt
      if (mode === 'archive-clear-diff') {
        freedBytes = await removeSessionDiffFiles(cacheDir)
        current.diffCleared = true
        current.snapshots = {}
        current.turns = current.turns.map((t) => ({ ...t, patchFile: null }))
      }
    }
  }

  const nextSeq = store.sessions.length + 1
  const fresh = createFreshSession(store.workspaceId, nextSeq)
  if (captureBaseline) {
    const freshCacheDir = getSessionCacheDir(cacheRoot, store.workspaceId, fresh.id)
    const snap = await captureSnapshot(store.workspacePath, freshCacheDir, ignorePatterns)
    fresh.snapshots[snap.snapshotId] = snap
    fresh.baselineSnapshotId = snap.snapshotId
    fresh.latestSnapshotId = snap.snapshotId
  }

  store.sessions.unshift(fresh)
  store.activeSessionId = fresh.id

  return {
    archivedSessionId,
    newActiveSessionId: fresh.id,
    freedBytes
  }
}

export async function clearArchivedSessionDiff(
  store: WorkspaceStore,
  sessionId: string,
  cacheRoot: string
): Promise<number> {
  const session = store.sessions.find((s) => s.id === sessionId)
  if (!session || session.status !== 'archived') return 0
  const cacheDir = getSessionCacheDir(cacheRoot, store.workspaceId, session.id)
  const freedBytes = await removeSessionDiffFiles(cacheDir)
  session.diffCleared = true
  session.snapshots = {}
  session.turns = session.turns.map((t) => ({ ...t, patchFile: null }))
  session.updatedAt = Date.now()
  return freedBytes
}

export async function deleteArchivedSession(
  store: WorkspaceStore,
  sessionId: string,
  cacheRoot: string
): Promise<number> {
  const idx = store.sessions.findIndex((s) => s.id === sessionId)
  if (idx < 0) return 0
  const session = store.sessions[idx]
  if (session.status !== 'archived') return 0
  const cacheDir = getSessionCacheDir(cacheRoot, store.workspaceId, session.id)
  const freedBytes = await removeSessionCacheDir(cacheDir)
  store.sessions.splice(idx, 1)
  return freedBytes
}
