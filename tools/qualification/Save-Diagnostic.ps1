#requires -Version 5.1
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$GameRoot,
    [Parameter(Mandatory)][string]$Destination
)

$ErrorActionPreference = 'Stop'
$utf8 = [Text.UTF8Encoding]::new($false, $true)

function Resolve-LocalPath([string]$Path) {
    $fullPath = [IO.Path]::GetFullPath($ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Path))
    if ($fullPath -notmatch '^[A-Za-z]:\\' -or $fullPath.Substring(2).Contains(':') -or
        [IO.DriveInfo]::new([IO.Path]::GetPathRoot($fullPath)).DriveType -eq [IO.DriveType]::Network) {
        throw 'Use an ordinary local file path.'
    }
    return $fullPath
}

function Assert-NoLinks([string]$Path) {
    $current = [IO.Path]::GetPathRoot($Path)
    foreach ($part in $Path.Substring($current.Length).Split('\')) {
        if (!$part) { continue }
        $current = Join-Path $current $part
        $item = Get-Item -LiteralPath $current -Force -ErrorAction SilentlyContinue
        if ($null -eq $item) { break }
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Linked paths are unsupported.' }
    }
}

function Read-LimitedText([string]$Path, [int]$Limit, [switch]$Tail) {
    $share = [IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete
    $stream = [IO.File]::Open($Path, [IO.FileMode]::Open, [IO.FileAccess]::Read, $share)
    try {
        $length = $stream.Length
        if (!$Tail -and $length -gt $Limit) { throw 'Input exceeds the diagnostic size limit.' }
        $size = [int][Math]::Min($length, [long]$Limit)
        $offset = $length - $size
        $buffer = [byte[]]::new($size)
        $null = $stream.Seek($offset, [IO.SeekOrigin]::Begin)
        $read = 0
        while ($read -lt $size) {
            $count = $stream.Read($buffer, $read, $size - $read)
            if ($count -eq 0) { throw 'Input changed while being read.' }
            $read += $count
        }
        $first = 0
        if ($offset -gt 0) {
            # The tail may begin mid-row or in the middle of a UTF-8 sequence.
            $newline = [Array]::IndexOf($buffer, [byte]10)
            if ($newline -lt 0) { return '' }
            $first = $newline + 1
        }
        return $utf8.GetString($buffer, $first, $size - $first).TrimStart([char]0xfeff)
    } finally { $stream.Dispose() }
}

function Get-LatestSessionLog([string]$Logs) {
    Assert-NoLinks $Logs
    if (![IO.Directory]::Exists($Logs)) { return $null }
    $latest = $null
    $scanned = 0
    foreach ($name in [IO.Directory]::EnumerateFileSystemEntries($Logs)) {
        if (++$scanned -gt 256) { throw 'Diagnostic log directory scan limit reached.' }
        if ([IO.Path]::GetFileName($name) -cnotmatch '\Asession-[0-9a-f]{32}\.jsonl\z') { continue }
        $file = Get-Item -LiteralPath $name -Force -ErrorAction SilentlyContinue
        if ($null -eq $file -or $file.PSIsContainer -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint)) { continue }
        if ($null -eq $latest -or $file.LastWriteTimeUtc -gt $latest.LastWriteTimeUtc -or
            ($file.LastWriteTimeUtc -eq $latest.LastWriteTimeUtc -and [string]::CompareOrdinal($file.Name, $latest.Name) -gt 0)) {
            $latest = $file
        }
    }
    return $latest
}

$game = Resolve-LocalPath $GameRoot
$destinationPath = Resolve-LocalPath $Destination
Assert-NoLinks $game
if (![IO.Directory]::Exists($game)) { throw 'Provide the existing Enhanced game folder.' }
$gamePrefix = $game.TrimEnd('\') + '\'
if ($destinationPath.StartsWith($gamePrefix, [StringComparison]::OrdinalIgnoreCase) -or
    [string]::Equals($destinationPath, $game, [StringComparison]::OrdinalIgnoreCase)) { throw 'Save the diagnostic outside the game folder.' }
$parent = [IO.Path]::GetDirectoryName($destinationPath)
if (!$parent -or ![IO.Directory]::Exists($parent) -or [IO.Path]::GetExtension($destinationPath) -ine '.json' -or
    [IO.Path]::GetFileName($destinationPath) -match '^(?:CON|PRN|AUX|NUL|COM[1-9\u00B9\u00B2\u00B3]|LPT[1-9\u00B9\u00B2\u00B3])\.') {
    throw 'Provide a new JSON file in an existing local directory.'
}
Assert-NoLinks $destinationPath
if (Test-Path -LiteralPath $destinationPath) { throw 'The diagnostic destination already exists.' }

try {
    $manifestPath = Join-Path $PSScriptRoot 'manifest.json'
    Assert-NoLinks $manifestPath
    $manifest = (Read-LimitedText $manifestPath 65536) | ConvertFrom-Json
    if (($manifest.schema -isnot [int] -and $manifest.schema -isnot [long]) -or $manifest.schema -ne 1 -or
        $manifest.mode -isnot [string] -or $manifest.mode -cne 'native-audio-only' -or
        $manifest.version -isnot [string] -or $manifest.version -cnotmatch '\A[0-9]{1,5}\.[0-9]{1,5}\.[0-9]{1,5}-qualification\.[0-9]{1,5}\z') {
        throw 'Unexpected package identity.'
    }
} catch { throw 'Use Save-Diagnostic.ps1 beside its native-audio qualification manifest.' }

$report = [ordered]@{
    schema = 1
    packageVersion = $manifest.version
    logStatus = 'no-log'
    launchState = 'unknown'
    lastStoryReady = $null
    sampleCount = $null
    configuredOutput = 'native'
    configuredActivePathCap = 0
}
$states = @('ready', 'disabled', 'callback-failed', 'bootstrap-failed', 'stopped')
try {
    $log = Get-LatestSessionLog (Join-Path $game 'scripts/RichAudio/logs')
    if ($null -ne $log) {
        $report.logStatus = 'unavailable'
        $lines = (Read-LimitedText $log.FullName 262144 -Tail).Split([char]10)
        # Ignore the final fragment if an active writer has not ended it yet.
        for ($i = $lines.Length - 2; $i -ge [Math]::Max(0, $lines.Length - 257); $i--) {
            $line = $lines[$i]
            if ($line.Length -eq 0 -or $line.Length -gt 65536) { continue }
            try { $row = ConvertFrom-Json -InputObject $line } catch { continue }
            if (($row.schema -isnot [int] -and $row.schema -isnot [long]) -or $row.schema -ne 1 -or $row.state -isnot [string]) { continue }
            $state = $row.state
            if ($state -cmatch '\Abootstrap-failed:[A-Za-z0-9_.]{1,128}\z') { $state = 'bootstrap-failed' }
            if ($states -cnotcontains $state) { continue }
            if ($report.launchState -ceq 'unknown') { $report.launchState = $state }
            if ($null -eq $report.lastStoryReady -and $row.storyReady -is [bool]) { $report.lastStoryReady = $row.storyReady }
            if ($null -eq $report.sampleCount -and ($row.captures -is [int] -or $row.captures -is [long]) -and
                $row.captures -ge 0 -and $row.captures -le 1000000000000) { $report.sampleCount = $row.captures }
            $report.logStatus = 'available'
            if ($null -ne $report.lastStoryReady -and $null -ne $report.sampleCount) { break }
        }
    }
} catch { $report.logStatus = 'unavailable' }

$bytes = $utf8.GetBytes(($report | ConvertTo-Json) + [Environment]::NewLine)
try { $output = [IO.File]::Open($destinationPath, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None) }
catch { throw 'The destination could not be created. Use a new JSON file in a writable directory.' }
try { $output.Write($bytes, 0, $bytes.Length) } finally { $output.Dispose() }
switch ($report.logStatus) {
    'no-log' { Write-Output 'Scrubbed diagnostic saved. No qualification log was found.' }
    'unavailable' { Write-Output 'Scrubbed diagnostic saved. No usable launch data was found.' }
    default { Write-Output 'Scrubbed diagnostic saved.' }
}
