[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$output = Join-Path $repo ('.local/shvdne-menu-fixture-' + [Guid]::NewGuid().ToString('N'))
[IO.Directory]::CreateDirectory($output) | Out-Null
$compiler = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
$sources = @(Get-ChildItem -LiteralPath (Join-Path $repo 'src/acoustics/settings/InGame') -Filter '*.cs' | ForEach-Object FullName)
$sources += @(
    'src/acoustics/bridge/Shvdne/ShvdneMenu.cs'
    'src/acoustics/bridge/Shvdne/IMonolithPresenter.cs'
    'src/acoustics/host/Windows/AcousticSettings.cs'
    'src/acoustics/host/Windows/InGameSettingsBridge.cs'
    'src/acoustics/host/Windows/InGameRecordingBridge.cs'
    'src/acoustics/host/Windows/MenuDiagnostic.cs'
    'tests/menu/TestShvdneMenu.cs'
) | ForEach-Object { Join-Path $repo $_ }
$fixture = Join-Path $output 'RichAudio.Shvdne.Menu.Tests.exe'
& $compiler /nologo /optimize+ /warnaserror+ /platform:x64 /langversion:5 /r:System.Web.Extensions.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll ('/out:' + $fixture) @sources
if ($LASTEXITCODE -ne 0) { throw 'SHVDNE menu fixture compilation failed.' }
& $fixture $output
if ($LASTEXITCODE -ne 0) { throw 'SHVDNE menu fixture failed.' }
