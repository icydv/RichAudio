# This private profile declares the complete payload that can enter the
# installation transaction with the Monolith and F10 setup gate enabled.
$passiveSourceFiles=@(
    'tools/soundmap/server.mjs','tools/soundmap/passive.mjs','tools/soundmap/operator-map01.mjs',
    'tools/soundmap/recorder.mjs','tools/soundmap/ui/app.mjs','tools/soundmap/ui/atlas-format01.mjs',
    'tools/soundmap/ui/atlas-renderer01.mjs','tools/soundmap/ui/index.html','tools/soundmap/ui/mixed-routes.mjs',
    'tools/soundmap/ui/model.mjs','tools/soundmap/ui/passive-vehicles.mjs','tools/soundmap/ui/style.css',
    'tools/soundmap/ui/wire-limits.mjs','src/acoustics/streaming/soundmap-wire.mjs'
)
$passiveRuntime=[ordered]@{
    'runtime/node.exe'='3602f2bb1a10f2cbab4c36886218a33c1ab3db87290e73b033c46c77147d0237'
    'runtime/NODE-LICENSE.txt'='148eacf7863ef4329224a29398623077200a27194aa075569faf4a0a85566ca5'
}

function Get-MonolithMapGatePassiveSources01 { $passiveSourceFiles }
function Get-MonolithMapGateRuntimePins01 {
    foreach($file in $passiveRuntime.Keys){[pscustomobject]@{file=$file;sha256=$passiveRuntime[$file]}}
}
function Get-MonolithMapGatePayload01([bool]$PassiveSoundMap) {
    'scripts/RichAudio.Shvdne.dll'
    'scripts/RichAudio/integration.json'
    'scripts/RichAudio/package.json'
    'scripts/RichAudio/payload/README.txt'
    $drawing=@('RichAudio.Shvdne.Monolith.bin','SkiaSharp.dll','SkiaSharp.HarfBuzz.dll','HarfBuzzSharp.dll','libSkiaSharp.dll','libHarfBuzzSharp.dll',
        'System.Memory.dll','System.Buffers.dll','System.Numerics.Vectors.dll','System.Runtime.CompilerServices.Unsafe.dll',
        'fonts/NimbusSans-Regular.otf','fonts/NimbusSans-Bold.otf','fonts/UbuntuMono-R.ttf','logo-light.png',
        'licenses/Nimbus-COPYING.txt','licenses/Nimbus-LICENSE.txt','licenses/SOURCES.md','licenses/Ubuntu-UFL.txt')
    foreach($package in @('skiasharp','skiasharp.nativeassets.win32','skiasharp.harfbuzz','harfbuzzsharp',
        'harfbuzzsharp.nativeassets.win32','system.memory','system.buffers','system.numerics.vectors','system.runtime.compilerservices.unsafe')){
        $drawing+=@("licenses/$package-LICENSE.txt")
        if($package -cne 'skiasharp.harfbuzz'){$drawing+=@("licenses/$package-THIRD-PARTY-NOTICES.txt")}
    }
    foreach($file in $drawing){'scripts/RichAudio/monolith/'+$file}
    if($PassiveSoundMap){
        foreach($file in @($passiveSourceFiles)+@($passiveRuntime.Keys)){'scripts/RichAudio/payload/'+$file}
    }
}

function Assert-MonolithMapGateProfile01($Config,$Files,[bool]$PassiveSoundMap) {
    $flags=[ordered]@{
        enabled=$true;allowMemoryTelemetry=$false;useEnhancedNativeTelemetry=$false;hostEnabled=$false
        menuEnabled=$true;soundMapEnabled=$PassiveSoundMap;worldWarmupEnabled=$false
    }
    $fields=@($flags.Keys)+@('schema','sampleHz','maximumVehicles')
    if($null -eq $Config -or (Compare-Object $fields @($Config.PSObject.Properties.Name) -CaseSensitive) -or
        $Config.schema -ne 1 -or $Config.sampleHz -ne 20 -or $Config.maximumVehicles -ne 16){
        throw 'Unreviewed Monolith map gate configuration fields or limits.'
    }
    foreach($field in @('schema','sampleHz','maximumVehicles')){
        if($Config.$field -isnot [int] -and $Config.$field -isnot [long]){throw "Invalid Monolith map gate numeric field: $field."}
    }
    foreach($flag in $flags.Keys){
        if($Config.$flag -isnot [bool] -or $Config.$flag -ne $flags[$flag]){
            throw "Unreviewed Monolith map gate integration flag: $flag."
        }
    }
    $expected=@(Get-MonolithMapGatePayload01 $PassiveSoundMap)
    if(@($Files).Count -ne $expected.Count -or (Compare-Object $expected @($Files.file) -CaseSensitive)){
        throw 'Unreviewed or missing member in the exact Monolith map gate payload.'
    }
    if($PassiveSoundMap){
        foreach($pin in Get-MonolithMapGateRuntimePins01){
            $bound=@($Files|Where-Object file -CEQ ('scripts/RichAudio/payload/'+$pin.file))
            if($bound.Count -ne 1 -or $bound[0].sha256 -cne $pin.sha256){throw 'The passive SoundMap runtime or licence digest differs.'}
        }
    }
}

Export-ModuleMember -Function Get-MonolithMapGatePassiveSources01,Get-MonolithMapGateRuntimePins01,Get-MonolithMapGatePayload01,Assert-MonolithMapGateProfile01
