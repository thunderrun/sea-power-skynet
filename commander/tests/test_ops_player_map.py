"""Offline coverage for player contact details and the read-only zone command."""

import io
import json
import sys
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import sp_ops as ops


class PlayerMapTests(unittest.TestCase):
    def status(self, ship, tracks):
        responses = {
            "/mission": {"inMission": True},
            "/units": {"units": [dict(id=47, name="Santa Fe", mine=True, sub=True, **ship)]},
            "/units/47": {"orderText": "Heading to Waypoint"},
            "/tracks": {"tracks": tracks},
            "/mission/events?limit=200": {"events": []},
        }

        def request(base, method, path):
            self.assertEqual(method, "GET")
            return {"ok": True, "data": responses[path]}

        with patch.object(ops, "req", request), redirect_stdout(io.StringIO()) as output:
            ops.cmd_status("test", auto_ack=False, state_file=None)
        return output.getvalue()

    def test_status_displays_own_depth_and_only_player_contact_details(self):
        tracks = [
            dict(trackId=7015, side="Enemy", name="RFA Olmeda", className="T2 (mod)", nation="UK",
                 displayPosture="Enemy", trackStatus="Tracking", courseDeg=0.0, speedKts=0.0,
                 depthBelowKeelFeet=4812.3, objectId=1),
            dict(trackId=7016, side="Unknown", altitudeFeet=4500.0),
            dict(trackId=7017, side="Unknown", depthFeet=0.0),
        ]
        status = self.status(dict(depthFeet=370, depthBelowKeelFeet=5285), tracks)
        self.assertIn("depth=370ft keel=5285ft", status)
        self.assertIn("name=RFA Olmeda class=T2 (mod) nation=UK posture=Enemy status=Tracking", status)
        self.assertIn("crs=000 spd=0.0kt keel=4812ft", status)
        self.assertIn("alt=4500ft", status)
        self.assertIn("depth=0ft", status)

    def test_unknown_fields_are_omitted_on_legacy_and_current_bridges(self):
        track = dict(trackId=7001, side="Unknown", fresh=False, live=False)
        legacy = self.status({}, [track])
        blank = {key: None for key, _ in ops.TRACK_FIELDS}
        self.assertEqual(self.status(dict(depthFeet=None, depthBelowKeelFeet=None),
                                     [{**track, **blank}]), legacy)
        self.assertIn("live=False\n", legacy)
        self.assertNotIn("keel=", legacy)

    def test_zones_get_only_preserves_all_geometry_and_live_points(self):
        data = dict(mapZones=[
            dict(zoneType="MissionArea", label="Disengage", lat=-51.1, lon=-56.3, radiusNm=5.0),
            dict(zoneType="Patrol", points=[{"lat": 1.25, "lon": 2.75}]),
        ], mapPoints=[dict(label="Port Stanley", lat=-51.7, lon=-57.85)], recoveryPoints=[])
        with (
            patch.object(ops, "req", return_value=dict(ok=True, data=data)) as request,
            patch.object(sys, "argv", ["sp_ops.py", "zones", "--base", "test"]),
            redirect_stdout(io.StringIO()) as output,
        ):
            ops.main()
            request.assert_called_once_with("test", "GET", "/mission/zones")
            self.assertEqual(json.loads(output.getvalue()), data)

    def test_empty_map_differs_from_missing_route(self):
        with patch.object(ops, "req", return_value=dict(ok=True, data={"mapZones": []})):
            self.assertEqual(ops.read_zones("test"), {"mapZones": []})
        for response in (dict(ok=False, error="missing route"), dict(ok=True, data={})):
            with patch.object(ops, "req", return_value=response), self.assertRaisesRegex(RuntimeError, "/mission/zones"):
                ops.read_zones("test")
