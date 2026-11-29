#requires -Version 5.1
$ErrorActionPreference = 'Stop'
$scriptPath = Join-Path $PSScriptRoot '../tools/qualification/Save-Diagnostic.ps1'
$temporaryRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
$sandbox = Join-Path $temporaryRoot ('ra-diagnostic-' + [Guid]::NewGuid().ToString('N'))
$oldSession = 'session-11111111111111111111111111111111.jsonl'
$newSession = 'session-22222222222222222222222222222222.jsonl'

function Require([bool]$Condition, [string]$Reason) {
    if (!$Condition) { throw $Reason }
}

function Expect-Failure([scriptblock]$Operation, [string]$Message) {
    try { & $Operation | Out-Null } catch {
        Require ($_.Exception.Message -match $Message) "Unexpected failure: $($_.Exception.Message)"
        return
    }
    throw "Expected failure matching $Message"
}

function New-Fixture([string]$Name) {
    $stage = Join-Path $sandbox $Name
    $package = Join-Path $stage 'package'
    $game = Join-Path $stage 'game'
    $logs = Join-Path $game 'scripts/RichAudio/logs'
    [IO.Directory]::CreateDirectory($package) | Out-Null
    [IO.Directory]::CreateDirectory($game) | Out-Null
    $export = Join-Path $package 'Save-Diagnostic.ps1'
    [IO.File]::Copy($scriptPath, $export)
    $manifest = Join-Path $package 'manifest.json'
    [IO.File]::WriteAllText($manifest, '{"schema":1,"version":"0.1.0-qualification.1","mode":"native-audio-only","sourceCommit":"INTERNAL_SOURCE_ID"}')
    [pscustomobject]@{ Script = $export; Manifest = $manifest; Game = $game; Logs = $logs; Destination = (Join-Path $stage 'diagnostic.json') }
}

function Export($Fixture) {
    & $Fixture.Script -GameRoot $Fixture.Game -Destination $Fixture.Destination | Out-Null
    return ([IO.File]::ReadAllText($Fixture.Destination) | ConvertFrom-Json)
}

function Write-Log($Fixture, [string]$Name, [string[]]$Rows) {
    [IO.Directory]::CreateDirectory($Fixture.Logs) | Out-Null
    $path = Join-Path $Fixture.Logs $Name
    [IO.File]::WriteAllLines($path, $Rows)
    return $path
}

