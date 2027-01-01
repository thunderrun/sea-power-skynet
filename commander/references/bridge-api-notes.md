# Sea Power Bridge API Operational Notes & Gotchas

Skynet 2 serves `http://127.0.0.1:19080` from Commander's `SeaPowerAi.PlayerBridge.dll`. The MCP tool names and the loopback address remain compatible with the original client.

## Commander in Skynet 2

- Check `GET /ping` for `engine=commander`, `broker=SeaPowerAi.Adapter.Core.SurfaceCommandBroker` and a matching build. Leave the in-game player AI off before issuing orders via MCP.
- Use `sp_commander_snapshot` or `GET /commander` for the native picture and `unit_ids` mapping. Refresh after reloads or objective changes. Look up opposing tracks in `/tracks`. Ordinary unit queries are limited to the controlled roster.
- A native `sp_commander_order` takes the current `context` and an `order` with an `actor_id` and numeric `kind`. The usual Skynet commands construct these envelopes for you. Keep the returned `command_id`. Read `sp_commander_feedback` and check the effect in a new observation. Never blindly replay a write after a timeout.
- The older operational notes below describe the client conventions. Native availability, ownership and the broker’s refusal take precedence. In private duels the referee disables desktop HTTP and sends separate player reports to each side.

## 1. Response Envelope, Unit Health & Event Polling Discipline
- Every HTTP JSON response uses the envelope:
  ```json
  {"cmd": 123, "ok": true, "data": { ... }}
  ```
  Always unwrap `resp["data"]` (do not read top-level `tracks` or `units`).
