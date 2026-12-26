"""Exercise native campaign selection and confirmation handlers against an offline view model."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest


CSC = Path(os.environ.get("WINDIR", "C:/Windows")) / "Microsoft.NET/Framework64/v4.0.30319/csc.exe"
SOURCE = (Path(__file__).resolve().parents[1] / "src/Campaign.cs").read_text(encoding="utf-8")


def section(start, end):
    offset = SOURCE.index(start)
    return SOURCE[offset:SOURCE.index(end, offset)]


class CampaignSelectionTests(unittest.TestCase):
    @unittest.skipUnless(CSC.is_file(), "requires the bridge's .NET Framework compiler")
    def test_campaign_selection_and_confirmation_gates(self):
        harness = """
using System;
using System.Reflection;
using System.Reflection.Emit;
using System.Windows.Input;
using System.Collections.Generic;
using JObject = System.Collections.Generic.Dictionary<string,object>;
using JToken = System.Object;

class JValue { public JValue(int x) {} }
class ApiException : Exception {
    public ApiException(int code, string tag, string message, bool retry) : base(tag) {}
}
static class CommsBridge { public static bool Hold; }
static class Extensions {
    public static bool Loading;
    public static void RequireNoSceneTransitionInProgress(string op) {
        if (Loading) throw new ApiException(409, "loading", op, true);
    }
    public static void BeginSceneTransition(string op) { Loading = true; }
    public static void ClearSceneTransition() { Loading = false; }
}
class Command : ICommand {
    public Action<object> _execute;
    public bool Enabled = true;
    public int Calls;
    public event EventHandler CanExecuteChanged { add {} remove {} }
    public bool CanExecute(object arg) { return Enabled; }
    public void Execute(object arg) { Calls++; _execute(arg); }
}
class Singleton<T> where T : new() {
    public static T Instance = new T();
    public static bool InstanceExists(bool create) { return true; }
}
namespace SeapowerUI {
    class WindowHostManager { public WindowHost CurrentHost = new WindowHost(); }
    class WindowHost { public List<object> Windows = new List<object>(); }
}
namespace SeapowerUI.ViewModels {
    class MessageBoxViewModel {
        public ICommand AcknowledgeCommand { get; set; }
        public ICommand CancelCommand { get; set; }
        public bool AcknowledgeEnabled { get { return true; } }
        public bool CancelEnabled { get { return true; } }
    }
}
class LinearCampaignHistoricalReinforcementViewModel { public ICommand ContinueCommand; }
class LinearCampaignEvent {
    public string EventName;
    public bool IsUnlocked, IsComplete, IsMission, Accept;
    public ICommand PlayCommand;
}
class LinearCampaignMapViewModel {
    public List<LinearCampaignEvent> Missions = new List<LinearCampaignEvent>();
    public LinearCampaignEvent SelectedMission;
    public LinearCampaignHistoricalReinforcementViewModel _historicalReinforcementNotice;
    public int Views;
    public bool CanPlaySelectedMission { get { return SelectedMission.IsMission; } }
    public string SelectedMissionPlayBlockReason { get { return null; } }
    void MarkEventAsViewed(LinearCampaignEvent item) {
        if (item.IsMission || !item.IsUnlocked || item.IsComplete) throw new Exception("bad view");
        Views++;
        item.IsComplete = item.Accept;
    }
    void SetSelectedMission(LinearCampaignEvent item, bool activate) {
        if (SelectedMission == item) return;
        SelectedMission = item;
        if (activate && !item.IsMission && !item.IsComplete) MarkEventAsViewed(item);
    }
}
static class Campaign {
    static LinearCampaignMapViewModel model = new LinearCampaignMapViewModel();
    static LinearCampaignMapViewModel RequireCampaignVm() { return model; }
    static bool IsCampaignMission(LinearCampaignEvent item) { return item.IsMission; }
    static int GetMissionIndex(LinearCampaignEvent item) { return 6; }
    static string GetEventTitle(LinearCampaignEvent item) { return item.EventName; }
    static string Tok(string s) { return s; }
    static string NullIfEmpty(string s) { return s; }
    static object NullTok() { return null; }
    static void RequireMain(string route) {}
    static void RejectUnknown(JObject o, string route, string[] keys) {}
    static string OptStr(JObject o, string k, string fallback) { return o.ContainsKey(k) ? (string)o[k] : fallback; }
    static int? OptNullableInt(JObject o, string k) { return null; }
    static bool OptBool(JObject o, string k, bool fallback) { return o.ContainsKey(k) && (bool)o[k]; }
    """ + section("private static readonly BindingFlags AnyInst", "private static readonly BindingFlags AnyStatic") + """
    """ + section("private static JObject Refusal(", "private static object InvokeStatic(") + """
    """ + section("private static object ReadField(", "private static int ReadIntProp(") + """
    """ + section("private static LinearCampaignEvent ResolveCampaignEvent(", "private static void AppendDeploymentPostState(") + """
    """ + section("internal static JObject SelectMission(", "        // ===") + """
    """ + section("private static LinearCampaignHistoricalReinforcementViewModel ReinforcementNotice(", "// 6. POST /campaign/load") + """
    static void Check(bool b, string name) { if (!b) throw new Exception(name); }
    // Create a native-shaped closure with the compiler-generated names seen in
    // this game build. The real warning matcher runs without any substitutions.
    static Command Callback(object box, string methodName) {
        var asm = AppDomain.CurrentDomain.DefineDynamicAssembly(new AssemblyName("Fixture"), AssemblyBuilderAccess.Run);
        var type = asm.DefineDynamicModule("Events").DefineType("Closure", TypeAttributes.Public);
        foreach (var name in new [] { "messageBox", "mission", "<>4__this" })
            type.DefineField(name, typeof(object), FieldAttributes.Public);
        var method = type.DefineMethod(methodName, MethodAttributes.Public, typeof(void), new [] { typeof(object) });
        method.GetILGenerator().Emit(OpCodes.Ret);
        var t = type.CreateType();
        var instance = Activator.CreateInstance(t);
        t.GetField("messageBox").SetValue(instance, box);
        t.GetField("mission").SetValue(instance, model.SelectedMission);
        t.GetField("<>4__this").SetValue(instance, model);
        var fn = Delegate.CreateDelegate(typeof(Action<object>), instance, t.GetMethod(methodName));
        return new Command { _execute = (Action<object>)fn };
    }
    static void TestNotices(LinearCampaignEvent mission) {
        var request = new JObject { { "action", "reinforcements" } };
        Check((bool)Acknowledge(request)["refused"], "absent");
        var next = new Command { _execute = x => model._historicalReinforcementNotice = null };
        model._historicalReinforcementNotice = new LinearCampaignHistoricalReinforcementViewModel { ContinueCommand = next };
        Check((bool)PlaySelectedMission(new JObject())["refused"] && !Extensions.Loading, "blocked before play");
        CommsBridge.Hold = true;
        try { Acknowledge(request); throw new Exception("HOLD ignored"); }
        catch (ApiException ex) { Check(ex.Message == "held", "HOLD"); }
        request["validate_only"] = true;
        Check((bool)Acknowledge(request)["reinforcementsPending"] && next.Calls == 0, "notice dry run");
        CommsBridge.Hold = false;
        request.Remove("validate_only");
        next.Enabled = false;
        Check((bool)Acknowledge(request)["refused"] && next.Calls == 0, "disabled");
        next.Enabled = true;
        Check(!(bool)Acknowledge(request)["reinforcementsPending"] && next.Calls == 1, "continue");
        Check((bool)Acknowledge(request)["refused"] && next.Calls == 1, "already closed");
        var windows = Singleton<SeapowerUI.WindowHostManager>.Instance.CurrentHost.Windows;
        foreach (bool timeline in new [] { true, false }) {
            var box = new SeapowerUI.ViewModels.MessageBoxViewModel();
            var cmd = Callback(box, timeline ? "<ShowTimelineAdvanceWarning>b__0" : "<ShowUnassignedAircraftNoAirbaseWarning>b__1");
            if (timeline) box.AcknowledgeCommand = cmd; else box.CancelCommand = cmd;
            mission.PlayCommand = new Command { _execute = x => windows.Add(box) };
            var result = PlaySelectedMission(new JObject());
            var warning = (JObject)result["launchWarning"];
            string action = timeline ? "advance_timeline" : "launch_anyway";
            Check((string)warning["action"] == action && !(bool)result["submitted"] && !Extensions.Loading, "launch paused");
            request["action"] = action;
            request["eventName"] = "Mission4";
            Check((bool)Acknowledge(request)["refused"] && cmd.Calls == 0, "stale event");
            request["eventName"] = mission.EventName;
            windows.Add(new SeapowerUI.ViewModels.MessageBoxViewModel());
            Check((bool)Acknowledge(request)["refused"] && cmd.Calls == 0, "unrelated dialog");
            windows.RemoveAt(1);
            request["validate_only"] = true;
            Check((bool)Acknowledge(request)["validated"] && cmd.Calls == 0, "warning dry run");
            request.Remove("validate_only");
            Check((bool)Acknowledge(request)["executed"] && cmd.Calls == 1, "correct button");
            windows.Clear();
        }
    }
    static void Main() {
        var item = new LinearCampaignEvent { EventName = "Mission4" };
        var mission = new LinearCampaignEvent { EventName = "Mission6", IsMission = true, IsUnlocked = true };
        model.Missions.Add(item);
        model.Missions.Add(mission);
        var req = new JObject { { "mission", "Mission4" } };
        Check((bool)SelectMission(req)["refused"] && model.SelectedMission == null, "locked");
        item.IsUnlocked = true;
        var first = SelectMission(req);
        Check((bool)first["selected"] && !(bool)first["isComplete"] && model.Views == 1, "declined");
        item.Accept = true;
        CommsBridge.Hold = true;
        try { SelectMission(req); throw new Exception("HOLD ignored"); }
        catch (ApiException ex) { Check(ex.Message == "held", "HOLD"); }
        req["validate_only"] = true;
        Check((bool)SelectMission(req)["validated"] && model.Views == 1, "dry run");
        CommsBridge.Hold = false;
        req["validate_only"] = false;
        item.IsUnlocked = false;
        Check((bool)SelectMission(req)["refused"] && model.Views == 1, "selected but locked");
        item.IsUnlocked = true;
        Check((bool)SelectMission(req)["isComplete"] && model.Views == 2, "same-node retry");
        Check((bool)SelectMission(req)["isComplete"] && model.Views == 2, "idempotent");
        req["mission"] = "Mission6";
        Check((bool)SelectMission(req)["canPlay"], "ordinary mission");
        Check(!(bool)SelectMission(req)["isComplete"] && model.Views == 2, "no automatic win");
        TestNotices(mission);
    }
}
"""
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "selection.cs"
            path.write_text(harness, encoding="utf-8")
            subprocess.run([CSC, "/nologo", "/langversion:5", path], cwd=directory, check=True)
            subprocess.run([path.with_suffix(".exe")], cwd=directory, check=True)

    @unittest.skipUnless(CSC.is_file(), "requires the bridge's .NET Framework compiler")
    def test_launch_warning_detected_on_live_noesis_window_host_when_current_host_is_stale(self):
        harness = """
