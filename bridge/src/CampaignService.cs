// Single-ship campaign service. Let the game apply port, duration, cost, reserve
// and deployment rules. Read back its order rather than editing campaign data.
using System;
using System.Collections.Generic;
using System.Reflection;
using System.Windows.Input;
using Newtonsoft.Json.Linq;
using SeaPower;
using SeapowerUI.ViewModels;

namespace SeaPowerAgentBridge
{
    internal static partial class Campaign
    {
        private static string HullName(LinearCampaignTaskForceBuilderRosterItem item)
        {
            return string.IsNullOrEmpty(item.VariantDisplayName) ? item.DisplayName : item.VariantDisplayName;
        }

        // Unlike deployment, service can spend points and take a ship out of the
        // fleet for days. Never match on substring, type, class or list position.
        private static LinearCampaignTaskForceStatusUnitRow ServiceRow(
            LinearCampaignMapViewModel vm, string query, bool idOnly)
        {
            LinearCampaignTaskForceStatusUnitRow match = null;
            if (vm.StandardTaskForces == null) return null;
            foreach (LinearCampaignStandardTaskForceEntry force in vm.StandardTaskForces)
            {
                if (force == null || force.ManagerUnits == null) continue;
                foreach (LinearCampaignTaskForceStatusUnitRow row in force.ManagerUnits)
                {
                    if (row == null || row.Item == null || row.Item.IsAirUnit ||
                        string.IsNullOrWhiteSpace(row.Item.InstanceId)) continue;
                    if (!string.Equals(row.Item.InstanceId, query, StringComparison.OrdinalIgnoreCase) &&
                        (idOnly || !string.Equals(HullName(row.Item), query, StringComparison.OrdinalIgnoreCase))) continue;
                    if (match != null) return null;
                    match = row;
                }
            }
            return match;
        }

        private static IniHandler ServiceState()
        {
            if (!HasExistingCampaignStateIni()) return null;
            Type mode = ModeRulesType();
            MethodInfo open = mode == null ? null : mode.GetMethod("OpenCampaignStateIni", AnyStatic);
            return open == null ? null : InvokeStatic(open, new object[0]) as IniHandler;
        }

        // IsUnderRepair is shared by both services and depends on the selected
        // mission date. Verify the new order even if the ship is back by that date.
        private static Dictionary<string, string> NewServiceOrder(IniHandler state, HashSet<string> before,
            string id, string service)
        {
            if (state == null || state.Data == null) return null;
            Dictionary<string, string> match = null;
            foreach (var entry in state.Data)
            {
                string value;
                var fields = entry.Value;
                if (!entry.Key.StartsWith("TaskForceMode_RepairOrder_", StringComparison.Ordinal) ||
                    before.Contains(entry.Key) || fields == null ||
                    !fields.TryGetValue("InstanceId", out value) || value != id ||
                    !fields.TryGetValue("Service", out value) || value != service ||
                    !fields.TryGetValue("Started", out value) || string.IsNullOrEmpty(value) ||
                    !fields.TryGetValue("Ready", out value) || string.IsNullOrEmpty(value)) continue;
                if (match != null) return null;
                match = fields;
            }
            return match;
        }

        private static object TopServiceDialog(List<SeapowerUI.WindowHost> hosts)
        {
            object dialog = null;
            foreach (SeapowerUI.WindowHost host in hosts)
            {
                if (host.Windows == null || host.Windows.Count == 0) continue;
                object top = host.Windows[host.Windows.Count - 1];
                if (top == null || top.GetType().FullName != "SeapowerUI.ViewModels.MessageBoxViewModel") continue;
                if (dialog != null && !object.ReferenceEquals(dialog, top))
                    throw new ApiException(409, "campaign_dialog", "multiple campaign confirmations are open", false);
                dialog = top;
            }
            return dialog;
        }

        // Match the callback, owner, exact row and box. Never acknowledge an
        // unrelated prompt or guess from the label in the current language.
        private static ICommand ServiceConfirmation(object box, LinearCampaignTaskForceStatusUnitRow row,
            LinearCampaignTaskForceStatusViewModel owner, bool repair)
        {
            ICommand ok = ReadProp(box, "AcknowledgeCommand") as ICommand;
            Delegate handler = ReadField(ok, "_execute") as Delegate;
            if (handler == null || handler.GetInvocationList().Length != 1 ||
                handler.Method.Name != (repair ? "<OpenRepairConfirmation>b__0" : "<OpenRearmConfirmation>b__0") ||
                !object.ReferenceEquals(ReadField(handler.Target, repair ? "messageBox" : "box"), box) ||
                !object.ReferenceEquals(ReadField(handler.Target, "<>4__this"), owner) ||
                !object.ReferenceEquals(ReadField(handler.Target, "row"), row) ||
                !ReadBoolProp(box, "AcknowledgeEnabled", false) || !ok.CanExecute(null)) return null;
            return ok;
        }

