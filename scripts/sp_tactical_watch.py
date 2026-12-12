#!/usr/bin/env python3
"""Event-driven tactical watchdog for continuous Sea Power play via dsh-seapower-mcp.

Features:
- Enforces unpaused execution at `--speed` (clamped by `--max-speed`), auto-dropping
  to x1 immediately on combat events, own-ship damage/fires/flooding/drifting, close or
  fast-closing air/missile threats, losses, or choice modals.
- Auto-acknowledges non-choice informational popups; stops on choice modals or mission end.
- Optional `--auto-cap`: automatically configures newly airborne fighters to Weapons Free,
  Radar ON, and preset CAP altitude (`--cap-alt`, default 10,000 ft). Leave off when
  launching stealth bombers so strike packages stay Weapons Tight & Radar OFF.
- Optional `--auto-shoot-fast-closers`: implements fast-closer air/missile doctrine —
  immediately drops to x1 and engages fast-closing unidentified air/missile contacts
  (`allow_unknown: true`) with the nearest AAM-armed CAP fighters and SAM escorts in
  range (`append: true`, NEVER calling `ceasefire` on SAM ships during missile defense).
  Unidentified surface ships and submarines are NEVER auto-engaged.
- Deduplicates `GET /mission/events` strictly by `(time, text)` (native slot `index: 0`
  is newest and list length caps at 200, so neither `index > last` nor `len > seen` works).
- Strictly zero-cheat: reads only `mine == true` from /units and foreign contacts from /tracks.

Usage:
  python sp_tactical_watch.py 60 --speed 2 --auto-cap --auto-shoot-fast-closers
  python sp_tactical_watch.py 90 --speed 5 --max-speed 5 --ignore-tracks 7006,7039,7045
"""

import argparse
import json
import os
import tempfile
import time

from sp_ops import DEFAULT_BASE, ack_non_choice_popups, cmd_status, dist_brg_nm, pick_flagship, req, snap_compression

URGENT_KEYWORDS = (
    "vampire", "missile", "torpedo", "racket", "under fire", "we've been",
    "hit", "damage", "fire", "flood", "sinking", "destroyed", "sunk",
    "winchester", "bingo", "low fuel",
)

AAM_TOKENS = ("aim-9", "aim-7", "aim-54", "magic", "r-530", "r-60", "r-23", "r-24", "r-27", "r-73", "sidewinder")
SAM_TOKENS = ("seadart", "seawolf", "seaslug", "seacat", "sm-1", "sm-2", "rim-", "sea_sparrow", "sa-n-", "s-300", "aster")


def load_state(path):
    if path and os.path.exists(path):
        try:
            with open(path, "r", encoding="utf-8") as f:
                return json.load(f)
        except Exception:
            pass
    return {
        "configured_air": [],
        "known_tracks": {},
        "known_dead": [],
        "known_health": {},
        "obj_status": {},
        "alerted_close": [],
        "engaged_fast_closers": [],
    }


def save_state(path, state):
    if not path:
        return
    with open(path, "w", encoding="utf-8") as f:
        json.dump(state, f, indent=2)


def _has_weapon(base, uid, tokens):
    ammo = (req(base, "GET", "/units/%d/ammo" % uid).get("data") or {}).get("ammo") or {}
    for k, v in ammo.items():
        if isinstance(v, (int, float)) and v > 0:
            low = k.lower()
            if any(tok in low for tok in tokens):
                return True
    return False


