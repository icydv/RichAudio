#requires -Version 5.1
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$GameRoot,
    [Parameter(Mandatory)][ValidateSet('Preflight', 'Install', 'Uninstall')][string]$Action,
    [string]$WorldWorkspace = '',
    [string]$WorldCodeWalkerRoot = '',
    [string]$WorldPowerShellPath = '',
    [switch]$MonolithMapGate
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$gameVersion = '1.0.1158.16'
$entryName = 'RichAudio.Shvdne.dll'
$transactionName = '.richaudio-qualification'
$stagingNamePrefix = '.richaudio-stage-'
$stagingIdLength = 12
$worldSidecarPath = 'scripts/RichAudio/world-warmup.json'
$monolithLibraries = @('SkiaSharp.dll', 'SkiaSharp.HarfBuzz.dll', 'HarfBuzzSharp.dll', 'libSkiaSharp.dll',
    'libHarfBuzzSharp.dll', 'System.Memory.dll', 'System.Buffers.dll', 'System.Numerics.Vectors.dll',
    'System.Runtime.CompilerServices.Unsafe.dll' | ForEach-Object { 'scripts/RichAudio/monolith/' + $_ })
$requiredPrerequisites = @('GTA5_Enhanced.exe', 'dinput8.dll', 'xinput1_4.dll', 'ScriptHookV.dll',
    'ScriptHookVDotNet.asi', 'ScriptHookVDotNet2.dll', 'ScriptHookVDotNet3.dll',
    'ScriptHookVDotNet.ini', 'MinHook.x64.dll')

if (!('RichAudioQualification.FileIdentity' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using Microsoft.Win32.SafeHandles;

namespace RichAudioQualification {
    public static class FileIdentity {
        [StructLayout(LayoutKind.Sequential)]
        private struct FileInfo {
            public uint Attributes;
            public System.Runtime.InteropServices.ComTypes.FILETIME Created, Accessed, Written;
            public uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
        }

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool GetFileInformationByHandle(SafeFileHandle handle, out FileInfo info);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern SafeFileHandle CreateFile(string path, uint access, uint share, IntPtr security,
                                                        uint creation, uint flags, IntPtr template);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool SetFileInformationByHandle(SafeFileHandle handle, int infoClass,
                                                              ref byte info, uint size);

        public static string Read(SafeFileHandle handle) {
            FileInfo info;
            if (!GetFileInformationByHandle(handle, out info))
                throw new Win32Exception(Marshal.GetLastWin32Error());
            if (info.Links != 1 || (info.Attributes & 0x400) != 0)
                throw new InvalidOperationException("File links and reparse points are unsupported.");
            return String.Format(CultureInfo.InvariantCulture, "{0:x8}:{1:x8}{2:x8}",
                                 info.Volume, info.IndexHigh, info.IndexLow);
        }

        public static void Remove(string path, string expectedId, string expectedDigest, long expectedSize) {
            const uint readAndDelete = 0x80010000;
            const uint shareRead = 1;
            const uint openExisting = 3;
            const uint openReparsePoint = 0x00200000;
            const int dispositionInfo = 4;
            using (var handle = CreateFile(path, readAndDelete, shareRead, IntPtr.Zero,
                                           openExisting, openReparsePoint, IntPtr.Zero)) {
                if (handle.IsInvalid) throw new Win32Exception(Marshal.GetLastWin32Error());
                if (Read(handle) != expectedId) throw new InvalidOperationException("Unowned replacement at '" + path + "'.");
                using (var stream = new FileStream(handle, FileAccess.Read))
                using (var sha = SHA256.Create()) {
                    if (!String.IsNullOrEmpty(expectedDigest) && (stream.Length != expectedSize ||
                        !String.Equals(BitConverter.ToString(sha.ComputeHash(stream)).Replace("-", ""),
                                       expectedDigest, StringComparison.OrdinalIgnoreCase)))
                        throw new InvalidOperationException("Size or SHA-256 checksum drift at '" + path + "'.");
                    byte delete = 1;
                    if (!SetFileInformationByHandle(handle, dispositionInfo, ref delete, 1))
                        throw new Win32Exception(Marshal.GetLastWin32Error());
                }
            }
        }
    }
}
'@
}

function Get-PlainItem([string]$Path) {
    $item = $null
    try { $item = Get-Item -LiteralPath $Path -Force -ErrorAction Stop }
    catch [System.Management.Automation.ItemNotFoundException] { return $null }
    if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
        throw "Link or reparse point at '$Path'."
    }
    return $item
}

