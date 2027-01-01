"""MCP compatibility and authority checks without Unity or provider access."""

from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import api_catalog
import mcp_server
import ticket_api


class CommanderMcpTests(unittest.TestCase):
    def test_reads_use_commander_without_fallback(self):
        for name, args, path in [
            ("sp_commander_snapshot", {}, "/commander"),
            ("sp_commander_snapshot", {"unit_id": 13}, "/commander?unit=13"),
            ("sp_commander_feedback", {}, "/commander/feedback"),
        ]:
            self.assertTrue(api_catalog.is_read_only(name, args))
            with patch.object(mcp_server, "call", return_value={"ok": True, "data": {"engine": "commander"}}) as route:
                self.assertTrue(mcp_server.TOOLS_BY_NAME[name]["handler"](args)["ok"])
                route.assert_called_once_with("GET", path)

    def test_order_is_exact_and_refusal_is_terminal(self):
        args = {"context": "test-context", "order": {"kind": 2, "actor_id": "actor-2", "speed_knots": 18}}
        self.assertFalse(api_catalog.is_read_only("sp_commander_order", args))
        with patch.object(mcp_server, "call", return_value={"ok": False, "error": {"code": "stale_context"}}) as route:
            result = mcp_server.TOOLS_BY_NAME["sp_commander_order"]["handler"](args)
            route.assert_called_once_with("POST", "/commander/order", args)
            self.assertFalse(result["ok"])
            self.assertEqual(result["error"]["code"], "stale_context")

    def test_commander_order_needs_world_ticket_and_honors_hold(self):
        ticket = {"id": "t", "worldKey": "current",
                  "command": {"kind": "mcp_task", "tools": ["*"], "resources": ["unit:13"]}}
        hold = False

        def bridge(method, path):
            self.assertEqual(method, "GET")
            return {"ok": True, "data": {"/comms/state": {"worldKey": "current", "hold": hold},
                                          "/tickets": {"tickets": [{"id": "t", "status": "running"}]}}[path]}

        name = "sp_commander_order"
        args = {"context": "test", "order": {"actor_id": "actor-1", "kind": 2, "speed_knots": 18}}
        for tool, params in ((name, args), (name, dict(args, unit_id=13)),
                             ("sp_raw", {"method": "POST", "path": "/commander/order", "body": args})):
            with self.assertRaisesRegex(ValueError, "scope"):
                ticket_api.guard(ticket, tool, params, bridge)
        ticket["command"]["resources"] = ["world"]
        ticket_api.guard(ticket, name, args, bridge)
        hold = True
        with self.assertRaisesRegex(ValueError, "HOLD"):
            ticket_api.guard(ticket, name, args, bridge)
        ticket_api.guard(ticket, "sp_commander_feedback", {}, bridge)

    def test_common_existing_tools_remain_registered(self):
        self.assertTrue({"sp_set_speed", "sp_engage", "sp_units", "sp_launch_aircraft", "sp_session_fleet",
                         "sp_campaign_repair", "sp_mission_debrief", "sp_tracks"} <= set(mcp_server.TOOLS_BY_NAME))
        self.assertEqual(len(mcp_server.TOOLS), len(mcp_server.TOOLS_BY_NAME))
