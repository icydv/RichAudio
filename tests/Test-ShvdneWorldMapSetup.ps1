#requires -Version 7.0
# Authored game/parser identities and preparation receipts only.
$ErrorActionPreference='Stop'
$repo=Split-Path -Parent $PSScriptRoot
$root=Join-Path $repo ('.local/wm-'+[Guid]::NewGuid().ToString('N').Substring(0,8))
[IO.Directory]::CreateDirectory($root)|Out-Null
$sources=@('src/acoustics/integration/WorldWarmupSupervisor.cs','src/acoustics/bridge/Integration/WorldMapSetupController.cs','src/acoustics/settings/InGame/MenuContracts.cs','src/acoustics/settings/InGame/MonolithGeometry.cs')|ForEach-Object{Join-Path $repo $_}
$compiler=Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
$binary=Join-Path $root 'WorldMapSetup.dll'
& $compiler /nologo /target:library /platform:x64 /langversion:5 /warnaserror+ /r:System.Runtime.Serialization.dll ('/out:'+$binary) @sources
if($LASTEXITCODE-ne0){throw 'World map setup compilation failed'}
[Reflection.Assembly]::Load([IO.File]::ReadAllBytes($binary))|Out-Null
function Check([bool]$ok,[string]$why){if(!$ok){throw $why};Write-Output "PASS $why"}
function Await($controller,[string[]]$stages,[int]$seconds=12){
 $clock=[Diagnostics.Stopwatch]::StartNew()
 while($controller.Snapshot.Stage.ToString()-notin$stages){if($clock.Elapsed.TotalSeconds-gt$seconds){throw ('Unexpected stage '+$controller.Snapshot.Stage+': '+$controller.Snapshot.Detail)};Start-Sleep -Milliseconds 20}
}
function Write-At([string]$path,[string]$body){[IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($path))|Out-Null;[IO.File]::WriteAllText($path,$body)}
function Hash([string]$file){[RichAudio.Preparation.WorldWarmupSupervisor]::Hash($file)}
function Await-Progress($controller,[string]$label,[string]$detail=''){
 $clock=[Diagnostics.Stopwatch]::StartNew()
 while($controller.Snapshot.PhaseLabel -cne $label -or ($detail -and !$controller.Snapshot.Detail.Contains($detail))){
  if($clock.Elapsed.TotalSeconds-gt8){throw ('Measured phase not observed: '+$label+'; '+$controller.Snapshot.Stage+' '+$controller.Snapshot.Detail)}
  Start-Sleep -Milliseconds 20
 }
}
function Await-GeometryProgress($controller,[double]$percent,[string]$label){
 $clock=[Diagnostics.Stopwatch]::StartNew()
 while($controller.Snapshot.ProgressPercent-ne$percent -or $controller.Snapshot.PhaseLabel-cne$label){
  if($clock.Elapsed.TotalSeconds-gt8){throw ('Geometry progress not observed: '+$percent+' / '+$label+'; '+$controller.Snapshot.PhaseLabel+' '+$controller.Snapshot.Detail)}
  Start-Sleep -Milliseconds 20
 }
}
$exe=Join-Path $root 'game/GTA5_Enhanced.exe';Write-At $exe 'authored game identity'
Write-At (Join-Path $root 'game/map-a.rpf') 'authored archive identity'
$config=Join-Path $root 'game/scripts/RichAudio/world-warmup.json'
$controller=[RichAudio.Integration.WorldMapSetupController]::new($config,$exe)
try{
 Check ($controller.RequestCheck()) 'First F10 queues a check'
 Check (!$controller.RequestCheck()) 'Repeated F10 queues no duplicate check'
 Await $controller Uncertain
 Check ($controller.Snapshot.Detail -match 'configuration' -and !$controller.Snapshot.IsReady) 'Missing setup configuration cannot enable a map'
 Check (!$controller.Request([RichAudio.Settings.InGame.MapSetupAction]::Build)) 'An unconfigured workspace cannot start a worker'
}finally{$controller.Dispose()}

