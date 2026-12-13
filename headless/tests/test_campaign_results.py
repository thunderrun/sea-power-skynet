import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from campaign_results import rank, read_result


HEADER = """[File]
Base=campaigns/south-atlantic-1982-uk/campaign.ini
[PersistentData]
TaskForceCommanderTotalScore=840
TaskForceCommanderTotalLosses=1
"""
PLAYED = """[Mission12]
IsComplete=True
IsUnlocked=True
[Mission_12_TaskForceDebrief]
MissionResult=DecisiveVictory
MissionScore=732
CivilianPenalty=0
CivilianCampaignPointPenalty=0
LossCount=1
LossRows=unitA|aircraft|Aircraft|7|True|False|0|UK|
LossRow1=unitA|aircraft|Aircraft|7|True|False|0|UK|
KillCount=3
KillRows=a|land_units|LandUnit|4|False|True~b|vessels|Submarine|1|True|False~c|aircraft|Helicopter|3|True|False
[Mission_12_TaskForceDebrief_Loss_1]
Count=7
[CampaignVariables]
UK_AmphibiousShipsLost=False,2,
UK_Lift1Lost=True,0,
UK_Lift3Lost=True,0,
UK_ConveyorLost=False,0,
UK08Completed=True,0,
"""


class CampaignResultsTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name) / "campaign checkpoint.sav"

    def read(self, body, index=12):
        self.path.write_text(HEADER + body, encoding="utf-8-sig")
        return read_result(self.path, index)

    def test_quantities_damage_and_cumulative_losses(self):
        r = self.read(PLAYED)
        self.assertEqual(r["mission"], "UK03")
        self.assertEqual(r["losses"], {"ship": 0, "aircraft": 7, "helicopter": 0})
        self.assertEqual(r["campaign_losses"], r["losses"])
        self.assertEqual(r["kills"], 4)
        self.assertEqual(r["kills_by_type"], {"ship": 1, "aircraft": 0, "helicopter": 3, "land": 0})
        self.assertEqual((r["score"], r["campaign_score"]), (732, 840))
        self.assertEqual(r["amphibious_lost"], 2)
        self.assertEqual(r["lift_lost"][:3], [True, None, True])
        self.assertIs(r["allied"]["conveyor_lost"], False)
        self.assertIsNone(r["allied"]["fitzroy_transport_lost"])
        self.assertFalse(r["full_campaign"])

    def test_numbered_fallback_and_explicit_zero(self):
        body = """[Mission_12_TaskForceDebrief]
LossCount=2
LossRow1=x|vessels|Vessel|1|True|False
LossRow2=y|aircraft|Helicopter|2|True|False
KillCount=0
KillRows=
"""
        r = self.read(body)
        self.assertEqual(r["losses"], {"ship": 1, "aircraft": 0, "helicopter": 2})
        self.assertEqual(r["kills"], 0)
        self.assertIsNone(r["amphibious_lost"])

    def test_missing_or_truncated_data_cannot_be_a_zero_loss_win(self):
        pending = self.read("[Mission12]\nIsUnlocked=True\nIsComplete=False\n")
        self.assertTrue(pending["unlocked"])
        self.assertFalse(pending["complete"])
        self.assertIsNone(pending["score"])
        self.assertIsNone(pending["result"])
        self.assertIsNone(pending["kills"])
        self.assertIsNone(pending["losses"]["ship"])
        known = self.read(PLAYED)
        for body in (PLAYED.replace("LossCount=1", "LossCount=2"),
                     PLAYED.replace("|7|", "|?|"), PLAYED.replace("LossRows=unitA", "LossRows=bad~unitA")):
            unknown = self.read(body)
            self.assertIsNone(unknown["losses"]["aircraft"])
            self.assertIsNone(unknown["campaign_losses"]["aircraft"])
            self.assertGreater(rank(known), rank(unknown))

    def test_final_approach_and_final_results_are_distinct(self):
        body = "".join(f"[Mission{i}]\nIsComplete=True\n" for i in (3, 6, 12, 14, 18, 19, 21))
        body += "[CampaignVariables]\nUK08Completed=True,0,\n"
        self.assertFalse(self.read(body, 25)["combat_complete"])
        body += "[Mission25]\nIsComplete=True\n[Mission_25_TaskForceDebrief]\nMissionResult=Victory\n"
        r = self.read(body, 25)
        self.assertTrue(r["combat_complete"])
        self.assertFalse(r["full_campaign"])
        body += "".join(f"[Mission{i}]\nIsComplete=True\n" for i in (26, 27, 28))
        self.assertTrue(self.read(body, 25)["full_campaign"])
        self.assertFalse(self.read(body.replace("Victory", "CompleteDefeat"), 25)["full_campaign"])

    def test_completion_flags_can_precede_final_results(self):
        body = "TaskForceModeCampaignCompleted=True\nTaskForceModeCampaignVictoryAcknowledged=True\n"
        body += "".join(f"[Mission{i}]\nIsComplete=True\n" for i in (3, 6, 12, 14, 18, 19, 21, 25, 26))
        body += "[Mission_25_TaskForceDebrief]\nMissionResult=Victory\n"
        result = self.read(body, 25)
        self.assertTrue(result["native_campaign_completed"])
        self.assertTrue(result["native_victory_acknowledged"])
        self.assertTrue(result["combat_complete"])
        self.assertFalse(result["full_campaign"])
        self.assertIsNone(self.read(PLAYED)["native_campaign_completed"])

    def test_rank_prioritizes_success_then_preservation_over_points(self):
        r = self.read(PLAYED)
        higher_score = dict(r, score=9999)
        self.assertGreater(rank(higher_score), rank(r))
        for worse in (dict(complete=False), dict(result="CompleteDefeat", victory=False),
                      dict(amphibious_lost=3), dict(civilian_penalty=-1),
                      dict(losses={"ship": 1, "aircraft": 0, "helicopter": 0}),
                      dict(losses={"ship": 0, "aircraft": 5, "helicopter": 3})):
            self.assertGreater(rank(r), rank(dict(higher_score, **worse)))
        json.dumps(rank(r), allow_nan=False)

    def test_rejects_a_mission_save_and_invalid_index(self):
        self.path.write_text("[File]\nVersion=1\n", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "sidecar"):
            read_result(self.path, 3)
        with self.assertRaisesRegex(ValueError, "index"):
            self.read(PLAYED, 0)

    def test_cli_summary_does_not_change_save(self):
        self.read(PLAYED)
        before = self.path.read_bytes()
        script = Path(__file__).resolve().parents[1] / "campaign_results.py"
        report = json.loads(subprocess.check_output([sys.executable, str(script), str(self.path)]))
        self.assertEqual(report["completed"], [12])
        self.assertEqual(report["unlocked_indices"], [12])
        self.assertEqual(len(report["missions"]), 13)
        self.assertEqual(self.path.read_bytes(), before)


if __name__ == "__main__":
    unittest.main()
