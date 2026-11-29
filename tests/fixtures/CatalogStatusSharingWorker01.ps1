param(
    [Parameter(Mandatory)][string]$ModulePath,
    [Parameter(Mandatory)][string]$PrivateRoot,
    [Parameter(Mandatory)][string]$Path,
    [Parameter(Mandatory)][string]$ValuePath,
    [Parameter(Mandatory)][string]$ReceiptPath,
    [string]$PublishReadyPath
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Import-Module (New-Module -Name CatalogueStatusSharingWriter01 -ScriptBlock (
    [ScriptBlock]::Create([IO.File]::ReadAllText($ModulePath)))) -Force
$value = Get-Content -LiteralPath $ValuePath -Raw | ConvertFrom-Json
$script:pendingText = $null
$published = $false
$failure = $null
$script:publishClock = $null
try {
    $result = Write-CatalogAtomicJson -PrivateRoot $PrivateRoot -Path $Path -Value $value -BeforePublish {
        param($pending)
        $script:pendingText = [IO.File]::ReadAllText($pending)
        $script:publishClock = [Diagnostics.Stopwatch]::StartNew()
        if ($PublishReadyPath) { [IO.File]::WriteAllText($PublishReadyPath, 'pending generation prepared') }
    }
    $published = $result.Published
} catch {
    $inner = $_.Exception
    while ($inner.InnerException) { $inner = $inner.InnerException }
    $failure = [ordered]@{ type=$inner.GetType().FullName; message=$inner.Message;
        hresult=('0x{0:x8}' -f ($inner.HResult -band 0xffffffffL)); win32Code=($inner.HResult -band 65535) }
}
$receipt = [ordered]@{
    runtime=$PSVersionTable.PSVersion.ToString(); edition=$PSVersionTable.PSEdition
    published=$published; pendingText=$script:pendingText; failure=$failure
    publicationMilliseconds=$(if ($script:publishClock) { $script:publishClock.ElapsedMilliseconds } else { $null })
}
[IO.File]::WriteAllText($ReceiptPath, ($receipt | ConvertTo-Json -Depth 6), [Text.UTF8Encoding]::new($false))
