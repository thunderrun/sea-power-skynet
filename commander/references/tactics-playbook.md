# Sea Power Naval & Carrier Aviation Tactics Playbook

Distilled from live Falklands campaign play (*UK03: Carriers at War* — full 65/65 Victory, 0 ship hits across 13 Royal Navy ships, 14 Argentine aircraft destroyed, entire Argentine carrier task force sunk; *UK04: Raid on Goose Green* — 100% all 6 main & optional objectives completed, 10 enemy aircraft splashed, *MV Rio Carcaraña* & *MV Formosa* sunk, Goose Green observation post & 35 mm GDF batteries suppressed, *RFA Fort Austin* & *Hermes* protected; *UK04A: The Deseado Trap* — 100/100 Victory, *Seguí D-25* sunk, 5× A244/S torpedoes evaded, *HMS Conqueror* escaped intact at 0% damage; *UK05: Falkland Sound* — 120/120 Victory, *HMS Glamorgan D19* intact at 0.0% damage, 3 hostile ships sunk by Exocet, 2 Goose Green Pucarás splashed by Sea Slug Mk 2, and *ARA San Luis* sunk via standoff Wessex HAS.3 active sonobuoys + dipping sonar + Mk 46 torpedoes; *UK07A: Stanley Night Patrol* — 700/700 Victory, 0% new damage; *UK08: The Final Approach* — Victory, 0% new ship damage, all 4 marked shore installations destroyed, 9 A-4P Skyhawks and 3 shore-launched ITB MM-38 Exocets defeated; and *Argentina AR03: Carriers at War* — 130.0 Victory, *HMS Hermes* sunk in one coordinated *A-4Q StrikeHeavy* wave, *ARA Veinticinco De Mayo V-2* and all 3 escorts intact at 0.0% damage, *Santísima Trinidad D-2* Sea Dart fleet defense kill).

## 1. Fleet Posture, Layered Air Defense & Terminal Missile Discipline
- **Forward AAW Picket**: Place long-range SAM destroyers + point-defense frigates (e.g., 2× Type 42 Sea Dart + Type 22 Sea Wolf) 35–45 nm along the primary enemy threat axis. Keep their speed low/station-keeping once positioned so they don't wander into enemy coastal SAMs or surface groups.
- **Carrier Close Escort**: Keep point-defense SAM ships (Type 22 Sea Wolf, County DDG) tight with the carriers. Match carrier group speed to escort group speed so escorts never pull away leaving carriers exposed.
- **Weapons Free + Radars On**: At mission start, verify every warship is `Weapons Free` and AAW search radars are ON (keep carriers radar-silent when escorts provide full air search).
- **CRITICAL — Fast-Closing Unidentified Air/Missile Contacts (Shoot Immediately!)**:
  - Never wait for visual ID (`identify`) when an unidentified air or missile contact is closing fast toward friendly ships (`closing > 180 kts` within `55 nm`, or `speed > 320 kts` within `40 nm`, or inbound on a known anti-ship strike corridor).
  - Immediately drop to `x1` and engage with CAP and SAMs using `allow_unknown: true` so Super Etendards and strike aircraft are intercepted **before** reaching Exocet release range (`~25–35 nm`).
- **CRITICAL — NEVER Call `ceasefire` on SAM Ships During Terminal Missile Defense**:
  - In UK04, calling `POST /units/{id}/ceasefire` on *Broadsword*, *Coventry*, and *Sheffield* right before re-issuing `engage` interrupted active SAM defense seconds before two AM-39 Exocets hit *Broadsword* and *Coventry*.
  - Always leave SAM ships `Weapons Free` and queue additional targets with `engage(..., append=true)` — never interrupt terminal Sea Wolf/Sea Dart engagement with `ceasefire`.