def _engage_fast_closer(base, tid, lat, lon, mine_ships, mine_air, sam_range_nm):
    actions = []
    # Nearest 2 AAM-armed CAP fighters
    cap_candidates = []
    for f in mine_air:
        if f.get("destroyed"):
            continue
        d_nm, _ = dist_brg_nm(lat, lon, f.get("lat"), f.get("lon"))
        if d_nm is not None and _has_weapon(base, f["id"], AAM_TOKENS):
            cap_candidates.append((d_nm, f))
    cap_candidates.sort(key=lambda x: x[0])
    for d_nm, f in cap_candidates[:2]:
        r = req(base, "POST", "/units/%d/engage" % f["id"], {"track_id": tid, "allow_unknown": True})
        actions.append("CAP %d(%s, %.1fnm)->T%d ok=%s" % (f["id"], f.get("name"), d_nm, tid, r.get("ok")))

    # SAM ships in range: NEVER call ceasefire during terminal defense — append only!
    for s in mine_ships:
        if s.get("destroyed"):
            continue
        d_nm, _ = dist_brg_nm(lat, lon, s.get("lat"), s.get("lon"))
        if d_nm is not None and d_nm <= sam_range_nm and _has_weapon(base, s["id"], SAM_TOKENS):
            r = req(base, "POST", "/units/%d/engage" % s["id"], {
                "track_id": tid, "allow_unknown": True, "append": True,
            })
            actions.append("SAM %d(%s, %.1fnm)->T%d ok=%s" % (s["id"], s.get("name"), d_nm, tid, r.get("ok")))
    return actions


