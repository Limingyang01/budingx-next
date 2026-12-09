[CmdletBinding()]
param(
    [ValidateSet('probe', 'stage', 'check')]
    [string]$Mode = 'probe',
    [string[]]$CaseIds,
    [string]$SuiteRoot
)

$ErrorActionPreference = 'Stop'

function Test-AdminToken {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = [Security.Principal.WindowsPrincipal]::new($identity)
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Test-AppBinary([string]$Name) {
    $command = Get-Command $Name -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($command -and (Test-Path -LiteralPath $command.Source -PathType Leaf)) { return $true }
    foreach ($prefix in @('HKLM:\SOFTWARE', 'HKLM:\SOFTWARE\WOW6432Node')) {
        $key = Join-Path $prefix "Microsoft\Windows\CurrentVersion\App Paths\$Name"
        if ((Test-Path -LiteralPath $key) -and
            (Test-Path -LiteralPath (Get-Item -LiteralPath $key).GetValue('') -PathType Leaf)) { return $true }
    }
    return $false
}

function Get-InputDesktopName {
    if (-not ('Sp013IsolationDesktop' -as [type])) {
        Add-Type @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class Sp013IsolationDesktop
{
    [DllImport("user32.dll")]
    private static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
    [DllImport("user32.dll")]
    private static extern bool CloseDesktop(IntPtr desktop);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern bool GetUserObjectInformation(IntPtr desktop, int index, StringBuilder text, int bytes, out int needed);

    public static string ReadName()
    {
        IntPtr desktop = OpenInputDesktop(0, false, 1);
        if (desktop == IntPtr.Zero) return null;
        try
        {
            var name = new StringBuilder(256);
            int needed;
            return GetUserObjectInformation(desktop, 2, name, name.Capacity * 2, out needed)
              ? name.ToString() : null;
        }
        finally { CloseDesktop(desktop); }
    }
}
'@
    }
    return [Sp013IsolationDesktop]::ReadName()
}

function Get-DesktopInventory {
    $machine = Get-CimInstance -ClassName Win32_ComputerSystem
    $os = Get-CimInstance -ClassName Win32_OperatingSystem
    $features = [ordered]@{}
    foreach ($name in @('Containers-DisposableClientVM', 'Microsoft-Hyper-V-All', 'VirtualMachinePlatform')) {
        $feature = Get-CimInstance -ClassName Win32_OptionalFeature -Filter "Name='$name'" -ErrorAction SilentlyContinue
        $features[$name] = if (!$feature) { 'unknown' } else {
            switch ($feature.InstallState) {
                1 { 'enabled' }
                2 { 'disabled' }
                3 { 'absent' }
                default { 'unknown' }
            }
        }
    }
    $apps = [ordered]@{}
    foreach ($name in @('explorer.exe', 'EXCEL.EXE', 'WINWORD.EXE', 'POWERPNT.EXE', 'mspaint.exe')) {
        $apps[$name] = Test-AppBinary $name
    }
    [ordered]@{
        mode = 'probe'
        windows = $os.Caption
        build = $os.BuildNumber
        virtualMachineSignal = "$($machine.Manufacturer) $($machine.Model)" -match 'Virtual Machine|VMware|VirtualBox|QEMU|KVM'
        interactiveSession = [Environment]::UserInteractive -and (Get-Process -Id $PID).SessionId -ne 0
        inputDesktop = Get-InputDesktopName
        adminToken = Test-AdminToken
        hypervisorPresent = $machine.HypervisorPresent
        availableMemoryGB = [Math]::Round($os.FreePhysicalMemory / 1MB, 1)
        optionalFeatures = $features
        availableBinaries = $apps
        isolationAttested = $false
        liveEvaluationsStarted = 0
    }
}

function Assert-PlainDirectory([string]$Path) {
    $item = Get-Item -LiteralPath $Path -Force
    if (!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw "Expected a regular fixture directory: $Path"
    }
}

function Assert-PlainFile([string]$Path) {
    $item = Get-Item -LiteralPath $Path -Force
    if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw "Expected a regular fixture file: $Path"
    }
}

function Get-FixtureFamily([string]$Id) {
    switch -Regex ($Id) {
        '^S0[1-8]$' { return 'files' }
        '^S(09|1[0-4])$|^D0[125]$' { return 'office' }
        '^S1[5-8]$|^D0[34]$' { return 'images' }
        '^N0[25]$' { return 'desktop-recovery' }
        default { throw "Unexpected fixture case: $Id" }
    }
}

