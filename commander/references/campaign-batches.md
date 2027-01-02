# UK campaign batch runs

Use this mode only for an explicit full-information request. The ordinary player-view workflow stays in the live bridge. Use a separate copy of the game under the SeaPwrLab Unity profile. Keep the live Steam saves and last-played slot unchanged during testing.

## Check the installation

From a checkout of [sea-power-skynet](https://github.com/thunderrun/sea-power-skynet) (`main`), run `Install.bat` and `Setup-Headless.bat`. The lab controller ships in `payload/` and Commander in `addons/SkynetCommander.zip`. Use PowerShell 7.4 or later and start Steam first. These commands assume the default installation, a valid campaign starting file and a fresh output folder.

```powershell
$sky = Join-Path $env:LOCALAPPDATA 'SeaPowerSkynet'
Set-Location -LiteralPath (Join-Path $sky 'app\headless')
$python = & .\Resolve-HeadlessPython.ps1
$lab = Join-Path $sky 'lab'
$start = Join-Path $HOME 'Documents\UK campaign start.sav'
$output = Join-Path $lab 'uk-batch'
& $python .\campaign_results.py $start --index 3
.\Invoke-CampaignBatch.ps1 -LabDirectory $lab -Start $start -OutputDirectory $output `
    -Through 3 -Attempts 2 -StopOnPerfect -RevealAll
```

Choose the existing lab and the actual starting file. A clean UK01 checkpoint has events 1 and 2 complete, event 3 unlocked and incomplete and no combat debrief. A campaign sidecar ending in `_campaign.ini` can also supply this state. Reject mid-mission saves as campaign inputs.

## Advance and compare

- Reuse the original input and output directory. Change `-Through` to the next native event, or to 25 for the entire main route. The UK01 through UK08 indices are 3, 6, 12, 14, 18, 19, 21 and 25. Advancing the timeline can expire optional branches. The last stage includes the epilogue.
- Use the game's debrief, new named campaign save and recorded SHA-256. The manifest lists the candidate, its parent and the selected result. The runner ranks eligible outcomes before losses and score. UK01 and UK05 can advance on defeat. Report that outcome explicitly.
- The runner keeps the best result tried at each stage. To give the last stage more attempts, run `python -c "import batch, sys; batch.reopen_last(sys.argv[1])" $output` before playing later missions. Increase the total attempt count when resuming. Use a separate batch directory for a different earlier branch.
- Simulated clock speed can fall below the requested rate. Check the native mission clock and pauses before diagnosing a hang. A single `Victory` value can appear long before the result dialog. UK01 kept running another simulated hour.
- Use `& $python .\campaign_results.py (Join-Path $output 'best.sav')` to confirm the final result, including `full_campaign`. Verify a winning debrief at 25 and completion of 26, 27 and 28. In a live run, `UK08Completed` was set after UK07. Both `TaskForceModeCampaignCompleted` and `TaskForceModeCampaignVictoryAcknowledged` were true after UK08 with two closing events still pending.
- Compare native ship, aircraft and helicopter losses with the separate allied and amphibious flags. Missing data is unknown. Distinguish a surviving damaged ship from a loss. Use a unique name if exporting a selected save to the player's profile.

## Verify the end of a run

```powershell
& $python .\campaign_report.py (Join-Path $output 'manifest.json') --output (Join-Path $output 'report.md')
```

The report checks the selected checkpoints against the recorded hashes. Sum the quantities on destroyed rows. The commander's total can count several lost units as one row. Check allied losses separately and avoid adding overlapping flags. A failed mission can leave the native debrief empty. Keep that attempt in the manifest and describe the observed in-game result separately.

- For UK05, verify that the fixed slot matches the ship selected for the trial. The Wessex can appear in `airborne.aircraft` before takeoff. Require a live child of that ship with `isInFlight=true` on the updated bridge. Treat a submitted launch or a deck reservation as pending.
- Verify the mission clock shows `DestroySanLuis` complete before the transit starts. Check `UK_SanLuisSunk` and `UK05SoundCleared` in a new campaign save after a winning debrief. During a mission, the campaign sidecar can still contain the starting values. Report whether a checkpoint was reloaded or the attempt ran uninterrupted.
- UK06 and UK07 have one cumulative amphibious loss counter. The debrief can include losses that appeared after the last live poll. A fourth loss ended UK07 in testing. Compare alternate UK06 saves using separate output directories if protecting more transports cost several task-force ships.
- For UK07, unassigned reserves can fill the grouped deployment zone. Check the exact membership after writing. For UK08, inspect both fixed stations and the separate group. Some objective groups appear sequentially after the mission starts.
- If `radioForcesNormalTime` is true, wait for the radio sequence to release the clock. A falling compression value alone does not indicate that the game is stuck. Use `missionSeconds` to check progress and discard cached unit IDs after each reload.

## Recover safely

The launcher serializes the private Unity profile. Its bridge runs on the Unity thread through the run's mailbox. No TCP port is required. Inspect `launch.json` and the matching `hello.json` before reconnecting to an ongoing run.

1. Check `manifest.json` and the game process. An active callback temporarily shows `unknown`. Wait if the owning process is still advancing.
2. After interruption, inspect the last mailbox reply, current scene and private save directory. A failed read does not mean a write failed. Use the runner's documented reconciliation with a verified campaign save. Only confirm no write when no write took place and none is pending.
3. For a deployment that appears ready but never starts, read `reinforcementsPending` and `launchWarning` from `/campaign/deployment`. The reinforcement Continue action refreshes the roster. A timeline acknowledgment resumes launch itself. Wait for the matching briefing before any further action.
4. UK05 uses a single fixed station. The bridge should show `Taskforce1Vessel1` in the deployment zones. A reinforcement can switch the active path to a private temporary campaign save. Check the world generation and completed events when matching it to the requested checkpoint.
