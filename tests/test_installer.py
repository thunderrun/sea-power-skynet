"""Offline installer tests against an artificial Steam library."""
import json
import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import tomllib
import unittest
from zipfile import ZipFile

from launcher import arena_component as arena


ROOT = Path(__file__).resolve().parents[1]


@unittest.skipUnless(sys.platform == "win32", "Windows installer")
class InstallerTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.temp = Path(temp.name).resolve()
        self.game = self.temp / "Steam 游戏 [1]" / "steamapps/common/Sea Power"
        self.home = self.temp / "Skynet 测试 [2]"
        self.mod = self.game / "Sea Power_Data/StreamingAssets/dsh-spmcp"
        self.mod.parent.mkdir(parents=True)
        (self.game / "Sea Power.exe").touch()
        (self.game / "Sea Power_Data/app.info").write_text("Triassic Games\nSea Power\n", encoding="ascii")
        managed = self.game / "Sea Power_Data/Managed"
        managed.mkdir()
        (managed / "Newtonsoft.Json.dll").write_bytes(b"game library")
        scripts = managed / "Seapower-Scripts.dll"
        scripts.write_bytes(b"synthetic game")
        (self.game / "BepInEx/core").mkdir(parents=True)
        (self.game / "BepInEx/core/BepInEx.dll").touch()
        # Small, test-only engine and Node archives. Exercise the real .bat,
        # Python staging, verification and rollback with no network or game.
        self.source = self.temp / "fixture"
        for folder in ("bridge", "commander", "launcher", "payload", "assets"):
            shutil.copytree(ROOT / folder, self.source / folder, ignore=shutil.ignore_patterns("__pycache__", "build"))
        for file in ("Install.bat", "Uninstall.bat", "Connect-Codex.bat", "Check.bat", "README.md", "README.zh-CN.md"):
            shutil.copyfile(ROOT / file, self.source / file)
        (self.source / "headless").mkdir()
        shutil.copy(ROOT / "headless/Resolve-HeadlessPython.ps1", self.source / "headless")
        (self.source / "addons").mkdir()
        bundle = self.source / "addons/SkynetCommander.zip"
        with ZipFile(bundle, "w") as z:
            z.writestr("app/docs/native_actions.json",
                       json.dumps({"game": {"supported_builds": [{"sha256": arena.digest(scripts)}]}}))
            for name in arena.NATIVE:
                z.writestr(name, b"test")
        bundle.with_suffix(".sha256").write_text(f"{arena.digest(bundle)}  {bundle.name}\n")
        cache = self.home / "runtime" / (arena.NODE + ".zip")
        cache.parent.mkdir(parents=True)
        with ZipFile(cache, "w") as z:
            z.writestr(arena.NODE + "/node.exe", b"dummy")
            z.writestr(arena.NODE + "/LICENSE", b"dummy")
        installer = self.source / "launcher/arena_component.py"
        installer.write_text(installer.read_text("utf-8").replace(arena.SHA, arena.digest(cache)), encoding="utf-8")

    def run_bat(self, name="Install", code=0, source=None):
        source = source or self.source
        cmd = [str(source / (name + ".bat")), "-InstallRoot", str(self.home), "-NoPause"]
        if name == "Install":
            cmd += ["-SteamDirectory", str(self.game.parents[2]), "-Python", sys.executable]
        result = subprocess.run(cmd, cwd=self.temp, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                timeout=75, env={**os.environ, "PYTHONUTF8": "1",
                                                 "CODEX_HOME": str(self.temp / "Codex Test")})
        output = result.stdout.decode("utf-8", "replace")
        self.assertEqual(result.returncode, code, output)
        return output

    def test_upgrade_preserves_customizations_and_restores_originals(self):
        self.mod.mkdir()
        (self.mod / "setting.ini").write_bytes(b"user preferences")
        (self.mod / "SeaPowerAgentBridge.dll").write_bytes(b"original dll")
        (self.mod / "other.txt").write_bytes(b"unrelated")
        self.assertIn("Loader missing", self.run_bat())
        self.assertFalse((self.mod / "Newtonsoft.Json.dll").exists())
        self.assertFalse((self.mod / "SeaPowerAgentBridge.dll").exists())
        self.assertTrue((self.game / arena.PLUGIN / "SeaPowerAi.PlayerBridge.dll").is_file())
        (self.mod / "persona.md").write_bytes(b"player")
        (self.mod / "portrait/claude.png").write_bytes(b"picture")
        state = json.loads((self.home / "install.json").read_text("utf-8"))
        self.assertEqual(Path(state["gameDirectory"]), self.game)
        self.assertEqual(state["engine"], "commander")
        mcp = json.loads((self.home / "mcp.json").read_text("utf-8"))["mcpServers"]["seapower"]
        codex = tomllib.loads((self.home / "codex.toml").read_text("utf-8"))["mcp_servers"]["seapower"]
        self.assertEqual(mcp, codex)
        self.assertEqual(Path(mcp["args"][-1]), self.mod / "mcp_server.py")
        self.assertTrue((self.home / "app/commander/SKILL.md").is_file())
        self.assertTrue((self.home / "app/headless/Resolve-HeadlessPython.ps1").is_file())
        for asset in ("assets/skynet-banner.png", "assets/uk07-live-run.png", "assets/uk07-debrief.png"):
            self.assertEqual((self.home / "app" / asset).read_bytes(), (ROOT / asset).read_bytes())
            for guide in ("README.md", "README.zh-CN.md"):
                self.assertIn(f"]({asset})", (self.home / "app" / guide).read_text("utf-8"))
        self.assertIn("MCP OK", self.run_bat())
        self.assertFalse((self.mod / "SeaPowerAgentBridge.dll").exists())
        self.assertEqual((self.mod / "persona.md").read_bytes(), b"player")
        self.run_bat("Uninstall")
        self.assertEqual((self.mod / "setting.ini").read_bytes(), b"user preferences")
        self.assertEqual((self.mod / "portrait/claude.png").read_bytes(), b"picture")
        self.assertEqual((self.mod / "other.txt").read_bytes(), b"unrelated")
        self.assertEqual((self.mod / "SeaPowerAgentBridge.dll").read_bytes(), b"original dll")
        self.assertFalse((self.mod / "mcp_server.py").exists())
        self.assertFalse((self.home / "install.json").exists())

    def test_migrate_v1_preserves_both_backups_without_reactivating_old_plugin(self):
        self.mod.mkdir()
        dll = self.mod / "SeaPowerAgentBridge.dll"
        dll.write_bytes(b"v1")
        original = self.home / "backups/v1/mod/SeaPowerAgentBridge.dll"
        original.parent.mkdir(parents=True)
        original.write_bytes(b"before skynet")
        state = {"gameDirectory": str(self.game), "root": str(self.home / "app"), "version": "1.0.0",
                 "files": {"mod/SeaPowerAgentBridge.dll": {"original": original.relative_to(self.home).as_posix(),
                                                          "sha256": hashlib.sha256(b"v1").hexdigest()}}}
        (self.home / "install.json").write_text(json.dumps(state), "utf-8")
        self.run_bat()
        self.assertFalse(dll.exists())
        self.assertEqual({f.read_bytes() for f in (self.home / "backups").rglob(dll.name)}, {b"before skynet", b"v1"})
        self.run_bat("Uninstall")
        self.assertEqual(dll.read_bytes(), b"before skynet")

    def test_bad_package_stops_before_deployment(self):
        src = self.temp / "damaged"
        for folder in ("payload", "launcher"):
            shutil.copytree(ROOT / folder, src / folder)
        (src / "bridge").mkdir()
        shutil.copyfile(ROOT / "bridge/package_release.py", src / "bridge/package_release.py")
        shutil.copyfile(ROOT / "Install.bat", src / "Install.bat")
        (src / "payload/SeaPower.Headless.dll").write_bytes(b"unexpected")
        self.assertIn("Checksum mismatch", self.run_bat(code=1, source=src))
        self.assertFalse(self.mod.exists())
        self.assertFalse((self.home / "install.json").exists())

    @unittest.skipUnless(shutil.which("codex.exe"), "Codex CLI not available")
    def test_optional_codex_in_fresh_profile(self):
        profile = self.temp / "Codex Test"
        profile.mkdir()
        self.run_bat()
        self.assertFalse((profile / "config.toml").exists())
        self.run_bat("Connect-Codex")
        settings = tomllib.loads((profile / "config.toml").read_text("utf-8"))
        self.assertEqual(Path(settings["mcp_servers"]["seapower"]["args"][-1]), self.mod / "mcp_server.py")
        skill = profile / "skills/seapower-tactical-play/SKILL.md"
        self.assertEqual(skill.read_bytes(), (ROOT / "commander/SKILL.md").read_bytes())
        skill.write_bytes(b"custom")
        self.run_bat("Connect-Codex")
        self.assertEqual(skill.read_bytes(), b"custom")

    def test_failed_install_rolls_back_replaced_files(self):
        self.mod.mkdir()
        dll = self.mod / "SeaPowerAgentBridge.dll"
        dll.write_bytes(b"older")
        (self.mod / "modules").write_bytes(b"conflict")
        self.run_bat(code=1)
        self.assertEqual(dll.read_bytes(), b"older")
        self.assertEqual((self.mod / "modules").read_bytes(), b"conflict")
        self.assertFalse((self.home / "install.json").exists())
        self.assertFalse((self.home / "mcp.json").exists())

    def test_powershell_7_explicit_path_and_clean_removal(self):
        if not shutil.which("pwsh"):
            self.skipTest("PowerShell 7 not available")
        output = subprocess.run(["pwsh", "-NoProfile", "-File", self.source / "launcher/Install.ps1",
                                 "-GameDirectory", self.game, "-InstallRoot", self.home,
                                 "-Python", sys.executable], cwd=self.temp, capture_output=True, timeout=60)
        self.assertEqual(output.returncode, 0, (output.stdout, output.stderr))
        self.assertIn("MCP OK", self.run_bat("Check", code=2))
        self.run_bat("Uninstall")
        self.assertFalse(self.mod.exists())
