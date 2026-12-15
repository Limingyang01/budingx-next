import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { pluginDataRoot } from '../dist/computer/engine/mcp/data-paths.mjs'
import { computerEnginePath } from '../dist/tui/computer-mcp.js'

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'budingx engine 测试 '))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const env = { DSH_HOME: join(root, 'private'), LOCALAPPDATA: join(root, 'other') }
  mkdirSync(join(env.LOCALAPPDATA, 'dsh-computer-use-win'), { recursive: true })
  return env
}

test('engine never falls back to an existing third-party data directory', t => {
  const env = fixture(t)
  assert.equal(pluginDataRoot(env), join(realpathSync.native(join(env.DSH_HOME, '..')), 'private', 'dsh-computer-use-win'))
  assert.throws(() => pluginDataRoot({}), /DSH_HOME/)
})

test('native helper uses the same private data root', { skip: process.platform !== 'win32' }, t => {
  const env = fixture(t)
  const loader = fileURLToPath(new URL('../dist/computer/engine/scripts/native-loader.ps1', import.meta.url))
  const output = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    '. $env:LOADER; if ((Get-WcuDataPath) -eq (Join-Path $env:DSH_HOME dsh-computer-use-win)) { "private" } else { "external" }'],
  { env: { ...process.env, ...env, LOADER: loader }, encoding: 'utf8' })
  assert.equal(output.trim(), 'private')
})

test('bundled server provides all 26 MCP definitions outside the checkout', t => {
  const env = fixture(t)
  const output = execFileSync(process.execPath, [computerEnginePath()], {
    cwd: env.LOCALAPPDATA, env: { ...env, SystemRoot: process.env.SystemRoot, WCU_COMPUTER_USE_ENABLED: '1' },
    input: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }) + '\n',
    encoding: 'utf8', timeout: 15000
  })
  const tools = JSON.parse(output).result.tools
  assert.equal(new Set(tools.map(tool => tool.name)).size, 26)
  for (const { name, inputSchema } of tools) {
    const scoped = !/_(launch_app|health|list_windows|wait|tools)$/.test(name)
    assert.equal(!!inputSchema.properties.nativeWindowHandle, scoped, name)
    assert.equal(!!inputSchema.properties.processId, scoped, name)
  }
})
