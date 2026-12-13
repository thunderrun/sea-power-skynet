#requires -Version 7.4
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$LabDirectory,
    [Parameter(Mandatory)][string]$Mission,
    [ValidateRange(1, 100)][int]$Count = 1,
    [ValidateRange(1, 3600)][int]$Seconds = 5,
    [ValidateSet(1, 2, 3, 5, 10, 20, 30, 50, 100)][int]$Speed = 1,
    [switch]$AcknowledgeMessages
)
$ErrorActionPreference = 'Stop'
for ($iteration = 1; $iteration -le $Count; $iteration++) {
    Write-Host "Starting run $iteration of $Count"
    $session = & (Join-Path $PSScriptRoot 'Start-HeadlessLab.ps1') -LabDirectory $LabDirectory -Mission $Mission -Seconds $Seconds -Speed $Speed -AcknowledgeMessages:$AcknowledgeMessages
    $records = @(Get-Content -LiteralPath $session.journal | ForEach-Object { $_ | ConvertFrom-Json })
    $first = $records[0]
    $last = $records[-1]
    if ($first.op -ne 'status' -or $last.op -notin @('step','ack') -or $null -eq $first.data.elapsed_seconds -or
        $null -eq $last.data.status.elapsed_seconds -or $last.data.status.elapsed_seconds -le $first.data.elapsed_seconds) {
        throw "The smoke test observed no simulation clock advance. See $($session.journal)"
    }
    $advanced = $last.data.status.elapsed_seconds - $first.data.elapsed_seconds
    if ($advanced + 0.000001 -lt $Seconds -and -not $last.data.status.mission_ended -and
        $last.data.status.mission_status -notin @('Victory', 'Defeat')) {
        throw "The simulation stopped short of the requested interval. See $($session.journal)"
    }
    [pscustomobject]@{
        run_id = $session.run_id
        advanced_seconds = $advanced
        reason = $last.data.reason
        journal = $session.journal
    }
}
