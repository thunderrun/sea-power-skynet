#requires -Version 7.4
[CmdletBinding()]
param(
    [ValidateSet('Scripted','Preflight','Helium','Live','Team','Replay','Report','Watch','Scores')][string]$Mode = 'Scripted',
    [string]$RunId,
    [switch]$VerifyOnly,
    [switch]$SwapSides,
    [switch]$Spectator,
    [switch]$Paired,
    [switch]$NoBrowser,
    [string]$LabDirectory = (Join-Path $env:LOCALAPPDATA 'SeaPowerSkynet\arena-lab'),
    [string]$GameDirectory,
    [string]$Mission = 'original/missions/Campaign Scenarios/South Atlantic 1982/Carriers At War - Britain (1982).ini',
    [ValidateRange(20,43200)][int]$Seconds,
    [ValidateRange(15,600)][int]$ReviewSeconds = 90,
    [int]$Seed = 1982
)
$ErrorActionPreference = 'Stop'
if (!$IsWindows) { throw 'Sea Power duels require Windows x64.' }
$root = Split-Path -Parent $PSScriptRoot
$interpreter = & (Join-Path $PSScriptRoot 'Resolve-HeadlessPython.ps1')
if ($RunId -and $Mode -notin @('Replay','Report','Watch')) { throw 'Use -RunId with Replay, Report or Watch.' }
if ($NoBrowser -and $Mode -ne 'Watch') { throw 'Use -NoBrowser with -Mode Watch.' }
if ($VerifyOnly -and $Mode -ne 'Replay') { throw 'Use -VerifyOnly with -Mode Replay.' }
if ($SwapSides -and $Mode -notin @('Helium', 'Live', 'Team')) { throw 'Use -SwapSides with a model matchup.' }
if ($Spectator -and $Mode -notin @('Scripted','Helium','Live','Team','Watch')) { throw 'Use -Spectator when starting or watching a duel.' }
if ($Paired -and ($SwapSides -or $Mode -notin @('Helium', 'Live', 'Team'))) {
    throw 'Use -Paired with a model matchup. It already plays each side once.'
}
if ($Mode -eq 'Scores') {
    & $interpreter -B -X utf8 (Join-Path $PSScriptRoot 'duel_scores.py') $LabDirectory
    if ($LASTEXITCODE -ne 0) { throw 'Unable to summarize the matches.' }
    return
}
if ($Mode -in @('Report','Watch')) {
    $reports = @('--lab', $LabDirectory)
    $scriptName = if ($Spectator) { 'duel_spectator.py' } else { 'duel_report.py' }
    if ($Mode -eq 'Watch' -and !$Spectator) { $reports += '--watch' }
    if ($NoBrowser) { $reports += '--no-browser' }
    if ($RunId) { $reports += @('--run-id', $RunId) }
    & $interpreter -B -X utf8 (Join-Path $PSScriptRoot $scriptName) @reports
    if ($LASTEXITCODE -ne 0) { throw "Unable to open $Mode for the selected run." }
    return
}
if ($Mode -eq 'Preflight') {
    & $interpreter -B -X utf8 (Join-Path $PSScriptRoot 'duel_clients.py')
    if ($LASTEXITCODE -ne 0) { throw 'The selected model pair is unavailable. No game started.' }
    return
}
if (!$Seconds) { $Seconds = if ($Mode -in @('Live','Team')) { 10800 } elseif ($Mode -eq 'Helium') { 300 } else { 35 } }
. (Join-Path $root 'launcher\Discovery.ps1')
$LabDirectory = [IO.Path]::GetFullPath($LabDirectory, $PWD.ProviderPath)
$original = Resolve-SeaPowerGame -GameDirectory $GameDirectory
& (Join-Path $PSScriptRoot 'Initialize-HeadlessLab.ps1') -GameDirectory $original -LabDirectory $LabDirectory -PayloadDirectory (Join-Path $root 'payload')
# Use the same lease as the native runner before staging. A second invocation
# must never upgrade a plugin underneath a running game.
$lockDir = [IO.Directory]::CreateDirectory((Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'SeaPowerHeadless'))
try { $lease = [IO.File]::Open((Join-Path $lockDir.FullName 'runner.lock'), 'OpenOrCreate', 'ReadWrite', 'None') }
catch [IO.IOException] { throw 'A headless run already holds the lab profile lock for this Windows user.' }
$installation = $null
try {
    $installation = [IO.File]::Open((Join-Path $LabDirectory 'initialize.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
    & $interpreter -B -X utf8 (Join-Path $root 'launcher\arena_component.py') $LabDirectory
    if ($LASTEXITCODE -ne 0) { throw 'Could not prepare Commander in the private lab.' }
} finally {
    if ($installation) { $installation.Dispose() }
    $lease.Dispose()
}
if ($Mode -eq 'Replay') {
    $replayArgs = @()
    if ($RunId) { $replayArgs += @('--run-id', $RunId) }
    if ($VerifyOnly) { $replayArgs += '--verify-only' }
    & $interpreter -B -X utf8 (Join-Path $PSScriptRoot 'duel_replay.py') $LabDirectory @replayArgs
    if ($LASTEXITCODE -ne 0) { throw 'The Commander replay viewer failed.' }
    return
}
$duel = Join-Path $PSScriptRoot 'duel.py'
$assignments = if ($Paired) { @($false, $true) } else { [bool]$SwapSides }
foreach ($swapped in $assignments) {
    $duelArgs = @('--mode', $Mode.ToLowerInvariant(), '--seconds', $Seconds, '--interval', $ReviewSeconds, '--seed', $Seed)
    if ($swapped) { $duelArgs += '--swap-sides' }
    if ($Spectator) { $duelArgs += '--spectator' }
    $referee = {
        param($session)
        Write-Output "Duel directory $($session.run_dir)"
        & $interpreter -B -X utf8 -u $duel $session.mailbox $session.run_id @duelArgs
        if ($LASTEXITCODE -ne 0) { throw "Duel stopped. See $($session.run_dir)" }
    }.GetNewClosure()
    # The lab waits for the previous game process to exit before returning.
    # Use a fresh referee and model sessions so no knowledge passes between games.
    & (Join-Path $PSScriptRoot 'Start-HeadlessLab.ps1') -LabDirectory $LabDirectory -Mission $Mission -Arena -Spectator:$Spectator -OnReady $referee
}
if ($Paired) {
    & $interpreter -B -X utf8 (Join-Path $PSScriptRoot 'duel_scores.py') $LabDirectory
    if ($LASTEXITCODE -ne 0) { throw 'Unable to summarize the matches.' }
}
