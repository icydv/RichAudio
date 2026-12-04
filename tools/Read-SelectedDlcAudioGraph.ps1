# Windows PowerShell 5.1 uses the supplied .NET Framework CodeWalker reader.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$GameRoot,
    [Parameter(Mandatory)][string]$CodeWalkerRoot,
    [Parameter(Mandatory)][string]$Request,
    [Parameter(Mandatory)][string]$OutputRoot
)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$game = [IO.Path]::GetFullPath($GameRoot).TrimEnd('\')
$parserRoot = [IO.Path]::GetFullPath($CodeWalkerRoot).TrimEnd('\')
$output = [IO.Path]::GetFullPath($OutputRoot).TrimEnd('\')
$private = [IO.Path]::GetFullPath((Join-Path $repo '.local'))
$compare = [StringComparison]::OrdinalIgnoreCase

function Assert-UnlinkedPath([string]$Path) {
    for ($at = [IO.Path]::GetFullPath($Path); $at; $at = [IO.Path]::GetDirectoryName($at)) {
        if ((Test-Path -LiteralPath $at) -and
            ((Get-Item -LiteralPath $at -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw 'Linked graph paths are unsupported.'
        }
    }
}

function Resolve-MemberPath([string]$Path, [string]$Ending) {
    if ($Path -cnotmatch '\A[a-z0-9_-][a-z0-9_.-]*(?:/[a-z0-9_-][a-z0-9_.-]*){0,15}\z' -or
        !$Path.EndsWith($Ending) -or ($Path.Split('/') | Where-Object { $_.EndsWith('.') })) {
        throw "Expected an exact lowercase $Ending archive member path."
    }
    $Path
}

function Assert-Pin([byte[]]$Bytes, [string]$Pin) {
    if ($Pin -notmatch '\A[0-9a-f]{64}\z' -or (Get-BytesHash $Bytes) -ine $Pin) {
        throw 'CodeWalker parser binding differs.'
    }
}

function Get-BytesHash([byte[]]$Bytes) {
    [StockPcmDecode]::Hash($Bytes).ToLowerInvariant()
}

function Open-PinnedInput([string]$Path, [string]$Pin, [long]$MaxBytes) {
    Assert-UnlinkedPath $Path
    if ($Pin -notmatch '\A[0-9a-f]{64}\z') { throw 'A SHA-256 input binding is required.' }
    $file = [IO.File]::Open($Path, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
    try {
        if (!$file.Length -or $file.Length -gt $MaxBytes) { throw 'Input exceeds the graph reader byte budget.' }
        $sha = [Security.Cryptography.SHA256]::Create()
        try { $actual = [BitConverter]::ToString($sha.ComputeHash($file)).Replace('-', '') }
        finally { $sha.Dispose() }
        if ($actual -ine $Pin) { throw 'Physical graph input differs from its digest.' }
        $file.Position = 0
        $file
    } catch {
        $file.Dispose()
        throw
    }
}

function Get-ArchiveEntries($Rpf, [int]$Depth) {
    if ($Depth -gt 3) { throw 'Nested graph archive depth exceeded.' }
    foreach ($entry in $Rpf.AllEntries) {
        if ($entry -is [CodeWalker.GameFiles.RpfFileEntry]) {
            [pscustomobject]@{ rpf = $Rpf; entry = $entry }
        }
    }
    foreach ($child in $Rpf.Children) {
        if ($child.LastError) { throw 'Nested archive scan failed.' }
        Get-ArchiveEntries $child ($Depth + 1)
    }
}

function Read-ArchiveMember([string]$Path, [long]$Limit, [switch]$BinaryOnly) {
    $found = $entries[$Path]
    if (!$found -or ($BinaryOnly -and $found.entry -isnot [CodeWalker.GameFiles.RpfBinaryFileEntry])) {
        throw "Missing or unsupported graph member $Path."
    }
    $entry = $found.entry
    if ($entry.FileSize -gt $Limit -or
        ($entry -is [CodeWalker.GameFiles.RpfBinaryFileEntry] -and $entry.FileUncompressedSize -gt $Limit)) {
        throw 'Graph member exceeds the extraction budget.'
    }
    $bytes = $found.rpf.ExtractFile($entry)
    if (!$bytes -or $bytes.Length -gt $Limit) { throw "Graph member extraction failed for $Path." }
    [pscustomobject]@{
        entry = $entry
        bytes = $bytes
        receipt = [ordered]@{ path = $Path; sha256 = Get-BytesHash $bytes; bytes = $bytes.Length }
    }
}

function Read-Rel([string]$Path, [uint32]$Type) {
    $member = Read-ArchiveMember $Path 8MB -BinaryOnly
    $bytes = $member.bytes
    if ($bytes.Length -lt 24 -or [BitConverter]::ToUInt32($bytes, 0) -ne $Type) { throw 'Unexpected binary REL type.' }
    $rel = [CodeWalker.GameFiles.RelFile]::new()
    $rel.Load($bytes, $member.entry)
    if ($rel.RelDatas.Count -lt 1 -or $rel.RelDatas.Count -gt 20000 -or $rel.RelDatas.Count -ne $rel.RelDataDict.Count) {
        throw 'Unexpected or ambiguous REL record index.'
    }
    [pscustomobject]@{ parsed = $rel; member = $member }
}

function Read-VehicleDeclaration([string]$Path, [string]$Model, [uint32]$Hash) {
    $member = Read-ArchiveMember $Path 4MB -BinaryOnly
    $settings = [Xml.XmlReaderSettings]::new()
    $settings.DtdProcessing = [Xml.DtdProcessing]::Prohibit
    $settings.XmlResolver = $null
    $settings.MaxCharactersInDocument = 4MB
    $stream = [IO.MemoryStream]::new($member.bytes, $false)
    try {
        $reader = [Xml.XmlReader]::Create($stream, $settings)
        try {
            $doc = [Xml.XmlDocument]::new()
            $doc.XmlResolver = $null
            $doc.Load($reader)
        } finally { $reader.Dispose() }
    } finally { $stream.Dispose() }
    $rows = $doc.SelectNodes("/CVehicleModelInfo__InitDataList/InitDatas/Item[modelName='$Model']")
    if ($rows.Count -ne 1 -or $rows[0].SelectNodes('modelName').Count -ne 1 -or
        $rows[0].SelectNodes('audioNameHash').Count -ne 1 -or $rows[0].SelectSingleNode('audioNameHash').InnerText -cne '') {
        throw 'One exact vehicle declaration with a blank audio identifier is required.'
    }
    [ordered]@{
        member = $member.receipt; model = $Model; audioNameHash = ''
        audioIdentifierHash = $Hash; selectionBasis = 'model-name-fallback-inferred'
    }
}

function Find-RelRecord($Rel, [uint32]$Hash, [string]$Type) {
    $item = $Rel.parsed.RelDataDict[$Hash]
    if (!$Hash -or !$item -or $item.GetType().Name -cne $Type -or $item.DataLength -ne $item.Data.Length -or
        $item.DataLength -lt 1 -or $item.DataLength -gt 128KB) {
        throw "Missing or unsupported $Type REL record."
    }
    $offset = [long]$item.DataOffset + 8
    if ($offset + $item.DataLength -gt $Rel.member.bytes.Length) { throw 'REL data extent exceeds its member.' }
    $raw = [byte[]]::new($item.DataLength)
    [Buffer]::BlockCopy($Rel.member.bytes, [int]$offset, $raw, 0, $raw.Length)
    $sha = Get-BytesHash $raw
    if ($sha -cne (Get-BytesHash $item.Data)) { throw 'Typed REL payload differs from the physical byte extent.' }
    $source = $Rel.member.receipt
    $member = [ordered]@{ path = $source.path; sha256 = $source.sha256; bytes = $source.bytes }
    [pscustomobject]@{
        item = $item
        receipt = [ordered]@{ hash = $Hash; type = $Type; typeId = [int]$item.TypeID; sha256 = $sha;
            length = $raw.Length; offset = $offset; member = $member }
    }
}

function Add-GranularRoutingProof($Engine, $Sounds) {
    $item = $Engine.item
    if ($item.DataLength -ne 154 -or $item.TypeID -ne 19) { throw 'Unsupported granular record layout.' }
    # This DAT54 layout interleaves a 32-bit container with a 32-bit stream identifier.
    # Match all six typed values to the physical layout before normalizing any bytes.
    $offsets = @(for ($index = 0; $index -lt 6; $index++) {
        $channel = $item.('Channel' + $index)
        $offset = 21 + 8 * $index
        if ([BitConverter]::ToUInt32($item.Data, $offset - 4) -ne $channel.ContainerName.Hash -or
            [BitConverter]::ToUInt32($item.Data, $offset) -ne $channel.FileName.Hash) {
            throw 'Typed granular slot differs from its physical field.'
        }
        $offset
    })
    $normalizedRecord = [byte[]]$item.Data.Clone()
    $normalizedMember = [byte[]]$Sounds.member.bytes.Clone()
    foreach ($offset in $offsets[0, 1]) {
        [Array]::Clear($normalizedRecord, $offset, 4)
        [Array]::Clear($normalizedMember, $Engine.receipt.offset + $offset, 4)
    }
    $Engine.receipt.streamHashOffsets = @($offsets | ForEach-Object { $Engine.receipt.offset + $_ })
    $Engine.receipt.routingRestSha256 = Get-BytesHash $normalizedRecord
    $Engine.receipt.member.routingRestSha256 = Get-BytesHash $normalizedMember
}

function Read-GranularRole([string]$Role, $Spec, $Sounds, $Granular) {
    $suffix = if ($Role -eq 'npc') { 'NPC' } else { '' }
    $engine = Find-RelRecord $Sounds $Granular.('EngineAccel' + $suffix).Hash 'Dat54GranularSound'
    $exhaust = Find-RelRecord $Sounds $Granular.('ExhaustAccel' + $suffix).Hash 'Dat54EnvironmentSound'
    if ($exhaust.item.ChannelID -ne 1) { throw 'Unsupported DAT54 exhaust slot.' }
    Add-GranularRoutingProof $engine $Sounds
    $awcPath = Resolve-MemberPath $Spec.awcMember '.awc'
    $containerName = $Spec.containerName
    if ($containerName -cnotmatch '\A[a-z0-9_]+/[a-z0-9_]+\z' -or
        $containerName.Split('/')[-1] -cne [IO.Path]::GetFileNameWithoutExtension($awcPath) -or
        !$awcPath.EndsWith('/' + $containerName + '.awc')) {
        throw 'Exact wavepack container name and AWC member binding required.'
    }
    $container = [CodeWalker.GameFiles.JenkHash]::GenHash($containerName)
    $awcMember = Read-ArchiveMember $awcPath 16MB -BinaryOnly
    $awc = [CodeWalker.GameFiles.AwcFile]::new()
    $awc.Load($awcMember.bytes, $awcMember.entry)
    $awcMember.receipt.rawSha256 = $awcMember.receipt.sha256
    $awcMember.receipt.sha256 = Get-BytesHash $awcMember.bytes
    $expectedCount = if ($Role -eq 'npc') { 4 } else { 6 }
    if ($awc.ErrorMessage -or $awc.Streams.Count -lt $expectedCount -or $awc.Streams.Count -gt 128) {
        throw "Unexpected physical $Role AWC stream count ($($awc.Streams.Count)) or format."
    }
    $streams = @{}
    foreach ($stream in $awc.Streams) {
        $id = [uint32]$stream.Hash.Hash
        if (!$id -or $id -gt 0x1fffffff -or $streams.ContainsKey($id)) { throw 'Ambiguous AWC stream identity.' }
        $streams[$id] = $stream
    }

    $roleNames = 'engine_accel', 'exhaust_accel', 'engine_decel', 'exhaust_decel', 'engine_idle', 'exhaust_idle'
    $seen = @{}
    $slots = @(for ($index = 0; $index -lt $roleNames.Count; $index++) {
        $name = $roleNames[$index]
        $channel = $engine.item.('Channel' + $index)
        $full = [uint32]$channel.FileName.Hash
        if ($Role -eq 'npc' -and $index -in 2, 3) {
            if ($full) { throw 'Unused NPC deceleration stream is populated.' }
            [ordered]@{index = $index; id = $name; unused = $true }
            continue
        }
        $id = [uint32]($full -band 0x1fffffff)
        $stream = $streams[$id]
        if ($channel.ContainerName.Hash -ne $container -or !$stream -or $seen.ContainsKey($id)) {
            throw 'Granular slot does not bind one unique stream in its wavepack.'
        }
        $seen[$id] = $true
        $rate = [int]$stream.SamplesPerSecond
        $frames = [int]$stream.SampleCount
        if (!$stream.FormatChunk -or [int]$stream.FormatChunk.Codec -ne 0 -or $rate -ne 24000 -or
            $frames -le 4096 -or $frames -gt 480000) {
            throw 'Unsupported selected granular stream format.'
        }
        $raw = $stream.GetRawData()
        $pcm = $stream.GetPcmData()
        $pcmSha = Get-BytesHash $pcm
        if ($pcm.Length -ne $frames * 2 -or $pcmSha -cne (Get-BytesHash $raw)) { throw 'PCM0 sample bytes differ.' }
        $wav = $stream.GetWavFile()
        $f32Path = "$Role/$name.f32"
        $wavPath = "$Role/$name.wav"
        $metrics = [StockPcmDecode]::Convert($wav, $rate, $frames, (Join-Path $output $f32Path))
        if ($pcmSha -ine $metrics.Pcm16Sha256) { throw 'WAV lost original PCM0 sample bytes.' }
        [IO.File]::WriteAllBytes((Join-Path $output $wavPath), $wav)
        [ordered]@{
            index = $index; id = $name; fullRelStreamHash = $full; maskedAwcStreamId = $id
            containerHash = $container; channelVolumeRaw = [int]$engine.item.('ChannelVolume' + $index)
            rate = $rate; frames = $frames; codec = 0
            pcm16Sha256 = $pcmSha; f32Sha256 = $metrics.FloatSha256.ToLowerInvariant(); f32Path = $f32Path
            wavSha256 = Get-BytesHash $wav; wavPath = $wavPath
        }
    })
    [ordered]@{ role = $Role; engine = $engine.receipt; exhaust = $exhaust.receipt;
        exhaustChannel = [int]$exhaust.item.ChannelID; awc = $awcMember.receipt; slots = $slots }
}

foreach ($path in @($Request, $output, $game, $parserRoot)) { Assert-UnlinkedPath $path }
if (!$output.StartsWith($private + '\', $compare) -or (Test-Path -LiteralPath $output) -or
    $output.StartsWith($game + '\', $compare) -or $output.StartsWith($parserRoot + '\', $compare)) {
    throw 'Fresh private graph output outside both input roots required.'
}
if ((Get-Item -LiteralPath $Request).Length -gt 32KB) { throw 'Bounded graph request required.' }
$plan = Get-Content -LiteralPath $Request -Raw | ConvertFrom-Json
if (!$plan -or $plan.model -cnotmatch '\A[a-z0-9_]{1,64}\z' -or
    ($plan.modelHash -isnot [int] -and $plan.modelHash -isnot [long]) -or
    $plan.modelHash -lt 1 -or $plan.modelHash -gt [uint32]::MaxValue) {
    throw 'One explicit vehicle model and model hash required.'
}
$gameMember = Resolve-MemberPath $plan.gameMember '.dat151.rel'
$soundsMember = Resolve-MemberPath $plan.soundsMember '.dat54.rel'
$metadataPath = if ($plan.vehicleMember) { $plan.vehicleMember } else { 'common/data/levels/gta5/vehicles.meta' }
$vehicleMember = Resolve-MemberPath $metadataPath '/vehicles.meta'
$archivePath = [IO.Path]::GetFullPath($plan.archive)
if (!$archivePath.StartsWith($game + '\', $compare) -or !$archivePath.EndsWith('.rpf', $compare)) {
    throw 'Physical selected archive must be inside the verified game root.'
}
$archiveRelative = $archivePath.Substring($game.Length + 1).Replace('\', '/')
$exe = Join-Path $game 'GTA5_Enhanced.exe'
Add-Type -Path (Join-Path $PSScriptRoot 'StockPcmDecode.cs')
$archiveInput = Open-PinnedInput $archivePath $plan.archiveSha256 128MB
try {
    $exeInput = Open-PinnedInput $exe $plan.gameSha256 512MB
    try {
        foreach ($dll in 'SharpDX.dll', 'SharpDX.Mathematics.dll', 'CodeWalker.Core.dll') {
            $path = Join-Path $parserRoot $dll
            Assert-UnlinkedPath $path
            if ((Get-Item -LiteralPath $path).Length -gt 12MB) { throw 'Parser binary exceeds the byte budget.' }
            $bytes = [IO.File]::ReadAllBytes($path)
            Assert-Pin $bytes $plan.parser.$dll
            [void][Reflection.Assembly]::Load($bytes)
        }
        if ([CodeWalker.GameFiles.JenkHash]::GenHash([string]$plan.model) -ne $plan.modelHash) {
            throw 'Vehicle name and model hash differ.'
        }
        $header = [byte[]]::new(16)
        if ($archiveInput.Read($header, 0, $header.Length) -ne 16 -or [BitConverter]::ToUInt32($header, 0) -ne 0x52504637) {
            throw 'RPF7 graph archive required.'
        }
        # An OPEN outer archive can still hold original encrypted child RPFs.
        Import-Module (Join-Path $repo 'src/acoustics/startup/CodeWalkerInitialization01.psm1') -Force
        Initialize-InstalledCodeWalker01 -GameRoot $game | Out-Null
        $rpf = [CodeWalker.GameFiles.RpfFile]::new($archivePath, $archiveRelative.Replace('/', '\'))
        $errors = [Collections.Generic.List[string]]::new()
        $rpf.ScanStructure($null, [Action[string]]{param($message) $errors.Add($message)})
        if ($rpf.LastError -or $errors.Count) { throw 'Selected archive scan failed.' }
        $entries = @{}
        foreach ($found in (Get-ArchiveEntries $rpf 0)) {
            $whole = $found.entry.Path.Replace('\', '/')
            if (!$whole.StartsWith($archiveRelative + '/', $compare)) { throw 'Archive entry escaped the selected path.' }
            $relative = $whole.Substring($archiveRelative.Length + 1).ToLowerInvariant()
            if ($entries.ContainsKey($relative) -or $entries.Count -ge 2048) { throw 'Ambiguous or excessive archive members.' }
            $entries[$relative] = $found
        }
        $declaration = Read-VehicleDeclaration $vehicleMember $plan.model $plan.modelHash
        $gameRel = Read-Rel $gameMember 151
        $sounds = Read-Rel $soundsMember 54
        $vehicle = Find-RelRecord $gameRel $plan.modelHash 'Dat151Vehicle'
        $engine = Find-RelRecord $gameRel $vehicle.item.Engine.Hash 'Dat151VehicleEngine'
        $granular = Find-RelRecord $gameRel $vehicle.item.EngineGranular.Hash 'Dat151VehicleEngineGranular'
        $roles = @(foreach ($role in 'player', 'npc') {
            [void][IO.Directory]::CreateDirectory((Join-Path $output $role))
            Read-GranularRole $role $plan.roles.$role $sounds $granular.item
        })
        $receipt = [ordered]@{
            schema = 1; model = $plan.model; modelHash = [uint32]$plan.modelHash
            archive = [ordered]@{ path = $archiveRelative; sha256 = $plan.archiveSha256; bytes = $archiveInput.Length }
            game = [ordered]@{ sha256 = $plan.gameSha256 }; parser = $plan.parser
            vehicleMeta = $declaration
            records = [ordered]@{ vehicle = $vehicle.receipt; engine = $engine.receipt; granular = $granular.receipt }
            roles = $roles; runtimeSelectionObserved = $false
        }
        if ($plan.inventory -eq $true) {
            $total = 0L
            $receipt.inventory = @(foreach ($relative in ($entries.Keys | Sort-Object)) {
                $member = Read-ArchiveMember $relative 32MB
                $total += $member.receipt.bytes
                if ($total -gt 128MB) { throw 'Archive membership exceeded the aggregate extraction budget.' }
                $member.receipt
            })
        }
        $reportPath = Join-Path $output 'graph.json'
        [IO.File]::WriteAllText($reportPath, ($receipt | ConvertTo-Json -Depth 12), [Text.UTF8Encoding]::new($false))
        Write-Output $reportPath
    } finally { $exeInput.Dispose() }
} finally { $archiveInput.Dispose() }
