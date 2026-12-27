---
name: seapower-tactical-play
description: >-
  Play and monitor Sea Power missions and linear campaigns through the local
  dsh-seapower-mcp HTTP bridge. Use for deployment, live play, debriefs,
  campaign saves and isolated headless replay comparisons.
---

# Sea Power Tactical Play Commander

Play *Sea Power* through the local HTTP bridge (`http://127.0.0.1:19080`). Use the player's view by default. The Python helpers in this skill always use that view. For explicitly requested reveal-all trials, use the [isolated campaign workflow](#isolated-campaign-batches).

## Core Operating Rules

1. **Strict Fog-of-War Fairness & Engagement Discipline**:
   - Read own units (`mine == true`) from `GET /units` and foreign contacts strictly from `GET /tracks` (player plotting table). Exclude Player, Friendly and Neutral tracks. If a friendly classification in the event log conflicts with a bridge label, protect the contact and investigate the discrepancy.
   - During player-view runs, never inspect or act on enemy ground truth (`mine == false`) from `GET /units`.
   - **Fast-Closing Unidentified Air/Missile Contacts — SHOOT IMMEDIATELY**: If an unidentified air or missile contact is closing fast on friendly ships (e.g., `closing > 180 kts` within `55 nm`, or `speed > 320 kts` within `40 nm`, or inbound on a known anti-ship strike corridor), do **NOT** wait for visual ID — drop to `x1` and immediately engage with CAP and SAM ships using `allow_unknown: true` so missile carriers (e.g., Super Etendards with Exocets) are shot down *before* launch range!
   - **Surface & Subsurface Contacts — CLASSIFY FIRST**: Always visually identify (`POST /units/{id}/identify`) or sonar-classify unidentified surface ships and underwater contacts before attacking so neutral freighters/trawlers and whales (`bio_fin_whale`) are never fired on.
   - **Land Targets Around Known Enemy Bases**: Do not risk aircraft doing low-altitude visual ID passes over AAA batteries — bomb known military emplacements around an enemy base directly using appropriate ordnance (`SEAD` cluster bombs / `StrikeLowAlt` retarded bombs).
2. **Continuous Unpaused Play, Speed Control & Terminal Defense Safety**:
   - Respect the user's requested speed ceiling using **only exact discrete Sea Power steps** (`1, 2, 5, 10, 20, 50, 100`) — non-standard numbers like `15` are ignored and stay at `x1`. Sea Power auto-drops compression to `x1` on contact/modal events, so long safe transit/assembly loops must re-assert a valid discrete compression on safe iterations while staying `x1` during air combat and bomb drops.
   - Restore `x1` when a monitor exits during active play. Preserve manual pauses and leave choices, victory messages and debriefs untouched. Sending compression alone can resume a paused game.
   - Always drop to `x1` during active dogfights, SAM envelopes, missile/torpedo defense, and final strike ingress/release.
   - **NEVER call `ceasefire` on SAM ships while hostile missiles are inbound**: Calling `ceasefire` before re-issuing `engage` interrupts active terminal point defense (Sea Wolf/Sea Dart). Leave SAM ships `Weapons Free` and use `engage` with `"append": true`.
   - **Watch Exact Field Names & Routes**: `engage` uses `"salvo"`, `attack`/`fire` use `"shots"`, `sonobuoy` uses `"count"`, and `launch` uses `"launch_count"` — mixing `"shots"` into `engage` fails with HTTP 400 and costs lethal SAM firing time! Also use `POST /mission/save {"name": ...}` (not `path`), `POST /units/{id}/weapon_status` (not `/roe`), and `POST /mission/popups/ack` with `action`/`allow_choice`/`validate_only` (not `index`).
   - **Verify Damage Honestly**: Never assume a vanished missile track was intercepted — check `GET /mission/events` (deduplicated by `(time, text)` or `seq`, **never** `index > last`) AND own-ship `damagePercent`, `fireCount`, `floodingPercent`, `isSinking`, `immobile`, and `orderText` (`"Drifting"`).
   - Auto-acknowledge informational popups during ordinary play with `POST /mission/popups/ack {"action": "auto"}`. Stop for player choices, result messages and debriefs.