- Check `GET /ping` at startup. Verify `build.staleDll == false` and compare `build.stamp` with `build.onDiskStamp`.
- Prefer `GET /mission` → `missionSeconds` for the current session clock. On an older bridge, compare the time on a player track with the event log. The legacy `elapsedSeconds` can include earlier attempts. Verify the mission timer separately after loading a mid-mission save.
- Unit IDs and track IDs change whenever a save is loaded or a mission restarts — never hardcode IDs across sessions.
- **Track Filtering Traps (`GET /tracks`)**:
  - Player-visible contacts expose `trackStatus`, `displayPosture`, `displayName`, `name`, `shipName`, `nation`, `className` and `typeAbbreviation` as the game reveals them. An unidentified track can already have a hostile map symbol. Check both the contact and the event log before engaging.
  - Read `speedKts` and `courseDeg` (`headingDeg` is the same true course) from the map vector. It can include TMA or shared reports. A stopped contact has no course. Bearing-only, dormant and destroyed tracks have no live motion readout. `referenceUnitId`, `rangeNm` and `bearingDeg` use the selected own unit and the plotted position.
  - The panel supplies `altitudeFeet`, `altitudeMeters`, `depthFeet` or `depthBelowKeelFeet` as appropriate. `plottedAltitudeFeet` is the separate map estimate. `detectedBy` groups sensors and detection ages by observer. `emissions`, `signal` and `detectedSignatures` describe observed signals. Request `GET /tracks?view=contact` or `sp_tracks(full_candidates=true)` for the complete candidate list.
  - A track number alone does not establish allegiance. Keep friendly classifications from the player log. Older builds labeled allied UK06 transports and helicopters as Enemy. Treat conflicts as protected until resolved. The corrected bridge reports allied tracks as Friendly.
  - Passive bearing-only sonar contacts have `lat: null, lon: null`. Always guard distance functions against `None` before computing ranges!
  - Dead or cached land ghosts report `detectedTrackHasComponent: false` and `selfCached: true` on `GET /tracks` — filter those out when selecting live bombardment or strike targets (keep them only when inspecting historical plots).
  - Unclassified air/missile tracks whose `SourcedProperty<string>` `Class.Value` is empty return `observedClass: null` (rather than raw `SeaPower.SourcedProperty`1[...]`).
- **Own-Unit Damage, Fires, Flooding & Fuel (`GET /units` and `GET /units/{id}`)**:
  - Own units (`mine == true`) expose `integrityPercent`, `damagePercent`, `floodingPercent`, `fireCount`, `isSinking`, `immobile`, and `fuelPercent` on both `GET /units` and `GET /units/{id}`, plus full `damage` (`capsized`, `lastInflictedDamage`, `fires[]`, `systemsTotal`, `systemsDamaged`, `systemsDestroyed`, `damagedSystems[]`) and `fuel` (`currentFuelKg`, `maxFuelKg`, `enduranceSeconds`, `rangeKm`) objects on `GET /units/{id}`. (Foreign hulls keep all of these `null`.)
  - `fireCount` reports only **active** compartment fires (not pre-allocated compartment slot count). Always monitor `damagePercent > 0`, `fireCount > 0`, `floodingPercent > 0`, `isSinking`, `immobile`, and `orderText == "Drifting"` — never rely solely on `destroyed == true`, because a burning or crippled ship remains `destroyed: false` while afloat.
- **`GET /mission/events` Cursor & Rolling Buffer Trap (CRITICAL)**:
  - Native `EventLog` stores the **newest** alert at slot `0`. While `GET /mission/events` returns rows in chronological order (`oldest -> newest`), `row["index"]` is the native slot (`0 = newest`, increasing for older alerts!).
  - **NEVER** filter by `e["index"] > last_ev` (that skips every new alert after the first poll!) and **NEVER** slice by `len(ev) > seen` (breaks once the event log hits `limit=200`).
  - Because the native buffer is capped (`limit=200` newest alerts), long missions evict older combat hits — log deduplicated `(e["time"], e["text"])` events continuously during battle loops if a complete timeline is needed.
  - Always deduplicate using a `(e["time"], e["text"])` set or monotonic `e["seq"]`.

## 2. Time Compression & Popups
- **Exact Route**: `POST /time` accepts **only** `{"compression": <float>, "paused": <bool>}`.
  - Do **not** call `/time/compression`, `/time/scale`, `/time/pause`, or pass `"speed"` — those return 400/404.
  - Setting `"compression"` internally unpauses unless `"paused": true` is also sent.
- **Popups**:
  - Poll `GET /mission/popups` (`modalCount`, `briefingOpen`, `messagePaused`, `modals`).
  - `POST /mission/popups/ack` accepts **only** `action`, `allow_choice`, and `validate_only` — passing `{"index": 0}` returns `HTTP 400 unknown_field`.
  - Only auto-ack informational messages during active play. Inspect `missionStatus`, `missionEnded`, `debriefOpen` and all modal actions first. In UK06 the victory popup and debrief both appeared before the native end flag changed.
  - Leave end-of-mission debriefs and choice dialogs open for inspection.
- **After Action Report (`GET /mission/debrief`, MCP `sp_mission_debrief`)**
  - Older builds can expose `debriefOpen` on `/mission` without a debrief route. If the route is missing, update the bridge and restart Sea Power after reviewing the current report.
  - Read the open report with `python -X utf8 scripts/sp_ops.py debrief` from the skill folder. The CLI prints the response's `data` object as JSON. A closed report returns `debriefOpen=false` without report fields, even if a victory popup is visible. This request never opens or closes a report, dismisses a popup or changes game speed.
  - Use `missionResult` for the final grade (e.g. `DecisiveVictory`). The broader `missionStatus` can already say `Victory` during play. Read `missionScore`, `efficiencyPercent`, `neutralPenalty`, `survivorsRescued` and `objectives` from the same report.
  - Check `enemyLosses`, `playerUnits` and `alliedUnits` separately. A single row can represent multiple aircraft. Sum the `count` values for destroyed units and report damaged units separately. A hit in the event log alone cannot confirm a sinking.
- **Mission Recovery Points & Authored Map Zones (`GET /mission`, `GET /mission/zones`)**:
  - `GET /mission` includes `recoveryPoints` (always a JSON array `[]` when out of mission): each entry exposes `id`, `label`, `side`, `lat`, `lon`, `altitudeMeters`, `radiusNm`, `campaignAirbaseId`, and `allowedForPlayer`. Filtered to the player's taskforce (`allowedForPlayer == true`) unless `IntelRevealEnabled` is active.
  - Recheck `GET /mission/zones` or `python -X utf8 commander/scripts/sp_ops.py zones` whenever objectives change. `mapZones` includes deployment, patrol and spawn zones plus visible `MissionArea` circles that can appear during play. Use the objective `label`, center `lat` and `lon`, and `radiusNm` for withdrawal. Polygon zones use `points[]`. Live markers have no deployment permissions. `mapPoints` lists visible point markers separately. `recoveryPoints` contains aircraft return zones.

## 3. Movement, Waypoints, and Surface Steering
- **`move`, `course`, and `speed` Atomic Clear & Detach**:
  - `POST /units/{id}/move {"lat": ..., "lon": ..., "height_state": "NoChange"|"VeryLow"|"Low"|..., "clear": true, "detach": true}`
  - `POST /units/{id}/course {"degrees": ..., "nm": ..., "clear": true, "detach": true}`
  - `POST /units/{id}/speed {"knots": ..., "detach": true}`
  - Without `"clear": true`, `move`/`course` append behind existing waypoints (so the unit keeps following its old heading until that waypoint finishes). Without `"detach": true`, ordering a wingman fights `In Formation`.
- **Standalone Detach & Formation Edits**:
  - `POST /units/{id}/detach {}` (MCP: `sp_detach`) fully leaves the formation (`LeaveFormation` / `DetachUnit`, returning both `followingFormationAfter` and `inFormationAfter`) even if the unit already acts independently, lifting `MaxFormationSpeed` caps on leaders and wingmen.
  - `POST /formations/edit` supports `"action": "break" | "rejoin" | "swap_leader" | "move_station" | "set_spacing"` (using `"unit_id"`) for deliberate formation restructuring.
  - `move`, `course`, and `speed` do **not** accept `"formation": true` (returns 400 `unknown_field`). Send formation-wide moves to the leader (`formationLeader: true`), or detach units individually first.
- **Ship Speed & Torpedo Evasion Steering**:
  - `POST /units/{id}/telegraph {"telegraph": 5}` (notches `-1..5`) reliably commands Flank speed on ship formations.
  - Frozen `PendingLaunchTask` (`Ready to Launch` helicopters) and active waypoints can cap surface ships at `Full` (`~20 kt`) even at `telegraph: 5`; clear them with `POST /units/{id}/abort {"all": true}` + `POST /units/{id}/waypointClear {}` + `POST /units/{id}/heading` + `telegraph: 5` + `speed` when true Flank speed is needed.
  - `POST /units/{id}/heading` sets rudder only and can be overridden by active mission waypoints during torpedo evasion. Always use `POST /units/{id}/waypointClear {}` + `POST /units/{id}/move` for immediate evasive turns.
  - Carriers/destroyers temporarily slow down (~6 kts) during `Performing Air Ops` (launch/recovery) and resume commanded speed afterward.

## 4. Aircraft Altitude & Speed
- **Altitude (`POST /units/{id}/altitude`)**:
  - Accepts `{"feet": N, "formation": true}` or `{"meters": M, "formation": true}` (converted internally via `SeaPower.Utils.heightInFeetToUnity` / `heightInMeterToUnity`).
  - For persisting altitude into existing waypoints, `POST /units/{id}/vertical {"mode": "preset_height", "preset": P, "update_waypoints": true}` is also available (`GET /units/{id}/vertical` lists each preset's exact `feet`/`meters`).
  - Watch out for `move` with `height_state: "Low"` (drops Sea Harriers to ~50–200 ft) vs `height_state: "VeryLow"` (ideal for wave-top stealth strike ingress) vs `"NoChange"`. Calling `move(..., height_state="VeryLow")` **without** a subsequent `POST /units/{id}/altitude {"feet": 100}` keeps aircraft wave-skimming at **`~16 ft`** (below `30–50 ft` SAM `MinAttackAltitude` floors).
- **Speed (`POST /units/{id}/speed`)**:
  - Accepts `{"knots": K}` (`0..2500` kts for aircraft, `-10..80` kts for ships/subs).
  - Calling `move` resets an aircraft's speed to its default cruise speed (e.g., ~459 kts at altitude). Always send `speed` **after** `move`.
  - Very low airspeeds at high altitude (e.g., `360 kts` at `38,000 ft`) may be clamped back to cruise by the flight model; `380–400 kts` holds reliably on Sea Harriers at `38,000 ft`.

## 5. Sensors, ROE, Identify, Engage, and Exact Field Names
- **Sensor & Quantity Field Cheat Sheet (Avoid HTTP 400 Traps!)**:
  - `emcon`, `radar`, `sonar`: `{"on": true|false}` (**not** `enabled` or `emcon`). `POST /units/{id}/radar {"on": true}` clears local EMCON on that unit (without affecting formation mates) and syncs the UI radar flags; `GET /units/{id}` exposes actual hardware **`radarsOn`** (`true`/`false`/`null`) alongside `emcon`.
  - `radars` (per-role control): `POST /units/{id}/radars {"role": "air"|"surface"|"all", "state": "on"|"off"|"toggle", "formation": false}`.
  - `engage`: `{"track_id": T, "ammo": "...", "salvo": N, "allow_unknown": true, "append": true}` (**`salvo`**, **not** `shots`!).
  - `attack` (identified `objectId`): `{"target": objId, "ammo": "...", "shots": N}` (**`shots`**, **not** `salvo`!).
  - `fire` (position fire): `{"lat": ..., "lon": ..., "ammo": "...", "shots": N}`.
  - `sonobuoy`: `{"lat": ..., "lon": ..., "ammo": "usn_ssq-47", "count": N, "strategy": "direct"}` (**`count`**).
  - `launch`: `{"aircraft": "...", "loadout": "...", "launch_count": N}` (**`launch_count`**).
- **`attack` vs `engage` on Surface Ships**:
  - `POST /units/{ship}/attack {"target": objId, "ammo": "fr_mm-38", "shots": 1}` fires standoff anti-ship missiles/guns **without** pulling a surface ship off its pre-plotted safe/mine-clear waypoints.
  - `POST /units/{ship}/engage` on a surface ship queues an `EngageTask` that may turn/circle the ship to unmask launchers (useful for SAM defense, e.g., unmasking aft Sea Slug launchers, but always restore safe waypoints via `waypointClear` + `move` afterward!).
- **Weapon Status**: `POST /units/{id}/weapon_status {"status": "free"|"tight"|"hold", "formation": true}` (**NOT** `POST /units/{id}/roe`, which returns `HTTP 500 unknown unit command: roe`).
  - There is **no** `GET /units/{id}/sensors` or `GET /units/{id}/aircraft` route (`HTTP 405 Method Not Allowed`) — read `radarsOn`/`emcon` from `GET /units/{id}` and deck inventory from `GET /units/{id}/deck` or `GET /units/{id}/decktasks`.
  - Disengaging a `Weapons Free` fighter requires setting `"status": "tight"` **first**, then `POST /units/{id}/ceasefire {}`, then `rtb`/`move`. Calling `ceasefire` while still `Weapons Free` lets the AI immediately re-engage nearby hostiles.
- **Visual Identification (`POST /units/{id}/identify`)**:
  - Accepts `{"track_id": 7017}` even when `side == "Unknown"` and `identified == false`.
  - On fixed-wing aircraft, sets native `_ai._objectToIdentify` and clears non-guiding attack tasks.
- **UI-Style Engage (`POST /units/{id}/engage`)**:
  - Accepts `{"track_id": 7052, "ammo": "rn_mk13_1000lb", "ammo_type": "...", "salvo": 3, "formation": true, "append": true, "allow_unknown": true}`.
  - Fixed-wing aircraft auto-pick default ammo if omitted, auto-detach solo wingmen unless `formation: true`, and queue native `InsertEngageTask` (`MoveToEngage`, `LowLevelIngress`, 30mm `Performing Pursuit`).
  - **Fast-closing unknown air/missile threats**: pass `"allow_unknown": true` so CAP and SAM ships shoot immediately without waiting for visual ID.
  - **Terminal SAM missile defense**: pass `"append": true` and **NEVER** call `POST /units/{id}/ceasefire` on a SAM ship while enemy missiles are inbound — `ceasefire` interrupts active terminal SAM intercepts.
  - Hard-blocks self/friendly even with `force: true`.
  - Refuses already-destroyed targets with `{"ok": false, "error": {"code": "refused", "message": "target is already destroyed"}}` — a clean zero-cheat confirmation that a previously engaged ship or gun emplacement is destroyed.
- **Ammo Readback (`GET /units/{id}/ammo`)**:
  - Returns a flat map at `data["ammo"]`, e.g. `{"rn_mk13_1000lb": 3, "rn_cal_30mm": 260, "rn_tank_230_frs": 2}`.
  - **Bug Trap**: Do **not** assume `data["weapons"]` exists — checking an empty default list will falsely read `0 bombs` and abort an armed strike!

## 6. Carrier Flight Deck Operations
- **Inspect Deck**: `GET /units/{carrier}/deck` gives exact `fileName` (e.g. `rn_frs1`), ready `number`, and available `loadouts`; `GET /units/{carrier}/decktasks` shows `Preparing to Launch`, `Ready to Launch`, `Launching`, `Landing`, `RTB`, and `Servicing` (`CoolDownTask`) with remaining countdowns in `info`.
- **Launch**: `POST /units/{carrier}/launch {"aircraft": "rn_frs1", "loadout": "Strike", "launch_count": 1}` (field is `launch_count`, **not** `count`). The bridge resolves exact `fileName` or unique `displayName` (e.g. `"FRS.1"` -> `"rn_frs1"`, returned in `aircraftResolved`), and on failure reports `availableAircraft` plus `pendingLaunchTasks` so frozen pre-staged deck tasks are obvious.
  - Launches are asynchronous (`confirmation: "submitted"`); poll `GET /units` for newly spawned airborne aircraft.
- **Recall / RTB (`POST /units/{id}/rtb` & `GET /units/{id}`)**:
  - `GET /units/{id}` exposes `homeBaseId` (numeric ID or `null`) and `virtualRecovery` (`null` for non-air units or when redacted/foreign): `{pointId, available, returning, physicalHomeAssigned, hasDestination, distanceKm, point}` where `point` has `{id, label, side, lat, lon, radiusNm}` or `null`.
  - `POST /units/{aircraft}/rtb {}` is much more reliable than `POST /units/{carrier}/recover` for recalling individual aircraft, and works for both physical home bases and off-map Return Zones:
    - **Physical home base (`homeBase != null`)**: preserves physical RTB (`recoveryMode: "physical"`, `homeBase: <id>`). Passing `"recovery_point"` when a physical home base is assigned returns `409 physical_home_base_assigned`.
    - **Off-map Return Zone fallback (`homeBase == null` on `Aircraft`/`Helicopter`)**: `POST /units/{id}/rtb {}` (empty JSON body) invokes native `VirtualAircraftRecovery` via `setOrder(Order.Type.ReturnToBase, null, true)` using `vr.Point` if already assigned, or the nearest allowed `AircraftRecoveryPoint` (`recoveryMode: "virtual_recovery"`, `homeBase: null`, `recoveryPoint`, `recoveryLabel`, `recoveryLat`, `recoveryLon`, `recoveryRadiusNm`, `returning: true`).
    - Optional `{"recovery_point": "<id or label>"}` selects a specific allowed recovery point (`404 recovery_point_not_found` if unmatched/disallowed).
    - Optional `{"validate_only": true}` previews `recoveryMode` and target coordinates without mutating `VirtualRecovery.PointId` or issuing `setOrder`.
    - Returns `409 no_home_base` for non-air units or when no allowed recovery point exists, and `409 rtb_refused` if the aircraft is not airborne, intact, and under control (`_isInFlight`), or if native `VirtualRecovery.Begin()` does not engage (`returning == false`).
  - Once an aircraft enters a physical carrier landing pattern (`currentWaypoint: "CircuitWaypoint_0"`), `controllable` becomes `false` and `_isInFlight` becomes `false`, so `engage` will refuse it.
- **Abort Pre-Staged `Ready to Launch` Tasks**: Campaign missions often start with pre-staged aircraft or shipborne helicopters in `PendingLaunchTask` (`label: "Ready to Launch"`, negative `duration`) that sit frozen on deck, causing `deck.airgroupOnBoard[].number` to read `0` and `POST /units/{id}/launch` to refuse. Calling `POST /units/{ship}/abort {"all": true}` (or `{"task": "<uid>"}`) clears the frozen task so `POST /units/{ship}/launch` launches cleanly with your chosen loadout.
- **Helicopter Takeoff Control & Post-Landing Rearm Cooldown**:
  - Newly launched helicopters take ~60 s game time after spawn before `hasControl == true` and gain control at low hover altitude (`~25–30 ft`, so poll `hasControl == true`, not `altitude > 120`).
  - After a helicopter recovers on a destroyer/frigate flight deck, hangar refueling/rearming takes ~15–20 min game time before `POST /units/{ship}/launch` accepts a relaunch (until ready, `launch` returns `ok: false`; inspect `GET /units/{ship}/decktasks` for servicing countdowns).
- **Helicopter ASW Endpoints (`sonobuoy`, `dip_sonar`, Mk 46 Release)**:
  - **Sonobuoys (`POST /units/{helo}/sonobuoy`)**: Always use `"strategy": "direct"` when flying the helicopter over the desired drop point (`"strategy": "order"` frequently returns `HTTP 409 order_refused` on helicopters via `SetAttackAtWaypointTask` even when `validate_only: true` passes).
  - **Dipping Sonar (`POST /units/{helo}/dip_sonar`)**: `{"lat": ..., "lon": ..., "clear_existing": true}` flies the helicopter to the spot, descends to ~25–40 ft hover, and deploys the transducer automatically.
  - **Airborne Mk 46 Torpedo Envelope (`usn_mk46_air`)**: Enforces `0.5–5.0 nm` release range (`Target too close` if `< 0.5 nm`). Engage **live `fresh: true`** submarine fixes from **`0.8–2.0 nm`** at `~200 ft` (`POST /units/{helo}/engage {"track_id": T, "ammo": "usn_mk46_air", "salvo": 2, "allow_unknown": true}`) rather than hovering directly on top of a stale track.

## 7. Linear-Campaign Deployment Endpoints
- `GET /campaign/deployment`: Read active `linear-campaign` missions, selected mission readiness (`canPlay`, `playBlockReason`), deployment zones (IDs, labels, ship min/max limits, assigned ships), task forces & ship conditions, and starting airborne slots + eligible aircraft/sources.
- `POST /campaign/repair` and `POST /campaign/rearm` take one exact `instanceId` or unique hull name in `ship`. Preview with `{"ship":"General Belgrano C-4","validate_only":true}`. Omitting the flag dispatches and confirms the native order. Check `executed` and `verified`, the new order's `ready` date if present, then the updated roster and mission readiness. Both services can set `isUnderRepair` and `serviceCountdown` for the selected mission. See [campaign service](../README.md#campaign-repairs-and-rearming).
- `POST /campaign/deploy`: Assign ships by hull name (`"Sheffield D80"`) or `instanceId` to zones (`{"clear_first": true, "assignments": {"Sheffield D80": "Radar Picket Deploy Zone", ...}}`), or use `{"mode": "auto"}` / `{"mode": "reset"}`. Verifies every ship landed in its target zone.
- `POST /campaign/airborne`: Configure Starting Airborne Flights (`{"mode": "auto"}`, `{"mode": "clear"}`, or explicit `assignments` array). Run **after** deploying carriers/airbases so eligible aircraft sources exist.
- `POST /campaign/select`, `POST /campaign/save`, `POST /campaign/load`, `POST /campaign/play`: Select timeline events, save/load `.sav` files under `Saves/campaigns/`, and launch the selected mission once `canPlay == true`.
- `POST /campaign/ack`: Clear `"Unassigned Aircraft"` warning modals that block `POST /campaign/play` via `{"action": "launch_anyway", "eventName": "<EventName>"}`.
- **Background Scene Support (`20261219T105900Z`+)**: Campaign deployment, airborne, save, and play endpoints work whenever `LinearCampaignMapViewModel` is active, even if `scene == "background"`.

## 8. Submarine Operations, Wire-Guided Torpedoes & Countermeasures
- **Submarine Telemetry (`GET /units/{id}/sub`)**:
  - `depthFeet` is immersion. `depthBelowKeelFeet` is water beneath the keel. Both appear in the `sub` object, `/vertical` and own submarine rows. Surface ships also have `depthBelowKeelFeet`. `altitudeFeet` is signed and negative underwater.
  - Exposes `altitude`, `cavitationOnsetKts`, `cavitationForbidden`, `isCavitating`, `noise`, `wiresInUse`, `hasFreeWire`, `wireSpeedLimitKnots`, `currentPresetDepth`, and `raisedMastsCount`.
  - Use `GET /units/{id}/vertical` to read the hull's exact `presetDepthsFeet` (`0..6`) and `POST /units/{id}/vertical {"mode": "preset_depth", "preset": P, "update_waypoints": true}` to dive safely. Avoid raw `mode: "depth"` near or above crush depth.
- **Wire-Guided Torpedo Speed Cap & Cutting Wires (`POST /units/{id}/cut_wires`)**:
  - Firing wire-guided torpedoes (e.g. `rn_mark24_mod1` Tigerfish) enforces a `10 kt` speed cap (`wireSpeedLimitKnots: 10.0`) while wires remain connected, preventing high-speed torpedo evasion.
  - Call `POST /units/{id}/cut_wires {}` immediately after launch to invoke `SeaPower.Submarine.CutAllTorpedoWires()`, releasing the speed limit (`wiresInUse -> 0`, `wireSpeedLimitKnots -> null`) so the submarine can sprint at max non-cavitating speed (`cavitationOnsetKts - 1 kt`) while the torpedoes continue homing autonomously.
- **Cavitation Override (`POST /units/{id}/cavitation`)**:
  - Accepts `{"forbidden": true|false}` (maps to `Submarine.CavitationForbidden.Value`) to toggle automatic cavitation speed limiting.
- **Manual Noisemaker Deployment (`POST /units/{id}/countermeasures`)**:
  - Player submarines do **not** reliably auto-deploy noisemakers against incoming torpedoes; drop them explicitly via `POST /units/{id}/countermeasures {"kind": "noisemaker", "ammo": "wp_noisemaker"}` when a hostile torpedo closes `< 0.7 nm`.
- **Torpedo Tube Launch Depth**:
  - Submarines climbing from deep water (`~400 ft`) automatically ascend toward max tube launch depth (`~250–340 ft`) to fire torpedoes. Factor this delay into snap shots and cut wires once tubes report empty (`ammo` decremented / `wiresInUse >= salvo`).

## 9. Save/Load, In-Mission Reload & Windows Shell Tips
- `POST /mission/save {"name": "my_save"}` (**NOT** `{"path": ...}`, which returns `HTTP 400`) automatically appends `.sav` so `POST /mission/load` can reload it directly.
- **Loading a named `.sav` mid-mission**: Call `POST /mission/load {"path": "my_save.sav", "force": true}` (refused without `"force": true` while a mission is running). Loading mid-mission resets `missionSeconds` to `0.0` while preserving saved game state — refresh unit/track IDs afterward.
- **In-mission restart** uses `POST /mission/load {"reload": true}`. Refresh IDs and capture starting damage again. Campaign ships can enter a mission already damaged.
- **Campaign Load Guard & `exit_to_menu` Scene**: `POST /campaign/load` refuses while `scene == "mission"` (even with `force: true`) to avoid wedging Unity into an empty scene; exit first via `POST /mission/load {"exit_to_menu": true}` (which unloads `"mission"` onto `"background"`) or restart in place via `POST /mission/load {"reload": true}`.
- **High compression** belongs inside a monitored `try` block. In `finally`, reread the game state and reduce speed to `x1` only if play is still running. Leave manual pauses, player choices and result screens untouched.
- **Discrete Time Compression Steps (CRITICAL)**: Sea Power's native `GameTime.SetTimeCompression(c)` only accepts exact discrete values **`1, 2, 5, 10, 20, 50, 100`** — passing non-standard values like `15` does **NOT** snap and silently stays at `x1`! In addition, Sea Power automatically drops compression back to `x1` on sonobuoy/contact events, so long transit loops must re-assert a valid discrete compression after verifying no urgent threats exist.
- **Windows PowerShell (`pwsh`)**: Double-quoted `python -c "... {...} ..."` fails when Python dict/f-string braces are parsed as PowerShell script blocks. Always run `.py` script files or pipe via single-quoted here-string:
  ```powershell
  @'
  import urllib.request
  print(urllib.request.urlopen("http://127.0.0.1:19080/ping").read().decode())
  '@ | python -
  ```
