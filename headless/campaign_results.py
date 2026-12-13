"""Read South Atlantic UK campaign saves and compare attempts at the same event."""

import argparse
import json
from pathlib import Path
import re


BASE = "campaigns/south-atlantic-1982-uk/campaign.ini"
MISSIONS = {
    3: "UK01", 6: "UK02", 8: "UK02A", 11: "UK02B", 12: "UK03", 14: "UK04",
    15: "UK04A", 17: "UK04B", 18: "UK05", 19: "UK06", 21: "UK07",
    24: "UK07A", 25: "UK08",
}
MAIN = (3, 6, 12, 14, 18, 19, 21, 25)
EPILOGUE = (26, 27, 28)
VICTORIES = ("PyrrhicVictory", "CostlyVictory", "MarginalVictory", "MinorVictory",
             "Victory", "SignificantVictory", "MajorVictory", "DecisiveVictory")
UNITS = {"Vessel": "ship", "Submarine": "ship", "Aircraft": "aircraft",
         "Helicopter": "helicopter", "LandUnit": "land"}


def _read(path):
    # The native file repeats keys and contains large embedded reports. Keep
    # only the sections used here, including saves with a UTF-8 BOM.
    data = {}
    section = None
    with Path(path).open(encoding="utf-8-sig") as stream:
        for line in stream:
            if line.startswith("["):
                name = line[1:].partition("]")[0]
                section = None
                if name in ("File", "PersistentData", "CampaignVariables") or re.fullmatch(
                        r"Mission\d+|Mission_\d+_TaskForceDebrief", name):
                    section = data.setdefault(name, {})
            elif section is not None:
                key, sep, value = line.partition("=")
                if sep and "WeaponReport" not in key:
                    section[key.strip()] = value.strip()
    base = data.get("File", {}).get("Base", "").replace("\\", "/")
    if base.lower() != BASE:
        raise ValueError("Expected a South Atlantic UK campaign save or *_campaign.ini sidecar.")
    return data


def _flag(value):
    return {"true": True, "false": False}.get((value or "").lower())


def _integer(value):
    try:
        return int(value)
    except (ValueError, TypeError):
        return None


def _count(debrief, prefix):
    # KillCount and LossCount count rows. Each row carries a quantity and
    # separate IsDestroyed and IsDamaged flags. Numbered rows duplicate *Rows.
    expected = _integer(debrief.get(prefix + "Count"))
    packed = debrief.get(prefix + "Rows", "")
    rows = [row for row in packed.split("~") if row]
    if not rows:
        numbered = prefix + "Row"
        while numbered + str(len(rows) + 1) in debrief:
            rows.append(debrief[numbered + str(len(rows) + 1)])
    if expected != len(rows):
        return None
    counts = dict.fromkeys(UNITS.values(), 0)
    for row in rows:
        fields = row.split("|")
        if len(fields) < 5:
            return None
        category = UNITS.get(fields[2])
        quantity = _integer(fields[3])
        destroyed = _flag(fields[4])
        if category is None or quantity is None or quantity < 0 or destroyed is None:
            return None
        if destroyed:
            counts[category] += quantity
    return counts


def _mission(data, index):
    flags = data.get(f"Mission{index}", {})
    debrief = data.get(f"Mission_{index}_TaskForceDebrief", {})
    result = debrief.get("MissionResult") or None
    losses = _count(debrief, "Loss")
    kills = _count(debrief, "Kill")
    return {
        "index": index,
        "mission": MISSIONS.get(index),
        "complete": _flag(flags.get("IsComplete")),
        "unlocked": _flag(flags.get("IsUnlocked")),
        "result": result,
        "victory": result in VICTORIES,
        "score": _integer(debrief.get("MissionScore")),
        "losses": {k: (losses or {}).get(k) for k in ("ship", "aircraft", "helicopter")},
        "kills": sum(kills.values()) if kills is not None else None,
        "kills_by_type": kills,
        "civilian_penalty": _integer(debrief.get("CivilianPenalty")),
        "civilian_campaign_point_penalty": _integer(debrief.get("CivilianCampaignPointPenalty")),
    }


