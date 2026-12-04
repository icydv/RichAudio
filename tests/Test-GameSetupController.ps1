#requires -Version 7
[CmdletBinding()]
param(
    [string]$PayloadRoot,
    [string]$GameRoot,
    [ValidateSet('Check','SetupGame','RefreshGame','RebuildGameSetup','ResumeGameSetup','StockSoundsOnly','FollowGameSounds')]
    [string]$Action = 'Check',
    [string]$ExpectedState
)
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$out = Join-Path $repo ('.local/game-setup-controller-' + [guid]::NewGuid().ToString('N'))
[IO.Directory]::CreateDirectory($out) | Out-Null
$csc = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
$sources = @(
    'src/acoustics/integration/WorldWarmupSupervisor.cs'
    'src/acoustics/bridge/Integration/GameSetupController.cs'
    'src/acoustics/settings/InGame/MenuContracts.cs'
    'src/acoustics/settings/InGame/MonolithGeometry.cs'
) | ForEach-Object { Join-Path $repo $_ }
$dll = Join-Path $out 'Controller.dll'
& $csc /nologo /langversion:5 /target:library /warnaserror+ /platform:x64 /r:System.Runtime.Serialization.dll ('/out:' + $dll) @sources
if ($LASTEXITCODE -ne 0) { throw 'Controller compilation failed.' }
Add-Type -Path $dll
function Wait-Idle($Controller) {
    $timer = [Diagnostics.Stopwatch]::StartNew()
    while ($Controller.Busy -and $timer.Elapsed.TotalSeconds -lt 7205) { Start-Sleep -Milliseconds 30 }
    if ($Controller.Busy) { throw 'Controller remained busy.' }
    $Controller.Snapshot
}
function Assert([bool]$Condition, [string]$Message) { if (!$Condition) { throw $Message } }
function Invoke-MenuAction($Controller, [string]$Name) {
    Assert ($Controller.Request([RichAudio.Settings.InGame.MenuAction]$Name)) "Action refused: $Name"
    Wait-Idle $Controller
}
if ($PayloadRoot) {
    if (!$GameRoot) { throw 'Specify the corresponding offline game root.' }
    $binding = (Get-FileHash -LiteralPath (Join-Path $PayloadRoot 'setup/launcher.json')).Hash.ToLowerInvariant()
    $controller = [RichAudio.Integration.GameSetupController]::new($PayloadRoot,(Join-Path $GameRoot 'GTA5_Enhanced.exe'),$binding)
    try {
        Assert ($controller.RequestCheck()) 'Initial check refused.'
        $result = Wait-Idle $controller
        if ($Action -ne 'Check') { $result = Invoke-MenuAction $controller $Action }
        $result | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $out 'result.json')
        $result | Select-Object State,Profile,Phase,Policy,Selected,Prepared,Active,Reason
        if ($ExpectedState) { Assert ($result.State -ceq $ExpectedState) ('Expected ' + $ExpectedState + ', got ' + $result.State + ' ' + $result.Reason) }
        Write-Output $out
    } finally { $controller.Dispose() }
    return
}
$game = Join-Path $out 'game with spaces'
$payload = Join-Path $game 'scripts/RichAudio/payload'
$store = Join-Path $out 'external store'
foreach ($dir in @('runtime','tools','setup')) { [IO.Directory]::CreateDirectory((Join-Path $payload $dir)) | Out-Null }
[IO.Directory]::CreateDirectory($store) | Out-Null
$exe = Join-Path $game 'GTA5_Enhanced.exe'
'Authored installation' | Set-Content -LiteralPath $exe
$worker = Join-Path $payload 'tools/Prepare-GameSetup.mjs'
@'
import fs from 'node:fs';
import path from 'node:path';
const a = Object.fromEntries(process.argv.slice(2).reduce((out,v,i,all) => i%2 ? out : [...out,[v,all[i+1]]], []));
const store = a['--store'], policy = a['--policy'];
const ready = path.join(store, 'fixture.ready'), cancel = path.join(store, 'fixture.cancel');
fs.appendFileSync(path.join(store,'calls.jsonl'), JSON.stringify(a)+'\n');
let state = fs.existsSync(ready) ? 'Ready' : 'NeedsBuild';
if (a['--action']==='cancel') { fs.writeFileSync(cancel,'yes'); state='Cancelled'; }
if (a['--action']==='setup') {
  fs.writeFileSync(path.join(store,'status.json'), JSON.stringify({runId:a['--run-id'],phase:'Preparing fixture',completed:0,total:1,
    requiredPayloadBytes:16384,payloadSizeExact:false,confirmedPayloadBytes:8192,reusedPayloadBytes:4096}));
  fs.writeFileSync(path.join(store,'began'), 'yes');
  for(let i=0;i<1200 && !fs.existsSync(cancel);i++) await new Promise(r=>setTimeout(r,10));
  state=fs.existsSync(cancel)?'Cancelled':'Failed';
}
if (['resume','refresh','rebuild'].includes(a['--action'])) { fs.writeFileSync(ready,policy);state='Ready'; }
const reuseControl=path.join(store,'reuse-control');
const forcedReuse=fs.existsSync(reuseControl)?fs.readFileSync(reuseControl,'utf8').trim():null;
const result = {state,policy,profile:'Vanilla',hadGeneration:fs.existsSync(ready),phase:'proof',
 generationId:'a'.repeat(64),receiptSha256:'b'.repeat(64),fileSelectionObserved:true,liveMountObserved:false,
 preparedPayloadBytes:state==='Ready'?16384:null,reusedPayloadBytes:state==='Ready'&&a['--action']!=='check'?(forcedReuse==='zero'?0:8192):null,
 preparedSoundObjects:state==='Ready'?4:null,preparedMapObjects:state==='Ready'?2:null,remainingBankGroups:state==='Ready'?0:null,
 verification:a['--action']==='check'?'last-publication':null,
 metrics:a['--action']==='refresh'?{installedBanks:{reused:forcedReuse==='high'?5:(forcedReuse==='zero'||policy==='stock-only'?2:-1)}}:null,
 sourceRows:state==='Ready'?[{model:'Blade',modelHash:1,role:'npc',classification:'custom',selectedLayer:'mods',
 basis:'verified bytes',eligible:policy==='follow-game',prepared:true,components:[{id:'exhaust',path:'audio/blade.awc',sha256:'c'.repeat(64)},{id:'engine',path:'audio/blade.awc'}]}, {model:'Bifta',modelHash:2,role:'npc',classification:'unknown',eligible:false,prepared:true,eligibilityReason:'assignment unverified'}]:[]};
