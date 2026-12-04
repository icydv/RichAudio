#requires -Version 7.0
[CmdletBinding()]
param([Parameter(Mandatory)][string]$BuildReceipt,[string]$RetainedManifest='',[string]$OutputRoot='',
    [string]$WorldPreparationManifest='', [string]$WorldPreparationManifestSha256='',
    [string]$WorldCodeWalkerRoot='', [string]$WorldPowerShellPath='', [string]$WorldPowerShellSha256='',
    [switch]$WorldInstaller, [switch]$MonolithMapGate, [switch]$PassiveSoundMap, [switch]$IndexStockPcm,
    [string]$GameSetupConfig='', [string[]]$GameSetupInputs=@(), [string]$GameSetupRuntimeRoot='',
    [ValidateSet('Automatic','Vanilla','Mods','Explicit')][string]$GameSetupProfile='Automatic', [string]$GameSetupStore='')
$ErrorActionPreference='Stop'
$repo=Split-Path -Parent $PSScriptRoot
. (Join-Path $PSScriptRoot 'Shvdne-GameSetup.ps1')
if ($GameSetupConfig -or $GameSetupInputs -or $GameSetupStore -or $GameSetupRuntimeRoot -or $GameSetupProfile -ne 'Automatic') {
    if (!$GameSetupConfig -or !$GameSetupRuntimeRoot) { throw 'Game setup requires both a configuration and the pinned Node runtime workspace.' }
    if ($WorldInstaller -or $MonolithMapGate) { throw 'The legacy map installer has a different fixed payload inventory.' }
}
if(($MonolithMapGate -and !$WorldInstaller) -or ($PassiveSoundMap -and !$MonolithMapGate)){
    throw 'Select the private world installer and Monolith map gate explicitly before adding passive SoundMap.'
}
function Hash([string]$p){(Get-FileHash -LiteralPath $p -Algorithm SHA256).Hash.ToLowerInvariant()}
function NoLinks([string]$p){for($at=[IO.Path]::GetFullPath($p);$at;$at=[IO.Path]::GetDirectoryName($at)){if((Test-Path -LiteralPath $at)-and((Get-Item -LiteralPath $at -Force).Attributes-band[IO.FileAttributes]::ReparsePoint)){throw 'Linked package path rejected.'}}}
function Inside([string]$root,[string]$relative){if([IO.Path]::IsPathRooted($relative)){throw 'Relative payload path required.'};$path=[IO.Path]::GetFullPath((Join-Path $root $relative));if(!$path.StartsWith($root.TrimEnd('\')+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Payload escaped package.'};NoLinks $path;return $path}
function CopyNew([string]$source,[string]$target){NoLinks $source;NoLinks $target;[IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($target))|Out-Null;[IO.File]::Copy($source,$target,$false)}
function WriteJson([string]$path,$value){$value|ConvertTo-Json -Depth 30|Set-Content -LiteralPath $path -Encoding utf8}
NoLinks $BuildReceipt
$build=Get-Content -LiteralPath $BuildReceipt -Raw|ConvertFrom-Json
if($build.kind-cne'MIGRATION-SHVDNE-01-offline-build'-or$build.apiSha256-cne'1e4d0bc4d34d05a6038fc87eede492d3dc4265522de473ec19cdf6746b5b0e48'){throw 'Migration build receipt required.'}
$built=[IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($BuildReceipt))
foreach($pin in $build.outputs){if((Hash (Inside $built $pin.file))-cne$pin.sha256){throw 'Build output differs.'}}
function VerifiedBinary([string]$name,[string]$declared){
    $pins=@($build.outputs|Where-Object {$_.file-ceq$name})
    if($pins.Count-ne1-or!$declared-or![IO.Path]::IsPathRooted($declared)){throw 'Exactly one bound build binary required.'}
    $expected=Inside $built $name
    if(![String]::Equals([IO.Path]::GetFullPath($declared),$expected,[StringComparison]::OrdinalIgnoreCase)){throw 'Declared build binary differs from verified output.'}
    if((Hash $expected)-cne$pins[0].sha256){throw 'Required build binary differs.'}
    return $expected
}
$verifiedIntegration=VerifiedBinary 'RichAudio.Shvdne.dll' $build.integration
$verifiedHost=VerifiedBinary 'RichAudio.Acoustics.Host.exe' $build.host
$monolithSourceCommit=if($build.PSObject.Properties['monolithSourceCommit']){$build.monolithSourceCommit}else{$null}
$monolithPins=@($build.outputs | Where-Object file -CLike 'monolith/*')
if($monolithSourceCommit){
    . (Join-Path $PSScriptRoot 'Shvdne-MonolithAssets.ps1')
    $expectedMonolith=@(Get-ShvdneMonolithFiles | ForEach-Object {'monolith/'+$_})
    if($monolithSourceCommit -cne $shvdneMonolithSource -or $monolithPins.Count -ne $expectedMonolith.Count -or
       (Compare-Object -ReferenceObject $expectedMonolith -DifferenceObject @($monolithPins.file) -CaseSensitive)){
        throw 'Monolith output files differ from the reviewed renderer and dependency set.'
    }
}elseif($monolithPins.Count){throw 'Monolith outputs require the reviewed renderer source identity.'}
$configPath=Join-Path $repo 'config/shvdne/integration.json'
$configPins=@($build.sources|Where-Object {$_.path-ceq'config/shvdne/integration.json'})
if($configPins.Count-ne1-or(Hash $configPath)-cne$configPins[0].sha256){throw 'Integration configuration differs from the build-bound source.'}
$candidateConfig=Get-Content -LiteralPath $configPath -Raw|ConvertFrom-Json
if($candidateConfig.schema-ne1){throw 'Schema-1 disabled candidate configuration required.'}
foreach($flag in @('enabled','allowMemoryTelemetry','useEnhancedNativeTelemetry','hostEnabled','soundMapEnabled','worldWarmupEnabled')){
    if($candidateConfig.$flag-isnot[bool]-or$candidateConfig.$flag){throw 'Only a disabled observation/host candidate can be packaged.'}
}
if(!$OutputRoot){$OutputRoot=Join-Path $repo ('.local/migration-shvdne-01/package-'+[Guid]::NewGuid().ToString('N'))}
$output=[IO.Path]::GetFullPath($OutputRoot);$allowed=[IO.Path]::GetFullPath((Join-Path $repo '.local/migration-shvdne-01'))+'\'
if(!$output.StartsWith($allowed,[StringComparison]::OrdinalIgnoreCase)-or(Test-Path -LiteralPath $output)){throw 'Fresh private migration package required; game installation is never written.'}
NoLinks $output
$worldPlan=$null;$worldStaging=$null
if($WorldPreparationManifest -or $WorldPreparationManifestSha256 -or $WorldCodeWalkerRoot -or $WorldPowerShellPath -or $WorldPowerShellSha256){
    Import-Module (Join-Path $PSScriptRoot 'playable/WorldPreparation01.psm1') -Force
    . (Join-Path $PSScriptRoot 'Shvdne-WorldWorkspace.ps1')
    $worldPlan=Get-ShvdneWorldWorkspacePlan $WorldPreparationManifest $WorldPreparationManifestSha256 $WorldCodeWalkerRoot $WorldPowerShellPath $WorldPowerShellSha256 $output
}
if($WorldInstaller -and (!$worldPlan -or !$monolithSourceCommit -or ($MonolithMapGate -and $RetainedManifest))){
    throw 'The dormant world installer requires a Monolith build and its world plan.'
}
if($WorldInstaller){
    $qualification=Join-Path $PSScriptRoot 'qualification'
    $prerequisites=Get-Content -LiteralPath (Join-Path $qualification 'prerequisites.json') -Raw|ConvertFrom-Json
    $pinnedGame=$prerequisites.files|Where-Object file -CEQ 'GTA5_Enhanced.exe'
    if($worldPlan.manifest.gameSha256 -ine $pinnedGame.sha256){throw 'The world installer must target the exact reviewed Enhanced executable.'}
}
if($MonolithMapGate){
    if($build.probe -or $build.baseCommit -cne (& git -C $repo rev-parse HEAD)){
        throw 'The private Monolith map gate requires a current source-bound build without a profile probe.'
    }
    foreach($pin in $build.sources){
        if((Hash (Inside $repo $pin.path)) -cne $pin.sha256){throw 'The private Monolith map gate build source differs.'}
    }
    $gateHelper='MonolithMapGate01.psm1'
    Import-Module (Join-Path $qualification $gateHelper) -Force
    foreach($pin in Get-MonolithMapGateRuntimePins01){
        $source=@($worldPlan.pins|Where-Object file -CEQ $pin.file)
        if($source.Count -ne 1 -or $source[0].sha256 -cne $pin.sha256){
            throw 'The private map gate needs the approved Node executable and licence in its world workspace.'
        }
    }
    $candidateConfig.enabled=$true
    $candidateConfig.soundMapEnabled=[bool]$PassiveSoundMap
}
$old=$null;$retainedHash=$null
if($RetainedManifest){
    NoLinks $RetainedManifest;$RetainedManifest=[IO.Path]::GetFullPath($RetainedManifest);$retainedHash=Hash $RetainedManifest
    $old=Get-Content -LiteralPath $RetainedManifest -Raw|ConvertFrom-Json
    if($old.stockPcmBindingMode){
        if($old.stockPcmBindingMode -cne 'role-manifests-01'){throw 'Unknown retained PCM binding mode.'}
        $IndexStockPcm=$true
        $expanded=& (Get-Command node.exe -CommandType Application|Select-Object -First 1).Source (Join-Path $PSScriptRoot 'stock-pcm-package.mjs') $RetainedManifest --expand
        if($LASTEXITCODE -ne 0){throw 'Retained PCM inventory could not be expanded.'}
        $old.bindings=@($expanded|ConvertFrom-Json)
    }
    $inputLimit=if($IndexStockPcm){12288}else{512}
    if($old.schema-ne1-or$old.gameVersion-cne'1.0.1158.16'-or$old.demoProfile-or$old.bindings.Count-gt$inputLimit){throw 'Normal production manifest required; sealed demo packages cannot be converted.'}
    if($IndexStockPcm -and (!$old.fleetPlayerResidency -or $old.vehicleSourcePolicy -cne 'catalogue-fleet-01' -or
        $old.fleetSourceAdmission -cne 'prepared-only' -or $old.outputSink -cne 'environment-observation')){throw 'Indexed stock PCM requires bounded device-free fleet residency.'}
    $oldRoot=[IO.Path]::GetDirectoryName($RetainedManifest)
    foreach($pin in $old.bindings){$source=Inside $oldRoot $pin.file;if((Hash $source)-cne$pin.sha256){throw ('Retained input differs: '+$pin.file)}}
    if($WorldInstaller -and ($old.gameSha256 -cne $worldPlan.manifest.gameSha256 -or
        !$old.gameExecutable -or ![IO.Path]::IsPathRooted($old.gameExecutable) -or
        [IO.Path]::GetFullPath($old.gameExecutable) -ine [IO.Path]::GetFullPath($worldPlan.manifest.gameExecutable) -or
        $old.latencyProfile -cne 'street-01' -or $old.continuityPolicy -cne 'camera-source-01' -or
        $old.outputSink -cne 'environment-observation' -or $old.worldPreparationObservation -isnot [bool] -or
        !$old.worldPreparationObservation -or $old.acousticWorld -or $old.transportValidationOnly -or
        $old.clockedFleetEvidence02 -or $old.powertrainVoice -or $old.powertrainVoicing -or $old.powertrainWorld -or
        $old.operatingControlFeed -or $old.retainedQualification01 -or $build.probe)){
        throw 'The portable playback payload requires exact normal world preparation with a device-free sink.'
    }
}
$scripts=Join-Path $output 'scripts';$integration=Join-Path $scripts 'RichAudio';$payload=Join-Path $integration 'payload'
[IO.Directory]::CreateDirectory($payload)|Out-Null
CopyNew $verifiedIntegration (Join-Path $scripts 'RichAudio.Shvdne.dll')
if($MonolithMapGate){
    WriteJson (Join-Path $integration 'integration.json') $candidateConfig
    [IO.File]::WriteAllText((Join-Path $payload 'README.txt'),'Private settings workspace for the Monolith map setup gate.')
}else{CopyNew $configPath (Join-Path $integration 'integration.json')}
foreach($pin in $monolithPins){
    $target=Inside $integration $pin.file
    CopyNew (Inside $built $pin.file) $target
    if((Hash $target)-cne$pin.sha256){throw 'Copied Monolith dependency differs from the build receipt.'}
}
$manifest=$null
if($old){
    foreach($pin in $old.bindings){
        if($pin.file.EndsWith('.mjs',[StringComparison]::OrdinalIgnoreCase)-or$pin.file.StartsWith('tools/soundmap/',[StringComparison]::OrdinalIgnoreCase)-or$pin.file-ceq'config/vehicle-loudness-policy.json'-or$pin.file-ceq'runtime/RichAudio.Acoustics.Host.exe'-or$pin.file-ceq'plugin/RichAudio.dll'-or$pin.file-ceq'rph-prerequisite.json'){continue}
        if($pin.file-match'(?i)(\.asi$|\.dll$|(^|/)rph[^/]*$|(^|/)ragepluginhook[^/]*$)'){throw 'RPH, ASI and unreviewed native dependencies cannot enter this migration payload.'}
        CopyNew (Inside $oldRoot $pin.file) (Inside $payload $pin.file)
    }
    if(!(Test-Path -LiteralPath (Join-Path $payload 'runtime/NODE-LICENSE.txt'))){throw 'Retained private Node runtime requires its license.'}
    $manifest=[ordered]@{}
    foreach($p in $old.PSObject.Properties){if($p.Name-notin@('bindings','rphVersion','integrationFramework','integrationVersion','integrationAssemblySha256')){$manifest[$p.Name]=$p.Value}}
    $manifest.integrationFramework='shvdne';$manifest.integrationVersion='1.1.0.6';$manifest.integrationAssemblySha256=$build.apiSha256
}
if(!$WorldInstaller -or $manifest){CopyNew $verifiedHost (Join-Path $payload 'runtime/RichAudio.Acoustics.Host.exe')}
if($MonolithMapGate){
    if($PassiveSoundMap){
        foreach($relative in Get-MonolithMapGatePassiveSources01){CopyNew (Inside $repo $relative) (Inside $payload $relative)}
    }
}else{
    $modules=@(Get-ChildItem -LiteralPath (Join-Path $repo 'src/acoustics') -Recurse -File -Filter '*.mjs')+@(Get-Item -LiteralPath (Join-Path $repo 'tools/Run-Gameplay.mjs'))+@(Get-ChildItem -LiteralPath (Join-Path $repo 'tools/soundmap') -Recurse -File)
    $modules+=@('config/vehicle-loudness-policy.json','tools/acoustics-06-scenes.mjs','tools/acoustics-08-2-scenes.mjs','tests/fixtures/acoustics-scenes.mjs')|ForEach-Object{Get-Item -LiteralPath (Join-Path $repo $_)}
    foreach($module in $modules){$relative=[IO.Path]::GetRelativePath($repo,$module.FullName);CopyNew $module.FullName (Inside $payload $relative)}
    if (!$GameSetupConfig) { Complete-ShvdneModules $repo $payload }
}
$setupLauncherHash=$null
if ($GameSetupConfig) {
    $setupLauncherHash=Write-ShvdneGameSetup $repo $payload $GameSetupConfig $GameSetupInputs $GameSetupRuntimeRoot $GameSetupProfile $GameSetupStore
    if ($manifest) { $manifest.gameSetup=[ordered]@{launcher='setup/launcher.json'} }
    CopyNew (Join-Path $PSScriptRoot 'Invoke-ShvdneGameSetup.ps1') (Join-Path $output 'Invoke-ShvdneGameSetup.ps1')
}
if($manifest){
    $manifest.bindings=@(Get-ChildItem $payload -Recurse -File|Sort-Object FullName|ForEach-Object{[ordered]@{file=[IO.Path]::GetRelativePath($payload,$_.FullName).Replace('\','/');sha256=(Hash $_.FullName)}})
    if($IndexStockPcm){
        $manifest.stockPcmBindingMode='role-manifests-01'
        $manifestPath=Join-Path $payload 'playable.json'
        WriteJson $manifestPath $manifest
        $compact=& (Join-Path $payload 'runtime/node.exe') (Join-Path $PSScriptRoot 'stock-pcm-package.mjs') $manifestPath
        if($LASTEXITCODE -ne 0){throw 'Stock PCM inventory failed exact role verification.'}
        $manifest.bindings=@($compact|ConvertFrom-Json)
    }
    if($manifest.bindings.Count-gt512){throw 'Existing immutable payload binding budget exceeded.'}
    WriteJson (Join-Path $payload 'playable.json') $manifest
}
$descriptor=[ordered]@{schema=1;manifestSha256=$(if($manifest){Hash (Join-Path $payload 'playable.json')}else{$null});privateRetainedAssets=[bool]$manifest;exactBuildQualified=$false}
if ($setupLauncherHash) { $descriptor.setupLauncherSha256=$setupLauncherHash }
if($monolithSourceCommit){
    $presenterPin=$monolithPins | Where-Object file -CEQ ('monolith/'+$shvdneMonolithPresenter)
    $descriptor.monolithPresenterSha256=$presenterPin.sha256
}
WriteJson (Join-Path $integration 'package.json') $descriptor
if($worldPlan){$worldStaging=Write-ShvdneWorldWorkspace $worldPlan $output $integration -Portable:$WorldInstaller}
if($WorldInstaller){
    CopyNew (Join-Path $qualification 'Setup.ps1') (Join-Path $output 'Setup.ps1')
    $helper='WorldPreparation01.psm1'
    $boundHelper=@($worldPlan.pins|Where-Object file -CEQ "tools/playable/$helper")[0]
    $helperFile=Join-Path $output $helper
    CopyNew (Join-Path $output "world-workspace/tools/playable/$helper") $helperFile
    # This package-local module is trusted setup code. The external workspace is
    # verified as data and never imported or executed during installation.
    if((Hash $helperFile) -cne $boundHelper.sha256 -or
        (Hash $helperFile) -cne (Hash (Join-Path $PSScriptRoot "playable/$helper"))){
        throw 'The staged world setup helper differs from the current trusted installer helper.'
    }
    $recipeFile=Join-Path $output $worldStaging.recipe
    if($PassiveSoundMap){
        foreach($pin in Get-MonolithMapGateRuntimePins01){
            CopyNew (Inside (Join-Path $output 'world-workspace') $pin.file) (Inside $payload $pin.file)
        }
    }
    $settings=[ordered]@{
        schema=1;mode='monolith-world-setup';version='private-monolith-world-setup'
        gameVersion=$prerequisites.gameVersion;prerequisites=$prerequisites.files
        worldRecipe=@{sha256=$worldStaging.recipeSha256;bytes=(Get-Item -LiteralPath $recipeFile).Length}
        worldHelper=@{sha256=$boundHelper.sha256;bytes=(Get-Item -LiteralPath $helperFile).Length}
        files=@(Get-ChildItem -LiteralPath $scripts -Recurse -File|Sort-Object FullName|ForEach-Object{
            @{file=[IO.Path]::GetRelativePath($output,$_.FullName).Replace('\','/');sha256=Hash $_.FullName;bytes=$_.Length}
        })
    }
    if($MonolithMapGate){
        $settings.mode='monolith-map-gate'
        $settings.version='private-monolith-map-gate'
        $gateSource=Join-Path $qualification $gateHelper
        $gateFile=Join-Path $output $gateHelper
        CopyNew $gateSource $gateFile
        if((Hash $gateFile) -cne (Hash $gateSource)){throw 'The staged Monolith map gate helper differs.'}
        $settings.mapGate=@{passiveSoundMap=[bool]$PassiveSoundMap;helper=@{sha256=Hash $gateFile;bytes=(Get-Item -LiteralPath $gateFile).Length}}
        Assert-MonolithMapGateProfile01 $candidateConfig @($settings.files|ForEach-Object{[pscustomobject]$_}) ([bool]$PassiveSoundMap)
    }
    if($manifest){$settings.playbackPayloadSha256=$descriptor.manifestSha256}
    WriteJson (Join-Path $output 'manifest.json') $settings
}
$guide=@'
RichAudio MIGRATION-SHVDNE-01 offline candidate. NOT APPROVED FOR INSTALLATION.

Prepared layout: scripts/RichAudio.Shvdne.dll and scripts/RichAudio/.
integration.json is disabled; host and memory telemetry remain disabled.
The separate profile probe, SHVDNE, Script Hook V, ASI loader, RPH, and third-party
game binaries are not bundled. See docs/MIGRATION_SHVDNE01_SMOKE.md in the source.
If privateRetainedAssets is true this folder contains private retained audio
and must not be published. Exact game identity is in payload/playable.json.
Runtime resolves local payload paths after a separately approved installation.
The optional Setup.ps1 manages owned files without a service or privileged component.
Rollback after a separately approved trial removes only manifest-owned new files
and restores exact backed-up originals. Never delete the shared scripts folder.
'@
if($WorldInstaller -and !$MonolithMapGate){
    $guide+=@'

Optional dormant installer layout
The local world recipe and world-workspace travel with this folder. Setup
binds them to the selected local game and external tools during installation.
The default workspace is the extracted world-workspace folder. Setup also
accepts an existing alternate workspace when all bound files match.
'@
    if($manifest){
        $guide+=@'

The private playback payload binds the normal host and exact role-specific assets.
The packaged settings are dormant. The bound sink is for device-free world
preparation. This package grants no active output or native takeover authority.
'@
    }
}
if($MonolithMapGate){
    $guide=@'
Private Monolith and F10 map setup gate

Staged for a separately approved Story Mode trial. The Monolith menu starts
with this profile. GTA retains native vehicle audio. Map preparation starts
only when the user selects Build. Passive SoundMap, when included, opens on
request. Setup requires the explicit MonolithMapGate option for Install.
The local world recipe and world-workspace travel with this folder. Setup
binds them to the selected local game and external tools at installation.
'@
}
[IO.File]::WriteAllText((Join-Path $output 'README.txt'),$guide,[Text.UTF8Encoding]::new($false))
if ($GameSetupConfig) {
    $setupGuide=@'

Offline sound and map preparation

Keep the extracted package outside your game folder. In PowerShell 7 run
./Invoke-ShvdneGameSetup.ps1 from this folder. It discovers the local Enhanced
installation, verifies the package and runs the compiled setup controller.
First use prepares the inputs and checks Refresh. Later runs refresh the
current generation. Use -Action Check to inspect the current status.

The bundled setup configuration defines the supported vehicles, map scope and
external prerequisites. Installed profiles need the named build, local game
archives and matching CodeWalker parser. Private source metadata is packaged
under scripts/RichAudio/payload/setup. Keep this kit on the local machine.
'@
    [IO.File]::AppendAllText((Join-Path $output 'README.txt'),$setupGuide,[Text.UTF8Encoding]::new($false))
}
$receipt=[ordered]@{schema=1;kind='MIGRATION-SHVDNE-01-private-package';buildReceiptSha256=(Hash $BuildReceipt);retainedManifestSha256=$retainedHash;monolithSourceCommit=$monolithSourceCommit;privateRetainedAssets=[bool]$manifest;installed=$false;liveAuthorized=$false;probeIncluded=$false;thirdPartyLoaderBundled=$false;files=@(Get-ChildItem $output -Recurse -File|Sort-Object FullName|ForEach-Object{[ordered]@{file=[IO.Path]::GetRelativePath($output,$_.FullName).Replace('\','/');sha256=(Hash $_.FullName);bytes=$_.Length}})}
if ($GameSetupConfig) { $receipt.privateSetupMetadata=$true; $receipt.setupLauncherSha256=$setupLauncherHash }
if($worldStaging){$receipt.worldPreparationStaging=$worldStaging}
if($MonolithMapGate){$receipt.monolithMapGate=@{passiveSoundMap=[bool]$PassiveSoundMap;requiresFreshApproval=$true;runtimeReady=$false}}
WriteJson (Join-Path $output 'package-receipt.json') $receipt
Write-Output $output
