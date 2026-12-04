#requires -Version 7.0
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$ApiPath,
    [Parameter(Mandatory)][string]$NodeExecutable,
    [Parameter(Mandatory)][string]$NodeLicense,
    [string]$BuildReceipt,
    [switch]$StageOnly,
    [switch]$WorldPreparationObservation
)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$api = (Get-Item -LiteralPath $ApiPath).FullName
$node = (Get-Item -LiteralPath $NodeExecutable).FullName
$license = (Get-Item -LiteralPath $NodeLicense).FullName
if ((Get-FileHash -LiteralPath $api).Hash -cne '1E4D0BC4D34D05A6038FC87EEDE492D3DC4265522DE473EC19CDF6746B5B0E48' -or
    [IO.Path]::GetFileName($api) -ine 'ScriptHookVDotNet3.dll') {
    throw 'The authentic pinned SHVDNE 1.1.0.6 API3 is required.'
}

if (!$BuildReceipt) {
    $buildOutput = @(& (Join-Path $PSScriptRoot 'Build-Shvdne.ps1') -ApiPath $api)
    $BuildReceipt = Join-Path $buildOutput[-1] 'build-receipt.json'
}
$receipt = Get-Content -LiteralPath $BuildReceipt -Raw | ConvertFrom-Json
$adapter = Join-Path ([IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($BuildReceipt))) 'RichAudio.Shvdne.dll'
$adapterPin = @($receipt.outputs | Where-Object file -CEQ 'RichAudio.Shvdne.dll')
if ($receipt.baseCommit -cne (& git -C $repo rev-parse HEAD) -or $receipt.probe -or $adapterPin.Count -ne 1 -or
    (Get-FileHash -LiteralPath $adapter).Hash -ine $adapterPin[0].sha256) {
    throw 'Use the ordinary SHVDNE build receipt for this checkout.'
}
foreach ($source in $receipt.sources) {
    $file = [IO.Path]::GetFullPath((Join-Path $repo $source.path))
    if (!$file.StartsWith($repo + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase) -or
        (Get-FileHash -LiteralPath $file).Hash -ine $source.sha256) {
        throw 'A source input differs from the selected SHVDNE build.'
    }
}

$output = Join-Path $repo ('.local/migration-shvdne-01/normal-gameplay-' + [Guid]::NewGuid().ToString('N'))
for ($parent = $output; $parent; $parent = [IO.Path]::GetDirectoryName($parent)) {
    if ((Test-Path -LiteralPath $parent) -and ((Get-Item -LiteralPath $parent -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'Linked rehearsal path refused.'
    }
}
$game = Join-Path $output 'authored-game'
[IO.Directory]::CreateDirectory($game) | Out-Null
# The real normal owner verifies this name, file version, hash and process
# image. This is an authored test executable only, under the private output.
$owner = Join-Path $game 'GTA5_Enhanced.exe'
$compiler = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
$driver = Join-Path $repo 'tests/host/TestShvdneNormalGameplay.cs'
& $compiler /nologo /optimize+ /warnaserror+ /langversion:5 /platform:x64 /r:System.Web.Extensions.dll ('/r:' + $adapter) ('/out:' + $owner) $driver
if ($LASTEXITCODE -ne 0) { throw 'Authored SHVDNE rehearsal driver compilation failed.' }

$isolated = @('NODE_OPTIONS', 'NODE_PATH', 'NODE_V8_COVERAGE', 'RICHAUDIO_CLOCKED_FLEET_EVIDENCE02', 'RICHAUDIO_CLOCKED_CAPTURE_FRAMES',
    'RICHAUDIO_CLOCKED_PCM_WITNESS', 'RICHAUDIO_CLOCKED_FLEET_CALLBACK_FRAMES')
$incoming = @{}
foreach ($name in $isolated) {
    $incoming[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
    [Environment]::SetEnvironmentVariable($name, $null, 'Process')
}
try {
    $retained = Join-Path $output 'authored-retained'
    $mode = @()
    if ($WorldPreparationObservation) { $mode = @('--world-preparation-observation') }
    & $node (Join-Path $repo 'tests/fixtures/PrepareShvdneNormalGameplay.mjs') $retained $owner $node $license @mode
    if ($LASTEXITCODE -ne 0) { throw 'Authored normal package fixture preparation failed.' }
    $package = & (Join-Path $PSScriptRoot 'Package-Shvdne.ps1') -BuildReceipt $BuildReceipt -RetainedManifest (Join-Path $retained 'playable.json')
    Copy-Item -LiteralPath (Join-Path $package 'scripts') -Destination $game -Recurse
    $packageReceipt = Get-Content -LiteralPath (Join-Path $package 'package-receipt.json') -Raw | ConvertFrom-Json
    foreach ($pin in $packageReceipt.files | Where-Object file -Like 'scripts/*') {
        if ((Get-FileHash -LiteralPath (Join-Path $game $pin.file)).Hash -ine $pin.sha256) {
            throw 'A staged script or asset differs from the package receipt.'
        }
    }
    if ($WorldPreparationObservation) {
        [IO.File]::Copy((Join-Path $output 'authored-world-warmup.json'), (Join-Path $game 'scripts/RichAudio/world-warmup.json'))
    }
    if (!$StageOnly) {
        & $owner $api @mode
        if ($LASTEXITCODE -ne 0) { throw ('SHVDNE normal device-free rehearsal failed. Evidence: ' + $output) }
    }
    Write-Output $output
} finally {
    foreach ($name in $isolated) { [Environment]::SetEnvironmentVariable($name, $incoming[$name], 'Process') }
}