$workspace=Join-Path $root 'work';$cache=Join-Path $workspace '.local/map';$cw=Join-Path $root 'parser';$pwsh=(Get-Process -Id $PID).Path
$deps=@('CodeWalker.Core.dll','SharpDX.dll','SharpDX.Mathematics.dll'|ForEach-Object{$f=Join-Path $cw $_;Write-At $f 'authored dependency';@{RelativePath=$_;SHA256=Hash $f}})
$node=Join-Path $workspace 'runtime/node.exe';Write-At $node 'authored Node identity'
$preparedScript=@'
param($GameRoot,$CodeWalkerRoot,$OutputRoot,$MaximumSeconds,$MaximumStageSeconds,$MaximumMemoryMiB,$MaximumGeometryResources,[switch]$ImportQualifiedGeometry,[switch]$ForceRefresh,[switch]$OwnedNativeMapBuild,[switch]$ShareArchiveScan,[int]$OfflineArchiveWorkers,[int]$OfflineArchiveBatchSize)
$ErrorActionPreference='Stop'
if([IO.File]::Exists((Join-Path $OutputRoot 'show-phases')) -and
   (!$OwnedNativeMapBuild -or !$ShareArchiveScan -or $OfflineArchiveWorkers -ne 4 -or $OfflineArchiveBatchSize -ne 256 -or $env:RICHAUDIO_COLLISION_CONVERTER_POOL -cne '4')){
 throw 'Expected optimized command from the native-only F10 action'
}
function WriteJson($file,$value){[IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($file))|Out-Null;[IO.File]::WriteAllText($file,($value|ConvertTo-Json -Depth 8))}
function Wait-Phase([string]$step){
 $boundary=Join-Path $OutputRoot $step;$wait=[Diagnostics.Stopwatch]::StartNew()
 while(![IO.File]::Exists($boundary)){if($wait.Elapsed.TotalSeconds-gt10){throw 'progress fixture gate timed out'};Start-Sleep -Milliseconds 20}
}
if([IO.File]::Exists((Join-Path $OutputRoot 'show-phases'))){
 $workflow=[Guid]::NewGuid().ToString('N');$batch=$env:RICHAUDIO_WORLD_BATCH_ID;$catalogue=[Guid]::NewGuid().ToString('N')
 $stageFile=Join-Path $OutputRoot 'status.json'
 WriteJson $stageFile @{RunId=$workflow;State='running';Stage='catalog'}
 WriteJson (Join-Path $OutputRoot 'catalog/status.json') @{RunId=$catalogue;SupervisorBatchId=('0'*32);State='scanning';CompletedArchives=172;PlannedArchives=173;ElapsedSeconds=2}
 Wait-Phase 'show-archive-count'
 WriteJson (Join-Path $OutputRoot 'catalog/status.json') @{RunId=$catalogue;SupervisorBatchId=$batch;State='scanning';Archive='update/update.rpf';CompletedArchives=42;PlannedArchives=173;ElapsedSeconds=12}
 Wait-Phase 'show-placement-count'
 WriteJson $stageFile @{RunId=$workflow;State='running';Stage='resolved'}
 WriteJson (Join-Path $OutputRoot 'resolved/status.json') @{RunId=[Guid]::NewGuid().ToString('N');SupervisorBatchId=$batch;State='projecting-selected-mlo-instances';PlacementFilesChecked=275;PlacementFilesSelected=900;PlacementFilesFailed=3;ElapsedSeconds=22}
 Wait-Phase 'show-geometry-count'
 WriteJson $stageFile @{RunId=$workflow;State='running';Stage='geometry'}
}
$geometry=Join-Path $OutputRoot 'geometry';[IO.Directory]::CreateDirectory($geometry)|Out-Null
$binding=@{GameExecutableSHA256=(Get-FileHash -LiteralPath (Join-Path $GameRoot 'GTA5_Enhanced.exe')).Hash.ToLowerInvariant();CodeWalkerCoreSHA256=(Get-FileHash -LiteralPath (Join-Path $CodeWalkerRoot 'CodeWalker.Core.dll')).Hash.ToLowerInvariant()}
$data=@{Schema=1;State='partial-with-pending-work';InputBinding=$binding;ValidationEpochUtc01=$env:RICHAUDIO_WORLD_START_UTC;ResolvedCatalogSHA256='a'*64;GeometryQueue=@{eligible=4;prepared=2;pending=2;failed=1;unattempted=1};SelectedYbnCount=5}
if($workflow){
 $geometryRun=[Guid]::NewGuid().ToString('N')
 $phasePath=Join-Path $geometry 'status.json'
 $summaryPath=Join-Path $geometry 'summary.json'
 WriteJson $phasePath @{Schema=1;RunId=$geometryRun;SupervisorBatchId=('0'*32);ParentInvocationId=$workflow;State='validating-private-geometry-cache'}
 $data.GeometryQueue=@{eligible=4;prepared=3;pending=1;failed=0;unattempted=1}
 WriteJson $summaryPath $data
 Wait-Phase 'show-foreign-parent'
 WriteJson $phasePath @{Schema=1;RunId=$geometryRun;SupervisorBatchId=$batch;ParentInvocationId=('0'*32);State='validating-private-geometry-cache'}
 $data.GeometryQueue=@{eligible=4;prepared=4;pending=0;failed=0;unattempted=0}
 WriteJson $summaryPath $data
 Wait-Phase 'show-cache-check'
 WriteJson $phasePath @{Schema=1;RunId=$geometryRun;SupervisorBatchId=$batch;ParentInvocationId=$workflow;State='validating-private-geometry-cache'}
 $data.GeometryQueue=@{eligible=4;prepared=2;pending=2;failed=1;unattempted=1}
 WriteJson $summaryPath $data
 Wait-Phase 'show-geometry-conversion'
 WriteJson $phasePath @{Schema=1;RunId=$geometryRun;SupervisorBatchId=$batch;ParentInvocationId=$workflow;State='converting-bounded-potential-geometry-batch'}
}
$data|ConvertTo-Json -Depth 5|Set-Content -LiteralPath (Join-Path $geometry 'summary.json')
[IO.File]::WriteAllText((Join-Path $OutputRoot 'worker.pid'),[string]$PID)
[IO.File]::AppendAllText((Join-Path $OutputRoot 'worker-started.txt'),([string]$ForceRefresh)+[Environment]::NewLine)
$wait=[Diagnostics.Stopwatch]::StartNew();while(![IO.File]::Exists((Join-Path $OutputRoot 'let-worker-exit'))){if($wait.Elapsed.TotalSeconds-gt10){throw 'test gate timed out'};Start-Sleep -Milliseconds 30}
function Digest($file){(Get-FileHash -LiteralPath $file).Hash.ToLowerInvariant()}
$scenarioFile=Join-Path $OutputRoot 'scenario.txt'
if([IO.File]::Exists($scenarioFile)){
 $scenario=[IO.File]::ReadAllText($scenarioFile);$workflow='b'*64
 $resolved=Join-Path $OutputRoot 'resolved/resolved-catalog.json';$manifest=Join-Path $geometry 'manifest.json'
 WriteJson $resolved @{Schema=1;InputBinding=$binding};WriteJson $manifest @{Schema=1;ValidationEpochUtc01=$env:RICHAUDIO_WORLD_START_UTC}
 $data.ResolvedCatalogSHA256=Digest $resolved;WriteJson (Join-Path $geometry 'summary.json') $data
 $archive=Get-Item -LiteralPath (Join-Path $GameRoot 'map-a.rpf')
 WriteJson (Join-Path $OutputRoot 'input-binding.json') @{Schema=1;Fingerprint=$workflow;Binding=@{Archives=@(@{Path='map-a.rpf';Bytes=$archive.Length;WriteUtc=$archive.LastWriteTimeUtc.ToString('o')});LooseResourceMetadata=@()}}
 if($scenario-eq'checkpoint'){
  $checkpoint=@{Schema=1;Kind='RichAudioWorldContinuation01';SupervisorBatchId=$env:RICHAUDIO_WORLD_BATCH_ID;RunId=[Guid]::NewGuid().ToString('N');Reason='budget-deadline';Resumable=$true;WorkerClosureVerified=$true;UnknownClosure=$false;PendingResources=2;FailedResources=1;EligibleResources=4;InputFingerprint=$workflow;GameExecutableSHA256=$binding.GameExecutableSHA256;CodeWalkerCoreSHA256=$binding.CodeWalkerCoreSHA256;CatalogSHA256=(Digest $resolved);ManifestSHA256=(Digest $manifest);GeneratedUtc=[DateTime]::UtcNow.ToString('o')}
  WriteJson (Join-Path $OutputRoot 'continuation-checkpoint.json') $checkpoint;exit 1
 }
 $stageFiles=[ordered]@{catalog=@('catalog.json','summary.json','current-input-binding.json');resolved=@('resolved-catalog.json','resolved-binding01.json','summary.json');geometry=@('summary.json','manifest.json')}
 $stagePins=@{catalog='c'*64;resolved='d'*64;geometry='e'*64}
 $stages=@(foreach($stage in $stageFiles.Keys){
  $artifacts=@(foreach($name in $stageFiles[$stage]){
   $relative="$stage/$name";$path=Join-Path $OutputRoot $relative
   if(![IO.File]::Exists($path)){WriteJson $path @{Schema=1}}
   @{RelativePath=$relative;SHA256=(Digest $path);Bytes=(Get-Item -LiteralPath $path).Length}
  })
  $receipt=Join-Path $OutputRoot ('receipts/'+$stage+'-'+$stagePins[$stage]+'.json')
  WriteJson $receipt @{Schema=1;Stage=$stage;Fingerprint=$stagePins[$stage];WorkflowFingerprint=$workflow;DependencyFingerprint=$(if($stage-eq'geometry'){$data.ResolvedCatalogSHA256}else{''});Completed=$true;Artifacts=$artifacts}
  @{Stage=$stage;State='complete';Completed=$true;Receipt=$receipt}
 })
 WriteJson (Join-Path $OutputRoot 'preparation.json') @{Schema=1;RunId=[Guid]::NewGuid().ToString('N');State='prepared-with-explicit-gaps';Readiness=@{PreparationCompleted=$true;InputsStable=$true};Stages=$stages}
 exit 0
}
exit 1
'@
$files=@('tools/Prepare-InstalledAudioWorld.ps1','tools/Build-InstalledAcousticCatalog.ps1','tools/Resolve-InstalledGameCache.ps1','tools/Prepare-InstalledCollisionWorld.ps1','tools/Export-InstalledCollision.ps1','src/acoustics/startup/InstalledCatalog.psm1','src/acoustics/startup/CatalogLifecycle.psm1','src/acoustics/startup/CodeWalkerInitialization01.psm1','src/acoustics/integration/PreparationCoordinator.psm1','src/acoustics/world/CodeWalkerCollisionAdapter.cs','src/acoustics/world/world-warmup.mjs')
$pins=@(foreach($file in $files){$p=Join-Path $workspace $file;Write-At $p $(if($file-eq$files[0]){$preparedScript}else{'authored source pin'});@{RelativePath=$file;SHA256=Hash $p}})
$binding=@{Schema=1;Enabled=$true;WorkspaceRoot=$workspace;GameRoot=[IO.Path]::GetDirectoryName($exe);GameExecutableSHA256=(Hash $exe);CodeWalkerRoot=$cw;CodeWalkerCoreSHA256=(Hash (Join-Path $cw 'CodeWalker.Core.dll'));CodeWalkerDependencies=$deps;PowerShellPath=$pwsh;PowerShellSHA256=(Hash $pwsh);OutputRoot=$cache;Sources=$pins;ImportQualifiedGeometry=$true;NodeExecutable=$node;NodeSHA256=(Hash $node);MaximumSeconds=20;MaximumStageSeconds=5;MaximumMemoryMiB=256;MaximumGeometryResources=8}
Write-At $config ($binding|ConvertTo-Json -Depth 6)
$controller=[RichAudio.Integration.WorldMapSetupController]::new($config,$exe,$true)
try{
 Check ($controller.RequestCheck()) 'Configured check queues'
 Await $controller Missing
 Check (!(Test-Path -LiteralPath $cache)) 'Read-only check does not create the cache'
 Write-At (Join-Path $cache 'show-phases') 'authored progress source'
 Check ($controller.Request([RichAudio.Settings.InGame.MapSetupAction]::Build)) 'Configured missing cache accepts explicit Build'
 Await-Progress $controller 'Indexing installed archives'
 Check (!$controller.Snapshot.Detail.Contains('172') -and $null-eq$controller.Snapshot.ProgressPercent) 'Fresh status from a foreign batch cannot supply archive counts'
 Write-At (Join-Path $cache 'show-archive-count') 'publication from the active batch'
 Await-Progress $controller 'Indexing installed archives' '42 archives catalogued · 173 paths planned'
 Check ($controller.Snapshot.Detail.Contains('update.rpf') -and $controller.Snapshot.Detail.Contains('00:12') -and
    $null-eq$controller.Snapshot.ProgressPercent -and !$controller.Snapshot.IsReady) 'Current archive counts and elapsed time do not imply global progress'
 Write-At (Join-Path $cache 'show-placement-count') 'resolver enters its measured loop'
 Await-Progress $controller 'Projecting map placements' '275 of 900 YMAPs checked'
 Check ($controller.Snapshot.Detail.Contains('3 failed') -and $null-eq$controller.Snapshot.ProgressPercent -and
    !$controller.Snapshot.IsReady) 'Resolver attempts and failures are stage-local and cannot admit readiness'
 Write-At (Join-Path $cache 'show-geometry-count') 'geometry publishes the live queue'
 Await-GeometryProgress $controller 75 ''
 Check (!$controller.Snapshot.IsReady) 'Fresh geometry phase from a foreign batch cannot relabel the current count'
 Write-At (Join-Path $cache 'show-foreign-parent') 'active batch but wrong parent'
 Await-GeometryProgress $controller 99 ''
 Check (!$controller.Snapshot.IsReady) 'Geometry phase from the wrong workflow cannot relabel progress or admit readiness'
 Write-At (Join-Path $cache 'show-cache-check') 'the bound geometry driver starts revalidation'
 Await-GeometryProgress $controller 50 'Checking saved geometry'
 Check ($controller.Snapshot.Detail.Contains('2 of 4') -and !$controller.Snapshot.IsReady) 'A count dip displays saved geometry checking only for the active revalidation phase'
 Write-At (Join-Path $cache 'show-geometry-conversion') 'the same driver moves to new geometry'
 Await-GeometryProgress $controller 50 ''
 $clock=[Diagnostics.Stopwatch]::StartNew()
 while($controller.Snapshot.ProgressPercent -ne 50){if($clock.Elapsed.TotalSeconds-gt10){throw ('Measured progress unavailable: '+$controller.Snapshot.Stage+' '+$controller.Snapshot.Detail)};Start-Sleep -Milliseconds 20}
 Check ($controller.Snapshot.Detail -match '2 of 4' -and !$controller.Snapshot.IsReady) 'Actual current-epoch counts drive measured progress'
 Check (!$controller.Request([RichAudio.Settings.InGame.MapSetupAction]::Build)) 'No duplicate preparation before owned closure'
 Write-At (Join-Path $cache 'let-worker-exit') 'release authored worker'
 Await $controller Failed
 [IO.File]::Delete((Join-Path $cache 'show-phases'))
 Check (!$controller.Snapshot.IsReady) 'Failed worker cannot grant readiness'
 Write-At (Join-Path $cache 'scenario.txt') 'checkpoint'
 Check ($controller.Request([RichAudio.Settings.InGame.MapSetupAction]::Retry)) 'Joined worker failure admits an explicit retry'
 Await $controller Interrupted
 Check ($controller.Snapshot.Detail -match 'verified checkpoint') 'Bounded work exposes Resume only with a joined, bound checkpoint'
}finally{$controller.Dispose()}

