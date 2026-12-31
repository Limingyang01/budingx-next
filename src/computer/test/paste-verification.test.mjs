import assert from 'node:assert/strict'
import test from 'node:test'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const engine = fileURLToPath(new URL('../../tui/dist/computer/engine/scripts/windows-uia.ps1', import.meta.url))
const server = fileURLToPath(new URL('../../tui/dist/computer/engine/mcp/server.mjs', import.meta.url))

test('clipboard paste retains the reference unverified receipt instead of a second local OCR proof', () => {
  const script = readFileSync(engine, 'utf8')
  const branch = script.slice(script.indexOf('$result["method"] = "clipboard-paste"')).split('} finally')[0]
  assert.match(branch, /\$result\["verified"\] = \$false/)
  assert.doesNotMatch(script, /Confirm-PasteChange|Read-PasteEvidence|Read-PasteRow|Read-PaddedRow|Confirm-ElementValue/)
  assert.doesNotMatch(script, /pasteFrames/)
})

test('AC16: the clipboard evidence checks a fresh non-password field, process, runtime, foreground and entire value', {
  skip: process.platform !== 'win32'
}, () => {
  const script = readFileSync(engine, 'utf8')
  const start = script.indexOf('function Get-MatchedFocusId ')
  assert.ok(start > 0)
  const probe = script.slice(start, script.indexOf('\nfunction ', start + 1))
  const fixture = [
    "$ErrorActionPreference='Stop'; Add-Type -AssemblyName UIAutomationClient",
    'class WindowsComputerUseNative { static [IntPtr] GetForegroundWindow() { return [IntPtr]42 } }',
    "function New-ElementCacheRequest { return 'full' }",
    probe,
    "$scope = @{ nativeWindowHandle=42; processId=17 }",
    "$element = [pscustomobject]@{ Cached=@{ ProcessId=17; HasKeyboardFocus=$true; IsOffscreen=$false; IsEnabled=$true; IsPassword=$false; ControlType=@{ ProgrammaticName='ControlType.Edit' } }; Token=@(7,9); Value='' }",
    'Add-Member -InputObject $element -MemberType ScriptMethod -Name GetUpdatedCache -Value { return $this }',
    'Add-Member -InputObject $element -MemberType ScriptMethod -Name GetCachedPropertyValue -Value { return $this.Token }',
    'Add-Member -InputObject $element -MemberType ScriptMethod -Name GetCachedPattern -Value { return @{ Cached=@{ Value=$this.Value } } }',
    "$initial = Get-MatchedFocusId $element $scope ''; if ($initial -cne '7-9') { throw 'missing identity' }",
    "$element.Value='Abc'; if ((Get-MatchedFocusId $element $scope 'Abc') -cne $initial) { throw 'match lost' }",
    "foreach ($bad in @('abc','AbcAbc','Ab','')) { if (Get-MatchedFocusId $element $scope $bad) { throw 'partial match' } }",
    "foreach ($key in @('IsPassword','HasKeyboardFocus','IsEnabled','IsOffscreen')) { $element.Cached[$key] = -not $element.Cached[$key]; if (Get-MatchedFocusId $element $scope 'Abc') { throw $key }; $element.Cached[$key] = -not $element.Cached[$key] }",
    "$element.Token=@(7,10); if ((Get-MatchedFocusId $element $scope 'Abc') -ceq $initial) { throw 'stale identity' }",
    "$scope.processId=19; if (Get-MatchedFocusId $element $scope 'Abc') { throw 'process changed' }",
    "$scope.processId=17; $scope.nativeWindowHandle=43; if (Get-MatchedFocusId $element $scope 'Abc') { throw 'foreground changed' }",
    "'ok'"
  ].join('\n')
  const output = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', fixture], { encoding: 'utf8', timeout: 15000 })
  assert.equal(output.trim(), 'ok')
})

test('the engine exposes no private image side channel for model readback', () => {
  const source = readFileSync(server, 'utf8')
  assert.doesNotMatch(source, /budingxPaste|pasteFrames/)
  const script = readFileSync(engine, 'utf8')
  assert.doesNotMatch(script, /pasteFrames/)
})

test('native edit timeouts cannot fall through to a second input method', () => {
  const script = readFileSync(engine, 'utf8')
  const writes = script.split('\n').filter(line => line.includes('::EM_REPLACESEL,'))
  assert.equal(writes.length, 2)
  for (const write of writes) {
    assert.doesNotMatch(write, /return \$null/)
    assert.match(write, /throw 'INPUT_WRITE_UNCONFIRMED/)
  }
})

test('Windows PowerShell engine still parses after the source alignment', {
  skip: process.platform !== 'win32'
}, () => {
  const script = readFileSync(engine, 'utf8')
  const probe = "$ErrorActionPreference='Stop'; $t=$null; $e=$null; [void][Management.Automation.Language.Parser]::ParseFile($env:ENGINE,[ref]$t,[ref]$e); if ($e.Count) { throw ($e[0].Message) }; 'ok'"
  assert.equal(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', probe],
    { encoding: 'utf8', env: { ...process.env, ENGINE: engine }, timeout: 15000 }).trim(), 'ok')
})
