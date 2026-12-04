#requires -Version 5.1
$ErrorActionPreference = 'Stop'
$fixture = Join-Path ([IO.Path]::GetTempPath()) ('ra-npc-graph-' + [guid]::NewGuid().ToString('N') + '.json')
Import-Module (Join-Path $PSScriptRoot '../tools/StockNpcGraphDecode.psm1') -Force

function Check([bool]$Condition, [string]$Message) {
    if (!$Condition) { throw $Message }
}
function Expect-Failure([scriptblock]$Operation, [string]$Expected) {
    try { & $Operation } catch {
        Check ($_.Exception.Message -match $Expected) "Expected '$Expected', got '$($_.Exception.Message)'."
        return
    }
    throw "Expected '$Expected' failure."
}

$awc = 'a' * 64
$archive = 'update/example/dlc.rpf'
$entry = "$archive/audio/prototipo_npc.awc"
$bank = [pscustomobject]@{
    model = 'prototipo'; modelHash = '7e8f677f'; archive = $archive; entry = $entry
    awcSha256 = $awc; archiveSha256 = 'b' * 64
}
function New-Channel([int]$Index, [string]$FullHash, [string]$Id, [int]$Frames) {
    [pscustomobject]@{
        Index = $Index; FullRelStreamHash = $FullHash; MaskedAwcStreamId = $Id
        State = 'verified-installed-container-and-stream'; CandidateCount = 1
        Candidates = @([pscustomobject]@{Path = $entry; SourceArchive = $archive})
        AwcSHA256 = $awc
        Stream = [pscustomobject]@{StreamId = $Id; Frames = $Frames; SampleRate = 32000; Codec = 0; RecoveredName = 'irrelevant'}
    }
}
function New-EmptyChannel([int]$Index) {
    [pscustomobject]@{
        Index = $Index; FullRelStreamHash = '00000000'; MaskedAwcStreamId = '00000000'
        State = 'unused-channel'; CandidateCount = 0; Candidates = @(); AwcSHA256 = $null; Stream = $null
    }
}
function New-Catalogue {
    $links = @(
        New-Channel 0 'a0000101' '00000101' 9001
        New-Channel 1 '40000202' '00000202' 9102
        New-EmptyChannel 2
        New-EmptyChannel 3
        New-Channel 4 '20000404' '00000404' 9404
        New-Channel 5 '80000505' '00000505' 9505
    )
    [pscustomobject]@{
        Schema = 1; Stage = 'codewalker-resolved-installation-model'; ParserErrorCount = 0
        InputBinding = [pscustomobject]@{CodeWalkerCoreSHA256 = 'c' * 64; GameExecutableSHA256 = 'd' * 64}
        Vehicles = @([pscustomobject]@{
            Model = 'prototipo'; ModelHash = '7e8f677f'
            Sounds = [pscustomobject]@{
                EngineAccel = [pscustomobject]@{Hash = '33333333'; ParserType = 'Dat54GranularSound'}
                EngineAccelNPC = [pscustomobject]@{Hash = 'eeeeeeee'; ParserType = 'Dat54GranularSound'; ChannelLinks = $links}
            }
        })
    }
}
function Write-Catalogue($Catalogue) {
    [IO.File]::WriteAllText($fixture, ($Catalogue | ConvertTo-Json -Depth 12))
    (Get-FileHash -LiteralPath $fixture).Hash
}
function Read-Plan($Catalogue) {
    $pin = Write-Catalogue $Catalogue
    Read-StockNpcGraphPlan -CatalogFile $fixture -CatalogSha256 $pin -Bank $bank
}
function New-AwcStream([uint32]$Id, [int]$Frames) {
    [pscustomobject]@{
        Hash = [pscustomobject]@{Hash = $Id}
        Name = 'wrong_display_name'; SampleCount = $Frames; SamplesPerSecond = 32000
        FormatChunk = [pscustomobject]@{Codec = 0}
    }
}

