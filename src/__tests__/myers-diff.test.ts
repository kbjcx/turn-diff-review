import { assert, describe, test } from 'orca/testing'
import { buildUnifiedHunks, formatUnifiedPatch } from '../core/myers-diff'

describe('myers-diff', () => {
  test('computes accurate unified diff hunks and line numbers', () => {
    const oldText = ['line 1', 'line 2', 'line 3', 'line 4'].join('\n') + '\n'
    const newText = ['line 1', 'line 2 edited', 'line 3', 'line 3.5', 'line 4'].join('\n') + '\n'

    const { hunks, additions, deletions } = buildUnifiedHunks(oldText, newText, 2)
    assert.equal(additions, 2)
    assert.equal(deletions, 1)
    assert.equal(hunks.length, 1)

    const delLines = hunks[0].lines.filter((l) => l.type === 'del')
    const addLines = hunks[0].lines.filter((l) => l.type === 'add')
    assert.equal(delLines[0].oldLine, 2)
    assert.equal(delLines[0].content, 'line 2')
    assert.equal(addLines[0].newLine, 2)
    assert.equal(addLines[0].content, 'line 2 edited')
    assert.equal(addLines[1].newLine, 4)
    assert.equal(addLines[1].content, 'line 3.5')
  })

  test('returns empty hunks for identical content including CRLF normalization', () => {
    const { hunks, additions, deletions } = buildUnifiedHunks('a\r\nb\r\n', 'a\nb\n')
    assert.equal(hunks.length, 0)
    assert.equal(additions, 0)
    assert.equal(deletions, 0)
  })

  test('formats standard unified patch output', () => {
    const { hunks, additions, deletions } = buildUnifiedHunks('const a = 1\n', 'const a = 2\n')
    const patch = formatUnifiedPatch([
      {
        path: 'src/a.ts',
        status: 'modified',
        additions,
        deletions,
        binary: false,
        tooLarge: false,
        truncated: false,
        size: 12,
        hunks
      }
    ])
    assert.ok(patch.includes('diff --git a/src/a.ts b/src/a.ts'))
    assert.ok(patch.includes('-const a = 1'))
    assert.ok(patch.includes('+const a = 2'))
  })
})