def watch(args):
    base = args.base
    target_speed = snap_compression(max(1, min(args.max_speed, args.speed)))
    ignore_tids = {int(x.strip()) for x in args.ignore_tracks.split(",") if x.strip()}
    state = load_state(args.state_file)

    configured = set(state.get("configured_air") or [])
    known_tracks = dict(state.get("known_tracks") or {})
    known_dead = set(state.get("known_dead") or [])
    known_health = dict(state.get("known_health") or {})
    obj_status = dict(state.get("obj_status") or {})
    alerted_close = set(state.get("alerted_close") or [])
    engaged_fast = set(state.get("engaged_fast_closers") or [])
    prev_track_kin = {}

    # Seed existing events by (time, text) so old log entries never trigger false wakes
    ev0 = (req(base, "GET", "/mission/events?limit=200").get("data") or {}).get("events") or []
    seen_events = {(e.get("time"), e.get("text")) for e in ev0}

    if args.reset_state:
        configured.clear()
        known_tracks.clear()
        known_dead.clear()
        known_health.clear()
        obj_status.clear()
        alerted_close.clear()
        engaged_fast.clear()
        us0 = (req(base, "GET", "/units").get("data") or {}).get("units") or []
        for u in us0:
            if not u.get("mine"):
                continue
            if u.get("air") and not u.get("destroyed"):
                configured.add(u["id"])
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
            triggers = []

            # 1. Popups & Mission state
            pop = req(base, "GET", "/mission/popups").get("data") or {}
            if pop.get("modalCount", 0) > 0 or pop.get("messagePaused"):
                modals = pop.get("modals") or []
                if any(m.get("hasSecondaryAction") for m in modals):
                    triggers.append("POPUP_CHOICE: %r" % ([m.get("lines") for m in modals],))
                else:
                    acks = ack_non_choice_popups(base)
                    if acks:
                        print("[AUTO-ACK] %r" % (acks,), flush=True)

            ms = req(base, "GET", "/mission").get("data") or {}
            t_now = float(ms.get("elapsedSeconds") or 0.0)
            if ms.get("missionEnded"):
                triggers.append("MISSION_ENDED: %s" % ms.get("missionStatus"))
            elif ms.get("inMission") and not triggers:
                if ms.get("paused") or abs((ms.get("timeCompression") or 0) - float(target_speed)) > 0.05:
                    req(base, "POST", "/time", {"paused": False, "compression": target_speed})

            for ob in ms.get("objectives") or []:
                oid = ob.get("id")
                cur = [bool(ob.get("isCompleted")), bool(ob.get("isFailed"))]
                prev = obj_status.get(oid)
                if prev is not None and prev != cur:
                    triggers.append("OBJECTIVE_CHANGED: %s -> %s" % (oid, cur))
                obj_status[oid] = cur

            # 2. Own units: detect losses, hull damage/fires/flooding/sinking/drifting, and new CAP/helos
            us = (req(base, "GET", "/units").get("data") or {}).get("units") or []
            mine = [u for u in us if u.get("mine")]
            mine_ships = [u for u in mine if (u.get("surface") or u.get("sub")) and not u.get("destroyed") and "Raft" not in (u.get("className") or "")]
            mine_air = [u for u in mine if u.get("air") and not u.get("destroyed")]
            ref = pick_flagship(mine, args.flagship)
            rlat = ref.get("lat") if ref else 0.0
            rlon = ref.get("lon") if ref else 0.0

            for u in mine:
                uid = u["id"]
                ukey = str(uid)
                if u.get("destroyed") and uid not in known_dead:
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
                if prev_h is not None and not u.get("destroyed"):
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

                if u.get("air") and not u.get("destroyed") and uid not in configured and (u.get("hasControl") or (u.get("altitude") or 0) > 120):
                    configured.add(uid)
                    if args.auto_cap:
                        req(base, "POST", "/units/%d/weapon_status" % uid, {"status": "free"})
                        req(base, "POST", "/units/%d/radar" % uid, {"on": True})
                        req(base, "POST", "/units/%d/altitude" % uid, {"feet": args.cap_alt})
                    if not args.no_air:
                        triggers.append("NEW_AIRCRAFT_AIRBORNE: %d %s (%s)" % (uid, u.get("name"), u.get("className")))

            # 3. Foreign player-picture tracks + fast-closer air/missile + torpedo/close-sub doctrine
            tracks = (req(base, "GET", "/tracks").get("data") or {}).get("tracks") or []
            for t in tracks:
                if t.get("side") in ("Player", "Friendly", "Own"):
                    continue
                tid_num = t.get("trackId")
                if tid_num is None or int(tid_num) < 7000 or tid_num in ignore_tids:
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

                # Always wake urgently at x1 on any fresh torpedo or close submarine contact!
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
                    or "am-39" in str(cur_info["cls"]).lower()
                )
                if is_air_or_missile and lat is not None and lon is not None and cur_info["side"] != "Neutral":
                    ship_dists = [dist_brg_nm(lat, lon, s.get("lat"), s.get("lon"))[0] for s in mine_ships]
                    ship_dists = [x for x in ship_dists if x is not None]
                    min_ship_d = min(ship_dists) if ship_dists else (d_nm if d_nm is not None else 9999.0)

                    spd_kts, closing_kts = 0.0, 0.0
                    if tid in prev_track_kin:
                        pt, pla, plo, pd = prev_track_kin[tid]
                        dt_s = max(0.5, t_now - pt)
                        step_nm, _ = dist_brg_nm(pla, plo, lat, lon)
                        if step_nm is not None:
                            spd_kts = step_nm / (dt_s / 3600.0)
                        closing_kts = (pd - min_ship_d) / (dt_s / 3600.0)
                    prev_track_kin[tid] = (t_now, lat, lon, min_ship_d)

                    fast_closer = (
                        kind == "missile"
                        or (closing_kts >= args.fast_closer_kts and min_ship_d <= args.fast_closer_nm)
                        or (spd_kts >= 320.0 and min_ship_d <= 40.0)
                    )
                    if args.auto_shoot_fast_closers and fast_closer and tid not in engaged_fast:
                        engaged_fast.add(tid)
                        req(base, "POST", "/time", {"paused": False, "compression": 1})
                        acts = _engage_fast_closer(base, tid_num, lat, lon, mine_ships, mine_air, args.sam_range_nm)
                        triggers.append("FAST_CLOSER_ENGAGED: T%s (side=%s spd=%.0fkt close=%.0fkt d=%.1fnm) -> %s" % (
                            tid, cur_info["side"], spd_kts, closing_kts, min_ship_d, "; ".join(acts) or "no shooters"))
                    elif d_nm is not None and d_nm <= args.close_air_nm and tid not in alerted_close:
                        alerted_close.add(tid)
                        triggers.append("CLOSE_AIR_TRACK: T%s at %.1f nm from flagship!" % (tid, d_nm))

            # 4. New mission events — deduplicated strictly by (time, text)
            ev = (req(base, "GET", "/mission/events?limit=200").get("data") or {}).get("events") or []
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

            state["configured_air"] = sorted(configured)
            state["known_tracks"] = known_tracks
            state["known_dead"] = sorted(known_dead)
            state["known_health"] = known_health
            state["obj_status"] = obj_status
            state["alerted_close"] = sorted(alerted_close)
            state["engaged_fast_closers"] = sorted(engaged_fast)
            save_state(args.state_file, state)

            if triggers:
                urgent_prefixes = (
                    "URGENT_EVENT", "CLOSE_AIR_TRACK", "CLOSE_SUB_TRACK", "TORPEDO_IN_WATER",
                    "FAST_CLOSER_ENGAGED", "OWN_LOSS", "OWN_DAMAGE", "POPUP_CHOICE", "MISSION_ENDED",
                )
                if any(t.startswith(urgent_prefixes) for t in triggers):
                    req(base, "POST", "/time", {"paused": False, "compression": 1})
                print("\n=== WATCH TRIGGER ===")
                for t in triggers:
                    print("  !", t)
                cmd_status(base, flagship_id=args.flagship, auto_ack=False)
                return

            time.sleep(args.poll)

        print("\n=== WATCH INTERVAL COMPLETE (%ds) ===" % args.seconds)
        cmd_status(base, flagship_id=args.flagship, auto_ack=False)
    finally:
        if not args.keep_speed:
            req(base, "POST", "/time", {"paused": False, "compression": 1})


