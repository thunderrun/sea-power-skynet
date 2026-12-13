#requires -Version 5.1
<#
.SYNOPSIS
Rebuild the two Windows plugins from this checkout, without deploying to the game.
.DESCRIPTION
Requires the .NET SDK (8+), the .NET Framework compiler, Sea Power, BepInEx 5
and an installed AnchorChain API (Keel or standalone). Set ANCHORCHAIN_DLL
to override the loader library search. Each bridge build has a fresh UTC stamp.
.EXAMPLE
.\tools\Build-Payload.ps1 -GameDirectory 'D:\SteamLibrary\steamapps\common\Sea Power'
#>
[CmdletBinding()]
param(
    [Alias('GameRoot')]
    [string]$GameDirectory = (Join-Path ([Environment]::GetFolderPath('ProgramFilesX86')) 'Steam\steamapps\common\Sea Power')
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
    $bridge = Join-Path $scratch 'SeaPowerAgentBridge.dll'
    & (Join-Path $root 'bridge\build.ps1') -GameRoot $game -Out $bridge -Release
    $stamp = [IO.File]::ReadAllText((Join-Path $scratch 'SeaPowerAgentBridge.build')).Trim()
    $length = (Get-Item -LiteralPath $bridge).Length
    $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $bridge).Hash
    if ($stamp -cnotmatch "^\d{8}T\d{6}Z $length $hash$") {
        throw 'Bridge build stamp does not match the compiled DLL.'
    }

    # Keep obj, bin, and restore output outside the source tree.
    $buildArgs = @(
        'build', $project, '--configuration', 'Release', '--disable-build-servers',
        '--artifacts-path', (Join-Path $scratch 'artifacts'), '--output', $scratch,
        "-p:SeaPowerRoot=$game", '-p:DebugType=None', '-p:DebugSymbols=false'
    )
    & $dotnet @buildArgs
    if ($LASTEXITCODE -ne 0) { throw "Controller build failed (exit $LASTEXITCODE)." }

    foreach ($assembly in 'SeaPowerAgentBridge', 'SeaPower.Headless') {
        $dll = Join-Path $scratch "$assembly.dll"
        if ([Reflection.AssemblyName]::GetAssemblyName($dll).Name -cne $assembly) {
            throw "Unexpected assembly identity in $dll"
        }
    }
    # Only these artifacts belong in the public payload. Never mirror a build folder.
    $files = 'SeaPowerAgentBridge.dll', 'SeaPowerAgentBridge.build', 'SeaPower.Headless.dll'
    [IO.Directory]::CreateDirectory($payload) | Out-Null
    $checksums = foreach ($file in $files) {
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
