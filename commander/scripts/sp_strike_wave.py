#!/usr/bin/env python3
"""Coordinated Hi-Lo-Hi EMCON stealth strike wave helper for Sea Power.

Encapsulates the hard-won fuel, altitude, stealth, and safe-RTB doctrine:
- `config`: Sets newly launched strike aircraft to Weapons Tight, Radar OFF, high-alt
  cruise (default 38,000 ft), and assigns the standoff rally waypoint only to formation
  leaders so wingmen stay glued in formation.
- `sync`: Applies fuel-safe differential speeds (slow lead ~380 kts, cruise trail ~459 kts,
  never sprinting at max thrust) so multi-flight waves tighten without hitting Bingo Fuel.
- `dive`: Executes a synchronized steep dive (360 kts) from cruise altitude to wave-top
  (default 100 ft, or pass `--wave-skim` to leave `height_state: "VeryLow"` without an
  explicit `/altitude` override so aircraft skim at ~16 ft below SAM floors) outside SAM
  range, accelerates to `--dash-speed` (default 520 kts) once all leaders drop below
  500 ft, and drops compression to x1 at `--attack-range` nm.
- `rtb-clear`: Inspects exact `data["ammo"]` from GET /units/{id}/ammo and refuses to
  RTB bombers still carrying bombs unless `--force` is specified, preventing premature
  aborts during final attack runs.

Usage:
  python sp_strike_wave.py config --units 4985,5042,4991,5035 --lat -48.95 --lon -60.10 --alt 38000 --speed 400
  python sp_strike_wave.py sync --leaders 4985,4991,5090,5176 --slow 380 --fast 459
  python sp_strike_wave.py dive --leaders 4985,4991,5090,5176 --lat -48.35 --lon -61.23 --alt 100 --dash-speed 520 --attack-range 20
  python sp_strike_wave.py rtb-clear --units 4985,5042,5079 --alt 38000 --speed 459
"""

import argparse
import math
import time

from sp_ops import DEFAULT_BASE, dist_brg_nm, req, watch_mission


def parse_ids(raw):
    return [int(x.strip()) for x in raw.split(",") if x.strip()]


def cmd_config(args):
    uids = parse_ids(args.units)
    for uid in uids:
        det = req(args.base, "GET", "/units/%d" % uid).get("data") or {}
        req(args.base, "POST", "/units/%d/weapon_status" % uid, {"status": "tight"})
        req(args.base, "POST", "/units/%d/radar" % uid, {"on": False})
        req(args.base, "POST", "/units/%d/altitude" % uid, {"feet": args.alt})
        if not args.keep_formations or not det.get("formationWingman"):
            if not args.keep_formations and det.get("formationWingman"):
                req(args.base, "POST", "/units/%d/detach" % uid, {})
            move_body = {"lat": args.lat, "lon": args.lon, "clear": True}
            if not args.keep_formations:
                move_body["detach"] = True
            req(args.base, "POST", "/units/%d/move" % uid, move_body)
            spd_body = {"knots": args.speed}
            if not args.keep_formations:
                spd_body["detach"] = True
            req(args.base, "POST", "/units/%d/speed" % uid, spd_body)
            role = "SINGLE" if not args.keep_formations else "LEADER"
            print("[%s]  %d (%s) -> Tight, Radar OFF, %d ft, %d kts, Rally (%.3f, %.3f)" % (
                role, uid, det.get("name", "?"), args.alt, args.speed, args.lat, args.lon))
        else:
            print("[WINGMAN] %d (%s) -> Tight, Radar OFF, %d ft (staying in formation)" % (
                uid, det.get("name", "?"), args.alt))


def cmd_sync(args):
    leaders = parse_ids(args.leaders)
    if not leaders:
        return
    # Order units/leaders from farthest ahead (closest to target) to trailing if target given,
    # otherwise assign linearly from slow -> fast in the order supplied.
    n = len(leaders)
    for idx, uid in enumerate(leaders):
        frac = 0.0 if n == 1 else idx / float(n - 1)
        spd = int(round(args.slow + frac * (args.fast - args.slow)))
        body = {"knots": spd}
        if not args.keep_formations:
            body["detach"] = True
        res = req(args.base, "POST", "/units/%d/speed" % uid, body)
        print("[SYNC] %d -> %d kts (ok=%s)" % (uid, spd, res.get("ok")))


