"""Offline checks for the prebuilt Windows plugins. No game or SDK is needed."""
import hashlib
import unittest
from pathlib import Path
from zipfile import ZipFile


PAYLOAD = Path(__file__).resolve().parents[1] / "payload"
FILES = {"SeaPower.Headless.dll"}


class PayloadTests(unittest.TestCase):
    def test_exact_contents_and_checksums(self):
        self.assertEqual({p.name for p in PAYLOAD.iterdir()}, FILES | {"SHA256SUMS"})
        lines = (PAYLOAD / "SHA256SUMS").read_text("ascii").splitlines()
        expected = [
            hashlib.sha256((PAYLOAD / name).read_bytes()).hexdigest() + "  " + name
            for name in FILES
        ]
        self.assertCountEqual(lines, expected)

    def test_commander_build_identity(self):
        with ZipFile(PAYLOAD.parent / "addons/SkynetCommander.zip") as archive:
            stamp = archive.read("SkynetCommander.build").decode("ascii").strip()
            binary = archive.read("SeaPowerAi.PlayerBridge.dll")
            broker = archive.read("SeaPowerAi.Adapter.Core.dll")
            self.assertRegex(stamp, r"^[0-9a-f]{24}$")
            self.assertIn(stamp.encode("utf-16le"), binary)
            for name in (b"CommanderMcp", b"McpHost", b"SurfaceCommandBroker", b"ApplyLocalExtension"):
                self.assertIn(name, binary)
            self.assertIn(b"ApplyLocalExtension", broker)
            self.assertNotIn(b"IAnchorChainMod", binary)
            self.assertIn("SkynetMcp.path".encode("utf-16le"), binary)
            self.assertNotIn("dsh-spmcp".encode("utf-16le"), binary)
            self.assertFalse(any("SeaPowerAgentBridge" in entry for entry in archive.namelist()))
        lab = (PAYLOAD / "SeaPower.Headless.dll").read_bytes()
        self.assertIn("SeaPowerAi.PlayerBridge".encode("utf-16le"), lab)
        self.assertNotIn("SeaPowerAgentBridge.dll".encode("utf-16le"), lab)

    def test_release_binaries(self):
        for dll in PAYLOAD.glob("*.dll"):
            with self.subTest(dll=dll.name):
                binary = dll.read_bytes()
                self.assertEqual(binary[:2], b"MZ")
                self.assertFalse(b".pdb" in binary.lower(), "Embedded debug symbol path")


if __name__ == "__main__":
    unittest.main()
