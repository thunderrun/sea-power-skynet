#!/usr/bin/env python3
"""Campaign and player-side monitoring CLI for Skynet Commander.

Reads strictly own units (`mine == true`) from GET /units and foreign contacts
strictly from the player task-force plotting table (GET /tracks).

Usage:
  python sp_ops.py status   [--base URL] [--flagship ID] [--auto-ack]
  python sp_ops.py zones    [--base URL]
  python sp_ops.py decks    [--base URL]
  python sp_ops.py campaign [--base URL]
  python sp_ops.py campaign-repair --ship SHIP [--validate-only] [--base URL]
  python sp_ops.py campaign-rearm  --ship SHIP [--validate-only] [--base URL]
  python sp_ops.py ack      [--base URL]
  python sp_ops.py debrief  [--base URL]
  python sp_ops.py exit-debrief [--base URL]
  python sp_ops.py watch    [SECONDS] [--speed N] [--base URL] [--auto-ack]
"""

import argparse
import json
import math
import os
import re
import tempfile
import time
import urllib.error
import urllib.request

DEFAULT_BASE = "http://127.0.0.1:19080"
DEFAULT_STATE = os.path.join(tempfile.gettempdir(), "seapower_tactical_watch_state.json")
SHIP_SERVICE_PATHS = {"campaign-repair": "/campaign/repair", "campaign-rearm": "/campaign/rearm"}
DISCRETE_COMPRESSIONS = (1, 2, 5, 10, 20, 50, 100)
DEPTH_FIELDS = (("depthFeet", "depth=%.0fft"), ("depthBelowKeelFeet", "keel=%.0fft"))
TRACK_FIELDS = (
    ("name", "name=%s"), ("className", "class=%s"), ("nation", "nation=%s"),
    ("displayPosture", "posture=%s"), ("trackStatus", "status=%s"),
    ("courseDeg", "crs=%03.0f"), ("speedKts", "spd=%.1fkt"), ("altitudeFeet", "alt=%.0fft"),
) + DEPTH_FIELDS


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


def mission_seconds(ms):
    """The legacy elapsedSeconds may span multiple plays in one process."""
    value = ms.get("missionSeconds")
    return float(value if value is not None else ms.get("elapsedSeconds") or 0)


def mission_finished(ms):
    """UK01 can report Victory while its optional search clock is still running."""
    return bool(ms.get("missionEnded") or ms.get("debriefOpen"))


def result_pending(ms):
    return not mission_finished(ms) and ms.get("missionStatus") not in (None, "", "InProgress")


def popup_open(pop):
    return bool(pop.get("briefingOpen") or pop.get("modalCount") or pop.get("modals")
                or pop.get("messagePaused"))


def request_watch_speed(base, ms, compression):
    """Request the initial clock setting once. Leave later changes to the player."""
    if compression is None or ms.get("timeCompression") == compression:
        return None
    response = req(base, "POST", "/time", {"paused": False, "compression": compression})
    return compression if response.get("ok") else None


def restore_speed(base, expected=None):
    # Setting compression alone unpauses Sea Power. Never touch a choice or debrief.
    ms = req(base, "GET", "/mission").get("data") or {}
    if (ms.get("inMission") and not mission_finished(ms)
            and (expected is None or ms.get("timeCompression") == expected)
            and ms.get("missionStatus") in (None, "", "InProgress", "Victory")
            and not ms.get("paused") and not ms.get("sceneTransitionInProgress")
            and not ms.get("messagePaused") and not ms.get("menuOpen")
            and (ms.get("timeCompression") or 0) > 1):
        pop = req(base, "GET", "/mission/popups").get("data") or {}
        if not pop or pop.get("debriefOpen") or pop.get("menuOpen") or popup_open(pop):
            return
        req(base, "POST", "/time", {"paused": False, "compression": 1})