$controller=[RichAudio.Integration.WorldMapSetupController]::new($config,$exe)
try{
 Check ($controller.RequestCheck()) 'First open on a new controller checks the retained checkpoint'
 Await $controller Interrupted
 $lateOverride=Join-Path $root 'game/mods/authored-late-override.ybn'
 $starts=Join-Path $cache 'worker-started.txt';$count=@(Get-Content -LiteralPath $starts).Count
 Write-At $lateOverride 'authored override added after checkpoint verification'
 $freshCheck=[RichAudio.Integration.WorldMapSetupController]::new($config,$exe)
 try{
  Check ($freshCheck.RequestCheck()) 'First open can inspect a checkpoint with changed installation inputs'
  Await $freshCheck @('Stale','Interrupted')
  Check ($freshCheck.Snapshot.Stage.ToString()-eq'Stale') 'First open with changed map inputs withholds Resume'
 }finally{$freshCheck.Dispose()}
 Check ($controller.Request([RichAudio.Settings.InGame.MapSetupAction]::Resume)) 'Resume queues fresh checkpoint validation'
 Await $controller @('Stale','Interrupted','Failed')
 Check ($controller.Snapshot.Stage.ToString()-eq'Stale' -and $controller.Snapshot.Detail -match 'mods/authored-late-override.ybn') 'New map input before Resume invalidates the old checkpoint'
 Check (@(Get-Content -LiteralPath $starts).Count-eq$count) 'Stale Resume starts no worker'
 [IO.File]::Delete($lateOverride)
}finally{$controller.Dispose()}

