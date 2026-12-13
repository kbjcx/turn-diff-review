import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, assert, describe, test } from 'orca/testing'
import {
  captureSnapshot,
  computeRangeDiffSummary,
  getDirectorySizeBytes,
  removeSessionDiffFiles,
  writeTurnPatchFile
} from '../core/snapshot-engine'

const execFileAsync = promisify(execFile)

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd, windowsHide: true })
  return stdout.trim()
}

const tempDirs: string[] = []

async function createTempRepo(): Promise<{ repoDir: string; cacheDir: string }> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orca-tdr-snap-'))
  tempDirs.push(root)
  const repoDir = path.join(root, 'repo')
  const cacheDir = path.join(root, 'cache')
  await fs.mkdir(repoDir, { recursive: true })
  await git(repoDir, ['init'])
  await git(repoDir, ['config', 'user.email', 'test@example.com'])
  await git(repoDir, ['config', 'user.name', 'Test User'])
  await fs.writeFile(path.join(repoDir, 'app.ts'), 'export const v = 1\n')
  await git(repoDir, ['add', '.'])
  await git(repoDir, ['commit', '-m', 'init'])
  return { repoDir, cacheDir }
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await fs.rm(dir, { recursive: true, force: true })
  }
})

describe('snapshot-engine', () => {
  test('tracks edits, untracked files, deletions and range diffs without polluting git', async () => {
    const { repoDir, cacheDir } = await createTempRepo()
    const headBefore = await git(repoDir, ['rev-parse', 'HEAD'])

    const s0 = await captureSnapshot(repoDir, cacheDir)

    // Turn 1: modify app.ts + create untracked helper.ts + binary file
    await fs.writeFile(path.join(repoDir, 'app.ts'), 'export const v = 2\n')
    await fs.writeFile(path.join(repoDir, 'helper.ts'), 'export const hi = "ok"\n')
    await fs.writeFile(path.join(repoDir, 'logo.bin'), Buffer.from([0, 1, 2, 3, 0, 255]))
    const s1 = await captureSnapshot(repoDir, cacheDir)

    const diff01 = await computeRangeDiffSummary(repoDir, cacheDir, s0, s1)
    assert.equal(diff01.files.length, 3)
    const appFile = diff01.files.find((f) => f.path === 'app.ts')
    const helperFile = diff01.files.find((f) => f.path === 'helper.ts')
    const binFile = diff01.files.find((f) => f.path === 'logo.bin')
    assert.equal(appFile?.status, 'modified')
    assert.equal(helperFile?.status, 'added')
    assert.equal(binFile?.binary, true)

    await writeTurnPatchFile(cacheDir, 1, diff01.diffs)
    assert.ok((await getDirectorySizeBytes(cacheDir)) > 0)

    // Turn 2: edit helper.ts further
    await fs.writeFile(path.join(repoDir, 'helper.ts'), 'export const hi = "updated"\n')
    const s2 = await captureSnapshot(repoDir, cacheDir)

    // Range diff s1 -> s2 should ONLY include helper.ts
    const diff12 = await computeRangeDiffSummary(repoDir, cacheDir, s1, s2)
    assert.deepEqual(
      diff12.files.map((f) => f.path),
      ['helper.ts']
    )

    // Verify zero git pollution
    assert.equal(await git(repoDir, ['rev-parse', 'HEAD']), headBefore)
    assert.equal(await git(repoDir, ['stash', 'list']), '')
    const refs = await git(repoDir, ['for-each-ref', '--format=%(refname)'])
    assert.ok(!refs.includes('orca-turn-diff'))

    // Clearing diff files physically frees all bytes
    const freed = await removeSessionDiffFiles(cacheDir)
    assert.ok(freed > 0)
    assert.equal(await getDirectorySizeBytes(cacheDir), 0)
  })

  test('produces zero false diff across a pure git commit', async () => {
    const { repoDir, cacheDir } = await createTempRepo()

    await fs.writeFile(path.join(repoDir, 'app.ts'), 'export const v = 99\n')
    const sBeforeCommit = await captureSnapshot(repoDir, cacheDir)

    await git(repoDir, ['add', '.'])
    await git(repoDir, ['commit', '-m', 'commit exact same content'])
    const sAfterCommit = await captureSnapshot(repoDir, cacheDir)

    const diff = await computeRangeDiffSummary(repoDir, cacheDir, sBeforeCommit, sAfterCommit)
    assert.equal(diff.files.length, 0)
  })
})
