#requires -Version 7.0
[CmdletBinding()]
param([string]$ModulePath, [string]$CatalogScriptPath)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
if (!$ModulePath) { $ModulePath = Join-Path $repo 'src/acoustics/startup/CatalogLifecycle.psm1' }
if (!$CatalogScriptPath) { $CatalogScriptPath = Join-Path $repo 'tools/Build-InstalledAcousticCatalog.ps1' }
$module = (Get-Item -LiteralPath $ModulePath).FullName
$catalogScript = (Get-Item -LiteralPath $CatalogScriptPath).FullName
$root = Join-Path $repo ('.local/catalog-status-sharing-' + [Guid]::NewGuid().ToString('N'))
$worker = Join-Path $PSScriptRoot 'fixtures/CatalogStatusSharingWorker01.ps1'
$framework = Join-Path $env:WINDIR 'System32/WindowsPowerShell/v1.0/powershell.exe'
$utf8 = [Text.UTF8Encoding]::new($false)
[IO.Directory]::CreateDirectory($root) | Out-Null

function Literal([string]$Value) { "'" + $Value.Replace("'", "''") + "'" }
function Run-LegacyWriter([string]$Case, [string]$PrivateRoot, [string]$Status, [IO.FileStream]$TransientReader) {
    $receipt = Join-Path $root ($Case + '.json')
    $command = '& ([ScriptBlock]::Create([IO.File]::ReadAllText(' + (Literal $worker) + '))) -ModulePath ' +
        (Literal $module) + ' -PrivateRoot ' + (Literal $PrivateRoot) + ' -Path ' + (Literal $Status) +
        ' -ValuePath ' + (Literal $replacement) + ' -ReceiptPath ' + (Literal $receipt)
    $ready = Join-Path $root ($Case + '.ready')
    if ($TransientReader) { $command += ' -PublishReadyPath ' + (Literal $ready) }
    $start = [Diagnostics.ProcessStartInfo]::new($framework)
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    foreach ($arg in @('-NoProfile', '-NonInteractive', '-EncodedCommand',
        [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($command)))) { $start.ArgumentList.Add($arg) }
    $process = [Diagnostics.Process]::Start($start)
    try {
        $stdout = $process.StandardOutput.ReadToEndAsync()
        $stderr = $process.StandardError.ReadToEndAsync()
        $oldBeforeRelease = $null
        $exitedBeforeRelease = $null
        if ($TransientReader) {
            $deadline = [Diagnostics.Stopwatch]::StartNew()
            while (![IO.File]::Exists($ready) -and !$process.HasExited -and $deadline.ElapsedMilliseconds -lt 5000) {
                Start-Sleep -Milliseconds 5
            }
            if (![IO.File]::Exists($ready)) { throw 'Legacy writer did not prepare its pending status' }
            # Read an entire still-held generation, then release well within
            # the production retry window. The unmodified writer exits while
            # this handle is still denying deletion.
            $exitedBeforeRelease = $process.WaitForExit(125)
            $hold = [IO.StreamReader]::new($TransientReader, $utf8, $false, 1024, $true)
            try { $oldBeforeRelease = $hold.ReadToEnd() } finally { $hold.Dispose(); $TransientReader.Dispose() }
        }
        if (!$process.WaitForExit(15000)) {
            $process.Kill($true)
            [void]$process.WaitForExit(2000)
            throw "Legacy catalogue writer timed out: $Case"
        }
        [IO.File]::WriteAllText((Join-Path $root ($Case + '.stdout.log')), $stdout.Result, $utf8)
        [IO.File]::WriteAllText((Join-Path $root ($Case + '.stderr.log')), $stderr.Result, $utf8)
        if ($process.ExitCode -ne 0) { throw "Legacy catalogue writer failed: $Case; evidence $root" }
        $result = Get-Content -LiteralPath $receipt -Raw | ConvertFrom-Json
        if ($TransientReader) {
            $result | Add-Member -NotePropertyMembers @{ exitedBeforeRelease=$exitedBeforeRelease; oldBeforeRelease=$oldBeforeRelease }
        }
        $result
    } finally {
        if (!$process.HasExited) { $process.Kill($true); [void]$process.WaitForExit(2000) }
        $process.Dispose()
    }
}

$id = '0123456789abcdef0123456789abcdef'
$before = [ordered]@{ State='scanning'; Archive='authored-old.rpf'; ArchiveStartedUtc='2026-01-01T00:00:01.0000000Z';
    CompletedArchives=113; RunId=$id }
$after = [ordered]@{ State='scanning'; Archive='authored-new.rpf'; ArchiveStartedUtc='2026-01-01T00:00:02.0000000Z';
    CompletedArchives=114; RunId=$id }
$oldText = ConvertTo-Json -InputObject $before
$replacement = Join-Path $root 'replacement-input.json'
[IO.File]::WriteAllText($replacement, (ConvertTo-Json -InputObject $after), $utf8)

function Matches-Status($Actual, $Expected) {
    if ($null -eq $Actual -or $Actual.PSObject.Properties.Name.Count -ne $Expected.Count) { return $false }
    foreach ($key in $Expected.Keys) {
        if ($key -eq 'ArchiveStartedUtc') {
            if ([DateTimeOffset]$Actual.$key -ne [DateTimeOffset]$Expected[$key]) { return $false }
        } elseif ($Actual.$key -cne $Expected[$key]) { return $false }
    }
    return $true
}

