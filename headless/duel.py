"""Run a private two-sided Sea Power game with a benchmark or spectator clock."""

from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
import hashlib
import json
import math
import subprocess
import sys
from pathlib import Path
from threading import Event
import time

from duel_clients import Astra, Antigravity, NEON, HELIUM, check_catalog
from duel_prompt import prompt, scripted
from duel_report import write_report
from runner import Mailbox, advance, has_result, observe_spectator, read_json, retry_sharing_violation

SIDES = ("player", "opponent")


def publish(path, data):
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, allow_nan=False, indent=2), encoding="utf-8")
    retry_sharing_violation(lambda: tmp.replace(path))


def append(file, event):
    print(json.dumps(event, ensure_ascii=False, allow_nan=False), file=file, flush=True)


def verdict(state):
    return {"Victory": "player", "Defeat": "opponent"}.get(state.get("mission_status"))


def build_info(lab, mission=None):
    """Record the exact local game and Commander builds without copying paths or credentials."""
    game = lab / "game"
    plugin = game / "BepInEx/plugins/SkynetCommander"
    marker = read_json(game / "headless-lab.json")
    scripts = marker["scripts_sha256"].lower()
    catalog = read_json(plugin / "app/docs/native_actions.json")["game"]["supported_builds"]
    installed = next((row for row in catalog if row["sha256"] == scripts), None)
    if not installed:
        raise ValueError("The lab build is absent from the Commander catalog")
    receipt = plugin / "skynet-component.json"
    hashes = read_json(receipt)
    rules = hashlib.sha256()
    for name in ("duel.py", "duel_prompt.py", "duel_clients.py", "runner.py"):
        rules.update(Path(__file__).with_name(name).read_text("utf-8").encode("utf-8"))
    mission_hash = None
    if mission:
        assets = (game / "Sea Power_Data/StreamingAssets").resolve()
        scenario = (assets / mission).resolve()
        if not scenario.is_relative_to(assets) or scenario.suffix.lower() != ".ini":
            raise ValueError("Mission outside the private game")
        mission_hash = hashlib.sha256(scenario.read_bytes()).hexdigest()
    return {"game_version": installed["version"], "game_build": installed["build"], "scripts_sha256": scripts,
            "runner_sha256": rules.hexdigest(), "mission_sha256": mission_hash,
            "controller_sha256": marker["controller_sha256"].lower(),
            "component_sha256": hashlib.sha256(receipt.read_bytes()).hexdigest(),
            "commander_version": (plugin / "VERSION").read_text("utf-8").strip(),
            "adapter_sha256": hashes["SeaPowerAi.PlayerBridge.dll"], "node_sha256": hashes["runtime/node.exe"]}


def seat_clients(stack, mode, swap):
    if mode == "scripted":
        if swap:
            raise ValueError("Side swapping requires a model matchup")
        return dict.fromkeys(SIDES)
    model = check_catalog(helium_only=mode == "helium", split=mode == "team")
    opponent = stack.enter_context(Antigravity(model))
    single = stack.enter_context(Astra())
    return dict(zip(SIDES, (opponent, single) if swap else (single, opponent)))


def clock(box, state, seconds, stop, journal):
    """Only this thread can step or acknowledge the native scenario."""
    events = (observe_spectator(box, state, seconds, stop) if getattr(box, "spectator", False)
              else advance(box, state, seconds, min(seconds, 30), 1, ack_messages=True))
    for item in events:
        append(journal, item)
        data = item["data"]
        state.update(data["status"])
        if item["op"] == "step" and (data.get("requested_speed") != 1 or data.get("speed_restores", 0)
                                    or data.get("speed_before_pause") not in (0, 1)):
            raise RuntimeError("Unexpected game compression. Benchmark stopped.")
        if stop.is_set():
            break


def read_optional(path):
    try:
        return read_json(path)
    except FileNotFoundError:
        return None


def player_receipts(results):
    # Command IDs and internal diagnostics are not part of the next model input.
    fields = ("actor_id", "op", "status", "simulation_s", "event", "reason")
    return [{k: r[k] for k in fields if k in r} for r in results]


