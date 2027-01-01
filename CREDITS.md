# Sources and notices

Sea Power Skynet joins three projects from [thunderrun](https://github.com/thunderrun). Each original commit is a parent of the corresponding import merge. The paths below identify the code as it was imported, before integration changes.

| Directory | Imported revision | Original branch |
| --- | --- | --- |
| `bridge/` | [dsh-seapower-mcp · cb7d30c](https://github.com/thunderrun/dsh-seapower-mcp/tree/cb7d30c201c924b646b86498c8df86fc335bbd35) | `pr3-mission-campaign-lifecycle` |
| `headless/` | [sea-power-headless-runner · 7b1896a](https://github.com/thunderrun/sea-power-headless-runner/tree/7b1896ad7362e94d5fd0762fcf689db9d376120b) | `main` |
| `commander/` | [seapower-tactical-play · 95f5894](https://github.com/thunderrun/seapower-tactical-play/tree/95f589408f84e80bdab4ae700edb0a414dd5dd87) | `main` |

The bridge derives from [BelisariusDora/dsh-seapower-mcp](https://github.com/BelisariusDora/dsh-seapower-mcp), copyright © 2026 Sheffield Shen. Its [MIT license](bridge/LICENSE) is included in the source and copied into the installed mod. The other two imports did not contain a license file. This repository does not extend the bridge license to unrelated code.

Skynet’s core implementation in `arena/` derives from [Sea Power Commander 0.17.1 by heyustudio](https://github.com/heyustudio/sea-power-ai-mod/tree/3452fb691cdb57359a16580b4816f9127557f96e), copyright © 2026 heyustudio. Its [MIT license](arena/LICENSE), [third-party notices](arena/workshop/NOTICE.txt), font licenses and bundled dependency notices accompany the component. Skynet adds the Windows installer, MCP and campaign services, isolated duel transport, CLI players and debrief. The installer fetches [Node.js 24.22.3](https://nodejs.org/dist/v24.22.3/) separately and retains its license.

The Windows release includes the unmodified [CPython 3.13.17 embeddable package for Windows x64](https://www.python.org/ftp/python/3.13.17/python-3.13.17-embed-amd64.zip). Its `LICENSE.txt` is inside the runtime archive and remains with the extracted runtime. The installer adds two local module search paths to the extracted `python313._pth`.

The optional lab downloads the [BepInEx 5.4.23.6 Windows x64 release](https://github.com/BepInEx/BepInEx/releases/tag/v5.4.23.6) separately. [R.A.T.S. Keel](https://steamcommunity.com/sharedfiles/filedetails/?id=3835527459) and [AnchorChain](https://seapower-modders.github.io/AnchorChain/) are separate projects.

Sea Power and its assets belong to their respective owners. The installer uses your local game's copy of Newtonsoft.Json. No game binaries, Workshop mods, player saves, chat logs or credentials are part of the Skynet distribution.
