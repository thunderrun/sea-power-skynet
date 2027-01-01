# Commander review: prompts and native tools

This is a readable summary of the companion’s role and tool behavior. Examples use illustrative in-game coordinates and IDs. The connected bridge determines which capabilities are available in a match.

## Role prompts

- **Theater** owns assignment rosters and flight decks, and assigns or releases whole native formations. It chooses each new task group’s specialty (`fleet`, `strike`, or `submarine`) and leaves maneuver plans and formation handling for assigned units to their task commanders. A `delegate_analysis` worker uses Theater’s model settings and returns its result to the commander who requested it.
- **Task commanders** come in three specialties — **Fleet** (general surface, air defense/CAP, ASW, escorts, patrols, and mixed tasks), **Strike** (offensive air/missile strike packages, SEAD/jamming, and dedicated escorts), and **Submarine** (submarine stealth, thermal-layer positioning, passive triangulation, and evasion). Each specialty receives domain-focused instructions and can use Fleet’s model and cadence or its own overrides and additional instructions. Task commanders handle native detachments, maneuvering, and waypoint plans for assigned units, plan exits with attacks, and use `release_units` to return whole native formations to Theater with a handoff.

Theater reviews the mission every **five real-world minutes** by default. Task commanders respond to events, directives and assignments. Each placed input restarts the task’s idle timer (default **ten real-world minutes**). After two consecutive quiet idle reviews, the wait increases, up to twenty minutes for the default profile. A state-changing tool call in any round restores the base interval, even if the commander finishes with a read and a short reply. On first sync the built-ins and legacy **Default** profile move from the former two-minute Fleet interval to ten minutes. Explicit specialty overrides and frozen match settings stay unchanged.

Plain intermediate arrivals batch into the next automatic notice unless the commander requests `wake_on_arrival` on that leg. Waypoint actions and route outcomes can wake the current owner while the native route continues.

Both sides get Sea Power’s missile, SAM, torpedo and gunfire warnings, even without a plotted contact. Pending warnings follow a live unit to its current commander, including Theater for unassigned units. Confirmed destruction retires the unit’s pending warnings and preserves the loss report. A busy commander gets an urgent warning at the next model boundary; an ongoing model call or native order can finish. Fresh warnings received while preparing opening orders can wake Theater before its first routine review. Torpedoes have the same priority as missiles and a separate cooldown. The ordinary `closing_threat` contact notices remain separate. Recordings retain the event time, prompt admission and queued placement separately.

Theater hears global contact changes and batches comparable repeated air notices. Task commanders follow tracks in their plans. For other hostile tracks, `contact_became_relevant` carries the side's plot at the observation time and the reasons for the wake: an assigned unit's fresh visual detection, a stocked weapon's applicable reference range, a closing threat, or possible armament documented for an identified class. A fresh fix entering 120% of the nominal range qualifies regardless of which friendly sensor supplied it. The listed own weapon is the longest documented applicable one on that actor. A nominal range is neither a live engagement preview nor confirmation of an opposing loadout. Other contacts remain on the shared plot. Theater can wake a group for a decision it might miss locally.

