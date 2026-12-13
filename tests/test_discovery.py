"""Offline fixtures for loader and Steam discovery. No game installation required."""

import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


SCRIPT = Path(__file__).resolve().parents[1] / "launcher" / "Discovery.ps1"
SHELLS = [exe for exe in ("powershell.exe", "pwsh.exe") if shutil.which(exe)]
ASSETS = Path("Sea Power_Data/StreamingAssets")
WORKSHOP = Path("steamapps/workshop/content/1286220")


def touch(path):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.touch()


def game_at(root):
    touch(root / "Sea Power.exe")
    (root / ASSETS).mkdir(parents=True)
    (root / "Sea Power_Data/app.info").write_bytes(b"Triassic Games\r\nSea Power\r\n")
    return root


def add_core(game):
    for name in ("winhttp.dll", "doorstop_config.ini", "BepInEx/core/BepInEx.dll",
                 "BepInEx/core/BepInEx.Preloader.dll", "BepInEx/core/0Harmony.dll"):
        touch(game / name)


def add_keel(root):
    touch(root / "SeaPowerKeel.dll")
    touch(root / "lib/AnchorChain.keel.bin")


@unittest.skipUnless(os.name == "nt" and SHELLS, "Requires Windows PowerShell or PowerShell 7 on Windows")
class DiscoveryTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name).resolve()  # TEMP may use a DOS short path.
        self.steam = self.base / "Steam"
        self.game = game_at(self.steam / "steamapps/common/Sea Power")

    def check(self, script, expected):
        # Run identical fixtures under both shells when available. Pass paths
        # through the environment so quoting cannot mask a literal path bug.
        code = """
            $ErrorActionPreference = 'Stop'
            Set-StrictMode -Version Latest
            [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
            . $env:DISCOVERY_SCRIPT
            $result = & { """ + script + """
            }
            ConvertTo-Json -Compress -InputObject $result
        """
        env = dict(os.environ, DISCOVERY_SCRIPT=str(SCRIPT), STEAM_TEST=str(self.steam), GAME_TEST=str(self.game))
        for shell in SHELLS:
            with self.subTest(shell=shell):
                run = subprocess.run(
                    [shell, "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", code],
                    env=env, capture_output=True, text=True, encoding="utf-8", timeout=30,
                )
                self.assertEqual(run.returncode, 0, run.stderr)
                self.assertEqual(json.loads(run.stdout), expected)

    def test_prefer_manifest_and_respect_explicit_override(self):
        other = self.base / "Steam [2] 游戏's"
        selected = game_at(other / "steamapps/common/My Sea Power")
        vdf = self.steam / "steamapps/libraryfolders.vdf"
        escaped = str(other).replace("\\", "\\\\")
        vdf.write_text('"libraryfolders"\n{\n "1"\n {\n "path" "' + escaped + '"\n }\n}\n', encoding="utf-8")
        (other / "steamapps/appmanifest_1286220.acf").write_text(
            '"AppState"\n{\n"appid" "1286220"\n"installdir" "My Sea Power"\n}\n', encoding="utf-8"
        )
        self.check(r"""
            Resolve-SeaPowerGame -SteamDirectory $env:STEAM_TEST
            Resolve-SeaPowerGame -SteamDirectory $env:STEAM_TEST -GameDirectory "$env:GAME_TEST\.\"
        """, [str(selected), str(self.game)])

    def test_legacy_library_and_missing_manifest(self):
        library = self.steam
        self.steam = self.base / "Old"
        (self.steam / "steamapps").mkdir(parents=True)
        (self.steam / "steamapps/libraryfolders.vdf").write_text(
            '"1" "' + library.as_posix() + '"\n', encoding="utf-8"
        )
        self.check("Resolve-SeaPowerGame -SteamDirectory $env:STEAM_TEST", str(self.game))

    def test_reject_wrong_manifest_and_traversal(self):
        invalid = game_at(self.base / "bad/steamapps/common/Sea Power")
        (self.steam / "steamapps/libraryfolders.vdf").write_text(
            '"path" "' + (self.base / "bad").as_posix() + '"\n', encoding="utf-8"
        )
        (self.steam / "steamapps/appmanifest_1286220.acf").write_text(
            '"appid" "999"\n"installdir" "Sea Power"\n', encoding="utf-8"
        )
        (invalid.parents[1] / "appmanifest_1286220.acf").write_text(
            '"appid" "1286220"\n"installdir" "../common/Sea Power"\n', encoding="utf-8"
        )
        self.check("""
            try { Resolve-SeaPowerGame -SteamDirectory $env:STEAM_TEST }
            catch { 'rejected' }
        """, "rejected")

    def test_reject_bad_overrides_and_junctions_without_steam_fallback(self):
        for name in ("wrong", "extra", "missing", "linked"):
            game_at(self.base / name)
        (self.base / "wrong/Sea Power_Data/app.info").write_text("Other\nSea Power\n")
        (self.base / "extra/Sea Power_Data/app.info").write_text("Triassic Games\nSea Power\nExtra\n")
        (self.base / "missing/Sea Power.exe").unlink()
        # Create the junctions once and keep both ends inside the temporary tree.
        for path in (self.base / "alias", self.base / "linked" / ASSETS / "dsh-spmcp"):
            subprocess.run(
                [SHELLS[0], "-NoProfile", "-NonInteractive", "-Command",
                 "New-Item -ItemType Junction -Path $env:LINK_TEST -Target $env:GAME_TEST | Out-Null"],
                env=dict(os.environ, LINK_TEST=str(path), GAME_TEST=str(self.game)), check=True,
            )
            self.assertTrue(path.is_dir())
        self.check(r"""
            $root = Split-Path $env:STEAM_TEST -Parent
            Set-Location -LiteralPath "$env:STEAM_TEST\steamapps\common"
            foreach ($dir in @('Sea Power', "$root\wrong", "$root\extra", "$root\missing", "$root\linked", "$root\alias")) {
                try { Resolve-SeaPowerGame -GameDirectory $dir -SteamDirectory $env:STEAM_TEST }
                catch { 'rejected' }
            }
        """, ["rejected"] * 6)

    def test_loaders_are_complete_files_only(self):
        add_core(self.game)
        add_keel(self.game / ASSETS / "SeaPowerKeel")
        touch(self.game / "BepInEx/plugins/SeaPowerKeel.Stub.dll")
        for library in ("legacy", "workshop", "partial", "download"):
            root = self.base / library
            game = game_at(root / "steamapps/common/Sea Power")
            if library != "partial":
                add_core(game)
            if library == "legacy":
                touch(game / "BepInEx/plugins/AnchorChain.Preloader.dll")
                touch(root / WORKSHOP / "3380210757/AnchorChain.dll")
            else:
                add_keel(root / WORKSHOP / "3835527459")
                if library == "download":
                    touch(game / ASSETS / "dsh-spmcp/AnchorChain.dll")
                else:
                    touch(game / "BepInEx/plugins/SeaPowerKeel.Stub.dll")
        self.check(r"""
            $root = Split-Path $env:STEAM_TEST -Parent
            foreach ($lib in 'Steam', 'legacy', 'workshop', 'partial', 'download') {
                Get-SeaPowerLoader -GameDirectory "$root\$lib\steamapps\common\Sea Power"
            }
        """, [
            dict(Keel=True, AnchorChain=False, BepInEx=True, Ready=True),
            dict(Keel=False, AnchorChain=True, BepInEx=True, Ready=True),
            dict(Keel=True, AnchorChain=False, BepInEx=True, Ready=True),
            dict(Keel=True, AnchorChain=False, BepInEx=False, Ready=False),
            dict(Keel=False, AnchorChain=False, BepInEx=True, Ready=False),
        ])


if __name__ == "__main__":
    unittest.main()
