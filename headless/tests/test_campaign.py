"""Native campaign transitions with a scripted mailbox. No game, saves or network."""

from collections import deque
import io
import itertools
from pathlib import Path
import tempfile
import unittest
from contextlib import ExitStack, redirect_stdout
from unittest.mock import Mock, patch

from campaign import Bridge, Player, popup_action


def mission(**changes):
    state = dict(scene="mission", sceneTransitionInProgress=False, inMission=True,
                 missionName="task_force_mode_mission_3", missionSeconds=100,
                 missionStatus="Victory", missionEnded=False, debriefOpen=False,
                 objectives=[{"id": "DestroySantaFe", "status": "InProgress"}],
                 messagePaused=False, menuOpen=False, timeCompression=100)
    return dict(state, **changes)


def choice(**changes):
    modal = dict(actionMessage="Continue", canExecutePrimary=True, hasSecondaryAction=True,
                 secondaryActionMessage="Exit mission", canExecuteSecondary=True)
    return dict(modal, **changes)


def event(index, *, combat=False, unlocked=False, complete=False):
    return dict(eventName=f"Mission{index}", isMission=combat,
                isUnlocked=unlocked, isComplete=complete)


class ScriptedMailbox:
    """Repeat the last response per route so a stale scene can time out."""

    def __init__(self):
        self.responses = {}
        self.writes = []

    def queue(self, path, *states):
        self.responses[path] = deque(states)

    def request(self, op, *, calls, timeout):
        if op != "bridge":
            raise AssertionError(f"Unexpected mailbox operation {op}")
        results = []
        for call in calls:
            path = call["path"]
            if call["method"] == "POST":
                self.writes.append((path, call["body"]))
            if call["method"] == "POST" and path not in self.responses:
                data = dict(acknowledged=True, executed=True, submitted=True)
            else:
                states = self.responses[path]
                data = states.popleft() if len(states) > 1 else states[0]
            results.append({"ok": True, "data": data})
        return results


class PopupTests(unittest.TestCase):
    def test_only_an_executable_exit_on_a_result_can_take_the_choice(self):
        popup = {"modals": [choice(secondaryActionMessage="  EXIT Mission ")]}
        for status in ("Victory", "Defeat"):
            self.assertEqual(popup_action(mission(missionStatus=status), popup), "secondary")
        with self.assertRaises(RuntimeError):
            popup_action(mission(missionStatus="InProgress"), popup)
        for modal in (choice(secondaryActionMessage="Restart"), choice(secondaryActionMessage=None),
                      choice(canExecuteSecondary=False)):
            with self.assertRaises(RuntimeError):
                popup_action(mission(), {"modals": [modal]})

    def test_only_executable_notices_are_auto_acknowledged(self):
        notice = choice(hasSecondaryAction=False, actionMessage="OK")
        self.assertEqual(popup_action(mission(), {"modals": [notice]}), "auto")
        with self.assertRaises(RuntimeError):
            popup_action(mission(), {"modals": [dict(notice, canExecutePrimary=False)]})


