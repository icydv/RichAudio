Set-StrictMode -Version 2

function Get-CatalogIOPath([string]$Path) {
    # CodeWalker runs in Windows PowerShell 5.1, whose file APIs can fail at
    # legacy Windows path limits. Use the extended form only for filesystem I/O.
    if($Path.Length -lt 248 -or [Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT){return $Path}
    if($Path.StartsWith('\\')){return '\\?\UNC\'+$Path.Substring(2)}
    return '\\?\'+$Path
}

function Assert-CatalogPrivatePath {
    [CmdletBinding()]
    param([Parameter(Mandatory=$true)][string]$PrivateRoot,
          [Parameter(Mandatory=$true)][string]$Path)
    if(![IO.Path]::IsPathRooted($PrivateRoot) -or ![IO.Path]::IsPathRooted($Path)){
        throw 'Absolute private root and destination required'
    }
    if($PrivateRoot -match '^[\\/]{2}[?.][\\/]' -or $Path -match '^[\\/]{2}[?.][\\/]'){
        throw 'Ordinary filesystem paths required for catalogue output'
    }
    $root=[IO.Path]::GetFullPath($PrivateRoot).TrimEnd([IO.Path]::DirectorySeparatorChar,[IO.Path]::AltDirectorySeparatorChar)
    $resolved=[IO.Path]::GetFullPath($Path)
    if(!$resolved.StartsWith($root+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)){
        throw 'Catalogue destination escaped its private output root'
    }
    for($part=$resolved;$part;$part=[IO.Path]::GetDirectoryName($part)){
        try{$attributes=[IO.File]::GetAttributes((Get-CatalogIOPath $part))}
        catch [IO.FileNotFoundException], [IO.DirectoryNotFoundException]{$attributes=0}
        if($attributes -band [IO.FileAttributes]::ReparsePoint){
            throw 'Reparse-point catalogue path unsupported'
        }
    }
    return $resolved
}

function Write-CatalogAtomicJson {
    [CmdletBinding()]
    param([Parameter(Mandatory=$true)][string]$PrivateRoot,
          [Parameter(Mandatory=$true)][string]$Path,
          [Parameter(Mandatory=$true)][AllowNull()]$Value,
          [ValidateRange(1,268435456)][int]$MaximumBytes=67108864,
          [ValidateRange(1,32)][int]$Depth=18,
          [scriptblock]$BeforePublish,
          [string]$CancellationPath='')
    $destination=Assert-CatalogPrivatePath $PrivateRoot $Path
    $cancel=if($CancellationPath){Get-CatalogIOPath (Assert-CatalogPrivatePath $PrivateRoot $CancellationPath)}else{''}
    $checkCancellation={if($cancel -and [IO.File]::Exists($cancel)){throw [OperationCanceledException]::new('Catalogue publication cancelled before atomic commit')}}
    & $checkCancellation
    $json=ConvertTo-Json -InputObject $Value -Depth $Depth -Compress
    $bytes=[Text.UTF8Encoding]::new($false,$true).GetBytes($json)
    if($bytes.Length -gt $MaximumBytes){throw 'Catalogue JSON exceeds publication byte bound'}
    & $checkCancellation
    $directory=[IO.Path]::GetDirectoryName($destination)
    [IO.Directory]::CreateDirectory((Get-CatalogIOPath $directory))|Out-Null
    [void](Assert-CatalogPrivatePath $PrivateRoot $destination)
    # Do not append the destination basename here. A 64-hex catalogue key plus
    # the pending suffix exceeded legacy .NET Framework's path limit even when
    # its parent and final destination were valid. Keep the same-directory,
    # create-new ownership and atomic move/replace sequence with a fixed name.
    $pending=Join-Path $directory ('.pending-'+[Guid]::NewGuid().ToString('N'))
    [void](Assert-CatalogPrivatePath $PrivateRoot $pending)
    $pendingIO=Get-CatalogIOPath $pending
    $destinationIO=Get-CatalogIOPath $destination
    $stream=[IO.File]::Open($pendingIO,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
    try{$stream.Write($bytes,0,$bytes.Length);$stream.Flush($true)}finally{$stream.Dispose()}
    # This test hook runs after a complete private pending file exists. A failure
    # preserves that evidence and leaves the published file untouched.
    if($BeforePublish){& $BeforePublish $pending}
    [void](Assert-CatalogPrivatePath $PrivateRoot $pending)
    [void](Assert-CatalogPrivatePath $PrivateRoot $destination)
    & $checkCancellation
    if([IO.File]::Exists($destinationIO)){
        $replaceBudget=[Diagnostics.Stopwatch]::StartNew()
        while($true){
            try{
                [IO.File]::Replace($pendingIO,$destinationIO,[System.Management.Automation.Language.NullString]::Value)
                break
            }catch [IO.IOException]{
                # These Windows failures leave both original names in place.
                # Allow short-lived readers to release their handles.
                $errorCode=$_.Exception.GetBaseException().HResult
                if($errorCode -notin @(0x80070020,0x80070497) -or $replaceBudget.ElapsedMilliseconds -ge 1000){throw}
                Start-Sleep -Milliseconds 25
                & $checkCancellation
                [void](Assert-CatalogPrivatePath $PrivateRoot $pending)
                [void](Assert-CatalogPrivatePath $PrivateRoot $destination)
            }
        }
    }else{
        [IO.File]::Move($pendingIO,$destinationIO)
    }
    return [pscustomobject]@{Path=$destination;Bytes=$bytes.Length;Published=$true}
}

function Read-CatalogCacheJson {
    [CmdletBinding()]
    param([Parameter(Mandatory=$true)][string]$PrivateRoot,
          [Parameter(Mandatory=$true)][string]$Path,
          [ValidateRange(1,268435456)][int]$MaximumBytes=67108864,
          [ValidateRange(1,2147483647)][int]$ExpectedSchema=1,
          [string]$ExpectedFingerprint='')
    $source=Assert-CatalogPrivatePath $PrivateRoot $Path
    $sourceIO=Get-CatalogIOPath $source
    if(![IO.File]::Exists($sourceIO)){return $null}
    $invalid=[IO.FileInfo]::new($sourceIO).Length -gt $MaximumBytes
    $value=$null
    if(!$invalid){
        # Access/sharing failures remain actual IO failures; they are not treated
        # as corrupt JSON and must not rename a file another process is using.
        $bytes=[IO.File]::ReadAllBytes($sourceIO)
        try{
            $json=[Text.UTF8Encoding]::new($false,$true).GetString($bytes)
            $value=ConvertFrom-Json -InputObject $json -ErrorAction Stop
            $schema=if($null -ne $value){$value.PSObject.Properties['Schema']}else{$null}
            $fingerprint=if($null -ne $value){$value.PSObject.Properties['Fingerprint']}else{$null}
            $invalid=($null -eq $schema -or $schema.Value -ne $ExpectedSchema -or
                ($ExpectedFingerprint -and ($null -eq $fingerprint -or $fingerprint.Value -ne $ExpectedFingerprint)))
        }catch{$invalid=$true}
    }
    if(!$invalid){return $value}
    # Quarantine has the same expanded-basename hazard as pending publication.
    # A fresh bounded sibling name preserves the exact invalid bytes; no caller
    # owns or removes a previous interrupted/quarantined file by name matching.
    $quarantine=Join-Path ([IO.Path]::GetDirectoryName($source)) ('.invalid-'+[Guid]::NewGuid().ToString('N')+'.json')
    [void](Assert-CatalogPrivatePath $PrivateRoot $quarantine)
    [void](Assert-CatalogPrivatePath $PrivateRoot $source)
    [IO.File]::Move($sourceIO,(Get-CatalogIOPath $quarantine))
    return $null
}

function New-CatalogRunStatus {
    [CmdletBinding()]
    param([DateTime]$NowUtc=[DateTime]::UtcNow)
    return [pscustomobject]@{State='launching';RunId=[Guid]::NewGuid().ToString('N');StartedUtc=$NowUtc.ToUniversalTime().ToString('o');Completed=$false}
}

function Read-CatalogStatusSnapshot {
    [CmdletBinding()]
    param([Parameter(Mandatory=$true)][string]$PrivateRoot,
          [Parameter(Mandatory=$true)][string]$Path)
    $source=Get-CatalogIOPath (Assert-CatalogPrivatePath $PrivateRoot $Path)
    # A held reader sees one generation and lets the worker replace its name.
    $share=[IO.FileShare]::Read -bor [IO.FileShare]::Delete
    $stream=[IO.File]::Open($source,[IO.FileMode]::Open,[IO.FileAccess]::Read,$share)
    try{
        if($stream.Length -gt 65536){throw 'Catalogue status exceeds its byte bound'}
        $reader=[IO.StreamReader]::new($stream,[Text.UTF8Encoding]::new($false,$true),$false,4096,$true)
        try{$json=$reader.ReadToEnd()}finally{$reader.Dispose()}
    }finally{$stream.Dispose()}
    return ConvertFrom-Json -InputObject $json -ErrorAction Stop
}

function Test-CatalogArchiveDeadline {
    [CmdletBinding()]
    param([AllowNull()]$Status,
          [Parameter(Mandatory=$true)][ValidatePattern('^[A-Za-z0-9-]{1,64}$')][string]$RunId,
          [ValidateRange(1,3600)][int]$MaximumArchiveSeconds,
          [DateTime]$NowUtc=[DateTime]::UtcNow)
    if($null -eq $Status){return $false}
    $id=$Status.PSObject.Properties['RunId'];$state=$Status.PSObject.Properties['State'];$started=$Status.PSObject.Properties['ArchiveStartedUtc']
    if($null -eq $id -or $id.Value -cne $RunId -or $null -eq $state -or $state.Value -ne 'scanning' -or $null -eq $started){return $false}
    $archiveStart=[DateTime]::MinValue
    if(![DateTime]::TryParse([string]$started.Value,[Globalization.CultureInfo]::InvariantCulture,
        [Globalization.DateTimeStyles]::RoundtripKind,[ref]$archiveStart)){return $false}
    return ($NowUtc.ToUniversalTime()-$archiveStart.ToUniversalTime()).TotalSeconds -gt $MaximumArchiveSeconds
}

function Add-CatalogEntryWork {
    [CmdletBinding()]
    param([Parameter(Mandatory=$true)]$CurrentCount,
          [Parameter(Mandatory=$true)]$EntryCount,
          [ValidateRange(1,2000000)][long]$MaximumCount=2000000)
    $counts=@($CurrentCount,$EntryCount)
    foreach($count in $counts){
        if($null -eq $count -or $count -is [bool]){throw 'Nonnegative integer entry count required'}
        try{$integer=[long]$count;$exact=[decimal]$count}catch{throw 'Nonnegative integer entry count required'}
        if($integer -lt 0 -or $exact -ne $integer -or $integer -gt $MaximumCount){throw 'Nonnegative bounded integer entry count required'}
    }
    $total=[long]$CurrentCount+[long]$EntryCount
    if($total -gt $MaximumCount){throw 'Catalogue aggregate entry work bound exceeded'}
    return $total
}

Export-ModuleMember -Function Get-CatalogIOPath,Assert-CatalogPrivatePath,Write-CatalogAtomicJson,Read-CatalogCacheJson,New-CatalogRunStatus,Read-CatalogStatusSnapshot,Test-CatalogArchiveDeadline,Add-CatalogEntryWork