def cmd_dive(args):
    leaders = parse_ids(args.leaders)
    for uid in leaders:
        req(args.base, "POST", "/units/%d/radar" % uid, {"on": False})
        move_body = {"lat": args.lat, "lon": args.lon, "height_state": "VeryLow", "clear": True}
        alt_body = {"feet": args.alt}
        spd_body = {"knots": args.dive_speed}
        if args.keep_formations:
            alt_body["formation"] = True
        else:
            move_body["detach"] = True
            spd_body["detach"] = True
        req(args.base, "POST", "/units/%d/move" % uid, move_body)
        if not args.wave_skim:
            req(args.base, "POST", "/units/%d/altitude" % uid, alt_body)
        req(args.base, "POST", "/units/%d/speed" % uid, spd_body)
    label = "leaders" if args.keep_formations else "jets"
    alt_desc = "VeryLow wave-skim (~16 ft)" if args.wave_skim else "%d ft" % args.alt
    print("[DIVE INITIATED] %d %s -> %s @ %d kts toward (%.3f, %.3f), Radar OFF" % (
        len(leaders), label, alt_desc, args.dive_speed, args.lat, args.lon), flush=True)

    req(args.base, "POST", "/time", {"compression": args.watch_speed, "paused": False})
    leveled = False
    deadline = time.time() + args.timeout
    while time.time() < deadline:
        _, stop = watch_mission(args.base, auto_ack=False)
        if stop:
            print(stop)
            return

        alts = []
        dists = []
        for uid in leaders:
            u = req(args.base, "GET", "/units/%d" % uid).get("data") or {}
            if u.get("destroyed"):
                continue
            alts.append(u.get("altitude") or 99999.0)
            d, _ = dist_brg_nm(u.get("lat"), u.get("lon"), args.lat, args.lon)
            if d is not None:
                dists.append(d)

        if not alts:
            print("[ABORT] No live leaders remaining.")
            return

        if not leveled and max(alts) <= args.level_threshold:
            for uid in leaders:
                alt_body = {"feet": args.alt}
                spd_body = {"knots": args.dash_speed}
                if args.keep_formations:
                    alt_body["formation"] = True
                else:
                    spd_body["detach"] = True
                if not args.wave_skim:
                    req(args.base, "POST", "/units/%d/altitude" % uid, alt_body)
                req(args.base, "POST", "/units/%d/speed" % uid, spd_body)
            leveled = True
            print("[DECK LEVEL] Max alt=%.0f ft -> ALL %s set to %s @ %d kts dash!" % (
                max(alts), label, alt_desc, args.dash_speed), flush=True)

        min_d = min(dists) if dists else 999.0
        if min_d <= args.attack_range:
            req(args.base, "POST", "/time", {"compression": 1, "paused": False})
            if args.radar_lead:
                req(args.base, "POST", "/units/%d/radar" % leaders[0], {"on": True})
            print("[ATTACK RANGE] Closest leader at %.1f nm (alts=%s) -> dropped to x1!" % (
                min_d, [int(a) for a in alts]), flush=True)
            return

        time.sleep(1.5)

    print("[TIMEOUT] Dive monitor timed out; check sp_ops.py status.")


def remaining_ordnance(base, uid, bomb_filter):
    ammo = (req(base, "GET", "/units/%d/ammo" % uid).get("data") or {}).get("ammo") or {}
    hits = {}
    for k, v in ammo.items():
        if not isinstance(v, (int, float)) or v <= 0:
            continue
        low = k.lower()
        if any(skip in low for skip in ("chaff", "tank", "flare", "30mm", "20mm", "27mm", "gun", "cannon")):
            continue
        if bomb_filter and bomb_filter.lower() not in low:
            continue
        hits[k] = v
    return hits


def cmd_rtb_clear(args):
    uids = parse_ids(args.units)
    for uid in uids:
        u = req(args.base, "GET", "/units/%d" % uid).get("data") or {}
        if u.get("destroyed"):
            print("[SKIP] %d is destroyed" % uid)
            continue
        rem = remaining_ordnance(args.base, uid, args.bomb_filter)
        if rem and not args.force:
            print("[HOLD] %d (%s) STILL ARMED with %s — skipping RTB (pass --force to override)" % (
                uid, u.get("name", "?"), rem))
            continue
        req(args.base, "POST", "/units/%d/rtb" % uid, {})
        req(args.base, "POST", "/units/%d/altitude" % uid, {"feet": args.alt})
        req(args.base, "POST", "/units/%d/speed" % uid, {"knots": args.speed})
        print("[RTB]  %d (%s) -> RTB @ %d ft, %d kts (remaining=%s)" % (
            uid, u.get("name", "?"), args.alt, args.speed, rem))


