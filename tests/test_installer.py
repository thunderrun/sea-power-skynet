"""Offline installer tests against an artificial Steam library."""
import json
import hashlib
import os
from pathlib import Path
import re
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
        self.client = self.home / "mcp"
        self.plugin = self.game / arena.PLUGIN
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
        # Check must never probe a real Steam session running alongside these tests.
        setup = self.source / "launcher/setup.py"
        setup.write_text(setup.read_text("utf-8").replace(
            "http://127.0.0.1:19080/ping", (self.temp / "offline").as_uri()), encoding="utf-8")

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

    def test_clean_install_uses_commander_and_private_client_only(self):
        self.assertIn("Loader missing", self.run_bat())
        self.assertFalse(self.mod.exists())
        self.assertFalse(list(self.game.rglob("SeaPowerAgentBridge.dll")))
        self.assertTrue((self.plugin / "SeaPowerAi.PlayerBridge.dll").is_file())
        self.assertEqual(Path((self.plugin / "SkynetMcp.path").read_text("utf-8").strip()), self.client)
        state = json.loads((self.home / "install.json").read_text("utf-8"))
        self.assertEqual(Path(state["gameDirectory"]), self.game)
        self.assertEqual(state["engine"], "commander")
        self.assertIn("mcp/mcp_server.py", state["files"])
        self.assertIn("arena/SkynetMcp.path", state["files"])
        self.assertFalse(any(key.startswith("mod/") for key in state["files"]))
        mcp = json.loads((self.home / "mcp.json").read_text("utf-8"))["mcpServers"]["seapower"]
        codex = tomllib.loads((self.home / "codex.toml").read_text("utf-8"))["mcp_servers"]["seapower"]
        self.assertEqual(mcp, codex)
        self.assertEqual(Path(mcp["args"][-1]), self.client / "mcp_server.py")
        self.assertTrue((self.home / "app/commander/SKILL.md").is_file())
        self.assertTrue((self.home / "app/headless/Resolve-HeadlessPython.ps1").is_file())
        for asset in ("assets/skynet-banner.png", "assets/uk07-live-run.png", "assets/uk07-debrief.png"):
            self.assertEqual((self.home / "app" / asset).read_bytes(), (ROOT / asset).read_bytes())
            for guide in ("README.md", "README.zh-CN.md"):
                self.assertIn(f"]({asset})", (self.home / "app" / guide).read_text("utf-8"))
        self.assertIn("MCP OK", self.run_bat("Check", code=2))
        self.run_bat("Uninstall")
        self.assertFalse(self.mod.exists())
        self.assertFalse(self.client.exists())
        self.assertFalse(self.plugin.exists())
        self.assertFalse((self.home / "install.json").exists())

    def test_skill_works_outside_the_checkout_and_matches_installed_tools(self):
        self.run_bat()
        skill = self.temp / "seapower-tactical-play"
        shutil.copytree(self.home / "app/commander", skill)
        docs = [skill / "SKILL.md", *sorted((skill / "references").glob("*.md"))]
        names = set()
        for file in docs:
            text = file.read_text("utf-8")
            for link in re.findall(r"\]\(([^)]+)\)", text):
                if link.startswith("https://"):
                    continue
                target = (file.parent / link.split("#")[0]).resolve()
                self.assertTrue(target.is_relative_to(skill) and target.is_file(), (file.name, link))
            names.update(re.findall(r"`(sp_[a-z_]+)(?=\(|`)", text))
        config = json.loads((self.home / "mcp.json").read_text("utf-8"))["mcpServers"]["seapower"]
        requests = [
            {"id": 1, "method": "initialize", "params": {"protocolVersion": "2024-11-05",
             "capabilities": {}, "clientInfo": {"name": "skill-test", "version": "1"}}},
            {"method": "notifications/initialized"},
            {"id": 2, "method": "tools/list"},
        ]
        data = "".join(json.dumps({"jsonrpc": "2.0", **r}) + "\n" for r in requests)
        result = subprocess.run([config["command"], *config["args"]], input=data, cwd=skill, check=True,
                                timeout=20, capture_output=True, encoding="utf-8")
        replies = {r.get("id"): r for r in map(json.loads, result.stdout.splitlines())}
        available = {tool["name"] for tool in replies[2]["result"]["tools"]}
        self.assertTrue({"sp_commander_snapshot", "sp_commander_order", "sp_commander_feedback"} <= names)
        self.assertFalse(names - available, names - available)
        for helper in ("sp_ops.py", "sp_tactical_watch.py", "sp_compaction_watch.py"):
            subprocess.run([sys.executable, "-B", skill / "scripts" / helper, "--help"], cwd=self.temp,
                           capture_output=True, check=True, timeout=10)

    def test_migrate_v2_archives_whole_directory_and_preserves_customizations(self):
        # v2 already retired the DLL but still installed its client in StreamingAssets.
        self.mod.mkdir()
        personal = {"setting.ini": b"user preferences", "persona.md": b"player", "hold.on": b"operator",
                    "language_cn/ui.ini": b"custom text", "portrait/claude.png": b"picture"}
        legacy = {**personal, "other.txt": b"unrelated", "mcp_server.py": b"old client",
                  "portrait/old.dll": b"old component",
                  "comms/run/session.json": b"private data"}
        for name, content in legacy.items():
            target = self.mod / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(content)
        original = self.home / "backups/v1/mod/SeaPowerAgentBridge.dll"
        original.parent.mkdir(parents=True)
        original.write_bytes(b"prior dll")
        state = {"gameDirectory": str(self.game), "root": str(self.home / "app"), "version": "2.0.0",
                 "engine": "commander", "files": {
                     "mod/mcp_server.py": {"original": None, "sha256": arena.digest(self.mod / "mcp_server.py")},
                     "mod/SeaPowerAgentBridge.dll": {"disabled": True, "original": original.relative_to(self.home).as_posix()}}}
        (self.home / "install.json").write_text(json.dumps(state), "utf-8")
        self.assertIn("MCP OK", self.run_bat())
        self.assertFalse(self.mod.exists())
        self.assertFalse((self.client / "other.txt").exists())
        self.assertFalse((self.client / "portrait/old.dll").exists())
        self.assertFalse((self.client / "comms/run/session.json").exists())
        receipt = json.loads((self.home / "install.json").read_text("utf-8"))
        self.assertFalse(any(key.startswith("mod/") for key in receipt["files"]))
        for name, content in personal.items():
            self.assertEqual((self.client / name).read_bytes(), content)
        personal["persona.md"] = b"updated after upgrade"
        (self.client / "persona.md").write_bytes(personal["persona.md"])
        self.assertIn("MCP OK", self.run_bat())
        self.assertFalse(self.mod.exists())
        self.run_bat("Uninstall")
        self.assertFalse(self.mod.exists())
        self.assertFalse((self.client / "mcp_server.py").exists())
        self.assertEqual(original.read_bytes(), b"prior dll")
        for name, content in personal.items():
            self.assertEqual((self.client / name).read_bytes(), content)
        archives = list((self.home / "backups").glob("*/dsh-spmcp"))
        self.assertEqual(len(archives), 1)
        for name, content in legacy.items():
            self.assertEqual((archives[0] / name).read_bytes(), content)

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
        self.assertFalse(self.mod.exists())
        self.assertEqual({f.read_bytes() for f in (self.home / "backups").rglob(dll.name)}, {b"before skynet", b"v1"})
        self.run_bat("Uninstall")
        self.assertFalse(self.mod.exists())
        self.assertEqual(original.read_bytes(), b"before skynet")

    def test_unrecognized_legacy_folder_is_left_alone(self):
        self.mod.mkdir()
        other = self.mod / "other.txt"
        other.write_bytes(b"unrelated")
        self.run_bat(code=1)
        self.assertEqual(other.read_bytes(), b"unrelated")
        self.assertFalse((self.home / "install.json").exists())
        self.assertFalse((self.plugin / "SeaPowerAi.PlayerBridge.dll").exists())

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
        self.assertEqual(Path(settings["mcp_servers"]["seapower"]["args"][-1]), self.client / "mcp_server.py")
        skill = profile / "skills/seapower-tactical-play/SKILL.md"
        self.assertEqual(skill.read_bytes(), (ROOT / "commander/SKILL.md").read_bytes())
        skill.write_bytes(b"custom")
        self.run_bat("Connect-Codex")
        self.assertEqual(skill.read_bytes(), b"custom")
        config = profile / "config.toml"
        custom = b'[mcp_servers.seapower]\ncommand = "other.exe"\nargs = ["--custom"]\n'
        config.write_bytes(custom)
        self.run_bat("Connect-Codex", code=1)
        self.assertEqual(config.read_bytes(), custom)
        self.assertEqual(skill.read_bytes(), b"custom")

    @unittest.skipUnless(shutil.which("codex.exe"), "Codex CLI not available")
    def test_only_explicit_connect_migrates_an_enabled_legacy_codex_registration(self):
        profile = self.temp / "Codex Test"
        profile.mkdir()
        config = profile / "config.toml"
        args = ["-I", "-B", str(self.mod / "mcp_server.py")]
        old = (f"[mcp_servers.seapower]\ncommand = {json.dumps(sys.executable, ensure_ascii=False)}\n"
               f"args = {json.dumps(args, ensure_ascii=False)}\n"
               'enabled_tools = ["sp_ping"]\ntool_timeout_sec = 45\n'
               '[mcp_servers.unrelated]\ncommand = "other.exe"\n').encode("utf-8")
        config.write_bytes(old)
        self.run_bat()
        self.assertEqual(config.read_bytes(), old)
        disabled = old.replace(b"[mcp_servers.unrelated]", b"enabled = false\n[mcp_servers.unrelated]")
        config.write_bytes(disabled)
        self.run_bat("Connect-Codex", code=1)
        self.assertEqual(config.read_bytes(), disabled)
        config.write_bytes(old)
        self.run_bat("Connect-Codex")
        expected = tomllib.loads(old.decode("utf-8"))
        expected["mcp_servers"]["seapower"]["args"][-1] = str(self.client / "mcp_server.py")
        self.assertEqual(tomllib.loads(config.read_text("utf-8")), expected)
        self.assertEqual([p.read_bytes() for p in profile.glob("config.toml.before-skynet-*.bak")], [old])

    def test_failed_install_rolls_back_replaced_files(self):
        self.mod.mkdir()
        dll = self.mod / "SeaPowerAgentBridge.dll"
        dll.write_bytes(b"older")
        (self.mod / "setting.ini").write_bytes(b"personal")
        # Force the client's real startup check to fail after staging.
        (self.source / "bridge/deployment/launch_mcp.py").write_bytes(b"raise SystemExit('client failure')")
        self.assertIn("client failure", self.run_bat(code=1))
        self.assertEqual(dll.read_bytes(), b"older")
        self.assertEqual((self.mod / "setting.ini").read_bytes(), b"personal")
        self.assertFalse((self.plugin / "SeaPowerAi.PlayerBridge.dll").exists())
        self.assertFalse((self.client / "mcp_server.py").exists())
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
