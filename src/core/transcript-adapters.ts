import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export type TranscriptLookupContext = {
  agent: string | null
  workspacePath: string
  sessionId: string | null
  sinceTs?: number
  homeDir?: string
}

const TAIL_BYTES = 256 * 1024
const MAX_TITLE_LEN = 96

function cleanPromptSnippet(raw: string): string | null {
  const stripped = raw
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\r\n/g, '\n')
    .trim()

  const firstLine = stripped
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line.length > 0)

  if (!firstLine) return null
  if (firstLine.length <= MAX_TITLE_LEN) return firstLine
  return `${firstLine.slice(0, MAX_TITLE_LEN - 1)}…`
}

async function readTailUtf8(filePath: string, maxBytes = TAIL_BYTES): Promise<string | null> {
  try {
    const handle = await fs.open(filePath, 'r')
    try {
      const stat = await handle.stat()
      const length = Math.min(stat.size, maxBytes)
      const start = Math.max(0, stat.size - length)
      const buf = Buffer.alloc(length)
      await handle.read(buf, 0, length, start)
      return buf.toString('utf8')
    } finally {
      await handle.close()
    }
  } catch {
    return null
  }
}

function normalizePathForCompare(p: string): string {
  return path.resolve(p).replace(/\\/g, '/').toLowerCase().replace(/\/+$/, '')
}

function encodeClaudeProjectDir(workspacePath: string): string {
  return path.resolve(workspacePath).replace(/[^a-zA-Z0-9]/g, '-')
}

function extractTextFromContent(content: unknown): string | null {
  if (typeof content === 'string') return cleanPromptSnippet(content)
  if (Array.isArray(content)) {
    for (const part of content) {
      if (typeof part === 'string') {
        const cleaned = cleanPromptSnippet(part)
        if (cleaned) return cleaned
      } else if (part && typeof part === 'object') {
        const obj = part as Record<string, unknown>
        if (obj.type === 'tool_result') continue
        if (typeof obj.text === 'string') {
          const cleaned = cleanPromptSnippet(obj.text)
          if (cleaned) return cleaned
        }
      }
    }
  }
  return null
}

async function findNewestMatchingFile(
  dir: string,
  predicate: (name: string) => boolean,
  maxDepth = 3
): Promise<string[]> {
  const found: { filePath: string; mtimeMs: number }[] = []

  async function walk(current: string, depth: number): Promise<void> {
    if (depth < 0) return
    let entries
    try {
      entries = await fs.readdir(current, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) {
        await walk(full, depth - 1)
      } else if (entry.isFile() && predicate(entry.name)) {
        try {
          const st = await fs.stat(full)
          found.push({ filePath: full, mtimeMs: st.mtimeMs })
        } catch {
          // ignore
        }
      }
    }
  }

  await walk(dir, maxDepth)
  found.sort((a, b) => b.mtimeMs - a.mtimeMs)
  return found.map((f) => f.filePath)
}

function parseClaudeJsonlTail(tail: string): string | null {
  const lines = tail.split(/\r?\n/).reverse()
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed.startsWith('{')) continue
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>
      if (obj.isMeta === true) continue
      const type = obj.type
      const msg = (obj.message && typeof obj.message === 'object'
        ? (obj.message as Record<string, unknown>)
        : null)
      if (type === 'user' || msg?.role === 'user') {
        const text = extractTextFromContent(msg?.content ?? obj.content ?? obj.prompt)
        if (text) return text
      }
    } catch {
      // ignore partial tail line
    }
  }
  return null
}

async function extractClaudePrompt(ctx: TranscriptLookupContext): Promise<string | null> {
  const home = ctx.homeDir ?? os.homedir()
  const projectsDir = path.join(home, '.claude', 'projects')
  const encoded = encodeClaudeProjectDir(ctx.workspacePath)
  const candidates: string[] = []

  if (ctx.sessionId) {
    candidates.push(path.join(projectsDir, encoded, `${ctx.sessionId}.jsonl`))
  }

  const projectFiles = await findNewestMatchingFile(
    path.join(projectsDir, encoded),
    (name) => name.endsWith('.jsonl'),
    1
  )
  candidates.push(...projectFiles.slice(0, 3))

  if (candidates.length === 0) {
    const allRecent = await findNewestMatchingFile(
      projectsDir,
      (name) => (ctx.sessionId ? name.includes(ctx.sessionId) : name.endsWith('.jsonl')),
      2
    )
    const normWs = normalizePathForCompare(ctx.workspacePath)
    for (const file of allRecent.slice(0, 6)) {
      const tail = await readTailUtf8(file, 64 * 1024)
      if (tail && tail.toLowerCase().includes(normWs.slice(-24))) {
        candidates.push(file)
      }
    }
  }

  const seen = new Set<string>()
  for (const file of candidates) {
    if (seen.has(file)) continue
    seen.add(file)
    const tail = await readTailUtf8(file)
    if (!tail) continue
    const prompt = parseClaudeJsonlTail(tail)
    if (prompt) return prompt
  }
  return null
}

