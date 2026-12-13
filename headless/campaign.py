"""Drive the native UK campaign in an isolated, explicitly full-information lab."""

import argparse
import json
from pathlib import Path
import re
import shutil
import time
from uuid import uuid4

from batch import RetryableError, run_batch
from campaign_results import EPILOGUE, MAIN, MISSIONS, read_result
from runner import Mailbox, read_json


class Bridge:
    """Synchronous calls on the controller's Unity thread. Never retry a write blindly."""

    def __init__(self, session):
        info = read_json(Path(session))
        self.client = Mailbox(info["mailbox"], info["run_id"])
        hello = read_json(self.client.path / "hello.json")
        if hello["pid"] != info["process_id"]:
            raise ValueError("Lab PID does not match the launch receipt.")
        self.directory = Path.home() / "AppData/LocalLow/Triassic Games/SeaPwrLab/Saves/campaigns"
        self.directory.mkdir(exist_ok=True, parents=True)

    @staticmethod
    def _call(path, body=None):
        return {"method": "GET" if body is None else "POST", "path": "/" + path.lstrip("/"), "body": body or {}}

    def many(self, *calls):
        if not calls:
            return []
        args = [self._call(a) if isinstance(a, str) else self._call(*a) for a in calls]
        replies = []
        for i in range(0, len(args), 64):
            replies.extend(self.client.request("bridge", calls=args[i:i+64], timeout=90))
        if len(replies) != len(args):
            raise RuntimeError("Incomplete bridge reply.")
        return [r.get("data", r) for r in replies]

    def api(self, path, body=None):
        data, = self.many((path, body))
        if data.get("error") or data.get("refused") or data.get("ok") is False:
            raise RuntimeError(f"{path} refused: {data.get('error', data)}")
        return data

    def map_sites(self, index, units):
        """Match the stock script's land slots to this run, where earlier results may remove sites."""
        directory = (self.client.path.parents[2] / "game/Sea Power_Data/StreamingAssets/original"
                     / "campaigns/south-atlantic-1982-uk/missions/uk")
        file, = directory.glob(f"{MISSIONS[index]} *.ini")
        sections = re.split(r"(?m)^\[(.*?)\]\s*$", file.read_text(encoding="utf-8-sig"))
        slots = {}
        remaining = [u for u in units if u["isLand"]]
        for header, section in zip(sections[1::2], sections[2::2]):
            key = re.fullmatch(r"Taskforce2LandUnit(\d+)", header)
            point = re.search(r"(?m)^GeoPosition=([-.\d]+),([-.\d]+),", section)
            if not key or not point:
                continue
            lat, lon = map(float, point.groups())
            matches = [u for u in remaining
                       if abs(u["lat"] - lat) < .00004 and abs(u["lon"] - lon) < .00004]
            if len(matches) == 1:
                slots[int(key.group(1))] = matches[0]["id"]
                remaining.remove(matches[0])
        return slots

    def wait(self, check, timeout=120):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            result = check()
            if result:
                return result
            time.sleep(0.25)
        raise TimeoutError(f"Game did not reach expected state. Last scene: {self.api('mission')['scene']}")

    def scene(self, *names):
        m = self.api("mission")
        return m["scene"] in names and not m["sceneTransitionInProgress"]

    def exit(self):
        self.wait(lambda: self.scene("mission"))
        self.api("mission/load", {"exit_to_menu": True})
        self.wait(lambda: self.scene("background", "linear-campaign"))

    def load(self, source, index):
        self.wait(lambda: self.scene("background", "linear-campaign"))
        slot = self.directory / ("lab_in_" + uuid4().hex + ".sav")
        shutil.copyfile(source, slot)
        before = self.api("mission")["worldGeneration"]
        result = self.api("campaign/load", {"path": slot.name})
        if Path(result["resolvedPath"]).resolve() != slot.resolve():
            raise RuntimeError("Game resolved a different campaign checkpoint.")
        prior = set(read_result(source, index)["completed"])

        def loaded():
            mission = self.api("mission")
            if mission["scene"] != "linear-campaign" or mission["sceneTransitionInProgress"]:
                return False
            deployment = self.api("campaign/deployment")
            path = Path(deployment.get("campaignFilePath") or "")
            if path.name == slot.name:
                return True
            # Selecting a newly unlocked reinforcement event makes the game
            # immediately save to its private temporary campaign path.
            if (mission["worldGeneration"] == before or path.parent.name != "linear_campaign"
                    or path.name != "linear_campaign_south-atlantic-1982-uk.sav"):
                return False
            actual = {int(e["eventName"][7:]) for e in deployment["missions"] if e["isComplete"]}
            return prior <= actual and not (actual - prior).intersection(MAIN)

        self.wait(loaded)
        self.reinforcements(self.api("campaign/deployment"))
        return self.select(index)

    def select(self, index):
        for _ in range(28):
            events = self.api("campaign/deployment")["missions"]
            target = next(e for e in events if e["eventName"] == f"Mission{index}")
            free = next((e for e in events if not e["isMission"] and e["isUnlocked"]
                         and not e["isComplete"] and int(e["eventName"][7:]) < index), None)
            if target["isComplete"] or (target["isUnlocked"] and not free):
                break
            if not free:
                raise RuntimeError(f"Mission{index} is locked and no earlier story event is available.")
            self.story(free["eventName"])
        else:
            raise RuntimeError("The campaign event list did not advance.")
        if index in EPILOGUE:
            if not target["isComplete"]:
                self.story(target["eventName"])
            return
        if target["isComplete"]:
            raise RuntimeError("This checkpoint has already completed the requested mission.")
        self.api("campaign/select", {"index": index})
        return self.reinforcements(self.api("campaign/deployment"))

    def reinforcements(self, deployment):
        if deployment.get("reinforcementsPending"):
            self.api("campaign/ack", {"action": "reinforcements"})
            self.wait(lambda: not self.api("campaign/deployment")["reinforcementsPending"], timeout=10)
            deployment = self.api("campaign/deployment")
        return deployment

    def story(self, event):
        self.api("campaign/select", {"mission": event})
        self.wait(lambda: any(e["eventName"] == event and e["isComplete"]
                              for e in self.api("campaign/deployment")["missions"]), timeout=10)

    def save(self, index):
        name = f"lab_{index:02}_" + uuid4().hex
        slot = self.directory / (name + ".sav")
        self.api("campaign/save", {"name": name})
        self.wait(lambda: slot.exists() and slot.stat().st_size > 0)
        result = read_result(slot, index)
        print("saved", slot.name, result["result"], result["losses"], result["score"], flush=True)
        return slot


    def launch(self, index, deployment):
        if deployment["selectedMission"]["missionIndex"] != index:
            raise RuntimeError("Unexpected campaign selection.")
        if deployment["startingAirborne"]["hasFlights"]:
            self.api("campaign/airborne", {"mode": "auto"})
        launch = self.api("campaign/play", {})
        for _ in range(2):
            warning = launch.get("launchWarning")
            if not warning:
                break
            if (warning["action"] not in ("advance_timeline", "launch_anyway")
                    or warning["eventName"] != f"Mission{index}" or not warning["enabled"]):
                raise RuntimeError(f"Unexpected launch warning: {warning}")
            print("launch confirmation", warning["eventName"], warning["action"], flush=True)
            launch = self.api("campaign/ack", {"eventName": warning["eventName"], "action": warning["action"]})
        if not launch.get("submitted", False):
            raise RuntimeError("The native campaign did not begin loading.")
        self.wait(lambda: self.api("mission")["inMission"]
                  and self.api("mission/popups")["briefingCanPlay"], timeout=180)
        m = self.api("mission")
        if m["missionName"] != f"task_force_mode_mission_{index}":
            raise RuntimeError(f"Unexpected native mission {m['missionName']!r}.")
        self.api("mission/popups/ack", {"action": "auto"})
        self.wait(lambda: self.api("mission")["objectives"])
        self.api("time", {"paused": True})
        m = self.api("mission")
        if m["missionName"] != f"task_force_mode_mission_{index}":
            raise RuntimeError(f"Unexpected native mission {m['missionName']!r}.")
        return m

    def simulate(self, policy, *, limit=12000, wall_limit=1200):
        started = time.monotonic()
        last_clock = -1
        last_move = started
        last_report = None
        next_restore = 0
        pending = 0
        while True:
            mission, popup = self.many("mission", "mission/popups")
            if not mission["inMission"]:
                raise RuntimeError("Mission closed outside the runner. Verify the checkpoint before resuming.")
            clock = mission["missionSeconds"]
            report = (int(clock // 600), mission["missionStatus"],
                      tuple(o["status"] for o in mission["objectives"]))
            if report != last_report:
                print(round(clock), *report[1:], flush=True)
                last_report = report
            if mission["debriefOpen"]:
                return True
            if popup["modals"]:
                action = popup_action(mission, popup)
                print("modal", action, popup["modals"][-1]["actionMessage"], flush=True)
                self.api("mission/popups/ack", {"action": action})
                if action == "secondary":
                    self.wait(lambda: self.api("mission")["debriefOpen"], timeout=20)
                    return True
                pending += 1
                if pending > 8:
                    raise RuntimeError("Repeated notices without clock progress.")
                time.sleep(.25)
                continue
            if mission["missionEnded"]:
                self.wait(lambda: self.api("mission")["debriefOpen"], timeout=20)
                return True
            now = time.monotonic()
            if clock > last_clock:
                last_clock, last_move, pending = clock, now, 0
            # Restored UK05 saves can leave an empty message overlay at the exit.
            # The caller uses the native debrief exit and verifies the resulting save.
            if (isinstance(policy, Player) and policy.index == 18
                    and mission["missionStatus"] == "Victory" and mission.get("paused")
                    and mission["messagePaused"] and not mission["menuOpen"]
                    and not popup.get("briefingOpen") and now - last_move >= 3):
                done = {o["id"] for o in mission["objectives"] if o["status"] == 1}
                if {"DestroySanLuis", "SweepFalklandSound", "PreserveShip"} <= done:
                    print("UK05 all objectives confirmed at exit", round(clock), flush=True)
                    return True
            if clock > limit or now - started > wall_limit or now - last_move > 60:
                print("attempt limit reached", round(clock), flush=True)
                return False
            if not mission["messagePaused"] and not mission["menuOpen"]:
                policy(mission)
                if isinstance(policy, Player) and policy.stop_reason:
                    print(policy.stop_reason, round(clock), flush=True)
                    return False
                # Some scripts temporarily own the clock. On older bridges, bound
                # the rate of restore requests even if they don't expose the flag.
                rate = 10 if isinstance(policy, Player) and policy.index == 18 and clock < 60 else 100
                if (mission["timeCompression"] < rate and not mission.get("radioForcesNormalTime")
                        and now >= next_restore):
                    self.api("time", {"paused": False, "compression": rate})
                    next_restore = now + 1.0
            time.sleep(.32)


def popup_action(mission, popup):
    modal = popup["modals"][-1]
    if modal["hasSecondaryAction"]:
        if (mission["missionStatus"] in ("Victory", "Defeat")
                and (modal.get("secondaryActionMessage") or "").strip().lower() == "exit mission"
                and modal["canExecuteSecondary"]):
            return "secondary"
        raise RuntimeError(f"Unrecognized player choice: {modal}")
    if not modal["canExecutePrimary"]:
        raise RuntimeError("Notice cannot be acknowledged.")
    return "auto"


class Player:
    """One policy instance per native mission. Never reuse Unity object IDs across loads."""

    def __init__(self, bridge, index, attempt):
        self.bridge = bridge
        self.index = index
        self.attempt = attempt
        self.started = False
        self.orders = {}
        self.next_check = 0
        self.moves = []
        self.stop_reason = None

    def order(self, unit, op, **body):
        self.moves.append((f"units/{unit['id']}/{op}", body))

    def go(self, unit, point, speed=None):
        self.order(unit, "waypointClear")
        self.order(unit, "move", lat=point[0], lon=point[1])
        if speed:
            self.order(unit, "speed", knots=speed)

    def independent(self, unit):
        self.moves.append(("formations/edit", {"action": "break", "unit_id": unit["id"]}))

    def auto(self, unit):
        self.order(unit, "radar", on=True)
        self.order(unit, "weapon_status", status="free")

    def assign(self, unit, target, interval=120):
        key = unit["id"], target["id"]
        if (not unit["mine"] or target["mine"] or target["nation"].lower() != "argentina"
                or self.orders.get(key, -1) > self.clock):
            return
        self.orders[key] = self.clock + interval
        self.order(unit, "engage", target=target["id"], allow_unknown=True)

    def __call__(self, mission):
        self.clock = mission["missionSeconds"]
        if self.clock < self.next_check:
            return
        self.next_check = self.clock + (3 if self.index == 18 and self.clock < 60 else 25)
        self.objectives = {o["id"]: o["status"] for o in mission["objectives"]}
        self.units = [u for u in self.bridge.api("units")["units"]
                      if not u["destroyed"] and u["isUnit"] and "Raft" not in u["name"]]
        self.ships = [u for u in self.units if u["mine"] and u["surface"] and not u["isLand"]]
        self.planes = [u for u in self.units if u["mine"] and u["air"]]
        self.opponents = [u for u in self.units if not u["mine"]
                          and (u.get("nation") or "").lower() == "argentina"]
        if not self.started:
            if self.index in (6, 14, 25):
                self.sites = self.bridge.map_sites(self.index, self.opponents)
                print("mapped sites", sorted(self.sites), flush=True)
            if self.index != 18:
                for ship in self.ships:
                    self.auto(ship)
        getattr(self, MISSIONS[self.index].lower())()
        for move, response in zip(self.moves, self.bridge.many(*self.moves)):
            if response.get("error") and not move[0].endswith("/engage"):
                print("refused", move[0], response["error"], flush=True)
        self.moves.clear()
        self.started = True

    def uk01(self):
        if not self.started:
            for ship in self.ships:
                if not ship["name"].startswith("Antrim"):
                    self.independent(ship)
                self.go(ship, (-54.216, -36.225), 25 if self.attempt % 2 else 28)
        if self.clock >= 1600 and not hasattr(self, "landing"):
            self.landing = True
            for ship in self.ships:
                self.go(ship, (-54.207, -36.36), 26)
                if not ship["name"].startswith("Brilliant"):
                    self.order(ship, "move", lat=-54.277, lon=-36.452)
        goals = [u for u in self.opponents if u["isLand"] or (u["surface"] and not u["sub"])]
        for ship in self.ships:
            if not goals or ship["name"].startswith("Brilliant"):
                continue
            goal = goals[-1] if ship["name"].startswith("Plymouth") else goals[0]
            self.assign(ship, goal, 60)

    def uk02(self):
        if not self.started:
            self.group = [u["id"] for u in self.ships if u["lon"] < -57]
            self.withdraw = False
            self.leader = min((u for u in self.ships if u["id"] in self.group),
                              key=lambda u: abs(u["lat"] + 51.639667))["id"]
            self.wings = {u["id"] for u in self.ships if u["id"] in self.group
                          and self.bridge.api(f"units/{u['id']}")["formationWingman"]}
            for unit in self.planes:
                self.auto(unit)
                if unit["className"] == "Vulcan" and self.attempt > 1:
                    self.go(unit, (-50.37, -55.2))
        group = [u for u in self.ships if u["id"] in self.group]
        lead = next((u for u in group if u["id"] == self.leader), None)
        if not group:
            return
        if not self.started:
            self.go(lead, (-51.788, -57.68), 27)
        if self.withdraw:
            for ship in group:
                if ship["speedKts"] < 21 and self.clock > self.withdraw + 150:
                    if self.clock - self.orders.get(ship["id"], 0) > 110:
                        self.order(ship, "ceasefire")
                        self.orders[ship["id"]] = self.clock
                    self.order(ship, "speed", knots=28)
            return
        main = self.objectives["DisruptStanleyAirOperations"] == 1
        extra = self.objectives["SilenceSapperHill"] == 1
        if main and (extra or self.attempt <= 3 or self.clock > 3300):
            self.withdraw = self.clock
            for ship in group:
                self.order(ship, "weapon_status", status="tight")
                self.order(ship, "ceasefire")
                if ship["id"] in self.wings:
                    self.independent(ship)
                self.go(ship, (-52.225, ship["lon"] if -57.7 < ship["lon"] < -57.5 else -57.57), 28)
            for plane in self.planes:
                if self.attempt == 1:
                    self.order(plane, "rtb")
            print("withdraw", round(self.clock), flush=True)
            return
        goals = self.ground((15, 16) if main else (1, 2, 3))
        if goals:
            for i, ship in enumerate(group):
                self.assign(ship, goals[i % len(goals)], 95)
            for plane in self.planes:
                if plane["className"] == "Vulcan" and self.clock < 750 and self.attempt == 1:
                    self.assign(plane, goals[0], 150)

    def ground(self, numbers):
        return [u for n in numbers for u in self.opponents
                if u["isLand"] and u["id"] == self.sites.get(n)]

    def uk03(self):
        if not self.started:
            self.leaders = []
            for ship in self.ships:
                if self.bridge.api(f"units/{ship['id']}")["formationWingman"]:
                    continue
                self.leaders.append(ship["id"])
                self.go(ship, (-51.214321, -54.928925), 28)
            for plane in self.planes:
                if self.attempt > 1:
                    self.order(plane, "rtb")
                else:
                    self.auto(plane)
        for ship in self.ships:
            if ship["id"] in self.leaders and ship["speedKts"] < 18 and self.clock > 120:
                self.order(ship, "speed", knots=28)

    def uk05(self):
        # Mission18 is generated from the campaign. Only the fixed ship's own
        # flight is eligible, and victory by transit alone is insufficient.
        if not self.ships:
            return
        ship = self.ships[0]
        if not self.started:
            self.uk05_state = "waiting"
            self.pending_uid = None
            self.flight_id = None
            self.order(ship, "waypointClear")
            self.order(ship, "speed", knots=0)
        if self.objectives.get("DestroySanLuis") == 1:
            if self.uk05_state not in ("returning", "transit"):
                print("UK05 DestroySanLuis confirmed", round(self.clock), flush=True)
                flight = next((u for u in self.planes if u["id"] == self.flight_id), None)
                if flight:
                    self.order(flight, "rtb")
                self.uk05_state = "returning"
                self.recall_at = self.clock
            if self.uk05_state == "returning":
                if (self.attempt % 3 != 1 and self.clock - self.recall_at < 2400
                        and any(u["id"] == self.flight_id for u in self.planes)):
                    return
                self.uk05_state = "transit"
                print("UK05 transit", round(self.clock), flush=True)
                self.auto(ship)
                self.go(ship, (-51.856795, -59.696114))
                for lat, lon in [(-51.799, -59.516622), (-51.728, -59.405),
                                 (-51.592, -59.294), (-51.409, -59.161), (-51.2395, -59.098)]:
                    self.order(ship, "move", lat=lat, lon=lon)
            if ship["speedKts"] < 30:
                self.order(ship, "speed", knots=34)
            return
        if abs(ship.get("speedKts", 0)) > .5 and self.started:
            self.order(ship, "speed", knots=0)
        if self.clock > 6000:
            self.stop_reason = "UK05 helicopter objective timed out before transit"
            return
        goal = next((u for u in self.opponents if u["sub"] and u["name"].startswith("San Luis")), None)
        if not goal:
            # A unit can disappear a frame before the mission script runs.
            return
        if self.flight_id is None:
            self.uk05_launch(ship)
        if self.flight_id is None:
            return
        flight = next((u for u in self.planes if u["id"] == self.flight_id), None)
        if not flight:
            if self.clock - self.flight_seen > 100:
                self.stop_reason = "UK05 flight unavailable before objective credit"
            return
        self.flight_seen = self.clock
        if self.uk05_state == "airborne":
            reply, = self.bridge.many((f"units/{self.flight_id}/dip_sonar", {
                "lat": goal["lat"], "lon": goal["lon"], "clear_existing": True}))
            if reply.get("refused") or reply.get("error") or reply.get("ok") is False:
                return
            self.uk05_state = "search"
            print("UK05 search started", round(self.clock), flush=True)
        elif self.uk05_state == "search":
            # This runner is reveal-only. Select the scripted objective by its
            # game ID and let the game accept or decline the high-level order.
            if not self.bridge.api(f"units/{self.flight_id}").get("waypointCount"):
                self.assign(flight, goal)

    def uk05_launch(self, ship):
        prefix = f"units/{ship['id']}/"
        airborne = self.bridge.api(prefix + "airborne")["aircraft"]
        child = next((u for u in airborne if u.get("isHelicopter") and not u.get("destroyed")
                      and u.get("className") == "Wessex HAS.3" and u.get("objectId")), None)
        if child and "isInFlight" in child and child["isInFlight"] is not True:
            if self.clock > 1300:
                self.stop_reason = "UK05 helicopter never left the deck"
            return
        if child:
            self.flight_id = int(child["objectId"])
            self.flight_seen = self.clock
            self.uk05_state = "airborne"
            print("UK05 flight", self.flight_id, "isInFlight", child.get("isInFlight"), round(self.clock), flush=True)
            return
        if self.clock > 1300:
            self.stop_reason = "UK05 launch timed out"
            return
        if self.uk05_state == "submitted":
            return
        tasks = self.bridge.api(prefix + "decktasks")["tasks"]
        for task in tasks:
            # The campaign can reserve the sole aircraft indefinitely. Release
            # only this exact pre-staged reservation, then wait for the roster.
            if (task.get("clrType") == "PendingLaunchTask" and task.get("aircraftType") == "Wessex HAS.3"
                    and task.get("duration", 0) < 0 and task.get("label") == "Ready to Launch"
                    and task.get("uid") and not task.get("cancelled") and not self.pending_uid):
                self.pending_uid = task["uid"]
                self.order(ship, "abort", task=self.pending_uid, delayed=True)
        if tasks:
            return
        deck = self.bridge.api(prefix + "deck").get("deck") or {}
        if deck.get("launchInProgress"):
            return
        if any(a["fileName"] == "rn_wessex_has3" and a["number"] > 0 for a in deck.get("airgroupOnBoard", [])):
            self.order(ship, "launch", aircraft="rn_wessex_has3", loadout="ASW",
                       mission="SearchAndDestroyASW", launch_count=1)
            self.uk05_state = "submitted"
            print("UK05 Wessex requested", round(self.clock), flush=True)

    def coastal_group(self, west_of, station):
        if not self.started:
            self.group = [s["id"] for s in self.ships if s["lon"] < west_of]
            for ship in self.ships:
                if ship["id"] not in self.group:
                    continue
                data = self.bridge.api(f"units/{ship['id']}")
                if not data["formationWingman"]:
                    self.go(ship, station, 27)
            for plane in self.planes:
                self.auto(plane)
            self.initial_air = {u["id"] for u in self.planes}
            self.sortie = -1
            self.routed = set()
        group = [s for s in self.ships if s["id"] in self.group]
        for ship in group:
            if ship["lat"] < station[0] - .035 and ship["speedKts"] < 21:
                self.order(ship, "speed", knots=28)
        return group

    def scout(self, position, required):
        # Ask only for normal game orders. The native UI may refuse an assignment.
        if self.clock < 850:
            return
        if not required:
            return
        if self.clock >= self.sortie:
            decks = [u for u in self.ships if u["name"].startswith(("Hermes", "Invincible"))]
            if decks:
                self.order(decks[0], "launch", aircraft="rn_frs1", loadout="Strike", launch_count=2)
            self.sortie = self.clock + 2400
        for plane in self.planes:
            key = plane["id"]
            if key in self.initial_air or plane["className"] != "FRS.1" or plane["speedKts"] < 120:
                continue
            if key not in self.routed:
                self.order(plane, "weapon_status", status="hold")
                if not self.bridge.api(f"units/{key}")["formationWingman"]:
                    self.go(plane, position)
                self.routed.add(key)
            elif abs(plane["lat"] - position[0]) < .12 and abs(plane["lon"] - position[1]) < .16:
                self.order(plane, "rtb")
                self.initial_air.add(key)

    def dispatch_flights(self, goals, *, first=0, decks=None):
        if not self.started:
            self.launch_at = first
            self.initial_air = {u["id"] for u in self.planes}
            self.routed = set()
        if goals and self.clock >= self.launch_at:
            sources = [u for u in self.ships if u["name"].startswith(("Hermes", "Invincible"))]
            for ship in sources[:decks]:
                self.order(ship, "launch", aircraft="rn_frs1", loadout="Strike", launch_count=2)
            self.launch_at = self.clock + 1800
        if not goals:
            return
        for unit in self.planes:
            key = unit["id"]
            if key in self.initial_air or unit["className"] != "FRS.1" or unit["speedKts"] < 150:
                continue
            if key not in self.routed:
                self.order(unit, "weapon_status", status="tight")
                self.go(unit, (goals[0]["lat"], goals[0]["lon"]))
                self.routed.add(key)
            if key not in self.orders:
                self.orders[key] = len([k for k in self.orders if isinstance(k, int)])
            target = goals[self.orders[key] % len(goals)]
            if abs(unit["lat"] - target["lat"]) + abs(unit["lon"] - target["lon"]) < .9:
                self.assign(unit, target, 110)

    def uk04(self):
        if self.attempt > 1:
            goals = self.ground((2, 7, 27, 28, 3))
            if not self.started:
                for plane in self.planes:
                    self.order(plane, "weapon_status", status="hold")
                    if not self.bridge.api(f"units/{plane['id']}")["formationWingman"]:
                        self.go(plane, (-51.77, -59.09))
            self.dispatch_flights(goals)
            if self.clock > 400 and not getattr(self, "recalled", False):
                self.recalled = True
                for plane in self.planes:
                    if plane["id"] in self.initial_air:
                        self.order(plane, "rtb")
            return
        group = self.coastal_group(-58, (-51.974, -58.801))
        goals = self.ground((2, 7, 27, 28, 3))
        if self.clock > 1000 and not getattr(self, "transit", False):
            self.transit = True
            for ship in group:
                self.order(ship, "weapon_status", status="tight")
                self.order(ship, "ceasefire")
        known = {t.get("objectId") for t in self.bridge.api("tracks")["tracks"]}
        self.scout((-51.765, -59.1), any(u["id"] not in known for u in goals))
        if not goals:
            return
        for i, ship in enumerate(group):
            self.assign(ship, goals[i % len(goals)], 130)

    def uk06(self):
        if not self.started:
            for plane in self.planes:
                self.auto(plane)
                if plane["lon"] > -57 and not self.bridge.api(f"units/{plane['id']}")["formationWingman"]:
                    self.go(plane, (-51.49, -59.61))
            for ship in self.ships:
                if ship["name"].startswith("Hermes"):
                    self.go(ship, (-51.32, -57.6), 23)
                if ship["name"].startswith(("Hermes", "Invincible")):
                    self.order(ship, "launch", aircraft="rn_frs1", loadout="AirToAir", launch_count=2)
        if self.clock >= 1050 and not hasattr(self, "relief"):
            self.relief = True
            for ship in self.ships:
                if ship["name"].startswith(("Hermes", "Invincible")):
                    self.order(ship, "launch", aircraft="rn_frs1", loadout="AirToAir", launch_count=2)
        for plane in self.planes:
            if plane["className"] != "FRS.1" or plane["id"] in self.orders:
                continue
            self.orders[plane["id"]] = self.clock
            if self.clock > 80 and plane["lon"] > -57:
                self.auto(plane)
                self.go(plane, (-51.45, -59.06))

    def uk07(self):
        self.uk06()

    def uk08(self):
        group = self.coastal_group(-57.5, (-51.845, -57.868))
        # Slots can be disabled at the start and revealed by a later event.
        stages = ((26, 27), (12, 13, 48), (8, 9, 10, 34, 40, 41, 42))
        if self.clock > 600 and self.clock >= getattr(self, "remap_at", 0):
            missing = {n for stage in stages for n in stage} - self.sites.keys()
            if missing:
                self.sites.update(self.bridge.map_sites(self.index, self.opponents))
            self.remap_at = self.clock + 100
        goals = []
        if self.clock > 600:
            for stage in stages:
                goals = self.ground(stage)
                if goals:
                    break
        current = tuple(u["id"] for u in goals)
        if current != getattr(self, "pending", None):
            self.pending = current
            self.changed_at = self.clock
            print("objective group", round(self.clock), current, flush=True)
        for i, ship in enumerate(group):
            if goals:
                self.assign(ship, goals[i % len(goals)], 100)
        # Reveal-all does not make every game order legal. If the native
        # objective has stalled, let a normal flight join the mission.
        stalled = self.clock - self.changed_at >= 300
        self.dispatch_flights(goals if self.attempt >= 2 or stalled else [],
                              first=620, decks=1 if self.attempt == 1 else None)


def screen(bridge, deployment, attempt):
    """Use native grouped deployment and verify actual membership before Play."""
    key = "__replacement_screen"
    zone = next((z for z in deployment["zones"] if z["id"] == key), None)
    if not zone:
        return
    names = ("Broadsword", "Exeter", "Glasgow", "Coventry", "Yarmouth", "Antrim", "Plymouth")
    follow_up = deployment["selectedMission"]["missionIndex"] == 21
    if follow_up:
        # UK07 can accept reserve ships directly, even if they have no assigned station yet.
        names += ("Alacrity", "Antelope", "Ardent", "Argonaut", "Ambuscade", "Arrow", "Sheffield")
    eligible = {u["name"].split()[0]: u["name"] for tf in deployment["taskForces"]
                if follow_up or not tf["isReserve"]
                for u in tf["units"] if not u["isAirUnit"] and u["damage"] == "No Damage"
                and not u["isUnderRepair"] and u["name"]}
    assigned = {s["name"] for s in zone["ships"]}
    carrier = next((z["id"] for z in deployment["zones"]
                    if z["id"] != key and "carrier" in z["label"].lower()), None)
    count = ((6, 5, 4) if follow_up else (4, 2, 1))[(attempt - 1) % 3]
    candidates = [eligible[n] for n in names if n in eligible]
    candidates += sorted(assigned - set(candidates))
    if not candidates or not carrier:
        if not deployment["selectedMission"]["canPlay"]:
            raise RuntimeError("No eligible deployment for the campaign screen.")
        return
    requested = set(candidates[:count])
    desired = {name: carrier for name in assigned - requested}
    desired.update({name: key for name in requested - assigned})
    if not desired:
        if not deployment["selectedMission"]["canPlay"]:
            raise RuntimeError("Screen is assigned but deployment is blocked.")
        return
    receipt = bridge.api("campaign/deploy", {"assignments": desired, "validate_only": True})
    if not receipt.get("validated"):
        raise RuntimeError("Could not validate deployment.")
    bridge.api("campaign/deploy", {"assignments": desired})
    selected = bridge.api("campaign/deployment")
    screen_zone = next(z for z in selected["zones"] if z["id"] == key)
    actual = {ship["name"] for ship in screen_zone["ships"]}
    if requested != actual or not selected["selectedMission"]["canPlay"]:
        raise RuntimeError("Deployment did not match the requested stations.")
    print("screen", sorted(actual), flush=True)


def final_deployment(bridge, deployment):
    """Fill open UK08 group slots without displacing either fixed position."""
    zone = next((z for z in deployment["zones"] if z["id"] == "Zone1"), None)
    if zone is None:
        raise RuntimeError("UK08 group deployment zone is missing.")
    ships = [u for tf in deployment["taskForces"] for u in tf["units"] if not u["isAirUnit"]
             and not u["isUnderRepair"] and u["damage"] == "No Damage"
             and u["typeName"] in ("Destroyer", "Frigate", "Light Cruiser")
             and u.get("assignedZone") in (None, "", "Taskforce1Vessel2")]
    assigned = {s["name"] for s in zone["ships"]}
    if len(assigned) >= 4:
        return
    priority = ("Exeter", "Coventry", "Alacrity", "Yarmouth", "Ardent", "Ambuscade")

    def preference(ship):
        prefix = ship["name"].split()[0]
        return priority.index(prefix) if prefix in priority else len(priority)

    choices = sorted(ships, key=preference)[:4 - len(assigned)]
    if not choices:
        return
    desired = {u["name"]: "Zone1" for u in choices}
    validation = bridge.api("campaign/deploy", {"assignments": desired, "validate_only": True})
    if not validation.get("validated"):
        raise RuntimeError("Could not validate UK08 deployment.")
    bridge.api("campaign/deploy", {"assignments": desired})
    selected = bridge.api("campaign/deployment")
    actual = {s["name"] for z in selected["zones"] if z["id"] == "Zone1" for s in z["ships"]}
    if actual != assigned.union(desired) or not selected["selectedMission"]["canPlay"]:
        raise RuntimeError("UK08 deployment did not match the requested group.")
    print("UK08 group", sorted(actual), flush=True)


def uk05_deployment(bridge, deployment, attempt):
    """Use the fixed campaign slot, including checkpoints saved with a different ship."""
    slot = "Taskforce1Vessel1"
    roster = {u["name"].split()[0]: u["name"]
              for tf in deployment["taskForces"] for u in tf["units"]
              if not u["isAirUnit"] and u["name"] and not u["isUnderRepair"]
              and u["typeName"] in ("Destroyer", "Frigate") and u["damage"] == "No Damage"}
    available = [roster[name] for name in ("Glamorgan", "Antrim") if name in roster]
    if not available:
        raise RuntimeError("UK05 needs an available Glamorgan or Antrim for the helicopter objective.")
    selected = available[(attempt - 1) % len(available)]

    def members(state):
        return {s["name"] for z in state["zones"] if z["id"] == slot for s in z["ships"]}

    if members(deployment) != {selected}:
        assignments = {selected: slot}
        receipt = bridge.api("campaign/deploy", {"assignments": assignments, "validate_only": True})
        if not receipt.get("validated"):
            raise RuntimeError("UK05 deployment failed validation.")
        bridge.api("campaign/deploy", {"assignments": assignments})
        deployment = bridge.api("campaign/deployment")
    if members(deployment) != {selected} or not deployment["selectedMission"]["canPlay"]:
        raise RuntimeError("UK05 fixed deployment slot does not match the selection.")
    print("fixed position", selected, flush=True)
    return deployment


def play(bridge, source, index, attempt):
    print("start", index, attempt, flush=True)
    deployment = bridge.load(source, index)
    if index in EPILOGUE:
        return bridge.save(index)
    if index == 6 and attempt >= 2:
        assignments = {u["name"]: zone for tf in deployment["taskForces"] for u in tf["units"]
                       for name, zone in (("Brilliant", "Zone1"), ("Glamorgan", "Zone2"))
                       if u["name"].startswith(name) and not u["isAirUnit"]}
        if len(assignments) == 2:
            bridge.api("campaign/deploy", {"assignments": assignments})
    if index == 14 and attempt == 1:
        assignments = {}
        for tf in deployment["taskForces"]:
            for unit in tf["units"]:
                if unit["isAirUnit"]:
                    continue
                name = unit["name"].split()[0]
                if name in ("Antrim", "Plymouth", "Glamorgan"):
                    assignments[unit["name"]] = "Zone2"
                elif name in ("Arrow", "Alacrity"):
                    assignments[unit["name"]] = "LogisticsGuard"
        if len(assignments) == 5:
            bridge.api("campaign/deploy", {"assignments": assignments})
    if index == 18:
        deployment = uk05_deployment(bridge, deployment, attempt)
    if index in (19, 21):
        screen(bridge, deployment, attempt)
    if index == 25:
        final_deployment(bridge, deployment)
    bridge.launch(index, deployment)
    player = Player(bridge, index, attempt)
    ended = bridge.simulate(player, limit={3: 7300, 18: 39000}.get(index, 12000))
    bridge.exit()
    if not ended:
        raise RetryableError(player.stop_reason or "Clock limit reached and the mission was closed.")
    return bridge.save(index)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("session", type=Path)
    parser.add_argument("start", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--attempts", type=int, default=2)
    parser.add_argument("--through", choices=MAIN, type=int, default=25)
    parser.add_argument("--stop-on-perfect", action="store_true")
    parser.add_argument("--reveal-all", action="store_true", required=True,
                        help="Use full in-game unit state in the isolated campaign copy.")
    args = parser.parse_args()
    bridge = Bridge(args.session)
    bridge.wait(lambda: bridge.client.request("status").get("campaign_ready"), timeout=150)

    def callback(path, index, attempt):
        return play(bridge, path, index, attempt)

    manifest = run_batch(args.start, args.output, callback, finish=callback,
                         attempts=args.attempts, through=args.through,
                         stop_on_perfect=args.stop_on_perfect)
    print(json.dumps({key: manifest[key] for key in ("status", "checkpoint", "result")}, indent=2))
    if manifest["status"] != "complete":
        error = manifest["attempts"][-1].get("error") if manifest["attempts"] else None
        parser.exit(2, f"{error or 'No eligible result.'} Check {args.output / 'manifest.json'}\n")


if __name__ == "__main__":
    main()