try {
    $plan = Read-Plan (New-Catalogue)
    Check ($plan.GraphHash -eq 'eeeeeeee') 'Only the NPC sound graph supplies the stream plan.'
    Check (($plan.Channels.Name -join ',') -ceq 'engine_accel,exhaust_accel,engine_idle,exhaust_idle') 'Roles must follow NPC graph slots.'
    Check (($plan.Channels.Index -join ',') -eq '0,1,4,5') 'Reserved graph slots must stay unused.'
    Check ($plan.ArchiveSha256 -eq $bank.archiveSha256) 'The caller must provide a physical archive pin.'
    $streams = @(
        New-AwcStream 0x505 9505
        New-AwcStream 0x202 9102
        New-AwcStream 0x404 9404
        New-AwcStream 0x101 9001
    )
    $ordered = @(Select-StockNpcGraphStreams -Plan $plan -AwcStreams $streams)
    Check (($ordered.Stream.SampleCount -join ',') -eq '9001,9102,9404,9505') 'Physical stream selection must follow masked IDs and graph order.'
    Check (($ordered.Channel.Index -join ',') -eq '0,1,4,5') 'Graph indices must survive stream selection.'

    $pin = Write-Catalogue (New-Catalogue)
    Expect-Failure { Read-StockNpcGraphPlan -CatalogFile $fixture -CatalogSha256 ('0' * 64) -Bank $bank } 'digest'
    $catalogue = New-Catalogue
    $catalogue.Vehicles[0].Sounds.EngineAccelNPC = $null
    Expect-Failure { Read-Plan $catalogue } 'NPC graph'
    $catalogue = New-Catalogue
    $catalogue.Vehicles[0].Sounds.EngineAccelNPC.ChannelLinks[2].FullRelStreamHash = '20000000'
    Expect-Failure { Read-Plan $catalogue } 'unused'
    $catalogue = New-Catalogue
    $catalogue.Vehicles[0].Sounds.EngineAccelNPC.ChannelLinks[0].Candidates[0].SourceArchive = 'different.rpf'
    Expect-Failure { Read-Plan $catalogue } 'archive|entry'
    $catalogue = New-Catalogue
    $catalogue.Vehicles[0].Sounds.EngineAccelNPC.ChannelLinks[0].AwcSHA256 = '0' * 64
    Expect-Failure { Read-Plan $catalogue } 'AWC.*digest'
    $catalogue = New-Catalogue
    $catalogue.Vehicles[0].Sounds.EngineAccelNPC.ChannelLinks[0].Stream.Frames = '9001'
    Expect-Failure { Read-Plan $catalogue } 'frame'
    $streams[0].SampleCount++
    Expect-Failure { Select-StockNpcGraphStreams -Plan $plan -AwcStreams $streams } 'format|frame'
    $streams[0].SampleCount--
    $streams += New-AwcStream 0x606 9606
    Expect-Failure { Select-StockNpcGraphStreams -Plan $plan -AwcStreams $streams } 'exactly four'
    $streams[0] = $streams[1]
    Expect-Failure { Select-StockNpcGraphStreams -Plan $plan -AwcStreams $streams[0..3] } 'distinct|unique'

    $catalogue = New-Catalogue
    $catalogue.Vehicles[0].Model = 'fleet_vehicle'
    $catalogue.Vehicles[0].ModelHash = '00000001'
    $bank.model = 'fleet_vehicle'
    $bank.modelHash = '00000001'
    $npcLinks = $catalogue.Vehicles[0].Sounds.EngineAccelNPC.ChannelLinks
    $playerLinks = @(
        $npcLinks[0]; $npcLinks[1]
        New-Channel 2 '80000303' '00000303' 9303
        New-Channel 3 '60000304' '00000304' 9304
        $npcLinks[4]; $npcLinks[5]
    )
    $catalogue.Vehicles[0].Sounds.EngineAccel | Add-Member -NotePropertyName ChannelLinks -NotePropertyValue $playerLinks
    $pin = Write-Catalogue $catalogue
    $playerPlan = Read-StockInstalledGraphPlan -CatalogFile $fixture -CatalogSha256 $pin -Bank $bank -Context player
    $npcPlan = Read-StockInstalledGraphPlan -CatalogFile $fixture -CatalogSha256 $pin -Bank $bank -Context npc
    Check (($playerPlan.Channels.Name -join ',') -ceq 'engine_accel,exhaust_accel,engine_decel,exhaust_decel,engine_idle,exhaust_idle') 'Player roles must bind all six exact graph channels.'
    Check (($npcPlan.Channels.Index -join ',') -eq '0,1,4,5') 'NPC plans must still reserve the deceleration slots.'
    Check ($playerPlan.ModelHash -eq '00000001' -and $playerPlan.GraphHash -eq '33333333') 'The requested model and player graph must be retained.'
    $rates = @(44100,48000,22000,22000,24001,24000)
    for($i=0;$i -lt 6;$i++){$playerLinks[$i].Stream.SampleRate=$rates[$i]}
    $pin=Write-Catalogue $catalogue
    $mixed=Read-StockInstalledGraphPlan -CatalogFile $fixture -CatalogSha256 $pin -Bank $bank -Context player
    Check (($mixed.Channels.SampleRate -join ',') -eq ($rates -join ',')) 'Each PCM0 graph channel must retain its exact native rate.'
    $playerLinks[4].Stream.SampleRate=24000.5
    $bad=Write-Catalogue $catalogue
    Expect-Failure {Read-StockInstalledGraphPlan -CatalogFile $fixture -CatalogSha256 $bad -Bank $bank -Context player} 'rate|format|bounds'
    $playerLinks[4].Stream.SampleRate=24001
    $pin=Write-Catalogue $catalogue
    $repeat = @($playerLinks | ForEach-Object { $_ | ConvertTo-Json -Depth 8 | ConvertFrom-Json })
    foreach ($i in 0,1) {
        $repeat[$i] | Add-Member -NotePropertyName ContainerHash -NotePropertyValue '00000050'
        $repeat[$i+2] = $repeat[$i] | ConvertTo-Json -Depth 8 | ConvertFrom-Json
        $repeat[$i+2].Index = $i+2
    }
    $catalogue.Vehicles[0].Sounds.EngineAccel.ChannelLinks = $repeat
    $repeatPlan = Read-StockInstalledGraphPlan -CatalogFile $fixture -CatalogSha256 (Write-Catalogue $catalogue) -Bank $bank -Context player
    $physical = @($repeatPlan.Channels | Sort-Object Id -Unique | ForEach-Object { $physicalStream=New-AwcStream $_.Id $_.Frames; $physicalStream.SamplesPerSecond=$_.SampleRate; $physicalStream })
    Check ((Select-StockInstalledGraphStreams -Plan $repeatPlan -AwcStreams $physical).Count -eq 6) 'Six slots must read the exact four intended physical streams.'
    $repeat[2].ContainerHash = '00000051'
    Expect-Failure { Read-StockInstalledGraphPlan -CatalogFile $fixture -CatalogSha256 (Write-Catalogue $catalogue) -Bank $bank -Context player } 'distinct|container'
    $catalogue.Vehicles[0].Sounds.EngineAccel.ChannelLinks = $playerLinks
    $pin = Write-Catalogue $catalogue
    $bank.modelHash = '00000002'
    Expect-Failure { Read-StockInstalledGraphPlan -CatalogFile $fixture -CatalogSha256 $pin -Bank $bank -Context player } 'exact installed model'
    Write-Output 'PASS exact four-stream X80 NPC graph and physical AWC controls.'
} finally {
    if ([IO.File]::Exists($fixture)) { [IO.File]::Delete($fixture) }
}
