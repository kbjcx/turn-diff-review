import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'
import type {
  FileChangeStatus,
  FileDiffPayload,
  FileSnap,
  SnapshotManifest,
  TurnFileSummary
} from '../types'
import {
  getCommittedDiffPaths,
  getDirtyStatus,
  getHeadOid,
  normalizeRelPath,
  readGitObjectBuffer
} from './git-cli'
import { buildUnifiedHunks, formatUnifiedPatch } from './myers-diff'

export const MAX_TEXT_FILE_BYTES = 500 * 1024
export const MAX_SINGLE_FILE_DIFF_BYTES = 700 * 1024

export function getDefaultCacheRoot(): string {
  return path.join(os.homedir(), '.orca-turn-diff-cache')
}

export function hashWorkspaceKey(workspaceId: string): string {
  return createHash('sha256').update(workspaceId).digest('hex').slice(0, 16)
}

export function getWorkspaceCacheDir(cacheRoot: string, workspaceId: string): string {
  return path.join(cacheRoot, hashWorkspaceKey(workspaceId))
}

export function getSessionCacheDir(
  cacheRoot: string,
  workspaceId: string,
  sessionId: string
): string {
  return path.join(getWorkspaceCacheDir(cacheRoot, workspaceId), 'sessions', sessionId)
}

function sha256Buffer(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex')
}

function isBinaryBuffer(buf: Buffer): boolean {
  const sampleLen = Math.min(buf.length, 8192)
  for (let i = 0; i < sampleLen; i++) {
    if (buf[i] === 0) return true
  }
  return false
}

export function parseIgnorePatterns(raw: string): RegExp[] {
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'))
    .map(globToRegExp)
}

function globToRegExp(pattern: string): RegExp {
  const normalized = normalizeRelPath(pattern)
  let regex = '^'
  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i]
    if (ch === '*') {
      if (normalized[i + 1] === '*') {
        if (normalized[i + 2] === '/') {
          regex += '(?:.*/)?'
          i += 2
        } else {
          regex += '.*'
          i += 1
        }
      } else {
        regex += '[^/]*'
      }
    } else if (ch === '?') {
      regex += '[^/]'
    } else if ('.+^${}()|[]\\'.includes(ch)) {
      regex += '\\' + ch
    } else {
      regex += ch
    }
  }
  regex += '$'
  return new RegExp(regex, 'i')
}

export const INTERNAL_IGNORE_PREFIX = '.orca-turn-diff/'

export function matchesIgnore(relPath: string, patterns: RegExp[]): boolean {
  const norm = normalizeRelPath(relPath)
  if (norm === '.orca-turn-diff' || norm.startsWith(INTERNAL_IGNORE_PREFIX)) {
    return true
  }
  const base = path.posix.basename(norm)
  return patterns.some((re) => re.test(norm) || re.test(base))
}

async function writeBlob(sessionCacheDir: string, buf: Buffer): Promise<string> {
  const hash = sha256Buffer(buf)
  const blobsDir = path.join(sessionCacheDir, 'blobs')
  const target = path.join(blobsDir, `${hash}.gz`)
  try {
    await fs.access(target)
    return hash
  } catch {
    await fs.mkdir(blobsDir, { recursive: true })
    await fs.writeFile(target, gzipSync(buf))
    return hash
  }
}

export async function readBlob(sessionCacheDir: string, hash: string): Promise<Buffer | null> {
  const target = path.join(sessionCacheDir, 'blobs', `${hash}.gz`)
  try {
    const gz = await fs.readFile(target)
    return gunzipSync(gz)
  } catch {
    return null
  }
}

function classifyBuffer(buf: Buffer): { kind: 'text' | 'binary' | 'too_large'; size: number } {
  if (buf.length > MAX_TEXT_FILE_BYTES) {
    return { kind: 'too_large', size: buf.length }
  }
  if (isBinaryBuffer(buf)) {
    return { kind: 'binary', size: buf.length }
  }
  return { kind: 'text', size: buf.length }
}

