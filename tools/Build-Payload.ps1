#requires -Version 5.1
<#
.SYNOPSIS
Build Skynet Commander and the private lab controller without installing either.
.DESCRIPTION
Requires the .NET SDK (8+), Node.js 24 with npm, Python 3.11+, Sea Power and BepInEx 5.
.EXAMPLE
.\tools\Build-Payload.ps1 -GameDirectory 'D:\SteamLibrary\steamapps\common\Sea Power'
#>
[CmdletBinding()]
param(
    [Alias('GameRoot')]
    [string]$GameDirectory = (Join-Path ([Environment]::GetFolderPath('ProgramFilesX86')) 'Steam\steamapps\common\Sea Power'),
    [switch]$ReuseDependencies
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$payload = Join-Path $root 'payload'
$game = (Get-Item -LiteralPath $GameDirectory).FullName
$project = Join-Path $root 'headless\controller\SeaPower.Headless.csproj'
$dotnet = (Get-Command dotnet.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
$temp = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')
$name = 'sea-power-skynet-' + [guid]::NewGuid().ToString('N')
$scratch = [IO.Directory]::CreateDirectory((Join-Path $temp $name)).FullName
try {
    $options = @()
    if ($ReuseDependencies) { $options += '--reuse-dependencies' }
    & python.exe -B -X utf8 (Join-Path $root 'tools\build_arena.py') $game @options
    if ($LASTEXITCODE -ne 0) { throw "Commander build failed (exit $LASTEXITCODE)." }

    # Keep obj, bin, and restore output outside the source tree.
    $buildArgs = @(
        'build', $project, '--configuration', 'Release', '--disable-build-servers',
        '--artifacts-path', (Join-Path $scratch 'artifacts'), '--output', $scratch,
        "-p:SeaPowerRoot=$game", '-p:DebugType=None', '-p:DebugSymbols=false'
    )
    & $dotnet @buildArgs
    if ($LASTEXITCODE -ne 0) { throw "Controller build failed (exit $LASTEXITCODE)." }

    foreach ($assembly in 'SeaPower.Headless') {
        $dll = Join-Path $scratch "$assembly.dll"
        if ([Reflection.AssemblyName]::GetAssemblyName($dll).Name -cne $assembly) {
            throw "Unexpected assembly identity in $dll"
        }
    }
    # Only these artifacts belong in the public payload. Never mirror a build folder.
    $files = @('SeaPower.Headless.dll')
    [IO.Directory]::CreateDirectory($payload) | Out-Null
    [string[]]$checksums = foreach ($file in $files) {
        $source = Join-Path $scratch $file
        $destination = Join-Path $payload $file
        $digest = (Get-FileHash -Algorithm SHA256 -LiteralPath $source).Hash.ToLowerInvariant()
        [IO.File]::Copy($source, $destination, $true)
        if ((Get-FileHash -Algorithm SHA256 -LiteralPath $destination).Hash -ine $digest) {
            throw "Payload copy failed verification for $file"
        }
        "$digest  $file"
    }
    [IO.File]::WriteAllLines((Join-Path $payload 'SHA256SUMS'), $checksums, [Text.Encoding]::ASCII)
    Write-Host "Verified payload in $payload"
    $checksums
} finally {
    $resolved = (Resolve-Path -LiteralPath $scratch).ProviderPath
    if ((Split-Path -Parent $resolved) -ieq $temp -and (Split-Path -Leaf $resolved) -ceq $name) {
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
}
