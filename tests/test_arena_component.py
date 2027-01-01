"""No game, model credentials, or network needed for component tests."""

import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from zipfile import ZipFile

from launcher import arena_component as arena
from launcher import setup


class CommanderComponentTests(unittest.TestCase):
    def test_shipped_archive_contains_host_ui_adapter_and_notices_only(self):
        path = arena.BUNDLE
        self.assertEqual(path.with_suffix(".sha256").read_text("ascii").split(), [arena.digest(path), path.name])
        with ZipFile(path) as bundle:
            self.assertIsNone(bundle.testzip())
            self.assertTrue({"SeaPowerAi.PlayerBridge.dll", "app/companion/host/server.js",
                             "app/dist/companion/index.html", "app/docs/native_actions.json",
                             "app/HOST-LICENSES.txt", "app/dist/companion/THIRD-PARTY-NOTICES.md",
                             "LICENSE", "NOTICE.txt", "VERSION"} <= set(bundle.namelist()))
            self.assertEqual({n for n in bundle.namelist() if n.lower().endswith(".dll")},
                             {f"SeaPowerAi.{m}.dll" for m in ("PlayerBridge", "Adapter.Core", "Contracts", "Transport")})
            self.assertFalse(any(n.lower().endswith((".exe", ".log", ".token", ".sav", ".jsonl", ".pdb"))
                                 for n in bundle.namelist()))
            self.assertTrue(any(b"SKYNET_ARENA" in bundle.read(name) for name in bundle.namelist()
                                if name.startswith("app/companion/host/") and name.endswith(".js")))
            self.assertIn(b"heyustudio", bundle.read("LICENSE"))

    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.game = self.root / "game"
        self.home = self.root / "home"
        self.home.mkdir()
        self.dest = self.game / arena.PLUGIN
        self.roots = {"arena": self.dest, "local": self.home, "mod": self.game / "mod"}
        self.receipt = self.home / "install.json"
        (self.game / "BepInEx/core").mkdir(parents=True)
        (self.game / "BepInEx/core/BepInEx.dll").touch()
        (self.game / "Sea Power_Data/Managed").mkdir(parents=True)
        (self.game / "Sea Power_Data/Managed/Seapower-Scripts.dll").write_bytes(b"unsupported build")

    def test_unknown_build_fails_before_node_download(self):
        with patch.object(arena, "node_zip", side_effect=AssertionError):
            with self.assertRaisesRegex(ValueError, "does not support"):
                arena.stage_component(self.dest, self.game, self.home)
        self.assertFalse(self.dest.exists())

    def test_bad_node_cache_is_never_executed_or_replaced(self):
        cache = self.home / (arena.NODE + ".zip")
        cache.write_bytes(b"bad")
        with self.assertRaisesRegex(ValueError, "checksum"):
            arena.node_zip(self.home)
        self.assertEqual(cache.read_bytes(), b"bad")

    def test_receipt_manages_addon_preserving_unrelated_files(self):
        def stage(temp, *_):
            (temp / "mod").mkdir()
            (temp / "mod/mcp_server.py").write_bytes(b"test")

        def addon(target, *_):
            (target / "runtime").mkdir(parents=True)
            (target / "runtime/node.exe").write_bytes(b"dummy")
            (target / "adapter.dll").write_bytes(b"dummy")

        with patch.object(setup, "build_stage", stage), patch.object(setup, "validate_payload"), \
                patch.object(setup, "verify_mcp"), patch.dict("sys.modules", {"arena_component": arena}), \
                patch.object(arena, "stage_component", addon):
            setup.install(self.game, self.roots, self.receipt, {}, True)
            files = json.loads(self.receipt.read_text("utf-8"))["files"]
            self.assertIn("arena/runtime/node.exe", files)
            setup.install(self.game, self.roots, self.receipt, files)
            self.assertTrue((self.dest / "adapter.dll").is_file())
            (self.dest / "custom.txt").write_text("keep")
            (self.dest / "adapter.dll").write_text("edit")
            with self.assertRaisesRegex(ValueError, "edited Commander"):
                setup.install(self.game, self.roots, self.receipt, files, True)
            setup.uninstall(self.roots, self.receipt, files)
            self.assertFalse((self.dest / "runtime/node.exe").exists())
            self.assertEqual((self.dest / "custom.txt").read_text(), "keep")
            self.assertEqual((self.dest / "adapter.dll").read_text(), "edit")

    def test_private_stage_rejects_a_normal_install(self):
        (self.game / "headless-lab.json").write_text('{"product":"Sea Power"}')
        with self.assertRaisesRegex(ValueError, "private Skynet lab"):
            arena.prepare_lab(self.root)
        self.assertFalse(self.dest.exists())


if __name__ == "__main__":
    unittest.main()
