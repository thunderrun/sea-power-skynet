"""Compare UK campaign attempts from isolated checkpoints and resume a local batch."""

import argparse
from contextlib import contextmanager
import hashlib
import importlib
import json
import os
from pathlib import Path
import sys
import tempfile

import campaign_results as results


# These two events accept CompleteDefeat as their minimum native result.
SETBACKS = (3, 18)
DEFEATS = ("CompleteDefeat", "CrushingDefeat", "DecisiveDefeat", "MajorDefeat",
           "Defeat", "MinorDefeat", "MarginalDefeat", "TechnicalDefeat", "Draw")


class RetryableError(RuntimeError):
    """A failed attempt with a confirmed safe exit and no outstanding write."""


@contextmanager
def _exclusive(directory):
    """Release the lock on process exit, including an interrupted callback."""
    directory.mkdir(parents=True, exist_ok=True)
    with (directory / ".batch.lock").open("a+b") as lock:
        try:
            if os.name == "nt":
                import msvcrt
                lock.seek(0)
                msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as error:
            raise RuntimeError(f"Cannot lock batch output {directory}") from error
        yield


def _write(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as stream:
        stream.write(data)
        stream.flush()
        os.fsync(stream.fileno())
    Path(stream.name).replace(path)


def _save(output, manifest, status):
    manifest["status"] = status
    data = json.dumps(manifest, indent=2, allow_nan=False) + "\n"
    _write(output / "manifest.json", data.encode("utf-8"))
    return manifest


def _verified(path, digest):
    data = path.read_bytes()
    if hashlib.sha256(data).hexdigest() != digest:
        raise ValueError(f"Save has changed since it was recorded: {path}")
    return data


def _mirror(output, manifest):
    data = _verified(output / manifest["checkpoint"], manifest["sha256"])
    _write(output / "best.sav", data)


def _open(start, output, through):
    path = output / "manifest.json"
    if path.exists():
        state = json.loads(path.read_text(encoding="utf-8"))
        if state.get("version") != 1:
            raise ValueError("Unsupported batch manifest.")
        _verified(start, state["start_sha256"])
        return state
    if (output / "best.sav").exists() or (output / "start.sav").exists():
        raise ValueError("Existing saves without a manifest. Choose a fresh output directory.")
    data = start.read_bytes()
    digest = hashlib.sha256(data).hexdigest()
    result = results.read_result(start, through)
    _write(output / "start.sav", data)
    state = dict(version=1, start_sha256=digest, checkpoint="start.sav", sha256=digest,
                 result=result, attempts=[])
    return _save(output, state, "ready")


def _record(output, manifest, entry, candidate):
    index = entry["index"]
    data = Path(candidate).read_bytes()
    name = f"{index:02}-{entry['attempt']:03}.sav"
    if (output / name).exists():
        name = f"{index:02}-{entry['attempt']:03}-recovered.sav"
    _write(output / name, data)
    entry.update(save=name, sha256=hashlib.sha256(data).hexdigest())
    result = results.read_result(output / name, index)
    entry["result"] = result
    previous = set(manifest["result"]["completed"])
    completed = set(result["completed"])
    if not previous <= completed:
        reason = "The candidate lost completed events."
    elif not result["complete"]:
        reason = "The requested event is still incomplete."
    elif (completed - previous).intersection(results.MAIN) - {index}:
        reason = "The candidate also advanced another mandatory mission."
    elif index in results.EPILOGUE:
        reason = None if result["combat_complete"] else "The UK08 victory is missing."
    elif result["victory"] or (index in SETBACKS and result["result"] in DEFEATS):
        reason = None
    else:
        reason = "The native result does not permit progression."
    if reason:
        entry.update(state="rejected", error=reason)
    else:
        entry.update(state="eligible")


def _perfect(result):
    return (result["result"] == "DecisiveVictory" and result["civilian_penalty"] == 0
            and (result["index"] != 18 or (result.get("uk05_san_luis_sunk") is True
                                           and result.get("uk05_sound_cleared") is True))
            and result["civilian_campaign_point_penalty"] == 0
            and all(count == 0 for count in result["losses"].values())
            and result["amphibious_lost"] in (None, 0)
            and not any(result["allied"].values()))


def reconcile(output: Path, *, candidate=None, confirm_no_write=False):
    """Resolve one interrupted attempt after checking the game and its save files."""
    if (candidate is not None) == bool(confirm_no_write):
        raise ValueError("Supply either the recovered candidate or confirm_no_write=True.")
    output = Path(output).resolve()
    with _exclusive(output):
        manifest = json.loads((output / "manifest.json").read_text(encoding="utf-8"))
        if manifest["status"] != "unknown":
            raise ValueError("No unresolved attempt.")
        entry = manifest["attempts"][-1]
        if confirm_no_write:
            entry.update(state="retryable", resolution="confirmed_no_write")
        else:
            _record(output, manifest, entry, candidate)
            entry["resolution"] = "recovered"
        return _save(output, manifest, "ready")


def reopen_last(output: Path):
    """Reconsider the most recently selected mission with a larger attempt budget."""
    output = Path(output).resolve()
    with _exclusive(output):
        path = output / "manifest.json"
        original = path.read_bytes()
        manifest = json.loads(original)
        trials = manifest["attempts"]
        selected = [entry for entry in trials if entry.get("selected")]
        if manifest.get("version") != 1 or manifest["status"] != "complete" or not selected:
            raise ValueError("A completed batch with a selected mission is required.")
        last = selected[-1]
        index = last["index"]
        if (index not in results.MAIN or set(results.EPILOGUE).intersection(manifest["result"]["completed"])
                or any(e["index"] > index or e["state"] == "unknown" for e in trials)):
            raise ValueError("Cannot reopen after a later attempt or epilogue event.")
        previous = selected[-2] if len(selected) > 1 else None
        source = previous["save"] if previous else "start.sav"
        digest = previous["sha256"] if previous else manifest["start_sha256"]
        if (last["state"] != "eligible" or last["save"] != manifest["checkpoint"]
                or last["sha256"] != manifest["sha256"] or last["source"] != source
                or (previous and previous["index"] >= index)):
            raise ValueError("The selected checkpoint chain is inconsistent.")
        _verified(output / last["save"], last["sha256"])
        data = _verified(output / source, digest)
        result = results.read_result(output / source, previous["index"] if previous else index)
        if index in result["completed"]:
            raise ValueError("The source already completed the requested event.")
        del last["selected"]
        manifest.update(checkpoint=source, sha256=digest, result=result)
        _save(output, manifest, "ready")
        try:
            _write(output / "best.sav", data)
        except OSError:
            _write(path, original)
            raise
        return manifest


def run_batch(start: Path, output: Path, play, *, attempts=2, through=25, start_index=None,
              stop_on_perfect=False, finish=None):
    """Run up to attempts trials per mandatory index, including previous trials.

    play(private_checkpoint, native_index, attempt_number) returns a finished
    campaign save. Resolve intervening text events inside play. After UK08,
    optionally call finish with the same signature for any remaining epilogue.
    Return the manifest. An unknown outcome requires explicit reconciliation.
    """
    if type(attempts) is not int or attempts < 1:
        raise ValueError("attempts must be a positive integer.")
    if not callable(play) or (finish is not None and not callable(finish)):
        raise TypeError("play and finish must be callable.")
    if through not in results.MAIN or (start_index is not None and
                                       (start_index not in results.MAIN or start_index > through)):
        raise ValueError(f"Choose ordered mandatory indices from {results.MAIN}.")
    output = Path(output).resolve()
    with _exclusive(output):
        manifest = _open(Path(start), output, through)
        if manifest["status"] == "unknown":
            return manifest
        _mirror(output, manifest)
        events = [i for i in results.MAIN if i <= through]
        if start_index and any(i < start_index and i not in manifest["result"]["completed"] for i in events):
            raise ValueError("The requested start index skips an incomplete mandatory event.")
        if finish is not None and through == 25:
            events.extend(results.EPILOGUE)
        for index in events:
            if index in manifest["result"]["completed"]:
                continue
            epilogue = index in results.EPILOGUE
            if epilogue and not manifest["result"]["combat_complete"]:
                return _save(output, manifest, "blocked")
            trials = [e for e in manifest["attempts"] if e["index"] == index]
            eligible = [e for e in trials if e["state"] == "eligible"]
            while len(trials) < attempts:
                if eligible and (epilogue or (stop_on_perfect and any(_perfect(e["result"]) for e in eligible))):
                    break
                number = len(trials) + 1
                private = output / f"{index:02}-{number:03}-input.sav"
                _write(private, _verified(output / manifest["checkpoint"], manifest["sha256"]))
                entry = dict(index=index, attempt=number, source=manifest["checkpoint"], state="unknown")
                trials.append(entry)
                manifest["attempts"].append(entry)
                # A crash or lost reply must never cause an automatic replay.
                _save(output, manifest, "unknown")
                try:
                    candidate = (finish if epilogue else play)(private, index, number)
                    _record(output, manifest, entry, candidate)
                except RetryableError as error:
                    entry.update(state="retryable", error=str(error))
                except Exception as error:
                    entry["error"] = f"{type(error).__name__}: {error}"
                    return _save(output, manifest, "unknown")
                _save(output, manifest, "ready")
                if entry["state"] == "eligible":
                    eligible.append(entry)
            if not eligible:
                return _save(output, manifest, "blocked")
            best = max(eligible, key=lambda e: results.rank(e["result"]))
            _verified(output / best["save"], best["sha256"])
            best["selected"] = True
            manifest.update(checkpoint=best["save"], sha256=best["sha256"], result=best["result"])
            _save(output, manifest, "ready")
            _mirror(output, manifest)
        if through == 25 and not manifest["result"]["combat_complete"]:
            return _save(output, manifest, "blocked")
        return _save(output, manifest, "complete")


def _callback(spec):
    module, name = spec.split(":", 1)
    callback = getattr(importlib.import_module(module), name)
    if not callable(callback):
        raise ValueError(f"Expected a callable for {spec}.")
    return callback


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("start", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--play", required=True, metavar="MODULE:FUNCTION")
    parser.add_argument("--finish", metavar="MODULE:FUNCTION")
    parser.add_argument("--attempts", type=int, default=2)
    parser.add_argument("--through", type=int, choices=results.MAIN, default=25)
    parser.add_argument("--start-index", type=int, choices=results.MAIN)
    parser.add_argument("--stop-on-perfect", action="store_true")
    recovery = parser.add_mutually_exclusive_group()
    recovery.add_argument("--recover", type=Path, help="Use a verified save from an unresolved attempt")
    recovery.add_argument("--confirm-no-write", action="store_true", help="Confirm no save write is pending")
    args = parser.parse_args()
    try:
        play = _callback(args.play)
        finish = _callback(args.finish) if args.finish else None
        if args.recover or args.confirm_no_write:
            reconcile(args.output, candidate=args.recover, confirm_no_write=args.confirm_no_write)
        state = run_batch(args.start, args.output, play, attempts=args.attempts, through=args.through,
                          start_index=args.start_index, stop_on_perfect=args.stop_on_perfect, finish=finish)
    except (OSError, ValueError, RuntimeError, ImportError, AttributeError) as error:
        parser.exit(1, f"{error}\n")
    print(json.dumps(state, indent=2))
    if state["status"] != "complete":
        parser.exit(2)


if __name__ == "__main__":
    # A callback importing RetryableError must use this module's exception class.
    sys.modules["batch"] = sys.modules[__name__]
    main()