- **CRITICAL — Never Assume a Vanished Missile Track Was Shot Down**:
  - A missile track disappearing right over a friendly ship can mean an **impact**, not an intercept! Always verify immediately via `GET /mission/events` (deduplicated by `(time, text)` or `seq`) AND real ship health (`damagePercent`, `fireCount`, `floodingPercent`, `isSinking`, `immobile`, `orderText == "Drifting"`). Pull damaged ships away from the front line toward the main body to keep them afloat.

## 2. Winning Fighter CAP Engagements
- **Defeat All Air Waves Before Bombing**: Never launch bomb-laden fighters while enemy CAP/strike waves are inbound. Bombers cannot self-defend and clog the flight deck during CAP recovery/relaunch.
- **Numerical Ambush Over BVR Duels**: Never send 1–2 short-range IR fighters (Sea Harrier AIM-9L) head-on at high altitude into BVR radar-missile fighters (Mirage IIIEA Matra R-530EM). Instead:
  - Hold CAP at `10,000–12,000 ft` behind or abreast of the forward SAM picket.
  - Let SAM salvos force enemy fighters down and defensive (dumping chaff/tanks).
  - Converge 3–4 pairs simultaneously from offset bearings so enemies get overwhelmed at AIM-9L range.
- **Track Unknown Air Contacts Vertically**: When `identify` or `engage` closes on an `Unknown` air track without visual spotting, check `knownUnity.y` (approximate relative height) or watch wingman climb/dive behavior — low-altitude sea-skimmers (~1,000–3,000 ft) won't be visually spotted from `10,000+ ft` until a fighter drops down.
- **Recall Winchester Fighters Immediately**: Once AIM-9Ls are spent, switch to `weapon_status: "tight"`, `ceasefire`, `rtb`, and climb to `15,000–35,000 ft`. Chasing a fleeing supersonic fighter at low altitude with guns burns fuel and invites parting rear-aspect IR missile shots.
- **Watch Flight Deck Cooldowns**: Post-landing `CoolDownTime` (servicing) can be long (e.g., 60 min base, sped up by ground crews). Always inspect `GET /units/{carrier}/decktasks` before committing your last ready deck aircraft, and keep at least 1 fresh CAP pair airborne while carriers rearm strike waves.

## 3. Standoff Reconnaissance & Surface VID
- **High Altitude = Long Horizon**: Fly search aircraft at `25,000–30,000 ft` (`450 kts` cruise) with radar ON to detect surface ships at `80–120+ nm`.
- **Hard SAM Standoff Margin**: Enemy area-defense SAM ships (e.g., Type 42 Sea Dart) engage high-altitude aircraft out to `~40–45 nm`. Always program an automatic turn-back / RTB floor at **`53–55 nm`** from any detected surface group.
- **Avoid Coastal SAMs**: Keep search routes `> 20–25 nm` clear of hostile land airfields/SAM batteries.
- **Strict Neutral & Wildlife Protection (Surface & ASW)**: Always confirm `side == "Enemy"` before engaging surface ships or underwater contacts. Civilian vessels and fin whales (`bio_fin_whale`) frequently produce false submarine contacts — classify with dipping sonar before dropping scarce Mk-46/Mk-44 ASW torpedoes, while immediately maneuvering high-value logistics/carrier targets away at Flank.

## 4. Executing a Zero-Loss Massed Hi-Lo-Hi Bombing Strike