def _summary(data, missions):
    variables = data.get("CampaignVariables", {})
    persistent = data.get("PersistentData", {})

    def flag(name):
        return _flag(variables.get(name, "").partition(",")[0])

    # Campaign variables store parallel boolean, number and string slots.
    # UK06 and UK07 rebuild this cumulative count from the individual flags.
    amphibious = variables.get("UK_AmphibiousShipsLost", "").split(",", 2)
    completed = [i for i, m in missions.items() if m["complete"]]
    played = [missions[i] for i in completed if i in MISSIONS]
    losses = {}
    for category in ("ship", "aircraft", "helicopter"):
        values = [m["losses"][category] for m in played]
        losses[category] = sum(values) if None not in values else None
    # UK07 can set UK08Completed before UK08 even begins.
    combat_complete = all(i in completed for i in MAIN) and missions[25]["victory"]
    return {
        "completed": completed,
        "unlocked_indices": [i for i, m in missions.items() if m["unlocked"]],
        "combat_complete": combat_complete,
        "full_campaign": combat_complete and all(i in completed for i in EPILOGUE),
        # These flags can both be set while two closing events are still pending.
        "native_campaign_completed": _flag(persistent.get("TaskForceModeCampaignCompleted")),
        "native_victory_acknowledged": _flag(persistent.get("TaskForceModeCampaignVictoryAcknowledged")),
        "uk05_san_luis_sunk": flag("UK_SanLuisSunk"),
        "uk05_sound_cleared": flag("UK05SoundCleared"),
        "campaign_losses": losses,
        "campaign_score": _integer(persistent.get("TaskForceCommanderTotalScore")),
        "amphibious_lost": _integer(amphibious[1]) if len(amphibious) > 1 else None,
        "lift_lost": [flag(f"UK_Lift{i}Lost") for i in range(1, 12)],
        "allied": {
            "transport_helicopter_lost": flag("UK01TransportLost"),
            "fort_austin_lost": flag("UK_FortAustinSunk"),
            "conveyor_lost": flag("UK_ConveyorLost"),
            "fitzroy_transport_lost": flag("UK08FitzroyTransportLost"),
        },
    }


def _results(path):
    data = _read(path)
    missions = {i: _mission(data, i) for i in range(1, 29)}
    return missions, _summary(data, missions)


def read_result(path, index):
    """Read one native event index (1–28). Missing debrief numbers are None."""
    if index not in range(1, 29):
        raise ValueError("Expected a UK campaign event index from 1 to 28.")
    missions, summary = _results(path)
    return {**missions[index], **summary}


def rank(result):
    """Higher is better. Compare attempts from the same campaign checkpoint."""
    def fewer(value):
        # Missing metrics sort behind known values and remain valid JSON.
        return (value is not None, -abs(value or 0))

    allied = result["allied"]
    losses = result["losses"]
    aircraft = (losses["aircraft"], losses["helicopter"])
    return (
        result["full_campaign"], bool(result["complete"] and result["victory"]),
        bool(result["complete"]), len(result["completed"]),
        fewer(result["civilian_penalty"]), fewer(result["civilian_campaign_point_penalty"]),
        result["index"] == 18 and result.get("uk05_san_luis_sunk") is True,
        fewer(result["amphibious_lost"]), fewer(allied["fitzroy_transport_lost"]),
        fewer(allied["conveyor_lost"]), fewer(allied["fort_austin_lost"]),
        fewer(losses["ship"]), fewer(sum(aircraft) if None not in aircraft else None),
        fewer(allied["transport_helicopter_lost"]),
        VICTORIES.index(result["result"]) if result["victory"] else -1,
        result["score"] is not None, result["score"] or 0,
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("path", type=Path)
    parser.add_argument("--index", type=int, help="Show just one native campaign event index")
    args = parser.parse_args()
    try:
        if args.index is None:
            missions, report = _results(args.path)
            report["missions"] = [missions[i] for i in MISSIONS]
        else:
            report = read_result(args.path, args.index)
        print(json.dumps(report, indent=2))
    except (OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
