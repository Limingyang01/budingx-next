import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { existsSync } from 'node:fs'
import { WINCU_NATIVE_TOOLS, WINCU_PREFIX } from '../dist/computer/wincu.js'
import { computerEnginePath, createWincuConnector } from '../dist/tui/computer-mcp.js'
import { McpClient } from '../dist/tui/mcp/client.js'

test('desktop engine and notices are bundled without a registry dependency', async () => {
  for (const path of ['../package.json', '../../../package.json', '../../../package-lock.json']) {
    assert.doesNotMatch(await readFile(new URL(path, import.meta.url), 'utf8'), /dsh-computer-use-win/)
  }
  for (const path of ['mcp/server.mjs', 'scripts/windows-uia.ps1', 'LICENSE', 'THIRD_PARTY.md', 'MPL-2.0.txt']) {
    assert.ok(existsSync(new URL('../dist/computer/engine/' + path, import.meta.url)), path)
  }
})

test('wincu wait and pre-dispatch validation work without a desktop worker or takeover listener', async t => {
  const home = await mkdtemp(join(tmpdir(), 'budingx-wincu-wait-'))
  const env = {
    DSH_HOME: home,
    WCU_COMPUTER_USE_ENABLED: '1',
    WCU_BROWSER_ENABLED: '0',
    WCU_TOOL_MODE: 'full',
    WCU_SETTINGS_JSON: JSON.stringify({ computerUseEnabled: true, browserEnabled: false }),
    WINDOWS_CU_POWERSHELL: join(home, 'missing-worker.exe')
  }
  let client
  t.after(async () => {
    await client?.close()
    await rm(home, { recursive: true, force: true })
  })
  const refs = Object.fromEntries(Object.keys(env).map(key => [key, '${' + key + '}']))
  client = await McpClient.connect({ name: 'wincu-wait-fixture', command: process.execPath, args: [computerEnginePath()], env: refs },
    { env: { ...process.env, ...env } })
  const result = await client.callTool(WINCU_PREFIX + 'wait', { milliseconds: 1 })
  const { ok, action, milliseconds } = JSON.parse(result.content[0].text)
  assert.deepEqual({ ok, action, milliseconds }, { ok: true, action: 'wait', milliseconds: 1 })
  const target = { nativeWindowHandle: 1, processId: 1 }
  for (const action of ['focus', 'invoke', 'set_value']) {
    for (const elementId of ['', ' \t ']) {
      const args = { ...target, elementId, ...(action === 'set_value' ? { value: '' } : {}) }
      await assert.rejects(client.callTool(WINCU_PREFIX + action, args), {
        message: /INVALID_ARGUMENTS: arguments\.elementId /, notDispatched: true
      })
    }
  }
  await assert.rejects(client.callTool(WINCU_PREFIX + 'click', { ...target, x: 'invalid', y: 0 }), {
    message: /INVALID_ARGUMENTS: arguments\.x /, notDispatched: true
  })
  await assert.rejects(client.callTool(WINCU_PREFIX + 'snapshot', { ...target, scope: 'desktop' }), {
    message: /BUDINGX_SCOPE_DENIED/, notDispatched: true
  })
})

test('wincu backend spawns as an isolated MCP server and exposes the product tool surface', {
  skip: process.platform !== 'win32' ? 'Windows-only backend' : false
}, async t => {
  const home = await mkdtemp(join(tmpdir(), 'budingx-wincu-connect-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const connect = createWincuConnector(home)
  const connection = await connect()
  t.after(() => connection.close())
  const names = connection.tools.map(tool => tool.name)
  assert.deepEqual(names.sort(), [...WINCU_NATIVE_TOOLS].map(name => WINCU_PREFIX + name).sort())
  await connection.callTool(WINCU_PREFIX + 'wait', { milliseconds: 1, _budingx_target: { hwnd: '1', pid: 1 } })
  for (const name of ['windows_computer_use_snapshot', 'windows_computer_use_screenshot', 'windows_computer_use_click',
    'windows_computer_use_type_text', 'windows_computer_use_keypress', 'windows_computer_use_scroll',
    'windows_computer_use_move', 'windows_computer_use_wait_for'])
    assert.ok(names.includes(name), name)
  await assert.rejects(connection.callTool(WINCU_PREFIX + 'launch_app', {
    _budingx_target: { hwnd: '1', pid: 1 }
  }), /独立的应用授权/)
  for (const args of [{ scope: 'desktop' }, { captureWindow: false }, { observationToken: '0'.repeat(32) }]) {
    await assert.rejects(connection.callTool(WINCU_PREFIX + 'snapshot', {
      ...args, _budingx_target: { hwnd: '1', pid: 1 }
    }), /BUDINGX_SCOPE_DENIED/)
  }
  await assert.rejects(connection.callTool(WINCU_PREFIX + 'click', {
    x: 'not-a-number', y: 0, _budingx_target: { hwnd: '1', pid: 1 }
  }), { code: 'BUDINGX_COMPUTER_015', message: /arguments\.x.*重新观察/ })
  // Protocol validation must reject an invalid focus request without requiring
  // a desktop takeover listener (hosted Windows runners have no usable desktop).
  // Window identity and process replacement are covered by native-recovery tests.
  await assert.rejects(connection.callTool(WINCU_PREFIX + 'focus', {
    elementId: '', _budingx_target: { hwnd: '1', pid: 1 }
  }), { code: 'BUDINGX_COMPUTER_015' })
  // ControlStatus release is a product-level no-op and must not reach upstream.
  assert.deepEqual(await connection.callTool('ControlStatus', { release: true }), { content: [] })
  // Every mapped desktop call must carry the authorized window scope.
  await assert.rejects(connection.callTool('windows_computer_use_click', { x: 10, y: 10 }), /缺少授权目标/)
})