class Seat:
    def __init__(self, folder, side, client, scenario, interval, *, interactive=False):
        self.directory = folder / "arena" / side
        self.interactive = interactive
        self.side, self.client, self.scenario, self.interval = side, client, scenario, interval
        self.bound = None
        self.obs = None
        self.previous = []
        self.started = self.sent = self.future = self.pending = self.batch = self.basis = None
        self.ready_at = None
        self.response_times = []
        self.last_s = -math.inf
        self.units = set()
        self.tracks = set()
        self.errors = 0
        self.metrics = {"model": client.model if client else "scripted", "decisions": 0,
                        "received": 0, "submitted_orders": 0, "statuses": {}, "invalid_replies": 0,
                        "max_contacts": 0}
        if not client:
            self.metrics.update(confirmed_speed=False, confirmed_launch_queue=False)
        if isinstance(client, Antigravity) and client.multi:
            self.metrics.update(planner=NEON, executor=HELIUM)

    def refresh(self):
        err = read_optional(self.directory / "error.json")
        if err:
            raise RuntimeError(f"{self.side} host: {err['message']}")
        obs = read_optional(self.directory / "observation.json")
        if not obs:
            return False
        key = (obs.get("session"), obs.get("link"))
        if obs.get("side") != self.side or not all(key) or self.bound and self.bound != key:
            raise RuntimeError("Wrong side or changed live session")
        self.bound = key
        r = obs["report"]
        rate = r["simulation_rate"]
        if (not math.isfinite(rate) or rate < 0 or (not self.interactive and rate not in (0, 1))
                or not math.isfinite(r["simulation_s"])):
            raise RuntimeError("Invalid game clock")
        if self.obs and r["simulation_s"] < self.obs["report"]["simulation_s"]:
            raise RuntimeError("Side clock reversed")
        if abs(time.time() - obs["captured"] / 1000) > 8:
            return False
        self.obs = obs
        self.metrics["max_contacts"] = max(self.metrics["max_contacts"], r.get("reported_contacts", 0))
        if self.client is None and self.batch:
            self.readback(r)
        return rate > 0

    def readback(self, report):
        order = self.batch["orders"][0]
        action = order["action"]
        unit = next((u for u in report["own_units"] if u["id"] == order["actor_id"]), None)
        if not unit:
            return
        self.metrics["carrier"] = unit["name"]
        self.metrics["speed_knots"] = unit.get("speed_knots")
        self.metrics["command_speed_knots"] = unit.get("command_speed_knots")
        if action["op"] == "set_unit_speed" and unit.get("command_speed_knots") == action["speed_knots"]:
            self.metrics["confirmed_speed"] = True
            self.metrics["verified_speed_knots"] = unit["command_speed_knots"]
        if action["op"] == "launch":
            before = self.basis["report"]["own_units"]
            old = next(u for u in before if u["id"] == unit["id"])
            prior = {g["launch_id"] for g in old["flight_deck"].get("owned_pending", [])}
            for group in unit["flight_deck"].get("owned_pending", []):
                if (group["launch_id"] not in prior and
                        all(group.get(k) == action[k] for k in ("aircraft_id", "loadout_id", "count"))):
                    self.metrics["confirmed_launch_queue"] = True
                    self.metrics["launch"] = {k: group[k] for k in ("aircraft_id", "loadout_id", "count")}

    def start(self, pool, remaining, opening=False):
        if self.pending or self.future:
            return
        if not self.client and self.batch and (self.metrics["decisions"] >= 2 or not self.metrics["confirmed_speed"]):
            return
        r = self.obs["report"]
        elapsed = r["simulation_s"] - self.last_s
        units = {u["id"] for u in r["own_units"]}
        tracks = set(r.get("contacts") or {})
        # Equal scheduling policy, independent clocks for the two decision queues.
        urgent = bool(units - self.units or tracks - self.tracks)
        if self.client and elapsed < self.interval and (not urgent or elapsed < min(30, self.interval)):
            return
        if self.client and remaining < 10:
            return
        self.basis = self.obs
        self.ready_at = None
        self.last_s = r["simulation_s"]
        self.started = time.monotonic()
        detailed = self.metrics["decisions"] % 8 == 0 or bool(units - self.units) or self.errors > 0
        self.units, self.tracks = units, tracks
        if self.client:
            content = prompt(self.scenario, self.side, r, self.previous, detailed, self.interval,
                             interactive=self.interactive)
            if opening:
                content = "Opening briefing. Queue your first orders for when the game begins at 1x.\n" + content
            self.future = pool.submit(self.client.ask, content, 420 if opening else 300)
        else:
            self.future = pool.submit(scripted, self.side, r, self.metrics["decisions"])
        self.future.add_done_callback(self._ready)

    def _ready(self, future):
        self.ready_at = time.monotonic()

    def collect(self, log):
        if not self.future or not self.future.done():
            return
        try:
            self.batch = self.future.result()
            self.errors = 0
        except (ValueError, RecursionError):
            if not self.client:
                raise
            self.errors += 1
            self.metrics["invalid_replies"] += 1
            self.previous = [{"status": "rejected", "reason": "Invalid JSON order batch. Reply with note and orders."}]
            self.future = None
            if self.errors >= 3:
                raise RuntimeError(f"{self.side} returned three invalid decisions")
            self.last_s = -math.inf
            return
        self.future = None
        self.metrics["decisions"] += 1
        serial = self.metrics["decisions"]
        source_clock = self.basis["report"]["simulation_s"]
        response = round((self.ready_at or time.monotonic()) - self.started, 3)
        if self.obs["report"]["simulation_s"] - source_clock > 120:
            # Never apply a stale decision, even if a slower planner finishes.
            # Give this seat a fresh view while the other seat keeps playing.
            self.metrics["expired"] = self.metrics.get("expired", 0) + 1
            self.previous = [{"status": "expired", "reason": "Over 120 game seconds old. Reassess and send fresh orders."}]
            append(log, {"event": "expired", "side": self.side, "id": serial, "basis_s": source_clock,
                         "response_s": response})
            self.last_s = -math.inf
            return
        message = {"id": serial, "side": self.side, "session": self.bound[0], "link": self.bound[1],
                   "simulation_s": source_clock, "orders": self.batch["orders"], "note": self.batch["note"]}
        path = self.directory / "request.json"
        if path.exists() or (self.directory / f"consumed-{serial}.json").exists():
            raise RuntimeError("Unresolved or repeated decision. No resend.")
        publish(path, message)
        self.sent = time.monotonic()
        self.response_times.append(response)
        self.pending = serial
        self.metrics["submitted_orders"] += len(message["orders"])
        append(log, {"event": "decision", "side": self.side, "id": serial, "basis_s": source_clock,
                     "submitted_s": self.obs["report"]["simulation_s"],
                     "response_s": self.response_times[-1], "orders": message["orders"], "note": message["note"]})

    def receive(self, log, *, paused=False):
        if not self.pending:
            return
        reply = read_optional(self.directory / "reply.json")
        if reply and reply.get("id") == self.pending:
            if (reply.get("side") != self.side or (reply.get("session"), reply.get("link")) != self.bound
                    or not isinstance(reply.get("results"), list)):
                raise RuntimeError("Receipt does not match active seat")
            self.previous = player_receipts(reply["results"])
            statuses = self.metrics["statuses"]
            for result in self.previous:
                status = result["status"]
                statuses[status] = statuses.get(status, 0) + 1
            self.metrics["received"] += 1
            append(log, {"event": "receipt", "side": self.side, "id": self.pending, "results": reply["results"]})
            print(f"{self.last_s:8.1f}s {self.side:8s} #{self.pending}  "
                  + (", ".join(f"{r.get('op', 'batch')} {r['status']}" for r in self.previous) or "hold"), flush=True)
            self.pending = None
        elif paused:
            # The host defers unclaimed requests until the clock is running.
            # Keep the original request and give it a full timeout on resume.
            self.sent = time.monotonic()
        elif time.monotonic() - self.sent > 40:
            raise TimeoutError(f"{self.side} missing order receipt. No resend.")

    def stats(self):
        result = dict(self.metrics)
        if self.response_times:
            result.update(mean_response_s=round(sum(self.response_times) / len(self.response_times), 3),
                          last_response_s=self.response_times[-1])
        if self.obs:
            r = self.obs["report"]
            result.update(clock_s=r["simulation_s"], own_units=len(r["own_units"]),
                          tracks=r.get("reported_contacts", 0), objectives=r.get("objectives") or [])
        if self.bound:
            result["replay"] = f"commander/matches/{self.bound[0]}.jsonl"
        if self.pending:
            result["unconfirmed_batch"] = self.pending
        if isinstance(self.client, Antigravity):
            result.update(model_confirmed=self.client.confirmed, handoff_events=len(self.client.handoffs),
                          reported_models=sorted(self.client.reported_models.copy()), progress=self.client.progress)
            if self.client.multi:
                executor = self.client.executor
                result.update(native_helium_turns=len(self.client.helium_turns),
                              explicit_helium_turns=executor.turns if executor else 0,
                              explicit_helium_confirmed=bool(executor and executor.confirmed))
        if isinstance(self.client, Astra):
            result.update(model_confirmed=True, instances=1, completed_turns=self.client.turns)
        return result


