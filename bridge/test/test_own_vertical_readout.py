"""Exercise the bridge's own-unit vertical readouts without loading Sea Power."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest


CSC = Path(os.environ.get("WINDIR", "C:/Windows")) / "Microsoft.NET/Framework64/v4.0.30319/csc.exe"
API = Path(__file__).resolve().parents[1] / "src" / "Api.cs"


def method(source, signature):
    start = source.index(signature)
    end = source.index("\n        }", start)
    return source[start:end] + "\n        }\n"


class OwnVerticalReadoutTests(unittest.TestCase):
    def test_unit_serializers(self):
        source = API.read_text(encoding="utf-8")
        for name in ("UnitList", "UnitDetail"):
            self.assertIn("UnitJson(u)", method(source, "private static JToken " + name + "("))
        unit = method(source, "private static JObject UnitJson(")
        self.assertRegex(unit, r'else\s*\{\s*o\["positionSource"\] = "truth";\s*AppendOwnVerticalReadout\(u, o\);')
        self.assertIn("AppendOwnVerticalReadout(u, o);", method(source, "private static JObject Vertical("))
        self.assertIn("AppendOwnVerticalReadout(sub, s);", method(source, "private static JObject Sub("))

    @unittest.skipUnless(CSC.is_file(), "requires the bridge's .NET Framework compiler")
    def test_feet_and_visibility(self):
        source = API.read_text(encoding="utf-8")
        methods = "".join(method(source, signature) for signature in (
            "internal static JToken DepthBelowKeelFeet(",
            "private static void AppendOwnVerticalReadout(",
            "internal static bool SafeFlag(",
            "internal static JToken SafeNum(",
        ))
        harness = """
using System;
using JObject = System.Collections.Generic.Dictionary<string, JToken>;
class JToken { public double? Number; }
class JValue : JToken {
    public JValue(double? number) { Number = number; }
    public static JValue CreateNull() { return new JValue(null); }
}
class Parameters { public float _centerToKeelDistFeet; }
class Reading { public float Value; }
class ObjectBase {
    public bool IsPlayerUnit = true, IsAirUnit = false, IsDestroyed = false;
    public bool IsEnemyObject { get { return !IsPlayerUnit; } }
    public bool IsSurfaceUnit { get { return this is Vessel; } }
    public bool IsSubUnit { get { return this is Submarine; } }
    public bool isUnit() { return true; }
    public float TerrainHeightInFeet;
    public Reading Altitude;
}
class Vessel : ObjectBase { public Parameters VP; }
class Submarine : ObjectBase { public Parameters SP; }
class Test {
    """ + methods + """
    static JObject Read(ObjectBase u) {
        var row = new JObject();
        row["altitude"] = u.Altitude == null ? JValue.CreateNull() : SafeNum(u.Altitude.Value);
        AppendOwnVerticalReadout(u, row);
        return row;
    }
    static void Expect(JObject row, string key, double? expected) {
        if (row[key].Number != expected) throw new Exception(key + " got " + row[key].Number);
    }
    static void Main() {
        var vessel = new Vessel { TerrainHeightInFeet = -120, Altitude = new Reading { Value = 3 },
            VP = new Parameters { _centerToKeelDistFeet = 12 } };
        var row = Read(vessel);
        Expect(row, "depthBelowKeelFeet", 108);
        if (row.ContainsKey("depthFeet")) throw new Exception("surface depth");
        vessel.VP = null;
        Expect(Read(vessel), "depthBelowKeelFeet", null);

        var sub = new Submarine { TerrainHeightInFeet = -200, Altitude = new Reading { Value = -85 },
            SP = new Parameters { _centerToKeelDistFeet = 8 } };
        row = Read(sub);
        Expect(row, "depthBelowKeelFeet", 107);
        Expect(row, "depthFeet", 85);
        Expect(row, "altitudeFeet", -85);
        sub.TerrainHeightInFeet = -90;
        Expect(Read(sub), "depthBelowKeelFeet", -3);
        sub.IsPlayerUnit = false;
        if (Read(sub).Count != 1) throw new Exception("foreign readout");
        sub.IsPlayerUnit = true;
        sub.IsDestroyed = true;
        if (Read(sub).Count != 1) throw new Exception("destroyed readout");
        sub.IsDestroyed = false;
        sub.TerrainHeightInFeet = float.NaN;
        Expect(Read(sub), "depthBelowKeelFeet", null);
        sub.TerrainHeightInFeet = -200;
        sub.Altitude = null;
        row = Read(sub);
        Expect(row, "depthFeet", null);
        Expect(row, "depthBelowKeelFeet", null);
        Expect(row, "altitudeFeet", null);

        var air = new ObjectBase { IsAirUnit = true, Altitude = new Reading { Value = 4200 } };
        row = Read(air);
        Expect(row, "altitudeFeet", 4200);
        if (row.Count != 2 || DepthBelowKeelFeet(air).Number != null)
            throw new Exception("aircraft with keel clearance");
    }
}
"""
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "test.cs"
            path.write_text(harness, encoding="utf-8")
            subprocess.run([CSC, "/nologo", "/langversion:5", path], cwd=temp, check=True)
            subprocess.run([path.with_suffix(".exe")], cwd=temp, check=True)


if __name__ == "__main__":
    unittest.main()
