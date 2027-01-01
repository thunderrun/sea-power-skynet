#requires -Version 5.1
# Compatibility entry point for source builds. The MCP service is part of Commander.
[CmdletBinding()]
param([Parameter(Mandatory)][Alias('GameDirectory')][string]$GameRoot, [switch]$ReuseDependencies)
$ErrorActionPreference = 'Stop'
& (Join-Path $PSScriptRoot '..\tools\Build-Payload.ps1') -GameDirectory $GameRoot -ReuseDependencies:$ReuseDependencies
