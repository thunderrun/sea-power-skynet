"""Summarize the UK campaign checkpoints selected by a local batch."""

import argparse
from collections import Counter, defaultdict
import hashlib
import json
from pathlib import Path
import re

from batch import DEFEATS, SETBACKS
from campaign_results import EPILOGUE, MAIN, MISSIONS, VICTORIES, _results, read_result


def _checkpoint(folder, name, digest):
    path = folder / name
    if path.is_symlink() or hashlib.sha256(path.read_bytes()).hexdigest() != digest:
        raise ValueError(f"Cannot verify checkpoint {name}.")
    return _results(path)


def _selected(folder, state):
    """Verify the chain and keep the debrief recorded immediately after each selection."""
    name, digest = "start.sav", state["start_sha256"]
    missions, summary = _checkpoint(folder, name, digest)
    chosen = {i: (missions[i], name) for i in MAIN if missions[i]["complete"]}
    for entry in state["attempts"]:
        if not entry.get("selected"):
            continue
        index = entry["index"]
        stem = f"{index:02}-{entry['attempt']:03}"
        if (entry["state"] != "eligible" or entry["source"] != name
                or index not in MAIN + EPILOGUE or index in summary["completed"]
                or entry["save"] not in (stem + ".sav", stem + "-recovered.sav")):
            raise ValueError("Inconsistent selected checkpoint chain.")
        name, digest = entry["save"], entry["sha256"]
        previous = set(summary["completed"])
        missions, summary = _checkpoint(folder, name, digest)
        current = set(summary["completed"])
        if (not previous <= current or index not in current
                or (current - previous).intersection(MAIN) - {index}):
            raise ValueError(f"Unexpected event progression in {name}.")
        if index in MAIN:
            result = missions[index]
            if not result["victory"] and not (index in SETBACKS and result["result"] in DEFEATS):
                raise ValueError(f"Unverified native result in {name}.")
            chosen[index] = (result, name)
        elif not summary["combat_complete"]:
            raise ValueError(f"Missing final combat victory in {name}.")
    if (name, digest) != (state["checkpoint"], state["sha256"]):
        raise ValueError("The manifest checkpoint does not match its selections.")
    return chosen, summary


def _counts(attempts, chosen):
    counts = defaultdict(Counter)
    for entry in attempts:
        index, state = entry["index"], entry["state"]
        row = counts[index]
        if state in ("unknown", "retryable"):
            row[state] += 1
            continue
        if state not in ("eligible", "rejected"):
            raise ValueError("Unknown attempt state.")
        if state == "eligible":
            row["compared"] += 1
        # A stopped simulation has no native verdict. Rejection by itself is
        # also insufficient evidence of defeat.
        result = chosen[index][0] if entry.get("selected") and index in MAIN else entry.get("result")
        grade = (result or {}).get("result")
        if grade == "Draw":
            row["draw"] += 1
        elif grade in DEFEATS:
            row["defeat"] += 1
        elif state == "rejected":
            row["rejected"] += 1
    return counts


def _row(*cells):
    return "| " + " | ".join("?" if c is None else str(c) for c in cells) + " |"


def _flag(value):
    return {True: "yes", False: "no", None: "?"}[value]


def _loss_context(path, summary):
    """Compare the saved commander counter to rows and identify separate UK unit records."""
    counter, rows, destroyed = None, {}, {}
    section = ""
    with path.open(encoding="utf-8-sig") as stream:
        for line in stream:
            if line.startswith("["):
                section = line.strip()
            elif section == "[PersistentData]" and line.startswith("TaskForceCommanderTotalLosses="):
                value = line.partition("=")[2].strip()
                counter = int(value) if value.isdecimal() else None
            elif line.startswith("LossCount="):
                match = re.fullmatch(r"\[Mission_(\d+)_TaskForceDebrief\]", section)
                value = line.partition("=")[2].strip()
                if match and value.isdecimal():
                    rows[int(match[1])] = int(value)
            elif line.strip().lower() == "isdestroyed=true":
                match = re.fullmatch(r"\[Mission_(\d+)_SA_UK_([A-Za-z0-9]+)\]", section)
                if match and "System" not in match[2] and int(match[1]) in summary["completed"]:
                    destroyed.setdefault(match[2], int(match[1]))
    played = set(summary["completed"]).intersection(MISSIONS)
    counts = summary["campaign_losses"].values()
    note = ""
    if (counter is not None and played <= rows.keys() and None not in counts
            and counter != sum(counts) and counter == sum(rows[i] for i in played)):
        note = (f"The commander loss counter ({counter}) matches the number of debrief rows. "
                f"Their quantities show **{sum(counts)} units lost**. One row can cover several units.")
    names = [f"{re.sub('(?<=[a-z])(?=[A-Z0-9])', ' ', name)} ({MISSIONS[i]})"
             for name, i in destroyed.items() if i in MISSIONS]
    return note, names


