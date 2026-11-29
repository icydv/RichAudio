#requires -Version 7.0
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$PackageRoot,
    [Parameter(Mandatory)][string]$ApiPath
)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$package = (Get-Item -LiteralPath $PackageRoot).FullName
$api = (Get-Item -LiteralPath $ApiPath).FullName
if ((Get-FileHash -LiteralPath $api).Hash -cne '1E4D0BC4D34D05A6038FC87EEDE492D3DC4265522DE473EC19CDF6746B5B0E48') {
    throw 'Use the authentic pinned SHVDNE API3.'
}
if (!$package.StartsWith((Join-Path $repo '.local') + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
    throw 'Use a privately staged package, not an installed game.'
}
$output = Join-Path $repo ('.local/shvdne-discovery-' + [Guid]::NewGuid().ToString('N').Substring(0, 12))
. (Join-Path $PSScriptRoot 'Shvdne-MonolithAssets.ps1')
Assert-ShvdneMonolithPlainPath $package
Assert-ShvdneMonolithPlainPath $output
$sealed = Join-Path $package 'scripts/RichAudio.Shvdne.dll'
$sealedHash = (Get-FileHash -LiteralPath $sealed).Hash
$descriptor = Join-Path $package 'scripts/RichAudio/package.json'
$complete = Join-Path $output 'complete'
$missing = Join-Path $output 'missing'
foreach ($copy in @($complete, $missing)) {
    $integration = Join-Path $copy 'RichAudio'
    [IO.Directory]::CreateDirectory($integration) | Out-Null
    [IO.File]::Copy($sealed, (Join-Path $copy 'RichAudio.Shvdne.dll'))
    [IO.File]::Copy($descriptor, (Join-Path $integration 'package.json'))
}
$assets = Join-Path $package 'scripts/RichAudio/monolith'
Assert-ShvdneMonolithPlainPath $assets
foreach ($member in Get-ChildItem -LiteralPath $assets -Recurse -File) {
    Assert-ShvdneMonolithPlainPath $member.FullName
    $relative = [IO.Path]::GetRelativePath($assets, $member.FullName)
    $target = Join-Path $complete ('RichAudio/monolith/' + $relative)
    [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($target)) | Out-Null
    [IO.File]::Copy($member.FullName, $target)
}
foreach ($copy in @($complete, $missing)) {
    if ((Get-FileHash -LiteralPath (Join-Path $copy 'RichAudio.Shvdne.dll')).Hash -cne $sealedHash) {
        throw 'The staged discovery entry differs from the package.'
    }
}
$compiler = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
$binary = Join-Path $output 'RichAudio.Shvdne.Discovery.Tests.exe'
& $compiler /nologo /optimize+ /warnaserror+ /platform:x64 /langversion:5 ('/out:'+$binary) (Join-Path $repo 'tests/host/TestShvdneDiscovery.cs')
if ($LASTEXITCODE -ne 0) { throw 'SHVDNE discovery fixture compilation failed.' }
& $binary $complete $missing $api
if ($LASTEXITCODE -ne 0) { throw "SHVDNE discovery failed for $sealedHash. Evidence: $output" }
Write-Output "PASS SHVDNE discovery fixture for $sealedHash. Evidence: $output"
