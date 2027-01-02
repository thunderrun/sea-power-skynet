# Commander and MCP in Skynet 2

Run [Install.bat](../Install.bat) with Sea Power closed. The game loads one BepInEx plugin in `BepInEx\plugins\SkynetCommander`. Disable separate Workshop copies of Commander and Agent Bridge. The plugin reads `SkynetMcp.path` to locate the Python client and preferences in `<InstallRoot>\mcp`. The default installation root is `%LOCALAPPDATA%\SeaPowerSkynet`. Private labs use their own data.

## Migrating an existing installation

The installer copies personal settings, portraits, translations, persona and the operator hold flag. It checks the new client before moving the entire old `StreamingAssets\dsh-spmcp` folder to `<InstallRoot>\backups\<id>`. If Steam is on another drive, it uses `<game>\SkynetBackups\<id>` to keep the move on one volume. Old orders, logs and binaries stay in the backup. Uninstalling Skynet leaves that backup alone.

Installation updates the generated `mcp.json` and `codex.toml` files. To migrate an enabled Codex registration created by Skynet, run **Connect-Codex.bat** and restart Codex. This checks the old interpreter and arguments, saves a copy of the config and updates just the script path. For other clients, use the new `mcp.json` entry.

## Check the connection

Start Sea Power, run `Check.bat`, then load a scenario. An MCP client can call `sp_ping({})` to check the loaded assembly, version and build stamp. Expect `engine=commander`, `assembly=SeaPowerAi.PlayerBridge`, `broker=SeaPowerAi.Adapter.Core.SurfaceCommandBroker` and `build.staleDll=false`. A menu ping confirms the plugin identity. The game's main object exists on the background scene, so `inGame` can be true at the menu. Check `sp_mission({})` for `inMission=true` and `sceneTransitionInProgress=false` before requesting a scenario snapshot. The following checks require a loaded scenario.

1. Call `sp_commander_snapshot({})`. The response contains `context`, `writable`, a map from Commander actor IDs to numeric Skynet unit IDs in `unit_ids`, and the native `observation`. Use `sp_commander_snapshot({"unit_id":13})` to restrict the own-unit list to one ship after substituting its actual ID.
2. Look up the actor's capabilities, formation role, settings and owned tasks. The ordinary `sp_units` and `sp_session_fleet` tools use the same owned roster. For opposing units use `sp_tracks`. Neither `all=1` nor a foreign unit ID reveals a hidden ship.
3. Leave the panel's player AI disabled when commanding your side over MCP. Operator HOLD blocks orders. To send a direct native order, copy the current context and a real actor ID. The example sets the speed of a formation leader.

```json
{
  "context": "<context from sp_commander_snapshot>",
  "order": {
    "actor_id": "<leader actor_id>",
    "kind": 2,
    "speed_knots": 21,
    "movement_scope": 1
  }
}
```

Pass that object to `sp_commander_order`. For an independent unit omit `movement_scope`. For existing Skynet workflows, `sp_set_speed({"unit_id":13,"knots":21})` builds the order inside the plugin. A delegated ticket for the general native order tool needs world scope.

4. Read `sp_commander_feedback({})` and match the returned `command_id`. The plugin keeps the latest 128 events for the current MCP session. Get a fresh observation and check `own_units[].platform_controls.command_speed_knots`. The hull may still be accelerating. On a timeout or interruption, inspect the task and the new state before issuing any further order. Reloading or changing the mission invalidates the context.

An order marked `Completed` with `command_only_completion=true` confirms that the game handled the command. Check the next observation after simulation time advances to confirm its effect. For example, selecting EMCON off on HMS Invincible can leave all emitters quiet. To use its air-search radar, call `sp_radars({"unit_id":13,"role":"air","state":"on"})` with the current unit ID. In `platform_controls.settings` look for `radar-air-search=on` and `emcon=off`. To go quiet, send `sp_emcon({"unit_id":13,"on":true})` and check both settings again.

## Native command vocabulary

| Kind | Native command | Typical inputs |
| ---: | --- | --- |
| 1 | Navigate | `navigation_policy`, `route_legs`, formation roster if needed |
| 2 | SetSpeed | `speed_knots`, formation scope for leaders |
| 3 | CancelOwnTask | `target_task_id` from the current actor |
| 4 | EngageEstimate | Available only for a compatible engagement profile |
| 5 | EngageContact | `track_id`, `rounds`, available weapon ID |
| 6 | RadioIdentify | `track_id` from this side's plot |
| 7 | SetPlatformSetting | e.g. `setting_id="emcon"`, `setting_value="on"` |

Use the [contract](adapter/SeaPowerAi.Contracts/Envelopes.cs) and current capabilities to construct accepted inputs. The broker checks the selected execution profile. The host supplies the session, command ID, snapshot sequence and deadlines. A rejected order ends that request. A successful submission is only one step toward a game effect.

## Which code runs

* [SurfaceBridgePlugin](adapter/SeaPowerAi.PlayerBridge/SurfaceBridgePlugin.cs) loads the in-game panel, companion and local MCP host. The host uses loopback port 19080. The companion can be switched off independently.
* [CommanderMcp](adapter/SeaPowerAi.PlayerBridge/CommanderMcp.cs) captures the current player observation and passes orders through [SurfaceCommandBroker](adapter/SeaPowerAi.Adapter.Core/SurfaceCommandBroker.cs) on the Unity thread. It exposes `GET /commander`, `POST /commander/order` and `GET /commander/feedback`.
* [CommanderOperations](adapter/SeaPowerAi.PlayerBridge/CommanderOperations.cs) translates existing Skynet unit commands. Receipts identify `native` or `skynet-extension`. Options outside the upstream wire vocabulary, including direct rudder control, use single-use in-process callbacks behind the broker's actor, scene, queue, rate and expiry checks. A remote order cannot register a callback. Campaign, editor, menu, map and time controls remain Skynet services in the same plugin.
* [The lab](../headless/README.md) uses an in-process mailbox and never starts the desktop MCP listener. `-CommanderBridge` permits scoped scenario checks. `-RevealAllBridge` is reserved for explicit campaign diagnostics. [Duels](../headless/DUELS.md) disable both paths. Each seat has an independent Commander link and sees its own plot and receipts.

To check this with a private copy of Carriers at War, initialize a lab using `Setup-Headless.bat` and run the command below with the printed lab directory. It changes orders in the disposable game, verifies speed, EMCON and a two-aircraft launch queue, checks refusal paths and writes a local `commander-smoke.json`.

```powershell
pwsh -File .\headless\Invoke-CommanderSmoke.ps1 -LabDirectory 'D:\MySeaPowerLab'
```
