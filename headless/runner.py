"""Load a Sea Power scenario and advance its simulation in bounded steps."""

import argparse
from contextlib import ExitStack
import json
import math
from pathlib import Path
import sys
import time
import uuid


PROFILE = "seapower-headless-v1"
SPEEDS = (1, 2, 3, 5, 10, 20, 30, 50, 100)
MAX_ACKS_WITHOUT_PROGRESS = 4


def retry_sharing_violation(operation):
    """A newly published mailbox file can briefly be locked on Windows."""
    for attempt in range(8):
        try:
            return operation()
        except PermissionError:
            if attempt == 7:
                raise
            time.sleep(0.015 * (attempt + 1))


def read_json(path):
    return json.loads(retry_sharing_violation(lambda: path.read_text(encoding="utf-8-sig")))


class Mailbox:
    def __init__(self, directory, run_id, *, spectator=False):
        self.path = Path(directory)
        self.spectator = spectator
        self.viewer_paused = False
        self.run_id = uuid.UUID(run_id).hex
        hello = read_json(self.path / "hello.json")
        if (
            hello.get("profile") != PROFILE
            or hello.get("run_id") != self.run_id
            or hello.get("product") != "SeaPwrLab"
            or hello.get("batch_mode") is not (not spectator)
            or hello.get("spectator", False) is not spectator
        ):
            raise ValueError("The mailbox does not belong to the requested headless run or display mode.")

    def request(self, op, timeout=30, **params):
        request_id = uuid.uuid4().hex
        request_path = self.path / "in" / (request_id + ".json")
        response_path = self.path / "out" / (request_id + ".json")
        temporary = request_path.with_suffix(".tmp")
        message = {"op": op, "run_id": self.run_id, **params}
        temporary.write_text(json.dumps(message, allow_nan=False), encoding="utf-8")
        retry_sharing_violation(lambda: temporary.replace(request_path))
        deadline = time.monotonic() + timeout
        while not response_path.is_file():
            if time.monotonic() >= deadline:
                raise TimeoutError(f"No reply for {op} ({request_id}); request outcome is unknown.")
            time.sleep(0.01 if op == "bridge" else 0.1)
        reply = read_json(response_path)
        if (reply.get("profile"), reply.get("run_id"), reply.get("id")) != (
            PROFILE, self.run_id, request_id
        ):
            raise RuntimeError("The reply does not belong to this request.")
        retry_sharing_violation(request_path.unlink)
        if reply.get("ok") is not True:
            raise RuntimeError(f"Game refused {op}: {reply.get('error')}")
        return reply["data"]

    def load(self, seed=None, timeout=165):
        self.request("load", **({"seed": seed} if seed is not None else {}))
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            status = self.request("status")
            if status["phase"] == "load_failed":
                raise RuntimeError(f"Scenario load failed: {status['load_error']}")
            if status["phase"] == "mission":
                return status
            time.sleep(0.5)
        raise TimeoutError("The scenario did not finish loading.")


def has_result(state):
    """Stop a smoke observation on an outcome, even before the native end flag."""
    return state.get("mission_ended") is True or state.get("mission_status") in ("Victory", "Defeat")


def observe_spectator(mailbox, state, seconds, stop):
    """Start once. Poll in real time so a long pause or 0.1× never times out a step."""
    if not mailbox.spectator:
        raise ValueError("Expected an interactive spectator mailbox")
    if has_result(state):
        return
    elapsed = state["elapsed_seconds"]
    status = mailbox.request("spectate", seconds=seconds)
    last_sample, last_rate = -math.inf, None
    message_handled = False
    try:
        while True:
            if status["phase"] != "mission":
                raise RuntimeError("Spectator left the mission")
            now, rate = status["elapsed_seconds"], status["speed"]
            if not math.isfinite(now) or now < elapsed or not math.isfinite(rate) or rate < 0:
                raise RuntimeError("Invalid spectator clock")
            elapsed = now
            finished = status["spectator_finished"] or has_result(status)
            mailbox.viewer_paused = status["paused"] or rate == 0 or status["message_paused"]
            if finished or rate != last_rate or now - last_sample >= 30:
                yield {"op": "observe", "data": {"status": status}}
                last_sample, last_rate = now, rate
            if finished or stop.is_set():
                return
            if status["message_paused"] and not message_handled:
                # An ordinary notification can be cleared. Leave choices, menus
                # and manual pauses to the viewer, including a concurrent click.
                ack = mailbox.request("ack")
                yield {"op": "ack", "data": ack}
                status = ack["status"]
                message_handled = True
                continue
            if not status["message_paused"]:
                message_handled = False
            if stop.wait(0.4):
                return
            status = mailbox.request("status")
    finally:
        mailbox.viewer_paused = False


