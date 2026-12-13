"""Exercise the report with synthetic campaign saves and a real batch manifest."""

import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from batch import RetryableError, reopen_last, run_batch
from campaign_report import report
from campaign_results import BASE, MAIN


def append(path, text):
    with path.open("a", encoding="utf-8") as stream:
        stream.write(text)
    return path


def event(index, grade="Victory", score=90, losses=(0, 0, 0), complete=True):
    text = f"[Mission{index}]\nIsComplete={complete}\nIsUnlocked=True\n"
    if not grade:
        return text
    text += f"[Mission_{index}_TaskForceDebrief]\nMissionResult={grade}\nMissionScore={score}\n"
    if losses is not None:
        rows = [f"id|unit|{kind}|{count}|True|False" for kind, count in
                zip(("Vessel", "Aircraft", "Helicopter"), losses) if count]
        text += f"LossCount={len(rows)}\nLossRows={'~'.join(rows)}\n"
    return text


def win(path, index, attempt):
    return append(path, event(index))


class CampaignReportTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.start = self.root / "campaign.ini"
        self.start.write_text(f"[File]\nBase={BASE}\n", encoding="utf-8")
        self.output = self.root / "batch results"
        self.manifest = self.output / "manifest.json"

    def batch(self, play=win, **options):
        return run_batch(self.start, self.output, play, **options)

    def test_uses_selected_saves_instead_of_mirror_and_cached_scores(self):
        def play(path, index, attempt):
            if attempt == 1:
                return append(path, event(index, score=999, losses=(2, 0, 0)))
            return append(path, event(index, score=75, losses=(1, 3, 2)) +
                          "[PersistentData]\nTaskForceCommanderTotalScore=850\n")

        state = self.batch(play, through=6)
        state["result"]["full_campaign"] = True
        state["result"]["campaign_score"] = 123456
        state["attempts"][1]["result"]["score"] = 987654
        self.manifest.write_text(json.dumps(state), encoding="utf-8")
        (self.output / "best.sav").write_text("stale", encoding="utf-8")
        (self.output / "03-001.sav").unlink()  # A discarded candidate can be archived.
        text = report(self.manifest)
        self.assertIn("| UK01 | Victory | 75 | 1 | 3 | 2 | 2 | `03-002.sav` |", text)
        self.assertIn("| UK02 | Victory | 75 | 1 | 3 | 2 | 2 | `06-002.sav` |", text)
        self.assertIn("| **Task force** | - | - | 2 | 6 | 4 | - | - |", text)
        self.assertIn("**Campaign score** 850", text)
        self.assertIn("**Main missions completed** 2/8", text)
        self.assertIn("**Combat complete** no", text)
        self.assertIn("**Full campaign** no", text)
        self.assertNotIn(str(self.root), text)

    def test_actual_defeat_draw_incomplete_and_interrupted_attempts_are_distinct(self):
        def play(path, index, attempt):
            if index == 3:
                return win(path, index, attempt)
            if attempt == 1:
                return append(path, event(index, "MinorDefeat", complete=False))
            if attempt == 2:
                return append(path, event(index, "Draw"))
            if attempt == 3:
                return append(path, event(index, None, complete=False))
            if attempt == 4:
                raise RetryableError("Stopped safely")
            raise TimeoutError("private detail hidden from report")

        self.batch(play, through=6, attempts=5)
        text = report(self.manifest)
        self.assertIn("Batch status `unknown`", text)
        self.assertIn("| UK02 | No selection | - | - | - | - | 0 | - |", text)
        self.assertIn("| UK02 | 1 | 1 | 1 | 1 | 1 |", text)
        self.assertNotIn("private detail", text)

    def test_accepted_setback_is_reported_as_a_defeat_with_unknown_losses(self):
        self.batch(lambda p, i, a: append(p, event(i, "MinorDefeat", -5, None)), through=3, attempts=1)
        text = report(self.manifest)
        self.assertIn("| UK01 | MinorDefeat | -5 | ? | ? | ? | 1 | `03-001.sav` |", text)
        self.assertIn("| **Task force** | - | - | ? | ? | ? | - | - |", text)
        self.assertIn("| UK01 | 1 | 0 | 0 | 0 | 0 |", text)
        self.assertIn("**Campaign score** ?", text)

    def test_allied_flags_distinguish_a_negative_flag_from_a_missing_flag(self):
        append(self.start, """[CampaignVariables]
UK_AmphibiousShipsLost=False,2,
UK_Lift1Lost=True,0,
UK_Lift3Lost=True,0,
UK_Lift5Lost=False,0,
UK_FortAustinSunk=False,0,
UK_ConveyorLost=True,0,
UK08Completed=True,0,
""")
        self.batch(through=3, attempts=1)
        text = report(self.manifest)
        self.assertIn("| 2 | 2 set, 8 unknown | ? | no | yes | ? |", text)
        self.assertIn("**Combat complete** no", text)
        self.assertIn("**Full campaign** no", text)

    def test_grouped_debrief_rows_and_separate_allied_records_are_not_added_together(self):
        def play(path, index, attempt):
            records = f"""[PersistentData]
TaskForceCommanderTotalLosses={1 if index == 3 else 2}
[Mission_{index}_SA_UK_TestTransport]
IsDestroyed=True
[Mission_{index}_SA_UK_StillAfloat]
IsDestroyed=False
[Mission_{index}_SA_UK_StillAfloatPowerSystem1]
IsDestroyed=True
[Mission_25_SA_UK_Unplayed]
IsDestroyed=True
[CampaignVariables]
UK_AmphibiousShipsLost=False,1,
UK_Lift1Lost=True,0,
"""
            return append(path, event(index, losses=(0, 2, 0)) + records)

        self.batch(play, through=6, attempts=1)
        text = report(self.manifest)
        self.assertIn("| **Task force** | - | - | 0 | 4 | 0 | - | - |", text)
        self.assertIn("commander loss counter (2)", text)
        self.assertIn("**4 units lost**", text)
        self.assertEqual(text.count("Test Transport"), 1)
        self.assertIn("Test Transport (UK01)", text)
        self.assertNotIn("Still Afloat", text)
        self.assertNotIn("Unplayed", text)

    def test_unrelated_commander_counter_is_not_inferred_to_be_a_row_count(self):
        append(self.start, "[PersistentData]\nTaskForceCommanderTotalLosses=99\n")
        self.batch(lambda p, i, a: append(p, event(i, losses=(0, 0, 2))), through=3, attempts=1)
        text = report(self.manifest)
        self.assertIn("| **Task force** | - | - | 0 | 0 | 2 | - | - |", text)
        self.assertNotIn("matches the number of debrief rows", text)

    def test_inherited_results_and_epilogue_are_verified_separately(self):
        append(self.start, "".join(event(i) for i in MAIN[:-1]))
        self.batch(attempts=1)
        text = report(self.manifest)
        self.assertIn("**Combat complete** yes", text)
        self.assertIn("**San Luis sunk** ? | **Sound cleared** ?", text)
        self.assertIn("**Full campaign** no", text)
        self.assertIn("| UK01 | Victory | 90 | 0 | 0 | 0 | 0 | `start.sav` |", text)
        self.batch(self.fail, finish=lambda p, i, a: append(p, "".join(event(j, None) for j in (26, 27, 28))))
        text = report(self.manifest)
        self.assertIn("**Closing events** 3/3", text)
        self.assertIn("**Full campaign** yes", text)
        self.assertIn("**Checkpoint** `26-001.sav`", text)
        self.assertIn("| UK08 | Victory | 90 | 0 | 0 | 0 | 1 | `25-001.sav` |", text)

    def test_reopened_stage_keeps_its_candidates_without_claiming_selection(self):
        self.batch(through=3)
        reopen_last(self.output)
        text = report(self.manifest)
        self.assertIn("| UK01 | No selection | - | - | - | - | 2 | - |", text)
        self.assertIn("**Checkpoint** `start.sav`", text)
        self.assertIn("**Main missions completed** 0/8", text)

    def test_modified_earlier_save_or_disconnected_chain_cannot_certify_results(self):
        state = self.batch(through=6, attempts=1)
        state["attempts"][1]["source"] = "start.sav"
        self.manifest.write_text(json.dumps(state), encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "chain"):
            report(self.manifest)
        append(self.output / "03-001.sav", "# altered\n")
        with self.assertRaisesRegex(ValueError, "verify"):
            report(self.manifest)

    def test_never_follows_a_candidate_path_outside_the_batch(self):
        state = self.batch(through=3, attempts=1)
        state["attempts"][0]["save"] = state["checkpoint"] = "../unrelated.sav"
        self.manifest.write_text(json.dumps(state), encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "chain"):
            report(self.manifest)

    def test_cli_stdout_matches_markdown_file_and_cannot_overwrite_the_manifest(self):
        self.batch(through=3)
        before = self.manifest.read_bytes()
        target = self.root / "local report.md"
        script = Path(__file__).resolve().parents[1] / "campaign_report.py"
        args = [sys.executable, "-B", str(script), str(self.manifest)]
        text = subprocess.check_output(args, text=True)
        subprocess.run(args + ["--output", str(target)], check=True)
        self.assertEqual(text, target.read_text(encoding="utf-8"))
        refused = subprocess.run(args + ["--output", str(self.manifest)], capture_output=True)
        self.assertNotEqual(refused.returncode, 0)
        self.assertEqual(before, self.manifest.read_bytes())


if __name__ == "__main__":
    unittest.main()
