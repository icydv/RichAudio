# Disposable worker fixtures only. Never loads GTA/RPH or opens audio.
$ErrorActionPreference='Stop'
$repo=Split-Path $PSScriptRoot -Parent
$private=Join-Path $repo '.local\startup-supervisor-tests'
$root=Join-Path $private ([Guid]::NewGuid().ToString('N'))
[IO.Directory]::CreateDirectory($root)|Out-Null
$compiler=Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$binary=Join-Path $root 'Supervisor.dll'
& $compiler /nologo /target:library /platform:x64 /langversion:5 /warnaserror+ /r:System.Runtime.Serialization.dll ('/out:'+$binary) (Join-Path $repo 'src\acoustics\integration\WorldWarmupSupervisor.cs')
if($LASTEXITCODE){throw 'Supervisor fixture compilation failed'}
[Reflection.Assembly]::Load([IO.File]::ReadAllBytes($binary))|Out-Null
$game=Join-Path $root 'game';$cw=Join-Path $root 'parser';$tools=Join-Path $root 'tools'
foreach($folder in @($game,$cw,$tools)){[IO.Directory]::CreateDirectory($folder)|Out-Null}
$exe=Join-Path $game 'GTA5_Enhanced.exe';$core=Join-Path $cw 'CodeWalker.Core.dll';$script=Join-Path $tools 'Prepare-InstalledAudioWorld.ps1'
[IO.File]::WriteAllText($exe,'inert game-identity fixture, never executed');[IO.File]::WriteAllText($core,'inert parser-identity fixture, never loaded')
$hostPath=(Get-Process -Id $PID).Path
$configuration=Join-Path $root 'RichAudio.WorldWarmup.json'
$workers=New-Object Collections.Generic.List[object]
function Assert($condition,[string]$message){if(!$condition){throw $message}}
function Await($worker,[string[]]$states,[int]$seconds=15){$clock=[Diagnostics.Stopwatch]::StartNew();while($worker.State -notin $states){if($clock.Elapsed.TotalSeconds -gt $seconds){throw ('Unexpected worker state: '+$worker.State)};Start-Sleep -Milliseconds 50}}
function Configure([string]$name,[string]$body){
 $out=Join-Path $root ('.local\'+$name);[IO.Directory]::CreateDirectory($out)|Out-Null
 [IO.File]::WriteAllText($script,'param($GameRoot,$CodeWalkerRoot,$OutputRoot,$MaximumSeconds,$MaximumStageSeconds,$MaximumMemoryMiB,$MaximumGeometryResources,[switch]$ImportQualifiedGeometry)'+[Environment]::NewLine+$body)
 $c=[ordered]@{Schema=1;Enabled=$true;WorkspaceRoot=$root;GameRoot=$game;GameExecutableSHA256=[RichAudio.Preparation.WorldWarmupSupervisor]::Hash($exe);CodeWalkerRoot=$cw;CodeWalkerCoreSHA256=[RichAudio.Preparation.WorldWarmupSupervisor]::Hash($core);PowerShellPath=$hostPath;PowerShellSHA256=[RichAudio.Preparation.WorldWarmupSupervisor]::Hash($hostPath);OutputRoot=$out;Sources=@(@{RelativePath='tools/Prepare-InstalledAudioWorld.ps1';SHA256=[RichAudio.Preparation.WorldWarmupSupervisor]::Hash($script)});MaximumSeconds=20;MaximumStageSeconds=5;MaximumMemoryMiB=256;MaximumGeometryResources=1;ImportQualifiedGeometry=$false}
 [IO.File]::WriteAllText($configuration,($c|ConvertTo-Json -Depth 6));return $c
}
function StartWorker{$w=[RichAudio.Preparation.WorldWarmupSupervisor]::new();$workers.Add($w);$w.Start($configuration,$exe);return $w}
function WaitFile([string]$file){$clock=[Diagnostics.Stopwatch]::StartNew();while(!(Test-Path -LiteralPath $file)){if($clock.Elapsed.TotalSeconds -gt 15){throw 'Fixture startup timed out'};Start-Sleep -Milliseconds 50}}
function ChildGone([string]$pidFile){$ownedId=[int][IO.File]::ReadAllText($pidFile);$clock=[Diagnostics.Stopwatch]::StartNew();while(Get-Process -Id $ownedId -ErrorAction SilentlyContinue){if($clock.Elapsed.TotalSeconds -gt 4){throw 'Owned fixture descendant survived job close'};Start-Sleep -Milliseconds 50}}
function AwaitInitialObservation($worker,[string]$expected){
 $clock=[Diagnostics.Stopwatch]::StartNew()
 while($worker.InitialObservationState -cne $expected){
  if($clock.Elapsed.TotalSeconds -gt 5){throw ('Unexpected initial observation state: '+$worker.InitialObservationState)}
  Start-Sleep -Milliseconds 20
 }
}
try{
 Assert ([RichAudio.Preparation.WorldWarmupSupervisor]::ConfigurationForGameExecutable($exe) -eq (Join-Path $game 'Plugins\RichAudio.WorldWarmup.json')) 'cached RPH assembly must not change installed sidecar location'
 # Exercise the real sidecar generator's defaults against the real supervisor
 # validator. Only inert authored game/parser identity files are read here.
 $generatedSidecar=Join-Path $root 'generated-world-warmup.json'
 & (Join-Path $repo 'tools\Prepare-WorldWarmupSidecar.ps1') -GameRoot $game -CodeWalkerRoot $cw -PowerShellPath $hostPath -OutputPath $generatedSidecar -CacheRoot (Join-Path $root '.local\generated-cache') | Out-Null
 $generated=[RichAudio.Preparation.WorldWarmupSupervisor]::ReadConfiguration($generatedSidecar,$exe)
 Assert ($generated.MaximumStageSeconds -eq 1800 -and $generated.MaximumGeometryResources -eq 262144) 'generated full-world queue budget must be accepted without the former global128-resource cap'
 $c=Configure 'complete' '[IO.File]::AppendAllText((Join-Path $OutputRoot ''done.txt''),''fixture complete'')'
 $w=StartWorker;$w.Start($configuration,$exe);$w.Start($configuration,$exe)
 Await $w @('preparation-finished-read-summary');Assert ([IO.File]::ReadAllText((Join-Path $c.OutputRoot 'done.txt')) -ceq 'fixture complete') 'repeated startup must queue exactly one worker'
 [IO.File]::AppendAllText($script,'# changed')
 $w=StartWorker;Await $w @('blocked-InvalidDataException');Assert (!(Test-Path -LiteralPath (Join-Path $c.OutputRoot 'cancel.request'))) 'input rejection mutated cancellation'
 $c=Configure 'manual-cancel' 'throw ''must not execute'''
 [IO.File]::WriteAllText((Join-Path $c.OutputRoot 'cancel.request'),'manual-stop')
 $w=StartWorker;Await $w @('cancel-request-pending')
 $c=Configure 'plugin-resume' '[IO.File]::WriteAllText((Join-Path $OutputRoot ''done.txt''),''resumed'')'
 [IO.File]::WriteAllText((Join-Path $c.OutputRoot 'cancel.request'),('plugin-startup:'+[Guid]::NewGuid().ToString('N')))
 $w=StartWorker;Await $w @('preparation-finished-read-summary');Assert (@(Get-ChildItem -LiteralPath $c.OutputRoot -Filter 'cancel.request.acknowledged-*').Count -eq 1) 'own unload marker not retained/acknowledged'

 # Validate the unbound queue separately so a prior successful write cannot
 # make the wrong-session rejection pass through the already-accepted guard.
 $frequency=[Diagnostics.Stopwatch]::Frequency;$session='a'*32;$pose=[double[]]@(1.25,-2.5,3)
 $validation=[RichAudio.Preparation.WorldWarmupSupervisor]::new();$workers.Add($validation)
 $staleTicks=[Diagnostics.Stopwatch]::GetTimestamp()-$frequency
 Assert (!$validation.OfferInitialObservation01($session,7,2,$staleTicks,$frequency,$pose)) 'A stale pose cannot enter the initial observation queue'
 Assert ($validation.OfferInitialObservation01($session,7,2,[Diagnostics.Stopwatch]::GetTimestamp(),$frequency,$pose)) 'A fresh pose can claim the unbound queue'
 Assert (!$validation.OfferInitialObservation01(('b'*32),8,2,[Diagnostics.Stopwatch]::GetTimestamp(),$frequency,$pose)) 'A competing session cannot replace the queued pose'
 $validation.Stop()

 $holdWorker=@'
[IO.File]::WriteAllText((Join-Path $OutputRoot 'held-ready.txt'),'ready')
$clock=[Diagnostics.Stopwatch]::StartNew()
while(!(Test-Path -LiteralPath (Join-Path $OutputRoot 'release-held.txt'))){
 if($clock.Elapsed.TotalSeconds -gt 10){throw 'Held initial observation fixture timed out'}
 Start-Sleep -Milliseconds 20
}
'@
 $c=Configure 'initial-pose' $holdWorker
 $w=StartWorker;WaitFile (Join-Path $c.OutputRoot 'held-ready.txt')
 Assert ($w.OfferInitialObservation01($session,7,2,[Diagnostics.Stopwatch]::GetTimestamp(),$frequency,$pose)) 'The owned worker accepts a fresh pose for publication'
 AwaitInitialObservation $w 'initial-position-retained'
 $positionFile=Join-Path $c.OutputRoot 'geometry/initial-observation01.json'
 $firstPose=[IO.File]::ReadAllText($positionFile)|ConvertFrom-Json
 Assert ($firstPose.Schema -eq 1 -and $firstPose.Kind -ceq 'RichAudioInitialWorldObservation01' -and
  $firstPose.GameExecutableSHA256 -ceq $c.GameExecutableSHA256 -and $firstPose.session -ceq $session -and
  $firstPose.sequence -eq 7 -and $firstPose.generation -eq 2 -and $firstPose.origin -ceq 'normal-gameplay-observation' -and
  $firstPose.listener.Count -eq 3 -and $firstPose.listener[0] -eq 1.25 -and $firstPose.listener[1] -eq -2.5 -and
  $firstPose.listener[2] -eq 3 -and $firstPose.sourceAgeMs -ge 0 -and $firstPose.sourceAgeMs -le 500) 'The initial receipt preserves the qualified first pose and its identity'
 [IO.File]::WriteAllText((Join-Path $c.OutputRoot 'release-held.txt'),'release')
 Await $w @('preparation-finished-read-summary')

 $c=Configure 'existing-initial-pose' $holdWorker
 $priorPosition=Join-Path $c.OutputRoot 'geometry/initial-observation01.json'
 [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($priorPosition))|Out-Null
 # Give the earlier receipt a fresh timestamp within the new workflow's
 # admission window. Test the byte identity of that exact pre-existing file.
 $firstPose.receivedUtc=[DateTime]::UtcNow.ToString('o',[Globalization.CultureInfo]::InvariantCulture)
 [IO.File]::WriteAllText($priorPosition,($firstPose|ConvertTo-Json -Depth 6))
 $priorHash=[RichAudio.Preparation.WorldWarmupSupervisor]::Hash($priorPosition)
 $w=StartWorker;WaitFile (Join-Path $c.OutputRoot 'held-ready.txt')
 Assert ($w.OfferInitialObservation01($session,8,2,[Diagnostics.Stopwatch]::GetTimestamp(),$frequency,[double[]]@(8,9,10))) 'A fresh offer can check an existing position receipt'
 AwaitInitialObservation $w 'existing-first-position-preserved'
 Assert (([RichAudio.Preparation.WorldWarmupSupervisor]::Hash($priorPosition)) -ceq $priorHash) 'A valid earlier receipt survives a later offer byte-for-byte'
 [IO.File]::WriteAllText((Join-Path $c.OutputRoot 'release-held.txt'),'release')
 Await $w @('preparation-finished-read-summary')

 $c=Configure 'invalid-output' 'throw ''must not execute''';$c.OutputRoot=$game
 [IO.File]::WriteAllText($configuration,($c|ConvertTo-Json -Depth 6));$w=StartWorker;Await $w @('blocked-InvalidDataException')
 $childCommand=[Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes('Start-Sleep -Seconds 60'))
 $spawn='$child=Start-Process -FilePath '+("'"+$hostPath.Replace("'","''")+"'")+' -ArgumentList @(''-NoProfile'',''-NonInteractive'',''-EncodedCommand'','''+$childCommand+''') -WindowStyle Hidden -PassThru;[IO.File]::WriteAllText((Join-Path $OutputRoot ''child.pid''),[string]$child.Id);'
 $c=Configure 'orphan' $spawn;$w=StartWorker;Await $w @('preparation-finished-read-summary');ChildGone (Join-Path $c.OutputRoot 'child.pid')
 $c=Configure 'cancel' ($spawn+'Start-Sleep -Seconds 60');$w=StartWorker;WaitFile (Join-Path $c.OutputRoot 'child.pid');$w.Stop();Await $w @('cancelled');ChildGone (Join-Path $c.OutputRoot 'child.pid')
 $c=Configure 'framework-abort' ($spawn+'Start-Sleep -Seconds 60');$w=StartWorker;WaitFile (Join-Path $c.OutputRoot 'child.pid');$callback=[Diagnostics.Stopwatch]::StartNew();$w.AbortAndCloseContainment();$callback.Stop();Assert ($callback.ElapsedMilliseconds-lt250) 'framework abort must not join the preparation worker';ChildGone (Join-Path $c.OutputRoot 'child.pid');Await $w @('cancelled')
 $c=Configure 'deadline' ($spawn+'Start-Sleep -Seconds 60');$w=StartWorker;Await $w @('deadline') 30;ChildGone (Join-Path $c.OutputRoot 'child.pid')
 'Startup supervisor fixtures passed: actual generated full-world sidecar defaults, one queued worker across repeated start, exact bindings, initial pose publication and preservation, private output, own-marker resume, manual cancellation, normal completion, orphan cleanup, cancellation, framework-abort containment and monotonic deadline. No game/RPH/audio ran.'
}finally{
 foreach($w in $workers){$w.Stop()}
 Start-Sleep -Milliseconds 2200
 $resolved=[IO.Path]::GetFullPath($root);if(!$resolved.StartsWith([IO.Path]::GetFullPath($private)+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Fixture cleanup escaped private root'}
 Remove-Item -LiteralPath $resolved -Recurse -Force
}
