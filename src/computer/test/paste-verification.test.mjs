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
    'foreach ($name in @("Confirm-PasteChange","Read-PasteEvidence","Get-OcrWordBounds","Invoke-Safe")) {',
    ' $fn = $ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name},$true)',
    ' if (!$fn) { throw "missing $name" }; . ([scriptblock]::Create($fn.Extent.Text))',
    '}',
    'function Get-ValueText { param($Element) $Element.value }',
    'function Capture-Screenshot { param([double[]]$Region) if ($Region.Count -ne 4 -or $Region[0] -lt 0 -or $Region[2] -gt 1) { throw "bad crop" }; @{ bounds=@{x=50;y=80}; pngBytes=[byte[]]@(1) } }',
    'function Invoke-Ocr { @{ lines=@(@{text=$script:label;words=@(@{x=20;y=$script:row;width=52;height=18})}) } }',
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
