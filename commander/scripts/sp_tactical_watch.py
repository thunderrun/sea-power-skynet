#!/usr/bin/env python3
"""Monitor changes in the player picture through Skynet Commander.

The default watch leaves the game untouched. Use --speed for an initial
clock change or --auto-ack to dismiss informational notices. Report new
aircraft and approaching contacts to the operator without ordering units.
"""

import argparse
import os
import time

from sp_compaction_watch import (
    DEFAULT_HEARTBEAT_FILE, release_watch_lease, touch_watch_lease,
)
from sp_ops import (
    DEFAULT_BASE, DEFAULT_STATE, cmd_status, dist_brg_nm, foreign_tracks,
    is_ship, load_state, mission_seconds, own_roster, pick_flagship, req,
    request_watch_speed, restore_speed, save_state, scope_state, snap_compression, watch_mission,
)

URGENT_KEYWORDS = (
    "vampire", "missile", "torpedo", "racket", "under fire", "we've been",
    "hit", "damage", "fire", "flood", "sinking", "destroyed", "sunk",
    "winchester", "bingo", "low fuel",
)


def _touch_lease_safe(args):
    if getattr(args, "no_heartbeat", False):
        return
    hb_file = getattr(args, "heartbeat_file", DEFAULT_HEARTBEAT_FILE)
    if not hb_file:
        return
    poll = float(getattr(args, "poll", 2.0) or 2.0)
    try:
        touch_watch_lease(
            heartbeat_file=hb_file,
            lease_seconds=max(10.0, poll * 4.0),
            pid=os.getpid(),
        )
    except Exception:
        pass


def _release_lease_safe(args):
    if getattr(args, "no_heartbeat", False):
        return
    hb_file = getattr(args, "heartbeat_file", DEFAULT_HEARTBEAT_FILE)
    if not hb_file:
        return
    try:
        release_watch_lease(heartbeat_file=hb_file, pid=os.getpid())
    except Exception:
        pass


