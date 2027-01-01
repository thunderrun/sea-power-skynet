# Developer guide

For the player’s Workshop installation, see the [user guide](../README.md). For design decisions and prompt/tool writing, see [AGENTS.md](../AGENTS.md).

## Isolated development environment

On Linux, use the Steam game and subscribed Keel item as read-only sources. Install Node.js 22.19 or later, npm, Python 3.9+ and the .NET 10 SDK. Have Proton Experimental and Steam Linux Runtime 4 installed. From the checkout you want to test:

```sh
npm ci
npm run dev:setup    # once per machine; reuses an existing sandbox
npm run dev:game     # launch the private game via Proton
```

The default root is `~/.local/share/sea-power-commander-dev` (override with `SPAI_DEV_ROOT` outside Steam). Allow roughly 20 GB for a separate, writable game copy. Setup copies the game without production mods, user missions or logs, installs Keel locally in the copy, and stages the current checkout as a local mod. It caches the pinned BepInEx and Windows Node archives; `dev:setup -- --bepinex-zip PATH --node-zip PATH` uses local downloads. Use `--game-dir PATH` for another Steam library; `--steam`, `--runtime`, and `--proton` select non-default Steam/Proton tools. No Steam launch-option change is needed.

**Iteration:** exit the development game and run `npm run dev:deploy` from the worktree under test, then `npm run dev:game`. Deployment replaces only the generated local Commander item. The game copy, loader, `compatdata/` prefix, saves, credentials and recordings persist. When the Steam game or Keel updates, exit the development game and run `npm run dev:sync` to refresh the stock game copy and Keel in place while preserving sandbox config, user data and local mods, then run `npm run dev:deploy`. To retire a sandbox, stop its game and host and archive that root; it contains the developer’s data.

**Use the in-game menu** to exercise the shipped startup and settings flow. The packaged development host uses the private Proton profile and `http://127.0.0.1:34732/`. Workshop and local builds have **Play** (live map and commander chat), **Commanders**, and **Replays**. Local builds also have **Catalog**; the external development host adds the scenario launcher to **Play**.

**For source-host debugging**, run `npm start` from the worktree you’re testing instead of `dev:game`. Open the printed development URL and launch the private game from **Play** (scenario picker or **Open game menu**). The in-game **Commander** controls are the same in both modes. The source host uses Linux Node, `data/` for match files, and `config/` for provider setup under the same sandbox root; its settings and credentials are separate from the Proton-hosted mode. Configure test providers there; do not copy production credentials. Offline CI does not need a Steam install or sandbox.

**Memory diagnostics:** `dev:game` and games launched from **Play** (including Beta) write a sample every 10 seconds to `cache/memory.jsonl` under the sandbox root. The next launch moves it to `cache/memory.previous.jsonl`. Each line includes UTC time, system RAM and swap headroom, and the game process tree and companion sorted by resident memory. Compare `anon_kib`, `rss_kib` and `swap_kib` for the same `pid` and `start_ticks` over time. With `notify-send` available, the launcher requests one desktop warning per launch if available RAM drops below 20%. Exit the mission to check whether memory recovers. Keep these logs local.

### Local Beta launcher

**Sea Power Commander Beta** is the GNOME shortcut for the local build from `main`. With the sandbox game and host stopped, run these commands from your main checkout to update Beta and its shortcut:

```sh
git pull --ff-only
npm ci
npm run dev:deploy
npm run desktop:install
```

The shortcut opens the companion from the main checkout and uses the same isolated game copy as worktree builds by default. Exit the game and stop the host before switching builds or modes; clicking the shortcut while the sandbox companion is running reopens that companion. After deploying a worktree build, run `npm run dev:deploy` from `main` to switch the installed mod back to Beta. Steam Workshop updates are separate from this local Beta.

If the shortcut already points at another checkout, set `Path=` in its existing `.desktop` file to your main checkout before running `desktop:install`. This keeps the existing GNOME pin.

## Where to work

| Question | Start here |
| --- | --- |
| How do observations reach a commander? | [Architecture](ARCHITECTURE.md), [player-side contact catalog](NATIVE_CONTACT_INFO.md) |
| How do I change a role or tool? | [Role prompts](../companion/host/commander-prompts.ts), [tool declarations](../companion/host/theater.ts), [tool reference](COMMANDER_TOOL_REVIEW.md) |
| What native operations have evidence? | [Action catalog](NATIVE_ACTIONS.md), [managed adapter](../adapter/README.md), [research](../research/README.md) |
| How do I audition cinematic shots without starting the game? | [Standalone 3D shot playground](../tools/shot-playground/README.md) — `npm run playground` |
| Where are the earlier experiments? | [MVP archive and historical documentation](../archive/mvp-python/README.md) |