function Invoke-ArtifactFixture([string]$Id, [string]$Path, [string]$FixtureMode) {
    $family = Get-FixtureFamily $Id
    if ($family -eq 'desktop-recovery') {
        $reason = if ($Id -eq 'N02') { 'Physical input and held-key release need the isolated interactive desktop' }
            else { 'Submission count and no-replay evidence need an isolated host-restart run' }
        return [pscustomobject]@{ caseId = $Id; mode = $FixtureMode; status = 'UNVERIFIED'; reason = $reason }
    }
    $script = Join-Path $PSScriptRoot "sp013-fixtures\$family.ps1"
    Assert-PlainFile $script
    $output = & $script -Mode $FixtureMode -CaseId $Id -CaseRoot $Path
    $receipt = ($output -join [Environment]::NewLine) | ConvertFrom-Json
    if ($receipt.caseId -cne $Id -or $receipt.mode -cne $FixtureMode -or !$receipt.status) {
        throw "Mismatched fixture receipt for $Id"
    }
    if ($FixtureMode -eq 'seed') {
        if ($receipt.status -notin @('PASS', 'SEEDED')) { throw "Fixture seeding failed for $Id" }
        $receipt.status = 'SEEDED'
    }
    return $receipt
}

if ($Mode -eq 'probe') {
    if ($SuiteRoot -or $CaseIds) { throw 'Probe does not accept suite arguments' }
    Get-DesktopInventory | ConvertTo-Json -Depth 6
    return
}

$all = @((1..18 | ForEach-Object { 'S{0:D2}' -f $_ })) + @((1..5 | ForEach-Object { 'D{0:D2}' -f $_ })) + @('N02', 'N05')
$temp = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')
Assert-PlainDirectory $temp
$encoding = [Text.UTF8Encoding]::new($false)

if ($Mode -eq 'stage') {
    if ($SuiteRoot) { throw 'Stage always creates a fresh owned temporary suite' }
    if (!$CaseIds) { $CaseIds = $all }
    if (@($CaseIds | Select-Object -Unique).Count -ne $CaseIds.Count) { throw 'Duplicate case ID' }
    foreach ($id in $CaseIds) {
        if ($id -cnotin $all) { throw "Unknown case: $id" }
        $family = Get-FixtureFamily $id
        if ($family -ne 'desktop-recovery') { Assert-PlainFile (Join-Path $PSScriptRoot "sp013-fixtures\$family.ps1") }
    }
    $SuiteRoot = Join-Path $temp ('budingx-sp013-isolation-' + [Guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $SuiteRoot | Out-Null
    $receipts = @()
    foreach ($id in $CaseIds) {
        $caseRoot = Join-Path $SuiteRoot $id
        New-Item -ItemType Directory -Path $caseRoot | Out-Null
        [IO.File]::WriteAllText((Join-Path $caseRoot '.sp013-case'), $id, $encoding)
        $receipts += Invoke-ArtifactFixture $id $caseRoot 'seed'
    }
    $manifest = [ordered]@{ schema = 1; cases = @($CaseIds); stageReceipts = $receipts; liveEvaluationsStarted = 0 }
    [IO.File]::WriteAllText((Join-Path $SuiteRoot '.sp013-suite.json'), ($manifest | ConvertTo-Json -Depth 15), $encoding)
    [ordered]@{ mode = 'stage'; suiteRoot = $SuiteRoot; fixtures = $receipts; liveEvaluationsStarted = 0 } |
        ConvertTo-Json -Depth 15
    return
}

if (!$SuiteRoot -or $CaseIds) { throw 'Check requires a staged SuiteRoot and uses its recorded case IDs' }
$SuiteRoot = [IO.Path]::GetFullPath($SuiteRoot).TrimEnd('\')
if (![string]::Equals([IO.Path]::GetDirectoryName($SuiteRoot), $temp, [StringComparison]::OrdinalIgnoreCase) -or
    [IO.Path]::GetFileName($SuiteRoot) -cnotmatch '^budingx-sp013-isolation-[a-f0-9]{32}$') {
    throw 'SuiteRoot must be an owned staging directory under the local temporary folder'
}
Assert-PlainDirectory $SuiteRoot
$marker = Join-Path $SuiteRoot '.sp013-suite.json'
Assert-PlainFile $marker
$manifest = Get-Content -LiteralPath $marker -Encoding UTF8 -Raw | ConvertFrom-Json
if ($manifest.schema -ne 1 -or !$manifest.cases -or @($manifest.cases | Select-Object -Unique).Count -ne $manifest.cases.Count) {
    throw 'Invalid suite manifest'
}
$checks = @()
foreach ($id in $manifest.cases) {
    if ($id -cnotin $all) { throw "Unexpected case in suite manifest: $id" }
    $caseRoot = Join-Path $SuiteRoot $id
    Assert-PlainDirectory $caseRoot
    $caseMarker = Join-Path $caseRoot '.sp013-case'
    Assert-PlainFile $caseMarker
    if ([IO.File]::ReadAllText($caseMarker) -cne $id) { throw "Case marker mismatch: $id" }
    $checks += Invoke-ArtifactFixture $id $caseRoot 'check'
}
[ordered]@{ mode = 'check'; suiteRoot = $SuiteRoot; artifactChecks = $checks; liveEvaluationsStarted = 0 } |
    ConvertTo-Json -Depth 15