class CampaignBridgeTests(unittest.TestCase):
    def setUp(self):
        self.game = ScriptedMailbox()
        # Bypass the real receipt and save directory, retaining all bridge routing.
        self.bridge = Bridge.__new__(Bridge)
        self.bridge.client = self.game
        stack = ExitStack()
        self.addCleanup(stack.close)
        clock = stack.enter_context(patch("campaign.time"))
        clock.monotonic.side_effect = itertools.count()
        stack.enter_context(redirect_stdout(io.StringIO()))

    def test_provisional_victory_continues_then_native_result_is_clicked_once(self):
        running = mission()
        result = mission(missionSeconds=3700, messagePaused=True)
        self.game.queue("/mission", running, result, result, dict(result, debriefOpen=True))
        self.game.queue("/mission/popups", {"modals": []}, {"modals": [choice()]})
        policy = Mock()
        self.assertTrue(self.bridge.simulate(policy))
        policy.assert_called_once_with(running)
        self.assertEqual(self.game.writes, [("/mission/popups/ack", {"action": "secondary"})])

    def test_stacked_choice_never_clicks_the_exit_underneath_it(self):
        self.game.queue("/mission", mission(messagePaused=True))
        self.game.queue("/mission/popups", {"modals": [choice(), choice(secondaryActionMessage="Retry")]})
        with self.assertRaises(RuntimeError):
            self.bridge.simulate(self.fail)
        self.assertEqual(self.game.writes, [])

    def test_stale_result_after_exit_times_out_without_repeating_the_click(self):
        self.game.queue("/mission", mission(messagePaused=True))
        self.game.queue("/mission/popups", {"modals": [choice()]})
        with self.assertRaises(TimeoutError):
            self.bridge.simulate(self.fail)
        self.assertEqual(self.game.writes, [("/mission/popups/ack", {"action": "secondary"})])

    def test_debrief_or_ended_state_never_resumes_the_clock(self):
        for ended in (False, True):
            with self.subTest(ended=ended):
                self.game.queue("/mission", mission(missionEnded=ended, debriefOpen=not ended),
                                mission(debriefOpen=True))
                self.game.queue("/mission/popups", {"modals": []})
                self.assertTrue(self.bridge.simulate(self.fail))
                self.assertEqual(self.game.writes, [])

    def test_optional_search_timeout_is_not_a_completed_trial(self):
        self.game.queue("/mission", mission(missionSeconds=501))
        self.game.queue("/mission/popups", {"modals": []})
        self.assertFalse(self.bridge.simulate(self.fail, limit=500))
        self.assertEqual(self.game.writes, [])

    def test_restored_uk05_exit_requires_all_three_objectives_and_a_stalled_overlay(self):
        result = mission(missionName="UK05_restored", messagePaused=True, paused=True,
                         objectives=[{"id": name, "status": 1} for name in
                                     ("DestroySanLuis", "SweepFalklandSound", "PreserveShip")])
        self.game.queue("/mission/popups", {"modals": [], "briefingOpen": False})
        self.game.queue("/mission", result)
        self.assertTrue(self.bridge.simulate(Player(self.bridge, 18, 1), wall_limit=10))
        for change in (dict(objectives=result["objectives"][1:]), dict(menuOpen=True),
                       dict(missionStatus="InProgress"), dict(paused=False)):
            self.game.queue("/mission", dict(result, **change))
            self.assertFalse(self.bridge.simulate(Player(self.bridge, 18, 1), wall_limit=10))
        self.assertEqual(self.game.writes, [])

    def test_radio_owns_the_clock_until_the_announcement_finishes(self):
        self.game.queue("/mission", mission(timeCompression=1, radioForcesNormalTime=True),
                        mission(missionSeconds=130, timeCompression=1, radioForcesNormalTime=True),
                        mission(missionSeconds=200, timeCompression=1, radioForcesNormalTime=False),
                        mission(missionSeconds=210, debriefOpen=True))
        self.game.queue("/mission/popups", {"modals": []})
        self.assertTrue(self.bridge.simulate(Mock()))
        self.assertEqual(self.game.writes, [("/time", {"paused": False, "compression": 100})])

    def test_external_close_aborts_even_when_the_previous_result_is_still_visible(self):
        running = mission(missionStatus="InProgress")
        self.game.queue("/mission", running, mission(scene="background", inMission=False, debriefOpen=True))
        self.game.queue("/mission/popups", {"modals": []}, {"modals": [choice()]})
        policy = Mock()
        with self.assertRaisesRegex(RuntimeError, "closed outside"):
            self.bridge.simulate(policy)
        policy.assert_called_once_with(running)
        self.assertEqual(self.game.writes, [])

    def test_map_sites_matches_positions_without_shifting_slots_after_a_missing_site(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            self.game.path = root / "runs/trial/mailbox"
            scripts = root / ("game/Sea Power_Data/StreamingAssets/original/"
                              "campaigns/south-atlantic-1982-uk/missions/uk")
            scripts.mkdir(parents=True)
            (scripts / "UK02 Synthetic.ini").write_text("""[Taskforce2LandUnit1]
GeoPosition=-2.20001,3.30001,0
[Taskforce2LandUnit2]
GeoPosition=-2.5,3.5,0
[Taskforce2LandUnit3]
GeoPosition=-2.6,3.6,0
[Taskforce2LandUnit4]
GeoPosition=-2.7,3.7,0
[Taskforce1LandUnit5]
GeoPosition=-2.8,3.8,0
""", encoding="utf-8-sig")
            units = [dict(id=19, isLand=True, lat=-2.6, lon=3.6),
                     dict(id=71, isLand=True, lat=-2.2, lon=3.3),
                     dict(id=2, isLand=False, lat=-2.5, lon=3.5),
                     dict(id=3, isLand=True, lat=-2.5, lon=3.501),
                     dict(id=44, isLand=True, lat=-2.7, lon=3.7),
                     dict(id=45, isLand=True, lat=-2.7, lon=3.7),
                     dict(id=53, isLand=True, lat=-2.8, lon=3.8)]
            # Slot 2 has no match, slot 4 is ambiguous and slot 5 belongs to another side.
            self.assertEqual(self.bridge.map_sites(6, units), {1: 71, 3: 19})
            self.assertEqual(self.bridge.map_sites(6, []), {})

    def test_story_events_complete_in_order_until_requested_mission_unlocks(self):
        def deployment(progress):
            return {"missions": [event(3, combat=True, complete=True),
                                 event(4, unlocked=True, complete=progress >= 4),
                                 event(5, unlocked=progress >= 4, complete=progress >= 5),
                                 event(6, combat=True, unlocked=progress >= 5)]}

        # Include stale snapshots before each native event completion.
        self.game.queue("/campaign/deployment", *(deployment(n) for n in (3, 3, 4, 4, 4, 5, 5, 5)))
        self.assertEqual(self.bridge.select(6), deployment(5))
        self.assertEqual(self.game.writes, [
            ("/campaign/select", {"mission": "Mission4"}),
            ("/campaign/select", {"mission": "Mission5"}),
            ("/campaign/select", {"index": 6}),
        ])

    def test_locked_target_cannot_skip_a_combat_mission_or_use_a_later_event(self):
        self.game.queue("/campaign/deployment", {"missions": [
            event(3, combat=True, unlocked=True), event(4, unlocked=True, complete=True),
            event(5), event(6, combat=True), event(7, unlocked=True)]})
        with self.assertRaisesRegex(RuntimeError, "locked"):
            self.bridge.select(6)
        self.assertEqual(self.game.writes, [])

    def test_already_unlocked_mission_still_processes_earlier_free_events(self):
        def deployment(complete):
            return {"missions": [event(4, unlocked=True, complete=True),
                                 event(5, unlocked=True, complete=complete),
                                 event(6, combat=True, unlocked=True), event(7, unlocked=True)]}

        self.game.queue("/campaign/deployment", deployment(False), deployment(True))
        self.assertEqual(self.bridge.select(6), deployment(True))
        self.assertEqual(self.game.writes, [
            ("/campaign/select", {"mission": "Mission5"}), ("/campaign/select", {"index": 6})])

    def test_reinforcements_are_acknowledged_once_and_deployment_is_refreshed(self):
        unlocked = {"missions": [event(6, combat=True, unlocked=True)]}
        pending = dict(unlocked, reinforcementsPending=True)
        ready = dict(unlocked, reinforcementsPending=False)
        refreshed = dict(ready, selectedMission={"missionIndex": 6, "canPlay": True})
        self.game.queue("/campaign/deployment", unlocked, pending, pending, ready, refreshed)
        self.assertEqual(self.bridge.select(6), refreshed)
        self.assertEqual(self.game.writes, [
            ("/campaign/select", {"index": 6}), ("/campaign/ack", {"action": "reinforcements"})])

    def test_pending_reinforcements_cannot_be_clicked_twice_or_ignored(self):
        self.game.queue("/campaign/deployment", {"missions": [event(6, combat=True, unlocked=True)],
                                                 "reinforcementsPending": True})
        self.game.queue("/mission", mission(scene="linear-campaign", inMission=False))
        with self.assertRaises(TimeoutError):
            self.bridge.select(6)
        self.assertEqual(self.game.writes, [
            ("/campaign/select", {"index": 6}), ("/campaign/ack", {"action": "reinforcements"})])

    def test_stalled_story_does_not_reselect_or_skip_ahead(self):
        self.game.queue("/campaign/deployment", {"missions": [event(4, unlocked=True),
                                                              event(6, combat=True)]})
        self.game.queue("/mission", mission(scene="linear-campaign", inMission=False))
        with self.assertRaises(TimeoutError):
            self.bridge.select(6)
        self.assertEqual(self.game.writes, [("/campaign/select", {"mission": "Mission4"})])

    def test_completed_mission_is_not_replayed_and_completed_story_is_idempotent(self):
        self.game.queue("/campaign/deployment", {"missions": [
            event(25, combat=True, unlocked=True, complete=True), event(26, complete=True)]})
        with self.assertRaisesRegex(RuntimeError, "completed"):
            self.bridge.select(25)
        self.bridge.select(26)
        self.assertEqual(self.game.writes, [])

    def test_final_results_event_is_read_as_story_not_launched_as_combat(self):
        self.game.queue("/campaign/deployment", {"missions": [event(28, unlocked=True)]},
                        {"missions": [event(28, unlocked=True, complete=True)]})
        self.bridge.select(28)
        self.assertEqual(self.game.writes, [("/campaign/select", {"mission": "Mission28"})])

    def test_launch_waits_for_briefing_and_objectives_then_pauses_new_mission(self):
        deployment = dict(selectedMission={"missionIndex": 3}, startingAirborne={"hasFlights": True})
        ready = mission(missionStatus="InProgress")
        loading = dict(ready, objectives=[])
        self.game.queue("/mission", dict(loading, inMission=False), loading, loading, loading, loading, ready)
        self.game.queue("/mission/popups", {"briefingCanPlay": False}, {"briefingCanPlay": True})
        self.assertEqual(self.bridge.launch(3, deployment), ready)
        self.assertEqual(self.game.writes, [
            ("/campaign/airborne", {"mode": "auto"}), ("/campaign/play", {}),
            ("/mission/popups/ack", {"action": "auto"}), ("/time", {"paused": True}),
        ])

    def test_launch_does_not_pause_a_mission_that_has_no_objectives_yet(self):
        deployment = dict(selectedMission={"missionIndex": 3}, startingAirborne={"hasFlights": False})
        self.game.queue("/mission", mission(missionStatus="InProgress", objectives=[]))
        self.game.queue("/mission/popups", {"briefingCanPlay": True})
        with self.assertRaises(TimeoutError):
            self.bridge.launch(3, deployment)
        self.assertEqual(self.game.writes, [("/campaign/play", {}),
                                           ("/mission/popups/ack", {"action": "auto"})])

    def test_launch_confirms_only_the_two_matching_timeline_dialogs_in_order(self):
        deployment = dict(selectedMission={"missionIndex": 3}, startingAirborne={"hasFlights": False})
        first = dict(eventName="Mission3", action="advance_timeline")
        second = dict(eventName="Mission3", action="launch_anyway")
        self.game.queue("/campaign/play", dict(launchWarning=dict(first, enabled=True), submitted=False))
        self.game.queue("/campaign/ack", dict(launchWarning=dict(second, enabled=True), submitted=False),
                        dict(submitted=True))
        ready = mission(missionStatus="InProgress")
        self.game.queue("/mission", ready)
        self.game.queue("/mission/popups", {"briefingCanPlay": True})
        self.assertEqual(self.bridge.launch(3, deployment), ready)
        self.assertEqual(self.game.writes, [
            ("/campaign/play", {}), ("/campaign/ack", first), ("/campaign/ack", second),
            ("/mission/popups/ack", {"action": "auto"}), ("/time", {"paused": True})])

    def test_wrong_event_disabled_or_unknown_launch_warning_is_not_confirmed(self):
        deployment = dict(selectedMission={"missionIndex": 3}, startingAirborne={"hasFlights": False})
        warning = dict(eventName="Mission3", action="advance_timeline", enabled=True)
        for change in (dict(eventName="Mission6"), dict(enabled=False), dict(action="other")):
            with self.subTest(change=change):
                self.game.writes.clear()
                self.game.queue("/campaign/play", dict(launchWarning=dict(warning, **change)))
                with self.assertRaisesRegex(RuntimeError, "Unexpected launch warning"):
                    self.bridge.launch(3, deployment)
                self.assertEqual(self.game.writes, [("/campaign/play", {})])

    def test_second_timeline_dialog_cannot_switch_the_requested_event(self):
        deployment = dict(selectedMission={"missionIndex": 3}, startingAirborne={"hasFlights": False})
        first = dict(eventName="Mission3", action="advance_timeline")
        self.game.queue("/campaign/play", dict(launchWarning=dict(first, enabled=True)))
        self.game.queue("/campaign/ack", dict(launchWarning=dict(
            eventName="Mission6", action="launch_anyway", enabled=True)))
        with self.assertRaisesRegex(RuntimeError, "Unexpected launch warning"):
            self.bridge.launch(3, deployment)
        self.assertEqual(self.game.writes, [("/campaign/play", {}), ("/campaign/ack", first)])

    def test_launch_requires_native_submission_after_confirmation(self):
        deployment = dict(selectedMission={"missionIndex": 3}, startingAirborne={"hasFlights": False})
        warning = dict(eventName="Mission3", action="advance_timeline", enabled=True)
        self.game.queue("/campaign/play", dict(launchWarning=warning))
        self.game.queue("/campaign/ack", dict(acknowledged=True, submitted=False))
        with self.assertRaisesRegex(RuntimeError, "did not begin loading"):
            self.bridge.launch(3, deployment)
        self.assertEqual(self.game.writes, [
            ("/campaign/play", {}), ("/campaign/ack", {"eventName": "Mission3", "action": "advance_timeline"})])

    def test_launch_rejects_wrong_selection_and_never_clicks_another_missions_briefing(self):
        deployment = dict(selectedMission={"missionIndex": 6}, startingAirborne={"hasFlights": False})
        with self.assertRaises(RuntimeError):
            self.bridge.launch(3, deployment)
        self.assertEqual(self.game.writes, [])
        deployment["selectedMission"]["missionIndex"] = 3
        self.game.queue("/mission", mission(missionName="task_force_mode_mission_6"))
        self.game.queue("/mission/popups", {"briefingCanPlay": True})
        with self.assertRaises((TimeoutError, RuntimeError)):
            self.bridge.launch(3, deployment)
        self.assertEqual(self.game.writes, [("/campaign/play", {})])


if __name__ == "__main__":
    unittest.main()