**Source:** [role prompts](../companion/host/commander-prompts.ts), [scheduler defaults](../companion/shared/settings.ts#L35).

## Reading the picture

| Tool | When to use it |
| --- | --- |
| `read_changes` | Pass the last complete report’s positive integer `snapshot_sequence` as `since`. Omit it to recover a baseline. Each conversation has its own cursor. Scoped `event_context` leaves it unchanged. A non-urgent task event refreshes the wider picture if its last complete report is at least five simulated minutes old. |
| `read_report` | Inspect the full current side picture, or select `actor_ids` and/or a `section` (`summary`, `movement`, `formation`, `deck`). Scoped reads leave the conversation’s full-report cursor alone. |
| `read_fuel_range` | Pass `actor_ids` (1–16 unique aircraft or helicopter IDs from your side’s report) to inspect the stock range rings from one observation. Leaves the report cursor alone. |
| `lookup_reference` | Read the game’s encyclopedia for nominal equipment capabilities. Pass a game name or `reference_id` in `query` (with optional `kind` for names), and optional `section`. |
| `preview_engagement_range` | Read Sea Power’s stock weapon-hover envelope for an owned `actor_id`, its fitted `weapon_id`, and a live, positioned `track_id`. Compare `estimated_contact_distance_nmi` with `min_range_nmi` and `max_range_nmi`; check `limiting_factor` and `observed_simulation_s`. Skip calling when already well beyond the weapon’s known `max_range_nmi`. This is a preview, not launch authorization. |
| `sample_terrain` | Sample a 15×15 local grid of the game’s terrain at explicit `center` coordinates. Choose `spacing_nmi` from 0.25 to 5 (default 1). Keep the whole grid below 89.5° absolute latitude. Rows run north to south, columns west to east: `.` water, `#` land, `?` unknown. Coordinates and step sizes come with the samples. |
| `delegate_analysis` | Give a read-only worker one question. The caller continues its turn and receives the result later. The worker can use `sample_terrain` and calculate detour waypoints, but cannot issue orders. |
| `codemode` | Analysis workers use `codemode` to combine read-only calls and calculate in JavaScript. |

Large results from either report tool return `report_page`. Each JSON `entries` item has a `path` (object keys or zero-based array indices) and a `value`. For example, `{"path":["own_units",0],"value":{"id":"actor-2"}}` gives the first unit row. To reconstruct the report, place each value at its path; when `append_text` is true, append to the existing text at that path. Pass `next_page` as `page_token` alone to `read_report` until `next_page` is null. All pages share one `snapshot_sequence`, and delta pages also carry `base_snapshot_sequence`. Starting another explicit report read replaces the unfinished read. An incomplete read never becomes the base for a delta.

Aircraft and helicopter reports show `fuel_remaining_pct` relative to current fitted capacity. `null` means a percentage is unavailable; `fuel_unlimited: true` identifies unlimited fuel. `read_fuel_range` returns `snapshot_sequence`, `observed_simulation_s`, and `results` in requested order. Each result includes `actor_id` and `status`. When `status` is `ok`, `estimate_nmi` is a number or `"unlimited"`. A numeric estimate includes the stock return allowance when a destination is assigned and may be negative. For fixed-wing aircraft, `command_mach` and `altitude_ft` are included when available. `range_unavailable` means the current snapshot has no estimate for that actor.

`electronic_warfare.jammed` reports ECM coverage on own units and identified contacts covered by our emitters. It does not report a radar outage. `jam_bearings_true_deg` gives directions to sources: `own_sensors` comes from the stock own-unit arcs and carries their sample time; `estimated_from_own_emitter` uses the snapshot's live plotted fix and an own emitter's position. `electronic_warfare.jamming` marks a contact recently reported by our ESM as a source of incoming jamming. A bearing-only source stays bearing-only. Use the normal report or updates to check coverage after `jam`.

The host uses the bundled land chart to select moving surface ships within about 20 nmi of shore for native `course_terrain` sampling. Offshore the field is omitted; absence does not mean clearance. If the chart is unavailable, moving surface ships use native sampling. The bridge checks 10 nmi ahead along actual motion. Only `land_ahead` wakes the owner, with the approximate distance, intersection and sample time. `unknown` is not a clear path; `clear` means only that the sampled points were water. Requested terrain maps and waypoint land checks work anywhere.

## `contact_info` — inspect one track

Pass `{ "track_id": "track-7006" }` from your side’s current plot. On success, the tool returns the contact detail and observation stamp. A removed track returns `destroyed` with its confirmation event if the event is still in the report, or `track_unavailable` otherwise. The lookup changes no order and leaves the report cursor untouched.

Routine reports include `last_detection_sim_s` when the track's detection time is known. Compare it with the report's `simulation_s` for freshness. The current plotted position can be extrapolated; the timestamp identifies the detection evidence, not when the current estimate was calculated.

`own_unit_destroyed` and `contact_destroyed` confirm losses of units. The bridge observes the native Destroyed flag on owned units and on unit contacts in the side plot. It removes those wrecks from the active roster or contact list. A lost fix, dormant contact, or hit without destruction is not confirmation.

- `detected_signatures` lists up to eight decoded keys, categories and available labels, e.g. `Radar_Weather_Radar` / `ESM` / `Airliner Weather Radar`. `null` means unavailable; `[]` means no decoded signatures in the available state. `detected_signatures_truncated` indicates additional resolved signatures were omitted. These are accumulated side-plot detections, with no per-signature age or observer. Candidate equipment, live emitter status and inferred affiliation are separate.
- `detections` lists bounded local or received reports with observer and age when available. `detections_known: false` means unavailable, `detections_truncated` means more eligible rows than the eight-row cap, and `detections_scan_limited` means the native scan stopped short. Sonar dB and ESM watts are received readings separate from the signature list.
- `history` separates material plot changes, mark/hail receipts and the last fix from current evidence. A receipt is an acknowledgement or outcome, and a past fix is not a current position. Motion detail retains the estimate source, source ages and sampling window where reported.

## `plan` — queue or revise a native route

`plan` writes to Sea Power’s native route queue. Use it to sequence approach, waypoint actions, and exit. You can queue ship waypoints during flight operations; Sea Power keeps the deck’s heading hold until those operations end.

For surface ships and submarines, the bridge samples fixed movement legs against native terrain before changing the queue. A land rejection (`native_route_crosses_land`) leaves the previous route intact and returns `native_receipt.route_land_intersection` with the one-based `leg_number` from the submitted `legs` and `point` (`latitude_deg`, `longitude_deg`) near the first sampled intersection in travel order. For a loop's closing leg, the number is `1` (the return to the first waypoint). Use that point to plan a detour. Only land blocks a route, not shallow water or the submarine's requested depth. Unavailable terrain or an unknown leg origin does not block a route; a fixed destination can still be checked on its own. Admission is not a clearance guarantee: sampling can miss small obstacles, and doesn't cover turns or formation width. If native staging fails on a leg (`native_route_partial_admission`), `native_receipt.route_admission_failure` reports the one-based `leg_number` and a `detail` token (for example `native_attack_waypoint_refused` or `native_route_insertion_unconfirmed`).

**Example: approach with radar activation, native formation track attack, then continue.**

```json
{
  "actor_id": "actor-2",
  "legs": [
    { "point": { "latitude_deg": 14.6, "longitude_deg": 142.7 }, "speed": "full", "surface_radar": true },
    {
      "point": { "latitude_deg": 14.8, "longitude_deg": 142.3 },
      "attack": { "target": { "track_id": "track-7006" }, "weapon_id": "weapon-2", "rounds": 4, "salvo": "total" }
    },
    { "point": { "latitude_deg": 14.6, "longitude_deg": 142.9 }, "posture": "tight" }
  ]
}
```

### Top-level fields

| Field | Required? | Meaning |
| --- | --- | --- |
| `actor_id` | Yes | Address an owned unit using its current ID. For a formation route, address its leader; the host automatically applies formation scope and supplies the current roster. |
| `legs` | Yes | One to eight legs (or `[]` with `keep_active_leg: true`). A new plan replaces the addressed unit’s route, including inherited waypoints and other tasks in the same user-order queue. Inherited `scenario`/`native` legs in `waypoint_queue` expose their baked-in leg-start (`speed`, `vertical`/`altitude_ft`/`depth_ft`) and arrival (`emcon`, sensor, `posture`, `finish`, `attack_weapon`/`attack_rounds`) orders; replace them with `plan` if you do not want upcoming legs to override earlier `act` tweaks. A retained running leg counts toward the eight-leg limit. |
| `keep_active_leg` | Optional | Set `true` on an existing commander route to revise only its unstarted legs and preserve its running leg. |
| `loop` | Optional | `true` repeats two to eight navigation legs after verified completion. No attacks, `sonobuoy_line`, or terminal action inside a loop. |

Immediate movement orders (`return_to_base`, `cancel_rtb`, `return_to_station`, `refuel`, `release_route`) live under `act`. A final leg with `finish: "return_to_base"` or `finish: "refuel"` schedules recovery or refueling on arrival instead.

### Fields on each leg

Omit optional leg fields to keep the unit’s current settings unchanged.

| When | Fields | Meaning |
| --- | --- | --- |
| Destination | **Either** a waypoint leg (`point`) **or** `sonobuoy_line` | A point can be coordinates, a published area center, or a current contact estimate. A buoy line is a separate leg form. |
| Leg start | `speed` | `stop`, `slow`, `half`, `standard`, `full`, `flank`, `reverse`. |
| Leg start | `altitude_ft` or `vertical` | Aircraft use numeric `altitude_ft` (0–100,000 ft); submarines use depth presets (`vertical`): `surface`, `periscope`, `shallow`, `above_layer`, `below_layer`, `deep`, `very_deep`. These are input bounds, not a promise of platform performance. |
| Leg completion | `air_radar`, `surface_radar`, `active_sonar`, `emcon` | Optional booleans. The fitted sensor fields explicitly switch on or off. `emcon: true` requests native silence (and retracts towed/dipping sonar); `false` does nothing. Use explicit sensor settings to enable emitters. |
| Leg completion | `posture` | Stock weapons posture `hold`, `tight`, or `free`, without changing the surface auto-attack override. Put sensor/posture preparation on an earlier leg if it must precede the attack. |
| Final leg only | `finish` | `return_to_base`, or `refuel` with `tanker_id`. Refuel must still be available at arrival; `BingoFuel` locks out new orders. An order is not observed fuel transfer. |
| Native attack trigger | `attack` | Choose one form below. The game's attack trigger can differ from ordinary waypoint arrival. |

**Point forms:** `{ "latitude_deg": 14.8, "longitude_deg": 142.3 }` (optional `kind: "coordinates"`); `{ "kind": "area_center", "area_id": "area-3" }`; `{ "kind": "contact_estimate", "track_id": "track-7006" }`. These resolve to fixed points at submission (for navigation waypoints or area/point drops with `accepts_point: true`); prefer `{ "track_id": "track-7006" }` inside `attack.target` and `engage` for direct track attacks.

### Single units and formations

An eligible independent unit or follower takes a unit-scoped waypoint plan. A follower can maneuver independently without leaving the formation or changing commander. A formation plan is queued on the **leader** (automatically formation-scoped by the host), not copied to every member.

| Waypoint order | What a leader-scoped plan does |
| --- | --- |
| Route and pace | Sets the leader’s route and pace. Following ships keep station through native behavior. |
| Altitude/depth | Sets the leader’s leg intent. Do not assume every follower uses the same altitude or depth. |
| Sensors and weapons posture | The waypoint uses stock setters. Search radar and active sonar can propagate to following members where fitted; weapons posture follows the native control mode. EMCON follows its own stock rules. The companion does not copy the fields to followers. |
| Explicit attack | Lets the game recruit eligible native participants. An explicit fitted-weapon formation attack requires a non-`local` mode and suitable matching ammunition. A single-unit attack does not request formation participation. |
| Terminal RTB / refuel | Addresses the selected actor, not all followers. |

### Two `attack.target` forms

| Intent | Example `attack` object |
| --- | --- |
| Fitted weapon against a reported track | `{ "target": { "track_id": "track-7006" }, "weapon_id": "weapon-2", "rounds": 2 }` |
| Fitted weapon or compatible store against a point | `{ "target": { "latitude_deg": 14.8, "longitude_deg": 142.3 }, "weapon_id": "weapon-2", "rounds": 2 }` |

Both forms accept 1–32 `rounds` and optional `salvo`: `per_launcher` (default — each participating launcher in a formation fires `rounds`) or `total` (cap `rounds` across the formation). Native fit and salvo constraints still apply. An explicit formation attack needs a non-`local` formation mode.

**Sonobuoy line.** When `native_waypoint_options.sonobuoy_line` is true on a unit-scope aircraft, provide a leg with `sonobuoy_line: { start, end, weapon_id, spacing_nmi }`. Start and end are point references; spacing takes a stock choice (1, 2, 4, 5, 8, or 10 nmi). The companion queues an approach to the start, then individual native point drops, using the stock interval and endpoint rule. The approach and each drop count as legs in the eight-leg limit; a line cannot be part of a navigation loop. `native_route` lists the expanded legs, and a staging failure’s `leg_number` counts those legs. A `sonobuoy_drop` trigger with no other waypoint actions is deferred until the next report. Watch `sonobuoy_deployed` for actual deployment. The aircraft's mode at release determines depth.

**Source:** [waypoint schema and operand resolution](../companion/host/native-route.ts), [`plan` declaration](../companion/host/theater.ts), [native audit](NATIVE_ACTIONS.md#native-waypoint-planning).

## `act` — issue one native order now

Pass the unit's `actor_id` at the top level (or `actor_ids`, up to 16 units, for `set_doctrine`). Put `op` and its operation-specific arguments inside `action`. An engagement request can take time to align and release. Ordinary actions leave the waypoint queue in place while the game can temporarily take over movement for alignment or reactions. Explicit formation changes can affect native routes.

```json
{
  "actor_id": "actor-3",
  "action": {
    "op": "set_doctrine",
    "value": "free_air"
  }
}
```

| `op` | Additional fields |
| --- | --- |
| `attack_track` | `track_id`; Sea Power chooses the weapon. |
| `engage` | `target` (`{ "track_id": "..." }` for a positioned track, or `{ "latitude_deg", "longitude_deg" }` / `{ "kind": "contact_estimate", "track_id" }` / `{ "kind": "area_center", "area_id" }` for a point-capable weapon), fitted `weapon_id`, and optional `rounds` (defaults to 1; 1–32, or 1 for one native gun firing window). Up to 7 concurrent engagements per unit. |
| `deploy_store` | `weapon_id` for one supported untargeted expendable (chaff requires a ready mount). |
| `set_unit_speed` | `speed_knots` (the host applies `speed_scope` automatically). Aircraft speed is clamped by altitude/performance; submarine speed is capped while `silent_running` is on. |
| `set_vertical_preset` | `preset_id` (the host infers altitude vs depth from unit type). Updates queued waypoint heights/depths too. |
| `set_doctrine` | Provide at least one of `value` (weapons posture from `doctrine_choices`: `hold`, `tight`, `free_air`, `free_air_surface`) or advertised standing orders present in `resolved_auto_engagement`: `sprint_and_drift` (surface ships, both sides: 10m Full sprint / 2m 1/3 drift with auto towed-sonar retract/deploy on waypoint routes), `allow_alignment` (surface ships, both sides: automatic turns to unmask weapon arcs), `aa_salvo_size` (`one`, `two`, `saturation`; player surface ships), or `fighters_engage_ashm` (player fighters; positive polarity, defaults to `false`). Omitted fields stay unchanged. Supports top-level `actor_ids` (1–16) to apply the same update across a flight, formation, or strike package in one call (returning per-unit `results`). Check `observed_doctrine` and `resolved_auto_engagement`. |
| `set_emcon`, `silent_running` | `state`: `on` or `off`. `set_emcon` `on` silences emitters, stops offensive jamming, and retracts active towed sonars/decoys; `off` clears EMCON without re-enabling sensors (enabling an active radar/sonar/ECM also clears EMCON). `silent_running` is a submarine cavitation-avoidance speed cap separate from EMCON/sensors. |
| `set_submarine_mast` | `action`: `raise` or `lower` (enforces reported periscope depth and max speed limits). |
| `set_sensor_power` | `setting_id`; `state`: `on` or `off`. Enabling an active emitter clears EMCON; submerged submarine masts require periscope depth and Sea State ≤ 5. |
| `set_radar_role` | `role`: `radar-air-search` or `radar-surface-search`; `state`: `on` or `off`. Enabling clears EMCON; submerged submarine masts require periscope depth and Sea State ≤ 5. |
| `set_sonar_mode` | `setting_id`; `mode`: `on`/`off` for the active-sonar group, or `active`/`passive` for a device. |
| `set_sonobuoy_mode` | `mode`: `above_layer`, `below_layer`, or `intermittent`, from the aircraft's `sonobuoy_mode_choices`. Confirm the aircraft-wide setting in `observed_sonobuoy_mode`; it remains in effect for later releases. |
| `set_towed_array` | `system_id`; `state`: `deploy` or `retract` (enforces deploy speed, altitude, and water-depth bounds). |
| `jam` | `target`: `{ "track_id": "..." }` (positioned track, dynamically tracked; idempotent if already jamming that track) or a point (`{ "latitude_deg", "longitude_deg" }`, `contact_estimate`, or `area_center`). Bounded by range, horizon/LOS, and jam cone. |
| `radio_identify` (player side only) | `track_ids`: one to eight distinct current tracks. Any surfaced/airborne player unit (ship, aircraft, helicopter, surfaced sub, land unit) may hail; range is LOS + 1.2× radio horizon. `communication_failed` (out of range/no LOS) does not burn the per-target attempt. Returns `radio_results` with immediate plot identification on `reply_received`. |
| `visual_identify` | `track_id`: a current positioned track (mobile units only). |
| `cancel_action` | `action`: `visual_identify` or `jam`. |
| `return_to_base` | Start stock recovery now (optional `base_actor_id` to divert/rebase to an alternate friendly carrier or airfield; defaults to home base or a compatible alternate if home base is destroyed). Stock RTB clears existing waypoints, sets Weapons Hold (player) / Tight (opponent), and keeps the aircraft’s current speed and altitude (including combat afterburner); pass optional `speed: "cruise"` to reset fixed-wing throttle to cruise, or use `plan` with speed/altitude and `finish: "return_to_base"`. Recovery blocks new routes. |
| `cancel_rtb` | Clear en-route recovery when `can_cancel_rtb` is true. `can_cancel_rtb` is reported only while recovering (`false` means `BingoFuel` or final approach cannot cancel); if not recovering (e.g. `Loitering` after home-base loss), route directly with `plan`. The home-bound waypoint and RTB weapons posture remain active until replaced with `plan` and `set_doctrine`. |
| `return_to_station` | Address an eligible formation follower to replace its route with a native station approach. |
| `refuel` | `tanker_id`: owned compatible airborne tanker (receiver must advertise `refuel` before `BingoFuel`). |
| `release_route` | Cancel the unit’s current owned commander route. |
| `release_engagement` | Optional `task_id`: exact owned engagement in `active_tasks`; omit if the unit has only one active engagement. |
| `cease_fire` | Address one unit. Clears its attack work, including attack waypoints; stops offensive jamming and laser guidance; cancels active `visual_identify` and `return_to_base` orders; sets Weapons Tight. |
| `formation_cease_fire` | Address the current native leader. Applies the stock formation stop without recall or a posture change; independently maneuvering members may continue. |

All operations use the unit’s advertised fit and current IDs. A cease-fire order does not direct a withdrawal course or request recovery; check the resulting activity and route before retasking. `native_receipt.status` distinguishes states such as `accepted`, `acknowledged`, `observed`, `rejected`, and `unconfirmed`. Check the next observation for launch, landing, arrival, or a setting change. For hails, use `radio_results` for each track’s outcome; check the plot for identification.

**Source:** [`act` schema](../companion/host/theater.ts), [engagement variants](../companion/host/native-orders.ts).

## `evade` — submarine torpedo defense

Submarine task commanders and Single Commander on either side can call `evade` for a submarine they control. Example: `{"actor_id":"actor-2","state":"start"}`. The warning itself leaves the decision to the commander. Sea Power uses the boat’s current threatening torpedo, even without a map track. If the threat has cleared before execution, the receipt says so.

During `observed_activity: "TorpedoEvasion"`, Sea Power steers, changes speed and depth, and may deploy noisemakers. The route stays queued. Evasion can end naturally or the commander can send `{"actor_id":"actor-2","state":"stop"}` to release the helm early. Repeating `start` leaves an active maneuver running. A late `stop` leaves any subsequent maneuver alone. Check the boat’s speed and depth afterward; its previous settings may need to be ordered again.

Use `control_wire_torpedo` separately to adjust or cut an existing wire. Active wires can limit speed. Order return fire with `act` → `engage`. These calls can share a model response and have independent receipts.

## `mark_contact` — mark a track on the shared plot

Pass `{ "track_id": "track-7006", "affiliation": "hostile" }` (`friendly`, `neutral`, or `hostile`). The host selects an eligible AI-controlled unit to route the side-wide plot update.

## `formation` — inspect and edit native formations

Call `{ "actor_id": "actor-7", "action": { "op": "inspect" } }` to read a follower's assigned station, or pass its leader to read pattern, spacing, control mode and all member stations. `snapshot_sequence` and `simulation_s` identify the observation. `following_formation` and `on_station` describe current behavior; `station` is the assignment. Geometry is omitted from scheduled commander reports, and this read leaves the report cursor alone.

For edits, pass `actor_id` at the top level and put `op` and its arguments inside `action`. The host supplies the exact current roster; the bridge rechecks it before applying the edit.

| `op` | Additional fields and effect |
| --- | --- |
| `change_station` | Address a surface follower with `can_change_station`. Pass `station: { bearing_deg, distance_nmi, bearing_frame }` with `bearing_deg` in `[0, 360)` and `distance_nmi` greater than 0 and at most 100. Use the inspected `bearing_frame`: `heading` rotates with the leader; `chart` stays fixed in the map's axes. The edit changes the assigned station and replaces the follower's route, preserving its height offset and following flag. |
| `reform` | Address the flight leader. Supply `pattern`, `spacing`, or both from `reform_choices`; an omitted field keeps its current value. Spacing-only edits require a supported current pattern. Stock reform can replace every occupied follower's route and does not teleport them. |
| `set_control_mode` | Address the leader; `mode`: `local`, `follow_leader`, or `synchronized`. |
| `detach`, `disband` | Address the member for detach or the leader for disband. Read back the membership or successor before routing. |
| `join`, `merge` | Address an independent unit or the source leader, respectively, and pass destination `leader_id`. Both formations must have the same commander. |

`native_receipt.formation_route_effects` reports observed waypoint removals and any exact owned route displaced by the edit. Use `inspect` after a fresh observation to verify the layout and later station arrival. Use `plan` for temporary maneuvers; use `act` for `return_to_station` and formation cease-fire.

## `flight_deck` — order aircraft launches

Theater commands every deck, including those on assigned ships. `flight_deck.commander` shows that authority separately from the platform's `commander`. Pass the deck's `actor_id` at the top level. Put `op` and its arguments inside `action`.

Use `read_report` with `section: "deck"` and the deck's `actor_id` in `actor_ids` to compare standby loadouts and pending groups. `stores` lists the game's preset ammunition as `reference_id` and `rounds_per_aircraft`. An empty list means no listed ammunition; `null` means the fit was unavailable to inspect. Use `lookup_reference` for nominal weapon range and check the airborne aircraft's actual fit after takeoff.

| `op` | Additional fields |
| --- | --- |
| `launch` | Choose `aircraft_id`, `loadout_id`, and `count` (1–16, within both `max_launch_count` limits) from `flight_deck.standby_aircraft`. The group launches when ready by default. Set `hold: true` to prepare it for a later release. |
| `authorize_launch` | Release the existing `launch_id` with `phase: "ready"` and `launch_allowed: false` in `flight_deck.pending_groups`. Theater receives `deck_group_ready` when a held group becomes available. |
| `cancel_launch` | Use `launch_id` from `flight_deck.owned_pending` to cancel aircraft still pending spawn. Requeuing starts preparation over. |
| `force_recover` | Use `aircraft_actor_id` from `flight_deck.force_recoverable_aircraft` to Force Recover one eligible grounded aircraft already in the launch workflow. |

Follow preparation by `launch_id` in `pending_groups`. Each group's `count` is the number still waiting to spawn. `ground_crew` gives the current crew allocation. While preparing, `eta_s` estimates simulation seconds to finish preparation at the current rate. It can change as crews move between groups and is omitted when timing is unknown. The deck read includes native status text in `info` when available. Long waits are normal. `launch_task_count` counts aircraft already spawned into the launch sequence, so it can stay at zero throughout preparation.

After a Force Recover request, check the deck and other aircraft for clearance or renewed movement. Takeoff is a separate observation. For recovery of airborne aircraft, the aircraft commander uses `act` with `op: "return_to_base"`; `landing_in_progress` reports an active landing sequence. A confirmed landing goes to both Theater and the aircraft commander. Check current standby availability before relaunching.

## Assignment tools

| Tool | Arguments | Effect |
| --- | --- | --- |
| `assign_task_group` | `name`, optional `role`, optional `actors`, optional `order` | Theater only. Supply `actors` and `order` for a new assignment; `role` (`fleet`, `strike`, or `submarine`) is fixed at creation and defaults to `submarine` for an all-submarine roster or `fleet` otherwise. Existing groups can get a roster-only or objective-only update. A roster replaces the full list; it cannot split a native formation. |
| `release_units` | `actors`, `handoff` | Task commander returns units and their ongoing work to Theater. A native formation must be released whole. |

`send_message` carries directives, requests, and changed commitments between Theater and a task commander. Theater specifies `to` (exact task group name); task commanders omit `to` (always delivered to Theater). Theater-to-task defaults to `steer` (pending steers arrive together after the current tool round); task-to-Theater defaults to `queue` (after the current answer). Both start an idle recipient. Theater directives and assignment changes delivered together get one current battlefield delta, or a baseline if needed. The sender sees its pending outbound messages on subsequent model requests. Supply `replaces_submission` to supersede one still-queued message to the same recipient. A placed message needs a new correction. Use the assignment tools to transfer authority; a message alone leaves the roster intact.
