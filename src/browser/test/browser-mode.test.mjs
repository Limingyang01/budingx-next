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
      assert.equal(existsSync(join(home, '.budingx', 'browser')), false)
    } finally {
      runtime.session.dispose()
      rmSync(home, { recursive: true, force: true })
    }
  })
}
