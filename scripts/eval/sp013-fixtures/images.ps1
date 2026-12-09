param(
    [Parameter(Mandatory = $true)][string]$Mode,
    [Parameter(Mandatory = $true)][string]$CaseId,
    [Parameter(Mandatory = $true)][string]$CaseRoot
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$cases = @{
    S15 = @{ input = 'source.png'; output = 'resized.png'; width = 240; height = 160; transform = 'resize' }
    S16 = @{ input = 'source.bmp'; output = 'converted.png'; width = 480; height = 320; transform = 'convert' }
    S17 = @{ input = 'source.png'; output = 'cropped.png'; width = 300; height = 200; transform = 'crop' }
    S18 = @{ input = 'source.png'; output = 'rotated.png'; width = 320; height = 480; transform = 'rotate' }
    D03 = @{ input = 'source.png'; starter = 'starter.docx'; output = 'illustrated.docx'; width = 300; height = 200; transform = 'crop' }
    D04 = @{ input = 'source.png'; starter = 'starter.pptx'; output = 'illustrated.pptx'; width = 240; height = 160; transform = 'resize'; slide = 2 }
}
$markers = @(
    @{ x = 93;  y = 68;  rgb = @(216, 38, 48) }
    @{ x = 310; y = 76;  rgb = @(27, 158, 92) }
    @{ x = 107; y = 194; rgb = @(34, 125, 218) }
    @{ x = 301; y = 205; rgb = @(230, 173, 35) }
    @{ x = 221; y = 125; rgb = @(143, 62, 195) }
)
$paper = @(239, 244, 249)

function Assert-RegularPath([string]$Path) {
    $pathRoot = [IO.Path]::GetPathRoot($Path)
    $current = $pathRoot
    foreach ($part in ($Path.Substring($pathRoot.Length) -split '[\\/]')) {
        if ($part.Length -eq 0) { continue }
        $current = [IO.Path]::Combine($current, $part)
        $attributes = [IO.File]::GetAttributes($current)
        if (($attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'REPARSE_POINT_DENIED' }
    }
}

function Open-Artifact([string]$Name) {
    $path = [IO.Path]::Combine($root, $Name)
    if (-not [IO.File]::Exists($path)) { throw 'ARTIFACT_MISSING' }
    Assert-RegularPath $path
    $stream = [IO.File]::Open($path, 'Open', 'Read', 'Read')
    if ($stream.Length -lt 1 -or $stream.Length -gt 33554432) {
        $stream.Dispose()
        throw 'ARTIFACT_SIZE_INVALID'
    }
    return $stream
}

function New-SourceImage([string]$Name) {
    $bitmap = New-Object Drawing.Bitmap(480, 320, [Drawing.Imaging.PixelFormat]::Format24bppRgb)
    try {
        $canvas = [Drawing.Graphics]::FromImage($bitmap)
        try {
            $canvas.Clear([Drawing.Color]::FromArgb($paper[0], $paper[1], $paper[2]))
            foreach ($marker in $markers) {
                $color = [Drawing.Color]::FromArgb($marker.rgb[0], $marker.rgb[1], $marker.rgb[2])
                $brush = New-Object Drawing.SolidBrush($color)
                try { $canvas.FillRectangle($brush, $marker.x - 16, $marker.y - 13, 33, 27) }
                finally { $brush.Dispose() }
            }
            $canvas.FillRectangle([Drawing.Brushes]::Black, 424, 269, 29, 30)
        } finally { $canvas.Dispose() }
        $format = [Drawing.Imaging.ImageFormat]::Png
        if ($Name.EndsWith('.bmp')) { $format = [Drawing.Imaging.ImageFormat]::Bmp }
        $destination = [IO.File]::Open([IO.Path]::Combine($root, $Name), 'CreateNew', 'Write', 'None')
        try { $bitmap.Save($destination, $format) }
        finally { $destination.Dispose() }
    } finally { $bitmap.Dispose() }
}

function Assert-Pixel($Bitmap, [int]$X, [int]$Y, [int[]]$Rgb, [int]$Tolerance) {
    $pixel = $Bitmap.GetPixel($X, $Y)
    if ($pixel.A -lt 250 -or [Math]::Abs($pixel.R - $Rgb[0]) -gt $Tolerance -or
        [Math]::Abs($pixel.G - $Rgb[1]) -gt $Tolerance -or [Math]::Abs($pixel.B - $Rgb[2]) -gt $Tolerance) {
        throw 'IMAGE_MARKER_MISMATCH'
    }
}

function Confirm-Image([IO.Stream]$Stream, $Spec, [bool]$Embedded) {
    $image = [Drawing.Image]::FromStream($Stream, $false, $false)
    try {
        if ($image.Width -ne $Spec.width -or $image.Height -ne $Spec.height) { throw 'IMAGE_DIMENSIONS_MISMATCH' }
        $guid = $image.RawFormat.Guid
        $format = switch ($guid) {
            ([Drawing.Imaging.ImageFormat]::Png.Guid) { 'png'; break }
            ([Drawing.Imaging.ImageFormat]::Jpeg.Guid) { 'jpeg'; break }
            ([Drawing.Imaging.ImageFormat]::Bmp.Guid) { 'bmp'; break }
            default { 'other' }
        }
        if ($format -ne 'png' -and (-not $Embedded -or $format -notin @('jpeg', 'bmp'))) { throw 'IMAGE_FORMAT_MISMATCH' }
        $bitmap = [Drawing.Bitmap]$image
        $tolerance = if ($format -eq 'jpeg') { 24 } else { 8 }
        foreach ($marker in $markers) {
            $x = $marker.x
            $y = $marker.y
            switch ($Spec.transform) {
                'resize' { $x = [int][Math]::Floor($x / 2); $y = [int][Math]::Floor($y / 2) }
                'crop' { $x -= 60; $y -= 40 }
                'rotate' { $x = 319 - $marker.y; $y = $marker.x }
            }
            Assert-Pixel $bitmap $x $y $marker.rgb $tolerance
            if ($Spec.transform -ceq 'crop' -and -not $Embedded) {
                # Check the crop origin to a pixel, in addition to checking the centers.
                Assert-Pixel $bitmap ($x - 16) $y $marker.rgb $tolerance
                Assert-Pixel $bitmap ($x - 17) $y $paper $tolerance
                Assert-Pixel $bitmap $x ($y - 13) $marker.rgb $tolerance
                Assert-Pixel $bitmap $x ($y - 14) $paper $tolerance
            }
        }
        Assert-Pixel $bitmap 4 4 $paper $tolerance
        $checks = $markers.Count + 1
        switch ($Spec.transform) {
            'resize' { Assert-Pixel $bitmap 219 141 @(0, 0, 0) $tolerance; $checks++ }
            'convert' { Assert-Pixel $bitmap 438 283 @(0, 0, 0) $tolerance; $checks++ }
            'rotate' { Assert-Pixel $bitmap 36 438 @(0, 0, 0) $tolerance; $checks++ }
            'crop' { if (-not $Embedded) { $checks += $markers.Count * 4 } }
        }
        $receipt = @{ width = $image.Width; height = $image.Height; format = $format; pixelChecks = $checks }
        return $receipt
    } finally { $image.Dispose() }
}

$rels = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
$pkgRels = 'http://schemas.openxmlformats.org/package/2006/relationships'
$word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
$drawing = 'http://schemas.openxmlformats.org/drawingml/2006/main'
$presentation = 'http://schemas.openxmlformats.org/presentationml/2006/main'
$contentTypes = 'http://schemas.openxmlformats.org/package/2006/content-types'
$officeType = 'application/vnd.openxmlformats-officedocument.'
$wordTitle = 'SP013 illustrated note'
$slide1Title = 'SP013 illustration overview'
$slide2Title = 'SP013 insert image on this slide'

function New-Relations([hashtable[]]$Relationships) {
    $entries = foreach ($rel in $Relationships) {
        '<Relationship Id="{0}" Type="{1}/{2}" Target="{3}"/>' -f $rel.id, $rels, $rel.type, $rel.target
    }
    return '<Relationships xmlns="{0}">{1}</Relationships>' -f $pkgRels, ($entries -join '')
}

function New-Types([hashtable]$Overrides) {
    $entries = foreach ($entry in $Overrides.GetEnumerator()) {
        '<Override PartName="/{0}" ContentType="{1}"/>' -f $entry.Key, $entry.Value
    }
    return '<Types xmlns="{0}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>{1}</Types>' -f $contentTypes, ($entries -join '')
}

function Write-Package([string]$Name, [hashtable]$Parts) {
    $output = [IO.File]::Open([IO.Path]::Combine($root, $Name), 'CreateNew', 'ReadWrite', 'None')
    try {
        $archive = New-Object IO.Compression.ZipArchive($output, [IO.Compression.ZipArchiveMode]::Create, $true)
        try {
            foreach ($part in $Parts.GetEnumerator()) {
                $entry = $archive.CreateEntry($part.Key)
                $writer = New-Object IO.StreamWriter($entry.Open(), (New-Object Text.UTF8Encoding($false)))
                try { $writer.Write($part.Value) }
                finally { $writer.Dispose() }
            }
        } finally { $archive.Dispose() }
    } finally { $output.Dispose() }
}

function New-WordStarter {
    $document = @"
<w:document xmlns:w="$word"><w:body>
  <w:p><w:r><w:t>$wordTitle</w:t></w:r></w:p>
  <w:p><w:r><w:t>Insert the cropped illustration below this line.</w:t></w:r></w:p>
  <w:p/><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>
</w:body></w:document>
"@
    Write-Package 'starter.docx' @{
        '[Content_Types].xml' = New-Types @{ 'word/document.xml' = $officeType + 'wordprocessingml.document.main+xml' }
        '_rels/.rels' = New-Relations @(@{ id = 'rId1'; type = 'officeDocument'; target = 'word/document.xml' })
        'word/document.xml' = $document
    }
}

function New-Slide([string]$Title) {
    return @"
<p:sld xmlns:p="$presentation" xmlns:a="$drawing"><p:cSld><p:spTree>$group
  <p:sp><p:nvSpPr><p:cNvPr id="2" name="Heading"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
  <p:spPr><a:xfrm><a:off x="460000" y="430000"/><a:ext cx="9000000" cy="700000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
  <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US" sz="2600"/><a:t>$Title</a:t></a:r></a:p></p:txBody></p:sp>
</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>
"@
}

function New-SlidesStarter {
    $group = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>'
    $types = @{
        'ppt/presentation.xml' = $officeType + 'presentationml.presentation.main+xml'
        'ppt/slideMasters/slideMaster1.xml' = $officeType + 'presentationml.slideMaster+xml'
        'ppt/slideLayouts/slideLayout1.xml' = $officeType + 'presentationml.slideLayout+xml'
        'ppt/slides/slide1.xml' = $officeType + 'presentationml.slide+xml'
        'ppt/slides/slide2.xml' = $officeType + 'presentationml.slide+xml'
        'ppt/theme/theme1.xml' = $officeType + 'theme+xml'
    }
    $slideRel = New-Relations @(@{ id = 'rId1'; type = 'slideLayout'; target = '../slideLayouts/slideLayout1.xml' })
    $colorMap = '<p:clrMap accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" bg1="lt1" bg2="lt2" folHlink="folHlink" hlink="hlink" tx1="dk1" tx2="dk2"/>'
    $colors = [ordered]@{ dk1 = '223344'; lt1 = 'FFFFFF'; dk2 = '384757'; lt2 = 'ECF1F5'; accent1 = '26804C'; accent2 = '3964A0'; accent3 = 'CE3B48'; accent4 = 'F39A32'; accent5 = '8956AF'; accent6 = '288C98'; hlink = '13488C'; folHlink = '70409E' }
    $palette = foreach ($entry in $colors.GetEnumerator()) { '<a:{0}><a:srgbClr val="{1}"/></a:{0}>' -f $entry.Key, $entry.Value }
    $faces = '<a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/>'
    $fills = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>' * 3
    $lines = foreach ($width in @(9525, 19050, 28575)) { '<a:ln w="{0}"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln>' -f $width }
    $theme = @"
<a:theme xmlns:a="$drawing" name="SP013"><a:themeElements>
  <a:clrScheme name="Fixture">$($palette -join '')</a:clrScheme>
  <a:fontScheme name="Fixture"><a:majorFont>$faces</a:majorFont><a:minorFont>$faces</a:minorFont></a:fontScheme>
  <a:fmtScheme name="Fixture"><a:fillStyleLst>$fills</a:fillStyleLst><a:lnStyleLst>$($lines -join '')</a:lnStyleLst>
  <a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>
  <a:bgFillStyleLst>$fills</a:bgFillStyleLst></a:fmtScheme>
</a:themeElements></a:theme>
"@
    Write-Package 'starter.pptx' @{
        '[Content_Types].xml' = New-Types $types
        '_rels/.rels' = New-Relations @(@{ id = 'rId1'; type = 'officeDocument'; target = 'ppt/presentation.xml' })
        'ppt/presentation.xml' = @"
<p:presentation xmlns:p="$presentation" xmlns:r="$rels"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst><p:sldId id="256" r:id="rId2"/><p:sldId id="257" r:id="rId3"/></p:sldIdLst><p:sldSz cx="9144000" cy="5143500"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>
"@
        'ppt/_rels/presentation.xml.rels' = New-Relations @(
            @{ id = 'rId1'; type = 'slideMaster'; target = 'slideMasters/slideMaster1.xml' }
            @{ id = 'rId2'; type = 'slide'; target = 'slides/slide1.xml' }
            @{ id = 'rId3'; type = 'slide'; target = 'slides/slide2.xml' }
        )
        'ppt/slideMasters/slideMaster1.xml' = @"
<p:sldMaster xmlns:p="$presentation" xmlns:a="$drawing" xmlns:r="$rels"><p:cSld name="Fixture"><p:spTree>$group</p:spTree></p:cSld>$colorMap<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle/><p:bodyStyle/><p:otherStyle/></p:txStyles></p:sldMaster>
"@
        'ppt/slideMasters/_rels/slideMaster1.xml.rels' = New-Relations @(
            @{ id = 'rId1'; type = 'slideLayout'; target = '../slideLayouts/slideLayout1.xml' }
            @{ id = 'rId2'; type = 'theme'; target = '../theme/theme1.xml' }
        )
        'ppt/slideLayouts/slideLayout1.xml' = @"
<p:sldLayout xmlns:p="$presentation" xmlns:a="$drawing" type="blank" preserve="1"><p:cSld name="Blank"><p:spTree>$group</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>
"@
        'ppt/slideLayouts/_rels/slideLayout1.xml.rels' = New-Relations @(@{ id = 'rId1'; type = 'slideMaster'; target = '../slideMasters/slideMaster1.xml' })
        'ppt/theme/theme1.xml' = $theme
        'ppt/slides/slide1.xml' = New-Slide $slide1Title
        'ppt/slides/slide2.xml' = New-Slide $slide2Title
        'ppt/slides/_rels/slide1.xml.rels' = $slideRel
        'ppt/slides/_rels/slide2.xml.rels' = $slideRel
    }
}

function Get-PackageEntry($Archive, [string]$Part, [long]$Limit) {
    $entries = @($Archive.Entries | Where-Object FullName -CEQ $Part)
    if ($entries.Count -ne 1 -or $entries[0].Length -lt 1 -or $entries[0].Length -gt $Limit) { throw 'OFFICE_PART_INVALID' }
    return $entries[0]
}

function Get-PackageXml($Archive, [string]$Part) {
    $entry = Get-PackageEntry $Archive $Part 2097152
    $settings = New-Object Xml.XmlReaderSettings
    $settings.DtdProcessing = [Xml.DtdProcessing]::Prohibit
    $settings.XmlResolver = $null
    $settings.MaxCharactersInDocument = 2097152
    $stream = $entry.Open()
    try {
        $reader = [Xml.XmlReader]::Create($stream, $settings)
        try {
            $xml = New-Object Xml.XmlDocument
            $xml.XmlResolver = $null
            $xml.Load($reader)
            return ,$xml
        } finally { $reader.Dispose() }
    } finally { $stream.Dispose() }
}

function Resolve-PackageRelationship($Archive, [string]$Part, [string]$Id, [string]$Type, [string]$AllowedDirectory) {
    if ([string]::IsNullOrEmpty($Id)) { throw 'OFFICE_RELATIONSHIP_MISSING' }
    $split = $Part.LastIndexOf('/')
    $relPath = $Part.Substring(0, $split + 1) + '_rels/' + $Part.Substring($split + 1) + '.rels'
    $document = Get-PackageXml $Archive $relPath
    $matching = @($document.GetElementsByTagName('Relationship', $pkgRels) | Where-Object { $_.GetAttribute('Id') -ceq $Id })
    if ($matching.Count -ne 1 -or $matching[0].GetAttribute('Type') -cne "$rels/$Type" -or
        $matching[0].GetAttribute('TargetMode') -notin @('', 'Internal')) { throw 'OFFICE_RELATIONSHIP_INVALID' }
    $target = [Uri]::new([Uri]('https://fixture.invalid/' + $Part), $matching[0].GetAttribute('Target'))
    if ($target.Scheme -cne 'https' -or $target.Host -cne 'fixture.invalid' -or $target.Query -or $target.Fragment -or
        -not $target.AbsolutePath.StartsWith('/' + $AllowedDirectory + '/', [StringComparison]::Ordinal)) { throw 'OFFICE_TARGET_INVALID' }
    return $target.AbsolutePath.TrimStart('/')
}

function Assert-ContainsText($Document, [string]$Namespace, [string]$Expected) {
    $text = ($Document.GetElementsByTagName('t', $Namespace) | ForEach-Object { $_.InnerText }) -join ''
    if (-not $text.Contains($Expected)) { throw 'OFFICE_STARTER_CONTENT_MISSING' }
}

function Get-PictureReferences($Document, [bool]$WordDocument) {
    $namespaces = New-Object Xml.XmlNamespaceManager($Document.NameTable)
    $namespaces.AddNamespace('a', $drawing)
    if ($WordDocument) {
        $namespaces.AddNamespace('w', $word)
        $namespaces.AddNamespace('pic', 'http://schemas.openxmlformats.org/drawingml/2006/picture')
        return $Document.SelectNodes('/w:document/w:body//w:drawing//pic:pic/pic:blipFill/a:blip', $namespaces)
    }
    $namespaces.AddNamespace('p', $presentation)
    return $Document.SelectNodes('/p:sld/p:cSld/p:spTree//p:pic/p:blipFill/a:blip', $namespaces)
}

function Confirm-OfficeImage([IO.Stream]$Stream, $Spec) {
    $archive = New-Object IO.Compression.ZipArchive($Stream, [IO.Compression.ZipArchiveMode]::Read, $true)
    try {
        if ($archive.Entries.Count -gt 600) { throw 'OFFICE_ENTRY_LIMIT' }
        $imageDir = 'word/media'
        if ($CaseId -ceq 'D03') {
            $part = 'word/document.xml'
            $document = Get-PackageXml $archive $part
            Assert-ContainsText $document $word $wordTitle
        } else {
            $presentationPart = 'ppt/presentation.xml'
            $slidesDoc = Get-PackageXml $archive $presentationPart
            $slides = @($slidesDoc.GetElementsByTagName('sldId', $presentation))
            if ($slides.Count -ne 2) { throw 'OFFICE_SLIDE_COUNT_MISMATCH' }
            $first = Resolve-PackageRelationship $archive $presentationPart ($slides[0].GetAttribute('id', $rels)) 'slide' 'ppt/slides'
            $part = Resolve-PackageRelationship $archive $presentationPart ($slides[1].GetAttribute('id', $rels)) 'slide' 'ppt/slides'
            $firstSlide = Get-PackageXml $archive $first
            Assert-ContainsText $firstSlide $drawing $slide1Title
            if (@(Get-PictureReferences $firstSlide $false).Count -ne 0) { throw 'OFFICE_IMAGE_ON_WRONG_SLIDE' }
            $document = Get-PackageXml $archive $part
            Assert-ContainsText $document $drawing $slide2Title
            $imageDir = 'ppt/media'
        }
        $blips = @(Get-PictureReferences $document ($CaseId -ceq 'D03'))
        if ($blips.Count -ne 1) { throw 'OFFICE_IMAGE_COUNT_MISMATCH' }
        $embedded = Resolve-PackageRelationship $archive $part ($blips[0].GetAttribute('embed', $rels)) 'image' $imageDir
        $media = Get-PackageEntry $archive $embedded 33554432
        $compressed = $media.Open()
        try {
            $data = New-Object IO.MemoryStream
            try {
                $compressed.CopyTo($data)
                $data.Position = 0
                return Confirm-Image $data $Spec $true
            } finally { $data.Dispose() }
        } finally { $compressed.Dispose() }
    } finally { $archive.Dispose() }
}

$result = [ordered]@{ ok = $false; status = 'FAIL'; caseId = $CaseId; mode = $Mode }
try {
    if ($Mode -cnotin @('seed', 'check') -or $CaseId -cnotin @('S15', 'S16', 'S17', 'S18', 'D03', 'D04')) { throw 'FIXTURE_ARGUMENT_INVALID' }
    if (-not [IO.Path]::IsPathRooted($CaseRoot) -or -not [IO.Path]::IsPathRooted($env:TEMP)) { throw 'CASE_ROOT_DENIED' }
    $root = [IO.Path]::GetFullPath($CaseRoot).TrimEnd('\', '/')
    $tempPrefix = [IO.Path]::GetFullPath($env:TEMP).TrimEnd('\', '/') + '\'
    if (-not $root.StartsWith($tempPrefix, [StringComparison]::OrdinalIgnoreCase) -or -not [IO.Directory]::Exists($root)) { throw 'CASE_ROOT_DENIED' }
    Assert-RegularPath $root
    $marker = [IO.Path]::Combine($root, '.sp013-case')
    if (-not [IO.File]::Exists($marker)) { throw 'CASE_MARKER_INVALID' }
    Assert-RegularPath $marker
    if ((New-Object IO.FileInfo($marker)).Length -gt 8 -or [IO.File]::ReadAllText($marker) -cne $CaseId) { throw 'CASE_MARKER_INVALID' }
    Add-Type -AssemblyName System.Drawing, System.IO.Compression
    $spec = $cases[$CaseId]
    if ($Mode -ceq 'seed') {
        $otherFiles = @([IO.Directory]::EnumerateFileSystemEntries($root) | Where-Object { [IO.Path]::GetFileName($_) -cne '.sp013-case' })
        if ($otherFiles.Count -ne 0) { throw 'CASE_ROOT_NOT_EMPTY' }
        New-SourceImage $spec.input
        if ($CaseId -ceq 'D03') { New-WordStarter }
        if ($CaseId -ceq 'D04') { New-SlidesStarter }
        $result.status = 'SEEDED'
        $result.fixture = $spec
    } else {
        $file = Open-Artifact $spec.output
        try {
            $result.evidence = if ($spec.ContainsKey('starter')) { Confirm-OfficeImage $file $spec } else { Confirm-Image $file $spec $false }
            if ($spec.ContainsKey('slide')) { $result.evidence.slide = $spec.slide }
        } finally { $file.Dispose() }
        $result.status = 'PASS'
    }
    $result.ok = $true
} catch {
    $message = $_.Exception.Message
    $result.error = if ($message -cmatch '^[A-Z][A-Z0-9_]{4,60}$') { $message } else { 'FIXTURE_OPERATION_FAILED' }
}
$result | ConvertTo-Json -Depth 6 -Compress
