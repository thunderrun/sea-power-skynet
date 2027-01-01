"""In-game acceptance test for both MCP command shapes in an isolated lab."""

import json
from pathlib import Path
import sys
import time

from runner import Mailbox, advance

BROKER = "SeaPowerAi.Adapter.Core.SurfaceCommandBroker"


def require(value, description):
    if not value:
        raise RuntimeError(description)


def verify(call, step):
    def get(path, body=None):
        reply = call(path, body)
        require(reply.get("ok") is True, f"{path}: {str(reply)[:900]}")
        return reply["data"]

    def refused(path, body, code=None):
        reply = call(path, body)
        require(reply.get("ok") is False, f"Expected refusal at {path}")
        if code:
            require(reply.get("error", {}).get("code") == code, f"{path}: {reply}")

    ping = get("/ping")
    require(ping["engine"] == "commander" and ping["broker"] == BROKER
            and ping["assembly"] == "SeaPowerAi.PlayerBridge" and ping["build"]["staleDll"] is False,
            f"Wrong in-memory plugin: {ping}")
    picture = get("/commander")
    roster = get("/units?all=1")
    require(picture["writable"] and picture["broker"] == BROKER and roster["source"] == "commander"
            and not roster["revealSwitch"] and roster["intelScope"] == "player", "Invalid authority")
    ids = picture["unit_ids"]
    units = roster["units"]
    require(units and all(row["mine"] and ids.get(row.get("actorId")) == row["id"] for row in units),
            "Unit list escaped the controlled roster")
    require(get("/units?side=enemy&all=1")["count"] == 0, "Enemy roster visible")
    refused("/tracks?scope=all", None, "scope_denied")
    carrier = next(row for row in units if "invincible" in (row.get("name") or "").lower())
    unit, actor = carrier["id"], carrier["actorId"]
    route = f"/units/{unit}"
    context = picture["context"]

    def carrier_row():
        partial = get(f"/commander?unit={unit}")
        own = partial["observation"]["own_units"]
        require(partial["context"] == context and len(own) == 1 and own[0]["actor_id"] == actor,
                "Unit address changed")
        return own[0]

    def observe():
        return carrier_row()["platform_controls"]

    def setting(controls, name):
        return next(s["value"] for s in controls["settings"] if s["setting_id"] == name)

    initial = observe()
    radar = "radar-air-search"
    order = dict(actor_id=actor, kind=7, setting_id=radar, setting_value="on")
    endpoint = "/commander/order"
    refused(endpoint, dict(context="old", order=order), "stale_context")
    refused(endpoint, dict(context=context, order=dict(order, command_id="spoofed")), "reserved_order_field")
    refused(endpoint, dict(context=context, order=dict(order, setting_id="skynet-extension")), "reserved_order_field")
    refused(endpoint, dict(context=context, order=dict(order, actor_id="actor-99999999")))
    refused("/commander?unit=99999999", None, "unit_not_found")
    require(setting(observe(), radar) == setting(initial, radar), "A denied command changed radar state")
    speed = 21 if initial["command_speed_knots"] != 21 else 18
    decoded = get(route + "/speed", {"knots": speed})["commander"]
    step()
    after = observe()
    require(after["command_speed_knots"] == speed, f"Commanded speed mismatch: {after['command_speed_knots']}")
    native = get(endpoint, dict(context=context, order=order))
    step()
    emitting = observe()
    require(setting(emitting, radar) == "on" and setting(emitting, "emcon") == "off",
            "Air-search radar did not start emitting")
    quiet = get(route + "/emcon", {"on": True})["commander"]
    step()
    silent = observe()
    require(setting(silent, radar) == "off" and setting(silent, "emcon") == "on",
            "EMCON did not silence the air-search radar")
    # Rudder validation is available even when the command itself would be a local extension.
    before = {r["command_id"] for r in get("/commander/feedback")["feedback"]}
    get(route + "/rudder", {"angle": 0, "validate_only": True})
    require(before == {r["command_id"] for r in get("/commander/feedback")["feedback"]},
            "Preview submitted a command")
    extra = get(route + "/rudder", {"angle": 0})["commander"]
    step()
    course = get(route + "/course", dict(degrees=105, nm=20, clear=True))["commander"]
    step()
    waypoints = carrier_row().get("waypoint_queue") or []
    require(any(point.get("source") == "commander" for point in waypoints),
            "Commander route missing from the new navigation queue")
    deck = carrier_row()["tactical_state"]
    prior = {g["launch_id"] for g in deck["flight_deck"]["owned_pending"]}
    airframe, loadout = next((a["aircraft_id"], fit["loadout_id"])
        for a in deck["aircraft"] for fit in a["loadouts"] if fit.get("available")
        and (fit.get("max_launch_count") or 0) >= 2)
    refused(route + "/launch", {"aircraft": airframe}, "loadout_required")
    refused(route + "/launch", dict(aircraft=airframe, loadout="__missing__",
            require_exact_loadout=True), "loadout_unavailable")
    launch = get(route + "/launch", dict(aircraft=airframe, loadout=loadout,
                 require_exact_loadout=True, launch_count=2))["commander"]
    step()
    pending = carrier_row()["tactical_state"]["flight_deck"]["owned_pending"]
    require(any(group["launch_id"] not in prior and group.get("count") == 2
                and group.get("aircraft_id") == airframe and group.get("loadout_id") == loadout
                for group in pending), "No matching new launch queue entry")
    receipts = [decoded, native, quiet, extra, course, launch]
    require([r["operation"] for r in receipts] == ["native", "native", "native", "skynet-extension", "native", "native"],
            "Unexpected command path")
    seen = set()
    events = get("/commander/feedback")["feedback"]
    for receipt in receipts:
        key = receipt["command_id"]
        require(receipt["broker"] == BROKER and receipt["ok"] and key not in seen, "Duplicate or invalid receipt")
        require(any(r["command_id"] == key and r["stage"] in (3, 4, 5, 6, 8) for r in events),
                f"Missing feedback for {key}")
        seen.add(key)
    return dict(engine=ping["assembly"], broker=BROKER, stamp=ping["build"]["stamp"],
                own=len(units), actor=actor, speed_knots=speed, emcon=setting(silent, "emcon"),
                radar_on_then_silent=True, feedback_ids=len(seen),
                navigation_confirmed=True, launch_queue=dict(aircraft_id=airframe, loadout_id=loadout, count=2),
                stages=[r["stage_name"] for r in receipts], foreign_and_reserved_refused=True)


def main(directory, run_id):
    box = Mailbox(directory, run_id)
    state = box.load(seed=1982)
    output = Path(directory).parent
    journal = output / "commander-smoke.jsonl"

    def call(path, body):
        request = {"path": path, "method": "GET" if body is None else "POST"}
        if body is not None:
            request["body"] = body
        response = box.request("bridge", **request)
        with journal.open("a", encoding="utf-8") as stream:
            print(json.dumps(dict(path=path, response=response), ensure_ascii=False), file=stream)
        return response

    def step():
        nonlocal state
        for event in advance(box, state, 2, 2, 1, ack_messages=True):
            if event["op"] == "step":
                state = event["data"]["status"]

    step()
    for attempt in range(10):
        if call("/commander", None).get("ok"):
            break
        time.sleep(0.25)
    result = verify(call, step)
    result["elapsed_seconds"] = state["elapsed_seconds"]
    summary = json.dumps(result, ensure_ascii=False, indent=2)
    (output / "commander-smoke.json").write_text(summary + "\n", encoding="utf-8")
    print(summary)


if __name__ == "__main__":
    main(*sys.argv[1:])
