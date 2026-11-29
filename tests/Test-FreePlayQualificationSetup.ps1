#requires -Version 5.1
$ErrorActionPreference = 'Stop'
$setup = Join-Path $PSScriptRoot '../tools/qualification/Setup.ps1'
$temporaryRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
$sandbox = Join-Path $temporaryRoot ('ra-setup-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
$prerequisites = @('GTA5_Enhanced.exe', 'dinput8.dll', 'xinput1_4.dll', 'ScriptHookV.dll',
    'ScriptHookVDotNet.asi', 'ScriptHookVDotNet2.dll', 'ScriptHookVDotNet3.dll',
    'ScriptHookVDotNet.ini', 'MinHook.x64.dll')
$entry = 'scripts/RichAudio.Shvdne.dll'
$component = 'scripts/RichAudio/src/Worker.mjs'
$extra = 'scripts/RichAudio/docs/Readme.txt'
$transaction = '.richaudio-qualification'
$count = 0

function Require([bool]$Condition, [string]$Reason) {
    if (!$Condition) { throw $Reason }
}

function Put([string]$Root, [string]$Relative, [string]$Value) {
    $path = Join-Path $Root $Relative
    [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($path)) | Out-Null
    [IO.File]::WriteAllText($path, $Value)
}

function Pin([string]$Root, [string]$Relative, [switch]$Payload) {
    $path = Join-Path $Root $Relative
    $row = [ordered]@{ file = $Relative; sha256 = (Get-FileHash -LiteralPath $path).Hash.ToLowerInvariant() }
    if ($Payload) { $row.bytes = (Get-Item -LiteralPath $path).Length }
    [pscustomobject]$row
}

function Write-Manifest($Fixture) {
    $Fixture.Manifest | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $Fixture.Package 'manifest.json') -Encoding UTF8
}

function New-Fixture([string]$Name) {
    $root = Join-Path $sandbox $Name
    $game = Join-Path $root 'game'
    $package = Join-Path $root 'package'
    [IO.Directory]::CreateDirectory($game) | Out-Null
    [IO.Directory]::CreateDirectory($package) | Out-Null
    [IO.File]::Copy($setup, (Join-Path $package 'Setup.ps1'))
    foreach ($file in $prerequisites) { Put $game $file "authored prerequisite $file" }
    [IO.File]::Copy($fixtureImage, (Join-Path $game 'GTA5_Enhanced.exe'), $true)
    Put $package $entry 'authored entry DLL fixture'
    Put $package $component 'authored worker fixture'
    Put $package $extra 'authored documentation fixture'
    $fixture = [pscustomobject]@{
        Game = $game
        Package = $package
        Manifest = [pscustomobject]@{
            schema = 1; version = 'fixture-1'; gameVersion = '1.0.1158.16'; mode = 'native-audio-only'
            prerequisites = @($prerequisites | ForEach-Object { Pin $game $_ })
            files = @($entry, $component, $extra | ForEach-Object { Pin $package $_ -Payload })
        }
    }
    Write-Manifest $fixture
    $fixture
}

function Run-Setup($Fixture, [string]$Action) {
    & (Join-Path $Fixture.Package 'Setup.ps1') -GameRoot $Fixture.Game -Action $Action | Out-Null
}

function Expect-Failure([scriptblock]$Operation, [string]$Expected) {
    try { & $Operation } catch {
        Require ($_.Exception.Message -match $Expected) "Expected $Expected, got $($_.Exception.Message)"
        return
    }
    throw "Expected failure matching $Expected"
}

function Test-Case([string]$Name, [scriptblock]$Scenario) {
    $fixture = New-Fixture $Name
    & $Scenario $fixture
    $script:count++
    Write-Output "PASS $Name"
}

