"""Exercise the airborne read handler offline with native-shaped child objects."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest


CSC = Path(os.environ.get("WINDIR", "C:/Windows")) / "Microsoft.NET/Framework64/v4.0.30319/csc.exe"
SOURCE = (Path(__file__).resolve().parents[1] / "src/Api.cs").read_text(encoding="utf-8")


def section(start, end):
    offset = SOURCE.index(start)
    return SOURCE[offset:SOURCE.index(end, offset)]


class AirborneStateTests(unittest.TestCase):
    @unittest.skipUnless(CSC.is_file(), "requires the bridge's .NET Framework compiler")
    def test_deck_membership_does_not_imply_flight(self):
        harness = """
using System;
using System.Reflection;
using SeaPower;
using JObject = System.Collections.Generic.Dictionary<string,object>;
using JArray = System.Collections.Generic.List<object>;

class JValue {
    public bool Value;
    public JValue(bool value) { Value = value; }
    public static JValue CreateNull() { return null; }
}
class ApiException : Exception {
    public ApiException(int code, string tag, string message, bool retry) : base(tag) {}
}
struct GeoPosition { public double Latitude { get; set; } public double Longitude { get; set; } }
namespace SeaPower {
    class ObjectBase {
        public object[] _childAircraft;
        public bool Released, Destroyed, Unreadable;
        public bool IsDestroyed {
            get { if (Unreadable) throw new InvalidOperationException(); return Destroyed; }
        }
        // Unity considers a released object equal to null even if the CLR reference remains.
        public static bool operator ==(ObjectBase a, ObjectBase b) {
            return ReferenceEquals(a, b) || (ReferenceEquals(b, null) && a.Released);
        }
        public static bool operator !=(ObjectBase a, ObjectBase b) { return !(a == b); }
        public override bool Equals(object o) { return ReferenceEquals(this, o); }
        public override int GetHashCode() { return base.GetHashCode(); }
    }
    class Aircraft : ObjectBase { public bool _isInFlight; }
    class Helicopter : ObjectBase { public bool _isInFlight; }
}
static class Api {
    static ObjectBase host = new ObjectBase();
    static ObjectBase FindUnit(int id) { return host; }
    static object DeckObject(ObjectBase unit) { return host; }
    static object SafeNum(object value) { return value; }
    static string SafeStr(object value) { return value as string; }
    """ + section("private static readonly BindingFlags PrivInst", "private static FieldInfo _objectsField") + """
    """ + section("private static object Member(", "private static bool SetMember(") + """
    """ + section("internal static object Rx(", "private static string[] SplitPath(") + """
    """ + section("private static System.Collections.IEnumerable ChildAircraft(", "private static int CountAirborne(") + """
    """ + section("private static JObject AircraftJson(", "        /// <summary>") + """
    static void Check(bool ok, string message) { if (!ok) throw new Exception(message); }
    static void Main() {
        Check((int)Airborne(1)["count"] == 0, "missing list");
        var child = new Helicopter { _isInFlight = false };
        host._childAircraft = new object[] {
            null, new object(), new Aircraft { Released = true }, child,
            new Aircraft { _isInFlight = true }, new Helicopter { Destroyed = true, _isInFlight = true },
            new ObjectBase(), new Aircraft { Unreadable = true, _isInFlight = true }
        };
        var result = Airborne(1);
        var rows = (JArray)result["aircraft"];
        Check((int)result["count"] == 5 && rows.Count == 5, "invalid rows must be skipped");
        Check(!((JValue)((JObject)rows[0])["isInFlight"]).Value, "waiting");
        Check(((JValue)((JObject)rows[1])["isInFlight"]).Value, "in flight");
        Check((bool)((JObject)rows[2])["destroyed"], "destroyed row retained");
        for (int i = 2; i < rows.Count; i++)
            Check(((JObject)rows[i])["isInFlight"] == null, "unknown state must be null");
        child._isInFlight = true;
        rows = (JArray)Airborne(1)["aircraft"];
        Check(((JValue)((JObject)rows[0])["isInFlight"]).Value, "native change visible on next read");
    }
}
"""
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "airborne.cs"
            path.write_text(harness, encoding="utf-8")
            subprocess.run([CSC, "/nologo", "/langversion:5", path], cwd=directory, check=True)
            subprocess.run([path.with_suffix(".exe")], cwd=directory, check=True)


if __name__ == "__main__":
    unittest.main()
