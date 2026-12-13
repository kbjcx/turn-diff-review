import { assert, describe, test } from 'orca/testing'
import { alignHunkToSplitRows, computeInlineDiffSpans } from '../core/side-by-side'
import { buildUnifiedHunks } from '../core/myers-diff'

describe('side-by-side alignment', () => {
  test('pairs contiguous deletions and additions with inline word diff spans', () => {
    const oldText = ['const a = 1', 'const count = 10', 'const keep = true', 'return a + count'].join('\n') + '\n'
    const newText = ['const a = 1', 'const total = 10', 'const keep = true', 'const extra = 2', 'return a + total'].join('\n') + '\n'
    const { hunks } = buildUnifiedHunks(oldText, newText, 3)
    const rows = alignHunkToSplitRows(hunks[0].lines)

    // Line 1: context
    assert.equal(rows[0].left?.type, 'context')
    assert.equal(rows[0].right?.type, 'context')

    // Line 2: paired modification (count -> total)
    assert.equal(rows[1].left?.type, 'del')
    assert.equal(rows[1].right?.type, 'add')
    const leftChanged = rows[1].left?.spans.filter((s) => s.changed).map((s) => s.text)
    const rightChanged = rows[1].right?.spans.filter((s) => s.changed).map((s) => s.text)
    assert.deepEqual(leftChanged, ['count'])
    assert.deepEqual(rightChanged, ['total'])

    // Line 4: unpaired pure addition on right (left is null)
    assert.ok(rows.some((r) => r.left === null && r.right?.type === 'add'))
  })

  test('computeInlineDiffSpans avoids highlighting completely unrelated lines', () => {
    const res = computeInlineDiffSpans('foo()', 'bar[]')
    assert.equal(res.oldSpans.some((s) => s.changed), false)
    assert.equal(res.newSpans.some((s) => s.changed), false)
  })
})
