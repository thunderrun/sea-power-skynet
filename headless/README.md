# Sea Power Headless Runner

Run *Sea Power* locally in Unity batch mode without opening a game window. The standalone runner checks scenario loading and the simulation clock. An optional campaign client compares attempts from the same UK campaign save and keeps the best verified checkpoint.

For real-time two-sided play, use the [Skynet Commander duel guide](DUELS.md). Its private game uses separate Commander observations and refuses the full-information bridge.

## Skynet installer

Use the [Windows release](../README.md#optional-windowless-lab) or [简体中文指南](../README.zh-CN.md) for prebuilt plugins, a private Python runtime and automatic loader download. The instructions below also cover a standalone build from source.

## Standalone build requirements

- A local Windows Steam installation of *Sea Power: Naval Combat in the Missile Age*, Steam running under the account that owns the game, and a GPU that supports Direct3D 11. Windowless runs still use the GPU. In the original lab, Unity's `-nographics` mode failed during menu initialization.
- PowerShell 7.4 or newer, Python 3 on your PATH, a .NET SDK with the .NET Standard 2.1 targeting pack, and the BepInEx 5.4.23.6 Windows x64 archive. Initialization builds the controller against your local game assemblies. The Python client uses the standard library. [BepInEx release](https://github.com/BepInEx/BepInEx/releases/tag/v5.4.23.6)
- Room for a second physical copy of the game. The installation used for development occupied about 19 GiB. Put the lab outside the Steam installation and outside this checkout.

## Quick start

From the headless directory in PowerShell, set these paths to match your machine. The tutorial used below ships with the game.

```powershell
$game = Join-Path ${env:ProgramFiles(x86)} 'Steam\steamapps\common\Sea Power'
$loader = Join-Path $HOME 'Downloads\BepInEx_win_x64_5.4.23.6.zip'
$lab = Join-Path $env:LOCALAPPDATA 'SeaPowerHeadlessLab'
$mission = 'original/missions/Tutorials/Officer_Training_1.ini'

.\Initialize-HeadlessLab.ps1 -GameDirectory $game -LoaderZip $loader -LabDirectory $lab
.\Invoke-HeadlessSmoke.ps1 -LabDirectory $lab -Mission $mission -Count 2 -Seconds 5
```

The initializer creates a separate copy with its own Unity product identity, `SeaPwrLab`, and preferences. Choose a fresh lab when rebuilding the controller. The launcher checks the lab identity, controller hash, process ID, graphics device and mailbox handshake. Lab copies share one private Unity profile, so runs are serialized per Windows user.

## Check the simulation clock

Each smoke run starts a fresh process. Its directory under `$lab\runs` contains `launch.json` with process and run IDs, `journal.jsonl` with scenario state and step receipts, and `unity.log` or `loader.log` for diagnostics. A mission can still be in progress after a successful clock check.

Use `-Speed` with 1, 2, 3, 5, 10, 20, 30, 50 or 100. Wall time varies with simulation load. The controller restores reduced compression during an active step, respects radio sequences and leaves real pauses intact. Step receipts record the requested rate, rate before pausing, restoration count and actual elapsed game time.

Without `-AcknowledgeMessages`, a scripted notice can interrupt the run. With it, the runner logs each acknowledgement needed to resume toward the original target. A choice still requires input. A notice at the final clock target stays paused.

```powershell
$uk02 = 'original/campaigns/south-atlantic-1982-uk/missions/uk/UK02 Opening off Stanley.ini'
.\Invoke-HeadlessSmoke.ps1 -LabDirectory $lab -Mission $uk02 -Seconds 60 -Speed 3 -AcknowledgeMessages
```

For a custom run, pass an `-OnReady` script block to `Start-HeadlessLab.ps1`. The launcher keeps the process alive for the duration of the block. This example asks the game to advance for a minute and records a receipt about every ten simulated seconds.

```powershell
.\Start-HeadlessLab.ps1 -LabDirectory $lab -Mission $mission -OnReady {
    param($session)
    python .\runner.py $session.mailbox $session.run_id --load --seed 42 `
        --seconds 60 --interval 10 --speed 3 --journal $session.journal
    if ($LASTEXITCODE -ne 0) { throw 'The scenario client failed.' }
}
```

An optional seed initializes the two exposed random generators. Timing can still vary between runs. To test a different scenario, set `$mission` to its INI path relative to the lab copy's `Sea Power_Data/StreamingAssets`. The game resolves the accompanying scenario assets locally.

The first reported victory or defeat stops a standalone observation. The receipt distinguishes `mission_result` from the game's `mission_ended` flag. A provisional victory can leave optional objectives open. Verify campaign progression from a saved debrief.

## Run UK campaign attempts

The campaign client uses **full information**, including units normally hidden from the player. It requires explicit `-RevealAll` for each launch. Ordinary smoke runs work without the bridge.

1. Use a compatible [Sea Power Agent Bridge](https://github.com/thunderrun/sea-power-skynet/tree/main/bridge) build with campaign support. The lab needs `game\Sea Power_Data\StreamingAssets\dsh-spmcp\SeaPowerAgentBridge.dll`. The campaign launcher checks for the local DLL and performs no installation. This revision exposes `radioForcesNormalTime` and the native `isInFlight` flag for each registered aircraft.
2. Choose a South Atlantic UK campaign `.sav` or a matching `*_campaign.ini` sidecar. A standalone mission save cannot supply the campaign history. The client copies the checkpoint into the private profile for each attempt.
3. Pick a new or empty output directory. Keep the original starting file for resume checks.

From the repository root, adjust the example paths, inspect the starting save and try UK01 first.

```powershell
$start = Join-Path $HOME 'Documents\UK campaign start.sav'
$output = Join-Path $lab 'uk-batch'
python .\campaign_results.py $start --index 3
.\Invoke-CampaignBatch.ps1 -LabDirectory $lab -Start $start -OutputDirectory $output `
    -RevealAll -Through 3 -Attempts 2
```

`-Through` takes the native event index. The batch chooses the next incomplete mandatory mission and lets the client resolve intervening story events. The default target is 25. The default campaign policy accepts native reinforcements and timeline warnings to follow the mandatory route. Earlier optional branches can expire. The policy also accepts the native warning about unassigned aircraft. All choices apply only to private copies of the checkpoint. Unknown dialogs stop the batch.

| Mission | UK01 | UK02 | UK03 | UK04 | UK05 | UK06 | UK07 | UK08 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Event | 3 | 6 | 12 | 14 | 18 | 19 | 21 | 25 |

To continue the same batch, use the original start file and output directory. Inspect the selected checkpoint independently of the game.

```powershell
.\Invoke-CampaignBatch.ps1 -LabDirectory $lab -Start $start -OutputDirectory $output `
    -RevealAll -Through 25 -Attempts 2 -StopOnPerfect
python .\campaign_results.py (Join-Path $output 'best.sav')
python .\campaign_report.py (Join-Path $output 'manifest.json') --output (Join-Path $output 'report.md')
```

The Markdown report verifies the selected save chain against the manifest and reads each native debrief. It counts the number of units in each loss row. Several units of the same kind can share a row. Check the separate allied loss indicators as well. A missing verdict on a rejected attempt can mean that the game returned to the campaign without recording the failed mission.

`-Attempts` defaults to two trials per mission, including previously recorded trials. Each trial starts from a private copy of the selected checkpoint. `campaign_results.rank` compares native completion, outcome, progression, penalties, losses, victory grade and score. A completed defeat is eligible at events 3 and 18 when no victory was found. `-StopOnPerfect` can end the search early after a decisive victory with zero recorded ship, aircraft and helicopter losses, zero civilian penalties and no reported allied or amphibious loss. Results are relative to the attempts tried.

### Inspect or resume a batch

`manifest.json` records each source checkpoint, attempt, result, selected save and SHA-256 digest. The numbered saves preserve individual candidates. `best.sav` mirrors the most recently selected checkpoint. Keep these files together.

The launcher prints the path of a per-run `campaign.log` alongside `launch.json`. Follow it with `Get-Content -LiteralPath $log -Tail 12 -Wait` in a second PowerShell session, using the printed path as `$log`. A trial may stay at normal speed during radio dialogue. Check the log and running process before attempting recovery.

### Replay UK05

Start a separate batch with `-Through 18` and a UK04 campaign result that has UK05 still open. The runner selects Glamorgan or Antrim, verifies the fixed slot and checks the Wessex flight state. It waits for the game to mark `DestroySanLuis` complete before starting the transit. If the helicopter is unavailable or the objective times out, the runner closes that trial and records the reason. The UK05 time budget allows for slower transits after damage.

Check the clock entries for `UK05 DestroySanLuis confirmed` and `UK05 transit` in order. For a full UK05 success look for a winning debrief plus `uk05_san_luis_sunk` and `uk05_sound_cleared` in the selected result. A saved defeat can still unlock the next event. The final objective flags do not establish their order on their own.

### Interpret the manifest

| Manifest status | Meaning and next step |
| --- | --- |
| `complete` | The requested scope is complete. Check `result.combat_complete` for all mandatory events and a UK08 victory. Check `result.full_campaign` for the additional epilogue events 26–28. |
| `blocked` | No eligible result advanced the current stage. Inspect the last attempts. Increase `-Attempts` to extend the budget. |
| `ready` | A checkpoint or attempt has been recorded. Rerun the same command to continue. |
| `unknown` | A callback is active or its outcome is unresolved. Wait for the running process. After an interruption, check the game logs and save files before reconciling. |

The runner never automatically repeats a write with an unknown outcome. After the process has exited, inspect the private campaign saves under `%USERPROFILE%\AppData\LocalLow\Triassic Games\SeaPwrLab\Saves\campaigns`. If you found the completed save for the interrupted attempt, recover it from the repository root.

```powershell
$recovered = Join-Path $HOME 'Documents\recovered campaign.sav'
python -c "import sys, batch; batch.reconcile(sys.argv[1], candidate=sys.argv[2])" $output $recovered
```

Only if you have confirmed no write took place and none is pending, mark the attempt safe to retry.

```powershell
python -c "import sys, batch; batch.reconcile(sys.argv[1], confirm_no_write=True)" $output
```

Then rerun the campaign command. The attempt still counts toward its budget.

## Integrate a client

`Invoke-CampaignBatch.ps1` opts into `Start-HeadlessLab.ps1 -RevealAllBridge -OnReady`. The adapter handles local calls on the Unity thread through the run's file mailbox. It accepts up to 64 calls per request and starts no HTTP listener. The session is live only during the callback. The launcher closes its own lab process when the callback returns.

For a custom Python client, call `batch.run_batch(start, output, play, attempts=2, through=25, finish=finish)`. Each callback takes a private checkpoint path, a native event index and a one-based attempt number, then returns a finished campaign save path. The optional `finish` callback receives outstanding epilogue events after a UK08 victory. Raise `batch.RetryableError` only after confirming a safe exit with no outstanding write. Other callback exceptions leave the attempt unresolved.

The same interface is available from the command line for an importable Python module of your own.

```powershell
python .\batch.py $start $output --play my_client:play --finish my_client:finish --attempts 2 --through 25
```

### Retrying a selected mission

After a completed stage you can reconsider its last combat result while retaining previous attempts. Run this before opening any later event or epilogue, then rerun the launcher with a larger total attempt count. Reopening moves the best-save mirror back to the preceding checkpoint for the comparison. Earlier candidates remain eligible.

```powershell
python -c "import sys, batch; batch.reopen_last(sys.argv[1])" $output
```

Results are relative to the attempted runs. Each stage keeps one checkpoint, so the winning path is a local comparison, with no guarantee of a global optimum. The campaign policy makes only ordinary game requests using the full unit list. It does not change scenario rules, damage, saved scores or unlocks. AI, rendering speed and availability of ships can affect the outcome. If the fleet differs from the stock UK start, review the deployment before committing to a long run.

UK06 and UK07 share a cumulative amphibious loss count. The comparison prioritizes preserving this group over reducing task-force losses. Keep an alternative checkpoint if you want to compare that tradeoff over both missions. To branch, pass a numbered candidate as `-Start` with a new output directory. Only compare saves with the same campaign history up to the point where the runs diverge.

## Verification

Run `python -m unittest discover -s tests -v` without a game installation. The tests exercise clock control, save parsing, candidate ranking, restart and recovery. On Windows, the PowerShell launcher tests use a simulated lab. For a live check, run the tutorial smoke test above and compare the requested interval with the journal's elapsed time.
