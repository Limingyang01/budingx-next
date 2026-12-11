param(
  [Parameter(Mandatory = $true)]
  [ValidateSet('worker', 'control')]
  [string] $Role
)

$ErrorActionPreference = 'Stop'
$WarningPreference = 'SilentlyContinue'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)

try {
  Add-Type -AssemblyName System.Drawing, System.Windows.Forms, System.Web.Extensions, UIAutomationClient, UIAutomationTypes, WindowsBase
  Add-Type -Path (Join-Path $PSScriptRoot 'WindowsDesktop.cs') -ReferencedAssemblies System.Drawing,System.Windows.Forms,System.Web.Extensions,UIAutomationClient,UIAutomationTypes,WindowsBase
  [Budingx.WindowsDesktop]::Initialize()
  $supported = $true
} catch {
  $supported = $false
}

$generation = 0
while ($null -ne ($line = [Console]::ReadLine())) {
  $reply = @{ id = $null; ok = $false; error = @{ code = 'BUDINGX_COMPUTER_009' } }
  try {
    $request = ConvertFrom-Json -InputObject $line
    $reply.id = $request.id
    $params = $request.params
    if (-not $supported) {
      throw 'BUDINGX_COMPUTER_001'
    }

    $result = switch -CaseSensitive ($request.op) {
      'ping' { 1 }
      'stop' {
        if ($Role -ne 'control') { throw 'BUDINGX_COMPUTER_009' }
        $generation = $params.generation
        @{
          generation = $generation
          cancelled = $params.cancelled
          released = [Budingx.WindowsDesktop]::ReleaseInput()
          stoppedAt = [DateTime]::UtcNow.ToString('o')
        }
      }
      'displays' {
        if ($Role -ne 'worker') { throw 'BUDINGX_COMPUTER_009' }
        ,([Budingx.WindowsDesktop]::Displays())
      }
      'fixtureScreenshot' {
        if ($Role -ne 'worker') { throw 'BUDINGX_COMPUTER_009' }
        [Budingx.WindowsDesktop]::Screenshot($params.hwnd, $params.pid, $params.maxEdge)
      }
      'windows' {
        if ($Role -ne 'worker') { throw 'BUDINGX_COMPUTER_009' }
        ,([Budingx.WindowsDesktop]::Windows())
      }
      'inspectWindow' {
        if ($Role -ne 'worker') { throw 'BUDINGX_COMPUTER_009' }
        $target = ConvertTo-Json -InputObject $params -Compress -Depth 6
        [Budingx.WindowsDesktop]::InspectWindow($target)
      }
      'hasProtectedContent' {
        if ($Role -ne 'worker') { throw 'BUDINGX_COMPUTER_009' }
        $target = ConvertTo-Json -InputObject $params -Compress -Depth 6
        [Budingx.WindowsDesktop]::HasProtectedContent($target)
      }
      'screenshot' {
        if ($Role -ne 'worker') { throw 'BUDINGX_COMPUTER_009' }
        $target = ConvertTo-Json -InputObject $params -Compress -Depth 6
        [Budingx.WindowsDesktop]::WindowScreenshot($target, $params.maxEdge)
      }
      'snapshot' {
        if ($Role -ne 'worker') { throw 'BUDINGX_COMPUTER_009' }
        $target = ConvertTo-Json -InputObject $params.target -Compress -Depth 6
        [Budingx.WindowsDesktop]::Snapshot($target, $params.maxNodes, $params.generation)
      }
      'prepareAction' {
        if ($Role -ne 'worker') { throw 'BUDINGX_COMPUTER_009' }
        $target = ConvertTo-Json -InputObject $params.target -Compress -Depth 6
        $action = ConvertTo-Json -InputObject $params.action -Compress -Depth 6
        [Budingx.WindowsDesktop]::PrepareAction($target, $action)
      }
      'performInput' {
        if ($Role -ne 'control') { throw 'BUDINGX_COMPUTER_009' }
        if ($generation -ne $params.generation) { throw 'BUDINGX_COMPUTER_010' }
        $target = ConvertTo-Json -InputObject $params.target -Compress -Depth 6
        $action = ConvertTo-Json -InputObject $params.prepared -Compress -Depth 6
        [Budingx.WindowsDesktop]::PerformInput($target, $action)
      }
      'launch' {
        if ($Role -ne 'worker') { throw 'BUDINGX_COMPUTER_009' }
        [Budingx.WindowsDesktop]::Launch($params.app)
      }
      'probeUia' {
        if ($Role -ne 'worker') { throw 'BUDINGX_COMPUTER_009' }
        [Budingx.WindowsDesktop]::ProbeUia($params.hwnd, $params.pid)
      }
      default { throw 'BUDINGX_COMPUTER_009' }
    }
    $reply = @{ id = $request.id; ok = $true; result = $result }
  } catch {
    $errorText = $_.Exception.GetBaseException().Message
    if ($errorText -match '^BUDINGX_COMPUTER_\d{3}$') {
      $reply.error.code = $errorText
    }
  }
  [Console]::WriteLine((ConvertTo-Json -InputObject $reply -Compress -Depth 8))
  if ($reply.ok -and $request.op -ceq 'stop') { break }
}