async function snapshotDiskFile(
  repoPath: string,
  relPath: string,
  sessionCacheDir: string
): Promise<FileSnap> {
  const absPath = path.join(repoPath, ...relPath.split('/'))
  try {
    const stat = await fs.stat(absPath)
    if (!stat.isFile()) {
      return { kind: 'deleted', blobHash: null, size: 0 }
    }
    if (stat.size > MAX_TEXT_FILE_BYTES) {
      return { kind: 'too_large', blobHash: null, size: stat.size }
    }
    const buf = await fs.readFile(absPath)
    const classified = classifyBuffer(buf)
    if (classified.kind === 'binary') {
      return { kind: 'binary', blobHash: sha256Buffer(buf), size: buf.length }
    }
    const blobHash = await writeBlob(sessionCacheDir, buf)
    return { kind: 'text', blobHash, size: buf.length }
  } catch {
    return { kind: 'deleted', blobHash: null, size: 0 }
  }
}

async function snapshotHeadFile(
  repoPath: string,
  headOid: string,
  relPath: string,
  sessionCacheDir: string
): Promise<FileSnap> {
  const buf = await readGitObjectBuffer(repoPath, headOid, relPath)
  if (!buf) {
    return { kind: 'deleted', blobHash: null, size: 0 }
  }
  const classified = classifyBuffer(buf)
  if (classified.kind === 'too_large') {
    return { kind: 'too_large', blobHash: null, size: buf.length }
  }
  if (classified.kind === 'binary') {
    return { kind: 'binary', blobHash: sha256Buffer(buf), size: buf.length }
  }
  const blobHash = await writeBlob(sessionCacheDir, buf)
  return { kind: 'text', blobHash, size: buf.length }
}

export async function captureSnapshot(
  repoPath: string,
  sessionCacheDir: string,
  ignorePatternsRaw = ''
): Promise<SnapshotManifest> {
  const ignoreRegexes = parseIgnorePatterns(ignorePatternsRaw)
  const [headOid, statusEntries] = await Promise.all([
    getHeadOid(repoPath),
    getDirtyStatus(repoPath)
  ])

  const dirtyFiles: Record<string, FileSnap> = {}
  const headBlobs: Record<string, FileSnap> = {}
  const seen = new Set<string>()

  for (const entry of statusEntries) {
    const relPath = normalizeRelPath(entry.path)
    if (seen.has(relPath) || matchesIgnore(relPath, ignoreRegexes)) continue
    seen.add(relPath)

    const diskSnap = await snapshotDiskFile(repoPath, relPath, sessionCacheDir)
    dirtyFiles[relPath] = diskSnap

    if (headOid) {
      headBlobs[relPath] = await snapshotHeadFile(repoPath, headOid, relPath, sessionCacheDir)
    }
  }

  return {
    snapshotId: `snap_${randomUUID().slice(0, 12)}`,
    createdAt: Date.now(),
    headOid,
    dirtyFiles,
    headBlobs
  }
}

type ResolvedFileContent = {
  snap: FileSnap
  text: string | null
}

