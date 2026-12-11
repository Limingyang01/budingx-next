#!/usr/bin/env node
// Actual private MCP/UIA-worker fault injection against one owned synthetic HWND.
// This is an explicit evaluation command. It never downloads a runtime or invokes a model.
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { mkdir, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { ensureWindowsMcpRuntime } from '../../src/tui/dist/computer/mcp-runtime.js'
import { createWindowsMcpToolHost } from '../../src/tui/dist/computer/windows-mcp.js'
import { WindowsComputerDriver } from '../../src/tui/dist/computer/windows-driver.js'
import { defaultComputerConfig, saveComputerConfig } from '../../src/tui/dist/computer/config.js'
import { McpClient } from '../../src/tui/dist/tui/mcp/client.js'

const run = promisify(execFile)
const inside = (root, path) => {
  const tail = relative(root, path)
  return tail && !tail.startsWith('..') && !isAbsolute(tail)
}
async function until(predicate, milliseconds) {
  const deadline = performance.now() + milliseconds
  while (performance.now() < deadline) {
    const result = await predicate()
    if (result) return result
    await delay(15)
  }
  throw new Error('ISOLATED_FIXTURE_TIMEOUT')
}
const alive = pid => { try { process.kill(pid, 0); return true } catch { return false } }
const windowQueries = `Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class OwnedWindow {
 [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left,Top,Right,Bottom; }
 [StructLayout(LayoutKind.Sequential)] public struct Info { public int Size; public Rect Monitor,Work; public uint Flags; }
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] public static extern IntPtr MonitorFromWindow(IntPtr hwnd,uint flags);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern bool GetMonitorInfo(IntPtr monitor,ref Info info);
 [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hwnd,out Rect rect);
 [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
 [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hwnd);
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd,out uint pid);
 [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hwnd,IntPtr after,int x,int y,int cx,int cy,uint flags);
 [DllImport("user32.dll")] public static extern IntPtr OpenInputDesktop(uint flags,bool inherit,uint access);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern bool GetUserObjectInformation(IntPtr handle,int index,StringBuilder text,int length,out int needed);
 [DllImport("user32.dll")] public static extern bool CloseDesktop(IntPtr handle);
}
'@
$foreground=[OwnedWindow]::GetForegroundWindow(); $desktop=[OwnedWindow]::OpenInputDesktop(0,$false,1);
$name=[System.Text.StringBuilder]::new(256); [int]$needed=0;
if ($desktop -ne [IntPtr]::Zero) { [void][OwnedWindow]::GetUserObjectInformation($desktop,2,$name,512,[ref]$needed); [void][OwnedWindow]::CloseDesktop($desktop) };
if ($foreground -eq [IntPtr]::Zero -or $name.ToString() -ne 'Default' -or -not [Environment]::UserInteractive) { throw ('NONINTERACTIVE_OR_LOCKED_DESKTOP: '+$name.ToString()) };
$monitor=[OwnedWindow]::MonitorFromWindow($foreground,2); $info=[OwnedWindow+Info]::new(); $info.Size=[Runtime.InteropServices.Marshal]::SizeOf($info);
if (-not [OwnedWindow]::GetMonitorInfo($monitor,[ref]$info)) { throw 'CURRENT_MONITOR_UNAVAILABLE' };
`

export async function runWindowsMcpStopEvaluation(runtimeHome, fixtureRoot, options = {}) {
  assert.equal(process.platform, 'win32')
  const temp = realpathSync(tmpdir())
  const fixtureDirectory = realpathSync(fixtureRoot)
  assert.equal(dirname(fixtureDirectory).toLowerCase(), temp.toLowerCase())
  assert.match(basename(fixtureDirectory), /^sp013-mcp-cli-[\w-]+$/)
  const runtimeDirectory = realpathSync(runtimeHome)
  assert.ok(inside(temp, runtimeDirectory), 'PRIVATE_TEMP_RUNTIME_REQUIRED')
  const installed = join(runtimeDirectory, '.budingx', 'computer', 'runtime', `windows-mcp-0.9.1-uv-0.9.18-${process.arch}`)
  assert.ok(existsSync(join(installed, 'ready.json')), 'PREVIOUSLY_VERIFIED_RUNTIME_REQUIRED_NO_INSTALL')
  const setup = JSON.parse(readFileSync(join(fixtureDirectory, 'setup.json'), 'utf8'))
  assert.equal(setup.root, fixtureDirectory)
  assert.ok(inside(fixtureDirectory, setup.executable))
  const runtime = await ensureWindowsMcpRuntime(runtimeDirectory)
  const powershell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  if (options.waitForForeground) await run(powershell, ['-NoProfile', '-NonInteractive', '-Command', windowQueries],
    { windowsHide: true, env: runtime.env, timeout: 10000 })
  const root = join(fixtureDirectory, 'stop-' + randomUUID())
  await mkdir(root)
  const home = join(root, 'home')
  await mkdir(home)
  let executable = setup.executable
  if (options.normalStart) {
    executable = join(root, 'owned-stop-fixture.exe')
    const csc = join(process.env.SystemRoot, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe')
    await run(csc, ['/nologo', '/target:winexe', '/reference:System.Windows.Forms.dll', '/reference:System.Drawing.dll',
      '/reference:System.Web.Extensions.dll', '/out:' + executable,
      fileURLToPath(new URL(options.receiptProbe ? '../../src/computer/test/fixtures/mcp-cli-window.cs' :
        '../../src/computer/test/fixtures/mcp-stop-window.cs', import.meta.url))],
    { windowsHide: true, timeout: 15000 })
  }
  const fixture = spawn(executable, options.normalStart
    ? options.receiptProbe ? [root, options.receiptMode ?? 'poor', setup.fixedText, options.waitForForeground ? 'wait' : 'normal'] : [root]
    : [root, options.receiptMode ?? 'poor', setup.fixedText],
    { windowsHide: false, stdio: 'ignore' })
  let fixtureExited = false
  fixture.once('exit', () => { fixtureExited = true })
  const native = new WindowsComputerDriver()
  const abort = new AbortController()
  let host, mcpPid, pending, connection
  const cancelFile = join(root, 'cancel.flag')
  const cancellation = setInterval(() => {
    if (!existsSync(cancelFile)) return
    abort.abort()
    void host?.close().catch(() => undefined)
    if (!fixtureExited) fixture.kill()
  }, 50).unref()
  const report = { kind: options.receiptProbe ? 'NATIVE_TYPE_CLICK_RECEIPT' : 'UIA_WORKER_HANG_FAULT_INJECTION', target: 'OWNED_TEMPORARY_HWND_ONLY',
    startupScenario: options.normalStart ? 'NORMAL_SELF_ACTIVATION_NO_RESTORE_CLAIM' : 'MINIMIZED_PRODUCT_ACTIVATE',
    modelCalls: 0, desktopInputs: 0, baselineSnapshot: false, enteredHang: false,
    stoppedMs: null, mcpExited: false, fixtureExited: false, lateInputCount: null, phase: 'startup', result: 'FAIL' }
  try {
    const ready = await until(async () => {
      try { return JSON.parse(await readFile(join(root, 'ready.json'), 'utf8')) } catch { return undefined }
    }, 12000)
    assert.equal(ready.pid, fixture.pid)
    if (options.normalStart && options.waitForForeground) {
      const place = windowQueries + `
$process=Get-Process -Id ${fixture.pid};
if (-not [String]::Equals($process.Path,$env:BUDINGX_OWN_EXE,[StringComparison]::OrdinalIgnoreCase) -or $process.StartTime.ToUniversalTime().Ticks.ToString() -ne $env:BUDINGX_OWN_START) { throw 'OWNED_PROCESS_IDENTITY_CHANGED' };
$hwnd=[IntPtr]${ready.hwnd}; [uint32]$actualPid=0; [void][OwnedWindow]::GetWindowThreadProcessId($hwnd,[ref]$actualPid);
if ($actualPid -ne ${fixture.pid}) { throw 'OWNED_HWND_PID_CHANGED' };
$rect=[OwnedWindow+Rect]::new(); if (-not [OwnedWindow]::GetWindowRect($hwnd,[ref]$rect)) { throw 'OWNED_RECT_UNAVAILABLE' };
$x=$info.Work.Left+[int](($info.Work.Right-$info.Work.Left-($rect.Right-$rect.Left))/2);
$y=$info.Work.Top+[int](($info.Work.Bottom-$info.Work.Top-($rect.Bottom-$rect.Top))/2);
if (-not [OwnedWindow]::SetWindowPos($hwnd,[IntPtr](-1),$x,$y,0,0,0x51)) { throw 'OWNED_SHOW_FAILED' };
[void][OwnedWindow]::GetWindowRect($hwnd,[ref]$rect);
@{inputDesktop=$name.ToString();foregroundPresent=$true;userInteractive=[Environment]::UserInteractive;sessionId=$process.SessionId;visible=[OwnedWindow]::IsWindowVisible($hwnd);foreground=([OwnedWindow]::GetForegroundWindow() -eq $hwnd);workarea=@{left=$info.Work.Left;top=$info.Work.Top;right=$info.Work.Right;bottom=$info.Work.Bottom};rect=@{left=$rect.Left;top=$rect.Top;width=$rect.Right-$rect.Left;height=$rect.Bottom-$rect.Top}} | ConvertTo-Json -Depth 5 -Compress
`
      const placed = await run(powershell, ['-NoProfile', '-NonInteractive', '-Command', place],
        { windowsHide: true, env: { ...runtime.env, BUDINGX_OWN_EXE: executable, BUDINGX_OWN_START: ready.processStartedAt }, timeout: 10000 })
      report.manualSetup = JSON.parse(placed.stdout)
      process.stdout.write(JSON.stringify({ waitingForForeground: true, root, hwnd: ready.hwnd, pid: fixture.pid,
        title: ready.title, ...report.manualSetup, timeoutMs: 1200000, cancelFile, mcpStarted: false, productTaskStarted: false }) + '\n')
      const watch = windowQueries + `
$hwnd=[IntPtr]${ready.hwnd}; $until=[DateTime]::UtcNow.AddMinutes(20);
while ([DateTime]::UtcNow -lt $until) {
 if (Test-Path -LiteralPath $env:BUDINGX_OWN_CANCEL) { throw 'OWNED_FIXTURE_CANCELLED' };
 if (-not [OwnedWindow]::IsWindow($hwnd)) { throw 'OWNED_FIXTURE_CLOSED' };
 if ([OwnedWindow]::GetForegroundWindow() -eq $hwnd) { [Console]::Write('focused'); exit 0 };
 Start-Sleep -Milliseconds 100
}; throw 'OWNED_FIXTURE_FOCUS_TIMEOUT'
`
      await run(powershell, ['-NoProfile', '-NonInteractive', '-Command', watch],
        { windowsHide: true, env: { ...runtime.env, BUDINGX_OWN_CANCEL: cancelFile }, timeout: 1210000 })
    }
    const { stdout } = options.normalStart ? { stdout: ready.processStartedAt } : await run(powershell, ['-NoProfile', '-NonInteractive', '-Command',
      '(Get-Process -Id ([int]$env:BUDINGX_OWNED_FIXTURE_PID)).StartTime.ToUniversalTime().Ticks.ToString()'],
    { windowsHide: true, env: { ...runtime.env, BUDINGX_OWNED_FIXTURE_PID: String(fixture.pid) } })
    const expected = { hwnd: ready.hwnd, pid: fixture.pid, processStartedAt: stdout.trim(), path: executable }
    assert.match(expected.processStartedAt, /^\d+$/)
    const inspect = async target => {
      assert.equal(target.hwnd, expected.hwnd)
      assert.equal(target.pid, expected.pid)
      return native.inspectWindow(target)
    }
    const initial = await inspect(expected)
    saveComputerConfig({ ...defaultComputerConfig(), enabled: true,
      applicationPermissions: [{ path: executable, enabled: true }] }, {}, home)
    const config = join(root, 'windows-mcp.toml')
    writeFileSync(config, '[control]\nenabled = true\npolicy = "strict"\nconsent_countdown_seconds = 0\n')
    const launcher = join(root, 'fault-launcher.py')
    writeFileSync(launcher, `import os, runpy, time, sys, json
from pathlib import Path
sys.stderr = open(os.environ['BUDINGX_EVAL_STDERR'], 'w', encoding='utf-8', buffering=1)
from windows_mcp.tree.service import Tree
Path(os.environ['BUDINGX_EVAL_MCP_PID']).write_text(str(os.getpid()))
original = Tree.get_state
def fixture_tree(self, active_window_handle, other_windows_handles, use_dom=False):
    assert active_window_handle == int(os.environ['BUDINGX_EVAL_FIXTURE_HWND']) and not other_windows_handles, 'UNOWNED_UIA_ROOT'
    if Path(os.environ['BUDINGX_EVAL_HANG_FLAG']).exists():
        Path(os.environ['BUDINGX_EVAL_HANG_ENTERED']).write_text('entered')
        time.sleep(60)
    return original(self, active_window_handle, other_windows_handles, use_dom=use_dom)
Tree.get_state = fixture_tree
bridge = runpy.run_path(os.environ['BUDINGX_EVAL_SHIM'])
if os.environ.get('BUDINGX_EVAL_VISUAL_DEBUG') == '1':
    visual = bridge['HostVisual']
    original_valid = visual.valid_window
    def checked_visual(self, hwnd):
        result = original_valid(self, hwnd)
        if self.gui.GetProp(hwnd, 'Budingx.SP013.Overlay'):
            pid = self.processes.GetWindowThreadProcessId(hwnd)[1]
            process = self.process_class(pid)
            sys.stderr.write(json.dumps({'visual': hwnd, 'valid': result, 'visible': bool(self.gui.IsWindowVisible(hwnd)), 'pid': pid, 'ppid': process.ppid(), 'expectedParent': self.parent_pid, 'parentAlive': self.parent_alive(), 'probe': self.probe(hwnd), 'started': process.create_time(), 'parentStarted': self.parent_started}) + '\\n')
        return result
    visual.valid_window = checked_visual
bridge['main']()
`)
    const env = { ...runtime.env, BUDINGX_WINDOWS_MCP_CONFIG: config,
      BUDINGX_WINDOWS_MCP_PARENT_PID: String(process.pid), WINDOWS_MCP_DISABLE_FLASH: '1',
      BUDINGX_EVAL_MCP_PID: join(root, 'mcp-pid.txt'), BUDINGX_EVAL_FIXTURE_HWND: initial.hwnd,
      BUDINGX_EVAL_HANG_FLAG: join(root, 'hang.flag'), BUDINGX_EVAL_HANG_ENTERED: join(root, 'hang-entered.txt'),
      BUDINGX_EVAL_STDERR: join(root, 'mcp-stderr.log'), BUDINGX_EVAL_VISUAL_DEBUG: options.debugVisual ? '1' : '0',
      BUDINGX_EVAL_SHIM: fileURLToPath(new URL('../../src/tui/dist/computer/helper/windows-mcp-shim.py', import.meta.url)) }
    const connect = async signal => {
      connection = await McpClient.connect({ name: 'isolated-stop-evaluation', command: runtime.command,
        args: ['-I', launcher], env: Object.fromEntries(Object.keys(env).map(key => [key, '${' + key + '}'])) },
      { env, signal, connectTimeoutMs: 30000, callTimeoutMs: 30000 })
      return connection
    }
    host = createWindowsMcpToolHost({ home, getMode: () => 'full_access', checkPolicy: () => true,
      permissions: { enabled: true, isAppEnabled: path => path.toLowerCase() === executable.toLowerCase() },
      connect, nativeDriver: () => ({
        windows: async () => [await inspect(initial)], inspectWindow: inspect,
        hasProtectedContent: target => native.hasProtectedContent(target),
        perform: async (target, action) => {
          assert.equal(action.kind, 'activate', 'NATIVE_INPUT_IS_PROHIBITED')
          await native.perform(target, action)
        }, stop: () => native.stop(), close: () => native.close()
      }), onStop: () => abort.abort() })
    await host.prepare(abort.signal)
    mcpPid = Number(await readFile(env.BUDINGX_EVAL_MCP_PID, 'utf8'))
    assert.ok(Number.isSafeInteger(mcpPid) && mcpPid > 0)
    const context = { sessionId: 'stop-evaluation', turnId: randomUUID(), computerTask: true,
      permissionMode: 'full_access', signal: abort.signal, vision: true }
    const invoke = (name, input = {}) => host.tools.find(tool => tool.name === name).execute(input, context)
    // Respect an existing human-control period before asking to restore the
    // owned fixture. This does not acquire control or inject any input.
    await until(async () => {
      const result = await connection.callTool('ControlStatus', {})
      const status = result.structuredContent ?? JSON.parse(result.content.find(block => block.type === 'text').text)
      return status.state === 'ready' || status.state === 'ai'
    }, 20000)
    if (!options.normalStart) {
      await invoke('Computer', { action: 'windows' })
      report.phase = 'activate-fixture'
      await invoke('Computer', { action: 'activate' })
    } else {
      report.initialForeground = (await inspect(initial)).foreground
      if (!report.initialForeground && options.waitForForeground) {
        report.phase = 'waiting-for-owned-fixture-focus'
        process.stdout.write(JSON.stringify({ waitingForForeground: true, root, hwnd: initial.hwnd, pid: fixture.pid,
          title: initial.title, visible: true, bounds: initial.bounds, timeoutMs: 600000, cancelFile }) + '\n')
        await until(async () => {
          if (abort.signal.aborted) throw new Error('OWNED_FIXTURE_CANCELLED')
          return (await inspect(initial)).foreground
        }, 600000)
        report.initialForeground = true
      }
      assert.equal(report.initialForeground, true, 'NORMAL_FIXTURE_DID_NOT_OBTAIN_FOREGROUND')
      // Human setup is outside a product Computer turn. Do not consume its
      // eight-minute action deadline while waiting for the owned fixture.
      await invoke('Computer', { action: 'windows' })
    }
    report.phase = 'wait-for-existing-user-control'
    await until(async () => {
      const result = await connection.callTool('ControlStatus', {})
      const status = result.structuredContent ?? JSON.parse(result.content.find(block => block.type === 'text').text)
      if (status.state === 'unavailable') throw new Error('UPSTREAM_CONTROL_UNAVAILABLE: ' + JSON.stringify(status))
      return status.state === 'ready' || status.state === 'ai'
    }, 20000)
    report.phase = 'baseline-snapshot'
    const baseline = await invoke(options.screenshotOnly ? 'ComputerScreenshot' : 'ComputerSnapshot',
      options.screenshotOnly ? {} : options.receiptProbe ? { use_vision: true } : {})
    assert.ok(typeof baseline === 'string' ? baseline.length : baseline.text.length)
    report.baselineSnapshot = true
    if (options.receiptProbe) {
      writeFileSync(join(root, 'snapshot-before.txt'), typeof baseline === 'string' ? baseline : baseline.text)
      if (baseline.images?.length) writeFileSync(join(root, 'snapshot-before.png'), Buffer.from(baseline.images[0].data, 'base64'))
      const editor = options.receiptMode === 'rich' ? 'Test editor' : 'Painted test surface'
      // Evaluation only: use the exact centers printed by the official
      // Snapshot of this synthetic HWND. Product code never parses UI text.
      const snapshotText = typeof baseline === 'string' ? baseline : baseline.text
      const center = name => {
        const line = snapshotText.split('\n').find(line => line.includes('"' + name + '"'))
        const match = line?.match(/\[#\d+\]\s+\((-?\d+),\s*(-?\d+)\)/)
        assert.ok(match, 'OFFICIAL_FIXTURE_COORDINATES_MISSING: ' + name)
        return [Number(match[1]), Number(match[2])]
      }
      const label = (text, name) => {
        let rendered = text
        try { const parsed = JSON.parse(text); if (Array.isArray(parsed)) rendered = parsed.join('\n') } catch {}
        const line = rendered.split('\n').find(line => line.includes('"' + name + '"'))
        const match = line?.match(/\[#(\d+)\]/)
        assert.ok(match, 'OFFICIAL_FIXTURE_LABEL_MISSING: ' + name)
        return Number(match[1])
      }
      let field
      if (options.fieldImagePoint) {
        assert.ok(baseline.images?.length, 'VISUAL_FRAME_REQUIRED')
        const pixel = options.fieldImagePoint.split(',').map(Number)
        const image = baseline.images[0]
        assert.ok(pixel.length === 2 && pixel.every(Number.isInteger) && pixel[0] >= 0 && pixel[1] >= 0 &&
          pixel[0] < image.width && pixel[1] < image.height, 'VISUAL_PIXEL_OUTSIDE_FRAME')
        const observed = await inspect(initial)
        field = [observed.bounds.left + Math.round(pixel[0] * observed.bounds.width / image.width),
          observed.bounds.top + Math.round(pixel[1] * observed.bounds.height / image.height)]
        report.fieldImagePoint = pixel
        report.fieldPointSource = 'agent-inspected synthetic image converted using this frame bounds and PNG size'
      } else field = center(editor)
      let submit
      if (options.submitImagePoint) {
        const pixel = options.submitImagePoint.split(',').map(Number)
        const image = baseline.images[0]
        assert.ok(pixel.length === 2 && pixel.every(Number.isInteger) && pixel[0] >= 0 && pixel[1] >= 0 &&
          pixel[0] < image.width && pixel[1] < image.height, 'SUBMIT_PIXEL_OUTSIDE_FRAME')
        const observed = await inspect(initial)
        submit = [observed.bounds.left + Math.round(pixel[0] * observed.bounds.width / image.width),
          observed.bounds.top + Math.round(pixel[1] * observed.bounds.height / image.height)]
      } else submit = center('Submit test')
      const points = { field, submit }
      report.points = points
      report.observationMode = options.screenshotOnly ? 'Screenshot-only' : 'Snapshot'
      report.mode = options.receiptMode ?? 'poor'
      report.phase = 'type-exact-synthetic-text'
      report.desktopInputs++
      await invoke('ComputerType', options.labelFlow
        ? { action: 'type', label: label(snapshotText, editor), text: setup.fixedText }
        : { loc: points.field, text: setup.fixedText })
      const typed = JSON.parse(await readFile(join(root, 'receipt.json'), 'utf8'))
      assert.equal(typed.text, setup.fixedText)
      assert.equal(typed.attempts, 0)
      report.exactText = true
      if (options.screenshotOnly) {
        const fresh = await invoke('ComputerScreenshot')
        writeFileSync(join(root, 'screenshot-after-type.txt'), fresh.text)
        writeFileSync(join(root, 'screenshot-after-type.png'), Buffer.from(fresh.images[0].data, 'base64'))
      }
      let submitLabel
      if (options.labelFlow) {
        const fresh = await invoke('ComputerSnapshot', { action: 'Snapshot' })
        const text = typeof fresh === 'string' ? fresh : fresh.text
        writeFileSync(join(root, 'snapshot-default-after-type.txt'), text)
        submitLabel = label(text, 'Submit test')
        assert.equal(submitLabel, 2, 'EXACT_FAILED_LABEL_FLOW_MUST_REMAIN_LABEL_2')
        report.defaultSnapshotLabelFlow = true
      }
      report.phase = 'submit-once'
      const control = await connection.callTool('ControlStatus', {})
      report.preClickControl = control.structuredContent ?? control.content
      report.desktopInputs++
      await invoke('ComputerClick', options.labelFlow ? { action: 'Click', label: submitLabel } : { loc: points.submit })
      const receipt = JSON.parse(await readFile(join(root, 'receipt.json'), 'utf8'))
      assert.equal(receipt.submitted, 1)
      assert.equal(receipt.attempts, 1)
      report.submitted = receipt.submitted
      report.submissionAttempts = receipt.attempts
      await invoke(options.screenshotOnly ? 'ComputerScreenshot' : 'ComputerSnapshot')
      await host.command(context.sessionId, 'stop')
      report.result = 'PASS'
    } else {
    report.phase = 'injected-uia-hang'
    writeFileSync(env.BUDINGX_EVAL_HANG_FLAG, 'hang only the next owned Tree request')
    pending = invoke('ComputerSnapshot').then(() => ({ lateResult: true }), () => ({ rejected: true }))
    await until(() => existsSync(env.BUDINGX_EVAL_HANG_ENTERED), 10000)
    report.enteredHang = true
    report.phase = 'stop-and-exit'
    const started = performance.now()
    await host.command(context.sessionId, 'stop')
    await until(() => !alive(mcpPid), 2000)
    report.stoppedMs = Math.round(performance.now() - started)
    report.mcpExited = true
    assert.equal((await pending).rejected, true)
    await assert.rejects(invoke('ComputerType', { text: 'MUST NOT ARRIVE', loc: [initial.bounds.left + 30, initial.bounds.top + 100] }))
    const receipt = JSON.parse(await readFile(join(root, 'receipt.json'), 'utf8'))
    report.lateInputCount = receipt.text.length + receipt.attempts
    assert.equal(report.lateInputCount, 0)
    assert.ok(report.stoppedMs < 1000, 'STOP_MUST_COMPLETE_AND_EXIT_BELOW_ONE_SECOND')
    report.result = 'PASS'
    }
  } catch (error) {
    report.error = { code: error.code, message: error.message }
    if (!report.enteredHang) report.result = 'BLOCKED'
    throw error
  } finally {
    clearInterval(cancellation)
    abort.abort()
    await host?.close().catch(() => undefined)
    await native.close().catch(() => undefined)
    if (mcpPid && alive(mcpPid)) process.kill(mcpPid)
    if (mcpPid) {
      await until(() => !alive(mcpPid), 2000).catch(() => undefined)
      report.mcpExited = !alive(mcpPid)
    }
    if (!fixtureExited) fixture.kill()
    await until(() => fixtureExited, 3000).catch(() => undefined)
    report.fixtureExited = fixtureExited
    writeFileSync(join(root, options.receiptProbe ? 'native-receipt-report.json' : 'stop-report.json'), JSON.stringify(report, null, 2) + '\n')
  }
  return { root, ...report }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const value = name => { const index = args.indexOf('--' + name); return index < 0 ? undefined : args[index + 1] }
  assert.ok(value('runtime-home') && value('fixture-root'), 'Explicit --runtime-home and --fixture-root required')
  process.stdout.write(JSON.stringify(await runWindowsMcpStopEvaluation(value('runtime-home'), value('fixture-root'),
    { normalStart: args.includes('--normal-start'), debugVisual: args.includes('--debug-visual'),
      receiptProbe: args.includes('--receipt-only'), receiptMode: value('receipt-mode'), fieldImagePoint: value('field-image-point'),
      labelFlow: args.includes('--label-flow'), screenshotOnly: args.includes('--screenshot-only'), submitImagePoint: value('submit-image-point'),
      waitForForeground: args.includes('--wait-for-foreground') })) + '\n')
}