3. **Verify Every Order & Objective Ordering**:
   - Verify `GET /ping` returns `build.staleDll == false`. Record the starting ship roster and damage. Refresh IDs and the roster after a load, a change in `worldGeneration`, or a reset of `missionSeconds`.
   - Recheck a missing ship at `GET /units/{id}` using its previously recorded own ID. Report confirmed losses separately from unresolved disappearances. A missing ship has no current health reading. Aircraft can disappear normally on landing.
   - Read **all** main and optional objectives at mission start! Whenever an optional objective specifies *"before completing X"* (e.g., UK04 sinking blockade runners and destroying the observation post before completing the Goose Green gun strike), strictly complete the optional objectives first so the main objective does not end the mission prematurely.
   - **Independent Single-Jet Control (No Welded Formations)**: Launch aircraft individually (`launch_count: 1`) **or** immediately detach every wingman on takeoff (`POST /units/{id}/detach {}`, `POST /formations/edit {"action": "break", "unit_id": id}`, or `move {"clear": true, "detach": true}`). Assign **1 armed fighter per distinct bandit** (preventing idle wingmen and friendly-fire AIM-9L hits), and recall Winchester/Bingo jets individually without dragging their partner off station.
   - Remember that `POST /units/{id}/move` and `course` append waypoints unless `"clear": true` is passed (or `POST /units/{id}/waypointClear {}` is called first).

## Linear-Campaign Setup via Bridge
When starting from the `linear-campaign` screen (or loading a campaign `.sav`):
1. `POST /campaign/load {"path": "UK04.sav"}` — load a campaign save from `Saves/campaigns`.
2. `GET /campaign/deployment` — inspect missions, deployment zone requirements/limits (`Ships: 0–3`, `2–2`, etc.), ship damage/conditions, and starting airborne slots.
3. Save the initial campaign under a unique name before editing. Use `POST /campaign/deploy` with an `assignments` map and leave `clear_first` off for incremental changes. Check `verified`, read the zone rosters back and confirm `canPlay`. Replacement stations have individual IDs even when the requested zone is `__replacement_screen`.
4. `POST /campaign/airborne {"mode": "auto"}` (or explicit `assignments`) — fill Starting Airborne Flights (e.g., `CAP 2/2`) from deployed carriers/airbases. Note that off-map mainland airbases cannot launch extra flights mid-mission — only pre-assigned `Starting Airborne Flights` spawn from them, whereas on-map carriers can launch and recover mid-mission.
5. `POST /campaign/save {"name": "UK04_deployed"}` (optional backup) -> `POST /campaign/play {}` to launch the mission. If an `"Unassigned Aircraft"` warning modal blocks `POST /campaign/play`, clear it via `POST /campaign/ack {"action": "launch_anyway", "eventName": "<EventName>"}`.

## Standard Mission Execution Workflow

### Phase 0 — Startup & Force Picture
1. Run the zero-cheat sitrep and carrier deck check:
   - [sp_ops.py](./scripts/sp_ops.py):
     ```bash
     python skills/seapower-tactical-play/scripts/sp_ops.py status
     python skills/seapower-tactical-play/scripts/sp_ops.py decks
     ```
2. Set own surface combatants to `weapon_status: "free"` (`formation: true`) and enable air-search radars on AAW pickets/escorts.
3. Keep high-value units (flagship/carriers) protected by inner-ring point-defense escorts and a forward AAW SAM picket (30–50 nm toward the threat axis) if available.

