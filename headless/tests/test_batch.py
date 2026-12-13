import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import batch
from batch import RetryableError, reconcile, reopen_last, run_batch
from campaign_results import BASE, MAIN


def event(index, grade="Victory", lost=0, score=50):
    flags = f"[Mission{index}]\nIsComplete=True\nIsUnlocked=True\n"
    if grade is None:
        return flags
    return flags + f"""[Mission_{index}_TaskForceDebrief]
MissionResult={grade}
MissionScore={score}
CivilianPenalty=0
CivilianCampaignPointPenalty=0
LossCount=1
LossRows=test|name|Vessel|{lost}|True|False
"""


def append(path, text):
    with path.open("a", encoding="utf-8") as stream:
        stream.write(text)
    return path


class BatchTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.start = self.root / "campaign.ini"
        self.start.write_text(f"[File]\nBase={BASE}\n" + event(1, None) + event(2, None), encoding="utf-8")
        self.output = self.root / "runs"

    def run_trials(self, play, **options):
        result = run_batch(self.start, self.output, play, **options)
        self.assertEqual(json.loads((self.output / "manifest.json").read_text(encoding="utf-8")), result)
        self.assertEqual((self.output / result["checkpoint"]).read_bytes(),
                         (self.output / "best.sav").read_bytes())
        return result

    def test_uk05_retains_objective_credit_over_a_higher_score(self):
        append(self.start, "".join(event(i) for i in MAIN if i < 18))

        def play(path, index, attempt):
            self.assertEqual(index, 18)
            return append(path, event(index, "DecisiveVictory", score=1000 // attempt) +
                          "[CampaignVariables]\nUK05SoundCleared=True,0,\n" +
                          f"UK_SanLuisSunk={attempt == 2},0,\n")

        state = self.run_trials(play, through=18, attempts=3, stop_on_perfect=True)
        self.assertEqual(len(state["attempts"]), 2)
        self.assertTrue(state["result"]["uk05_san_luis_sunk"])
        self.assertTrue(state["result"]["uk05_sound_cleared"])
        self.assertEqual(state["result"]["score"], 500)

    def test_ranks_independent_trials_then_reuses_selected_checkpoint(self):
        calls = []
        original = self.start.read_bytes()

        def play(path, index, attempt):
            calls.append((index, attempt))
            if index == 3:
                self.assertEqual(path.read_bytes(), original)
                return append(path, event(3, lost=2 - attempt, score=999 // attempt))
            self.assertIn("MissionScore=499", path.read_text())
            return append(path, event(4, None) + event(5, None) + event(6))

        first = self.run_trials(play, through=3)
        self.assertEqual(first["status"], "complete")
        self.assertEqual(first["result"]["losses"]["ship"], 0)
        self.assertTrue(first["attempts"][1]["selected"])
        (self.output / "best.sav").write_text("stale")
        state = self.run_trials(play, through=6, start_index=6)
        self.assertEqual(self.run_trials(self.fail, through=6), state)
        self.assertEqual(calls, [(3, 1), (3, 2), (6, 1), (6, 2)])
        self.assertEqual(state["result"]["completed"], [1, 2, 3, 4, 5, 6])
        self.assertEqual(self.start.read_bytes(), original)
        self.assertEqual(len({entry["save"] for entry in state["attempts"]}), 4)

    def test_setback_permitted_only_after_search_for_win(self):
        def play(path, index, attempt):
            grade = "Victory" if index == 3 and attempt == 2 else "CompleteDefeat"
            return append(path, event(index, grade))

        state = self.run_trials(play, through=6)
        self.assertEqual(state["status"], "blocked")
        self.assertEqual(state["result"]["result"], "Victory")
        self.assertEqual([e["state"] for e in state["attempts"]], ["eligible"] * 2 + ["rejected"] * 2)
        self.assertEqual(self.run_trials(self.fail, through=6), state)

    def test_reopen_first_reuses_original_checkpoint_and_prior_best(self):
        def play(path, index, attempt):
            self.assertEqual(path.read_bytes(), self.start.read_bytes())
            return append(path, event(index, lost=attempt - 1))

        state = self.run_trials(play, through=3)
        reopened = reopen_last(self.output)
        self.assertEqual(reopened["status"], "ready")
        self.assertEqual(reopened["checkpoint"], "start.sav")
        self.assertEqual((self.output / "best.sav").read_bytes(), self.start.read_bytes())
        self.assertTrue(all(not e.get("selected") for e in reopened["attempts"]))
        with self.assertRaises(ValueError):
            reopen_last(self.output)
        extended = self.run_trials(play, through=3, attempts=3)
        self.assertEqual(extended["checkpoint"], state["checkpoint"])
        self.assertEqual(extended["attempts"][:2], state["attempts"])
        self.assertEqual(extended["attempts"][-1]["attempt"], 3)

    def test_reopen_second_restores_previous_result_and_allows_new_winner(self):
        state = self.run_trials(lambda p, i, a: append(p, event(i, lost=2)), through=6, attempts=1)
        earlier, latest = state["attempts"]
        reopened = reopen_last(self.output)
        self.assertEqual(reopened["result"], earlier["result"])
        self.assertEqual(reopened["sha256"], earlier["sha256"])
        self.assertEqual(reopened["checkpoint"], earlier["save"])
        self.assertEqual((self.output / "best.sav").read_bytes(), (self.output / earlier["save"]).read_bytes())
        self.assertTrue(reopened["attempts"][0]["selected"])
        self.assertFalse(reopened["attempts"][1].get("selected"))
        extended = self.run_trials(lambda p, i, a: append(p, event(i)), through=6)
        self.assertEqual([e["index"] for e in extended["attempts"]], [3, 6, 6])
        self.assertTrue(extended["attempts"][-1]["selected"])
        self.assertTrue((self.output / latest["save"]).exists())

    def test_reopen_refuses_to_invalidate_later_attempts(self):
        def play(path, index, attempt):
            return append(path, event(index, "Victory" if index == 3 else "Defeat"))

        self.assertEqual(self.run_trials(play, through=6)["status"], "blocked")
        with self.assertRaises(ValueError):
            reopen_last(self.output)
        shortened = self.run_trials(self.fail, through=3)
        with self.assertRaisesRegex(ValueError, "later attempt"):
            reopen_last(self.output)
        self.assertEqual(self.run_trials(self.fail, through=3), shortened)

    def test_reopen_refuses_epilogue_and_rolls_back_failed_mirror(self):
        state = self.run_trials(lambda p, i, a: append(p, event(i)), attempts=1)
        write = batch._write

        def fail_mirror(path, data):
            if path.name == "best.sav":
                raise PermissionError("file busy")
            return write(path, data)

        with patch("batch._write", fail_mirror), self.assertRaises(PermissionError):
            reopen_last(self.output)
        self.assertEqual(json.loads((self.output / "manifest.json").read_bytes()), state)
        finished = self.run_trials(self.fail, finish=lambda p, i, a: append(p, event(i, None)))
        with self.assertRaisesRegex(ValueError, "epilogue"):
            reopen_last(self.output)
        self.assertEqual(self.run_trials(self.fail, finish=self.fail), finished)

    def test_all_mandatory_events_and_resumable_epilogue(self):
        def play(path, index, attempt):
            grade = "MinorDefeat" if index in (3, 18) else "Victory"
            return append(path, event(index, grade))

        state = self.run_trials(play, attempts=1)
        self.assertEqual([e["index"] for e in state["attempts"]], list(MAIN))
        self.assertTrue(state["result"]["combat_complete"])
        self.assertFalse(state["result"]["full_campaign"])
        victory = (self.output / state["checkpoint"]).read_bytes()

        def close(path, index, attempt):
            self.assertEqual(index, 26)
            self.assertEqual(path.read_bytes(), victory)
            return append(path, "".join(event(i, None) for i in (26, 27, 28)))

        finished = self.run_trials(self.fail, finish=close)
        self.assertEqual(finished["status"], "complete")
        self.assertTrue(finished["result"]["full_campaign"])
        self.assertEqual((self.output / state["checkpoint"]).read_bytes(), victory)
        self.assertEqual(self.run_trials(self.fail, finish=self.fail), finished)

    def test_uk08_defeat_never_starts_epilogue(self):
        append(self.start, "".join(event(i) for i in MAIN[:-1]))
        state = self.run_trials(lambda p, i, a: append(p, event(i, "Defeat")), finish=self.fail)
        self.assertEqual(state["status"], "blocked")
        self.assertEqual([e["index"] for e in state["attempts"]], [25, 25])
        self.assertEqual(state["checkpoint"], "start.sav")

    def test_existing_completed_uk08_without_win_cannot_enter_epilogue(self):
        append(self.start, "".join(event(i) for i in MAIN[:-1]) + event(25, "Defeat"))
        state = self.run_trials(self.fail, finish=self.fail)
        self.assertEqual(state["status"], "blocked")
        self.assertEqual(state["attempts"], [])

    def test_conflicting_batch_cannot_share_a_live_manifest(self):
        def play(path, index, attempt):
            with self.assertRaisesRegex(RuntimeError, "Cannot lock"):
                self.run_trials(self.fail, through=3)
            return append(path, event(index))

        state = self.run_trials(play, through=3, attempts=1)
        self.assertEqual(state["status"], "complete")

    def test_interrupt_keeps_candidate_and_never_replays_until_reconciled(self):
        def play(path, index, attempt):
            if attempt == 1:
                return append(path, event(index, lost=1))
            raise TimeoutError("Save acknowledgement was lost")

        interrupted = self.run_trials(play, through=3)
        self.assertEqual(interrupted["status"], "unknown")
        self.assertIn("TimeoutError", interrupted["attempts"][-1]["error"])
        self.assertEqual(self.run_trials(self.fail, through=3), interrupted)
        recovered = self.root / "recovered.sav"
        recovered.write_bytes(self.start.read_bytes())
        append(recovered, event(3, lost=0))
        reconcile(self.output, candidate=recovered)
        state = self.run_trials(self.fail, through=3)
        self.assertEqual(state["status"], "complete")
        self.assertEqual(len(state["attempts"]), 2)
        self.assertTrue(state["attempts"][1]["selected"])
        self.assertEqual(state["result"]["losses"]["ship"], 0)

    def test_ctrl_c_requires_explicit_reconciliation(self):
        def interrupted(*args):
            raise KeyboardInterrupt()

        with self.assertRaises(KeyboardInterrupt):
            self.run_trials(interrupted, through=3)
        self.assertEqual(self.run_trials(self.fail, through=3)["status"], "unknown")
        reconcile(self.output, confirm_no_write=True)
        state = self.run_trials(lambda p, i, a: append(p, event(i)), through=3)
        self.assertEqual(state["status"], "complete")
        self.assertEqual([e["attempt"] for e in state["attempts"]], [1, 2])

    def test_unreadable_candidate_blocks_and_survives_recovery(self):
        def play(path, index, attempt):
            path.write_bytes(b"partial")
            return path

        state = self.run_trials(play, through=3)
        self.assertEqual(state["status"], "unknown")
        self.assertEqual(len(state["attempts"]), 1)
        original = self.output / state["attempts"][0]["save"]
        recovered = self.root / "fixed.sav"
        recovered.write_bytes(self.start.read_bytes())
        reconcile(self.output, candidate=append(recovered, event(3)))
        self.assertEqual(self.run_trials(self.fail, through=3, attempts=1)["status"], "complete")
        self.assertEqual(original.read_bytes(), b"partial")

    def test_confirmed_failures_are_bounded_and_can_extend_budget(self):
        def play(path, index, attempt):
            if attempt <= 2:
                raise RetryableError("Confirmed timeout and safe exit")
            return append(path, event(index))

        state = self.run_trials(play, through=3)
        self.assertEqual(state["status"], "blocked")
        self.assertEqual([e["state"] for e in state["attempts"]], ["retryable"] * 2)
        resumed = self.run_trials(play, through=3, attempts=3)
        self.assertEqual(resumed["status"], "complete")
        self.assertEqual(len(resumed["attempts"]), 3)

    def test_stops_only_on_verified_zero_loss_decisive_win(self):
        def play(path, index, attempt):
            body = event(index, "DecisiveVictory")
            if attempt == 1:
                body = body.replace("LossCount=1", "LossCount=2")
            return append(path, body)

        state = self.run_trials(play, through=3, attempts=4, stop_on_perfect=True)
        self.assertEqual(len(state["attempts"]), 2)
        self.assertTrue(state["attempts"][-1]["selected"])

    def test_rejects_missing_progress_and_wrong_checkpoint(self):
        def play(path, index, attempt):
            if attempt == 1:
                return path
            if attempt == 2:
                return append(path, event(index) + event(6))
            path.write_text(f"[File]\nBase={BASE}\n" + event(index), encoding="utf-8")
            return path

        state = self.run_trials(play, through=3, attempts=3)
        self.assertEqual(state["status"], "blocked")
        self.assertTrue(all(e["state"] == "rejected" for e in state["attempts"]))
        self.assertEqual(state["checkpoint"], "start.sav")

    def test_tampered_checkpoint_and_changed_start_never_run(self):
        state = self.run_trials(lambda p, i, a: append(p, event(i)), through=3, attempts=1)
        append(self.output / state["checkpoint"], "# changed\n")
        with self.assertRaisesRegex(ValueError, "changed"):
            self.run_trials(self.fail, through=6)
        append(self.start, "# changed\n")
        with self.assertRaisesRegex(ValueError, "changed"):
            self.run_trials(self.fail, through=6)

    def test_bad_options_do_not_run(self):
        for options in (dict(attempts=0), dict(start_index=6), dict(through=7),
                        dict(start_index=12, through=3)):
            with self.subTest(options=options), self.assertRaises(ValueError):
                self.run_trials(self.fail, **options)

    def test_cli_external_callback_can_report_retryable_failure(self):
        script = Path(__file__).resolve().parents[1] / "batch.py"
        (self.root / "callback.py").write_text(
            "from batch import RetryableError\n"
            "def play(path, index, attempt):\n"
            "    raise RetryableError('safe exit')\n", encoding="utf-8")
        process = subprocess.run([sys.executable, "-B", str(script), str(self.start), str(self.output),
                                  "--through", "3", "--play", "callback:play"],
                                 env={**os.environ, "PYTHONPATH": str(self.root)}, capture_output=True, text=True)
        self.assertEqual(process.returncode, 2, process.stderr)
        state = json.loads(process.stdout)
        self.assertEqual(state["status"], "blocked")
        self.assertEqual(len(state["attempts"]), 2)


if __name__ == "__main__":
    unittest.main()
