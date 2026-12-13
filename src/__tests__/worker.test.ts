import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, assert, describe, mockHost, mountWorker, test } from 'orca/testing'
import * as main from '../worker'

const execFileAsync = promisify(execFile)
const tempDirs: string[] = []

async function git(cwd: string, args: string[]): Promise<void> {
  await execFileAsync('git', args, { cwd, windowsHide: true })
}

async function createRepoAndCache() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orca-tdr-worker-'))
  tempDirs.push(root)
  const repoDir = path.join(root, 'repo')
  const cacheDir = path.join(root, 'cache')
  await fs.mkdir(repoDir, { recursive: true })
  await git(repoDir, ['init'])
  await git(repoDir, ['config', 'user.email', 'test@example.com'])
  await git(repoDir, ['config', 'user.name', 'Test User'])
  await fs.writeFile(path.join(repoDir, 'main.ts'), 'export const count = 1\n')
  await git(repoDir, ['add', '.'])
  await git(repoDir, ['commit', '-m', 'init'])
  process.env.ORCA_TURN_DIFF_CACHE_DIR = cacheDir
  return { repoDir, cacheDir }
}

afterEach(async () => {
  delete process.env.ORCA_TURN_DIFF_CACHE_DIR
  while (tempDirs.length > 0) {
    await fs.rm(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('worker end-to-end', () => {
  test('captures turns, enforces dead-terminal guardrail, submits feedback, and clears diff files on archive', async () => {
    const { repoDir } = await createRepoAndCache()

    const host = mockHost({
      capabilities: [
        'workspace:read',
        'workspace:write',
        'agent:read',
        'terminal:send',
        'storage:own',
        'settings:own',
        'notifications:show',
        'history:read'
      ],
      results: {
        'workspace.list': {
          workspaces: [
            {
              id: 'ws-local-1',
              kind: 'worktree',
              name: 'repo',
              path: repoDir,
              branch: 'main',
              hostId: 'local'
            }
          ],
          truncated: false
        },
        'workspace.readContext': {
          workspaceId: 'ws-local-1',
          branch: 'main',
          displayName: 'repo',
          terminals: [{ id: 'term-claude', title: 'Claude' }]
        },
        'agents.list': {
          agents: [
            {
              terminalId: 'term-claude',
              title: 'Claude',
              agent: 'claude',
              state: 'waiting',
              stateStartedAt: Date.now()
            }
          ]
        },
        'terminal.list': {
          terminals: [{ id: 'term-claude', title: 'Claude' }],
          truncated: false
        },
        'terminal.sendText': {
          accepted: true
        },
        'statusBar.update': {
          ok: true
        },
        'editor.open': {
          opened: true
        }
      },
      settings: {
        debounceMs: 0,
        sendMode: 'paste-only',
        clearDiffOnArchiveDefault: true,
        cleanupOnWorkspaceRemove: true
      }
    })

    const worker = await mountWorker(main, { host })

    // Initial state creates baseline S0
    const initial = await worker.request('workspace.getState', { workspaceId: 'ws-local-1' })
    assert.equal(initial.supported, true)
    assert.ok(initial.activeSession?.baselineSnapshotId)
    assert.equal(initial.activeSession?.turns.length, 0)

    // Modify file and capture checkpoint turn
    await fs.writeFile(path.join(repoDir, 'main.ts'), 'export const count = 2\nexport const ok = true\n')
    const cp = await worker.request('turn.captureCheckpoint', {
      workspaceId: 'ws-local-1',
      title: 'Bump count'
    })
    assert.equal(cp.captured, true)
    assert.ok(cp.turnId)

    const afterTurn = await worker.request('workspace.getState', { workspaceId: 'ws-local-1' })
    const session = afterTurn.activeSession!
    assert.equal(session.turns.length, 1)
    assert.ok(afterTurn.activeCacheBytes > 0)

    // Fetch per-file diff
    const fileDiff = await worker.request('diff.getFile', {
      workspaceId: 'ws-local-1',
      sessionId: session.id,
      mode: 'turn',
      turnId: cp.turnId!,
      filePath: 'main.ts'
    })
    assert.equal(fileDiff.additions, 2)
    assert.equal(fileDiff.deletions, 1)

    // Open Diff Viewer tab -> writes pointer file excluded via .git/info/exclude (zero git pollution)
    const openedTab = await worker.request('diff.openInTab', {
      workspaceId: 'ws-local-1',
      sessionId: session.id,
      mode: 'turn',
      turnId: cp.turnId!,
      filePath: 'main.ts',
      viewMode: 'split'
    })
    assert.equal(openedTab.opened, true)
    assert.equal(openedTab.tabPath, '.orca-turn-diff/Turn-Diff.turn-diff')
    assert.equal(host.callsOf('editor.open').length, 1)
    const liveFocus = await worker.request('viewer.getFocus', { workspaceId: 'ws-local-1' })
    assert.equal(liveFocus?.turnId, cp.turnId)
    assert.equal(liveFocus?.filePath, 'main.ts')
    assert.ok((liveFocus?.seq ?? 0) >= 1)
    const stateWithFocus = await worker.request('workspace.getState', { workspaceId: 'ws-local-1' })
    assert.equal(stateWithFocus.viewerFocus?.turnId, cp.turnId)
    assert.equal(stateWithFocus.viewerFocus?.filePath, 'main.ts')
    const { stdout: statusOut } = await execFileAsync('git', ['status', '--porcelain'], {
      cwd: repoDir,
      windowsHide: true
    })
    assert.ok(!statusOut.includes('.orca-turn-diff'))

    // Create annotation with Suggested-Code
    const ann = await worker.request('annotation.create', {
      workspaceId: 'ws-local-1',
      sessionId: session.id,
      turnId: cp.turnId!,
      scope: 'line',
      tag: 'change',
      body: 'Rename count to total',
      suggestedCode: 'export const total = 2',
      anchor: {
        filePath: 'main.ts',
        side: 'new',
        startLine: 1,
        endLine: 1,
        snippetLines: ['export const count = 2'],
        snippetHash: null
      }
    })

    // Dead terminal guardrail: sending to closed terminal refuses cleanly and keeps draft
    const blockedSend = await worker.request('review.submit', {
      workspaceId: 'ws-local-1',
      sessionId: session.id,
      mode: 'request-changes',
      annotationIds: [ann.id],
      terminalId: 'term-dead'
    })
    assert.equal(blockedSend.ok, false)
    assert.equal(blockedSend.errorCode, 'terminal_closed')

    // Valid terminal send succeeds and marks annotation sent + turn as changes-requested
    const sent = await worker.request('review.submit', {
      workspaceId: 'ws-local-1',
      sessionId: session.id,
      mode: 'request-changes',
      turnId: cp.turnId!,
      annotationIds: [ann.id],
      terminalId: 'term-claude'
    })
    assert.equal(sent.ok, true, JSON.stringify({ sent, refusals: worker.refusals }))
    assert.equal(sent.sentCount, 1)
    assert.equal(host.callsOf('terminal.sendText').length, 1)

    // Capture a second turn and approve it; verify each turn keeps its own reviewDecision
    await fs.writeFile(path.join(repoDir, 'main.ts'), 'export const total = 2\n', 'utf8')
    const cp2 = await worker.request('turn.captureCheckpoint', {
      workspaceId: 'ws-local-1',
      title: 'Apply rename'
    })
    assert.equal(cp2.captured, true)
    const approved = await worker.request('review.submit', {
      workspaceId: 'ws-local-1',
      sessionId: session.id,
      mode: 'approve',
      turnId: cp2.turnId!,
      annotationIds: []
    })
    assert.equal(approved.ok, true)

    const afterDecisions = await worker.request('workspace.getState', { workspaceId: 'ws-local-1' })
    assert.equal(afterDecisions.activeSession?.turns[0].reviewDecision, 'changes-requested')
    assert.equal(afterDecisions.activeSession?.turns[1].reviewDecision, 'approved')

    // Archive current session with clear-diff option -> frees disk space while keeping summary + annotations
    const archived = await worker.request('session.archive', {
      workspaceId: 'ws-local-1',
      mode: 'archive-clear-diff',
      title: 'Feature Sprint 1'
    })
    assert.ok(archived.freedBytes > 0)

    const afterArchive = await worker.request('workspace.getState', { workspaceId: 'ws-local-1' })
    assert.equal(afterArchive.activeSession?.turns.length, 0)
    assert.equal(afterArchive.archivedSessions.length, 1)
    assert.equal(afterArchive.archivedSessions[0].title, 'Feature Sprint 1')
    assert.equal(afterArchive.archivedSessions[0].diffCleared, true)
    assert.equal(afterArchive.archivedSessions[0].cacheBytes, 0)
    assert.equal(afterArchive.archivedSessions[0].annotationCount, 1)

    // Preserved archived detail still contains historical annotations & turn file summaries
    const detail = await worker.request('session.getDetail', {
      workspaceId: 'ws-local-1',
      sessionId: archived.archivedSessionId
    })
    assert.equal(detail.cacheBytes, 0)
    assert.equal(detail.session.annotations.length, 1)
    assert.equal(detail.session.annotations[0].body, 'Rename count to total')

    // Workspace removal cleans up everything cleanly
    await worker.emit('workspace.removed', {
      workspaceId: 'ws-local-1',
      workspaceListId: 'ws-local-1',
      kind: 'worktree',
      path: repoDir
    })

    assert.deepEqual(worker.refusals, [])
    await worker.deactivate()
  })
})