        private static bool CanService(LinearCampaignTaskForceStatusUnitRow row, bool repair)
        {
            if (row == null || row.Item == null || row.Item.IsAirUnit || row.IsUnderRepair) return false;
            ICommand command = repair ? row.SendForRepairCommand : row.SendForRearmCommand;
            return command != null && command.CanExecute(null) &&
                (repair ? row.CanSendForRepair : row.CanSendForRearm);
        }

        // The roster's availability is for the selected mission, which can be
        // weeks ahead of campaign time. The repair handler checks both dates.
        private static bool RepairAvailableNow(IniHandler state, string id)
        {
            Type ports = GameAsm.GetType("SeapowerUI.ViewModels.LinearCampaignPorts");
            Type repairs = GameAsm.GetType("SeapowerUI.ViewModels.LinearCampaignTaskForceRepairs");
            MethodInfo clock = ports == null ? null : ports.GetMethod("CampaignTime", AnyStatic);
            MethodInfo busy = repairs == null ? null : repairs.GetMethod("IsUnavailableOnDate", AnyStatic);
            if (clock == null || busy == null) return false;
            object now = InvokeStatic(clock, new object[0]);
            return !(bool)InvokeStatic(busy, new object[] { state, id, now });
        }

        private static string ServiceQuote(LinearCampaignTaskForceStatusUnitRow row, bool repair, int index)
        {
            if (repair) return row.RepairMenuTooltip;
            Type ports = GameAsm.GetType("SeapowerUI.ViewModels.LinearCampaignPorts");
            MethodInfo quote = ports == null ? null : ports.GetMethod("CreateRearmConfirmation", AnyStatic);
            if (quote == null) return null;
            return ReadStringProp(InvokeStatic(quote, new object[] { row.Item, index }), "Message");
        }

