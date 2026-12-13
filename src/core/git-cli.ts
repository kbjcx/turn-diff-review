import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

const GIT_MAX_BUFFER = 32 * 1024 * 1024

export type GitStatusEntry = {
  path: string
  indexStatus: string
  worktreeStatus: string
  origPath?: string
}

export type CommittedDiffEntry = {
  status: string
  path: string
  origPath?: string
}

async function runGitBuffer(cwd: string, args: string[]): Promise<Buffer> {
  const { stdout } = await execFileAsync('git', args, {
    cwd,
    encoding: 'buffer',
    maxBuffer: GIT_MAX_BUFFER,
    windowsHide: true
  })
  return Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout)
}

async function runGitText(cwd: string, args: string[]): Promise<string> {
  const buf = await runGitBuffer(cwd, args)
  return buf.toString('utf8')
}

export function normalizeRelPath(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\.\//, '')
}

export function isLocalSupportedPath(
  workspacePath: string | null | undefined,
  hostId: string | null | undefined
): { supported: boolean; reason: string | null } {
  if (!workspacePath) {
    return { supported: false, reason: 'No active workspace path.' }
  }
  if (hostId && hostId !== 'local') {
    return {
      supported: false,
      reason: `Remote workspace (${hostId}) is not supported in MVP; only local Git worktrees are supported.`
    }
  }
  const lower = workspacePath.toLowerCase()
  if (
    lower.startsWith('\\\\wsl$\\') ||
    lower.startsWith('\\\\wsl.localhost\\') ||
    lower.startsWith('//wsl.localhost/') ||
    lower.startsWith('//wsl$/')
  ) {
    return {
      supported: false,
      reason: 'WSL UNC workspaces are not supported in MVP; please use a local Git worktree.'
    }
  }
  return { supported: true, reason: null }
}

export async function isGitRepo(cwd: string): Promise<boolean> {
  try {
    const out = (await runGitText(cwd, ['rev-parse', '--is-inside-work-tree'])).trim()
    return out === 'true'
  } catch {
    return false
  }
}

export async function getHeadOid(cwd: string): Promise<string | null> {
  try {
    const out = (await runGitText(cwd, ['rev-parse', '--verify', 'HEAD'])).trim()
    return out.length > 0 ? out : null
  } catch {
    return null
  }
}

export async function getDirtyStatus(cwd: string): Promise<GitStatusEntry[]> {
  const buf = await runGitBuffer(cwd, ['status', '--porcelain=v1', '-z', '-uall'])
  const raw = buf.toString('utf8')
  if (!raw) return []

  const tokens = raw.split('\0')
  const entries: GitStatusEntry[] = []

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (!token || token.length < 3) continue
    const x = token[0] ?? ' '
    const y = token[1] ?? ' '
    const filePath = normalizeRelPath(token.slice(3))

    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') {
      const origRaw = tokens[i + 1]
      i += 1
      const origPath = origRaw ? normalizeRelPath(origRaw) : undefined
      entries.push({
        path: filePath,
        indexStatus: x,
        worktreeStatus: y,
        origPath
      })
      if (origPath && origPath !== filePath) {
        entries.push({
          path: origPath,
          indexStatus: 'D',
          worktreeStatus: ' '
        })
      }
    } else {
      entries.push({
        path: filePath,
        indexStatus: x,
        worktreeStatus: y
      })
    }
  }

  return entries
}

export async function getCommittedDiffPaths(
  cwd: string,
  oidA: string | null,
  oidB: string | null
): Promise<CommittedDiffEntry[]> {
  if (oidA === oidB) return []

  if (!oidA && oidB) {
    try {
      const buf = await runGitBuffer(cwd, ['ls-tree', '-r', '--name-only', '-z', oidB])
      return buf
        .toString('utf8')
        .split('\0')
        .filter(Boolean)
        .map((p: string) => ({ status: 'A', path: normalizeRelPath(p) }))
    } catch {
      return []
    }
  }

  if (oidA && !oidB) {
    try {
      const buf = await runGitBuffer(cwd, ['ls-tree', '-r', '--name-only', '-z', oidA])
      return buf
        .toString('utf8')
        .split('\0')
        .filter(Boolean)
        .map((p: string) => ({ status: 'D', path: normalizeRelPath(p) }))
    } catch {
      return []
    }
  }

  try {
    const buf = await runGitBuffer(cwd, ['diff', '--name-status', '-z', oidA!, oidB!])
    const tokens = buf.toString('utf8').split('\0')
    const out: CommittedDiffEntry[] = []
    for (let i = 0; i < tokens.length; i++) {
      const status = tokens[i]
      if (!status) continue
      if (status.startsWith('R') || status.startsWith('C')) {
        const origPath = tokens[i + 1] ? normalizeRelPath(tokens[i + 1]) : undefined
        const newPath = tokens[i + 2] ? normalizeRelPath(tokens[i + 2]) : undefined
        i += 2
        if (origPath) out.push({ status: 'D', path: origPath })
        if (newPath) out.push({ status: 'A', path: newPath, origPath })
      } else {
        const filePath = tokens[i + 1] ? normalizeRelPath(tokens[i + 1]) : undefined
        i += 1
        if (filePath) out.push({ status, path: filePath })
      }
    }
    return out
  } catch {
    return []
  }
}

export async function readGitObjectBuffer(
  cwd: string,
  oid: string,
  relPath: string
): Promise<Buffer | null> {
  try {
    return await runGitBuffer(cwd, ['show', `${oid}:${normalizeRelPath(relPath)}`])
  } catch {
    return null
  }
}

/**
 * Adds a local-only pattern (e.g. `.orca-turn-diff/`) to `<git-common-dir>/info/exclude`
 * so the custom-editor pointer file never pollutes `git status`, `git diff`, or `.gitignore`.
 */
export async function ensureLocalGitExclude(cwd: string, pattern: string): Promise<void> {
  try {
    const rawCommonDir = (await runGitText(cwd, ['rev-parse', '--git-common-dir'])).trim()
    if (!rawCommonDir) return
    const commonDir = path.isAbsolute(rawCommonDir)
      ? rawCommonDir
      : path.resolve(cwd, rawCommonDir)
    const infoDir = path.join(commonDir, 'info')
    const excludePath = path.join(infoDir, 'exclude')
    await fs.mkdir(infoDir, { recursive: true })
    let existing = ''
    try {
      existing = await fs.readFile(excludePath, 'utf8')
    } catch {
      existing = ''
    }
    const lines = existing.split(/\r?\n/).map((l) => l.trim())
    if (lines.includes(pattern)) return
    const prefix = existing.length > 0 && !existing.endsWith('\n') ? '\n' : ''
    await fs.writeFile(excludePath, `${existing}${prefix}${pattern}\n`, 'utf8')
  } catch {
    // Best-effort: snapshot-engine also ignores `.orca-turn-diff/**` directly.
  }
}