def watch(args):
    base = args.base
    target_speed = None if args.speed is None else snap_compression(min(args.max_speed, args.speed))
    applied_speed = None
    ignore_tids = {int(x.strip()) for x in args.ignore_tracks.split(",") if x.strip()}
    state = {} if args.reset_state else load_state(args.state_file)
    ms = req(base, "GET", "/mission").get("data") or {}
    scope_state(state, base, ms)

    seen_air = set(state.get("seen_air") or [])
    known_tracks = dict(state.get("known_tracks") or {})
    known_dead = set(state.get("known_dead") or [])
    known_health = dict(state.get("known_health") or {})
    obj_status = dict(state.get("obj_status") or {})
    alerted_close = set(state.get("alerted_close") or [])
    prev_track_kin = {}

    # Seed existing events by (time, text) so old log entries never trigger false wakes
    ev0 = (req(base, "GET", "/mission/events?limit=200").get("data") or {}).get("events") or []
    seen_events = {(e.get("time"), e.get("text")) for e in ev0}

    if args.reset_state:
        for u in own_roster(base, state):
            if u.get("air") and not u.get("destroyed"):
                seen_air.add(u["id"])
            if u.get("destroyed"):
                known_dead.add(u["id"])
            known_health[str(u["id"])] = {
                "dmg": float(u.get("damagePercent") or 0.0),
                "fires": int(u.get("fireCount") or 0),
                "flood": float(u.get("floodingPercent") or 0.0),
                "sinking": bool(u.get("isSinking")),
                "immobile": bool(u.get("immobile")),
            }

    deadline = time.time() + args.seconds
    try:
        while time.time() < deadline:
            _touch_lease_safe(args)
            triggers = []

            # 1. Popups & Mission state
            ms, stop = watch_mission(base, auto_ack=args.auto_ack)
            if stop or scope_state(state, base, ms):
                print(stop or "WATCH STOPPED: mission changed", flush=True)
                return
            t_now = mission_seconds(ms)

            for ob in ms.get("objectives") or []:
                oid = ob.get("id")
                cur = [bool(ob.get("isCompleted")), bool(ob.get("isFailed"))]
                prev = obj_status.get(oid)
                if prev is not None and prev != cur:
                    triggers.append("OBJECTIVE_CHANGED: %s -> %s" % (oid, cur))
                obj_status[oid] = cur

            # 2. Own units: detect losses, hull damage/fires/flooding/sinking/drifting, and new aircraft
            mine = own_roster(base, state)
            active = [u for u in mine if not u.get("destroyed") and not u.get("missing")]
            mine_ships = [u for u in active if is_ship(u)]
            mine_air = [u for u in active if u.get("air")]
            ref = pick_flagship(active, args.flagship)
            rlat = ref.get("lat") if ref else 0.0
            rlon = ref.get("lon") if ref else 0.0

            for u in mine:
                uid = u["id"]
                ukey = str(uid)
                if u.get("missing"):
                    triggers.append("OWN_MISSING: %d %s (unconfirmed)" % (uid, u.get("name")))
                    continue
                if u.get("destroyed"):
                    if uid not in known_dead:
                        known_dead.add(uid)
                        triggers.append("OWN_LOSS: %d %s (%s)" % (uid, u.get("name"), u.get("className")))
                    continue

                # Track real hull damage / fire / flooding / sinking / immobile changes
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
                        triggers.append(
                            "OWN_DAMAGE: %d %s dmg=%.1f%% fires=%d flood=%.1f%% sinking=%s immobile=%s" % (
                                uid, u.get("name"), cur_h["dmg"], cur_h["fires"],
                                cur_h["flood"], cur_h["sinking"], cur_h["immobile"]))
                known_health[ukey] = cur_h

                if u.get("air") and uid not in seen_air and (u.get("hasControl") or (u.get("altitude") or 0) > 120):
                    seen_air.add(uid)
                    if not args.no_air:
                        triggers.append("NEW_AIRCRAFT_AIRBORNE: %d %s (%s)" % (uid, u.get("name"), u.get("className")))

            # 3. Contact alerts from the player plot
            tracks = (req(base, "GET", "/tracks").get("data") or {}).get("tracks") or []
            ev = (req(base, "GET", "/mission/events?limit=200").get("data") or {}).get("events") or []
            for t in foreign_tracks(tracks, ev, state):
                tid_num = int(t["trackId"])
                if tid_num in ignore_tids:
                    continue
                tid = str(tid_num)
                kind = t.get("knownClass") or t.get("detectionKind") or "unknown"
                cur_info = {
                    "side": t.get("side"),
                    "identified": bool(t.get("identified")),
                    "cls": t.get("class") or t.get("observedClass"),
                    "kind": kind,
                }
                prev = known_tracks.get(tid)
                if prev is None:
                    known_tracks[tid] = cur_info
                    if not args.no_tracks and kind != "land_unit" and cur_info["side"] != "Neutral":
                        triggers.append("NEW_TRACK: T%s (%s, side=%s, id=%s)" % (
                            tid, kind, cur_info["side"], cur_info["identified"]))
                    else:
                        print("[TRACK] T%s (%s, side=%s)" % (tid, kind, cur_info["side"]), flush=True)
                else:
                    if (not prev.get("identified")) and cur_info["identified"] and cur_info["side"] != "Neutral":
                        triggers.append("TRACK_IDENTIFIED: T%s -> %s (%s, side=%s)" % (
                            tid, cur_info["cls"], kind, cur_info["side"]))
                    elif prev.get("side") != cur_info["side"] and cur_info["side"] == "Enemy":
                        triggers.append("TRACK_HOSTILE: T%s -> %s" % (tid, cur_info["cls"]))
                    known_tracks[tid] = cur_info

                lat, lon = t.get("lat"), t.get("lon")
                d_nm, _ = dist_brg_nm(rlat, rlon, lat, lon)

                if kind == "torpedo" and t.get("fresh"):
                    triggers.append("TORPEDO_IN_WATER: T%s d=%.1fnm pos=(%s,%s)" % (
                        tid, d_nm if d_nm is not None else -1.0, lat, lon))
                    continue
                if kind == "submarine" and t.get("fresh") and lat is not None and lon is not None:
                    ship_dists = [dist_brg_nm(lat, lon, s.get("lat"), s.get("lon"))[0] for s in mine_ships]
                    air_dists = [dist_brg_nm(lat, lon, a.get("lat"), a.get("lon"))[0] for a in mine_air]
                    min_sd = min([x for x in ship_dists if x is not None] or [9999.0])
                    min_ad = min([x for x in air_dists if x is not None] or [9999.0])
                    if (min_sd <= 15.0 or min_ad <= 8.0) and tid not in alerted_close:
                        alerted_close.add(tid)
                        triggers.append("CLOSE_SUB_TRACK: T%s side=%s dShip=%.1fnm dAir=%.1fnm" % (
                            tid, cur_info["side"], min_sd, min_ad))

                is_air_or_missile = (
                    t.get("detectionKind") == "Air"
                    or kind in ("aircraft", "helicopter", "missile")
                )
                if is_air_or_missile and lat is not None and lon is not None and cur_info["side"] != "Neutral":
                    ship_dists = [dist_brg_nm(lat, lon, s.get("lat"), s.get("lon"))[0] for s in mine_ships]
                    ship_dists = [x for x in ship_dists if x is not None]
                    min_ship_d = min(ship_dists) if ship_dists else (d_nm if d_nm is not None else 9999.0)

                    previous = prev_track_kin.get(tid)
                    prev_track_kin[tid] = (t_now, min_ship_d)
                    closing = 0.0
                    if previous and t_now > previous[0]:
                        closing = (previous[1] - min_ship_d) * 3600 / (t_now - previous[0])
                    if (tid not in alerted_close and (kind == "missile" or
                            (closing >= args.fast_closer_kts and min_ship_d <= args.fast_closer_nm))):
                        alerted_close.add(tid)
                        triggers.append("APPROACHING_TRACK: T%s (%s, %.1fnm)" % (tid, kind, min_ship_d))
                    elif d_nm is not None and d_nm <= args.close_air_nm and tid not in alerted_close:
                        alerted_close.add(tid)
                        triggers.append("CLOSE_AIR_TRACK: T%s at %.1f nm from flagship!" % (tid, d_nm))

            # 4. New mission events — deduplicated strictly by (time, text)
            for e in ev:
                ekey = (e.get("time"), e.get("text"))
                if ekey in seen_events:
                    continue
                seen_events.add(ekey)
                txt = e.get("text") or ""
                low = txt.lower()
                if "faded" not in low:
                    print("[%s] %s" % (e.get("time", "")[11:19], txt), flush=True)
                if any(w in low for w in URGENT_KEYWORDS):
                    triggers.append("URGENT_EVENT: %s" % txt)

            state["seen_air"] = sorted(seen_air)
            state["known_tracks"] = known_tracks
            state["known_dead"] = sorted(known_dead)
            state["known_health"] = known_health
            state["obj_status"] = obj_status
            state["alerted_close"] = sorted(alerted_close)
            save_state(args.state_file, state)

            if triggers:
                print("\n=== WATCH TRIGGER ===")
                for t in triggers:
                    print("  !", t)
                cmd_status(base, flagship_id=args.flagship, auto_ack=False, state_file=args.state_file)
                return

            if target_speed is not None:
                applied_speed = request_watch_speed(base, ms, target_speed)
                target_speed = None
            time.sleep(args.poll)

        print("\n=== WATCH INTERVAL COMPLETE (%ds) ===" % args.seconds)
        cmd_status(base, flagship_id=args.flagship, auto_ack=False, state_file=args.state_file)
    finally:
        try:
            if applied_speed is not None and not args.keep_speed:
                restore_speed(base, expected=applied_speed)
        finally:
            _release_lease_safe(args)