        internal static JObject ServiceShip(JObject req, string operation)
        {
            string route = "campaign/" + operation;
            RequireMain(route);
            RejectUnknown(req, route, new string[] { "ship", "validate_only" });
            if (operation != "repair" && operation != "rearm")
                throw new ApiException(400, "bad_value", "expected repair or rearm", false);
            string query = OptStr(req, "ship", "").Trim();
            if (query.Length == 0)
                throw new ApiException(400, "bad_value", "ship requires an instanceId or exact hull name", false);
            if (req["validate_only"] != null && req["validate_only"].Type == JTokenType.Null)
                throw new ApiException(400, "bad_type", "validate_only must be a boolean", false);
            bool validate = OptBool(req, "validate_only", false);
            if (CommsBridge.Hold && !validate)
                throw new ApiException(409, "held", "operator HOLD is on", true);
            Extensions.RequireNoSceneTransitionInProgress(route);
            LinearCampaignMapViewModel vm = RequireCampaignVm();
            LinearCampaignEvent mission = vm.SelectedMission;
            if (!IsCampaignMission(mission) || !mission.IsUnlocked || mission.IsComplete)
                return Refusal("select an unlocked, unfinished campaign mission before ordering ship service");
            if (ReinforcementNotice(vm) != null)
                return Refusal("acknowledge the pending reinforcement notice before ordering ship service");
            IniHandler state = ServiceState();
            if (state == null || state.Data == null)
                return Refusal("campaign state is unavailable");
            LinearCampaignTaskForceStatusUnitRow preview = ServiceRow(vm, query, false);
            if (preview == null)
                return Refusal("ship not found or ambiguous; use a unique instanceId from /campaign/deployment");
            string id = preview.Item.InstanceId;
            bool repair = operation == "repair";
            string service = repair ? "Repair" : "Rearm";
            if (preview.IsUnderRepair)
                return Refusal("ship is already in service: " + preview.RepairCountdown);
            if (repair && !RepairAvailableNow(state, id))
                return Refusal("cannot confirm the ship is available at the current campaign date");
            if (!CanService(preview, repair))
                return Refusal(repair ? "repair unavailable: " + preview.RepairMenuTooltip :
                    "rearm unavailable; check ammunition shortfall, port access and campaign date");

            int index = GetMissionIndex(mission);
            if (index < 0 || vm.TaskForceStatusWindow == null ||
                ReadIntProp(ReadField(preview, "_owner"), "RepairMissionIndex", -1) != index)
                return Refusal("ship roster is not current for the selected mission");
            List<SeapowerUI.WindowHost> hosts = CollectCampaignWindowHosts();
            if (Singleton<SeapowerUI.WindowHostManager>.InstanceExists(false))
                AddUniqueHost(hosts, Singleton<SeapowerUI.WindowHostManager>.Instance.CurrentHost);
            if (hosts.Count == 0 || IsDisposedNoesisObject(SeapowerUI.LinearCampaignView.Instance))
                return Refusal("campaign view is not ready for ship service");
            if (TopServiceDialog(hosts) != null)
                return Refusal("resolve the open campaign dialog first");

            JObject result = new JObject();
            result["instanceId"] = id;
            result["name"] = Tok(HullName(preview.Item));
            result["eventName"] = Tok(mission.EventName);
            result["service"] = service;
            string damage = preview.DamageSummary;
            result["damage"] = Tok(damage);
            int cost = repair ? preview.RepairCostPoints : 0;
            result["costPoints"] = cost;
            if (validate)
            {
                result["quote"] = Tok(ServiceQuote(preview, repair, index));
                result["validated"] = true;
                result["executed"] = false;
                return result;
            }

            // StandardTaskForces contains preview rows owned by temporary view
            // models. Only an active row delivers the map's RepairOrderCompleted.
            LinearCampaignTaskForceStatusUnitRow active = vm.SelectStandardManagerUnitForAction(preview);
            if (active == null && vm.TaskForceManagerUnits != null)
                foreach (LinearCampaignTaskForceStatusUnitRow candidate in vm.TaskForceManagerUnits)
                    if (candidate != null && candidate.Item != null && candidate.Item.InstanceId == id)
                    {
                        active = candidate;
                        break;
                    }
            if (active == null || active.Item == null || active.Item.InstanceId != id ||
                !object.ReferenceEquals(vm.SelectedMission, mission) ||
                !object.ReferenceEquals(ReadField(active, "_owner"), vm.TaskForceStatusWindow) ||
                ReadIntProp(vm.TaskForceStatusWindow, "RepairMissionIndex", -1) != index ||
                !CanService(active, repair) || active.DamageSummary != damage ||
                (repair && active.RepairCostPoints != cost) ||
                TopServiceDialog(hosts) != null)
                return Refusal("active ship or service eligibility changed; recheck /campaign/deployment");

            state = ServiceState();
            if (state == null || state.Data == null || (repair && !RepairAvailableNow(state, id)))
                return Refusal("campaign state changed; recheck /campaign/deployment");
            HashSet<string> before = new HashSet<string>(state.Data.Keys, StringComparer.OrdinalIgnoreCase);
            (repair ? active.SendForRepairCommand : active.SendForRearmCommand).Execute(null);
            object box = TopServiceDialog(hosts);
            ICommand confirm = ServiceConfirmation(box, active, vm.TaskForceStatusWindow, repair);
            if (confirm == null)
                return Refusal("could not identify the ship service confirmation; check the campaign screen");
            result["quote"] = Tok(ReadStringProp(box, "Message"));
            confirm.Execute(null);
            result["executed"] = true;

            state = ServiceState();
            var order = NewServiceOrder(state, before, id, service);
            LinearCampaignTaskForceStatusUnitRow after = ServiceRow(vm, id, true);
            if (order != null)
            {
                string port;
                order.TryGetValue("PortId", out port);
                result["portId"] = Tok(NullIfEmpty(port));
                result["started"] = order["Started"];
                result["ready"] = order["Ready"];
            }
            if (after != null)
            {
                result["isUnderRepair"] = after.IsUnderRepair;
                result["damageAfter"] = Tok(after.DamageSummary);
            }
            // Legacy points-only campaigns repair immediately without an order.
            bool immediate = repair && after != null && !string.IsNullOrEmpty(damage) && damage != "No Damage" &&
                after.DamageSummary == "No Damage" && !after.IsUnderRepair;
            result["verified"] = order != null || immediate;
            if (order == null && !immediate)
            {
                result["ok"] = false;
                result["error"] = "service submitted but not verified; inspect the campaign before retrying";
            }
            return result;
        }
    }
}
