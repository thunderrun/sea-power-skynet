# Commander tools and helpers

The `seapower` MCP tools and local HTTP API use the same Commander plugin. If MCP is unavailable, use the HTTP routes on `http://127.0.0.1:19080`. Check the JSON envelope's `ok` before reading `data`. A successful ping alone can mean the main menu is open.

| MCP tool | HTTP route | What to read |
| --- | --- | --- |
| `sp_ping` | `GET /ping` | Engine, broker and loaded build |
| `sp_mission` | `GET /mission` | Objectives, `missionSeconds`, pause, scene and `worldGeneration` |
| `sp_commander_snapshot` | `GET /commander` | Current context, control rights and observation |
| `sp_tracks` | `GET /tracks` | Contacts on the player's plot |
| `sp_commander_order` | `POST /commander/order` | Order receipt and `stage_name` |
| `sp_commander_feedback` | `GET /commander/feedback` | Up to 128 recent events with `command_id`, numeric `stage` and `reason_code` |

## Order format

`data.unit_ids` maps Commander actor strings to numeric Skynet unit IDs. Use the string in a native order. Use the number to narrow `sp_commander_snapshot` with `unit_id` or `GET /commander?unit=N`. Contact IDs come from the current side's plot.

For a requested speed change to an independent unit, replace all example values with the current snapshot and requested speed.

```json
{
  "context": "<snapshot context>",
  "order": {"actor_id": "<actor ID>", "kind": 2, "speed_knots": 12}
}
```

Use `movement_scope: 1` on a formation leader only for a requested formation change. If an individual order would affect other ships, report the scope conflict. Leave the formation intact unless asked to change it.

The host generates command IDs and deadlines. Use the active tool schema and actor capabilities for other kinds. When a specific tool such as `sp_set_speed` builds the order, submit it once through that tool. Sending the native order too would duplicate it.

A receipt with `command_only_completion=true` confirms handling. Check the requested setting in the next observation, for example `platform_controls.command_speed_knots`. Actual speed can lag. If time is paused, report pending effects without advancing the clock.

## Monitoring

Run these examples from the skill folder with Python 3.11 or later. Each command below leaves the game untouched. Watchers can write local state files.

```powershell
python -X utf8 scripts/sp_ops.py status
python -X utf8 scripts/sp_ops.py zones
python -X utf8 scripts/sp_ops.py decks
python -X utf8 scripts/sp_ops.py watch 30
python -X utf8 scripts/sp_tactical_watch.py 60 --no-heartbeat
```

[sp_ops.py](../scripts/sp_ops.py) reports the roster, map, decks or recent events. [sp_tactical_watch.py](../scripts/sp_tactical_watch.py) stops on changes to contacts, objectives or own units. Durations are real seconds. Use a separate `--state-file` for concurrent sessions.

Either watch can return early. For a fixed observation period, track a real-time deadline and recheck `sp_mission` until it expires or the mission ends or changes. Verify each objective's `isCompleted` and `isFailed` flags, or read the debrief when it opens.

Only request `--speed` when authorized to manage the clock. A speed-controlled watch can restore 1× when it exits. `--auto-ack` allows informational notices to be dismissed. [sp_compaction_watch.py](../scripts/sp_compaction_watch.py) is a separate opt-in pause guard. Its `watch` command can pause the game on a stale heartbeat. Use `heartbeat` to renew the lease. End that process on handoff.
