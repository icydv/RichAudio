# Run with Windows PowerShell 5.1: the existing CodeWalker dev46 requires .NET Framework.
[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][string]$GameRoot,
    [Parameter(Mandatory=$true)][string]$CodeWalkerRoot,
    [Parameter(Mandatory=$true)][string]$Archive,
    [string]$EntryPath='',
    [string]$EntryListPath='',
    [string]$OutputRoot='',
    [int]$MaxResourceBytes=134217728,
    [string]$ExportScriptPath='',
    [hashtable]$ParserSession,
    [switch]$LoadKeys,
    [switch]$HashArchive
)
$ErrorActionPreference='Stop'
$phaseClock=[Diagnostics.Stopwatch]::StartNew()
if ($PSVersionTable.PSEdition -eq 'Core') { throw 'Run this extractor with Windows PowerShell 5.1; conversion uses Node separately.' }
$scriptFile=if($ExportScriptPath){[IO.Path]::GetFullPath($ExportScriptPath)}else{$PSCommandPath}
if(!$scriptFile){throw 'Supply ExportScriptPath when loading this tool as a ScriptBlock.'}
$repo=[IO.Path]::GetFullPath((Join-Path (Split-Path $scriptFile -Parent) '..')).TrimEnd('\')
if (!$OutputRoot) {$OutputRoot=Join-Path $repo ('.local\collision-export-'+[DateTime]::UtcNow.ToString('yyyyMMddTHHmmssfff'))}
$game=[IO.Path]::GetFullPath($GameRoot).TrimEnd('\')
$cw=[IO.Path]::GetFullPath($CodeWalkerRoot).TrimEnd('\')
$output=[IO.Path]::GetFullPath($OutputRoot).TrimEnd('\')
# Enforce private ignored storage as well as a read-only boundary around the game and parser.
$private=Join-Path $repo '.local'
if (!$output.StartsWith($private+'\',[StringComparison]::OrdinalIgnoreCase)) {throw 'Collision output must be under this checkout .local directory.'}
foreach ($inputRoot in @($game,$cw)) {if ($output.Equals($inputRoot,[StringComparison]::OrdinalIgnoreCase) -or $output.StartsWith($inputRoot+'\',[StringComparison]::OrdinalIgnoreCase)) {throw 'Output must be outside game/parser input roots.'}}
$lifecycle=Join-Path $repo 'src\acoustics\startup\CatalogLifecycle.psm1'
Import-Module (New-Module -Name RichAudioCollisionExportLifecycle -ScriptBlock ([ScriptBlock]::Create([IO.File]::ReadAllText($lifecycle)))) -Force
[void](Assert-CatalogPrivatePath $private (Join-Path $output 'placeholder'))
if ([IO.Path]::IsPathRooted($Archive) -or $Archive -match '(^|[\\/])\.\.([\\/]|$)' -or $Archive -notmatch '\.rpf$') {throw 'Provide a game-relative RPF path without traversal.'}
$archivePath=[IO.Path]::GetFullPath((Join-Path $game $Archive))
if (!$archivePath.StartsWith($game+'\',[StringComparison]::OrdinalIgnoreCase)) {throw 'Archive escaped game root.'}
if ($MaxResourceBytes -lt 1 -or $MaxResourceBytes -gt 134217728) {throw 'Resource limit must be 1..134217728 bytes.'}
if([bool]$EntryPath -eq [bool]$EntryListPath){throw 'Supply exactly one EntryPath or private EntryListPath.'}
$requested=if($EntryListPath){
    $listIO=Get-CatalogIOPath ([IO.Path]::GetFullPath($EntryListPath))
    if([IO.FileInfo]::new($listIO).Length -gt 1048576){throw 'Entry list byte limit.'}
    @([IO.File]::ReadAllText($listIO)|ConvertFrom-Json)
}else{@($EntryPath)}
if($requested.Count -lt 1 -or $requested.Count -gt 256){throw 'An export batch must contain 1..256 exact YBN paths.'}
$poolRequested=$EntryListPath -and $requested.Count -gt 1 -and $env:RICHAUDIO_COLLISION_CONVERTER_POOL -ceq '4'
if($poolRequested){
    foreach($name in @('batch-progress.json','batch-receipt.json')){
        $target=Get-CatalogIOPath (Join-Path $output $name)
        if([IO.File]::Exists($target) -or [IO.Directory]::Exists($target)){throw 'The collision converter pool requires a fresh batch output directory.'}
    }
}
$needles=New-Object 'Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
foreach($pathValue in $requested){if($pathValue -isnot [string]){throw 'Entry list contains a non-string.'};$needle=$pathValue.Replace('\','/').ToLowerInvariant().TrimStart('/');if($needle -notmatch '\.ybn$' -or $needle -match '(^|/)\.\.(/|$)' -or !$needles.Add($needle)){throw 'Exact, unique YBN entry paths are required.'}}
[IO.Directory]::CreateDirectory((Get-CatalogIOPath $output))|Out-Null
if($ParserSession -and (!$LoadKeys -or $ParserSession.GameRoot -ine $game -or $ParserSession.CodeWalkerRoot -ine $cw)){
    throw 'Collision parser session input differs'
}
if(!$ParserSession -or !$ParserSession.Initialized){
foreach ($name in @('SharpDX.dll','SharpDX.Mathematics.dll','CodeWalker.Core.dll')) {[Reflection.Assembly]::Load([IO.File]::ReadAllBytes((Join-Path $cw $name)))|Out-Null}
$netstandard=Join-Path ([Runtime.InteropServices.RuntimeEnvironment]::GetRuntimeDirectory()) 'netstandard.dll'
if(!(Test-Path -LiteralPath $netstandard)){$netstandard=Join-Path ([Runtime.InteropServices.RuntimeEnvironment]::GetRuntimeDirectory()) 'Facades\netstandard.dll'}
if(!(Test-Path -LiteralPath $netstandard)){throw '.NET Framework netstandard facade is required for the existing parser.'}
$references=@((Join-Path $cw 'CodeWalker.Core.dll'),(Join-Path $cw 'SharpDX.dll'),(Join-Path $cw 'SharpDX.Mathematics.dll'),'System.Web.Extensions.dll',$netstandard)
Add-Type -Path (Join-Path $repo 'src\acoustics\world\CodeWalkerCollisionAdapter.cs') -ReferencedAssemblies $references
if ($LoadKeys) {
    $initHelper=Join-Path $repo 'src\acoustics\startup\CodeWalkerInitialization01.psm1'
    Import-Module (New-Module -Name RichAudioCodeWalkerInitialization01 -ScriptBlock ([ScriptBlock]::Create([IO.File]::ReadAllText($initHelper)))) -Force
    $initialization=Initialize-InstalledCodeWalker01 -GameRoot $game
}
if($ParserSession){$ParserSession.Initialized=$true}
}
$setupEnd=$phaseClock.Elapsed.TotalMilliseconds
function ByteHash([byte[]]$Bytes) {$h=[Security.Cryptography.SHA256]::Create();try {([BitConverter]::ToString($h.ComputeHash($Bytes))).Replace('-','').ToLowerInvariant()}finally{$h.Dispose()}}
function FileHash([string]$Path){
    $stream=[IO.FileStream]::new($Path,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read,64KB,[IO.FileOptions]::SequentialScan)
    $h=[Security.Cryptography.SHA256]::Create()
    try{([BitConverter]::ToString($h.ComputeHash($stream))).Replace('-','').ToLowerInvariant()}
    finally{$h.Dispose();$stream.Dispose()}
}
function WritePrivateJson([string]$Path,$Value){[void](Write-CatalogAtomicJson -PrivateRoot $output -Path $Path -Value $Value -Depth 16)}
function Start-CollisionConverterBatch([string]$NodeExecutable,[string]$Script,[string]$OutputRoot,[switch]$Pool) {
    $start=[Diagnostics.ProcessStartInfo]::new($NodeExecutable)
    $mode=if($Pool){'--batch-pool'}else{'--batch-stream'}
    $start.Arguments='"'+$Script+'" '+$mode+' "'+$OutputRoot+'"'
    $start.UseShellExecute=$false
    $start.CreateNoWindow=$true
    $start.RedirectStandardInput=$true
    $start.RedirectStandardOutput=$true
    $start.StandardOutputEncoding=[Text.UTF8Encoding]::new($false,$true)
    # Stderr inherits the exporter's owned diagnostic stream.
    $process=[Diagnostics.Process]::Start($start)
    if(!$process){throw 'Could not start the owned collision batch converter.'}
    $process
}
function Invoke-CollisionConverterBatch([Diagnostics.Process]$Process,[int]$Sequence,[string]$NormalizedName) {
    if($Sequence -lt 0 -or $Sequence -ge 256 -or $NormalizedName -cnotmatch '^[a-f0-9]{24}\.normalized\.json$'){
        throw 'Invalid collision batch conversion request.'
    }
    $request=[ordered]@{id=$Sequence;input=$NormalizedName}|ConvertTo-Json -Compress
    $Process.StandardInput.WriteLine($request)
    $Process.StandardInput.Flush()
    Read-CollisionConverterReply $Process $Sequence 268435456
}
function Read-CollisionConverterReply([Diagnostics.Process]$Process,[int]$Sequence,[int]$LineLimit) {
    $line=$Process.StandardOutput.ReadLine()
    if($null -eq $line -or $line.Length -gt $LineLimit){throw 'Collision batch converter did not publish a bounded reply.'}
    $reply=$line|ConvertFrom-Json
    if(($reply.id -isnot [int] -and $reply.id -isnot [long]) -or $reply.id -ne $Sequence -or $reply.ok -isnot [bool]){
        throw 'Collision batch converter reply sequence or disposition is invalid.'
    }
    if($reply.ok -and (!$reply.result -or $reply.result.resourceId -cnotmatch '^[a-f0-9]{24}$' -or
       $reply.result.indexSHA256 -cnotmatch '^[a-f0-9]{64}$')){
        throw 'Collision batch converter reply is missing its result identity.'
    }
    $reply
}
function Close-CollisionConverterBatch([Diagnostics.Process]$Process,[bool]$Completed) {
    try{
        if($Completed){
            $Process.StandardInput.Close()
            if($null -ne $Process.StandardOutput.ReadLine()){throw 'Unsolicited collision batch converter reply.'}
            $Process.WaitForExit()
            if($Process.ExitCode -ne 0){throw 'Collision batch converter exited unsuccessfully.'}
        }
    }finally{
        try{
            if(!$Process.HasExited){
                try{$Process.Kill()}
                catch [InvalidOperationException]{if(!$Process.HasExited){throw}}
                $Process.WaitForExit()
            }
        }finally{$Process.Dispose()}
    }
}
function Get-CollisionConverterPoolOrdinals([long[]]$Lengths) {
    if($Lengths.Count -lt 2 -or $Lengths.Count -gt 256){return}
    $eligible=[Collections.Generic.List[int]]::new()
    [long]$total=0
    for($i=0;$i -lt $Lengths.Count;$i++){
        $length=$Lengths[$i]
        if($length -lt 1){return}
        $total+=$length
        if($total -gt 384MB){return}
        if($length -le 4MB){$eligible.Add($i)}
    }
    if($eligible.Count -ge 2){$eligible.ToArray()}
}
function Invoke-CollisionConverterPool([string]$NodeExecutable,[string]$Script,[string]$OutputRoot,[string[]]$Names) {
    $process=Start-CollisionConverterBatch $NodeExecutable $Script $OutputRoot -Pool
    $completed=$false
    try{
        $request=ConvertTo-Json -InputObject $Names -Compress
        $process.StandardInput.WriteLine($request)
        $process.StandardInput.Close()
        $replies=@(for($sequence=0;$sequence -lt $Names.Count;$sequence++){
            Read-CollisionConverterReply $process $sequence 65536
        })
        $completed=$true
    }finally{Close-CollisionConverterBatch $process $completed}
    $replies
}
function Invoke-StagedCollisionConversion([string]$NodeExecutable,[string]$Script,[string]$OutputRoot,[string[]]$Names,[long[]]$Lengths) {
    if($Names.Count -lt 1 -or $Names.Count -gt 256 -or $Names.Count -ne $Lengths.Count){throw 'Invalid staged collision conversion roster.'}
    $pooledOrdinals=@(Get-CollisionConverterPoolOrdinals $Lengths)
    $serialCount=$Names.Count-$pooledOrdinals.Count
    if(!$pooledOrdinals.Count){
        [Console]::Error.WriteLine('Collision converter batch: stream ('+$Names.Count+' normalized resources).')
    }elseif(!$serialCount){
        [Console]::Error.WriteLine('Collision converter batch: pool ('+$Names.Count+' normalized resources).')
    }else{
        [Console]::Error.WriteLine('Collision converter batch: split ('+$Names.Count+' normalized resources; '+$pooledOrdinals.Count+' pooled; '+$serialCount+' streamed).')
    }
    $replies=[object[]]::new($Names.Count)
    if($pooledOrdinals.Count){
        $pooledNames=@(foreach($ordinal in $pooledOrdinals){$Names[$ordinal]})
        $pooled=@(Invoke-CollisionConverterPool $NodeExecutable $Script $OutputRoot $pooledNames)
        for($i=0;$i -lt $pooledOrdinals.Count;$i++){
            $ordinal=$pooledOrdinals[$i]
            $reply=$pooled[$i]
            $reply.id=$ordinal
            $replies[$ordinal]=$reply
        }
    }
    if($serialCount){
        # The pool is joined before the serial child processes the remaining files.
        $process=Start-CollisionConverterBatch $NodeExecutable $Script $OutputRoot
        $completed=$false
        try{
            $sequence=0
            for($ordinal=0;$ordinal -lt $Names.Count;$ordinal++){
                if($null -ne $replies[$ordinal]){continue}
                $reply=Invoke-CollisionConverterBatch $process $sequence $Names[$ordinal]
                $sequence+=1
                $reply.id=$ordinal
                $replies[$ordinal]=$reply
            }
            $completed=$true
        }finally{Close-CollisionConverterBatch $process $completed}
    }
    $replies
}
function FindEntry($Rpf) {
    foreach($entry in $Rpf.AllEntries) {if($needles.Contains($entry.Path.Replace('\','/').ToLowerInvariant().TrimStart('/'))) {[pscustomobject]@{Rpf=$Rpf;Entry=$entry}}}
    foreach($child in $Rpf.Children) {FindEntry $child}
}
$before=Get-Item -LiteralPath $archivePath
$beforeLength=$before.Length;$beforeWrite=$before.LastWriteTimeUtc
$heldPins=if($ParserSession){$ParserSession.HeldArchiveBeforeSHA256}
$heldBeforeHash=if($HashArchive -and $null -ne $heldPins){$heldPins[$Archive]}
if($heldBeforeHash -and $heldBeforeHash -cnotmatch '^[a-f0-9]{64}$'){throw 'Invalid held archive digest'}
$beforeHash=if($HashArchive){if($heldBeforeHash){$heldBeforeHash}else{FileHash $archivePath}}else{$null}
$beforeHashEnd=$phaseClock.Elapsed.TotalMilliseconds
$rpf=New-Object CodeWalker.GameFiles.RpfFile($archivePath,$Archive)
$scanErrors=New-Object System.Collections.Generic.List[string]
$rpf.ScanStructure($null,[Action[string]]{param($m)$scanErrors.Add($m)})
if($rpf.LastError -or $scanErrors.Count){throw ('Archive scan failed: '+$rpf.LastError+' '+($scanErrors -join '; '))}
$matches=@(FindEntry $rpf)
$scanEnd=$phaseClock.Elapsed.TotalMilliseconds
if($matches.Count -ne $requested.Count){throw ('Expected '+$requested.Count+' exact entries, found '+$matches.Count+'. Use full catalogue paths including archive chains.')}
$pending=New-Object Collections.Generic.List[object]
$failures=New-Object Collections.Generic.List[object]
$staged=if($poolRequested){,[Collections.Generic.List[object]]::new()}
$parserHash=FileHash (Join-Path $cw 'CodeWalker.Core.dll')
$converterScript=Join-Path $repo 'src\acoustics\world\convert-collision.mjs'
$converter=$null
$conversionSequence=0
$conversionCompleted=$false
$decodeMs=0
$extractAndLoadMs=0
$normalizeMs=0
$stageNormalizedMs=0
$convertMs=0
try{
foreach($match in $matches){
 $transportPending=$false
 $entryStart=$phaseClock.Elapsed.TotalMilliseconds
 $entry=$match.Entry.Path.Replace('\','/')
 try{
    if($match.Entry.FileSize -gt $MaxResourceBytes){throw 'Encoded resource exceeds byte limit.'}
    $data=$match.Rpf.ExtractFile($match.Entry)
    if(!$data -or $data.Length -gt $MaxResourceBytes){throw 'Extracted resource missing or over byte limit.'}
    $ybn=New-Object CodeWalker.GameFiles.YbnFile;$ybn.Load($data,$match.Entry)
    if(!$ybn.Loaded -or !$ybn.Bounds){throw 'YBN did not load collision bounds.'}
    $hash=ByteHash $data
    $normalizeStart=$phaseClock.Elapsed.TotalMilliseconds
    $extractAndLoadMs+=$normalizeStart-$entryStart
    $normalized=[RichAudio.World.CodeWalkerCollisionAdapter]::Normalize($ybn.Bounds,$Archive,$entry,$hash,$data.Length)
    $stagingStart=$phaseClock.Elapsed.TotalMilliseconds
    $normalizeMs+=$stagingStart-$normalizeStart
    $normalizedBytes=[Text.Encoding]::UTF8.GetByteCount($normalized)
    if($normalizedBytes -gt 268435456){throw 'Normalized resource exceeds byte limit.'}
    $stem=if($requested.Count -eq 1){$hash.Substring(0,24)}else{(ByteHash ([Text.Encoding]::UTF8.GetBytes($match.Entry.Path+$hash))).Substring(0,24)}
    $rawPath=Assert-CatalogPrivatePath $output (Join-Path $output ($stem+'.normalized.json'))
    if($poolRequested){
        $stream=[IO.File]::Open((Get-CatalogIOPath $rawPath),[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
        try{
            $writer=[IO.StreamWriter]::new($stream,[Text.UTF8Encoding]::new($false))
            try{$writer.Write($normalized)}finally{$writer.Dispose()}
        }finally{$stream.Dispose()}
        $staged.Add([pscustomobject]@{Entry=$entry;SourceSHA256=$hash;SourceBytes=$data.Length;NormalizedName=[IO.Path]::GetFileName($rawPath);NormalizedBytes=$normalizedBytes})
        $stagingEnd=$phaseClock.Elapsed.TotalMilliseconds
        $stageNormalizedMs+=$stagingEnd-$stagingStart
        $decodeMs+=$stagingEnd-$entryStart
        continue
    }
    [IO.File]::WriteAllText((Get-CatalogIOPath $rawPath),$normalized,[Text.UTF8Encoding]::new($false))
    $stagingEnd=$phaseClock.Elapsed.TotalMilliseconds
    $stageNormalizedMs+=$stagingEnd-$stagingStart
    $decodeMs+=$stagingEnd-$entryStart
    $convertStart=$stagingEnd
    if($EntryListPath){
        $transportPending=$true
        if(!$converter){
            $node=(Get-Command node.exe -CommandType Application|Select-Object -First 1).Source
            $converter=Start-CollisionConverterBatch $node $converterScript $output
        }
        $reply=Invoke-CollisionConverterBatch $converter $conversionSequence ([IO.Path]::GetFileName($rawPath))
        $conversionSequence += 1
        $transportPending=$false
        if(!$reply.ok){throw 'Collision conversion failed; partial output has no qualified receipt.'}
        $result=$reply.result
    }else{
        $resultText=& node $converterScript $rawPath $output
        if($LASTEXITCODE -ne 0){throw 'Collision conversion failed; partial output has no qualified receipt.'}
        $result=$resultText|ConvertFrom-Json
    }
    $convertMs+=$phaseClock.Elapsed.TotalMilliseconds-$convertStart
    $pending.Add([pscustomobject]@{Entry=$entry;SourceSHA256=$hash;SourceBytes=$data.Length;Result=$result})
 }catch{
    if(!$EntryListPath -or $transportPending){throw}
    $failure=[pscustomobject]@{Entry=$entry;State='resource-import-failed';Error=$_.Exception.Message}
    if($poolRequested){$staged.Add([pscustomobject]@{Failure=$failure});continue}
    $failures.Add($failure)
 }
 WritePrivateJson (Join-Path $output 'batch-progress.json') ([ordered]@{Schema=1;Archive=$Archive;BeforeSHA256=$beforeHash;ArchiveIntegrityState='awaiting-after-sha256';Resources=@($pending.ToArray());Failures=@($failures.ToArray())})
}
if($poolRequested){
    # CodeWalker still extracts and normalizes in the original archive order.
    $ready=@($staged.Where({$_.NormalizedName}))
    $replies=@()
    if($ready.Count){
        $node=(Get-Command node.exe -CommandType Application|Select-Object -First 1).Source
        $convertStart=$phaseClock.Elapsed.TotalMilliseconds
        $replies=@(Invoke-StagedCollisionConversion $node $converterScript $output $ready.NormalizedName $ready.NormalizedBytes)
        $convertMs=$phaseClock.Elapsed.TotalMilliseconds-$convertStart
    }
    $sequence=0
    foreach($item in $staged){
        if($item.Failure){$failures.Add($item.Failure);continue}
        $reply=$replies[$sequence]
        if($null -eq $reply -or $reply.id -ne $sequence){throw 'Staged collision conversion reply ordinal differs.'}
        $sequence+=1
        if(!$reply.ok){
            $failures.Add([pscustomobject]@{Entry=$item.Entry;State='resource-import-failed';Error='Collision conversion failed; partial output has no qualified receipt.'})
            continue
        }
        $pending.Add([pscustomobject]@{Entry=$item.Entry;SourceSHA256=$item.SourceSHA256;SourceBytes=$item.SourceBytes;Result=$reply.result})
    }
}
$conversionCompleted=$true
}finally{
    if($converter){Close-CollisionConverterBatch $converter $conversionCompleted}
}
if($poolRequested){
    WritePrivateJson (Join-Path $output 'batch-progress.json') ([ordered]@{Schema=1;Archive=$Archive;BeforeSHA256=$beforeHash;ArchiveIntegrityState='awaiting-after-sha256';Resources=@($pending.ToArray());Failures=@($failures.ToArray())})
}
$after=Get-Item -LiteralPath $archivePath
$afterHashStart=$phaseClock.Elapsed.TotalMilliseconds
$afterHash=if($HashArchive){FileHash $archivePath}else{$null}
$afterHashEnd=$phaseClock.Elapsed.TotalMilliseconds
$unchanged=($beforeLength -eq $after.Length -and $beforeWrite -eq $after.LastWriteTimeUtc -and (!$HashArchive -or $beforeHash -eq $afterHash))
if(!$unchanged){throw 'Archive integrity changed during read-only export.'}
if($HashArchive -and $null -ne $heldPins){$heldPins[$Archive]=$afterHash}
$receipts=New-Object Collections.Generic.List[object]
foreach($item in $pending){
    $receipt=[pscustomobject]@{Schema=1;Archive=$Archive;Entry=$item.Entry;SourceSHA256=$item.SourceSHA256;SourceBytes=$item.SourceBytes;ArchiveUnchanged=$unchanged;ArchiveVerification=if($HashArchive){'sha256-before-after'}else{'length-and-mtime-only'};BeforeSHA256=$beforeHash;AfterSHA256=$afterHash;ParserSHA256=$parserHash;Result=$item.Result;WorldPlacementVerified=$false;RuntimeUse='none';Pending=@('YMAP/YTYP placements','MLO/interior transforms and portals','runtime activation and override precedence','unsupported bound and polygon families','acoustic material mapping','renderer integration')}
    $receiptPath=Join-Path $output ('receipt-'+$item.Result.resourceId+'.json');WritePrivateJson $receiptPath $receipt
    $receipts.Add([pscustomobject]@{Entry=$item.Entry;ReceiptPath=$receiptPath;Receipt=$receipt})
}
$batch=[ordered]@{Schema=1;Archive=$Archive;ArchiveUnchanged=$unchanged;BeforeSHA256=$beforeHash;AfterSHA256=$afterHash;Resources=@($receipts.ToArray());Failures=@($failures.ToArray())}
WritePrivateJson (Join-Path $output 'batch-receipt.json') $batch
if($ParserSession){
    WritePrivateJson (Join-Path $output 'archive-phase-profile01.json') ([ordered]@{
        Archive=$Archive;Resources=$requested.Count;SetupMs=$setupEnd;HashBeforeMs=$beforeHashEnd-$setupEnd
        HeldArchiveBeforeSHA256Reused=[bool]$heldBeforeHash
        DiscoveryMs=$scanEnd-$beforeHashEnd;DecodeAndNormalizeMs=$decodeMs;ConversionMs=$convertMs
        ExtractLoadAndSourceHashMs=$extractAndLoadMs;NormalizeMs=$normalizeMs;StageNormalizedMs=$stageNormalizedMs
        HashAfterMs=$afterHashEnd-$afterHashStart;PublishMs=$phaseClock.Elapsed.TotalMilliseconds-$afterHashEnd
        TotalMs=$phaseClock.Elapsed.TotalMilliseconds
    })
}
if(!$EntryListPath){WritePrivateJson (Join-Path $output 'receipt.json') $receipts[0].Receipt;$receipts[0].Receipt|ConvertTo-Json -Depth 12}else{$batch|ConvertTo-Json -Depth 16}
