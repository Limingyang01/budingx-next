import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { WindowsComputerDriver } from '../../tui/dist/computer/windows-driver.js'
import { COMPUTER_ERROR } from '../../tui/dist/computer/errors.js'
import { quickScroll } from '../../tui/dist/computer/quick.js'

test('native handoff latches every intervening event and stops on late input without using the desktop', {
  skip: process.platform !== 'win32', timeout: 20_000
}, async () => {
  const command = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const source = fileURLToPath(new URL('../helper/WindowsDesktop.cs', import.meta.url))
  const script = [
    "$ErrorActionPreference = 'Stop'",
    '$refs = "System.Drawing","System.Windows.Forms","System.Web.Extensions","UIAutomationClient","UIAutomationTypes","WindowsBase"',
    'Add-Type -AssemblyName $refs',
    '$source = [IO.File]::ReadAllText($env:QUICK_SOURCE)',
    'Add-Type -TypeDefinition $source -ReferencedAssemblies $refs',
    '$type = [Budingx.WindowsDesktop].GetNestedType("QuickHandoff","NonPublic")',
    'function Attempt($events, $current, $inputTime, $now, $direction, $early, $hit=42, $left=10, $top=20) {',
    '  $gate = [Activator]::CreateInstance($type, @([IntPtr]11,[IntPtr]31))',
    '  try {',
    '    if ($early) { $gate.Observe(3,[IntPtr]31,0,0,99) }',
    '    $gate.Confirm([IntPtr]11,100)',
    '    foreach ($window in $events) {',
    '      if ($window -eq -1) { $gate.Observe(0x20,[IntPtr]0,0,0,101) }',
    '      elseif ($window -eq -2) { $gate.Observe(0x16,[IntPtr]31,0,0,101) }',
    '      elseif ($window -eq -3) { $gate.Observe(0x8001,[IntPtr]31,0,0,101) }',
    '      else { $gate.Observe(3,[IntPtr]$window,0,0,101) }',
    '    }',
    '    $gate.PinPointer([IntPtr]42,10,20)',
    '    $gate.Take($direction,[IntPtr]$current,$inputTime,$now,[IntPtr]$hit,$left,$top)',
    '    $gate.Take($direction,[IntPtr]$current,$inputTime,$now,[IntPtr]$hit,$left,$top)',
    '  } catch {',
    '    if ($_.Exception.GetBaseException().Message -notmatch "^BUDINGX_COMPUTER_") { throw }',
    '  }',
    '}',
    'Attempt @(31) 31 101 110 up $false',
    'Attempt @(31) 31 101 5099 down $false',
    'foreach ($wrong in @(0,32,-1,-2,-3)) {',
    '  Attempt @($wrong,31) 31 101 110 down $false',
    '  Attempt @(31,$wrong,31) 31 101 110 down $false',
    '}',
    'Attempt @() 31 101 110 up $false',
    'Attempt @(31) 31 101 110 up $true',
    'Attempt @(31) 32 101 110 up $false',
    'Attempt @(31) 31 102 110 up $false',
    'Attempt @(31) 31 101 5100 up $false',
    'Attempt @(31) 31 101 110 up $false 0',
    'Attempt @(31) 31 101 110 up $false 43',
    'Attempt @(31) 31 101 110 up $false 42 11 20',
    'Attempt @(31) 31 101 110 up $false 42 10 21',
    'Attempt @(31) 31 101 110 left $false'
  ].join('\n')
  const { stdout } = await promisify(childProcess.execFile)(command, ['-NoProfile', '-NonInteractive', '-Command', script], {
    windowsHide: true, env: { ...process.env, QUICK_SOURCE: source }
  })
  assert.deepEqual(stdout.trim().split(/\r?\n/), ['120', '-120'])
})

const target = {
  hwnd: '31', pid: 50, processStartedAt: '100', path: 'C:\\fixture.exe', app: 'fixture.exe',
  title: 'fixture', bounds: { left: 0, top: 20, width: 300, height: 200 }, foreground: false, desktopLayout: 'fixture'
}

