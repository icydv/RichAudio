# Resumable offline preparation only. Never called from a game/audio callback.
[CmdletBinding()]
param(
 [Parameter(Mandatory=$true)][string]$GameRoot,
 [Parameter(Mandatory=$true)][string]$CodeWalkerRoot,
 [Parameter(Mandatory=$true)][string]$ResolvedCatalogPath,
 [Parameter(Mandatory=$true)][string]$ResolvedCatalogSHA256,
 [string]$OutputRoot='.local/installed-collision-world',
 [ValidateRange(5,3600)][int]$MaximumSeconds=300,
 [ValidateRange(1,262144)][int]$MaximumResources=262144,
 [ValidateRange(256,4096)][int]$MaximumMemoryMiB=2048,
 [string]$PrepareScriptPath='',
 [ValidatePattern('^[a-f0-9]{32}$')][string]$ParentInvocationId='',
 [string]$ObservationNotBeforeUtc='',
 [switch]$RequireCachedGeometry,
 [ValidateSet(0,2,3,4)][int]$OfflineArchiveWorkers=0,
 [ValidateSet(128,256)][int]$OfflineArchiveBatchSize=256,
 [string]$RetainedReadinessPosePath='',
 [switch]$PlanOnly
)
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
if($PSVersionTable.PSEdition -ne 'Core'){throw 'Run this supervised preparation driver with installed PowerShell 7.'}
$scriptFile=if($PrepareScriptPath){[IO.Path]::GetFullPath($PrepareScriptPath)}else{$PSCommandPath}
if(!$scriptFile){throw 'Supply PrepareScriptPath when loading this driver as a ScriptBlock.'}
$repo=Split-Path (Split-Path $scriptFile -Parent) -Parent
$game=[IO.Path]::GetFullPath($GameRoot).TrimEnd('\');$cw=[IO.Path]::GetFullPath($CodeWalkerRoot).TrimEnd('\')
$output=if([IO.Path]::IsPathRooted($OutputRoot)){[IO.Path]::GetFullPath($OutputRoot)}else{[IO.Path]::GetFullPath((Join-Path $repo $OutputRoot))}
if(!$output.StartsWith((Join-Path $repo '.local\'),[StringComparison]::OrdinalIgnoreCase)){throw 'Private checkout .local output required.'}
foreach($inputRoot in @($game,$cw)){if($output -eq $inputRoot -or $output.StartsWith($inputRoot+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'World output overlaps a read-only input root.'}}
for($part=New-Object IO.DirectoryInfo($output);$null -ne $part;$part=$part.Parent){if($part.Exists -and ($part.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Linked world output ancestors are unsupported.'}}
[IO.Directory]::CreateDirectory($output)|Out-Null
Import-Module (Join-Path $repo 'src\acoustics\startup\CatalogLifecycle.psm1') -Force
Import-Module (Join-Path $repo 'src\acoustics\integration\PreparationCoordinator.psm1') -Force
$lease=[IO.File]::Open((Join-Path $output 'worker.lock'),[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
$clock=[Diagnostics.Stopwatch]::StartNew();$runId=[Guid]::NewGuid().ToString('N');$cancel=Join-Path $output 'cancel.request';$statusPath=Join-Path $output 'status.json';$script:phaseNumber=0;$script:lastOwnedProcess=$null;$script:budgetExhausted=$false
if(!$ObservationNotBeforeUtc){$ObservationNotBeforeUtc=[DateTimeOffset]::UtcNow.ToString('o')}
$script:phaseMetrics=New-Object Collections.Generic.List[object]
function Metrics {Json (Join-Path $output 'startup-metrics01.json') ([ordered]@{Schema=1;Kind='RichAudioWorldStartupMetrics01';RunId=$runId;ElapsedSeconds=$clock.Elapsed.TotalSeconds;Phases=$script:phaseMetrics.ToArray();GameLaunched=$false;EndpointOpened=$false;PhysicalDiskIoMeasured=$false;FullWorldReady=$false})}
function Literal([string]$Text){return "'"+$Text.Replace("'","''")+"'"}
function Json([string]$Path,$Value){[void](Write-CatalogAtomicJson -PrivateRoot $output -Path $Path -Value $Value -Depth 16)}
function Status([string]$State,[string]$Detail){Json $statusPath ([ordered]@{Schema=1;RunId=$runId;SupervisorBatchId=[string]$env:RICHAUDIO_WORLD_BATCH_ID;ParentInvocationId=$ParentInvocationId;State=$State;Detail=$Detail;ElapsedSeconds=[Math]::Round($clock.Elapsed.TotalSeconds,3);Completed=$false;Resumable=$true;GameWrites=$false;EndpointOpened=$false;RuntimeReplacementImplemented=$false})}
function RunOwned([string]$Command,[string]$Phase){
 if(Test-Path -LiteralPath $cancel){throw 'World preparation cancelled; checkpoints retained.'}
 if($clock.Elapsed.TotalSeconds -ge $MaximumSeconds){$script:budgetExhausted=$true;throw 'World preparation deadline; checkpoints retained.'}
 Status $Phase 'Owned offline helper is running; no game or audio endpoint is open.'
 $script:phaseNumber++;$stageOutput=Join-Path $output ('phase-'+$runId+'-'+$script:phaseNumber)
 $framework=Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe'
 $remaining=[Math]::Max(0.1,$MaximumSeconds-$clock.Elapsed.TotalSeconds)
 $commandWithLocation='Set-Location -LiteralPath '+(Literal $repo)+';'+$Command
 $processLimit=if($Phase -eq 'exporting-bounded-cold-archive-group'){16}else{8}
 $result=Invoke-PreparationProcess -Executable $framework -CommandText $commandWithLocation -PrivateRoot $output -StageOutput $stageOutput -CancellationPath $cancel -MaximumSeconds $remaining -MaximumMemoryMiB $MaximumMemoryMiB -MaximumOwnedProcesses $processLimit
 $script:lastOwnedProcess=$result
 $phaseRecord=[ordered]@{Phase=$Phase;ElapsedSeconds=$result.ElapsedSeconds;PeakJobMemoryBytes=$result.PeakJobMemoryBytes;WorkMetrics01=$result.WorkMetrics01;ControlJoined=$result.ControlJoined;Completed=$result.Completed}
 $stdoutFile=Join-Path $stageOutput 'coordinator.stdout.log'
 if([IO.File]::Exists($stdoutFile)-and(Get-Item -LiteralPath $stdoutFile).Length-le65536){foreach($line in (Get-Content -LiteralPath $stdoutFile -Tail 4)){try{$entry=$line|ConvertFrom-Json;if($entry.type-eq'world-metadata-publication01'){$phaseRecord.MetadataPublication01=$entry}}catch{}}}
 $script:phaseMetrics.Add($phaseRecord);Metrics
 if(!$result.Completed){throw ('Owned '+$Phase+' helper '+$result.State+'; checkpoints retained. Inspect private phase stderr.')}
}
function RunNode([string[]]$Values,[string]$Phase){$parts=@('& node',(Literal (Join-Path $repo 'src\acoustics\world\world-warmup.mjs')));foreach($value in $Values){$parts+=Literal $value};RunOwned (($parts -join ' ')+'; if($LASTEXITCODE -ne 0){exit $LASTEXITCODE}') $Phase}
function Read-DriverPlan01 {
 $file=Join-Path $output 'driver-plan01.json'
 if(![IO.File]::Exists($file)-or(Get-Item -LiteralPath $file).Length-gt16777216){throw 'Missing or oversized compact driver view; restart normal planning.'}
 $view=[IO.File]::ReadAllText($file)|ConvertFrom-Json
 if($view.Schema-ne1-or$view.ManifestSHA256-notmatch'^[a-f0-9]{64}$'-or$view.ManifestSHA256-cne(Get-PreparationHash (Join-Path $output 'manifest.json'))){throw 'Stale compact driver view; restart normal planning before counts or decoders.'}
 return $view
}
function Import-ColdArchiveGroups([string]$Manifest){
 if($RetainedReadinessPosePath -or (Test-Path -LiteralPath (Join-Path $output 'initial-observation01.json'))){
  throw 'Offline archive grouping requires an unattended cold build'
 }
 RunNode @('queue',$Manifest,(Join-Path $output 'initial-observation01.json'),$ObservationNotBeforeUtc) 'prioritizing-complete-world-queue'
 $queue=Get-Content -LiteralPath (Join-Path $output 'queue.json') -Raw|ConvertFrom-Json
 $batches=@(foreach($archiveGroup in $queue.Resources | Select-Object -First $MaximumResources | Group-Object -Property PhysicalArchive){
  for($start=0;$start -lt $archiveGroup.Count;$start+=$OfflineArchiveBatchSize){
   @{Archive=$archiveGroup.Name;Entries=@($archiveGroup.Group | Select-Object -Skip $start -First $OfflineArchiveBatchSize | ForEach-Object EntryPath)}
  }
 })
 $exporter=Join-Path $repo 'tools\Export-InstalledCollision.ps1'
 $width=$OfflineArchiveWorkers*3
 $lastBatch=@{}
 for($i=0;$i -lt $batches.Count;$i++){$lastBatch[$batches[$i].Archive]=$i}
 $handles=@{};$archivePins=@{}
 try{
 for($offset=0;$offset -lt $batches.Count;$offset+=$width){
  $lanes=@(for($lane=0;$lane -lt $OfflineArchiveWorkers;$lane++){,@()})
  $laneCost=[double[]]::new($OfflineArchiveWorkers)
  $wave=@($batches | Select-Object -Skip $offset -First $width)
   for($i=0;$i -lt $wave.Count;$i++){
    $batch=$wave[$i]
    $physical=[IO.Path]::GetFullPath((Join-Path $game $batch.Archive))
    if(!$physical.StartsWith($game+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Archive escaped game root'}
    for($part=[IO.FileInfo]::new($physical);$part;$part=if($part -is [IO.FileInfo]){$part.Directory}else{$part.Parent}){
     if($part.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Linked archive input refused'}
    }
    if(!$handles.ContainsKey($batch.Archive)){$handles[$batch.Archive]=[IO.File]::OpenRead($physical)}
    $destination=Join-Path $output ('runs\'+$runId+'-cold-'+($offset+$i))
    [IO.Directory]::CreateDirectory($destination)|Out-Null
    $batch.Output=$destination
    $batch.List=Join-Path $destination 'entry-list.json'
    Json $batch.List $batch.Entries
    # Account for the archive hash passes as well as the normalized resources.
    $batch.EstimatedSeconds=2.0*($handles[$batch.Archive].Length / 1GB)+0.05*$batch.Entries.Count
   }
   foreach($batch in ($wave | Sort-Object {$_.EstimatedSeconds} -Descending -Stable)){
    $lane=0
    for($i=1;$i -lt $OfflineArchiveWorkers;$i++){
     if($laneCost[$i] -lt $laneCost[$lane]){$lane=$i}
    }
    $lanes[$lane]+=$batch
    $laneCost[$lane]+=$batch.EstimatedSeconds
   }
   $work=Join-Path $output ('wave-'+$runId+'-'+$offset+'.json')
   Json $work @{Game=$game;Parser=$cw;Exporter=$exporter;Lanes=$lanes;ArchivePins=$archivePins}
   $command='$p='+ (Literal $work) +';'+ @'
 $wave=Get-Content -LiteralPath $p -Raw | ConvertFrom-Json
 $body={
       param($p,$ordinal)
       $wave=Get-Content -LiteralPath $p -Raw | ConvertFrom-Json
       $game=$wave.Game;$cw=$wave.Parser;$exporter=$wave.Exporter;$batches=$wave.Lanes[$ordinal]
       $ErrorActionPreference='Stop'
       $repo=Split-Path (Split-Path $exporter -Parent) -Parent
       $pins=@((Join-Path $game 'GTA5_Enhanced.exe'),(Join-Path $repo 'src/acoustics/startup/CodeWalkerInitialization01.psm1'),(Join-Path $repo 'src/acoustics/world/CodeWalkerCollisionAdapter.cs'))
       $pins+=@('CodeWalker.Core.dll','SharpDX.dll','SharpDX.Mathematics.dll' | ForEach-Object {Join-Path $cw $_})
       $held=[Collections.Generic.List[IO.FileStream]]::new()
       try{
          foreach($pin in $pins){$held.Add([IO.File]::OpenRead($pin))}
          $pinsByArchive=@{}
          foreach($entry in $wave.ArchivePins.PSObject.Properties){$pinsByArchive[$entry.Name]=$entry.Value}
          $session=@{GameRoot=$game;CodeWalkerRoot=$cw;Initialized=$false;HeldArchiveBeforeSHA256=$pinsByArchive}
          $script=[scriptblock]::Create([IO.File]::ReadAllText($exporter))
          foreach($batch in $batches){
             & $script -GameRoot $game -CodeWalkerRoot $cw -Archive $batch.Archive -EntryListPath $batch.List -OutputRoot $batch.Output -ExportScriptPath $exporter -ParserSession $session -HashArchive -LoadKeys | Out-Null
          }
       }finally{foreach($stream in $held){$stream.Dispose()}}
 }
 $jobs=@(for($lane=0;$lane -lt $wave.Lanes.Count;$lane++){
    if(!$wave.Lanes[$lane].Count){continue}
    $command='& {'+$body.ToString()+'} '''+$p.Replace("'","''")+''' '+$lane
    $encoded=[Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($command))
    $child=Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -ArgumentList @('-NoProfile','-NonInteractive','-EncodedCommand',$encoded) -WindowStyle Hidden -PassThru -RedirectStandardOutput ($p+'.'+$lane+'.out') -RedirectStandardError ($p+'.'+$lane+'.err')
    $null=$child.Handle
    $child
 })
 $failed=@()
 foreach($job in $jobs){
    $job.WaitForExit()
    if($job.ExitCode -ne 0){$failed+=@{Id=$job.Id;Code=$job.ExitCode}}
    $job.Dispose()
 }
 if($failed.Count){throw ('Grouped archive exporter did not complete: '+($failed|ConvertTo-Json -Compress))}
'@
   RunOwned $command 'exporting-bounded-cold-archive-group'
   $proof=@(foreach($batch in $wave){
    $receipt=Join-Path $batch.Output 'batch-receipt.json'
    $before=Get-Content -LiteralPath $receipt -Raw|ConvertFrom-Json
    if($before.Archive -ine $batch.Archive -or !$before.ArchiveUnchanged -or $before.BeforeSHA256 -cne $before.AfterSHA256){throw 'Grouped archive receipt differs'}
    @{Receipt=$receipt;Archive=$before.Archive;SHA256=$before.AfterSHA256}
   })
   $proofPath=Join-Path $output ('wave-proof-'+$runId+'-'+$offset+'.json')
   Json $proofPath $proof
   RunNode @('accept-cold-wave',$Manifest,$proofPath,$catalog,$ResolvedCatalogSHA256,$ObservationNotBeforeUtc) 'binding-verified-cold-archive-group'
   foreach($archive in @($proof.Archive | Select-Object -Unique)){
    if($lastBatch[$archive] -lt ($offset+$wave.Count)){
     $handles[$archive].Dispose()
     $handles.Remove($archive)
     $archivePins.Remove($archive)
    }else{
     $archivePins[$archive]=($proof | Where-Object Archive -EQ $archive | Select-Object -First 1).SHA256
    }
   }
 }
 }finally{foreach($stream in $handles.Values){$stream.Dispose()}}
}
try{
 if($ResolvedCatalogSHA256 -notmatch '^[a-fA-F0-9]{64}$'){throw 'Pinned resolved catalogue SHA-256 required.'}
 $catalog=[IO.Path]::GetFullPath($ResolvedCatalogPath)
 if((Get-FileHash -LiteralPath $catalog -Algorithm SHA256).Hash -ne $ResolvedCatalogSHA256){throw 'Resolved catalogue content changed.'}
 RunNode @('catalog-header',$catalog,$ResolvedCatalogSHA256,(Join-Path $output 'resolved-binding01.json')) 'reading-bounded-catalogue-binding'
 $resolved=[IO.File]::ReadAllText((Join-Path $output 'resolved-binding01.json'))|ConvertFrom-Json
 $refreshPath=Join-Path $output 'catalog-source-change01.json'
 if([IO.File]::Exists($refreshPath)){
  if((Get-Item -LiteralPath $refreshPath).Length-gt8192){throw 'Bounded source refresh marker required'}
  $refresh=Get-Content -LiteralPath $refreshPath -Raw|ConvertFrom-Json
  if($refresh.Schema-ne1-or$refresh.Kind-ne'RichAudioCatalogSourceChange01'-or$refresh.RefreshId-cne$resolved.SourceArchiveRefreshId-or$refresh.GameExecutableSHA256-cne$resolved.InputBinding.GameExecutableSHA256){throw 'Fresh normal catalogue/metadata initialization is required for the changed source archive.'}
 }
 if((Get-FileHash -LiteralPath (Join-Path $cw 'CodeWalker.Core.dll') -Algorithm SHA256).Hash -ne $resolved.InputBinding.CodeWalkerCoreSHA256){throw 'Trusted parser differs from resolved catalogue.'}
 if((Get-FileHash -LiteralPath (Join-Path $game 'GTA5_Enhanced.exe') -Algorithm SHA256).Hash -ne $resolved.InputBinding.GameExecutableSHA256){throw 'Game executable differs from resolved catalogue.'}
 $cold=!(Test-Path -LiteralPath (Join-Path $output 'manifest.json'))
 RunNode @('plan',$catalog,$ResolvedCatalogSHA256,$output,$game,$ObservationNotBeforeUtc) 'preindexing-all-selected-ybn'
 if($PlanOnly){Status 'planned-no-geometry-export' 'Every selected YBN is indexed; geometry export was not run.';Get-Content -LiteralPath (Join-Path $output 'summary.json') -Raw;return}
 $manifestPath=Join-Path $output 'manifest.json';$processedThisRun=0
 $plan=Read-DriverPlan01
 $visitedArchives=New-Object 'Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
 if($OfflineArchiveWorkers -and $cold -and !$RequireCachedGeometry){Import-ColdArchiveGroups $manifestPath}
 else {while($true){
  RunNode @('queue',$manifestPath,(Join-Path $output 'initial-observation01.json'),$ObservationNotBeforeUtc,$RetainedReadinessPosePath) 'prioritizing-complete-world-queue'
  $queue=[IO.File]::ReadAllText((Join-Path $output 'queue.json'))|ConvertFrom-Json
  $next=@($queue.Resources|Where-Object { !$visitedArchives.Contains([string]$_.PhysicalArchive) }|Select-Object -First 1)
  if(!$next.Count){break}
  if($processedThisRun -ge $MaximumResources){break}
  $archive=[string]$next[0].PhysicalArchive;$physical=Join-Path $game $archive
  $hashCommand='$stream=[IO.FileStream]::new('+(Literal $physical)+',[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read,64KB,[IO.FileOptions]::SequentialScan);$sha=[Security.Cryptography.SHA256]::Create();try{$h=([BitConverter]::ToString($sha.ComputeHash($stream))).Replace(''-'','''').ToLowerInvariant();[IO.File]::WriteAllText('+(Literal (Join-Path $output 'archive-hash.txt'))+',$h)}finally{$sha.Dispose();$stream.Dispose()}'
  RunOwned $hashCommand 'hashing-source-archive'
  $beforeHash=[IO.File]::ReadAllText((Join-Path $output 'archive-hash.txt')).Trim()
  $plan=Read-DriverPlan01
  $priorHashes=@($plan.Resources|Where-Object{$_.PhysicalArchive-eq$archive}|ForEach-Object ResultArchiveSHA256|Where-Object{$_}|Sort-Object -Unique)
  $archiveRows=@($plan.Resources|Where-Object{$_.PhysicalArchive-eq$archive})
  $localIds=@($queue.Resources|Where-Object{$_.PhysicalArchive-eq$archive-and$_.LocalReadinessPriority01}|Select-Object -First 16|ForEach-Object Id)
  $incremental=$localIds.Count-gt0-and$localIds.Count-lt$archiveRows.Count
  $selectionPath=Join-Path $output 'archive-validation-selection01.json'
  if($incremental){Json $selectionPath $localIds;RunNode @('revalidate',$manifestPath,$archive,$beforeHash,$catalog,$ResolvedCatalogSHA256,'-',$selectionPath) 'validating-current-local-cache'}
  else{RunNode @('revalidate',$manifestPath,$archive,$beforeHash,$catalog,$ResolvedCatalogSHA256) 'validating-private-geometry-cache'}
  if(@($priorHashes|Where-Object{$_-cne$beforeHash}).Count){
   $refreshPath=Join-Path $output 'catalog-source-change01.json';$refresh=$null;if([IO.File]::Exists($refreshPath)-and(Get-Item -LiteralPath $refreshPath).Length-le8192){$refresh=Get-Content -LiteralPath $refreshPath -Raw|ConvertFrom-Json}
   $refreshed=$refresh-and$refresh.Schema-eq1-and$refresh.Kind-eq'RichAudioCatalogSourceChange01'-and$refresh.GameExecutableSHA256-ceq$resolved.InputBinding.GameExecutableSHA256-and$refresh.Archive-ceq$archive-and$refresh.ArchiveSHA256-ceq$beforeHash-and$resolved.SourceArchiveRefreshId-ceq$refresh.RefreshId
   if(!$refreshed){Json $refreshPath ([ordered]@{Schema=1;Kind='RichAudioCatalogSourceChange01';RefreshId=$runId;Archive=$archive;ArchiveSHA256=$beforeHash;GameExecutableSHA256=$resolved.InputBinding.GameExecutableSHA256;GeneratedUtc=[DateTimeOffset]::UtcNow.ToString('o');State='fresh-catalogue-initialization-required'});throw 'Current archive content changed; affected cache withdrawn and a fresh normal catalogue/metadata pass is required before decoding.'}
  }
  $upgradeSelection=@()
  if($incremental){
   RunOwned $hashCommand 'verifying-local-source-archive-after-cache-work'
   $localAfterHash=[IO.File]::ReadAllText((Join-Path $output 'archive-hash.txt')).Trim()
   if($beforeHash-cne$localAfterHash){RunNode @('revalidate',$manifestPath,$archive,$localAfterHash,$catalog,$ResolvedCatalogSHA256) 'withdrawing-changed-source-checkpoints';Json (Join-Path $output 'catalog-source-change01.json') ([ordered]@{Schema=1;Kind='RichAudioCatalogSourceChange01';RefreshId=$runId;Archive=$archive;ArchiveSHA256=$localAfterHash;GameExecutableSHA256=$resolved.InputBinding.GameExecutableSHA256;GeneratedUtc=[DateTimeOffset]::UtcNow.ToString('o');State='fresh-catalogue-initialization-required'});throw 'Source archive changed during local validation; affected checkpoints invalidated.'}
   RunNode @('revalidate',$manifestPath,$archive,$localAfterHash,$catalog,$ResolvedCatalogSHA256,$ObservationNotBeforeUtc,$selectionPath) 'publishing-current-local-cache'
   $remainingIds=@($archiveRows|Where-Object{$_.Id-notin$localIds}|ForEach-Object Id)
   Json $selectionPath $remainingIds
   RunNode @('revalidate',$manifestPath,$archive,$beforeHash,$catalog,$ResolvedCatalogSHA256,'-',$selectionPath) 'validating-remaining-private-geometry-cache'
   $upgradeSelection=@($selectionPath)
  }
  $localAnalyticBudget=[int][Math]::Floor([Math]::Max(1,[Math]::Min(15000,($MaximumSeconds-$clock.Elapsed.TotalSeconds-20)*1000)))
  $plan=Read-DriverPlan01
  $upgradeRows=@($plan.Resources|Where-Object{$_.PhysicalArchive-eq$archive-and$_.AnalyticUpgradeNeeded01})
  if($upgradeRows.Count){
   if($RequireCachedGeometry){throw 'Cached-geometry qualification requires an analytic cache upgrade; no historical cache was written.'}
   if($incremental){$upgradeIds=@($plan.Resources|Where-Object{$_.PhysicalArchive-eq$archive-and($_.Id-notin$localIds-or$_.AnalyticUpgradeNeeded01)}|ForEach-Object Id);Json $selectionPath $upgradeIds}
   RunNode (@('upgrade-analytic',$manifestPath,(Join-Path $repo '.local'),$catalog,$ResolvedCatalogSHA256,[string]$localAnalyticBudget,$archive,$beforeHash)+$upgradeSelection) 'upgrading-revalidated-local-analytic-models'
   $plan=Read-DriverPlan01
  }
  $remaining=$MaximumResources-$processedThisRun
  $ranks=@{};for($qi=0;$qi -lt $queue.Resources.Count;$qi++){$ranks[$queue.Resources[$qi].Id]=$qi}
  $pending=@($plan.Resources|Where-Object { $_.PhysicalArchive -eq $archive -and ($_.Status -eq 'pending-exterior-import' -or $_.PotentialStatus -eq 'pending-import') }|Sort-Object {$ranks[$_.Id]}|Select-Object -First ([Math]::Min(256,$remaining)))
  if($RequireCachedGeometry-and$pending.Count){throw 'Cached-geometry qualification found resources requiring decode; no decoder was started.'}
  while($pending.Count -and $processedThisRun -lt $MaximumResources){
   $batchRoot=Join-Path $output ('runs\'+$runId+'-'+$script:phaseNumber);[IO.Directory]::CreateDirectory($batchRoot)|Out-Null
   $listPath=Join-Path $batchRoot 'entry-list.json';Json $listPath @($pending|ForEach-Object EntryPath)
   $exportPath=Join-Path $repo 'tools\Export-InstalledCollision.ps1'
   $command='$exportPath='+(Literal $exportPath)+'; & ([ScriptBlock]::Create([IO.File]::ReadAllText($exportPath))) -ExportScriptPath $exportPath -GameRoot '+(Literal $game)+' -CodeWalkerRoot '+(Literal $cw)+' -Archive '+(Literal $archive)+' -EntryListPath '+(Literal $listPath)+' -OutputRoot '+(Literal $batchRoot)+' -LoadKeys -HashArchive'
   RunOwned $command 'converting-bounded-potential-geometry-batch'
   RunNode @('accept',$manifestPath,(Join-Path $batchRoot 'batch-receipt.json'),$catalog,$ResolvedCatalogSHA256) 'qualifying-geometry-checkpoint'
   $processedThisRun+=$pending.Count
   $plan=Read-DriverPlan01
   $remaining=$MaximumResources-$processedThisRun
   RunNode @('queue',$manifestPath,(Join-Path $output 'initial-observation01.json'),$ObservationNotBeforeUtc,$RetainedReadinessPosePath) 'refreshing-initial-observation-priority'
   $queue=[IO.File]::ReadAllText((Join-Path $output 'queue.json'))|ConvertFrom-Json;$ranks=@{};for($qi=0;$qi -lt $queue.Resources.Count;$qi++){$ranks[$queue.Resources[$qi].Id]=$qi}
   $pending=@($plan.Resources|Where-Object { $_.PhysicalArchive -eq $archive -and ($_.Status -eq 'pending-exterior-import' -or $_.PotentialStatus -eq 'pending-import') }|Sort-Object {$ranks[$_.Id]}|Select-Object -First ([Math]::Min(256,$remaining)))
   $preferred=@($queue.Resources|Where-Object{!$visitedArchives.Contains([string]$_.PhysicalArchive)}|Select-Object -First 1)
   if($pending.Count-and$preferred.Count-and$preferred[0].PhysicalArchive-cne$archive){break} # Preempt only after a bounded source-bound checkpoint.
  }
  RunOwned $hashCommand 'verifying-source-archive-after-cache-work'
  $afterHash=[IO.File]::ReadAllText((Join-Path $output 'archive-hash.txt')).Trim()
  if($beforeHash -ne $afterHash){RunNode @('revalidate',$manifestPath,$archive,$afterHash,$catalog,$ResolvedCatalogSHA256) 'withdrawing-changed-source-checkpoints';Json (Join-Path $output 'catalog-source-change01.json') ([ordered]@{Schema=1;Kind='RichAudioCatalogSourceChange01';RefreshId=$runId;Archive=$archive;ArchiveSHA256=$afterHash;GameExecutableSHA256=$resolved.InputBinding.GameExecutableSHA256;GeneratedUtc=[DateTimeOffset]::UtcNow.ToString('o');State='fresh-catalogue-initialization-required'});throw 'Source archive changed during preparation; affected checkpoints invalidated.'}
  RunNode @('revalidate',$manifestPath,$archive,$afterHash,$catalog,$ResolvedCatalogSHA256,$ObservationNotBeforeUtc) 'binding-checkpoints-to-current-archive'
  if(!$pending.Count){[void]$visitedArchives.Add($archive)}
 }}
 # Per-archive upgrades already cover validated resources. A global retained-
 # receipt requalification here could promote unvisited rows after a budget cap.
 RunNode @('summarize',$manifestPath,'partial-or-selected-exterior-imported-with-explicit-gaps') 'saving-world-preparation-summary'
 Status 'bounded-preparation-finished' 'Check summary for pending resources, explicit gaps and runtime readiness.'
 Get-Content -LiteralPath (Join-Path $output 'summary.json') -Raw
}catch{
 $controlled=$ParentInvocationId -and $script:lastOwnedProcess -and ($script:budgetExhausted -or $script:lastOwnedProcess.State -eq 'deadline') -and $script:lastOwnedProcess.ControlJoined -and !$script:lastOwnedProcess.UnknownClosure -and !(Test-Path -LiteralPath $cancel)
 $checkpoint=[ordered]@{Schema=1;Kind='RichAudioInstalledGeometryContinuation01';ParentInvocationId=$ParentInvocationId;RunId=$runId;Cause=if($controlled){'budget-deadline'}else{'not-resumable'};ControlJoined=[bool]($script:lastOwnedProcess -and $script:lastOwnedProcess.ControlJoined);UnknownClosure=[bool](!$script:lastOwnedProcess -or $script:lastOwnedProcess.UnknownClosure);CanContinue=$false}
 $manifestFile=Join-Path $output 'manifest.json'
 if($controlled -and [IO.File]::Exists($manifestFile) -and (Get-Item -LiteralPath $manifestFile).Length -le 67108864){
  $snapshot=Read-DriverPlan01
  $eligible=@($snapshot.Resources|Where-Object { $_.Eligibility -eq 'eligible-exterior' -or $_.GeometryEligibility -eq 'eligible-resource-root' });$prepared=@($eligible|Where-Object { $_.Status -eq 'imported-exterior-incomplete-surfaces' -or $_.PotentialStatus -eq 'imported-resource-root-incomplete-surfaces' }).Count;$failed=@($eligible|Where-Object { $_.Status -eq 'deferred-resource-import-failed' -or $_.PotentialStatus -eq 'failed-resource-import' }).Count
  $checkpoint.CanContinue=($snapshot.ResolvedCatalogSHA256 -ceq $ResolvedCatalogSHA256 -and $eligible.Count-$prepared -gt $failed)
  $checkpoint.CatalogSHA256=$ResolvedCatalogSHA256;$checkpoint.ManifestSHA256=Get-PreparationHash $manifestFile;$checkpoint.PendingResources=$eligible.Count-$prepared;$checkpoint.FailedResources=$failed;$checkpoint.EligibleResources=$eligible.Count
 }
 Json (Join-Path $output 'continuation-checkpoint.json') $checkpoint
 Status 'interrupted-or-failed' $_.Exception.Message;throw
}finally{Metrics;$lease.Dispose()}
