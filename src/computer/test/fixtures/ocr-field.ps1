# Synthetic search box only. Run the packaged encoder and Windows OCR without
# window enumeration, input, clipboard, screen capture or an external service.
param([string]$Engine)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type 'public static class WindowsComputerUseNative { public static bool IsIconic(System.IntPtr h) { return false; } }'
[void][Reflection.Assembly]::LoadFrom((Join-Path (Split-Path $Engine) 'native/wcu-ocr-netfx.dll'))
$tokens = $null; $errors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile($Engine,[ref]$tokens,[ref]$errors)
if ($errors.Count) { throw 'parse error' }
foreach ($name in @('Get-Prop','Invoke-Safe','Get-OcrWordBounds','Read-PasteRow','Read-PaddedRow','Read-PasteEvidence','Confirm-PasteChange','Capture-Screenshot','Invoke-Ocr','Get-OcrHelper')) {
  $fn = $ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name},$true)
  if (!$fn) { throw $name }
  . ([scriptblock]::Create($fn.Extent.Text))
}
function Get-ValueText { $null }
function Get-ExtendedFrameBounds { $window.boundingBox }
function Try-PrintWindowCapture {
  param($Hwnd,$Width,$Height)
  $bmp = [Drawing.Bitmap]::new($Width,$Height)
  $g = [Drawing.Graphics]::FromImage($bmp)
  $font = [Drawing.Font]::new('Microsoft YaHei',18,[Drawing.GraphicsUnit]::Pixel)
  try {
    $g.Clear([Drawing.Color]::White)
    $g.FillRectangle([Drawing.Brushes]::WhiteSmoke,85,30,235,34)
    $g.DrawString($script:field,$font,[Drawing.Brushes]::Black,112,34)
    $g.DrawString($script:neighbor,$font,[Drawing.Brushes]::Black,390,34)
    $g.DrawString($expected,$font,[Drawing.Brushes]::Black,112,88)
    $g.DrawRectangle([Drawing.Pens]::Blue,372,361,423,77)
    $g.DrawString($script:draft,$font,[Drawing.Brushes]::Black,384,379)
  } finally { $g.Dispose(); $font.Dispose() }
  return $bmp
}
$window = @{nativeWindowHandle=7;processId=21;boundingBox=@{x=0;y=0;width=1920;height=1080}}
$click = @{hwnd=7;pid=21;x=210;y=46}
$expected = ([string][char]0x6d4b)+[char]0x8bd5
$script:draft = 'Message'
$script:neighbor = 'Team'
$script:field = 'Search'
$before = Read-PasteEvidence $window @{} $click
$script:field = $expected
$after = Read-PasteEvidence $window @{} $click
if (!$before.readable -or !$after.readable) { throw 'OCR read failed' }
if (!(Confirm-PasteChange $before $after $expected)) { throw "changed input not verified: $($before.value) -> $($after.value)" }
if (Confirm-PasteChange $after $after $expected) { throw 'unchanged input accepted' }
$script:field = 'Search'
$script:neighbor = $expected
$other = Read-PasteEvidence $window @{} $click
if (Confirm-PasteChange $before $other $expected) { throw 'neighbor accepted as input' }
$click.x = 580; $click.y = 406
$before = Read-PasteEvidence $window @{} $click
$script:draft = 'OK42'
$after = Read-PasteEvidence $window @{} $click
if (!(Confirm-PasteChange $before $after 'OK42')) { throw "draft not verified: $($before.value) -> $($after.value)" }
'ok'
