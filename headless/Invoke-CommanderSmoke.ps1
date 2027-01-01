#requires -Version 7.4
[CmdletBinding()]
param([Parameter(Mandatory)][string]$LabDirectory)
$ErrorActionPreference = 'Stop'
$interpreter = & (Join-Path $PSScriptRoot 'Resolve-HeadlessPython.ps1')
$script = Join-Path $PSScriptRoot 'verify_commander.py'
$mission = 'original/missions/Campaign Scenarios/South Atlantic 1982/Carriers At War - Britain (1982).ini'
$verify = {
    param($session)
    Write-Output "Commander test directory $($session.run_dir)"
    & $interpreter -B -X utf8 -u $script $session.mailbox $session.run_id
    if ($LASTEXITCODE -ne 0) { throw "Commander check failed. See $($session.run_dir)" }
}.GetNewClosure()
& (Join-Path $PSScriptRoot 'Start-HeadlessLab.ps1') -LabDirectory $LabDirectory -Mission $mission -CommanderBridge -OnReady $verify
