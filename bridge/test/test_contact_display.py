"""Exercise the actual contact readout against a small player-plot fixture."""
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import compact_replies
import mcp_server
CSC = Path(os.environ.get("WINDIR", "C:/Windows")) / "Microsoft.NET/Framework64/v4.0.30319/csc.exe"


class ContactDisplayTests(unittest.TestCase):
    def test_detailed_player_plot(self):
        spec = mcp_server.TOOLS_BY_NAME["sp_tracks"]
        self.assertIn("full_candidates", spec["inputSchema"]["properties"])
        with mock.patch.object(mcp_server, "call") as request:
            spec["handler"]({})
            request.assert_called_with("GET", "/tracks", None)
            spec["handler"]({"full_candidates": True})
            request.assert_called_with("GET", "/tracks?view=contact", None)

    def test_mcp_compact_preserves_panel(self):
        fields = dict(trackId=7015, name="Olmeda", nation="UK", courseDeg=90, headingDeg=90,
                      speedKts=12, depthBelowKeelFeet=5285, depthFeet=None, altitudeFeet=None,
                      bearingDeg=110, rangeNm=3.14, detectedBy=[dict(unitName="Santa Fe")],
                      trackStatus="Tracking", displayPosture="Hostile", mapVisible=True)
        reply = {"ok": True, "data": {"tracks": [dict(fields, canary="verbose")]}}
        self.assertEqual(compact_replies.project("sp_tracks", reply)["data"]["tracks"], [fields])

    @unittest.skipUnless(CSC.is_file(), "requires the bridge's .NET Framework compiler")
    def test_player_map(self):
        fixture = r"""
using System;
using System.Collections.Generic;
using SeaPower;
using Newtonsoft.Json.Linq;
using SeaPowerAgentBridge;
namespace Newtonsoft.Json.Linq {
    class JValue { public static object CreateNull() { return null; } }
    class JObject : Dictionary<string,object> {
        public new object this[string key] {
            get { return ContainsKey(key) ? base[key] : null; }
            set { base[key]=value; }
        }
    }
    class JArray : List<JObject> {}
}
namespace UnityEngine {
    struct Vector3 {
        public float x, y, z;
        public float magnitude { get { return (float)Math.Sqrt(x*x+y*y+z*z); } }
    }
}
namespace SeaPower {
    class Taskforce { public object PlottingTable = new object(); }
    class Globals { public static Taskforce _playerTaskforce = new Taskforce(); }
    struct GeoPosition {
        public float northOffset;
        public double GetDistance(GeoPosition p) { return 27.5595; }
        public float HeadingToPosition(GeoPosition p) { return 109; }
    }
    class Utils {
        public static float UnityYawToTrueHeading(float angle, GeoPosition at) {
            return angle + at.northOffset;
        }
    }
    class Singleton<T> where T:new() {
        public static T Instance = new T();
        public static bool InstanceExists(bool create) { return true; }
    }
    class RenderPosition {
        public ObjectBase selected;
        public ObjectBase getSelectedObject() { return selected; }
    }
    class Box<T> { public T Value; }
    struct Sourced<T> { public T Value; }
    struct Fix { public GeoPosition Item1; }
    class ObjectBase {
        public enum ObjectType { Vessel, Submarine, Torpedo, Biologic, Aircraft, Helicopter, Missile, ASROC, RBU, Bomb, Land }
        public ObjectType _type;
        public Box<string> Name = new Box<string> { Value="Olmeda" }, Nation = new Box<string> { Value="UK" };
        public string DisplayNameShort="Reported", ClassNameShort="T2", TypeAbbreviation="AO";
        public Box<float> Altitude = new Box<float>();
        public Box<GeoPosition> Position = new Box<GeoPosition>();
        public bool IsDestroyed, Mine;
        public int UniqueID=47;
    }
    class Vehicle {
        public int Id=7015;
        public Taskforce ReportingSide=Globals._playerTaskforce;
        public object Table=Globals._playerTaskforce.PlottingTable;
        public ObjectBase Object = new ObjectBase();
        public bool visible = true, HasReactiveState = true, HasReportedIdentity;
        public Box<bool> IsDormant = new Box<bool>();
        public Box<Taskforce> UnitTaskforce = new Box<Taskforce>();
        public Box<string> IncomingEmissionsInfo = new Box<string>();
        public string DetectingSensors="Passive";
        public bool IsVisible(){return visible;}
        public string GetMapType(){return "Surface";}
        public string CurrentRelationship(){return "Hostile";}
        public bool HasSignalInfo(){return true;}
        public string IncomingSignalInfo(){return "Large";}
        public UnityEngine.Vector3 UnityVelocityVector;
        public Sourced<string>? Class;
        public Sourced<AltitudeFix>? Altitude;
        public Fix? PositionEstimate;
    }
    struct AltitudeFix { public float Estimate; }
    class Api {
        public static bool SafeFlag(ObjectBase obj, string key) { return obj.Mine && key == "mine"; }
        public static double SafeNum(double n) { return Math.Round(n,3); }
        public static double DepthBelowKeelFeet(ObjectBase obj) { return 5285; }
    }
}
class Test {
    static JObject Read(Vehicle v) {
        var row = new JObject { {"candidates",new JArray {
            new JObject { {"classRef","usn_ao_t2"}, {"className","T2 (mod)"}, {"typeAbbreviation","AO"} }
        }} };
        var notes = new List<string>();
        ContactDisplay.Append(v, row, notes);
        if (notes.Count != 0) throw new Exception(notes[0]);
        return row;
    }
    static void Check(bool ok, string why) { if (!ok) throw new Exception(why); }
    static void Main() {
        Vehicle v = new Vehicle();
        v.UnityVelocityVector.x = -0.1f;
        var r = Read(v);
        Check(r["name"]==null && r["nation"]==null && r["speedKts"]==null &&
              r["depthBelowKeelFeet"]==null && (string)r["displayName"]=="Contact 7015", "bearing only");
        v.PositionEstimate = new Fix { Item1=new GeoPosition { northOffset=2 } };
        v.UnitTaskforce.Value=new Taskforce();
        Singleton<RenderPosition>.Instance.selected=new ObjectBase { Mine=true };
        r=Read(v);
        Check(r["name"]==null && (string)r["nation"]=="UK" && (string)r["displayPosture"]=="Hostile", "classified");
        Check((double)r["courseDeg"]==272 && (double)r["headingDeg"]==272 &&
              Math.Abs((double)r["speedKts"]-13.063)<.002 && (double)r["rangeNm"]==1, "map vector");
        v.Class = new Sourced<string> { Value="usn_ao_t2" };
        v.UnityVelocityVector.x=0;
        r=Read(v);
        Check((string)r["shipName"]=="Olmeda" && (string)r["className"]=="T2 (mod)" &&
              (double)r["depthBelowKeelFeet"]==5285 &&
              r["headingDeg"]==null && (double)r["speedKts"]==0, "stopped tanker");
        v.Object._type=ObjectBase.ObjectType.Submarine;
        v.Object.Altitude.Value=-370;
        r=Read(v);
        Check((double)r["depthFeet"]==370 && r["depthBelowKeelFeet"]==null, "contact immersion");
        v.Object.Mine=true;
        Check((double)Read(v)["depthBelowKeelFeet"]==5285, "own sub");
        v.Object._type=ObjectBase.ObjectType.Aircraft;
        v.Object.Altitude.Value=1000;
        r=Read(v);
        Check((double)r["altitudeMeters"]==304.8 && r["depthFeet"]==null && r["shipName"]==null, "air");
        v.IsDormant.Value=true;
        Check(Read(v)["speedKts"]==null && Read(v)["altitudeFeet"]==null, "dormant");
        v.IsDormant.Value=false;
        v.Object.IsDestroyed=true;
        Check((bool)Read(v)["destroyed"] && Read(v)["altitudeFeet"]==null, "destroyed");
        v.Object.IsDestroyed=false;
        v.visible=false;
        Check(Read(v)["name"]==null, "invisible");
        v.visible=true;
        v.Table=new object();
        Check(Read(v)["name"]==null && Read(v)["speedKts"]==null, "another table");
    }
}
"""
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "plot.cs"
            path.write_text(fixture, encoding="utf-8")
            subprocess.run([CSC, "/nologo", "/warn:0", "/langversion:5", path,
                            ROOT / "src/ContactDisplay.cs"], cwd=tmp, check=True)
            subprocess.run([path.with_suffix(".exe")], cwd=tmp, check=True)


if __name__ == "__main__":
    unittest.main()