def report(manifest):
    """Return Markdown derived from the selected saves and the manifest's attempt log."""
    path = Path(manifest)
    state = json.loads(path.read_text(encoding="utf-8-sig"))
    if (state.get("version") != 1 or state.get("status") not in ("ready", "unknown", "blocked", "complete")
            or not isinstance(state.get("attempts"), list)):
        raise ValueError("Unsupported batch manifest.")
    chosen, summary = _selected(path.parent, state)
    loss_note, destroyed = _loss_context(path.parent / state["checkpoint"], summary)
    counts = _counts(state["attempts"], chosen)
    score = summary["campaign_score"]
    epilogue = len(set(EPILOGUE).intersection(summary["completed"]))
    lines = [
        "# Sea Power UK campaign",
        "",
        f"**Campaign score** {score if score is not None else '?'} | **Main missions completed** "
        f"{len(chosen)}/{len(MAIN)} | **Closing events** {epilogue}/{len(EPILOGUE)}",
        "",
        f"**Combat complete** {_flag(summary['combat_complete'])} | "
        f"**Full campaign** {_flag(summary['full_campaign'])} | **Checkpoint** `{state['checkpoint']}`",
        "",
        f"**Game completion flag** {_flag(summary['native_campaign_completed'])} | "
        f"**Victory acknowledged** {_flag(summary['native_victory_acknowledged'])}",
        "",
        f"Batch status `{state['status']}` applies to the requested scope. "
        "Full completion requires all main missions, a UK08 victory and closing events 26, 27 and 28.",
        "",
        "## Selected results",
        "",
        _row("Mission", "Native result", "Score", "Ships lost", "Planes lost", "Helicopters lost",
             "Compared", "Selected save"),
        _row("---", "---", "---:", "---:", "---:", "---:", "---:", "---"),
    ]
    for index in MAIN:
        compared = counts[index]["compared"]
        if index not in chosen:
            lines.append(_row(MISSIONS[index], "No selection", "-", "-", "-", "-", compared, "-"))
            continue
        result, name = chosen[index]
        losses = result["losses"]
        grade = result["result"] if result["result"] in VICTORIES + DEFEATS else None
        lines.append(_row(MISSIONS[index], grade, result["score"], losses["ship"], losses["aircraft"],
                          losses["helicopter"], compared, f"`{name}`"))
    if chosen:
        totals = summary["campaign_losses"]
        lines.append(_row("**Task force**", "-", "-", totals["ship"], totals["aircraft"],
                          totals["helicopter"], "-", "-"))
    if loss_note:
        lines.extend(["", loss_note])
    lines.extend(["", "`Compared` counts eligible attempts in this batch. Results are relative to those trials. "
                  "Task force losses include all completed mission debriefs in the checkpoint. "
                  "A question mark means data is unavailable."])

    if 18 in chosen:
        # Read from the selected UK05 save. Later events may reuse campaign variables.
        uk05 = read_result(path.parent / chosen[18][1], 18)
        lines.extend(["", "## UK05 objectives", "",
                      f"**San Luis sunk** {_flag(uk05['uk05_san_luis_sunk'])} | "
                      f"**Sound cleared** {_flag(uk05['uk05_sound_cleared'])}", "",
                      "The save records the final state. Check the mission clock in the run log for order."])

    categories = ("defeat", "draw", "rejected", "retryable", "unknown")
    exceptions = [(i, [counts[i][k] for k in categories]) for i in MAIN + EPILOGUE]
    if any(any(values) for _, values in exceptions):
        lines.extend(["", "## Other outcomes", "",
                      _row("Stage", "Native defeats", "Draws", "Other rejections", "Stopped", "Unresolved"),
                      _row("---", "---:", "---:", "---:", "---:", "---:")])
        for index, values in exceptions:
            if any(values):
                lines.append(_row(MISSIONS.get(index, f"Event {index}"), *values))
        lines.extend(["", "Defeats and draws include setbacks the campaign accepted. "
                      "Stopped and unresolved trials have no confirmed verdict."])

    allied = summary["allied"]
    lift = summary["lift_lost"]
    lines.extend(["", "## Allied loss indicators", "",
                  _row("Amphibious ships lost", "Lift flags", "Transport helicopter", "Fort Austin",
                       "Atlantic Conveyor", "Fitzroy transport"),
                  _row("---:", "---", "---", "---", "---", "---"),
                  _row(summary["amphibious_lost"], f"{lift.count(True)} set, {lift.count(None)} unknown",
                       _flag(allied["transport_helicopter_lost"]), _flag(allied["fort_austin_lost"]),
                       _flag(allied["conveyor_lost"]), _flag(allied["fitzroy_transport_lost"])),
                  "", "The amphibious count and lift flags can describe the same ships. "
                  "The report keeps these indicators separate from task force totals."])
    if destroyed:
        lines.extend(["", "Separate UK campaign records mark " + ", ".join(destroyed) + " as destroyed."])
    lines.append("")
    return "\n".join(lines)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("--output", type=Path, help="Write a UTF-8 Markdown file instead of stdout")
    args = parser.parse_args()
    try:
        text = report(args.manifest)
        if args.output is None:
            print(text, end="")
        elif (args.output.suffix.lower() != ".md" or args.output.is_symlink()
              or (args.output.exists() and args.output.stat().st_nlink > 1)):
            raise ValueError("Choose a regular .md output file.")
        else:
            args.output.write_text(text, encoding="utf-8")
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:
        parser.exit(1, f"Cannot report batch: {error}\n")


if __name__ == "__main__":
    main()