### A. Fuel & Range Math (Why Planes Hit Bingo Fuel)
Check own aircraft specs (`MaxFuel`, `CruiseAltitude`, `AltitudeEfficiency`, `SpeedAndRange_Cruise` vs `SpeedAndRange_Max`):
- On Sea Harrier FRS.1, `CruiseAltitude=40000` has **~2× the fuel efficiency** of sea level (`AltitudeEfficiency=0.5, 0.9, 0.25`), and Mach 0.8 cruise (`~459 kts`) gives ~625 nm cruise range vs only 60% of that at max thrust (`SpeedAndRange_Max=1.03, 0.6`).
- **Fatal Mistake #1 — Sprinting to Catch Up**: Ordering trailing bombers to `540–720 kts` during transit burns so much fuel that when external drop tanks jettison under SAM fire near the target, the aircraft immediately aborts with `Return To Base - Bingo Fuel` while still carrying its bombs.
- **Fatal Mistake #2 — Long Low-Altitude Dash at Max Throttle**: Diving to sea level `60+ nm` out and dashing at `630 kts` burns massive fuel.
- **Winning Profile**:
  1. Steam carriers at Flank (`telegraph: 5`) toward the target axis during launch & transit to shrink round-trip distance.
  2. Cruise outbound at **`35,000–38,000 ft`**, **`Radar OFF` (EMCON stealth)**, **`Weapons Tight`**.
  3. Hold early flights at **`380–400 kts`** and let trailing flights catch up at **`459 kts` cruise** (never > 470 kts in transit!), or let leaders orbit 1–2 minutes at the standoff rally point until all flights pack within **`< 6 nm`**.
  4. If the enemy group is 200+ nm away, ping **one** lead bomber's radar briefly at `75–85 nm` (still outside SAM range) or hold a high-alt standoff scout at `55 nm` SE to refresh exact target coordinates.
  5. At **`55–60 nm`** from target, turn all radars OFF, slow to **`360 kts`**, and execute a **steep synchronized dive to `100 ft`** (`height_state: "VeryLow"`, `altitude: 100`, `formation: true`). Slowing during the dive puts every bomber at `100 ft` **before** crossing `45 nm` (under the SAM radar horizon!).
  6. Once below `500 ft`, dash at **`500–520 kts`** at **`100 ft`**, still `Radar OFF`, staying undetected down to `~18–20 nm`.

### B. Loadout & Target Allocation
- **Heavy Bombs at Wave-Top Height**: Compare bomb `Power` and `MinLaunchAltitude`. For Sea Harrier FRS.1, `Strike` (`3 × rn_mk13_1000lb`, `Power=43`, `MinLaunchAltitude=200 ft`) delivers 34% more explosive power per bomb than `StrikeLowAlt` (`3 × usn_mk-82_snakeye`, `Power=32`) while still supporting wave-top `LowLevelIngress` (30–70 ft) when approached from `100 ft`.
- **Saturate Defenses Simultaneously**: Drop to `x1` at `~20 nm`, turn 1–2 lead radars ON at `~18 nm`, wait for VID (`side == "Enemy"`), and issue simultaneous `engage` orders (`salvo: 3` to drop all bombs in one pass):
  - **4–5 bombers (12–15 × 1,000 lb)** on the enemy carrier / high-value target.
  - **2 bombers (6 × 1,000 lb)** on each active SAM escort / required surface combatant.
- **Wave 2 Follow-Up Advantage**: If Wave 1 cripples one SAM escort and forces the surviving escort to expend most of its SAM magazine (~15–18 missiles out of a 22-round Type 42 magazine), a clean Wave 2 at `100 ft` can achieve **100% survival (9/9 bombers)** and wipe out the entire remaining task force.

### C. Safe Egress & Recovery
- **NEVER climb immediately over the target**: Climbing to `16,000–35,000 ft` within `10–20 nm` of a surviving SAM ship hands it free high-Pk shots.
- Stay at **`100–250 ft`** on egress until **`25+ nm` clear** of surviving SAM escorts, **then** order `rtb` + `altitude: 35000–38000` + `speed: 459` cruise.
- Even a `Bingo Fuel` bomber can fly `200+ nm` home if immediately climbed to `35,000 ft` and slowed from `630 kts` to `459 kts` cruise.

