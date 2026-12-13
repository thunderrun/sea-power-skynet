#requires -Version 7.4
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$GameDirectory,
    [Parameter(Mandatory)][string]$LabDirectory,
    [string]$LoaderZip,
    [string]$PayloadDirectory
)
$ErrorActionPreference = 'Stop'
if (-not $IsWindows -or -not [Environment]::Is64BitOperatingSystem) { throw 'The runner requires Windows x64.' }
$game = (Get-Item -LiteralPath $GameDirectory).FullName.TrimEnd('\')
$lab = [IO.Path]::GetFullPath($LabDirectory, $PWD.ProviderPath).TrimEnd('\')
if (-not [IO.Path]::IsPathFullyQualified($lab)) { throw 'Choose a dedicated lab directory.' }
$stage = Join-Path $lab 'game'
$project = Join-Path $PSScriptRoot 'controller/SeaPower.Headless.csproj'
$product = 'SeaPwrLab'
$archiveName = 'BepInEx_win_x64_5.4.23.6.zip'
$archiveHash = '6C57A714A892EFB4E9E1FEF63D608A3391F30EC984031C465404E4EE381A0755'
$bridgeRelative = 'Sea Power_Data/StreamingAssets/dsh-spmcp'
$controllerRelative = 'BepInEx/plugins/SeaPower.Headless.dll'
$scriptsRelative = 'Sea Power_Data/Managed/Seapower-Scripts.dll'

if (($game + '\').StartsWith($lab + '\', [StringComparison]::OrdinalIgnoreCase) -or
    ($lab + '\').StartsWith($game + '\', [StringComparison]::OrdinalIgnoreCase)) {
    throw 'Choose a lab directory outside the game installation. The two directories must be disjoint.'
}
foreach ($path in @($game, $lab)) {
    for ($directory = [IO.DirectoryInfo]::new($path); $directory; $directory = $directory.Parent) {
        if ($directory.Exists -and ($directory.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw "Choose physical game and lab directories. Found a linked directory at $directory"
        }
    }
}
$identity = @(Get-Content -LiteralPath (Join-Path $game 'Sea Power_Data/app.info'))
if ($identity.Count -ne 2 -or $identity[0] -cne 'Triassic Games' -or $identity[1] -cne 'Sea Power' -or
    -not (Test-Path -LiteralPath (Join-Path $game 'Sea Power.exe') -PathType Leaf)) {
    throw 'Select the original Sea Power installation with its stock product identity.'
}
Get-Command robocopy -ErrorAction Stop | Out-Null
if ($PayloadDirectory) {
    # Validate the package before downloading anything or copying a game tree.
    $controllerSource = Join-Path $PayloadDirectory 'SeaPower.Headless.dll'
    $bridgeSource = Join-Path $PayloadDirectory 'SeaPowerAgentBridge.dll'
    $stampSource = Join-Path $PayloadDirectory 'SeaPowerAgentBridge.build'
    $controllerHash = (Get-FileHash -LiteralPath $controllerSource).Hash
    $bridgeHash = (Get-FileHash -LiteralPath $bridgeSource).Hash
    $stamp = (Get-Content -LiteralPath $stampSource -Raw).Trim()
    if ($stamp -notmatch '^\d{8}T\d{6}Z (\d+) ([a-f0-9]{64})$' -or
        [long]$Matches[1] -ne (Get-Item -LiteralPath $bridgeSource).Length -or $Matches[2] -ne $bridgeHash) {
        throw 'SeaPowerAgentBridge.dll does not match its build stamp. Reinstall the release package.'
    }
    $stampHash = (Get-FileHash -LiteralPath $stampSource).Hash
    $checksums = @(Get-Content -LiteralPath (Join-Path $PayloadDirectory 'SHA256SUMS'))
    if ($checksums.Count -ne 3 -or $checksums -notcontains "$controllerHash  SeaPower.Headless.dll" -or
        $checksums -notcontains "$bridgeHash  SeaPowerAgentBridge.dll" -or
        $checksums -notcontains "$stampHash  SeaPowerAgentBridge.build") {
        throw 'Payload SHA-256 mismatch. Reinstall the release package.'
    }
    $scriptsHash = (Get-FileHash -LiteralPath (Join-Path $game $scriptsRelative)).Hash
} else {
    Get-Command dotnet -ErrorAction Stop | Out-Null
}

function Test-ExistingLab {
    $markerPath = Join-Path $stage 'headless-lab.json'
    if (-not $PayloadDirectory -or -not [IO.File]::Exists($markerPath)) { return $false }
    $marker = Get-Content -LiteralPath $markerPath -Raw | ConvertFrom-Json
    if ($marker.format -cne 'seapower-headless-v1' -or $marker.product -cne $product -or
        $marker.controller_sha256 -ne $controllerHash -or $marker.bridge_sha256 -ne $bridgeHash -or
        $marker.loader_zip_sha256 -ne $archiveHash -or $marker.scripts_sha256 -ne $scriptsHash) { return $false }
    foreach ($file in 'Sea Power.exe','BepInEx/core/BepInEx.dll','winhttp.dll','Sea Power_Data/app.info','steam_appid.txt') {
        if (-not [IO.File]::Exists((Join-Path $stage $file))) { return $false }
    }
    $identity = @(Get-Content -LiteralPath (Join-Path $stage 'Sea Power_Data/app.info'))
    if ($identity.Count -ne 2 -or $identity[0] -cne 'Triassic Games' -or $identity[1] -cne $product -or
        [IO.File]::ReadAllText((Join-Path $stage 'steam_appid.txt')).Trim() -cne '1286220') { return $false }
    $expected = @{
        $scriptsRelative = $scriptsHash
        $controllerRelative = $controllerHash
        "$bridgeRelative/SeaPowerAgentBridge.dll" = $bridgeHash
        "$bridgeRelative/SeaPowerAgentBridge.build" = $stampHash
    }
    foreach ($file in $expected.Keys) {
        $path = Join-Path $stage $file
        if (-not [IO.File]::Exists($path) -or (Get-FileHash -LiteralPath $path).Hash -ne $expected[$file]) { return $false }
    }
    return $true
}

[IO.Directory]::CreateDirectory($lab) | Out-Null
$lock = [IO.File]::Open((Join-Path $lab 'initialize.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
$temporary = Join-Path $lab ('game-staging-' + [guid]::NewGuid().ToString('N'))
$complete = $false
try {
    if (Test-Path -LiteralPath $stage) {
        # Repeat clicks are harmless. Never overlay a fresh package onto an existing lab.
        if (Test-ExistingLab) {
            Write-Output "Lab already initialized at $stage. No files changed."
            return
        }
        throw "A game directory already exists at $stage. Use the existing lab or choose a fresh -LabDirectory."
    }
    $archive = if ($LoaderZip) { (Get-Item -LiteralPath $LoaderZip).FullName } else { Join-Path $lab $archiveName }
    if (-not $LoaderZip -and -not (Test-Path -LiteralPath $archive)) {
        $download = Join-Path $lab ('loader-' + [guid]::NewGuid().ToString('N') + '.tmp')
        try {
            Write-Host "Downloading $archiveName from the BepInEx GitHub release..."
            Invoke-WebRequest -Uri "https://github.com/BepInEx/BepInEx/releases/download/v5.4.23.6/$archiveName" -OutFile $download -TimeoutSec 120
            if ((Get-FileHash -LiteralPath $download).Hash -ne $archiveHash) { throw 'BepInEx download SHA-256 mismatch.' }
            [IO.File]::Move($download, $archive)
        } finally {
            if (Test-Path -LiteralPath $download) { Remove-Item -LiteralPath $download -Force }
        }
    }
    if (-not [IO.File]::Exists($archive) -or (Get-FileHash -LiteralPath $archive).Hash -ne $archiveHash) {
        throw "Expected the official $archiveName. The archive SHA-256 did not match."
    }
    [IO.Directory]::CreateDirectory($temporary) | Out-Null
    $copyLog = Join-Path $lab 'initialize-copy.log'
    $excludeDirs = @('BepInEx', 'MelonLoader', 'Mods', 'Plugins', 'UserData') | ForEach-Object { Join-Path $game $_ }
    if ($PayloadDirectory) { $excludeDirs += Join-Path $game $bridgeRelative }
    $excludeFiles = @('winhttp.dll', 'version.dll', '.doorstop_version', 'doorstop_config.ini') | ForEach-Object { Join-Path $game $_ }
    Write-Host "Copying Sea Power into the private lab. This can take several minutes. Log: $copyLog"
    & robocopy $game $temporary /E /XJ /R:1 /W:1 /NP /NFL /NDL "/LOG:$copyLog" /XD @excludeDirs /XF @excludeFiles
    if ($LASTEXITCODE -ge 8) { throw "Game copy failed (robocopy $LASTEXITCODE). See $copyLog" }

    # Unity stores its product name as a length-prefixed string. Use an equal-length
    # name in the private copy to give it separate preferences and persistent data.
    $data = Join-Path $temporary 'Sea Power_Data'
    $managers = Join-Path $data 'globalgamemanagers'
    $bytes = [IO.File]::ReadAllBytes($managers)
    $latin = [Text.Encoding]::Latin1.GetString($bytes)
    $offset = $latin.IndexOf('Sea Power', [StringComparison]::Ordinal)
    if ($offset -lt 4 -or $offset -ne $latin.LastIndexOf('Sea Power', [StringComparison]::Ordinal) -or
        [BitConverter]::ToInt32($bytes, $offset - 4) -ne 9) {
        throw 'The installed build has an unrecognized Unity product record. No lab was installed.'
    }
    [Text.Encoding]::ASCII.GetBytes($product).CopyTo($bytes, $offset)
    [IO.File]::WriteAllBytes($managers, $bytes)
    [IO.File]::WriteAllLines((Join-Path $data 'app.info'), @('Triassic Games', $product))

    # A direct launch outside the Steam library needs the app ID in its working
    # directory; otherwise Steam may relaunch the registered installation.
    [IO.File]::WriteAllText((Join-Path $temporary 'steam_appid.txt'), '1286220', [Text.Encoding]::ASCII)
    Expand-Archive -LiteralPath $archive -DestinationPath $temporary -Force
    if ($PayloadDirectory) {
        $bridgeDir = [IO.Directory]::CreateDirectory((Join-Path $temporary $bridgeRelative)).FullName
        Copy-Item -LiteralPath $bridgeSource, $stampSource -Destination $bridgeDir
        if ((Get-FileHash -LiteralPath (Join-Path $bridgeDir 'SeaPowerAgentBridge.dll')).Hash -ne $bridgeHash -or
            (Get-FileHash -LiteralPath (Join-Path $bridgeDir 'SeaPowerAgentBridge.build')).Hash -ne $stampHash -or
            (Get-FileHash -LiteralPath (Join-Path $temporary $scriptsRelative)).Hash -ne $scriptsHash) {
            throw 'The bridge or game changed during staging. Retry with the game closed.'
        }
    } else {
        $build = Join-Path $lab 'build'
        & dotnet build $project --disable-build-servers --configuration Release --output $build "-p:SeaPowerRoot=$temporary" | Out-Host
        if ($LASTEXITCODE -ne 0) { throw 'The headless controller build failed.' }
        $controllerSource = Join-Path $build 'SeaPower.Headless.dll'
    }
    $controller = Join-Path $temporary $controllerRelative
    [IO.Directory]::CreateDirectory((Split-Path -Parent $controller)) | Out-Null
    Copy-Item -LiteralPath $controllerSource -Destination $controller
    $receipt = [ordered]@{
        format = 'seapower-headless-v1'
        product = $product
        controller_sha256 = (Get-FileHash -LiteralPath $controller).Hash
        loader_zip_sha256 = $archiveHash
        source_exe_version = (Get-Item -LiteralPath (Join-Path $game 'Sea Power.exe')).VersionInfo.FileVersion
    }
    if ($PayloadDirectory) {
        if ($receipt.controller_sha256 -ne $controllerHash) { throw 'Controller changed during staging.' }
        $receipt.bridge_sha256 = $bridgeHash
        $receipt.scripts_sha256 = $scriptsHash
    }
    $receipt | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $temporary 'headless-lab.json')
    # The compiler and virus scanners may briefly hold handles in the staged tree.
    # Retain a complete, verified staging copy if publishing the directory fails.
    $complete = $true
    for ($attempt = 1; $attempt -le 20; $attempt++) {
        try { [IO.Directory]::Move($temporary, $stage); break }
        catch {
            if ($attempt -eq 20 -or (Test-Path -LiteralPath $stage)) {
                throw "Could not rename the completed lab at $temporary to $stage. Release open handles and retry the rename. $_"
            }
            Start-Sleep -Milliseconds 500
        }
    }
    Write-Output "Initialized $stage"
} finally {
    $lock.Dispose()
    # Remove only this invocation's randomly named temporary copy after failure.
    if (-not $complete -and [IO.Directory]::Exists($temporary)) {
        $leftover = Get-Item -LiteralPath $temporary
        if ($leftover.Parent.FullName -ne $lab -or $leftover.Name -notmatch '^game-staging-[a-f0-9]{32}$' -or
            ($leftover.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw "Unexpected staging path: $temporary" }
        Remove-Item -LiteralPath $leftover.FullName -Recurse -Force
    }
}
