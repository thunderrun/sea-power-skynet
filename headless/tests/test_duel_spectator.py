"""Offline spectator checks. No game instance or model connections required."""
import json
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
import uuid

import duel_spectator as spectator


def line(row):
    return json.dumps(row).encode() + b"\n"


def frame(n, name):
    return {"snapshot_sequence": n, "simulation_s": n, "simulation_rate": 1,
            "own_units": [{"actor_id": "actor-1", "identity": {"display_name": name},
                           "position": {"longitude_deg": -56.5, "latitude_deg": -49.7},
                           "tactical_state": {"heading_deg": 90, "aircraft": [{"name": "Jet", "count": 2}]},
                           "surface_weapons": {"entries": [{"label": "Launcher", "available_rounds": 12}]}}],
            "contacts": [{"track_id": "track-1", "details": {"reported_type": "air"},
                          "position_estimate": {"longitude_deg": -57.1, "latitude_deg": -50}}]}


class SpectatorTests(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name).resolve() / uuid.uuid4().hex
        (self.folder / "commander/matches").mkdir(parents=True)
        self.summary = {"run_id": self.folder.name, "scenario": spectator.CARRIERS, "state": "running",
                        "swapped": True, "seats": {}}
        self.paths = {}
        for role, name, model in [("player", "Invincible", spectator.ORCHESTRATOR),
                                  ("opponent", "De Mayo", spectator.ASTRA)]:
            raw = "commander/matches/" + str(uuid.uuid4()) + ".jsonl"
            self.paths[role] = self.folder / raw
            self.paths[role].write_bytes(line({"control_role": role}) + line(frame(1, name)))
            self.summary["seats"][role] = {"replay": raw, "model": model}
        self.save()

    def save(self):
        (self.folder / "duel.json").write_bytes(line(self.summary))

    def test_swapped_models_do_not_switch_own_fleets(self):
        uk, ar = spectator.picture(self.folder, {}, self.summary)["sides"]
        self.assertEqual((uk["label"], uk["model"]), ("Britain", "Gemini Neon Orchestrator"))
        self.assertEqual((ar["label"], ar["model"]), ("Argentina", "GPT-6.3 Astra"))
        self.assertEqual([s["name"] for s in uk["ships"]], ["Invincible"])
        self.assertEqual([s["name"] for s in ar["ships"]], ["De Mayo"])
        self.assertEqual(uk["tracks"][0]["p"], [-57.1, -50])
        self.assertEqual(uk["ships"][0]["weapons"], [["Launcher", 12]])
        self.assertEqual(uk["ships"][0]["aircraft"], [["Jet", 2]])

    @unittest.skipUnless(shutil.which("node"), "Node.js is needed to exercise the browser view")
    def test_both_sides_disambiguates_actor_ids_and_keeps_contacts_separate(self):
        sides = spectator.picture(self.folder, {}, self.summary)["sides"]
        sides[1]["tracks"][0]["kind"] = "surface"
        script = spectator.VIEW_JS + "\nconst s=" + spectator.encode(sides) + ";\n" + """
        const views = [BOTH,0,1].map(i=>viewFor(s,i));
        console.log(JSON.stringify({views, original:s}));
        """
        result = subprocess.run(["node", "-"], input=script, encoding="utf-8", timeout=10,
                                capture_output=True, check=True)
        data = json.loads(result.stdout)
        both, british, argentine = data["views"]
        self.assertEqual(data["original"], sides)
        self.assertEqual([(u["key"], u["name"]) for u in both["ships"]],
                         [("0/actor-1", "Invincible"), ("1/actor-1", "De Mayo")])
        self.assertEqual(both["tracks"], [])
        for index, view in enumerate((british, argentine)):
            self.assertEqual(view["ships"], [both["ships"][index]])
            self.assertEqual(view["tracks"], sides[index]["tracks"])

    def test_watch_refreshes_page_without_replacing_an_active_feed(self):
        feed = self.folder / "spectator-feed.js"
        feed.write_bytes(b"existing feed")
        with patch.object(spectator, "coastline", return_value=[]), \
                patch.object(spectator.time, "sleep", side_effect=AssertionError("Second writer")), \
                patch.object(spectator.webbrowser, "open") as browser:
            spectator.follow(self.folder, attach=True)
        page = self.folder / "spectator.html"
        browser.assert_called_once_with(page.as_uri())
        self.assertEqual(feed.read_bytes(), b"existing feed")
        self.assertIn('id="both">Both sides', page.read_text(encoding="utf-8"))
        self.assertFalse((self.folder / "mailbox").exists())

    def test_incomplete_write_is_retried_next_frame(self):
        readers = {}
        path = self.paths["player"]
        with path.open("ab") as f:
            f.write(line(frame(2, "Ship"))[:-1])
        self.assertEqual(spectator.picture(self.folder, readers, self.summary)["sides"][0]["clock"], 1)
        with path.open("ab") as f:
            f.write(b"\n")
        updated = spectator.picture(self.folder, readers, self.summary)["sides"]
        self.assertEqual([s["clock"] for s in updated], [2, 1])
        self.assertEqual(readers[path].frames, 2)

    def test_read_only_files_update_until_verdict(self):
        self.paths["player"].write_bytes(line({"control_role": "player"}) + line(frame(1, "</script><i>")))
        original = {p: p.read_bytes() for p in self.paths.values()}

        def finish(delay):
            self.summary["state"] = "mission_result"
            self.save()

        with patch.object(spectator, "coastline", return_value=[]), \
                patch.object(spectator.time, "sleep", side_effect=finish), \
                patch.object(spectator.webbrowser, "open") as browser:
            spectator.follow(self.folder, open_browser=False)
        browser.assert_not_called()
        html = (self.folder / "spectator.html").read_text(encoding="utf-8")
        self.assertIn("spectator-feed.js", html)
        self.assertNotIn("</script><i>", html)
        self.assertNotIn("http://", html)
        script = (self.folder / "spectator-feed.js").read_text(encoding="utf-8")
        self.assertIn('"state":"mission_result"', script)
        self.assertEqual(original, {p: p.read_bytes() for p in self.paths.values()})

    def test_forbid_overlapping_and_nonlocal_trace(self):
        self.summary["seats"]["opponent"]["replay"] = self.summary["seats"]["player"]["replay"]
        with self.assertRaisesRegex(ValueError, "Overlapping"):
            spectator.picture(self.folder, {}, self.summary)
        self.summary["seats"]["player"]["replay"] = "../" + self.paths["player"].name
        with self.assertRaisesRegex(ValueError, "local"):
            spectator.picture(self.folder, {}, self.summary)


if __name__ == "__main__":
    unittest.main()
