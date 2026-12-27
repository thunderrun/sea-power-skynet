# seapower-tactical-play

[Skynet installation](../README.md) · [简体中文安装指南](../README.zh-CN.md) · [Bundled bridge](https://github.com/thunderrun/sea-power-skynet/tree/main/bridge)

AI agent skill, tactical doctrine, API operational notes, and Python helper scripts for playing **Sea Power: Naval Combat in the Missile Age** continuously via the [`dsh-seapower-mcp`](https://github.com/BelisariusDora/dsh-seapower-mcp) HTTP bridge (`http://127.0.0.1:19080`).

Distilled from live Falklands 1982 campaign victories (*UK03: Carriers at War*, *UK04: Raid on Goose Green*, *UK04A: The Deseado Trap*, *UK05: Falkland Sound*, *UK07A: Stanley Night Patrol*, *UK08: The Final Approach*, and *Argentina AR03: Carriers at War* — `HMS Hermes` sunk, `130.0` Victory at `0%` fleet damage).

## Contents

- `SKILL.md` — Core agent workflow and operational discipline
- `references/bridge-api-notes.md` — Exact HTTP bridge routes, response envelopes, unit telemetry, submarine controls, and Windows PowerShell tips
- [UK06 checklist](references/uk06.md) covers San Carlos deployment, loss verification, and preserving the campaign result for UK07.
- [UK campaign batches](references/campaign-batches.md) covers opt-in reveal-all runs, checkpoint recovery, comparison reports and verification of the three closing events.
- `references/tactics-playbook.md` — Fleet AAW posture, terminal SAM defense, CAP management, zero-loss Hi-Lo-Hi carrier strike profiles, SEAD/AAA suppression, submarine evasion, and asymmetric BVR decoy / wave-skimming strike doctrine
- `scripts/sp_ops.py` — Shared HTTP client and fleet/air/strike helpers
- `scripts/sp_tactical_watch.py` — Continuous tactical monitor with fast-closer auto-engage and damage/event tracking
- `scripts/sp_compaction_watch.py` — Compaction-safe background auto-pause watcher (`heartbeat` + `watch`)
- `scripts/sp_strike_wave.py` — Synchronized Hi-Lo-Hi strike wave coordinator (including `--wave-skim` for SAM floor evasion)

## Usage

Install or symlink this folder into your agent's skills directory (for example `~/.gemini/config/skills/seapower-tactical-play` or a workspace `.agents/skills/seapower-tactical-play`), and ensure the `dsh-seapower-mcp` bridge is running on `http://127.0.0.1:19080`.

To read the current After Action Report, run `python -X utf8 scripts/sp_ops.py debrief` from this folder or use `sp_mission_debrief` in your MCP client. The CLI prints JSON. If the report is closed, it returns `debriefOpen: false`. Reading leaves the report and any outstanding choices untouched.

For an explicitly requested full-information batch, follow the [isolated runner guide](references/campaign-batches.md). The runner uses a private game profile and local mailbox. It requires no HTTP server.