def verify_probe(seats):
    for seat in seats:
        m = seat.metrics
        if m["received"] != 2 or not m["confirmed_speed"] or not m["confirmed_launch_queue"]:
            raise RuntimeError(f"Missing scripted carrier speed or launch readback for {seat.side}")


def wait_for_seats(seats, timeout=30):
    """Wait while the native controller holds the opening pause.

    The enemy AI can otherwise start autonomous air operations before its
    independent Commander link takes ownership of the taskforce.
    """
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        for seat in seats:
            seat.refresh()
        if all(s.obs and s.obs["report"]["own_units"] for s in seats):
            if any(s.obs["report"]["simulation_rate"] != 0 for s in seats):
                raise RuntimeError("The match started before both seats were attached")
            if seats[0].bound[0] == seats[1].bound[0] or seats[0].bound[1] == seats[1].bound[1]:
                raise RuntimeError("Duel requires distinct Commander sessions and links")
            return
        time.sleep(0.2)
    raise TimeoutError("Both sides must be attached before unpausing")


def synchronized(seats, interactive):
    # The two 1 Hz observations can be a frame apart even on the same clock.
    # Keep the benchmark's original tolerance, allow two real seconds of
    # skew at high rates, and always enforce freshness in Seat.refresh().
    reports = [s.obs["report"] for s in seats]
    tolerance = max(3, 2 * max(r["simulation_rate"] for r in reports)) if interactive else 3
    return abs(reports[0]["simulation_s"] - reports[1]["simulation_s"]) <= tolerance


