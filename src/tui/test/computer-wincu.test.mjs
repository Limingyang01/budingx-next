import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { existsSync } from 'node:fs'
import { WINCU_NATIVE_TOOLS, WINCU_PREFIX } from '../dist/computer/wincu.js'
import { createWincuConnector } from '../dist/tui/computer-mcp.js'

test('desktop engine and notices are bundled without a registry dependency', async () => {
  for (const path of ['../package.json', '../../../package.json', '../../../package-lock.json']) {
    assert.doesNotMatch(await readFile(new URL(path, import.meta.url), 'utf8'), /dsh-computer-use-win/)
  }
  for (const path of ['mcp/server.mjs', 'scripts/windows-uia.ps1', 'LICENSE', 'THIRD_PARTY.md', 'MPL-2.0.txt']) {
    assert.ok(existsSync(new URL('../dist/computer/engine/' + path, import.meta.url)), path)
  }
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
  }), { code: 'BUDINGX_COMPUTER_015' })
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
