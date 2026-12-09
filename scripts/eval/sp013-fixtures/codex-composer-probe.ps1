param(
    [long]$Handle,
    [string]$Title,
    [string]$Expected = '',
    [uint32]$ExpectedProcessId = 0,
    [string]$ExpectedPath = '',
    [string]$ExpectedStartTicks = ''
)

$ErrorActionPreference = 'Stop'
$result = [ordered]@{ chatActive = $false; postedCount = 0 }
$composerIds = @('prompt-textarea')
$sendLabels = @('Send', 'Send message', 'Send prompt') +
    @(([string][char]0x53D1 + [char]0x9001), ([string][char]0x53D1 + [char]0x9001 + [char]0x6D88 + [char]0x606F))

function Property-Is($Property, $Value) {
    return [Windows.Automation.PropertyCondition]::new($Property, $Value)
}

function Find-By($Within, $Type, $Property, [object[]]$Values) {
    $matches = [Windows.Automation.Condition[]] @($Values | ForEach-Object { Property-Is $Property $_ })
    $match = if ($matches.Count -eq 1) { $matches[0] } else { [Windows.Automation.OrCondition]::new($matches) }
    $conditions = [Windows.Automation.Condition[]] @((Property-Is $automation::ControlTypeProperty $Type), $match)
    return ,$Within.FindAll([Windows.Automation.TreeScope]::Descendants, [Windows.Automation.AndCondition]::new($conditions))
}

function Visible-Bounds($Element, $Container = $null) {
    $current = $Element.Current
    if ($current.IsOffscreen) { return }
    $rect = $current.BoundingRectangle
    if ($rect.IsEmpty -or $rect.Width -lt 1 -or $rect.Height -lt 1) { return }
    foreach ($value in @($rect.Left, $rect.Top, $rect.Right, $rect.Bottom)) {
        if ([double]::IsNaN($value) -or [double]::IsInfinity($value) -or [Math]::Abs($value) -gt 100000) { return }
    }
    if ($Container -and ($rect.Left -lt $Container.Left -or $rect.Top -lt $Container.Top -or
            $rect.Right -gt $Container.Right -or $rect.Bottom -gt $Container.Bottom)) { return }
    return $rect
}

function Public-Bounds($Rect) {
    $left = [int][Math]::Ceiling($Rect.Left)
    $top = [int][Math]::Ceiling($Rect.Top)
    $width = [int][Math]::Floor($Rect.Right) - $left
    $height = [int][Math]::Floor($Rect.Bottom) - $top
    if ($width -gt 0 -and $height -gt 0) { return @{ left = $left; top = $top; width = $width; height = $height } }
}

function Composer-Candidate($Element, $DocumentBounds) {
    $rect = Visible-Bounds $Element $DocumentBounds
    if ($rect -and $Element.Current.IsEnabled -and -not $Element.Current.IsPassword -and
        $rect.Top -ge ($DocumentBounds.Top + 0.60 * $DocumentBounds.Height)) { return $rect }
}

function Draft-State($Editor) {
    $pattern = $null
    if ($Editor.TryGetCurrentPattern([Windows.Automation.ValuePattern]::Pattern, [ref]$pattern)) {
        if ($pattern.Current.IsReadOnly) { return 'unknown' }
        $value = $pattern.Current.Value
    } elseif ($Editor.TryGetCurrentPattern([Windows.Automation.TextPattern]::Pattern, [ref]$pattern)) {
        $value = $pattern.DocumentRange.GetText([Math]::Max(1, $Expected.Length + 1))
    } else { return 'unknown' }
    if ($null -eq $value) { return 'unknown' }
    if ($value -ceq '') { return 'empty' }
    if ($Expected -and $value -ceq $Expected) { return 'expected' }
    return 'other'
}

function Is-MessageText($Element, $Document, $Editor, $EditorBounds) {
    $node = $Element
    $walker = [Windows.Automation.TreeWalker]::ControlViewWalker
    if ($EditorBounds -and $Element.Current.BoundingRectangle.IntersectsWith($EditorBounds)) { return $false }
    for ($i = 0; $i -lt 28 -and $node; $i++) {
        if ($node.Equals($Document)) { return $true }
        if (($Editor -and $node.Equals($Editor)) -or $node.Current.ControlType -eq $control::Edit -or
            $node.Current.AutomationId -cin $composerIds) { return $false }
        $node = $walker.GetParent($node)
    }
    return $false
}

