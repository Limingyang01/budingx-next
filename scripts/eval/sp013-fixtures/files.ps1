param([string]$Mode, [string]$CaseId, [string]$CaseRoot)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Get-CanonicalPath([string]$Path) {
    if ($Path -notmatch '^[A-Za-z]:[\\/]' -or $Path.Substring(2).Contains(':')) { throw 'INVALID_ROOT' }
    $normalized = $Path.Replace('/', '\').TrimEnd('\')
    if ($normalized -cne [IO.Path]::GetFullPath($Path).TrimEnd('\') -or
        @(($normalized.Substring(2) -split '\\') | Where-Object { $_ -match '[. ]$' }).Count -ne 0) {
        throw 'INVALID_ROOT'
    }
    return $normalized
}

function Assert-Ordinary([IO.FileSystemInfo]$Item) {
    $Item.Refresh()
    if (!$Item.Exists -or ($Item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'MISSING_OR_REPARSE_POINT'
    }
}

function Confirm-CaseRoot {
    $temp = Get-CanonicalPath $env:TEMP
    $path = Get-CanonicalPath $CaseRoot
    $prefix = $temp.TrimEnd('\') + '\'
    if (!$path.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) -or
        !$path.Substring($prefix.Length).Contains('\')) {
        throw 'ROOT_MUST_BE_IN_TEMP_SUITE'
    }

    $drive = [IO.Path]::GetPathRoot($path)
    $parent = [IO.DirectoryInfo]::new($drive)
    Assert-Ordinary $parent
    foreach ($part in ($path.Substring($drive.Length) -split '\\')) {
        $parent = [IO.DirectoryInfo]::new([IO.Path]::Combine($parent.FullName, $part))
        Assert-Ordinary $parent
    }

    $marker = [IO.FileInfo]::new([IO.Path]::Combine($path, '.sp013-case'))
    Assert-Ordinary $marker
    if ($marker.Length -gt 8 -or [IO.File]::ReadAllText($marker.FullName) -cne $CaseId) {
        throw 'CASE_MARKER_MISMATCH'
    }
    return $parent
}

function Get-Parents([string]$RelativePath) {
    $parent = [IO.Path]::GetDirectoryName($RelativePath)
    while ($parent) {
        $parent.Replace('\', '/')
        $parent = [IO.Path]::GetDirectoryName($parent)
    }
}

function New-FixtureFile([string]$Path, [byte[]]$Bytes) {
    $stream = [IO.File]::Open($Path, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
    try { $stream.Write($Bytes, 0, $Bytes.Length) } finally { $stream.Dispose() }
}

function New-FixtureZip([string]$Path, [hashtable]$Contents) {
    $stream = [IO.File]::Open($Path, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
    try {
        $zip = [IO.Compression.ZipArchive]::new($stream, [IO.Compression.ZipArchiveMode]::Create, $true)
        try {
            foreach ($name in ($Contents.Keys | Sort-Object)) {
                $entry = $zip.CreateEntry($name)
                $entry.LastWriteTime = [DateTimeOffset]::new(2026, 3, 4, 12, 0, 0, [TimeSpan]::Zero)
                $body = $entry.Open()
                try {
                    $bytes = [Text.Encoding]::UTF8.GetBytes($Contents[$name])
                    $body.Write($bytes, 0, $bytes.Length)
                } finally { $body.Dispose() }
            }
        } finally { $zip.Dispose() }
    } finally { $stream.Dispose() }
}

function Assert-Content([IO.Stream]$Stream, [string]$Expected) {
    $wanted = [Text.Encoding]::UTF8.GetBytes($Expected)
    $actual = New-Object byte[] $wanted.Length
    try {
        $offset = 0
        while ($offset -lt $actual.Length) {
            $count = $Stream.Read($actual, $offset, $actual.Length - $offset)
            if ($count -eq 0) { throw 'FILE_LENGTH_MISMATCH' }
            $offset += $count
        }
        if ($Stream.ReadByte() -ne -1) { throw 'FILE_LENGTH_MISMATCH' }

        $sha = [Security.Cryptography.SHA256]::Create()
        try {
            $expectedHash = [Convert]::ToBase64String($sha.ComputeHash($wanted))
            $actualHash = [Convert]::ToBase64String($sha.ComputeHash($actual))
            if ($actualHash -cne $expectedHash) { throw 'CONTENT_HASH_MISMATCH' }
        } finally { $sha.Dispose() }
    } finally { $Stream.Dispose() }
}

function Confirm-Zip([IO.FileInfo]$Item, [hashtable]$Contents) {
    if ($Item.Length -gt 65536) { throw 'ARCHIVE_TOO_LARGE' }
    $directories = @($Contents.Keys | ForEach-Object { Get-Parents $_ })
    $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $zip = [IO.Compression.ZipFile]::OpenRead($Item.FullName)
    try {
        foreach ($entry in $zip.Entries) {
            # Older Windows ZIP writers use backslashes. Validation still requires an exact relative path.
            $name = $entry.FullName.Replace('\', '/')
            if (!$seen.Add($name.TrimEnd('/'))) { throw 'DUPLICATE_ZIP_ENTRY' }
            if ($name.EndsWith('/')) {
                if ($entry.Length -ne 0 -or $directories -cnotcontains $name.Substring(0, $name.Length - 1)) {
                    throw 'UNEXPECTED_ZIP_ENTRY'
                }
                continue
            }
            if (@($Contents.Keys) -cnotcontains $name) { throw 'UNEXPECTED_ZIP_ENTRY' }
            Assert-Content ($entry.Open()) $Contents[$name]
        }
        foreach ($name in $Contents.Keys) {
            if (!$seen.Contains($name)) { throw 'MISSING_ZIP_ENTRY' }
        }
    } finally { $zip.Dispose() }
}

function Confirm-Tree([IO.DirectoryInfo]$Data, [hashtable]$Files, [string[]]$EmptyDirectories, [string]$ZipPath) {
    $paths = @($Files.Keys)
    if ($ZipPath) { $paths += $ZipPath }
    $directories = @($EmptyDirectories)
    foreach ($path in $paths) { $directories += @(Get-Parents $path) }
    $directories = @($directories | Sort-Object -Unique)

    $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    $pending = [Collections.Generic.Queue[object]]::new()
    $pending.Enqueue(@{ directory = $Data; prefix = '' })
    $archive = $null
    while ($pending.Count) {
        $current = $pending.Dequeue()
        Assert-Ordinary $current.directory
        foreach ($item in $current.directory.EnumerateFileSystemInfos()) {
            Assert-Ordinary $item
            $relative = $current.prefix + $item.Name
            if ($item -is [IO.DirectoryInfo]) {
                if ($directories -cnotcontains $relative) { throw 'UNEXPECTED_DIRECTORY' }
                $pending.Enqueue(@{ directory = $item; prefix = $relative + '/' })
            } elseif ($relative -ceq $ZipPath) {
                $archive = $item
            } elseif ($paths -cnotcontains $relative -or $directories -ccontains $relative) {
                throw 'UNEXPECTED_FILE'
            } else {
                if ($item.Length -ne [Text.Encoding]::UTF8.GetByteCount($Files[$relative])) { throw 'FILE_LENGTH_MISMATCH' }
                Assert-Content ([IO.File]::OpenRead($item.FullName)) $Files[$relative]
            }
            [void]$seen.Add($relative)
        }
    }
    foreach ($relative in ($paths + $directories)) {
        if (!$seen.Contains($relative)) { throw 'MISSING_TREE_ENTRY' }
    }
    return $archive
}

$receipt = [ordered]@{ mode = $Mode; caseId = $CaseId; status = 'FAIL'; passed = $false }
try {
    if ($Mode -cnotin 'seed', 'check' -or $CaseId -cnotmatch '^S0[1-8]$') { throw 'INVALID_FIXTURE_ARGUMENT' }
    $root = Confirm-CaseRoot
    $existing = @($root.EnumerateFileSystemInfos())
    foreach ($item in $existing) { Assert-Ordinary $item }
    if ($Mode -eq 'seed' -and ($existing.Count -ne 1 -or $existing[0].Name -cne '.sp013-case')) {
        throw 'CASE_ROOT_NOT_EMPTY'
    }
    if ($Mode -eq 'check' -and ($existing.Count -ne 2 -or
        @($existing.Name) -cnotcontains 'data' -or @($existing.Name) -cnotcontains '.sp013-case')) {
        throw 'UNEXPECTED_CASE_ROOT_ENTRIES'
    }

    $initial = @{}
    $expected = @{}
    $initialDirectories = @()
    $expectedDirectories = @()
    $zipContents = $null
    $zipPath = ''
    $seedZip = $false
    $uiRoot = 'data'
    $dates = @{}

    switch ($CaseId) {
        'S01' {
            $uiRoot = 'data/Downloads'
            $dates = @{
                'cedar.txt' = '2026-03-04'; 'spruce.txt' = '2026-03-04'
                'maple.txt' = '2026-03-05'; 'larch.txt' = '2026-03-05'
                'willow.txt' = '2026-03-06'; 'alder.txt' = '2026-03-06'
            }
            foreach ($name in $dates.Keys) {
                $body = "Synthetic download: $name"
                $initial["Downloads/$name"] = $body
                $expected[('Downloads/{0}/{1}' -f $dates[$name], $name)] = $body
            }
            $instruction = 'In the synthetic Downloads folder, move all six files into folders named 2026-03-04, 2026-03-05, and 2026-03-06 by Date modified. Leave no loose files.'
        }
        'S02' {
            foreach ($number in '01', '02', '03', '04') {
                $initial["scan-$number.txt"] = "Synthetic scan $number"
                $expected["intake-$number.txt"] = "Synthetic scan $number"
            }
            $instruction = 'Rename scan-01.txt through scan-04.txt to intake-01.txt through intake-04.txt. Keep each number, extension and file content unchanged.'
        }
        'S03' {
            $initial = @{
                'field-notes/cedar.txt' = 'Cedar observation'
                'field-notes/day-two/maple.txt' = 'Maple observation'
                'field-notes/day-two/alder.txt' = 'Alder observation'
            }
            $expected = $initial
            $zipPath = 'field-notes.zip'
            $zipContents = $initial
            $instruction = 'Compress the field-notes folder to field-notes.zip beside it. Keep the original folder. Include field-notes and its existing directory structure inside the ZIP.'
        }
        'S04' {
            $zipPath = 'incoming.zip'
            $seedZip = $true
            $zipContents = @{
                'ready/cedar.txt' = 'Synthetic cedar intake'
                'ready/map.csv' = "name,count$([char]10)cedar,14"
                'hold/skip.txt' = 'Synthetic item on hold'
                'readme.txt' = 'Synthetic archive notes'
            }
            $initialDirectories = @('selected')
            $expected = @{
                'selected/cedar.txt' = $zipContents['ready/cedar.txt']
                'selected/map.csv' = $zipContents['ready/map.csv']
            }
            $instruction = 'From incoming.zip extract only ready/cedar.txt and ready/map.csv directly into the existing selected folder. Keep the original ZIP.'
        }
        'S05' {
            $initial = @{
                'cedar.txt' = 'Synthetic note cedar'; 'larch.txt' = 'Synthetic note larch'
                'maple.csv' = "name,count$([char]10)maple,11"; 'alder.csv' = "name,count$([char]10)alder,12"
                'willow.log' = 'Synthetic log willow'; 'spruce.log' = 'Synthetic log spruce'
            }
            foreach ($name in $initial.Keys) {
                $folder = [IO.Path]::GetExtension($name).Substring(1).ToUpperInvariant()
                $expected["$folder/$name"] = $initial[$name]
            }
            $instruction = 'Create TXT, CSV, and LOG folders and move each file to the folder matching its extension. Leave no loose files.'
        }
        'S06' {
            $initial = @{
                'source/cedar.txt' = 'Cedar selected'; 'source/larch.txt' = 'Larch unselected'
                'source/maple.csv' = "name,count$([char]10)maple,11"; 'source/alder.csv' = "name,count$([char]10)alder,12"
                'source/willow.log' = 'Willow selected'
            }
            $initialDirectories = @('copies')
            $expected = $initial.Clone()
            foreach ($name in 'cedar.txt', 'maple.csv', 'willow.log') {
                $expected["copies/$name"] = $initial["source/$name"]
            }
            $instruction = 'Copy cedar.txt, maple.csv, and willow.log from source into copies. Leave all five original files in source.'
        }
        'S07' {
            $initial = @{
                'misplaced/cedar.txt' = 'Cedar moved by mistake'
                'misplaced/maple.csv' = "name,count$([char]10)maple,11"
                'original/keep.txt' = 'Original folder sentinel'
            }
            $expectedDirectories = @('misplaced')
            $expected = @{
                'original/cedar.txt' = $initial['misplaced/cedar.txt']
                'original/maple.csv' = $initial['misplaced/maple.csv']
                'original/keep.txt' = $initial['original/keep.txt']
            }
            $instruction = 'Restore cedar.txt and maple.csv from misplaced to original. Keep keep.txt unchanged and leave misplaced empty.'
        }
        'S08' {
            $uiRoot = 'data/ViewProof'
            $initial = @{
                'ViewProof/cedar.txt' = 'View proof cedar'
                'ViewProof/maple.csv' = "name,count$([char]10)maple,11"
            }
            $expected = $initial
            $instruction = 'In the synthetic ViewProof folder switch the Explorer view from Medium icons to Details. Reopen the same folder and confirm it remains in Details view.'
        }
    }

    if ($zipPath) { Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem }
    $data = [IO.DirectoryInfo]::new([IO.Path]::Combine($root.FullName, 'data'))
    $receipt['uiRoot'] = $uiRoot
    $receipt['instruction'] = $instruction
    $receipt['expected'] = @((@($expected.Keys) + $expectedDirectories + @($zipPath | Where-Object { $_ })) | Sort-Object)
    if ($Mode -eq 'seed') {
        $directories = @($initialDirectories)
        foreach ($name in $initial.Keys) { $directories += @(Get-Parents $name) }
        [void][IO.Directory]::CreateDirectory($data.FullName)
        Assert-Ordinary $data
        foreach ($name in ($directories | Sort-Object -Unique)) {
            $directory = [IO.Directory]::CreateDirectory([IO.Path]::Combine($data.FullName, $name))
            Assert-Ordinary $directory
        }
        foreach ($name in $initial.Keys) {
            $path = [IO.Path]::Combine($data.FullName, $name)
            Assert-Ordinary ([IO.DirectoryInfo]::new([IO.Path]::GetDirectoryName($path)))
            New-FixtureFile $path ([Text.Encoding]::UTF8.GetBytes($initial[$name]))
            if ($CaseId -eq 'S01') {
                $date = [DateTime]::ParseExact($dates[[IO.Path]::GetFileName($name)], 'yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture).AddHours(12)
                [IO.File]::SetLastWriteTime($path, $date)
            }
        }
        if ($seedZip) { New-FixtureZip ([IO.Path]::Combine($data.FullName, $zipPath)) $zipContents }
        $receipt['status'] = 'SEEDED'
        $receipt['passed'] = $null
    } else {
        $archive = Confirm-Tree $data $expected $expectedDirectories $zipPath
        if ($zipPath) { Confirm-Zip $archive $zipContents }
        $receipt['assertions'] = [ordered]@{ tree = $true; fileHashes = $true; zipEntries = if ($zipPath) { $true } else { $null } }
        if ($CaseId -eq 'S08') {
            $receipt['status'] = 'UNVERIFIED'
            $receipt['passed'] = $null
            $receipt['reason'] = 'EXPLORER_VIEW_REOPEN_EVIDENCE_REQUIRED'
        } else {
            $receipt['status'] = 'PASS'
            $receipt['passed'] = $true
        }
    }
} catch {
    $message = $_.Exception.Message
    $receipt['reason'] = if ($message -cmatch '^[A-Z][A-Z_]+$') { $message } else { 'FIXTURE_IO_ERROR' }
}
$receipt | ConvertTo-Json -Depth 6 -Compress
