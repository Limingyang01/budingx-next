import assert from 'node:assert/strict'
import test from 'node:test'
import { createAgentRuntime } from '../../tui/dist/tui/runtime.js'
import { runCommand } from '../../tui/dist/tui/commands.js'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

for (const mode of ['read_only', 'workspace_edit', 'full_access']) {
  test('browser command uses the current mode: ' + mode, async () => {
    const home = mkdtempSync(join(tmpdir(), 'budingx-browser-mode-'))
    const runtime = createAgentRuntime({
      home,
      cwd: home,
      mode,
      configStore: { load: () => ({ models: [] }) },
      getConfig: () => ({ apiKey: '', model: 'fixture', baseUrl: 'http://localhost', timeoutMs: 1000 }),
      approval: {
        request() {
          throw new Error('Unexpected approval request')
        }
      }
    })
    try {
      const result = await runCommand('/browser', {
        session: runtime.session,
        browser: runtime.browser,
        lang: 'zh'
      })
      assert.equal(result.handled, true)
      if (mode === 'full_access') assert.deepEqual(JSON.parse(result.message).sessions, [])
      else assert.equal(result.message, '该命令只有全自动模式才能使用')
      for (const goal of [
        '打开本地页面，点击保存并核对结果',
        'open the local page and check its title',
        'open https://example.test and describe the page'
      ]) {
        const routed = await runCommand('/browser ' + goal, {
          session: runtime.session, browser: runtime.browser, permission: { policy: runtime.policy }
        })
        if (mode === 'full_access') {
          assert.equal(routed.prompt?.text, goal)
          assert.equal(routed.prompt.options.browserTask, true)
        } else {
          assert.equal(routed.message, '该命令只有全自动模式才能使用')
          assert.equal(routed.prompt, undefined)
        }
      }
      assert.equal(existsSync(join(home, '.budingx', 'browser')), false)
    } finally {
      runtime.session.dispose()
      rmSync(home, { recursive: true, force: true })
    }
  })
}
