# Skynet Commander

Skynet includes the native game adapter, companion host, web interface and tactical tools from [Sea Power Commander 0.17.1](https://github.com/heyustudio/sea-power-ai-mod/tree/3452fb691cdb57359a16580b4816f9127557f96e) by heyustudio. The original [MIT license](LICENSE) and [dependency notices](workshop/NOTICE.txt) travel with the component.

Use [the duel runner](../headless/DUELS.md) for Codex versus Antigravity in a private, windowless game. Use the in-game panel for normal interactive play, human versus AI, two AI commanders, cinematics or replay recording.

## Install in the Steam game

1. Prepare [R.A.T.S. Keel](https://steamcommunity.com/sharedfiles/filedetails/?id=3835527459) and exit Sea Power. Disable a separate Commander Workshop item first. Running both copies would load the same plugin ID twice.
2. In the Skynet checkout or extracted distribution, run `Install.bat -Commander`. The installer checks the game assembly, the add-on archive and the Windows x64 Node.js download. Supported builds are 0.9.3/261116 and 0.9.3/261216.
3. Start Sea Power from Steam. Open **Commander OFF** and choose **Enable Commander**. Leave both commander switches off for camera and recording alone.

The adapter lives in `BepInEx\plugins\SkynetCommander`. Data and provider settings are separate in `%LOCALAPPDATA%\SeaPowerSkynet\Commander`. Re-running the Skynet installer upgrades a managed copy. **Check.bat** verifies its files alongside the original bridge. **Uninstall.bat** removes the managed components and preserves personal settings, recordings, backups and private labs. A normal game and a duel are independent.

## Play

- **Providers and profiles.** Use **Connect a provider…** to sign in or configure an OpenAI-compatible endpoint, including Azure deployment mappings. **Test model** exercises a tool round trip without sending a mission. Keep keys out of prompts. You can clear credentials and delete custom endpoints from the provider menu.
- **Command structure.** Select **Player commander**, **Opponent commander** or both. Each side can have its own provider, model and profile. Start from Aggressive, Balanced or Cautious. Configure a single Theater commander or assign Fleet, Strike and Submarine commanders, customize their instructions and set review intervals. Profile edits apply to the next match.
- **Hand control back and forth.** Choose whether to delegate every unit on mission start. Right-click a unit or formation to change who controls it, including its flight deck. Existing waypoints can be replaced. Suspending a commander blocks new orders while previously issued orders can continue.
- **Mission orders.** Review the briefing, then press Play. The opponent can use your custom orders, mission-authored orders or a generated opening. In normal interactive mode only, the opening writer can send the player's briefing and objectives, initial opposing assignments and mission triggers including future events to the configured provider. The private duel disables this writer.
- **Communicate.** In **Event Log → Commanders**, select Theater or a task commander to read its messages. Send a directive to your Theater commander. **Commander → Open live game** opens the local tactical map with side selection, order feeds, contact details, weapon and flight deck status. You can ask for aircraft to be prepared and held until authorized.
- **Commands.** The bundled Theater supports side reports, changes, analysis, references, fuel and range checks, terrain sampling, delegation, routes, formations, identification, sensors, emissions, doctrine, submarine controls, flight operations, engagements and weapon control. See the [tool guide](docs/COMMANDER_TOOL_REVIEW.md) and [native action catalog](docs/NATIVE_ACTIONS.md).
- **Camera and replay.** Use **F6** to toggle the cinematic camera. Follow one or both sides and select a unit or identified contact to focus the view. **Record tactical replay** keeps snapshots. With recording off the transcript remains. Capture stays inactive in the Encyclopedia. **Auto-exit on completion** follows the game's result and continuation rules.

## Review

Open **Replays** to select a recording or import a Commander JSONL or a Tacview ACMI, ZIP or GZ file. Switch between the player's and opponent's side plots for a paired match. Tacview follows the recorder's viewpoint. Select a timestamp in the transcript to seek. Click the scenario title to read the selected side's briefing.

For a completed private duel, `Run-Duel.bat -Mode Replay` opens a temporary copy of both sides together. Use `-Mode Report` to regenerate the decision log and contact chart.

## Source and scope

Skynet builds from this directory using [the Windows build script](../tools/build_arena.py). The [architecture](docs/ARCHITECTURE.md), [native adapter](adapter/README.md), [original two-ship race](scenarios/README.md), Linux/Proton development helpers and camera playground are included. Historical experiments, research recordings and the upstream Steam publisher remain in [the original repository](https://github.com/heyustudio/sea-power-ai-mod). The Skynet build never publishes to their Workshop item.

[NTDS Icons](companion/web/public/fonts/ntds/SOURCE.txt) and other third-party materials retain their original licenses. This community project is unaffiliated with Triassic Games, MicroProse and the model providers.
