# Sea Power Skynet

**English** · [简体中文](README.zh-CN.md)　|　[Prebuilt payload & SHA-256](payload/SHA256SUMS) · [Build & test](tools/README.md)

![Sea Power Skynet — a Sea Harrier flying above HMS Hermes at sunset](assets/skynet-banner.png)

**Give your AI the watch. Ask for the log.**

Skynet 2 runs on [Sea Power Commander](arena/). Its BepInEx plugin powers the in-game panel, the MCP tools for Codex and other clients, and both sides of a private AI match. Choose a commander for each side, watch at your own pace and review the orders and objectives afterward.

| Component | What you get |
| --- | --- |
| [MCP integration](arena/SKYNET_MCP.md) | Read the player picture, send orders through Commander’s `SurfaceCommandBroker` and check native feedback. |
| [External agent skill](commander/) | Read Commander snapshots, verify orders, manage campaigns and monitor play with `seapower-tactical-play`. |
| [Headless runner](headless/) | A separate game profile, repeatable runs, simulation logs and campaign reports. |
| [Skynet Commander](arena/) | The in-game Commander panel, AI on either side, delegation, tactical map, cinematic camera and replays. |
| [AI vs AI](headless/DUELS.md) | Player-controlled spectator games and fixed 1× benchmarks with separate side reports, receipts and a local debrief. |

## Carriers at War · Britain vs Argentina

