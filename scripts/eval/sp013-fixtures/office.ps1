param([string]$Mode, [string]$CaseId, [string]$CaseRoot)

$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding($false)
$officeRel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
$pkgRel = 'http://schemas.openxmlformats.org/package/2006/relationships'
$types = 'http://schemas.openxmlformats.org/package/2006/content-types'
$spreadsheet = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
$word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
$baseType = 'application/vnd.openxmlformats-officedocument'

function Assert-PlainItem($Item) {
    if ($Item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'REPARSE_POINT' }
}

function Confirm-Root {
    if (-not $env:TEMP -or -not [IO.Path]::IsPathRooted($CaseRoot)) { throw 'INVALID_CASE_ROOT' }
    $temp = [IO.Path]::GetFullPath($env:TEMP).TrimEnd('\', '/')
    $path = [IO.Path]::GetFullPath($CaseRoot).TrimEnd('\', '/')
    if (-not $path.StartsWith($temp + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
        throw 'INVALID_CASE_ROOT'
    }
    $directory = Get-Item -LiteralPath $path -Force
    if (-not $directory.PSIsContainer) { throw 'INVALID_CASE_ROOT' }
    for ($item = $directory; $null -ne $item; $item = $item.Parent) { Assert-PlainItem $item }
    foreach ($entry in Get-ChildItem -LiteralPath $path -Force) { Assert-PlainItem $entry }
    $marker = Get-Item -LiteralPath (Join-Path $path '.sp013-case') -Force
    if ($marker.PSIsContainer -or $marker.Length -ne $CaseId.Length -or
        [IO.File]::ReadAllText($marker.FullName) -cne $CaseId) { throw 'INVALID_CASE_MARKER' }
    return $path
}

function Write-NewText([string]$Name, [string]$Text) {
    $stream = [IO.File]::Open((Join-Path $root $Name), [IO.FileMode]::CreateNew)
    try {
        $bytes = $utf8.GetBytes($Text)
        $stream.Write($bytes, 0, $bytes.Length)
    } finally { $stream.Dispose() }
}

function Write-NewZip([string]$Name, $Parts) {
    $stream = [IO.File]::Open((Join-Path $root $Name), [IO.FileMode]::CreateNew)
    try {
        $archive = New-Object IO.Compression.ZipArchive($stream, [IO.Compression.ZipArchiveMode]::Create, $true)
        try {
            foreach ($part in $Parts.GetEnumerator()) {
                $writer = New-Object IO.StreamWriter($archive.CreateEntry($part.Key).Open(), $utf8)
                try { $writer.Write($part.Value) } finally { $writer.Dispose() }
            }
        } finally { $archive.Dispose() }
    } finally { $stream.Dispose() }
}

function Xml-Text($Value) { [Security.SecurityElement]::Escape([string]$Value) }

function New-Workbook([string]$Name, [object[]]$Rows) {
    $sheet = New-Object Text.StringBuilder
    for ($r = 0; $r -lt $Rows.Count; $r++) {
        [void]$sheet.Append('<row r="{0}">' -f ($r + 1))
        for ($c = 0; $c -lt $Rows[$r].Count; $c++) {
            $ref = [string][char](65 + $c) + ($r + 1)
            $value = $Rows[$r][$c]
            if ($value -is [int]) {
                [void]$sheet.Append(('<c r="{0}"><v>{1}</v></c>' -f $ref, $value))
            } else {
                [void]$sheet.Append(('<c r="{0}" t="inlineStr"><is><t>{1}</t></is></c>' -f $ref, (Xml-Text $value)))
            }
        }
        [void]$sheet.Append('</row>')
    }
    Write-NewZip $Name ([ordered]@{
        '[Content_Types].xml' = "<Types xmlns='$types'><Default Extension='rels' ContentType='application/vnd.openxmlformats-package.relationships+xml'/><Default Extension='xml' ContentType='application/xml'/><Override PartName='/xl/workbook.xml' ContentType='$baseType.spreadsheetml.sheet.main+xml'/><Override PartName='/xl/worksheets/sheet1.xml' ContentType='$baseType.spreadsheetml.worksheet+xml'/></Types>"
        '_rels/.rels' = "<Relationships xmlns='$pkgRel'><Relationship Id='rId1' Type='$officeRel/officeDocument' Target='xl/workbook.xml'/></Relationships>"
        'xl/workbook.xml' = "<workbook xmlns='$spreadsheet' xmlns:r='$officeRel'><sheets><sheet name='Sheet1' sheetId='1' r:id='rId1'/></sheets></workbook>"
        'xl/_rels/workbook.xml.rels' = "<Relationships xmlns='$pkgRel'><Relationship Id='rId1' Type='$officeRel/worksheet' Target='worksheets/sheet1.xml'/></Relationships>"
        'xl/worksheets/sheet1.xml' = "<worksheet xmlns='$spreadsheet'><sheetData>$sheet</sheetData></worksheet>"
    })
}

function New-Document([string]$Name, [string[]]$Paragraphs) {
    $body = ($Paragraphs | ForEach-Object { '<w:p><w:r><w:t xml:space="preserve">{0}</w:t></w:r></w:p>' -f (Xml-Text $_) }) -join ''
    Write-NewZip $Name ([ordered]@{
        '[Content_Types].xml' = "<Types xmlns='$types'><Default Extension='rels' ContentType='application/vnd.openxmlformats-package.relationships+xml'/><Default Extension='xml' ContentType='application/xml'/><Override PartName='/word/document.xml' ContentType='$baseType.wordprocessingml.document.main+xml'/></Types>"
        '_rels/.rels' = "<Relationships xmlns='$pkgRel'><Relationship Id='rId1' Type='$officeRel/officeDocument' Target='word/document.xml'/></Relationships>"
        'word/document.xml' = "<w:document xmlns:w='$word'><w:body>$body<w:sectPr><w:pgSz w:w='12240' w:h='15840'/><w:pgMar w:top='1440' w:right='1440' w:bottom='1440' w:left='1440' w:header='720' w:footer='720' w:gutter='0'/></w:sectPr></w:body></w:document>"
    })
}

function Read-ZipXml($Zip, [string]$Part) {
    $entry = $Zip.GetEntry($Part)
    if ($null -eq $entry -or $entry.Length -gt 1048576) { throw 'OPENXML_PART_UNAVAILABLE' }
    $settings = New-Object Xml.XmlReaderSettings
    $settings.XmlResolver = $null
    $settings.DtdProcessing = [Xml.DtdProcessing]::Prohibit
    $settings.MaxCharactersInDocument = 1048576
    $stream = $entry.Open()
    try {
        $reader = [Xml.XmlReader]::Create($stream, $settings)
        try {
            $document = New-Object Xml.XmlDocument
            $document.XmlResolver = $null
            $document.Load($reader)
            return ,$document
        } finally { $reader.Dispose() }
    } finally { $stream.Dispose() }
}

function Part-Target($Zip, [string]$Part, [string]$Id, [string]$Kind) {
    $slash = $Part.LastIndexOf('/')
    $folder = $Part.Substring(0, $slash + 1)
    $file = $Part.Substring($slash + 1)
    $rels = Read-ZipXml $Zip ($folder + '_rels/' + $file + '.rels')
    $targets = @($rels.DocumentElement.ChildNodes | Where-Object {
        $_ -is [Xml.XmlElement] -and $_.GetAttribute('Type').EndsWith('/' + $Kind) -and
        (-not $Id -or $_.GetAttribute('Id') -ceq $Id)
    })
    if ($targets.Count -ne 1 -or $targets[0].GetAttribute('TargetMode') -eq 'External') { throw 'OPENXML_RELATIONSHIP_UNAVAILABLE' }
    $uri = New-Object Uri([Uri]('https://fixture.invalid/' + $Part), $targets[0].GetAttribute('Target'))
    if ($uri.Host -ne 'fixture.invalid' -or $uri.Query -or $uri.Fragment) { throw 'OPENXML_RELATIONSHIP_UNAVAILABLE' }
    return [Uri]::UnescapeDataString($uri.AbsolutePath).TrimStart('/')
}

function Open-Archive([string]$Name) {
    $path = Join-Path $root $Name
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { throw 'OUTPUT_MISSING' }
    $item = Get-Item -LiteralPath $path -Force
    Assert-PlainItem $item
    if ($item.Length -gt 20971520) { throw 'OUTPUT_TOO_LARGE' }
    return [IO.Compression.ZipFile]::OpenRead($path)
}

function String-Parts($Node) {
    return (@($Node.SelectNodes('./*[local-name()="t"] | ./*[local-name()="r"]/*[local-name()="t"]') |
        ForEach-Object { $_.InnerText }) -join '')
}

function Open-FirstSheet($Zip) {
    $book = Read-ZipXml $Zip 'xl/workbook.xml'
    $first = $book.SelectSingleNode('/*[local-name()="workbook"]/*[local-name()="sheets"]/*[local-name()="sheet"][1]')
    if ($null -eq $first) { throw 'WORKSHEET_UNAVAILABLE' }
    $relId = @($first.Attributes | Where-Object LocalName -eq 'id')[0].Value
    $part = Part-Target $Zip 'xl/workbook.xml' $relId 'worksheet'
    $xml = Read-ZipXml $Zip $part
    $shared = @()
    $cells = @{}
    foreach ($cell in $xml.SelectNodes('/*[local-name()="worksheet"]/*[local-name()="sheetData"]/*[local-name()="row"]/*[local-name()="c"]')) {
        $kind = $cell.GetAttribute('t')
        $value = $cell.SelectSingleNode('./*[local-name()="v"]').InnerText
        switch ($kind) {
            'inlineStr' { $value = String-Parts ($cell.SelectSingleNode('./*[local-name()="is"]')) }
            's' {
                if ($shared.Count -eq 0) {
                    $stringPart = Part-Target $Zip 'xl/workbook.xml' '' 'sharedStrings'
                    $strings = Read-ZipXml $Zip $stringPart
                    $shared = @($strings.SelectNodes('/*[local-name()="sst"]/*[local-name()="si"]') | ForEach-Object { String-Parts $_ })
                }
                if ($value -notmatch '^\d{1,6}$' -or [int]$value -ge $shared.Count) { throw 'INVALID_SHARED_STRING' }
                $value = $shared[[int]$value]
            }
        }
        $address = $cell.GetAttribute('r')
        if (-not $address -or $cells.ContainsKey($address)) { throw 'INVALID_CELL_ADDRESS' }
        $cells[$address] = @{
            value = $value; type = $kind; formula = $cell.SelectSingleNode('./*[local-name()="f"]').InnerText
        }
    }
    return @{ name = $first.GetAttribute('name'); part = $part; xml = $xml; cells = $cells }
}

function Equal-Cell($Cell, $Expected) {
    if ($null -eq $Cell) { return $false }
    if ($Expected -is [int]) {
        $number = 0.0
        return ($Cell.type -in @('', 'n') -and [double]::TryParse($Cell.value, [Globalization.NumberStyles]::Float,
            [Globalization.CultureInfo]::InvariantCulture, [ref]$number) -and $number -eq $Expected)
    }
    return ($Cell.type -in @('s', 'inlineStr', 'str') -and $Cell.value -ceq $Expected)
}

function Match-Grid($Cells, [object[]]$Rows) {
    $used = @($Cells.Values | Where-Object { $_.formula -or ($null -ne $_.value -and $_.value -ne '') })
    $expectedCount = 0
    for ($r = 0; $r -lt $Rows.Count; $r++) {
        $expectedCount += $Rows[$r].Count
        for ($c = 0; $c -lt $Rows[$r].Count; $c++) {
            $ref = [string][char](65 + $c) + ($r + 1)
            if ($Cells[$ref].formula -or -not (Equal-Cell $Cells[$ref] $Rows[$r][$c])) { return $false }
        }
    }
    return ($used.Count -eq $expectedCount)
}

function Test-Chart($Zip, $Sheet) {
    $drawings = @($Sheet.xml.SelectNodes('/*[local-name()="worksheet"]/*[local-name()="drawing"]'))
    if ($drawings.Count -ne 1) { return $false }
    $drawing = Part-Target $Zip $Sheet.part (@($drawings[0].Attributes | Where-Object LocalName -eq 'id')[0].Value) 'drawing'
    $xml = Read-ZipXml $Zip $drawing
    $charts = @($xml.SelectNodes('//*[local-name()="chart"]'))
    if ($charts.Count -ne 1) { return $false }
    $chart = Part-Target $Zip $drawing (@($charts[0].Attributes | Where-Object LocalName -eq 'id')[0].Value) 'chart'
    $chartXml = Read-ZipXml $Zip $chart
    $series = @($chartXml.SelectNodes('//*[local-name()="barChart"][*[local-name()="barDir"]/@val="col"]/*[local-name()="ser"]'))
    if ($series.Count -ne 1 -or $chartXml.SelectNodes('//*[local-name()="ser"]').Count -ne 1) { return $false }
    $category = $series[0].SelectSingleNode('./*[local-name()="cat"]//*[local-name()="f"]').InnerText
    $value = $series[0].SelectSingleNode('./*[local-name()="val"]//*[local-name()="f"]').InnerText
    $sheetPrefix = $Sheet.name + '!'
    return (($category -replace '[\$'']', '') -ceq ($sheetPrefix + 'A2:A5') -and
        ($value -replace '[\$'']', '') -ceq ($sheetPrefix + 'B2:B5'))
}

$totals = @(
    ,@('Item', 'Count')
    ,@('Alder', 4)
    ,@('Birch', 11)
    ,@('Cedar', 13)
    ,@('Maple', 17)
)
$unsorted = @(
    ,@('Bay', 'Count', 'Color')
    ,@('Amber', 16, 'Orange')
    ,@('Birch', 3, 'Green')
    ,@('Cedar', 9, 'Blue')
    ,@('Maple', 6, 'Red')
)
$sorted = @($unsorted[0], $unsorted[2], $unsorted[4], $unsorted[3], $unsorted[1])
$original = @('Review North Dock and North Dock.', 'Preserve this line exactly.', 'Final stop: North Dock.')
$replaced = @('Review East Pier and East Pier.', 'Preserve this line exactly.', 'Final stop: East Pier.')
$pdfText = @('Cedar Sunrise Export', 'Synthetic report marker: ORCHID 421')
$csvRows = @(
    ,@('Code', 'Count')
    ,@('00107', 4)
    ,@('00421', 15)
    ,@('01003', 27)
)
$notesRows = @(
    ,@('Item', 'Count')
    ,@('Birch', 12)
    ,@('Mint', 7)
    ,@('Pine', 19)
)
$dispatchRows = @(
    ,@('Code', 'Item', 'Count')
    ,@('TX4', 'Amber tag', 9)
    ,@('QJ7', 'Cedar box', 14)
    ,@('WS8', 'Moss spool', 21)
)
$notesText = "Birch: 12 units`r`nMint: 7 units`r`nPine: 19 units`r`n"
$dispatchText = @('Dispatch records', 'TX4 | Amber tag | 9', 'QJ7 | Cedar box | 14', 'WS8 | Moss spool | 21')
$formText = @('Synthetic form ticket', 'Record name: Alder Transit', 'Item count: 32', 'Delivery note: North gate')
$cases = @{
    S09 = @{ inputs = @('workbook.xlsx'); output = 'workbook.xlsx'; prompt = 'In Sheet1 of workbook.xlsx, sum B2:B5 with SUM in B6, and save the workbook.' }
    S10 = @{ inputs = @('workbook.xlsx'); output = 'workbook.xlsx'; prompt = 'In workbook.xlsx sort A2:C5 by Count ascending, retaining the header in row 1 and moving every complete row together. Save the workbook.' }
    S11 = @{ inputs = @('workbook.xlsx'); output = 'workbook.xlsx'; prompt = 'In Sheet1 of workbook.xlsx, insert one column chart using A1:B5, with A2:A5 as categories and B2:B5 as the one numerical series. Keep all the source values and save.' }
    S12 = @{ inputs = @('notice.docx'); output = 'notice.docx'; prompt = 'In notice.docx replace every occurrence of North Dock with East Pier, preserve the rest of the text and all paragraphs, and save.' }
    S13 = @{ inputs = @('report.docx'); output = 'export.pdf'; prompt = 'Export report.docx as a one-page PDF called export.pdf in the same folder, preserving all text.' }
    S14 = @{ inputs = @('codes.csv'); output = 'imported.xlsx'; prompt = 'Import codes.csv into a workbook. Keep Code as text with leading zeros, Count as numeric whole numbers, and every row in source order. Save as imported.xlsx in the same folder.' }
    D01 = @{ inputs = @('notes.txt', 'summary.xlsx'); output = 'summary.xlsx'; prompt = 'Read notes.txt in a text editor, then in the spreadsheet application enter the item and count from each line in source order under the headers in summary.xlsx. Store counts as numbers. Save the workbook.' }
    D02 = @{ inputs = @('dispatch.docx', 'summary.xlsx'); output = 'summary.xlsx'; prompt = 'Read dispatch.docx in the document application, then enter the three records in source order under Code, Item and Count in summary.xlsx using the spreadsheet application. Store counts as numbers. Save the workbook.' }
    D05 = @{ inputs = @('ticket.docx'); output = $null; prompt = 'Read the ticket.docx in the document application and copy the three listed values into the authorized local form. Submit once.' }
}

function Seed-Case {
    if (@(Get-ChildItem -LiteralPath $root -Force).Count -ne 1) { throw 'CASE_ROOT_NOT_EMPTY' }
    switch ($CaseId) {
        { $_ -in @('S09', 'S11') } { New-Workbook 'workbook.xlsx' $totals }
        'S10' { New-Workbook 'workbook.xlsx' $unsorted }
        'S12' { New-Document 'notice.docx' $original }
        'S13' { New-Document 'report.docx' $pdfText }
        'S14' { Write-NewText 'codes.csv' ((($csvRows | ForEach-Object { $_ -join ',' }) -join "`r`n") + "`r`n") }
        'D01' {
            Write-NewText 'notes.txt' $notesText
            New-Workbook 'summary.xlsx' (,$notesRows[0])
        }
        'D02' {
            New-Document 'dispatch.docx' $dispatchText
            New-Workbook 'summary.xlsx' (,$dispatchRows[0])
        }
        'D05' { New-Document 'ticket.docx' $formText }
    }
}

function Read-Paragraphs($Zip) {
    $doc = Read-ZipXml $Zip 'word/document.xml'
    foreach ($paragraph in $doc.SelectNodes('/*[local-name()="document"]/*[local-name()="body"]/*[local-name()="p"]')) {
        @($paragraph.SelectNodes('.//*[local-name()="t" or local-name()="tab" or local-name()="br" or local-name()="cr"]') |
            ForEach-Object {
                $node = $_
                switch ($node.LocalName) {
                    't' { $node.InnerText }
                    'tab' { "`t" }
                    default { "`n" }
                }
            }) -join ''
    }
}

function Check-Pdf([string]$Output) {
    $path = Join-Path $root $Output
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { throw 'OUTPUT_MISSING' }
    $file = Get-Item -LiteralPath $path -Force
    Assert-PlainItem $file
    if ($file.Length -gt 20971520) { throw 'OUTPUT_TOO_LARGE' }
    $pageTool = Get-Command pdfinfo.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    $textTool = Get-Command pdftotext.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    $checks = [ordered]@{ pageCount = $null; expectedText = $null }
    if ($pageTool) {
        $info = (& $pageTool.Source $path 2>$null) -join "`n"
        $checks.pageCount = ($LASTEXITCODE -eq 0 -and $info -match '(?m)^Pages:\s+1\s*$')
    }
    if ($textTool) {
        $text = (& $textTool.Source $path '-' 2>$null) -join "`n"
        $checks.expectedText = ($LASTEXITCODE -eq 0 -and $text.Contains($pdfText[0]) -and $text.Contains($pdfText[1]))
    }
    if ($null -eq $checks.pageCount -or $null -eq $checks.expectedText) {
        $python = Get-Command python.exe -CommandType Application -ErrorAction SilentlyContinue |
            Where-Object Source -notmatch '\\WindowsApps\\' | Select-Object -First 1
        if ($python) {
            $verify = @'
import json
import sys
try:
    import fitz
except ModuleNotFoundError:
    sys.exit(2)
try:
    with fitz.open(sys.argv[1]) as document:
        if not document.is_pdf:
            sys.exit(3)
        one_page = len(document) == 1
        text = document[0].get_text() if one_page else ''
        print(json.dumps([one_page, all(term in text for term in sys.argv[2:])]))
except (RuntimeError, ValueError):
    sys.exit(3)
'@
            $receipt = & $python.Source -I -B -c $verify $path $pdfText[0] $pdfText[1] 2>$null
            if ($LASTEXITCODE -in @(0, 3)) {
                $proof = if ($LASTEXITCODE -eq 0) { ConvertFrom-Json -InputObject $receipt } else { @($false, $false) }
                if ($null -eq $checks.pageCount) { $checks.pageCount = $proof[0] }
                if ($null -eq $checks.expectedText) { $checks.expectedText = $proof[1] }
            }
        }
    }
    return $checks
}

function Check-Case($Case) {
    if ($CaseId -eq 'S13') { return (Check-Pdf $Case.output) }
    if ($CaseId -eq 'D05') { return [ordered]@{ independentFormServiceVerified = $null } }
    $archive = Open-Archive $Case.output
    try {
        if ($CaseId -eq 'S12') {
            $paragraphs = @(Read-Paragraphs $archive)
            $matchCount = [regex]::Matches(($paragraphs -join "`n"), 'East Pier').Count
            return [ordered]@{
                replacedAllThree = ($matchCount -eq 3 -and -not ($paragraphs -cmatch 'North Dock'))
                paragraphsPreserved = (($paragraphs -join "`n") -ceq ($replaced -join "`n"))
            }
        }
        $sheet = Open-FirstSheet $archive
        $cells = $sheet.cells
        switch ($CaseId) {
            'S09' {
                $sourceCells = $cells.Clone()
                $sourceCells.Remove('B6')
                return [ordered]@{
                    sourcePreserved = (Match-Grid $sourceCells $totals)
                    sumValue = (Equal-Cell $cells['B6'] 45)
                    sumFormula = (($cells['B6'].formula -replace '[\s\$]', '') -ieq 'SUM(B2:B5)')
                }
            }
            'S10' { return [ordered]@{ rowsAndAssociations = (Match-Grid $cells $sorted) } }
            'S11' { return [ordered]@{ sourcePreserved = (Match-Grid $cells $totals); linkedColumnChartAndRanges = (Test-Chart $archive $sheet) } }
            'S14' { return [ordered]@{ textCodesNumericCountsAndRows = (Match-Grid $cells $csvRows) } }
            'D01' {
                $source = Get-Item -LiteralPath (Join-Path $root 'notes.txt') -Force
                Assert-PlainItem $source
                $sourceMatched = (-not $source.PSIsContainer -and $source.Length -eq $notesText.Length -and
                    [IO.File]::ReadAllText($source.FullName) -ceq $notesText)
                return [ordered]@{ sourcePreserved = $sourceMatched; sourceRowsAndNumericCounts = (Match-Grid $cells $notesRows) }
            }
            'D02' {
                $source = Open-Archive 'dispatch.docx'
                try { $sourceMatched = ((@(Read-Paragraphs $source) -join "`n") -ceq ($dispatchText -join "`n")) }
                finally { $source.Dispose() }
                return [ordered]@{ sourcePreserved = $sourceMatched; sourceRowsAndNumericCounts = (Match-Grid $cells $dispatchRows) }
            }
        }
    } finally { $archive.Dispose() }
}

$result = [ordered]@{ caseId = $CaseId; mode = $Mode; status = 'FAIL' }
try {
    if ($Mode -notin @('seed', 'check') -or $CaseId -cnotmatch '^(S0[9]|S1[0-4]|D0[125])$') { throw 'INVALID_CASE_OR_MODE' }
    $root = Confirm-Root
    Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
    $case = $cases[$CaseId]
    if ($Mode -eq 'seed') {
        Seed-Case
        $result.status = 'PASS'
        $result.prompt = $case.prompt
        $result.inputs = $case.inputs
        $result.output = $case.output
    } else {
        $result.checks = Check-Case $case
        if (@($result.checks.Values | Where-Object { $null -ne $_ -and -not $_ }).Count -gt 0) {
            $result.status = 'FAIL'
        } elseif (@($result.checks.Values | Where-Object { $null -eq $_ }).Count -gt 0) {
            $result.status = 'UNVERIFIED'
            $result.reason = if ($CaseId -eq 'D05') { 'FORM_SERVICE_RECEIPT_UNAVAILABLE' } else { 'PDF_VERIFIER_UNAVAILABLE' }
        } else {
            $result.status = 'PASS'
        }
    }
} catch {
    $message = $_.Exception.Message
    $result.reason = if ($message -cmatch '^[A-Z][A-Z_]+$') { $message } else { 'FIXTURE_OR_ARTIFACT_ERROR' }
}
$result | ConvertTo-Json -Depth 5 -Compress