### Phase 1 — Air Superiority First
Defeat incoming enemy strike and fighter waves **before** launching vulnerable bombing packages:
- Launch CAP fighters (`AirToAir`) individually (`launch_count: 1`) or detach every wingman immediately after launch (`POST /units/{id}/detach {}`), then set `weapon_status: "free"`, `radar: true`, and `10,000–12,000 ft`.
- Never commit fighters outnumbered head-on into longer-range BVR enemies; pull bandits into friendly SAM envelopes and engage with numerical superiority.
- **Aspect-Aware BVR Missile Discipline**: Never omit `"ammo"` when engaging head-on with mixed BVR/rear-aspect fighters (e.g., `Mirage IIIEA` defaults to rear-aspect `fr_r550`, dragging jets into losing dogfights against all-aspect `AIM-9L` Sea Harriers). Explicitly specify all-aspect SARH ammo (`"ammo": "fr_r530em"`), use supersonic altitude/speed advantage (`Mach 2.2` / `28,000 ft`) for boom-and-zoom BVR & SAM/CAP decoy sweeps, avoid spam re-engage (which cancels SARH guidance), and consider delegating air combat to a fast dedicated fighter subagent.
- Assign **1 uncommitted armed fighter per distinct bandit** (avoid double-committing two fighters onto the same close target, which causes idle wingmen and friendly-fire AIM-9L hits).
- Use `POST /units/{id}/engage {"track_id": T, "allow_unknown": true}` immediately on fast-closing unknown air/missile threats, and `POST /units/{id}/identify {"track_id": T}` on slow/distant unknown air contacts outside weapon-release range.
- Immediately recall Winchester fighters (`weapon_status: "tight"` -> `ceasefire` -> `rtb` -> `altitude: 15000`–`35000`) individually so they never chase fleeing aircraft into Bingo Fuel or drag an armed wingman home.
- Monitor between decisions with [sp_tactical_watch.py](./scripts/sp_tactical_watch.py):
  ```bash
  python skills/seapower-tactical-play/scripts/sp_tactical_watch.py 45 --speed 2 --auto-cap --auto-shoot-fast-closers
  ```

### Phase 2 — High-Altitude Standoff Reconnaissance
- Search suspected enemy surface axes at `25,000–30,000 ft` for maximum radar horizon.
- **Hard Standoff Floor**: Stay **> 50–55 nm** from suspected long-range SAM escorts (e.g., Type 42 Sea Dart) at high altitude, and keep aircraft well clear of land-based SAM sites.
- Recall recon flights early at `35,000 ft` Mach 0.8 cruise once enemy surface coordinates are fixed.

### Phase 3 — One Massed Hi-Lo-Hi Stealth Strike Wave
Use [sp_strike_wave.py](./scripts/sp_strike_wave.py) to run a single saturated strike wave rather than piecemeal attacks:
1. **Close the Range**: Steam the carrier group toward the target axis (`waypointClear` + `move` + `telegraph: 5`) during launch prep and transit to shorten round-trip bomber distance.
2. **Launch Together, Detach & Configure EMCON Stealth**: Queue available strike aircraft (`POST /units/{carrier}/launch {"aircraft": "...", "loadout": "Strike", "launch_count": 1}` or `2` and detach wingmen). On takeoff, configure `Tight`, `Radar OFF`, `35,000–38,000 ft` (roughly half sea-level fuel burn), and independent routing (pass `--keep-formations` only if intentionally keeping welded pairs):
   ```bash
   python skills/seapower-tactical-play/scripts/sp_strike_wave.py config --units 3030,3089,3036,3128 --lat -48.95 --lon -60.10 --alt 38000
   ```
3. **Fuel-Safe Synchronization**: Never sprint trailing bombers at max throttle (`540+ kts` causes Bingo Fuel aborts after external tanks drop). Hold early flights at `380–400 kts` and let trailing flights catch up at cruise (`~459 kts`) or rally briefly at `55–65 nm` standoff:
   ```bash
   python skills/seapower-tactical-play/scripts/sp_strike_wave.py sync --leaders 4985,4991,5090,5176 --slow 380 --fast 459
   ```
4. **Steep Dive Outside SAM Horizon (or Wave-Skim Below SAM Floors)**: Once bunched within `~6 nm` at `55–60 nm` from target (refreshing tracks via a brief high-alt standoff radar ping if needed), kill radars and execute a steep `360 kt` dive to **`100 ft`** so all bombers are wave-skimming before crossing `45 nm`. When facing tight SAM altitude floors, pass **`--wave-skim`** so `height_state: "VeryLow"` is sent **without** overriding `altitude: 100` — letting strike jets (e.g., `A-4Q`) skim at `~16 ft`, below Sea Dart (`50 ft`), Sea Cat (`35 ft`), and Sea Wolf (`30 ft`) `MinAttackAltitude` floors until final bomb release (`200 ft`):
   ```bash
   python skills/seapower-tactical-play/scripts/sp_strike_wave.py dive --leaders 4985,4991,5090,5176 --lat -48.35 --lon -61.23 --wave-skim --dash-speed 520 --attack-range 20
   ```