$controller=[RichAudio.Integration.WorldMapSetupController]::new($config,$exe)
try{
 Check ($controller.RequestCheck()) 'First open rechecks the checkpoint after the override is removed'
 Await $controller Interrupted
 Write-At (Join-Path $cache 'scenario.txt') 'complete'
 Check ($controller.Request([RichAudio.Settings.InGame.MapSetupAction]::Resume)) 'Verified retained checkpoint admits Resume'
 Await $controller SavedVerified
 Check ($controller.CanRebuildVerifiedCache -and $controller.Snapshot.Detail -match 'verified on disk' -and !$controller.Snapshot.IsReady) 'Bound artifacts grant disk evidence and never runtime readiness'
 $starts=Join-Path $cache 'worker-started.txt';$count=@(Get-Content -LiteralPath $starts).Count
 $publication=Get-Content -LiteralPath (Join-Path $cache 'preparation.json') -Raw|ConvertFrom-Json
 $receipt=($publication.Stages|Where-Object Stage -CEQ 'catalog').Receipt
 $hold=[IO.File]::Open($receipt,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::None)
 try{
  Check ($controller.Request([RichAudio.Settings.InGame.MapSetupAction]::Retry)) 'Saved map offers proof-only Retry'
  Await $controller Uncertain
  Check (!$controller.VerifiedCache -and $controller.Snapshot.Detail -like '*catalog stage receipt*locked*') 'A recoverable receipt error withdraws proof'
 }finally{$hold.Dispose()}
 Check ($controller.Request([RichAudio.Settings.InGame.MapSetupAction]::Retry)) 'Retry after the receipt is readable'
 Await $controller SavedVerified
 Check (@(Get-Content -LiteralPath $starts).Count-eq$count) 'Retry with a prepared cache launches no worker'
 $proof=$controller.VerifiedCache
 Check ($proof -and $proof.ManifestSha256-eq(Hash (Join-Path $cache 'geometry/manifest.json')) -and
  $proof.CatalogueSha256-eq(Hash (Join-Path $cache 'resolved/resolved-catalog.json'))) 'Disk verification supplies the exact manifest and catalogue without granting readiness'
 Check ($controller.Request([RichAudio.Settings.InGame.MapSetupAction]::Rebuild)) 'Explicit Rebuild is accepted for a verified disk cache'
 Await $controller SavedVerified
 Check (@(Get-Content -LiteralPath $starts)[-1]-eq'True') 'Rebuild explicitly forces a fresh coordinator pass'
 Check ($controller.VerifiedCache.Revision-gt$proof.Revision) 'Rechecking published artifacts advances the local proof revision'
 $override=Join-Path $root 'game/mods/authored-override.ymap';Write-At $override 'authored loose map override'
 Check ($controller.Request([RichAudio.Settings.InGame.MapSetupAction]::Retry)) 'New loose map input can be checked'
 Await $controller Stale
 Check ($controller.Snapshot.Detail -match 'mods/authored-override.ymap') 'A new same-build override reports its relative path and requires Rebuild'
 Check (!$controller.VerifiedCache) 'A changed installed map withdraws the disk proof'
 [IO.File]::Delete($override)
 Check ($controller.Request([RichAudio.Settings.InGame.MapSetupAction]::Rebuild)) 'Explicit Rebuild is available for a stale cache'
 Await $controller SavedVerified
 $installedBinding=Join-Path $cache 'input-binding.json'
 $savedBinding=[IO.File]::ReadAllText($installedBinding)
 $incompleteBinding=$savedBinding|ConvertFrom-Json
 $incompleteBinding.PSObject.Properties.Remove('Binding')
 Write-At $installedBinding ($incompleteBinding|ConvertTo-Json -Depth 10)
 Check ($controller.Request([RichAudio.Settings.InGame.MapSetupAction]::Retry)) 'Cache can be checked after losing its installed input inventory'
 Await $controller Corrupt
 Check (!$controller.VerifiedCache) 'A missing installed input inventory cannot attest the cache'
 Write-At $installedBinding $savedBinding
 Write-At (Join-Path $cache 'geometry/manifest.json') 'authored corruption'
}finally{$controller.Dispose()}
$controller=[RichAudio.Integration.WorldMapSetupController]::new($config,$exe)
try{
 Check ($controller.RequestCheck()) 'Cache proof can be rechecked after artifact drift'
 Await $controller Corrupt
 Check (!$controller.Snapshot.IsReady -and !$controller.VerifiedCache) 'Artifact digest drift requires Rebuild and removes its proof'
}finally{$controller.Dispose()}

