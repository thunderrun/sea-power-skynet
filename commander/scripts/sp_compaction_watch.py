#!/usr/bin/env python3
"""Compaction-safe battlefield monitoring & auto-pause watchdog for Sea Power.

Detects orchestrator context compaction or unmonitored silence via:
- Heartbeat / turn-gap staleness (coordinated with `sp_tactical_watch.py` lease)
- Antigravity conversation SQLite DB step-progression staleness (read-only MAX(idx) + mtime)
- Transcript/log compaction markers and log mtime staleness
- Optional `--pause-on-urgent` zero-cheat combat emergency guard

Safety guarantees:
- Never sends `paused: false` (never unpauses or changes time compression > 1).
- Only pauses when `inMission && !paused && !missionEnded && !debriefOpen &&
  !sceneTransitionInProgress && !menuOpen && !messagePaused`.
- Latches `paused_by_watcher` and enforces an explicit re-arm invariant so a manual
  player unpause during ongoing compaction never triggers a pause/unpause fight.
- Strictly zero-cheat: reads only `mine == true` units from `GET /units`.

Usage:
  python sp_compaction_watch.py heartbeat --conversation-id <ID>
  python sp_compaction_watch.py watch --stale-seconds 25 --pause-on-urgent
  python sp_compaction_watch.py --stale-seconds 25 --auto-conversation
"""

import argparse
import ctypes
import glob
import json
import math
import os
import re
import sqlite3
import sys
import tempfile
import time
from pathlib import Path

from sp_ops import (
    DEFAULT_BASE, is_raft, mission_seconds, req, result_pending, scope_state,
)

DEFAULT_HEARTBEAT_FILE = os.path.join(
    tempfile.gettempdir(), "seapower_orchestrator_heartbeat.json"
)
DEFAULT_STATE_FILE = os.path.join(
    tempfile.gettempdir(), "seapower_compaction_watch_state.json"
)
def get_default_conversations_dir():
    """Resolve the Antigravity conversations directory dynamically at runtime."""
    return os.path.join(str(Path.home()), ".gemini", "antigravity", "conversations")


DEFAULT_CONVERSATIONS_DIR = get_default_conversations_dir()

URGENT_KEYWORDS = (
    "vampire", "missile", "torpedo", "racket", "under fire", "we've been",
    "hit", "damage", "fire", "flood", "sinking", "destroyed", "sunk",
    "winchester", "bingo", "low fuel",
)

COMPACTION_LINE_RE = re.compile(
    r"^\s*(?:\[[^\]]+\]\s*|\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?\s*)*"
    r"(?:(?:event|type|status|phase|kind)\s*[:=]\s*)?"
    r"(COMPACTION_STARTED|context_compaction|compacting[_\s]+context)\b",
    re.IGNORECASE,
)

COMPACTION_JSON_VALUES = frozenset({
    "compaction_started",
    "context_compaction",
    "compacting_context",
    "compacting",
})


def _safe_float(val, default=0.0):
    """Safely convert a JSON/external value to a finite float, falling back to `default`."""
    if val is None or isinstance(val, bool):
        return float(default)
    try:
        parsed = float(val)
    except (TypeError, ValueError):
        return float(default)
    return parsed if math.isfinite(parsed) else float(default)


def read_json(path):
    """Best-effort JSON dict reader; returns {} on missing or malformed files."""
    if not path:
        return {}
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
            return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def atomic_write_json(path, data):
    """Atomically write JSON to `path` using a sibling temporary file + os.replace."""
    if not path:
        return
    parent = os.path.dirname(os.path.abspath(path))
    if parent:
        os.makedirs(parent, exist_ok=True)
    tmp_path = "%s.%d.%d.tmp" % (path, os.getpid(), time.time_ns())
    try:
        with open(tmp_path, "w", encoding="utf-8") as f:
            json.dump(data, f, indent=2)
            f.flush()
            try:
                os.fsync(f.fileno())
            except OSError:
                pass
        os.replace(tmp_path, path)
    finally:
        if os.path.exists(tmp_path):
            try:
                os.remove(tmp_path)
            except OSError:
                pass


