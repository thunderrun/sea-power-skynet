"""Offline UK05 state transitions. Every bridge reply and game action is stubbed."""

from contextlib import ExitStack, redirect_stdout
from io import StringIO
from unittest import TestCase
from unittest.mock import Mock, call

from campaign import Player, uk05_deployment


def reservation(**updates):
    return dict({"uid": "reservation-1", "label": "Ready to Launch", "cancelled": False,
                 "clrType": "PendingLaunchTask", "aircraftType": "Wessex HAS.3",
                 "duration": -1}, **updates)


def child(**updates):
    return dict({"objectId": 87, "isHelicopter": True, "destroyed": False,
                 "className": "Wessex HAS.3"}, **updates)


class UK05StateTests(TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        stack.enter_context(redirect_stdout(StringIO()))
        self.ship = {"id": 42, "speedKts": 0}
        self.children = []
        self.tasks = []
        self.deck = {"launchInProgress": False,
                     "airgroupOnBoard": [{"fileName": "rn_wessex_has3", "number": 1}]}
        self.replies = {"units/42/airborne": {"aircraft": self.children},
                        "units/42/decktasks": {"tasks": self.tasks},
                        "units/42/deck": {"deck": self.deck}}
        self.bridge = Mock()
        self.bridge.api.side_effect = self.replies.__getitem__
        self.player = Player(self.bridge, 18, 1)
        self.player.order = Mock()
        self.player.go = Mock()
        self.player.assign = Mock()
        self.player.ships = [self.ship]
        self.player.planes = []
        self.player.opponents = []
        self.player.objectives = {"DestroySanLuis": 0}
        self.player.clock = 0
        self.player.uk05()
        self.player.started = True
        self.player.order.reset_mock()

    def poll(self, clock):
        self.player.clock = clock
        self.player.uk05_launch(self.ship)

    def test_release_only_the_matching_uid_once_and_wait_for_the_roster(self):
        self.tasks.extend([reservation(uid="another-task", clrType="OtherTask"),
                           reservation(uid="exact-uid")])
        self.poll(25)
        self.poll(50)
        self.assertEqual(self.player.pending_uid, "exact-uid")
        self.player.order.assert_called_once_with(self.ship, "abort", task="exact-uid", delayed=True)
        self.assertNotIn(call("units/42/deck"), self.bridge.api.call_args_list)
        self.tasks.clear()
        self.deck["airgroupOnBoard"][0]["number"] = 0
        self.poll(75)
        self.assertEqual(self.player.order.call_count, 1)
        self.assertIsNone(self.player.flight_id)
        self.deck["airgroupOnBoard"][0]["number"] = 1
        self.poll(100)
        self.poll(125)
        self.assertEqual(self.player.order.call_count, 2)
        self.assertEqual(self.player.order.call_args.args, (self.ship, "launch"))

    def test_unrelated_finite_cancelled_and_anonymous_tasks_are_left_alone(self):
        for change in ({"clrType": "OtherTask"}, {"aircraftType": "Other"},
                       {"cancelled": True}, {"duration": 0}, {"duration": 25},
                       {"uid": ""}, {"uid": None}, {"label": "Preparing"}):
            with self.subTest(change=change):
                self.tasks[:] = [reservation(**change)]
                self.poll(25)
                self.player.order.assert_not_called()
                self.assertIsNone(self.player.pending_uid)

    def test_launch_request_waits_for_idle_deck_and_is_never_repeated(self):
        self.deck["launchInProgress"] = True
        self.poll(25)
        self.player.order.assert_not_called()
        self.deck["launchInProgress"] = False
        self.poll(50)
        self.assertEqual(self.player.uk05_state, "submitted")
        self.poll(75)
        self.tasks.append(reservation(uid="new-task"))
        self.poll(100)
        self.assertEqual(self.player.order.call_count, 1)
        self.assertEqual(self.player.order.call_args.args, (self.ship, "launch"))
        self.assertIsNone(self.player.flight_id)
        self.assertIsNone(self.player.pending_uid)
        self.children.append(child(objectId="101"))
        self.poll(125)
        self.assertEqual(self.player.flight_id, 101)
        self.assertEqual(self.player.flight_seen, 125)
        self.assertEqual(self.player.uk05_state, "airborne")
        self.assertEqual(self.player.order.call_count, 1)

    def test_use_only_live_children_from_the_selected_ships_roster(self):
        self.player.planes = [{"id": 30, "className": "Wessex HAS.3"}]
        self.children.extend([child(objectId=31, destroyed=True), child(objectId=0),
                              child(objectId=32, isHelicopter=False),
                              child(objectId=33, className="Other"), child(objectId=34)])
        self.poll(25)
        self.assertEqual(self.player.flight_id, 34)
        self.bridge.api.assert_called_once_with("units/42/airborne")
        self.player.order.assert_not_called()

    def test_registered_child_is_not_necessarily_flying(self):
        self.children.append(child(isInFlight=False))
        self.poll(25)
        self.assertIsNone(self.player.flight_id)
        self.player.order.assert_not_called()
        self.children[0]["isInFlight"] = None
        self.poll(75)
        self.assertIsNone(self.player.flight_id)
        self.children[0]["isInFlight"] = True
        self.poll(100)
        self.assertEqual(self.player.flight_id, 87)

    def test_older_bridge_refusal_does_not_mark_search_as_started(self):
        self.children.append(child())
        self.player.planes = [{"id": 87}]
        self.player.opponents = [{"name": "San Luis", "sub": True, "id": 5, "lat": 0, "lon": 0}]
        self.bridge.many.side_effect = [[{"refused": True}], [{"ok": True}]]
        self.player.clock = 600
        self.player.uk05()
        self.assertEqual(self.player.uk05_state, "airborne")
        self.player.clock = 630
        self.player.uk05()
        self.assertEqual(self.player.uk05_state, "search")
        self.player.go.assert_not_called()

    def test_lost_flight_ends_the_attempt_before_transit(self):
        self.children.append(child(isInFlight=True))
        self.poll(100)
        self.player.opponents = [{"name": "San Luis", "sub": True}]
        self.player.clock = 205
        self.player.uk05()
        self.assertIn("flight unavailable", self.player.stop_reason)
        self.player.go.assert_not_called()

    def test_missing_unit_is_not_credit_and_only_confirmed_credit_starts_transit_once(self):
        self.children.append(child())
        self.poll(25)
        self.player.planes = [{"id": 87}, {"id": 90}]
        for credit in (None, 0, -1):
            self.player.objectives = {"PreserveShip": 1, "SweepFalklandSound": 1}
            if credit is not None:
                self.player.objectives["DestroySanLuis"] = credit
            self.player.clock += 25
            self.player.uk05()
            self.assertNotEqual(self.player.uk05_state, "transit")
            self.player.go.assert_not_called()
        self.player.objectives["DestroySanLuis"] = 1
        self.player.clock += 25
        self.player.uk05()
        self.assertEqual(self.player.uk05_state, "transit")
        self.player.clock += 25
        self.player.uk05()
        self.player.go.assert_called_once()
        self.assertEqual(self.player.go.call_args.args[0], self.ship)
        self.player.assign.assert_not_called()

    def test_expired_request_without_an_airborne_child_stops_without_transit(self):
        self.poll(25)
        self.poll(1400)
        self.assertIsNotNone(self.player.stop_reason)
        self.assertEqual(self.player.order.call_count, 1)
        self.assertIsNone(self.player.flight_id)
        self.player.go.assert_not_called()

    def test_recall_once_and_wait_for_return_on_second_trial(self):
        self.player.attempt = 2
        self.children.append(child(isInFlight=True))
        self.poll(100)
        self.player.planes = [{"id": 87}]
        self.player.objectives = {"DestroySanLuis": 1}
        self.player.clock = 2000
        self.player.uk05()
        self.player.clock = 2350
        self.player.uk05()
        self.player.order.assert_called_once_with({"id": 87}, "rtb")
        self.player.go.assert_not_called()
        self.player.planes.clear()
        self.player.uk05()
        self.player.go.assert_called_once()


class UK05DeploymentTests(TestCase):
    def deployment(self, name):
        ships = [dict(name=value, isAirUnit=False, isUnderRepair=False, damage="No Damage",
                      typeName="Destroyer") for value in ("Glamorgan D19", "Antrim D18")]
        return dict(taskForces=[dict(units=ships)], selectedMission={"canPlay": True},
                    zones=[dict(id="Taskforce1Vessel1", ships=[dict(name=name)])])

    def test_ready_checkpoint_with_a_different_ship_is_rechecked(self):
        bridge = Mock()
        current = self.deployment("Other")
        expected = self.deployment("Glamorgan D19")
        bridge.api.side_effect = [{"validated": True}, {}, expected]
        with redirect_stdout(StringIO()):
            self.assertIs(uk05_deployment(bridge, current, 1), expected)
        self.assertEqual(bridge.api.call_count, 3)
        self.assertTrue(bridge.api.call_args_list[0].args[1]["validate_only"])

    def test_skip_unavailable_ship_and_preserve_matching_slot(self):
        bridge = Mock()
        current = self.deployment("Antrim D18")
        current["taskForces"][0]["units"][0]["isUnderRepair"] = True
        with redirect_stdout(StringIO()):
            self.assertIs(uk05_deployment(bridge, current, 1), current)
        bridge.api.assert_not_called()

    def test_wrong_ship_after_confirmation_stops_the_launch(self):
        bridge = Mock()
        current = self.deployment("Glamorgan D19")
        bridge.api.side_effect = [{"validated": True}, {}, current]
        with self.assertRaisesRegex(RuntimeError, "does not match"):
            uk05_deployment(bridge, current, 2)
