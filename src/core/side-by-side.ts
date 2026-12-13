import type { DiffLine } from '../types'

export type InlineSpan = {
  text: string
  changed: boolean
}

export type SplitCell = {
  lineNum: number
  type: 'context' | 'del' | 'add'
  content: string
  spans: InlineSpan[]
}

export type SplitRow = {
  left: SplitCell | null
  right: SplitCell | null
}

/**
 * Computes crisp prefix/suffix inline change spans between a paired deleted and added line.
 * Keeps highlighting clean and fast without pathological O(N^2) behavior on minified lines.
 */
export function computeInlineDiffSpans(
  oldStr: string,
  newStr: string
): { oldSpans: InlineSpan[]; newSpans: InlineSpan[] } {
  if (oldStr === newStr) {
    return {
      oldSpans: oldStr ? [{ text: oldStr, changed: false }] : [],
      newSpans: newStr ? [{ text: newStr, changed: false }] : []
    }
  }

  // Tokenize by word / whitespace / punctuation boundaries for cleaner visual highlights
  const oldToks = oldStr.match(/[a-zA-Z0-9_$]+|\s+|[^\w\s]/g) ?? []
  const newToks = newStr.match(/[a-zA-Z0-9_$]+|\s+|[^\w\s]/g) ?? []

  let prefix = 0
  const minLen = Math.min(oldToks.length, newToks.length)
  while (prefix < minLen && oldToks[prefix] === newToks[prefix]) {
    prefix++
  }

  let suffix = 0
  while (
    suffix < minLen - prefix &&
    oldToks[oldToks.length - 1 - suffix] === newToks[newToks.length - 1 - suffix]
  ) {
    suffix++
  }

  // If the entire line changed with zero shared tokens, don't highlight the whole line twice
  if (prefix === 0 && suffix === 0) {
    return {
      oldSpans: oldStr ? [{ text: oldStr, changed: false }] : [],
      newSpans: newStr ? [{ text: newStr, changed: false }] : []
    }
  }

  const build = (toks: string[]): InlineSpan[] => {
    const spans: InlineSpan[] = []
    const head = toks.slice(0, prefix).join('')
    const mid = toks.slice(prefix, toks.length - suffix).join('')
    const tail = suffix > 0 ? toks.slice(toks.length - suffix).join('') : ''
    if (head) spans.push({ text: head, changed: false })
    if (mid) spans.push({ text: mid, changed: true })
    if (tail) spans.push({ text: tail, changed: false })
    return spans
  }

  return {
    oldSpans: build(oldToks),
    newSpans: build(newToks)
  }
}

/**
 * Aligns unified hunk DiffLines into Side-by-Side rows:
 * - context lines appear symmetrically on left and right
 * - contiguous del blocks followed by add blocks are paired line-for-line with inline diff spans
 */
export function alignHunkToSplitRows(lines: DiffLine[]): SplitRow[] {
  const rows: SplitRow[] = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]
    if (line.type === 'context') {
      const spans: InlineSpan[] = line.content ? [{ text: line.content, changed: false }] : []
      rows.push({
        left: {
          lineNum: line.oldLine ?? 0,
          type: 'context',
          content: line.content,
          spans
        },
        right: {
          lineNum: line.newLine ?? 0,
          type: 'context',
          content: line.content,
          spans
        }
      })
      i++
      continue
    }

    const delBlock: DiffLine[] = []
    while (i < lines.length && lines[i].type === 'del') {
      delBlock.push(lines[i])
      i++
    }
    const addBlock: DiffLine[] = []
    while (i < lines.length && lines[i].type === 'add') {
      addBlock.push(lines[i])
      i++
    }

    const pairCount = Math.max(delBlock.length, addBlock.length)
    for (let k = 0; k < pairCount; k++) {
      const delLine = delBlock[k] ?? null
      const addLine = addBlock[k] ?? null

      if (delLine && addLine) {
        const { oldSpans, newSpans } = computeInlineDiffSpans(delLine.content, addLine.content)
        rows.push({
          left: {
            lineNum: delLine.oldLine ?? 0,
            type: 'del',
            content: delLine.content,
            spans: oldSpans
          },
          right: {
            lineNum: addLine.newLine ?? 0,
            type: 'add',
            content: addLine.content,
            spans: newSpans
          }
        })
      } else if (delLine) {
        rows.push({
          left: {
            lineNum: delLine.oldLine ?? 0,
            type: 'del',
            content: delLine.content,
            spans: delLine.content ? [{ text: delLine.content, changed: false }] : []
          },
          right: null
        })
      } else if (addLine) {
        rows.push({
          left: null,
          right: {
            lineNum: addLine.newLine ?? 0,
            type: 'add',
            content: addLine.content,
            spans: addLine.content ? [{ text: addLine.content, changed: false }] : []
          }
        })
      }
    }
  }

  return rows
}
