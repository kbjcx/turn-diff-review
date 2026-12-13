import { createHash, randomUUID } from 'node:crypto'
import type {
  AnnotationAnchor,
  AnnotationRecord,
  AnnotationScope,
  AnnotationStatus,
  AnnotationTag,
  DiffRangeMode,
  FileDiffPayload,
  SessionRecord,
  SubmitMode,
  TurnRecord
} from '../types'

const TAG_LABELS: Record<AnnotationTag, string> = {
  change: '修改要求 / Change Request',
  delete: '建议删除 / Suggest Delete',
  question: '疑问 / Question',
  risk: '风险 / Risk',
  note: '非阻塞备注 / Note'
}

export function hashSnippet(lines: string[]): string | null {
  if (lines.length === 0) return null
  return createHash('sha256').update(lines.join('\n')).digest('hex').slice(0, 16)
}

export function createAnnotationRecord(input: {
  sessionId: string
  turnId: string
  scope: AnnotationScope
  tag: AnnotationTag
  body: string
  suggestedCode?: string | null
  anchor: AnnotationAnchor
}): AnnotationRecord {
  const now = Date.now()
  const snippetLines = input.anchor.snippetLines ?? []
  return {
    id: `ann_${randomUUID().slice(0, 10)}`,
    sessionId: input.sessionId,
    turnId: input.turnId,
    scope: input.scope,
    tag: input.tag,
    body: input.body.trim(),
    suggestedCode:
      typeof input.suggestedCode === 'string' && input.suggestedCode.length > 0
        ? input.suggestedCode
        : null,
    anchor: {
      filePath: input.anchor.filePath ?? null,
      side: input.anchor.side ?? null,
      startLine: input.anchor.startLine ?? null,
      endLine: input.anchor.endLine ?? null,
      snippetLines,
      snippetHash: input.anchor.snippetHash ?? hashSnippet(snippetLines)
    },
    status: 'draft',
    createdAt: now,
    updatedAt: now,
    sentAt: null,
    sentTerminalId: null,
    outdated: null
  }
}

export function updateAnnotationRecord(
  record: AnnotationRecord,
  patch: {
    body?: string
    tag?: AnnotationTag
    suggestedCode?: string | null
    status?: AnnotationStatus
  }
): AnnotationRecord {
  if (typeof patch.body === 'string') {
    record.body = patch.body.trim()
  }
  if (patch.tag) {
    record.tag = patch.tag
  }
  if (patch.suggestedCode !== undefined) {
    record.suggestedCode =
      typeof patch.suggestedCode === 'string' && patch.suggestedCode.length > 0
        ? patch.suggestedCode
        : null
  }
  if (patch.status) {
    record.status = patch.status
    if (patch.status === 'resolved' || patch.status === 'dismissed') {
      record.outdated = null
    }
  }
  record.updatedAt = Date.now()
  return record
}

/**
 * Checks previously sent line/file annotations against a newly recorded turn.
 * If a subsequent turn modifies overlapping lines in the same file, mark the annotation
 * as outdated so the reviewer can quickly verify and resolve it.
 */
export function markOutdatedAnnotationsForTurn(
  session: SessionRecord,
  newTurn: TurnRecord,
  fileDiffs: FileDiffPayload[]
): number {
  const diffByPath = new Map<string, FileDiffPayload>()
  for (const diff of fileDiffs) {
    diffByPath.set(diff.path, diff)
  }

  let marked = 0
  for (const ann of session.annotations) {
    if (ann.status !== 'sent') continue
    if (ann.turnId === newTurn.id) continue
    const filePath = ann.anchor.filePath
    if (!filePath) continue

    const fileDiff = diffByPath.get(filePath)
    if (!fileDiff) continue

    if (ann.scope === 'file') {
      ann.outdated = {
        changedInTurnId: newTurn.id,
        changedInTurnIndex: newTurn.index,
        changedAt: newTurn.endedAt
      }
      marked++
      continue
    }

    if (ann.scope === 'line') {
      const start = ann.anchor.startLine ?? 0
      const end = ann.anchor.endLine ?? start
      const overlaps =
        fileDiff.status === 'deleted' ||
        fileDiff.binary ||
        fileDiff.tooLarge ||
        fileDiff.hunks.some((hunk) => {
          const oldEnd = hunk.oldStart + Math.max(hunk.oldCount, 1) - 1
          const newEnd = hunk.newStart + Math.max(hunk.newCount, 1) - 1
          const hitsOld = start <= oldEnd + 2 && end >= hunk.oldStart - 2
          const hitsNew = start <= newEnd + 2 && end >= hunk.newStart - 2
          return hitsOld || hitsNew
        })

      if (overlaps) {
        ann.outdated = {
          changedInTurnId: newTurn.id,
          changedInTurnIndex: newTurn.index,
          changedAt: newTurn.endedAt
        }
        marked++
      }
    }
  }

  return marked
}

