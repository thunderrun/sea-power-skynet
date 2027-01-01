# Build and release

Use Windows x64 with PowerShell 7.4+ and Python 3.11+ from the repository root. The shipped plugins let you skip the compiler for installation and offline tests.

## Test

Close Sea Power first. The installer deliberately refuses to replace files while the game is running.

```powershell
.\tools\Test.ps1
```

The suites cover the bridge, commander, headless runner, Steam discovery, payload integrity, MCP initialization, rollback and removal. Installation tests use temporary game directories. The optional Codex test runs only when `codex.exe` is present, in a temporary `CODEX_HOME`.

## Rebuild the plugins

Install .NET SDK 8 or later, the .NET Framework C# compiler, BepInEx 5 and Keel or AnchorChain. Use your Steam game directory. Set `ANCHORCHAIN_DLL` if the API library is elsewhere.

```powershell
.\tools\Build-Payload.ps1 -GameDirectory 'D:\SteamLibrary\steamapps\common\Sea Power'
.\tools\Test.ps1
```

Each bridge build gets a fresh UTC stamp. The build script publishes only the two DLLs, the bridge stamp and `payload/SHA256SUMS`. Review the changes before committing. The legacy `bridge/package_release.py` provides the file mapping shared by the installer. Its standalone ZIP command expects the legacy checkout layout.

## Build and test Skynet Commander

The optional Commander component has separate sources in [arena](../arena/README.md). The checked-in archive lets players skip this build. To rebuild on Windows use Node.js 24.22.3 x64 with npm, the .NET SDK and a supported game copy with BepInEx 5 installed. The plugin targets .NET Framework 4.7.2. The offline native test project requires .NET SDK 10.

```powershell
$game = 'D:\SteamLibrary\steamapps\common\Sea Power'
python -B .\tools\build_arena.py $game
Push-Location .\arena
try {
    npm test
    dotnet run --project adapter/SeaPowerAi.Experiment.Tests -c Release
    dotnet run --project adapter/SeaPowerAi.Experiment.Tests -c Release --no-build -- --verify-native-bindings "$game\Sea Power_Data\Managed"
} finally {
    Pop-Location
}
```

The builder runs `npm ci`, TypeScript checks, the web build, the native build and the companion host bundler. Use `--reuse-dependencies` only after installing the exact lockfile. Build from a commit so the UI can show its source revision. Review `addons/SkynetCommander.zip` and `addons/SkynetCommander.sha256` together. The archive includes the four Commander libraries, the host, the web app, game API descriptions and license notices. The installer downloads and verifies Node separately.

For the packaged host smoke tests, set `COMPANION_SMOKE_ENTRY` to the staged plugin's `app\companion\host\server.js` and `COMPANION_SMOKE_NODE` to its `runtime\node.exe` before running `npm test`. The metadata check reads local game assemblies. To verify orders in the actual game without calling model providers, run `.\Run-Duel.bat` as described in the [duel guide](../headless/DUELS.md).

## Package a clean commit

```powershell
python -B .\tools\package_windows.py
```

The packager archives Git HEAD, adds `REVISION` and the original Python ZIP, verifies the resulting ZIP, and writes the Windows download and SHA-256 sidecar to `dist`. It caches the checksum-pinned Python download under `runtime`.

Before publishing, extract the release outside this checkout. Point it at a disposable game copy and a fresh install root. Use an absolute, physical path for both.

```powershell
.\Install.bat -GameDirectory 'D:\QA\Sea Power' -InstallRoot 'D:\QA\Skynet'
.\Check.bat -InstallRoot 'D:\QA\Skynet'
.\Setup-Headless.bat -InstallRoot 'D:\QA\Skynet' -LabDirectory 'D:\QA\Lab'
```

To also test the optional component, repeat the install command with `-Commander`. Check the managed file count, upgrade once without the flag and verify the component is still present. Uninstall from the disposable copy and verify that unrelated files remain.

The offline MCP check and the live game check have separate results. Only a matching `/ping` on the desktop game proves the HTTP path. The lab uses a private mailbox and a separate game profile. Follow the [tutorial check](../README.md#optional-windowless-lab) with the corresponding paths.

The installer stores the original release file hashes in the mod's `release-manifest.json`. Personal files can legitimately differ from that baseline. The per-user `install.json` tracks which files Skynet owns and where to find originals. Never ship either a local installation or a lab directory.