fs.writeFileSync(a['--result-file'],JSON.stringify(result));
'@ | Set-Content -LiteralPath $worker -Encoding utf8NoBOM
'{}' | Set-Content -LiteralPath (Join-Path $payload 'setup/config.json')
Copy-Item (Get-Command node.exe).Source (Join-Path $payload 'runtime/node.exe')
& (Join-Path $repo 'tools/Write-GameSetupLauncher.ps1') -PayloadRoot $payload -Store $store -Files @('runtime/node.exe','tools/Prepare-GameSetup.mjs','setup/config.json')
$binding = (Get-FileHash -LiteralPath (Join-Path $payload 'setup/launcher.json')).Hash.ToLowerInvariant()
$controller = [RichAudio.Integration.GameSetupController]::new($payload,$exe,$binding)
try {
    Assert ($controller.RequestCheck()) 'Initial check refused'
    $first = Wait-Idle $controller
    Assert ($first.CanSetup -and $first.Policy -ceq 'follow-game') 'First installation must offer setup and follow GTA by default'
    Assert ($controller.Request([RichAudio.Settings.InGame.MenuAction]::SetupGame)) 'Setup refused'
    Assert ($controller.Snapshot.Storage -match 'Estimating') 'Cold setup must show the unknown storage requirement.'
    $wait = [Diagnostics.Stopwatch]::StartNew()
    while (!(Test-Path (Join-Path $store 'began')) -and $wait.Elapsed.TotalSeconds -lt 8) { Start-Sleep -Milliseconds 30 }
    Assert ($controller.Snapshot.CanCancel) 'Running setup must be cancellable'
    while ($controller.Snapshot.Storage -notlike 'At least*' -and $wait.Elapsed.TotalSeconds -lt 8) { Start-Sleep -Milliseconds 30 }
    Assert ($controller.Snapshot.Storage -ceq 'At least 16,384 B needed / 8,192 B confirmed / 4,096 B reused') 'Measured lower bound or reuse missing from progress.'
    Assert (!$controller.Request([RichAudio.Settings.InGame.MenuAction]::RefreshGame)) 'Parallel start accepted'
    Assert ($controller.Request([RichAudio.Settings.InGame.MenuAction]::CancelGameSetup)) 'Cancellation refused'
    $paused = Wait-Idle $controller
    Assert $paused.CanResume 'Joined cancelled setup must offer resume'
    $ready = Invoke-MenuAction $controller 'ResumeGameSetup'
    Assert ($ready.Storage -ceq '16,384 B prepared / 8,192 B reused') 'Published payload size or reuse missing.'
    Assert ($ready.Selected -ceq '2 roles · 1 eligible · 1 held') 'Role totals must count bindings, not component rows.'
    Assert ($ready.CanRefresh -and $ready.CanRebuild -and !$ready.CanSetup) 'Prepared installation actions differ'
    Assert (($ready.Sources -join ' ') -match '(?is)blade.*npc.*exhaust' -and ($ready.Sources -join ' ') -match 'custom') 'Missing selected role/component proof'
    $stock = Invoke-MenuAction $controller 'StockSoundsOnly'
    Assert ($stock.Policy -ceq 'stock-only') 'Requested policy lost'
    Assert ($stock.Selected -ceq 'Last setup · 2 roles · 0 eligible · 2 held') 'Stock-only availability and held counts differ.'
    Assert ($stock.Storage -ceq '16,384 B prepared') 'Read-only check implied a bank or byte reuse count.'
    $saved = Get-Content -Raw (Join-Path $store 'audio-source-policy.json') | ConvertFrom-Json
    Assert ($saved.audioSourcePolicy -ceq 'stock-only') 'Policy preference not persisted'
    $refresh = Invoke-MenuAction $controller 'RefreshGame'
    Assert ($refresh.Storage -ceq '16,384 B prepared / 8,192 B reused (2 banks)') 'Verified warm bank count missing.'
    $calls = Get-Content (Join-Path $store 'calls.jsonl') | ConvertFrom-Json
    Assert ($calls[-1].'--game-root' -ieq $game -and $calls[-1].'--policy' -ceq 'stock-only') 'Wrong installation or preference sent'
    Assert ($refresh.Active -match 'unverified|unconfirmed') 'Offline preparation promoted a live state'
    $null = Invoke-MenuAction $controller 'FollowGameSounds'
    $bad = Invoke-MenuAction $controller 'RefreshGame'
    Assert ($bad.Storage -ceq '16,384 B prepared / 8,192 B reused') 'Out-of-range bank count reached the menu.'
    $forcedReuse = Join-Path $store 'reuse-control'
    'high' | Set-Content -LiteralPath $forcedReuse
    $bad = Invoke-MenuAction $controller 'RefreshGame'
    Assert ($bad.Storage -ceq '16,384 B prepared / 8,192 B reused') 'Bank count exceeded the number of prepared sound objects.'
    'zero' | Set-Content -LiteralPath $forcedReuse
    $bad = Invoke-MenuAction $controller 'RefreshGame'
    Assert ($bad.Storage -ceq '16,384 B prepared / 0 B reused') 'Positive bank reuse accompanied zero reused bytes.'
    $calls = Get-Content (Join-Path $store 'calls.jsonl') | ConvertFrom-Json
    Add-Content -LiteralPath $worker -Value '// changed'
    $invalid = Invoke-MenuAction $controller 'RebuildGameSetup'
    Assert ($invalid.State -ceq 'Failed' -and !$invalid.CanSetup) 'Changed coordinator entered run'
    Assert ((Get-Content (Join-Path $store 'calls.jsonl')).Count -eq $calls.Count) 'Unbound code executed'
    "PASS compiled setup controller. $out"
} finally { $controller.Dispose() }