## 5. Suppressing Ground AAA & Land Objectives (UK04 Lessons)
- **Check Objective Order Dependencies First**: In missions like UK04 where optional objectives state *"before completing the Goose Green strike"*, sink required blockade runners and destroy observation posts **before** destroying the final main-objective target so the mission doesn't end early.
- **NEVER Risk Fighters on Low Recon Over 35 mm Skyguard GDF AAA**: Low-altitude identification sweeps over radar-guided 35 mm AAA (`nato_aaa_gdf`) get Harriers shot down (`Black 1-2` lost to Skyguard GDF). Once a base's military emplacements are plotted, skip further visual ID passes and bomb them all directly.
- **Match Bomb Loadout & Release Altitude to Target Type**:
  - **Moving unarmed freighters** (`MV Formosa`, `MV Rio Carcaraña`): Unguided 1,000 lb GP bombs dropped from `20,000 ft` (`MidLevelIngress`) frequently miss moving ships; descend to `< 1,000 ft` (`LowLevelIngress`) for direct kills, and finish crippled freighters with 30 mm strafing if needed.
  - **Stationary 35 mm AAA batteries & gun emplacements**: Unguided 1,000 lb iron bombs from `20,000 ft` have too wide a CEP to reliably hit small point-target gun emplacements. Instead, strike directly at high speed (`550–600 kts`) low level with **`SEAD` (`2 × raf_bl755` BL755 Cluster Bombs)** or **`StrikeLowAlt` (`3 × usn_mk-82_snakeye` retarded bombs)** — BL755 cluster bombs reliably wipe out tightly clustered Skyguard GDF guns in a single pass.
  - **Immediate Winchester RTB Over AAA**: The exact tick a ground-attack aircraft's bomb count reaches `0`, immediately command `weapon_status: "tight"` -> `ceasefire` -> `rtb` so it never circles back into 35 mm flak to strafe with guns.

## 6. Submarine Stealth, Evasion & Counter-ASW (UK04A Lessons)
- **Go Deep & Weapons Hold Immediately**: Dive straight to safe deep preset (`Preset 4`, ~300–320 ft on coastal shelf) and set `weapon_status: "hold"` so your submarine never auto-fires and exposes its bearing.
- **Avoid Enemy ASW Patrol Boxes & Aerial Depth Charges**: ASW aircraft (`P-2H`, `S-2E`) carrying Mark XI aerial depth charges (`rn_dc_mk11`) inflict instant 100% hull kills when they classify a submarine on MAD or sonobuoys. Whenever ASW aircraft pass within `6–8 nm`, drop to **`2 kts` silent** (`noise ~130 dB`) until clear, and route wide around dense sonobuoy barriers before making the final sprint into the escape zone.
- **Shoot-Cut-Sprint Torpedo Evasion Against Surface ASW**:
  1. When a pursuing destroyer closes and launches homing torpedoes (`A244/S`), counter-fire `2 ×` wire-guided heavy torpedoes (`rn_mark24_mod1` Tigerfish) on its bearing.
  2. Immediately call `POST /units/{id}/cut_wires {}` once both torpedoes are clear of the tubes to lift the `10 kt` wire speed cap.
  3. Turn `180°` directly away from the incoming torpedoes and sprint at max non-cavitating speed (`cavitationOnsetKts - 1 kt`, ~`16.4 kts` at `304 ft`).
  4. Drop `wp_noisemaker` via `POST /units/{id}/countermeasures` whenever a hostile torpedo closes `< 0.7 nm` until all hostile torpedoes burn out.
- **Never Leave High Compression Running Unattended**: Always wrap transit scripts in `try ... finally` that resets compression to `x1` and pauses if the script exits before `missionEnded: true` — a single unattended 30-second gap at `x5–x20` can walk a submarine right into a patrolling S-2E's sonobuoy/depth-charge sweep.

