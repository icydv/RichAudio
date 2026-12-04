# Offline staging from the exact Monolith NuGet archives. No package restore,
# previously extracted binary, RPH component or vendor game file is involved.
$shvdneMonolithSource = '70e7f85ebf0e530a60cc8fc42fb953687a63a075'
$shvdneMonolithPresenter = 'RichAudio.Shvdne.Monolith.bin'
$shvdneMonolithPackages = @(
    @{ id='skiasharp'; version='2.88.9'; sha256='8d9ff89d55d826daf3f5205feac61cfecd05c52ed178860ce24324ae1652fb6e'; binary='lib/net462/SkiaSharp.dll'; notices=$true }
    @{ id='skiasharp.nativeassets.win32'; version='2.88.9'; sha256='90fe573391a0c0719f3497dee13db23b934866d885ef50dda74a5dd6f1b957fe'; binary='runtimes/win-x64/native/libSkiaSharp.dll'; notices=$true }
    @{ id='skiasharp.harfbuzz'; version='2.88.9'; sha256='247f09af6e5e7ed3dfab4073b5a9afc5f0dc019b67c7f8cb463e431824b9fc6f'; binary='lib/net462/SkiaSharp.HarfBuzz.dll'; notices=$false }
    @{ id='harfbuzzsharp'; version='7.3.0.3'; sha256='d6f0c8706d5a57054004e7f3574f5e0006d92c526a89b8a9f4b688c7993e2713'; binary='lib/net462/HarfBuzzSharp.dll'; notices=$true }
    @{ id='harfbuzzsharp.nativeassets.win32'; version='7.3.0.3'; sha256='bff3de11f95e25cc7db6c110028e7eed0d173cd801aa248b3670769e7006a7e2'; binary='runtimes/win-x64/native/libHarfBuzzSharp.dll'; notices=$true }
    @{ id='system.memory'; version='4.5.5'; sha256='10f43da352a29fb2b3188e4edd4dcf5100194c8b526e4f61fe2e2b5623775a22'; binary='lib/net461/System.Memory.dll'; notices=$true }
    @{ id='system.buffers'; version='4.5.1'; sha256='c30b3dd2c7e2f4cee4b823d692fd42118309b42ab1f5007f923d329a5b0d6b12'; binary='lib/net461/System.Buffers.dll'; notices=$true }
    @{ id='system.numerics.vectors'; version='4.5.0'; sha256='a9d49320581fda1b4f4be6212c68c01a22cdf228026099c20a8eabefcf90f9cf'; binary='lib/net46/System.Numerics.Vectors.dll'; notices=$true }
    @{ id='system.runtime.compilerservices.unsafe'; version='4.5.3'; sha256='96764c52a44ee1161151e48ef07489f72047a851cb55b99e9f01d6908536d1a9'; binary='lib/net461/System.Runtime.CompilerServices.Unsafe.dll'; notices=$true }
)
$shvdneMonolithAssets = [ordered]@{
    'fonts/NimbusSans-Regular.otf'='7c25be4d78155523080ab85b10277150657ff7dabbcad7037bdd536c9b6d0d08'
    'fonts/NimbusSans-Bold.otf'='7f33328e6b4d4cd21b45fa625791928c9407dc702db6780e56b09ca9a3ecaa67'
    'fonts/UbuntuMono-R.ttf'='b35dd9d2131d5d83a9b87fe9ad22c6288fa3d17688d43302c14da29812417d63'
    'logo-light.png'='c485787d0f6031cc091af61cfdc9553e1792834639fcb0ac9061aa1f3ab8d387'
    'licenses/Nimbus-COPYING.txt'='57c8ff33c9c0cfc3ef00e650a1cc910d7ee479a8bc509f6c9209a7c2a11399d6'
    'licenses/Nimbus-LICENSE.txt'='772b1b47eead8722156abaed483154e1dd1137e7035290550cea6444192a2e3f'
    'licenses/SOURCES.md'='09d39c23f8c843c1877d3f0a8d3e7557bf47094fd938a117c6d27cc8f0198a63'
    'licenses/Ubuntu-UFL.txt'='2f0015108d68627bd788d313f529c21ff4da2c2c42a5e1f3883acc83480f9002'
}

