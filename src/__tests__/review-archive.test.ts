import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, assert, describe, test } from 'orca/testing'
import {
  buildReviewPrompt,
  createAnnotationRecord,
  markOutdatedAnnotationsForTurn
} from '../core/review-service'
import { createFreshSession } from '../core/archive-service'
import { extractLatestPrompt } from '../core/transcript-adapters'

const tempDirs: string[] = []

afterEach(async () => {
  while (tempDirs.length > 0) {
    await fs.rm(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('review-service & transcript-adapters', () => {
  test('builds structured prompts with suggested code, delete intent, and approve-with-notes', () => {
    const sess = createFreshSession('ws-1', 1)
    sess.turns.push({
      id: 'turn-1',
      index: 1,
      source: 'agent',
      title: 'Add auth check',
      titleAutoExtracted: true,
      agent: 'claude',
      terminalId: 't1',
      sessionId: null,
      concurrent: false,
      startedAt: 1,
      endedAt: 2,
      fromSnapshotId: 's0',
      toSnapshotId: 's1',
      patchFile: 'turn-001.patch.gz',
      files: [],
      totalAdditions: 5,
      totalDeletions: 1,
      toolSummary: []
    })

    const annChange = createAnnotationRecord({
      sessionId: sess.id,
      turnId: 'turn-1',
      scope: 'line',
      tag: 'change',
      body: 'Use strict equality',
      suggestedCode: 'if (role === "admin") {',
      anchor: {
        filePath: 'src/auth.ts',
        side: 'new',
        startLine: 10,
        endLine: 10,
        snippetLines: ['if (role == "admin") {'],
        snippetHash: null
      }
    })
    const annDelete = createAnnotationRecord({
      sessionId: sess.id,
      turnId: 'turn-1',
      scope: 'line',
      tag: 'delete',
      body: 'Unused debug log',
      anchor: {
        filePath: 'src/auth.ts',
        side: 'new',
        startLine: 15,
        endLine: 16,
        snippetLines: ['console.log(user)'],
        snippetHash: null
      }
    })

    const reqPrompt = buildReviewPrompt({
      session: sess,
      mode: 'request-changes',
      annotations: [annChange, annDelete],
      promptHeader: 'Please address:'
    })
    assert.ok(reqPrompt.includes('Turn #1 (Add auth check) :: src/auth.ts'))
    assert.ok(reqPrompt.includes('```suggestion'))
    assert.ok(reqPrompt.includes('if (role === "admin") {'))
    assert.ok(reqPrompt.includes('Remove the referenced lines above'))

    const approvePrompt = buildReviewPrompt({
      session: sess,
      mode: 'approve',
      annotations: [],
      approvalNote: 'Keep naming consistent in the next step.',
      promptHeader: ''
    })
    assert.ok(approvePrompt.includes('Approved with Notes'))
    assert.ok(approvePrompt.includes('Keep naming consistent in the next step.'))
  })

  test('detects outdated sent annotations when subsequent turn edits overlapping lines', () => {
    const sess = createFreshSession('ws-1', 1)
    const ann = createAnnotationRecord({
      sessionId: sess.id,
      turnId: 'turn-1',
      scope: 'line',
      tag: 'change',
      body: 'Fix check',
      anchor: {
        filePath: 'src/auth.ts',
        side: 'new',
        startLine: 10,
        endLine: 12,
        snippetLines: ['if (x) {}'],
        snippetHash: null
      }
    })
    ann.status = 'sent'
    sess.annotations.push(ann)

    const marked = markOutdatedAnnotationsForTurn(
      sess,
      {
        id: 'turn-2',
        index: 2,
        source: 'agent',
        title: 'Fix auth',
        titleAutoExtracted: false,
        agent: 'claude',
        terminalId: 't1',
        sessionId: null,
        concurrent: false,
        startedAt: 10,
        endedAt: 20,
        fromSnapshotId: 's1',
        toSnapshotId: 's2',
        patchFile: 'turn-002.patch.gz',
        files: [],
        totalAdditions: 1,
        totalDeletions: 1,
        toolSummary: []
      },
      [
        {
          path: 'src/auth.ts',
          status: 'modified',
          additions: 1,
          deletions: 1,
          binary: false,
          tooLarge: false,
          truncated: false,
          size: 100,
          hunks: [
            {
              header: '@@ -10,3 +10,3 @@',
              oldStart: 10,
              oldCount: 3,
              newStart: 10,
              newCount: 3,
              lines: []
            }
          ]
        }
      ]
    )

    assert.equal(marked, 1)
    assert.equal(ann.outdated?.changedInTurnId, 'turn-2')
    assert.equal(ann.outdated?.changedInTurnIndex, 2)
  })

  test('extracts prompts from Claude, Codex, Copilot transcripts and falls back for Antigravity', async () => {
    const fakeHome = await fs.mkdtemp(path.join(os.tmpdir(), 'orca-tdr-home-'))
    tempDirs.push(fakeHome)
    const wsPath = path.join(fakeHome, 'my-repo')
    await fs.mkdir(wsPath, { recursive: true })

    // Claude transcript
    const encoded = path.resolve(wsPath).replace(/[^a-zA-Z0-9]/g, '-')
    const claudeDir = path.join(fakeHome, '.claude', 'projects', encoded)
    await fs.mkdir(claudeDir, { recursive: true })
    await fs.writeFile(
      path.join(claudeDir, 'sess-c1.jsonl'),
      JSON.stringify({ type: 'user', message: { role: 'user', content: 'Implement dark theme tokens' } }) + '\n'
    )

    const claudePrompt = await extractLatestPrompt({
      agent: 'claude',
      workspacePath: wsPath,
      sessionId: 'sess-c1',
      homeDir: fakeHome
    })
    assert.equal(claudePrompt, 'Implement dark theme tokens')

    // Codex transcript
    const codexDir = path.join(fakeHome, '.codex', 'sessions', '2026', '12', '13')
    await fs.mkdir(codexDir, { recursive: true })
    await fs.writeFile(
      path.join(codexDir, 'rollout-codex-1.jsonl'),
      [
        JSON.stringify({ type: 'session_meta', payload: { cwd: wsPath } }),
        JSON.stringify({ type: 'event_msg', payload: { type: 'user_message', message: 'Fix flaky snapshot test' } })
      ].join('\n') + '\n'
    )
    const codexPrompt = await extractLatestPrompt({
      agent: 'codex',
      workspacePath: wsPath,
      sessionId: 'codex-1',
      homeDir: fakeHome
    })
    assert.equal(codexPrompt, 'Fix flaky snapshot test')

    // Copilot transcript
    const copilotDir = path.join(fakeHome, '.copilot', 'session-state')
    await fs.mkdir(copilotDir, { recursive: true })
    await fs.writeFile(
      path.join(copilotDir, 'cop-9.jsonl'),
      JSON.stringify({ type: 'user.message', data: { content: 'Add retry wrapper' } }) + '\n'
    )
    const copilotPrompt = await extractLatestPrompt({
      agent: 'copilot',
      workspacePath: wsPath,
      sessionId: 'cop-9',
      homeDir: fakeHome
    })
    assert.equal(copilotPrompt, 'Add retry wrapper')

    // Antigravity graceful fallback
    const agPrompt = await extractLatestPrompt({
      agent: 'antigravity',
      workspacePath: wsPath,
      sessionId: 'ag-1',
      homeDir: fakeHome
    })
    assert.equal(agPrompt, null)
  })
})
