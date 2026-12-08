param(
  [Parameter(Mandatory = $true)]
  [ValidateSet('worker', 'control')]
  [string] $Role
)

$ErrorActionPreference = 'Stop'
$WarningPreference = 'SilentlyContinue'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)

if ($Role -eq 'worker') {
  try {
    Add-Type -AssemblyName System.Drawing, System.Windows.Forms, UIAutomationClient, UIAutomationTypes
    Add-Type -Path (Join-Path $PSScriptRoot 'WindowsDesktop.cs') -ReferencedAssemblies System.Drawing,System.Windows.Forms,UIAutomationClient,UIAutomationTypes
    [Budingx.WindowsDesktop]::Initialize()
    $supported = $true
  } catch {
    $supported = $false
  }
}

while ($null -ne ($line = [Console]::ReadLine())) {
  $reply = @{ id = $null; ok = $false; error = @{ code = 'BUDINGX_COMPUTER_009' } }
  try {
    $request = ConvertFrom-Json -InputObject $line
    $reply.id = $request.id
    $params = $request.params
    if ($Role -eq 'worker' -and -not $supported) {
      throw 'BUDINGX_COMPUTER_001'
    }

    $result = switch -CaseSensitive ($request.op) {
      'ping' { 1 }
      'stop' {
        if ($Role -ne 'control') { throw 'BUDINGX_COMPUTER_009' }
        # The host confirms the worker exited before requesting the receipt.
        # T2 has no input operation, so this generation owns no injected keys.
        @{
          generation = $params.generation
          cancelled = $params.cancelled
          released = 0
          stoppedAt = [DateTime]::UtcNow.ToString('o')
        }
      }
      'displays' {
        if ($Role -ne 'worker') { throw 'BUDINGX_COMPUTER_009' }
        ,([Budingx.WindowsDesktop]::Displays())
      }
      'screenshot' {
        if ($Role -ne 'worker') { throw 'BUDINGX_COMPUTER_009' }
        [Budingx.WindowsDesktop]::Screenshot($params.hwnd, $params.pid, $params.maxEdge)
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
