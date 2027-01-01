"""Exercise the /mission/zones reader with live map markers and no running game."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest


CSC = Path(os.environ.get("WINDIR", "C:/Windows")) / "Microsoft.NET/Framework64/v4.0.30319/csc.exe"
SRC = Path(__file__).resolve().parents[1] / "src" / "Extensions.cs"


class MissionOverlaysTests(unittest.TestCase):
    @unittest.skipUnless(CSC.is_file(), "requires the bridge's .NET Framework compiler")
    def test_visibility_movement_and_radius(self):
        source = SRC.read_text(encoding="utf-8")
        start = source.index("internal static JObject MissionZonesState()")
        end = source.index("private static JArray BuildMapZonesArray(", start)
        fixture = r"""
using System;
using System.Collections.Generic;
using JObject = System.Collections.Generic.Dictionary<string,object>;
class JArray : List<JObject> {}
class SceneManager {
    public string name = "mission";
    public static SceneManager GetActiveScene() { return new SceneManager(); }
}
class Singleton<T> where T : new() {
    public static T Instance = new T();
    public static bool InstanceExists(bool create) { return Instance != null; }
}
class IniHandler {}
class SceneCreator { public IniHandler MissionIni; }
class Globals { public static object _playerTaskforce = new object(); }
class Api { public static bool IntelRevealEnabled() { return false; } }
struct GeoPosition { public double Latitude, Longitude; }
class OnMapPointViewModel { public bool Visible; public GeoPosition Position; public string Label; }
class OnMapAreaViewModel : OnMapPointViewModel {
    public bool IsEnabled, VisibleForCurrentSide;
    public float Radius;
}
class MissionManager {
    public List<OnMapAreaViewModel> OnMapAreas = new List<OnMapAreaViewModel>();
    public List<OnMapPointViewModel> OnMapPoints = new List<OnMapPointViewModel>();
}
namespace Seapower {
    struct Length {
        public float InNauticalMiles;
        public static Length FromUnity(float x) { return new Length { InNauticalMiles = x / 27.559496f }; }
    }
}
class Extensions {
    static void RequireMain(string route) {}
    static object NullTok() { return null; }
    static string CleanText(string label) { return label; }
    static string Tok(string label) { return label; }
    static JArray BuildRecoveryPointsArray(IniHandler ini, bool filter) { return new JArray(); }
    static JArray BuildMapZonesArray(IniHandler ini, bool reveal) {
        return ini == null ? new JArray() : new JArray { new JObject { {"zoneType", "Patrol"} } };
    }
    // READER
    static void Main() {
        var manager = Singleton<MissionManager>.Instance;
        var area = new OnMapAreaViewModel { Label="Disengage", VisibleForCurrentSide=true,
            IsEnabled=true, Radius=5 * 27.559496f, Position=new GeoPosition { Latitude=-51.1, Longitude=-56.3 } };
        manager.OnMapAreas.Add(area);
        manager.OnMapAreas.Add(new OnMapAreaViewModel { Visible=true, IsEnabled=true });
        manager.OnMapAreas.Add(new OnMapAreaViewModel { Visible=true, VisibleForCurrentSide=true });
        manager.OnMapAreas.Add(new OnMapAreaViewModel { Visible=true, IsEnabled=true,
            VisibleForCurrentSide=true, Radius=float.NaN });
        manager.OnMapPoints.Add(new OnMapPointViewModel { Visible=false });
        if ((int)MissionZonesState()["mapZoneCount"] != 0) throw new Exception("hidden overlay");
        area.Visible = true;
        manager.OnMapPoints.Add(new OnMapPointViewModel { Visible=true, Label="Beacon" });
        var result = MissionZonesState();
        if ((int)result["mapZoneCount"] != 1 || (int)result["mapPointCount"] != 1)
            throw new Exception("live overlays must work without an authored INI");
        var zone = ((JArray)result["mapZones"])[0];
        if ((string)zone["zoneType"] != "MissionArea" || (string)zone["label"] != "Disengage" ||
            (double)zone["lat"] != -51.1 || (double)zone["lon"] != -56.3 || (double)zone["radiusNm"] != 5)
            throw new Exception("wrong geometry or label");
        Singleton<SceneCreator>.Instance.MissionIni = new IniHandler();
        area.Position.Latitude = -51.2;
        var zones = (JArray)MissionZonesState()["mapZones"];
        if (zones.Count != 2 || (double)zones[1]["lat"] != -51.2)
            throw new Exception("stale position or overwritten authored zone");
        Globals._playerTaskforce = null;
        result = MissionZonesState();
        if ((int)result["mapZoneCount"] != 0 || (int)result["mapPointCount"] != 0)
            throw new Exception("stale overlays after scene exit");
    }
}
"""
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "overlays.cs"
            path.write_text(fixture.replace("// READER", source[start:end]), encoding="utf-8")
            subprocess.run([CSC, "/nologo", "/langversion:5", "/out:overlays.exe", path],
                           cwd=directory, check=True)
            subprocess.run([path.with_suffix(".exe")], cwd=directory, check=True)