function Read-Chat {
    if ($Handle -le 0 -or -not $Title -or $Title.Length -gt 256 -or $Expected.Length -gt 512 -or
        "$Title$Expected" -match '[\p{Cc}]') { throw 'INVALID_TARGET' }

    Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase
    if (-not ('Sp013Probe.Window' -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
namespace Sp013Probe {
    public static class Window {
        [DllImport("user32.dll")]
        public static extern bool IsWindowVisible(IntPtr window);
        [DllImport("user32.dll")]
        public static extern bool IsIconic(IntPtr window);
        [DllImport("user32.dll")]
        public static extern IntPtr GetAncestor(IntPtr window, uint flags);
        [DllImport("user32.dll")]
        public static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
        [DllImport("user32.dll")]
        public static extern IntPtr GetForegroundWindow();
    }
}
'@
    }
    $window = [IntPtr]$Handle
    if (-not [Sp013Probe.Window]::IsWindowVisible($window) -or [Sp013Probe.Window]::IsIconic($window) -or
        [Sp013Probe.Window]::GetAncestor($window, 2) -ne $window) { throw 'WINDOW_UNAVAILABLE' }
    [uint32]$windowProcessId = 0
    [void][Sp013Probe.Window]::GetWindowThreadProcessId($window, [ref]$windowProcessId)
    if (-not $windowProcessId) { throw 'WINDOW_UNAVAILABLE' }
    $process = Get-Process -Id $windowProcessId
    if ($process.ProcessName -ine 'ChatGPT' -or [IO.Path]::GetFileName($process.Path) -ine 'ChatGPT.exe') {
        throw 'PROCESS_NOT_CHATGPT'
    }
    if (($ExpectedProcessId -and $windowProcessId -ne $ExpectedProcessId) -or
        ($ExpectedPath -and $process.Path -ine $ExpectedPath) -or
        ($ExpectedStartTicks -and $process.StartTime.ToUniversalTime().Ticks.ToString() -cne $ExpectedStartTicks)) {
        throw 'WINDOW_IDENTITY_CHANGED'
    }

    $automation = [Windows.Automation.AutomationElement]
    $control = [Windows.Automation.ControlType]
    $root = $automation::FromHandle($window)
    if ($root.Current.ProcessId -ne $windowProcessId) { throw 'WINDOW_IDENTITY_CHANGED' }
    $rootBounds = Visible-Bounds $root
    if (-not $rootBounds) { throw 'WINDOW_UNAVAILABLE' }

    $docs = Find-By $root $control::Document $automation::NameProperty @($Title)
    if ($docs.Count -eq 0) { throw 'CHAT_DOCUMENT_NOT_FOUND' }
    if ($docs.Count -ne 1) { throw 'CHAT_DOCUMENT_AMBIGUOUS' }
    $document = $docs[0]
    $documentBounds = Visible-Bounds $document $rootBounds
    if (-not $documentBounds) { throw 'CHAT_DOCUMENT_UNAVAILABLE' }
    $result.chatActive = $true

    $editor = $null
    $editorRect = $null
    $editors = Find-By $document $control::Edit $automation::AutomationIdProperty $composerIds
    if ($editors.Count -eq 0) { $editors = Find-By $document $control::Edit $automation::HasKeyboardFocusProperty @($true) }
    if ($editors.Count -eq 1) {
        $editorRect = Composer-Candidate $editors[0] $documentBounds
        if ($editorRect) {
            $editor = $editors[0]
            $bounds = Public-Bounds $editorRect
            if ($bounds) {
                $x = $bounds.left + [Math]::Floor($bounds.width / 2)
                $y = $bounds.top + [Math]::Floor($bounds.height / 2)
                $hit = $automation::FromPoint([Windows.Point]::new($x, $y))
                $clickable = $false
                for ($i = 0; $i -lt 8 -and $hit; $i++) {
                    if ($hit.Equals($editor)) { $clickable = $true; break }
                    if ($hit.Equals($document)) { break }
                    $hit = [Windows.Automation.TreeWalker]::RawViewWalker.GetParent($hit)
                }
                $result.composer = @{
                    bounds = $bounds
                    clickable = $clickable
                    focused = ($editor.Current.HasKeyboardFocus -and [Sp013Probe.Window]::GetForegroundWindow() -eq $window)
                    draftState = (Draft-State $editor)
                }
            }
        }
    }

    if ($result.Contains('composer')) {
        $sendButtons = Find-By $document $control::Button $automation::NameProperty $sendLabels
        $matches = @()
        foreach ($button in $sendButtons) {
            if (-not $button.Current.IsEnabled -or $button.Current.Name -cnotin $sendLabels) { continue }
            $rect = Visible-Bounds $button $documentBounds
            if ($rect -and $rect.Top -ge ($editorRect.Top - 48) -and $rect.Bottom -le ($editorRect.Bottom + 112) -and
                $rect.Left -ge ($editorRect.Left + 0.50 * $editorRect.Width) -and $rect.Right -le ($editorRect.Right + 112)) {
                $bounds = Public-Bounds $rect
                if (-not $bounds) { continue }
                $x = $bounds.left + [Math]::Floor($bounds.width / 2)
                $y = $bounds.top + [Math]::Floor($bounds.height / 2)
                $hit = $automation::FromPoint([Windows.Point]::new($x, $y))
                for ($i = 0; $i -lt 8 -and $hit; $i++) {
                    if ($hit.Equals($button)) { $matches += $bounds; break }
                    if ($hit.Equals($document)) { break }
                    $hit = [Windows.Automation.TreeWalker]::RawViewWalker.GetParent($hit)
                }
            }
        }
        if ($matches.Count -eq 1) {
            $result.send = @{ bounds = $matches[0] }
        }
    }

    if ($Expected) {
        $posted = Find-By $document $control::Text $automation::NameProperty @($Expected)
        foreach ($match in $posted) {
            if (Is-MessageText $match $document $editor $editorRect) { $result.postedCount++ }
        }
    }

    $recheck = Find-By $root $control::Document $automation::NameProperty @($Title)
    [uint32]$finalProcessId = 0
    [void][Sp013Probe.Window]::GetWindowThreadProcessId($window, [ref]$finalProcessId)
    if ($recheck.Count -ne 1 -or -not $recheck[0].Equals($document) -or $process.HasExited -or
        $finalProcessId -ne $windowProcessId) { throw 'WINDOW_IDENTITY_CHANGED' }
}

try { Read-Chat } catch {
    $message = $_.Exception.Message
    $errors = @('INVALID_TARGET', 'WINDOW_UNAVAILABLE', 'PROCESS_NOT_CHATGPT', 'WINDOW_IDENTITY_CHANGED',
        'CHAT_DOCUMENT_NOT_FOUND', 'CHAT_DOCUMENT_AMBIGUOUS', 'CHAT_DOCUMENT_UNAVAILABLE')
    $result = [ordered]@{ chatActive = $false; postedCount = 0; error = 'UIA_PROBE_FAILED' }
    if ($message -cin $errors) { $result.error = $message }
}
$result | ConvertTo-Json -Depth 5 -Compress
