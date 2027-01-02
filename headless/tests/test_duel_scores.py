"""Scoring uses only synthetic test fixtures here. No provider sessions or live game."""
import json
from pathlib import Path
import tempfile
import unittest
import uuid

from duel_clients import ASTRA, HELIUM, NEON, ORCHESTRATOR
from duel_scores import BUILD_KEYS, scoreboard


class ScoreTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.lab = Path(temp.name).resolve()

    def trial(self, *, swap=False, seed=1982, expected="player", result="Victory",
              state="mission_result", confirmed=True, clock=True, broker=True, build="a", model=ORCHESTRATOR,
              interactive=False):
        folder = self.lab / "runs" / uuid.uuid4().hex
        folder.mkdir(parents=True)
        seat = {"received": 2, "model_confirmed": True, "statuses": {"accepted": 1}, "submitted_orders": 1}
        single = dict(seat, model=ASTRA, instances=1)
        team = dict(seat, model=model, planner=NEON, executor=HELIUM,
                    explicit_helium_turns=2, explicit_helium_confirmed=confirmed)
        data = {"run_id": folder.name, "mode": "live", "scenario": "Fixture.ini", "seed": seed, "speed": 1,
                "build": dict.fromkeys(BUILD_KEYS, build), "state": state, "winner": expected, "swapped": swap,
                "review_interval_s": 60, "limit_s": 10800, "native": {"mission_status": result, "elapsed_seconds": 150},
                "seats": {"player": team if swap else single, "opponent": single if swap else team}}
        if interactive:
            data.update(clock_mode="interactive", spectator=True)
        (folder / "duel.json").write_text(json.dumps(data))
        data["clock_verified"] = clock
        data["broker_verified"] = broker
        for record in data["seats"].values():
            record.update(trace={"losses": []}, median_response_s=2)
        (folder / "debrief.json").write_text(json.dumps(data))
        return folder

    def test_no_wins_from_stops_missing_evidence_or_wrong_model(self):
        self.trial(state="error")
        self.trial(state="time_limit", result="InProgress", expected=None)
        self.trial(expected="opponent", result="Victory")
        self.trial(confirmed=False)
        self.trial(clock=False)
        self.trial(broker=False)
        self.trial(model="gemini-pro-orchestrator")
        self.trial(state="running")
        self.trial(state="scripted_verified")
        self.trial().joinpath("debrief.json").unlink()
        board = scoreboard(self.lab)
        self.assertEqual(board["wins"]["live"], {})
        self.assertEqual(board["counts"], {"time_limit": 1, "interrupted": 1, "unverified": 6, "unfinished": 2})
        self.assertEqual(board["matched_blocks"], [])

    def test_winner_changes_model_when_roles_swapped(self):
        a = self.trial()
        b = self.trial(swap=True)
        board = scoreboard(self.lab)
        self.assertEqual(board["wins"]["live"], {"codex": 1, "antigravity": 1})
        self.assertEqual(board["matched_blocks"][0]["normal"], [a.name])
        self.assertEqual(board["matched_blocks"][0]["swapped"], [b.name])
        self.trial(result="Defeat", expected="opponent")
        self.assertEqual(scoreboard(self.lab)["matched_blocks"], [])

    def test_do_not_pair_different_seeds_or_builds(self):
        self.trial()
        self.trial(swap=True, build="b")
        self.trial(swap=True, seed=2026)
        self.assertEqual(scoreboard(self.lab)["matched_blocks"], [])

    def test_interactive_runs_have_native_results_but_no_benchmark_wins_or_pairs(self):
        self.trial()
        # Even a stale debrief claiming clock verification must not admit a
        # player-controlled run to a matched block with the fixed-speed game.
        self.trial(interactive=True, swap=True, clock=True)
        self.trial(interactive=True, result="Defeat", expected="opponent", clock=False)
        self.trial(interactive=True, result="InProgress", expected=None, state="time_limit")
        board = scoreboard(self.lab)
        self.assertEqual(board["counts"], {"decided": 1, "interactive": 3})
        self.assertEqual(board["wins"]["live"], {"codex": 1})
        self.assertEqual(board["matched_blocks"], [])
        watched = [m for m in board["matches"] if m["state"] == "interactive"]
        self.assertCountEqual([m["outcome"] for m in watched], ["player won", "opponent won", "time limit"])
        self.assertFalse(any(m["clock_verified"] for m in watched))

    def test_debrief_must_agree_with_referee_clock_mode(self):
        path = self.trial() / "debrief.json"
        data = json.loads(path.read_text())
        data["clock_mode"] = "interactive"
        path.write_text(json.dumps(data))
        self.assertEqual(scoreboard(self.lab)["counts"], {"unverified": 1})


if __name__ == "__main__":
    unittest.main()
