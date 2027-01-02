from concurrent.futures import Future
from contextlib import ExitStack
import io
import json
import os
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import Mock, patch
import uuid

from duel import Seat, build_info, clock, player_receipts, seat_clients, synchronized, verdict, wait_for_seats
from duel_clients import Antigravity, HELIUM, NEON, ORCHESTRATOR, catalog_models, client_env, decision
from duel_prompt import CARRIERS, compact, prompt, scripted
from duel_replay import copy_recordings, select_run


def picture():
    unit = {"name": "Ship", "id": "actor-1", "speed_scope": "formation", "command_speed_knots": 10,
            "flight_deck": {"deck_kind": "carrier", "standby_aircraft": [
                {"count": 2, "aircraft_id": "plane", "loadouts": [
                    {"available": True, "loadout_id": "loadout-1", "max_launch_count": 2}]}]}}
    return {"simulation_s": 0, "simulation_rate": 0, "own_units": [unit], "contacts": {}, "other_side": "SECRET"}


class DuelTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name).resolve()

    def test_catalog_is_explicit_no_carbon_or_hydrogen(self):
        catalog = "\n".join([NEON, HELIUM, ORCHESTRATOR])
        self.assertEqual(catalog_models(catalog), ORCHESTRATOR)
        self.assertEqual(catalog_models(catalog, True), HELIUM)
        self.assertEqual(catalog_models(HELIUM, True), HELIUM)
        self.assertEqual(catalog_models(HELIUM + " " + NEON, split=True), NEON)
        with self.assertRaises(RuntimeError):
            catalog_models(HELIUM + " " + ORCHESTRATOR, split=True)
        for partial in (HELIUM, catalog.replace(HELIUM, "gemini-4-hydrogen-high"),
                        catalog.replace(ORCHESTRATOR, "gemini-pro-orchestrator")):
            with self.assertRaises(RuntimeError):
                catalog_models(partial)

    def test_swap_exchanges_only_the_clients_in_one_game(self):
        for mode in ("live", "team", "helium"):
            for swap in (False, True):
                with patch("duel.check_catalog", return_value="selected") as catalog, \
                        patch("duel.Astra") as astra, patch("duel.Antigravity") as agy, ExitStack() as stack:
                    seats = seat_clients(stack, mode, swap)
                    catalog.assert_called_once_with(helium_only=mode == "helium", split=mode == "team")
                    astra.assert_called_once_with()
                    agy.assert_called_once_with("selected")
                    self.assertIs(seats["opponent" if swap else "player"], astra.return_value.__enter__.return_value)
                    self.assertIs(seats["player" if swap else "opponent"], agy.return_value.__enter__.return_value)
        with ExitStack() as stack:
            self.assertEqual(seat_clients(stack, "scripted", False), {"player": None, "opponent": None})
            with self.assertRaises(ValueError):
                seat_clients(stack, "scripted", True)

    def test_build_provenance_contains_no_local_paths(self):
        game = self.path / "game"
        addon = game / "BepInEx/plugins/SkynetCommander"
        (addon/"app/docs").mkdir(parents=True)
        row = {"version": "0.9.3", "build": 261116, "sha256": "abcdef"}
        (addon/"app/docs/native_actions.json").write_text(json.dumps({"game": {"supported_builds": [row]}}))
        (game/"headless-lab.json").write_text('{"scripts_sha256":"ABCDEF","controller_sha256":"987ABC","private":"SECRET"}')
        (addon/"VERSION").write_text("0.17.1\n")
        (addon/"skynet-component.json").write_text('{"SeaPowerAi.PlayerBridge.dll":"bridge","runtime/node.exe":"node"}')
        record = build_info(self.path)
        self.assertEqual(record["game_build"], 261116)
        self.assertEqual(record["controller_sha256"], "987abc")
        self.assertEqual(record["commander_version"], "0.17.1")
        self.assertNotIn("SECRET", json.dumps(record))
        (game/"headless-lab.json").write_text('{"scripts_sha256":"WRONG"}')
        with self.assertRaisesRegex(ValueError, "absent"):
            build_info(self.path)

    def test_model_cannot_supply_side_session_or_tools(self):
        self.assertEqual(decision('{"orders":[]}'), {"orders": [], "note": ""})
        self.assertEqual(decision('\x60\x60\x60json\n{"orders":[]}\n\x60\x60\x60')["orders"], [])
        for text in ('{"side":"player","orders":[]}', '{"session":"a","orders":[]}',
                     '{"orders":[{"actor_id":"x"}]}', '{"orders":[NaN]}', '{}', '["bad"]',
                     '{"orders":[]}\n{"orders":[]}', '{"orders":[],"note":42}',
                     json.dumps({"orders": [{"tool": "act", "actor_id": "a"}]*13})):
            with self.assertRaises(ValueError):
                decision(text)

    def test_cli_proxy_is_scoped_and_credentials_do_not_cross(self):
        with patch.dict(os.environ, {"OPENAI_API_KEY": "private", "SEAPOWER_LAB_MAILBOX": "private",
                                     "HTTP_PROXY": "default", "SKYNET_AGY_PROXY": "local"}):
            self.assertEqual(client_env()["HTTP_PROXY"], "default")
            self.assertEqual(client_env(True)["HTTP_PROXY"], "local")
            self.assertNotIn("private", client_env().values())
            self.assertNotIn("private", client_env(True).values())
            self.assertEqual(os.environ["HTTP_PROXY"], "default")

    def test_agy_metadata_rejects_wrong_models_and_tools(self):
        agy = Antigravity.__new__(Antigravity)
        agy.model = ORCHESTRATOR
        agy.helium_turns = set()
        agy.reported_models, agy.handoffs, agy.turns, agy.multi = set(), set(), 0, True
        agy.observe({"step_type": "tool", "tool_name": "handoff", "step_index": 3,
                     "subagent_info": {"model": HELIUM}})
        self.assertEqual(agy.handoffs, {(0, 3)})
        self.assertEqual(agy.reported_models, {HELIUM})
        with self.assertRaises(RuntimeError):
            agy.observe({"model_id": "gemini-4-hydrogen-high"})
        with self.assertRaises(RuntimeError):
            agy.observe({"step_type": "tool", "tool_name": "run_command"})
        with self.assertRaises(RuntimeError):
            agy.observe({"model": "gemini-pro-orchestrator"})
        with self.assertRaises(RuntimeError):
            agy.observe({"model": "gemini-pro-orchestrator-carbon"})
        agy.observe({"step_type": "tool", "tool_name": "exit_plan_mode", "step_index": 4, "state": "DONE"})
        self.assertIn((0, 4), agy.handoffs)
        for agy.model in (NEON, HELIUM):
            with self.assertRaises(RuntimeError):
                agy.observe({"step_type": "tool", "tool_name": "exit_plan_mode"})

    def test_explicit_helium_review_and_native_handoff(self):
        for model, native in ((NEON, False), (ORCHESTRATOR, False), (ORCHESTRATOR, True)):
            with patch("duel_clients.executable", return_value="agy.exe"), \
                    patch("duel_clients.JsonProcess.__init__", return_value=None) as launch:
                agy = Antigravity(model)
            settings = json.loads(launch.call_args.args[0][launch.call_args.args[0].index("--settings")+1])
            self.assertIn("command(*)", settings["permissions"]["deny"])
            self.assertEqual("orchestrator" in settings, model == ORCHESTRATOR)
            events = [{"event": "init", "init": {"model": model}}]
            if native:
                events.append({"event": "step_update", "step_update": {
                    "step_index": 1, "step_type": "tool", "tool_name": "handoff_to_executor",
                    "subagent_info": {"model_id": HELIUM}}})
            events.append({"event": "result", "result": {"status": "SUCCESS",
                           "response": '{"note":"draft","orders":[]}'}})
            agy.next = Mock(side_effect=events)
            agy.send = Mock()
            agy.executor = Mock()
            agy.executor.ask.return_value = {"note": "reviewed", "orders": []}
            self.assertEqual(agy.ask("own plot")["note"], "draft" if native else "reviewed")
            self.assertEqual(agy.executor.ask.call_count, 0 if native else 1)
            if not native:
                text, budget = agy.executor.ask.call_args.args
                self.assertIn("own plot", text)
                self.assertIn("draft", text)
                self.assertGreater(budget, 0)
            self.assertEqual(agy.confirmed, True)
            self.assertEqual(len(agy.helium_turns), int(native))

    def test_expired_orders_never_enter_mailbox(self):
        seat = Seat(self.path, "player", Mock(model="test"), CARRIERS, 90)
        seat.basis = {"report": picture()}
        seat.obs = {"report": dict(picture(), simulation_s=120.1)}
        seat.started = time.monotonic() - 121
        seat.future = Future()
        seat.future.set_result(scripted("player", picture()))
        log = io.StringIO()
        seat.collect(log)
        self.assertEqual(json.loads(log.getvalue())["event"], "expired")
        self.assertIn("expired", seat.previous[0]["status"])
        self.assertIsNone(seat.pending)
        self.assertFalse((seat.directory/"request.json").exists())

    def test_model_inputs_are_only_seat_local(self):
        report = picture()
        report["own_units"][0]["internal_id"] = "SECRET"
        report["own_units"][0]["weapons"] = {"weapon-1": {"label": "Shell", "available_rounds": 3}}
        msg = prompt(CARRIERS, "opponent", report, [], True, 90)
        self.assertNotIn("SECRET", msg)
        self.assertNotIn("Keep HMS Invincible afloat", msg)
        self.assertIn("Shell", msg)
        self.assertIn("loadout-1", msg)
        self.assertEqual(compact(report)["units"][0][0], "actor-1")
        self.assertNotIn("command_id", player_receipts([{"status": "ok", "command_id": "hidden"}])[0])

    def test_scripted_checks_real_state_after_ack(self):
        seat = Seat(self.path, "opponent", None, CARRIERS, 90)
        report = picture()
        seat.basis = {"report": report}
        seat.batch = scripted("opponent", report)
        seat.readback(report)
        self.assertFalse(seat.metrics["confirmed_speed"])
        report["own_units"][0]["command_speed_knots"] = 18
        seat.readback(report)
        self.assertTrue(seat.metrics["confirmed_speed"])
        seat.batch = scripted("opponent", report, 1)
        seat.readback(report)
        self.assertFalse(seat.metrics["confirmed_launch_queue"])
        other = picture()
        deck = other["own_units"][0]["flight_deck"]
        deck["owned_pending"] = [dict(seat.batch["orders"][0]["action"], launch_id="new")]
        seat.readback(other)
        self.assertTrue(seat.metrics["confirmed_launch_queue"])

    def test_deck_observation_distinguishes_held_and_automatic_launches(self):
        report = picture()
        deck = report["own_units"][0]["flight_deck"]
        deck.update(standby_aircraft=None, can_cancel_pending=True, can_authorize_prepared=True,
                    owned_pending=[{"launch_id": "two"}], pending_groups=[
                        {"launch_id": "one", "phase": "preparing", "launch_allowed": True,
                         "info": "do not copy extra text"},
                        {"launch_id": "two", "phase": "ready", "launch_allowed": False}])
        fields = compact(report)["details"]["actor-1"]["deck"]
        self.assertNotIn("standby", fields)
        self.assertNotIn("info", fields["pending"][0])
        self.assertTrue(fields["pending"][0]["launch_allowed"])
        self.assertFalse(fields["pending"][1]["launch_allowed"])
        self.assertTrue(fields["can_authorize"])
        self.assertEqual(fields["cancellable"], ["two"])

    def test_time_zero_requires_two_distinct_links_and_blocks_reconnect(self):
        seats = [Seat(self.path, s, None, CARRIERS, 60) for s in ("player", "opponent")]
        def put(s, link):
            info = {"side": s.side, "session": s.side, "link": link, "captured": time.time()*1000, "report": picture()}
            s.directory.mkdir(exist_ok=True, parents=True)
            (s.directory/"observation.json").write_text(json.dumps(info))
        put(seats[0], "link-a")
        put(seats[1], "link-b")
        wait_for_seats(seats, 1)
        put(seats[0], "bad-link")
        with self.assertRaisesRegex(RuntimeError, "changed"):
            seats[0].refresh()
        seats[0].bound = None
        put(seats[0], "link-b")
        with self.assertRaisesRegex(RuntimeError, "distinct"):
            wait_for_seats(seats, 1)

    def test_wrong_receipts_and_unknown_outcomes_are_never_retried(self):
        seat = Seat(self.path, "player", None, CARRIERS, 60)
        seat.pending, seat.sent, seat.bound = 1, time.monotonic() - 41, ("a", "b")
        with self.assertRaises(TimeoutError):
            seat.receive(io.StringIO())
        seat.directory.mkdir(parents=True)
        (seat.directory/"reply.json").write_text(json.dumps({
            "id": 1, "side": "opponent", "session": "a", "link": "b", "results": []}))
        with self.assertRaisesRegex(RuntimeError, "does not match"):
            seat.receive(io.StringIO())
        self.assertFalse((seat.directory/"request.json").exists())

    def test_clock_rejects_compression_and_does_not_infer_verdict(self):
        self.assertEqual(verdict({"mission_status": "Victory"}), "player")
        self.assertEqual(verdict({"mission_status": "Defeat"}), "opponent")
        self.assertIsNone(verdict({"mission_status": "InProgress", "mission_ended": True}))
        with patch("duel.advance", return_value=[{"op": "step", "data": {"status": {}, "requested_speed": 3}}]):
            with self.assertRaisesRegex(RuntimeError, "compression"):
                clock(None, {}, 10, None, io.StringIO())

    def test_original_speed_restore_failure_is_strict_only_in_benchmarks(self):
        step = {"op": "step", "data": {"status": {}, "requested_speed": 1,
                                       "speed_before_pause": 1, "speed_restores": 1}}
        with patch("duel.advance", return_value=[step]), self.assertRaisesRegex(RuntimeError, "compression"):
            clock(None, {}, 10, None, io.StringIO())
        state = {}
        events = [{"op": "observe", "data": {"status": {"speed": speed}}} for speed in (1, 0.5, 0, 20)]
        stop = Mock()
        stop.is_set.return_value = False
        with patch("duel.advance", side_effect=AssertionError("stepped an interactive clock")), \
                patch("duel.observe_spectator", return_value=events):
            clock(Mock(spectator=True), state, 10, stop, io.StringIO())
        self.assertEqual(state["speed"], 20)

    def test_only_running_fresh_interactive_seats_can_act_at_different_speeds(self):
        seat = Seat(self.path, "player", None, CARRIERS, 90, interactive=True)
        seat.directory.mkdir(parents=True)
        def put(rate, age=0):
            obs = dict(side="player", session="s", link="l", captured=(time.time()-age)*1000,
                       report=dict(picture(), simulation_rate=rate))
            (seat.directory/"observation.json").write_text(json.dumps(obs))
        for rate in (0.1, 0.5, 1, 10, 100):
            put(rate)
            self.assertTrue(seat.refresh())
        put(0)
        self.assertFalse(seat.refresh())
        put(2, age=10)
        self.assertFalse(seat.refresh())
        for rate in (float("nan"), -1):
            put(rate)
            with self.assertRaisesRegex(RuntimeError, "clock"):
                seat.refresh()
        put(5)
        with self.assertRaisesRegex(RuntimeError, "clock"):
            Seat(self.path, "player", None, CARRIERS, 90).refresh()

    def test_high_compression_allows_short_sampling_skew_but_not_desync(self):
        seats = [Mock(obs={"report": dict(simulation_rate=20, simulation_s=t)}) for t in (40, 60)]
        self.assertTrue(synchronized(seats, True))
        self.assertFalse(synchronized(seats, False))
        seats[1].obs["report"]["simulation_s"] = 90
        self.assertFalse(synchronized(seats, True))

    def test_pause_excludes_waiting_time_without_resending_orders(self):
        seat = Seat(self.path, "opponent", None, CARRIERS, 60, interactive=True)
        seat.pending, seat.sent, seat.bound = 1, time.monotonic() - 70, ("a", "b")
        seat.receive(io.StringIO(), paused=True)
        seat.receive(io.StringIO())
        self.assertEqual(seat.pending, 1)
        self.assertFalse((seat.directory/"request.json").exists())

    def test_interactive_prompt_reports_rate_without_claiming_one_speed(self):
        r = dict(picture(), simulation_rate=0.5)
        for detailed in (True, False):
            content = prompt(CARRIERS, "player", r, [], detailed, 90, interactive=True)
            self.assertIn("0.5x", content)
            self.assertNotIn("continuously at 1x", content)
            self.assertNotIn("SECRET", content)

    def test_replay_snapshot_cannot_edit_original_or_select_external_path(self):
        folder = self.path / "runs" / uuid.uuid4().hex
        files = folder / "commander/matches"
        files.mkdir(parents=True)
        state = {"state": "time_limit", "run_id": folder.name, "seats": {}}
        for side in ("player", "opponent"):
            name = str(uuid.uuid4())
            (files/(name+".jsonl")).write_text(side)
            (files/(name+".mission")).write_text("mission")
            state["seats"][side] = {"replay": "commander/matches/" + name + ".jsonl"}
        (folder/"duel.json").write_text(json.dumps(state))
        self.assertEqual(select_run(self.path), (folder, state))
        dest = self.path / "copy"
        ids = copy_recordings(folder, state, dest)
        (dest/(ids["player"]+".jsonl")).write_text("edited")
        self.assertEqual((files/(ids["player"]+".jsonl")).read_text(), "player")
        state["seats"]["player"]["replay"] = "../../" + ids["player"] + ".jsonl"
        with self.assertRaises(ValueError):
            copy_recordings(folder, state, self.path / "refused")


if __name__ == "__main__":
    unittest.main()
