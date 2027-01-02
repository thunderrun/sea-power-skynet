# Two commanders in one Sea Power game

Run the included **Carriers at War** example from the Skynet root. The referee loads the British 1982 South Atlantic scenario in one private instance and gives each side its own command link. Start with `-Spectator` to control the clock yourself. A running Steam match and its saves are separate.

## First run

Use Windows x64, Steam with Sea Power installed, PowerShell 7.4 or later and Python 3.11 or later. An installed Skynet copy reuses its private Python. From a checkout, Python must be on PATH. Allow space for another copy of the game and two recordings. The default lab is `%LOCALAPPDATA%\SeaPowerSkynet\arena-lab`. Keep it outside the game directory.

```powershell
.\Run-Duel.bat
```

The scripted check uses no model accounts. It verifies the carrier speed readback on both sides before asking both flight decks for two aircraft. The referee also checks the new launch queues. Carrier flight operations can override speed commands. A script that receives only an acknowledgement fails the check.

On first use, the launcher verifies or stages Skynet's private game and BepInEx, installs the checksum-pinned Commander component and downloads Node.js 24.22.3 from nodejs.org and verifies its SHA-256 digest. To prepare Node offline, place the unmodified `node-v24.22.3-win-x64.zip` in the lab's `runtime` folder. The original game does not need a separate Commander installation for a duel.

## Choose the opposition

Sign into Codex and Antigravity CLI on the computer running the game. Run `codex login status`, `agy login --status` and `agy models` to check. Skynet finds the standalone Windows executables on PATH or the standard user installation for Antigravity. The selected accounts provide inference and may consume quotas or incur charges. Only model modes call these services.

| Command | Britain | Argentina |
| --- | --- | --- |
| `.\Run-Duel.bat -Mode Helium -Seconds 300` | Single Astra | One Helium session |
| `.\Run-Duel.bat -Mode Live` | Single Astra | Antigravity Neon Orchestrator with Helium |
| `.\Run-Duel.bat -Mode Team` | Single Astra | A separate Neon planner and Helium executor |
| `.\Run-Duel.bat -Mode Preflight` | Readiness check | Orchestrator readiness check, no game |

- **Britain** uses one Codex app-server process and one ephemeral `gpt-6.3-astra` conversation per game. Delegation and shell features are disabled.
- **Live** selects `gemini-pro-orchestrator-neon` and sets `gemini-4-neon-high` as planner and `gemini-helium-high` as executor for this session. The generic Orchestrator ID can select a different model. There is no automatic switch to Carbon or Hydrogen. Internal plan handoff is allowed. When stream metadata does not identify Helium on a turn, Skynet explicitly sends the draft and the same side's report to a persistent Helium session for execution review. The referee records native observations and explicit reviews separately.
- **Team** uses two independent Antigravity CLI conversations with those same model IDs. Skynet passes each Neon draft to Helium and uses the resulting order batch. This mode is useful when the provider's built-in Orchestrator is unavailable.
- **Helium** uses only `gemini-helium-high` for Argentina. A Helium trial is labeled separately from an Orchestrator match.

To play one game with the roles reversed, add `-SwapSides`. Antigravity controls Britain and Astra controls Argentina. The mission, objectives and fog of war stay with each fleet.

For a two-game benchmark use `-Paired` with Helium, Team or Live. The first game uses the table above. The second starts a fresh game and model sessions with sides reversed. Both games use the same scenario, seed, time limit and review interval. This option can consume two games’ worth of model usage. An error stops the pair. The launcher prints the scoreboard after both games.

```powershell
.\Run-Duel.bat -Mode Helium -Paired -Seconds 120
```

A two-minute exercise checks the two seat assignments and will normally produce two time limits. For a full match, choose a horizon long enough for the mission’s delayed victory conditions.

