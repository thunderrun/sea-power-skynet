# Sea Power with Skynet Commander

[SKILL.md](SKILL.md) is the `seapower-tactical-play` skill for external agents. It uses Commander's player-side observation, native orders and feedback. The in-game commanders and private duel players have their own prompts.

- [Commander tools and helpers](references/commander.md) covers the local API, unit IDs, order receipts and monitoring.
- [Campaign guide](references/campaign.md) covers deployment, servicing, saves and debriefs.
- [Isolated campaign batches](references/campaign-batches.md) covers explicitly requested full-information comparisons in a private lab.

## Use the skill

With Skynet installed, run `Connect-Codex.bat` to register the local MCP server and copy the skill into a fresh Codex profile. Restart Codex after connecting. Existing skill folders are preserved. To upgrade an older copy, back it up outside the skills directory and copy the current `app/commander` folder into its place as `seapower-tactical-play`.

For other clients, use the `seapower` entry in Skynet's `mcp.json` and copy the same folder to the client's skills directory. The default install root is `%LOCALAPPDATA%\SeaPowerSkynet`.
