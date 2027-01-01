"""Offline tests for PR 3: Mission & Campaign Lifecycle isolation, scene safety, and C# invariants."""
import json
import pathlib
import re
import sys
import tempfile
import time
import unittest
import uuid
from unittest import mock

ROOT = pathlib.Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import api_catalog
import mcp_server
import ticket_api
import ticket_predicates
from ticket_store import TicketStore


LIFECYCLE_WRITES = (
    "sp_mission_load",
    "sp_campaign_select",
    "sp_campaign_ack",
    "sp_campaign_deploy",
    "sp_campaign_repair",
    "sp_campaign_rearm",
    "sp_campaign_airborne",
    "sp_campaign_save",
    "sp_campaign_load",
    "sp_campaign_play",
)

LIFECYCLE_READS = (
    "sp_mission",
    "sp_mission_debrief",
    "sp_mission_events",
    "sp_popups",
    "sp_campaign_deployment",
)


def _fake_bridge(world_key="g1:1", hold=False, ticket_id="t1"):
    def _call(method, path, body=None):
        if path == "/comms/state":
            return {"ok": True, "data": {"worldKey": world_key, "hold": hold}}
        if path == "/tickets":
            return {"ok": True, "data": {"tickets": [{"id": ticket_id, "status": "running"}]}}
        raise AssertionError(f"Unexpected bridge call: {method} {path}")
    return _call


def _ticket(resources, tools=None, ticket_id="t1"):
    return {
        "id": ticket_id,
        "worldKey": "g1:1",
        "status": "running",
        "hidden": False,
        "reportToken": "tok-secret",
        "deadlineAt": int(time.time() * 1000) + 60_000,
        "task": "test",
        "completion": "recorded",
        "detail": "",
        "command": {
            "kind": "mcp_task",
            "tools": tools or ["*"],
            "resources": resources,
            "max_calls": 10,
        },
        "predicate": {"kind": "execution_recorded"},
    }


