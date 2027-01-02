"""Exercise the referee and spectator on synthetic records, never a paid model or Steam game."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
import uuid

from duel_prompt import CARRIERS
from duel_replay import select_run
from duel_report import Trace, analyze, html, inspect_trace, watch, write_report


def lines(*entries):
    return b"".join(json.dumps(entry).encode() + b"\n" for entry in entries)


def frame(number, time, *, units=(), events=(), rate=1):
    return {"snapshot_sequence": number, "simulation_s": time, "simulation_rate": rate,
            "own_units": units, "battlefield_events": events, "contacts": []}


class ReportTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.lab = Path(temp.name).resolve()
        self.folder = self.lab / "runs" / uuid.uuid4().hex
        self.matches = self.folder / "commander/matches"
        self.matches.mkdir(parents=True)
        self.state = {"run_id": self.folder.name, "scenario": CARRIERS, "mode": "helium",
                      "state": "time_limit", "seed": 1982, "native": {"elapsed_seconds": 35},
                      "winner": None, "limit_s": 35, "seats": {}}
        self.trace = {}
        for side in ("player", "opponent"):
            capture = str(uuid.uuid4())
            path = self.matches / f"{capture}.jsonl"
            path.write_bytes(lines({"control_role": side}, frame(1, 0), frame(2, 35)))
            self.trace[side] = path
            self.state["seats"][side] = {"replay": "commander/matches/" + path.name, "model": "model",
                                        "max_contacts": 0, "statuses": {}, "submitted_orders": 1, "received": 1}
        self.journal = self.folder / "journal.jsonl"
        self.journal.write_bytes(lines({"op": "step", "data": {"requested_speed": 1, "speed_before_pause": 1}}))
        self.decisions = self.folder / "decisions.jsonl"
        self.decision = {"side": "player", "id": 1, "event": "decision", "orders": [{"tool": "act"}],
                         "basis_s": 0, "response_s": 3.2, "note": '<img src="bad">'}
        self.receipt = {"side": "player", "id": 1, "event": "receipt",
                        "results": [{"op": "plan", "status": "rejected", "simulation_s": 1.2,
                                     "reason": "<script>bad()</script>", "command_id": "PRIVATE"}]}
        self.decisions.write_bytes(lines(self.decision, self.receipt))
        self.save()

    def save(self):
        (self.folder / "duel.json").write_text(json.dumps(self.state), encoding="utf-8")

    def test_side_events_are_deduplicated_and_disappearance_is_not_a_loss(self):
        plane = {"actor_id": "a", "identity": {"display_name": "Test flight"}}
        ship = {"actor_id": "b", "identity": {"display_name": "Test ship"}}
        takeoff = {"kind": "own_aircraft_took_off", "sequence": 1, "actor_id": "a"}
        loss = {"kind": "own_unit_destroyed", "sequence": 2, "actor_id": "b", "simulation_s": 3.5}
        path = self.trace["player"]
        path.write_bytes(lines({"control_role": "player"},
                               frame(1, 1, units=[plane, ship], events=[takeoff]),
                               frame(2, 3, units=[ship], events=[takeoff]),
                               frame(3, 4, units=[dict(ship, tactical_state={"damage_state": "destroyed"})],
                                     events=[takeoff, loss]),
                               frame(4, 5, events=[loss, {"kind": "contact_destroyed", "sequence": 3}])))
        result = inspect_trace(path, "player")
        self.assertEqual(result["events"]["own_aircraft_took_off"], 1)
        self.assertEqual(result["losses"], [{"actor": "b", "name": "Test ship", "time_s": 3.5}])
        self.assertEqual(result["opening_units"], 2)
        self.assertEqual(result["frames"], 4)
        with self.assertRaisesRegex(ValueError, "different side"):
            inspect_trace(path, "opponent")

    def test_incremental_reader_revisits_partial_json_without_double_counting(self):
        path = self.trace["player"]
        third = lines(frame(3, 36, events=[{"kind": "weapon_launched", "sequence": 7}]))
        with path.open("ab") as f:
            f.write(third[:-3])
        follower = Trace("player")
        follower.update(path)
        self.assertEqual(follower.frames, 2)
        with path.open("ab") as f:
            f.write(third[-3:])
        follower.update(path)
        follower.update(path)
        self.assertEqual(follower.frames, 3)
        self.assertEqual(follower.events["weapon_launched"], 1)
        with path.open("ab") as f:
            f.write(lines(frame(4, 2)))
        with self.assertRaisesRegex(ValueError, "clock"):
            follower.update(path)

    def test_broker_audit_requires_own_feedback_and_no_crossover(self):
        self.assertFalse(analyze(self.folder)["broker_verified"])
        opponent = dict(self.receipt, side="opponent", results=[
            {"op": "plan", "status": "accepted", "command_id": "OTHER"},
            {"op": "plan", "status": "rejected"}])
        with self.decisions.open("ab") as log:
            log.write(lines(dict(self.decision, side="opponent"), opponent))
        for side, key in (("player", "PRIVATE"), ("opponent", "OTHER")):
            with self.trace[side].open("ab") as trace:
                trace.write(lines({"event": "command_sent", "command": {"command_id": key}},
                                  {"command_id": key, "stage": 2}, {"command_id": key, "stage": 8}))
        traces = {}
        report = analyze(self.folder, traces)
        self.assertTrue(report["broker_verified"])
        self.assertNotIn("PRIVATE", json.dumps(report))
        self.assertIn("1/1 matched", html(report))
        self.assertIn("1 rejected before submission", html(report))
        with self.trace["opponent"].open("ab") as trace:
            trace.write(lines({"event": "command_sent", "command": {"command_id": "OTHER"}}))
        duplicate = analyze(self.folder, traces)
        self.assertFalse(duplicate["broker_verified"])
        self.assertEqual(duplicate["seats"]["opponent"]["broker"]["repeated_sends"], 1)
        self.assertEqual(duplicate["seats"]["opponent"]["broker"]["unattributed"], 0)
        with self.trace["opponent"].open("ab") as trace:
            trace.write(lines({"command_id": "PRIVATE", "stage": 2}))
        report = analyze(self.folder, traces)
        self.assertFalse(report["broker_verified"])
        self.assertEqual(report["seats"]["player"]["broker"]["crossed"], 1)
        self.assertEqual(report["seats"]["opponent"]["broker"]["unattributed"], 1)

    def test_report_escapes_game_and_model_text_and_does_not_award_a_timeout(self):
        report = write_report(self.folder)
        text = report.read_text("utf-8")
        self.assertIn("No verdict", text)
        self.assertIn("1× verified", text)
        self.assertIn("&lt;img", text)
        self.assertIn("&lt;script&gt;", text)
        self.assertIn("1 rejected", text)
        self.assertNotIn("PRIVATE", text)
        self.assertNotIn("<script>", text)
        self.assertNotIn('http-equiv="refresh"', text)
        self.assertNotIn("PRIVATE", (self.folder/"debrief.json").read_text("utf-8"))
        self.journal.write_bytes(lines({"op": "step", "data": {"requested_speed": 1, "speed_before_pause": 3}}))
        self.assertFalse(analyze(self.folder)["clock_verified"])

    def test_receipts_and_expired_decisions_are_separate(self):
        expired = {"event": "expired", "side": "player", "id": 2, "basis_s": 12, "response_s": 121}
        self.decisions.write_bytes(lines(self.decision, self.receipt, expired))
        summary = analyze(self.folder)
        self.assertIn("Decision expired", html(summary))
        self.assertEqual(summary["seats"]["player"]["median_response_s"], 62.1)
        self.decisions.write_bytes(lines(self.decision, self.receipt, self.receipt))
        with self.assertRaisesRegex(ValueError, "open decision"):
            analyze(self.folder)

    def test_interactive_clock_distinguishes_player_control_from_verified_1x(self):
        self.state.update(spectator=True, speed=1)
        self.save()
        self.assertTrue(analyze(self.folder)["clock_verified"])  # Previous fixed-speed spectator format.
        self.state.update(clock_mode="interactive", state="running")
        self.save()
        report = analyze(self.folder)
        self.assertFalse(report["clock_verified"])
        live = html(report, watching=True)
        self.assertIn("Player-controlled clock", live)
        self.assertNotIn("1× requested", live)
        for path in self.trace.values():
            with path.open("ab") as stream:
                stream.write(lines(frame(3, 35, rate=0), frame(4, 36, rate=.5), frame(5, 45, rate=10)))
        self.state.update(state="mission_result", winner="player")
        self.save()
        final = write_report(self.folder).read_text("utf-8")
        self.assertIn("Britain won", final)
        self.assertIn("Peak recorded speed 10×", final)
        self.assertIn("Excluded from benchmark scores", final)
        self.assertNotIn("1× verified", final)

    def test_spectator_reads_only_active_matches_and_stops_at_verdict(self):
        with self.assertRaisesRegex(ValueError, "No active"):
            select_run(self.lab, watching=True)
        self.state["state"] = "running"
        self.save()
        self.assertEqual(select_run(self.lab, watching=True)[0], self.folder)
        with self.assertRaisesRegex(ValueError, "No completed"):
            select_run(self.lab)

        def finish(_):
            self.assertIn('http-equiv="refresh"', (self.folder/"watch.html").read_text("utf-8"))
            self.state.update(state="mission_result", winner="opponent")
            self.save()

        with patch("duel_report.time.sleep", side_effect=finish) as tick, patch("duel_report.webbrowser.open") as browser:
            watch(self.folder, False)
            tick.assert_called_once()
            browser.assert_not_called()
        final = (self.folder/"watch.html").read_text("utf-8")
        self.assertIn("Argentina won", final)
        self.assertNotIn('http-equiv="refresh"', final)
        self.assertFalse((self.folder/"mailbox").exists())


if __name__ == "__main__":
    unittest.main()