## 7. Solo-Ship Littoral Transit, Aft-Launcher SAMs & Standoff Helicopter ASW (UK05 Lessons)
- **Choose the Right Solo Ship for Submarine Chokepoints**:
  - In single-ship missions (`MinVessels=1, MaxVessels=1`) with a quiet diesel-electric SSK (`Type 209` *ARA San Luis*) armed with long-range wire-guided torpedoes (`SST-4`, `8–10 nm` range), ships with stronger SAMs (`Type 42` Sea Dart / `Type 22` Sea Wolf) that only carry **Lynx HAS.2** (no dipping sonar or sonobuoys) cannot detect the submarine outside her torpedo envelope.
  - Deploying a County-class DDG (**HMS Glamorgan D19**) carrying **Wessex HAS.3** (Type 195 dipping sonar + `12× AN/SSQ-47` active sonobuoys + `2× Mk 46 Mod 2` torpedoes + 16 reload torpedoes in ship magazine) unlocks **zero-risk standoff ASW** while keeping 40× Sea Slug Mk 2, 24× Sea Cat Mk 2, and 4× MM-38 Exocet.
- **Unmask Aft-Mounted SAM Launchers Early**:
  - Ships with aft-mounted SAM launchers (like County-class `GWS-1` Sea Slug, `6.0–18.0 nm` range) cannot fire dead ahead and lose precious seconds turning while closing an enemy strike.
  - The moment inbound air tracks appear (`~20–21 nm`), pre-turn broadside (`~90°` off the threat bearing) at **`22–25 kts`**, drop to **`x1`**, and fire **`salvo: 2`** (`allow_unknown: true`, `append: true`) right at **`17.8 nm`** — this yields 4–5 Sea Slug salvos before the `6.0 nm` minimum range and splashes both Pucarás at `7–10 nm` with **0.0% damage**.
  - Keep ship speed `> 15 kts` during air defense; letting the hull stall at `6 kts` makes it an easy bomb target if any aircraft leaks past long-range SAMs.
- **Use `attack` (Not `engage`) for Anti-Ship Missiles in Minefields**:
  - Use `POST /units/{ship}/attack {"target": objId, "ammo": "fr_mm-38", "shots": 1}` after helicopter visual ID so the ship fires Exocets without deviating from safe mine-clear waypoints. Wait until island line-of-sight is clear before firing Exocets down narrow sounds.
- **Zero-Risk Standoff Helicopter ASW Kill Loop**:
  1. Hold the parent ship **`15–20+ nm` outside the submarine's chokepoint** at quiet speed (`2–6 kts`) so the SSK can never fire wire-guided torpedoes at the hull.
  2. Route the ASW helicopter along the opposite shore (`> 6–7 nm` clear of coastal 35 mm Skyguard GDF AAA) and switch to `emcon: true` at `200–400 ft` whenever enemy aircraft are airborne.
  3. Lay an active `AN/SSQ-47` sonobuoy barrier across the narrows (`"strategy": "direct"`) and follow up with `dip_sonar` — active pings reliably expose quiet battery-running diesel-electric subs.
  4. Attack **live `fresh: true`** fixes from **`0.8–2.0 nm`** at `~200 ft` (`engage` with `salvo: 2`, `allow_unknown: true`). Avoid engaging stale tracks from `< 0.6 nm` (`Target too close` causes the helicopter to circle while the sub escapes).
  5. If the first 2 torpedoes miss, drop 2 fresh active sonobuoys directly over the classified sub to hold track, fly the helicopter back along the safe corridor to rearm (~15–20 min deck turnaround), and return for a clean second drop.
- **Surface Ship Torpedo Evasion**:
  - If a surface ship ever faces incoming wire-guided torpedoes, use `waypointClear` + `move` (not bare `heading`) with gentle **`20–25°` jinks** to maintain `27–30 kts` speed (hard `180°` turns drop speed to `~15 kts`), and deploy ADC Mk 1 noisemakers via `/countermeasures`.

## 8. Independent Single-Jet Control, Shore Bombardment & Multi-Agent Command (UK07A/UK08 Lessons)
- **Control Every Jet Individually (No Welded Formations)**:
  - In UK08, welded 2-ship CAP formations left wingmen `Loitering` / `Follow leader` while their leader engaged, and caused friendly-fire AIM-9L fratricide (`243` lost) when two pairs piled onto the same close raid.
  - Launch jets as singles (`launch_count: 1`) or detach every wingman immediately (`POST /units/{id}/detach {}`, `POST /formations/edit {"action": "break", "unit_id": id}`, or `move {"clear": true, "detach": true}`). Assign **1 uncommitted armed fighter per distinct bandit**, re-task idle armed fighters whenever bandits remain, and recall each Winchester/Bingo jet individually.
