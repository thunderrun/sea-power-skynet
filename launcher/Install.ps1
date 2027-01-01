#requires -Version 5.1
[CmdletBinding()]
param(
    [ValidateSet('install','check','uninstall','connect')][string]$Action = 'install',
    [string]$GameDirectory,
    [string]$SteamDirectory,
    [string]$InstallRoot,
    [string]$Python,
    [switch]$Commander,
    [switch]$NoPause
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'Discovery.ps1')
$source = Split-Path -Parent $PSScriptRoot
if (!$InstallRoot) {
    $InstallRoot = Join-Path $env:LOCALAPPDATA 'SeaPowerSkynet'
    if ($Action -ne 'install' -and (Split-Path -Leaf $source) -eq 'app') {
        $InstallRoot = Split-Path -Parent $source
    }
}
$version = '3.13.17'
$archiveName = "python-$version-embed-amd64.zip"
$pythonHash = '9E35319BFFEDAB8B36AD44D8F377CB4F1733BCEC257A0B6D04D94F01486DDB38'

function Get-SkynetPython {
    if ($Python) {
        $candidate = (Get-Item -LiteralPath $Python -ErrorAction Stop).FullName
        if (!(Test-SkyNetPath $candidate) -or $candidate -notmatch '\\python(?:3(?:\.\d+)?)?\.exe$') {
            throw 'Specify an absolute path to an unlinked Python executable.'
        }
        return $candidate
    }
    $runtime = Join-Path $InstallRoot "runtime\python-$version"
    foreach ($dir in @((Join-Path $InstallRoot 'runtime'), $runtime)) {
        if ([IO.Directory]::Exists($dir) -and !(Test-SkyNetPath $dir -Directory)) { throw "Linked runtime directory: $dir" }
    }
    $executable = Join-Path $runtime 'python.exe'
    if (Test-SkyNetPath $executable) { return $executable }
    $archive = Join-Path $source "runtime\$archiveName"
    if (-not [IO.File]::Exists($archive)) {
        # A checkout or GitHub-generated source archive can reuse an installed Python.
        foreach ($candidate in (Get-Command python.exe -CommandType Application -All -ErrorAction SilentlyContinue)) {
            if ($candidate.Source -match '\\WindowsApps\\') { continue }
            & $candidate.Source -I -c 'import sys;sys.exit(sys.version_info < (3,11))' 2>$null
            if ($LASTEXITCODE -eq 0) { return $candidate.Source }
        }
        $archive = Join-Path $InstallRoot "runtime\$archiveName"
        if (-not [IO.File]::Exists($archive)) {
            Write-Host "Downloading private Python $version from python.org ..."
            [IO.Directory]::CreateDirectory((Split-Path -Parent $archive)) | Out-Null
            [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
            $download = "$archive.$([guid]::NewGuid().ToString('N')).tmp"
            try {
                Invoke-WebRequest -Uri "https://www.python.org/ftp/python/$version/$archiveName" -UseBasicParsing -OutFile $download
                if ((Get-FileHash -LiteralPath $download).Hash -ne $pythonHash) { throw 'Invalid Python download.' }
                [IO.File]::Move($download, $archive)
            } finally {
                if ([IO.File]::Exists($download)) { Remove-Item -LiteralPath $download -Force }
            }
        }
    }
    if ((Get-FileHash -LiteralPath $archive).Hash -ne $pythonHash) { throw 'Python ZIP checksum mismatch. Download a fresh Skynet release.' }
    if ([IO.Directory]::Exists($runtime)) { throw "Incomplete runtime. Move this folder aside and retry: $runtime" }
    Write-Host "Extracting private Python $version ..."
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $stage = "$runtime-$([guid]::NewGuid().ToString('N'))"
    [IO.Compression.ZipFile]::ExtractToDirectory($archive, $stage)
    # The embedded runtime ignores PYTHONPATH. Expose just the installed helpers.
    [IO.File]::AppendAllLines((Join-Path $stage 'python313._pth'), [string[]]@('..\..\app\headless','..\..\app\commander\scripts'))
    [IO.Directory]::Move($stage, $runtime)
    return $executable
}

try {
    Write-Host "Sea Power Skynet  /  $Action"
    if ($InstallRoot -notmatch '^[A-Za-z]:[\\/]') { throw 'Specify a local absolute -InstallRoot.' }
    $InstallRoot = [IO.Path]::GetFullPath($InstallRoot).TrimEnd('\')
    if ($InstallRoot.Length -lt 4) { throw 'Use a dedicated installation folder.' }
    $receipt = Join-Path $InstallRoot 'install.json'
    if ([IO.Directory]::Exists($InstallRoot) -and !(Test-SkyNetPath $InstallRoot -Directory)) {
        throw 'Use a local installation folder without junctions.'
    }
    if ([IO.File]::Exists($receipt)) {
        if (!(Test-SkyNetPath $receipt)) { throw 'Refusing a linked installation receipt.' }
        $previous = [IO.File]::ReadAllText($receipt) | ConvertFrom-Json
        if (-not $GameDirectory) { $GameDirectory = $previous.gameDirectory }
        if ($Action -ne 'install' -and !$Python -and (Test-SkyNetPath $previous.python)) { $Python = $previous.python }
    } elseif ($Action -ne 'install') { throw "No Skynet installation at $InstallRoot" }
    $game = Resolve-SeaPowerGame -GameDirectory $GameDirectory -SteamDirectory $SteamDirectory
    if ($Action -in @('install','uninstall') -and (Get-Process -Name 'Sea Power' -ErrorAction SilentlyContinue)) {
        throw 'Exit Sea Power and any active headless run first.'
    }
    if ($InstallRoot.StartsWith("$game\",[StringComparison]::OrdinalIgnoreCase) -or $InstallRoot -eq $game) {
        throw 'Keep -InstallRoot outside the Steam game folder.'
    }
    [IO.Directory]::CreateDirectory($InstallRoot) | Out-Null
    if (!(Test-SkyNetPath $InstallRoot -Directory)) { throw 'Use a local installation folder without junctions.' }
    $loader = Get-SeaPowerLoader -GameDirectory $game
    Write-Host "Game: $game"
    if ($loader.Ready) { Write-Host "Loader files found. Keel=$($loader.Keel) AnchorChain=$($loader.AnchorChain)" }
    $interpreter = Get-SkynetPython
    $addons = @()
    if ($Commander) { $addons += '--commander' }
    & $interpreter -I -B -X utf8 (Join-Path $PSScriptRoot 'setup.py') $Action $game $InstallRoot @addons
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    if ($Action -in @('install','check')) {
        if (!$loader.Ready) {
            Write-Warning 'Loader missing or incomplete. Subscribe to R.A.T.S. Keel and run KeelSetup.exe once.'
            Write-Host 'https://steamcommunity.com/sharedfiles/filedetails/?id=3835527459'
        }
        if ($Action -eq 'install') {
            if ($Commander) { Write-Host 'Commander installed. Keep any separate Workshop copy disabled.' }
            Write-Host 'Run-Duel.bat tests both sides in a separate, private copy of the game.'
            Write-Host 'Next: enable your loader and Sea Power Agent Bridge in Mods, restart the game and run Check.bat.'
            Write-Host "MCP client settings: $InstallRoot\mcp.json or $InstallRoot\codex.toml"
            Write-Host "Agent skill: $InstallRoot\app\commander"
            Write-Host 'Optional: run Connect-Codex.bat to register this server and copy the skill to your Codex profile.'
        } elseif (!$loader.Ready) { exit 2 }
    }
} catch {
    Write-Host "Skynet failed: $($_.Exception.Message)" -ForegroundColor Red
    exit 1
}
