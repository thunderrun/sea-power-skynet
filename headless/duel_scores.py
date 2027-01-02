"""Group local match results by scenario, seed, rules and build. No game or model calls."""
from __future__ import annotations

import argparse
from collections import Counter
import json
from pathlib import Path
import re

from duel_clients import ASTRA, HELIUM, NEON, ORCHESTRATOR
from duel_report import replace_text
from runner import read_json

OPPOSITION = {"live": ORCHESTRATOR, "team": NEON, "helium": HELIUM}
BUILD_KEYS = ("scripts_sha256", "controller_sha256", "component_sha256", "mission_sha256", "runner_sha256", "node_sha256")
FINISHED = ("time_limit", "mission_result")


def checked_models(match):
    """A configured executor alone is insufficient evidence of participation."""
    primary = "opponent" if match.get("swapped") else "player"
    secondary = "player" if primary == "opponent" else "opponent"
    codex, agy = (match["seats"][s] for s in (primary, secondary))
    if (codex.get("model") != ASTRA or codex.get("instances") != 1
            or agy.get("model") != OPPOSITION[match["mode"]]):
        return False
    if any(not seat.get("model_confirmed") or not seat.get("received") or seat.get("unconfirmed_batch")
           for seat in (codex, agy)):
        return False
    if match["mode"] == "helium":
        return True
    explicit = agy.get("explicit_helium_turns", 0) if agy.get("explicit_helium_confirmed") else 0
    native = agy.get("native_helium_turns", 0) if match["mode"] == "live" else 0
    return agy.get("planner") == NEON and agy.get("executor") == HELIUM and explicit + native >= agy["received"]


def assess(folder, match):
    state = match.get("state")
    if state not in FINISHED:
        return {"state": "interrupted" if state == "error" else "unfinished"}
    path = folder / "debrief.json"
    if not path.is_file() or path.resolve() != path.absolute():
        return {"state": "unverified"}
    report = read_json(path)
    if any(report.get(k) != match.get(k) for k in (
            "run_id", "state", "mode", "scenario", "native", "seed", "winner", "swapped", "build",
            "clock_mode", "speed", "review_interval_s", "limit_s")):
        return {"state": "unverified"}
    row = {"state": "unverified", "swapped": match.get("swapped", False),
           "elapsed_s": round(match["native"]["elapsed_seconds"], 1),
           "seats": {side: {"model": s["model"], "executor": s.get("executor"),
                            "orders": s["submitted_orders"], "receipts": s["statuses"],
                            "decisions": s["received"], "expired": s.get("expired", 0),
                            "median_response_s": report["seats"][side]["median_response_s"],
                            "recorded_losses": len(report["seats"][side]["trace"]["losses"])}
                     for side, s in match["seats"].items()}}
    interactive = match.get("clock_mode") == "interactive"
    row["clock_verified"] = not interactive and report.get("clock_verified") is True and match.get("speed") == 1
    row["models_verified"] = checked_models(match)
    row["broker_verified"] = report.get("broker_verified") is True
    winner = {"Victory": "player", "Defeat": "opponent"}.get(match["native"].get("mission_status"))
    if interactive:
        # Keep the native result visible without assigning a benchmark win
        # or including this run in a paired comparison.
        row["state"] = "interactive"
        if state == "time_limit":
            row["outcome"] = "time limit"
        elif winner and match.get("winner") == winner:
            row["outcome"] = f"{winner} won"
        else:
            row["outcome"] = "no verdict"
        return row
    if state == "time_limit":
        row["state"] = "time_limit"
        return row
    if not row["clock_verified"] or not row["models_verified"] or not row["broker_verified"]:
        return row
    if winner and match.get("winner") == winner:
        row["state"] = "decided"
        row["winner"] = "codex" if match["seats"][winner]["model"] == ASTRA else "antigravity"
    elif not match.get("winner") and not winner:
        row["state"] = "no_verdict"
    return row


def scoreboard(lab):
    matches, groups, counts = [], {}, Counter()
    for source in sorted((lab / "runs").glob("*/duel.json")):
        folder = source.parent
        if source.resolve() != source.absolute() or not re.fullmatch("[0-9a-f]{32}", folder.name):
            continue
        try:
            match = read_json(source)
            if match["run_id"] != folder.name:
                raise ValueError("Run ID mismatch")
            if match["mode"] not in OPPOSITION:
                continue
            row = assess(folder, match)
            row.update(run_id=folder.name, scenario=match["scenario"], mode=match["mode"], seed=match["seed"])
            build = match.get("build", {})
            if row["state"] == "decided" and all(build.get(k) for k in BUILD_KEYS):
                conditions = {k: match[k] for k in ("scenario", "mode", "seed", "limit_s", "review_interval_s")}
                conditions.update({k: build[k] for k in BUILD_KEYS})
                group = groups.setdefault(json.dumps(conditions, sort_keys=True),
                                          {"conditions": conditions, "normal": [], "swapped": []})
                group["swapped" if row["swapped"] else "normal"].append(folder.name)
        except (ValueError, OSError, KeyError, TypeError, AttributeError):
            row = {"run_id": folder.name, "state": "unverified"}
        matches.append(row)
        counts[row["state"]] += 1
    # Show all trials in a matched block. Do not cherry-pick a favorable pair
    # from repeated runs, or combine unequal numbers of seat assignments.
    paired = [g for g in groups.values() if g["normal"] and len(g["normal"]) == len(g["swapped"])]
    wins = {mode: dict(Counter(m["winner"] for m in matches if m["state"] == "decided" and m["mode"] == mode))
            for mode in OPPOSITION}
    return {"counts": dict(counts), "wins": wins,
            "matched_blocks": paired, "matches": matches}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("lab", type=Path)
    lab = parser.parse_args().lab.resolve()
    if not (lab / "runs").is_dir():
        parser.error("No duel recordings in this lab.")
    board = scoreboard(lab)
    path = lab / "scores.json"
    replace_text(path, json.dumps(board, ensure_ascii=False, allow_nan=False, indent=2))
    for match in board["matches"]:
        outcome = match.get("outcome", match.get("winner", ""))
        print(f'{match["run_id"]}  {match.get("mode", "-"):7s}  {match["state"]:12s}  {outcome}')
    for mode, wins in board["wins"].items():
        if wins:
            print(f'{mode} native wins   Codex {wins.get("codex", 0)}   Antigravity {wins.get("antigravity", 0)}')
    print(f'Matched blocks with equal seat assignments   {len(board["matched_blocks"])}')
    print(f'Local records   {path}')


if __name__ == "__main__":
    main()
