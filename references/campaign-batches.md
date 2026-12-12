# UK campaign batch runs

Use this mode only for an explicit full-information request. The ordinary player-view workflow stays in the live bridge. Use a separate copy of the game under the SeaPwrLab Unity profile. Keep the live Steam saves and last-played slot unchanged during testing.

## Check the installation

Use the [headless runner](https://github.com/thunderrun/sea-power-headless-runner) and a [compatible campaign bridge](https://github.com/thunderrun/dsh-seapower-mcp/tree/298cb8191289b8761d798f9eac6b1a33cf40cd17). The launcher needs the bridge DLL inside the clone. Use PowerShell 7.4 or later and start Steam first. Run from the runner checkout.

```powershell
$lab = Join-Path $env:LOCALAPPDATA 'SeaPowerHeadlessLab'
$start = Join-Path $HOME 'Documents\UK campaign start.sav'
$output = Join-Path $lab 'uk-batch'
python .\campaign_results.py $start --index 3
.\Invoke-CampaignBatch.ps1 -LabDirectory $lab -Start $start -OutputDirectory $output `
    -Through 3 -Attempts 2 -StopOnPerfect -RevealAll
```

Choose the existing lab and the actual starting file. A clean UK01 checkpoint has events 1 and 2 complete, event 3 unlocked and incomplete and no combat debrief. A campaign sidecar ending in `_campaign.ini` can also supply this state. Reject mid-mission saves as campaign inputs.

## Advance and compare

- Reuse the original input and output directory. Change `-Through` to the next native event, or to 25 for the entire main route. The UK01 through UK08 indices are 3, 6, 12, 14, 18, 19, 21 and 25. Advancing the timeline can expire optional branches. The last stage includes the epilogue.
- Use the game's debrief, new named campaign save and recorded SHA-256. The manifest lists the candidate, its parent and the selected result. The runner ranks eligible outcomes before losses and score. UK01 and UK05 can advance on defeat. Report that outcome explicitly.
- The runner keeps the best result tried at each stage. To give the last stage more attempts, run `python -c "import batch, sys; batch.reopen_last(sys.argv[1])" $output` before playing later missions. Increase the total attempt count when resuming. Use a separate batch directory for a different earlier branch.
- Simulated clock speed can fall below the requested rate. Check the native mission clock and pauses before diagnosing a hang. A single `Victory` value can appear long before the result dialog. UK01 kept running another simulated hour.
- Use `python .\campaign_results.py (Join-Path $output 'best.sav')` to confirm the final result, including `full_campaign`. Verify a winning debrief at 25 and completion of 26, 27 and 28. Do not infer campaign completion from `UK08Completed` alone.
- Compare native ship, aircraft and helicopter losses with the separate allied and amphibious flags. Missing data is unknown. Distinguish a surviving damaged ship from a loss. Use a unique name if exporting a selected save to the player's profile.

## Recover safely

The launcher serializes the private Unity profile. Its bridge runs on the Unity thread through the run's mailbox. No TCP port is required. Inspect `launch.json` and the matching `hello.json` before reconnecting to an ongoing run.

1. Check `manifest.json` and the game process. An active callback temporarily shows `unknown`. Wait if the owning process is still advancing.
2. After interruption, inspect the last mailbox reply, current scene and private save directory. A failed read does not mean a write failed. Use the runner's documented reconciliation with a verified campaign save. Only confirm no write when no write took place and none is pending.
3. For a deployment that appears ready but never starts, read `reinforcementsPending` and `launchWarning` from `/campaign/deployment`. The reinforcement Continue action refreshes the roster. A timeline acknowledgment resumes launch itself. Wait for the matching briefing before any further action.
4. UK05 uses a single fixed station. The bridge should show `Taskforce1Vessel1` in the deployment zones. A reinforcement can switch the active path to a private temporary campaign save. Check the world generation and completed events when matching it to the requested checkpoint.