If Antigravity requires a proxy, set `$env:SKYNET_AGY_PROXY` to your local proxy URL in the calling PowerShell session. The override applies only to the Antigravity CLI child processes. No proxy is configured by default. Do not put credentials in the repository.

## Match rules

The default is `original/missions/Campaign Scenarios/South Atlantic 1982/Carriers At War - Britain (1982).ini`, seed 1982. Britain must sink the Argentine carrier and keep HMS Invincible afloat through the subsequent 30 minutes. Argentina receives an opening objective based on the Argentine scenario's public briefing and its own observations. The referee never reads future triggers to supply a player. The scenario determines the forces and their starting positions.

1. Both Commander links must attach at time zero. The two clients independently prepare opening orders during the briefing pause. The game starts when both have answered. The first orders are sent after the clock starts.
2. Each client sees only its own detached Commander report, known contacts and previous receipts. Both MCP transports, live web controls and the built-in opposing brief writer are disabled in a duel. The referee has access to both sides' files. Treat it as trusted local software.
3. **Benchmark games** run at a fixed **1×**. In **spectator games**, the viewer controls the speed for both sides. Neither AI receives a time control. The normal review period is 90 simulated seconds. A new track or unit can bring a review forward, with the same minimum interval on both sides. Each side has at most one pending decision.
4. A batch can contain up to 12 game orders. The host checks the side, session, live link, actor, action schema and clock. Orders older than 120 game seconds expire. The referee never retries a batch with an unknown outcome. The transport supports route and formation orders, sensors, doctrine, aircraft, submarine controls, identification, targeting, countermeasures and wire guidance. The normal interactive Theater has additional read and analysis tools.
5. Sea Power's native Victory or Defeat determines the winner from the player perspective. A time limit, driver failure or missing record cannot award victory. Counts of accepted orders do not prove their effects. A unit disappearing from a plot alone does not count as a loss.

Use `-Seconds` for the match horizon (20 to 43,200 game seconds), `-ReviewSeconds` for the normal review period (15 to 600), `-Seed` for a signed 32-bit game seed and `-LabDirectory` or `-GameDirectory` for a custom installation. The default horizon is 35 seconds for scripted checks, 300 for Helium and 10,800 for Live and Team. `-Mission` accepts a path under the private game's StreamingAssets. Other missions use their own reports and generic side instructions. Scripted mode requires a controllable carrier with suitable aircraft on each side.

## Follow a live game

Add `-Spectator` when starting a duel to open the private copy of Sea Power in borderless fullscreen at desktop resolution. For Gemini Orchestrator as Britain and a single Astra session as Argentina, run

```powershell
.\Run-Duel.bat -Mode Live -SwapSides -Spectator
```

The game waits for both opening decisions and starts at **1×**. After that, use the time controls inside Sea Power. The default keys are **Space** to pause or resume, **−** to slow down, **=** to speed up and **I** to return to 1×. The game can still adjust its own speed for events. The referee waits through player pauses and checks the time limit in simulated seconds. No new reviews start during a pause. A model already thinking can finish its answer while paused.

Fast playback leaves the models less time to respond. At 10×, the 120-game-second order expiry window is only 12 real seconds. Skynet drops stale orders and asks for a fresh decision. For a scored 1× benchmark, start without `-Spectator`. Interactive games keep their result and replay but are excluded from benchmark wins and paired comparisons. Attaching a browser map with `-Mode Watch` does not change the clock mode of an existing game.

**F6** toggles the cinematic camera, initially set to cover both fleets. The game's tactical map keeps the player side's contact filters. Use **Alt+Tab** to switch between the game and the read-only browser map.

- **Both sides** opens by default. Teal triangles mark British units and orange diamonds mark Argentine units. This view uses each side's own recorded positions and omits estimated contacts to avoid showing the same unit twice.
- **Britain** and **Argentina** each show that fleet and its reported contacts. Changing the view leaves the commanders' observations, orders and side assignments unchanged.
- Select a commander to jump to its roster. Select a unit to inspect its position, course, speed, route and loadout, then click **Follow** to track it. **Fit both** brings both fleets back into view.

