import assert from 'node:assert/strict'
import test from 'node:test'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'

const engine = fileURLToPath(new URL('../../tui/dist/computer/engine/scripts/windows-uia.ps1', import.meta.url))
test('clipboard dispatch verifies the actual field instead of always reporting an unknown write', () => {
  const script = readFileSync(engine, 'utf8')
  const branch = script.slice(script.indexOf('$result["method"] = "clipboard-paste"')).split('} finally')[0]
  assert.doesNotMatch(branch, /\$result\["verified"\] = \$false/)
  assert.match(branch, /Confirm-PasteChange/)
})

test('local paste verification requires fresh matching input at the same focused control or clicked row', {
  skip: process.platform !== 'win32'
}, () => {
  const probe = [
    "$ErrorActionPreference = 'Stop'",
    '$tokens = $null; $errors = $null',
    '$ast = [Management.Automation.Language.Parser]::ParseFile($env:ENGINE,[ref]$tokens,[ref]$errors)',
    'if ($errors.Count) { throw "parse error" }',
    'foreach ($name in @("Confirm-PasteChange","Read-PasteEvidence","Read-PasteRow","Read-PaddedRow","Get-OcrWordBounds","Invoke-Safe")) {',
    ' $fn = $ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name},$true)',
    ' if (!$fn) { throw "missing $name" }; . ([scriptblock]::Create($fn.Extent.Text))',
    '}',
    'function Get-ValueText { param($Element) $Element.value }',
    'function Capture-Screenshot { param([double[]]$Region) if ($Region.Count -ne 4 -or $Region[0] -lt 0 -or $Region[2] -gt 1) { throw "bad crop" }; @{ bounds=@{x=50;y=80}; pngBytes=[byte[]]@(1) } }',
    'function Invoke-Ocr { @{ lines=@(@{text=$script:label;words=@(@{text=$script:label;x=20;y=$script:row;width=52;height=18})}) } }',
    '$window=@{nativeWindowHandle=7;processId=21;boundingBox=@{x=50;y=40;width=800;height=600}}; $click=@{hwnd=7;pid=21;x=110;y=102}',
    '$before=Read-PasteEvidence $window @{value=""} $click',
    '$after=Read-PasteEvidence $window @{value="contact"} $click',
    'if (!(Confirm-PasteChange $before $after "contact")) { throw "value not recognized" }',
    'if (Confirm-PasteChange $after $after "contact") { throw "old text" }',
    'if (Confirm-PasteChange $before $after "con") { throw "partial match" }',
    'if (!(Confirm-PasteChange @{kind="value";value="old"} @{kind="value";value="old输入"} "输入")) { throw "append missing" }',
    'if (Confirm-PasteChange @{kind="value";value="old"} @{kind="value";value="输入输入"} "输入") { throw "duplicate" }',
    '$script:row=13; $script:label="Search"',
    '$before=Read-PasteEvidence $window @{} $click',
    '$script:label="测 试"; $after=Read-PasteEvidence $window @{} $click',
    'if (!(Confirm-PasteChange $before $after "测试")) { throw "missing OCR confirmation" }',
    'if (Confirm-PasteChange $after $after "测试") { throw "old OCR" }',
    '$script:row=65; $other=Read-PasteEvidence $window @{} $click',
    'if (Confirm-PasteChange $before $other "测试") { throw "matched result list, not input" }',
    '$click.hwnd=8; $script:row=13; $foreign=Read-PasteEvidence $window @{} $click',
    'if (Confirm-PasteChange $before $foreign "测试") { throw "foreign window" }',
    'if (Confirm-PasteChange $null $after "测试") { throw "missing baseline" }',
    '"ok"'
  ].join('\n')
  const result = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', probe],
    { encoding: 'utf8', env: { ...process.env, ENGINE: engine }, timeout: 15000 })
  assert.equal(result.trim(), 'ok')
})

test('native edit timeouts cannot fall through to a second input method', () => {
  const script = readFileSync(engine, 'utf8')
  const writes = script.split('\n').filter(line => line.includes('::EM_REPLACESEL,'))
  assert.equal(writes.length, 2)
  for (const write of writes) {
    assert.doesNotMatch(write, /return \$null/)
    assert.match(write, /throw 'INPUT_WRITE_UNCONFIRMED/)
  }
  assert.doesNotMatch(script, /\$typed\.grew -eq \$text\.Length/)
})

test('set_value checks a readback for both native and clipboard operations', { skip: process.platform !== 'win32' }, () => {
  const probe = [
    "$ErrorActionPreference = 'Stop'",
    '$tokens = $null; $errors = $null',
    '$ast = [Management.Automation.Language.Parser]::ParseFile($env:ENGINE,[ref]$tokens,[ref]$errors)',
    '$fn = $ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq "Confirm-ElementValue"},$true)',
    'if (!$fn) { throw "no verification" }; . ([scriptblock]::Create($fn.Extent.Text))',
    'function Get-ValueText { param($el) $el.value }',
    'if (!(Confirm-ElementValue @{value="new"} "new")) { throw "same" }',
    'if (Confirm-ElementValue @{value="oldnew"} "new") { throw "substring" }',
    'if (Confirm-ElementValue @{} "") { throw "unreadable" }',
    'if (!(Confirm-ElementValue @{value=""} "")) { throw "empty" }',
    '"ok"'
  ].join('\n')
  assert.equal(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', probe],
    { encoding: 'utf8', env: { ...process.env, ENGINE: engine }, timeout: 15000 }).trim(), 'ok')
})

test('automatic background probe preserves the clicked row for exactly one foreground paste', {
  skip: process.platform !== 'win32'
}, () => {
  const fixture = fileURLToPath(new URL('./fixtures/clipboard-upgrade.ps1', import.meta.url))
  const output = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', fixture, '-Engine', engine], { encoding: 'utf8', timeout: 20000,
    env: { ...process.env, WCU_CANCEL_EVENT: '', WCU_BACKGROUND_DESKTOP: '0' } })
  assert.equal(output.trim(), 'ok')
})
