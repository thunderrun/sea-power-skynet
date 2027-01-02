# Campaign and debrief

## Linear campaign

1. Read `sp_campaign_deployment({})` or `GET /campaign/deployment` from the campaign screen. Inspect the selected mission, readiness, available hulls, zones, starting flights and outstanding prompts. In-mission map zones are separate from deployment slots.
2. For a requested selection or change, use the relevant `sp_campaign_select`, `sp_campaign_deploy` or `sp_campaign_airborne` tool. Preview with `validate_only` where supported. Re-read the deployment to verify membership, starting aircraft and `canPlay`. Leave existing assignments intact unless the player asks to replace them.
3. Use `sp_campaign_repair` or `sp_campaign_rearm` with the campaign hull's `instanceId` or unique full name. Check the service receipt and read back the ship's new availability.
4. Check `reinforcementsPending` and `launchWarning` before `sp_campaign_play`. A timeline choice can expire other missions. Use `sp_campaign_ack` only for the player's intended choice. Acknowledgment can resume launch, so re-read the scene before issuing more commands.

Use `sp_campaign_save` with a fresh name for a checkpoint. Set `mark_as_last=false` to preserve the player's last-played slot. `sp_campaign_load` requires a stable scene outside a running mission. For explicitly requested full-information comparisons, use the [isolated batch guide](campaign-batches.md).

For the original UK06 mission, see [San Carlos checkpoint fields](uk06.md).

## Results

A mission status can change before the final report opens. Read `sp_mission_debrief({})` or `GET /mission/debrief` when `debriefOpen=true`. Report the result, score, objective outcomes and confirmed losses separately. Treat missing ships as unconfirmed and distinguish recovered aircraft from losses. Leave the report open unless the player wants to continue. Verify campaign progress separately after returning to the campaign screen.

## Local CLI

Run [sp_ops.py](../scripts/sp_ops.py) from the skill folder. These examples inspect state or preview one service request.

```powershell
python -X utf8 scripts/sp_ops.py campaign
python -X utf8 scripts/sp_ops.py campaign-repair --ship "<instanceId>" --validate-only
python -X utf8 scripts/sp_ops.py campaign-rearm --ship "<instanceId>" --validate-only
python -X utf8 scripts/sp_ops.py debrief
```

Omitting `--validate-only` sends the service order. The separate `exit-debrief` command leaves the report and waits for a scene change.