def run(box, run, mode, seconds, interval, seed, swap=False):
    launch = read_json(run / "launch.json")
    if launch["run_id"] != box.run_id or box.path.resolve() != (run / "mailbox").resolve():
        raise ValueError("Expected the launch record for this game")
    scenario = Path(launch["mission"]).name
    interactive = getattr(box, "spectator", False)
    if launch.get("spectator", False) is not interactive:
        raise ValueError("Spectator setting disagrees with the game launch")
    summary = {"run_id": box.run_id, "scenario": scenario, "mode": mode, "seed": seed,
               "speed": 1, "limit_s": seconds, "review_interval_s": interval, "winner": None, "state": "starting",
               "swapped": swap, "spectator": interactive, "clock_mode": "interactive" if interactive else "benchmark",
               "build": build_info(run.parents[1], launch["mission"])}
    summary_path = run / "duel.json"
    if summary_path.exists():
        raise ValueError("Run already has a duel record")
    publish(summary_path, summary)
    if interactive:
        # The map tails local replay files. It has no control connection to the game.
        viewer = Path(__file__).with_name("duel_spectator.py")
        with (run / "spectator.log").open("w", encoding="utf-8") as out:
            subprocess.Popen([sys.executable, "-B", "-X", "utf8", str(viewer), str(run)],
                             stdin=subprocess.DEVNULL, stdout=out, stderr=subprocess.STDOUT,
                             creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    stop, seats, state = Event(), [], {}
    ticking = None
    with ExitStack() as stack:
        try:
            journal = stack.enter_context((run / "journal.jsonl").open("x", encoding="utf-8"))
            log = stack.enter_context((run / "decisions.jsonl").open("x", encoding="utf-8"))
            clients = seat_clients(stack, mode, swap)
            seats = [Seat(box.path, side, clients[side], scenario, interval, interactive=interactive) for side in SIDES]
            state = box.load(seed)
            append(journal, {"op": "status", "data": state})
            timing = "player-controlled clock" if interactive else "1x"
            print(f"Loaded {scenario}, {mode}, {timing}, seed {seed}", flush=True)
            wait_for_seats(seats)
            print("Both side links attached during opening pause.", flush=True)
            pool = stack.enter_context(ThreadPoolExecutor(max_workers=3))
            if mode != "scripted":
                summary["state"] = "briefing"
                for seat in seats:
                    seat.start(pool, seconds, opening=True)
                # Do not give either side a head start while the CLI loads. Orders
                # are held until both opening decisions are complete and speed is 1x.
                while True:
                    summary.update(native=dict(state), seats={s.side: s.stats() for s in seats})
                    publish(summary_path, summary)
                    if all(s.future.done() and s.future.exception() is None for s in seats):
                        break
                    for seat in seats:
                        if seat.future.done() and seat.future.exception() is not None:
                            # Correct malformed JSON on the same thread before either side can move.
                            # Transport errors and unexpected tool calls always stop the game.
                            seat.collect(log)
                            seat.start(pool, seconds, opening=True)
                    time.sleep(0.5)
                print("Opening decisions ready. Starting 1x.", flush=True)
            summary["state"] = "running"
            target = state["elapsed_seconds"] + seconds
            ticking = pool.submit(clock, box, state, seconds, stop, journal)
            stale, update = time.monotonic(), 0
            while not ticking.done():
                paused = interactive and box.viewer_paused
                for seat in seats:
                    seat.receive(log, paused=paused)
                ready = [s.refresh() for s in seats]
                now = time.monotonic()
                if paused:
                    stale = now
                elif all(ready) and synchronized(seats, interactive):
                    stale = now
                    remaining = target - max(s.obs["report"]["simulation_s"] for s in seats)
                    for seat in seats:
                        seat.collect(log)
                        seat.start(pool, remaining)
                if now - stale > 28:
                    raise TimeoutError("Lost synchronized observations from the two sides")
                if now - update >= 5:
                    summary.update(native=dict(state), seats={s.side: s.stats() for s in seats})
                    publish(summary_path, summary)
                    update = now
                time.sleep(0.2)
            ticking.result()
            for seat in seats:
                seat.receive(log)
            summary.update(winner=verdict(state), state="mission_result" if has_result(state) else "time_limit")
            if mode == "scripted":
                verify_probe(seats)
                summary["state"] = "scripted_verified"
            elif not all(s.metrics["received"] for s in seats):
                raise RuntimeError("The game ended before both clients completed a decision")
        except BaseException as exc:
            summary.update(state="error", error=str(exc)[:320], winner=None)
            raise
        finally:
            stop.set()
            if ticking and not ticking.done():
                try:
                    ticking.result(timeout=65)
                except Exception as exc:
                    summary["clock_error"] = str(exc)[:200]
            summary.update(native=dict(state), seats={s.side: s.stats() for s in seats})
            publish(summary_path, summary)
            print(f"{summary['state']} at {state.get('elapsed_seconds', 0):.1f}s. {summary_path}", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mailbox", type=Path)
    parser.add_argument("run_id")
    parser.add_argument("--mode", choices=("live", "team", "helium", "scripted"), required=True)
    parser.add_argument("--seconds", type=int, required=True)
    parser.add_argument("--interval", type=int, default=90)
    parser.add_argument("--seed", type=int, default=1982)
    parser.add_argument("--swap-sides", action="store_true")
    parser.add_argument("--spectator", action="store_true")
    args = parser.parse_args()
    if not 20 <= args.seconds <= 43200 or not 15 <= args.interval <= 600 or not -(2**31) <= args.seed < 2**31:
        parser.error("Use 20-43200 seconds, a review interval of 15-600 seconds and a signed 32-bit seed")
    try:
        box = Mailbox(args.mailbox, args.run_id, spectator=args.spectator)
        run(box, args.mailbox.parent, args.mode, args.seconds, args.interval, args.seed, args.swap_sides)
        print(write_report(args.mailbox.parent))
    except (ValueError, OSError, RuntimeError) as e:
        parser.exit(1, f"{e}\n")


if __name__ == "__main__":
    main()