class LifecycleIsolationTests(unittest.TestCase):
    """P0 #1 / #2: cross-world mission/campaign lifecycle writes stay outside tactical worker tickets."""

    def test_catalog_flags_lifecycle_and_readonly_tools(self):
        for name in LIFECYCLE_WRITES:
            self.assertIn(name, api_catalog.LIFECYCLE)
            self.assertFalse(api_catalog.tactical_wildcard(name), name)
            self.assertFalse(api_catalog.is_read_only(name, {}), name)
        for name in LIFECYCLE_READS:
            self.assertNotIn(name, api_catalog.LIFECYCLE)
            self.assertTrue(api_catalog.tactical_wildcard(name), name)
            self.assertTrue(api_catalog.is_read_only(name, {}), name)
        # In-mission popup/save helpers remain available to tactical workflows.
        self.assertTrue(api_catalog.tactical_wildcard("sp_popup_ack"))
        self.assertTrue(api_catalog.tactical_wildcard("sp_mission_save"))
        self.assertFalse(api_catalog.is_read_only("sp_popup_ack", {}))
        self.assertFalse(api_catalog.is_read_only("sp_mission_save", {"name": "x"}))

    def test_task_contract_rejects_explicit_lifecycle_tools(self):
        for name in LIFECYCLE_WRITES:
            with self.assertRaisesRegex(ValueError, "lifecycle", msg=name):
                ticket_predicates.task_contract(
                    {"kind": "mcp_task", "tools": [name], "resources": ["world"], "max_calls": 5},
                    {"kind": "execution_recorded"},
                )

    def test_worker_wildcard_ticket_cannot_invoke_lifecycle_tools(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            store = TicketStore(root / "journal.jsonl")
            created = store.apply(
                {
                    "op": "create",
                    "requestId": str(uuid.uuid4()),
                    "worldKey": "g1:1",
                    "title": "wild",
                    "task": "test wildcard isolation",
                    "completion": "recorded",
                    "command": {"kind": "mcp_task", "tools": ["*"], "resources": ["world"]},
                },
                "g1:1",
            )
            tid = created["id"]
            store.change(store.get(tid), status="running")
            live = store.get(tid)
            for name in LIFECYCLE_WRITES:
                with self.assertRaisesRegex(ValueError, "API outside ticket tool scope", msg=name):
                    ticket_api.invoke(
                        {
                            "ticket_id": tid,
                            "report_token": live["reportToken"],
                            "call_id": "c-" + name,
                            "name": name,
                            "arguments": {},
                        },
                        root=root,
                        bridge=_fake_bridge(ticket_id=tid),
                    )

    def test_sp_raw_cannot_bypass_lifecycle_boundary(self):
        t_world = _ticket(["world"])
        bridge = _fake_bridge()
        for path in ("/mission/load", "/campaign/play", "/campaign/ack", "/campaign/load", "/campaign/deploy",
                     "/campaign/repair", "/campaign/rearm", "//campaign/repair", "//campaign/rearm"):
            with self.assertRaisesRegex(ValueError, "lifecycle boundary", msg=path):
                ticket_api.guard(t_world, "sp_raw", {"method": "POST", "path": path, "body": {}}, bridge)
        # Read-only GET on /mission and /campaign/deployment remains allowed.
        ticket_api.guard(t_world, "sp_raw", {"method": "GET", "path": "/mission"}, bridge)
        ticket_api.guard(t_world, "sp_raw", {"method": "GET", "path": "/campaign/deployment"}, bridge)

    def test_catalog_describe_reports_worker_allowed_and_lifecycle(self):
        desc = api_catalog.describe({"names": ["sp_mission_load", "sp_campaign_play", "sp_mission"]})
        by_name = {item["name"]: item for item in desc["tools"]}
        self.assertFalse(by_name["sp_mission_load"]["workerAllowed"])
        self.assertTrue(by_name["sp_mission_load"]["lifecycle"])
        self.assertFalse(by_name["sp_campaign_play"]["workerAllowed"])
        self.assertTrue(by_name["sp_campaign_play"]["lifecycle"])
        self.assertTrue(by_name["sp_mission"]["workerAllowed"])
        self.assertFalse(by_name["sp_mission"]["lifecycle"])


class McpLifecycleDispatchTests(unittest.TestCase):
    """Verify PR 3 MCP tool schemas, timeouts, and HTTP dispatch."""

    def test_campaign_load_has_no_dead_force_parameter(self):
        spec = mcp_server.TOOLS_BY_NAME["sp_campaign_load"]
        props = spec["inputSchema"]["properties"]
        self.assertIn("path", props)
        self.assertIn("validate_only", props)
        self.assertNotIn("force", props)
        with mock.patch.object(mcp_server, "call", return_value={"ok": True}) as m_call:
            spec["handler"]({"path": "uk03.sav", "force": True, "validate_only": True})
            m_call.assert_called_once_with("POST", "/campaign/load", {"path": "uk03.sav", "validate_only": True})

    def test_timeout_for_lifecycle_routes(self):
        for path in ("/mission/load", "/mission/save", "/campaign/load", "/campaign/save", "/campaign/play", "/campaign/ack"):
            self.assertGreaterEqual(mcp_server.timeout_for(path), 30.0, path)

    def test_campaign_service_accepts_one_ship_and_forwards_validate_only(self):
        for action in ("repair", "rearm"):
            name = "sp_campaign_" + action
            entry = api_catalog.find({"query": "campaign " + action, "limit": 1})["tools"][0]
            self.assertEqual(entry["name"], name)
            self.assertFalse(entry["workerAllowed"])
            schema = mcp_server.TOOLS_BY_NAME[name]["inputSchema"]
            self.assertEqual(schema["required"], ["ship"])
            self.assertEqual(set(schema["properties"]), {"ship", "validate_only"})
            self.assertFalse(schema["additionalProperties"])
            for args in ({"ship": "General Belgrano C-4", "validate_only": True},
                         {"ship": "tf_join_m10_taskforce1vessel1"},
                         {"ship": "Santísima Trinidad D-2", "validate_only": False}):
                with self.subTest(action=action, args=args):
                    reply = {"ok": True, "data": {"executed": not args.get("validate_only")}}
                    with mock.patch.object(mcp_server, "call", return_value=reply) as bridge:
                        result = mcp_server.handle_tools_call({"name": name, "arguments": dict(args)})
                        bridge.assert_called_once_with("POST", "/campaign/" + action, args)
                        self.assertEqual(json.loads(result["content"][0]["text"]), reply)

    def test_campaign_service_rejects_bad_selectors_and_flags_before_dispatch(self):
        with mock.patch.object(mcp_server, "call") as bridge:
            for name in ("sp_campaign_repair", "sp_campaign_rearm"):
                for args in ({}, {"ship": "  "}, {"ship": 22}, {"ship": ["A", "B"]},
                             {"ship": "A", "validate_only": "true"}, {"ship": "A", "validateOnly": True}):
                    with self.subTest(name=name, args=args):
                        result = mcp_server.handle_tools_call({"name": name, "arguments": args})
                        self.assertTrue(result["isError"])
            bridge.assert_not_called()

    def test_mission_radio_flag_survives_mcp_response(self):
        for forced in (True, False):
            reply = {"ok": True, "data": {"timeCompression": 1, "radioForcesNormalTime": forced}}
            with mock.patch.object(mcp_server, "call", return_value=reply) as bridge:
                result = mcp_server.TOOLS_BY_NAME["sp_mission"]["handler"]({})
                bridge.assert_called_once_with("GET", "/mission")
                self.assertIs(result["data"]["radioForcesNormalTime"], forced)

    def test_debrief_is_discoverable_and_rejects_actions(self):
        name = "sp_mission_debrief"
        entry = api_catalog.find({"query": "debrief", "limit": 1})["tools"][0]
        self.assertEqual(entry["name"], name)
        self.assertTrue(entry["readOnly"])
        spec = mcp_server.TOOLS_BY_NAME[name]
        self.assertEqual(spec["inputSchema"]["properties"], {})
        self.assertFalse(spec["inputSchema"]["additionalProperties"])
        with mock.patch.object(mcp_server, "call") as bridge:
            result = mcp_server.handle_tools_call({"name": name, "arguments": {"exit_to_menu": True}})
            self.assertTrue(result["isError"])
            bridge.assert_not_called()

    def test_debrief_reads_current_report_each_time_and_preserves_errors(self):
        replies = [
            {"ok": True, "data": {"debriefOpen": True, "inMission": True, "worldGeneration": 3,
                                  "missionResult": "DecisiveVictory", "missionScore": 967}},
            {"ok": True, "data": {"debriefOpen": False, "inMission": False, "worldGeneration": 4}},
            {"ok": False, "http_status": 404, "error": {"code": "not_found", "message": "Unsupported endpoint"}},
        ]
        with mock.patch.object(mcp_server, "call", side_effect=replies) as bridge:
            for reply in replies:
                result = mcp_server.handle_tools_call({"name": "sp_mission_debrief"})
                self.assertEqual(result["isError"], not reply["ok"])
                self.assertEqual(json.loads(result["content"][0]["text"]), reply)
            self.assertEqual(bridge.call_args_list, [mock.call("GET", "/mission/debrief")] * len(replies))

    def test_mission_and_campaign_tool_dispatch(self):
        cases = [
            ("sp_mission", {}, "GET", "/mission", None),
            ("sp_mission_events", {"limit": 20}, "GET", "/mission/events?limit=20", None),
            ("sp_popups", {}, "GET", "/mission/popups", None),
            ("sp_popup_ack", {"action": "primary", "validate_only": True},
             "POST", "/mission/popups/ack", {"action": "primary", "validate_only": True}),
            ("sp_mission_save", {"name": "snap1", "validate_only": True},
             "POST", "/mission/save", {"name": "snap1", "validate_only": True}),
            ("sp_mission_load", {"reload": True, "validate_only": True},
             "POST", "/mission/load", {"reload": True, "validate_only": True}),
            ("sp_campaign_deployment", {}, "GET", "/campaign/deployment", None),
            ("sp_campaign_deploy", {"mode": "auto", "validate_only": True},
             "POST", "/campaign/deploy", {"mode": "auto", "validate_only": True}),
            ("sp_campaign_airborne", {"mode": "clear", "validate_only": True},
             "POST", "/campaign/airborne", {"mode": "clear", "validate_only": True}),
            ("sp_campaign_select", {"index": 3, "validate_only": True},
             "POST", "/campaign/select", {"index": 3, "validate_only": True}),
            ("sp_campaign_ack", {"action": "reinforcements"},
             "POST", "/campaign/ack", {"action": "reinforcements"}),
            ("sp_campaign_ack", {"action": "advance_timeline", "eventName": "Mission12", "validate_only": True},
             "POST", "/campaign/ack", {"action": "advance_timeline", "eventName": "Mission12", "validate_only": True}),
            ("sp_campaign_play", {"validate_only": True},
             "POST", "/campaign/play", {"validate_only": True}),
            ("sp_campaign_save", {"name": "c1", "mark_as_last": False, "validate_only": True},
             "POST", "/campaign/save", {"name": "c1", "mark_as_last": False, "validate_only": True}),
        ]
        for tool_name, args, exp_method, exp_path, exp_body in cases:
            with mock.patch.object(mcp_server, "call", return_value={"ok": True}) as m_call:
                mcp_server.TOOLS_BY_NAME[tool_name]["handler"](args)
                if exp_body is None:
                    m_call.assert_called_once_with(exp_method, exp_path)
                else:
                    m_call.assert_called_once_with(exp_method, exp_path, exp_body)


class CSharpLifecycleInvariantsTests(unittest.TestCase):
    """Static checks ensuring PR 3 P0/P1/P2 fixes stay intact in src/*.cs."""

    def test_session_clock_and_debrief_are_separate_from_legacy_fields(self):
        src = (ROOT / "src" / "Extensions.cs").read_text(encoding="utf-8")
        mission = src[src.index("internal static JObject MissionState()"):src.index("internal static JObject MissionEvents(")]
        self.assertIn('o["elapsedSeconds"] = inMission ? GameTime.missionElapsedTime : 0.0;', mission)
        self.assertIn('o["missionSeconds"] = inMission ? GameTime.missionSessionTime : 0.0;', mission)
        self.assertIn('o["radioForcesNormalTime"] = inMission && GameTime.RadioSequenceForcesNormalTime;', mission)
        self.assertIn('o["worldGeneration"] = SessionRegistry.WorldGeneration;', mission)
        self.assertIn('o["missionEnded"] = mm.MissionEnded;', mission)
        self.assertIn('o["debriefOpen"] = inMission && GetActiveDebriefViewModel() != null;', mission)
        popups = src[src.index("internal static JObject PopupsState()"):]
        self.assertIn('o["debriefOpen"] = GetActiveDebriefViewModel() != null;', popups)

    def test_api_routes_mission_and_campaign_after_require_stable(self):
        src = (ROOT / "src" / "Api.cs").read_text(encoding="utf-8")
        req_pos = src.index('if (!isGet) SessionRegistry.RequireStable(method + " " + path);')
        mission_pos = src.index('if (head == "mission")')
        campaign_pos = src.index('if (head == "campaign")')
        self.assertGreater(mission_pos, req_pos)
        self.assertGreater(campaign_pos, req_pos)

    def test_extensions_mission_lifecycle_invariants(self):
        src = (ROOT / "src" / "Extensions.cs").read_text(encoding="utf-8")
        # Reentrancy guard + sceneLoaded/sceneUnloaded hooks + LoadScreen/SaveLoad checks
        self.assertIn("RequireNoSceneTransitionInProgress(", src)
        self.assertIn("SceneManager.sceneLoaded += OnSceneLoadedClearTransition;", src)
        self.assertIn("SceneManager.sceneUnloaded += OnSceneUnloadedClearTransition;", src)
        self.assertIn("IsSceneTransitionFlagActive()", src)
        self.assertIn('o["sceneTransitionInProgress"] = IsSceneTransitionFlagActive() || IsLoadScreenActive() || IsSaveLoadInProgress();', src)
        self.assertIn("ClearSceneTransition();", src)
        self.assertIn("IsSaveLoadInProgress()", src)
        # Native mid-mission load uses UnloadMissionAndReload, and exit uses ButtonExit_Click
        self.assertIn("Singleton<MissionManager>.Instance.UnloadMissionAndReload();", src)
        self.assertIn('InvokeRequired(debriefVm, "ButtonExit_Click", new object[0]);', src)
        self.assertIn("if (mm.MissionEnded && existingDebrief == null)", src)
        # MissionSave appends .sav and refuses empty savedPath
        self.assertIn('if (!name.EndsWith(".sav", StringComparison.OrdinalIgnoreCase))', src)
        self.assertIn("if (string.IsNullOrEmpty(savedPath))", src)
        # MissionEvents emits monotonic seq
        self.assertIn('row["seq"] = count - 1 - i;', src)
        # Every validated=true dry-run sets executed=false
        for match in re.finditer(r'\[["\']validated["\']\]\s*=\s*true;', src):
            window = src[match.start():match.start() + 120]
            self.assertIn('["executed"] = false;', window)

    def test_campaign_lifecycle_invariants(self):
        src = (ROOT / "src" / "Campaign.cs").read_text(encoding="utf-8")
        # GET /campaign/deployment guards against disk creation
        self.assertIn("bool hasStateIni = HasExistingCampaignStateIni();", src)
        self.assertIn("_campaignStateIniCache", src)
        self.assertIn("_campaignTempFilePath", src)
        self.assertIn("BuildStartingAirborneJson(vm, selectedEv, hasStateIni);", src)
        # POST /campaign/deploy snapshots beforePlan, clears zones via unassign (not ResetMissionDeployment),
        # accepts __reserve sentinel, and rolls back via SaveMissionShipPlan
        self.assertIn("Dictionary<string, string> beforePlan =", src)
        self.assertIn('string.Equals(zRaw, "__reserve", StringComparison.OrdinalIgnoreCase)', src)
        self.assertIn("List<string> effectiveUnassign = new List<string>();", src)
        deploy_fn = src[src.index("internal static JObject Deploy("):src.index("internal static JObject Airborne(")]
        self.assertNotIn('if (clearFirst)\n                    InvokeMethod(vm, "ResetMissionDeployment"', deploy_fn)
        self.assertIn('InvokeMethod(vm, "SaveMissionShipPlan", new object[] { selectedEv, after, beforePlan });', src)
        self.assertIn('o["rolledBack"] = rolledBack;', src)
        self.assertIn('o["partialWrite"] = !rolledBack;', src)
        # PlayCommand.CanExecute and scene transition guard run BEFORE validateOnly
        play_fn = src[src.index("internal static JObject PlaySelectedMission"):src.index("internal static JObject LoadCampaign")]
        self.assertLess(play_fn.index("RequireNoSceneTransitionInProgress"), play_fn.index("if (validateOnly)"))
        self.assertLess(play_fn.index("PlayCommand.CanExecute(null)"), play_fn.index("if (validateOnly)"))
        # LoadCampaign has no dead "force" field and checks transition guard before validateOnly
        load_fn = src[src.index("internal static JObject LoadCampaign"):src.index("internal static JObject SaveCampaign")]
        self.assertIn('new string[] { "path", "validate_only" }', load_fn)
        self.assertNotIn('"force"', load_fn)
        self.assertLess(load_fn.index("RequireNoSceneTransitionInProgress"), load_fn.index("if (validateOnly)"))
        # SaveCampaign & SelectMission turn silent false into refusal
        self.assertIn("if (!saved)", src)
        self.assertIn("if (!isSelected)", src)
        # Every validated=true dry-run sets executed=false
        for match in re.finditer(r'\["validated"\]\s*=\s*true;', src):
            window = src[match.start():match.start() + 120]
            self.assertIn('["executed"] = false;', window)

    def test_detach_clear_radar_and_launch_resolution_invariants(self):
        api_src = (ROOT / "src" / "Api.cs").read_text(encoding="utf-8")
        ext_src = (ROOT / "src" / "Extensions.cs").read_text(encoding="utf-8")
        wpn_src = (ROOT / "src" / "Weapons.cs").read_text(encoding="utf-8")
        gate_src = (ROOT / "src" / "UnitTypeGate.cs").read_text(encoding="utf-8")

        # AllowedFieldsFor covers clear/detach on move/course, detach on speed, and detach op
        self.assertIn('if (op == "speed") return new string[] { "knots", "detach" };', api_src)
        self.assertIn('if (op == "course") return new string[] { "degrees", "nm", "height_state", "clear", "detach" };', api_src)
        self.assertIn('if (op == "move") return new string[] { "lat", "lon", "height_state", "clear", "detach" };', api_src)
        self.assertIn('if (op == "detach") return new string[0];', api_src)

        # Own-unit radarsOn readback AND explicit nulling in redacted branch
        self.assertIn('o["radarsOn"] = SeaPowerAi.Skynet.Weapons.RadarsOn(u);', api_src)
        redacted_pos = api_src.index('o["emcon"] = null;')
        self.assertIn('o["radarsOn"] = null;', api_src[redacted_pos:redacted_pos + 80])

        # Radar on clears EMCON locally and syncs flags
        radar_pos = api_src.index('else if (op == "radar")')
        radar_block = api_src[radar_pos:radar_pos + 600]
        self.assertIn("u.setEMCON(false, false);", radar_block)
        self.assertIn("SeaPowerAi.Skynet.Weapons.SyncRadarFlags(u, on);", radar_block)

        # Launch resolves displayName/fileName and counts blocking PendingLaunchTasks
        self.assertIn("ResolveDeckAircraftFileName(", api_src)
        self.assertIn('o["pendingLaunchTasks"] = pendingCount;', api_src)
        self.assertIn('o["aircraftResolved"] = resolvedAircraft;', api_src)

        # Extensions, Weapons, and UnitTypeGate helpers
        self.assertIn("internal static bool DetachUnitIfInFormation(", ext_src)
        commander = (ROOT.parent / "arena/adapter/SeaPowerAi.PlayerBridge/CommanderOperations.cs").read_text(encoding="utf-8")
        self.assertIn('Setting("detach-formation","start")', commander)
        self.assertIn('command["formation_roster"]=Roster(session,actor)', commander)
        self.assertNotIn("DetachCommand(", ext_src)
        self.assertIn("internal static JToken RadarsOn(", wpn_src)
        self.assertIn("internal static void SyncRadarFlags(", wpn_src)
        self.assertIn('"detach"', gate_src)

    def test_mcp_detach_and_clear_detach_forwarding(self):
        self.assertIn("sp_detach", mcp_server.TOOLS_BY_NAME)
        self.assertTrue(api_catalog.tactical_wildcard("sp_detach"))
        self.assertFalse(api_catalog.is_read_only("sp_detach", {}))
        bridge = _fake_bridge()
        ticket_api.guard(_ticket(["unit:101"]), "sp_detach", {"unit_id": 101}, bridge)

        with mock.patch.object(mcp_server, "call", return_value={"ok": True}) as m_call:
            mcp_server.TOOLS_BY_NAME["sp_detach"]["handler"]({"unit_id": 101})
            mcp_server.TOOLS_BY_NAME["sp_set_speed"]["handler"]({"unit_id": 101, "knots": 420, "detach": True})
            mcp_server.TOOLS_BY_NAME["sp_set_course"]["handler"]({"unit_id": 101, "degrees": 270, "clear": True, "detach": True})
            mcp_server.TOOLS_BY_NAME["sp_move_to"]["handler"]({"unit_id": 101, "lat": -51.8, "lon": -58.2, "clear": True, "detach": True})

        self.assertEqual(
            m_call.call_args_list,
            [
                mock.call("POST", "/units/101/detach", {}),
                mock.call("POST", "/units/101/speed", {"knots": 420.0, "detach": True}),
                mock.call("POST", "/units/101/course", {"degrees": 270.0, "clear": True, "detach": True}),
                mock.call("POST", "/units/101/move", {"lat": -51.8, "lon": -58.2, "clear": True, "detach": True}),
            ],
        )

    def test_namefield_sourced_property_and_full_detach_invariants(self):
        api_src = (ROOT / "src" / "Api.cs").read_text(encoding="utf-8")
        ext_src = (ROOT / "src" / "Extensions.cs").read_text(encoding="utf-8")

        # Api.NameField unwraps SeaPower.SourcedProperty and returns null instead of leaking type names
        nf_pos = api_src.index("internal static string NameField(object v)")
        nf_block = api_src[nf_pos:nf_pos + 2200]
        self.assertIn('tn.StartsWith("SeaPower.SourcedProperty")', nf_block)
        self.assertIn('Member(cur, "<Value>k__BackingField")', nf_block)
        self.assertIn("if (inner == null) return null;", nf_block)
        self.assertIn('s.StartsWith("SeaPower.SourcedProperty")) return null;', nf_block)
        self.assertNotIn("if (raw == null) raw = v;", nf_block)

        # Extensions.DetachUnitIfInFormation detaches even when FollowingFormation is already false
        dt_pos = ext_src.index("internal static bool DetachUnitIfInFormation(ObjectBase u)")
        dt_block = ext_src[dt_pos:dt_pos + 1300]
        self.assertNotIn("if (form == null || !wasFollowing) return false;", dt_block)
        self.assertIn("if (form == null) return false;", dt_block)
        self.assertIn("form.DetachUnit(u);", dt_block)
        commander = (ROOT.parent / "arena/adapter/SeaPowerAi.PlayerBridge/CommanderOperations.cs").read_text(encoding="utf-8")
        self.assertIn('result["inFormationAfter"]=unit.Formation!=null;', commander)
        self.assertIn('result["followingFormationAfter"]=unit.FollowingFormation;', commander)

    def test_campaign_background_scene_support_invariants(self):
        camp_src = (ROOT / "src" / "Campaign.cs").read_text(encoding="utf-8")
        self.assertIn("private static bool IsCampaignSceneActive(string scene)", camp_src)
        self.assertIn('string.Equals(scene, "background", StringComparison.OrdinalIgnoreCase)', camp_src)
        self.assertIn("bool inCampaign = vm != null && IsCampaignSceneActive(scene);", camp_src)
        self.assertIn("if (vm == null || !IsCampaignSceneActive(scene))", camp_src)


if __name__ == "__main__":
    unittest.main()
