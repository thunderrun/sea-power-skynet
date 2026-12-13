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

The offline MCP check and the live game check have separate results. Only a matching `/ping` on the desktop game proves the HTTP path. The lab uses a private mailbox and a separate game profile. Follow the [tutorial check](../README.md#optional-windowless-lab) with the corresponding paths.

The installer stores the original release file hashes in the mod's `release-manifest.json`. Personal files can legitimately differ from that baseline. The per-user `install.json` tracks which files Skynet owns and where to find originals. Never ship either a local installation or a lab directory.
