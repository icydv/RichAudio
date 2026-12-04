# Loaded by Package-Shvdne.ps1. Staging copies the declared source closure and
# never starts the coordinator or creates its generated cache.
function Get-ShvdneWorldWorkspacePlan(
    [string]$ManifestPath,[string]$ManifestSha256,[string]$CodeWalkerRoot,
    [string]$PowerShellPath,[string]$PowerShellSha256,[string]$Output
){
    if(!$ManifestPath -or !$CodeWalkerRoot -or !$PowerShellPath -or
       $ManifestSha256 -notmatch '\A[0-9a-f]{64}\z' -or $PowerShellSha256 -notmatch '\A[0-9a-f]{64}\z'){
        throw 'World workspace staging requires the retained manifest and digest, external CodeWalker, and exact PowerShell executable and digest.'
    }
    $manifestFile=[IO.Path]::GetFullPath($ManifestPath)
    NoLinks $manifestFile
    $retained=[IO.Path]::GetDirectoryName($manifestFile)
    $manifestInfo=Get-Item -LiteralPath $manifestFile
    if($manifestInfo.PSIsContainer -or $manifestInfo.Length -gt 131072 -or (Hash $manifestFile) -ine $ManifestSha256){
        throw 'Retained world manifest digest or size differs.'
    }
    $worldManifest=Get-Content -LiteralPath $manifestFile -Raw | ConvertFrom-Json
    if((Hash $manifestFile) -ine $ManifestSha256 -or $worldManifest.schema -ne 1 -or
       $worldManifest.gameVersion -cne '1.0.1158.16' -or $worldManifest.demoProfile){
        throw 'Retained world manifest identity or digest differs.'
    }
    $world=Assert-StreetWorldManifest01 $worldManifest

    $gameExe=$worldManifest.gameExecutable
    if(!$gameExe -or ![IO.Path]::IsPathRooted($gameExe) -or
       [IO.Path]::GetFileName($gameExe) -ine 'GTA5_Enhanced.exe' -or $worldManifest.gameSha256 -notmatch '\A[0-9a-f]{64}\z'){
        throw 'Exact local Enhanced executable binding required.'
    }
    $gameExe=[IO.Path]::GetFullPath($gameExe)
    NoLinks $gameExe
    if((Hash $gameExe) -ine $worldManifest.gameSha256){throw 'Local Enhanced executable differs from the world manifest.'}
    $game=[IO.Path]::GetDirectoryName($gameExe)
    $parser=Get-StreetCodeWalkerDependency01 $world $CodeWalkerRoot
    $power=Get-StreetPowerShellDependency01 $PowerShellPath
    if($power.SHA256 -ine $PowerShellSha256){throw 'External PowerShell executable digest differs.'}
    $outside=@($Output,$parser.Root,$power.Path)
    foreach($candidate in $outside){
        if($candidate -ieq $game -or $candidate.StartsWith($game+'\',[StringComparison]::OrdinalIgnoreCase)){
            throw 'Private world workspace and its external software must be outside the game directory.'
        }
    }
    foreach($inputRoot in @($parser.Root,$retained,[IO.Path]::GetDirectoryName($power.Path))){
        if($Output -ieq $inputRoot -or $Output.StartsWith($inputRoot.TrimEnd('\')+'\',[StringComparison]::OrdinalIgnoreCase)){
            throw 'Private world workspace must be separate from provisioning inputs.'
        }
    }
    $required=@(
        'tools/Prepare-InstalledAudioWorld.ps1','tools/Build-InstalledAcousticCatalog.ps1',
        'tools/Resolve-InstalledGameCache.ps1','tools/Export-InstalledCollision.ps1',
        'tools/Prepare-InstalledCollisionWorld.ps1','src/acoustics/startup/InstalledCatalog.psm1',
        'src/acoustics/startup/CatalogLifecycle.psm1','src/acoustics/startup/CodeWalkerInitialization01.psm1',
        'src/acoustics/startup/CodeWalkerPlacementCompletion01.psm1','src/acoustics/integration/PreparationCoordinator.psm1',
        'src/acoustics/world/CodeWalkerCollisionAdapter.cs','src/acoustics/world/world-warmup.mjs',
        'src/acoustics/world/convert-collision.mjs','tools/playable/WorldPreparation01.psm1',
        'third_party/codewalker08/SharpDX.LICENSE','runtime/node.exe'
    )
    foreach($file in $required){
        if($world.sourceFiles -cnotcontains $file){throw "Incomplete world preparation source closure: $file"}
    }
    $pins=@(
        foreach($file in @($world.sourceFiles)+@('runtime/NODE-LICENSE.txt')){
            if($required -cnotcontains $file -and $file -cne 'runtime/NODE-LICENSE.txt' -and
               $file -cnotmatch '\Asrc/acoustics/(?:[A-Za-z0-9_-]+/)+[A-Za-z0-9_-]+\.mjs\z'){
                throw "World preparation source outside the permitted closure: $file"
            }
            $pin=@($worldManifest.bindings | Where-Object file -CEQ $file)
            if($pin.Count -ne 1 -or $pin[0].sha256 -cnotmatch '\A[0-9a-f]{64}\z'){
                throw "One exact world preparation source binding required: $file"
            }
            $source=Inside $retained $file
            if((Hash $source) -cne $pin[0].sha256){throw "Retained world preparation source differs: $file"}
            [pscustomobject]@{file=$file;source=$source;sha256=$pin[0].sha256}
        }
    )
    [pscustomobject]@{
        manifest=$worldManifest;manifestSha256=$ManifestSha256.ToLowerInvariant()
        game=$game;parser=$parser.Root;power=$power.Path;powerSha256=$power.SHA256;pins=$pins
    }
}

function Write-ShvdneWorldWorkspace($Plan,[string]$Output,[string]$Integration,[switch]$Portable){
    $workspace=Join-Path $Output 'world-workspace'
    foreach($pin in $Plan.pins){
        $target=Inside $workspace $pin.file
        CopyNew $pin.source $target
        if((Hash $target) -cne $pin.sha256){throw 'Staged world preparation source differs.'}
    }
    $configuration=New-StreetWorldWarmupConfiguration01 $Plan.manifest $workspace $Plan.game $Plan.parser $Plan.power
    if($configuration.PowerShellSHA256 -cne $Plan.powerSha256){throw 'External PowerShell executable changed during staging.'}
    if($Portable){
        $world=$Plan.manifest.worldPreparation
        $recipe=[ordered]@{
            schema=1;kind='RichAudioShvdneWorldWorkspace01';gameSha256=$configuration.GameExecutableSHA256
            featureProfile='STREET-01';latencyProfile='street-01';continuityPolicy='camera-source-01'
            eligible=@(@{model=4180675781L;context='player'});acousticWorld=@{cacheRoot=$world.cacheRoot}
            worldPreparation=[ordered]@{
                schema=1;cacheRoot=$world.cacheRoot;sourceFiles=@($configuration.Sources.RelativePath)
                dependencies=@(foreach($pin in $world.dependencies){@{file=$pin.file;bytes=$pin.bytes;sha256=$pin.sha256}})
                maximumSeconds=$configuration.MaximumSeconds;maximumStageSeconds=$configuration.MaximumStageSeconds
                maximumMemoryMiB=$configuration.MaximumMemoryMiB;maximumGeometryResources=$configuration.MaximumGeometryResources
                maximumBatches=$configuration.MaximumBatches;maximumTotalSeconds=$configuration.MaximumTotalSeconds
            }
            powerShellSha256=$configuration.PowerShellSHA256
            bindings=@(foreach($pin in $Plan.pins){@{file=$pin.file;sha256=$pin.sha256}})
        }
        $recipeFile=Join-Path $Output 'world-preparation.json'
        WriteJson $recipeFile $recipe
        return [ordered]@{
            kind='relocatable-workspace';workspace='world-workspace'
            recipe='world-preparation.json';recipeSha256=Hash $recipeFile
            sourceManifestSha256=$Plan.manifestSha256;sourceBindings=$configuration.Sources.Count
            workerStarted=$false;runtimeReady=$false
        }
    }
    $text=$configuration | ConvertTo-Json -Depth 10
    $encoding=[Text.UTF8Encoding]::new($false)
    if($encoding.GetByteCount($text) -gt 65536){throw 'Staged world warmup sidecar exceeds its read limit.'}
    $sidecar=Join-Path $Integration 'world-warmup.json'
    [IO.File]::WriteAllText($sidecar,$text,$encoding)
    [ordered]@{
        kind='private-staging-pointer';workspace='world-workspace'
        sidecar='scripts/RichAudio/world-warmup.json';sidecarSha256=Hash $sidecar
        sourceManifestSha256=$Plan.manifestSha256;sourceBindings=$configuration.Sources.Count
        workerStarted=$false;runtimeReady=$false
    }
}