$blockedRoot = Join-Path $root 'get-content'
[IO.Directory]::CreateDirectory($blockedRoot) | Out-Null
$blockedPath = Join-Path $blockedRoot 'status.json'
[IO.File]::WriteAllText($blockedPath, $oldText, $utf8)
$blocked = $null
$legacyObserved = $null
# This is the legacy coordinator's existing actual Get-Content -Raw read.
# Run the WinPS writer inside the first/only output callback while the
# provider's open read handle is still alive.
Get-Content -LiteralPath $blockedPath -Raw | ForEach-Object {
    $legacyObserved = [string]$_
    $blocked = Run-LegacyWriter 'no-delete-sharing' $blockedRoot $blockedPath
}
$oldStayed = $legacyObserved -ceq $oldText -and [IO.File]::ReadAllText($blockedPath) -ceq $oldText

$safeRoot = Join-Path $root 'shared-delete'
[IO.Directory]::CreateDirectory($safeRoot) | Out-Null
$safePath = Join-Path $safeRoot 'status.json'
[IO.File]::WriteAllText($safePath, $oldText, $utf8)
Import-Module (New-Module -Name CatalogueStatusSnapshotFixture01 -ScriptBlock (
    [ScriptBlock]::Create([IO.File]::ReadAllText($module)))) -Force
$readerAvailable = $null -ne (Get-Command Read-CatalogStatusSnapshot -ErrorAction SilentlyContinue)
$oldSnapshot = if ($readerAvailable) { Read-CatalogStatusSnapshot -PrivateRoot $safeRoot -Path $safePath }
$stream = [IO.File]::Open($safePath, [IO.FileMode]::Open, [IO.FileAccess]::Read,
    ([IO.FileShare]::Read -bor [IO.FileShare]::Delete))
try {
    $safe = Run-LegacyWriter 'read-delete-sharing' $safeRoot $safePath
    $held = [IO.StreamReader]::new($stream, $utf8, $false, 1024, $true)
    try { $heldText = $held.ReadToEnd() } finally { $held.Dispose() }
    $newText = [IO.File]::ReadAllText($safePath)
    $newSnapshot = if ($readerAvailable) { Read-CatalogStatusSnapshot -PrivateRoot $safeRoot -Path $safePath }
} finally { $stream.Dispose() }

$transientRoot = Join-Path $root 'transient-delete-denial'
[IO.Directory]::CreateDirectory($transientRoot) | Out-Null
$transientPath = Join-Path $transientRoot 'status.json'
[IO.File]::WriteAllText($transientPath, $oldText, $utf8)
$reader = [IO.File]::Open($transientPath, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::ReadWrite)
try { $transient = Run-LegacyWriter 'released-delete-denial' $transientRoot $transientPath $reader }
finally { $reader.Dispose() }
$afterRelease = [IO.File]::ReadAllText($transientPath)

$tokens = $null
$errors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile($catalogScript, [ref]$tokens, [ref]$errors)
$commands = $ast.FindAll({ param($item) $item -is [Management.Automation.Language.CommandAst] }, $true)
$statusRead = @($commands | Where-Object { $_.GetCommandName() -ceq 'Read-CatalogStatusSnapshot' -and
    $_.Extent.Text -match '-PrivateRoot\s+\$output\b' -and $_.Extent.Text -match '-Path\s+\$statusFile\b' })
$oldPoll = @($commands | Where-Object { $_.GetCommandName() -ceq 'Get-Content' -and $_.Extent.Text -match '\$statusFile\b' })
$checks = [ordered]@{
    actualLegacyWriter = $blocked.edition -ceq 'Desktop' -and $blocked.runtime -match '^5\.1\.' -and
        $safe.edition -ceq 'Desktop' -and $safe.runtime -match '^5\.1\.'
    legacyShareConflict = !$blocked.published -and $blocked.failure.win32Code -in @(32,1175) -and
        (Matches-Status ($blocked.pendingText | ConvertFrom-Json) $after) -and $oldStayed
    optedInReplacement = $safe.published -and $null -eq $safe.failure -and $heldText -ceq $oldText -and
        $newText -ceq $safe.pendingText -and (Matches-Status ($newText | ConvertFrom-Json) $after)
    transientDeleteDenial = $transient.edition -ceq 'Desktop' -and $transient.runtime -match '^5\.1\.' -and
        !$transient.exitedBeforeRelease -and $transient.oldBeforeRelease -ceq $oldText -and
        $transient.published -and $null -eq $transient.failure -and
        $afterRelease -ceq $transient.pendingText -and (Matches-Status ($afterRelease | ConvertFrom-Json) $after)
    productionReader = $readerAvailable -and (Matches-Status $oldSnapshot $before) -and (Matches-Status $newSnapshot $after)
    productionWiring = $errors.Count -eq 0 -and $statusRead.Count -eq 1 -and $oldPoll.Count -eq 0
}
$passed = -not ($checks.Values -contains $false)
$receipt = [ordered]@{ schema=1; passed=$passed; fixtureOnly=$true; gameAccessed=$false; root=$root
    moduleSha256=(Get-FileHash -LiteralPath $module).Hash; catalogScriptSha256=(Get-FileHash -LiteralPath $catalogScript).Hash
    coreVersion=$PSVersionTable.PSVersion.ToString(); checks=$checks; blocked=$blocked; shared=$safe; transient=$transient }
$evidence = Join-Path $root 'validation.json'
[IO.File]::WriteAllText($evidence, ($receipt | ConvertTo-Json -Depth 10), $utf8)
if (!$passed) { throw ('Catalogue status sharing failed: ' +
    (($checks.Keys | Where-Object { !$checks[$_] }) -join ', ') + '; evidence ' + $evidence) }
'PASS catalogue status sharing and production polling contract; evidence '+$evidence
