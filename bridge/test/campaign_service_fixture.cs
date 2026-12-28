// Stand-ins for the campaign view and native confirmation callbacks. No game files needed.
using System;
using System.Reflection;
using System.Reflection.Emit;
using System.Collections.Generic;
using System.Windows.Input;
using Newtonsoft.Json.Linq;
using SeaPower;
using SeapowerUI;
using SeapowerUI.ViewModels;
using Row = SeapowerUI.ViewModels.LinearCampaignTaskForceStatusUnitRow;
using Owner = SeapowerUI.ViewModels.LinearCampaignTaskForceStatusViewModel;

namespace Newtonsoft.Json.Linq {
    enum JTokenType { Null, String, Boolean, Integer }
    class JToken {
        public JTokenType Type;
        object value;
        public static implicit operator JToken(bool v) { return new JToken { Type=JTokenType.Boolean, value=v }; }
        public static implicit operator JToken(string v) { return new JToken { Type=JTokenType.String, value=v }; }
        public static implicit operator JToken(int v) { return new JToken { Type=JTokenType.Integer, value=v }; }
        public static explicit operator bool(JToken v) { return (bool)v.value; }
        public static explicit operator string(JToken v) { return (string)v.value; }
    }
    class JProperty { public string Name; }
    class JObject : Dictionary<string, JToken> {
        public new JToken this[string k] {
            get { JToken t; TryGetValue(k, out t); return t; }
            set { base[k] = value; }
        }
        public IEnumerable<JProperty> Properties() { foreach (string k in Keys) yield return new JProperty { Name=k }; }
    }
}

namespace SeaPower {
    class IniHandler {
        public Dictionary<string,Dictionary<string,string>> Data = new Dictionary<string,Dictionary<string,string>>();
    }
    class Singleton<T> where T : new() {
        public static T Instance = new T();
        public static bool InstanceExists(bool create) { return true; }
    }
}
namespace SeapowerUI {
    class LinearCampaignView { public static object Instance = new object(); }
    class WindowHost { public List<object> Windows = new List<object>(); }
    class WindowHostManager { public WindowHost CurrentHost = new WindowHost(); }
}
namespace SeapowerUI.ViewModels {
    class LinearCampaignTaskForceStatusViewModel { public int RepairMissionIndex { get { return 17; } } }
    class LinearCampaignTaskForceBuilderRosterItem {
        public string InstanceId = "ship-1", VariantDisplayName = "General Belgrano C-4", DisplayName = "Brooklyn";
        public bool IsAirUnit;
    }
    class LinearCampaignTaskForceStatusUnitRow {
        public Owner _owner = new Owner();
        public LinearCampaignTaskForceBuilderRosterItem Item = new LinearCampaignTaskForceBuilderRosterItem();
        public bool CanSendForRepair = true, CanSendForRearm = true, IsUnderRepair;
        public string DamageSummary = "Moderate", RepairCountdown = "10 days", RepairMenuTooltip = "Available May 21";
        public int RepairCostPoints;
        public ICommand SendForRepairCommand, SendForRearmCommand;
    }
    class LinearCampaignStandardTaskForceEntry { public List<Row> ManagerUnits = new List<Row>(); }
    class LinearCampaignEvent { public bool IsUnlocked = true, IsComplete; public string EventName = "Mission17"; }
    class LinearCampaignMapViewModel {
        public LinearCampaignEvent SelectedMission = new LinearCampaignEvent();
        public Owner TaskForceStatusWindow = new Owner();
        public List<LinearCampaignStandardTaskForceEntry> StandardTaskForces = new List<LinearCampaignStandardTaskForceEntry>();
        public List<Row> TaskForceManagerUnits = new List<Row>();
        public int Selections;
        public Row SelectStandardManagerUnitForAction(Row preview) { Selections++; return TaskForceManagerUnits[0]; }
    }
    class MessageBoxViewModel {
        public ICommand AcknowledgeCommand { get; set; }
        public bool AcknowledgeEnabled { get { return true; } }
        public string Message { get { return "Service details"; } }
    }
    static class LinearCampaignPorts {
        static DateTime CampaignTime() { return new DateTime(1982,5,11); }
        static object CreateRearmConfirmation(object item, int mission) { return new MessageBoxViewModel(); }
    }
    static class LinearCampaignTaskForceRepairs {
        public static bool Busy;
        static bool IsUnavailableOnDate(IniHandler state, string id, DateTime time) { return Busy; }
    }
}
namespace SeaPowerAgentBridge {
    class ApiException : Exception {
        public ApiException(int code, string tag, string message, bool retry) : base(tag) {}
    }
    static class Extensions { public static void RequireNoSceneTransitionInProgress(string route) {} }
    static class CommsBridge { public static bool Hold; }
    class Command : ICommand {
        public Action<object> _execute;
        public Action Run;
        public bool CanExecute(object arg) { return true; }
        public void Execute(object arg) { Run(); }
        public event EventHandler CanExecuteChanged { add {} remove {} }
    }
    internal static partial class Campaign {
        // CAMPAIGN_HELPERS
        static Assembly GameAsm = typeof(Campaign).Assembly;
        static LinearCampaignMapViewModel map = new LinearCampaignMapViewModel();
        static IniHandler ini = new IniHandler();
        static WindowHost host = new WindowHost();
        static Type ModeRulesType() { return typeof(Campaign); }
        static bool HasExistingCampaignStateIni() { return true; }
        static IniHandler OpenCampaignStateIni() { return ini; }
        static string Tok(string value) { return value; }
        static string NullIfEmpty(string value) { return value; }
        static void RequireMain(string route) {}
        static LinearCampaignMapViewModel RequireCampaignVm() { return map; }
        static object ReinforcementNotice(object vm) { return null; }
        static bool IsCampaignMission(object mission) { return mission != null; }
        static int GetMissionIndex(object mission) { return 17; }
        static List<WindowHost> CollectCampaignWindowHosts() { return new List<WindowHost> { host }; }
        static void AddUniqueHost(List<WindowHost> hosts, WindowHost h) { hosts.Add(h); }
        static bool IsDisposedNoesisObject(object view) { return view == null; }