export function resolveRangeSnapshots(
  session: SessionRecord,
  mode: DiffRangeMode,
  params: { turnId?: string; fromTurnId?: string; toTurnId?: string }
): { fromSnapshotId: string | null; toSnapshotId: string | null } {
  if (session.diffCleared || !session.baselineSnapshotId) {
    return { fromSnapshotId: null, toSnapshotId: null }
  }

  if (mode === 'turn') {
    const turn = params.turnId
      ? session.turns.find((t) => t.id === params.turnId)
      : session.turns[session.turns.length - 1]
    if (!turn) {
      return { fromSnapshotId: session.baselineSnapshotId, toSnapshotId: session.latestSnapshotId }
    }
    return { fromSnapshotId: turn.fromSnapshotId, toSnapshotId: turn.toSnapshotId }
  }

  if (mode === 'since-review') {
    const from = session.lastReviewedSnapshotId ?? session.baselineSnapshotId
    const to = session.latestSnapshotId
    return { fromSnapshotId: from, toSnapshotId: to }
  }

  if (mode === 'cumulative') {
    return { fromSnapshotId: session.baselineSnapshotId, toSnapshotId: session.latestSnapshotId }
  }

  // mode === 'range'
  const fromTurn = params.fromTurnId
    ? session.turns.find((t) => t.id === params.fromTurnId)
    : session.turns[0]
  const toTurn = params.toTurnId
    ? session.turns.find((t) => t.id === params.toTurnId)
    : session.turns[session.turns.length - 1]

  if (!fromTurn || !toTurn) {
    return { fromSnapshotId: session.baselineSnapshotId, toSnapshotId: session.latestSnapshotId }
  }

  const orderedFrom = fromTurn.index <= toTurn.index ? fromTurn : toTurn
  const orderedTo = fromTurn.index <= toTurn.index ? toTurn : fromTurn
  return {
    fromSnapshotId: orderedFrom.fromSnapshotId,
    toSnapshotId: orderedTo.toSnapshotId
  }
}

export function buildReviewPrompt(input: {
  session: SessionRecord
  mode: SubmitMode
  annotations: AnnotationRecord[]
  approvalNote?: string
  promptHeader: string
}): string {
  const { session, mode, annotations, approvalNote, promptHeader } = input
  const turnMap = new Map<string, TurnRecord>()
  for (const t of session.turns) {
    turnMap.set(t.id, t)
  }

  const lines: string[] = []

  if (mode === 'approve') {
    const trimmedNote = approvalNote?.trim() ?? ''
    if (!trimmedNote && annotations.length === 0) {
      return 'LGTM — The changes in the current turn look good and are approved.'
    }
    lines.push('Approved with Notes — The current changes are approved. Treat the notes below as non-blocking guidance for follow-up work rather than a blocking change request:')
    lines.push('')
    if (trimmedNote) {
      lines.push(`> ${trimmedNote}`)
      lines.push('')
    }
  } else {
    lines.push(
      promptHeader.trim() || 'Please review and address the following code review annotations:'
    )
    lines.push('')
  }

  const grouped = new Map<string, AnnotationRecord[]>()
  for (const ann of annotations) {
    const turn = turnMap.get(ann.turnId)
    const turnLabel = turn ? `Turn #${turn.index} (${turn.title})` : 'Current Session'
    const fileLabel = ann.anchor.filePath ? `${turnLabel} :: ${ann.anchor.filePath}` : `${turnLabel} :: (Turn-level)`
    const bucket = grouped.get(fileLabel) ?? []
    bucket.push(ann)
    grouped.set(fileLabel, bucket)
  }

  for (const [groupKey, items] of grouped.entries()) {
    lines.push(`### ${groupKey}`)
    lines.push('')
    for (let i = 0; i < items.length; i++) {
      const ann = items[i]
      const loc = formatLocation(ann)
      const tagLabel = TAG_LABELS[ann.tag]
      lines.push(`${i + 1}. **[${tagLabel}]** ${loc}`)

      if (ann.anchor.snippetLines.length > 0) {
        lines.push('   Referenced code:')
        lines.push('   ```')
        for (const snippetLine of ann.anchor.snippetLines) {
          lines.push(`   ${snippetLine}`)
        }
        lines.push('   ```')
      }

      if (ann.tag === 'delete') {
        const extra = ann.body ? ` — ${ann.body}` : ''
        lines.push(`   - Action: Remove the referenced lines above.${extra}`)
      } else if (ann.body) {
        lines.push(`   - Comment: ${ann.body}`)
      }

      if (ann.suggestedCode) {
        lines.push('   Suggested replacement:')
        lines.push('   ```suggestion')
        for (const sugLine of ann.suggestedCode.split(/\r?\n/)) {
          lines.push(`   ${sugLine}`)
        }
        lines.push('   ```')
      }
      lines.push('')
    }
  }

  return lines.join('\n').trim()
}

function formatLocation(ann: AnnotationRecord): string {
  if (ann.scope === 'turn') return '(Turn-level comment)'
  if (ann.scope === 'file') return `\`${ann.anchor.filePath ?? 'file'}\` (File-level)`
  const file = ann.anchor.filePath ?? 'file'
  const start = ann.anchor.startLine
  const end = ann.anchor.endLine
  const sideLabel = ann.anchor.side === 'old' ? 'old ' : ''
  if (start !== null && end !== null && end !== start) {
    return `\`${file}\` (${sideLabel}L${start}-L${end})`
  }
  if (start !== null) {
    return `\`${file}\` (${sideLabel}L${start})`
  }
  return `\`${file}\``
}
