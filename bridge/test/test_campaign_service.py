"""Compile both real service handlers against a campaign map without running Unity."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest


CSC = Path(os.environ.get("WINDIR", "C:/Windows")) / "Microsoft.NET/Framework64/v4.0.30319/csc.exe"
SRC = Path(__file__).resolve().parents[1] / "src"


class ServiceTests(unittest.TestCase):
    def test_service_is_post_only_on_main_thread(self):
        api = (SRC / "Api.cs").read_text(encoding="utf-8")
        route = api.split('if (cOp == "repair" || cOp == "rearm")', 1)[1].split('if (cOp == "airborne")', 1)[0]
        self.assertIn('if (method != "POST") throw MethodNotAllowed(method, path, "POST");', route)
        self.assertIn("return OnMain(delegate { return Campaign.ServiceShip(req, cOp); });", route)

    @unittest.skipUnless(CSC.is_file(), "requires the bridge's .NET Framework compiler")
    def test_service_selection_confirmation_and_verification(self):
        source = (SRC / "Campaign.cs").read_text(encoding="utf-8")

        def part(start, end):
            at = source.index(start)
            return source[at:source.index(end, at)]

        helpers = (
            part("private static readonly BindingFlags AnyInst", "private static readonly char[] BadSaveChars")
            + part("private static JObject Refusal(", "private static object InvokeMethod(")
            + part("private static object InvokeStatic(", "private static JArray StringListToJson(")
            + part("private static void RejectUnknown(", "private static int? OptNullableInt(")
        )
        fixture = Path(__file__).with_name("campaign_service_fixture.cs").read_text(encoding="utf-8")
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "service.cs"
            path.write_text(fixture.replace("// CAMPAIGN_HELPERS", helpers), encoding="utf-8")
            subprocess.run([CSC, "/nologo", "/langversion:5", "/warn:1", "/out:service.exe",
                            path, SRC / "CampaignService.cs"], cwd=directory, check=True)
            subprocess.run([path.with_suffix(".exe")], cwd=directory, check=True)


if __name__ == "__main__":
    unittest.main()