5. **Radar-Less Attackers, Multi-Azimuth Saturation & Safe Egress (at `x1`)**:
   - Check whether bombers carry onboard radar (e.g., `A-4Q` has visual cockpit only — zero radar); pair radar-less attackers with high-altitude standoff recon (`S-2E` Trackers at `24,000–30,000 ft`, staying `> 50 nm` outside Sea Dart) to supply the live target track while filtering self-echo tracks of own aircraft.
   - Prefer the lighter-defended carrier first (`HMS Hermes` carries only `16×` Sea Cat Mk 2 vs `HMS Invincible` Sea Dart + `HMS Brilliant` Sea Wolf) and split bombers into a synchronized multi-azimuth crescent (NW/N/NE) rather than flying single-file over a Sea Wolf escort.
   - Turn 1–2 lead radars ON at `~18 nm` (for radar-equipped strikers), wait for `side == "Enemy"` VID, then issue simultaneous `POST /units/{id}/engage {"track_id": T, "ammo": "<bomb>", "salvo": 3}` splitting mass across the primary target (e.g., 4–5 bombers on carrier) and escorts (2 bombers each).
   - **Never auto-RTB or climb prematurely**: Verify bombs are actually expended in `GET /units/{id}/ammo` (`data["ammo"]`), stay low (`VeryLow` / `100–250 ft`) until `25+ nm` clear of surviving SAM ships, watch for pursuing enemy CAP during post-drop egress, and then climb to `35,000–38,000 ft` cruise RTB:
     ```bash
     python skills/seapower-tactical-play/scripts/sp_strike_wave.py rtb-clear --units 4985,5042,5079 --alt 38000 --speed 459
     ```

### Phase 3B — Standoff Helicopter ASW & Solo-Ship Littoral Transit (Optional SSK Hunting)
When a destroyer/frigate must transit a submarine-threatened chokepoint:
1. **Pick the Right ASW Aviation Platform**: Prefer a ship with an **active-sonobuoy + dipping-sonar helicopter** (e.g., *HMS Glamorgan* + **Wessex HAS.3**) over a ship with blind Lynx HAS.2 helicopters when hunting quiet diesel-electric submarines (`Type 209`) that outrange hull sonar with wire-guided torpedoes.
2. **Hold the Ship Outside Torpedo Range**: Keep the surface ship `15–20+ nm` clear of suspected SSK narrows at low quiet speed (`2–6 kts`) while the helicopter hunts; use `POST /units/{ship}/attack` (not `engage`) for Exocet/gun strikes on enemy shipping so the ship stays strictly on mine-clear waypoints.
3. **Unmask Aft SAM Launchers Early**: For aft-mounted SAM ships (e.g., County-class `GWS-1` Sea Slug, `6–18 nm`), pre-turn broadside (`~90°` off the threat axis) at `22–25 kts` before inbound aircraft reach `18 nm` and engage immediately with `salvo: 2, allow_unknown: true`.
4. **Sonobuoy + Dipping Sonar Kill Loop**: Route the helicopter clear of coastal 35 mm AAA, drop active `usn_ssq-47` buoys with `"strategy": "direct"` across the narrows, and call `POST /units/{helo}/dip_sonar {"lat": ..., "lon": ..., "clear_existing": true}`. Engage **live `fresh: true`** submarine fixes from **`0.8–2.0 nm`** at `~200 ft` (`salvo: 2`, `allow_unknown: true`) to avoid `Target too close` circling. If the first drop misses, lay fresh active buoys over the classified contact and cycle the helicopter back to rearm (~15–20 min deck servicing).

