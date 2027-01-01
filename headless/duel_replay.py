"""Open a finished Skynet duel in the bundled Commander tactical replay viewer."""

import argparse
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
from urllib.request import ProxyHandler, build_opener
import uuid
import webbrowser

from runner import read_json


def select_run(lab, run_id=None, *, watching=False):
    runs = lab / "runs"
    eligible = ("briefing", "running") if watching else ("mission_result", "time_limit", "scripted_verified")
    if run_id:
        folders = [runs / uuid.UUID(run_id).hex]
    else:
        folders = sorted((p.parent for p in runs.glob("*/duel.json")), key=lambda p: (p/"duel.json").stat().st_mtime,
                         reverse=True)
    for folder in folders:
        if folder.resolve().parent != runs.resolve() or not re.fullmatch("[0-9a-f]{32}", folder.name):
            continue
        state = read_json(folder / "duel.json")
        if (state.get("run_id") == folder.name and state.get("state") in eligible
                and all(state["seats"].get(s, {}).get("replay") for s in ("player", "opponent"))):
            return folder, state
    if watching:
        raise ValueError("No active match found. Wait for both sides to attach or use -Mode Report after play.")
    raise ValueError("No completed duel with two recordings found")


def copy_recordings(folder, summary, dest):
    dest.mkdir()
    ids = {}
    source = folder / "commander/matches"
    for side in ("player", "opponent"):
        raw = summary["seats"][side]["replay"]
        capture = str(uuid.UUID(Path(raw).stem))
        if raw != f"commander/matches/{capture}.jsonl":
            raise ValueError("Invalid replay reference")
        ids[side] = capture
        for ext in (".jsonl", ".mission"):
            file = source / (capture + ext)
            if file.resolve() != file.absolute():
                raise ValueError("Expected unlinked replay files")
            shutil.copy2(file, dest / file.name)
    return ids


def show(lab, run_id, verify_only):
    folder, summary = select_run(lab, run_id)
    plugin = lab / "game/BepInEx/plugins/SkynetCommander"
    print(f"Replay {folder.name} ({summary['mode']}, {summary['scenario']})", flush=True)
    # The viewer only receives a temporary copy. Its delete/import controls cannot
    # change the original match, and discovery has no connection to a live game.
    with tempfile.TemporaryDirectory(dir=lab, prefix="replay-") as temp:
        temp = Path(temp)
        ids = copy_recordings(folder, summary, temp / "matches")
        env = {k: v for k, v in os.environ.items() if not k.startswith(
            ("SKYNET_", "COMPANION_", "SEAPOWER_", "SPAI_", "NODE_"))}
        env.update(COMPANION_DATA_DIR=str(temp), COMPANION_CONFIG_DIR=str(temp / "config"),
                   SEA_POWER_GAME_DIR=str(temp / "offline"), COMPANION_DISCOVERY_ROOT=str(temp / "discovery"),
                   COMPANION_PORT="0")
        process = subprocess.Popen([plugin / "runtime/node.exe", "companion/host/server.js", "--workshop"],
                                   cwd=plugin / "app", env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                   encoding="utf-8", creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        try:
            status = json.loads(process.stdout.readline())
            origin = f"http://127.0.0.1:{int(status['port'])}"
            opener = build_opener(ProxyHandler({}))
            with opener.open(origin + "/api/matches", timeout=15) as response:
                matches = json.load(response)
            if not any(all(entry.get(k) == v for k, v in ids.items()) for entry in matches):
                raise RuntimeError("Commander could not pair the player and opponent replays")
            for side, capture in ids.items():
                with opener.open(origin + "/api/matches/" + capture, timeout=15) as response:
                    first = json.loads(response.readline())
                if first.get("control_role") != side:
                    raise RuntimeError("Replay role mismatch")
            print("Both side plots available.", flush=True)
            if not verify_only:
                url = origin + "/#replays"
                print(url, flush=True)
                webbrowser.open(url)
                input("Press Enter to close the local replay server.\n")
        finally:
            process.stdin.close()
            try:
                process.wait(timeout=8)
            except subprocess.TimeoutExpired:
                process.terminate()
                process.wait(timeout=5)
            process.stdout.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("lab", type=Path)
    parser.add_argument("--run-id")
    parser.add_argument("--verify-only", action="store_true")
    args = parser.parse_args()
    show(args.lab.resolve(), args.run_id, args.verify_only)
