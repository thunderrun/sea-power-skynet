#requires -Version 7.4
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$LabDirectory,
    [Parameter(Mandatory)][string]$Start,
    [Parameter(Mandatory)][string]$OutputDirectory,
    [ValidateRange(1, 2147483647)][int]$Attempts = 2,
    [ValidateSet(3, 6, 12, 14, 18, 19, 21, 25)][int]$Through = 25,
    [switch]$StopOnPerfect,
    [switch]$RevealAll
)
$ErrorActionPreference = 'Stop'
if (-not $RevealAll) { throw 'This campaign client uses full game information. Pass -RevealAll to opt in.' }
if (-not $IsWindows) { throw 'The runner requires Windows x64.' }
$python = & (Join-Path $PSScriptRoot 'Resolve-HeadlessPython.ps1')
$campaignClient = (Get-Item -LiteralPath (Join-Path $PSScriptRoot 'campaign.py')).FullName
$source = Get-Item -LiteralPath $Start
if ($source.PSIsContainer) { throw 'Pass a UK campaign save or campaign sidecar as -Start.' }
$destination = [IO.Path]::GetFullPath($OutputDirectory, $PWD.ProviderPath)
$campaignManifest = Join-Path $destination 'manifest.json'
if ([IO.File]::Exists($destination)) { throw 'Choose a directory for the batch output.' }
if ([IO.File]::Exists($campaignManifest)) {
    $existing = Get-Content -LiteralPath $campaignManifest -Raw | ConvertFrom-Json
    if ($existing.version -ne 1 -or $existing.start_sha256 -ine (Get-FileHash -LiteralPath $source.FullName).Hash) {
        throw 'This batch needs its original starting save and a compatible manifest.'
    }
    if ($existing.status -eq 'unknown') {
        throw "Resolve the pending attempt before resuming. See $campaignManifest"
    }
    $checkpoint = [string]$existing.checkpoint
    if (-not $checkpoint -or $checkpoint -ne [IO.Path]::GetFileName($checkpoint) -or
        $existing.sha256 -ine (Get-FileHash -LiteralPath (Join-Path $destination $checkpoint)).Hash) {
        throw "The selected checkpoint failed verification. See $campaignManifest"
    }
} elseif ([IO.Directory]::Exists($destination) -and (Get-ChildItem -LiteralPath $destination -Force | Select-Object -First 1)) {
    throw 'Choose a new or empty output directory, or resume a batch with its manifest.'
}
& $python (Join-Path $PSScriptRoot 'campaign_results.py') $source.FullName --index $Through | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'The starting campaign save failed validation.' }

$campaignArguments = @($source.FullName, $destination, '--attempts', $Attempts, '--through', $Through, '--reveal-all')
if ($StopOnPerfect) { $campaignArguments += '--stop-on-perfect' }
$onReady = {
    param($session)
    $launch = Join-Path $session.run_dir 'launch.json'
    $progressFile = Join-Path $session.run_dir 'campaign.log'
    Write-Host "Campaign log $progressFile"
    & $python -u $campaignClient $launch @campaignArguments | Tee-Object -LiteralPath $progressFile | Out-Host
    if ($LASTEXITCODE -ne 0) {
        throw "Campaign client exited with code $LASTEXITCODE. Check $campaignManifest and $launch"
    }
}.GetNewClosure()

$mission = 'original/campaigns/south-atlantic-1982-uk/missions/uk/UK01 Operation Paraquet.ini'
$run = & (Join-Path $PSScriptRoot 'Start-HeadlessLab.ps1') -LabDirectory $LabDirectory -Mission $mission -RevealAllBridge -OnReady $onReady
$report = Get-Content -LiteralPath $campaignManifest -Raw | ConvertFrom-Json
if ($report.status -ne 'complete') { throw "Campaign batch stopped with status $($report.status). See $campaignManifest" }
[pscustomobject]@{
    run_id = $run.run_id
    launch = Join-Path $run.run_dir 'launch.json'
    log = Join-Path $run.run_dir 'campaign.log'
    manifest = $campaignManifest
    best = Join-Path $destination 'best.sav'
    combat_complete = $report.result.combat_complete
    full_campaign = $report.result.full_campaign
}
