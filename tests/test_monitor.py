"""Offline bridge regressions. No live game or HTTP service required."""

import io
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import sp_ops as ops
import sp_strike_wave as wave
import sp_tactical_watch as tactical


class MonitorTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = str(Path(tmp.name) / "watch.json")
        self.ship = dict(id=180, name="Glasgow D88", className="Type 42",
                         mine=True, surface=True, destroyed=False)
        self.ms = dict(inMission=True, missionStatus="InProgress", missionEnded=False,
                       missionPath="uk06.ini", worldGeneration=4, missionSeconds=0,
                       elapsedSeconds=675, timeCompression=1)
        self.responses = {
            "/mission": self.ms,
            "/mission/popups": {"modalCount": 0},
            "/mission/events?limit=200": {"events": []},
            "/units": {"units": [self.ship]},
            "/units/180": self.ship,
            "/tracks": {"tracks": []},
        }
        self.posts = []
        self.gets = []
        for module in (ops, tactical, wave):
            mock = patch.object(module, "req", self.fake_req)
            mock.start()
            self.addCleanup(mock.stop)

    def fake_req(self, base, method, path, body=None):
        if method == "POST":
            self.posts.append((path, body))
            return {"ok": False}
        self.gets.append(path)
        return {"ok": True, "data": self.responses[path]}

    def status(self):
        with redirect_stdout(io.StringIO()) as output:
            ops.cmd_status(ops.DEFAULT_BASE, auto_ack=False, state_file=self.path)
        return output.getvalue()

    def watch(self):
        argv = ["watch", "1", "--state-file", self.path, "--speed", "5"]
        with patch.object(sys, "argv", argv), redirect_stdout(io.StringIO()) as output:
            tactical.main()
        return output.getvalue()

    def test_missing_ship_confirmed_once_and_visible_in_status(self):
        self.assertIn("t=0s", self.status())
        self.responses["/units"]["units"] = []
        self.responses["/units/180"] = dict(self.ship, destroyed=True)
        self.assertIn("OWN_LOSS: 180 Glasgow", self.watch())
        self.assertIn("1 confirmed losses", self.status())
        self.assertEqual(self.gets.count("/units/180"), 2)  # First status + one confirmation
        self.assertEqual(self.posts, [])

    def test_absence_or_reused_id_is_not_a_loss(self):
        self.status()
        self.responses["/units"]["units"] = []
        for detail in ({}, dict(self.ship, mine=False, destroyed=True),
                       dict(self.ship, name="Different ship", destroyed=True), self.ship):
            self.responses["/units/180"] = detail
            self.assertIn("0 confirmed losses, 1 missing", self.status())

    def test_no_queries_for_disappearing_planes_rafts_or_foreign_units(self):
        self.responses["/units"]["units"] = [
            dict(id=2, mine=True, air=True),
            dict(id=3, mine=True, surface=True, name="12 Man Life Raft"),
            dict(id=4, mine=True, surface=True, className="LifeRaft"),
            dict(id=5, mine=False, surface=True),
        ]
        state = {}
        self.assertEqual([u["id"] for u in ops.own_roster("test", state)], [2])
        self.responses["/units"]["units"] = []
        self.assertEqual(ops.own_roster("test", state), [])
        self.assertEqual(self.gets, ["/units", "/units"])
        self.assertTrue(ops.is_ship(dict(surface=True, name="Landing Craft")))

    def test_world_or_clock_reset_discards_baseline(self):
        self.ms["missionSeconds"] = 600
        for change in (dict(worldGeneration=5), dict(missionPath="uk07.ini"), dict(missionSeconds=0)):
            state = {}
            ops.scope_state(state, "test", self.ms)
            state["ships"] = {"1": {}}
            self.assertTrue(ops.scope_state(state, "test", dict(self.ms, **change)))
            self.assertNotIn("ships", state)
        self.assertEqual(ops.mission_seconds({"elapsedSeconds": 35}), 35)

    def test_protect_friendly_and_player_tracks(self):
        tracks = [dict(trackId=7000 + n, side=side) for n, side in enumerate(
            ["Player", "Friendly", "Own", "Allied", "Enemy", "Unknown", "Neutral"])]
        tracks.append(dict(trackId=1028, side="Enemy"))
        state = {}
        events = [{"text": "Track 7004 classified as friendly helicopter"}]
        for log in (events, []):
            self.assertEqual([t["trackId"] for t in ops.foreign_tracks(tracks, log, state)],
                             [7005, 7006])

    def test_victory_without_a_popup_can_still_have_time_to_play(self):
        self.ms.update(missionPath="uk01.ini", missionStatus="Victory", timeCompression=10,
                       debriefOpen=False, objectives=[dict(id="DestroySantaFe", isCompleted=False)])
        self.assertFalse(ops.mission_finished(self.ms))
        self.assertIn("RESULT_PENDING", self.status())
        self.assertIsNone(ops.watch_mission("test")[1])
        self.assertEqual(self.posts, [])
        ops.restore_speed("test")
        self.assertEqual(self.posts, [("/time", {"paused": False, "compression": 1})])

    def test_result_modal_is_never_auto_acknowledged_even_without_secondary_action(self):
        self.ms.update(missionStatus="Victory", timeCompression=10)
        for secondary in (True, False):
            self.responses["/mission/popups"] = dict(modalCount=1, modals=[
                dict(hasSecondaryAction=secondary, actionMessage="Exit mission",
                     secondaryActionMessage="Continue" if secondary else None)])
            self.assertIn("Exit mission", self.watch())
            with redirect_stdout(io.StringIO()) as output:
                ops.cmd_watch(ops.DEFAULT_BASE, 1, 10, self.path)
            self.assertIn("POPUP_CHOICE", output.getvalue())
        self.assertEqual(self.posts, [])

    def test_blocked_result_and_end_states_stop_both_watchers(self):
        for change, reason in ((dict(missionStatus="Defeat"), "RESULT_PENDING"),
                               (dict(missionStatus="Victory", paused=True), "game paused"),
                               (dict(debriefOpen=True), "DEBRIEF_OPEN"),
                               (dict(sceneTransitionInProgress=True), "scene transition"),
                               (dict(missionEnded=True), "MISSION_ENDED")):
            self.responses["/mission"] = dict(self.ms, timeCompression=10, **change)
            self.assertIn(reason, self.watch())
            with redirect_stdout(io.StringIO()) as output:
                ops.cmd_watch(ops.DEFAULT_BASE, 1, 10, self.path)
            self.assertIn(reason, output.getvalue())
        self.assertEqual(self.posts, [])

    def test_debrief_appearing_between_reads_blocks_commands(self):
        self.ms.update(missionStatus="Victory", timeCompression=10)
        self.responses["/mission/popups"] = dict(debriefOpen=True)
        self.assertIn("DEBRIEF_OPEN", self.watch())
        self.assertEqual(self.posts, [])

    def test_new_result_after_notice_is_rechecked_before_resuming(self):
        responses = [self.ms, dict(modalCount=1, modals=[dict(hasSecondaryAction=False)]),
                     dict(acknowledged=True), dict(self.ms, missionStatus="Victory"),
                     dict(modalCount=1, modals=[dict(actionMessage="Exit mission")])]
        with patch.object(ops, "req", side_effect=[dict(ok=True, data=r) for r in responses]) as req:
            with redirect_stdout(io.StringIO()):
                _, reason = ops.watch_mission("test")
            self.assertIn("Exit mission", reason)
            writes = [c.args[2:] for c in req.call_args_list if c.args[1] == "POST"]
            self.assertEqual(writes, [("/mission/popups/ack", {"action": "auto"})])

    def test_other_cli_does_not_unpause_or_issue_orders_over_dialogs(self):
        for change, pop in ((dict(debriefOpen=True), dict(modalCount=0)),
                            (dict(paused=True), dict(modalCount=0)),
                            (dict(missionStatus="Victory"), dict(modalCount=1)),
                            ({}, dict(modalCount=1, modals=[dict(hasSecondaryAction=False)]))):
            self.responses["/mission"] = dict(self.ms, **change)
            self.responses["/mission/popups"] = pop
            with patch.object(sys, "argv", ["wave", "sync", "--leaders", "1"]), redirect_stdout(io.StringIO()):
                wave.main()
        self.assertEqual(self.posts, [])

    def test_exit_requires_actual_debrief_and_no_modal_or_transition(self):
        self.ms.update(missionStatus="Victory")
        with self.assertRaises(RuntimeError):
            ops.exit_debrief("test")
        self.ms.update(debriefOpen=True)
        for pop in ({}, dict(debriefOpen=False), dict(debriefOpen=True, modalCount=1)):
            self.responses["/mission/popups"] = pop
            with self.assertRaises(RuntimeError):
                ops.exit_debrief("test")
        self.responses["/mission/popups"] = dict(debriefOpen=True, modalCount=0)
        self.ms.update(sceneTransitionInProgress=True)
        with self.assertRaises(RuntimeError):
            ops.exit_debrief("test")
        self.assertEqual(self.posts, [])

    def test_exit_submits_once_and_waits_for_verified_scene_change(self):
        self.ms.update(missionStatus="Victory", debriefOpen=True)
        self.responses["/mission/popups"] = dict(debriefOpen=True, modalCount=0)

        def bridge(base, method, path, body=None):
            if method == "POST":
                self.posts.append((path, body))
                return {"ok": True, "data": {"executed": True, "submitted": True}}
            if self.posts:
                self.assertEqual(path, "/mission")
                return {"ok": True, "data": next(states)}
            return self.fake_req(base, method, path, body)

        states = iter([{}, dict(scene="mission", inMission=False),
                       dict(scene="background", inMission=False, sceneTransitionInProgress=True),
                       dict(scene="linear-campaign", inMission=False)])
        with patch.object(ops, "req", bridge), patch.object(ops.time, "sleep"):
            self.assertEqual(ops.exit_debrief("test"), "linear-campaign")
            self.assertEqual(self.posts, [("/mission/load", {"exit_to_menu": True})])
            self.posts.clear()
            with self.assertRaisesRegex(RuntimeError, "scene change unconfirmed"):
                ops.exit_debrief("test", timeout=0)
            self.assertEqual(len(self.posts), 1)

    def test_exit_checks_nested_receipt_even_on_http_success(self):
        self.ms.update(debriefOpen=True)
        self.responses["/mission/popups"] = dict(debriefOpen=True)
        responses = [self.ms, self.responses["/mission/popups"],
                     dict(executed=False, refused=True, error="exit already in progress")]
        with patch.object(ops, "req", side_effect=[dict(ok=True, data=r) for r in responses]):
            with self.assertRaisesRegex(RuntimeError, "exit already in progress"):
                ops.exit_debrief("test")

    def test_choice_never_unpaused_or_acknowledged(self):
        self.ms["timeCompression"] = 10
        self.responses["/mission/popups"] = dict(modalCount=1, modals=[dict(hasSecondaryAction=True)])
        self.assertIn("POPUP_CHOICE", self.watch())
        with redirect_stdout(io.StringIO()):
            ops.cmd_watch(ops.DEFAULT_BASE, 1, 10, self.path)
        self.assertEqual(self.posts, [])

    def test_user_pause_stops_both_watchers(self):
        self.ms.update(paused=True, timeCompression=0)
        self.assertIn("game paused", self.watch())
        with redirect_stdout(io.StringIO()):
            ops.cmd_watch(ops.DEFAULT_BASE, 1, 10, self.path)
        self.assertEqual(self.posts, [])

    def test_refused_auto_ack_never_falls_back_to_primary(self):
        self.responses["/mission/popups"] = dict(modalCount=1, modals=[dict(hasSecondaryAction=False)])
        self.assertIn("POPUP_CHOICE", self.watch())
        self.assertEqual(self.posts, [("/mission/popups/ack", {"action": "auto"})])

    def test_unattended_compression_restored_on_ordinary_exit(self):
        self.ms["timeCompression"] = 20
        ops.restore_speed(ops.DEFAULT_BASE)
        self.assertEqual(self.posts, [("/time", {"paused": False, "compression": 1})])


if __name__ == "__main__":
    unittest.main()
