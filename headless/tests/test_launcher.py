"""Exercise the PowerShell contract with a fake session and no game installation."""

import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

from campaign_results import BASE


@unittest.skipUnless(sys.platform == "win32" and shutil.which("pwsh"), "Windows PowerShell 7 required")
class CampaignLauncherTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        repo = Path(__file__).resolve().parents[1]
        for name in ("Invoke-CampaignBatch.ps1", "Resolve-HeadlessPython.ps1", "campaign_results.py"):
            shutil.copyfile(repo / name, self.root / name)
        self.start = self.root / "campaign start.ini"
        self.start.write_text(f"[File]\nBase={BASE}\n", encoding="utf-8")
        self.output = self.root / "batch output"
        self.receipt = self.root / "launch.json"
        (self.root / "Start-HeadlessLab.ps1").write_text("""
param($LabDirectory, $Mission, [switch]$RevealAllBridge, [scriptblock]$OnReady)
if (-not $RevealAllBridge -or $Mission -notlike '*/UK01 Operation Paraquet.ini') {
    throw 'Missing bridge or incorrect mission.'
}
$session = [pscustomobject]@{run_id = 'stub'; run_dir = $PSScriptRoot}
$session | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $PSScriptRoot 'launch.json')
& $OnReady $session
$session
""", encoding="utf-8")
        (self.root / "campaign.py").write_text("""
import json, sys
from pathlib import Path
output = Path(sys.argv[3])
output.mkdir(exist_ok=True)
(output / "args.json").write_text(json.dumps(sys.argv[1:]))
(output / "manifest.json").write_text(json.dumps(dict(status="complete", result={})))
print("Test campaign completed")
""", encoding="utf-8")

    def launch(self, *options):
        return subprocess.run(
            ["pwsh", "-NoProfile", "-NonInteractive", "-File", str(self.root / "Invoke-CampaignBatch.ps1"),
             "-LabDirectory", str(self.root), "-Start", str(self.start), "-OutputDirectory", str(self.output),
             *options], cwd=self.root, capture_output=True, encoding="utf-8", errors="replace", timeout=30)

    def test_passes_session_and_exact_opt_in_arguments(self):
        run = self.launch("-RevealAll", "-Attempts", "3", "-Through", "19", "-StopOnPerfect")
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertEqual((self.root / "campaign.log").read_text(encoding="utf-8-sig").strip(),
                         "Test campaign completed")
        self.assertEqual(json.loads((self.output / "args.json").read_text()),
                         [str(self.receipt), str(self.start), str(self.output), "--attempts", "3",
                          "--through", "19", "--reveal-all", "--stop-on-perfect"])

    def test_refuses_non_opt_in_and_unrelated_files_before_launch(self):
        run = self.launch()
        self.assertNotEqual(run.returncode, 0)
        self.assertIn("RevealAll", run.stderr)
        self.assertFalse(self.receipt.exists())
        self.output.mkdir()
        saved = self.output / "best.sav"
        saved.write_text("preserve")
        self.assertNotEqual(self.launch("-RevealAll").returncode, 0)
        self.assertFalse(self.receipt.exists())
        self.assertEqual(saved.read_text(), "preserve")

    def test_resume_requires_resolved_manifest_and_valid_checkpoint(self):
        self.output.mkdir()
        digest = hashlib.sha256(self.start.read_bytes()).hexdigest()
        info = dict(version=1, start_sha256=digest, sha256=digest, checkpoint="start.sav", status="unknown")
        manifest = self.output / "manifest.json"
        manifest.write_text(json.dumps(info))
        checkpoint = self.output / "start.sav"
        checkpoint.write_bytes(self.start.read_bytes())
        self.assertNotEqual(self.launch("-RevealAll").returncode, 0)
        self.assertFalse(self.receipt.exists())
        info["status"] = "ready"
        manifest.write_text(json.dumps(info))
        checkpoint.write_text("changed")
        self.assertNotEqual(self.launch("-RevealAll").returncode, 0)
        self.assertFalse(self.receipt.exists())
        checkpoint.write_bytes(self.start.read_bytes())
        run = self.launch("-RevealAll")
        self.assertEqual(run.returncode, 0, run.stderr)
        args = json.loads((self.output / "args.json").read_text())
        self.assertEqual(args[3:], ["--attempts", "2", "--through", "25", "--reveal-all"])


if __name__ == "__main__":
    unittest.main()