def ack_non_choice_popups(base, ms=None, auto_ack=True):
    """Auto-acknowledge informational popups; leave choice modals & mission-end screens untouched."""
    if ms is None:
        ms = req(base, "GET", "/mission").get("data") or {}
    if not ms.get("inMission") or mission_finished(ms) or ms.get("sceneTransitionInProgress"):
        return []
    pop = req(base, "GET", "/mission/popups").get("data") or {}
    if pop.get("debriefOpen"):
        return [{"skippedChoiceModal": True, "debriefOpen": True}]
    if not pop or (pop.get("menuOpen") and not popup_open(pop)):
        return [{"skippedChoiceModal": True, "reason": "menu open or popup state unavailable"}]
    if not popup_open(pop):
        return []
    modals = pop.get("modals") or []
    if (not auto_ack or result_pending(ms) or any(m.get("hasSecondaryAction") for m in modals)
            or (pop.get("menuOpen") and not pop.get("briefingOpen"))):
        # The primary and secondary labels can be reversed or localized.
        return [{"skippedChoiceModal": True, "actionMessage": m.get("actionMessage"),
                 "secondaryActionMessage": m.get("secondaryActionMessage"),
                 "lines": (m.get("lines") or [])[:4]} for m in (modals or [{}])]
    acks = [{"type": m.get("type"), "lines": (m.get("lines") or [])[:4]} for m in modals]
    res = req(base, "POST", "/mission/popups/ack", {"action": "auto"})
    if not res.get("ok") or not (res.get("data") or {}).get("acknowledged"):
        # A choice may have appeared between the read and the auto-ack.
        return [{"skippedChoiceModal": True, "reason": "auto-ack refused"}]
    return acks or [{"type": "briefing"}]


def watch_mission(base, auto_ack=False):
    """Return a runnable mission or an explicit stop reason before issuing any orders."""
    ms = req(base, "GET", "/mission").get("data") or {}
    if ms.get("inMission") and not mission_finished(ms):
        acks = ack_non_choice_popups(base, ms, auto_ack=auto_ack)
        if any(a.get("debriefOpen") for a in acks):
            return dict(ms, debriefOpen=True), "DEBRIEF_OPEN: %s" % ms.get("missionStatus")
        if any(a.get("skippedChoiceModal") for a in acks):
            return ms, "POPUP_CHOICE: %s" % json.dumps(acks)
        if acks:
            print("[AUTO-ACK]", json.dumps(acks), flush=True)
            # A second dialog may be waiting behind the notice we just dismissed.
            return watch_mission(base, auto_ack=False)
    if ms.get("debriefOpen"):
        return ms, "DEBRIEF_OPEN: %s" % ms.get("missionStatus")
    if ms.get("missionEnded"):
        return ms, "MISSION_ENDED: %s" % ms.get("missionStatus")
    if ms.get("sceneTransitionInProgress"):
        return ms, "WATCH STOPPED: scene transition in progress"
    if result_pending(ms) and ms.get("missionStatus") != "Victory":
        return ms, "RESULT_PENDING: %s" % ms.get("missionStatus")
    if not ms.get("inMission") or ms.get("menuOpen") or ms.get("messagePaused"):
        return ms, "WATCH STOPPED: no playable mission or menu open"
    if ms.get("paused"):
        return ms, "WATCH STOPPED: game paused"
    return ms, None


def read_debrief(base):
    """Read only the current after-action report, leaving the game and its dialogs untouched."""
    response = req(base, "GET", "/mission/debrief")
    if not response.get("ok"):
        raise RuntimeError("Cannot read /mission/debrief: %s" % (response.get("error") or response))
    data = response.get("data")
    if not isinstance(data, dict) or not isinstance(data.get("debriefOpen"), bool):
        raise RuntimeError("Invalid /mission/debrief response: expected a boolean debriefOpen")
    return data


def read_zones(base):
    """Return the full player map, including live objective areas and map points."""
    response = req(base, "GET", "/mission/zones")
    if not response.get("ok"):
        raise RuntimeError("Cannot read /mission/zones: %s" % (response.get("error") or response))
    data = response.get("data")
    if not isinstance(data, dict) or not isinstance(data.get("mapZones"), list):
        raise RuntimeError("Invalid /mission/zones response: expected a mapZones array")
    return data