function Get-ShvdneMonolithMembers($Package) {
    $binary = [IO.Path]::GetFileName($Package.binary)
    [pscustomobject]@{ name = $Package.binary; file = $binary }
    [pscustomobject]@{ name = 'LICENSE.txt'; file = "licenses/$($Package.id)-LICENSE.txt" }
    if ($Package.notices) {
        [pscustomobject]@{ name = 'THIRD-PARTY-NOTICES.txt'; file = "licenses/$($Package.id)-THIRD-PARTY-NOTICES.txt" }
    }
}

function Get-ShvdneMonolithFiles {
    $shvdneMonolithPresenter
    foreach ($package in $shvdneMonolithPackages) { (Get-ShvdneMonolithMembers $package).file }
    $shvdneMonolithAssets.Keys
}

function Assert-ShvdneMonolithPlainPath([string]$Path) {
    for ($current = [IO.Path]::GetFullPath($Path); $current; $current = [IO.Path]::GetDirectoryName($current)) {
        if ((Test-Path -LiteralPath $current) -and
            ((Get-Item -LiteralPath $current -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw 'Linked Monolith dependency or asset path rejected.'
        }
    }
}

function Copy-ShvdneMonolithAssets([string]$Repo, [string]$DependencyRoot, [string]$Destination) {
    Assert-ShvdneMonolithPlainPath $Destination
    if (Test-Path -LiteralPath $Destination) { throw 'Fresh Monolith output directory required.' }
    [IO.Directory]::CreateDirectory((Join-Path $Destination 'licenses')) | Out-Null
    $references = @(
        foreach ($package in $shvdneMonolithPackages) {
            $inputPath = Join-Path $DependencyRoot ($package.id + '.nupkg')
            Assert-ShvdneMonolithPlainPath $inputPath
            if (!(Test-Path -LiteralPath $inputPath -PathType Leaf)) {
                throw "Missing pinned $($package.id) $($package.version) NuGet archive. Provide the original Monolith package cache."
            }
            $input = [IO.File]::Open($inputPath, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
            try {
                $sha = [Security.Cryptography.SHA256]::Create()
                try { $pin = [Convert]::ToHexString($sha.ComputeHash($input)).ToLowerInvariant() }
                finally { $sha.Dispose() }
                if ($pin -cne $package.sha256) { throw "Pinned Monolith archive differs: $($package.id)" }
                $input.Position = 0
                $archive = [IO.Compression.ZipArchive]::new($input, [IO.Compression.ZipArchiveMode]::Read, $true)
                try {
                    foreach ($member in Get-ShvdneMonolithMembers $package) {
                        $entries = @($archive.Entries | Where-Object FullName -IEQ $member.name)
                        if ($entries.Count -ne 1) { throw "Missing or ambiguous Monolith package member: $($package.id) $($member.name)" }
                        $target = Join-Path $Destination $member.file
                        $original = $entries[0].Open()
                        try {
                            $copy = [IO.File]::Open($target, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
                            try { $original.CopyTo($copy) } finally { $copy.Dispose() }
                        } finally { $original.Dispose() }
                    }
                    $binary = [IO.Path]::GetFileName($package.binary)
                    if (!$binary.StartsWith('lib', [StringComparison]::Ordinal)) { '/r:' + (Join-Path $Destination $binary) }
                } finally { $archive.Dispose() }
            } finally { $input.Dispose() }
        }
    )
    $sources = @(
        foreach ($file in $shvdneMonolithAssets.Keys) {
            $source = Join-Path $Repo ('assets/monolith/' + $file)
            Assert-ShvdneMonolithPlainPath $source
            $target = Join-Path $Destination $file
            [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($target)) | Out-Null
            [IO.File]::Copy($source, $target, $false)
            $pin = $shvdneMonolithAssets[$file]
            if ((Get-FileHash -LiteralPath $target).Hash -cne $pin.ToUpperInvariant()) {
                throw "Original Monolith asset differs: $file"
            }
            $source
        }
    )
    [pscustomobject]@{ options = @('/define:MONOLITH_RENDERER') + $references; sources = $sources }
}