        static Row preview = new Row(), active = new Row();
        static int sent;
        static string outcome = "normal";
        static void Check(bool ok, string name) { if (!ok) throw new Exception(name); }
        static void Order(string key, string service, string id) {
            ini.Data.Add("TaskForceMode_RepairOrder_" + key, new Dictionary<string,string> {
                {"InstanceId",id}, {"Service",service}, {"Started","1982-05-11"}, {"Ready","1982-05-21"}, {"PortId","Base"}
            });
        }

        // Use the callback names and captured objects read from the game assembly.
        static void Open(bool repair) {
            var box = new MessageBoxViewModel();
            var asm = AppDomain.CurrentDomain.DefineDynamicAssembly(new AssemblyName("Test"), AssemblyBuilderAccess.Run);
            var builder = asm.DefineDynamicModule("UI").DefineType("Handler", TypeAttributes.Public);
            var name = repair ? "messageBox" : "box";
            foreach (var field in new [] { name, "row", "<>4__this" })
                builder.DefineField(field, typeof(object), FieldAttributes.Public);
            string method = repair ? "<OpenRepairConfirmation>b__0" : "<OpenRearmConfirmation>b__0";
            builder.DefineMethod(method, MethodAttributes.Public, typeof(void), new [] { typeof(object) }).GetILGenerator().Emit(OpCodes.Ret);
            var type = builder.CreateType();
            var target = Activator.CreateInstance(type);
            type.GetField(name).SetValue(target, box);
            type.GetField("row").SetValue(target, outcome == "wrong-row" ? preview : active);
            type.GetField("<>4__this").SetValue(target, map.TaskForceStatusWindow);
            box.AcknowledgeCommand = new Command {
                _execute = (Action<object>)Delegate.CreateDelegate(typeof(Action<object>), target, type.GetMethod(method)),
                Run = delegate {
                    sent++;
                    host.Windows.Clear();
                    if (outcome == "unverified") {
                        Order("unrelated", "Repair", "ship-2");
                        Order("different", "Rearm", "ship-1");
                    } else if (outcome == "legacy") {
                        preview.DamageSummary = active.DamageSummary = "No Damage";
                    } else {
                        Order(sent.ToString(), repair ? "Repair" : "Rearm", "ship-1");
                        map.StandardTaskForces[0].ManagerUnits.Clear();
                        map.StandardTaskForces[1].ManagerUnits.Add(new Row { IsUnderRepair=true });
                    }
                }
            };
            host.Windows.Add(box);
        }

