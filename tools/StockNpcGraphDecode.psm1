# The offline graph supplies channel roles. CodeWalker's recovered names are
# diagnostic and can differ without changing the original stream identity.
$ErrorActionPreference = 'Stop'
$roles = @('engine_accel', 'exhaust_accel', 'engine_decel', 'exhaust_decel', 'engine_idle', 'exhaust_idle')

function Test-JsonInteger($Value) { $Value -is [int] -or $Value -is [long] }

function ConvertTo-StreamId([string]$Value) {
    if ($Value -notmatch '\A(?:0x)?([0-9a-f]{8})\z') { throw 'An exact REL or AWC stream hash is required.' }
    [Convert]::ToUInt32($Matches[1], 16)
}

function ConvertTo-AssetRoute([string]$Value) {
    $route = $Value.Replace('\', '/').ToLowerInvariant()
    if ($route -notmatch '\A[a-z0-9_.-]+(?:/[a-z0-9_.-]+)*\z' -or
        ($route.Split('/') | Where-Object { $_ -eq '.' -or $_.EndsWith('.') })) {
        throw 'An exact relative archive or AWC entry path is required.'
    }
    $route
}

function Read-StockInstalledGraphPlan {
    param([string]$CatalogFile, [string]$CatalogSha256, [object[]]$Bank,
        [ValidateSet('player', 'npc')][string]$Context)
    if ($CatalogSha256 -notmatch '\A[0-9a-f]{64}\z' -or !$CatalogFile) {
        throw 'A digest-pinned installed catalogue is required.'
    }
    if (!$Context -or !$Bank -or $Bank.Count -gt 8) { throw 'One to eight bank requests in one explicit source context are required.' }
    $stream = [IO.File]::Open($CatalogFile, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
    try {
        if ($stream.Length -gt 128MB) { throw 'Bounded installed catalogue required.' }
        $sha = [Security.Cryptography.SHA256]::Create()
        try { $actual = [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '') }
        finally { $sha.Dispose() }
        if ($actual -ne $CatalogSha256) { throw 'Installed catalogue digest differs.' }
        $stream.Position = 0
        $reader = [IO.StreamReader]::new($stream)
        try { $catalogue = $reader.ReadToEnd() | ConvertFrom-Json }
        finally { $reader.Dispose() }
    } finally { $stream.Dispose() }

    if ($catalogue.Schema -ne 1 -or $catalogue.Stage -cne 'codewalker-resolved-installation-model' -or
        $null -eq $catalogue.ParserErrorCount -or $catalogue.ParserErrorCount -ne 0 -or
        $catalogue.InputBinding.GameExecutableSHA256 -notmatch '\A[0-9a-f]{64}\z' -or
        $catalogue.InputBinding.CodeWalkerCoreSHA256 -notmatch '\A[0-9a-f]{64}\z' -or
        $catalogue.Vehicles -isnot [array] -or $catalogue.Vehicles.Count -gt 20000) {
        throw 'A verified installed catalogue and executable/parser bindings are required.'
    }
    $seenModels = @{}
    foreach ($request in $Bank) {
        $model = $request.model
        if ($model -notmatch '\A[a-z0-9_]{1,64}\z' -or $seenModels.ContainsKey($model)) {
            throw 'Distinct exact installed model names are required.'
        }
        $seenModels[$model] = $true
        Resolve-StockInstalledGraphPlan -Catalogue $catalogue -CatalogueSha256 $actual -Bank $request -Context $Context
    }
}

function Resolve-StockInstalledGraphPlan {
    param($Catalogue, [string]$CatalogueSha256, $Bank, [string]$Context)
    if ($Bank.awcSha256 -notmatch '\A[0-9a-f]{64}\z' -or $Bank.archiveSha256 -notmatch '\A[0-9a-f]{64}\z') {
        throw 'Explicit physical archive and AWC digests are required.'
    }
    $archive = ConvertTo-AssetRoute $Bank.archive
    $entry = ConvertTo-AssetRoute $Bank.entry
    if (!$archive.EndsWith('.rpf') -or !$entry.StartsWith($archive + '/') -or !$entry.EndsWith('.awc')) {
        throw 'The exact AWC entry must be within its explicit archive.'
    }
    $modelHash = '{0:x8}' -f (ConvertTo-StreamId $Bank.modelHash)
    $vehicles = @($Catalogue.Vehicles | Where-Object { $_.ModelHash -match ('\A(?:0x)?' + $modelHash + '\z') })
    if ($vehicles.Count -ne 1 -or $vehicles[0].Model -cne $Bank.model) { throw 'One exact installed model is required.' }
    $soundName = if ($Context -eq 'npc') { 'EngineAccelNPC' } else { 'EngineAccel' }
    $graph = $vehicles[0].Sounds.$soundName
    if ($graph.ParserType -cne 'Dat54GranularSound' -or
        $graph.Hash -notmatch '\A(?:0x)?[0-9a-f]{8}\z' -or
        $graph.ChannelLinks -isnot [array] -or $graph.ChannelLinks.Count -ne $roles.Count) {
        throw "A six-slot $Context graph is required."
    }

    $seen = @{}
    $reuseCount = 0
    $channels = @(for ($index = 0; $index -lt $roles.Count; $index++) {
        $link = $graph.ChannelLinks[$index]
        if (!(Test-JsonInteger $link.Index) -or $link.Index -ne $index) { throw 'Installed graph slot indices differ.' }
        $full = ConvertTo-StreamId $link.FullRelStreamHash
        $id = ConvertTo-StreamId $link.MaskedAwcStreamId
        if ($Context -eq 'npc' -and $index -in 2, 3) {
            if ($link.State -cne 'unused-channel' -or $full -ne 0 -or $id -ne 0 -or
                $link.CandidateCount -ne 0 -or $link.Candidates -isnot [array] -or $link.Candidates.Count -ne 0 -or
                $null -ne $link.Stream -or $null -ne $link.AwcSHA256) {
                throw 'NPC deceleration channels must be explicitly unused.'
            }
            continue
        }
        if ($seen.ContainsKey($id)) {
            $origin = $graph.ChannelLinks[$seen[$id]]
            if ($Context -ne 'player' -or $index -notin 2,3 -or $seen[$id] -ne $index-2 -or
                $link.ContainerHash -notmatch '\A(?:0x)?[0-9a-f]{8}\z' -or $origin.ContainerHash -ne $link.ContainerHash -or
                $origin.FullRelStreamHash -ne $link.FullRelStreamHash -or $origin.Stream.Frames -ne $link.Stream.Frames -or
                $origin.Stream.SampleRate -ne $link.Stream.SampleRate -or $origin.Stream.Codec -ne $link.Stream.Codec) {
                throw 'Repeated stream differs from its original component slot; distinct channels required.'
            }
            $reuseCount++
        }
        if ($link.State -cne 'verified-installed-container-and-stream' -or $link.CandidateCount -ne 1 -or
            $link.Candidates -isnot [array] -or $link.Candidates.Count -ne 1 -or !$link.Stream -or
            !$id -or $id -ne ($full -band 0x1fffffff) -or $id -ne (ConvertTo-StreamId $link.Stream.StreamId)) {
            throw 'Each active graph channel requires one distinct verified stream.'
        }
        if ((ConvertTo-AssetRoute $link.Candidates[0].SourceArchive) -cne $archive -or
            (ConvertTo-AssetRoute $link.Candidates[0].Path) -cne $entry) {
            throw 'The graph archive or entry differs from the decode request.'
        }
        if ($link.AwcSHA256 -ne $Bank.awcSha256) { throw 'The graph AWC digest differs from the decode request.' }
        if (!(Test-JsonInteger $link.Stream.Codec) -or $link.Stream.Codec -ne 0 -or
            !(Test-JsonInteger $link.Stream.SampleRate) -or $link.Stream.SampleRate -notin 22000, 24000, 24001, 32000, 44100, 48000 -or
            !(Test-JsonInteger $link.Stream.Frames) -or $link.Stream.Frames -le 4096 -or $link.Stream.Frames -gt 1920000) {
            throw 'The installed graph requires bounded native PCM0 frame counts at a supported rate.'
        }
        if (!$seen.ContainsKey($id)) { $seen[$id] = $index }
        [pscustomobject]@{
            Index = $index; Name = $roles[$index]; Id = $id
            Frames = $link.Stream.Frames; SampleRate = $link.Stream.SampleRate; Codec = $link.Stream.Codec
        }
    })
    if ($reuseCount -ne 0 -and $reuseCount -ne 2) { throw 'Distinct channels or two matching component deceleration references required.' }
    [pscustomobject]@{
        CatalogueSha256 = $CatalogueSha256.ToLowerInvariant(); ModelHash = $modelHash; Model = $Bank.model
        GraphHash = $graph.Hash; Context = $Context
        GameExecutableSha256 = $Catalogue.InputBinding.GameExecutableSHA256
        CodeWalkerCoreSha256 = $Catalogue.InputBinding.CodeWalkerCoreSHA256
        Archive = $archive; Entry = $entry; ArchiveSha256 = $Bank.archiveSha256; AwcSha256 = $Bank.awcSha256
        Channels = $channels
    }
}

function Select-StockInstalledGraphStreams {
    param($Plan, $AwcStreams)
    if (@($AwcStreams).Count -lt @($Plan.Channels.Id | Sort-Object -Unique).Count -or @($AwcStreams).Count -gt 128) {
        throw 'The physical AWC stream count exceeds the supported graph bounds.'
    }
    $byId = @{}
    foreach ($stream in $AwcStreams) {
        $id = [uint32]$stream.Hash.Hash
        if (!$id -or $id -gt 0x1fffffff -or $byId.ContainsKey($id)) {
            throw 'The physical AWC requires distinct nonzero masked stream hashes.'
        }
        $byId[$id] = $stream
    }
    $selection = [Collections.Generic.List[object]]::new()
    foreach ($channel in $Plan.Channels) {
        $stream = $byId[$channel.Id]
        if (!$stream -or !$stream.FormatChunk -or $stream.SampleCount -ne $channel.Frames -or
            $stream.SamplesPerSecond -ne $channel.SampleRate -or [int]$stream.FormatChunk.Codec -ne $channel.Codec) {
            throw 'The physical AWC stream format or frame count differs from the graph.'
        }
        $selection.Add([pscustomobject]@{Name = $channel.Name; Channel = $channel; Stream = $stream})
    }
    $selection.ToArray()
}

function Read-StockNpcGraphPlan {
    param([string]$CatalogFile, [string]$CatalogSha256, $Bank)
    if ($Bank.model -cne 'prototipo' -or (ConvertTo-StreamId $Bank.modelHash) -ne [uint32]0x7e8f677f) {
        throw 'One explicit X80 NPC model is required.'
    }
    $plan = Read-StockInstalledGraphPlan -CatalogFile $CatalogFile -CatalogSha256 $CatalogSha256 -Bank $Bank -Context npc
    if ($plan.Channels.SampleRate -ne 32000) {
        # A mixed collection yields the values that differ.
        throw 'The X80 NPC graph requires native 32 kHz PCM0.'
    }
    $plan
}

function Select-StockNpcGraphStreams {
    param($Plan, $AwcStreams)
    if (@($AwcStreams).Count -ne 4) { throw 'The X80 NPC AWC must contain exactly four physical streams.' }
    Select-StockInstalledGraphStreams -Plan $Plan -AwcStreams $AwcStreams
}

Export-ModuleMember -Function Read-StockNpcGraphPlan, Select-StockNpcGraphStreams, Read-StockInstalledGraphPlan, Select-StockInstalledGraphStreams
