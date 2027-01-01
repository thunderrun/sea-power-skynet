"""Windows installation tests using a tiny synthetic game tree and an offline loader."""

import hashlib
import json
import os
from pathlib import Path
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest
from zipfile import ZipFile


PIN = "6C57A714A892EFB4E9E1FEF63D608A3391F30EC984031C465404E4EE381A0755"
BRIDGE = Path("Sea Power_Data/StreamingAssets/dsh-spmcp")
ENGINE = Path("BepInEx/plugins/SkynetCommander")


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest().upper()


@unittest.skipUnless(sys.platform == "win32" and shutil.which("pwsh"), "Windows PowerShell 7 required")
class HeadlessSetupTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.temp = Path(tmp.name).resolve()
        self.game = self.temp / "Steam library" / "Sea Power"
        data = self.game / "Sea Power_Data"
        (data / "Managed").mkdir(parents=True)
        (data / "Managed/Seapower-Scripts.dll").write_bytes(b"scripts")
        (data / "globalgamemanagers").write_bytes(struct.pack("<i", 9) + b"Sea Power")
        (data / "app.info").write_text("Triassic Games\nSea Power\n")
        (self.game / "Sea Power.exe").write_bytes(b"fixture")
        self.local = self.temp / "local data"
        self.install = self.local / "SeaPowerSkynet"
        self.lab = self.install / "lab"
        self.stage = self.lab / "game"
        self.app = self.install / "app"
        self.payload = self.app / "payload"
        self.payload.mkdir(parents=True)
        (self.payload / "SeaPower.Headless.dll").write_bytes(b"controller")
        (self.app / "addons").mkdir()
        self.bundle = self.app / "addons/SkynetCommander.zip"
        with ZipFile(self.bundle, "w") as z:
            for assembly in ("PlayerBridge", "Adapter.Core", "Contracts", "Transport"):
                z.writestr(f"SeaPowerAi.{assembly}.dll", b"commander")
            z.writestr("SkynetCommander.build", "testbuild")
            z.writestr("LICENSE", "Commander")
            z.writestr("Skynet-MCP-LICENSE.txt", "Skynet MCP")
            z.writestr("app/docs/native_actions.json", json.dumps({"game": {"supported_builds": [
                {"sha256": digest(data / "Managed/Seapower-Scripts.dll").lower()}]}}))
        self.bundle.with_suffix(".sha256").write_text(f"{digest(self.bundle).lower()}  {self.bundle.name}\n")
        checksums = "".join(f"{digest(path).lower()}  {path.name}\n" for path in self.payload.iterdir())
        (self.payload / "SHA256SUMS").write_text(checksums)
        self.state = self.install / "install.json"
        self.state.write_text(json.dumps(dict(root=str(self.app), gameDirectory=str(self.game), python=sys.executable)))
        self.loader = self.temp / "offline loader.zip"
        with ZipFile(self.loader, "w") as archive:
            archive.writestr("BepInEx/core/BepInEx.dll", b"test")
            archive.writestr("winhttp.dll", b"test")

        repo = Path(__file__).resolve().parents[2]
        (self.temp / "launcher").mkdir()
        for file in ("Setup-Headless.bat", "launcher/Install-Headless.ps1", "launcher/arena_component.py"):
            shutil.copyfile(repo / file, self.temp / file)
        shutil.copytree(self.temp / "launcher", self.app / "launcher")
        headless = self.app / "headless"
        headless.mkdir()
        shutil.copy(repo / "headless/Resolve-HeadlessPython.ps1", headless)
        # Substitute a test-only digest in the temporary script, keeping production verification intact.
        script = "Initialize-HeadlessLab.ps1"
        source = (repo / "headless" / script).read_text(encoding="utf-8")
        self.assertEqual(source.count(PIN), 1)
        (headless / script).write_text(source.replace(PIN, digest(self.loader)), encoding="utf-8")

    def setup_lab(self, *args, offline=True, cwd=None):
        cmd = ["cmd.exe", "/d", "/c", "Setup-Headless.bat", "-NoPause", *map(str, args)]
        if offline:
            cmd += ["-LoaderZip", str(self.loader)]
        path = os.pathsep.join([str(Path(shutil.which("pwsh")).parent), os.path.join(os.environ["SystemRoot"], "System32")])
        return subprocess.run(cmd, cwd=cwd or self.temp, env=dict(os.environ, LOCALAPPDATA=str(self.local), PATH=path),
                              capture_output=True, encoding="utf-8", errors="replace", timeout=30)

    def test_package_initializes_stock_copy_without_dotnet_or_python_on_path(self):
        run = self.setup_lab()
        self.assertEqual(run.returncode, 0, run.stderr + run.stdout)
        self.assertFalse((self.game / BRIDGE).exists())
        self.assertEqual((self.game / "Sea Power_Data/app.info").read_text().splitlines()[-1], "Sea Power")
        self.assertEqual((self.stage / "Sea Power_Data/app.info").read_text().splitlines()[-1], "SeaPwrLab")
        self.assertEqual((self.stage / "steam_appid.txt").read_text(), "1286220")
        receipt = json.loads((self.stage / "headless-lab.json").read_text())
        self.assertEqual(receipt["engine"], "commander")
        self.assertEqual(receipt["commander_sha256"], digest(self.bundle))
        self.assertEqual(receipt["player_bridge_sha256"], digest(self.stage / ENGINE / "SeaPowerAi.PlayerBridge.dll"))
        self.assertFalse((self.stage / BRIDGE / "SeaPowerAgentBridge.dll").exists())
        self.assertFalse((self.stage / ENGINE / "runtime").exists())
        self.assertEqual(receipt["controller_sha256"], digest(self.stage / "BepInEx/plugins/SeaPower.Headless.dll"))
        self.assertEqual(receipt["loader_zip_sha256"], digest(self.loader))
        saved = self.stage / "preserve.txt"
        saved.write_text("keep")
        self.loader.unlink()
        rerun = self.setup_lab(offline=False)
        self.assertEqual(rerun.returncode, 0, rerun.stderr + rerun.stdout)
        self.assertIn("already initialized", rerun.stdout)
        staged = self.stage / ENGINE / "SeaPowerAi.PlayerBridge.dll"
        staged.write_bytes(b"local modification")
        self.assertNotEqual(self.setup_lab(offline=False).returncode, 0)
        self.assertEqual(staged.read_bytes(), b"local modification")
        self.assertEqual(saved.read_text(), "keep")

    def test_custom_paths_exclude_old_mod_and_use_cached_loader(self):
        old = self.game / BRIDGE
        old.mkdir(parents=True)
        (old / "setting.ini").write_text("personal")
        (old / "SeaPowerAgentBridge.dll").write_bytes(b"old")
        custom = self.temp / "other lab"
        custom.mkdir()
        shutil.copyfile(self.loader, custom / "BepInEx_win_x64_5.4.23.6.zip")
        run = self.setup_lab("-InstallRoot", self.install, "-LabDirectory", custom,
                             "-GameDirectory", self.game, offline=False)
        self.assertEqual(run.returncode, 0, run.stderr + run.stdout)
        staged = custom / "game" / BRIDGE
        self.assertFalse((staged / "setting.ini").exists())
        self.assertFalse((staged / "SeaPowerAgentBridge.dll").exists())
        self.assertEqual((custom / "game" / ENGINE / "SeaPowerAi.PlayerBridge.dll").read_bytes(), b"commander")
        self.assertEqual((old / "SeaPowerAgentBridge.dll").read_bytes(), b"old")

    def test_installed_launcher_uses_its_own_receipt(self):
        self.local = self.temp / "different default location"
        shutil.copy(self.temp / "Setup-Headless.bat", self.app)
        run = self.setup_lab(cwd=self.app)
        self.assertEqual(run.returncode, 0, run.stderr + run.stdout)
        self.assertTrue((self.stage / "headless-lab.json").exists())
        self.assertFalse((self.local / "SeaPowerSkynet").exists())

    def test_refuses_corrupt_loader_and_invalid_commander_archive(self):
        self.loader.write_bytes(b"damaged")
        run = self.setup_lab()
        self.assertNotEqual(run.returncode, 0)
        self.assertIn("SHA-256", run.stderr)
        (self.payload / "SeaPower.Headless.dll").write_bytes(b"changed")
        run = self.setup_lab()
        self.assertNotEqual(run.returncode, 0)
        self.assertIn("Payload SHA-256", run.stderr)
        (self.payload / "SeaPower.Headless.dll").write_bytes(b"controller")
        self.bundle.write_bytes(b"broken")
        run = self.setup_lab()
        self.assertNotEqual(run.returncode, 0)
        self.assertIn("Commander SHA-256", run.stderr)
        self.assertFalse(self.stage.exists())

    def test_refuses_nested_and_unrecognized_existing_lab(self):
        self.assertNotEqual(self.setup_lab("-LabDirectory", self.game / "lab").returncode, 0)
        self.assertFalse((self.game / "lab").exists())
        self.stage.mkdir(parents=True)
        saved = self.stage / "keep.txt"
        saved.write_text("existing")
        self.assertNotEqual(self.setup_lab().returncode, 0)
        self.assertEqual(list(self.stage.iterdir()), [saved])
        self.assertEqual(saved.read_text(), "existing")


if __name__ == "__main__":
    unittest.main()