        static void Main() {
            var force = new LinearCampaignStandardTaskForceEntry();
            map.StandardTaskForces.Add(force);
            map.StandardTaskForces.Add(new LinearCampaignStandardTaskForceEntry());
            force.ManagerUnits.Add(preview);
            map.TaskForceManagerUnits.Add(active);
            active._owner = map.TaskForceStatusWindow;
            preview.SendForRepairCommand = preview.SendForRearmCommand = new Command { Run=delegate { throw new Exception("preview executed"); } };
            active.SendForRepairCommand = new Command { Run=delegate { Open(true); } };
            active.SendForRearmCommand = new Command { Run=delegate { Open(false); } };
            var req = new JObject();
            req["ship"] = "Belgrano";
            Check((bool)ServiceShip(req,"repair")["refused"], "substring");
            req["ship"] = preview.Item.VariantDisplayName;
            force.ManagerUnits.Add(new Row());
            Check((bool)ServiceShip(req,"repair")["refused"], "ambiguous");
            force.ManagerUnits.RemoveAt(1);
            preview.Item.IsAirUnit = true;
            Check((bool)ServiceShip(req,"repair")["refused"], "aircraft");
            preview.Item.IsAirUnit = false;
            preview.CanSendForRearm = false;
            Check((bool)ServiceShip(req,"rearm")["refused"], "ineligible");
            preview.CanSendForRearm = true;
            LinearCampaignTaskForceRepairs.Busy = true;
            Check((bool)ServiceShip(req,"repair")["refused"], "away now but available by selected mission");
            LinearCampaignTaskForceRepairs.Busy = false;
            req["validate_only"] = new JToken();
            try { ServiceShip(req,"repair"); throw new Exception("null accepted"); }
            catch (ApiException ex) { Check(ex.Message=="bad_type","null"); }
            CommsBridge.Hold = true;
            req["validate_only"] = true;
            foreach (string action in new [] { "repair", "rearm" }) {
                var quote = ServiceShip(req,action);
                Check((bool)quote["validated"] && !(bool)quote["executed"] && quote["quote"] != null,"quote");
            }
            req.Remove("validate_only");
            try { ServiceShip(req,"repair"); throw new Exception("hold ignored"); }
            catch (ApiException ex) { Check(ex.Message=="held","hold"); }
            CommsBridge.Hold = false;
            host.Windows.Add(new MessageBoxViewModel());
            Check((bool)ServiceShip(req,"repair")["refused"] && host.Windows.Count==1,"preexisting dialog");
            host.Windows.Clear();
            Check(map.Selections==0 && sent==0 && ini.Data.Count==0,"no side effects");
            outcome = "wrong-row";
            Check((bool)ServiceShip(req,"repair")["refused"] && sent==0,"unrelated callback");
            host.Windows.Clear();
            Order("old","Repair","ship-1");
            outcome = "unverified";
            var unverified = ServiceShip(req,"repair");
            Check(!(bool)unverified["verified"] && !(bool)unverified["ok"] && sent==1,"stale or mismatched order");
            outcome = "legacy";
            Check((bool)ServiceShip(req,"repair")["verified"],"immediate repair");
            preview.DamageSummary = active.DamageSummary = "Moderate";
            outcome = "normal";
            foreach (string action in new [] { "repair", "rearm" }) {
                var receipt = ServiceShip(req,action);
                Check((bool)receipt["verified"] && (bool)receipt["executed"] && (bool)receipt["isUnderRepair"],"verified move to reserve");
                Check((string)receipt["ready"]=="1982-05-21" && (string)receipt["portId"]=="Base","schedule");
                Check((bool)ServiceShip(req,action)["refused"],"duplicate");
                map.StandardTaskForces[1].ManagerUnits.Clear();
                force.ManagerUnits.Add(preview);
                req["ship"] = "ship-1";
            }
            Check(sent==4,"one confirmation per dispatch");
        }
    }
}
