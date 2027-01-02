---
name: seapower-tactical-play
description: Use Skynet Commander to observe or play a live Sea Power mission, manage a linear campaign, or read an after-action report through the seapower MCP tools.
---

# Sea Power with Skynet Commander

Follow the player's objectives, delegation and clock limits. For observation or advice, only read the game. On handoff, stop your orders and any watchers you started. Private AI duels use their own side reports and prompts.

## Establish the session

- Check `sp_ping({})` for `data.engine=commander`, `data.broker=SeaPowerAi.Adapter.Core.SurfaceCommandBroker` and `data.build.staleDll=false`.
- Use `sp_mission({})` to distinguish a menu, transition, active mission and debrief. If no mission is loaded, report that state. Request a tactical snapshot only when `inMission=true` and `sceneTransitionInProgress=false`. Respect pauses and pending choices.
- For campaign setup, service, saves or results, use the [campaign guide](references/campaign.md). For local monitoring or a client without MCP, see [Commander tools and helpers](references/commander.md).

## Command the player's side

1. Read `sp_commander_snapshot({})`. Use `data.observation.own_units`, reported contacts and mission objectives. Choose actions from the current capabilities. Refresh IDs and context after a reload or mission change. Use the player's view throughout.
2. Issue orders only when delegated and `data.writable` is true. If blocked by HOLD or the in-game player AI, report the conflict and leave control with its owner.
3. Call `sp_commander_order` with the snapshot's unchanged `context` and one `order` containing the current `actor_id`, numeric `kind` and required fields. Use the [order reference](references/commander.md) for the payload.
4. Check both `ok` and `data.ok`. Match `data.command_id` against `sp_commander_feedback({}).data.feedback`, then verify the effect in a fresh snapshot. After a timeout or uncertain result, reconcile before sending another order.