function Get-SafeItem([string]$Path) {
    $full = [IO.Path]::GetFullPath($Path)
    if ($full -notmatch '^[A-Za-z]:\\') { throw "A local drive path is required: '$Path'." }
    $root = [IO.Path]::GetPathRoot($full)
    $current = $root
    $item = Get-PlainItem $root
    foreach ($part in $full.Substring($root.Length).Split('\', [StringSplitOptions]::RemoveEmptyEntries)) {
        if (!$item) { return $null }
        if (!$item.PSIsContainer) { throw "A parent path is not a directory: '$current'." }
        $current = Join-Path $current $part
        $item = Get-PlainItem $current
    }
    return $item
}

function Assert-FileName([string]$Name) {
    foreach ($part in $Name.Split('/')) {
        if ($part -notmatch '^[A-Za-z0-9_.-]+$' -or $part.EndsWith('.') -or
            $part -match '^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\.|$)') {
            throw "Unsafe manifest path '$Name'."
        }
    }
}

function Read-JsonFile([string]$Path) {
    $item = Get-SafeItem $Path
    if (!$item -or $item.PSIsContainer -or $item.Length -gt 2MB) {
        throw "Missing or oversized setup metadata '$Path'."
    }
    $stream = [IO.File]::Open($Path, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
    try {
        $null = [RichAudioQualification.FileIdentity]::Read($stream.SafeFileHandle)
        $reader = [IO.StreamReader]::new($stream)
        try { $reader.ReadToEnd() | ConvertFrom-Json -ErrorAction Stop }
        finally { $reader.Dispose() }
    } finally { $stream.Dispose() }
}

function Get-Stamp([string]$Path) {
    $item = Get-SafeItem $Path
    if (!$item -or $item.PSIsContainer) { throw "Required file is missing or not a regular file: '$Path'." }
    $stream = [IO.File]::Open($Path, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
    try {
        $id = [RichAudioQualification.FileIdentity]::Read($stream.SafeFileHandle)
        $sha = [Security.Cryptography.SHA256]::Create()
        try { $digest = [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '').ToLowerInvariant() }
        finally { $sha.Dispose() }
        [pscustomobject]@{ id = $id; sha256 = $digest; bytes = $stream.Length }
    } finally { $stream.Dispose() }
}

function Assert-Stamp([string]$Path, $Row, [switch]$Payload, [switch]$Owned) {
    $actual = Get-Stamp $Path
    if (($Payload -and $actual.bytes -ne $Row.bytes) -or $actual.sha256 -ne $Row.sha256) {
        throw "Size or SHA-256 checksum drift at '$Path'."
    }
    if ($Owned -and $actual.id -ne $Row.id) { throw "Unowned replacement at '$Path'." }
    $actual
}

function Read-FileRows($Rows, [switch]$Owned, [switch]$Monolith, [switch]$PlaybackPayload) {
    if ($Rows -isnot [array] -or $Rows.Count -lt 2 -or $Rows.Count -gt 2000) {
        throw 'Invalid payload manifest file count.'
    }
    $byPath = @{}
    foreach ($row in $Rows) {
        if ($row.file -isnot [string]) { throw 'Invalid payload file path.' }
        Assert-FileName $row.file
        if (($row.file -ine "scripts/$entryName" -and $row.file -inotmatch '^scripts/RichAudio/.+$') -or
            $row.sha256 -isnot [string] -or $row.sha256 -notmatch '^[a-f0-9]{64}$' -or
            ($row.bytes -isnot [int] -and $row.bytes -isnot [long]) -or $row.bytes -lt 0 -or
            ($Owned -and ($row.id -isnot [string] -or $row.id -notmatch '^[a-f0-9]{8}:[a-f0-9]{16}$'))) {
            throw "Invalid payload manifest entry '$($row.file)'."
        }
        if ($row.file -ine "scripts/$entryName" -and $row.file -ine 'scripts/RichAudio/payload/runtime/node.exe' -and
            !($PlaybackPayload -and $row.file -ceq 'scripts/RichAudio/payload/runtime/RichAudio.Acoustics.Host.exe') -and
            !($Monolith -and $monolithLibraries -ccontains $row.file) -and
            [IO.Path]::GetExtension($row.file) -in @('.dll', '.exe', '.asi', '.cs', '.vb')) {
            throw "Additional loadable file is unsupported in the qualification payload: '$($row.file)'."
        }
        if ($byPath.ContainsKey($row.file)) { throw "Duplicate payload path '$($row.file)'." }
        $byPath.Add($row.file, $row)
    }
    if (!$byPath.ContainsKey("scripts/$entryName")) { throw "Payload must contain $entryName." }
    if ($Monolith) {
        foreach ($file in $monolithLibraries + @('scripts/RichAudio/monolith/RichAudio.Shvdne.Monolith.bin','scripts/RichAudio/monolith/logo-light.png',
            'scripts/RichAudio/monolith/fonts/NimbusSans-Regular.otf','scripts/RichAudio/monolith/fonts/NimbusSans-Bold.otf',
            'scripts/RichAudio/monolith/fonts/UbuntuMono-R.ttf')) {
            if (!$byPath.ContainsKey($file)) { throw "Incomplete Monolith payload: '$file'." }
        }
    }
    foreach ($path in $byPath.Keys) {
        $current = $path
        while ($current.Contains('/')) {
            $current = $current.Substring(0, $current.LastIndexOf('/'))
            if ($byPath.ContainsKey($current)) { throw "Payload file is also a parent path: '$current'." }
        }
    }
    $Rows
}

function Read-Manifest {
    $manifestPath = Join-Path $PSScriptRoot 'manifest.json'
    $manifestStamp = Get-Stamp $manifestPath
    $manifest = Read-JsonFile $manifestPath
    if ((Get-Stamp $manifestPath).sha256 -ne $manifestStamp.sha256) { throw 'Manifest changed during setup.' }
    if ($manifest.schema -ne 1 -or $manifest.version -isnot [string] -or
        [string]::IsNullOrWhiteSpace($manifest.version) -or $manifest.gameVersion -cne $gameVersion) {
        throw 'Unsupported setup manifest schema, package version, or game version.'
    }
    if ($manifest.mode -cnotin @('native-audio-only', 'monolith-world-setup', 'monolith-map-gate')) { throw 'Unsupported qualification package mode.' }
    $monolith = $manifest.mode -cin @('monolith-world-setup', 'monolith-map-gate')
    $playback = $manifest.PSObject.Properties['playbackPayloadSha256']
    if ($playback -and ($manifest.mode -cne 'monolith-world-setup' -or $playback.Value -cnotmatch '^[a-f0-9]{64}$')) {
        throw 'An exact dormant world setup is required for a playback payload.'
    }
    $manifest.files = @(Read-FileRows $manifest.files -Monolith:$monolith -PlaybackPayload:([bool]$playback))
    if ($monolith -and $manifest.files.file -icontains $worldSidecarPath) {
        throw 'The portable installer must generate its world sidecar locally.'
    }
    if ($manifest.prerequisites -isnot [array] -or $manifest.prerequisites.Count -ne $requiredPrerequisites.Count) {
        throw 'The manifest must pin every required game and loader file.'
    }
    $remaining = @{}
    foreach ($file in $requiredPrerequisites) { $remaining.Add($file, $true) }
    foreach ($row in $manifest.prerequisites) {
        if ($row.file -isnot [string] -or !$remaining.ContainsKey($row.file) -or
            $row.sha256 -isnot [string] -or $row.sha256 -notmatch '^[a-f0-9]{64}$') {
            throw "Invalid, unknown, or duplicate prerequisite '$($row.file)'."
        }
        $remaining.Remove($row.file)
    }
    [pscustomobject]@{ data = $manifest; sha256 = $manifestStamp.sha256 }
}

function Assert-GameStopped([switch]$RphOnly) {
    $names = if ($RphOnly) { @('RAGEPluginHook') } else { @('RAGEPluginHook', 'GTA5', 'GTA5_BE', 'GTA5_Enhanced', 'GTA5_Enhanced_BE') }
    foreach ($process in @(Get-Process -Name $names -ErrorAction SilentlyContinue)) {
        try { $location = $process.MainModule.FileName }
        catch {
            if ($process.HasExited) { continue }
            throw "Cannot determine the installation used by running process $($process.ProcessName) (PID $($process.Id))."
        }
        if (!$location) {
            if ($process.HasExited) { continue }
            throw "Cannot determine the installation used by running process $($process.ProcessName) (PID $($process.Id))."
        }
        if ($location.StartsWith($game + '\', [StringComparison]::OrdinalIgnoreCase)) {
            throw "Close $($process.ProcessName) (PID $($process.Id)) for this game directory first."
        }
    }
}

function Assert-NoConflicts {
    foreach ($name in @('GTA5.exe', 'GTA5_BE.exe', 'Launch RAGE Plugin Hook.cmd',
                         'scripts/RichAudio.dll', 'scripts/RichAudio.Rph.dll')) {
        if (Get-SafeItem (Join-Path $game $name)) { throw "Existing Legacy/RPH conflict '$name'." }
    }
    $plugins = Get-SafeItem (Join-Path $game 'Plugins')
    if ($plugins) {
        if (!$plugins.PSIsContainer) { throw 'Existing RPH Plugins path is not a directory.' }
        $conflicts = @(Get-ChildItem -LiteralPath $plugins.FullName -Force -File -Filter 'RichAudio*.dll')
        if ($conflicts.Count -gt 0) { throw "Existing RPH RichAudio plugin conflict '$($conflicts[0].Name)'." }
    }
    $rootMods = @(Get-ChildItem -LiteralPath $game -Force -File -Filter 'RichAudio*.asi')
    if ($rootMods.Count -gt 0) { throw "Existing RichAudio ASI conflict '$($rootMods[0].Name)'." }
}

function Assert-Prerequisites($Manifest) {
    $problems = [Collections.Generic.List[string]]::new()
    $exe = $null
    foreach ($row in $Manifest.prerequisites) {
        $path = Join-Path $game $row.file
        try {
            $actual = Get-Stamp $path
            if ($actual.sha256 -ne $row.sha256) {
                $problems.Add("$($row.file) SHA-256 differs. Expected $($row.sha256). Found $($actual.sha256).")
            }
            if ($row.file -ieq 'GTA5_Enhanced.exe') { $exe = $path }
        } catch {
            $problems.Add("$($row.file) could not be verified. Expected SHA-256 $($row.sha256). $($_.Exception.Message)")
        }
    }
    if ($exe) {
        try {
            $info = [Diagnostics.FileVersionInfo]::GetVersionInfo($exe)
            $actualVersion = '{0}.{1}.{2}.{3}' -f $info.FileMajorPart, $info.FileMinorPart, $info.FileBuildPart, $info.FilePrivatePart
            if ($actualVersion -ne $gameVersion) {
                $problems.Add("GTA5_Enhanced.exe file version is '$actualVersion'. Expected '$gameVersion'.")
            }
        } catch {
            $problems.Add("GTA5_Enhanced.exe file version could not be read. $($_.Exception.Message)")
        }
    }
    if ($problems.Count) {
        throw ('Required game and loader files failed verification. Supply the exact prerequisite files before continuing.' +
            [Environment]::NewLine + ($problems -join [Environment]::NewLine))
    }
}

function Assert-PackageFiles($Rows) {
    foreach ($row in $Rows) {
        $null = Assert-Stamp (Join-Path $PSScriptRoot $row.file) $row -Payload
    }
    Assert-PayloadContainer (Join-Path $PSScriptRoot 'scripts') @('RichAudio', $entryName)
    Assert-ManagedTree (Join-Path $PSScriptRoot 'scripts/RichAudio') $Rows
}

function Get-WorldSidecar($Manifest) {
    $gate = $Manifest.mode -ceq 'monolith-map-gate'
    if ($MonolithMapGate -and !$gate) { throw 'The selected package is not the private Monolith map gate.' }
    if ($gate -and $Action -eq 'Install' -and !$MonolithMapGate) { throw 'Install the private profile only with explicit -MonolithMapGate.' }
    if (!$gate -and $Manifest.mode -cne 'monolith-world-setup') {
        if ($WorldWorkspace -or $WorldCodeWalkerRoot -or $WorldPowerShellPath) {
            throw 'This qualification package has no relocatable world workspace.'
        }
        return
    }
    $integration = Read-JsonFile (Join-Path $PSScriptRoot 'scripts/RichAudio/integration.json')
    $descriptor = Read-JsonFile (Join-Path $PSScriptRoot 'scripts/RichAudio/package.json')
    $presenter = $Manifest.files | Where-Object file -CEQ 'scripts/RichAudio/monolith/RichAudio.Shvdne.Monolith.bin'
    if ($descriptor.monolithPresenterSha256 -isnot [string] -or $descriptor.monolithPresenterSha256 -cne $presenter.sha256) {
        throw 'The Monolith presenter digest is not bound to the package.'
    }
    if ($gate) {
        $gateHelper = Join-Path $PSScriptRoot 'MonolithMapGate01.psm1'
        $null = Assert-Stamp $gateHelper $Manifest.mapGate.helper -Payload
        if ($Manifest.mapGate.passiveSoundMap -isnot [bool]) { throw 'Explicit passive SoundMap selection required.' }
        Import-Module $gateHelper -Force
        Assert-MonolithMapGateProfile01 $integration $Manifest.files $Manifest.mapGate.passiveSoundMap
        if ($descriptor.schema -ne 1 -or $null -ne $descriptor.manifestSha256 -or
            $descriptor.privateRetainedAssets -isnot [bool] -or $descriptor.privateRetainedAssets -or
            $descriptor.exactBuildQualified -isnot [bool] -or $descriptor.exactBuildQualified) {
            throw 'Unreviewed Monolith map gate package descriptor.'
        }
    } else {
        foreach ($flag in @('enabled', 'hostEnabled', 'worldWarmupEnabled')) {
            $property = $integration.PSObject.Properties[$flag]
            if (!$property -or $property.Value -isnot [bool] -or $property.Value) {
                throw 'The portable Monolith setup requires a dormant integration configuration.'
            }
        }
        if ($Manifest.PSObject.Properties['playbackPayloadSha256']) {
            $playable = Join-Path $PSScriptRoot 'scripts/RichAudio/payload/playable.json'
            $digest = (Get-Stamp $playable).sha256
            $config = Read-JsonFile $playable
            $hostPath = 'scripts/RichAudio/payload/runtime/RichAudio.Acoustics.Host.exe'
            $fixtureFields = @('acousticWorld', 'demoProfile', 'transportValidationOnly', 'clockedFleetEvidence02',
                'powertrainVoice', 'powertrainVoicing', 'powertrainWorld', 'operatingControlFeed', 'retainedQualification01')
            $fixture = @($fixtureFields | Where-Object {
                $property = $config.PSObject.Properties[$_]
                $property -and $property.Value
            })
            if ($digest -cne $Manifest.playbackPayloadSha256 -or $descriptor.manifestSha256 -cne $digest -or
                $descriptor.privateRetainedAssets -isnot [bool] -or !$descriptor.privateRetainedAssets -or
                $descriptor.exactBuildQualified -isnot [bool] -or $descriptor.exactBuildQualified -or
                $Manifest.files.file -cnotcontains $hostPath -or
                $config.latencyProfile -cne 'street-01' -or $config.continuityPolicy -cne 'camera-source-01' -or
                $config.outputSink -cne 'environment-observation' -or $config.worldPreparationObservation -isnot [bool] -or
                !$config.worldPreparationObservation -or $fixture.Count) {
                throw 'Portable playback payload is not bound to normal device-free preparation.'
            }
            $targetGame = Join-Path $game 'GTA5_Enhanced.exe'
            $targetPin = $Manifest.prerequisites | Where-Object file -CEQ 'GTA5_Enhanced.exe'
            if ($config.gameExecutable -isnot [string] -or ![IO.Path]::IsPathRooted($config.gameExecutable) -or
                [IO.Path]::GetFullPath($config.gameExecutable) -ine $targetGame -or $config.gameSha256 -cne $targetPin.sha256) {
                throw 'The playback payload is bound to a different game installation.'
            }
        }
    }
    if (!$WorldCodeWalkerRoot -or !$WorldPowerShellPath) { throw 'Supply the exact external CodeWalker and PowerShell paths.' }
    $workspace = if ($WorldWorkspace) { $WorldWorkspace } else { Join-Path $PSScriptRoot 'world-workspace' }
    $workspace = [IO.Path]::GetFullPath($workspace).TrimEnd('\')
    $item = Get-SafeItem $workspace
    if (!$item -or !$item.PSIsContainer -or $workspace -notmatch '^[A-Za-z]:\\.+') {
        throw 'Select the existing external world-workspace directory.'
    }
    foreach ($path in @($workspace, $WorldCodeWalkerRoot, $WorldPowerShellPath)) {
        $location = [IO.Path]::GetFullPath($path).TrimEnd('\')
        if (!(Get-SafeItem $location)) { throw 'A required local world workspace or tool path is missing.' }
        if ($location -ieq $game -or $location.StartsWith($game + '\', [StringComparison]::OrdinalIgnoreCase)) {
            throw 'The world workspace and its tools must be outside the game directory.'
        }
    }
    $recipeFile = Join-Path $PSScriptRoot 'world-preparation.json'
    $helper = Join-Path $PSScriptRoot 'WorldPreparation01.psm1'
    $null = Assert-Stamp $recipeFile $Manifest.worldRecipe -Payload
    $null = Assert-Stamp $helper $Manifest.worldHelper -Payload
    $recipe = Read-JsonFile $recipeFile
    $null = Assert-Stamp $recipeFile $Manifest.worldRecipe -Payload
    $gameBinding = $Manifest.prerequisites | Where-Object file -IEQ 'GTA5_Enhanced.exe'
    if ($recipe.schema -ne 1 -or $recipe.kind -cne 'RichAudioShvdneWorldWorkspace01' -or
        $recipe.gameSha256 -ine $gameBinding.sha256) { throw 'The world recipe does not match the selected game binding.' }
    $license = @($recipe.bindings | Where-Object file -CEQ 'runtime/NODE-LICENSE.txt')
    if ($license.Count -ne 1) { throw 'The world workspace must pin the original Node licence.' }
    $null = Assert-Stamp (Join-Path $workspace 'runtime/NODE-LICENSE.txt') $license[0]
    # Load only the package-local helper, never a program from the external workspace.
    Import-Module $helper -Force
    $config = New-StreetWorldWarmupConfiguration01 $recipe $workspace $game $WorldCodeWalkerRoot $WorldPowerShellPath
    if ($config.PowerShellSHA256 -ine $recipe.powerShellSha256) { throw 'The external PowerShell digest differs from the recipe.' }
    $config.Sources = @($config.Sources | ForEach-Object { [ordered]@{ RelativePath = $_.RelativePath; SHA256 = $_.SHA256 } })
    $config.CodeWalkerDependencies = @($config.CodeWalkerDependencies | ForEach-Object { [ordered]@{ RelativePath = $_.RelativePath; SHA256 = $_.SHA256 } })
    $bytes = [Text.UTF8Encoding]::new($false).GetBytes(($config | ConvertTo-Json -Depth 10 -Compress))
    if ($bytes.Length -gt 65536) { throw 'Generated world sidecar exceeds its read limit.' }
    $sha = [Security.Cryptography.SHA256]::Create()
    try { $digest = [BitConverter]::ToString($sha.ComputeHash($bytes)).Replace('-', '').ToLowerInvariant() }
    finally { $sha.Dispose() }
    [pscustomobject]@{ contents = $bytes; row = [pscustomobject]@{ file = $worldSidecarPath; bytes = $bytes.Length; sha256 = $digest } }
}

function Read-Receipt {
    $receipt = Read-JsonFile (Join-Path $transaction 'receipt.json')
    if ($receipt.schema -ne 1 -or $receipt.gameRoot -ine $game -or
        $receipt.manifestSha256 -notmatch '^[a-f0-9]{64}$') {
        throw 'Installation receipt does not belong to this game directory.'
    }
    $monolith = $receipt.PSObject.Properties['mode'] -and $receipt.mode -cin @('monolith-world-setup', 'monolith-map-gate')
    $playback = $receipt.PSObject.Properties['playbackPayloadSha256']
    if ($playback -and ($receipt.mode -cne 'monolith-world-setup' -or $playback.Value -cnotmatch '^[a-f0-9]{64}$')) {
        throw 'Invalid playback payload ownership receipt.'
    }
    $receipt.files = @(Read-FileRows $receipt.files -Owned -Monolith:$monolith -PlaybackPayload:([bool]$playback))
    return $receipt
}

function Assert-DestinationVacant {
    foreach ($path in @($installedData, $installedEntry)) {
        if (Get-SafeItem $path) { throw "Existing unowned RichAudio destination conflicts with setup: '$path'." }
    }
}

function Get-CandidatePath([string]$ScriptsBase, $Row) {
    Join-Path $ScriptsBase $Row.file.Substring('scripts/'.Length)
}

function Assert-StagingPathLength($Rows, $WorldSidecar) {
    if ($PSVersionTable.PSEdition -ne 'Desktop') { return }
    if ($WorldSidecar) { $Rows = @($Rows) + @($WorldSidecar.row) }
    # The temporary directory has the longest prefix used by a new install.
    # Count it without asking the Windows provider to resolve an overlong path.
    $prefix = $game + '\' + $stagingNamePrefix + ('0' * $stagingIdLength) + '\stage\'
    foreach ($row in $Rows) {
        $target = $prefix + $row.file.Substring('scripts/'.Length).Replace('/', '\')
        if ($target.Length -ge 260 -or $target.LastIndexOf('\') -gt 248) {
            throw "The staging path for '$($row.file)' is too long for Windows PowerShell 5.1. Choose a shorter game directory path or run Setup.ps1 with PowerShell 7."
        }
    }
}

function Write-Receipt([string]$Path, $Receipt) {
    $bytes = [Text.Encoding]::UTF8.GetBytes(($Receipt | ConvertTo-Json -Depth 6))
    $stream = [IO.File]::Open($Path, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
    try { $stream.Write($bytes, 0, $bytes.Length); $stream.Flush($true) }
    finally { $stream.Dispose() }
}

function Remove-EmptyFolder([string]$Path) {
    $item = Get-SafeItem $Path
    if ($item -and $item.PSIsContainer -and @(Get-ChildItem -LiteralPath $Path -Force).Count -eq 0) {
        [IO.Directory]::Delete($Path)
    }
}

function Get-ContainingFolders([string]$Base, [string[]]$Paths) {
    $folders = @{}
    foreach ($path in $Paths) {
        $folder = [IO.Path]::GetDirectoryName($path)
        while ($folder -ine $Base) {
            $folders[$folder] = $true
            $folder = [IO.Path]::GetDirectoryName($folder)
        }
    }
    $folders.Keys | Sort-Object Length -Descending
}

function Assert-ManagedTree([string]$Root, $Rows) {
    $plainRoot = Get-SafeItem $Root
    if (!$plainRoot -or !$plainRoot.PSIsContainer) { throw "Managed payload folder is missing: '$Root'." }
    $expected = @{}
    $paths = @($Rows | Where-Object file -INE "scripts/$entryName" | ForEach-Object {
        Join-Path $Root $_.file.Substring('scripts/RichAudio/'.Length)
    })
    foreach ($path in $paths) { $expected[$path] = $false }
    foreach ($path in Get-ContainingFolders $Root $paths) { $expected[$path] = $true }
    $pending = [Collections.Generic.Stack[string]]::new()
    $pending.Push($Root)
    while ($pending.Count -gt 0) {
        foreach ($item in Get-ChildItem -LiteralPath ($pending.Pop()) -Force) {
            if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
                throw "Link or reparse point at '$($item.FullName)'."
            }
            if (!$expected.ContainsKey($item.FullName) -or $expected[$item.FullName] -ne $item.PSIsContainer) {
                throw "Unowned or extra item in the managed payload: '$($item.FullName)'."
            }
            if ($item.PSIsContainer) { $pending.Push($item.FullName) }
        }
    }
}

function Assert-PayloadContainer([string]$Root, [string[]]$Allowed) {
    $item = Get-SafeItem $Root
    if (!$item -and $Allowed.Count -eq 0) { return }
    if (!$item -or !$item.PSIsContainer) { throw "Expected a managed payload directory at '$Root'." }
    foreach ($child in Get-ChildItem -LiteralPath $Root -Force) {
        if (($child.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
            throw "Link or reparse point at '$($child.FullName)'."
        }
        if ($child.Name -notin $Allowed) { throw "Unowned or extra item at '$($child.FullName)'." }
    }
}

function New-Transaction($Manifest, $WorldSidecar) {
    # Staging stays on the same volume and outside the SHVDNE script scan.
    $pending = Join-Path $game ($stagingNamePrefix + [guid]::NewGuid().ToString('N').Substring(0, $stagingIdLength))
    $pendingStage = Join-Path $pending 'stage'
    $pendingReceipt = Join-Path $pending 'receipt.json'
    $copied = [Collections.Generic.List[object]]::new()
    $created = [Collections.Generic.List[object]]::new()
    $receiptId = $null
    if (Get-SafeItem $pending) { throw 'Staging path already exists.' }
    [IO.Directory]::CreateDirectory($pendingStage) | Out-Null
    try {
        $rows = @($Manifest.data.files)
        if ($WorldSidecar) { $rows += $WorldSidecar.row }
        foreach ($row in $rows) {
            $generated = $WorldSidecar -and $row.file -ieq $worldSidecarPath
            $target = Get-CandidatePath $pendingStage $row
            $null = Get-SafeItem $target
            [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($target)) | Out-Null
            $inputStream = if ($generated) { [IO.MemoryStream]::new($WorldSidecar.contents, $false) } else {
                [IO.File]::Open((Join-Path $PSScriptRoot $row.file), [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
            }
            try {
                if (!$generated) { $null = [RichAudioQualification.FileIdentity]::Read($inputStream.SafeFileHandle) }
                $outputStream = [IO.File]::Open($target, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
                try {
                    $created.Add([pscustomobject]@{ path = $target; id = [RichAudioQualification.FileIdentity]::Read($outputStream.SafeFileHandle) })
                    $inputStream.CopyTo($outputStream)
                    $outputStream.Flush($true)
                }
                finally { $outputStream.Dispose() }
            } finally { $inputStream.Dispose() }
            $stamp = Assert-Stamp $target $row -Payload
            $copied.Add([pscustomobject]@{ file = $row.file; id = $stamp.id; sha256 = $stamp.sha256; bytes = $stamp.bytes })
        }
        $receipt = [pscustomobject]@{
            schema = 1; gameRoot = $game; version = $Manifest.data.version; mode = $Manifest.data.mode
            manifestSha256 = $Manifest.sha256; files = $copied.ToArray()
        }
        if ($Manifest.data.PSObject.Properties['playbackPayloadSha256']) {
            $receipt | Add-Member NoteProperty playbackPayloadSha256 $Manifest.data.playbackPayloadSha256
        }
        Write-Receipt $pendingReceipt $receipt
        $receiptId = (Get-Stamp $pendingReceipt).id
        [IO.Directory]::Move($pending, $transaction)
        return $receipt
    } catch {
        foreach ($owned in $created) {
            if (Get-SafeItem $owned.path) { [RichAudioQualification.FileIdentity]::Remove($owned.path, $owned.id, $null, 0) }
        }
        if ($receiptId -and (Get-SafeItem $pendingReceipt)) {
            [RichAudioQualification.FileIdentity]::Remove($pendingReceipt, $receiptId, $null, 0)
        }
        foreach ($folder in Get-ContainingFolders $pendingStage @($created | ForEach-Object path)) { Remove-EmptyFolder $folder }
        Remove-EmptyFolder $pendingStage
        Remove-EmptyFolder $pending
        throw
    }
}

function Get-PromotionState($Receipt) {
    $hasData = [bool](Get-SafeItem $installedData)
    $hasStageData = [bool](Get-SafeItem $stagedData)
    $hasEntry = [bool](Get-SafeItem $installedEntry)
    $hasStageEntry = [bool](Get-SafeItem $stagedEntry)
    if ($hasData -eq $hasStageData -or $hasEntry -eq $hasStageEntry -or ($hasEntry -and !$hasData)) {
        throw 'Installation receipt paths conflict or are incomplete. Run Uninstall to remove verified owned files first.'
    }
    foreach ($row in $Receipt.files) {
        $isEntry = $row.file -ieq "scripts/$entryName"
        $base = if (($isEntry -and $hasEntry) -or (!$isEntry -and $hasData)) { $scripts } else { $stage }
        $null = Assert-Stamp (Get-CandidatePath $base $row) $row -Payload -Owned
    }
    $dataRoot = if ($hasData) { $installedData } else { $stagedData }
    Assert-ManagedTree $dataRoot $Receipt.files
    $stageChildren = @()
    if ($hasStageData) { $stageChildren += 'RichAudio' }
    if ($hasStageEntry) { $stageChildren += $entryName }
    Assert-PayloadContainer $stage $stageChildren
    Assert-PayloadContainer $transaction @('stage', 'receipt.json')
    [pscustomobject]@{ data = $hasData; entry = $hasEntry }
}

function Remove-OwnedAt([string]$Path, $Row) {
    $item = Get-SafeItem $Path
    if (!$item) { return }
    [RichAudioQualification.FileIdentity]::Remove($Path, $Row.id, $Row.sha256, $Row.bytes)
}

function Remove-Installation($Receipt) {
    Assert-GameStopped
    $entryRow = $Receipt.files | Where-Object file -IEQ "scripts/$entryName"
    Remove-OwnedAt $installedEntry $entryRow
    $problems = [Collections.Generic.List[string]]::new()
    $remaining = $Receipt.files | Where-Object file -INE "scripts/$entryName"
    foreach ($base in @($scripts, $stage)) {
        $paths = @($remaining | ForEach-Object { Get-CandidatePath $base $_ })
        foreach ($row in $remaining) {
            $path = Get-CandidatePath $base $row
            try { Remove-OwnedAt $path $row }
            catch { $problems.Add($_.Exception.Message) }
        }
        foreach ($folder in Get-ContainingFolders $base $paths) {
            try { Remove-EmptyFolder $folder }
            catch { $problems.Add($_.Exception.Message) }
        }
    }
    try {
        Remove-OwnedAt $stagedEntry $entryRow
        Remove-EmptyFolder $stage
    } catch { $problems.Add($_.Exception.Message) }
    foreach ($path in @($installedData, $stage)) {
        try {
            if (Get-SafeItem $path) { $problems.Add("Remaining unowned files at '$path'.") }
        } catch { $problems.Add($_.Exception.Message) }
    }
    if ($problems.Count -gt 0) {
        throw ("Preserved modified, unowned, or inaccessible files. Retained the installation receipt." + [Environment]::NewLine +
            ($problems -join [Environment]::NewLine))
    }
    $leftover = @(Get-ChildItem -LiteralPath $transaction -Force | Where-Object Name -INE 'receipt.json')
    if ($leftover.Count -gt 0) { throw 'Preserved unowned files in the installation receipt directory.' }
    $retired = Join-Path $game ('.richaudio-removed-' + [guid]::NewGuid().ToString('N').Substring(0, 12))
    $receiptPath = Join-Path $transaction 'receipt.json'
    $stamp = Get-Stamp $receiptPath
    [IO.Directory]::Move($transaction, $retired)
    [RichAudioQualification.FileIdentity]::Remove((Join-Path $retired 'receipt.json'), $stamp.id, $stamp.sha256, $stamp.bytes)
    Remove-EmptyFolder $retired
}

$game = [IO.Path]::GetFullPath($GameRoot).TrimEnd('\')
$rootItem = Get-SafeItem $game
if (!$rootItem -or !$rootItem.PSIsContainer) { throw 'Select an existing local GTA V Enhanced directory.' }
$game = $rootItem.FullName.TrimEnd('\')
if ($game -notmatch '^[A-Za-z]:\\.+') { throw 'Select a GTA V Enhanced folder beneath the drive root.' }
$scripts = Join-Path $game 'scripts'
$installedData = Join-Path $scripts 'RichAudio'
$installedEntry = Join-Path $scripts $entryName
$transaction = Join-Path $game $transactionName
$stage = Join-Path $transaction 'stage'
$stagedData = Join-Path $stage 'RichAudio'
$stagedEntry = Join-Path $stage $entryName
$packageRoot = [IO.Path]::GetFullPath($PSScriptRoot).TrimEnd('\')
if ($packageRoot -ieq $game -or $packageRoot.StartsWith($game + '\', [StringComparison]::OrdinalIgnoreCase)) {
    throw 'Extract the qualification package outside the game directory.'
}
$sha = [Security.Cryptography.SHA256]::Create()
try { $lockId = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($game.ToUpperInvariant()))).Replace('-', '') }
finally { $sha.Dispose() }
$mutex = [Threading.Mutex]::new($false, "Global\RichAudioQualification-$lockId")
$held = $false
try {
    try { $held = $mutex.WaitOne(0) }
    catch [Threading.AbandonedMutexException] { $held = $true }
    if (!$held) { throw 'Another RichAudio setup operation is active for this game directory.' }
    $null = Get-SafeItem $scripts
    $transactionItem = Get-SafeItem $transaction
    if ($transactionItem -and !$transactionItem.PSIsContainer) { throw 'Unowned installation receipt path conflict.' }
    if ($Action -eq 'Uninstall') {
        Assert-GameStopped
        if (!$transactionItem) {
            Assert-DestinationVacant
            Write-Output 'No RichAudio qualification installation to remove.'
            return
        }
        Remove-Installation (Read-Receipt)
        Write-Output 'Removed owned RichAudio qualification files.'
        return
    }
    Assert-GameStopped -RphOnly:($Action -eq 'Preflight')
    Assert-NoConflicts
    $manifest = Read-Manifest
    Assert-Prerequisites $manifest.data
    Assert-PackageFiles $manifest.data.files
    $worldSidecar = Get-WorldSidecar $manifest.data
    if ($transactionItem) {
        $receipt = Read-Receipt
        if ($receipt.manifestSha256 -ne $manifest.sha256) {
            throw 'A different qualification package owns the current installation. Run Uninstall first.'
        }
        if ($worldSidecar) {
            $bound = @($receipt.files | Where-Object file -IEQ $worldSidecarPath)
            if ($bound.Count -ne 1 -or $bound[0].sha256 -cne $worldSidecar.row.sha256) {
                throw 'A different world workspace or dependency path owns the current installation. Run Uninstall first.'
            }
        }
        $state = Get-PromotionState $receipt
    } else {
        Assert-DestinationVacant
        Assert-StagingPathLength $manifest.data.files $worldSidecar
    }
    if ($Action -eq 'Preflight') {
        Write-Output "Preflight passed for RichAudio $($manifest.data.version) and GTA V Enhanced $gameVersion."
        return
    }
    if (!$transactionItem) {
        Assert-GameStopped
        [IO.Directory]::CreateDirectory($scripts) | Out-Null
        $receipt = New-Transaction $manifest $worldSidecar
        $state = Get-PromotionState $receipt
    }
    try {
        if (!$state.data) {
            Assert-GameStopped
            $null = Get-SafeItem $installedData
            [IO.Directory]::Move($stagedData, $installedData)
        }
        if (!$state.entry) {
            Assert-GameStopped
            $null = Get-SafeItem $installedEntry
            [IO.File]::Move($stagedEntry, $installedEntry)
        }
        $null = Get-PromotionState $receipt
    } catch {
        $installError = $_.Exception.Message
        try { Remove-Installation $receipt }
        catch { throw ("Install failed: $installError" + [Environment]::NewLine + "Rollback stopped: $($_.Exception.Message)") }
        throw "Install failed and the owned files were removed: $installError"
    }
    Write-Output "RichAudio qualification $($manifest.data.version) is installed."
} finally {
    if ($held) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