Closing the map leaves the match running. Reopen `spectator.html` in the printed duel directory or attach the map to an existing duel, including one started without a game window, with

```powershell
.\Run-Duel.bat -Mode Watch -Spectator
```

When attaching to a headless duel, keep the new terminal open to refresh the map. A graphical duel already runs its own map feed. Use `-NoBrowser` with Watch to print the local page path without opening it.

For a separate summary of either a headless or visible duel, open a second PowerShell window after both links have attached.

```powershell
.\Run-Duel.bat -Mode Watch
```

The local `watch.html` shows both fleets' contact counts, decisions, order receipts, recorded takeoffs and losses. It refreshes every ten seconds. Expand a receipt for the game's own timestamps, status or rejection reason. The viewer reads the two recordings and referee logs without a network listener or access to game controls. Keep it away from the competitors. Use `-NoBrowser` to print the local path without opening it. Closing the spectator console leaves the game running.

## Results and replay

```powershell
.\Run-Duel.bat -Mode Report
.\Run-Duel.bat -Mode Replay
.\Run-Duel.bat -Mode Replay -VerifyOnly
.\Run-Duel.bat -Mode Scores
```

**Report** and **Replay** use the latest completed match. Add `-RunId` and the run ID printed by the launcher to select an earlier match. **Replay** opens the bundled Commander viewer with a temporary copy of both plots. Choose a match and switch sides or seek by timestamp. Press Enter in the console to close the viewer. **VerifyOnly** checks the actual local HTTP responses for a paired recording and both roles without opening a browser. The replay command checks the plugin installation, so wait for the current game to finish before running it.

**Scores** reads existing model matches in the lab and writes `scores.json` without contacting a model. It reports native wins separately for Helium, Live and Team. It keeps time limits, interruptions, unfinished games and unverifiable records separate. A counted win requires the game's Victory or Defeat, a verified 1× clock, both model confirmations, one Astra instance, evidence of Helium participation and no outstanding receipt. The report also links each submitted command ID to its own side’s Commander log. A missing, duplicated or crossed ID excludes a result from the count. Host refusals before submission are reported separately. A matched block requires equal numbers of decided games with the roles reversed and matching mission, seed, build, runner, mode, duration limit and review period. Earlier records without those checksums cannot form matched blocks. The raw win counts include unpaired games and do not establish a model ranking.

Each run lives in `runs\<run-id>` under the lab.

