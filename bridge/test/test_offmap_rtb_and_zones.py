"""Offline acceptance and regression tests for off-map Return Zones, virtual RTB fallback, and C# 5 compatibility."""
import pathlib
import re
import sys
import unittest
from unittest import mock

ROOT = pathlib.Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import api_catalog
import mcp_server
import ticket_api
from ticket_presentation import evidence


def _fake_bridge(world_key="g1:1", hold=False, ticket_id="t1"):
    def _call(method, path, body=None):
        if path == "/comms/state":
            return {"ok": True, "data": {"worldKey": world_key, "hold": hold}}
        if path == "/tickets":
            return {"ok": True, "data": {"tickets": [{"id": ticket_id, "status": "running"}]}}
        raise AssertionError(f"Unexpected bridge call: {method} {path}")
    return _call


def _ticket(resources, tools=None):
    return {
        "id": "t1",
        "worldKey": "g1:1",
        "status": "running",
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


def _strip_csharp_comments_and_strings(source):
    """Strip C# comments and string/char literals while reporting any C# 6+ interpolated strings."""
    out = []
    interpolations = []
    i = 0
    n = len(source)
    line = 1
    while i < n:
        ch = source[i]
        nxt = source[i + 1] if i + 1 < n else ""
        # Line comment
        if ch == "/" and nxt == "/":
            i += 2
            while i < n and source[i] != "\n":
                i += 1
            continue
        # Block comment
        if ch == "/" and nxt == "*":
            i += 2
            while i + 1 < n and not (source[i] == "*" and source[i + 1] == "/"):
                if source[i] == "\n":
                    line += 1
                    out.append("\n")
                i += 1
            i += 2
            continue
        # Interpolated string ($"...", $@"...", @$"...")
        if (ch == "$" and nxt == '"') or (
            source[i:i + 3] in ('$@"', '@$"')
        ):
            interpolations.append(line)
            is_verbatim = "@" in source[i:i + 3]
            i += 3 if is_verbatim else 2
            while i < n:
                if source[i] == "\n":
                    line += 1
                    out.append("\n")
                if is_verbatim:
                    if source[i] == '"':
                        if i + 1 < n and source[i + 1] == '"':
                            i += 2
                            continue
                        i += 1
                        break
                else:
                    if source[i] == "\\":
                        i += 2
                        continue
                    if source[i] == '"':
                        i += 1
                        break
                i += 1
            out.append('""')
            continue
        # Verbatim string @"..."
        if ch == "@" and nxt == '"':
            i += 2
            while i < n:
                if source[i] == "\n":
                    line += 1
                    out.append("\n")
                if source[i] == '"':
                    if i + 1 < n and source[i + 1] == '"':
                        i += 2
                        continue
                    i += 1
                    break
                i += 1
            out.append('""')
            continue
        # Regular string "..."
        if ch == '"':
            i += 1
            while i < n:
                if source[i] == "\n":
                    line += 1
                    out.append("\n")
                if source[i] == "\\":
                    i += 2
                    continue
                if source[i] == '"':
                    i += 1
                    break
                i += 1
            out.append('""')
            continue
        # Char literal '...'
        if ch == "'":
            i += 1
            while i < n:
                if source[i] == "\\":
                    i += 2
                    continue
                if source[i] == "'":
                    i += 1
                    break
                i += 1
            out.append("''")
            continue
        if ch == "\n":
            line += 1
        out.append(ch)
        i += 1
    return "".join(out), interpolations


def _slice_block(text, start_marker, end_marker=None):
    start = text.index(start_marker)
    if end_marker is None:
        return text[start:]
    end = text.index(end_marker, start + len(start_marker))
    return text[start:end]


class CSharp5SyntaxTests(unittest.TestCase):
    """Ensure all bridge/src/*.cs files obey /langversion:5 (C# 5 only)."""

    def test_bridge_sources_contain_no_csharp6_plus_syntax(self):
        cs_files = sorted((ROOT / "src").glob("*.cs"))
        self.assertTrue(cs_files, "No .cs files found under bridge/src")
        expr_member_re = re.compile(
            r"(?m)^[ \t]*(?:public|private|internal|protected|static|override|virtual|abstract|sealed|new)\b"
            r"[^\n;{]*?(?:\)|[A-Za-z_]\w*)\s*=>"
        )
        expr_accessor_re = re.compile(r"\b(?:get|set)\s*=>")
        null_cond_re = re.compile(r"\?\s*\.|\?\s*\[")
        nameof_re = re.compile(r"\bnameof\s*\(")
        out_var_re = re.compile(r"\bout\s+var\b")

        for path in cs_files:
            with self.subTest(file=path.name):
                raw = path.read_text(encoding="utf-8")
                code, interpolations = _strip_csharp_comments_and_strings(raw)
                self.assertEqual(interpolations, [], f"{path.name}: C# 6+ string interpolation at lines {interpolations}")
                self.assertIsNone(null_cond_re.search(code), f"{path.name}: C# 6+ null-conditional operator (?./?[)")
                self.assertIsNone(nameof_re.search(code), f"{path.name}: C# 6+ nameof() operator")
                self.assertIsNone(out_var_re.search(code), f"{path.name}: C# 7+ inline out var")
                self.assertIsNone(expr_member_re.search(code), f"{path.name}: C# 6+ expression-bodied member (=>)")
                self.assertIsNone(expr_accessor_re.search(code), f"{path.name}: C# 7+ expression-bodied accessor (=>)")


class BridgeOffmapRtbAndZonesSourceTests(unittest.TestCase):
    """Static/source contract verification for R1 (recovery points & zones) and R2 (off-map RTB)."""

    @classmethod
    def setUpClass(cls):
        cls.api_src = (ROOT / "src" / "Api.cs").read_text(encoding="utf-8")
        cls.ext_src = (ROOT / "src" / "Extensions.cs").read_text(encoding="utf-8")

    def test_mission_state_exposes_recovery_points_and_fog_of_war(self):
        mission_fn = _slice_block(
            self.ext_src,
            "internal static JObject MissionState()",
            "internal static JObject MissionEvents(",
        )
        self.assertIn('o["recoveryPoints"]', mission_fn)
        self.assertIn("AircraftRecoveryPoint.Read", self.ext_src)
        self.assertIn("IntelRevealEnabled()", self.ext_src)
        self.assertIn("allowedForPlayer", self.ext_src)
        self.assertIn("campaignAirbaseId", self.ext_src)
        self.assertIn("altitudeMeters", self.ext_src)
        self.assertIn("0.0148809375", self.ext_src)

    def test_mission_zones_route_and_extensions_contract(self):
        mission_route = _slice_block(self.api_src, 'if (head == "mission")', 'if (head == "campaign")')
        self.assertIn('mOp == "zones"', mission_route)
        self.assertIn('MethodNotAllowed(method, path, "GET")', mission_route)
        self.assertIn("Extensions.MissionZonesState()", mission_route)
        self.assertIn("/mission/zones", mission_route)

        zones_start = self.ext_src.index("internal static JObject MissionZonesState()")
        next_method = re.search(r"\n[ \t]*internal static ", self.ext_src[zones_start + 40:])
        zones_fn = (
            self.ext_src[zones_start:zones_start + 40 + next_method.start()]
            if next_method else self.ext_src[zones_start:]
        )
        # Authored and live markers use the same response shape, even outside a mission.
        self.assertIn('"inMission"', zones_fn)
        self.assertIn('"revealSwitch"', zones_fn)
        self.assertIn('"recoveryPointCount"', zones_fn)
        self.assertIn('"recoveryPoints"', zones_fn)
        self.assertIn('"mapZoneCount"', zones_fn)
        self.assertIn('"mapZones"', zones_fn)
        self.assertIn('"mapPointCount"', zones_fn)
        self.assertIn('"mapPoints"', zones_fn)

        # IDisposable MissionEditorMapZoneItem safety, HasCenterPosition guard, and InvariantCulture RadiusNm parse
        self.assertIn("MissionEditorMapZoneItem", self.ext_src)
        self.assertTrue(
            "using (MissionEditorMapZoneItem" in self.ext_src or ".Dispose()" in self.ext_src,
            "MissionEditorMapZoneItem must be disposed via using or Dispose()",
        )
        self.assertIn("HasCenterPosition", self.ext_src)
        self.assertIn("float.TryParse(", self.ext_src)
        self.assertIn("RadiusNm", self.ext_src)
        self.assertIn("CultureInfo.InvariantCulture", self.ext_src)

    def test_unit_detail_exposes_home_base_and_virtual_recovery_safely(self):
        unit_fn = _slice_block(
            self.api_src,
            "private static JToken UnitDetail(int id)",
            "private static JObject UnitJson(ObjectBase u)",
        )
        # Read-only invariant: GET /units/{id} must never mutate via SearchForHomeBase().
        self.assertNotIn("SearchForHomeBase", unit_fn)
        self.assertIn('o["homeBaseId"]', unit_fn)
        self.assertIn('o["virtualRecovery"]', unit_fn)
        self.assertIn("BuildVirtualRecoveryDetail", unit_fn)

        # Redacted else branch explicitly nulls both new fields.
        redacted_pos = unit_fn.index('o["orderRedacted"] = true;')
        redacted_tail = unit_fn[redacted_pos:]
        self.assertRegex(redacted_tail, r'o\["homeBaseId"\]\s*=\s*(?:null|JValue\.CreateNull\(\));')
        self.assertRegex(redacted_tail, r'o\["virtualRecovery"\]\s*=\s*(?:null|JValue\.CreateNull\(\));')

        # Non-air units must receive null for virtualRecovery (either in UnitDetail or BuildVirtualRecoveryDetail).
        combined = unit_fn + "\n" + self.ext_src[self.ext_src.index("BuildVirtualRecoveryDetail"):]
        self.assertRegex(combined, r"u\s+is\s+Aircraft\s*\|\|\s*u\s+is\s+Helicopter")
        self.assertIn("JValue.CreateNull()", combined)

    def test_rtb_allowed_fields_and_pre_dispatch_validation(self):
        allowed_fn = _slice_block(
            self.api_src,
            "private static string[] AllowedFieldsFor(string op)",
            "internal static string[] ModuleAllowedFieldsFor(string op)",
        )
        self.assertRegex(
            allowed_fn,
            r'if\s*\(\s*op\s*==\s*"rtb"\s*\)\s*return\s+new\s+string\[\]\s*\{\s*"recovery_point"\s*,\s*"validate_only"\s*\}\s*;',
        )

        val_fn = _slice_block(
            self.api_src,
            "private static void ValidateUnitCommandFields(string op, JObject req)",
            "private static JToken UnitCommand(",
        )
        rtb_val_pos = val_fn.index('op == "rtb"')
        rtb_val_block = val_fn[rtb_val_pos:rtb_val_pos + 350]
        self.assertIn('ReqStr(req, "recovery_point"', rtb_val_block)
        self.assertIn('ReqBool(req, "validate_only"', rtb_val_block)

    def test_rtb_command_physical_and_virtual_recovery_fallback_contract(self):
        rtb_fn = _slice_block(
            self.api_src,
            'else if (op == "rtb")',
            'else if (op == "ceasefire")',
        )
        self.assertIn('ReqBool(req, "validate_only", false)', rtb_fn)
        self.assertIn('ReqStr(req, "recovery_point", null)', rtb_fn)
        self.assertNotIn("SearchForHomeBase", rtb_fn)

        # Physical home base branch preserved & refuses recovery_point override.
        self.assertIn('"physical_home_base_assigned"', rtb_fn)
        self.assertIn('"physical"', rtb_fn)
        self.assertNotIn("u.setOrder(Order.Type.ReturnToBase, homeBase", rtb_fn)
        commander = (ROOT.parent / "arena/adapter/SeaPowerAi.PlayerBridge/CommanderOperations.cs").read_text(encoding="utf-8")
        self.assertIn('return Send(Setting("return-to-base","start"))', commander)

        # Off-map virtual recovery branch: air-only, VirtualRecovery check, validateOnly before mutation,
        # native ReturnToBase(null) invocation, and vr.Returning verification.
        self.assertIn('"no_home_base"', rtb_fn)
        self.assertIn('"recovery_point_not_found"', rtb_fn)
        self.assertIn('"rtb_refused"', rtb_fn)
        self.assertIn("u.VirtualRecovery", rtb_fn)
        self.assertIn("PhysicalHomeAssigned", rtb_fn)
        self.assertIn("DistanceKm", rtb_fn)
        self.assertLess(rtb_fn.rindex("if (validateOnly)"), rtb_fn.index("vr.Cancel()"))
        self.assertIn("vr.PointId = pt.Id;", rtb_fn)
        self.assertIn("u.setOrder(Order.Type.ReturnToBase, (ObjectBase)null, true);", rtb_fn)
        self.assertNotIn("if (!string.Equals(vr.PointId", rtb_fn)
        self.assertRegex(
            rtb_fn[rtb_fn.rindex("if (validateOnly)"):],
            r"vr\.Cancel\(\)\s*;\s*vr\.PointId\s*=\s*pt\.Id\s*;\s*u\.setOrder\(Order\.Type\.ReturnToBase,\s*\(ObjectBase\)null,\s*true\)\s*;",
        )
        self.assertIn("!vr.Returning", rtb_fn)
        self.assertIn('"virtual_recovery"', rtb_fn)
        self.assertIn('o["returning"] = vr.Returning;', rtb_fn)


class McpAndCatalogOffmapTests(unittest.TestCase):
    """Verify MCP tools, schemas, catalog metadata, and ticket integration for R1/R2."""

    def test_sp_mission_zones_registered_and_read_only(self):
        self.assertIn("sp_mission_zones", mcp_server.TOOLS_BY_NAME)
        spec = mcp_server.TOOLS_BY_NAME["sp_mission_zones"]
        self.assertIn("sp_mission_zones", api_catalog.READ_ONLY)
        self.assertTrue(api_catalog.is_read_only("sp_mission_zones", {}))
        self.assertTrue(api_catalog.tactical_wildcard("sp_mission_zones"))
        self.assertTrue(api_catalog.business("sp_mission_zones"))
        self.assertNotIn("sp_mission_zones", api_catalog.LIFECYCLE)

        with mock.patch.object(mcp_server, "call", return_value={"ok": True, "data": {}}) as m_call:
            spec["handler"]({})
            m_call.assert_called_once()
            self.assertIn(
                m_call.call_args,
                (mock.call("GET", "/mission/zones"), mock.call("GET", "/mission/zones", None)),
            )

    def test_api_catalog_topics_find_zones_and_recovery(self):
        for kw in ("zones", "recovery"):
            res = api_catalog.find({"query": kw, "limit": 20})
            names = [row["name"] for row in res["tools"]]
            self.assertIn("sp_mission_zones", names, msg=f"Missing sp_mission_zones for query={kw}")
        self.assertIn("zones", api_catalog.TOPICS["units"].lower())
        self.assertIn("recovery", api_catalog.TOPICS["units"].lower())

    def test_sp_rtb_schema_and_forwarding(self):
        spec = mcp_server.TOOLS_BY_NAME["sp_rtb"]
        schema = spec["inputSchema"]
        self.assertEqual(schema["required"], ["unit_id"])
        self.assertIn("recovery_point", schema["properties"])
        self.assertEqual(schema["properties"]["recovery_point"]["type"], "string")
        self.assertIn("validate_only", schema["properties"])
        self.assertEqual(schema["properties"]["validate_only"]["type"], "boolean")

        cases = [
            ({"unit_id": 131}, {}),
            ({"unit_id": 131, "recovery_point": "ReturnZone"}, {"recovery_point": "ReturnZone"}),
            ({"unit_id": 131, "validate_only": True}, {"validate_only": True}),
            (
                {"unit_id": 131, "recovery_point": "ReturnZone", "validate_only": False},
                {"recovery_point": "ReturnZone", "validate_only": False},
            ),
        ]
        for args, expected_body in cases:
            with self.subTest(args=args):
                with mock.patch.object(mcp_server, "call", return_value={"ok": True, "data": {}}) as m_call:
                    spec["handler"](args)
                    m_call.assert_called_once_with("POST", "/units/131/rtb", expected_body)

        with mock.patch.object(mcp_server, "call") as m_call:
            with self.assertRaises(ValueError):
                spec["handler"]({"unit_id": 131, "validate_only": "false"})
            m_call.assert_not_called()

    def test_sp_rtb_ticket_scope_and_validate_only_evidence(self):
        bridge = _fake_bridge()
        t_unit = _ticket(["unit:131"])
        ticket_api.guard(t_unit, "sp_rtb", {"unit_id": 131, "recovery_point": "ReturnZone"}, bridge)
        ticket_api.guard(t_unit, "sp_mission_zones", {}, bridge)

        ev = evidence(
            t_unit,
            [
                {
                    "call_id": "c1",
                    "name": "sp_rtb",
                    "arguments": {"unit_id": 131, "validate_only": True},
                    "status": "succeeded",
                    "readOnly": False,
                    "at": 1,
                    "receipt": {"ok": True, "data": {"validated": True, "executed": False}},
                }
            ],
        )
        self.assertEqual(ev["confirmedCommands"], [])
        self.assertEqual(ev["unconfirmedWrites"], [])
        self.assertEqual(ev["readCount"], 1)

    def test_sp_mission_and_sp_unit_descriptions_document_recovery_fields(self):
        mission_desc = mcp_server.TOOLS_BY_NAME["sp_mission"]["description"].lower()
        unit_desc = mcp_server.TOOLS_BY_NAME["sp_unit"]["description"].lower()
        self.assertIn("recoverypoints", mission_desc)
        self.assertIn("homebaseid", unit_desc)
        self.assertIn("virtualrecovery", unit_desc)


if __name__ == "__main__":
    unittest.main()