- **Standoff 4.5" Naval Gunfire Under a Tight Sea Wolf Umbrella**:
  - Destroyer/frigate `4.5" Mk 8` (`11.88 nm`) and County-class twin `4.5" Mk 6` (`10.24 nm`) accurately destroy shore guns, AAA batteries, SA-7 positions, and coastal Exocet trucks from `7–11 nm` standoff with zero aircraft risk.
  - Pair bombardment destroyers tightly (`< 1 nm`) around a **Type 22 Sea Wolf** frigate (e.g. *Brilliant F90*) so shore-launched MM-38 Exocet ("ITB") ambushes are intercepted automatically with chaff + Sea Wolf + Sea Dart.
- **Recon Altitude Floor Over Unscouted Shore Batteries & Honest Radar Checks**:
  - Unscouted Falklands shore batteries conceal radar-guided `35 mm Skyguard GDF` AAA and `SA-7` MANPADS (`417` lost during a 7,500 ft recon pass over `New2`!). Stay `> 13,000 ft` above unknown coastal positions unless deliberately accepting risk, and verify `radarsOn == true` (not just `emcon`) on `GET /units/{id}` before assuming airborne radar search is active.
- **Unblocking Frozen Carrier Deck Tasks**:
  - Pre-staged `PendingLaunchTask` entries (negative `duration`) and wedged taxiing `LaunchTask`s on carriers can block fresh CAP/Strike launches (`Invincible` in UK08). Inspect `GET /units/{carrier}/decktasks` and abort stuck tasks safely (`delayed: true`) before relaunching.
- **Multi-Agent Domain Command Split (Optional)**:
  - Complex carrier + amphibious missions scale cleanly with a **Task Force Commander** (strong reasoning model: strategy, ROE, sole authority to raise speed) delegating disjoint unit-ID sets to fast domain subagents (e.g. Gemini 4 Helium / Flash): **Naval Aviation Commander** (decks, single-jet detach/CAP/recon/strikes/RTB), **Surface Fleet / AAW & NGFS Commander** (SAM umbrellas, Exocet defense, 1-ship-per-target bombardment), and optional **ASW / Submarine Commander**. Any subagent may drop `POST /time` to `x1` on danger; only the Task Force Commander raises compression.

## 9. Asymmetric Carrier Strike & Supersonic BVR Decoy Doctrine (Argentina AR01–AR03 Lessons)
- **SAM Altitude Floor Exploit (`VeryLow` ~16 ft vs `altitude: 100`)**:
  - Database-verified Royal Navy SAM `MinAttackAltitude` floors are **Sea Dart (`50 ft`, `40 nm`, `Pk = 0.80`)**, **Sea Cat Mk 2 (`35 ft`, `3.6 nm`, `Pk = 0.40`)**, and **Sea Wolf (`30 ft`, `3.6 nm`, `Pk = 0.85`)**.
  - Leaving `POST /units/{id}/move` on `height_state: "VeryLow"` **without** issuing a manual `POST /units/{id}/altitude {"feet": 100}` keeps strike jets (e.g., `A-4Q`) wave-skimming at **`~16 ft`** — underneath **all three** British SAM floors until the final `200 ft` bomb-release pop-up! Use `--wave-skim` in `sp_strike_wave.py dive` to preserve this automatically.
