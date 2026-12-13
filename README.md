# Sea Power Skynet

**English** · [简体中文](README.zh-CN.md)　|　[Download for Windows x64](https://github.com/thunderrun/sea-power-skynet/releases/latest/download/Sea-Power-Skynet-Windows-x64.zip) · [Release notes and SHA-256](https://github.com/thunderrun/sea-power-skynet/releases/latest)

![Sea Power Skynet — a Sea Harrier flying above HMS Hermes at sunset](assets/skynet-banner.png)

**Give your AI the watch. Ask for the log.**

Skynet connects an MCP client such as Codex to *Sea Power: Naval Combat in the Missile Age*. Ask the agent to read the current scenario, check progress or play under your direction. The optional runner can load a scenario in a separate, windowless copy of the game and record what happened.

| Component | What you get |
| --- | --- |
| [Bridge](bridge/) | An in-game plugin and a local MCP server. Start with a read-only connection check. |
| [Commander](commander/) | The `seapower-tactical-play` skill, references and Python helpers for your agent. |
| [Headless runner](headless/) | A separate game profile, repeatable runs, simulation logs and campaign reports. |

## Skynet in action · UK07

At **minute 59 of 70**, the agent reports that all 11 amphibious ships are intact and no friendly units have been hit. It then switches back to 5× speed for the remaining 11 minutes.

[![Live UK07 chat showing mission updates and a fleet status report](assets/uk07-live-run.png)](assets/uk07-live-run.png)

The **UK07 debrief** breaks down the results by wave. The agent reports that all 12 Sea Harriers survived, friendly forces took no losses and 13 units earned Veteran status.

[![UK07 debrief with a timeline of each wave, outcomes and promotions](assets/uk07-debrief.png)](assets/uk07-debrief.png)

## Get running

You need the Windows x64 Steam game, write access to its folder and a compatible mod loader. The release ZIP includes both prebuilt plugins and a private Python runtime. No Git, compiler or system Python installation is needed.

1. **Prepare the loader once.** If you already use Keel or [standalone AnchorChain](https://seapower-modders.github.io/AnchorChain/install-anchor-chain.html), keep it. Otherwise subscribe to [R.A.T.S. Keel](https://steamcommunity.com/sharedfiles/filedetails/?id=3835527459) on Steam, open its Workshop folder under `steamapps\workshop\content\1286220\3835527459` and run `KeelSetup.exe` → **Install**.
2. **Exit Sea Power.** [Download the Windows ZIP](https://github.com/thunderrun/sea-power-skynet/releases/latest/download/Sea-Power-Skynet-Windows-x64.zip), extract it to a short local path, then double-click **`Install.bat`**. It finds Steam libraries, verifies the plugins, installs the bridge and checks MCP startup. A missing loader produces a warning.
3. **Open Mods in the game.** Enable your loader and **Sea Power Agent Bridge**, then restart the game. Enable only one copy of the bridge if you also use a Workshop version.
4. **Double-click `Check.bat`** at the main menu. Look for `MCP OK` and `Live game bridge OK`. An offline result means the local client started but the game connection is still unverified.

### Connect an agent

**Codex** · With `codex.exe` on PATH, double-click **`Connect-Codex.bat`** and restart Codex. This optional step registers the `seapower` MCP server and copies the skill into `$CODEX_HOME\skills\seapower-tactical-play` (default `%USERPROFILE%\.codex\skills`). It leaves an existing skill intact and refuses to replace a different server of the same name.

**Other clients** · Open `%LOCALAPPDATA%\SeaPowerSkynet`. Merge the `seapower` entry from `mcp.json` into your client's MCP settings. A `codex.toml` snippet is also available. For skill-aware clients, copy `app\commander` into the client's skills folder as `seapower-tactical-play`. The [optional in-game chat setup](bridge/doc/DEPLOY.md) has separate requirements.

Try this first in a new conversation with your connected agent.

> Check the Sea Power connection with sp_ping. Tell me the game version and whether a scenario is loaded. Do not issue any game orders.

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
| Update | Close the game and bridge clients, extract the new release and run `Install.bat` again. It keeps custom settings, persona, portraits and translations. Replaced files are backed up under `%LOCALAPPDATA%\SeaPowerSkynet\backups`. |
| Diagnose | The mod lives under `Sea Power_Data\StreamingAssets\dsh-spmcp`. Inspect `BepInEx\Keel-report.txt` or `BepInEx\LogOutput.log`. `Check.bat` returns 0 for a live match, 2 for an offline or incomplete setup, and 1 for an error. |
| Remove | Exit the game and run `Uninstall.bat`. It restores replaced originals and keeps edited files, backups, the private runtime and the optional lab. Remove any client entry you added (for Codex, `codex mcp remove seapower`) and review the copied skill separately. Save any lab results before deleting leftover files. |

## Development

The three source histories are preserved in this repository. See [credits and licenses](CREDITS.md) and [build and test instructions](tools/README.md). GitHub's automatic source archives omit the bundled Python ZIP. The source installer uses Python 3.11+ on PATH or downloads a checksummed private copy.

This unofficial project requires your own copy of Sea Power. No Steam game files are distributed.