### Phase 4 — Recovery & Objective Completion
- Recover airborne aircraft safely before steaming far away.
- For off-map campaign aircraft without a physical carrier/airfield (`homeBaseId == null`, e.g., land-based strike/MPA flights operating from Return Zones), inspect `GET /mission` (`recoveryPoints`) or `GET /mission/zones` (`recoveryPoints` and authored `mapZones`), and `GET /units/{id}` (`homeBaseId`, `virtualRecovery`). Recall them via `POST /units/{id}/rtb {}` (automatically uses their assigned `VirtualRecovery` point or nearest allowed off-map Return Zone), `POST /units/{id}/rtb {"recovery_point": "<id_or_label>"}`, or preview with `{"validate_only": true}`.
- Verify exact coordinates and radius of any withdrawal/exit zone (`GET /mission/zones` -> `mapZones`) so the flagship sails straight into the zone center (`waypointClear` + `move` + `telegraph: 5`).
- Treat `missionStatus=Victory` alone as provisional. In UK01 the game can award victory while the optional Santa Fe search still has an hour of simulation time left. If the clock is running and no dialog is open, continue toward remaining objectives. Preserve manual pauses.
- Inspect `GET /mission` and `GET /mission/popups` together. For a result choice, read `actionMessage` and `secondaryActionMessage` and choose the labeled **Exit mission** action when ready. Button order can vary.
- Once `debriefOpen=true`, read the After Action Report with `sp_mission_debrief` or `python -X utf8 scripts/sp_ops.py debrief` from this skill's folder, even if `missionEnded=false`. Record the final outcome, score, objectives and losses. Distinguish damaged units from destroyed units and report incomplete objectives separately. A read leaves the report open.
- When ready to leave, run `python scripts/sp_ops.py exit-debrief` once. The command verifies the scene change. Check the new campaign autosave separately before advancing.
- For UK06, follow the [San Carlos Water checklist](./references/uk06.md) to distinguish the score, flagship condition and campaign losses.

## Multi-Agent Command Architecture (Optional for Complex Missions)

For carrier-group or multi-front missions where simultaneous CAP, deck ops, SAM defense, and shore bombardment benefit from parallel control, split command across a hierarchy of agents:

- **Main Agent — Task Force Commander** (strong reasoning model, e.g. Neon / Pro): owns mission strategy, campaign deployment, ROE, objective sequencing, briefing/debrief decisions, and **sole authority to raise time compression**.
- **Naval Aviation Commander** (fast model, e.g. Gemini 4 Helium / Flash): owns carrier flight decks (including unblocking frozen pre-staged `PendingLaunchTask`s), launching and detaching every jet for individual control (`POST /units/{id}/detach {}` or `move {"clear": true, "detach": true}`), 1-to-1 CAP bandit assignment, recon altitude safety (`> 13,000 ft` above unscouted 35 mm Skyguard/SA-7 sites), strike timing, and individual Winchester/Bingo RTB.
- **Surface Fleet / AAW & NGFS Commander** (fast model, e.g. Gemini 4 Helium / Flash): owns surface positioning, tight Sea Wolf/Sea Dart umbrellas (`< 1 nm` around NGFS ships against shore-launched ITB Exocets), `Weapons Free` + `append: true` SAM defense (never `ceasefire` under missile fire), and multi-ship 4.5" shore bombardment allocation (`1 ship per distinct land track`).
- *(Optional)* **ASW / Submarine Commander** (fast model): spawn only on submarine-threat missions (e.g. UK04A / UK05).

**Bridge Concurrency Guardrails**:
1. **Disjoint unit-ID ownership**: assign explicit unit IDs to each subagent so two commanders never issue orders to the same hull or aircraft.
2. **Asymmetric time control**: any subagent may drop `POST /time` to `x1` immediately on inbound air/missile threats, new contacts, or damage; **only** the Main Agent may raise compression back above `x1`.

## Compaction-Safe Battlefield Monitoring & Auto-Pause

Long missions can trigger orchestrator context compaction between tool turns, leaving an unpaused or time-accelerated fleet unattended. Protect the fleet using **either** the pre-written background watch script or a dedicated Helium watcher subagent:

1. **Option A — Pre-written Background Watch Script (`scripts/sp_compaction_watch.py`)**:
   - Launch `sp_compaction_watch.py` in the background *before* unpausing or raising time compression:
     ```bash
     python skills/seapower-tactical-play/scripts/sp_compaction_watch.py watch --stale-seconds 25 --pause-on-urgent
     ```
   - Optionally bind the Antigravity conversation SQLite DB (`--conversation-id <ID>`, `--conversation-db <PATH>`, or `--auto-conversation` pinned once at startup) and/or a transcript log (`--watch-log <PATH>`).
   - Refresh the orchestrator heartbeat between turns so active orchestration does not trip staleness:
     ```bash
     python skills/seapower-tactical-play/scripts/sp_compaction_watch.py heartbeat --conversation-id <ID>
     ```
   - **Automatic Coordination with `sp_tactical_watch.py`**: While `sp_tactical_watch.py` runs in the foreground, it renews a PID-checked lease (`leaseUntil` + `activeWatchPid`) in the shared heartbeat file and refreshes `updatedAt` upon exiting (`--no-heartbeat` disables this). `sp_compaction_watch.py` suppresses compaction pauses during an active tactical-watch lease and pauses immediately (`POST /time {"paused": true, "compression": 1}`) if the orchestrator stalls or enters compaction between turns, or on urgent combat triggers (`--pause-on-urgent`: `OWN_LOSS`, `OWN_DAMAGE`, `POPUP_CHOICE`, `URGENT_EVENT`).
   - **Safety Guardrails**: `sp_compaction_watch.py` never sends `paused: false`, never overrides manual pauses/modals/debriefs, latches `pausedByWatcher` (re-arming only on post-pause orchestrator activity while unpaused), and records `pausedByWatcher`, `pauseReason`, `pausedAt`, and `missionSeconds` in the state/heartbeat JSON.