| File | Contents |
| --- | --- |
| `duel.json` | Mode, seed, game build, local checksums, live state, model confirmations, handoffs, order totals and verdict |
| `watch.html` | Optional read-only spectator page generated by Watch |
| `debrief.html`, `debrief.json` | Offline contact graph, decision times, events, recorded losses, objectives and order summaries |
| `journal.jsonl` | Game clock, notices, speed checks and native result |
| `decisions.jsonl` | Public order summaries, order batches and receipts |
| `commander\matches\` | Separate player and opponent recordings |
| `loader.log`, `unity.log` | Local startup and game diagnostics |

Keep recordings and logs private. A single match tests integration. These sides have different forces, starting conditions, opportunities and objectives. For comparisons, repeat with agreed limits and multiple seeds, record the exact game and model builds, and separate timeouts and technical interruptions from losses. Seeding the exposed game generators does not guarantee deterministic simulation or model behavior.

## Falklands integration checks

### Carriers at War, full Orchestrator match

Sea Power 0.9.3 build 261116 returned **Victory for Britain** at 1:00:07.6. Britain sank ARA 25 de Mayo at 30:07.6 and kept HMS Invincible afloat for the next 30 minutes. Both objectives were marked complete. The referee stopped on the game's first decisive status, before the separate mission-ended flag. The British scenario used seed 1982, a 90-second review interval, a three-hour horizon and the Commander 0.17.1 duel adapter. This run preceded the change making Commander the desktop engine too.

| Metric | Britain · Astra | Argentina · Neon Orchestrator + Helium |
| --- | ---: | ---: |
| Completed decisions | 58 | 55 |
| Median response time | 3.92 s | 25.61 s |
| Proposed orders | 184 | 121 |
| Refused before submission | 20 | 13 |
| IDs matched to the correct broker | 164 / 164 | 108 / 108 |
| Accepted or acknowledged | 163 | 107 |
| Cancelled by broker | 1 | 0 |
| Rejected by broker | 0 | 1 |
| Recorded takeoffs | 20 | 2 |
| Recorded weapon launches | 15 | 23 |
| Recorded losses | 1 | 6 |

The British side lost Black 1-1. Argentina lost its carrier, one S-2E, two Super Étendards and two A-4Cs. Each loss was reported by the owning side. The two A-4Cs shared a display name and had distinct actor IDs.

The clock audit passed all 122 steps at 1×. The two replays contained 3,600 and 3,599 player and opponent snapshots respectively. Both plots loaded in the replay viewer. All 272 broker submissions matched the sending side. No duplicate sends, crossed IDs, missing feedback or unattributed commands were found.

Codex ran a single `gpt-6.3-astra` instance. Antigravity reported `gemini-pro-orchestrator-neon` with 55 handoffs. Its event stream did not identify the internal worker. A separately confirmed `gemini-helium-high` session reviewed all 55 drafts before orders were submitted. The two latency measurements therefore cover different workflows.

This was one game with fixed fleet assignments. No model ranking follows from it. Three interrupted Orchestrator setup and development runs were excluded from the win count. The public repository includes these aggregate results only. Full transcripts, player plots and credentials stay local.

### Scripted and Helium checks

On Sea Power 0.9.3 build 261116, the game acknowledged both speed orders at 1.13 game seconds and both launch orders at 2.17 seconds. The scripted probe separately confirmed the commanded speeds of 21 and 18 knots and the two new launch queue entries.

The initial five-minute model test used the British scenario at 1× with seed 1982. The referee recorded 302 snapshots per side. Both objectives were active at the time limit, so the trial ended without a verdict. This short run was used to check the transport and replay before adding the synchronized opening briefing.

| Fleet | Controller | Decisions | Orders accepted or acknowledged | Takeoffs | Recorded losses |
| --- | --- | ---: | ---: | ---: | ---: |
| Britain | GPT-6.3 Astra | 7 | 30 / 30 | 4 | 0 |
| Argentina | Helium High | 9 | 30 / 30 | 5 | 0 |

### Commander as the shared game engine

On build 261116 the Skynet 2 installer loaded one BepInEx plugin in an isolated desktop copy. The MCP client exposed 122 tools. The roster, map and formation views matched the six British ships. An enemy roster request returned zero ships. On HMS Invincible, the next observations confirmed a 21-knot command, air-search radar activation, silence under EMCON, a running route and two queued Sea Harriers. The separate [in-game check](../arena/SKYNET_MCP.md) also rejected a stale context, spoofed command ID, foreign actor and missing loadout.

The installed duel runner repeated the 35-second scripted check at 1×. It confirmed the speed and two-aircraft queue on each carrier through the same Commander build.

The installed runner also completed `-Mode Helium -Paired -Seconds 120` with seed 1982. Each game used fresh sessions, a synchronized opening and 1× speed. All 93 submitted orders matched their own side's broker. Both games reached the time limit with zero recorded losses. Neither counted as a win.

| Game | Britain · decisions · orders | Argentina · decisions · orders |
| --- | --- | --- |
| 1 | Astra · 3 · 18 | Helium High · 4 · 26 |
| 2 | Helium High · 3 · 24 | Astra · 4 · 25 |

For regular Steam play, see [Skynet Commander](../arena/README.md).
