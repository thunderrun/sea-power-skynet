#!/usr/bin/env python3
"""Zero-cheat operational CLI for Sea Power via dsh-seapower-mcp HTTP bridge.

Reads strictly own units (`mine == true`) from GET /units and foreign contacts
strictly from the player task-force plotting table (GET /tracks).

Usage:
  python sp_ops.py status   [--base URL] [--flagship ID] [--no-auto-ack]
  python sp_ops.py decks    [--base URL]
  python sp_ops.py campaign [--base URL]
  python sp_ops.py ack      [--base URL]
  python sp_ops.py watch    [SECONDS] [--speed N] [--base URL]
"""

import argparse
import json
import math
import sys
import time
import urllib.error
import urllib.request

DEFAULT_BASE = "http://127.0.0.1:19080"
DISCRETE_COMPRESSIONS = (1, 2, 5, 10, 20, 50, 100)


def snap_compression(value):
    """Snap a requested compression down to Sea Power's valid discrete steps (1,2,5,10,20,50,100)."""
    v = float(value)
    valid = [c for c in DISCRETE_COMPRESSIONS if c <= v]
    return valid[-1] if valid else 1


def req(base, method, path, body=None, timeout=15):
    data = None
    headers = {}
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        headers["Content-Type"] = "application/json"
    r = urllib.request.Request(base + path, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(r, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", errors="replace")
        try:
            return json.loads(raw)
        except Exception:
            return {"ok": False, "status": e.code, "raw": raw}


def dist_brg_nm(lat1, lon1, lat2, lon2):
    if None in (lat1, lon1, lat2, lon2):
        return None, None
    dlat = lat2 - lat1
    dlon = (lon2 - lon1) * math.cos(math.radians((lat1 + lat2) / 2.0))
    nm = math.hypot(dlat, dlon) * 60.0
    brg = (math.degrees(math.atan2(dlon, dlat)) + 360.0) % 360.0
    return nm, brg


def ack_non_choice_popups(base):
    """Auto-acknowledge informational popups; leave choice modals & mission-end screens untouched."""
    ms = req(base, "GET", "/mission").get("data") or {}
    if ms.get("missionEnded"):
        return []
    pop = req(base, "GET", "/mission/popups").get("data") or {}
    if not (pop.get("briefingOpen") or pop.get("modalCount", 0) > 0 or pop.get("messagePaused")):
        return []
    modals = pop.get("modals") or []
    if any(m.get("hasSecondaryAction") for m in modals):
        return [{"skippedChoiceModal": True, "lines": (modals[0].get("lines") or [])[:4]}]
    acks = [{"type": m.get("type"), "lines": (m.get("lines") or [])[:4]} for m in modals]
    res = req(base, "POST", "/mission/popups/ack", {"action": "auto"})
    if not res.get("ok"):
        req(base, "POST", "/mission/popups/ack", {"action": "primary"})
    return acks


def pick_flagship(mine_units, explicit_id=None):
    if explicit_id is not None:
        hit = next((u for u in mine_units if u["id"] == explicit_id), None)
        if hit:
            return hit
    ships = [u for u in mine_units if u.get("surface") and not u.get("destroyed") and "Raft" not in (u.get("className") or "")]
    if not ships:
        return mine_units[0] if mine_units else None
    # Prefer carrier / aviation-capable flagship, then first formation leader, then first ship
    for s in ships:
        d = s.get("className", "").lower()
        if any(k in d for k in ("centaur", "invincible", "nimitz", "forrestal", "kitty", "kiev", "cv", "carrier")):
            return s
    return ships[0]


def discover_decks(base, mine_units):
    decks = []
    for u in mine_units:
        if u.get("destroyed") or u.get("air"):
            continue
        if "Raft" in (u.get("className") or ""):
            continue
        d = req(base, "GET", "/units/%d/deck" % u["id"]).get("data") or {}
        deck = d.get("deck") or {}
        has_ac = bool(deck.get("airgroupOnBoard")) or (deck.get("aircraftCurrentlyOnBoard") or 0) > 0 or (deck.get("totalVehiclesInAir") or 0) > 0
        if has_ac:
            decks.append((u, deck))
    return decks


def cmd_decks(base):
    us = (req(base, "GET", "/units").get("data") or {}).get("units") or []
    mine = [u for u in us if u.get("mine")]
    decks = discover_decks(base, mine)
    if not decks:
        print("No flight decks with aircraft found among own units.")
        return
    for u, deck in decks:
        cid = u["id"]
        print("=== %s (id=%d) onBoard=%s inAir=%s launchInProg=%s landInProg=%s ===" % (
            u.get("name", "?"), cid, deck.get("aircraftCurrentlyOnBoard"), deck.get("totalVehiclesInAir"),
            deck.get("launchInProgress"), deck.get("landingInProgress")))
        for ac in deck.get("airgroupOnBoard") or []:
            if (ac.get("number") or 0) > 0:
                los = [l.get("name") for l in (ac.get("loadouts") or []) if l.get("available")]
                print("  %s (%s) x%.0f roles=%s loadouts=%s" % (
                    ac.get("fileName"), ac.get("displayName"), ac.get("number"), ac.get("unitRoles"), los))
        tasks = (req(base, "GET", "/units/%d/decktasks" % cid).get("data") or {}).get("tasks") or []
        if tasks:
            print("  DeckTasks (%d):" % len(tasks))
            for tk in tasks:
                info = (tk.get("info") or "").replace("\n", " | ")
                print("    %-20s | %-8s | cancel=%-5s rtb=%-5s | %s" % (
                    tk.get("label"), tk.get("aircraftType"), tk.get("cancelled"), tk.get("isRTB"), info[:70]))


def cmd_status(base, flagship_id=None, auto_ack=True):
    if auto_ack:
        acks = ack_non_choice_popups(base)
        if acks:
            print("POPUPS:", json.dumps(acks))

    ms = req(base, "GET", "/mission").get("data") or {}
    t_sec = ms.get("elapsedSeconds") or 0.0
    print("=== MISSION t=%.0fs (%.1f min) paused=%s x%s ended=%s status=%s ===" % (
        t_sec, t_sec / 60.0, ms.get("paused"), ms.get("timeCompression"),
        ms.get("missionEnded"), ms.get("missionStatus")))
    for ob in ms.get("objectives") or []:
        mark = "DONE" if ob.get("isCompleted") else ("FAIL" if ob.get("isFailed") else "OPEN")
        print("  [%s] %s: %s" % (mark, ob.get("id"), ob.get("text")))

    us = (req(base, "GET", "/units").get("data") or {}).get("units") or []
    mine = [u for u in us if u.get("mine")]
    ref = pick_flagship(mine, flagship_id)
    rlat = ref.get("lat") if ref else 0.0
    rlon = ref.get("lon") if ref else 0.0
    ref_name = ref.get("name") if ref else "origin"

    ships = [u for u in mine if u.get("surface") or u.get("sub")]
    airs = [u for u in mine if u.get("air")]
    dead = [u for u in mine if u.get("destroyed")]
    live_ships = [s for s in ships if not s.get("destroyed") and "Raft" not in (s.get("className") or "")]
    dead_ships = [s for s in ships if s.get("destroyed")]
    print("\nOWN SHIPS/SUBS (%d live, %d dead; bearings ref=%s):" % (len(live_ships), len(dead_ships), ref_name))
    for s in ships:
        if "Raft" in (s.get("className") or ""):
            continue
        if s.get("destroyed"):
            print("  [SUNK] %d %s (%s)" % (s["id"], s.get("name"), s.get("className")))
            continue
        det = req(base, "GET", "/units/%d" % s["id"]).get("data") or {}
        dmg = s.get("damagePercent")
        fires = s.get("fireCount") or 0
        flood = s.get("floodingPercent")
        flags = []
        if dmg is not None and dmg > 0:
            flags.append("dmg=%.0f%%" % dmg)
        if fires > 0:
            flags.append("FIRE=%d" % fires)
        if flood is not None and flood > 0:
            flags.append("flood=%.0f%%" % flood)
        if s.get("isSinking"):
            flags.append("SINKING")
        if s.get("immobile") or (det.get("orderText") == "Drifting"):
            flags.append("DRIFTING")
        hlth = (" [" + " ".join(flags) + "]") if flags else ""
        print("  %4d %-18s (%-10s) pos=(%.3f,%.3f) hdg=%3.0f spd=%4.1f%s ord=%s" % (
            s["id"], s.get("name", "?"), s.get("className", "?"),
            s.get("lat") or 0, s.get("lon") or 0, s.get("heading") or 0, s.get("speedKts") or 0,
            hlth, det.get("orderText")))

    live_airs = [a for a in airs if not a.get("destroyed")]
    print("\nOWN AIRCRAFT (%d live):" % len(live_airs))
    for a in live_airs:
        det = req(base, "GET", "/units/%d" % a["id"]).get("data") or {}
        ammo = (req(base, "GET", "/units/%d/ammo" % a["id"]).get("data") or {}).get("ammo") or {}
        ammo_short = {
            k: v for k, v in ammo.items()
            if isinstance(v, (int, float)) and v > 0
            and not any(skip in k.lower() for skip in ("chaff", "tank", "flare"))
        }
        d_nm, brg = dist_brg_nm(rlat, rlon, a.get("lat"), a.get("lon"))
        fuel = a.get("fuelPercent")
        fstr = (" fuel=%.0f%%" % fuel) if fuel is not None else ""
        print("  %4d %-12s (%-6s) %5.1fnm@%03.0f pos=(%.3f,%.3f) hdg=%3.0f spd=%3.0f alt=%5.0fft%s ammo=%s ord=%s" % (
            a["id"], a.get("name", "?")[:12], (a.get("className") or "?")[:6],
            d_nm or 0, brg or 0, a.get("lat") or 0, a.get("lon") or 0,
            a.get("heading") or 0, a.get("speedKts") or 0, a.get("altitude") or 0,
            fstr, ammo_short, repr(det.get("orderText"))))

    if dead:
        print("\nDESTROYED OWN UNITS:", [(d["id"], d.get("name"), d.get("className")) for d in dead])

    # Strictly player-picture tracks only (never read enemy /units!); skip own 1xxx ordnance tracks
    tracks = (req(base, "GET", "/tracks").get("data") or {}).get("tracks") or []
    foreign = [
        t for t in tracks
        if t.get("side") not in ("Player", "Friendly", "Own")
        and t.get("trackId") is not None
        and int(t["trackId"]) >= 7000
    ]
    print("\nPLAYER TRACKS (%d foreign):" % len(foreign))
    rows = []
    for t in foreign:
        d_nm, brg = dist_brg_nm(rlat, rlon, t.get("lat"), t.get("lon"))
        rows.append((d_nm if d_nm is not None else 9999.0, brg, t))
    rows.sort(key=lambda x: x[0])
    for d_nm, brg, t in rows:
        print("  T%-5d side=%-7s id=%-5s cls=%-18s kind=%-12s %5.1fnm@%03.0f pos=(%s,%s) fresh=%-5s live=%s" % (
            t["trackId"], t.get("side"), t.get("identified"),
            str(t.get("class") or t.get("observedClass") or "-")[:18],
            t.get("knownClass") or t.get("detectionKind") or "?",
            d_nm if d_nm < 9000 else -1, brg or 0,
            ("%.3f" % t["lat"]) if t.get("lat") is not None else "?",
            ("%.3f" % t["lon"]) if t.get("lon") is not None else "?",
            t.get("fresh"), t.get("live")))

    ev = (req(base, "GET", "/mission/events?limit=12").get("data") or {}).get("events") or []
    print("\nRECENT EVENTS:")
    for e in ev[-10:]:
        print("  [%s] %s" % (e.get("time", "")[11:19], e.get("text")))


def cmd_campaign(base):
    d = req(base, "GET", "/campaign/deployment").get("data") or {}
    print("=== CAMPAIGN scene=%s inLinearCampaign=%s ===" % (d.get("scene"), d.get("inLinearCampaign")))
    sel = d.get("selectedMission")
    if sel:
        print("Selected: %s (%s, idx=%s) readiness=%s canPlay=%s" % (
            sel.get("eventName"), sel.get("title"), sel.get("missionIndex"),
            sel.get("readiness"), sel.get("canPlay")))
        if sel.get("playBlockReason"):
            print("Block reason:\n  " + sel["playBlockReason"].replace("\n", "\n  "))
    for z in d.get("zones") or []:
        ships = [s.get("name") for s in (z.get("ships") or [])]
        print("  Zone %-16s (%s): %s | %s" % (
            z.get("id"), z.get("label"), z.get("countSummary"), ", ".join(ships) or "empty"))
    air = d.get("startingAirborne") or {}
    for s in air.get("summaries") or []:
        print("  Airborne: %s (%s)" % (s.get("summary"), s.get("details") or "none"))


def cmd_watch(base, seconds, speed):
    snapped = snap_compression(speed) if speed is not None else None
    if snapped is not None:
        req(base, "POST", "/time", {"paused": False, "compression": snapped})
    ev0 = (req(base, "GET", "/mission/events?limit=200").get("data") or {}).get("events") or []
    seen = {(e.get("time"), e.get("text")) for e in ev0}
    deadline = time.time() + seconds
    try:
        while time.time() < deadline:
            acks = ack_non_choice_popups(base)
            if acks:
                print("[POPUP]", json.dumps(acks), flush=True)
            ms = req(base, "GET", "/mission").get("data") or {}
            if ms.get("missionEnded"):
                print("[MISSION ENDED]", ms.get("missionStatus"), flush=True)
                break
            if ms.get("paused"):
                req(base, "POST", "/time", {"paused": False})
            ev = (req(base, "GET", "/mission/events?limit=200").get("data") or {}).get("events") or []
            for e in ev:
                key = (e.get("time"), e.get("text"))
                if key not in seen:
                    seen.add(key)
                    print("[%s] %s" % (e.get("time", "")[11:19], e.get("text")), flush=True)
            time.sleep(2.0)
    finally:
        # Never leave high compression running unattended between turns.
        req(base, "POST", "/time", {"paused": False, "compression": 1})


def main():
    p = argparse.ArgumentParser(description="Zero-cheat Sea Power tactical status & deck CLI")
    p.add_argument("cmd", nargs="?", default="status", choices=["status", "decks", "campaign", "ack", "watch"])
    p.add_argument("seconds", nargs="?", type=int, default=45, help="Watch duration in seconds (for 'watch')")
    p.add_argument("--base", default=DEFAULT_BASE, help="Bridge base URL")
    p.add_argument("--flagship", type=int, default=None, help="Explicit flagship unit ID for range/bearing reference")
    p.add_argument("--speed", type=int, default=None, help="Optional time compression for 'watch'")
    p.add_argument("--no-auto-ack", action="store_true", help="Do not auto-ack popups during status")
    args = p.parse_args()

    if args.cmd == "status":
        cmd_status(args.base, flagship_id=args.flagship, auto_ack=not args.no_auto_ack)
    elif args.cmd == "decks":
        cmd_decks(args.base)
    elif args.cmd == "campaign":
        cmd_campaign(args.base)
    elif args.cmd == "ack":
        print(json.dumps(ack_non_choice_popups(args.base)))
    elif args.cmd == "watch":
        cmd_watch(args.base, args.seconds, args.speed)


if __name__ == "__main__":
    main()