2. **Option B — Dedicated Helium Watcher Subagent**:
   - Spawn a fast Helium model subagent (e.g., `Gemini Helium (Medium)` / `flash`) dedicated to continuous supervision while the main orchestrator thinks or compacts.
   - Have the Helium subagent run `sp_compaction_watch.py` (or poll `GET /mission`, `GET /units` `mine == true`, `GET /tracks`, and `GET /mission/events` with read-only + `POST /time {"paused": true, "compression": 1}` pause authority) and immediately pause the game if the orchestrator stops sending heartbeats/responses during compaction or if urgent combat alerts appear.

## Isolated campaign batches

Use the [campaign batch guide](./references/campaign-batches.md) for PowerShell commands, native event numbers, checkpoint comparisons and interrupted-run recovery.

- Enable **reveal all units** only when the user requests it and only in a separate headless game copy. Verify the lab identity, run ID, process ID and mailbox before issuing commands. Keep saves, logs and monitor state apart from live play. Preserve native damage, losses, scoring, objectives and unlock rules.
- Start each candidate from a copy of the same campaign checkpoint. Record the attempt number, parent checkpoint, native debrief and resulting save. Check eligibility, losses, penalties, victory grade and score. Campaign attempts use the normal game random state. Carry the selected save forward. Keep timeouts, standalone scenarios and incomplete trials separate from campaign wins.
- For the original UK campaign, UK08 is `Mission25`. After its debrief, open the surrender, newspaper and final results events in order. Verify `IsComplete=True` in all four sections `[Mission25]` through `[Mission28]` of a fresh named campaign save. An unlocked event or a single victory flag is insufficient evidence of completion.

## References & Helpers

- **Bridge API Contract & Gotchas**: [references/bridge-api-notes.md](./references/bridge-api-notes.md) — exact payload schemas, waypoint/speed/altitude quirks, carrier/helicopter flight deck & ASW behavior, and PowerShell invocation rules.
- **Naval Aviation & Fleet Tactics Playbook**: [references/tactics-playbook.md](./references/tactics-playbook.md) — battle-tested lessons from Falklands UK03 (*Carriers at War*, 65/65), UK04 (*Raid on Goose Green*, 100%), UK04A (*The Deseado Trap*, 100/100), UK05 (*Falkland Sound*, 120/120 at 0% damage), UK07A (*Stanley Night Patrol*, 700/700), UK08 (*The Final Approach*, Victory at 0% new ship damage), and Argentina AR03 (*Carriers at War*, `HMS Hermes` sunk, 130.0 Victory at 0% fleet damage).
- **Executable Scripts**:
  - [scripts/sp_ops.py](./scripts/sp_ops.py) — player-view `status`, `decks`, `campaign`, informational popup `ack`, `watch`, read-only `debrief` and explicit `exit-debrief`.
  - [scripts/sp_tactical_watch.py](./scripts/sp_tactical_watch.py) — event-driven tactical watchdog with speed control, auto-drop to `x1` on threats, optional auto-CAP setup, and shared compaction-watch lease coordination.
  - [scripts/sp_compaction_watch.py](./scripts/sp_compaction_watch.py) — compaction-safe background auto-pause watcher (`heartbeat` + `watch`, DB/log/heartbeat detectors, optional `--pause-on-urgent` emergency guard).
  - [scripts/sp_strike_wave.py](./scripts/sp_strike_wave.py) — coordinated hi-lo-hi EMCON stealth strike rally, dive, and safe Winchester RTB helper.
