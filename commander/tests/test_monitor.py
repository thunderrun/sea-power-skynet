"""Offline bridge regressions. No live game or HTTP service required."""

import io
import json
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import sp_ops as ops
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
        for module in (ops, tactical):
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

    def watch(self, *options):
        argv = ["watch", "1", "--state-file", self.path, "--no-heartbeat", *options]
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
                _, reason = ops.watch_mission("test", auto_ack=True)
            self.assertIn("Exit mission", reason)
            writes = [c.args[2:] for c in req.call_args_list if c.args[1] == "POST"]
            self.assertEqual(writes, [("/mission/popups/ack", {"action": "auto"})])

    def test_campaign_shows_service_schedule_and_instance_id_in_reserve(self):
        ship = dict(instanceId="ship-1", name="General Belgrano C-4", damage="Moderate",
                    isUnderRepair=True, serviceCountdown="Repairing\nAvailable 21 May 1982")
        roster = dict(taskForces=[dict(isReserve=True, units=[ship])])
        with patch.object(ops, "req", return_value=dict(ok=True, data=roster)) as request, \
                redirect_stdout(io.StringIO()) as output:
            ops.cmd_campaign("test")
        self.assertIn("General Belgrano C-4 [ship-1] | Moderate | Repairing Available 21 May 1982", output.getvalue())
        request.assert_called_once_with("test", "GET", "/campaign/deployment")

    def test_campaign_service_targets_one_hull_and_preserves_receipt(self):
        for action, ship in (("repair", "General Belgrano C-4"), ("rearm", "tf_join_m10_taskforce1vessel1")):
            for validate in (True, False):
                argv = ["sp_ops.py", "campaign-" + action, "--ship", ship, "--base", "test"]
                if validate:
                    argv.append("--validate-only")
                receipt = dict(ship=ship, executed=not validate, validated=validate, verified=not validate)
                with (
                    self.subTest(action=action, validate=validate),
                    patch.object(sys, "argv", argv),
                    patch.object(ops, "req", return_value=dict(ok=True, data=receipt)) as request,
                    redirect_stdout(io.StringIO()) as output,
                ):
                    ops.main()
                    request.assert_called_once_with("test", "POST", "/campaign/" + action,
                                                    {"ship": ship, "validate_only": validate})
                    self.assertEqual(json.loads(output.getvalue()), receipt)

    def test_campaign_service_rejects_missing_extra_or_misplaced_arguments(self):
        for args in (["campaign-repair"], ["campaign-rearm", "--ship", "  "],
                     ["campaign-repair", "--ship", "A", "--ship", "B"],
                     ["campaign-repair", "10", "--ship", "A"], ["campaign", "--ship", "A"],
                     ["exit-debrief", "--validate-only"]):
            with (
                self.subTest(args=args),
                patch.object(sys, "argv", ["sp_ops.py", *args]),
                patch.object(ops, "req") as request,
                redirect_stderr(io.StringIO()),
                self.assertRaises(SystemExit) as result,
            ):
                ops.main()
            self.assertEqual(result.exception.code, 2)
            request.assert_not_called()

    def test_campaign_service_never_retries_refused_or_uncertain_orders(self):
        for response, validate, message in (
            (dict(ok=False, error="route unavailable"), False, "route unavailable"),
            (dict(ok=True, data=dict(refused=True, error="already away")), False, "already away"),
            (dict(ok=True, data=dict(executed=True, verified=False)), False, "unconfirmed"),
            (dict(ok=True, data=dict(validated=True, executed=True)), True, "unconfirmed"),
            (None, False, "timed out"),
        ):
            argv = ["sp_ops.py", "campaign-repair", "--ship", "General Belgrano C-4"]
            if validate:
                argv.append("--validate-only")
            with (
                self.subTest(message=message, validate=validate),
                patch.object(sys, "argv", argv),
                patch.object(ops, "req", return_value=response,
                             side_effect=TimeoutError("timed out") if response is None else None) as request,
                redirect_stderr(io.StringIO()) as error,
                self.assertRaises(SystemExit) as result,
            ):
                ops.main()
            self.assertEqual(result.exception.code, 1)
            self.assertIn(message, error.getvalue())
            request.assert_called_once()

    def test_debrief_cli_reads_only_the_report_and_preserves_rows(self):
        report = dict(debriefOpen=True, missionStatus="Victory", missionResult="DecisiveVictory",
                      missionScore=967, efficiencyPercent=1000, neutralPenalty=0,
                      survivorsRescued=0, objectives=[dict(id="carrier", isCompleted=False)],
                      enemyLosses=[dict(name="Invincible R05", count=1, isDamaged=True)],
                      playerUnits=[dict(name="A-4P", count=2, isDestroyed=True),
                                   dict(name="Santísima Trinidad D-2", count=1, isDestroyed=False)],
                      alliedUnits=[])
        for data in (report, dict(debriefOpen=False, inMission=True)):
            with (
                self.subTest(debriefOpen=data["debriefOpen"]),
                patch.object(ops, "req", return_value=dict(ok=True, data=data)) as request,
                patch.object(sys, "argv", ["sp_ops.py", "debrief", "--base", "test"]),
                redirect_stdout(io.StringIO()) as output,
            ):
                ops.main()
                self.assertEqual(json.loads(output.getvalue()), data)
                request.assert_called_once_with("test", "GET", "/mission/debrief")

    def test_debrief_preserves_non_ascii_names_on_legacy_consoles(self):
        data = dict(debriefOpen=True, playerUnits=[dict(name="Santísima Trinidad D-2")])
        self.responses["/mission/debrief"] = data
        with (
            io.TextIOWrapper(io.BytesIO(), encoding="ascii", write_through=True) as output,
            redirect_stdout(output),
            patch.object(sys, "argv", ["sp_ops.py", "debrief"]),
        ):
            ops.main()
            self.assertEqual(json.loads(output.buffer.getvalue()), data)
        self.assertEqual(self.posts, [])

    def test_debrief_unavailable_is_distinct_from_closed(self):
        for response in (dict(ok=False, error="route unavailable"), dict(ok=True, data={})):
            with (
                patch.object(ops, "req", return_value=response) as request,
                patch.object(sys, "argv", ["sp_ops.py", "debrief"]),
                redirect_stderr(io.StringIO()) as error,
                self.assertRaises(SystemExit) as exit_code,
            ):
                ops.main()
            self.assertEqual(exit_code.exception.code, 1)
            self.assertIn("/mission/debrief", error.getvalue())
            request.assert_called_once_with(ops.DEFAULT_BASE, "GET", "/mission/debrief")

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
        self.assertIn("POPUP_CHOICE", self.watch("--auto-ack"))
        self.assertEqual(self.posts, [("/mission/popups/ack", {"action": "auto"})])

    def test_unattended_compression_restored_on_ordinary_exit(self):
        self.ms["timeCompression"] = 20
        ops.restore_speed(ops.DEFAULT_BASE)
        self.assertEqual(self.posts, [("/time", {"paused": False, "compression": 1})])

    def test_foreign_tracks_filters_dead_cached_ghosts(self):
        tracks = [
            dict(trackId=7001, side="Enemy", detectedTrackHasComponent=True, selfCached=False),
            dict(trackId=7002, side="Unknown", detectedTrackHasComponent=False, selfCached=True),
            dict(trackId=7003, side="Enemy"),  # minimal fixture without component flags stays included
        ]
        state = {}
        self.assertEqual([t["trackId"] for t in ops.foreign_tracks(tracks, [], state)], [7001, 7003])
        self.assertEqual(
            [t["trackId"] for t in ops.foreign_tracks(tracks, [], state, include_inactive=True)],
            [7001, 7002, 7003],
        )

    def test_passive_status_and_watchers_leave_notices_and_clock_untouched(self):
        self.ms["timeCompression"] = 10
        self.responses["/mission/popups"] = {"modalCount": 1, "modals": [{"hasSecondaryAction": False}]}
        for argv in (["status"], ["status", "--no-auto-ack"], ["watch", "1"]):
            with patch.object(sys, "argv", ["sp_ops.py", *argv, "--state-file", self.path]), redirect_stdout(io.StringIO()):
                ops.main()
        self.assertIn("POPUP_CHOICE", self.watch())
        self.assertEqual(self.posts, [])

    def test_new_aircraft_and_contacts_trigger_alerts_without_commands(self):
        self.ms["timeCompression"] = 10
        self.ship.update(lat=1.0, lon=1.0)
        plane = dict(id=201, name="Flight 1", mine=True, air=True, lat=1.0, lon=1.0,
                     formationWingman=True, hasControl=True)
        self.responses["/units"]["units"].append(plane)
        self.responses["/units/201"] = plane
        self.responses["/units/201/ammo"] = {"ammo": {}}
        self.responses["/tracks"]["tracks"] = [
            dict(trackId=7034, side="Unknown", knownClass="missile", lat=1.1, lon=1.1)]
        result = self.watch()
        self.assertIn("NEW_AIRCRAFT_AIRBORNE", result)
        self.assertIn("APPROACHING_TRACK", result)
        self.assertEqual(self.posts, [])

    def test_watch_expiry_does_not_reset_player_compression(self):
        self.ms["timeCompression"] = 20
        for watcher in (lambda: ops.cmd_watch("test", 1, None, self.path), self.watch):
            with patch.object(ops.time, "time", side_effect=[0, 0, 2]), patch.object(ops.time, "sleep"):
                watcher()
        self.assertEqual(self.posts, [])

    def test_opt_in_clock_control_does_not_override_a_later_player_change(self):
        def clock(base, method, path, body=None):
            if method == "POST":
                self.assertEqual(path, "/time")
                self.posts.append((path, body))
                self.ms["timeCompression"] = body["compression"]
                return {"ok": True}
            return self.fake_req(base, method, path, body)

        def player_change(_):
            self.ms["timeCompression"] = 2

        with patch.object(ops, "req", clock), patch.object(ops.time, "time", side_effect=[0, 0, 0.5, 2]), \
                patch.object(ops.time, "sleep", player_change):
            self.watch("--speed", "5")
        self.assertEqual(self.posts, [("/time", {"paused": False, "compression": 5})])
        self.assertEqual(self.ms["timeCompression"], 2)

    def test_clock_opt_in_cannot_unpause_or_close_dialogs(self):
        for change, pop in ((dict(paused=True), dict(modalCount=0)),
                            (dict(debriefOpen=True), dict(modalCount=0)),
                            ({}, dict(modalCount=1, modals=[dict(hasSecondaryAction=False)]))):
            self.responses["/mission"] = dict(self.ms, **change)
            self.responses["/mission/popups"] = pop
            self.watch("--speed", "5")
        self.assertEqual(self.posts, [])


if __name__ == "__main__":
    unittest.main()
