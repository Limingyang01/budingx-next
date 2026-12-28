import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { normalizeWindowsKeys } from '../../../tui/dist/computer/native-policy.js'

test('Windows PowerShell 5.1 loads the packaged OCR assembly using a synthetic PNG', {
  skip: process.platform !== 'win32'
}, async t => {
  const { encodePng } = await import('../../../tui/dist/imaging/png.js')
  const home = mkdtempSync(join(tmpdir(), 'budingx-ocr-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const script = fileURLToPath(new URL('../../../tui/dist/computer/engine/scripts/windows-uia.ps1', import.meta.url))
  const png = encodePng(200, 100, Buffer.alloc(80000, 255)).toString('base64')
  const output = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-File', script, '-OcrReader'], {
    env: { ...process.env, DSH_HOME: home, WCU_BACKEND_TRACE: '1' },
    input: JSON.stringify({ png, language: '' }) + '\n', encoding: 'utf8', timeout: 20000, windowsHide: true
  })
  const reply = JSON.parse(output)
  if (reply.error?.includes('No OCR language is installed')) return t.skip('No OCR language installed')
  assert.equal(reply.error, undefined)
  assert.match(reply.text, /^LANG\t[^\r\n]+\r?\nSCALE\t/)
})

test('Windows helper reports the native owner of a hidden owned form, not its siblings', {
  skip: process.platform !== 'win32'
}, () => {
  const script = fileURLToPath(new URL('../../../tui/dist/computer/helper/WindowsDesktop.cs', import.meta.url))
  const probe = [
    "$ErrorActionPreference = 'Stop'",
    '$refs = "System.Drawing","System.Windows.Forms","System.Web.Extensions","UIAutomationClient","UIAutomationTypes","WindowsBase"',
    'Add-Type -AssemblyName $refs',
    'Add-Type -Path $env:HELPER -ReferencedAssemblies $refs',
    '$type = [Budingx.WindowsDesktop].GetNestedType("Window", [Reflection.BindingFlags]::NonPublic)',
    '$record = [Activator]::CreateInstance($type, $true)',
    '$record.Pid = [uint32]$PID',
    '$parent = New-Object Windows.Forms.Form',
    '$dialog = New-Object Windows.Forms.Form',
    'try {',
    '  $dialog.Owner = $parent',
    '  $record.Handle = $dialog.Handle',
    '  if ($record.Serialize("test").ownerHwnd -ne $parent.Handle.ToInt64().ToString()) { throw "missing owner" }',
    '  $dialog.Owner = $null',
    '  if ($record.Serialize("test").ownerHwnd) { throw "stale owner" }',
    '} finally { $dialog.Dispose(); $parent.Dispose() }',
    '"ok"'
  ].join('\n')
  const output = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-Command', probe],
    { env: { ...process.env, HELPER: script }, windowsHide: true, encoding: 'utf8', timeout: 20000 })
  assert.equal(output.trim(), 'ok')
})

test('packaged Windows key encoder maps browser arrow aliases without sending input', {
  skip: process.platform !== 'win32'
}, () => {
  const input = { keys: ['ArrowDown'], thenKeys: [['Shift', 'ArrowLeft']] }
  normalizeWindowsKeys(input)
  const script = fileURLToPath(new URL('../../../tui/dist/computer/engine/scripts/windows-uia.ps1', import.meta.url))
  const probe = [
    "$ErrorActionPreference = 'Stop'",
    '$tokens = $null; $errors = $null',
    '$ast = [Management.Automation.Language.Parser]::ParseFile($env:ENGINE,[ref]$tokens,[ref]$errors)',
    '$source = $ast.Find({ param($n) $n -is [Management.Automation.Language.AssignmentStatementAst] -and $n.Left.Extent.Text -eq "$" + "script:WcuCs" }, $true)',
    'Add-Type -TypeDefinition $source.Right.Expression.Value',
    '$inputKeys = ConvertFrom-Json $env:CHORDS',
    '$down = [WindowsComputerUseNative]::KeyChordPacket($inputKeys.keys, 0)',
    '$left = [WindowsComputerUseNative]::KeyChordPacket($inputKeys.thenKeys[0], 0)',
    'if ($down.Length -ne 2 -or $down[0].U.ki.wVk -ne 40 -or $left.Length -ne 4 -or $left[1].U.ki.wVk -ne 37) { throw "wrong key packet" }',
    '"ok"'
  ].join('\n')
  const output = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', probe],
    { env: { ...process.env, ENGINE: script, CHORDS: JSON.stringify(input) }, windowsHide: true, encoding: 'utf8', timeout: 20000 })
  assert.equal(output.trim(), 'ok')
})

// Exercise the packaged PowerShell encoder with a synthetic surface only.
// No desktop APIs are called and no real user pixels are available.
test('PowerShell returns only in-memory PNG bytes and fails closed without a target surface', {
  skip: process.platform !== 'win32'
}, t => {
  const dir = mkdtempSync(join(tmpdir(), 'budingx-capture-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const script = fileURLToPath(new URL('../../../tui/dist/computer/engine/scripts/windows-uia.ps1', import.meta.url))
  const probe = [
    "$ErrorActionPreference = 'Stop'",
    'Add-Type -AssemblyName System.Drawing',
    "Add-Type 'public static class WindowsComputerUseNative { public static bool IsIconic(System.IntPtr h) { return false; } }'",
    '$tokens = $null; $errors = $null',
    '$ast = [Management.Automation.Language.Parser]::ParseFile($env:ENGINE,[ref]$tokens,[ref]$errors)',
    'if ($errors.Count) { throw "parse failed" }',
    'foreach ($name in @("Capture-Screenshot","Get-Prop","Invoke-Safe","Test-InputWindow")) {',
    '  $fn = $ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name},$true)',
    '  . ([scriptblock]::Create($fn.Extent.Text))',
    '}',
    'function Get-ExtendedFrameBounds { @{ x = -300; y = 50; width = 60; height = 40 } }',
    'function Try-PrintWindowCapture { param($Hwnd,$Width,$Height) if ($Hwnd -eq 42) { [Drawing.Bitmap]::new($Width,$Height) } }',
    'if (Test-InputWindow 43 42) { throw "other window accepted" }',
    '$env:TEMP = $env:FIXTURE',
    '$shot = Capture-Screenshot -WindowElement @{nativeWindowHandle=42} -IncludeImageData $true',
    '$ocr = Capture-Screenshot -WindowElement @{nativeWindowHandle=42} -InMemory',
    'if ($shot.method -ne "printwindow" -or $shot.path -or $shot.base64 -notlike "iVBOR*" -or $ocr.pngBytes.Length -lt 24) { throw "invalid memory image" }',
    'foreach ($target in @($null, @{nativeWindowHandle=43})) {',
    '  try { Capture-Screenshot -WindowElement $target; throw "unsafe fallback" }',
    '  catch { if ($_.Exception.Message -notlike "WCU_VISUAL_CAPTURE:*") { throw } }',
    '}',
    '"ok"'
  ].join('\n')
  const output = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', probe],
    { env: { ...process.env, ENGINE: script, FIXTURE: dir }, encoding: 'utf8', timeout: 20000 })
  assert.equal(output.trim(), 'ok')
  assert.deepEqual(readdirSync(dir), [])
})
