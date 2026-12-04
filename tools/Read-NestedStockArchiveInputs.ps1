# Windows PowerShell 5.1. Produce byte-verified private inputs for a catalogue
# route which names an RPF within an installed RPF. The executable is read only
# as the ordinary CodeWalker initializer and decoder's identity input.
[CmdletBinding()]
param([Parameter(Mandatory)][string]$GameRoot,[Parameter(Mandatory)][string]$CodeWalkerRoot,
 [Parameter(Mandatory)][string]$Request,[Parameter(Mandatory)][string]$OutputRoot)
$ErrorActionPreference='Stop'
$repo=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$private=[IO.Path]::GetFullPath((Join-Path $repo '.local'))+'\'
$out=[IO.Path]::GetFullPath($OutputRoot).TrimEnd('\')
$game=[IO.Path]::GetFullPath($GameRoot).TrimEnd('\')
$cw=[IO.Path]::GetFullPath($CodeWalkerRoot).TrimEnd('\')
function Unlinked([string]$file){
 for($p=[IO.Path]::GetFullPath($file);$p;$p=[IO.Path]::GetDirectoryName($p)){
  if((Test-Path -LiteralPath $p) -and ((Get-Item -LiteralPath $p -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Linked path refused'}
 }
}
function Dig([string]$file){(Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant()}
function Materialize([string]$file,[byte[]]$bytes){
 Unlinked $file
 [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($file))
 $stream=[IO.File]::Open($file,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
 try{$stream.Write($bytes,0,$bytes.Length)}finally{$stream.Dispose()}
}
foreach($file in @($Request,$out,$game,$cw)){Unlinked $file}
if(!$out.StartsWith($private,[StringComparison]::OrdinalIgnoreCase) -or (Test-Path -LiteralPath $out)){throw 'Fresh private staging root required'}
foreach($root in @($game,$cw)){if($out.StartsWith($root+'\',[StringComparison]::OrdinalIgnoreCase) -or $root -ieq $out){throw 'Output overlaps installation input'}}
$plan=Get-Content -LiteralPath $Request -Raw|ConvertFrom-Json
$catalogFile=[IO.Path]::GetFullPath($plan.catalogFile)
Unlinked $catalogFile
if((Dig $catalogFile) -ine $plan.catalogSha256){throw 'Catalogue digest mismatch'}
$catalog=Get-Content -LiteralPath $catalogFile -Raw|ConvertFrom-Json
if($catalog.Schema -ne 1 -or $catalog.ModsFolderResolutionEnabled -ne $false -or $catalog.ParserErrorCount -ne 0){throw 'Expected the stock installed catalogue'}
$known=New-Object 'Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
foreach($v in $catalog.Vehicles){foreach($graph in @($v.Sounds.EngineAccel,$v.Sounds.EngineAccelNPC)){foreach($link in $graph.ChannelLinks){foreach($c in $link.Candidates){if($c.SourceArchive){[void]$known.Add($c.SourceArchive.Replace('\','/'))}}}}}
$exe=Join-Path $game 'GTA5_Enhanced.exe';$core=Join-Path $cw 'CodeWalker.Core.dll';Unlinked $exe;Unlinked $core
if((Dig $exe) -ine $catalog.InputBinding.GameExecutableSHA256 -or (Dig $core) -ine $catalog.InputBinding.CodeWalkerCoreSHA256){throw 'Executable or parser drift'}
$required=@($plan.archives)
if($required.Count -lt 1 -or $required.Count -gt 8 -or @($required|Sort-Object -Unique).Count -ne $required.Count){throw 'One to eight distinct nested archives required'}
$physical=$null
foreach($route in $required){
 if($route -notmatch '^(?<outer>[a-zA-Z0-9_-]+\.rpf)/(?:(?:[a-zA-Z0-9_-]+)/)+[a-zA-Z0-9_-]+\.rpf$' -or !$known.Contains($route)){throw 'Exact catalogue nested RPF route required'}
 if(!$physical){$physical=$Matches.outer}
 if($physical -ine $Matches.outer){throw 'One outer physical archive per invocation'}
}
$file=Join-Path $game $physical;Unlinked $file;$before=Dig $file
foreach($dll in Get-ChildItem -LiteralPath $cw -Filter '*.dll'){[Reflection.Assembly]::Load([IO.File]::ReadAllBytes($dll.FullName))|Out-Null}
Import-Module (Join-Path $repo 'src/acoustics/startup/CodeWalkerInitialization01.psm1') -Force
Initialize-InstalledCodeWalker01 -GameRoot $game|Out-Null
$rpf=New-Object CodeWalker.GameFiles.RpfFile($file,$physical)
$errors=New-Object 'Collections.Generic.List[string]'
$rpf.ScanStructure($null,[Action[string]]{param($e)$errors.Add($e)})
if($errors.Count -or $rpf.LastError){throw 'Outer physical archive scan failed'}
$rows=@()
foreach($route in $required){
 $entries=@($rpf.AllEntries|Where-Object {$_.Path -and $_.Path.Replace('\','/') -ieq $route})
 if($entries.Count -ne 1){throw "Expected one exact nested RPF record for $route"}
 $entry=$entries[0]
 if($entry -isnot [CodeWalker.GameFiles.RpfBinaryFileEntry] -or [int64]$entry.FileUncompressedSize -gt 384MB){throw 'Bounded nested binary RPF entry required'}
 $bytes=$rpf.ExtractFile($entry)
 if(!$bytes -or $bytes.Length -lt 16 -or $bytes.Length -gt 384MB){throw 'Bounded extracted RPF required'}
 $sha=[Security.Cryptography.SHA256]::Create()
 try{$raw=[BitConverter]::ToString($sha.ComputeHash($bytes)).Replace('-','').ToLowerInvariant()}finally{$sha.Dispose()}
 $child=Join-Path $out $route;Materialize $child $bytes
 if((Dig $child) -ne $raw){throw 'Extracted RPF copy changed'}
 $rows+=@{archive=$route;sha256=$raw;bytes=$bytes.Length;physical=$physical;physicalSha256=$before}
 $bytes=$null
}
$exeCopy=Join-Path $out 'GTA5_Enhanced.exe'
[IO.File]::Copy($exe,$exeCopy,$false)
if((Dig $exeCopy) -ine $catalog.InputBinding.GameExecutableSHA256 -or (Dig $exe) -ine $catalog.InputBinding.GameExecutableSHA256 -or (Dig $file) -ne $before){throw 'Physical input drift'}
$proof=@{schema=1;catalogSha256=$plan.catalogSha256;physical=$physical;beforeSha256=$before;afterSha256=(Dig $file);executableSha256=(Dig $exeCopy);parserSha256=(Dig $core);archives=$rows;gameWrites=$false;executableLaunched=$false}
[IO.File]::WriteAllText((Join-Path $out 'nested-input-bindings.json'),($proof|ConvertTo-Json -Depth 7),[Text.UTF8Encoding]::new($false))