function syntheticHelper(context, scenario) {
  const spawn = childProcess.spawn
  const commands = []
  const pending = Promise.withResolvers()
  const children = []
  context.mock.method(childProcess, 'spawn', () => {
    const child = spawn(process.execPath, ['-e', [
      "require('node:readline').createInterface({ input: process.stdin }).on('line', line => {",
      '  const { id, op, params } = JSON.parse(line)',
      '  const { action, target } = params',
      '  let result = false',
      "  if (op === 'prepareAction') {",
      "    if (action.kind === 'armQuickScroll') result = { armed: true }",
      "    if (action.kind === 'waitQuickScroll') {",
      "      if (process.argv[1] === 'busy') return",
      "      result = { ...target, foreground: true, pid: process.argv[1] === 'stale' ? 51 : 50 }",
      "      if (process.argv[1] === 'malformed') result.foreground = 'false'",
      '    }',
      "    if (action.kind === 'commitQuickScroll') result = { dispatched: true }",
      '  }',
      '  console.log(JSON.stringify({ id, ok: true, result }))',
      '})'
    ].join('\n'), scenario], { windowsHide: true })
    children.push(child)
    const write = child.stdin.write.bind(child.stdin)
    child.stdin.write = line => {
      const action = JSON.parse(line).params.action
      commands.push([action.kind, action.direction])
      if (action.kind === 'waitQuickScroll') pending.resolve()
      return write(line)
    }
    return child
  })
  syncBuiltinESMExports()
  context.after(() => {
    context.mock.restoreAll()
    syncBuiltinESMExports()
    for (const child of children) if (!child.killed) child.kill()
  })
  return { commands, waiting: pending.promise }
}

test('one pre-armed worker, one confirmed step, no replay or pointer motion command', async context => {
  const { commands } = syntheticHelper(context, 'valid')
  const driver = new WindowsComputerDriver({ platform: 'win32' })
  const { signal } = new AbortController()
  await driver.armQuickScroll(target, signal)
  await quickScroll(target, 'down', signal, driver)
  await assert.rejects(driver.quickScroll(target, 'down', signal), { code: COMPUTER_ERROR.FOCUS_CHANGED })
  assert.deepEqual(commands, [
    ['armQuickScroll', undefined], ['waitQuickScroll', undefined], ['commitQuickScroll', 'down']
  ])
})

for (const scenario of ['stale', 'malformed']) {
  test(scenario + ' native receipt cancels before the wheel command', async context => {
    const { commands } = syntheticHelper(context, scenario)
    const driver = new WindowsComputerDriver({ platform: 'win32' })
    const { signal } = new AbortController()
    await driver.armQuickScroll(target, signal)
    await assert.rejects(quickScroll(target, 'up', signal, driver), { code: COMPUTER_ERROR.FOCUS_CHANGED })
    assert.deepEqual(commands.map(([kind]) => kind), ['armQuickScroll', 'waitQuickScroll'])
  })
}

test('revocation terminates a blocked handoff without a delayed step', { timeout: 10_000 }, async context => {
  const { commands, waiting } = syntheticHelper(context, 'busy')
  const driver = new WindowsComputerDriver({ platform: 'win32' })
  const controller = new AbortController()
  await driver.armQuickScroll(target, controller.signal)
  const pending = driver.quickScroll(target, 'up', controller.signal)
  await waiting
  controller.abort()
  await assert.rejects(pending, { code: COMPUTER_ERROR.STOPPED })
  assert.deepEqual(commands.map(([kind]) => kind), ['armQuickScroll', 'waitQuickScroll'])
})

test('the same target cannot borrow an armed watch from another confirmation', async context => {
  const { commands } = syntheticHelper(context, 'valid')
  const driver = new WindowsComputerDriver({ platform: 'win32' })
  const { signal } = new AbortController()
  await driver.armQuickScroll(target, signal)
  await assert.rejects(driver.armQuickScroll(target, signal), { code: COMPUTER_ERROR.BUSY })
  await assert.rejects(driver.quickScroll(target, 'down', new AbortController().signal),
    { code: COMPUTER_ERROR.FOCUS_CHANGED })
  await assert.rejects(driver.quickScroll(target, 'down', signal), { code: COMPUTER_ERROR.FOCUS_CHANGED })
  assert.deepEqual(commands.map(([kind]) => kind), ['armQuickScroll'])
})

test('driver stop interrupts the waiting worker and disallows re-arming', { timeout: 10_000 }, async context => {
  const { commands, waiting } = syntheticHelper(context, 'busy')
  const driver = new WindowsComputerDriver({ platform: 'win32' })
  const { signal } = new AbortController()
  await driver.armQuickScroll(target, signal)
  const pending = assert.rejects(driver.quickScroll(target, 'up', signal), { code: COMPUTER_ERROR.STOPPED })
  await waiting
  const receipt = await driver.stop()
  await pending
  assert.equal(receipt.cancelled, 1)
  await assert.rejects(driver.armQuickScroll(target, signal), { code: COMPUTER_ERROR.STOPPED })
  assert.deepEqual(commands.map(([kind]) => kind), ['armQuickScroll', 'waitQuickScroll'])
})
