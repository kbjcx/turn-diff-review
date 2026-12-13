import type { DiffHunk, DiffLine, FileDiffPayload } from '../types'

type RawEditOp = {
  type: 'equal' | 'del' | 'add'
  oldLine: number | null
  newLine: number | null
  content: string
}

const MAX_MYERS_LINES = 6000
const MAX_MYERS_D = 1500

export function splitLines(text: string): string[] {
  if (text.length === 0) return []
  const normalized = text.replace(/\r\n/g, '\n')
  const lines = normalized.split('\n')
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop()
  }
  return lines
}

function fallbackDiffOps(a: string[], b: string[]): RawEditOp[] {
  let prefix = 0
  const minLen = Math.min(a.length, b.length)
  while (prefix < minLen && a[prefix] === b[prefix]) {
    prefix++
  }

  let suffix = 0
  while (
    suffix < minLen - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++
  }

  const ops: RawEditOp[] = []
  for (let i = 0; i < prefix; i++) {
    ops.push({ type: 'equal', oldLine: i + 1, newLine: i + 1, content: a[i] })
  }
  for (let i = prefix; i < a.length - suffix; i++) {
    ops.push({ type: 'del', oldLine: i + 1, newLine: null, content: a[i] })
  }
  for (let j = prefix; j < b.length - suffix; j++) {
    ops.push({ type: 'add', oldLine: null, newLine: j + 1, content: b[j] })
  }
  for (let s = 0; s < suffix; s++) {
    const oldIdx = a.length - suffix + s
    const newIdx = b.length - suffix + s
    ops.push({ type: 'equal', oldLine: oldIdx + 1, newLine: newIdx + 1, content: a[oldIdx] })
  }
  return ops
}

function computeMyersOps(a: string[], b: string[]): RawEditOp[] {
  const n = a.length
  const m = b.length

  if (n === 0 && m === 0) return []
  if (n === 0) {
    return b.map((content, idx) => ({ type: 'add', oldLine: null, newLine: idx + 1, content }))
  }
  if (m === 0) {
    return a.map((content, idx) => ({ type: 'del', oldLine: idx + 1, newLine: null, content }))
  }
  if (n + m > MAX_MYERS_LINES) {
    return fallbackDiffOps(a, b)
  }

  // Trim common prefix and suffix to shrink Myers search space dramatically.
  let prefix = 0
  const minLen = Math.min(n, m)
  while (prefix < minLen && a[prefix] === b[prefix]) {
    prefix++
  }
  let suffix = 0
  while (suffix < minLen - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) {
    suffix++
  }

  const aMid = a.slice(prefix, n - suffix)
  const bMid = b.slice(prefix, m - suffix)
  const N = aMid.length
  const M = bMid.length

  if (N === 0 || M === 0) {
    return fallbackDiffOps(a, b)
  }

  const maxD = Math.min(N + M, MAX_MYERS_D)
  const offset = maxD
  const v = new Int32Array(2 * maxD + 1)
  const trace: Int32Array[] = []
  let foundD = -1

  for (let d = 0; d <= maxD; d++) {
    trace.push(v.slice())
    for (let k = -d; k <= d; k += 2) {
      let x: number
      if (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) {
        x = v[offset + k + 1]
      } else {
        x = v[offset + k - 1] + 1
      }
      let y = x - k
      while (x < N && y < M && aMid[x] === bMid[y]) {
        x++
        y++
      }
      v[offset + k] = x
      if (x >= N && y >= M) {
        foundD = d
        break
      }
    }
    if (foundD !== -1) break
  }

  if (foundD === -1) {
    return fallbackDiffOps(a, b)
  }

  const midOps: RawEditOp[] = []
  let x = N
  let y = M

  for (let d = foundD; d > 0; d--) {
    const prevV = trace[d]
    const k = x - y
    let prevK: number
    if (k === -d || (k !== d && prevV[offset + k - 1] < prevV[offset + k + 1])) {
      prevK = k + 1
    } else {
      prevK = k - 1
    }
    const prevX = prevV[offset + prevK]
    const prevY = prevX - prevK

    while (x > prevX && y > prevY) {
      midOps.push({
        type: 'equal',
        oldLine: prefix + x,
        newLine: prefix + y,
        content: aMid[x - 1]
      })
      x--
      y--
    }

    if (x === prevX) {
      midOps.push({
        type: 'add',
        oldLine: null,
        newLine: prefix + y,
        content: bMid[y - 1]
      })
      y--
    } else {
      midOps.push({
        type: 'del',
        oldLine: prefix + x,
        newLine: null,
        content: aMid[x - 1]
      })
      x--
    }
  }

  while (x > 0 && y > 0) {
    midOps.push({
      type: 'equal',
      oldLine: prefix + x,
      newLine: prefix + y,
      content: aMid[x - 1]
    })
    x--
    y--
  }

  midOps.reverse()

  const ops: RawEditOp[] = []
  for (let i = 0; i < prefix; i++) {
    ops.push({ type: 'equal', oldLine: i + 1, newLine: i + 1, content: a[i] })
  }
  for (const op of midOps) {
    ops.push(op)
  }
  for (let s = 0; s < suffix; s++) {
    const oldIdx = n - suffix + s
    const newIdx = m - suffix + s
    ops.push({ type: 'equal', oldLine: oldIdx + 1, newLine: newIdx + 1, content: a[oldIdx] })
  }
  return ops
}

