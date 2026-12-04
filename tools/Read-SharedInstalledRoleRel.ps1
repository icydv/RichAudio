# Windows PowerShell 5.1 loads the pinned .NET Framework CodeWalker reader.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$GameRoot,
    [Parameter(Mandatory)][string]$CodeWalkerRoot,
    [Parameter(Mandatory)][string]$Request
)
$ErrorActionPreference = 'Stop'
$game = [IO.Path]::GetFullPath($GameRoot).TrimEnd('\')
$repo = Split-Path -Parent $PSScriptRoot
$compare = [StringComparison]::OrdinalIgnoreCase

function Assert-RegularPath([string]$File) {
    for ($at = [IO.Path]::GetFullPath($File); $at; $at = [IO.Path]::GetDirectoryName($at)) {
        if ((Get-Item -LiteralPath $at -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) {
            throw 'Linked graph inputs are unsupported.'
        }
    }
}

function Get-Digest($InputStream) {
    $sha = [Security.Cryptography.SHA256]::Create()
    try { [BitConverter]::ToString($sha.ComputeHash($InputStream)).Replace('-', '').ToLowerInvariant() }
    finally { $sha.Dispose() }
}

function Open-VerifiedFile([string]$File, [string]$Pin, [long]$Limit) {
    Assert-RegularPath $File
    if ($Pin -cnotmatch '\A[0-9a-f]{64}\z') { throw 'Exact shared REL input digest required.' }
    $stream = [IO.File]::Open($File, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
    try {
        if (!$stream.Length -or $stream.Length -gt $Limit -or (Get-Digest $stream) -cne $Pin) {
            throw 'Shared REL input length or digest differs.'
        }
        $stream.Position = 0
        $stream
    } catch { $stream.Dispose(); throw }
}

function Read-Member([string]$Name, [int]$Limit) {
    if ($Name -cnotmatch '\A[a-z0-9_-][a-z0-9_.-]*(?:/[a-z0-9_-][a-z0-9_.-]*){0,15}\z') { throw 'Unsafe shared REL member path.' }
    $full = $archiveRelative + '/' + $Name
    $matches = @($rpf.AllEntries | Where-Object { $_ -is [CodeWalker.GameFiles.RpfFileEntry] -and $_.Path.Replace('\','/') -ieq $full })
    if ($matches.Count -ne 1 -or $matches[0] -isnot [CodeWalker.GameFiles.RpfBinaryFileEntry] -or
        $matches[0].FileSize -gt $Limit -or $matches[0].FileUncompressedSize -gt $Limit) {
        throw "Missing or ambiguous shared role member $Name."
    }
    $bytes = $rpf.ExtractFile($matches[0])
    if (!$bytes.Length -or $bytes.Length -gt $Limit) { throw 'Invalid shared role member extent.' }
    [pscustomobject]@{ entry = $matches[0]; bytes = $bytes; pin = [ordered]@{ path = $Name; bytes = $bytes.Length; sha256 = Get-Digest $bytes } }
}

function Read-PinnedMember([string]$Name, [int]$Limit, $Expected) {
    $found = Read-Member $Name $Limit
    if ($Expected -and ($found.pin.bytes -ne $Expected.bytes -or $found.pin.sha256 -cne $Expected.sha256)) {
        throw 'Shared role member differs from its trusted pin.'
    }
    $found
}

function Read-Rel([string]$Name, [uint32]$Type, $Expected) {
    $member = Read-PinnedMember $Name 8MB $Expected
    if ($member.bytes.Length -lt 24 -or [BitConverter]::ToUInt32($member.bytes, 0) -ne $Type) { throw 'Invalid REL member type.' }
    $rel = [CodeWalker.GameFiles.RelFile]::new()
    $rel.Load($member.bytes, $member.entry)
    $limit = if ($Expected) { 65536 } else { 20000 }
    if ($rel.RelDatas.Count -lt 1 -or $rel.RelDatas.Count -gt $limit) {
        throw 'Invalid shared REL record index.'
    }
    $ambiguous = [Collections.Generic.HashSet[uint32]]::new()
    if ($rel.RelDatas.Count -ne $rel.RelDataDict.Count) {
        if (!$Expected) { throw 'Invalid or ambiguous shared REL record index.' }
        $seen = [Collections.Generic.HashSet[uint32]]::new()
        foreach ($item in $rel.RelDatas) {
            if (!$seen.Add($item.NameHash.Hash)) { [void]$ambiguous.Add($item.NameHash.Hash) }
        }
        if ($seen.Count -ne $rel.RelDataDict.Count) { throw 'Shared REL table and typed record index differ.' }
    }
    [pscustomobject]@{ rel = $rel; member = $member; ambiguous = $ambiguous }
}

function Read-Record($Source, [uint32]$Hash, [string]$Type) {
    if ($Source.ambiguous.Contains($Hash)) { throw 'ambiguous-rel-record' }
    $item = $Source.rel.RelDataDict[$Hash]
    if (!$item) { throw 'missing-rel-record' }
    if ($item.GetType().Name -cne $Type -or $item.DataLength -ne $item.Data.Length -or
        $item.DataLength -lt 1 -or $item.DataLength -gt 128KB) { throw "Invalid shared REL record $Type." }
    $offset = [long]$item.DataOffset + 8
    if ($offset -lt 8 -or $offset + $item.DataLength -gt $Source.member.bytes.Length) { throw 'Invalid shared REL data extent.' }
    $raw = [byte[]]::new($item.DataLength)
    [Buffer]::BlockCopy($Source.member.bytes, [int]$offset, $raw, 0, $raw.Length)
    $digest = Get-Digest $raw
    if ($digest -cne (Get-Digest $item.Data)) { throw 'Typed shared REL payload differs from physical bytes.' }
    [pscustomobject]@{ item = $item; pin = [ordered]@{ hash = $Hash; type = $Type; offset = $offset; length = $raw.Length;
        sha256 = $digest; member = $Source.member.pin } }
}

function Read-VehicleXml($InputMember) {
    $settings = [Xml.XmlReaderSettings]::new()
    $settings.DtdProcessing = [Xml.DtdProcessing]::Prohibit
    $settings.XmlResolver = $null
    $settings.MaxCharactersInDocument = 4MB
    $stream = [IO.MemoryStream]::new($inputMember.bytes, $false)
    try {
        $reader = [Xml.XmlReader]::Create($stream, $settings)
        try { $doc = [Xml.XmlDocument]::new(); $doc.XmlResolver = $null; $doc.Load($reader) }
        finally { $reader.Dispose() }
    } finally { $stream.Dispose() }
    $doc
}

function Read-Declaration($Name, [string]$Model) {
    $inputMember = Read-Member $Name 4MB
    $doc = Read-VehicleXml $inputMember
    $rows = $doc.SelectNodes("/CVehicleModelInfo__InitDataList/InitDatas/Item[modelName='$Model']")
    if ($rows.Count -ne 1 -or $rows[0].SelectNodes('modelName').Count -ne 1 -or $rows[0].SelectNodes('audioNameHash').Count -ne 1) {
        throw 'Missing or ambiguous shared REL vehicle declaration.'
    }
    [ordered]@{ member = $inputMember.pin; model = $Model; audioNameHash = $rows[0].SelectSingleNode('audioNameHash').InnerText }
}

function Open-ArchiveStructure([string]$Path, [string]$RelativePath) {
    $archive = [CodeWalker.GameFiles.RpfFile]::new($Path, $RelativePath.Replace('/', '\'))
    $errors = [Collections.Generic.List[string]]::new()
    $archive.ScanStructure($null, [Action[string]]{ param($msg) $errors.Add($msg) })
    if ($archive.LastError -or $errors.Count -or !$archive.AllEntries.Count -or $archive.AllEntries.Count -gt 8192) {
        throw 'Invalid shared REL archive inventory.'
    }
    $archive
}

function Read-RoleRoute($Sounds, $Granular, [string]$Role, [bool]$Update) {
    $suffix = if ($Role -eq 'npc') { 'NPC' } else { '' }
    $route = Read-Record $Sounds $Granular.item.('EngineAccel' + $suffix).Hash 'Dat54GranularSound'
    $exhaust = Read-Record $Sounds $Granular.item.('ExhaustAccel' + $suffix).Hash 'Dat54EnvironmentSound'
    # The sound type and four granular bytes flank the variable sound header.
    $channelStart = 5 + [int]$route.item.Header.HeaderLength
    if ((!$Update -and ($route.item.DataLength -ne 154 -or $channelStart -ne 17)) -or
        $route.item.TypeID -ne 19 -or $channelStart -lt 5 -or $channelStart + 48 -gt $route.item.DataLength -or
        $exhaust.item.ChannelID -ne 1) {
        throw 'unverified-rel-layout'
    }
    $links = @(for ($index = 0; $index -lt 6; $index++) {
        $slot = $route.item.('Channel' + $index)
        $offset = $channelStart + 8 * $index
        $container = [uint32]$slot.ContainerName.Hash
        $stream = [uint32]$slot.FileName.Hash
        if ([BitConverter]::ToUInt32($route.item.Data, $offset) -ne $container -or
            [BitConverter]::ToUInt32($route.item.Data, $offset + 4) -ne $stream) {
            throw 'unverified-rel-layout'
        }
        [ordered]@{ index = $index; container = $container; fullStream = $stream; stream = $stream -band 0x1fffffff;
            volume = [int]$route.item.('ChannelVolume' + $index) }
    })
    [ordered]@{ role = $Role; engine = $route.pin; exhaust = $exhaust.pin; links = $links }
}

function Get-RoleHold($ErrorRecord) {
    $issue = $ErrorRecord.Exception.Message
    if ($issue -cin @('ambiguous-rel-record','missing-rel-record','unverified-rel-layout')) { return $issue }
    'unverified-rel-record'
}

function Read-UpdateRoutes($Plan) {
    $result = [ordered]@{ schema = 2; archive = $Plan.archive; archiveSha256 = $Plan.archiveSha256;
        gameSha256 = $Plan.gameSha256; parser = $Plan.parser; state = 'read'; models = @() }
    $gameName = 'x64/audio/config/game.dat151.rel'
    $soundsName = 'x64/audio/config/sounds.dat54.rel'
    $declarationNames = @('common/data/levels/gta5/vehicles.meta','dlc_patch/spupgrade/common/data/levels/gta5/vehicles.meta')
    if ($Plan.archive -cne 'update/update.rpf' -or $Plan.models.Count -lt 1 -or $Plan.models.Count -gt 256 -or
        !$Plan.members.$gameName -or !$Plan.members.$soundsName -or !$Plan.members.($declarationNames[0]) -or
        ($Plan.members.PSObject.Properties | Where-Object Name -cnotin (@($gameName,$soundsName) + $declarationNames))) {
        throw 'Invalid Update REL request.'
    }
    try {
        $gameRel = Read-Rel $gameName 151 $Plan.members.$gameName
        $sounds = Read-Rel $soundsName 54 $Plan.members.$soundsName
        # The closed archive can carry patched declarations. Require a unique physical declaration
        # across its inventory and a trusted member pin for the one used by the selected role.
        $vehicleEntries = @($rpf.AllEntries | Where-Object Name -ieq 'vehicles.meta' |
            ForEach-Object { $_.Path.Replace('\','/').Substring($Plan.archive.Length + 1).ToLowerInvariant() })
        if (!$vehicleEntries.Count -or $vehicleEntries.Count -gt 128 -or
            ($declarationNames | Where-Object { $Plan.members.$_ -and $_ -cnotin $vehicleEntries })) {
            throw 'Missing or unsupported Update vehicle declaration inventory.'
        }
        $declarations = @(foreach ($name in $vehicleEntries) {
            $pin = $Plan.members.$name
            $inputMember = Read-PinnedMember $name 4MB $pin
            [pscustomobject]@{ pin = $inputMember.pin; trusted = [bool]$pin; document = Read-VehicleXml $inputMember }
        })
    } catch {
        $result.state = 'unverified-rel-member'
        return $result
    }
    $result.models = @(foreach ($scope in $Plan.models) {
        $hash = [uint32]$scope.modelHash
        $name = [string]$scope.model
        $row = [ordered]@{ model = $name; modelHash = $hash; status = 'verified'; roles = @() }
        $normalized = $name.ToLowerInvariant()
        if ($name -cnotmatch '\A[A-Za-z0-9_]{1,64}\z' -or [CodeWalker.GameFiles.JenkHash]::GenHash($normalized) -ne $hash -or
            $scope.roles.Count -lt 1 -or $scope.roles.Count -gt 2 -or ($scope.roles | Where-Object { $_ -cnotin 'player','npc' })) {
            $row.status = 'unverified-vehicle-assignment'
            $row
            continue
        }
        $modelQuery = "/CVehicleModelInfo__InitDataList/InitDatas/Item[modelName[translate(.,'ABCDEFGHIJKLMNOPQRSTUVWXYZ','abcdefghijklmnopqrstuvwxyz')='$normalized']]"
        $found = @(foreach ($source in $declarations) {
            foreach ($node in $source.document.SelectNodes($modelQuery)) {
                [pscustomobject]@{ node = $node; pin = $source.pin; trusted = $source.trusted }
            }
        })
        if ($found.Count -ne 1) {
            $row.status = if ($found.Count) { 'ambiguous-vehicle-declaration' } else { 'missing-vehicle-declaration' }
            $row
            continue
        }
        if (!$found[0].trusted) {
            $row.status = 'unverified-vehicle-declaration'
            $row
            continue
        }
        if ($found[0].node.SelectNodes('modelName').Count -ne 1 -or $found[0].node.SelectNodes('audioNameHash').Count -ne 1 -or
            $found[0].node.SelectSingleNode('audioNameHash').InnerText -cne '') {
            $row.status = 'unverified-vehicle-assignment'
            $row
            continue
        }
        try {
            $vehicle = Read-Record $gameRel $hash 'Dat151Vehicle'
            $engine = Read-Record $gameRel $vehicle.item.Engine.Hash 'Dat151VehicleEngine'
            $granular = Read-Record $gameRel $vehicle.item.EngineGranular.Hash 'Dat151VehicleEngineGranular'
        } catch {
            $row.status = Get-RoleHold $_
            $row
            continue
        }
        $row.declaration = [ordered]@{ member = $found[0].pin; model = $name; audioNameHash = '' }
        $row.records = @($vehicle.pin, $engine.pin, $granular.pin)
        $row.roles = @(foreach ($role in $scope.roles) {
            try {
                $route = Read-RoleRoute $sounds $granular $role $true
                $route.status = 'verified'
                $route
            } catch {
                [ordered]@{ role = $role; status = Get-RoleHold $_ }
            }
        })
        $row
    })
    $result
}

Assert-RegularPath $Request
if ((Get-Item -LiteralPath $Request).Length -gt 64KB) { throw 'Bounded shared REL request required.' }
$plan = Get-Content -LiteralPath $Request -Raw | ConvertFrom-Json
$update = $plan.mode -ceq 'shared-update'
if ($update) {
    if ($plan.archive -cne 'update/update.rpf') { throw 'Invalid shared Update REL archive.' }
    $archiveLimit = 4GB
} else {
    if ($plan.model -cnotmatch '\A[a-z0-9_]{1,64}\z' -or !$plan.modelHash -or $plan.modelHash -gt [uint32]::MaxValue -or
        $plan.archive -cnotmatch '\Aupdate/x64/dlcpacks/[a-z0-9_]+/dlc\.rpf\z' -or
        $plan.vehicleArchive -cnotmatch '\Aupdate/x64/dlcpacks/[a-z0-9_]+/dlc\.rpf\z' -or
        $plan.gameMember -cnotmatch '\.dat151\.rel\z' -or $plan.soundsMember -cnotmatch '\.dat54\.rel\z' -or
        $plan.vehicleMember -cnotmatch '/vehicles\.meta\z') { throw 'Invalid shared REL request.' }
    $archiveLimit = 512MB
}
$archiveRelative = $plan.archive
$archivePath = Join-Path $game $archiveRelative
$archiveInput = Open-VerifiedFile $archivePath $plan.archiveSha256 $archiveLimit
try {
    $exeInput = Open-VerifiedFile (Join-Path $game 'GTA5_Enhanced.exe') $plan.gameSha256 512MB
    try {
        foreach ($name in 'SharpDX.dll', 'SharpDX.Mathematics.dll', 'CodeWalker.Core.dll') {
            $file = Join-Path $CodeWalkerRoot $name
            $assembly = Open-VerifiedFile $file $plan.parser.$name 12MB
            try { [void][Reflection.Assembly]::Load([IO.File]::ReadAllBytes($file)) } finally { $assembly.Dispose() }
        }
        Import-Module (Join-Path $repo 'src/acoustics/startup/CodeWalkerInitialization01.psm1') -Force
        Initialize-InstalledCodeWalker01 -GameRoot $game | Out-Null
        if ($update) {
            $rpf = Open-ArchiveStructure $archivePath $archiveRelative
            Read-UpdateRoutes $plan | ConvertTo-Json -Depth 12 -Compress
            return
        }
        if ([CodeWalker.GameFiles.JenkHash]::GenHash([string]$plan.model) -ne $plan.modelHash) { throw 'Shared REL model name and hash differ.' }
        $archiveRelative = $plan.vehicleArchive
        $vehiclePath = Join-Path $game $archiveRelative
        $vehicleInput = Open-VerifiedFile $vehiclePath $plan.vehicleArchiveSha256 512MB
        try {
            $rpf = Open-ArchiveStructure $vehiclePath $archiveRelative
            $declaration = Read-Declaration $plan.vehicleMember $plan.model
        } finally { $vehicleInput.Dispose() }
        $archiveRelative = $plan.archive
        $rpf = Open-ArchiveStructure $archivePath $archiveRelative
        if ($declaration.audioNameHash -cne '') { throw 'Shared REL role requires a verified model-name audio assignment.' }
        $gameRel = Read-Rel $plan.gameMember 151
        $sounds = Read-Rel $plan.soundsMember 54
        $vehicle = Read-Record $gameRel $plan.modelHash 'Dat151Vehicle'
        $engine = Read-Record $gameRel $vehicle.item.Engine.Hash 'Dat151VehicleEngine'
        $granular = Read-Record $gameRel $vehicle.item.EngineGranular.Hash 'Dat151VehicleEngineGranular'
        $roles = @(foreach ($role in 'player', 'npc') {
            if ($role -notin $plan.roles) { continue }
            Read-RoleRoute $sounds $granular $role $false
        })
        $receipt = [ordered]@{ schema = 1; model = $plan.model; modelHash = [uint32]$plan.modelHash;
            gameSha256 = $plan.gameSha256; parser = $plan.parser; declaration = $declaration;
            vehicleArchive = $plan.vehicleArchive; vehicleArchiveSha256 = $plan.vehicleArchiveSha256;
            archive = $archiveRelative; archiveSha256 = $plan.archiveSha256;
            records = @($vehicle.pin, $engine.pin, $granular.pin); roles = $roles }
        $receipt | ConvertTo-Json -Depth 12 -Compress
    } finally { $exeInput.Dispose() }
} finally { $archiveInput.Dispose() }