try {
    Require (Test-Path -LiteralPath $setup -PathType Leaf) 'Qualification Setup.ps1 has not been implemented.'
    [IO.Directory]::CreateDirectory($sandbox) | Out-Null
    $fixtureImage = Join-Path $sandbox 'version.dll'
    $fixtureSource = Join-Path $sandbox 'version.cs'
    @'
using System.Reflection;
[assembly: AssemblyVersion("1.0.1158.16")]
[assembly: AssemblyFileVersion("1.0.1158.16")]
public static class FreePlaySetupVersionFixture { }
'@ | Set-Content -LiteralPath $fixtureSource -Encoding ASCII
    $compiler = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
    & $compiler /nologo /target:library "/out:$fixtureImage" $fixtureSource
    Require ($LASTEXITCODE -eq 0) 'Fixture version image failed to compile.'

    Test-Case 'preflight-is-read-only' {
        param($f)
        Put $f.Game 'RAGEPluginHook.exe' 'inert fixture executable'
        Run-Setup $f Preflight
        Require (!(Test-Path -LiteralPath (Join-Path $f.Game 'scripts'))) 'Preflight created scripts.'
    }
    if ($PSVersionTable.PSEdition -eq 'Desktop') {
        Test-Case 'windows-powershell-staging-path-limit-is-checked-before-mutation' {
            param($f)
            $member = 'scripts/RichAudio/monolith/licenses/system.runtime.compilerservices.unsafe-THIRD-PARTY-NOTICES.txt'
            Put $f.Package $member 'authored long package member'
            $f.Manifest.files += Pin $f.Package $member -Payload
            Write-Manifest $f
            # Use the observed transaction shape to put one path on each side
            # of the Win32 limit without relying on the temporary root length.
            $suffix = '\.richaudio-stage-0123456789ab\stage\' + $member.Substring('scripts/'.Length).Replace('/', '\')
            $fixtureParent = Split-Path $f.Game -Parent
            $sourceGame = $f.Game
            foreach ($pathLength in @(259, 260)) {
                $nameLength = $pathLength - $fixtureParent.Length - 1 - $suffix.Length
                Require ($nameLength -gt 0) 'Fixture root is too long to exercise the exact staging limit.'
                $f.Game = Join-Path $fixtureParent ('g' * $nameLength)
                [IO.Directory]::CreateDirectory($f.Game) | Out-Null
                foreach ($file in $prerequisites) { [IO.File]::Copy((Join-Path $sourceGame $file), (Join-Path $f.Game $file)) }
                if ($pathLength -eq 259) {
                    Run-Setup $f Preflight
                    Run-Setup $f Install
                    Run-Setup $f Uninstall
                    Require (!(Test-Path -LiteralPath (Join-Path $f.Game $member))) 'The last supported path did not uninstall.'
                } else {
                    foreach ($action in @('Preflight','Install')) {
                        Expect-Failure { Run-Setup $f $action } 'staging path.*Windows PowerShell 5\.1.*shorter.*PowerShell 7'
                        Require (!(Test-Path -LiteralPath (Join-Path $f.Game 'scripts'))) "$action wrote scripts before rejecting the long path."
                        Require (@(Get-ChildItem -LiteralPath $f.Game -Force).Count -eq $prerequisites.Count) "$action wrote files before rejecting the long path."
                    }
                }
            }
        }
    }
    Test-Case 'install-rerun-and-uninstall' {
        param($f)
        Put $f.Game 'scripts/Unrelated.dll' 'existing user file'
        Run-Setup $f Install
        $installed = Join-Path $f.Game $entry
        $entryHash = (Get-FileHash -LiteralPath $installed).Hash
        Run-Setup $f Install
        Require ((Get-FileHash -LiteralPath $installed).Hash -eq $entryHash) 'Rerun changed entry.'
        [IO.File]::Delete((Join-Path $f.Package $component))
        Run-Setup $f Uninstall
        Run-Setup $f Uninstall
        Require (!(Test-Path -LiteralPath $installed)) 'Owned entry remains.'
        Require (!(Test-Path -LiteralPath (Join-Path $f.Game 'scripts/RichAudio'))) 'Owned payload remains.'
        Require (([IO.File]::ReadAllText((Join-Path $f.Game 'scripts/Unrelated.dll'))) -eq 'existing user file') 'Unrelated file changed.'
    }
    Test-Case 'unowned-conflict' {
        param($f)
        Put $f.Game $component 'existing owner'
        Expect-Failure { Run-Setup $f Install } 'conflict|already exists'
        Require (([IO.File]::ReadAllText((Join-Path $f.Game $component))) -eq 'existing owner') 'Conflict changed.'
        Require (!(Test-Path -LiteralPath (Join-Path $f.Game $transaction))) 'Conflict created a transaction.'
    }
    Test-Case 'modified-and-unowned-files-preserved' {
        param($f)
        Run-Setup $f Install
        Put $f.Game $component 'user changed this file'
        Put $f.Game 'scripts/RichAudio/notes.txt' 'unowned note'
        $replacement = Join-Path $f.Game $extra
        [IO.File]::Move($replacement, (Join-Path $f.Game 'retained-original.txt'))
        [IO.File]::Copy((Join-Path $f.Package $extra), $replacement)
        Expect-Failure { Run-Setup $f Uninstall } 'preserv|modified|unowned'
        Require (!(Test-Path -LiteralPath (Join-Path $f.Game $entry))) 'Verified owned entry was not removed.'
        Require (([IO.File]::ReadAllText((Join-Path $f.Game $component))) -eq 'user changed this file') 'Uninstall changed modified file.'
        Require (Test-Path -LiteralPath $replacement -PathType Leaf) 'Uninstall deleted byte-identical replacement.'
        Require (Test-Path -LiteralPath (Join-Path $f.Game 'scripts/RichAudio/notes.txt') -PathType Leaf) 'Uninstall deleted unowned note.'
    }
    Test-Case 'resume-after-payload-promotion' {
        param($f)
        Run-Setup $f Install
        $staged = Join-Path $f.Game "$transaction/stage/RichAudio.Shvdne.dll"
        [IO.File]::Move((Join-Path $f.Game $entry), $staged)
        Run-Setup $f Install
        Require (Test-Path -LiteralPath (Join-Path $f.Game $entry) -PathType Leaf) 'Interrupted entry promotion did not recover.'
        Run-Setup $f Uninstall
    }
    Test-Case 'uninstall-before-either-promotion' {
        param($f)
        Run-Setup $f Install
        $stage = Join-Path $f.Game "$transaction/stage"
        [IO.File]::Move((Join-Path $f.Game $entry), (Join-Path $stage 'RichAudio.Shvdne.dll'))
        [IO.Directory]::Move((Join-Path $f.Game 'scripts/RichAudio'), (Join-Path $stage 'RichAudio'))
        Require (@(Get-ChildItem -LiteralPath (Join-Path $f.Game 'scripts') -Recurse -File -Filter '*.dll').Count -eq 0) 'A pre-activation DLL remained discoverable in scripts.'
        [IO.File]::Delete((Join-Path $f.Package 'manifest.json'))
        Run-Setup $f Uninstall
        Require (!(Test-Path -LiteralPath (Join-Path $f.Game $transaction))) 'Interrupted staging receipt remains.'
    }
    Test-Case 'rerun-rejects-unlisted-transaction-contents' {
        param($f)
        Run-Setup $f Install
        $unowned = "$transaction/stage/unowned.dll"
        Put $f.Game $unowned 'unowned file'
        Expect-Failure { Run-Setup $f Install } 'unowned|extra'
        Require (([IO.File]::ReadAllText((Join-Path $f.Game $unowned))) -eq 'unowned file') 'Rerun changed the unowned staged file.'
        Expect-Failure { Run-Setup $f Uninstall } 'preserv|unowned'
        Require (Test-Path -LiteralPath (Join-Path $f.Game $unowned) -PathType Leaf) 'Uninstall deleted the unowned staged file.'
    }
    Test-Case 'rerun-rejects-unowned-payload-files' {
        param($f)
        Run-Setup $f Install
        $unowned = 'scripts/RichAudio/unowned.mjs'
        Put $f.Game $unowned 'unowned file'
        Expect-Failure { Run-Setup $f Install } 'unowned|extra'
        Require (([IO.File]::ReadAllText((Join-Path $f.Game $unowned))) -eq 'unowned file') 'Rerun changed the unowned file.'
        Require (Test-Path -LiteralPath (Join-Path $f.Game $entry) -PathType Leaf) 'Rerun removed the owned entry.'
    }
    Test-Case 'prerequisite-content-drift' {
        param($f)
        Put $f.Game 'ScriptHookVDotNet.ini' 'fixture drift'
        Expect-Failure { Run-Setup $f Preflight } 'checksum|hash|SHA-256'
    }
    Test-Case 'prerequisite-report-keeps-missing-files-checksum-drift-and-version-visible' {
        param($f)
        [IO.File]::Delete((Join-Path $f.Game 'dinput8.dll'))
        Put $f.Game 'GTA5_Enhanced.exe' 'authored executable with no version metadata'
        Put $f.Game 'ScriptHookVDotNet.ini' 'authored loader checksum drift'
        $presentDrift = Pin $f.Game 'ScriptHookVDotNet.ini'
        foreach ($action in @('Preflight','Install')) {
            $failure = $null
            try { Run-Setup $f $action } catch { $failure = $_.Exception.Message }
            Require ($failure -match 'dinput8\.dll.*missing') "$action omitted the missing loader."
            Require ($failure -match 'ScriptHookVDotNet\.ini.*SHA-256' -and $failure.Contains($presentDrift.sha256)) "$action omitted the observed loader digest."
            $expected = ($f.Manifest.prerequisites | Where-Object file -IEQ 'ScriptHookVDotNet.ini').sha256
            Require ($failure.Contains($expected)) "$action omitted the required loader digest."
            Require ($failure -match 'GTA5_Enhanced\.exe file version.*1\.0\.1158\.16') "$action omitted the executable version check."
            Require (!(Test-Path -LiteralPath (Join-Path $f.Game 'scripts'))) "$action wrote scripts before rejecting invalid prerequisites."
            Require ((Pin $f.Game 'ScriptHookVDotNet.ini').sha256 -ceq $presentDrift.sha256) "$action changed the drifted loader file."
        }
    }
    Test-Case 'wrong-game-version' {
        param($f)
        Put $f.Game 'GTA5_Enhanced.exe' 'fixture without expected version'
        $f.Manifest.prerequisites[0] = Pin $f.Game 'GTA5_Enhanced.exe'
        Write-Manifest $f
        Expect-Failure { Run-Setup $f Preflight } 'version'
    }
    Test-Case 'payload-drift' {
        param($f)
        Put $f.Package $extra 'drift'
        Expect-Failure { Run-Setup $f Install } 'checksum|hash|size|length|SHA-256'
        Require (!(Test-Path -LiteralPath (Join-Path $f.Game 'scripts'))) 'Payload drift created scripts.'
    }
    Test-Case 'unsafe-manifest-paths' {
        param($f)
        foreach ($unsafe in @('scripts/RichAudio/../other.txt', 'scripts/RichAudio/readme.txt:stream', 'scripts/RichAudio/aux.txt')) {
            $f.Manifest.files[1].file = $unsafe
            Write-Manifest $f
            Expect-Failure { Run-Setup $f Install } 'unsafe|invalid|path'
            Require (!(Test-Path -LiteralPath (Join-Path $f.Game 'scripts'))) 'Unsafe path created scripts.'
        }
    }
    Test-Case 'duplicate-manifest-target' {
        param($f)
        $f.Manifest.files += [pscustomobject]@{file=$component.ToUpperInvariant();sha256=$f.Manifest.files[1].sha256;bytes=$f.Manifest.files[1].bytes}
        Write-Manifest $f
        Expect-Failure { Run-Setup $f Install } 'duplicate|path'
    }
    Test-Case 'listed-additional-loadable-file' {
        param($f)
        $unwanted = 'scripts/RichAudio/src/Extra.DLL'
        Put $f.Package $unwanted 'would be discovered by an SHVDNE DLL scan'
        $f.Manifest.files += Pin $f.Package $unwanted -Payload
        Write-Manifest $f
        Expect-Failure { Run-Setup $f Install } 'loadable|unsupported'
        Require (!(Test-Path -LiteralPath (Join-Path $f.Game 'scripts'))) 'Unsafe listed assembly created scripts.'
    }
    Test-Case 'only-native-audio-package-mode' {
        param($f)
        $f.Manifest.mode = 'replacement'
        Write-Manifest $f
        Expect-Failure { Run-Setup $f Install } 'mode'
    }
    Test-Case 'only-node-executable-allowed-in-payload' {
        param($f)
        $runtime = 'scripts/RichAudio/payload/runtime/node.exe'
        Put $f.Package $runtime 'authored Node path fixture'
        $f.Manifest.files += Pin $f.Package $runtime -Payload
        Write-Manifest $f
        Run-Setup $f Install
        Require (Test-Path -LiteralPath (Join-Path $f.Game $runtime) -PathType Leaf) 'Allowed runtime executable did not install.'
        Run-Setup $f Uninstall
    }
    Test-Case 'active-rph-conflict' {
        param($f)
        Put $f.Game 'Plugins/RichAudio.dll' 'legacy RPH entry fixture'
        Expect-Failure { Run-Setup $f Preflight } 'RPH|conflict|RichAudio'
        Require (!(Test-Path -LiteralPath (Join-Path $f.Game 'scripts'))) 'Legacy conflict created scripts.'
    }
    Test-Case 'destination-junction-rejected' {
        param($f)
        $outside = Join-Path $sandbox 'outside'
        [IO.Directory]::CreateDirectory($outside) | Out-Null
        $junction = Join-Path $f.Game 'scripts'
        New-Item -ItemType Junction -Path $junction -Target $outside | Out-Null
        try {
            Expect-Failure { Run-Setup $f Install } 'link|reparse'
            Require (@(Get-ChildItem -LiteralPath $outside -Force).Count -eq 0) 'Install followed the junction.'
        } finally { [IO.Directory]::Delete($junction) }
    }
    Test-Case 'package-hard-link-rejected' {
        param($f)
        $path = Join-Path $f.Package $component
        $linkTarget = Join-Path $sandbox 'hardlink-target.txt'
        [IO.File]::Move($path, $linkTarget)
        New-Item -ItemType HardLink -Path $path -Target $linkTarget | Out-Null
        Expect-Failure { Run-Setup $f Install } 'link|reparse'
        Require (!(Test-Path -LiteralPath (Join-Path $f.Game 'scripts'))) 'Linked payload created scripts.'
    }
    Test-Case 'relocatable-monolith-world-sidecar-is-transaction-owned' {
        param($f)
        $root = Split-Path $f.Package -Parent
        $workspace = Join-Path $f.Package 'world-workspace'
        $relocated = Join-Path $root 'tester workspace'
        $parser = Join-Path $root 'parser'
        $toolPath = Join-Path $root 'pwsh.exe'
        $versionSource = Join-Path $root 'PowerShellIdentity.cs'
        [IO.File]::WriteAllText($versionSource, '[assembly:System.Reflection.AssemblyFileVersion("7.0.0.0")] public static class AuthoredToolIdentity { }')
        & $compiler /nologo /target:library "/out:$toolPath" $versionSource
        Require ($LASTEXITCODE -eq 0) 'Authored PowerShell identity failed to compile.'
        $f.Manifest.mode = 'monolith-world-setup'
        $integration = 'scripts/RichAudio/integration.json'
        Put $f.Package $integration '{"schema":1,"enabled":false,"hostEnabled":false,"worldWarmupEnabled":false}'
        $f.Manifest.files += Pin $f.Package $integration -Payload
        $mono = @('RichAudio.Shvdne.Monolith.bin','SkiaSharp.dll','SkiaSharp.HarfBuzz.dll','HarfBuzzSharp.dll','libSkiaSharp.dll','libHarfBuzzSharp.dll',
            'System.Memory.dll','System.Buffers.dll','System.Numerics.Vectors.dll','System.Runtime.CompilerServices.Unsafe.dll',
            'logo-light.png','fonts/NimbusSans-Regular.otf','fonts/NimbusSans-Bold.otf','fonts/UbuntuMono-R.ttf')
        foreach ($name in $mono) {
            $relative = "scripts/RichAudio/monolith/$name"
            Put $f.Package $relative "inert $name"
            $f.Manifest.files += Pin $f.Package $relative -Payload
        }
        $packageDescriptor = 'scripts/RichAudio/package.json'
        $dormantPresenterHash = (Pin $f.Package 'scripts/RichAudio/monolith/RichAudio.Shvdne.Monolith.bin').sha256
        Put $f.Package $packageDescriptor (@{
            schema=1;manifestSha256=$null;privateRetainedAssets=$false;exactBuildQualified=$false
            monolithPresenterSha256=$dormantPresenterHash
        } | ConvertTo-Json)
        $f.Manifest.files += Pin $f.Package $packageDescriptor -Payload
        $files = @('tools/Prepare-InstalledAudioWorld.ps1','tools/Build-InstalledAcousticCatalog.ps1',
            'tools/Resolve-InstalledGameCache.ps1','tools/Prepare-InstalledCollisionWorld.ps1',
            'tools/Export-InstalledCollision.ps1','src/acoustics/startup/InstalledCatalog.psm1',
            'src/acoustics/startup/CatalogLifecycle.psm1','src/acoustics/startup/CodeWalkerInitialization01.psm1',
            'src/acoustics/integration/PreparationCoordinator.psm1','src/acoustics/world/CodeWalkerCollisionAdapter.cs',
            'src/acoustics/world/world-warmup.mjs','runtime/node.exe')
        $sourcePins = @(foreach ($name in $files + @('runtime/NODE-LICENSE.txt')) {
            Put $workspace $name "authored source $name"
            Put $relocated $name "authored source $name"
            Pin $workspace $name
        })
        $parserPins = @(foreach ($name in @('CodeWalker.Core.dll','SharpDX.dll','SharpDX.Mathematics.dll')) {
            Put $parser $name "authored unexecuted $name"
            Pin $parser $name -Payload
        })
        $recipe = [ordered]@{
            schema=1;kind='RichAudioShvdneWorldWorkspace01';featureProfile='STREET-01';latencyProfile='street-01'
            continuityPolicy='camera-source-01';eligible=@(@{model=4180675781L;context='player'})
            gameSha256=(Pin $f.Game 'GTA5_Enhanced.exe').sha256;acousticWorld=@{cacheRoot='.local/plugin-world-warmup'}
            worldPreparation=@{
                schema=1;cacheRoot='.local/plugin-world-warmup';sourceFiles=$files;dependencies=$parserPins
                maximumSeconds=20;maximumStageSeconds=5;maximumMemoryMiB=256;maximumGeometryResources=8
                maximumBatches=1;maximumTotalSeconds=20
            }
            powerShellSha256=(Pin $root 'pwsh.exe').sha256;bindings=$sourcePins
        }
        $recipeName = 'world-preparation.json'
        $helperName = 'WorldPreparation01.psm1'
        Put $f.Package $recipeName ($recipe | ConvertTo-Json -Depth 9)
        [IO.File]::Copy((Join-Path $PSScriptRoot "../tools/playable/$helperName"), (Join-Path $f.Package $helperName))
        $f.Manifest | Add-Member -NotePropertyName worldRecipe -NotePropertyValue (Pin $f.Package $recipeName -Payload)
        $f.Manifest | Add-Member -NotePropertyName worldHelper -NotePropertyValue (Pin $f.Package $helperName -Payload)
        Write-Manifest $f
        $options = @{GameRoot=$f.Game;WorldCodeWalkerRoot=$parser;WorldPowerShellPath=$toolPath}
        $script = Join-Path $f.Package 'Setup.ps1'
        & $script @options -Action Preflight | Out-Null
        Require (!(Test-Path -LiteralPath (Join-Path $f.Game 'scripts'))) 'Preflight wrote game files.'
        Require (!(Test-Path -LiteralPath (Join-Path $workspace '.local'))) 'Preflight created a cache.'
        & $script @options -Action Install -WorldWorkspace $relocated | Out-Null
        $relativeSidecar = 'scripts/RichAudio/world-warmup.json'
        $sidecar = Join-Path $f.Game $relativeSidecar
        $bound = Get-Content -LiteralPath $sidecar -Raw | ConvertFrom-Json
        Require ($bound.WorkspaceRoot -ieq $relocated -and $bound.GameRoot -ieq $f.Game) 'Setup did not rebind the pointer to the chosen workspace and game.'
        $receiptPath = Join-Path $f.Game "$transaction/receipt.json"
        $receipt = Get-Content -LiteralPath $receiptPath -Raw | ConvertFrom-Json
        $owned = @($receipt.files | Where-Object file -CEQ $relativeSidecar)
        Require ($owned.Count -eq 1 -and $owned[0].sha256 -ceq (Pin $f.Game $relativeSidecar).sha256) 'The generated pointer is missing from the ownership receipt.'
        & $script @options -Action Install -WorldWorkspace $relocated | Out-Null
        Expect-Failure { & $script @options -Action Install } 'different world workspace'
        Put $relocated '.local/plugin-world-warmup/user-file.txt' 'preserved tester data'
        [IO.File]::Delete((Join-Path $f.Package $recipeName))
        Run-Setup $f Uninstall
        Require (!(Test-Path -LiteralPath $sidecar)) 'Uninstall did not remove its generated sidecar.'
        Require ([IO.File]::ReadAllText((Join-Path $relocated '.local/plugin-world-warmup/user-file.txt')) -ceq 'preserved tester data') 'Uninstall changed the external workspace.'

        $f.Manifest.mode = 'monolith-map-gate'
        Put $f.Package $recipeName ($recipe | ConvertTo-Json -Depth 9)
        $f.Manifest.worldRecipe = Pin $f.Package $recipeName -Payload
        $gateHelperName = 'MonolithMapGate01.psm1'
        [IO.File]::Copy((Join-Path $PSScriptRoot "../tools/qualification/$gateHelperName"), (Join-Path $f.Package $gateHelperName))
        $f.Manifest | Add-Member -NotePropertyName mapGate -NotePropertyValue @{
            passiveSoundMap=$false;helper=(Pin $f.Package $gateHelperName -Payload)
        }
        Import-Module (Join-Path $f.Package $gateHelperName) -Force
        foreach ($old in @($component,$extra)) {
            $file = Join-Path $f.Package $old
            [IO.File]::Delete($file)
            [IO.Directory]::Delete([IO.Path]::GetDirectoryName($file))
        }
        $gateConfig = [ordered]@{
            schema=1;enabled=$true;allowMemoryTelemetry=$false;useEnhancedNativeTelemetry=$false;hostEnabled=$false
            menuEnabled=$true;soundMapEnabled=$false;worldWarmupEnabled=$false;sampleHz=20;maximumVehicles=16
        }
        $paths = @(Get-MonolithMapGatePayload01 $false)
        foreach ($file in $paths) { Put $f.Package $file 'authored gate member' }
        Put $f.Package $integration ($gateConfig | ConvertTo-Json)
        $monolith = Join-Path $f.Package 'scripts/RichAudio/monolith/RichAudio.Shvdne.Monolith.bin'
        $presenterHash = (Get-FileHash -LiteralPath $monolith).Hash.ToLowerInvariant()
        Put $f.Package 'scripts/RichAudio/package.json' (
            @{schema=1;manifestSha256=$null;privateRetainedAssets=$false;exactBuildQualified=$false;monolithPresenterSha256=$presenterHash} | ConvertTo-Json)
        $f.Manifest.files = @($paths | ForEach-Object { Pin $f.Package $_ -Payload })
        Write-Manifest $f
        Expect-Failure { & $script @options -Action Install } 'explicit -MonolithMapGate'
        $gateConfig.allowMemoryTelemetry = $true
        Put $f.Package $integration ($gateConfig | ConvertTo-Json)
        $f.Manifest.files = @($paths | ForEach-Object { Pin $f.Package $_ -Payload })
        Write-Manifest $f
        Expect-Failure { & $script @options -Action Install -MonolithMapGate } 'Unreviewed.*allowMemoryTelemetry'
        $gateConfig.allowMemoryTelemetry = $false
        $gateConfig.worldWarmupEnabled = $true
        Put $f.Package $integration ($gateConfig | ConvertTo-Json)
        $f.Manifest.files = @($paths | ForEach-Object { Pin $f.Package $_ -Payload })
        Write-Manifest $f
        Expect-Failure { & $script @options -Action Install -MonolithMapGate } 'Unreviewed.*worldWarmupEnabled'
        $gateConfig.worldWarmupEnabled = $false
        Put $f.Package $integration ($gateConfig | ConvertTo-Json)
        $unreviewed = 'scripts/RichAudio/payload/unreviewed.mjs'
        Put $f.Package $unreviewed 'authored unknown module'
        $f.Manifest.files = @($paths+@($unreviewed) | ForEach-Object { Pin $f.Package $_ -Payload })
        Write-Manifest $f
        Expect-Failure { & $script @options -Action Install -MonolithMapGate } 'Unreviewed or missing member'
        [IO.File]::Delete((Join-Path $f.Package $unreviewed))
        $f.Manifest.files = @($paths | ForEach-Object { Pin $f.Package $_ -Payload })
        Write-Manifest $f
        Require (!(Test-Path -LiteralPath (Join-Path $f.Game $entry))) 'A refused gate promoted the entry.'
        & $script @options -Action Install -MonolithMapGate | Out-Null
        $installedConfig = Get-Content -LiteralPath (Join-Path $f.Game $integration) -Raw | ConvertFrom-Json
        Require ($installedConfig.enabled -and !$installedConfig.hostEnabled -and !$installedConfig.worldWarmupEnabled) 'Installed gate changed its audio or map authority.'
        Require (!(Test-Path -LiteralPath (Join-Path $f.Game 'scripts/RichAudio/payload/runtime'))) 'Menu-only gate installed an executable runtime.'
        Run-Setup $f Uninstall
        Require (!(Test-Path -LiteralPath $sidecar)) 'Gate uninstall did not remove its generated sidecar.'
        Require (!(Test-Path -LiteralPath (Join-Path $workspace '.local'))) 'Gate setup opened the world worker or created output.'
    }
    Write-Output "PASS $count setup scenarios. Authored files only."
} finally {
    if (Test-Path -LiteralPath $sandbox) {
        $resolved = (Get-Item -LiteralPath $sandbox -Force).FullName
        $expected = [IO.Path]::GetFullPath($sandbox)
        if ($resolved -cne $expected -or ![IO.Path]::GetFileName($resolved).StartsWith('ra-setup-') -or
            ![string]::Equals([IO.Path]::GetDirectoryName($resolved), $temporaryRoot.TrimEnd('\'), [StringComparison]::OrdinalIgnoreCase)) {
            throw 'Refusing unexpected fixture cleanup path.'
        }
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
}