function parseCodexJsonlTail(tail: string, expectedCwd: string | null): string | null {
  const lines = tail.split(/\r?\n/)
  if (expectedCwd) {
    const normExpected = normalizePathForCompare(expectedCwd)
    let matchedCwd = false
    let sawCwd = false
    for (const line of lines) {
      if (!line.includes('cwd')) continue
      try {
        const obj = JSON.parse(line) as Record<string, unknown>
        const payload = obj.payload as Record<string, unknown> | undefined
        const cwd = typeof payload?.cwd === 'string' ? payload.cwd : typeof obj.cwd === 'string' ? obj.cwd : null
        if (cwd) {
          sawCwd = true
          if (normalizePathForCompare(cwd) === normExpected) {
            matchedCwd = true
            break
          }
        }
      } catch {
        // ignore
      }
    }
    if (sawCwd && !matchedCwd) return null
  }

  for (let i = lines.length - 1; i >= 0; i--) {
    const trimmed = lines[i].trim()
    if (!trimmed.startsWith('{')) continue
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>
      const payload = (obj.payload && typeof obj.payload === 'object'
        ? (obj.payload as Record<string, unknown>)
        : null)

      if (obj.type === 'event_msg' && payload?.type === 'user_message') {
        const text = extractTextFromContent(payload.message ?? payload.text ?? payload.content)
        if (text) return text
      }

      if (obj.type === 'response_item' && payload?.role === 'user') {
        const text = extractTextFromContent(payload.content)
        if (text) return text
      }

      if (obj.role === 'user') {
        const text = extractTextFromContent(obj.content ?? obj.message)
        if (text) return text
      }
    } catch {
      // ignore partial line
    }
  }
  return null
}

async function extractCodexPrompt(ctx: TranscriptLookupContext): Promise<string | null> {
  const home = ctx.homeDir ?? os.homedir()
  const sessionsDir = path.join(home, '.codex', 'sessions')
  const files = await findNewestMatchingFile(
    sessionsDir,
    (name) => name.endsWith('.jsonl'),
    4
  )

  const prioritized = ctx.sessionId
    ? [
        ...files.filter((f) => path.basename(f).includes(ctx.sessionId!)),
        ...files.filter((f) => !path.basename(f).includes(ctx.sessionId!))
      ]
    : files

  for (const file of prioritized.slice(0, 8)) {
    const tail = await readTailUtf8(file)
    if (!tail) continue
    const prompt = parseCodexJsonlTail(tail, ctx.sessionId && file.includes(ctx.sessionId) ? null : ctx.workspacePath)
    if (prompt) return prompt
  }
  return null
}

function parseCopilotEventsTail(tail: string): string | null {
  const lines = tail.split(/\r?\n/).reverse()
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed.startsWith('{')) continue
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>
      const type = String(obj.type ?? obj.event ?? '')
      const data = (obj.data && typeof obj.data === 'object'
        ? (obj.data as Record<string, unknown>)
        : null)
      if (
        type === 'user.message' ||
        type === 'user_message' ||
        obj.role === 'user' ||
        data?.role === 'user'
      ) {
        const text = extractTextFromContent(
          data?.content ?? data?.prompt ?? data?.text ?? obj.content ?? obj.prompt ?? obj.message
        )
        if (text) return text
      }
    } catch {
      // ignore
    }
  }
  return null
}

async function extractCopilotPrompt(ctx: TranscriptLookupContext): Promise<string | null> {
  const home = ctx.homeDir ?? os.homedir()
  const stateDir = path.join(home, '.copilot', 'session-state')
  const files = await findNewestMatchingFile(
    stateDir,
    (name) => name.endsWith('.jsonl') || name.endsWith('.json'),
    3
  )

  const prioritized = ctx.sessionId
    ? [
        ...files.filter((f) => f.includes(ctx.sessionId!)),
        ...files.filter((f) => !f.includes(ctx.sessionId!))
      ]
    : files

  for (const file of prioritized.slice(0, 6)) {
    const tail = await readTailUtf8(file)
    if (!tail) continue
    const prompt = parseCopilotEventsTail(tail)
    if (prompt) return prompt
  }
  return null
}

async function extractAntigravityPrompt(_ctx: TranscriptLookupContext): Promise<string | null> {
  // Orca's agent.listSessions intentionally omits Antigravity IDE transcripts.
  // Return null to trigger the clean change-summary fallback + manual rename.
  return null
}

export async function extractLatestPrompt(ctx: TranscriptLookupContext): Promise<string | null> {
  const agent = (ctx.agent ?? '').toLowerCase()
  try {
    if (agent.includes('claude')) {
      return await extractClaudePrompt(ctx)
    }
    if (agent.includes('codex')) {
      return await extractCodexPrompt(ctx)
    }
    if (agent.includes('copilot')) {
      return await extractCopilotPrompt(ctx)
    }
    if (agent.includes('antigravity')) {
      return await extractAntigravityPrompt(ctx)
    }
  } catch {
    return null
  }
  return null
}

export function buildFallbackTurnTitle(
  source: 'agent' | 'manual-edit' | 'checkpoint',
  filePaths: string[]
): string {
  if (source === 'manual-edit') {
    if (filePaths.length === 0) return 'Manual edit'
    if (filePaths.length === 1) return `Manual edit: ${path.posix.basename(filePaths[0])}`
    return `Manual edit: ${path.posix.basename(filePaths[0])} (+${filePaths.length - 1} files)`
  }
  if (source === 'checkpoint') {
    if (filePaths.length === 0) return 'Manual checkpoint'
    if (filePaths.length === 1) return `Checkpoint: ${path.posix.basename(filePaths[0])}`
    return `Checkpoint: ${path.posix.basename(filePaths[0])} (+${filePaths.length - 1} files)`
  }
  if (filePaths.length === 0) return 'Conversation turn (no file changes)'
  if (filePaths.length === 1) return `Updated ${path.posix.basename(filePaths[0])}`
  return `Updated ${path.posix.basename(filePaths[0])} (+${filePaths.length - 1} files)`
}
