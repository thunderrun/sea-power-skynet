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
        self.assertIn("POPUP_CHOICE", self.watch())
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

    def test_engage_fast_closer_assigns_one_idle_fighter_per_bandit_and_detaches(self):
        f1 = dict(id=201, name="Blue 1", mine=True, air=True, lat=-51.80, lon=-58.20,
                  formationWingman=False, orderText="Loitering")
        f2 = dict(id=202, name="Blue 2", mine=True, air=True, lat=-51.81, lon=-58.21,
                  formationWingman=True, orderText="In Formation")
        f3 = dict(id=203, name="Blue 3", mine=True, air=True, lat=-51.79, lon=-58.19,
                  formationWingman=False, orderText="Engage Air Contact 7099")
        self.responses["/units/201/ammo"] = {"ammo": {"usn_aim-9l": 2}}
        self.responses["/units/202/ammo"] = {"ammo": {"usn_aim-9l": 2}}
        self.responses["/units/203/ammo"] = {"ammo": {"usn_aim-9l": 2}}

        claimed = set()
        tactical._engage_fast_closer(
            ops.DEFAULT_BASE, 7034, -51.85, -58.30, [], [f1, f2, f3], 32.0,
            claimed_fighters=claimed, independent_jets=True,
        )
        tactical._engage_fast_closer(
            ops.DEFAULT_BASE, 7035, -51.86, -58.31, [], [f1, f2, f3], 32.0,
            claimed_fighters=claimed, independent_jets=True,
        )
        self.assertEqual(claimed, {201, 202})
        self.assertEqual(
            self.posts,
            [
                ("/units/202/detach", {}),
                ("/units/202/engage", {"track_id": 7034, "allow_unknown": True}),
                ("/units/201/engage", {"track_id": 7035, "allow_unknown": True}),
            ],
        )

    def test_auto_cap_detaches_wingman_unless_keep_formations(self):
        wing = dict(id=302, name="Black 2", className="FRS.1", mine=True, air=True,
                    destroyed=False, hasControl=True, altitude=500, formationWingman=True)
        self.responses["/units"]["units"] = [self.ship, wing]
        self.responses["/units/302"] = wing
        self.responses["/units/302/ammo"] = {"ammo": {"usn_aim-9l": 2}}

        argv = ["watch", "1", "--state-file", self.path, "--auto-cap", "--cap-alt", "12000"]
        with patch.object(sys, "argv", argv), redirect_stdout(io.StringIO()):
            tactical.main()
        self.assertIn(("/units/302/detach", {}), self.posts)

        self.posts.clear()
        p2 = str(Path(self.path).with_name("watch_keep.json"))
        argv2 = ["watch", "1", "--state-file", p2, "--auto-cap", "--keep-formations", "--cap-alt", "12000"]
        with patch.object(sys, "argv", argv2), redirect_stdout(io.StringIO()):
            tactical.main()
        self.assertNotIn(("/units/302/detach", {}), self.posts)

    def test_strike_wave_config_controls_wingman_individually_by_default(self):
        self.responses["/units/401"] = dict(id=401, name="Red 1", formationWingman=False)
        self.responses["/units/402"] = dict(id=402, name="Red 2", formationWingman=True)
        argv = ["wave", "config", "--units", "401,402", "--lat", "-49.0", "--lon", "-60.0", "--alt", "38000", "--speed", "450"]
        with patch.object(sys, "argv", argv), redirect_stdout(io.StringIO()):
            wave.main()
        self.assertIn(("/units/402/detach", {}), self.posts)
        self.assertIn(("/units/402/move", {"lat": -49.0, "lon": -60.0, "clear": True, "detach": True}), self.posts)
        self.assertIn(("/units/402/speed", {"knots": 450, "detach": True}), self.posts)

        self.posts.clear()
        argv_keep = argv + ["--keep-formations"]
        with patch.object(sys, "argv", argv_keep), redirect_stdout(io.StringIO()):
            wave.main()
        self.assertNotIn(("/units/402/detach", {}), self.posts)
        self.assertFalse(any(path == "/units/402/move" for path, _ in self.posts))

    def test_strike_wave_dive_wave_skim_skips_altitude_override(self):
        self.responses["/units/501"] = dict(
            id=501, name="Cola 1", destroyed=False, lat=-51.10, lon=-56.25, altitude=16.0
        )
        argv_skim = [
            "wave", "dive", "--leaders", "501",
            "--lat", "-51.22", "--lon", "-56.25",
            "--wave-skim", "--attack-range", "20",
        ]
        with patch.object(wave, "watch_mission", return_value=(self.ms, None)), \
                patch.object(wave.time, "sleep"), \
                patch.object(sys, "argv", argv_skim), \
                redirect_stdout(io.StringIO()):
            wave.main()
        self.assertIn(
            ("/units/501/move", {"lat": -51.22, "lon": -56.25, "height_state": "VeryLow", "clear": True, "detach": True}),
            self.posts,
        )
        self.assertFalse(any(path == "/units/501/altitude" for path, _ in self.posts))

        self.posts.clear()
        argv_alt = [
            "wave", "dive", "--leaders", "501",
            "--lat", "-51.22", "--lon", "-56.25",
            "--attack-range", "20",
        ]
        with patch.object(wave, "watch_mission", return_value=(self.ms, None)), \
                patch.object(wave.time, "sleep"), \
                patch.object(sys, "argv", argv_alt), \
                redirect_stdout(io.StringIO()):
            wave.main()
        self.assertIn(("/units/501/altitude", {"feet": 100}), self.posts)


if __name__ == "__main__":
    unittest.main()