def is_pid_alive(pid):
    """Check whether `pid` currently refers to a live OS process."""
    if isinstance(pid, bool) or not isinstance(pid, int) or pid <= 0:
        return False
    if os.name == "nt":
        k32 = ctypes.windll.kernel32
        PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
        STILL_ACTIVE = 259
        handle = k32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, int(pid))
        if not handle:
            return ctypes.GetLastError() == 5  # ERROR_ACCESS_DENIED => alive
        try:
            exit_code = ctypes.c_ulong(0)
            if not k32.GetExitCodeProcess(handle, ctypes.byref(exit_code)):
                return False
            return exit_code.value == STILL_ACTIVE
        finally:
            k32.CloseHandle(handle)
    try:
        os.kill(int(pid), 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return False
    return True


def write_heartbeat(
    heartbeat_file=DEFAULT_HEARTBEAT_FILE,
    lease_seconds=0.0,
    conversation_id=None,
    owner="orchestrator",
    status="active",
    now=None,
):
    """Write an orchestrator heartbeat atomically, resetting pausedByWatcher."""
    ts = float(time.time() if now is None else now)
    existing = read_json(heartbeat_file)
    lease_sec = max(0.0, float(lease_seconds or 0.0))
    conv_id = conversation_id if conversation_id is not None else existing.get("conversationId")
    payload = {
        "updatedAt": ts,
        "leaseUntil": (ts + lease_sec) if lease_sec > 0.0 else 0.0,
        "activeWatchPid": None,
        "conversationId": conv_id,
        "owner": owner,
        "status": status,
        "pausedByWatcher": False,
    }
    atomic_write_json(heartbeat_file, payload)
    return payload


def touch_watch_lease(
    heartbeat_file=DEFAULT_HEARTBEAT_FILE,
    lease_seconds=10.0,
    pid=None,
    now=None,
):
    """Renew an active sp_tactical_watch lease in the shared heartbeat file."""
    ts = float(time.time() if now is None else now)
    existing = read_json(heartbeat_file)
    watch_pid = os.getpid() if pid is None else pid
    payload = dict(existing)
    payload.update({
        "updatedAt": ts,
        "leaseUntil": ts + max(0.0, float(lease_seconds)),
        "activeWatchPid": watch_pid,
        "owner": existing.get("owner") or "orchestrator",
        "status": "tactical_watch",
        "pausedByWatcher": False,
    })
    atomic_write_json(heartbeat_file, payload)
    return payload


def release_watch_lease(
    heartbeat_file=DEFAULT_HEARTBEAT_FILE,
    pid=None,
    now=None,
):
    """Release an sp_tactical_watch PID lease and refresh updatedAt for turn handoff."""
    ts = float(time.time() if now is None else now)
    existing = read_json(heartbeat_file)
    watch_pid = os.getpid() if pid is None else pid
    payload = dict(existing)
    cur_pid = existing.get("activeWatchPid")
    if cur_pid in (None, watch_pid):
        payload["activeWatchPid"] = None
        payload["leaseUntil"] = 0.0
    payload["updatedAt"] = ts
    if payload.get("status") == "tactical_watch":
        payload["status"] = "active"
    payload["pausedByWatcher"] = False
    atomic_write_json(heartbeat_file, payload)
    return payload


def record_pause_state(
    state_file,
    heartbeat_file,
    state,
    reason,
    paused_at,
    mission_secs,
):
    """Persist pause metadata to both state JSON and heartbeat JSON."""
    pause_fields = {
        "pausedByWatcher": True,
        "pauseReason": reason,
        "pausedAt": paused_at,
        "missionSeconds": mission_secs,
    }
    if state is not None:
        state.update(pause_fields)
        atomic_write_json(state_file, state)
    if heartbeat_file:
        hb = read_json(heartbeat_file)
        hb.update(pause_fields)
        atomic_write_json(heartbeat_file, hb)


def is_lease_active(hb, now, pid_checker=is_pid_alive):
    """Return True if an active sp_tactical_watch lease currently protects the game."""
    if not isinstance(hb, dict):
        return False
    lease_until = _safe_float(hb.get("leaseUntil"), 0.0)
    if lease_until <= float(now):
        return False
    pid = hb.get("activeWatchPid")
    if pid is None:
        return True
    return bool(pid_checker(pid))


def evaluate_heartbeat_staleness(hb, now, baseline_floor, stale_seconds):
    """Evaluate orchestrator heartbeat staleness anchored by baseline_floor.

    Returns `(is_stale, reason, effective_baseline)`.
    """
    hb_dict = hb if isinstance(hb, dict) else {}
    hb_updated = _safe_float(hb_dict.get("updatedAt"), 0.0)
    effective_baseline = max(hb_updated, float(baseline_floor))
    age = float(now) - effective_baseline
    if age > float(stale_seconds):
        return True, "heartbeat_stale", effective_baseline
    return False, None, effective_baseline


def resolve_conversation_db(
    conversation_db=None,
    conversation_id=None,
    heartbeat=None,
    auto_conversation=False,
    conversations_dir=None,
):
    """Resolve the target Antigravity conversation SQLite DB path (to pin once)."""
    conv_dir = conversations_dir if conversations_dir is not None else get_default_conversations_dir()
    if conversation_db:
        return os.path.abspath(conversation_db)
    cid = conversation_id or (heartbeat or {}).get("conversationId")
    if cid:
        name = cid if str(cid).endswith(".db") else ("%s.db" % cid)
        return os.path.abspath(os.path.join(conv_dir, name))
    if auto_conversation and conv_dir and os.path.isdir(conv_dir):
        candidates = glob.glob(os.path.join(conv_dir, "*.db"))
        best_path = None
        best_mtime = -1.0
        for path in candidates:
            try:
                st = os.stat(path)
            except OSError:
                continue
            if st.st_mtime > best_mtime:
                best_mtime = st.st_mtime
                best_path = path
        if best_path:
            return os.path.abspath(best_path)
    return None


def inspect_conversation_db(db_path, timeout=0.5):
    """Read-only inspection of Antigravity conversation DB.

    Opens strictly with `mode=ro` URI and queries ONLY `SELECT MAX(idx) FROM steps`
    plus `.db` / `.db-wal` file mtimes. Never scans binary protobuf payloads.
    """
    if not db_path or not os.path.isfile(db_path):
        return {"ok": False, "max_idx": None, "mtime": None, "error": "missing"}

    mtime = None
    for candidate in (db_path, db_path + "-wal"):
        try:
            st = os.stat(candidate)
            if mtime is None or st.st_mtime > mtime:
                mtime = st.st_mtime
        except OSError:
            pass

    conn = None
    try:
        uri = Path(db_path).resolve().as_uri() + "?mode=ro"
        conn = sqlite3.connect(uri, uri=True, timeout=timeout)
        row = conn.execute("SELECT MAX(idx) FROM steps").fetchone()
        max_idx = row[0] if row else None
        return {"ok": True, "max_idx": max_idx, "mtime": mtime, "error": None}
    except (sqlite3.Error, OSError, ValueError) as exc:
        return {"ok": False, "max_idx": None, "mtime": mtime, "error": str(exc)}
    finally:
        if conn is not None:
            try:
                conn.close()
            except sqlite3.Error:
                pass


def evaluate_db_staleness(
    db_state,
    db_info,
    now,
    baseline_floor,
    stale_seconds,
    in_mission_unpaused,
):
    """Track step progression & DB/WAL mtime staleness without false triggers.

    Mutates `db_state` in place and returns `(is_stale, reason, step_advanced)`.
    """
    step_advanced = False
    if not db_info or not db_info.get("ok"):
        return False, None, False

    cur_idx = db_info.get("max_idx")
    cur_mtime = db_info.get("mtime")
    now_f = float(now)

    if db_state.get("last_progress_at") is None:
        db_state["last_idx"] = cur_idx
        db_state["last_mtime"] = cur_mtime
        db_state["last_progress_at"] = max(float(cur_mtime or 0.0), float(baseline_floor))
    else:
        prev_idx = db_state.get("last_idx")
        prev_mtime = db_state.get("last_mtime")
        idx_advanced = cur_idx is not None and (prev_idx is None or cur_idx > prev_idx)
        mtime_advanced = cur_mtime is not None and (prev_mtime is None or cur_mtime > prev_mtime)
        if idx_advanced or mtime_advanced:
            db_state["last_idx"] = cur_idx
            db_state["last_mtime"] = cur_mtime
            db_state["last_progress_at"] = now_f
            if idx_advanced:
                db_state["last_step_advance_at"] = now_f
                step_advanced = True

    if not in_mission_unpaused:
        return False, None, step_advanced

    effective_base = max(float(db_state["last_progress_at"]), float(baseline_floor))
    if now_f - effective_base > float(stale_seconds):
        return True, "db_step_stale", step_advanced
    return False, None, step_advanced


def is_compaction_log_line(line):
    """Match only explicit structured compaction marker lines (never arbitrary prose)."""
    if not line:
        return False
    stripped = line.strip()
    if not stripped:
        return False
    if stripped.startswith("{"):
        try:
            obj = json.loads(stripped)
            if isinstance(obj, dict):
                if obj.get("compacting") is True:
                    return True
                for key in ("event", "type", "status", "phase", "kind"):
                    val = obj.get(key)
                    if isinstance(val, str) and val.strip().lower() in COMPACTION_JSON_VALUES:
                        return True
        except ValueError:
            pass
    return bool(COMPACTION_LINE_RE.match(stripped))


def evaluate_log_compaction(
    log_path,
    log_state,
    now,
    baseline_floor,
    stale_seconds,
    in_mission_unpaused,
):
    """Tail `--watch-log` for explicit compaction markers or log mtime staleness.

    Mutates `log_state` in place and returns `(triggered, reason, log_advanced)`.
    """
    if not log_path:
        return False, None, False
    now_f = float(now)
    try:
        st = os.stat(log_path)
    except OSError:
        return False, None, False

    if not log_state.get("initialized"):
        log_state["initialized"] = True
        log_state["offset"] = st.st_size
        log_state["last_mtime"] = st.st_mtime
        log_state["last_progress_at"] = max(st.st_mtime, float(baseline_floor))
        return False, None, False

    log_advanced = False
    offset = int(log_state.get("offset") or 0)
    if st.st_size < offset:
        offset = 0

    new_lines = []
    if st.st_size > offset:
        try:
            with open(log_path, "r", encoding="utf-8", errors="replace") as f:
                f.seek(offset)
                chunk = f.read()
                new_offset = f.tell()
            if chunk:
                new_lines = chunk.splitlines()
                offset = new_offset
                log_advanced = True
        except OSError:
            pass

    log_state["offset"] = offset
    if log_state.get("last_progress_at") is None:
        log_state["last_progress_at"] = max(st.st_mtime, float(baseline_floor))
    prev_mtime = log_state.get("last_mtime")
    if log_advanced or (prev_mtime is None or st.st_mtime > prev_mtime):
        log_state["last_mtime"] = st.st_mtime
        log_state["last_progress_at"] = now_f
        log_state["last_log_advance_at"] = now_f
        log_advanced = True

    for line in new_lines:
        if is_compaction_log_line(line):
            return True, "log_compaction_marker", log_advanced

    if in_mission_unpaused:
        effective_base = max(float(log_state["last_progress_at"]), float(baseline_floor))
        if now_f - effective_base > float(stale_seconds):
            return True, "log_stale", log_advanced

    return False, None, log_advanced


def seed_urgent_state(urgent_state, units=None, events=None):
    """Initialize baseline dead/health/event sets so pre-existing history doesn't trigger."""
    known_dead = set()
    known_health = {}
    for u in (units or []):
        if not u.get("mine") or is_raft(u):
            continue
        uid = u.get("id")
        if uid is None:
            continue
        if u.get("destroyed"):
            known_dead.add(uid)
        else:
            known_health[str(uid)] = {
                "dmg": float(u.get("damagePercent") or 0.0),
                "fires": int(u.get("fireCount") or 0),
                "flood": float(u.get("floodingPercent") or 0.0),
                "sinking": bool(u.get("isSinking")),
                "immobile": bool(u.get("immobile")),
            }
    seen_events = {(e.get("time"), e.get("text")) for e in (events or [])}
    urgent_state["known_dead"] = sorted(known_dead)
    urgent_state["known_health"] = known_health
    urgent_state["seen_events"] = [list(k) for k in seen_events]
    urgent_state["seeded"] = True


def evaluate_urgent_tactical(ms, pop, events, units, urgent_state):
    """Zero-cheat urgent combat detector (`OWN_LOSS`, `OWN_DAMAGE`, `POPUP_CHOICE`, `URGENT_EVENT`).

    Reads strictly `mine == true` units from `units`.
    """
    triggers = []
    if not urgent_state.get("seeded"):
        seed_urgent_state(urgent_state, units=units, events=events)

    # 1. Choice modals / result popups
    pop_data = pop or {}
    modals = pop_data.get("modals") or []
    if not pop_data.get("debriefOpen"):
        has_choice = (
            any(m.get("hasSecondaryAction") for m in modals)
            or (bool(modals) and result_pending(ms or {}))
            or (pop_data.get("menuOpen") and not pop_data.get("briefingOpen") and (modals or pop_data.get("modalCount")))
        )
        if has_choice:
            triggers.append("POPUP_CHOICE")

    # 2. Own-unit losses and new damage/fires/flooding/sinking/immobile
    known_dead = set(urgent_state.get("known_dead") or [])
    known_health = dict(urgent_state.get("known_health") or {})
    for u in (units or []):
        if not u.get("mine") or is_raft(u):
            continue
        uid = u.get("id")
        if uid is None:
            continue
        ukey = str(uid)
        if u.get("destroyed"):
            if uid not in known_dead:
                known_dead.add(uid)
                triggers.append("OWN_LOSS: %s %s" % (uid, u.get("name")))
            continue
        cur_h = {
            "dmg": float(u.get("damagePercent") or 0.0),
            "fires": int(u.get("fireCount") or 0),
            "flood": float(u.get("floodingPercent") or 0.0),
            "sinking": bool(u.get("isSinking")),
            "immobile": bool(u.get("immobile")),
        }
        prev_h = known_health.get(ukey)
        if prev_h is not None:
            if (cur_h["dmg"] > prev_h["dmg"] + 0.5
                    or cur_h["fires"] > prev_h["fires"]
                    or cur_h["flood"] > prev_h["flood"] + 1.0
                    or (cur_h["sinking"] and not prev_h["sinking"])
                    or (cur_h["immobile"] and not prev_h["immobile"])):
                triggers.append("OWN_DAMAGE: %s %s" % (uid, u.get("name")))
        known_health[ukey] = cur_h
    urgent_state["known_dead"] = sorted(known_dead)
    urgent_state["known_health"] = known_health

    # 3. Urgent mission events deduplicated strictly by (time, text)
    seen_events = {tuple(k) for k in (urgent_state.get("seen_events") or [])}
    for e in (events or []):
        ekey = (e.get("time"), e.get("text"))
        if ekey in seen_events:
            continue
        seen_events.add(ekey)
        txt = e.get("text") or ""
        low = txt.lower()
        if any(w in low for w in URGENT_KEYWORDS):
            triggers.append("URGENT_EVENT: %s" % txt)
    urgent_state["seen_events"] = [list(k) for k in seen_events]

    return triggers


def can_safe_pause(ms):
    """True iff the mission is actively running unpaused with no modal/menu/end-state."""
    if not isinstance(ms, dict) or not ms:
        return False
    return bool(
        ms.get("inMission") is True
        and ms.get("paused") is False
        and not ms.get("missionEnded")
        and not ms.get("debriefOpen")
        and not ms.get("sceneTransitionInProgress")
        and not ms.get("menuOpen")
        and not ms.get("messagePaused")
    )


def should_rearm_watcher(
    ms,
    hb,
    paused_at,
    now,
    step_advanced=False,
    log_advanced=False,
):
    """Explicit Re-Arm Invariant.

    Re-arms `paused_by_watcher = False` ONLY when the game is unpaused AND
    orchestrator activity (heartbeat, active watch lease, DB step, or log progress)
    occurred after `paused_at`. Prevents fighting a manual player unpause while
    compaction is still in progress.
    """
    if not isinstance(ms, dict) or ms.get("inMission") is not True or ms.get("paused") is not False:
        return False
    if paused_at is None:
        return True
    hb_dict = hb if isinstance(hb, dict) else {}
    hb_updated = _safe_float(hb_dict.get("updatedAt"), 0.0)
    lease_until = _safe_float(hb_dict.get("leaseUntil"), 0.0)
    return bool(
        hb_updated > _safe_float(paused_at, 0.0)
        or lease_until > float(now)
        or step_advanced
        or log_advanced
    )


def pause_game(base):
    """Pause the game safely via POST /time. Never sends paused: false."""
    return req(base, "POST", "/time", {"paused": True, "compression": 1})


def run_watch_step(ctx, now=None):
    """Execute one poll/evaluation iteration using `ctx` dict state.

    Returns a dict describing the step outcome (`action`, `reason`, `paused_by_watcher`).
    """
    now_f = float(time.time() if now is None else now)
    base = ctx["base"]
    stale_seconds = float(ctx["stale_seconds"])

    try:
        ms = req(base, "GET", "/mission").get("data") or {}
    except Exception:
        ms = {}

    hb = read_json(ctx["heartbeat_file"])

    # Pin DB lazily if heartbeat supplies conversationId later and no DB was pinned yet
    if (ctx.get("pinned_db") is None and not ctx.get("auto_conversation")
            and not ctx.get("conversation_db") and not ctx.get("conversation_id")
            and hb.get("conversationId")):
        ctx["pinned_db"] = resolve_conversation_db(
            heartbeat=hb,
            conversations_dir=ctx.get("conversations_dir"),
        )

    state = ctx.setdefault("state", {})
    if ms:
        if scope_state(state, base, ms):
            ctx["urgent_state"] = {}

    in_mission_unpaused = can_safe_pause(ms)
    baseline_floor = max(float(ctx["watch_started_at"]), float(ctx.get("rearm_baseline") or 0.0))

    # Inspect DB & log on every step so advancement is tracked accurately
    db_state = ctx.setdefault("db_state", {})
    db_info = inspect_conversation_db(ctx.get("pinned_db")) if ctx.get("pinned_db") else None
    db_stale, db_reason, step_advanced = evaluate_db_staleness(
        db_state, db_info, now_f, baseline_floor, stale_seconds, in_mission_unpaused
    )

    log_state = ctx.setdefault("log_state", {})
    log_trig, log_reason, log_advanced = evaluate_log_compaction(
        ctx.get("watch_log"), log_state, now_f, baseline_floor, stale_seconds, in_mission_unpaused
    )

    # Check Re-Arm Invariant if currently latched
    if ctx.get("paused_by_watcher"):
        paused_at = ctx.get("paused_at")
        step_after = bool(
            paused_at is not None
            and float(db_state.get("last_step_advance_at") or 0.0) > float(paused_at)
        ) or step_advanced
        log_after = bool(
            paused_at is not None
            and float(log_state.get("last_log_advance_at") or 0.0) > float(paused_at)
        ) or log_advanced
        if should_rearm_watcher(
            ms, hb, paused_at, now_f,
            step_advanced=step_after,
            log_advanced=log_after,
        ):
            ctx["paused_by_watcher"] = False
            ctx["paused_at"] = None
            ctx["rearm_baseline"] = now_f
            return {"action": "rearmed", "reason": None, "paused_by_watcher": False}
        return {"action": "latched", "reason": ctx.get("pause_reason"), "paused_by_watcher": True}

    if is_lease_active(hb, now_f):
        return {"action": "lease_suppressed", "reason": None, "paused_by_watcher": False}

    # Evaluate triggers when not suppressed and not latched
    triggers = []
    if ctx.get("pause_on_urgent") and in_mission_unpaused:
        try:
            pop = req(base, "GET", "/mission/popups").get("data") or {}
            events = (req(base, "GET", "/mission/events?limit=200").get("data") or {}).get("events") or []
            units = (req(base, "GET", "/units").get("data") or {}).get("units") or []
            urgent = evaluate_urgent_tactical(
                ms, pop, events, units, ctx.setdefault("urgent_state", {})
            )
            triggers.extend(urgent)
        except Exception:
            pass

    if log_trig and log_reason == "log_compaction_marker":
        triggers.append(log_reason)
    if db_stale and db_reason:
        triggers.append(db_reason)
    if log_trig and log_reason == "log_stale":
        triggers.append(log_reason)

    hb_stale, hb_reason, _ = evaluate_heartbeat_staleness(
        hb, now_f, baseline_floor, stale_seconds
    )
    if hb_stale and hb_reason:
        triggers.append(hb_reason)

    if not triggers:
        return {"action": "ok", "reason": None, "paused_by_watcher": False}

    reason = triggers[0]
    if not can_safe_pause(ms):
        return {"action": "guard_blocked", "reason": reason, "paused_by_watcher": False}

    try:
        pause_game(base)
    except Exception as exc:
        return {"action": "pause_error", "reason": "%s (%s)" % (reason, exc), "paused_by_watcher": False}

    ctx["paused_by_watcher"] = True
    ctx["paused_at"] = now_f
    ctx["pause_reason"] = reason
    m_secs = mission_seconds(ms)
    record_pause_state(
        ctx.get("state_file"),
        ctx.get("heartbeat_file"),
        state,
        reason,
        now_f,
        m_secs,
    )
    print(
        "[COMPACTION-WATCH] PAUSED game at t=%.0fs reason=%s" % (m_secs, reason),
        flush=True,
    )
    return {"action": "paused", "reason": reason, "paused_by_watcher": True}


def cmd_heartbeat(args):
    payload = write_heartbeat(
        heartbeat_file=args.heartbeat_file,
        lease_seconds=args.lease_seconds,
        conversation_id=args.conversation_id,
        owner=args.owner,
        status=args.status,
    )
    print(json.dumps(payload), flush=True)
    return payload


def cmd_watch(args):
    hb0 = read_json(args.heartbeat_file)
    pinned_db = resolve_conversation_db(
        conversation_db=args.conversation_db,
        conversation_id=args.conversation_id,
        heartbeat=hb0,
        auto_conversation=args.auto_conversation,
    )
    now0 = time.time()
    initial_log_state = {"initialized": False}
    if args.watch_log and not os.path.exists(args.watch_log):
        initial_log_state = {"initialized": True, "offset": 0, "last_progress_at": now0}
    ctx = {
        "base": args.base,
        "heartbeat_file": args.heartbeat_file,
        "state_file": args.state_file,
        "stale_seconds": args.stale_seconds,
        "watch_started_at": now0,
        "rearm_baseline": None,
        "conversation_db": args.conversation_db,
        "conversation_id": args.conversation_id,
        "auto_conversation": args.auto_conversation,
        "pinned_db": pinned_db,
        "watch_log": args.watch_log,
        "pause_on_urgent": args.pause_on_urgent,
        "paused_by_watcher": False,
        "paused_at": None,
        "pause_reason": None,
        "state": {},
        "db_state": {},
        "log_state": initial_log_state,
        "urgent_state": {},
    }

    if args.pause_on_urgent:
        try:
            events0 = (req(args.base, "GET", "/mission/events?limit=200").get("data") or {}).get("events") or []
            units0 = (req(args.base, "GET", "/units").get("data") or {}).get("units") or []
            seed_urgent_state(ctx["urgent_state"], units=units0, events=events0)
        except Exception:
            pass

    deadline = (now0 + float(args.seconds)) if args.seconds is not None else None
    while deadline is None or time.time() < deadline:
        res = run_watch_step(ctx)
        if res["action"] == "paused" and args.exit_on_pause:
            return res
        if deadline is not None and time.time() >= deadline:
            break
        time.sleep(max(0.05, float(args.poll)))
    return {"action": "completed", "reason": None, "paused_by_watcher": ctx["paused_by_watcher"]}


def build_parser():
    p = argparse.ArgumentParser(
        description="Compaction-safe Sea Power battlefield watcher & heartbeat utility"
    )
    sub = p.add_subparsers(dest="subcommand")

    hb = sub.add_parser("heartbeat", help="Update orchestrator heartbeat JSON atomically")
    hb.add_argument("--heartbeat-file", default=DEFAULT_HEARTBEAT_FILE, help="Path to heartbeat JSON")
    hb.add_argument("--lease-seconds", type=float, default=0.0, help="Optional lease duration in seconds")
    hb.add_argument("--conversation-id", default=None, help="Antigravity conversation ID")
    hb.add_argument("--owner", default="orchestrator", help="Heartbeat owner label")
    hb.add_argument("--status", default="active", help="Heartbeat status string")

    w = sub.add_parser("watch", help="Watch for orchestrator compaction/stall and pause safely")
    w.add_argument("seconds", nargs="?", type=float, default=None, help="Optional max watch duration in seconds")
    w.add_argument("--base", default=DEFAULT_BASE, help="Bridge base URL")
    w.add_argument("--heartbeat-file", default=DEFAULT_HEARTBEAT_FILE, help="Path to heartbeat JSON")
    w.add_argument("--stale-seconds", type=float, default=25.0, help="Staleness threshold before auto-pausing")
    w.add_argument("--poll", type=float, default=2.0, help="Polling interval in real seconds")

    db_grp = w.add_mutually_exclusive_group()
    db_grp.add_argument("--conversation-db", default=None, help="Explicit Antigravity conversation .db path")
    db_grp.add_argument("--conversation-id", default=None, help="Antigravity conversation ID")
    db_grp.add_argument("--auto-conversation", action="store_true", help="Auto-detect and pin newest conversation .db at startup")

    w.add_argument("--watch-log", default=None, help="Optional transcript/log file to tail for compaction markers/staleness")
    w.add_argument("--pause-on-urgent", action="store_true", help="Also pause immediately on urgent combat events/losses/choice modals when no tactical watch lease is active")
    w.add_argument("--exit-on-pause", action="store_true", help="Exit after triggering a watcher pause")
    w.add_argument("--state-file", default=DEFAULT_STATE_FILE, help="Path to persisted watcher state JSON")
    return p


def parse_args(argv=None):
    raw = list(sys.argv[1:] if argv is None else argv)
    if not raw or raw[0] not in ("heartbeat", "watch", "-h", "--help"):
        raw = ["watch"] + raw
    return build_parser().parse_args(raw)


def main(argv=None):
    args = parse_args(argv)
    if args.subcommand == "heartbeat":
        return cmd_heartbeat(args)
    return cmd_watch(args)


if __name__ == "__main__":
    main()
