import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { COMPUTER_ERROR } from '../../tui/dist/computer/errors.js'
import { WINCU_PREFIX } from '../../tui/dist/computer/wincu.js'
import { createWincuConnector } from '../../tui/dist/tui/computer-mcp.js'
import { McpClient } from '../../tui/dist/tui/mcp/client.js'
import { McpError } from '../../tui/dist/tui/mcp/types.js'
import { backgroundDesktopArgs, startBackgroundDesktop } from '../engine/mcp/background-desktop.mjs'

const target = { hwnd: '41', pid: 37 }
const background = { ...target, backgroundValue: true }
const input = { elementId: 'uia:rt:42-123', value: '测试', fallbackType: false }
const setValue = WINCU_PREFIX + 'set_value'

async function recordCalls(context) {
  const calls = []
  context.mock.method(McpClient, 'connect', async () => ({
    tools: [],
    callTool(name, args) { calls.push({ name, args }); return Promise.resolve({ content: [] }) }
  }))
  const connection = await createWincuConnector(tmpdir())()
  return { calls, connection }
}

test('AC20 connector classifies pre-dispatch refusals without retaining raw details', async context => {
  let fault
  context.mock.method(McpClient, 'connect', async () => ({
    tools: [], callTool: async () => { throw new McpError('BUDINGX_MCP_TOOL_ERROR', fault + ' PRIVATE', true) }
  }))
  const connection = await createWincuConnector(tmpdir())()
  for (const [token, reason] of [['INVALID_ARGUMENTS: arguments.value','invalid_parameters'],
    ['BUDINGX_BACKGROUND_NOT_EDITABLE','background_not_editable'],['BUDINGX_SCOPE_DENIED','scope_denied'],
    ['other','engine_refused']]) {
    fault = token
    await assert.rejects(connection.callTool(setValue, { ...input, _budingx_target: target }),
      error => error.diagnosticReason === reason && error.code === COMPUTER_ERROR.NOT_DISPATCHED && !error.message.includes('PRIVATE'))
  }
})

test('only host metadata opts in to strict background set_value; normal writes are unchanged', async context => {
  const { calls, connection } = await recordCalls(context)
  await connection.callTool(setValue, { ...input, _budingx_target: background })
  await connection.callTool(setValue, { ...input, _budingx_target: target })
  const args = { ...input, nativeWindowHandle: 41, processId: 37 }
  assert.deepEqual(calls, [
    { name: setValue, args: { ...args, _budingxBackgroundValue: true } },
    { name: setValue, args }
  ])
})

test('background writes reject fallbacks, non-runtime ids, line breaks and forged flags before MCP', async context => {
  const { calls, connection } = await recordCalls(context)
  for (const extra of [
    { fallbackType: true }, { fallbackType: undefined }, { value: 'a\nb' }, { value: '\0' },
    { elementId: 'uia:active.1' }, { elementId: 'uia:rt:2' }, { activate: true },
    { _budingxBackgroundValue: true, _budingx_target: target }, { backgroundValue: true }
  ]) {
    await assert.rejects(connection.callTool(setValue, { ...input, _budingx_target: background, ...extra }),
      { code: COMPUTER_ERROR.NOT_DISPATCHED })
  }
  await assert.rejects(connection.callTool(WINCU_PREFIX + 'invoke', { elementId: input.elementId, _budingx_target: background }),
    { code: COMPUTER_ERROR.NOT_DISPATCHED })
  assert.equal(calls.length, 0)
})

const isolated = {
  skip: process.platform !== 'win32' || process.env.BUDINGX_COMPUTER_E2E !== '1', timeout: 120_000
}

test('Windows isolated desktop: scoped observations and one verified background write without input fallback',
  isolated, context => runIsolated(context, 'engine'))

test('Windows isolated desktop: Auto observe and Computer batch verify two real edits via the host',
  isolated, context => runIsolated(context, 'host'))

test('Windows isolated desktop: DeepSeek CUA window runs two verified edits and retains its current snapshot',
  isolated, context => runIsolated(context, 'cua'))

async function runIsolated(context, scenario) {
  const home = await mkdtemp(join(tmpdir(), 'budingx-edit-'))
  const fixture = file => fileURLToPath(new URL('fixtures/' + file, import.meta.url))
  const compiler = join(process.env.SystemRoot, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe')
  const desktop = startBackgroundDesktop()
  try {
    await desktop.ready
    await promisify(execFile)(compiler, ['/nologo', '/target:exe', '/reference:System.Windows.Forms.dll',
      '/reference:System.Drawing.dll', '/out:' + join(home, 'edit.exe'), fixture('efficiency-edit.cs')], { windowsHide: true })
    const { stdout } = await promisify(execFile)('powershell.exe', [...backgroundDesktopArgs(desktop.name),
      '-Executable', process.execPath, '-EntryPath', fixture('efficiency-edit.mjs')], {
      windowsHide: true, timeout: 90_000, cwd: home, signal: context.signal,
      env: { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, TEMP: home, TMP: home, USERPROFILE: home,
        BUDINGX_EDIT_DESKTOP: desktop.name, BUDINGX_EDIT_HOME: home, BUDINGX_EDIT_SCENARIO: scenario }
    })
    assert.ok(stdout.includes('isolated ' + scenario + ' passed'))
    context.diagnostic(stdout.trim())
  } finally {
    await desktop.dispose()
    await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}
