#requires -Version 7.4
[CmdletBinding()]
param(
    [string]$GameDirectory,
    [string]$LabDirectory,
    [string]$LoaderZip,
    [string]$InstallRoot,
    [switch]$NoPause
)
$ErrorActionPreference = 'Stop'
$source = Split-Path -Parent $PSScriptRoot
if (-not $InstallRoot) {
    $InstallRoot = Join-Path $env:LOCALAPPDATA 'SeaPowerSkynet'
    # The installed launcher can be double-clicked even after a custom install.
    if ((Split-Path -Leaf $source) -eq 'app') { $InstallRoot = Split-Path -Parent $source }
}
$InstallRoot = [IO.Path]::GetFullPath($InstallRoot, $PWD.ProviderPath)
if (-not $LabDirectory) { $LabDirectory = Join-Path $InstallRoot 'lab' }
$statePath = Join-Path $InstallRoot 'install.json'
if (Test-Path -LiteralPath $statePath -PathType Leaf) {
    $state = Get-Content -LiteralPath $statePath -Raw | ConvertFrom-Json
    $app = Join-Path $InstallRoot 'app'
    if ($state.root -ne $app) { throw "The Skynet installation receipt does not match $app. Run Install.bat again." }
    if (-not $GameDirectory) { $GameDirectory = $state.gameDirectory }
} else {
    # A release unpacked without running Install.bat can use explicit paths.
    $app = $InstallRoot
}
$headless = Join-Path $app 'headless'
$payload = Join-Path $app 'payload'
if (-not $GameDirectory -or -not (Test-Path -LiteralPath (Join-Path $payload 'SeaPower.Headless.dll') -PathType Leaf)) {
    throw 'Run Install.bat from the Skynet release first. Advanced users can specify -GameDirectory and -InstallRoot with a prebuilt payload.'
}
$python = & (Join-Path $headless 'Resolve-HeadlessPython.ps1')
$previousPath = $env:PATH
try {
    $env:PATH = "$(Split-Path -Parent $python);$previousPath"
    Write-Host "Headless setup needs room for a second physical game copy at $LabDirectory."
    & (Join-Path $headless 'Initialize-HeadlessLab.ps1') -GameDirectory $GameDirectory -LabDirectory $LabDirectory -LoaderZip $LoaderZip -PayloadDirectory $payload
} finally {
    $env:PATH = $previousPath
}
Write-Host "Headless scripts are in $headless"