def main():
    p = argparse.ArgumentParser(description="Skynet Commander event monitor")
    p.add_argument("seconds", nargs="?", type=int, default=60, help="Max real-time seconds to watch")
    p.add_argument("--base", default=DEFAULT_BASE, help="Bridge base URL")
    p.add_argument("--speed", type=int, help="Request initial compression (default leaves the clock alone)")
    p.add_argument("--max-speed", type=int, default=5, help="Hard upper bound on compression")
    p.add_argument("--poll", type=float, default=2.0, help="Polling interval in real seconds")
    p.add_argument("--flagship", type=int, default=None, help="Flagship unit ID for range reference")
    p.add_argument("--close-air-nm", type=float, default=55.0, help="Alert threshold for close air tracks")
    p.add_argument("--auto-ack", action="store_true", help="Dismiss informational notices during watch")
    p.add_argument("--fast-closer-nm", type=float, default=55.0, help="Maximum distance for approach alerts")
    p.add_argument("--fast-closer-kts", type=float, default=180.0, help="Minimum closing speed for approach alerts")
    p.add_argument("--no-air", action="store_true", help="Do not exit on newly airborne aircraft")
    p.add_argument("--no-tracks", action="store_true", help="Do not exit on new unidentified tracks")
    p.add_argument("--ignore-tracks", default="", help="Comma-separated track IDs to ignore (e.g. trawlers/airfields)")
    p.add_argument("--state-file", default=DEFAULT_STATE, help="Path to persisted watch state JSON")
    p.add_argument("--reset-state", action="store_true", help="Reset persisted watch state before polling")
    p.add_argument("--keep-speed", action="store_true", help="Keep the requested speed on exit")
    p.add_argument("--heartbeat-file", default=DEFAULT_HEARTBEAT_FILE, help="Shared orchestrator heartbeat JSON path")
    p.add_argument("--no-heartbeat", action="store_true", help="Disable touching the shared compaction-watch lease")
    args = p.parse_args()
    watch(args)


if __name__ == "__main__":
    main()
