"""Exercise the production debrief reader against an offline AR04-style report."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest


CSC = Path(os.environ.get("WINDIR", "C:/Windows")) / "Microsoft.NET/Framework64/v4.0.30319/csc.exe"
SRC = Path(__file__).resolve().parents[1] / "src"
SOURCE = (SRC / "Extensions.cs").read_text(encoding="utf-8")


def section(start, end):
    offset = SOURCE.index(start)
    return SOURCE[offset:SOURCE.index(end, offset)]


class MissionDebriefTests(unittest.TestCase):
    def test_exact_get_route_on_main_thread(self):
        api = (SRC / "Api.cs").read_text(encoding="utf-8")
        route = api.split('if (mOp == "debrief")', 1)[1].split('if (mOp == "zones")', 1)[0]
        self.assertIn("if (seg.Length != 2)", route)
        self.assertIn('if (!isGet) throw MethodNotAllowed(method, path, "GET");', route)
        self.assertIn("return OnMain(delegate { return Extensions.MissionDebrief(); });", route)

    @unittest.skipUnless(CSC.is_file(), "requires the bridge's .NET Framework compiler")
    def test_report_lifetime_visibility_and_grouped_losses(self):
        harness = r"""
using System;
using System.Collections.Generic;
using System.Reflection;
using System.Text.RegularExpressions;
using JObject = System.Collections.Generic.Dictionary<string,object>;
class JArray : List<JObject> {}
class SceneManager {
    public static SceneManager scene = new SceneManager();
    public string name = "mission";
    public static SceneManager GetActiveScene() { return scene; }
}
class Singleton<T> where T : new() {
    public static T Instance = new T();
    public static bool InstanceExists(bool create) { return Instance != null; }
}
class Globals { public static object _playerTaskforce = new object(); }
class SessionRegistry { public static int WorldGeneration = 8; }
class MenuSystemViewModel { public object CurrentWindow; }
class MissionDebriefView { public object DataContext; }
class MissionManager {
    public class MissionObjective {
        public string Text, _id;
        public int Status;
        public bool IsHidden, _isCompleted;
    }
}
class UnitRegister {
    public string IniFolder = "vessels", IniRef, ObjectType = "Vessel";
    public bool IsDestroyed, IsDamaged, IsStackable;
    public int VariantIndex, Count = 1;
}
struct VariantInfo { public string ObjectName; }
class SimpleObjectParameters {
    public string ClassName = "Invincible class", DefaultName = "Invincible";
    public Dictionary<int,VariantInfo> _variants = new Dictionary<int,VariantInfo> {
        { 10, new VariantInfo { ObjectName = "Illustrious R06" } },
        { 20, new VariantInfo { ObjectName = "Invincible R05" } }
    };
}
class UnitMetadataProvider {
    public static SimpleObjectParameters FindCached(string folder, string id) {
        if (id == "unseen") throw new Exception("looked up an undamaged enemy");
        if (id == "skyhawk") return new SimpleObjectParameters { DefaultName = "A-4P", ClassName = "Skyhawk" };
        return id == "carrier" ? new SimpleObjectParameters() : null;
    }
}
class MissionDebriefViewModel {
    public string MissionStatus = "Victory", MissionResult = "DecisiveVictory";
    public int MissionScore = 967, MissionPlayerCivLossPenalty = 0, PlayerSurvivorsRescued = 0;
    public float ScorePercentage = 1000f;
    public MissionManager.MissionObjective[] MissionObjectives = {
        new MissionManager.MissionObjective { Text = "<b>Escort</b>", _id = "escort", Status = 1, _isCompleted = true },
        new MissionManager.MissionObjective { IsHidden = true },
        new MissionManager.MissionObjective { IsHidden = true, Status = 1 }
    };
    public UnitRegister[] EnemyTaskForceStatus = {
        null, new UnitRegister { IniRef = "unseen" },
        new UnitRegister { IniRef = "carrier", VariantIndex = 1, IsDamaged = true },
        new UnitRegister { IniRef = "Coventry D118", IsDestroyed = true, IsDamaged = true }
    };
    public UnitRegister[] PlayerTaskForceStatus = {
        new UnitRegister { IniRef = "skyhawk", Count = 2, IsStackable = true, IsDestroyed = true },
        new UnitRegister { IniRef = "skyhawk", Count = 2, IsStackable = true }
    };
    public UnitRegister[] AlliedTaskForceStatus = null;
}
static class Extensions {
    const BindingFlags AnyInst = BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance;
    static Regex MarkupRegex = new Regex("<[^>]+>"), WhitespaceRegex = new Regex(@"\s+");
    static string Tok(string text) { return text; }
    static double FiniteOrNull(double value) { return value; }
    static void RequireMain(string route) { Check(route == "mission/debrief", "wrong route"); }
""" + section("private static JArray ObjectiveRows(", "internal static JObject MissionEvents(") + section(
            "private static MissionDebriefViewModel GetActiveDebriefViewModel()", "private static List<Modal> CollectOpenModals()"
        ) + section("private static object ReadField(", "private static JToken Tok(") + """
    static void Check(bool ok, string message) { if (!ok) throw new Exception(message); }
    static void Closed(bool inMission) {
        var report = MissionDebrief();
        Check(report.Count == 3 && !(bool)report["debriefOpen"] && (bool)report["inMission"] == inMission
            && (int)report["worldGeneration"] == SessionRegistry.WorldGeneration, "unexpected report");
    }
    static void Main() {
        var menu = Singleton<MenuSystemViewModel>.Instance;
        menu.CurrentWindow = new object();
        Closed(true);
        var view = new MissionDebriefView();
        menu.CurrentWindow = view;
        Closed(true);
        var model = new MissionDebriefViewModel();
        view.DataContext = model;
        var report = MissionDebrief();
        Check((bool)report["debriefOpen"] && (string)report["missionStatus"] == "Victory" &&
            (string)report["missionResult"] == "DecisiveVictory" && (int)report["missionScore"] == 967 &&
            (double)report["efficiencyPercent"] == 1000, "score");
        var objectives = (JArray)report["objectives"];
        Check(objectives.Count == 2 && (string)objectives[0]["text"] == "Escort" &&
            (bool)objectives[0]["isCompleted"] && ObjectiveRows(model.MissionObjectives, false).Count == 1,
            "objective visibility");
        var enemy = (JArray)report["enemyLosses"];
        Check(enemy.Count == 2 && (string)enemy[0]["name"] == "Invincible R05" &&
            (string)enemy[0]["status"] == "Damaged" && (string)enemy[1]["status"] == "Destroyed" &&
            (string)enemy[1]["name"] == "Coventry D118", "enemy loss rows");
        var own = (JArray)report["playerUnits"];
        Check(own.Count == 2 && (string)own[0]["name"] == "A-4P" &&
            (int)own[0]["count"] == 2 && (bool)own[0]["isDestroyed"] &&
            (int)own[1]["count"] == 2 && (string)own[1]["status"] == "Undamaged", "grouped aircraft");
        Check(((JArray)report["alliedUnits"]).Count == 0 && menu.CurrentWindow == view, "view changed");
        SceneManager.scene.name = "menu";
        SessionRegistry.WorldGeneration++;
        Closed(false);
        SceneManager.scene.name = "mission";
        menu.CurrentWindow = null;
        Closed(true);
    }
}
"""
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "debrief.cs"
            path.write_text(harness, encoding="utf-8")
            subprocess.run([CSC, "/nologo", "/langversion:5", path], cwd=directory, check=True)
            subprocess.run([path.with_suffix(".exe")], cwd=directory, check=True)


if __name__ == "__main__":
    unittest.main()