$cancelCache=Join-Path $workspace '.local/cancel-map';$binding.OutputRoot=$cancelCache
Write-At $config ($binding|ConvertTo-Json -Depth 6)
$controller=[RichAudio.Integration.WorldMapSetupController]::new($config,$exe)
try{
 Check ($controller.RequestCheck()) 'Cancellation case checks its own empty cache'
 Await $controller Missing
 Check ($controller.Request([RichAudio.Settings.InGame.MapSetupAction]::Build)) 'Cancellation case starts an owned worker'
 $clock=[Diagnostics.Stopwatch]::StartNew()
 while($controller.Snapshot.ProgressPercent-ne50){if($clock.Elapsed.TotalSeconds-gt10){throw 'Cancellation fixture never reached held measured progress'};Start-Sleep -Milliseconds 20}
 $observedId=[int][IO.File]::ReadAllText((Join-Path $cancelCache 'worker.pid'))
 $process=Get-Process -Id $observedId -ErrorAction Stop
 try{
  $controller.AbortAndCloseContainment()
  Check ($process.WaitForExit(5000)) 'Abort closes the held preparation process'
  Check (!$controller.Request([RichAudio.Settings.InGame.MapSetupAction]::Retry) -and !$controller.Snapshot.IsReady) 'Abort rejects later work and grants no readiness'
  Check (!(Test-Path -LiteralPath (Join-Path $cancelCache 'preparation.json'))) 'Aborted preparation writes no completed report'
 }finally{$process.Dispose()}
}finally{$controller.Dispose()}
