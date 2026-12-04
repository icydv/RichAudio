#requires -Version 7
[CmdletBinding()]
param(
    [string]$PackageRoot=$PSScriptRoot,
    [string]$GameRoot,
    [string]$ReceiptSha256,
    [ValidateSet('SetupAndRefresh','Check','Refresh','Rebuild','Resume')]
    [string]$Action='SetupAndRefresh'
)
$ErrorActionPreference='Stop'
$package=(Resolve-Path -LiteralPath $PackageRoot).ProviderPath
function Digest([string]$path) { (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant() }
function BoundFile([string]$relative) {
    $resolved=[IO.Path]::GetFullPath((Join-Path $package $relative))
    if (!$resolved.StartsWith($package+'\',[StringComparison]::OrdinalIgnoreCase)) { throw 'Entry escaped the offline package.' }
    for ($at=$resolved; $at; $at=[IO.Path]::GetDirectoryName($at)) {
        if ((Get-Item -LiteralPath $at -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Linked package entry: $relative" }
    }
    return $resolved
}
$receiptPath=BoundFile 'package-receipt.json'
if ($ReceiptSha256 -and (Digest $receiptPath) -ine $ReceiptSha256) { throw 'Offline package receipt differs from its pin.' }
$receipt=Get-Content -LiteralPath $receiptPath -Raw | ConvertFrom-Json
$seen=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
foreach ($pin in $receipt.files) {
    $file=BoundFile $pin.file
    if (!$seen.Add($file) -or (Digest $file) -cne $pin.sha256) { throw "Offline package entry differs: $($pin.file)" }
}
foreach ($entry in Get-ChildItem -LiteralPath $package -File -Recurse -Force) {
    if ($entry.FullName -ne $receiptPath -and !$seen.Contains($entry.FullName)) { throw "Unexpected offline package entry: $($entry.Name)" }
}
$payload=Join-Path $package 'scripts/RichAudio/payload'
$descriptorPath=BoundFile 'scripts/RichAudio/package.json'
$assemblyPath=BoundFile 'scripts/RichAudio.Shvdne.dll'
$launcherPath=BoundFile 'scripts/RichAudio/payload/setup/launcher.json'
foreach ($required in @($assemblyPath,$descriptorPath,$launcherPath)) {
    if (!$seen.Contains($required)) { throw 'Missing offline package binding.' }
}
$descriptor=Get-Content -Raw -LiteralPath $descriptorPath | ConvertFrom-Json
if ((Digest $launcherPath) -cne $descriptor.setupLauncherSha256) { throw 'Packaged setup launcher differs.' }

# Discover from this machine's local Steam metadata using the same locator as the coordinator.
if (!$GameRoot) {
    $discover="import {locateSetupInstallation} from './src/acoustics/setup/locate-installation.mjs';process.stdout.write(JSON.stringify(locateSetupInstallation()))"
    $runtime=BoundFile 'scripts/RichAudio/payload/runtime/node.exe'
    $locator=BoundFile 'scripts/RichAudio/payload/src/acoustics/setup/locate-installation.mjs'
    if (!$seen.Contains($runtime) -or !$seen.Contains($locator)) { throw 'Missing installation discovery binding.' }
    $start=[Diagnostics.ProcessStartInfo]::new($runtime)
    $start.WorkingDirectory=$payload
    $start.UseShellExecute=$false
    $start.CreateNoWindow=$true
    $start.RedirectStandardOutput=$true
    foreach ($name in @('NODE_OPTIONS','NODE_PATH')) { [void]$start.Environment.Remove($name) }
    foreach ($arg in @('--input-type=module','--eval',$discover)) { $start.ArgumentList.Add($arg) }
    $child=[Diagnostics.Process]::Start($start)
    try {
        $reply=$child.StandardOutput.ReadToEnd()
        $child.WaitForExit()
        if ($child.ExitCode -ne 0) { throw 'Installation discovery failed.' }
        $found=$reply | ConvertFrom-Json
        if ($found.state -ne 'selected') { throw $found.reason }
        $GameRoot=$found.gameRoot
    } finally { $child.Dispose() }
}
$assembly=[Reflection.Assembly]::LoadFrom($assemblyPath)
if ((Digest $assembly.Location) -cne (Digest $assemblyPath)) {
    throw 'This PowerShell session has a different RichAudio assembly loaded. Run the offline command in a fresh process.'
}
$type=$assembly.GetType('RichAudio.Integration.GameSetupController',$true)
$actionType=$assembly.GetType('RichAudio.Settings.InGame.MenuAction',$true)
$controller=$type::new($payload,(Join-Path $GameRoot 'GTA5_Enhanced.exe'),[string]$descriptor.setupLauncherSha256)
function Wait-Setup {
    while ($controller.Busy) { Start-Sleep -Milliseconds 100 }
    $view=$controller.Snapshot
    [pscustomobject]@{state=$view.State;profile=$view.Profile;policy=$view.Policy;selected=$view.Selected;prepared=$view.Prepared;
        storage=$view.Storage;active=$view.Active;reason=$view.Reason;sources=@($view.Sources)}
}
function Run-Action([string]$name) {
    if (!$controller.Request([Enum]::Parse($actionType,$name))) { throw "Unavailable menu action $name ($($controller.Snapshot.State))" }
    $view=Wait-Setup
    if ($view.state -cne 'Ready') { throw "$name returned $($view.state). $($view.reason)" }
    return $view
}
try {
    if (!$controller.RequestCheck()) { throw 'Setup check was refused.' }
    $check=Wait-Setup
    $steps=[ordered]@{Check=$check}
    if ($Action -eq 'SetupAndRefresh') {
        if ($controller.Snapshot.CanSetup) { $steps.Setup=Run-Action 'SetupGame' }
        elseif ($check.state -cne 'Ready' -and $controller.Snapshot.CanResume) { $steps.Resume=Run-Action 'ResumeGameSetup' }
        elseif (!$controller.Snapshot.CanRefresh) { throw "Setup check returned $($check.state). $($check.reason)" }
        $steps.Refresh=Run-Action 'RefreshGame'
    } elseif ($Action -ne 'Check') {
        $requested=@{Refresh='RefreshGame';Rebuild='RebuildGameSetup';Resume='ResumeGameSetup'}[$Action]
        $steps[$Action]=Run-Action $requested
    }
    $steps | ConvertTo-Json -Depth 6
} finally { $controller.Dispose() }