async function resolveFileAtSnapshot(
  repoPath: string,
  sessionCacheDir: string,
  snap: SnapshotManifest,
  otherSnap: SnapshotManifest,
  relPath: string
): Promise<ResolvedFileContent> {
  const dirty = snap.dirtyFiles[relPath]
  if (dirty) {
    if (dirty.kind === 'text' && dirty.blobHash) {
      const buf = await readBlob(sessionCacheDir, dirty.blobHash)
      return { snap: dirty, text: buf ? buf.toString('utf8') : '' }
    }
    return { snap: dirty, text: null }
  }

  // Not dirty in `snap`: content equals `snap.headOid:relPath`.
  if (!snap.headOid) {
    return { snap: { kind: 'deleted', blobHash: null, size: 0 }, text: null }
  }

  const cachedHead =
    snap.headBlobs[relPath] ??
    (otherSnap.headOid === snap.headOid ? otherSnap.headBlobs[relPath] : undefined)

  if (cachedHead) {
    if (cachedHead.kind === 'text' && cachedHead.blobHash) {
      const buf = await readBlob(sessionCacheDir, cachedHead.blobHash)
      return { snap: cachedHead, text: buf ? buf.toString('utf8') : '' }
    }
    return { snap: cachedHead, text: null }
  }

  const buf = await readGitObjectBuffer(repoPath, snap.headOid, relPath)
  if (!buf) {
    return { snap: { kind: 'deleted', blobHash: null, size: 0 }, text: null }
  }
  const classified = classifyBuffer(buf)
  if (classified.kind === 'too_large') {
    return { snap: { kind: 'too_large', blobHash: null, size: buf.length }, text: null }
  }
  if (classified.kind === 'binary') {
    return { snap: { kind: 'binary', blobHash: sha256Buffer(buf), size: buf.length }, text: null }
  }
  return {
    snap: { kind: 'text', blobHash: sha256Buffer(buf), size: buf.length },
    text: buf.toString('utf8')
  }
}

function fileSnapsEqual(a: FileSnap, b: FileSnap): boolean {
  if (a.kind !== b.kind) return false
  if (a.kind === 'deleted') return true
  if (a.blobHash && b.blobHash) return a.blobHash === b.blobHash
  return a.size === b.size && a.blobHash === b.blobHash
}

function deriveStatus(a: FileSnap, b: FileSnap): FileChangeStatus {
  if (a.kind === 'deleted' && b.kind !== 'deleted') return 'added'
  if (a.kind !== 'deleted' && b.kind === 'deleted') return 'deleted'
  return 'modified'
}

export async function collectCandidatePaths(
  repoPath: string,
  snapA: SnapshotManifest,
  snapB: SnapshotManifest
): Promise<string[]> {
  const paths = new Set<string>([
    ...Object.keys(snapA.dirtyFiles),
    ...Object.keys(snapB.dirtyFiles)
  ])
  if (snapA.headOid !== snapB.headOid) {
    const committed = await getCommittedDiffPaths(repoPath, snapA.headOid, snapB.headOid)
    for (const entry of committed) {
      paths.add(entry.path)
    }
  }
  return Array.from(paths).sort()
}

export async function computeFileDiff(
  repoPath: string,
  sessionCacheDir: string,
  snapA: SnapshotManifest,
  snapB: SnapshotManifest,
  relPath: string
): Promise<FileDiffPayload | null> {
  const [resA, resB] = await Promise.all([
    resolveFileAtSnapshot(repoPath, sessionCacheDir, snapA, snapB, relPath),
    resolveFileAtSnapshot(repoPath, sessionCacheDir, snapB, snapA, relPath)
  ])

  if (fileSnapsEqual(resA.snap, resB.snap)) {
    return null
  }

  const status = deriveStatus(resA.snap, resB.snap)
  const size = Math.max(resA.snap.size, resB.snap.size)
  const binary = resA.snap.kind === 'binary' || resB.snap.kind === 'binary'
  const tooLarge = resA.snap.kind === 'too_large' || resB.snap.kind === 'too_large'

  if (binary || tooLarge) {
    return {
      path: relPath,
      status,
      additions: 0,
      deletions: 0,
      binary,
      tooLarge,
      truncated: false,
      size,
      hunks: []
    }
  }

  const oldText = resA.text ?? ''
  const newText = resB.text ?? ''
  const { hunks, additions, deletions } = buildUnifiedHunks(oldText, newText, 3)

  // Keep single-file RPC payload safely below Orca's 1 MiB limit.
  let byteEstimate = 0
  const boundedHunks = []
  let truncated = false
  for (const hunk of hunks) {
    let hunkBytes = hunk.header.length + 64
    for (const line of hunk.lines) {
      hunkBytes += line.content.length + 32
    }
    if (byteEstimate + hunkBytes > MAX_SINGLE_FILE_DIFF_BYTES) {
      truncated = true
      break
    }
    byteEstimate += hunkBytes
    boundedHunks.push(hunk)
  }

  return {
    path: relPath,
    status,
    additions,
    deletions,
    binary: false,
    tooLarge: false,
    truncated,
    size,
    hunks: boundedHunks
  }
}

