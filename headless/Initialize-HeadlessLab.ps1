#requires -Version 7.4
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$GameDirectory,
    [Parameter(Mandatory)][string]$LabDirectory,
    [Parameter(Mandatory)][string]$LoaderZip
)
$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw 'The runner requires Windows x64.' }
$game = (Get-Item -LiteralPath $GameDirectory).FullName.TrimEnd('\')
$lab = [IO.Path]::GetFullPath($LabDirectory, $PWD.ProviderPath).TrimEnd('\')
$archive = (Get-Item -LiteralPath $LoaderZip).FullName
$stage = Join-Path $lab 'game'
$project = Join-Path $PSScriptRoot 'controller/SeaPower.Headless.csproj'
$product = 'SeaPwrLab'
$archiveHash = '6C57A714A892EFB4E9E1FEF63D608A3391F30EC984031C465404E4EE381A0755'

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
if ((Get-FileHash -LiteralPath $archive).Hash -ne $archiveHash) {
    throw 'Expected the official BepInEx_win_x64_5.4.23.6.zip. The archive SHA-256 did not match.'
}
$identity = @(Get-Content -LiteralPath (Join-Path $game 'Sea Power_Data/app.info'))
if ($identity.Count -ne 2 -or $identity[0] -cne 'Triassic Games' -or $identity[1] -cne 'Sea Power' -or
    -not (Test-Path -LiteralPath (Join-Path $game 'Sea Power.exe') -PathType Leaf)) {
    throw 'Select the original Sea Power installation with its stock product identity.'
}
Get-Command dotnet, robocopy -ErrorAction Stop | Out-Null
[IO.Directory]::CreateDirectory($lab) | Out-Null
$lock = [IO.File]::Open((Join-Path $lab 'initialize.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
$temporary = Join-Path $lab ('game-staging-' + [guid]::NewGuid().ToString('N'))
$complete = $false
try {
    if (Test-Path -LiteralPath $stage) { throw "A game directory already exists at $stage. Use the existing lab or choose a fresh directory." }
    [IO.Directory]::CreateDirectory($temporary) | Out-Null
    $copyLog = Join-Path $lab 'initialize-copy.log'
    $excludeDirs = @('BepInEx', 'MelonLoader', 'Mods', 'Plugins', 'UserData') | ForEach-Object { Join-Path $game $_ }
    $excludeFiles = @('winhttp.dll', 'version.dll', '.doorstop_version', 'doorstop_config.ini') | ForEach-Object { Join-Path $game $_ }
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
    $build = Join-Path $lab 'build'
    & dotnet build $project --disable-build-servers --configuration Release --output $build "-p:SeaPowerRoot=$temporary" | Out-Host
    if ($LASTEXITCODE -ne 0) { throw 'The headless controller build failed.' }
    $plugins = [IO.Directory]::CreateDirectory((Join-Path $temporary 'BepInEx/plugins'))
    $controller = Join-Path $plugins.FullName 'SeaPower.Headless.dll'
    Copy-Item -LiteralPath (Join-Path $build 'SeaPower.Headless.dll') -Destination $controller
    $receipt = [ordered]@{
        format = 'seapower-headless-v1'
        product = $product
        controller_sha256 = (Get-FileHash -LiteralPath $controller).Hash
        loader_zip_sha256 = $archiveHash
        source_exe_version = (Get-Item -LiteralPath (Join-Path $game 'Sea Power.exe')).VersionInfo.FileVersion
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
