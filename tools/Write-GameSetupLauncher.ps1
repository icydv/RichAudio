#requires -Version 7
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$PayloadRoot,
    [Parameter(Mandatory)][string[]]$Files,
    [string]$Store,
    [ValidateSet('Automatic','Vanilla','Mods','Explicit')][string]$Profile = 'Automatic'
)
$ErrorActionPreference = 'Stop'
$payload = (Resolve-Path -LiteralPath $PayloadRoot).ProviderPath.TrimEnd('\')
$required = @('runtime/node.exe','tools/Prepare-GameSetup.mjs','setup/config.json')
$pins = foreach ($relative in ($Files | Sort-Object -Unique)) {
    if ($relative -notmatch '\A[A-Za-z0-9_.+@-]+(?:/[A-Za-z0-9_.+@-]+)*\z' -or
        $relative.Split('/') -contains '..' -or $relative.Split('/') -contains '.' -or $relative -ieq 'setup/launcher.json') {
        throw "Invalid setup dependency path $relative"
    }
    $file = [IO.Path]::GetFullPath((Join-Path $payload $relative))
    for ($at = $file; $at; $at = [IO.Path]::GetDirectoryName($at)) {
        if ((Get-Item -LiteralPath $at -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Linked setup dependency $relative" }
    }
    [ordered]@{file=$relative; sha256=(Get-FileHash -LiteralPath $file).Hash.ToLowerInvariant()}
}
foreach ($name in $required) { if ($pins.file -cnotcontains $name) { throw "Missing setup dependency $name" } }
if ($pins.Count -gt 4096) { throw 'The launcher supports up to 4096 pinned setup files.' }
$launcher = [ordered]@{schema=1; profile=$Profile; files=@($pins)}
if ($Store) {
    if (![IO.Path]::IsPathFullyQualified($Store)) { throw 'Setup store must be an absolute path.' }
    $launcher.store = [IO.Path]::GetFullPath($Store)
}
$target = Join-Path $payload 'setup/launcher.json'
$temporary = "$target.$([guid]::NewGuid().ToString('N')).tmp"
try {
    [IO.File]::WriteAllText($temporary,($launcher | ConvertTo-Json -Depth 4),[Text.UTF8Encoding]::new($false))
    [IO.File]::Move($temporary,$target,$true)
} finally {
    if ([IO.File]::Exists($temporary)) { [IO.File]::Delete($temporary) }
}
Write-Output $target