def main():
    default_state = os.path.join(tempfile.gettempdir(), "seapower_tactical_watch_state.json")
    p = argparse.ArgumentParser(description="Event-driven Sea Power tactical watchdog")
    p.add_argument("seconds", nargs="?", type=int, default=60, help="Max real-time seconds to watch")
    p.add_argument("--base", default=DEFAULT_BASE, help="Bridge base URL")
    p.add_argument("--speed", type=int, default=1, help="Desired simulation compression")
    p.add_argument("--max-speed", type=int, default=5, help="Hard upper bound on compression")
    p.add_argument("--poll", type=float, default=2.0, help="Polling interval in real seconds")
    p.add_argument("--flagship", type=int, default=None, help="Flagship unit ID for range reference")
    p.add_argument("--close-air-nm", type=float, default=55.0, help="Alert threshold for close air tracks")
    p.add_argument("--auto-cap", action="store_true", help="Auto-set newly airborne aircraft to Weapons Free + Radar ON + CAP alt")
    p.add_argument("--cap-alt", type=int, default=10000, help="Altitude in feet for --auto-cap")
    p.add_argument("--auto-shoot-fast-closers", action="store_true", help="Immediately shoot fast-closing unidentified air/missile contacts (allow_unknown=true)")
    p.add_argument("--fast-closer-nm", type=float, default=55.0, help="Max range (nm) from nearest ship for fast-closer auto-engage")
    p.add_argument("--fast-closer-kts", type=float, default=180.0, help="Min closing speed (kts) for fast-closer auto-engage")
    p.add_argument("--sam-range-nm", type=float, default=32.0, help="Max range (nm) for appending SAM ship engage on fast closers")
    p.add_argument("--no-air", action="store_true", help="Do not exit on newly airborne aircraft")
    p.add_argument("--no-tracks", action="store_true", help="Do not exit on new unidentified tracks")
    p.add_argument("--ignore-tracks", default="", help="Comma-separated track IDs to ignore (e.g. trawlers/airfields)")
    p.add_argument("--state-file", default=default_state, help="Path to persisted watch state JSON")
    p.add_argument("--reset-state", action="store_true", help="Reset persisted watch state before polling")
    p.add_argument("--keep-speed", action="store_true", help="Do not drop compression back to x1 on exit")
    args = p.parse_args()
    watch(args)


if __name__ == "__main__":
    main()
