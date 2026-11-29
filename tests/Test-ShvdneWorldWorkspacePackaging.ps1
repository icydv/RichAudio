#requires -Version 7.0
# Authored identities only. The production sidecar reader runs without starting a worker.
param([Parameter(Mandatory)][string]$BuildReceipt)
$ErrorActionPreference='Stop'
$repo=Split-Path $PSScriptRoot -Parent
$root=Join-Path $repo ('.local/migration-shvdne-01/world-package-fixture-'+[guid]::NewGuid().ToString('N').Substring(0,8))
$retained=Join-Path $root 'retained'
$game=Join-Path $root 'game'
$parser=Join-Path $root 'parser'
$powerPath=(Get-Process -Id $PID).Path
function Hash([string]$File){(Get-FileHash -LiteralPath $File).Hash.ToLowerInvariant()}
function Check([bool]$Condition,[string]$Message){if(!$Condition){throw $Message}}
function Put([string]$Root,[string]$Relative,[string]$Text){
    $file=Join-Path $Root $Relative
    [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($file))|Out-Null
    [IO.File]::WriteAllText($file,$Text)
    $file
}
$gameExe=Put $game 'GTA5_Enhanced.exe' 'inert authored game identity'
$known=@(
    'tools/Prepare-InstalledAudioWorld.ps1'
    'tools/Build-InstalledAcousticCatalog.ps1'
    'tools/Resolve-InstalledGameCache.ps1'
    'tools/Export-InstalledCollision.ps1'
    'tools/Prepare-InstalledCollisionWorld.ps1'
    'src/acoustics/startup/InstalledCatalog.psm1'
    'src/acoustics/startup/CatalogLifecycle.psm1'
    'src/acoustics/startup/CodeWalkerInitialization01.psm1'
    'src/acoustics/startup/CodeWalkerPlacementCompletion01.psm1'
    'src/acoustics/integration/PreparationCoordinator.psm1'
    'src/acoustics/world/CodeWalkerCollisionAdapter.cs'
    'src/acoustics/world/world-warmup.mjs'
    'src/acoustics/world/convert-collision.mjs'
    'tools/playable/WorldPreparation01.psm1'
    'third_party/codewalker08/SharpDX.LICENSE'
    'runtime/node.exe'
)
$deps=@(foreach($name in @('CodeWalker.Core.dll','SharpDX.dll','SharpDX.Mathematics.dll')){
    $file=Put $parser $name "inert $name"
    @{file=$name;sha256=Hash $file;bytes=(Get-Item -LiteralPath $file).Length}
})
$sources=@(foreach($name in $known+@('runtime/NODE-LICENSE.txt')){
    $file=Put $retained $name "authored $name, never executed"
    @{file=$name;sha256=Hash $file}
})
$null=Put $retained '.local/plugin-world-warmup/geometry/summary.json' '{"State":"ready"}'
$manifest=[ordered]@{
    schema=1;gameVersion='1.0.1158.16';featureProfile='STREET-01';latencyProfile='street-01';continuityPolicy='camera-source-01'
    gameExecutable=$gameExe;gameSha256=Hash $gameExe
    acousticWorld=@{cacheRoot='.local/plugin-world-warmup'}
    eligible=@(@{model=4180675781L;context='player'})
    bindings=$sources+@(@{file='sources/player/private-decoy.f32';sha256='0'*64})
    worldPreparation=@{
        schema=1;cacheRoot='.local/plugin-world-warmup';sourceFiles=$known;dependencies=$deps
        maximumSeconds=20;maximumStageSeconds=5;maximumMemoryMiB=256;maximumGeometryResources=8;maximumBatches=1;maximumTotalSeconds=20
    }
}
function Run-Package($Plan,[string]$Name,[string]$ManifestPin='', [string]$PowerPin=''){
    $path=Put $retained 'playable.json' ($Plan|ConvertTo-Json -Depth 10)
    if(!$ManifestPin){$ManifestPin=Hash $path}
    if(!$PowerPin){$PowerPin=Hash $powerPath}
    $parameters=@{
        BuildReceipt=$BuildReceipt;OutputRoot=(Join-Path $root $Name);WorldPreparationManifest=$path
        WorldPreparationManifestSha256=$ManifestPin;WorldCodeWalkerRoot=$parser;WorldPowerShellPath=$powerPath;WorldPowerShellSha256=$PowerPin
    }
    & (Join-Path $repo 'tools/Package-Shvdne.ps1') @parameters
}
function Reject([string]$Name,[string]$Expected,[scriptblock]$Run){
    $refusal=$null
    try{& $Run|Out-Null}catch{$refusal=$_.Exception.Message}
    Check ($refusal -match $Expected) "Expected $Name refusal, got '$refusal'."
    Check (!(Test-Path -LiteralPath (Join-Path $root $Name))) "Rejected fixture wrote package output: $Name"
}
$package=Run-Package $manifest 'package'
$sidecar=Join-Path $package 'scripts/RichAudio/world-warmup.json'
$workspace=Join-Path $package 'world-workspace'
$driver=Join-Path $root 'SidecarReader.dll'
$compiler=Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
& $compiler /nologo /target:library /platform:x64 /langversion:5 /warnaserror+ /r:System.Runtime.Serialization.dll ('/out:'+$driver) (Join-Path $repo 'src/acoustics/integration/WorldWarmupSupervisor.cs')
if($LASTEXITCODE){throw 'Production sidecar reader fixture compilation failed.'}
$assembly=[Reflection.Assembly]::Load([IO.File]::ReadAllBytes($driver))
$reader=$assembly.GetType('RichAudio.Preparation.WorldWarmupSupervisor').GetMethod('ReadMapConfiguration',[Reflection.BindingFlags]'NonPublic,Static')
$readerInputs=[object[]]@($sidecar.PSObject.BaseObject,$gameExe.PSObject.BaseObject)
$config=$reader.Invoke($null,$readerInputs)
Check ($config.Enabled -and $config.WorkspaceRoot -ieq $workspace -and $config.OutputRoot -ieq ([IO.Path]::GetFullPath((Join-Path $workspace '.local/plugin-world-warmup')))) 'The production reader accepts the exact staged external workspace.'
Check ($config.Sources.Count -eq $known.Count -and $config.NodeSHA256 -ceq (Hash (Join-Path $retained 'runtime/node.exe'))) 'Only the declared worker sources and exact bound runtime supply the configuration.'
$actual=@(Get-ChildItem -LiteralPath $workspace -File -Recurse|ForEach-Object{[IO.Path]::GetRelativePath($workspace,$_.FullName).Replace('\','/')})
Check ($actual.Count -eq $known.Count+1 -and !(Compare-Object ($known+@('runtime/NODE-LICENSE.txt')) $actual -CaseSensitive)) 'Only the approved source and runtime closure was copied.'
Check (!(Test-Path -LiteralPath (Join-Path $workspace '.local'))) 'The workspace contains no generated cache or readiness claim.'
$integration=Get-Content -LiteralPath (Join-Path $package 'scripts/RichAudio/integration.json') -Raw|ConvertFrom-Json
Check (!$integration.enabled -and !$integration.worldWarmupEnabled) 'Staging keeps automatic launch disabled.'
Reject 'manifest-digest' 'manifest.*digest' {Run-Package $manifest 'manifest-digest' ('1'*64)}
Reject 'power-digest' 'PowerShell.*digest' {Run-Package $manifest 'power-digest' '' ('1'*64)}
$incomplete=$manifest|ConvertTo-Json -Depth 10|ConvertFrom-Json
$incomplete.worldPreparation.sourceFiles=@($known|Where-Object {$_ -cne 'src/acoustics/startup/CodeWalkerPlacementCompletion01.psm1'})
Reject 'missing-placement-module' 'source closure' {Run-Package $incomplete 'missing-placement-module'}
$extra=$manifest|ConvertTo-Json -Depth 10|ConvertFrom-Json
$cacheName='.local/plugin-world-warmup/geometry/summary.json'
$extra.worldPreparation.sourceFiles+=@($cacheName)
$extra.bindings+=@(@{file=$cacheName;sha256=Hash (Join-Path $retained $cacheName)})
Reject 'generated-cache-listed' 'source.*outside|source closure' {Run-Package $extra 'generated-cache-listed'}
'PASS exact external world workspace, sidecar reader, source closure and input refusal.'