Use a scoped [issue](https://github.com/heyustudio/sea-power-ai-mod/issues) for plans, findings and blockers. The [v2 companion epic](https://github.com/heyustudio/sea-power-ai-mod/issues/98) is closed; its comments record the implementation history.

## Staging the Windows Workshop item on Linux

Use the local game references for 0.9.3/build 261116 or 0.9.3/build 261216 and the `BepInEx/core` folder from Keel’s clean-install BepInEx 5.4.23.2. Run `npm ci`; download the [official Node 24.22.3 Windows x64 ZIP](https://nodejs.org/dist/v24.22.3/node-v24.22.3-win-x64.zip) and keep it outside the checkout. The packager verifies its digest and stages a new directory without changing the game:

```sh
python3 workshop/package.py --game-dir "$SEA_POWER_GAME_DIR" --bepinex-dir "$BEPINEX_CORE" \
  --node-zip "$HOME/Downloads/node-v24.22.3-win-x64.zip" --output dist/workshop/SeaPowerCommander
```

The host is bundled from the lockfile installation, with provider code loaded on demand. The QuickJS worker and WASM, Windows x64 credential addon, and dependency notices ship alongside the bundles. Staging requires no second npm install. The Windows CI smoke runs the staged Node executable, including a local provider tool round trip after restart.

### Updating the existing Workshop beta

For each new Workshop release, bump [`VERSION`](../VERSION) to a `major.minor.patch` newer than the published version. Merge the bump into `main` before running the publish rehearsal. Keel and both Commander menus use this number; the menus also show the short Git revision when available.

Exit Sea Power and log in to Steam as the owner of the [Commander item](https://steamcommunity.com/sharedfiles/filedetails/?id=3848399147). Use the configured Linux development environment to rehearse and submit from the same `main` commit containing the new version:

```sh
npm run workshop:publish -- --dry-run
npm run workshop:publish -- --submit --notes "Describe this release"
```

`--submit --notes` uploads the build and changelog and keeps the current Steam description, tags and cover. Both commands skip `workshop/description.txt` and `workshop/preview.jpg`. To replace the description, tags and cover from this checkout, add `--update-listing` to both commands. The publisher then checks the new description, tags and preview handle and verifies that the title, visibility and dependencies stayed the same.

The default is a read-only Steam rehearsal. Each run stages a fresh release using the private game's references and cached Node archive, prints the commit, dirty flag, file count, size and digest, and starts a dedicated sandbox game. A temporary development-only helper checks the release digest and queries the fixed item through the game's logged-in Steam session. Both modes require the correct app, item owner, public visibility and Keel (`3835527459`) dependency. No password is passed to the script. The helper exits its own game when finished.

Under `$SPAI_DEV_ROOT/publishes/<run-id>/` (default root above), `request.json` identifies the payload. `before.json` records the listing; `submitting.json` records entry into submission; `accepted.json` records Steam's success callback. `verified` in `result.json` means a subsequent read showed a newer update time on the same item with the listing and dependencies preserved. The digest identifies the **local** payload, not a byte-for-byte verification of a subscriber download. The run folder retains the release and the receipt; archive completed runs outside `publishes/` to reclaim sandbox space.

An interruption, Steam I/O failure or missing readback does not trigger a retry. An outstanding submit ticket blocks further uploads, but a new `--dry-run` can read the current item. Close any remaining publisher game, compare the new observation with the old receipt, Steam change notes and, if necessary, the subscribed files. Only after resolving the outcome, move the **entire** unresolved run folder outside `publishes/` before making a new submission. For a startup failure inspect the run's `launcher.log` and the private game's `BepInEx/LogOutput.log`.

## Starting an authorized live smoke test

With the sandbox game closed and the development source host running, `GET /api/scenarios` lists stock scenario IDs and titles; `GET /api/scenarios/<id>` returns the opening briefing. Set `/api/play` and `/api/cinematic` with `PUT` and a JSON `{"enabled":false}` as appropriate, then send a same-origin `POST /api/scenarios/<id>/launch`. Use the companion’s loopback address in the `Origin` header. HTTP `202` means the sandbox launcher was dispatched. Press the native briefing’s **Play** button and verify advancing observations on `/api/events`. The companion never quits a running game to launch another mission.

## Checks and CI

From the repository root, install host dependencies with `npm ci`. For an individual host change run the affected test module, e.g. `node --experimental-strip-types --test companion/tests/contact-reports.test.ts`. At a companion checkpoint:

```sh
npm test
npm run build
```

For managed code or contract changes, with the .NET 10 SDK:

```sh
dotnet build SeaPowerAi.slnx -c Release
dotnet run --project adapter/SeaPowerAi.Experiment.Tests -c Release --no-build
```

These checks use authored fixtures and scripted providers. They require neither game binaries nor model credentials. Build the live plugin against the development copy when that boundary changes; deploy with `npm run dev:deploy`. Use the optional installed-build metadata probe described in the [adapter guide](../adapter/README.md) when changing native bindings.

For new native orders, exercise successful application through the broker and validate the encoded completion receipt, as in the [flight-deck fixture](../adapter/SeaPowerAi.Experiment.Tests/NativeFlightDeckQueueChecks.cs). Use the broker's `OrderOutcome` for an immediate native request: a command-only completion acknowledges the call, and a later observation establishes its effect.

[CI](../.github/workflows/ci.yml) runs the offline checks on Ubuntu for qualifying `main` pushes; manual dispatch can add Windows. Docs-only changes need command, link and diff review. For runtime changes consult [performance](PERFORMANCE.md); live checks should answer a specific unresolved question and use the owner's authorization.
