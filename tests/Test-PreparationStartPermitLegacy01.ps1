#requires -Version 7.0
[CmdletBinding()]
param([string]$CoordinatorPath, [string]$CatalogueLifecyclePath)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
if (!$CoordinatorPath) { $CoordinatorPath = Join-Path $repo 'src/acoustics/integration/PreparationCoordinator.psm1' }
if (!$CatalogueLifecyclePath) { $CatalogueLifecyclePath = Join-Path $repo 'src/acoustics/startup/CatalogLifecycle.psm1' }
$coordinator = (Get-Item -LiteralPath $CoordinatorPath).FullName
$lifecycle = (Get-Item -LiteralPath $CatalogueLifecyclePath).FullName
$framework = Join-Path $env:WINDIR 'System32/WindowsPowerShell/v1.0/powershell.exe'
$root = Join-Path $repo ('.local/preparation-permit-' + [Guid]::NewGuid().ToString('N').Substring(0,12))
[IO.Directory]::CreateDirectory($root) | Out-Null
Import-Module (New-Module -Name PreparationPermitCatalogueFixture01 -ScriptBlock (
    [ScriptBlock]::Create([IO.File]::ReadAllText($lifecycle)))) -Force
Import-Module (New-Module -Name PreparationPermitCoordinatorFixture01 -ScriptBlock (
    [ScriptBlock]::Create([IO.File]::ReadAllText($coordinator)))) -Force

$cases = @(foreach ($name in 'short-control','live-length') {
    $private = Join-Path $root $name
    # A real coordinator filename is start-permit- followed by 32 hex
    # digits. A 222-character stage directory produces a 268-char path.
    $stage = if ($name -eq 'live-length') {
        Join-Path $private ('p' * (221 - $private.Length))
    } else { Join-Path $private 'stage' }
    [IO.Directory]::CreateDirectory($private) | Out-Null
    $marker = Join-Path $private 'command.json'
    $command = '$ErrorActionPreference=''Stop''; $process=Get-Process -Id $PID; ' +
        '[IO.File]::WriteAllText(' + (ConvertTo-PreparationLiteral $marker) + ', ' +
        '([ordered]@{command=''authored-preparation-stage''; runtime=$PSVersionTable.PSVersion.ToString(); ' +
        'edition=$PSVersionTable.PSEdition; processId=$PID; startFileTime=$process.StartTime.ToUniversalTime().ToFileTimeUtc().ToString()}' +
        ' | ConvertTo-Json -Compress)); Write-Output ''authored preparation stage completed'''
    $options = @{Executable=$framework; CommandText=$command; PrivateRoot=$private; StageOutput=$stage
        CancellationPath=(Join-Path $private 'cancel.request'); MaximumSeconds=16}
    $result = Invoke-PreparationProcess @options

    $permits = @(Get-ChildItem -LiteralPath $stage -Filter 'start-permit-*' -File)
    $permitLength = if ($permits.Count -eq 1) { $permits[0].FullName.Length }
    $permitText = if ($permits.Count -eq 1) { [IO.File]::ReadAllText($permits[0].FullName) }
    $commandReceipt = if ([IO.File]::Exists($marker)) { [IO.File]::ReadAllText($marker) | ConvertFrom-Json }
    $sameChildAlive = $false
    if ($commandReceipt) {
        $child = Get-Process -Id $commandReceipt.processId -ErrorAction SilentlyContinue
        if ($child) {
            try {
                $sameChildAlive = !$child.HasExited -and
                    $child.StartTime.ToUniversalTime().ToFileTimeUtc().ToString() -ceq $commandReceipt.startFileTime
            } finally { $child.Dispose() }
        }
    }
    $stdout = [IO.File]::ReadAllText((Join-Path $stage 'coordinator.stdout.log'))
    $stderr = [IO.File]::ReadAllText((Join-Path $stage 'coordinator.stderr.log'))
    $passed = $result.Completed -and $result.ExitCode -eq 0 -and $result.ControlJoined -and !$result.UnknownClosure -and
        $permitText -ceq 'assigned-to-owned-job' -and ($name -ne 'live-length' -or $permitLength -eq 268) -and
        $commandReceipt.command -ceq 'authored-preparation-stage' -and $commandReceipt.edition -ceq 'Desktop' -and
        $commandReceipt.runtime -match '^5\.1\.' -and !$sameChildAlive -and
        $stdout.Trim() -ceq 'authored preparation stage completed' -and $stderr -notmatch 'Preparation start permit expired'
    [ordered]@{ name=$name; passed=$passed; stageLength=$stage.Length; permitLength=$permitLength; permitText=$permitText
        commandReceipt=$commandReceipt; sameChildAlive=$sameChildAlive; result=$result; stdout=$stdout; stderr=$stderr }
})
$passed = @($cases | Where-Object { !$_.passed }).Count -eq 0
$evidence = Join-Path $root 'validation.json'
$receipt = [ordered]@{ schema=1; passed=$passed; fixtureOnly=$true; gameAccessed=$false
    parentRuntime=$PSVersionTable.PSVersion.ToString()
    coordinatorSha256=(Get-FileHash -LiteralPath $coordinator).Hash
    lifecycleSha256=(Get-FileHash -LiteralPath $lifecycle).Hash
    childExecutableSha256=(Get-FileHash -LiteralPath $framework).Hash; cases=$cases }
$receipt | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath $evidence -Encoding utf8
if (!$passed) { throw "Preparation start-permit fixture failed; evidence $evidence" }
'PASS the actual coordinator admits the owned WinPS stage at both permit lengths; evidence ' + $evidence