using System;
using System.Reflection;
using System.Reflection.Emit;
using System.Windows.Input;
using System.Collections.Generic;
using JObject = System.Collections.Generic.Dictionary<string,object>;
using JToken = System.Object;

class JValue { public JValue(int x) {} }
class ApiException : Exception {
    public ApiException(int code, string tag, string message, bool retry) : base(tag) {}
}
static class CommsBridge { public static bool Hold; }
static class Extensions {
    public static bool Loading;
    public static void RequireNoSceneTransitionInProgress(string op) {
        if (Loading) throw new ApiException(409, "loading", op, true);
    }
    public static void BeginSceneTransition(string op) { Loading = true; }
    public static void ClearSceneTransition() { Loading = false; }
}
class Command : ICommand {
    public Action<object> _execute;
    public bool Enabled = true;
    public int Calls;
    public event EventHandler CanExecuteChanged { add {} remove {} }
    public bool CanExecute(object arg) { return Enabled; }
    public void Execute(object arg) { Calls++; _execute(arg); }
}
class Singleton<T> where T : new() {
    public static T Instance = new T();
    public static bool InstanceExists(bool create) { return true; }
}
namespace Noesis {
    class BaseComponent {
        public bool IsDisposed { get; set; }
    }
    class DependencyObject : BaseComponent {
        public int NonUiTouchCount;
    }
    class Visual : DependencyObject {
        DependencyObject _visualParent;
        public bool FailOnParentAccess;
        protected DependencyObject VisualParent {
            get {
                if (FailOnParentAccess) throw new Exception("disposed VisualParent accessed");
                return _visualParent;
            }
        }
        public void SetVisualParent(DependencyObject parent) { _visualParent = parent; }
    }
    class UIElement : Visual {
        public List<object> Bindings = new List<object>();
    }
    class FrameworkElement : UIElement {
        public FrameworkElement Parent { get; set; }
    }
}
namespace SeapowerUI {
    class WindowHostManager { public WindowHost CurrentHost = new WindowHost(); }
    class WindowHost {
        public List<object> Windows = new List<object>();
        public void Open(object sender, EventArgs args) {}
    }
    class CustomCommandBinding {
        public Delegate Executed;
        public Delegate CanExecute;
    }
    static class RoutedCommandHandler {
        public static int Calls;
        public static System.Collections.IEnumerable GetCustomCommandBindings(Noesis.UIElement element) {
            if (element == null) throw new Exception("null UIElement passed to GetCustomCommandBindings");
            if (element.IsDisposed) throw new Exception("disposed UIElement passed to GetCustomCommandBindings");
            Calls++;
            return element.Bindings;
        }
    }
    class LinearCampaignView : Noesis.FrameworkElement {
        public static LinearCampaignView Instance;
    }
}
namespace SeapowerUI.ViewModels {
    class MenuSystemViewModel : Singleton<MenuSystemViewModel> {
        public Noesis.FrameworkElement RootControl { get; set; }
    }
    class MessageBoxViewModel {
        public string Header { get; set; }
        public string Message { get; set; }
        public ICommand AcknowledgeCommand { get; set; }
        public ICommand CancelCommand { get; set; }
        public bool AcknowledgeEnabled { get { return true; } }
        public bool CancelEnabled { get { return true; } }
    }
}
class LinearCampaignHistoricalReinforcementViewModel { public ICommand ContinueCommand; }
class LinearCampaignEvent {
    public string EventName;
    public bool IsUnlocked, IsComplete, IsMission;
    public ICommand PlayCommand;
}
class LinearCampaignMapViewModel {
    public List<LinearCampaignEvent> Missions = new List<LinearCampaignEvent>();
    public LinearCampaignEvent SelectedMission;
    public LinearCampaignHistoricalReinforcementViewModel _historicalReinforcementNotice;
    public bool CanPlaySelectedMission { get { return SelectedMission != null && SelectedMission.IsMission; } }
    public string SelectedMissionPlayBlockReason { get { return null; } }
}
static class Campaign {
    static LinearCampaignMapViewModel model = new LinearCampaignMapViewModel();
    static LinearCampaignMapViewModel RequireCampaignVm() { return model; }
    static bool IsCampaignMission(LinearCampaignEvent item) { return item != null && item.IsMission; }
    static int GetMissionIndex(LinearCampaignEvent item) { return 13; }
    static string GetEventTitle(LinearCampaignEvent item) { return item.EventName; }
    static string Tok(string s) { return s; }
    static string NullIfEmpty(string s) { return s; }
    static object NullTok() { return null; }
    static void RequireMain(string route) {}
    static void RejectUnknown(JObject o, string route, string[] keys) {}
    static string OptStr(JObject o, string k, string fallback) { return o.ContainsKey(k) ? (string)o[k] : fallback; }
    static int? OptNullableInt(JObject o, string k) { return null; }
    static bool OptBool(JObject o, string k, bool fallback) { return o.ContainsKey(k) && (bool)o[k]; }
    """ + section("private static readonly BindingFlags AnyInst", "private static readonly BindingFlags AnyStatic") + """
    """ + section("private static JObject Refusal(", "private static object InvokeStatic(") + """
    """ + section("private static object ReadField(", "private static int ReadIntProp(") + """
    """ + section("private static LinearCampaignHistoricalReinforcementViewModel ReinforcementNotice(", "// 6. POST /campaign/load") + """
    static void Check(bool b, string name) { if (!b) throw new Exception(name); }
    static Command Callback(object box, string methodName) {
        var asm = AppDomain.CurrentDomain.DefineDynamicAssembly(new AssemblyName("FixtureLive"), AssemblyBuilderAccess.Run);
        var type = asm.DefineDynamicModule("Events").DefineType("Closure", TypeAttributes.Public);
        foreach (var name in new [] { "messageBox", "mission", "<>4__this" })
            type.DefineField(name, typeof(object), FieldAttributes.Public);
        var method = type.DefineMethod(methodName, MethodAttributes.Public, typeof(void), new [] { typeof(object) });
        method.GetILGenerator().Emit(OpCodes.Ret);
        var t = type.CreateType();
        var instance = Activator.CreateInstance(t);
        t.GetField("messageBox").SetValue(instance, box);
        t.GetField("mission").SetValue(instance, model.SelectedMission);
        t.GetField("<>4__this").SetValue(instance, model);
        var fn = Delegate.CreateDelegate(typeof(Action<object>), instance, t.GetMethod(methodName));
        return new Command { _execute = (Action<object>)fn };
    }
    static void Main() {
        var mission = new LinearCampaignEvent { EventName = "Mission13", IsMission = true, IsUnlocked = true };
        model.Missions.Add(mission);
        model.SelectedMission = mission;

        // CurrentHost stays stale/empty (simulating return from a previous mission).
        Check(Singleton<SeapowerUI.WindowHostManager>.Instance.CurrentHost.Windows.Count == 0, "stale host empty");

        // Live campaign WindowHost is bound on an ancestor UIElement across a VisualParent boundary
        // where logical Parent is null.
        var liveHost = new SeapowerUI.WindowHost();
        var hostElement = new Noesis.UIElement();
        hostElement.Bindings.Add(new SeapowerUI.CustomCommandBinding {
            Executed = new EventHandler(liveHost.Open)
        });
        var campaignView = new SeapowerUI.LinearCampaignView();
        campaignView.SetVisualParent(hostElement);
        SeapowerUI.LinearCampaignView.Instance = campaignView;

        var box = new SeapowerUI.ViewModels.MessageBoxViewModel { Header = "Unassigned Aircraft" };
        var cmd = Callback(box, "<ShowUnassignedAircraftNoAirbaseWarning>b__1");
        box.CancelCommand = cmd;
        mission.PlayCommand = new Command { _execute = x => liveHost.Windows.Add(box) };

        var result = PlaySelectedMission(new JObject());
        var warning = result["launchWarning"] as JObject;
        Check(warning != null, "warning detected on live ancestor WindowHost");
        Check((string)warning["action"] == "launch_anyway", "warning action is launch_anyway");
        Check(!(bool)result["submitted"] && !Extensions.Loading, "launch blocked without leaving transition stuck");

        // An unrelated top dialog on that same live host must cause Acknowledge to refuse.
        var req = new JObject { { "action", "launch_anyway" }, { "eventName", "Mission13" } };
        liveHost.Windows.Add(new SeapowerUI.ViewModels.MessageBoxViewModel());
        Check((bool)Acknowledge(req)["refused"] && cmd.Calls == 0, "unrelated top dialog refused");

        // Removing the unrelated dialog lets Acknowledge execute the real Launch Anyway button.
        liveHost.Windows.RemoveAt(1);
        var ack = Acknowledge(req);
        Check((bool)ack["executed"] && cmd.Calls == 1, "launch_anyway executed on live host");

        // Non-UIElement ancestor (DependencyObject / Visual) must never be passed to GetCustomCommandBindings.
        var plainVisual = new Noesis.Visual();
        plainVisual.SetVisualParent(hostElement);
        var depOnly = new Noesis.DependencyObject();
        campaignView.SetVisualParent(depOnly);
        SeapowerUI.RoutedCommandHandler.Calls = 0;
        var nonUiHosts = CollectCampaignWindowHosts();
        Check(nonUiHosts.Count == 0 && SeapowerUI.RoutedCommandHandler.Calls == 1, "non-UIElement stops cleanly without binding lookup");

        // Disposed LinearCampaignView.Instance must stop immediately before touching bindings or VisualParent.
        campaignView.IsDisposed = true;
        campaignView.FailOnParentAccess = true;
        SeapowerUI.RoutedCommandHandler.Calls = 0;
        Check(CollectCampaignWindowHosts().Count == 0 && SeapowerUI.RoutedCommandHandler.Calls == 0, "disposed view skipped");

        // Disposed ancestor must halt traversal cleanly without touching its bindings or VisualParent.
        campaignView.IsDisposed = false;
        campaignView.FailOnParentAccess = false;
        hostElement.IsDisposed = true;
        hostElement.FailOnParentAccess = true;
        campaignView.SetVisualParent(hostElement);
        SeapowerUI.RoutedCommandHandler.Calls = 0;
        Check(CollectCampaignWindowHosts().Count == 0 && SeapowerUI.RoutedCommandHandler.Calls == 1, "disposed ancestor skipped");

        // VisualParent cycle must terminate cleanly without hanging.
        hostElement.IsDisposed = false;
        hostElement.FailOnParentAccess = false;
        hostElement.SetVisualParent(campaignView);
        campaignView.SetVisualParent(hostElement);
        var cycleHosts = CollectCampaignWindowHosts();
        Check(cycleHosts.Count == 1 && object.ReferenceEquals(cycleHosts[0], liveHost), "cycle terminates and finds live host");
    }
}
"""
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "live_host.cs"
            path.write_text(harness, encoding="utf-8")
            subprocess.run([CSC, "/nologo", "/langversion:5", path], cwd=directory, check=True)
            subprocess.run([path.with_suffix(".exe")], cwd=directory, check=True)


if __name__ == "__main__":
    unittest.main()