export async function computeRangeDiffSummary(
  repoPath: string,
  sessionCacheDir: string,
  snapA: SnapshotManifest,
  snapB: SnapshotManifest
): Promise<{
  files: TurnFileSummary[]
  diffs: FileDiffPayload[]
  totalAdditions: number
  totalDeletions: number
}> {
  const candidates = await collectCandidatePaths(repoPath, snapA, snapB)
  const files: TurnFileSummary[] = []
  const diffs: FileDiffPayload[] = []
  let totalAdditions = 0
  let totalDeletions = 0

  for (const relPath of candidates) {
    const diff = await computeFileDiff(repoPath, sessionCacheDir, snapA, snapB, relPath)
    if (!diff) continue
    const bResolved = await resolveFileAtSnapshot(repoPath, sessionCacheDir, snapB, snapA, relPath)
    diffs.push(diff)
    files.push({
      path: diff.path,
      status: diff.status,
      additions: diff.additions,
      deletions: diff.deletions,
      binary: diff.binary,
      tooLarge: diff.tooLarge,
      size: diff.size,
      fileHash: bResolved.snap.blobHash
    })
    totalAdditions += diff.additions
    totalDeletions += diff.deletions
  }

  return { files, diffs, totalAdditions, totalDeletions }
}

export async function writeTurnPatchFile(
  sessionCacheDir: string,
  turnIndex: number,
  diffs: FileDiffPayload[]
): Promise<string> {
  const turnsDir = path.join(sessionCacheDir, 'turns')
  await fs.mkdir(turnsDir, { recursive: true })
  const filename = `turn-${String(turnIndex).padStart(3, '0')}.patch.gz`
  const patchText = formatUnifiedPatch(diffs)
  await fs.writeFile(path.join(turnsDir, filename), gzipSync(Buffer.from(patchText, 'utf8')))
  return filename
}

export async function getDirectorySizeBytes(dirPath: string): Promise<number> {
  try {
    const entries = await fs.readdir(dirPath, { withFileTypes: true })
    let total = 0
    for (const entry of entries) {
      const full = path.join(dirPath, entry.name)
      if (entry.isDirectory()) {
        total += await getDirectorySizeBytes(full)
      } else if (entry.isFile()) {
        const stat = await fs.stat(full)
        total += stat.size
      }
    }
    return total
  } catch {
    return 0
  }
}

export async function removeSessionDiffFiles(sessionCacheDir: string): Promise<number> {
  const turnsDir = path.join(sessionCacheDir, 'turns')
  const blobsDir = path.join(sessionCacheDir, 'blobs')
  const [turnsBytes, blobsBytes] = await Promise.all([
    getDirectorySizeBytes(turnsDir),
    getDirectorySizeBytes(blobsDir)
  ])
  await Promise.all([
    fs.rm(turnsDir, { recursive: true, force: true }),
    fs.rm(blobsDir, { recursive: true, force: true })
  ])
  return turnsBytes + blobsBytes
}

export async function removeSessionCacheDir(sessionCacheDir: string): Promise<number> {
  const bytes = await getDirectorySizeBytes(sessionCacheDir)
  await fs.rm(sessionCacheDir, { recursive: true, force: true })
  return bytes
}

export async function removeWorkspaceCacheDir(
  cacheRoot: string,
  workspaceId: string
): Promise<number> {
  const dir = getWorkspaceCacheDir(cacheRoot, workspaceId)
  const bytes = await getDirectorySizeBytes(dir)
  await fs.rm(dir, { recursive: true, force: true })
  return bytes
}
