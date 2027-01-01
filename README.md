# Sea Power Skynet

**English** · [简体中文](README.zh-CN.md)　|　[Prebuilt payload & SHA-256](payload/SHA256SUMS) · [Build & test](tools/README.md)

![Sea Power Skynet — a Sea Harrier flying above HMS Hermes at sunset](assets/skynet-banner.png)

**Give your AI the watch. Ask for the log.**

Skynet connects an MCP client such as Codex to *Sea Power: Naval Combat in the Missile Age*. Ask the agent to read the current scenario, check progress or play under your direction. The optional runner can load a scenario in a separate, windowless copy of the game and record what happened.

| Component | What you get |
| --- | --- |
| [Bridge](bridge/) | An in-game plugin and a local MCP server. Start with a read-only connection check. |
| [Commander](commander/) | The `seapower-tactical-play` skill, references and Python helpers for your agent. |
| [Headless runner](headless/) | A separate game profile, repeatable runs, simulation logs and campaign reports. |
| [Skynet Commander](arena/) | The in-game Commander panel, AI on either side, delegation, tactical map, cinematic camera and replays. |
| [AI vs AI](headless/DUELS.md) | One game at 1× with independent side reports, order receipts and a local match report. |

## Carriers at War · Britain vs Argentina

Use PowerShell 7.4+, Windows x64 and your Steam installation. Use Python 3.11+ on PATH in a source checkout. The first run creates a separate game copy under `%LOCALAPPDATA%\SeaPowerSkynet\arena-lab` and downloads verified runtimes. Leave space for the copy and recordings. The default test issues scripted orders without using a model account.

```powershell
.\Run-Duel.bat
.\Run-Duel.bat -Mode Helium -Seconds 300
.\Run-Duel.bat -Mode Live
.\Run-Duel.bat -Mode Replay
```

The model modes use your signed-in `codex.exe` and `agy.exe` and consume account quota. Britain uses a single GPT-6.3 Astra conversation. Argentina uses Helium for a short trial or Neon Orchestrator with Helium for **Live**. The **Team** mode runs separate Neon planner and Helium executor conversations. [Duel setup and scoring](headless/DUELS.md) covers the exact model IDs, limits and replay controls.

During a match, run `.\Run-Duel.bat -Mode Watch` in a second terminal for a read-only spectator view. Use `-Mode Report` for an offline debrief and `-Mode Scores` to review local results. Repeat a model matchup with `-SwapSides` to give the commanders the opposite fleets.

To use Commander during ordinary Steam play, exit the game and run `Install.bat -Commander`. Keep a separate Workshop copy of Commander disabled. Open **Commander OFF** at the main menu and enable the features you want. The original `Install.bat` command still supports bridge-only installations.

## Skynet in action · UK07

Skynet posts live updates in chat during the mission and summarizes the results afterward.

[![Live UK07 updates](assets/uk07-live-run.png)](assets/uk07-live-run.png)

[![UK07 mission summary](assets/uk07-debrief.png)](assets/uk07-debrief.png)

## Get running

You need the Windows x64 Steam game, write access to its folder and a compatible mod loader. The `main` branch ships both prebuilt plugins in `payload/`, and `Install.bat` uses Python 3.11+ on PATH or auto-downloads a checksummed private runtime. No compiler is needed — clone `main` directly or ask your AI coding agent to clone it and run `Install.bat`.

1. **Prepare the loader once.** If you already use Keel or [standalone AnchorChain](https://seapower-modders.github.io/AnchorChain/install-anchor-chain.html), keep it. Otherwise subscribe to [R.A.T.S. Keel](https://steamcommunity.com/sharedfiles/filedetails/?id=3835527459) on Steam, open its Workshop folder under `steamapps\workshop\content\1286220\3835527459` and run `KeelSetup.exe` → **Install**.
2. **Exit Sea Power.** Clone `https://github.com/thunderrun/sea-power-skynet.git` to a short local path (or ask your AI agent to clone it), then run **`Install.bat`**. It finds Steam libraries, verifies the plugins, installs the bridge and checks MCP startup. A missing loader produces a warning.
3. **Open Mods in the game.** Enable your loader and **Sea Power Agent Bridge**, then restart the game. Enable only one copy of the bridge if you also use a Workshop version.
4. **Double-click `Check.bat`** at the main menu. Look for `MCP OK` and `Live game bridge OK`. An offline result means the local client started but the game connection is still unverified.

### Connect an agent

**Codex** · With `codex.exe` on PATH, double-click **`Connect-Codex.bat`** and restart Codex. This optional step registers the `seapower` MCP server and copies the skill into `$CODEX_HOME\skills\seapower-tactical-play` (default `%USERPROFILE%\.codex\skills`). It leaves an existing skill intact and refuses to replace a different server of the same name.

**Other clients** · Open `%LOCALAPPDATA%\SeaPowerSkynet`. Merge the `seapower` entry from `mcp.json` into your client's MCP settings. A `codex.toml` snippet is also available. For skill-aware clients, copy `app\commander` into the client's skills folder as `seapower-tactical-play`. The [optional in-game chat setup](bridge/doc/DEPLOY.md) has separate requirements.

Try this first in a new conversation with your connected agent.

> Check the Sea Power connection with sp_ping. Tell me the game version and whether a scenario is loaded. Do not issue any game orders.

With the After Action Report open, call `sp_mission_debrief({})` or run `python -X utf8 commander/scripts/sp_ops.py debrief` from the repository root. This reads the grade, score, objectives and unit losses without closing the report. When the report is closed, the bridge returns `debriefOpen: false` and omits the results.

On the campaign map, preview a repair with `sp_campaign_repair({"ship":"General Belgrano C-4","validate_only":true})`. Use `sp_campaign_rearm` for ammunition. Review the quote before sending a ship away. See the [campaign commands](commander/README.md#campaign-repairs-and-rearming) for dispatch and verification.

The bridge can change game state. Keep `127.0.0.1:19080` local, use a trusted client and save before granting control. Installation does not start gameplay, enable reveal-all, edit Steam settings or connect an AI account.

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
| Diagnose | The mod lives under `Sea Power_Data\StreamingAssets\dsh-spmcp`. Inspect `BepInEx\Keel-report.txt` or `BepInEx\LogOutput.log`. `Check.bat` returns 0 for a live match, 2 for an offline or incomplete setup, and 1 for an error. |
| Remove | Exit the game and run `Uninstall.bat`. It restores replaced originals and keeps edited files, backups, the private runtime and the optional lab. Remove any client entry you added (for Codex, `codex mcp remove seapower`) and review the copied skill separately. Save any lab results before deleting leftover files. |

## Development

The three source histories are preserved in this repository. See [credits and licenses](CREDITS.md) and [build and test instructions](tools/README.md). The installer uses Python 3.11+ on PATH or downloads a checksummed private copy.

This unofficial project requires your own copy of Sea Power. No Steam game files are distributed.