In the [Falklands test match](headless/DUELS.md#falklands-integration-checks), Sea Power awarded Britain a victory at **1:00:07.6**. One Astra session sank ARA 25 de Mayo and kept HMS Invincible afloat for the required 30 minutes against Neon Orchestrator with Helium. The fleets have different starting conditions. Use paired games to compare commanders.

Use PowerShell 7.4+, Windows x64 and your Steam installation. Use Python 3.11+ on PATH in a source checkout. The first run creates a separate game copy under `%LOCALAPPDATA%\SeaPowerSkynet\arena-lab` and downloads verified runtimes. Leave space for the copy and recordings. The default test issues scripted orders without using a model account.

```powershell
.\Run-Duel.bat
.\Run-Duel.bat -Mode Helium -Seconds 300
.\Run-Duel.bat -Mode Live
.\Run-Duel.bat -Mode Replay
```

The model modes use your signed-in `codex.exe` and `agy.exe` and consume account quota. Britain uses a single GPT-6.3 Astra conversation. Argentina uses Helium for a short trial or Neon Orchestrator with Helium for **Live**. The **Team** mode runs separate Neon planner and Helium executor conversations. [Duel setup and scoring](headless/DUELS.md) covers the exact model IDs, limits and replay controls.

Add `-Spectator` to start in borderless fullscreen with a [live spectator map](headless/DUELS.md#follow-a-live-game). After the opening pause, use **Space** to pause or resume, **−** to slow down, **=** to speed up and **I** to return to 1× in Sea Power. Fast playback can cause AI orders to expire. Only fixed 1× games count toward benchmark scores.

Choose **Both sides** for all units, or **Britain** or **Argentina** for one fleet and its contacts. Use `.\Run-Duel.bat -Mode Watch -Spectator` to open the map during an existing match. Each AI still sees only its own side's information.

Run `.\Run-Duel.bat -Mode Watch` in a second terminal for live results. Use `-Mode Report` for an offline debrief and `-Mode Scores` to review local results. Add `-SwapSides` to reverse the fleets for one game. Use `-Paired` for two fresh games with the same settings, one per assignment.

For ordinary Steam play, exit the game and run `Install.bat`. Disable separate Workshop copies of Commander and Agent Bridge to prevent duplicate plugins. BepInEx loads Skynet Commander directly, so there is no Skynet entry in Mod Manager. The Commander panel appears at the top right of the main menu. If it is collapsed, click **Commander OFF**. When Codex has the watch through MCP, leave Commander’s player-side AI off.

## Skynet in action · UK07

Skynet posts live updates in chat during the mission and summarizes the results afterward.

[![Live UK07 updates](assets/uk07-live-run.png)](assets/uk07-live-run.png)

[![UK07 mission summary](assets/uk07-debrief.png)](assets/uk07-debrief.png)

## Get running

You need Windows x64, a supported Steam build (0.9.3/261116 or 0.9.3/261216) and write access to the game folder. `main` ships the prebuilt Commander bundle in `addons/` and a windowless lab controller in `payload/`. The installer uses Python 3.11+ on PATH or downloads a verified private runtime. It also verifies a private Node.js 24 download for the companion.

1. **Prepare BepInEx 5 x64.** If it’s already installed, keep it. Otherwise install [R.A.T.S. Keel](https://steamcommunity.com/sharedfiles/filedetails/?id=3835527459) using `KeelSetup.exe` from `steamapps\workshop\content\1286220\3835527459`. Skynet loads directly through BepInEx.
2. **Exit Sea Power.** Clone `https://github.com/thunderrun/sea-power-skynet.git` to a short local path or extract the Windows package. Run **`Install.bat`** to locate the game, check compatibility, install Commander and test MCP startup.
3. **Start Sea Power from Steam.** The Commander panel and local MCP connection share the same game plugin. You can leave the panel switched off when using only MCP.
4. **Double-click `Check.bat`** at the main menu. Look for `MCP OK` and `Live Commander SurfaceCommandBroker OK`. Keel can report zero running mods because BepInEx loads Commander directly. An offline check verifies installed files and the MCP client. Load a mission to test observations and orders.

### Connect an agent

The Python client lives in `%LOCALAPPDATA%\SeaPowerSkynet\mcp` by default. It sends requests to the single Commander plugin. Upgrading archives the old `dsh-spmcp` directory outside StreamingAssets and preserves preferences. If your agent used the old path, run **Connect-Codex.bat** again or refresh the path in your other client from `mcp.json`. [Migration and backups](arena/SKYNET_MCP.md)

**Codex** · With `codex.exe` on PATH, double-click **`Connect-Codex.bat`** and restart Codex. This optional step registers the `seapower` MCP server and copies the skill into `$CODEX_HOME\skills\seapower-tactical-play` (default `%USERPROFILE%\.codex\skills`). It leaves an existing skill intact and refuses to replace a different server of the same name.

**Other clients** · Open `%LOCALAPPDATA%\SeaPowerSkynet` and merge the `seapower` entry from `mcp.json` into your client’s MCP settings. A `codex.toml` snippet is also available. For skill-aware clients, copy `app\commander` into the client’s skills folder as `seapower-tactical-play`. See [MCP examples and authority](arena/SKYNET_MCP.md).

**Monitoring** · [Status and watch commands](commander/references/commander.md#monitoring) leave the game untouched by default. Clock changes and dismissal of informational notices require explicit options. The external skill is independent of the in-game commanders and AI duel prompts.

Try this first in a new conversation with your connected agent.

> Use sp_ping to check the Skynet and Commander versions, then sp_mission to tell me whether a scenario is loaded. Do not issue any game orders.

With the After Action Report open, call `sp_mission_debrief({})` or run `python -X utf8 commander/scripts/sp_ops.py debrief` from the repository root. This reads the grade, score, objectives and unit losses without closing the report. When the report is closed, the bridge returns `debriefOpen: false` and omits the results.

On the campaign map, preview a repair with `sp_campaign_repair({"ship":"General Belgrano C-4","validate_only":true})`. Use `sp_campaign_rearm` for ammunition. Review the quote before sending a ship away. See the [campaign commands](commander/README.md#campaign-repairs-and-rearming) for dispatch and verification.

Keep `127.0.0.1:19080` local, use a trusted client and save before granting control. Desktop MCP exposes your own roster and reported contacts. Only the explicitly enabled campaign referee can request the full picture in a private lab. Installation leaves gameplay, Steam settings and AI accounts alone.

## Optional windowless lab

Keep Steam running. You need **PowerShell 7.4+**, a Direct3D 11 GPU and free space for another game copy (about 19 GiB on the tested build). Double-click **`Setup-Headless.bat`**. It downloads and verifies BepInEx 5.4.23.6, then stages the game under `%LOCALAPPDATA%\SeaPowerSkynet\lab` with the separate `SeaPwrLab` profile. It does not copy the live bridge's private data. An existing matching lab is reused.

To run the five-second tutorial check, use PowerShell 7.

```powershell
$sky = Join-Path $env:LOCALAPPDATA 'SeaPowerSkynet'
& "$sky\app\headless\Invoke-HeadlessSmoke.ps1" -LabDirectory "$sky\lab" -Mission 'original/missions/Tutorials/Officer_Training_1.ini' -Seconds 5 -Speed 3
```

Look for `advanced_seconds` and `target_reached`. Each run writes a journal under `lab\runs`. [Campaign batches](commander/references/campaign-batches.md) require an explicit `-RevealAll` and a valid starting checkpoint. Ordinary installation and the tutorial leave that option off. The lab still uses the GPU and runs one session at a time per Windows user.

## Paths, updates and removal

| Task | Action |
| --- | --- |
| Steam detection failed | In PowerShell, run `.\Install.bat -GameDirectory "D:\SteamLibrary\steamapps\common\Sea Power"` with your game folder. Use a physical directory without junctions. |
| Update | Close the game and bridge clients, run `git pull` on `main` (or ask your AI agent to update) and run `Install.bat` again. It keeps custom settings, persona, portraits and translations. Replaced files are backed up under `%LOCALAPPDATA%\SeaPowerSkynet\backups`. |
| Diagnose | Look under `BepInEx\plugins\SkynetCommander` and inspect `BepInEx\LogOutput.log`. `Check.bat` returns 0 for a matching live plugin, 2 for an offline or incomplete setup, and 1 for an error. |
| Remove | Exit the game and run `Uninstall.bat`. It restores replaced originals and keeps edited files, backups, the private runtime and the optional lab. Remove any client entry you added (for Codex, `codex mcp remove seapower`) and review the copied skill separately. Save any lab results before deleting leftover files. |

## Development

The three source histories are preserved in this repository. See [credits and licenses](CREDITS.md) and [build and test instructions](tools/README.md). The installer uses Python 3.11+ on PATH or downloads a checksummed private copy.

This unofficial project requires your own copy of Sea Power. No Steam game files are distributed.