try {
    $f = New-Fixture 'no-log'
    $report = Export $f
    Require ($report.schema -eq 1 -and $report.packageVersion -ceq '0.1.0-qualification.1') 'Package identity is missing.'
    Require ($report.logStatus -ceq 'no-log' -and $report.launchState -ceq 'unknown' -and $null -eq $report.sampleCount -and $null -eq $report.lastStoryReady) 'No-log export invented runtime data.'
    Require ($report.configuredOutput -ceq 'native' -and $report.configuredActivePathCap -ceq 0) 'Native-only package defaults are missing.'
    Require (!(Test-Path -LiteralPath (Join-Path $f.Game 'scripts'))) 'Export wrote under the game root.'
    Write-Output 'PASS no log reports package defaults and unknown launch'

    $f = New-Fixture 'scrub'
    $older = Write-Log $f $oldSession @('{"schema":1,"state":"disabled","captures":6}')
    [IO.File]::SetLastWriteTimeUtc($older, [DateTime]::UtcNow.AddMinutes(-1))
    $newer = Write-Log $f $newSession @(
        '{"schema":1,"state":"ready","captures":34,"storyReady":true,"session":"PRIVATE_SESSION","handle":583,"position":[18.45,252.132,3],"path":"C:\\Users\\PRIVATE_USER\\GTA","exception":"PRIVATE_EXCEPTION","observations":[{"model":"PRIVATE_MODEL"}]}',
        '{"schema":1,"state":"stopped","reason":"PRIVATE_STOP"}'
    )
    [IO.File]::AppendAllText($newer, '{"schema":1,"state":"callback-failed","captures":190')
    $before = (Get-FileHash -LiteralPath $newer).Hash
    $report = Export $f
    Require ($report.logStatus -ceq 'available' -and $report.launchState -ceq 'stopped' -and $report.sampleCount -ceq 34 -and $report.lastStoryReady -is [bool] -and $report.lastStoryReady) 'Newest complete session records did not carry the final state and last sample count.'
    $json = [IO.File]::ReadAllText($f.Destination)
    Require ($json -cnotmatch 'PRIVATE|INTERNAL|252\.132|583|[12]{32}|\\Users\\') 'Export leaked private input.'
    $fields = @('schema','packageVersion','logStatus','launchState','lastStoryReady','sampleCount','configuredOutput','configuredActivePathCap')
    Require (@(Compare-Object $fields @($report.PSObject.Properties.Name) -CaseSensitive).Count -eq 0) 'Diagnostic shape is wider than the allowlist.'
    Require ((Get-FileHash -LiteralPath $newer).Hash -ceq $before) 'Export modified the log.'
    Write-Output 'PASS newest complete records are exported through the typed allowlist'

    $f = New-Fixture 'unknown'
    $null = Write-Log $f $newSession @('malformed text', '{"schema":1,"state":"ready:C:\\PRIVATE_USER","captures":"34","storyReady":"false"}')
    $report = Export $f
    Require ($report.logStatus -ceq 'unavailable' -and $report.launchState -ceq 'unknown' -and $null -eq $report.sampleCount -and $null -eq $report.lastStoryReady) 'Untyped or unknown data passed the allowlist.'
    Write-Output 'PASS malformed and untyped values are withheld'

    $f = New-Fixture 'scalar-types'
    $null = Write-Log $f $newSession @('{"schema":1,"state":"bootstrap-failed:PRIVATE_EXCEPTION","captures":12.5,"storyReady":"false"}')
    $report = Export $f
    Require ($report.logStatus -ceq 'available' -and $report.launchState -ceq 'bootstrap-failed' -and $null -eq $report.sampleCount -and $null -eq $report.lastStoryReady) 'Exception text or wrongly typed counters passed the allowlist.'
    Write-Output 'PASS known launch failures are normalized and scalar types are checked'

    $f = New-Fixture 'limits'
    $path = Write-Log $f $newSession @('{"schema":1,"state":"ready","captures":27,"storyReady":true}')
    $padding = [byte[]]::new(300000)
    $stream = [IO.File]::Open($path, [IO.FileMode]::Append, [IO.FileAccess]::Write)
    try { $stream.Write($padding, 0, $padding.Length) } finally { $stream.Dispose() }
    [IO.File]::AppendAllText($path, "`n" + '{"schema":1,"state":"stopped"}' + "`n")
    $report = Export $f
    Require ($report.logStatus -ceq 'available' -and $report.launchState -ceq 'stopped' -and $null -eq $report.sampleCount) 'Export did not restrict parsing to the bounded log tail.'
    Write-Output 'PASS tail bound excludes older records and handles a partial first line'

    $f = New-Fixture 'refuse'
    [IO.File]::WriteAllText($f.Destination, 'existing destination')
    Expect-Failure { Export $f } 'already exists|new JSON file'
    Require (([IO.File]::ReadAllText($f.Destination)) -ceq 'existing destination') 'Export overwrote the existing file.'
    $f.Destination = Join-Path $f.Game 'diagnostic.json'
    Expect-Failure { Export $f } 'outside the game'
    Require (!(Test-Path -LiteralPath $f.Destination)) 'Export wrote inside the game folder.'
    Write-Output 'PASS existing output and destinations inside the game are refused'

    $f = New-Fixture 'linked-destination'
    $junction = Join-Path ([IO.Path]::GetDirectoryName($f.Game)) 'other'
    New-Item -ItemType Junction -Path $junction -Target $f.Game | Out-Null
    try {
        $f.Destination = Join-Path $junction 'diagnostic.json'
        Expect-Failure { Export $f } 'link|reparse'
        Require (!(Test-Path -LiteralPath (Join-Path $f.Game 'diagnostic.json'))) 'Export followed the link into the game.'
    } finally { [IO.Directory]::Delete($junction) }
    Write-Output 'PASS linked destination is refused'

    $f = New-Fixture 'invalid-manifest'
    [IO.File]::WriteAllText($f.Manifest, '{"schema":1,"version":"PRIVATE_USER","mode":"native-audio-only"}')
    Expect-Failure { Export $f } 'qualification manifest'
    Require (!(Test-Path -LiteralPath $f.Destination)) 'Export wrote data from an invalid package manifest.'
    Write-Output 'PASS arbitrary package metadata is refused'
} finally {
    if (Test-Path -LiteralPath $sandbox) {
        $resolved = (Get-Item -LiteralPath $sandbox -Force).FullName
        if ($resolved -cne $sandbox -or ![IO.Path]::GetFileName($resolved).StartsWith('ra-diagnostic-') -or
            ![string]::Equals([IO.Path]::GetDirectoryName($resolved), $temporaryRoot.TrimEnd('\'), [StringComparison]::OrdinalIgnoreCase)) {
            throw 'Refusing unexpected fixture cleanup path.'
        }
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
}