def exit_debrief(base, timeout=60):
    """Leave an inspected debrief once. A submitted request alone is not a scene change."""
    ms = req(base, "GET", "/mission").get("data") or {}
    if (not ms.get("inMission") or not ms.get("debriefOpen")
            or ms.get("sceneTransitionInProgress")):
        raise RuntimeError("No active debrief ready for exit")
    pop = req(base, "GET", "/mission/popups").get("data") or {}
    if not pop.get("debriefOpen") or pop.get("modalCount") or pop.get("modals") or pop.get("briefingOpen"):
        raise RuntimeError("Debrief changed or a dialog is open")
    response = req(base, "POST", "/mission/load", {"exit_to_menu": True})
    data = response.get("data") or {}
    if not (response.get("ok") and data.get("executed") and data.get("submitted")):
        raise RuntimeError("Exit unconfirmed: %s" % (data.get("error") or response.get("error") or response))
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        ms = req(base, "GET", "/mission").get("data") or {}
        scene = ms.get("scene")
        if (scene and scene != "mission" and ms.get("inMission") is False
                and not ms.get("debriefOpen") and not ms.get("sceneTransitionInProgress")):
            return scene
        time.sleep(0.5)
    raise RuntimeError("Exit submitted but scene change unconfirmed. Inspect /mission before retrying.")


def load_state(path):
    if path:
        try:
            with open(path, encoding="utf-8") as f:
                data = json.load(f)
                return data if isinstance(data, dict) else {}
        except (OSError, ValueError):
            pass
    return {}


def save_state(path, state):
    if path:
        with open(path, "w", encoding="utf-8") as f:
            json.dump(state, f, indent=2)


def scope_state(state, base, ms):
    """Discard cached IDs on a change of bridge, mission, world or a clock rewind."""
    key = [base, ms.get("missionPath") or ms.get("missionName"), ms.get("worldGeneration")]
    now = mission_seconds(ms)
    changed = state.get("world") != key or now + 0.5 < state.get("clock", 0)
    if changed:
        state.clear()
    state.update(world=key, clock=now)
    return changed


def is_raft(u):
    return any(re.search(r"(?:\b|life|_)raft\b", u.get(k) or "", re.I) for k in ("name", "className"))


def is_ship(u):
    return (u.get("surface") or u.get("sub")) and not is_raft(u)


def own_roster(base, state):
    """Only check missing ships previously seen as own. A missing ID alone proves no loss."""
    units = (req(base, "GET", "/units").get("data") or {}).get("units")
    if units is None:
        raise RuntimeError("Own roster unavailable")
    mine = [u for u in units if u.get("mine") and not is_raft(u)]
    ships = state.setdefault("ships", {})
    present = {str(u["id"]) for u in mine}
    for u in mine:
        if is_ship(u):
            ships[str(u["id"])] = {k: u.get(k) for k in
                                   ("id", "mine", "name", "className", "surface", "sub", "destroyed")}
    for key, old in ships.items():
        if key in present:
            continue
        if not old.get("destroyed"):
            det = req(base, "GET", "/units/%d" % old["id"]).get("data") or {}
            if (det.get("mine") and det.get("id") == old["id"] and det.get("name") == old["name"]
                    and det.get("destroyed")):
                old["destroyed"] = True
        mine.append(dict(old, missing=not old.get("destroyed")))
    return mine


def foreign_tracks(tracks, events, state, include_inactive=False):
    # Older bridges sometimes reported allies as Enemy. A friendly classification
    # from the player's event log is a veto, even after that entry leaves the log.
    friendly = set(state.get("friendly_tracks", []))
    for event in events:
        match = re.search(r"\bTrack (\d+) classified as friendly\b", event.get("text") or "", re.I)
        if match:
            friendly.add(int(match.group(1)))
    state["friendly_tracks"] = sorted(friendly)
    out = []
    for t in tracks:
        if t.get("side") not in ("Enemy", "Unknown", "Neutral"):
            continue
        if t.get("trackId") is None or int(t["trackId"]) < 7000 or int(t["trackId"]) in friendly:
            continue
        if (not include_inactive
                and t.get("detectedTrackHasComponent") is False
                and t.get("selfCached") is True):
            continue
        out.append(t)
    return out