def advance(mailbox, state, seconds, interval, speed, ack_messages=False):
    """Observe up to a clock target or the first result, clearing notices only to resume."""
    if has_result(state):
        return
    elapsed = state["elapsed_seconds"]
    if not math.isfinite(elapsed):
        raise RuntimeError("The initial game clock is invalid.")
    target = elapsed + seconds
    acks_without_progress = 0
    while elapsed < target:
        remaining = max(0.05, min(interval, target - elapsed))
        receipt = mailbox.request("step", seconds=remaining, speed=speed,
                                  timeout=max(30, 1.5 * remaining) + 15)
        yield {"op": "step", "data": receipt}
        if receipt["reason"] in ("mission_ended", "mission_result") or has_result(receipt["status"]):
            return
        current = receipt["status"]["elapsed_seconds"]
        if not math.isfinite(current) or current < elapsed:
            raise RuntimeError("The game clock is invalid or moved backwards.")
        if receipt["reason"] == "target_reached" and current == elapsed:
            raise RuntimeError("The controller reported a completed step without clock progress.")
        if current > elapsed:
            acks_without_progress = 0
        elapsed = current
        if receipt["reason"] == "target_reached":
            continue
        if receipt["reason"] == "message_pause" and elapsed >= target:
            return
        if receipt["reason"] != "message_pause" or not ack_messages:
            raise RuntimeError(f"Simulation stopped: {receipt['reason']}")
        if acks_without_progress >= MAX_ACKS_WITHOUT_PROGRESS:
            raise RuntimeError("Repeated message pauses without clock progress.")
        ack = mailbox.request("ack")
        yield {"op": "ack", "data": ack}
        if has_result(ack["status"]):
            return
        if not ack["acknowledged"]:
            raise RuntimeError(f"Message acknowledgement stopped: {ack['reason']}")
        after_ack = ack["status"]["elapsed_seconds"]
        if not math.isfinite(after_ack) or after_ack < elapsed:
            raise RuntimeError("The game clock is invalid or moved backwards on acknowledgement.")
        acks_without_progress = 0 if after_ack > elapsed else acks_without_progress + 1
        elapsed = after_ack


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mailbox", type=Path)
    parser.add_argument("run_id")
    parser.add_argument("--load", action="store_true", help="Start the scenario selected by the launcher")
    parser.add_argument("--seed", type=int, help="Seed the game's two exposed random generators on load")
    parser.add_argument("--seconds", type=float, default=0, help="Additional simulated seconds to observe")
    parser.add_argument("--interval", type=float, default=30, help="Simulated seconds per journal entry")
    parser.add_argument("--speed", type=int, choices=SPEEDS, default=1)
    parser.add_argument("--ack-messages", action="store_true",
                        help="Acknowledge scripted notices to resume a step, stopping at choices or results")
    parser.add_argument("--journal", type=Path, help="Create a new JSONL file (existing files are preserved)")
    args = parser.parse_args()
    if args.seed is not None and (not args.load or not -(2**31) <= args.seed < 2**31):
        parser.error("--seed requires --load and a signed 32-bit integer")
    if not math.isfinite(args.seconds) or args.seconds < 0 or not 0.05 <= args.interval <= 3600:
        parser.error("Use finite nonnegative seconds and a 0.05 to 3600 second interval")
    try:
        mailbox = Mailbox(args.mailbox, args.run_id)
        with ExitStack() as stack:
            output = stack.enter_context(args.journal.open("x", encoding="utf-8")) if args.journal else sys.stdout
            status = mailbox.load(args.seed) if args.load else mailbox.request("status")
            print(json.dumps({"op": "status", "data": status}), file=output, flush=True)
            if args.seconds and status["phase"] != "mission":
                raise RuntimeError("Use --load on a fresh session before advancing the clock.")
            for event in advance(mailbox, status, args.seconds, args.interval, args.speed, args.ack_messages):
                print(json.dumps(event), file=output, flush=True)
    except (OSError, ValueError, RuntimeError) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