export function buildUnifiedHunks(
  oldText: string,
  newText: string,
  contextLines = 3
): { hunks: DiffHunk[]; additions: number; deletions: number } {
  const oldLines = splitLines(oldText)
  const newLines = splitLines(newText)
  const ops = computeMyersOps(oldLines, newLines)

  const changeIndices: number[] = []
  let additions = 0
  let deletions = 0
  for (let i = 0; i < ops.length; i++) {
    if (ops[i].type === 'add') {
      additions++
      changeIndices.push(i)
    } else if (ops[i].type === 'del') {
      deletions++
      changeIndices.push(i)
    }
  }

  if (changeIndices.length === 0) {
    return { hunks: [], additions: 0, deletions: 0 }
  }

  const ranges: { start: number; end: number }[] = []
  for (const idx of changeIndices) {
    const start = Math.max(0, idx - contextLines)
    const end = Math.min(ops.length - 1, idx + contextLines)
    const last = ranges[ranges.length - 1]
    if (last && start <= last.end + 1) {
      last.end = Math.max(last.end, end)
    } else {
      ranges.push({ start, end })
    }
  }

  const hunks: DiffHunk[] = []
  for (const range of ranges) {
    const lines: DiffLine[] = []
    let oldStart: number | null = null
    let newStart: number | null = null
    let oldCount = 0
    let newCount = 0

    for (let i = range.start; i <= range.end; i++) {
      const op = ops[i]
      if (op.type === 'equal') {
        if (oldStart === null && op.oldLine !== null) oldStart = op.oldLine
        if (newStart === null && op.newLine !== null) newStart = op.newLine
        oldCount++
        newCount++
        lines.push({
          type: 'context',
          oldLine: op.oldLine,
          newLine: op.newLine,
          content: op.content
        })
      } else if (op.type === 'del') {
        if (oldStart === null && op.oldLine !== null) oldStart = op.oldLine
        oldCount++
        lines.push({
          type: 'del',
          oldLine: op.oldLine,
          newLine: null,
          content: op.content
        })
      } else {
        if (newStart === null && op.newLine !== null) newStart = op.newLine
        newCount++
        lines.push({
          type: 'add',
          oldLine: null,
          newLine: op.newLine,
          content: op.content
        })
      }
    }

    const resolvedOldStart = oldStart ?? (oldCount === 0 ? 0 : 1)
    const resolvedNewStart = newStart ?? (newCount === 0 ? 0 : 1)
    const header = `@@ -${resolvedOldStart},${oldCount} +${resolvedNewStart},${newCount} @@`
    hunks.push({
      header,
      oldStart: resolvedOldStart,
      oldCount,
      newStart: resolvedNewStart,
      newCount,
      lines
    })
  }

  return { hunks, additions, deletions }
}

export function formatUnifiedPatch(files: FileDiffPayload[]): string {
  const chunks: string[] = []
  for (const file of files) {
    chunks.push(`diff --git a/${file.path} b/${file.path}`)
    if (file.status === 'added') {
      chunks.push('--- /dev/null')
      chunks.push(`+++ b/${file.path}`)
    } else if (file.status === 'deleted') {
      chunks.push(`--- a/${file.path}`)
      chunks.push('+++ /dev/null')
    } else {
      chunks.push(`--- a/${file.path}`)
      chunks.push(`+++ b/${file.path}`)
    }
    if (file.binary) {
      chunks.push(`Binary files a/${file.path} and b/${file.path} differ`)
      continue
    }
    if (file.tooLarge) {
      chunks.push(`# File exceeds diff size limit (${file.size} bytes)`)
      continue
    }
    for (const hunk of file.hunks) {
      chunks.push(hunk.header)
      for (const line of hunk.lines) {
        const prefix = line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' '
        chunks.push(`${prefix}${line.content}`)
      }
    }
  }
  return chunks.join('\n') + (chunks.length > 0 ? '\n' : '')
}