def pick_flagship(mine_units, explicit_id=None):
    if explicit_id is not None:
        hit = next((u for u in mine_units if u["id"] == explicit_id), None)
        if hit:
            return hit
    ships = [u for u in mine_units if u.get("surface") and not u.get("destroyed") and not is_raft(u)]
    if not ships:
        return mine_units[0] if mine_units else None
    # The reference point only affects distance and bearing in the report.
    return ships[0]


def discover_decks(base, mine_units):
    decks = []
    for u in mine_units:
        if u.get("destroyed") or u.get("air"):
            continue
        if is_raft(u):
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


def status_fields(row, fields):
    """Keep zero readings distinct from values missing from the player picture."""
    return "".join(" " + fmt % row[key] for key, fmt in fields if row.get(key) is not None)


def cmd_status(base, flagship_id=None, auto_ack=False, state_file=DEFAULT_STATE):
    if auto_ack:
        acks = ack_non_choice_popups(base)
        if acks:
            print("POPUPS:", json.dumps(acks))

    ms = req(base, "GET", "/mission").get("data") or {}
    if not ms.get("inMission"):
        print("No active mission.")
        return
    t_sec = mission_seconds(ms)
    print("=== MISSION t=%.0fs (%.1f min) paused=%s x%s ended=%s debrief=%s status=%s ===" % (
        t_sec, t_sec / 60.0, ms.get("paused"), ms.get("timeCompression"),
        ms.get("missionEnded"), ms.get("debriefOpen"), ms.get("missionStatus")))
    if result_pending(ms):
        print("RESULT_PENDING: inspect objectives and popups before leaving the mission.")
    for ob in ms.get("objectives") or []:
        mark = "DONE" if ob.get("isCompleted") else ("FAIL" if ob.get("isFailed") else "OPEN")
        print("  [%s] %s: %s" % (mark, ob.get("id"), ob.get("text")))

    state = load_state(state_file)
    scope_state(state, base, ms)
    mine = own_roster(base, state)
    ref = pick_flagship([u for u in mine if not u.get("missing") and not u.get("destroyed")], flagship_id)
    rlat = ref.get("lat") if ref else 0.0
    rlon = ref.get("lon") if ref else 0.0
    ref_name = ref.get("name") if ref else "origin"

    ships = [u for u in mine if is_ship(u)]
    airs = [u for u in mine if u.get("air")]
    dead = [u for u in mine if u.get("destroyed")]
    live_ships = [s for s in ships if not s.get("destroyed") and not s.get("missing")]
    dead_ships = [s for s in ships if s.get("destroyed")]
    missing = len(ships) - len(live_ships) - len(dead_ships)
    print("\nOWN SHIPS/SUBS (%d live, %d confirmed losses, %d missing since first observation, ref=%s):" %
          (len(live_ships), len(dead_ships), missing, ref_name))
    for s in ships:
        if s.get("destroyed") or s.get("missing"):
            mark = "DESTROYED" if s.get("destroyed") else "MISSING, UNCONFIRMED"
            print("  [%s] %d %s (%s)" % (mark, s["id"], s.get("name"), s.get("className")))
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
        print("  %4d %-18s (%-10s) pos=(%.3f,%.3f) hdg=%3.0f spd=%4.1f%s%s ord=%s" % (
            s["id"], s.get("name", "?"), s.get("className", "?"),
            s.get("lat") or 0, s.get("lon") or 0, s.get("heading") or 0, s.get("speedKts") or 0,
            status_fields({**s, **det}, DEPTH_FIELDS), hlth, det.get("orderText")))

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
        rad = det.get("radarsOn")
        rstr = (" rad=%s" % ("ON" if rad else "OFF")) if isinstance(rad, bool) else ""
        print("  %4d %-12s (%-6s) %5.1fnm@%03.0f pos=(%.3f,%.3f) hdg=%3.0f spd=%3.0f alt=%5.0fft%s%s ammo=%s ord=%s" % (
            a["id"], a.get("name", "?")[:12], (a.get("className") or "?")[:6],
            d_nm or 0, brg or 0, a.get("lat") or 0, a.get("lon") or 0,
            a.get("heading") or 0, a.get("speedKts") or 0, a.get("altitude") or 0,
            fstr, rstr, ammo_short, repr(det.get("orderText"))))

    if dead:
        print("\nDESTROYED OWN UNITS:", [(d["id"], d.get("name"), d.get("className")) for d in dead])

    # Strictly player-picture tracks only (never read enemy /units!); skip own 1xxx ordnance tracks
    tracks = (req(base, "GET", "/tracks").get("data") or {}).get("tracks") or []
    ev = (req(base, "GET", "/mission/events?limit=200").get("data") or {}).get("events") or []
    foreign_all = foreign_tracks(tracks, ev, state, include_inactive=True)
    foreign = foreign_tracks(tracks, ev, state)
    cached_skipped = len(foreign_all) - len(foreign)
    save_state(state_file, state)
    note = (" (+%d cached/inactive omitted)" % cached_skipped) if cached_skipped else ""
    print("\nPLAYER TRACKS (%d foreign%s):" % (len(foreign), note))
    rows = []
    for t in foreign:
        d_nm, brg = dist_brg_nm(rlat, rlon, t.get("lat"), t.get("lon"))
        rows.append((d_nm if d_nm is not None else 9999.0, brg, t))
    rows.sort(key=lambda x: x[0])
    for d_nm, brg, t in rows:
        print("  T%-5d side=%-7s id=%-5s cls=%-18s kind=%-12s %5.1fnm@%03.0f pos=(%s,%s) fresh=%-5s live=%s%s" % (
            t["trackId"], t.get("side"), t.get("identified"),
            str(t.get("class") or t.get("observedClass") or "-")[:18],
            t.get("knownClass") or t.get("detectionKind") or "?",
            d_nm if d_nm < 9000 else -1, brg or 0,
            ("%.3f" % t["lat"]) if t.get("lat") is not None else "?",
            ("%.3f" % t["lon"]) if t.get("lon") is not None else "?",
            t.get("fresh"), t.get("live"), status_fields(t, TRACK_FIELDS)))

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
    for force in d.get("taskForces") or []:
        for ship in force.get("units") or []:
            if ship.get("isAirUnit") or not ship.get("instanceId"):
                continue
            status = ship.get("damage") or "unknown"
            if ship.get("isUnderRepair"):
                status += " | " + (ship.get("serviceCountdown") or "in service").replace("\n", " ")
            print("  %s [%s] | %s" % (ship.get("name"), ship["instanceId"], status))
    air = d.get("startingAirborne") or {}
    for s in air.get("summaries") or []:
        print("  Airborne: %s (%s)" % (s.get("summary"), s.get("details") or "none"))


