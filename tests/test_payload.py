"""Offline checks for the prebuilt Windows plugins. No game or SDK is needed."""
import hashlib
import unittest
from pathlib import Path


PAYLOAD = Path(__file__).resolve().parents[1] / "payload"
FILES = {"SeaPowerAgentBridge.dll", "SeaPowerAgentBridge.build", "SeaPower.Headless.dll"}


class PayloadTests(unittest.TestCase):
    def test_exact_contents_and_checksums(self):
        self.assertEqual({p.name for p in PAYLOAD.iterdir()}, FILES | {"SHA256SUMS"})
        lines = (PAYLOAD / "SHA256SUMS").read_text("ascii").splitlines()
        expected = [
            hashlib.sha256((PAYLOAD / name).read_bytes()).hexdigest() + "  " + name
            for name in FILES
        ]
        self.assertCountEqual(lines, expected)

    def test_bridge_build_identity(self):
        binary = (PAYLOAD / "SeaPowerAgentBridge.dll").read_bytes()
        identity = (PAYLOAD / "SeaPowerAgentBridge.build").read_text("ascii").split()
        self.assertEqual(len(identity), 3, "Expected a UTC stamp, byte count and SHA-256")
        stamp, size, digest = identity
        self.assertRegex(stamp, r"^\d{8}T\d{6}Z$")
        self.assertEqual(size, str(len(binary)))
        self.assertEqual(digest.upper(), hashlib.sha256(binary).hexdigest().upper())
        self.assertTrue(stamp.encode("utf-16le") in binary, "Bridge lacks its declared build stamp")

    def test_release_binaries(self):
        for dll in PAYLOAD.glob("*.dll"):
            with self.subTest(dll=dll.name):
                binary = dll.read_bytes()
                self.assertEqual(binary[:2], b"MZ")
                self.assertFalse(b".pdb" in binary.lower(), "Embedded debug symbol path")


if __name__ == "__main__":
    unittest.main()
