import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, assert, describe, test } from 'orca/testing'
import { DEFAULT_SETTINGS, type WorkspaceStore } from '../types'
import { createFreshSession } from '../core/archive-service'
import { TurnStateMachine } from '../core/turn-state-machine'

const execFileAsync = promisify(execFile)
const tempDirs: string[] = []

async function git(cwd: string, args: string[]): Promise<void> {
  await execFileAsync('git', args, { cwd, windowsHide: true })
}

async function setupWorkspace() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orca-tdr-sm-'))
  tempDirs.push(root)
  const repoDir = path.join(root, 'repo')
  const cacheRoot = path.join(root, 'cache')
  await fs.mkdir(repoDir, { recursive: true })
  await git(repoDir, ['init'])
  await git(repoDir, ['config', 'user.email', 'test@example.com'])
  await git(repoDir, ['config', 'user.name', 'Test User'])
  await fs.writeFile(path.join(repoDir, 'index.ts'), 'export const x = 1\n')
  await git(repoDir, ['add', '.'])
  await git(repoDir, ['commit', '-m', 'init'])

  const fresh = createFreshSession('ws-1', 1)
  let store: WorkspaceStore = {
    workspaceId: 'ws-1',
    workspacePath: repoDir,
    workspaceName: 'repo',
    branch: 'main',
    activeSessionId: fresh.id,
    sessions: [fresh]
  }

  const recorded: string[] = []
  const sm = new TurnStateMachine(cacheRoot, {
    getSettings: async () => ({ ...DEFAULT_SETTINGS, debounceMs: 0 }),
    getOrCreateWorkspaceStore: async () => store,
    saveWorkspaceStore: async (next) => {
      store = next
    },
    onTurnRecorded: async (_wsId, _sess, turn) => {
      recorded.push(turn.id)
    },
    extractPrompt: async () => 'Refactor index.ts constant'
  })

  return { repoDir, sm, getStore: () => store, recorded }
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await fs.rm(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('turn-state-machine', () => {
  test('isolates manual edits before agent turn and resets viewed state on re-edit', async () => {
    const { repoDir, sm, getStore } = await setupWorkspace()
    await sm.ensureBaseline('ws-1', repoDir, 'repo', 'main')

    // User manually edits file before triggering agent
    await fs.writeFile(path.join(repoDir, 'index.ts'), 'export const x = 2 // human\n')

    // Agent starts working -> should split out Manual Edit node first
    await sm.handleAgentStatus(
      {
        workspaceId: 'ws-1',
        terminalId: 'term-1',
        paneKey: 'pane-1',
        agent: 'claude',
        state: 'working',
        sessionId: 'sess-claude',
        receivedAt: Date.now()
      },
      { path: repoDir, name: 'repo', branch: 'main' }
    )

    const sessionMid = getStore().sessions[0]
    assert.equal(sessionMid.turns.length, 1)
    assert.equal(sessionMid.turns[0].source, 'manual-edit')

    // Mark index.ts as viewed after manual edit
    sessionMid.viewedFiles['index.ts'] = {
      viewedAtTurnId: sessionMid.turns[0].id,
      viewedFileHash: sessionMid.turns[0].files[0].fileHash,
      viewedAt: Date.now()
    }

    // Agent makes its own edit and finishes
    await fs.writeFile(path.join(repoDir, 'index.ts'), 'export const x = 3 // agent\n')
    await sm.handleAgentStatus(
      {
        workspaceId: 'ws-1',
        terminalId: 'term-1',
        paneKey: 'pane-1',
        agent: 'claude',
        state: 'waiting',
        sessionId: 'sess-claude',
        receivedAt: Date.now()
      },
      { path: repoDir, name: 'repo', branch: 'main' }
    )

    const sessionEnd = getStore().sessions[0]
    assert.equal(sessionEnd.turns.length, 2)
    assert.equal(sessionEnd.turns[1].source, 'agent')
    assert.equal(sessionEnd.turns[1].title, 'Refactor index.ts constant')
    assert.equal(sessionEnd.turns[1].titleAutoExtracted, true)
    // Viewed flag should have been reset because index.ts changed again
    assert.equal(sessionEnd.viewedFiles['index.ts'], undefined)

    sm.dispose()
  })

  test('marks concurrent badge when two terminals work simultaneously', async () => {
    const { repoDir, sm, getStore } = await setupWorkspace()
    await sm.ensureBaseline('ws-1', repoDir, 'repo', 'main')

    await sm.handleAgentStatus(
      {
        workspaceId: 'ws-1',
        terminalId: 'term-1',
        paneKey: 'p1',
        agent: 'claude',
        state: 'working',
        sessionId: null,
        receivedAt: Date.now()
      },
      { path: repoDir, name: 'repo', branch: 'main' }
    )
    await sm.handleAgentStatus(
      {
        workspaceId: 'ws-1',
        terminalId: 'term-2',
        paneKey: 'p2',
        agent: 'codex',
        state: 'working',
        sessionId: null,
        receivedAt: Date.now()
      },
      { path: repoDir, name: 'repo', branch: 'main' }
    )

    await fs.writeFile(path.join(repoDir, 'index.ts'), 'export const x = 10\n')

    await sm.handleAgentStatus(
      {
        workspaceId: 'ws-1',
        terminalId: 'term-1',
        paneKey: 'p1',
        agent: 'claude',
        state: 'done',
        sessionId: null,
        receivedAt: Date.now()
      },
      { path: repoDir, name: 'repo', branch: 'main' }
    )
    // Still waiting for term-2
    assert.equal(getStore().sessions[0].turns.length, 0)

    await sm.handleAgentStatus(
      {
        workspaceId: 'ws-1',
        terminalId: 'term-2',
        paneKey: 'p2',
        agent: 'codex',
        state: 'done',
        sessionId: null,
        receivedAt: Date.now()
      },
      { path: repoDir, name: 'repo', branch: 'main' }
    )

    assert.equal(getStore().sessions[0].turns.length, 1)
    assert.equal(getStore().sessions[0].turns[0].concurrent, true)
    sm.dispose()
  })
})