def service_ship(base, command, ship, validate_only):
    """Send one campaign order. Never retry a write when the receipt is unclear."""
    path = SHIP_SERVICE_PATHS[command]
    response = req(base, "POST", path, {"ship": ship, "validate_only": validate_only})
    data = response.get("data") if isinstance(response, dict) else None
    if not isinstance(data, dict) or response.get("ok") is not True or data.get("refused"):
        raise RuntimeError("%s failed: %s" % (path, json.dumps(response)))
    if validate_only:
        confirmed = data.get("validated") is True and data.get("executed") is False
    else:
        confirmed = data.get("executed") is True and data.get("verified") is True
    if not confirmed:
        raise RuntimeError("%s unconfirmed. Check /campaign/deployment before retrying. %s"
                           % (path, json.dumps(data)))
    return data


def cmd_watch(base, seconds, speed, state_file=DEFAULT_STATE, auto_ack=False):
    snapped = snap_compression(speed) if speed is not None else None
    applied_speed = None
    state = load_state(state_file)
    ev0 = (req(base, "GET", "/mission/events?limit=200").get("data") or {}).get("events") or []
    seen = {(e.get("time"), e.get("text")) for e in ev0}
    deadline = time.time() + seconds
    try:
        while time.time() < deadline:
            ms, stop = watch_mission(base, auto_ack=auto_ack)
            if stop:
                print(stop, flush=True)
                break
            scope_state(state, base, ms)
            previous = {k for k, v in state.get("ships", {}).items() if not v.get("destroyed")}
            roster = own_roster(base, state)
            save_state(state_file, state)
            losses = [u["name"] for u in roster if str(u["id"]) in previous and u.get("destroyed")]
            if losses:
                print("[SHIP LOSS]", losses, flush=True)
                break
            if snapped is not None:
                applied_speed = request_watch_speed(base, ms, snapped)
                snapped = None
            ev = (req(base, "GET", "/mission/events?limit=200").get("data") or {}).get("events") or []
            for e in ev:
                key = (e.get("time"), e.get("text"))
                if key not in seen:
                    seen.add(key)
                    print("[%s] %s" % (e.get("time", "")[11:19], e.get("text")), flush=True)
            time.sleep(2.0)
    finally:
        if applied_speed is not None:
            restore_speed(base, expected=applied_speed)


