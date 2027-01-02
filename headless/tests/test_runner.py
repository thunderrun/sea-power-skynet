import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch
from uuid import uuid4

from runner import MAX_ACKS_WITHOUT_PROGRESS, PROFILE, SPEEDS, Mailbox, advance, observe_spectator


def step(reason, clock):
    return {"reason": reason, "status": {"elapsed_seconds": clock}}


def ack(reason, clock, accepted=True, ended=False):
    return {"acknowledged": accepted, "reason": reason,
            "status": {"elapsed_seconds": clock, "mission_ended": ended}}


class ScriptedMailbox:
    def __init__(self, *replies):
        self.replies = iter(replies)
        self.calls = []

    def request(self, op, **params):
        self.calls.append((op, params))
        return next(self.replies)


class MailboxTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        root = Path(folder.name)
        (root / "in").mkdir()
        (root / "out").mkdir()
        self.message_id = uuid4()
        self.request = root / "in" / (self.message_id.hex + ".json")
        self.reply = root / "out" / self.request.name
        identity = dict(profile=PROFILE, run_id=uuid4().hex)
        hello = dict(identity, product="SeaPwrLab", batch_mode=True)
        (root / "hello.json").write_text(json.dumps(hello), encoding="utf-8")
        self.mailbox = Mailbox(root, identity["run_id"])
        receipt = dict(identity, id=self.message_id.hex, ok=True, data={"acknowledged": True})
        self.reply.write_text(json.dumps(receipt), encoding="utf-8-sig")

    def test_legacy_headless_handshake_and_explicit_spectator(self):
        self.assertFalse(self.mailbox.spectator)
        root, run_id = self.mailbox.path, self.mailbox.run_id
        with self.assertRaisesRegex(ValueError, "display mode"):
            Mailbox(root, run_id, spectator=True)
        hello = dict(profile=PROFILE, run_id=run_id, product="SeaPwrLab", batch_mode=False, spectator=True)
        (root / "hello.json").write_text(json.dumps(hello), encoding="utf-8")
        self.assertTrue(Mailbox(root, run_id, spectator=True).spectator)
        with self.assertRaisesRegex(ValueError, "display mode"):
            Mailbox(root, run_id)

    def test_handshake_checks_both_display_flags_independently(self):
        root, run_id = self.mailbox.path, self.mailbox.run_id
        for requested in (True, False):
            for flag in ("batch_mode", "spectator"):
                with self.subTest(requested=requested, mismatch=flag):
                    hello = dict(profile=PROFILE, run_id=run_id, product="SeaPwrLab",
                                 batch_mode=not requested, spectator=requested)
                    hello[flag] = not hello[flag]
                    (root / "hello.json").write_text(json.dumps(hello), encoding="utf-8")
                    with self.assertRaisesRegex(ValueError, "display mode"):
                        Mailbox(root, run_id, spectator=requested)

    def request_with_locked_reply(self, failures):
        original_open = Path.open
        self.reply_opens = 0

        def locked_open(path, *args, **kwargs):
            if path == self.reply:
                self.reply_opens += 1
                if self.reply_opens <= failures:
                    raise PermissionError("Windows sharing violation")
            return original_open(path, *args, **kwargs)

        with patch("runner.uuid.uuid4", return_value=self.message_id) as new_id, \
                patch("runner.time.sleep") as sleep, patch.object(Path, "open", locked_open), \
                patch.object(Path, "replace", autospec=True, side_effect=Path.replace) as publish:
            try:
                return self.mailbox.request("ack", timeout=0)
            finally:
                # Retrying a click instead of its read could dismiss the next dialog.
                new_id.assert_called_once()
                publish.assert_called_once_with(self.request.with_suffix(".tmp"), self.request)
                self.assertEqual(sleep.call_count, self.reply_opens - 1)

    def test_temporary_reply_lock_reuses_original_receipt_without_replaying_request(self):
        self.assertEqual(self.request_with_locked_reply(2), {"acknowledged": True})
        self.assertEqual(self.reply_opens, 3)
        self.assertTrue(self.reply.is_file())
        self.assertFalse(self.request.exists())

    def test_persistent_reply_lock_is_bounded_and_keeps_evidence(self):
        with self.assertRaisesRegex(PermissionError, "sharing violation"):
            self.request_with_locked_reply(100)
        self.assertEqual(self.reply_opens, 8)
        self.assertTrue(self.request.is_file())
        self.assertTrue(self.reply.is_file())


