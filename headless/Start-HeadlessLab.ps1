#requires -Version 7.4
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$LabDirectory,
    [Parameter(Mandatory)][string]$Mission,
    [ValidateRange(1, 3600)][int]$Seconds = 5,
    [ValidateSet(1, 2, 3, 5, 10, 20, 30, 50, 100)][int]$Speed = 1,
    [ValidateRange(10, 300)][int]$HandshakeTimeout = 90,
    [scriptblock]$OnReady,
    [switch]$Arena,
    [switch]$Spectator,
    [switch]$CommanderBridge,
    [switch]$RevealAllBridge,
    [switch]$AcknowledgeMessages
)
$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw 'The runner requires Windows x64.' }
$lab = (Get-Item -LiteralPath $LabDirectory).FullName
$stage = Join-Path $lab 'game'
$data = Join-Path $stage 'Sea Power_Data'
$exe = Join-Path $stage 'Sea Power.exe'
$assets = Join-Path $data 'StreamingAssets'
$engine = Join-Path $stage 'BepInEx/plugins/SkynetCommander/SeaPowerAi.PlayerBridge.dll'
if ($Spectator -and !$Arena) { throw 'The visible spectator window requires an isolated Commander duel.' }
if ($CommanderBridge -and $RevealAllBridge) { throw 'Choose either scoped Commander or the campaign referee.' }
if ($Arena -and ($CommanderBridge -or $RevealAllBridge -or !$OnReady -or !(Test-Path -LiteralPath $engine))) {
    throw 'Arena requires the Commander plugin, a referee and a private run without the full-information bridge.'
}
if ([IO.Path]::IsPathRooted($Mission)) { throw 'Pass a mission path relative to the cloned StreamingAssets directory.' }
$file = Get-Item -LiteralPath ([IO.Path]::GetFullPath($Mission, $assets))
if ($file.PSIsContainer -or $file.Extension -ine '.ini' -or
    -not $file.FullName.StartsWith($assets + '\', [StringComparison]::OrdinalIgnoreCase)) {
    throw 'The mission must be a scenario .ini inside the cloned StreamingAssets directory.'
}
if (($CommanderBridge -or $RevealAllBridge) -and (-not $OnReady -or -not (Test-Path -LiteralPath $engine -PathType Leaf))) {
    throw 'In-process Commander requires -OnReady and the Commander engine in the lab.'
}
$marker = Get-Content -LiteralPath (Join-Path $stage 'headless-lab.json') -Raw | ConvertFrom-Json
$identity = @(Get-Content -LiteralPath (Join-Path $data 'app.info'))
if ($marker.format -cne 'seapower-headless-v1' -or $marker.product -cne 'SeaPwrLab' -or
    $identity.Count -ne 2 -or $identity[0] -cne 'Triassic Games' -or $identity[1] -cne $marker.product) {
    throw 'The private game copy is missing its expected lab identity.'
}
if ($marker.engine -cne 'commander' -or (Get-FileHash -LiteralPath $engine).Hash -ine $marker.player_bridge_sha256) {
    throw 'This lab needs an intact Commander installation. Run Setup-Headless.bat to verify or upgrade it.'
}
$appIdFile = Join-Path $stage 'steam_appid.txt'
if (-not [IO.File]::Exists($appIdFile) -or [IO.File]::ReadAllText($appIdFile).Trim() -cne '1286220') {
    throw 'The lab copy needs its Sea Power steam_appid.txt before direct launch. Initialize a fresh lab.'
}
$plugin = Join-Path $stage 'BepInEx/plugins/SeaPower.Headless.dll'
if ((Get-FileHash -LiteralPath $plugin).Hash -ine $marker.controller_sha256) { throw 'The staged controller differs from the initialization receipt.' }
if (-not $OnReady) { $python = & (Join-Path $PSScriptRoot 'Resolve-HeadlessPython.ps1') }

# All copies use the same private Unity profile. Serialize launches for this user.
$lockDir = [IO.Directory]::CreateDirectory((Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'SeaPowerHeadless'))
try { $lease = [IO.File]::Open((Join-Path $lockDir.FullName 'runner.lock'), 'OpenOrCreate', 'ReadWrite', 'None') }
catch [IO.IOException] { throw 'A headless run already holds the lab profile lock for this Windows user.' }
$game = $null
$installation = $null
try {
    $installation = [IO.File]::Open((Join-Path $lab 'initialize.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
    if ((Get-FileHash -LiteralPath $engine).Hash -ine $marker.player_bridge_sha256 -or
        (Get-FileHash -LiteralPath $plugin).Hash -ine $marker.controller_sha256) {
        throw 'Commander changed during launch. Retry once setup finishes.'
    }
    if (Get-Process -Name 'Sea Power' -ErrorAction SilentlyContinue | Where-Object Path -EQ $exe) {
        throw "This lab copy is already running: $exe"
    }
    $id = [guid]::NewGuid().ToString('N')
    $run = Join-Path $lab "runs/$id"
    $mailbox = [IO.Directory]::CreateDirectory((Join-Path $run 'mailbox')).FullName
    $envForChild = @{
        SKYNET_ARENA = if ($Arena) { '1' } else { $null }
        SEAPOWER_LAB_SPECTATOR = if ($Spectator) { '1' } else { $null }
        COMPANION_PORT = if ($Arena) { '0' } else { $null }
        SEAPOWER_LAB_MAILBOX = $mailbox
        SEAPOWER_LAB_RUN_ID = $id
        SEAPOWER_LAB_MISSION = $file.FullName
        SEAPOWER_LAB_BRIDGE = if ($CommanderBridge -or $RevealAllBridge) { '1' } else { $null }
        SEAPOWER_LAB_REVEAL = if ($RevealAllBridge) { '1' } else { $null }
        DOORSTOP_DISABLE = $null
    }
    $unityLog = Join-Path $run 'unity.log'
    $windowStyle = 'Hidden'
    $gameArgs = @('-force-d3d11', '-logFile', ('"' + $unityLog + '"'))
    if ($Spectator) {
        $windowStyle = 'Normal'
        $gameArgs += @('-screen-fullscreen','1','-window-mode','borderless')
        $camera = [IO.Directory]::CreateDirectory((Join-Path $run 'commander')).FullName
        [IO.File]::WriteAllText((Join-Path $camera 'cinematic.json'), '{"enabled":true,"scope":"both"}')
    } else {
        $gameArgs += '-batchmode'
    }
    $game = Start-Process -FilePath $exe -WorkingDirectory $stage -WindowStyle $windowStyle -PassThru `
        -ArgumentList $gameArgs -Environment $envForChild `
        -RedirectStandardOutput (Join-Path $run 'stdout.log') -RedirectStandardError (Join-Path $run 'stderr.log')
    $session = [pscustomobject]@{
        run_id = $id
        process_id = $game.Id
        spectator = [bool]$Spectator
        mission = $Mission
        run_dir = $run
        mailbox = $mailbox
        journal = Join-Path $run 'journal.jsonl'
    }
    $session | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $run 'launch.json')
    $helloFile = Join-Path $mailbox 'hello.json'
    $deadline = [DateTime]::UtcNow.AddSeconds($HandshakeTimeout)
    while (-not [IO.File]::Exists($helloFile)) {
        if ($game.HasExited) { throw "Game exited before handshake (code $($game.ExitCode)). See $unityLog" }
        if ([DateTime]::UtcNow -ge $deadline) { throw "Timed out waiting for the controller. See $unityLog" }
        Start-Sleep -Milliseconds 200
    }
    $hello = Get-Content -LiteralPath $helloFile -Raw | ConvertFrom-Json
    if ($hello.profile -cne $marker.format -or $hello.run_id -cne $id -or $hello.pid -ne $game.Id -or
        $hello.product -cne $marker.product -or $hello.batch_mode -isnot [bool] -or
        $hello.batch_mode -eq [bool]$Spectator -or [bool]$hello.spectator -ne [bool]$Spectator -or
        $hello.graphics -cne 'Direct3D11') {
        throw "Unexpected controller, Unity profile, or graphics device in $helloFile"
    }
    if ($OnReady) {
        & $OnReady $session
    } else {
        $clientArgs = @($mailbox, $id, '--load', '--seconds', $Seconds, '--speed', $Speed, '--journal', $session.journal)
        if ($AcknowledgeMessages) { $clientArgs += '--ack-messages' }
        & $python (Join-Path $PSScriptRoot 'runner.py') @clientArgs | Out-Host
        if ($LASTEXITCODE -ne 0) { throw "The scenario client failed with exit code $LASTEXITCODE. See $run" }
    }
    $session
} finally {
    try {
        if ($game) {
            if (-not $game.HasExited) { $game.Kill() }
            if (-not $game.WaitForExit(10000)) { throw "The owned lab process (PID $($game.Id)) did not exit." }
            $loaderLog = Join-Path $stage 'BepInEx/LogOutput.log'
            if (Test-Path -LiteralPath $loaderLog -PathType Leaf) { Copy-Item -LiteralPath $loaderLog -Destination (Join-Path $run 'loader.log') }
        }
    } finally {
        if ($game) { $game.Dispose() }
        if ($installation) { $installation.Dispose() }
        $lease.Dispose()
    }
}
