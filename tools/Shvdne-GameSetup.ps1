# Copy repository source dependencies into the same relative paths used at runtime.
function Complete-ShvdneModules([string]$RepoRoot, [string]$PayloadRoot) {
    $pending = [Collections.Generic.Queue[string]]::new()
    $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    foreach ($module in Get-ChildItem -LiteralPath $PayloadRoot -File -Recurse -Filter '*.mjs') {
        $pending.Enqueue($module.FullName)
    }
    $pattern = '(?:\bfrom\s*|\bimport\s*(?:\(\s*)?)["''](\.{1,2}/[^"'']+)["'']'
    while ($pending.Count) {
        $file = $pending.Dequeue()
        if (!$seen.Add($file)) { continue }
        foreach ($match in [regex]::Matches([IO.File]::ReadAllText($file), $pattern)) {
            $dependency = [IO.Path]::GetFullPath((Join-Path ([IO.Path]::GetDirectoryName($file)) $match.Groups[1].Value))
            $relative = [IO.Path]::GetRelativePath($PayloadRoot, $dependency).Replace('\','/')
            if ($relative -notmatch '^(src|tools|tests/fixtures|config)/') { throw "Unsupported module import in $file" }
            if (!(Test-Path -LiteralPath $dependency -PathType Leaf)) {
                CopyNew (Inside $RepoRoot $relative) (Inside $PayloadRoot $relative)
            }
            if ($dependency.EndsWith('.mjs')) { $pending.Enqueue($dependency) }
        }
    }
}

function Write-ShvdneGameSetup([string]$RepoRoot, [string]$PayloadRoot, [string]$Configuration,
    [string[]]$Inputs, [string]$RuntimeRoot, [string]$Profile, [string]$Store) {
    Import-Module (Join-Path $RepoRoot 'tools/qualification/MonolithMapGate01.psm1') -Force
    foreach ($pin in Get-MonolithMapGateRuntimePins01) {
        $inputFile = Inside $RuntimeRoot $pin.file
        if ((Hash $inputFile) -cne $pin.sha256) { throw "Setup runtime differs from its approved package bytes: $($pin.file)" }
        $destination = Inside $PayloadRoot $pin.file
        if (!(Test-Path -LiteralPath $destination)) { CopyNew $inputFile $destination }
        if ((Hash $destination) -cne $pin.sha256) { throw 'Retained and setup runtime differ.' }
    }
    $configRoot = [IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($Configuration))
    $configTarget = Inside $PayloadRoot 'setup/config.json'
    NoLinks $Configuration
    $config = Get-Content -LiteralPath $Configuration -Raw | ConvertFrom-Json
    if ($config.installed) {
        # The extracted kit discovers the recipient's pinned parser on first use.
        $config.installed.PSObject.Properties.Remove('codeWalkerRoot')
        $fields=@('catalog','atlas','profiles')
        if ($config.installed.queue) { $fields += 'queue' }
        foreach ($field in $fields) {
            $inputPin = $config.installed.$field
            if ($inputPin.sha256 -cnotmatch '^[0-9a-f]{64}$') { throw "Missing installed $field pin." }
            $source = [IO.Path]::GetFullPath($inputPin.path,$configRoot)
            $destination = Inside $PayloadRoot "setup/metadata/$field.json"
            CopyNew $source $destination
            if ((Hash $destination) -cne $inputPin.sha256) { throw "Installed $field metadata changed." }
            $inputPin.path = "metadata/$field.json"
        }
        WriteJson $configTarget $config
    } else { CopyNew $Configuration $configTarget }
    foreach ($relative in $Inputs) {
        if ($relative -notmatch '\A[A-Za-z0-9_-][A-Za-z0-9_./-]*\.json\z' -or $relative.Split('/') -contains '..') {
            throw "Expected relative setup metadata: $relative"
        }
        CopyNew (Inside $configRoot $relative) (Inside $PayloadRoot ('setup/'+$relative))
    }
    $workers = @(
        'tools/Prepare-GameSetup.mjs','tools/Run-InstalledStockDecodeWaves.mjs','tools/Compose-InstalledStockBanks.mjs',
        'tools/Decode-StockVehicleAudio.ps1','tools/StockNpcGraphDecode.psm1','tools/StockPcmDecode.cs',
        'tools/Export-InstalledCollision.ps1','src/acoustics/world/CodeWalkerCollisionAdapter.cs',
        'src/acoustics/startup/CatalogLifecycle.psm1','src/acoustics/startup/CodeWalkerInitialization01.psm1'
    )
    if ($config.installed.selectedArchiveAudio) { $workers += 'tools/Read-SelectedDlcAudioGraph.ps1' }
    if ($config.installed.sharedRoleRel -or $config.installed.sharedUpdateRel) { $workers += 'tools/Read-SharedInstalledRoleRel.ps1' }
    foreach ($file in $workers) {
        $destination = Inside $PayloadRoot $file
        if (!(Test-Path -LiteralPath $destination)) { CopyNew (Inside $RepoRoot $file) $destination }
    }
    Complete-ShvdneModules $RepoRoot $PayloadRoot
    $files = @(Get-ChildItem -LiteralPath $PayloadRoot -File -Recurse | ForEach-Object {
        $relative = [IO.Path]::GetRelativePath($PayloadRoot,$_.FullName).Replace('\','/')
        if ($relative -match '^(setup/|(?:tools|src|tests/fixtures|config)/)|^runtime/(?:node\.exe|NODE-LICENSE\.txt)$') { $relative }
    })
    $launcher = & (Join-Path $RepoRoot 'tools/Write-GameSetupLauncher.ps1') -PayloadRoot $PayloadRoot -Files $files -Store $Store -Profile $Profile
    return Hash $launcher
}
