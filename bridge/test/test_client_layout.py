"""Validate client paths without an installed game or running provider."""
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import runtime_layout
from package_release import stage_mod


class ClientLayoutTests(unittest.TestCase):
    def test_source_uses_default_client_path(self):
        with patch.dict(os.environ, LOCALAPPDATA=str(Path.home())):
            self.assertEqual(runtime_layout.deployment_root(), Path.home() / "SeaPowerSkynet/mcp")

    def test_custom_install_is_self_contained(self):
        with tempfile.TemporaryDirectory() as tmp:
            client = Path(tmp).resolve() / "custom install" / "mcp"
            client.parent.mkdir()
            stage_mod(client, "2.0.0", "test")
            with patch.object(runtime_layout, "__file__", str(client / "modules/runtime_layout.py")):
                self.assertEqual(runtime_layout.deployment_root(), client)
                self.assertEqual(runtime_layout.configuration_root(), client)
            self.assertFalse(list(client.rglob("*.dll")))
            self.assertTrue((client / "mcp_server.py").is_file())
            for file in client.rglob("*"):
                if file.suffix in {".md", ".py", ".js", ".mjs"}:
                    self.assertNotIn("dsh-spmcp", file.read_text("utf-8").lower(), str(file))
