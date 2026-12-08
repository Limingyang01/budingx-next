$ErrorActionPreference = 'Stop'
$WarningPreference = 'SilentlyContinue'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)

Add-Type -AssemblyName System.Drawing, System.Web.Extensions, System.Windows.Forms
Add-Type -Path (Join-Path $PSScriptRoot 'Overlay.cs') -ReferencedAssemblies System.Drawing,System.Web.Extensions,System.Windows.Forms
[Budingx.ComputerOverlay]::Run()