class ScenarioClockTests(unittest.TestCase):
    def observe(self, mailbox, opt_in=True):
        return advance(mailbox, {"elapsed_seconds": 10}, 5, 5, 1, ack_messages=opt_in)

    def test_partial_step_and_ack_count_toward_original_target(self):
        game = ScriptedMailbox(step("message_pause", 12), ack("native_message", 12.25),
                               step("target_reached", 15.125))
        events = list(self.observe(game))
        self.assertEqual([event["op"] for event in events], ["step", "ack", "step"])
        self.assertEqual([body["seconds"] for op, body in game.calls if op == "step"], [5, 2.75])

    def test_default_leaves_message_paused(self):
        game = ScriptedMailbox(step("message_pause", 11))
        with self.assertRaisesRegex(RuntimeError, "message_pause"):
            list(self.observe(game, opt_in=False))
        self.assertEqual(len(game.calls), 1)

    @staticmethod
    def status(t, rate, finished=False, message=False):
        return {"phase": "mission", "elapsed_seconds": t, "speed": rate, "paused": rate == 0,
                "spectator_finished": finished, "message_paused": message}

    def watch(self, game, stop=None):
        game.spectator = True
        if stop is None:
            stop = Mock()
            stop.wait.return_value = stop.is_set.return_value = False
        return list(observe_spectator(game, {"elapsed_seconds": 0}, 200, stop))

    def test_player_controls_all_speeds_and_long_pauses_without_more_steps(self):
        game = ScriptedMailbox(self.status(0, 1), self.status(1, 0.1), self.status(2, 0.5),
                               *([self.status(4, 0)] * 160), self.status(5, 5),
                               self.status(33, 20), self.status(200, 0, finished=True))
        events = self.watch(game)
        self.assertEqual(game.calls[0], ("spectate", {"seconds": 200}))
        self.assertTrue(all(op == "status" for op, _ in game.calls[1:]))
        self.assertEqual([s["data"]["status"]["speed"] for s in events], [1, 0.1, 0.5, 0, 5, 20, 0])
        self.assertFalse(game.viewer_paused)

    def test_leaving_paused_mission_clears_viewer_flag_and_stops(self):
        game = ScriptedMailbox(self.status(12, 0), dict(phase="menu"))
        with self.assertRaisesRegex(RuntimeError, "left the mission"):
            self.watch(game)
        self.assertFalse(game.viewer_paused)
        self.assertEqual([op for op, _ in game.calls], ["spectate", "status"])

    def test_pause_can_be_cancelled_without_waking_the_game(self):
        game = ScriptedMailbox(self.status(5, 0))
        stop = Mock()
        stop.is_set.return_value = False
        stop.wait.side_effect = lambda _: game.viewer_paused
        self.watch(game, stop)
        self.assertEqual(len(game.calls), 1)
        self.assertFalse(game.viewer_paused)

    def test_interactive_message_choices_are_left_to_player(self):
        modal = self.status(5, 0, message=True)
        game = ScriptedMailbox(modal, {"acknowledged": False, "reason": "choice_required", "status": modal},
                               modal, self.status(6, 10), self.status(200, 0, finished=True))
        self.watch(game)
        self.assertEqual([op for op, _ in game.calls], ["spectate", "ack", "status", "status", "status"])

    def test_spectator_clock_preserves_results_and_rejects_invalid_time(self):
        for bad in (self.status(5, -1), self.status(5, float("inf")), self.status(1, 1)):
            with self.assertRaisesRegex(RuntimeError, "Invalid spectator clock"):
                self.watch(ScriptedMailbox(self.status(4, 1), bad))
        winner = dict(self.status(10, 0), mission_status="Victory")
        self.assertEqual(self.watch(ScriptedMailbox(winner))[-1]["data"]["status"], winner)

    def test_headless_pause_still_stops_without_polling(self):
        game = ScriptedMailbox(step("paused", 12))
        with self.assertRaisesRegex(RuntimeError, "Simulation stopped: paused"):
            list(self.observe(game))
        self.assertEqual(len(game.calls), 1)

    def test_notice_at_or_after_target_is_left_for_the_next_observation(self):
        for clock in (15, 15.25):
            for opt_in in (True, False):
                with self.subTest(clock=clock, opt_in=opt_in):
                    game = ScriptedMailbox(step("message_pause", clock))
                    self.assertEqual([event["op"] for event in self.observe(game, opt_in)], ["step"])
                    self.assertEqual(len(game.calls), 1)

    def test_repeated_notices_without_clock_progress_are_bounded(self):
        game = ScriptedMailbox(*([step("message_pause", 10), ack("message_flags", 10)]
                                 * MAX_ACKS_WITHOUT_PROGRESS), step("message_pause", 10))
        with self.assertRaisesRegex(RuntimeError, "without clock progress"):
            list(self.observe(game))
        self.assertEqual(sum(op == "ack" for op, _ in game.calls), MAX_ACKS_WITHOUT_PROGRESS)

    def test_mission_end_prevents_another_step(self):
        game = ScriptedMailbox(step("message_pause", 11),
                               ack("mission_ended", 11, accepted=False, ended=True))
        self.assertEqual([event["op"] for event in self.observe(game)], ["step", "ack"])
        game = ScriptedMailbox(step("mission_ended", 11))
        self.assertEqual([event["op"] for event in self.observe(game)], ["step"])

    def test_initial_result_leaves_the_game_untouched(self):
        for state in ({"mission_status": "Victory"}, {"mission_status": "Defeat"}, {"mission_ended": True}):
            with self.subTest(state=state):
                game = ScriptedMailbox()
                events = list(advance(game, {"elapsed_seconds": 10, **state}, 5, 5, 1))
                self.assertEqual(events, [])
                self.assertEqual(game.calls, [])

    def test_result_before_end_flag_prevents_acknowledgement_or_resume(self):
        for outcome in ("Victory", "Defeat"):
            for reason in ("message_pause", "target_reached", "mission_result"):
                with self.subTest(outcome=outcome, reason=reason):
                    receipt = step(reason, 11)
                    receipt["status"].update(mission_ended=False, mission_status=outcome)
                    game = ScriptedMailbox(receipt)
                    self.assertEqual(list(self.observe(game)), [{"op": "step", "data": receipt}])
                    self.assertEqual(len(game.calls), 1)

    def test_result_during_acknowledgement_stops_the_run(self):
        receipt = ack("mission_result", 11, accepted=False)
        receipt["status"]["mission_status"] = "Victory"
        game = ScriptedMailbox(step("message_pause", 11), receipt)
        self.assertEqual([event["op"] for event in self.observe(game)], ["step", "ack"])

    def test_speed_is_preserved_when_resuming_after_notice(self):
        self.assertEqual(SPEEDS, (1, 2, 3, 5, 10, 20, 30, 50, 100))
        for speed in SPEEDS:
            with self.subTest(speed=speed):
                game = ScriptedMailbox(step("message_pause", 12), ack("native_message", 12),
                                       step("target_reached", 15))
                list(advance(game, {"elapsed_seconds": 10}, 5, 5, speed, ack_messages=True))
                self.assertEqual([body["speed"] for op, body in game.calls if op == "step"], [speed, speed])

    def test_invalid_clocks_and_false_progress_stop_the_run(self):
        for clock in (float("nan"), float("inf")):
            with self.assertRaisesRegex(RuntimeError, "initial game clock"):
                list(advance(ScriptedMailbox(), {"elapsed_seconds": clock}, 5, 5, 1))
        for clock in (9, 10, float("nan"), float("inf")):
            with self.subTest(clock=clock), self.assertRaisesRegex(RuntimeError, "clock"):
                list(self.observe(ScriptedMailbox(step("target_reached", clock))))
        game = ScriptedMailbox(step("message_pause", 12), ack("native_message", 11))
        with self.assertRaisesRegex(RuntimeError, "backwards on acknowledgement"):
            list(self.observe(game))

    def test_multi_action_prompt_stops_the_run(self):
        game = ScriptedMailbox(step("message_pause", 11), ack("choice_required", 11, accepted=False))
        with self.assertRaisesRegex(RuntimeError, "choice_required"):
            list(self.observe(game))
        self.assertEqual([op for op, _ in game.calls], ["step", "ack"])


if __name__ == "__main__":
    unittest.main()
