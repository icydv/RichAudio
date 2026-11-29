# Execute the actual production checkpoint writer against original owned data.
# No game/archive/vendor process, native API, playback or endpoint is used.
$ErrorActionPreference='Stop'
$repo=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'));$output=Join-Path $repo ('.local\continuation01-original-'+[Guid]::NewGuid().ToString('N'))
[IO.Directory]::CreateDirectory((Join-Path $output 'geometry'))|Out-Null;[IO.Directory]::CreateDirectory((Join-Path $output 'resolved'))|Out-Null
$integration=Join-Path $repo 'src\acoustics\integration\PreparationCoordinator.psm1';Import-Module (New-Module -Name Continuation01OriginalHelpers -ScriptBlock ([ScriptBlock]::Create([IO.File]::ReadAllText($integration)))) -Force
$tokens=$null;$errors=$null;$ast=[Management.Automation.Language.Parser]::ParseFile((Join-Path $repo 'tools\Prepare-InstalledAudioWorld.ps1'),[ref]$tokens,[ref]$errors)
if($errors.Count){throw 'Production preparation source must parse'}
$writer=$ast.Find({param($node)$node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Continuation-Checkpoint'},$true)
if(!$writer){throw 'Production continuation checkpoint writer missing'}
. ([ScriptBlock]::Create($writer.Extent.Text))
$checks=0;function Assert($Value,[string]$Message){$script:checks++;if(!$Value){throw $Message}}
function Write-Original([string]$Relative,$Value){[IO.File]::WriteAllText((Join-Path $output $Relative),($Value|ConvertTo-Json -Depth 10 -Compress),[Text.UTF8Encoding]::new($false))}
$binding=[ordered]@{GameExecutableSHA256=('a'*64);CodeWalkerCoreSHA256=('b'*64);OriginalSourceRevision=1}
function Input-Binding {return $binding}
$fingerprint=Get-PreparationFingerprint $binding;$runId=[Guid]::NewGuid().ToString('N');$cancel=Join-Path $output 'cancel.request';$oldBatchId=$env:RICHAUDIO_WORLD_BATCH_ID;$env:RICHAUDIO_WORLD_BATCH_ID=[Guid]::NewGuid().ToString('N')
$receiptPath=Join-Path $output 'original-stage.json';$stageResults=[Collections.Generic.List[object]]::new();$stageResults.Add([pscustomobject]@{Stage='geometry';Receipt=$receiptPath})
$receipt=[ordered]@{Process=[ordered]@{State='deadline';ControlJoined=$true;UnknownClosure=$false}}
Write-Original 'resolved\resolved-catalog.json' @{kind='original-complete-catalogue'};$catalogHash=Get-PreparationHash (Join-Path $output 'resolved\resolved-catalog.json')
$manifest=[ordered]@{ResolvedCatalogSHA256=$catalogHash;InputBinding=$binding;Resources=@(@{Eligibility='eligible-exterior';Status='imported-exterior-incomplete-surfaces'},@{Eligibility='eligible-exterior';Status='deferred-resource-import-failed'},@{Eligibility='eligible-exterior';Status='pending-exterior-import'})}
function Reset-Original {Write-Original 'original-stage.json' $receipt;Write-Original 'geometry\manifest.json' $manifest;$view=[ordered]@{Schema=1;ManifestSHA256=Get-PreparationHash (Join-Path $output 'geometry\manifest.json');ResolvedCatalogSHA256=$manifest.ResolvedCatalogSHA256;InputBinding=$manifest.InputBinding;Resources=$manifest.Resources};Write-Original 'geometry\driver-plan01.json' $view}
try {
 Reset-Original;$value=Continuation-Checkpoint
 Assert ($value.Resumable -and $value.WorkerClosureVerified -and !$value.UnknownClosure) 'A joined typed deadline with exact source/catalogue and genuinely pending work must be resumable'
 Assert ($value.SupervisorBatchId -ceq $env:RICHAUDIO_WORLD_BATCH_ID -and $value.RunId -ceq $runId) 'Parent and child attempt identities must be retained separately'
 Assert ($value.PendingResources -eq 2 -and $value.FailedResources -eq 1 -and $value.ManifestSHA256 -eq (Get-PreparationHash (Join-Path $output 'geometry\manifest.json'))) 'Counts must derive from the exact durable manifest, not files scanned'
 [IO.File]::AppendAllText((Join-Path $output 'geometry\manifest.json'),' ');Assert (!(Continuation-Checkpoint).Resumable) 'An older compact view cannot supply counts for a newer manifest generation';Reset-Original
 Remove-Item -LiteralPath (Join-Path $output 'geometry\driver-plan01.json');Assert (!(Continuation-Checkpoint).Resumable) 'A missing compact view must stop continuation without materialising the full manifest';Reset-Original
 $receipt.Process.UnknownClosure=$true;Reset-Original;Assert (!(Continuation-Checkpoint).Resumable) 'Unknown owned-process closure must stop continuation';$receipt.Process.UnknownClosure=$false
 $receipt.Process.State='failed';Reset-Original;Assert (!(Continuation-Checkpoint).Resumable) 'A generic failed worker is not a budget terminal'
 $inner=[ordered]@{Schema=1;Kind='RichAudioInstalledGeometryContinuation01';ParentInvocationId=$runId;Cause='budget-deadline';CanContinue=$true;ControlJoined=$true;UnknownClosure=$false};Write-Original 'geometry\continuation-checkpoint.json' $inner
 Assert ((Continuation-Checkpoint).Resumable) 'A fresh joined inner budget-before-next-helper checkpoint can explain the outer exit'
 $inner.ParentInvocationId=[Guid]::NewGuid().ToString('N');Write-Original 'geometry\continuation-checkpoint.json' $inner;Assert (!(Continuation-Checkpoint).Resumable) 'An older inner attempt cannot authorise another automatic batch'
 $receipt.Process.State='deadline';Reset-Original;$binding.OriginalSourceRevision=2;Assert (!(Continuation-Checkpoint).Resumable) 'Changed current source bindings must stop automatic continuation';$binding.OriginalSourceRevision=1
 $manifest.ResolvedCatalogSHA256='f'*64;Reset-Original;Assert (!(Continuation-Checkpoint).Resumable) 'Changed catalogue identity must stop continuation';$manifest.ResolvedCatalogSHA256=$catalogHash
 $manifest.Resources=$manifest.Resources[0..1];Reset-Original;Assert (!(Continuation-Checkpoint).Resumable) 'Only same-source failures remaining must not be retried';$manifest.Resources+=@{Eligibility='eligible-exterior';Status='pending-exterior-import'}
 Reset-Original;[IO.File]::WriteAllText($cancel,'original manual cancellation');Assert (!(Continuation-Checkpoint).Resumable) 'A pending cancellation must never become continuation approval';Remove-Item -LiteralPath $cancel
 $env:RICHAUDIO_WORLD_BATCH_ID='';Assert (!(Continuation-Checkpoint).Resumable) 'Legacy or manually started configurations must not opt into automatic retries'
 Write-Output ('Production world continuation checkpoint original controls passed: '+$checks+' assertions; no installed inputs or process launched.')
}finally{
 $env:RICHAUDIO_WORLD_BATCH_ID=$oldBatchId;$absolute=[IO.Path]::GetFullPath($output);$prefix=[IO.Path]::GetFullPath((Join-Path $repo '.local'))+'\continuation01-original-'
 if(!$absolute.StartsWith($prefix,[StringComparison]::OrdinalIgnoreCase)){throw 'Owned original checkpoint cleanup path escaped'}
 Remove-Item -LiteralPath $absolute -Recurse -Force
}

# Rehearse the ordinary preparation entry point and its owned stage deadline.
# Only the three stage programs are fixtures. The workflow and job are real.
$fixture = Join-Path $repo ('.local/continue-soundmap-' + [guid]::NewGuid().ToString('N').Substring(0,8))
function Put-AuthoredFile([string]$Path,[string]$Content) {
 [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($Path)) | Out-Null
 [IO.File]::WriteAllText($Path,$Content,[Text.UTF8Encoding]::new($false))
}
foreach($relative in @('tools/Prepare-InstalledAudioWorld.ps1','src/acoustics/startup/CatalogLifecycle.psm1',
    'src/acoustics/integration/PreparationCoordinator.psm1')){
 $target = Join-Path $fixture $relative
 [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($target)) | Out-Null
 [IO.File]::Copy((Join-Path $repo $relative),$target,$false)
}
$stageFixture = @'
param($GameRoot,$CodeWalkerRoot,$OutputRoot,$MaximumSeconds,$VehicleModelFilter,$ReferenceCatalogPath,
      [switch]$VerifyBankStreams,[switch]$IncludeInteriorPlacementMetadata,$MaximumMemoryMiB,
      $ResolvedCatalogPath,$ResolvedCatalogSHA256,$MaximumResources,$ParentInvocationId,$ObservationNotBeforeUtc)
$ErrorActionPreference='Stop'
function Json([string]$Name,$Value) {
 [IO.File]::WriteAllText((Join-Path $OutputRoot $Name),($Value|ConvertTo-Json -Depth 8 -Compress))
}
switch ([IO.Path]::GetFileNameWithoutExtension($PSCommandPath)) {
 'Build-InstalledAcousticCatalog' {
  foreach($file in @('catalog.json','summary.json','current-input-binding.json')){Json $file @{schema=1;fixtureOnly=$true}}
 }
 'Resolve-InstalledGameCache' {
  foreach($file in @('resolved-catalog.json','resolved-binding01.json','summary.json')){Json $file @{schema=1;fixtureOnly=$true}}
 }
 'Prepare-InstalledCollisionWorld' {
  $baseline=Get-Content -LiteralPath (Join-Path (Split-Path $OutputRoot -Parent) 'input-binding.json') -Raw | ConvertFrom-Json
  if($baseline.Schema -ne 1 -or !$ParentInvocationId){throw 'Ordinary preparation baseline was not published'}
  $resources=@(@{Eligibility='eligible-exterior';Status='imported-exterior-incomplete-surfaces'},
               @{Eligibility='eligible-exterior';Status='pending-exterior-import'})
  $inputBinding=$baseline.Binding | Select-Object GameExecutableSHA256,CodeWalkerCoreSHA256
  Json 'manifest.json' @{Schema=1;InputBinding=$inputBinding;ResolvedCatalogSHA256=$ResolvedCatalogSHA256;Resources=$resources}
  $manifestHash=(Get-FileHash -LiteralPath (Join-Path $OutputRoot 'manifest.json')).Hash.ToLowerInvariant()
  Json 'driver-plan01.json' @{Schema=1;ManifestSHA256=$manifestHash;InputBinding=$inputBinding;
      ResolvedCatalogSHA256=$ResolvedCatalogSHA256;Resources=$resources}
  if(@($baseline.Binding.LooseResourceMetadata | Where-Object Path -Like 'scripts/RichAudio/payload/.local/soundmap/*').Count){
   throw 'SoundMap files must be created after the original fingerprint'
  }
  switch($env:RICHAUDIO_CONTINUATION_FIXTURE_DRIFT){
   'soundmap' {
    $state=Join-Path $GameRoot 'scripts/RichAudio/payload/.local/soundmap'
    $browser=Join-Path $state 'browser/0123456789abcdef0123456789abcdef/Default'
    [IO.Directory]::CreateDirectory((Join-Path $browser 'Cache'))|Out-Null
    [IO.File]::WriteAllText((Join-Path $state 'service.json'),'{"fixture":true}')
    [IO.File]::WriteAllText((Join-Path $browser 'Cache/state.json'),'{"fixture":true}')
   }
   'loose-map' { [IO.File]::WriteAllText((Join-Path $GameRoot 'changed.ymap'),'authored placement') }
   'archive' { [IO.File]::AppendAllText((Join-Path $GameRoot 'authored.rpf'),' changed') }
   'root-loader' {
    $loader=Join-Path $GameRoot 'ScriptHookVDotNet.asi'
    $write=[IO.File]::GetLastWriteTimeUtc($loader)
    [IO.File]::WriteAllText($loader,'authored loader B')
    [IO.File]::SetLastWriteTimeUtc($loader,$write)
   }
   default { throw 'Expected authored continuation drift case' }
  }
  Json 'fixture-stage.json' @{InitialFingerprint=$baseline.Fingerprint;Drift=$env:RICHAUDIO_CONTINUATION_FIXTURE_DRIFT}
  $watch=[Diagnostics.Stopwatch]::StartNew()
  while(![IO.File]::Exists((Join-Path $OutputRoot 'cancel.request'))){
   if($watch.Elapsed.TotalSeconds -ge 10){throw 'The actual owned stage deadline did not arrive'}
   Start-Sleep -Milliseconds 25
  }
 }
}
'@
foreach($file in @('Build-InstalledAcousticCatalog.ps1','Resolve-InstalledGameCache.ps1','Prepare-InstalledCollisionWorld.ps1')){
 Put-AuthoredFile (Join-Path $fixture "tools/$file") $stageFixture
}

foreach($case in @('soundmap','loose-map','archive','root-loader')){
 $game = Join-Path $fixture ".local/$case/game"
 $parser = Join-Path $fixture '.local/parser'
 $caseOutput = Join-Path $fixture ".local/$case/result"
 Put-AuthoredFile (Join-Path $game 'GTA5_Enhanced.exe') 'inert authored executable identity'
 Put-AuthoredFile (Join-Path $game 'authored.rpf') 'inert authored archive'
 Put-AuthoredFile (Join-Path $game 'ScriptHookVDotNet.asi') 'authored loader A'
 if(![IO.File]::Exists((Join-Path $parser 'CodeWalker.Core.dll'))){
  Put-AuthoredFile (Join-Path $parser 'CodeWalker.Core.dll') 'inert authored parser identity'
 }
 $batch = [guid]::NewGuid().ToString('N')
 $driver = Join-Path $fixture 'tools/Prepare-InstalledAudioWorld.ps1'
 $info = [Diagnostics.ProcessStartInfo]::new((Get-Process -Id $PID).Path)
 $info.CreateNoWindow=$true;$info.UseShellExecute=$false;$info.WorkingDirectory=$fixture
 $info.RedirectStandardError=$true;$info.RedirectStandardOutput=$true
 foreach($arg in @('-NoProfile','-NonInteractive','-File',$driver,'-GameRoot',$game,'-CodeWalkerRoot',$parser,
    '-OutputRoot',$caseOutput,'-ImportQualifiedGeometry','-MaximumSeconds','30','-MaximumStageSeconds','5',
    '-MaximumMemoryMiB','512')){ $info.ArgumentList.Add($arg) }
 $info.Environment['RICHAUDIO_WORLD_BATCH_ID']=$batch
 $info.Environment['RICHAUDIO_WORLD_START_UTC']=[DateTime]::UtcNow.ToString('o')
 $info.Environment['RICHAUDIO_CONTINUATION_FIXTURE_DRIFT']=$case
 $child = [Diagnostics.Process]::Start($info)
 try{
  $stdout=$child.StandardOutput.ReadToEndAsync();$stderr=$child.StandardError.ReadToEndAsync()
  if(!$child.WaitForExit(40000)){$child.Kill($true);[void]$child.WaitForExit(2000);throw "Authored preparation did not close: $fixture"}
  Put-AuthoredFile (Join-Path $fixture ".local/$case/driver.stdout.log") $stdout.Result
  Put-AuthoredFile (Join-Path $fixture ".local/$case/driver.stderr.log") $stderr.Result
  Assert ($child.ExitCode -ne 0) "The actual preparation should report its stage deadline: $fixture"
 }finally{$child.Dispose()}
 $prep=Get-Content -LiteralPath (Join-Path $caseOutput 'preparation.json') -Raw | ConvertFrom-Json
 $proof=Get-Content -LiteralPath (Join-Path $caseOutput 'continuation-checkpoint.json') -Raw | ConvertFrom-Json
 $drift=Get-Content -LiteralPath (Join-Path $caseOutput 'geometry/fixture-stage.json') -Raw | ConvertFrom-Json
 Assert ($prep.Failure -eq 'Preparation stage geometry deadline' -and $proof.WorkerClosureVerified -and !$proof.UnknownClosure -and
    $proof.SupervisorBatchId -ceq $batch -and $proof.InputFingerprint -ceq $drift.InitialFingerprint -and
    $drift.Drift -ceq $case) "The real driver must reach and join the authored deadline case: $case. Evidence: $fixture"
 if($case -eq 'soundmap'){
  Assert ($proof.Reason -eq 'budget-deadline' -and $proof.Resumable -and $proof.EligibleResources -eq 2 -and
    $proof.PendingResources -eq 1) "Generated SoundMap service and profile JSON must not invalidate continuation. Evidence: $fixture"
 }else{
  Assert (!$proof.Resumable) "The $case input drift must still block continuation. Evidence: $fixture"
 }
}
Write-Output "PASS actual owned continuation with SoundMap, map, archive and loader changes. Authored evidence: $fixture"