def main():
    p = argparse.ArgumentParser(description="Skynet Commander campaign, status and deck tools")
    p.add_argument("cmd", nargs="?", default="status",
                   choices=["status", "zones", "decks", "campaign", *SHIP_SERVICE_PATHS, "ack", "watch", "debrief", "exit-debrief"])
    p.add_argument("seconds", nargs="?", type=int, help="Watch duration in seconds (for 'watch', default 45)")
    p.add_argument("--base", default=DEFAULT_BASE, help="Bridge base URL")
    p.add_argument("--ship", action="append", help="One campaign instanceId or unique exact hull name for repair or rearm")
    p.add_argument("--validate-only", action="store_true", help="Check repair or rearm eligibility without dispatching the ship")
    p.add_argument("--flagship", type=int, default=None, help="Explicit flagship unit ID for range/bearing reference")
    p.add_argument("--speed", type=int, default=None, help="Optional time compression for 'watch'")
    ack = p.add_mutually_exclusive_group()
    ack.add_argument("--auto-ack", action="store_true", help="Dismiss informational notices during status or watch")
    ack.add_argument("--no-auto-ack", dest="auto_ack", action="store_false", help=argparse.SUPPRESS)
    p.set_defaults(auto_ack=False)
    p.add_argument("--state-file", default=DEFAULT_STATE, help="Shared watcher ship roster for status/watch")
    args = p.parse_args()
    if args.cmd in SHIP_SERVICE_PATHS:
        if args.seconds is not None or not args.ship or len(args.ship) != 1 or not args.ship[0].strip():
            p.error("%s requires exactly one --ship with an instanceId or exact hull name" % args.cmd)
    elif args.ship or args.validate_only:
        p.error("--ship and --validate-only are for campaign-repair and campaign-rearm")

    if args.cmd == "status":
        cmd_status(args.base, flagship_id=args.flagship, auto_ack=args.auto_ack, state_file=args.state_file)
    elif args.cmd == "decks":
        cmd_decks(args.base)
    elif args.cmd == "campaign":
        cmd_campaign(args.base)
    elif args.cmd == "ack":
        print(json.dumps(ack_non_choice_popups(args.base)))
    elif args.cmd in ("debrief", "zones") or args.cmd in SHIP_SERVICE_PATHS:
        try:
            if args.cmd == "debrief":
                data = read_debrief(args.base)
            elif args.cmd == "zones":
                data = read_zones(args.base)
            else:
                data = service_ship(args.base, args.cmd, args.ship[0], args.validate_only)
        except (RuntimeError, OSError, json.JSONDecodeError) as exc:
            p.exit(1, "%s\n" % exc)
        try:
            print(json.dumps(data, indent=2, ensure_ascii=False))
        except UnicodeEncodeError:
            # Legacy Windows code pages may lack characters in localized unit names.
            print(json.dumps(data, indent=2))
    elif args.cmd == "exit-debrief":
        try:
            print("DEBRIEF_EXITED: scene=%s" % exit_debrief(args.base))
        except RuntimeError as exc:
            p.exit(1, "%s\n" % exc)
    elif args.cmd == "watch":
        cmd_watch(args.base, 45 if args.seconds is None else args.seconds, args.speed, args.state_file, args.auto_ack)


if __name__ == "__main__":
    main()