def main():
    p = argparse.ArgumentParser(description="Coordinated Hi-Lo-Hi EMCON stealth strike wave helper")
    p.add_argument("--base", default=DEFAULT_BASE, help="Bridge base URL")
    sub = p.add_subparsers(dest="cmd", required=True)

    pc = sub.add_parser("config", help="Configure strike aircraft for EMCON stealth high-alt rally")
    pc.add_argument("--units", required=True, help="Comma-separated strike aircraft unit IDs")
    pc.add_argument("--lat", type=float, required=True, help="Standoff rally latitude")
    pc.add_argument("--lon", type=float, required=True, help="Standoff rally longitude")
    pc.add_argument("--alt", type=int, default=38000, help="Cruise altitude in feet")
    pc.add_argument("--speed", type=int, default=459, help="Cruise speed in knots")
    pc.add_argument("--keep-formations", action="store_true", help="Leave wingmen in formation instead of detaching each jet")

    ps = sub.add_parser("sync", help="Fuel-safe differential speed sync across strike jets/leaders")
    ps.add_argument("--leaders", "--units", dest="leaders", required=True, help="Comma-separated unit/leader IDs from lead to trail")
    ps.add_argument("--slow", type=int, default=380, help="Lead holding speed (kts)")
    ps.add_argument("--fast", type=int, default=459, help="Trailing catch-up speed (kts)")
    ps.add_argument("--keep-formations", action="store_true", help="Do not pass detach=true on speed updates")

    pd = sub.add_parser("dive", help="Synchronized steep dive to wave-top & stealth dash to attack range")
    pd.add_argument("--leaders", "--units", dest="leaders", required=True, help="Comma-separated strike unit/leader IDs")
    pd.add_argument("--lat", type=float, required=True, help="Target area latitude")
    pd.add_argument("--lon", type=float, required=True, help="Target area longitude")
    pd.add_argument("--alt", type=int, default=100, help="Wave-top ingress altitude in feet (ignored with --wave-skim)")
    pd.add_argument("--wave-skim", action="store_true", help="Omit /altitude override so height_state=VeryLow skims at ~16 ft below SAM floors")
    pd.add_argument("--dive-speed", type=int, default=360, help="Steep dive speed in knots")
    pd.add_argument("--dash-speed", type=int, default=520, help="Low-level dash speed once leveled")
    pd.add_argument("--level-threshold", type=int, default=550, help="Altitude (ft) at which dash starts")
    pd.add_argument("--attack-range", type=float, default=20.0, help="Range (nm) to drop to x1")
    pd.add_argument("--watch-speed", type=int, default=2, help="Compression during dive/ingress outside attack range")
    pd.add_argument("--radar-lead", action="store_true", help="Turn first leader's radar ON at --attack-range")
    pd.add_argument("--keep-formations", action="store_true", help="Keep welded air formations instead of detaching each jet")
    pd.add_argument("--timeout", type=int, default=120, help="Max real seconds to monitor dive")

    pr = sub.add_parser("rtb-clear", help="Safely RTB Winchester bombers at high-alt cruise")
    pr.add_argument("--units", required=True, help="Comma-separated aircraft IDs")
    pr.add_argument("--alt", type=int, default=38000, help="Cruise RTB altitude in feet")
    pr.add_argument("--speed", type=int, default=459, help="Fuel-efficient RTB speed in knots")
    pr.add_argument("--bomb-filter", default="", help="Optional substring to match bomb/missile key")
    pr.add_argument("--force", action="store_true", help="Force RTB even if bombs remain")

    args = p.parse_args()
    _, stop = watch_mission(args.base, auto_ack=False)
    if stop:
        print(stop)
        return
    if args.cmd == "config":
        cmd_config(args)
    elif args.cmd == "sync":
        cmd_sync(args)
    elif args.cmd == "dive":
        cmd_dive(args)
    elif args.cmd == "rtb-clear":
        cmd_rtb_clear(args)


if __name__ == "__main__":
    main()
