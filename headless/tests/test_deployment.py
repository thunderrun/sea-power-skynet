"""Offline campaign deployment checks using only the bridge JSON contract."""

from contextlib import redirect_stdout
from io import StringIO
from unittest import TestCase
from unittest.mock import Mock, call

import campaign


SCREEN = "__replacement_screen"


def roster(index=21, assigned=("Antelope",), ready=True):
    def unit(name):
        return dict(name=name, isAirUnit=False, isUnderRepair=name == "Glasgow",
                    damage="Moderate" if name == "Broadsword" else "No Damage")

    return dict(selectedMission=dict(missionIndex=index, canPlay=ready),
                zones=[dict(id=SCREEN, label="Screen", ships=[unit(n) for n in assigned]),
                       dict(id="Group", label="Carrier group", ships=[])],
                taskForces=[dict(isReserve=False, units=[unit(s) for s in
                                 ("Glasgow", "Broadsword", "Coventry", "Yarmouth", "Alacrity")]),
                            dict(isReserve=True, units=[unit(s) for s in
                                 ("Exeter", "Antelope", "Ardent", "Ambuscade")])])


class ScreenTests(TestCase):
    def test_follow_up_accepts_reserves_checks_membership_and_skips_damaged_ships(self):
        bridge = Mock()
        names = {"Exeter", "Coventry", "Yarmouth", "Alacrity", "Antelope", "Ardent"}
        bridge.api.side_effect = [{"validated": True}, {}, roster(assigned=names)]
        with redirect_stdout(StringIO()):
            campaign.screen(bridge, roster(), 1)
        requested = {name: SCREEN for name in names - {"Antelope"}}
        self.assertEqual(bridge.api.call_args_list, [
            call("campaign/deploy", {"assignments": requested, "validate_only": True}),
            call("campaign/deploy", {"assignments": requested}),
            call("campaign/deployment")])

    def test_already_assigned_is_idempotent_and_blocked_is_not_launched(self):
        bridge = Mock()
        campaign.screen(bridge, roster(19, ("Coventry",)), 3)
        with self.assertRaisesRegex(RuntimeError, "blocked"):
            campaign.screen(bridge, roster(19, ("Coventry",), False), 3)
        bridge.api.assert_not_called()

    def test_rejected_validation_never_commits(self):
        bridge = Mock()
        bridge.api.return_value = {"validated": False}
        with self.assertRaisesRegex(RuntimeError, "validate"):
            campaign.screen(bridge, roster(), 1)
        self.assertEqual(bridge.api.call_count, 1)
        self.assertTrue(bridge.api.call_args.args[1]["validate_only"])

    def test_missing_member_and_blocked_checklist_stop_launch(self):
        for response in (roster(), roster(19, ("Coventry",), False)):
            with self.subTest(deployment=response):
                bridge = Mock()
                bridge.api.side_effect = [{"validated": True}, {}, response]
                with self.assertRaisesRegex(RuntimeError, "did not match"):
                    campaign.screen(bridge, roster(19), 3)
                self.assertEqual(bridge.api.call_args_list[1],
                                 call("campaign/deploy", {"assignments": {"Antelope": "Group",
                                                                         "Coventry": SCREEN}}))

class FinalDeploymentTests(TestCase):
    def roster(self, extras=()):
        ships = [dict(name="Existing")]
        ships.extend(dict(name=name) for name in extras)

        def unit(name, group):
            return dict(name=name, isAirUnit=False, damage="No Damage", typeName="Frigate",
                        isUnderRepair=False, assignedZone=group)
        return dict(selectedMission=dict(missionIndex=25, canPlay=True),
                    zones=[dict(id="Zone1", ships=ships)],
                    taskForces=[dict(units=[unit("Fixed", "Taskforce1Vessel3"),
                                            unit("Existing", "Zone1"), unit("Exeter", None),
                                            unit("Reserve", None), unit("Coventry", "Taskforce1Vessel2"),
                                            unit("Alacrity", "Taskforce1Vessel2")])])

    def test_fill_only_unoccupied_group_positions(self):
        bridge = Mock()
        group = ["Exeter", "Coventry", "Alacrity"]
        full = self.roster(group)
        bridge.api.side_effect = [{"validated": True}, {}, full]
        with redirect_stdout(StringIO()):
            campaign.final_deployment(bridge, self.roster())
            campaign.final_deployment(bridge, full)
        desired = dict.fromkeys(group, "Zone1")
        self.assertEqual(bridge.api.call_args_list, [
            call("campaign/deploy", {"assignments": desired, "validate_only": True}),
            call("campaign/deploy", {"assignments": desired}),
            call("campaign/deployment")])

    def test_final_deployment_requires_native_confirmation(self):
        bridge = Mock()
        bridge.api.side_effect = [{"validated": True}, {}, self.roster()]
        with self.assertRaisesRegex(RuntimeError, "did not match"):
            campaign.final_deployment(bridge, self.roster())


class FinalStageTests(TestCase):
    def test_delayed_groups_and_recovery_use_the_native_clock(self):
        bridge = Mock()
        bridge.map_sites.return_value = {26: 70, 12: 19}
        policy = campaign.Player(bridge, 25, 1)
        policy.coastal_group = Mock(return_value=[])
        policy.dispatch_flights = Mock()
        policy.sites = {}
        early = dict(id=70, isLand=True)
        late = dict(id=19, isLand=True)
        policy.opponents = [late, early]

        def tick(seconds, waiting, dispatch):
            policy.clock = seconds
            with redirect_stdout(StringIO()):
                policy.uk08()
            self.assertEqual(policy.pending, waiting)
            self.assertEqual(policy.dispatch_flights.call_args.args[0], dispatch)

        tick(600, (), [])
        bridge.map_sites.assert_not_called()
        tick(610, (70,), [])
        tick(905, (70,), [])
        tick(915, (70,), [early])
        policy.opponents = [late]
        tick(940, (19,), [])
        tick(1250, (19,), [late])
        policy.opponents = []
        tick(1600, (), [])

    def test_repeated_polls_do_not_duplicate_the_recovery_request(self):
        policy = campaign.Player(Mock(), 25, 1)
        policy.clock = 0
        policy.ships = [dict(id=1, name="Hermes"), dict(id=2, name="Invincible")]
        policy.planes = []
        policy.dispatch_flights([], first=620, decks=1)
        policy.started = True
        for policy.clock in [1000, 1025, 1049]:
            policy.dispatch_flights([dict(id=88)], first=620, decks=1)
        self.assertEqual([path for path, _ in policy.moves], ["units/1/launch"])
