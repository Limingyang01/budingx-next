# Run the actual dispatcher with fake UIA, focus, input and OCR. No desktop access.
param([string]$Engine)
$ErrorActionPreference = 'Stop'
$tokens = $null; $errors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile($Engine,[ref]$tokens,[ref]$errors)
if ($errors.Count) { throw 'parse error' }
foreach ($name in @('Invoke-Action','Get-Prop','Invoke-Safe','Get-OcrWordBounds','Assert-InputAllowed','Read-PasteRow','Read-PaddedRow','Read-PasteEvidence','Confirm-PasteChange','Confirm-ElementValue','Convert-Rect')) {
  $fn = $ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name},$true)
  . ([scriptblock]::Create($fn.Extent.Text))
}
Add-Type @'
public static class WindowsComputerUseNative {
  public static bool SendKeyChord(string[] keys){return true;}
  public static System.IntPtr GetForegroundWindow(){return new System.IntPtr(7);}
}
namespace System.Windows.Automation {
  public static class AutomationElement { public static object FocusedElement = new object(); }
  public static class Automation { public static bool Compare(object a, object b){return a==b;} }
}
'@
function Get-WindowProcessId { 21 }
function Enter-DesktopInput {}
function Exit-DesktopInput {}
function Test-Failsafe {}
function Assert-WindowIdentity {}
function Has-WindowTarget { $true }
function Get-ObservationWindow { @{nativeWindowHandle=7;processId=21;boundingBox=@{x=0;y=0;width=800;height=800}} }
function Resolve-InputWindow { 7 }
function Set-FocusedEditText { $null }
function Start-Input { @{} }
function Complete-Input {}
function Get-KeyDestination { @{} }
function Assert-InFront {}
function Get-ValueText { $null }
function Capture-Screenshot { @{bounds=@{x=50;y=80};pngBytes=[byte[]]@(0)} }
function Invoke-Ocr { @{lines=@(@{text=$script:label;words=@(@{text=$script:label;x=20;y=13;width=50;height=18})})} }
function Type-Text { param($Text) $script:label=$Text; $script:writes++ }
$script:LastFieldClick = @{hwnd=7;pid=21;x=110;y=102}
$script:label='before'
$script:writes=0
$inputArgs = @{nativeWindowHandle=7;processId=21;method='auto';_wcuQuiet=$true;text='example'}
try {
  Invoke-Action type_text $inputArgs
  throw 'quiet attempt should require foreground'
} catch { if ($_.Exception.Message -notlike 'WCU_NEEDS_INPUT:*') { throw } }
if ($script:writes) { throw 'quiet attempt wrote text' }
$inputArgs._wcuQuiet=$false
$reply=Invoke-Action type_text $inputArgs
if ($script:writes -ne 1) { throw 'incorrect paste count' }
if (!$reply.verified) { throw 'missing proof after foreground upgrade' }
if ($script:LastFieldClick) { throw 'click was not consumed' }
function Resolve-Element {
  $element = [pscustomobject]@{Current=@{IsPassword=$false;BoundingRectangle=@{X=50.0;Y=88.0;Width=120.0;Height=28.0}}}
  $element | Add-Member ScriptMethod SetFocus {}
  return $element
}
function Set-ElementValue { $null }
function Get-ElementWindow { 7 }
function Assert-ElementFocus {}
function Add-BackgroundReport {}
$script:label='old'
$reply=Invoke-Action set_value @{nativeWindowHandle=7;processId=21;elementId='fixture';value='replaced'}
if (!$reply.verified -or $script:writes -ne 2) { throw 'fallback replacement not verified' }
# Simulate a custom control whose UIA value and local OCR are both unavailable.
function Invoke-Ocr { throw 'unreadable' }
function Capture-Screenshot {
  @{method='printwindow';bounds=@{x=50;y=80;width=100;height=44};pngBytes=[Text.Encoding]::UTF8.GetBytes($script:label)}
}
$script:LastFieldClick = @{hwnd=7;pid=21;x=110;y=102}
$reply=Invoke-Action type_text $inputArgs
if ($reply.verified -or !$reply.pasteFrames.before -or !$reply.pasteFrames.after) { throw 'no isolated readback frames' }
if ($reply.pasteFrames.before -eq $reply.pasteFrames.after -or $script:writes -ne 3) { throw 'write replayed or identical images' }
function Get-ValueText { '' }
$script:LastFieldClick = @{hwnd=7;pid=21;x=110;y=102}
$script:label='old'
$reply=Invoke-Action type_text $inputArgs
if ($reply.verified -or !$reply.pasteFrames.after -or $script:writes -ne 4) { throw 'stale blank UIA suppressed evidence' }
'ok'
