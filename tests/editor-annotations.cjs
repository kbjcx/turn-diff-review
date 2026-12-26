// Run with Node 24+ and Playwright Chromium via node --test tests/editor-annotations.cjs.
const assert = require('node:assert/strict')
const { readFile } = require('node:fs/promises')
const { stripTypeScriptTypes } = require('node:module')
const { extname, join } = require('node:path')
const test = require('node:test')
const { chromium } = require('playwright')

function installOrca({ mode, status, locale }) {
  const file = { path: 'demo.ts', status: 'modified', additions: 2, deletions: 1, binary: false, tooLarge: false }
  const lines = [
    { type: 'del', oldLine: 1, newLine: null, content: 'let a = 1' },
    { type: 'add', oldLine: null, newLine: 1, content: 'let a = 2' },
    { type: 'add', oldLine: null, newLine: 2, content: 'a++' }
  ]
  const range = { files: [file], totalAdditions: 2, totalDeletions: 1, diffCleared: false }
  const turn = { ...range, id: 'turn', index: 1, title: 'Test', source: 'agent', toolSummary: [] }
  const activeSession = { id: 'session', status, annotations: [], viewedFiles: {}, turns: [turn], diffCleared: false }
  const replies = {
    'workspace.getState': {
      workspaceName: 'Fixture', workspaceId: 'ws', supported: true, activeSession, liveAgents: [],
      settings: { defaultDiffViewMode: mode, autoMarkViewedOnSwitch: false }
    },
    'diff.listFiles': range,
    'diff.getFile': { ...file, hunks: [{ header: '@@ -1 +1,2 @@', lines }] },
    'viewer.setFocus': { seq: 1 }
  }
  window.orca = {
    locale, on() {},
    plugin: {
      on() {},
      async request(key) {
        if (!(key in replies)) throw new Error('Unexpected request: ' + key)
        return replies[key]
      }
    },
    host: { has: () => false },
    settings: { onDidChange() {}, set: async () => {} }
  }
}

async function serveEditor(route) {
  const url = new URL(route.request().url())
  if (url.origin !== 'https://editor.test') return route.abort()
  const file = url.pathname + (extname(url.pathname) ? '' : '.ts')
  const path = join(__dirname, '..', file)
  if (!file.endsWith('.ts')) return route.fulfill({ path })
  const source = await readFile(path, 'utf8')
  await route.fulfill({ contentType: 'text/javascript', body: stripTypeScriptTypes(source) })
}

for (const [mode, status, locale] of [
  ['split', 'active', 'en'], ['split', 'active', 'zh-CN'],
  ['split', 'archived', 'zh-CN'], ['unified', 'active', 'en']
]) {
  test([mode, status, locale].join(' '), async (t) => {
    const browser = await chromium.launch()
    t.after(() => browser.close())
    const page = await browser.newPage()
    page.setDefaultTimeout(5000)
    const errors = []
    page.on('pageerror', err => errors.push(err.message))
    page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()) })
    await page.route('**/*', serveEditor)
    await page.addInitScript(installOrca, { mode, status, locale })
    await page.goto('https://editor.test/editor/index.html')
    await page.waitForFunction(() => document.querySelector('.diff-table') || document.querySelector('#ed-toast').textContent)
    assert.equal(await page.locator('#ed-toast').textContent(), '')
    assert.match(await page.locator('.diff-table').textContent(), /a\+\+/)
    const controls = page.locator('.line-comment-trigger')
    const count = status === 'active' ? 3 : 0
    assert.equal(await controls.count(), count)
    if (status === 'active') {
      for (const side of ['old', 'new']) {
        const cell = page.locator('.diff-cell-plus[data-side="' + side + '"][data-line="1"]')
        const label = locale === 'en' ? 'Add annotation on ' + side + ' line 1'
          : '在' + (side === 'old' ? '旧' : '新') + '第 1 行添加批注'
        await cell.getByRole('button', { name: label, exact: true }).click()
        const composer = page.locator('.inline-ann-cell [data-role="body-input"]')
        await composer.waitFor()
        assert.match(await cell.getAttribute('class'), /\bcell-selected\b/)
        await page.keyboard.press('Escape')
        await composer.waitFor({ state: 'detached' })
      }
    }
    if (mode === 'split') {
      assert.equal(await page.locator('.diff-cell-plus.cell-empty button').count(), 0)
      for (const layout of ['unified', 'split']) {
        await page.locator('#btn-mode-' + layout).click()
        await page.locator('#btn-mode-' + layout + '.is-active').waitFor()
        assert.equal(await controls.count(), count)
      }
    }
    assert.deepEqual(errors, [])
  })
}
