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
                             "LICENSE", "Skynet-MCP-LICENSE.txt", "NOTICE.txt", "VERSION"} <= set(bundle.namelist()))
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
        self.roots = {"arena": self.dest, "local": self.home, "mcp": self.home / "mcp"}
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

    def legacy_lab(self):
        data = self.game / "Sea Power_Data"
        (data / "app.info").write_text("Triassic Games\nSeaPwrLab\n")
        old = data / "StreamingAssets/dsh-spmcp/SeaPowerAgentBridge.dll"
        old.parent.mkdir(parents=True)
        old.write_bytes(b"original")
        old.with_suffix(".build").write_text("before")
        controller = self.game / "BepInEx/plugins/SeaPower.Headless.dll"
        controller.parent.mkdir()
        controller.write_bytes(b"old controller")
        marker = self.game / "headless-lab.json"
        marker.write_text(json.dumps(dict(format="seapower-headless-v1", product="SeaPwrLab",
            controller_sha256=arena.digest(controller), bridge_sha256=arena.digest(old),
            scripts_sha256=arena.digest(data / "Managed/Seapower-Scripts.dll"))))
        new = self.root / controller.name
        new.write_bytes(b"current controller")
        (self.root / "SHA256SUMS").write_text(f"{arena.digest(new)}  {new.name}\n", encoding="ascii")
        return old, controller, marker

    @staticmethod
    def stage_lab(target, *_, native_only):
        target.mkdir(parents=True)
        for name in arena.NATIVE:
            (target / name).write_bytes(name.encode())
        if not native_only:
            (target / "runtime").mkdir()
            (target / "runtime/node.exe").write_bytes(b"private node")

    def test_migrate_retire_upgrade_and_recheck_solo_lab_without_downgrading(self):
        old, controller, marker = self.legacy_lab()
        with patch.object(arena, "stage_component", side_effect=self.stage_lab) as stage:
            arena.prepare_lab(self.root, native_only=True, payload=self.root)
            self.assertFalse(old.exists())
            self.assertFalse(old.with_suffix(".build").exists())
            self.assertFalse(old.parent.exists())
            self.assertEqual(next((self.root / "backups").rglob(old.name)).read_bytes(), b"original")
            self.assertEqual(controller.read_bytes(), b"current controller")
            metadata = json.loads(marker.read_text())
            self.assertEqual(metadata["engine"], "commander")
            self.assertNotIn("bridge_sha256", metadata)
            self.assertEqual(metadata["player_bridge_sha256"].lower(), arena.digest(self.dest / "SeaPowerAi.PlayerBridge.dll"))
            self.assertFalse((self.dest / "runtime/node.exe").exists())
            arena.prepare_lab(self.root)
            arena.prepare_lab(self.root, native_only=True, payload=self.root)
            self.assertEqual(stage.call_count, 2)
            self.assertTrue((self.dest / "runtime/node.exe").exists())
            (self.dest / "edited.txt").write_text("user data")
            with self.assertRaisesRegex(ValueError, "Preserve edits"):
                arena.prepare_lab(self.root)
            self.assertEqual((self.dest / "edited.txt").read_text(), "user data")

    def test_private_upgrade_refuses_modified_legacy_plugin(self):
        old, controller, marker = self.legacy_lab()
        old.write_bytes(b"custom")
        with self.assertRaisesRegex(ValueError, "Unrecognized legacy"):
            arena.prepare_lab(self.root, payload=self.root)
        self.assertEqual(controller.read_bytes(), b"old controller")
        self.assertTrue(marker.is_file())
        self.assertEqual(old.read_bytes(), b"custom")

    def test_lab_rollback_restores_old_controller_dll_and_marker(self):
        old, controller, marker = self.legacy_lab()
        before = marker.read_bytes()
        rename = Path.rename

        def locked(path, target):
            if path.parent.name.startswith("arena-stage-") and target == marker:
                raise PermissionError("marker busy")
            return rename(path, target)

        with patch.object(arena, "stage_component", side_effect=self.stage_lab), patch.object(Path, "rename", locked):
            with self.assertRaisesRegex(PermissionError, "marker busy"):
                arena.prepare_lab(self.root, payload=self.root)
        self.assertEqual(marker.read_bytes(), before)
        self.assertEqual(old.read_bytes(), b"original")
        self.assertEqual(old.with_suffix(".build").read_text(), "before")
        self.assertEqual(controller.read_bytes(), b"old controller")
        self.assertFalse(self.dest.exists())

    def test_bad_node_cache_is_never_executed_or_replaced(self):
        cache = self.home / (arena.NODE + ".zip")
        cache.write_bytes(b"bad")
        with self.assertRaisesRegex(ValueError, "checksum"):
            arena.node_zip(self.home)
        self.assertEqual(cache.read_bytes(), b"bad")

    def test_separate_game_plugins_are_reported_without_modifying_them(self):
        other = self.game / "BepInEx/plugins/Other"
        other.mkdir(parents=True)
        (other / "Unrelated.dll").touch()
        self.dest.mkdir()
        (self.dest / "SeaPowerAi.PlayerBridge.dll").touch()
        setup.check_plugin_paths(self.game, self.dest)
        for name, reason in (("SeaPowerAgentBridge.dll", "Separate Agent Bridge"),
                             ("SeaPowerAi.PlayerBridge.dll", "already installed")):
            dll = other / name
            dll.write_bytes(b"unmanaged")
            with self.assertRaisesRegex(ValueError, reason):
                setup.check_plugin_paths(self.game, self.dest)
            self.assertEqual(dll.read_bytes(), b"unmanaged")
            dll.unlink()

    def test_receipt_manages_commander_preserving_unrelated_files(self):
        def stage(temp, *_):
            (temp / "mcp").mkdir()
            (temp / "mcp/mcp_server.py").write_bytes(b"test")

        def addon(target, *_):
            (target / "runtime").mkdir(parents=True)
            (target / "runtime/node.exe").write_bytes(b"dummy")
            (target / "adapter.dll").write_bytes(b"dummy")

        with patch.object(setup, "build_stage", stage), patch.object(setup, "validate_payload"), \
                patch.object(setup, "verify_mcp"), patch.dict("sys.modules", {"arena_component": arena}), \
                patch.object(arena, "stage_component", addon):
            setup.install(self.game, self.roots, self.receipt, {})
            files = json.loads(self.receipt.read_text("utf-8"))["files"]
            self.assertIn("arena/runtime/node.exe", files)
            setup.install(self.game, self.roots, self.receipt, files)
            self.assertTrue((self.dest / "adapter.dll").is_file())
            (self.dest / "custom.txt").write_text("keep")
            (self.dest / "adapter.dll").write_text("edit")
            with self.assertRaisesRegex(ValueError, "edited Commander"):
                setup.install(self.game, self.roots, self.receipt, files)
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
