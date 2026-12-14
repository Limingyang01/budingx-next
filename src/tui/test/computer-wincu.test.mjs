import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createRequire } from 'node:module'
import { createWincuConnector } from '../dist/tui/computer-mcp.js'

let installed = true
try { createRequire(import.meta.url).resolve('dsh-computer-use-win/mcp/server.mjs') } catch { installed = false }

test('wincu backend spawns as an isolated MCP server and exposes the product tool surface', {
  skip: process.platform !== 'win32' ? 'Windows-only backend' : !installed ? 'dsh-computer-use-win not installed' : false
}, async t => {
  const home = await mkdtemp(join(tmpdir(), 'budingx-wincu-connect-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const connect = createWincuConnector(home)
  const connection = await connect()
  t.after(() => connection.close())
  const names = connection.tools.map(tool => tool.name)
  for (const name of ['windows_computer_use_snapshot', 'windows_computer_use_screenshot', 'windows_computer_use_click',
    'windows_computer_use_type_text', 'windows_computer_use_keypress', 'windows_computer_use_scroll',
    'windows_computer_use_move', 'windows_computer_use_wait_for'])
    assert.ok(names.includes(name), name)
  // ControlStatus release is a product-level no-op and must not reach upstream.
  assert.deepEqual(await connection.callTool('ControlStatus', { release: true }), { content: [] })
  // Every mapped desktop call must carry the authorized window scope.
  await assert.rejects(connection.callTool('windows_computer_use_click', { x: 10, y: 10 }), /缺少授权目标/)
})