- **Supersonic BVR Boom-and-Zoom & Aspect-Aware Missile Selection (`Mirage IIIEA` vs `Sea Harrier FRS.1`)**:
  - `fr_r550` has **`IsRearAspectOnly = True`** and cannot fire head-on, whereas `usn_aim-9l` is all-aspect (`IsRearAspectOnly = False`, `Pk = 0.85`). Omitting `"ammo"` on `POST /units/{id}/engage` lets `Mirage IIIEA` default to `fr_r550`, dragging Mirages into fatal low-speed turning dogfights against Sea Harriers.
  - Explicitly specify all-aspect SARH ammo (`"ammo": "fr_r530em"`, `10.8 nm`, `Pk = 0.55`), never spam re-engage (which cancels SARH guidance in flight), and exploit `Mach 2.2` (`996+ kts` at `28,000 ft` vs Harrier `Mach 1.3`) for high-speed BVR slashes and carrier-box decoy runs that soak `15+` `GWS-30` Sea Darts & `AIM-9L`s ahead of the strike wave. Delegating fighters to a dedicated fast subagent keeps BVR timing tight.
- **Target Prioritization (`HMS Hermes` vs `HMS Invincible`) & Heavy Bomb Selection**:
  - When a mission objective only requires sinking *one* carrier, strike the lighter-defended hull first: **`HMS Hermes` (`rn_cv_centaur`, `28,700t`)** carries only `16×` Sea Cat Mk 2 (`3.6 nm`, `Pk = 0.40`), with zero Sea Dart and zero Sea Wolf, whereas **`HMS Invincible` (`rn_cvs_invincible`)** carries `22×` Sea Dart and is typically shadowed by **`HMS Brilliant F90`** (`36×` Sea Wolf).
  - Equip `A-4Q StrikeHeavy` (`3× rn_mk13_1000lb`, `Power = 43, Large`) rather than `usn_mk-82_snakeye` (`Power = 32, Medium`) for `34%` greater blast power per bomb.
- **Dedicated Recon Eyes for Radar-Less Attackers (`A-4Q` + `S-2E`) & Self-Echo Awareness**:
  - `A-4Q` (`ara_a-4q`) has `NumberOfSensorSystems = 1` (cockpit visual only — zero onboard radar). Never waste time toggling radar on radar-less attackers; pair them with high-altitude standoff recon (`S-2E` Trackers at `24,000–30,000 ft`, staying `> 50 nm` clear of Sea Dart) to locate and track the carrier group.
  - Cross-check track candidates and coordinates carefully so own strike flights picked up as unknown tracks (self-echoes) are never misread as enemy bandits.
  - Split bombers into a synchronized **3-azimuth crescent (NW/N/NE)** around the target instead of flying single-file past a Sea Wolf frigate.
- **Post-Drop Egress Under Surviving CAP & Fleet AAW Cover**:
  - Keep Winchester/surviving strikers at `VeryLow` `580 kts` until `> 25 nm` clear of hostile surface ships, and watch for pursuing `FRS.1` Sea Harriers (30mm cannon chases remain lethal even after climbing for RTB).
  - Keep carrier AAW escorts (e.g., *Santísima Trinidad D-2*) radar ON and `Weapons Free` during recovery to intercept probes shadowing the returning wave (`GWS-30` Sea Dart kill on `T7211`).
- **Off-Map Airbase Limits & Surface Break-Formation**:
  - Off-map mainland airbases (e.g., Rio Gallegos / San Julián) only launch pre-assigned `Starting Airborne Flights` — they cannot launch reinforcements mid-mission.
  - In surface actions where fast destroyers need to break off from slower escorts/transports (AR01/AR02), call `POST /units/{id}/detach {}` before issuing speed/intercept orders.

## 10. Clean Withdrawal & Mission Completion
- Recover all airborne aircraft before turning the carrier/destroyer away at high speed if time allows.
- Always check the exact coordinates and radius of the withdrawal zone (a 1.5–5 nm radius area is easy to miss on a rough compass heading!).
- Call `waypointClear` before EVERY withdrawal `move` (remember `move` appends waypoints!), set Flank (`telegraph: 5`) for surface forces or max non-cavitating speed for submarines, and monitor passive sonar/ESM during high-compression transit.
