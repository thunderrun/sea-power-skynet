using System;
using System.Collections.Generic;
using System.Reflection;
using SeaPowerAi.Adapter.Core;
using SeaPowerAi.Contracts;

namespace SeaPowerAi.Experiment.Tests;

internal static class NativeRouteChecks
{
    private static void Check(bool ok,string why) {if(!ok)throw new Exception("Native route invariant: "+why);}
    public static void Run()
    {
        var side=PlayerObservationChecks.World();side._taskforceUnits.Clear();var group=new SeaPower.UnitFormation();
        var ship=new SeaPower.Vessel {Formation=group};var wing=new SeaPower.Vessel {Formation=group};
        var lead=new SeaPower.Station {UnitObject=ship};group.LeaderStation=lead;group.Stations.Add(lead);group.Stations.Add(new SeaPower.Station {UnitObject=wing});
        side._taskforceUnits.Add(ship);side._taskforceUnits.Add(wing);
        ship.AmmunitionNameToAmmunitionDictionary.Add("fitted",new SeaPower.Ammunition());ship.AmmunitionAmountDictionary.Add("fitted",4);
        var vehicle=(SeaPower.Vehicle)side.PlottingTable.Vehicles[0]!;vehicle.AllowExecutionTargetRead=true;vehicle.ExecutionTarget=new SeaPower.Vessel {Owned=false};
        var old=new SeaPower.GoToWaypointTask {_baseObject=ship};old._waypointGeoPos.value=new SeaPower.GeoPosition(31,41);
        old._setCourse.value=old._setTurn.value=old._toCurrentPosition.value=false;ship._userRoot.AddTaskNow(old);
        var game=Assembly.GetExecutingAssembly();var source=new NativePlayerObservationSource(game,"native-route-test",allowSurfaceCommands:true,
            surfaceEngagementMode:NativeSurfaceEngagement.PlatformMode,companionIdentity:new CompanionMatchIdentity());
        var nav=new NativeSurfaceNavigation(game,source,true);var stores=new NativeSurfaceEngagement(game,source);var controls=new NativePlatformControls(game,source);
        Check(nav.TrySelectOwnedPlatform(source.Capture().Observation!,(_,_)=>true),"formation profile armed");
        nav.IsScenarioWaypoint=task=>ReferenceEquals(task,old);
        var broker=new SurfaceCommandBroker(nav,stores,controls:controls);long wall=1000;
        ObservationEnvelope Capture()
        {
            var s=source.Capture(wall).Observation!;controls.ProjectCapabilities(s);nav.ProjectCapabilities(s);stores.ProjectCapabilities(s);broker.Retain(s,wall);wall+=10;return s;
        }
        CommandFeedback Apply(CommandEnvelope a)
        {
            var queued=broker.Submit(ContractJson.Encode(a),wall-9);if(queued.Stage==FeedbackStage.Rejected)return queued;
            Check(broker.ApplyNext(wall-8),"apply queued command");broker.TryTakeFeedback(out var reply);return reply!;
        }
        var s=Capture();string leader=s.OwnUnits[0].ActorId,member=s.OwnUnits[1].ActorId;
        var point=new GeoPoint{LatitudeDegrees=32,LongitudeDegrees=41};var next=new GeoPoint{LatitudeDegrees=33,LongitudeDegrees=41};
        var attack=new NativeWaypointAttack {TrackId=s.Contacts[0].TrackId,WeaponId=s.OwnUnits[0].SurfaceWeapons!.Entries[0].WeaponId,Rounds=1};
        var plan=SurfaceCommandBrokerChecks.Command(s,"route-start");plan.Waypoints=null;plan.MovementScope=MovementScope.Formation;plan.FormationRoster=new[]{leader};
        plan.RouteLegs=new[]{new NativeRouteLeg {Point=point,Speed="full",SurfaceRadar=true,Posture="free"},
            new NativeRouteLeg {Point=next,Attack=attack},new NativeRouteLeg {Point=point,Attack=new NativeWaypointAttack {Point=next,Radius=5}},new NativeRouteLeg {Point=next}};
        Check(Apply(plan).ReasonCode=="formation_changed" && ship._userRoot.outConnections.Count==1,"partial formation cannot queue work");
        plan.CommandId="route-full";plan.FormationRoster=new[]{leader,member};var accepted=Apply(plan);
        object Task(int index)=>((NodeCanvas.BehaviourTrees.ActionNode)ship._userRoot.outConnections[index].targetNode).task;
        var approach=(SeaPower.GoToWaypointTask)Task(0);var attackTask=(SeaPower.AttackAtWaypoint)Task(1);var area=(SeaPower.AttackAtWaypoint)Task(2);
        Check(accepted.Stage==FeedbackStage.TaskAdmitted && approach._setSurfaceSearchRadars==(true,true) && approach._setWeaponStatus==(true,SeaPower.ObjectBase.WeaponStatus.Free) &&
            attackTask.FormationAttack&&attackTask.DetectedOnly&&ReferenceEquals(attackTask.Target,vehicle.ExecutionTarget)&&
            area._ammunitionName=="Auto"&&area.Radius>0&&area.DetectedOnly&&ship._userRoot.outConnections.Count==4&&wing._userRoot.outConnections.Count==0,
            "one native leader route replaces prior waypoints with both attack modes");
        var effect=new BattlefieldEvent{Kind="waypoint_arrived",TaskId=accepted.TaskId,WaypointActions=nav.PlannedCompletionActions(approach,false)};
        s.BattlefieldEvents=new[]{effect};
        Check(string.Join(",",ContractJson.Decode<ObservationEnvelope>(ContractJson.Encode(s)).BattlefieldEvents![0].WaypointActions!)=="surface_radar,posture" &&
            nav.PlannedCompletionActions(Task(3),false)==null,"waypoint completion tags round-trip, excluding leg-start speed and plain arrivals");
        // Re-append an untagged native waypoint (e.g. from pre-enable or player) and verify it is editable even while running under drifted steering.
        ship._userRoot.AddTask(old);
        s=Capture();
        var replace=SurfaceCommandBrokerChecks.Command(s,"replace-under-native-steering");replace.Waypoints=null;
        replace.MovementScope=MovementScope.Formation;replace.FormationRoster=new[]{leader,member};replace.TargetTaskId=accepted.TaskId;
        replace.AnchorLegId=s.OwnUnits[0].WaypointQueue![4].LegId;replace.Placement="replace";
        replace.RouteLegs=new[]{new NativeRouteLeg{Point=point}};
        nav.IsScenarioWaypoint=_=>false;
        old.status=NodeCanvas.Framework.Status.Running;ship.CommandPosition=new SeaPower.GeoPosition(30,40);
        var editedNative=Apply(replace);
        Check(editedNative.Stage==FeedbackStage.TaskAdmitted&&ship._userRoot.outConnections.Count==5&&!ReferenceEquals(Task(4),old),
            "any running native waypoint can be replaced regardless of provenance or steering position: "+editedNative.ReasonCode);
        // Restore old as trailing scenario leg to test suffix revision and interruption preserving external work.
        ship._userRoot.AddTask(old);old.status=NodeCanvas.Framework.Status.Resting;ship.CommandPosition=null;
        nav.IsScenarioWaypoint=task=>ReferenceEquals(task,old);
        approach.status=NodeCanvas.Framework.Status.Running;
        var tacticalPosition=new SeaPower.GeoPosition(31.5,40.5);ship.CommandPosition=tacticalPosition;
        Check(nav.Inspect(leader).CanCancelSafely,"running route remains cancellable even when command position differs");
        s=Capture();
        var revise=SurfaceCommandBrokerChecks.Command(s,"route-revise");revise.Waypoints=null;revise.MovementScope=MovementScope.Formation;
        revise.FormationRoster=new[]{leader,member};revise.TargetTaskId=accepted.TaskId;revise.RouteLegs=new[]{new NativeRouteLeg {Point=next,Attack=attack}};
        Check(Apply(revise).Stage==FeedbackStage.TaskAdmitted && ReferenceEquals(Task(0),approach) && ReferenceEquals(Task(2),old) &&
             ship.CommandPosition?.Latitude==tacticalPosition.Latitude && nav.AllowPlannedWaypointAttack(Task(1)),
             "revision preserves the running approach and live native steering while replacing the owned suffix");
        ship.CommandPosition=approach._waypointGeoPos.value;
        var priorAttack=Task(1);s=Capture();var queue=s.OwnUnits[0].WaypointQueue!;
        Check(queue.Length==3&&queue[0].Started&&queue[2].Source=="scenario"&&queue[1].Kind=="attack","combined queue identifies exact native and owned legs");
        revise.CommandId="insert-before-middle";revise.SourceSnapshotSequence=s.SnapshotSequence;revise.Placement="before";revise.AnchorLegId=queue[1].LegId;
        revise.RouteLegs=new[]{new NativeRouteLeg{Point=next}};var edited=Apply(revise);var inserted=Task(1);
        Check(edited.WaypointQueue?.Length==4 && ReferenceEquals(Task(0),approach)&&ReferenceEquals(Task(2),priorAttack)&&ReferenceEquals(Task(3),old),"insert in the middle preserves running prefix and suffix identity");
        revise.CommandId="replace-middle";revise.Placement="replace";revise.AnchorLegId=edited.WaypointQueue![1].LegId;
        Check(Apply(revise).Stage==FeedbackStage.TaskAdmitted&&!ReferenceEquals(Task(1),inserted)&&ReferenceEquals(Task(2),priorAttack),"replace just the named leg");
        revise.CommandId="stale-middle";Check(Apply(revise).ReasonCode=="waypoint_anchor_changed"&&ReferenceEquals(Task(2),priorAttack),"retired leg ID cannot silently retarget");
        revise.CommandId="insert-after";revise.Placement="after";revise.AnchorLegId=queue[0].LegId;
        Check(Apply(revise).WaypointQueue?.Length==5 && ReferenceEquals(Task(0),approach)&&ReferenceEquals(Task(3),priorAttack),"insert after active waypoint");
        // Losing a follower must not block keep_active_leg revisions on the leader's running route.
        wing.IsDestroyed=true;
        var afterCasualty=Capture();
        var keepAfterLoss=SurfaceCommandBrokerChecks.Command(afterCasualty,"keep-active-after-loss");keepAfterLoss.Waypoints=null;
        keepAfterLoss.MovementScope=MovementScope.Formation;keepAfterLoss.FormationRoster=new[]{leader};
        keepAfterLoss.TargetTaskId=accepted.TaskId;keepAfterLoss.RouteLegs=new[]{new NativeRouteLeg{Point=next}};
        Check(Apply(keepAfterLoss).Stage==FeedbackStage.TaskAdmitted && ReferenceEquals(Task(0),approach),
            "keep_active_leg succeeds after a formation follower is destroyed");
        wing.IsDestroyed=false;
        // Adding a new member widens the participant set and must still reject keep_active_leg edits.
        var newcomer=new SeaPower.Vessel{Formation=group};group.Stations.Add(new SeaPower.Station{UnitObject=newcomer});side._taskforceUnits.Add(newcomer);
        var withNewcomer=Capture();
        var newcomerId=withNewcomer.OwnUnits[2].ActorId;
        var keepWithNewcomer=SurfaceCommandBrokerChecks.Command(withNewcomer,"keep-active-with-newcomer");keepWithNewcomer.Waypoints=null;
        keepWithNewcomer.MovementScope=MovementScope.Formation;keepWithNewcomer.FormationRoster=new[]{leader,member,newcomerId};
        keepWithNewcomer.TargetTaskId=accepted.TaskId;keepWithNewcomer.RouteLegs=new[]{new NativeRouteLeg{Point=next}};
        Check(Apply(keepWithNewcomer).ReasonCode=="native_running_leg_scope_changed",
            "keep_active_leg rejects when a new member joined the formation");
        side._taskforceUnits.Remove(newcomer);
        // Restore priorAttack check after testing roster narrowing/widening.
        Check(!nav.AllowPlannedWaypointAttack(Task(1)),"pending formation route cannot enlist an unadmitted new member");
        Check(broker.PollNative() && broker.TryTakeFeedback(out var stopped) && stopped!.Stage==FeedbackStage.Interrupted &&
            ship._userRoot.outConnections.Count==1 && ReferenceEquals(Task(0),old),"interruption cancels only the exact owned legs");

        group.Stations.RemoveAt(2);s=Capture();
        var mode=SurfaceCommandBrokerChecks.Command(s,"follow-mode");mode.Kind=CommandKind.SetPlatformSetting;mode.Waypoints=null;
        mode.NavigationPolicy=NavigationPolicy.Unspecified;mode.SettingId="formation-mode";mode.SettingValue="synchronized";mode.FormationRoster=new[]{leader,member};
        Check(Apply(mode).Stage==FeedbackStage.Completed && group.SelectedControlMode==SeaPower.UnitFormation.ControlMode.Synchronized &&
            ReferenceEquals(Task(0),old),"stock control mode does not rewrite the route");
        mode.CommandId="detach-wing";mode.ActorId=member;mode.SettingId="detach-formation";mode.SettingValue="start";
        Check(Apply(mode).Stage==FeedbackStage.Completed && wing.Formation==null&&ship.Formation==group,"stock detach leaves the leader bound");
        mode.CommandId="disband";mode.ActorId=leader;mode.SettingId="disband-formation";mode.FormationRoster=new[]{leader};
        Check(Apply(mode).Stage==FeedbackStage.Completed && ship.Formation==null,"stock disband leaves no formation");

        var unrelated=new SeaPower.VisualActionTask {_baseObject=ship};ship._userRoot.AddTask(unrelated);
        Check(Capture().OwnUnits[0].Navigation.Availability==Availability.Eligible,"an inherited user task does not block a full replan");
        // Untagged pre-existing waypoints (including pre-existing AttackAtWaypoint when Commander is enabled late) remain eligible and replaceable.
        var lateAttack=new SeaPower.AttackAtWaypoint {_baseObject=ship};lateAttack._waypointGeoPos.value=new SeaPower.GeoPosition(31,42);
        ship._userRoot.AddTask(lateAttack);
        nav.IsScenarioWaypoint=_=>false;
        s=Capture();
        Check(s.OwnUnits[0].Navigation.Availability==Availability.Eligible,"untagged pre-existing attack waypoint keeps navigation eligible");
        var replaceLate=SurfaceCommandBrokerChecks.Command(s,"replace-untagged-route");replaceLate.Waypoints=null;
        replaceLate.RouteLegs=new[]{new NativeRouteLeg{Point=point}};
        Check(Apply(replaceLate).Stage==FeedbackStage.TaskAdmitted && ship._userRoot.outConnections.Count==1 && !ReferenceEquals(Task(0),old),
            "new plan replaces untagged pre-existing waypoints including attack waypoints");
        var mixed=SurfaceCommandBrokerChecks.Command(Capture(),"route-queue-changed");mixed.Waypoints=null;
        mixed.TargetTaskId=nav.Inspect(leader).TaskId;mixed.ReplaceActiveLeg=true;mixed.RouteLegs=new[]{new NativeRouteLeg{Point=next}};
        var before=Task(0);var foreign=new SeaPower.VisualActionTask {_baseObject=wing};ship._userRoot.AddTask(foreign);
        Check(Apply(mixed).ReasonCode=="unsupported_existing_native_work"&&ship._userRoot.outConnections.Count==2&&
            ReferenceEquals(Task(0),before)&&ReferenceEquals(Task(1),foreign),"a stale replacement cannot remove another actor's task");
        ship._userRoot.DeleteTask(foreign);ship._userRoot.AddTask(unrelated);
        mixed.CommandId="replace-mixed-user-queue";mixed.SourceSnapshotSequence=Capture().SnapshotSequence;
        Check(Apply(mixed).Stage==FeedbackStage.TaskAdmitted&&ship._userRoot.outConnections.Count==1&&!ReferenceEquals(Task(0),before)&&
            !ReferenceEquals(Task(0),unrelated),"explicit replan replaces the old user tasks, including non-waypoint tasks");
        var cancelLate=SurfaceCommandBrokerChecks.Command(Capture(),"cancel-late-route");cancelLate.Kind=CommandKind.CancelOwnTask;
        cancelLate.Waypoints=null;cancelLate.NavigationPolicy=NavigationPolicy.Unspecified;cancelLate.TargetTaskId=nav.Inspect(leader).TaskId;
        Check(Apply(cancelLate).Stage==FeedbackStage.Cancelled && ship._userRoot.outConnections.Count==0,"cancel clears the replaced route");
        ship._userRoot.AddTaskNow(old);nav.IsScenarioWaypoint=t=>ReferenceEquals(t,old);

        s=Capture();var finish=SurfaceCommandBrokerChecks.Command(s,"replace-scenario");finish.Waypoints=null;
        finish.RouteLegs=new[]{new NativeRouteLeg{Point=point,Attack=new NativeWaypointAttack{Point=next,Radius=5}},new NativeRouteLeg{Point=next}};
        ship._userRoot.ThrowAfterAdd=true;
        var failedFactory=Apply(finish);
        string? factoryError=ContractValidation.Feedback(failedFactory);
        Check(factoryError==null,"publisher accepts partial admission feedback: "+factoryError);
        failedFactory=ContractJson.Decode<CommandFeedback>(ContractJson.Encode(failedFactory));
        Check(failedFactory.Stage==FeedbackStage.Rejected&&failedFactory.ReasonCode=="native_route_partial_admission"&&
            failedFactory.RouteAdmissionFailure is {LegNumber:1,Detail:"native_leg_exception_invalidoperationexception"}&&
            ship._userRoot.outConnections.Count==1&&ReferenceEquals(Task(0),old),"failed native factory reports leg number and detail while preserving the inherited route");
        ship._userRoot.ThrowAfterAdd=false;

        ship.RefuseAttackTask=true;
        var refusedAttackPlan=SurfaceCommandBrokerChecks.Command(Capture(),"refused-attack-leg");refusedAttackPlan.Waypoints=null;
        refusedAttackPlan.RouteLegs=new[]{new NativeRouteLeg{Point=point},new NativeRouteLeg{Point=next,Attack=new NativeWaypointAttack{Point=next,Radius=5}}};
        var refusedAttack=Apply(refusedAttackPlan);
        Check(ContractValidation.Feedback(refusedAttack)==null,"publisher accepts refused attack waypoint feedback");
        refusedAttack=ContractJson.Decode<CommandFeedback>(ContractJson.Encode(refusedAttack));
        Check(refusedAttack.Stage==FeedbackStage.Rejected&&refusedAttack.ReasonCode=="native_route_partial_admission"&&
            refusedAttack.RouteAdmissionFailure is {LegNumber:2,Detail:"native_attack_waypoint_refused"}&&
            ship._userRoot.outConnections.Count==1&&ReferenceEquals(Task(0),old),"refused attack leg reports exact leg number and native_attack_waypoint_refused");
        refusedAttack.RouteAdmissionFailure=null;
        Check(ContractValidation.Feedback(refusedAttack)=="invalid_route_admission_failure","the live receipt cannot omit which leg failed staging");
        ship.RefuseAttackTask=false;

        var remaining=new SeaPower.GoToWaypointTask {_baseObject=ship};remaining._waypointGeoPos.value=new SeaPower.GeoPosition(31,40);
        remaining._setCourse.value=remaining._setTurn.value=remaining._toCurrentPosition.value=false;ship._userRoot.AddTaskNow(remaining);
        nav.IsScenarioWaypoint=t=>ReferenceEquals(t,old)||ReferenceEquals(t,remaining);
        var stock=Capture();var remainingId=stock.OwnUnits[0].WaypointQueue![0].LegId;
        finish.CommandId="partial-scenario-replacement";finish.SourceSnapshotSequence=stock.SnapshotSequence;
        ship._userRoot.ThrowAfterDeleting=old;
        var partial=Apply(finish);
        string? error=ContractValidation.Feedback(partial);
        Check(error==null,"publisher accepts feedback for partial scenario replacement: "+error);
        partial=ContractJson.Decode<CommandFeedback>(ContractJson.Encode(partial));
        Check(partial.Stage==FeedbackStage.Interrupted && partial.ReasonCode=="native_route_partially_replaced" && partial.TaskId==null &&
             partial.WaypointQueue is {Length:1} && partial.WaypointQueue[0].LegId==remainingId && partial.WaypointQueue[0].Source=="scenario" &&
             ship._userRoot.outConnections.Count==1 && ReferenceEquals(Task(0),remaining) && nav.Inspect(leader).TaskId=="",
             "report the observed stock change after rolling back new tasks, without claiming an owned route");
        int deletes=ship._userRoot.DeleteCalls;
        var duplicate=broker.Submit(ContractJson.Encode(finish),wall-7);
        Check(duplicate.Stage==FeedbackStage.Interrupted && !broker.ApplyNext(wall-6) && ship._userRoot.DeleteCalls==deletes,
             "duplicate replays the partial receipt without another native deletion");

        ship._userRoot.ThrowAfterDeleting=null;finish.CommandId="replace-scenario-retry";
        var fresh=Capture();finish.SourceSnapshotSequence=fresh.SnapshotSequence;
        var queuedFinish=Apply(finish);var auto=(SeaPower.AttackAtWaypoint)Task(0);var continuation=Task(1);
        Check(queuedFinish.WaypointQueue?.Length==2&&queuedFinish.WaypointQueue[0].Source=="commander","attack-first plan replaces the remaining scenario route after a fresh observation");
        auto._isEngageTriggered=true;
        Check(nav.ObservePlannedWaypointFinish(auto,false)==queuedFinish.TaskId && !auto.FormationAttack,"single unit supports native attack; the native trigger is not ordinary arrival");
        ship._userRoot.outConnections.RemoveAt(0);
        Check(nav.ObservePlannedWaypointFinish(continuation,true)==queuedFinish.TaskId,"ordinary arrivals identify their exact route");
        ship._userRoot.outConnections.RemoveAt(0);
        Check(broker.PollNative()&&broker.TryTakeFeedback(out var completed)&&completed!.Stage==FeedbackStage.Completed &&
            completed.ReasonCode=="native_route_finished_not_effect_proof"&&ship._userRoot.outConnections.Count==0,"superseded scenario route does not resume");
        var combined=Capture();var unit=combined.OwnUnits[0];
        unit.PlatformControls!.Waypoints=new GeoPoint[9];Array.Fill(unit.PlatformControls.Waypoints,point);
        Check(ContractValidation.Observation(combined,true)==null &&
            ContractJson.Decode<ObservationEnvelope>(ContractJson.Encode(combined)).OwnUnits[0].PlatformControls!.Waypoints!.Length==9,
            "stock plus owned queue can exceed the eight-leg command bound without disconnecting the wire");

        var screen=new SeaPower.UnitFormation();screen.AddUnit(ship,true);screen.AddUnit(wing,false);
        CommandEnvelope ScreenPlan(string id,GeoPoint destination)
        {
            var command=SurfaceCommandBrokerChecks.Command(Capture(),id);command.Waypoints=null;
            command.MovementScope=MovementScope.Formation;command.FormationRoster=new[]{leader,member};
            command.RouteLegs=new[]{new NativeRouteLeg{Point=destination}};return command;
        }
        var approachReceipt=Apply(ScreenPlan("screen-approach",point));
        Check(approachReceipt.Stage==FeedbackStage.TaskAdmitted,"the formation has an owned approach to release");
        var running=(SeaPower.GoToWaypointTask)Task(0);
        running.status=NodeCanvas.Framework.Status.Running;ship.CommandPosition=tacticalPosition;
        Check(broker.PollNative()&&broker.TryTakeFeedback(out var moving)&&moving!.Stage==FeedbackStage.NativeTaskRunning&&
            nav.Inspect(leader).CanCancelSafely,"a running route remains releasable even when command position differs");
        var release=SurfaceCommandBrokerChecks.Command(Capture(),"release-screen-approach");
        release.Kind=CommandKind.CancelOwnTask;release.Waypoints=null;
        release.NavigationPolicy=NavigationPolicy.Unspecified;release.TargetTaskId=approachReceipt.TaskId;
        Check(Apply(release).Stage==FeedbackStage.Cancelled&&ship.CommandPosition==null&&
            ship._userRoot.outConnections.Count==0,"release removes the owned approach regardless of command position");
        ship.StateMachine.CurrentState=new VesselStates.Loitering();
        Check(Capture().OwnUnits[0].Navigation.Availability==Availability.Eligible,"native loiter is eligible for a new plan");
        var competing=ScreenPlan("withdraw-with-competing-course",next);
        ship.StateMachine.CurrentState=new VesselStates.PerformingAirOps();
        ship.CourseCommand.Value=new object();
        Check(Apply(competing).ReasonCode=="external_course_command"&&ship._userRoot.outConnections.Count==0,
            "only the stock heading command can coexist with a new air-ops route");
        var deckCourse=new SeaPower.SetCourse();ship.CourseCommand.Value=deckCourse;
        var deckSnapshot=Capture().OwnUnits[0];
        Check(deckSnapshot.Navigation.Availability==Availability.Eligible&&deckSnapshot.MovementOwner==MovementOwner.Unknown&&
            deckSnapshot.PlatformControls?.Activity=="PerformingAirOps","air ops allow route admission without claiming route steering");
        var withdrawal=Apply(ScreenPlan("withdraw-during-air-ops",next));
        Check(withdrawal.Stage==FeedbackStage.TaskAdmitted&&ship._userRoot.outConnections.Count==1&&
            wing._userRoot.outConnections.Count==0&&ship.CommandPosition==null&&ReferenceEquals(ship.CourseCommand.Value,deckCourse),
            "a formation waypoint is queued on the leader without changing deck steering");
        var outbound=(SeaPower.GoToWaypointTask)Task(0);
        Check(outbound.WaypointPosition.Latitude==next.LatitudeDegrees,"the native queue retains the withdrawal destination");
        outbound.status=NodeCanvas.Framework.Status.Running;ship.CommandPosition=outbound.WaypointPosition;
        Check(broker.PollNative()&&broker.TryTakeFeedback(out var runningWithdrawal)&&runningWithdrawal!.Stage==FeedbackStage.NativeTaskRunning&&
            nav.Inspect(leader).MovementOwner==MovementOwner.Unknown&&ReferenceEquals(ship.CourseCommand.Value,deckCourse),
            "native task execution during air ops keeps the route and deck heading");
        ship.StateMachine.CurrentState=new VesselStates.Default();ship.CourseCommand.Value=null;
        Check(nav.Inspect(leader).MovementOwner==MovementOwner.NativeRoute&&nav.Inspect(leader).TaskId==withdrawal.TaskId&&ReferenceEquals(Task(0),outbound),
            "the native route resumes under the same ID when the deck releases steering");
        RecoveryAndFormation();
        SubmarineEvasion(false);
        SubmarineEvasion(true);
        FormationGeometry();
        CeaseFire();
        LandIntersections();
        SonobuoyLine();
        InheritedScenarioOrders();
        Console.WriteLine("Native waypoint queue passed (authored formation, fitted attack, detected-only area, suffix edit, exact cleanup and land rejection).");
    }

    private static void SubmarineEvasion(bool opposing)
    {
        var side=PlayerObservationChecks.World();
        if(opposing)
        {
            side=new SeaPower.Taskforce {Side=3};side.PlottingTable.ReportingSide=side;
            SeaPower.Globals._enemyTaskforce=side;
        }
        side._taskforceUnits.Clear();side.PlottingTable.Vehicles.Clear();
        var sub=new SeaPower.Submarine {Owned=!opposing,AllowNonPlayerRead=opposing,_taskforce=side};
        var ship=new SeaPower.Vessel {Owned=!opposing,AllowNonPlayerRead=opposing,_taskforce=side};
        side._taskforceUnits.Add(sub);side._taskforceUnits.Add(ship);
        var outgoing=new SeaPower.Torpedo {_isLaunched=true,_onWire=true,_launchPlatform=sub};
        side._taskforceWeapons.Add(outgoing);
        var game=Assembly.GetExecutingAssembly();var source=new NativePlayerObservationSource(game,"evasion-test",allowSurfaceCommands:true,
            surfaceEngagementMode:NativeSurfaceEngagement.PlatformMode,companionIdentity:new CompanionMatchIdentity(),opposing:opposing);
        var nav=new NativeSurfaceNavigation(game,source,true);var orders=new NativeCompanionOrders(game,source);
        var controls=new NativePlatformControls(game,source){Companion=orders};var player=new PlayerUnitControl();
        Check(nav.TrySelectOwnedPlatform(source.Capture().Observation!,orders.CanBootstrap),"arm evasion fixture");
        var broker=new SurfaceCommandBroker(nav,new NativeSurfaceEngagement(game,source),controls:controls,playerControl:opposing?null:player);
        long wall=1000;
        ObservationEnvelope Capture()
        {
            var s=source.Capture(wall).Observation!;controls.ProjectCapabilities(s);nav.ProjectCapabilities(s);orders.Project(s,nav);
            broker.Retain(s,wall);wall+=10;return s;
        }
        var row=Capture();string id=row.OwnUnits[0].ActorId;
        CommandEnvelope Evade(string key,string mode="start")
        {
            var c=SurfaceCommandBrokerChecks.Command(row,key);c.Kind=CommandKind.SetPlatformSetting;
            c.Waypoints=null;c.NavigationPolicy=NavigationPolicy.Unspecified;c.SettingId="evade";c.SettingValue=mode;return c;
        }
        CommandFeedback Apply(CommandEnvelope c,Action? beforeApply=null)
        {
            var queued=broker.Submit(ContractJson.Encode(c),wall-9);
            if(queued.Stage!=FeedbackStage.Queued)return queued;
            beforeApply?.Invoke();Check(broker.ApplyNext(wall-8),"apply submarine order");
            Check(broker.TryTakeFeedback(out var receipt),"receive submarine order outcome");return receipt!;
        }
        Check(row.Contacts.Length==0 && Array.IndexOf(row.OwnUnits[0].TacticalState!.NativeActions!,"evade")>=0 &&
            Array.IndexOf(row.OwnUnits[1].TacticalState!.NativeActions!,"evade")<0,"only submarines advertise evasion, without a track requirement");
        var wrong=Evade("surface");wrong.ActorId=row.OwnUnits[1].ActorId;
        Check(Apply(wrong).Stage==FeedbackStage.Rejected && !orders.Apply(wrong,out _),"surface evasion rejected by admission and executor");
        Check(Apply(Evade("bad-mode","counter_launch")).ReasonCode=="invalid_platform_setting","evade only accepts start and stop");
        var loop=SurfaceCommandBrokerChecks.Command(row,"patrol");loop.Waypoints=null;loop.RouteLoop=true;
        loop.RouteLegs=new[]{new NativeRouteLeg{Point=new GeoPoint{LatitudeDegrees=30,LongitudeDegrees=40.01}},
            new NativeRouteLeg{Point=new GeoPoint{LatitudeDegrees=30,LongitudeDegrees=40.02}}};
        var route=Apply(loop);Check(route.Stage==FeedbackStage.TaskAdmitted,"queue submarine patrol before evasion");
        var links=sub._userRoot.outConnections;var first=links[0];var last=links[1];
        var leg=(SeaPower.GoToWaypointTask)((NodeCanvas.BehaviourTrees.ActionNode)first.targetNode).task;
        leg.status=NodeCanvas.Framework.Status.Running;sub.CommandPosition=leg.WaypointPosition;
        var threat=new SeaPower.Torpedo{_isLaunched=true};sub.ReadTorpedoThreat=()=>threat;
        Check(Apply(Evade("vanished"),()=>threat.IsDestroyed=true).ReasonCode=="native_no_threatening_torpedo", "recheck the selected weapon at dispatch");
        threat.IsDestroyed=false;sub._playerCommandOverride=true;
        Check(Apply(Evade("manual")).ReasonCode=="human_override","manual helm retains control");sub._playerCommandOverride=false;
        if(!opposing)
        {
            Check(Apply(Evade("reclaimed"),()=>player.SetExcluded(new[]{id},true)).ReasonCode=="player_controlled","reclaim during admission prevents evasion");
            player.SetExcluded(new[]{id},false);
        }
        var emergency=new SubmarineStates.EmergencySurface();sub.StateMachine.CurrentState=emergency;
        Check(Apply(Evade("emergency")).ReasonCode=="native_evasion_preempted"&&ReferenceEquals(sub.StateMachine.CurrentState,emergency),"preserve higher-priority native maneuver");
        sub.StateMachine.CurrentState=sub.state_default;SeaPower.Globals._testIsUnitDefenseActive=false;
        Check(Apply(Evade("disabled")).ReasonCode=="native_unit_defense_disabled"&&sub.StateMachine.StateRequests==0,"respect native defense setting");
        SeaPower.Globals._testIsUnitDefenseActive=true;
        var start=Apply(Evade("start"));
        Check(start.Stage==FeedbackStage.Completed&&start.ReasonCode=="native_evasion_started"&&ReferenceEquals(sub.StateMachine.CurrentState,sub._state_torpedoEvasion),
            "enter this boat's registered evasion state");
        sub.ReadTorpedoThreat=()=>null;
        Check(Apply(Evade("again")).ReasonCode=="native_evasion_already_active"&&sub.StateMachine.StateRequests==1,"repeat does not restart the maneuver");
        Check(broker.PollNative()&&broker.TryTakeFeedback(out var running)&&running!.Stage==FeedbackStage.NativeTaskRunning,"evasion retains running waypoint");
        row=Capture();var view=row.OwnUnits[0];
        Check(view.PlatformControls?.Activity=="TorpedoEvasion"&&view.MovementOwner==MovementOwner.NativeEmergency&&nav.Inspect(id).MovementOwner==MovementOwner.NativeEmergency&&
            view.NativeRouteLoop&&view.NativeRoute?.Length==2&&ReferenceEquals(first,links[0])&&ReferenceEquals(last,links[1]),"evasion owns steering without replacing the queue");
        foreach(var link in links)nav.ObservePlannedWaypointFinish(((NodeCanvas.BehaviourTrees.ActionNode)link.targetNode).task,true);
        links.Clear();sub.CommandPosition=null;
        Check(broker.PollNative()&&links.Count==2&&nav.Inspect(id).TaskId==route.TaskId,"completed circuit still loops during evasion");
        Check(Apply(Evade("stop","stop")).ReasonCode=="native_evasion_stopped"&&ReferenceEquals(sub.StateMachine.CurrentState,sub.state_default)&&
            nav.Inspect(id).MovementOwner==MovementOwner.NativeRoute&&nav.Inspect(id).TaskId==route.TaskId,"explicit stop releases the helm after the threat clears");
        Check(Apply(Evade("cleared")).ReasonCode=="native_no_threatening_torpedo","a previous warning cannot start evasion after the selection clears");
        sub.StateMachine.CurrentState=emergency;
        Check(Apply(Evade("late-stop","stop")).ReasonCode=="native_evasion_inactive"&&ReferenceEquals(sub.StateMachine.CurrentState,emergency)&&
            sub.StateMachine.StateRequests==2,"a late stop leaves the next maneuver alone");
        Check(outgoing._onWire&&sub.EngagementAddCalls==0&&!SeaPower.DM._subAIAppliesToPlayer,"evasion issues no offensive or wire commands and leaves the global AI gate alone");
    }

    private static void InheritedScenarioOrders()
    {
        var world=PlayerObservationChecks.World();world._taskforceUnits.Clear();
        var sub=new SeaPower.Submarine();var ship=new SeaPower.Vessel();
        world._taskforceUnits.Add(sub);world._taskforceUnits.Add(ship);
        var subWp=new SeaPower.GoToWaypointTask {_baseObject=sub};
        subWp._waypointGeoPos.value=new SeaPower.GeoPosition(68.0,-22.5);
        subWp._setCourse.value=subWp._setTurn.value=subWp._toCurrentPosition.value=false;
        subWp._setSpeed.value=true;subWp._speedState.value=(SeapowerUI.ViewModels.ObjectSpeed.SpeedSettings)4;
        subWp._heightState.value=SeaPower.WaypointData.WaypointHeightState.VeryLow;
        subWp._setEmcon=true;subWp._setAirSearchRadars=(true,false);subWp._setActiveSonars=(true,true);
        subWp._setWeaponStatus=(true,SeaPower.ObjectBase.WeaponStatus.Hold);
        subWp._completionOrder=SeapowerUI.ViewModels.WaypointCompletionOrder.None;
        subWp._returnToFormation=true;
        sub._userRoot.AddTaskNow(subWp);

        var shipWp=new SeaPower.GoToWaypointTask {_baseObject=ship};
        shipWp._waypointGeoPos.value=new SeaPower.GeoPosition(67.5,-22.0);
        shipWp._setCourse.value=shipWp._setTurn.value=shipWp._toCurrentPosition.value=false;
        shipWp._setSpeed.value=true;shipWp._speedState.value=(SeapowerUI.ViewModels.ObjectSpeed.SpeedSettings)1;
        shipWp._heightState.value=SeaPower.WaypointData.WaypointHeightState.VeryLow;
        shipWp._setEmcon=false;shipWp._setSurfaceSearchRadars=(true,true);
        shipWp._completionOrder=SeapowerUI.ViewModels.WaypointCompletionOrder.None;
        ship._userRoot.AddTaskNow(shipWp);

        var game=Assembly.GetExecutingAssembly();
        var source=new NativePlayerObservationSource(game,"inherited-route-test",allowSurfaceCommands:true,
            surfaceEngagementMode:NativeSurfaceEngagement.PlatformMode,companionIdentity:new CompanionMatchIdentity());
        var nav=new NativeSurfaceNavigation(game,source,true);var controls=new NativePlatformControls(game,source);
        Check(nav.TrySelectOwnedPlatform(source.Capture().Observation!,(_,_)=>true),"inherited route profile armed");
        nav.IsScenarioWaypoint=t=>ReferenceEquals(t,subWp)||ReferenceEquals(t,shipWp);
        var obs=source.Capture(1000).Observation!;controls.ProjectCapabilities(obs);nav.ProjectCapabilities(obs);
        Check(ContractValidation.Observation(obs,true)==null,"inherited waypoint queue passes contract validation");
        obs=ContractJson.Decode<ObservationEnvelope>(ContractJson.Encode(obs));
        var subLeg=obs.OwnUnits[0].WaypointQueue![0];
        Check(subLeg.Source=="scenario" && subLeg.Speed=="full" && subLeg.Vertical=="shallow" &&
            subLeg.Emcon==true && subLeg.AirRadar==null && subLeg.ActiveSonar==true &&
            subLeg.Posture=="hold" && subLeg.Finish=="return_to_station",
            "submarine scenario leg exposes speed, depth band, emcon, non-redundant sensor overrides, posture, and finish");
        var shipLeg=obs.OwnUnits[1].WaypointQueue![0];
        Check(shipLeg.Source=="scenario" && shipLeg.Speed=="slow" && shipLeg.Vertical==null &&
            shipLeg.AltitudeFeet==null && shipLeg.DepthFeet==null && shipLeg.SurfaceRadar==true,
            "surface scenario leg exposes speed and sensors while omitting meaningless vertical height");
    }

    private static void FormationGeometry()
    {
        var world=PlayerObservationChecks.World();world._taskforceUnits.Clear();
        var ship=new SeaPower.Vessel();var escort=new SeaPower.Vessel();var sibling=new SeaPower.Vessel();
        var lead=new SeaPower.Aircraft();var wing=new SeaPower.Aircraft();
        var surface=new SeaPower.UnitFormation();surface.AddUnit(ship,true);surface.AddUnit(escort,false);surface.AddUnit(sibling,false);
        var station=surface.GetStationForUnit(escort)!;station.rotationOverride=(true,false);
        var flight=new SeaPower.UnitFormation();flight.AddUnit(lead,true);flight.AddUnit(wing,false);
        var spare=new SeaPower.GoToRelativePoint{_baseObject=sibling};sibling._userRoot.AddTaskNow(spare);
        foreach(var actor in new SeaPower.ObjectBase[]{ship,escort,sibling,lead,wing})world._taskforceUnits.Add(actor);
        var game=Assembly.GetExecutingAssembly();var source=new NativePlayerObservationSource(game,"formation-geometry",allowSurfaceCommands:true,
            surfaceEngagementMode:NativeSurfaceEngagement.PlatformMode,companionIdentity:new CompanionMatchIdentity());
        var nav=new NativeSurfaceNavigation(game,source,true);var stores=new NativeSurfaceEngagement(game,source);var controls=new NativePlatformControls(game,source);
        Check(nav.TrySelectOwnedPlatform(source.Capture().Observation!,(_,_)=>true),"formation geometry profile armed");
        var broker=new SurfaceCommandBroker(nav,stores,controls:controls);long wall=1000;
        ObservationEnvelope Capture()
        {
            var s=source.Capture(wall).Observation!;controls.ProjectCapabilities(s);nav.ProjectCapabilities(s);stores.ProjectCapabilities(s);
            broker.Retain(s,wall);wall+=10;return s;
        }
        CommandFeedback Apply(CommandEnvelope command)
        {
            var receipt=broker.Submit(ContractJson.Encode(command),wall-9);if(receipt.Stage==FeedbackStage.Rejected)return receipt;
            Check(broker.ApplyNext(wall-8),"apply formation geometry command");
            broker.TryTakeFeedback(out var result);return result!;
        }
        var row=Capture();var ids=Array.ConvertAll(row.OwnUnits,u=>u.ActorId);
        Check(row.OwnUnits[1].FormationDetails is {CanChangeStation:true,Station.BearingFrame:"chart"} &&
            row.OwnUnits[3].FormationDetails is {CanReform:true,Pattern:"line_abreast"},"observe per-station rotation override and flight layout");
        var route=SurfaceCommandBrokerChecks.Command(row,"escort-plan");route.ActorId=ids[1];route.Waypoints=null;
        route.FormationRoster=new[]{ids[0],ids[1],ids[2]};
        route.RouteLegs=new[]{new NativeRouteLeg{Point=new GeoPoint{LatitudeDegrees=30.01,LongitudeDegrees=40.02}}};
        var old=Apply(route);Check(old.Stage==FeedbackStage.TaskAdmitted,"escort has independent owned route to displace: "+old.ReasonCode);
        row=Capture();
        CommandEnvelope Edit(string id,int actor,string setting,string[] roster)
        {
            var command=SurfaceCommandBrokerChecks.Command(row,id);command.ActorId=ids[actor];command.Kind=CommandKind.SetPlatformSetting;
            command.Waypoints=null;command.NavigationPolicy=NavigationPolicy.Unspecified;command.SettingId=setting;command.SettingValue="start";command.FormationRoster=roster;
            return command;
        }
        var edit=Edit("wrong-frame",1,"formation-station",new[]{ids[0],ids[1],ids[2]});
        edit.FormationStation=new FormationStationOffset{BearingDegrees=180,DistanceNauticalMiles=2,BearingFrame="heading"};
        Check(Apply(edit).ReasonCode=="formation_station_frame_changed" && nav.Inspect(ids[1]).TaskId==old.TaskId,"stale frame leaves active route in place");
        edit.CommandId="move-station";edit.FormationStation.BearingFrame="chart";
        var moved=ContractJson.Decode<CommandFeedback>(ContractJson.Encode(Apply(edit)));
        Check(moved.Stage==FeedbackStage.Completed && ContractValidation.Feedback(moved)==null && moved.FormationRouteEffects?.Length==1 &&
            moved.FormationRouteEffects[0].ActorId==ids[1] && moved.FormationRouteEffects[0].DisplacedRouteId==old.TaskId &&
            moved.FormationRouteEffects[0].RemovedWaypoints==1 && escort.Formation==surface && nav.Inspect(ids[1]).TaskId=="" &&
            station.StationPosition.z < -55f && sibling._userRoot.outConnections.Count==1 &&
            ReferenceEquals(((NodeCanvas.BehaviourTrees.ActionNode)sibling._userRoot.outConnections[0].targetNode).task,spare),
            "one station move retires only the observed displaced route and preserves the formation and sibling route");
        row=Capture();
        Check(row.OwnUnits[1].FormationDetails?.Station is {BearingFrame:"chart",BearingDegrees:180} offset &&
            Math.Abs(offset.DistanceNauticalMiles-2)<1e-5,"fresh report shows assigned station, not an arrival");

        var formation=Edit("flight-stale",3,"formation-reform",new[]{ids[3],ids[4]});
        formation.FormationSpacing="spread";
        wing._playerCommandOverride=true;
        Check(Apply(formation).ReasonCode=="native_formation_reform_unavailable" && flight.Spacing==.1f,"recheck every affected flight member before reform");
        wing._playerCommandOverride=false;row=Capture();
        formation=Edit("flight-spread",3,"formation-reform",new[]{ids[3],ids[4]});
        formation.FormationPattern="line_abreast";formation.FormationSpacing="spread";
        Check(Apply(formation).Stage==FeedbackStage.Completed&&flight.Spacing==.5f&&wing.Formation==flight &&
            Math.Abs(flight.GetStationForUnit(wing)!.StationPosition.x/27.559496f-.5)<1e-5,
            "flight spacing affects the first stock reform, not just the stored spacing label");
    }

    private static void CeaseFire()
    {
        var side=PlayerObservationChecks.World();side._taskforceUnits.Clear();var group=new SeaPower.UnitFormation();
        var lead=new SeaPower.Aircraft {_weaponStatus=SeaPower.ObjectBase.WeaponStatus.Free};
        var wing=new SeaPower.Aircraft {_weaponStatus=SeaPower.ObjectBase.WeaponStatus.Free};
        group.AddUnit(lead,true);group.AddUnit(wing,false);side._taskforceUnits.Add(lead);side._taskforceUnits.Add(wing);
        var game=Assembly.GetExecutingAssembly();var source=new NativePlayerObservationSource(game,"cease-fire-test",allowSurfaceCommands:true,
            surfaceEngagementMode:NativeSurfaceEngagement.PlatformMode,companionIdentity:new CompanionMatchIdentity());
        var nav=new NativeSurfaceNavigation(game,source,true);var stores=new NativeSurfaceEngagement(game,source);
        var controls=new NativePlatformControls(game,source);
        Check(nav.TrySelectOwnedPlatform(source.Capture().Observation!,(_,_)=>true),"cease fire profile armed");
        var broker=new SurfaceCommandBroker(nav,stores,controls:controls);long wall=1000;
        ObservationEnvelope Capture()
        {
            var row=source.Capture(wall).Observation!;controls.ProjectCapabilities(row);nav.ProjectCapabilities(row);
            stores.ProjectCapabilities(row);broker.Retain(row,wall);wall+=10;return row;
        }
        CommandFeedback Apply(CommandEnvelope command)
        {
            var queued=broker.Submit(ContractJson.Encode(command),wall-9);if(queued.Stage==FeedbackStage.Rejected)return queued;
            Check(broker.ApplyNext(wall-8),"cease fire command applied");
            Check(broker.TryTakeFeedback(out var receipt),"cease fire fixture received native feedback");
            string? error=ContractValidation.Feedback(receipt);
            Check(error==null,"publisher accepts feedback for "+command.CommandId+": "+error);
            return broker.Submit(ContractJson.Encode(command),wall-7);
        }
        var s=Capture();string leader=s.OwnUnits[0].ActorId,member=s.OwnUnits[1].ActorId;
        bool Advertises(OwnUnitObservation unit,string action)=>unit.TacticalState?.NativeActions is string[] actions&&Array.Exists(actions,a=>a==action);
        Check(Advertises(s.OwnUnits[0],"formation_cease_fire")&&Advertises(s.OwnUnits[1],"cease_fire")&&
            !Advertises(s.OwnUnits[1],"formation_cease_fire"),"only the leader advertises formation Cease Fire");
        var route=SurfaceCommandBrokerChecks.Command(s,"fire-route");route.Waypoints=null;route.MovementScope=MovementScope.Formation;
        var point=new GeoPoint{LatitudeDegrees=31,LongitudeDegrees=41};route.FormationRoster=new[]{leader,member};
        route.RouteLegs=new[]{new NativeRouteLeg{Point=point},new NativeRouteLeg{Point=point,Attack=new NativeWaypointAttack{Point=point,Radius=5}}};
        Check(Apply(route).Stage==FeedbackStage.TaskAdmitted,"air formation attack plan admitted");
        var retained=lead._userRoot.outConnections[0];
        CommandEnvelope Stop(string id,string actor,bool formation,string[]? roster=null)
        {
            var order=SurfaceCommandBrokerChecks.Command(s,id);order.ActorId=actor;order.Kind=CommandKind.SetPlatformSetting;order.Waypoints=null;
            order.NavigationPolicy=NavigationPolicy.Unspecified;order.SettingId=formation?"formation-cease-fire":"cease-fire";
            order.SettingValue="start";order.FormationRoster=roster;return order;
        }
        Check(Apply(Stop("unit-stop",member,false)).Stage==FeedbackStage.Completed&&wing.LastCeaseFire==(false,true,false,true,false,true)&&
            wing._weaponStatus==SeaPower.ObjectBase.WeaponStatus.Tight&&lead.LastCeaseFire==null&&lead._userRoot.outConnections.Count==2,
            "unit cease fire applies only to the addressed aircraft");
        Check(Apply(Stop("missing-roster",leader,true)).Stage==FeedbackStage.Rejected&&
            Apply(Stop("partial-roster",leader,true,new[]{leader})).ReasonCode=="formation_changed", "formation order requires the exact roster");
        group.Stations.Add(new SeaPower.Station{UnitObject=new SeaPower.Aircraft{Owned=false,Formation=group}});
        Check(Apply(Stop("foreign-member",leader,true,new[]{leader,member})).Stage==FeedbackStage.Rejected&&group.LastCeaseFire==null,
            "new foreign member blocks formation Cease Fire before native dispatch");
        group.Stations.RemoveAt(2);
        wing.StateMachine.CurrentState=new AircraftStates.AdvancedMissileEvasion();
        Check(Apply(Stop("evading",leader,true,new[]{leader,member})).Stage==FeedbackStage.Rejected&&group.LastCeaseFire==null,
            "main thread rejects when any member has started evading since the cited snapshot");
        var evading=Capture();Check(!Advertises(evading.OwnUnits[0],"formation_cease_fire")&&!Advertises(evading.OwnUnits[1],"cease_fire"),"evading aircraft suppress relevant capabilities");
        wing.StateMachine.CurrentState=new AircraftStates.Loitering();s=Capture();
        UnityEngine.Input.Shift=true;
        try {Check(Apply(Stop("shift",leader,true,new[]{leader,member})).Stage==FeedbackStage.Rejected,"no native recall via Shift");}
        finally {UnityEngine.Input.Shift=false;}
        group.MakeUnitActIndependently(wing);wing.LastCeaseFire=null;
        Check(Apply(Stop("formation-stop",leader,true,new[]{leader,member})).Stage==FeedbackStage.Completed&&group.LastCeaseFire==(false,false)&&
            lead._weaponStatus==SeaPower.ObjectBase.WeaponStatus.Free&&wing.LastCeaseFire==null,
            "stock no-recall path leaves weapons posture and independently maneuvering wing alone");
        broker.PollNative();
        Check(lead._userRoot.outConnections.Count==1&&ReferenceEquals(lead._userRoot.outConnections[0],retained)&&
            lead.CurrentOrder.Value!.OrderType!=SeaPower.Order.Type.ReturnToBase,"a removed attack waypoint does not retire ordinary navigation or order recovery");
    }

    private static void SonobuoyLine()
    {
        var side=PlayerObservationChecks.World();side._taskforceUnits.Clear();var helo=new SeaPower.Helicopter();side._taskforceUnits.Add(helo);
        helo.AmmunitionNameToAmmunitionDictionary.Add("buoy",new SeaPower.Ammunition {_ap=new SeaPower.AmmunitionParameters {
            _type=SeaPower.Ammunition.Type.Bomb,_subType=SeaPower.Ammunition.Type.Sonobuoy}});
        helo.AmmunitionAmountDictionary.Add("buoy",2);
        var unrelated=new SeaPower.GoToWaypointTask {_baseObject=helo};unrelated._waypointGeoPos.value=new SeaPower.GeoPosition(31,41);
        unrelated._setCourse.value=unrelated._setTurn.value=unrelated._toCurrentPosition.value=false;
        helo._userRoot.AddTaskNow(unrelated);
        var game=Assembly.GetExecutingAssembly();var source=new NativePlayerObservationSource(game,"buoy-line",allowSurfaceCommands:true,
            surfaceEngagementMode:NativeSurfaceEngagement.PlatformMode,companionIdentity:new CompanionMatchIdentity());
        var nav=new NativeSurfaceNavigation(game,source,true);var stores=new NativeSurfaceEngagement(game,source);
        Check(nav.TrySelectOwnedPlatform(source.Capture().Observation!,(_,_)=>true),"sonobuoy fixture armed");
        var broker=new SurfaceCommandBroker(nav,stores,controls:new NativePlatformControls(game,source));long wall=1000;
        CommandFeedback Plan(string id,string? replace,int drops)
        {
            var s=source.Capture(wall).Observation!;nav.ProjectCapabilities(s);stores.ProjectCapabilities(s);broker.Retain(s,wall);wall+=10;
            var a=SurfaceCommandBrokerChecks.Command(s,id);a.Waypoints=null;a.TargetTaskId=replace;
            string weapon=s.OwnUnits[0].SurfaceWeapons!.Entries[0].WeaponId;
            a.RouteLegs=new NativeRouteLeg[drops+1];a.RouteLegs[0]=new NativeRouteLeg {Point=new GeoPoint {LatitudeDegrees=30,LongitudeDegrees=40}};
            for(int i=1;i<=drops;i++)
            {
                var p=new GeoPoint {LatitudeDegrees=30,LongitudeDegrees=40+i/100d};
                a.RouteLegs[i]=new NativeRouteLeg {Point=p,Attack=new NativeWaypointAttack {Point=p,WeaponId=weapon,Rounds=1}};
            }
            var q=broker.Submit(ContractJson.Encode(a),wall-9);Check(q.Stage==FeedbackStage.Queued,"buoy plan enters broker: "+q.ReasonCode);
            Check(broker.ApplyNext(wall-8),"apply buoy plan");broker.TryTakeFeedback(out var receipt);return receipt!;
        }
        object Task(int i)=>((NodeCanvas.BehaviourTrees.ActionNode)helo._userRoot.outConnections[i].targetNode).task;
        var first=Plan("two-drops",null,2);var drop1=Task(1);var drop2=Task(2);
        Check(first.Stage==FeedbackStage.TaskAdmitted && helo._userRoot.outConnections.Count==3 && drop1 is SeaPower.AttackAtWaypoint {_isSonobouyDrop:true,_salvo:1} &&
            drop2 is SeaPower.AttackAtWaypoint {_isSonobouyDrop:true,_salvo:1},"line replaces prior route with individual native tasks");
        Check(nav.PlannedCompletionActions(drop1,false,true) is ["sonobuoy_drop"] && nav.PlannedCompletionActions(drop1,false,false)==null,
            "a confirmed native drop trigger is identified separately from an unconfirmed finish");
        var excess=Plan("three-drops",first.TaskId,3);
        Check(excess.ReasonCode=="route_sonobuoy_stock_exceeded" && helo._userRoot.outConnections.Count==3 && ReferenceEquals(Task(1),drop1) && ReferenceEquals(Task(2),drop2),
            "reject overbooked suffix before replacing owned work");
        Check(Plan("use-released-stock",first.TaskId,2).Stage==FeedbackStage.TaskAdmitted && helo._userRoot.outConnections.Count==3,"exact replacement releases the old suffix's buoy allocation");
        var running=(SeaPower.AttackAtWaypoint)Task(1);helo._userRoot.outConnections.RemoveAt(0);running.status=NodeCanvas.Framework.Status.Running;
        helo.CommandPosition=running._waypointGeoPos.value;
        Check(Plan("reserve-running-drop",first.TaskId,2).ReasonCode=="route_sonobuoy_stock_exceeded" && ReferenceEquals(Task(0),running),
            "a running native drop retains its stock allocation until trigger or removal");
        Console.WriteLine("Sonobuoy line passed (authored native drop tasks, aggregate stock and exact suffix preservation).");
    }

    private static void LandIntersections()
    {
        var world=PlayerObservationChecks.World();world._taskforceUnits.Clear();
        var ship=new SeaPower.Vessel();var sub=new SeaPower.Submarine();var air=new SeaPower.Aircraft();
        foreach(var actor in new SeaPower.ObjectBase[]{ship,sub,air})world._taskforceUnits.Add(actor);
        var game=Assembly.GetExecutingAssembly();var source=new NativePlayerObservationSource(game,"route-land",allowSurfaceCommands:true,
            surfaceEngagementMode:NativeSurfaceEngagement.PlatformMode,companionIdentity:new CompanionMatchIdentity());
        var nav=new NativeSurfaceNavigation(game,source,true);var broker=new SurfaceCommandBroker(nav,new NativeSurfaceEngagement(game,source),
            controls:new NativePlatformControls(game,source));long wall=1000;
        Check(nav.TrySelectOwnedPlatform(source.Capture().Observation!,(_,_)=>true),"terrain fixture armed");
        var ids=Array.ConvertAll(source.Capture().Observation!.OwnUnits,u=>u.ActorId);
        NativeRouteLeg Leg(double lon,double lat=30)=>new NativeRouteLeg{Point=new GeoPoint{LatitudeDegrees=lat,LongitudeDegrees=lon}};
        CommandEnvelope Plan(string id,int actor,params NativeRouteLeg[] legs)
        {
            var snapshot=source.Capture(wall).Observation!;nav.ProjectCapabilities(snapshot);broker.Retain(snapshot,wall);wall+=10;
            var cmd=SurfaceCommandBrokerChecks.Command(snapshot,id);cmd.ActorId=ids[actor];cmd.Waypoints=null;cmd.RouteLegs=legs;return cmd;
        }
        CommandFeedback Apply(CommandEnvelope cmd)
        {
            var q=broker.Submit(ContractJson.Encode(cmd),wall-9);
            Check(q.Stage==FeedbackStage.Queued,"terrain plan reaches native queue: "+q.ReasonCode);
            Check(broker.ApplyNext(wall-8),"terrain plan applied");
            Check(broker.TryTakeFeedback(out var feedback),"terrain receipt available");return feedback!;
        }
        object ShipTask(int i)=>((NodeCanvas.BehaviourTrees.ActionNode)ship._userRoot.outConnections[i].targetNode).task;
        try
        {
            ship._velocityVecInUnity=new UnityEngine.Vector3(1,0,0);
            int heightReads=0;
            SeaPower.TerrainUtils.RouteHeight=p=>{heightReads++;return p.Longitude>=40.05 ? 2 : -1;};
            var course=source.Capture(wall).Observation!;
            var watched=new HashSet<string>{ids[1],ids[2],"not-an-owned-ship"};
            nav.ProjectCourseTerrain(course,wall,watched);
            Check(heightReads==0&&Array.TrueForAll(course.OwnUnits,u=>u.TacticalState?.CourseTerrain==null),"no native terrain work or offshore clearance for an unwatched surface ship");
            watched.Add(ids[0]);nav.ProjectCourseTerrain(course,wall,watched);
            var ahead=course.OwnUnits[0].TacticalState?.CourseTerrain;
            Check(ahead?.Status=="land_ahead"&&ahead.DistanceNauticalMiles is double nmi&&nmi>=2.8&&nmi<=3&&ahead.Intersection?.LongitudeDegrees>=40.05&&
                course.OwnUnits[1].TacticalState?.CourseTerrain==null,"surface velocity projects the first land entry, not a waypoint, heading or sub track");
            var decodedCourse=ContractJson.Decode<ObservationEnvelope>(ContractJson.Encode(course));
            Check(ContractValidation.Observation(decodedCourse,true)==null&&decodedCourse.OwnUnits[0].TacticalState?.CourseTerrain?.Status=="land_ahead","warning crosses the strict observation codec");
            ship._velocityVecInUnity=new UnityEngine.Vector3(-1,0,0);
            course=source.Capture().Observation!;nav.ProjectCourseTerrain(course,wall+1000,watched);
            Check(course.OwnUnits[0].TacticalState?.CourseTerrain?.Status=="clear","reversing course points away from land");
            SeaPower.TerrainUtils.RouteHeight=p=>p.Longitude>40.01?2:p.Longitude<39.99?-10000:-1;
            course=source.Capture().Observation!;nav.ProjectCourseTerrain(course,wall+2000,watched);
            Check(course.OwnUnits[0].TacticalState?.CourseTerrain?.Status=="unknown","a missing sample cannot establish a clear course");
            watched.Clear();int previousReads=heightReads;
            SeaPower.TerrainUtils.RouteHeight=p=>{heightReads++;return -1;};
            course=source.Capture().Observation!;nav.ProjectCourseTerrain(course,wall+3000,watched);
            Check(heightReads==previousReads&&course.OwnUnits[0].TacticalState?.CourseTerrain==null,"leaving the coastal band omits the cached forecast without sampling");
            SeaPower.TerrainUtils.RouteHeight=p=>p.Longitude>40.01?2:p.Longitude<39.99?-10000:-1;
            var request=new ReferenceRequest {RequestId="map",SceneGeneration=course.SceneGeneration,TerrainCenter=Leg(40).Point,TerrainSpacingNmi=1};
            var map=nav.ReadTerrainMap(ContractJson.Decode<ReferenceRequest>(ContractJson.Encode(request)))!;
            for(int i=0;i<14;i++)Check(map.ReadStep()==null,"map work is split over updates");
            var chart=map.ReadStep()!;
            Check((string)chart["status"]! =="ok"&&((string[])chart["rows"]!)[7]=="???????.#######","map keeps water, land and missing terrain distinct");
            var budgeted=nav.ReadTerrainMap(ContractJson.Decode<ReferenceRequest>(ContractJson.Encode(request)))!;
            var fastChart=budgeted.ReadStep(50);
            Check(fastChart!=null&&(string)fastChart["status"]! =="ok"&&((string[])fastChart["rows"]!)[7]=="???????.#######","budgeted terrain read completes multiple rows per frame");
            request.SceneGeneration++;
            Check((string)nav.ReadTerrainMap(request)!.ReadStep()!["status"]! =="terrain_unavailable","map cannot sample another scene");

            SeaPower.TerrainUtils.RouteHeight=p=>p.Longitude>=40.015&&p.Longitude<=40.028 ? 2 : -0.01f;
            var crossing=Plan("land-between-water-points",0,Leg(40.008),Leg(40.04));
            var rejected=Apply(crossing);var hit=rejected.RouteLandIntersection;
            Check(rejected.Stage==FeedbackStage.Rejected&&rejected.ReasonCode=="native_route_crosses_land"&&rejected.TaskId==null&&ship._userRoot.outConnections.Count==0 &&
                hit!=null&&hit.LegNumber==2&&hit.Point.LongitudeDegrees>=40.015&&hit.Point.LongitudeDegrees<40.0152,"first land entry on the second leg, not the endpoint");
            var decoded=ContractJson.Decode<CommandFeedback>(ContractJson.Encode(rejected));
            Check(ContractValidation.Feedback(decoded)==null&&decoded.RouteLandIntersection?.LegNumber==2,"land rejection round-trips on the wire");
            hit!.Point.LongitudeDegrees=0;
            Check(broker.Submit(ContractJson.Encode(crossing),wall-7).RouteLandIntersection!.Point.LongitudeDegrees>=40.015,"replayed rejection preserves detached hit coordinates");

            sub.StateMachine.CurrentState=new SubmarineStates.Loitering();
            var dive=Leg(40.008);dive.DepthFeet=300;
            var subPlan=Apply(Plan("sub-shallow-water",1,dive));
            Check(subPlan.Stage==FeedbackStage.TaskAdmitted&&subPlan.RouteLandIntersection==null,
                "a loitering submarine can queue a native waypoint without treating shallow water as land");
            var subCross=Plan("sub-land",1,Leg(40.04));subCross.TargetTaskId=subPlan.TaskId;
            Check(Apply(subCross).RouteLandIntersection?.LegNumber==1&&sub._userRoot.outConnections.Count==1,"land blocks a sub revision without removing its existing leg");

            int airReads=0;SeaPower.TerrainUtils.RouteHeight=_=>{airReads++;return 2;};
            var airFirst=Apply(Plan("air-over-land",2,Leg(40.04)));
            Check(airFirst.Stage==FeedbackStage.TaskAdmitted&&airReads==0,"aircraft do not query route terrain");
            SeaPower.TerrainUtils.RouteHeight=p=>p.Longitude>=40.022&&p.Longitude<=40.027&&p.Latitude>=30.013&&p.Latitude<=30.019 ? 2 : -1;
            var loop=Plan("land-on-loop-closure",0,Leg(40.008),Leg(40.008,30.03),Leg(40.04,30.03));loop.RouteLoop=true;
            var closure=Apply(loop).RouteLandIntersection;
            Check(closure?.LegNumber==1&&closure.Point.LatitudeDegrees>30.013&&ship._userRoot.outConnections.Count==0,"check loop return to leg one before inserting any tasks");

            SeaPower.TerrainUtils.RouteHeight=_=>-10000f;
            var original=Apply(Plan("unknown-terrain",0,Leg(40.008,30.02),Leg(40.008,30.03)));
            Check(original.Stage==FeedbackStage.TaskAdmitted&&original.RouteLandIntersection==null,"unavailable terrain leaves admission and receipt unchanged");
            var active=(SeaPower.GoToWaypointTask)ShipTask(0);var suffix=ShipTask(1);
            active.status=NodeCanvas.Framework.Status.Running;ship.CommandPosition=active._waypointGeoPos.value;
            SeaPower.TerrainUtils.RouteHeight=p=>p.Latitude>=30.018&&p.Longitude>=40.015&&p.Longitude<=40.028 ? 2 : -1;
            var revise=Plan("land-after-active-leg",0,Leg(40.04,30.02));revise.TargetTaskId=original.TaskId;
            var refusal=Apply(revise);
            Check(refusal.RouteLandIntersection?.Point.LatitudeDegrees>30.019&&ship._userRoot.outConnections.Count==2&&
                ReferenceEquals(ShipTask(0),active)&&ReferenceEquals(ShipTask(1),suffix),"revision checks from active destination and preserves the exact old queue on rejection");

            // Immediate route replacement checks land from the ship's current position (30,40), not the old active leg (30.02,40.008).
            var directBlocked=Plan("replace-active-land",0,Leg(40.025,30.04));directBlocked.TargetTaskId=original.TaskId;directBlocked.ReplaceActiveLeg=true;
            Check(Apply(directBlocked).ReasonCode=="native_route_crosses_land"&&ship._userRoot.outConnections.Count==2&&
                ReferenceEquals(ShipTask(0),active)&&ReferenceEquals(ShipTask(1),suffix),"immediate replacement preserves running route when new leg crosses land");
            // Immediate replacement swaps the running leg and suffix atomically under the same route ID even when steering drifted,
            // and passes south of the Lat>=30.018 barrier that blocked suffix revision from the old active leg.
            ship.CommandPosition=new SeaPower.GeoPosition(30.01,40.004);
            var immediate=Plan("replace-active-now",0,Leg(40.04,30.02));immediate.TargetTaskId=original.TaskId;immediate.ReplaceActiveLeg=true;
            var replaced=Apply(immediate);
            Check(replaced.Stage==FeedbackStage.TaskAdmitted&&replaced.ReasonCode=="native_route_replaced"&&replaced.TaskId==original.TaskId&&
                ship._userRoot.outConnections.Count==1&&!ReferenceEquals(ShipTask(0),active)&&
                ((SeaPower.GoToWaypointTask)ShipTask(0))._waypointGeoPos.value.Longitude==40.04,
                "immediate replacement atomically replaces running leg and suffix from current ship position even if steering drifted");

            var owned=ShipTask(0);
            var scenario=new SeaPower.GoToWaypointTask {_baseObject=ship};
            scenario._waypointGeoPos.value=new SeaPower.GeoPosition(30.02,40.04);
            scenario.status=NodeCanvas.Framework.Status.Running;
            ship._userRoot.AddTaskNow(scenario);ship.CommandPosition=scenario._waypointGeoPos.value;
            SeaPower.TerrainUtils.RouteHeight=_=>-1;
            var replaceAll=Plan("replace-including-active-scenario",0,Leg(40.008,30.02));
            replaceAll.TargetTaskId=replaced.TaskId;replaceAll.ReplaceActiveLeg=true;
            Check(Apply(replaceAll).Stage==FeedbackStage.TaskAdmitted && ship._userRoot.outConnections.Count==1 &&
                !ReferenceEquals(ShipTask(0),owned) && !ReferenceEquals(ShipTask(0),scenario),
                "immediate reroute replaces both active scenario waypoints and prior commander legs");

            // Replacing a terminal hold_station: true leg also succeeds immediately.
            var hold=Plan("air-hold",2,new NativeRouteLeg{Relative=new RelativeWaypoint{ReferenceActorId=ids[0],BearingDegrees=90,DistanceNauticalMiles=5,RotateWithReference=true,HoldStation=true}});
            hold.TargetTaskId=airFirst.TaskId;hold.ReplaceActiveLeg=true;
            var holdReceipt=Apply(hold);
            Check(holdReceipt.Stage==FeedbackStage.TaskAdmitted&&holdReceipt.ReasonCode=="native_route_replaced","aircraft replaces route with relative hold_station leg");
            var holdTask=(SeaPower.GoToRelativePoint)((NodeCanvas.BehaviourTrees.ActionNode)air._userRoot.outConnections[0].targetNode).task;
            holdTask.status=NodeCanvas.Framework.Status.Running;holdTask.targetPosition.value=new SeaPower.GeoPosition(30,40.05);air.CommandPosition=holdTask.targetPosition.value;
            nav.ObserveRelativeWaypointCommand(holdTask,starting:false);
            var breakHold=Plan("air-break-hold",2,Leg(40.04,30.05));breakHold.TargetTaskId=holdReceipt.TaskId;breakHold.ReplaceActiveLeg=true;
            var broke=Apply(breakHold);
            Check(broke.Stage==FeedbackStage.TaskAdmitted&&broke.ReasonCode=="native_route_replaced"&&air._userRoot.outConnections.Count==1&&
                ((NodeCanvas.BehaviourTrees.ActionNode)air._userRoot.outConnections[0].targetNode).task is SeaPower.GoToWaypointTask,
                "immediate replacement can break out of an active hold_station: true leg");

            // Interrupted relative leg with UniRx-drifted targetPosition cleans up without deadlock.
            ObservationEnvelope Grab(){var snap=source.Capture(wall).Observation!;nav.ProjectCapabilities(snap);broker.Retain(snap,wall);wall+=10;return snap;}
            var wingGroup=new SeaPower.UnitFormation();wingGroup.AddUnit(air,true);
            var wingmate=new SeaPower.Aircraft();wingGroup.AddUnit(wingmate,false);
            world._taskforceUnits.Add(wingmate);
            var sWing=Grab();
            var driftHold=SurfaceCommandBrokerChecks.Command(sWing,"air-drift-hold");
            driftHold.ActorId=ids[2];driftHold.Waypoints=null;driftHold.TargetTaskId=broke.TaskId;driftHold.ReplaceActiveLeg=true;
            driftHold.MovementScope=MovementScope.Formation;driftHold.FormationRoster=new[]{ids[2],sWing.OwnUnits[^1].ActorId};
            driftHold.RouteLegs=new[]{new NativeRouteLeg{Relative=new RelativeWaypoint{ReferenceActorId=ids[0],BearingDegrees=90,DistanceNauticalMiles=5,RotateWithReference=true,HoldStation=true}}};
            var driftReceipt=Apply(driftHold);
            Check(driftReceipt.Stage==FeedbackStage.TaskAdmitted,"formation relative hold admitted");
            var driftTask=(SeaPower.GoToRelativePoint)((NodeCanvas.BehaviourTrees.ActionNode)air._userRoot.outConnections[0].targetNode).task;
            driftTask.status=NodeCanvas.Framework.Status.Running;
            driftTask.targetPosition.value=new SeaPower.GeoPosition(30,40.04);
            Check(nav.AllowPlannedWaypointUpdate(driftTask),"relative update is unblocked before the native write");
            driftTask.targetPosition.value=new SeaPower.GeoPosition(30,40.05);
            air.CommandPosition=driftTask.targetPosition.value;
            nav.ObserveRelativeWaypointCommand(driftTask,starting:false);
            // New wingman joins formation while anchor drifts targetPosition ahead of frozen CommandPosition.
            var third=new SeaPower.Aircraft();wingGroup.AddUnit(third,false);world._taskforceUnits.Add(third);
            driftTask.targetPosition.value=new SeaPower.GeoPosition(30,40.08);
            Check(!nav.AllowPlannedWaypointUpdate(driftTask),"newcomer interrupts formation relative hold");
            air.CommandPosition=driftTask.targetPosition.value;
            Check(broker.PollNative()&&broker.TryTakeFeedback(out var driftStop)&&driftStop!.Stage==FeedbackStage.Interrupted&&
                driftStop.ReasonCode=="native_route_interrupted_exact_tasks_released"&&air._userRoot.outConnections.Count==0&&
                air.CommandPosition.Equals(driftTask.targetPosition.value),"automatic retirement releases the interrupted leg and preserves newer steering");

            // Transient cleanup failure (e.g. DeleteNoop) reports unconfirmed cleanup once without permanently bricking retries.
            var s3=Grab();var roster3=new[]{ids[2],s3.OwnUnits[^2].ActorId,s3.OwnUnits[^1].ActorId};
            var stuckPlan=SurfaceCommandBrokerChecks.Command(s3,"air-transient-stuck");
            stuckPlan.ActorId=ids[2];stuckPlan.Waypoints=null;stuckPlan.MovementScope=MovementScope.Formation;stuckPlan.FormationRoster=roster3;
            stuckPlan.RouteLegs=new[]{Leg(40.04,30.05)};
            var stuckReceipt=Apply(stuckPlan);Check(stuckReceipt.Stage==FeedbackStage.TaskAdmitted,"three-ship formation route admitted");
            var stuckTask=(SeaPower.GoToWaypointTask)((NodeCanvas.BehaviourTrees.ActionNode)air._userRoot.outConnections[0].targetNode).task;
            stuckTask.status=NodeCanvas.Framework.Status.Running;
            air._userRoot.DeleteNoop=true; // Simulate transient deletion failure.
            var fourth=new SeaPower.Aircraft();wingGroup.AddUnit(fourth,false);world._taskforceUnits.Add(fourth);
            Check(!nav.AllowPlannedWaypointUpdate(stuckTask),"fourth aircraft interrupts route");
            Check(broker.PollNative()&&broker.TryTakeFeedback(out var unconfirmed)&&unconfirmed!.ReasonCode=="native_interruption_cleanup_unconfirmed",
                "failed deletion reports unconfirmed cleanup once");
            air._userRoot.DeleteNoop=false; // Deletion succeeds on retry via full replace.
            broker.PollNative();
            var s4=Grab();var roster4=new[]{ids[2],s4.OwnUnits[^3].ActorId,s4.OwnUnits[^2].ActorId,s4.OwnUnits[^1].ActorId};
            var recover=SurfaceCommandBrokerChecks.Command(s4,"air-recover-interrupted");
            recover.ActorId=ids[2];recover.Waypoints=null;recover.TargetTaskId=stuckReceipt.TaskId;recover.ReplaceActiveLeg=true;
            recover.MovementScope=MovementScope.Formation;recover.FormationRoster=roster4;recover.RouteLegs=new[]{Leg(40.04,30.06)};
            var recovered=Apply(recover);
            Check(recovered.Stage==FeedbackStage.TaskAdmitted&&recovered.ReasonCode=="native_route_replaced"&&air._userRoot.outConnections.Count==1,
                "full replacement recovers an interrupted route once removable: "+recovered.ReasonCode);

            var lostTask=(SeaPower.GoToWaypointTask)((NodeCanvas.BehaviourTrees.ActionNode)air._userRoot.outConnections[0].targetNode).task;
            lostTask.status=NodeCanvas.Framework.Status.Running;
            air._userRoot.DeleteNoop=true;air._playerCommandOverride=true;
            Check(broker.PollNative()&&broker.TryTakeFeedback(out var unresolved)&&unresolved!.ReasonCode=="native_interruption_cleanup_unconfirmed",
                "failed deletion reports unconfirmed cleanup while the owned task is still present");
            int deletesBeforeAbsence=air._userRoot.DeleteCalls;
            air._userRoot.DeleteNoop=false;air._userRoot.outConnections.Clear();air.CommandPosition=null;air._playerCommandOverride=false;
            Check(!broker.PollNative()&&!broker.TryTakeFeedback(out _)&&nav.Inspect(ids[2]).TaskId==""&&air._userRoot.DeleteCalls==deletesBeforeAbsence,
                "the broker retires a proven-absent interrupted route without retrying deletion or emitting another interruption");
            var afterAbsence=Grab();
            Check(afterAbsence.OwnUnits[2].Navigation.Availability==Availability.Eligible,
                "a fresh route can be planned after the old native tasks disappear");

            // Opposing-side submarine Sprint/Drift and formation CAP follower states admit commander routes.
            var sprintSub=new SeaPower.Submarine();sprintSub.StateMachine.CurrentState=new SubmarineStates.Sprint();
            world._taskforceUnits.Add(sprintSub);
            var capFollower=new SeaPower.Aircraft();var cvGroup=new SeaPower.UnitFormation();
            cvGroup.AddUnit(ship,true);cvGroup.AddUnit(capFollower,false);
            capFollower.StateMachine.CurrentState=new AircraftStates.CAP();
            world._taskforceUnits.Add(capFollower);
            var sStates=Grab();
            var sprintObs=sStates.OwnUnits[^2];
            Check(sprintObs.Navigation.Availability==Availability.Eligible,"submarine Sprint state admits commander navigation");
            var sprintMove=SurfaceCommandBrokerChecks.Command(sStates,"sub-sprint-route");
            sprintMove.ActorId=sprintObs.ActorId;sprintMove.Waypoints=null;sprintMove.RouteLegs=new[]{Leg(40.008,30.01)};
            Check(Apply(sprintMove).Stage==FeedbackStage.TaskAdmitted,"submarine in Sprint accepts a commander route");
            var capObs=sStates.OwnUnits[^1];
            Check(capObs.Navigation.Availability==Availability.Eligible,"formation follower in CAP state admits commander navigation");
            var capMove=SurfaceCommandBrokerChecks.Command(sStates,"cap-follower-route");
            capMove.ActorId=capObs.ActorId;capMove.Waypoints=null;capMove.FormationRoster=new[]{ids[0],capObs.ActorId};capMove.RouteLegs=new[]{Leg(40.04,30.07)};
            var capReceipt=Apply(capMove);
            Check(capReceipt.Stage==FeedbackStage.TaskAdmitted&&cvGroup.GetStationForUnit(capFollower)!.UnitActsIndependently.Value,
                "routing a CAP follower detaches it for independent maneuver: "+capReceipt.ReasonCode);
            var capLeader=new SeaPower.Aircraft();var patrol=new SeaPower.UnitFormation();patrol.AddUnit(capLeader,true);
            capLeader.StateMachine.CurrentState=new AircraftStates.CAP();world._taskforceUnits.Add(capLeader);
            Check(Grab().OwnUnits[^1].Navigation.Availability==Availability.Unavailable,
                "the follower exception does not admit a CAP leader that cannot leave station through independent maneuver");
        }
        finally {SeaPower.TerrainUtils.RouteHeight=null;}
    }

    private static void RecoveryAndFormation()
    {
        var world=PlayerObservationChecks.World();world._taskforceUnits.Clear();
        var cap=new SeaPower.Aircraft();cap.StateMachine.CurrentState=new AircraftStates.Loitering();
        cap._obp._aerialRefuelingEquipment=new SeaPower.AerialRefuelingEquipment{CanReceive=true};
        var tanker=new SeaPower.Aircraft();tanker._obp._aerialRefuelingEquipment=new SeaPower.AerialRefuelingEquipment{CanTanker=true};
        var tankerSupply=new SeaPower.SupplySystem{IsAerialRefuelSystem=true,FuelCargoCurrent=6000,FuelCargoCapacity=10000};
        tanker._obp._supplySystems.Add(tankerSupply);
        var wingReceiver=new SeaPower.Aircraft();wingReceiver._obp._aerialRefuelingEquipment=new SeaPower.AerialRefuelingEquipment{CanReceive=true};
        var a=new SeaPower.Vessel();var b=new SeaPower.Vessel();var c=new SeaPower.Vessel();var d=new SeaPower.Vessel();
        var g=new SeaPower.UnitFormation();g.AddUnit(a,true);g.AddUnit(b,false);
        var h=new SeaPower.UnitFormation();h.AddUnit(c,true);
        var units=new SeaPower.ObjectBase[]{cap,tanker,a,b,c,d,wingReceiver};
        foreach(var x in units)world._taskforceUnits.Add(x);
        var game=Assembly.GetExecutingAssembly();var source=new NativePlayerObservationSource(game,"new-route-ops",allowSurfaceCommands:true,
            surfaceEngagementMode:NativeSurfaceEngagement.PlatformMode,companionIdentity:new CompanionMatchIdentity());
        var nav=new NativeSurfaceNavigation(game,source,true);var controls=new NativePlatformControls(game,source);
        Check(nav.TrySelectOwnedPlatform(source.Capture().Observation!,(_,_)=>true),"new profile armed");
        var stores=new NativeSurfaceEngagement(game,source);var broker=new SurfaceCommandBroker(nav,stores,controls:controls);long wall=1000;
        ObservationEnvelope Grab()
        {
            var s=source.Capture(wall).Observation!;controls.ProjectCapabilities(s);nav.ProjectCapabilities(s);stores.ProjectCapabilities(s);
            for(int i=0;i<units.Length && i<s.OwnUnits.Length;i++) if(s.OwnUnits[i].Kind==UnitKind.Aircraft)
            {
                var st=s.OwnUnits[i].TacticalState??(s.OwnUnits[i].TacticalState=new UnitTacticalState());
                st.CanTanker=nav.CanTanker(units[i]);st.CanReceiveFuel=nav.CanReceiveFuel(units[i]);
                st.Refuel=nav.ReceiverRefuelStatus(units[i]);st.Tanker=nav.TankerStatus(units[i]);
            }
            broker.Retain(s,wall);wall+=10;return s;
        }
        CommandFeedback Apply(CommandEnvelope x){var q=broker.Submit(ContractJson.Encode(x),wall-9);if(q.Stage==FeedbackStage.Rejected)return q;
            Check(broker.ApplyNext(wall-8)&&broker.TryTakeFeedback(out _),"command crosses broker");return broker.Submit(ContractJson.Encode(x),wall-7);}
        var row=Grab();var ids=Array.ConvertAll(row.OwnUnits,u=>u.ActorId);
        var p=new GeoPoint{LatitudeDegrees=41,LongitudeDegrees=20};var q=new GeoPoint{LatitudeDegrees=42,LongitudeDegrees=20};
        var loop=SurfaceCommandBrokerChecks.Command(row,"cap-loop");loop.Waypoints=null;loop.RouteLoop=true;loop.RouteLegs=new[]{new NativeRouteLeg{Point=p},new NativeRouteLeg{Point=q}};
        var receipt=Apply(loop);Check(receipt.Stage==FeedbackStage.TaskAdmitted&&cap.CommandPosition?.Latitude==41,"loitering CAP receives stock command position");
        cap.StateMachine.CurrentState=new VesselStates.Default();
        foreach(var link in cap._userRoot.outConnections)nav.ObservePlannedWaypointFinish(((NodeCanvas.BehaviourTrees.ActionNode)link.targetNode).task,true);
        cap._userRoot.outConnections.Clear();cap.CommandPosition=null;
        Check(broker.PollNative()&&cap._userRoot.outConnections.Count==2&&nav.Inspect(ids[0]).TaskId==receipt.TaskId,"verified circuit repeats under same ID");
        row=Grab();var replace=SurfaceCommandBrokerChecks.Command(row,"cap-refuel");replace.Waypoints=null;replace.TargetTaskId=receipt.TaskId;
        replace.RouteLegs=new[]{new NativeRouteLeg{Point=p,Finish="refuel",TankerId=ids[1]}};
        Check(Apply(replace).Stage==FeedbackStage.TaskAdmitted&&cap._userRoot.outConnections.Count==1,"replace the loop with a tanker rendezvous");
        var task=((NodeCanvas.BehaviourTrees.ActionNode)cap._userRoot.outConnections[0].targetNode).task;
        Check(nav.PlannedCompletionActions(task,false)==null,"pending refuel is not a completion action");
        nav.ObservePlannedWaypointFinish(task,true);
        Check(nav.FinishPlannedRefuel(task)&&cap.CurrentOrder.Value?.OrderType==SeaPower.Order.Type.Refuel&&
            cap._userRoot.outConnections.Count==0&&
            string.Join(",",nav.PlannedCompletionActions(task,true)!)=="refuel"&&!nav.FinishPlannedRefuel(task),"waypoint reports stock refuel and deletes the completed leg so it is not stranded behind RefuelTask");
        Check(broker.PollNative()&&broker.TryTakeFeedback(out var refuelRouteDone)&&refuelRouteDone!.ReasonCode=="native_route_finished_not_effect_proof",
            "planned refuel route retires cleanly on arrival");
        wingReceiver.setOrder(SeaPower.Order.Type.Refuel,tanker,false);
        tankerSupply._aerialRefuelReceivers.Add(wingReceiver);tankerSupply._aerialRefuelReceivers.Add(cap);
        tankerSupply._activeAerialRefuelReceiver=wingReceiver;
        row=Grab();
        Check(ContractValidation.Observation(row,forModelInput:true)==null,"refuel and tanker telemetry passes contract validation");
        var capView=row.OwnUnits[0];var tankerView=row.OwnUnits[1];var wingView=row.OwnUnits[6];
        Check(capView.PlatformControls?.Activity=="Refueling"&&capView.TacticalState?.Refuel is {Phase:"queued",QueuePosition:2} capRefuel&&
            capRefuel.TankerId==ids[1]&&capRefuel.ActiveReceiverId==ids[6],"queued receiver reports Refueling activity, queue position, and active receiver ahead of it");
        Check(wingView.PlatformControls?.Activity=="Refueling"&&wingView.TacticalState?.Refuel is {Phase:"active",QueuePosition:1,ActiveReceiverId:null} wingRefuel&&
            wingRefuel.TankerId==ids[1],"active receiver reports Refueling activity and active phase");
        Check(tankerView.TacticalState?.Tanker is {CanRefuel:true,FuelCargoPercent:60} tankerState&&
            tankerState.ActiveReceiverId==ids[6]&&string.Join(",",tankerState.QueueActorIds!)==ids[6]+","+ids[0],
            "tanker reports cargo fuel percent, active receiver, and ordered queue");
        tankerSupply._aerialRefuelReceivers.Clear();tankerSupply._activeAerialRefuelReceiver=null;
        wingReceiver.CurrentOrder.Value=new SeaPower.Order();
        CommandEnvelope Change(string id,string setting,int actor,int leader,string[]? origin,string[] target)
        {
            var cmd=SurfaceCommandBrokerChecks.Command(row,id);cmd.ActorId=ids[actor];cmd.Kind=CommandKind.SetPlatformSetting;cmd.Waypoints=null;
            cmd.NavigationPolicy=NavigationPolicy.Unspecified;cmd.SettingId=setting;cmd.SettingValue="start";cmd.FormationRoster=origin;
            cmd.TargetActorId=ids[leader];cmd.TargetFormationRoster=target;return cmd;
        }
        cap.CurrentOrder.Value=new SeaPower.Order();tankerSupply.FuelCargoCurrent=0;row=Grab();
        Check(row.OwnUnits[1].TacticalState?.Tanker is {CanRefuel:false,FuelCargoPercent:0},"empty tanker reports zero cargo and can_refuel false");
        var emptyRefuel=Change("empty-refuel","refuel-aircraft",0,1,null,Array.Empty<string>());emptyRefuel.TargetFormationRoster=null;
        Check(Apply(emptyRefuel) is {Stage:FeedbackStage.Rejected,ReasonCode:"tanker_out_of_fuel"},"refuel rejects an empty tanker");
        tankerSupply.FuelCargoCurrent=6000;row=Grab();
        var lateRefuel=Change("late-refuel","refuel-aircraft",0,1,null,Array.Empty<string>());lateRefuel.TargetFormationRoster=null;
        Check(broker.Submit(ContractJson.Encode(lateRefuel),wall-9).Stage==FeedbackStage.Queued,"refuel queued before bingo");
        cap.StateMachine.CurrentState=new AircraftStates.BingoFuel();cap.IsControllable=false;
        cap.CurrentOrder.Value!.OrderType=SeaPower.Order.Type.ReturnToBase;
        Check(nav.CanReceiveFuel(cap)&&broker.ApplyNext(wall-8)&&broker.TryTakeFeedback(out var late)&&late!.Stage==FeedbackStage.Rejected&&
            late.ReasonCode=="receiver_in_bingo_recovery"&&cap.CurrentOrder.Value.OrderType==SeaPower.Order.Type.ReturnToBase,
            "bingo after the snapshot leaves the fitted receiver's native recovery untouched and reports the reason");
        var join=Change("join","join-formation",5,4,null,new[]{ids[4]});Check(Apply(join).Stage==FeedbackStage.Completed&&d.Formation==h,"independent unit joins destination");
        var merge=Change("merge","merge-formation",4,2,new[]{ids[4],ids[5]},new[]{ids[2],ids[3]});
        Check(Apply(merge).Stage==FeedbackStage.Completed&&c.Formation==g&&d.Formation==g,"stock merge moves both source members");
        var detach=Change("detach-leader","detach-formation",2,2,new[]{ids[2],ids[3],ids[4],ids[5]},Array.Empty<string>());
        detach.TargetActorId=null;detach.TargetFormationRoster=null;
        Check(Apply(detach).Stage==FeedbackStage.Completed&&a.Formation==null&&g.LeaderStation?.UnitObject==b,"leader can detach, leaving a native successor");

        // Route parity: AEW orbit / MoveToEngage admit routes; no-op false on unfitted waypoint sensors is ignored;
        // return-to-base supports explicit alternate friendly deck and auto-fallback when home base is destroyed.
        var aew=new SeaPower.Aircraft {ActiveSonarFitted=false};aew.StateMachine.CurrentState=new AircraftStates.AirborneEarlyWarningOrbit();
        var harm=new SeaPower.Ammunition();harm._ap._type=SeaPower.Ammunition.Type.Missile;harm._ap._guidanceType=SeaPower.AmmunitionParameters.GuidanceType.AntiRadiationHoming;
        aew.AmmunitionNameToAmmunitionDictionary.Add("agm88",harm);aew.AmmunitionAmountDictionary.Add("agm88",2);
        var samTrack=(SeaPower.Vehicle)world.PlottingTable.Vehicles[0]!;var samTarget=new SeaPower.LandUnit {Owned=false};
        samTrack.AllowExecutionTargetRead=true;samTrack.ExecutionTarget=samTarget;
        var homeDeck=new SeaPower.Vessel();homeDeck._obp._flightDeck=new SeaPower.DeckQueueFixture();
        var altDeck=new SeaPower.Vessel();altDeck._obp._flightDeck=new SeaPower.DeckQueueFixture();
        aew.HomeBase=homeDeck;
        world._taskforceUnits.Add(aew);world._taskforceUnits.Add(homeDeck);world._taskforceUnits.Add(altDeck);
        var pControls=new NativePlatformControls(game,source);var companion=new NativeCompanionOrders(game,source);pControls.Companion=companion;
        var eng2=new NativeSurfaceEngagement(game,source);
        var pBroker=new SurfaceCommandBroker(nav,eng2,controls:pControls);
        ObservationEnvelope Snap2()
        {
            var r=source.Capture(wall).Observation!;pControls.ProjectCapabilities(r);nav.ProjectCapabilities(r);eng2.ProjectCapabilities(r);companion.Project(r,nav);pBroker.Retain(r,wall);wall+=10;return r;
        }
        CommandFeedback Send2(CommandEnvelope cmd)
        {
            var q=pBroker.Submit(ContractJson.Encode(cmd),wall-9);if(q.Stage==FeedbackStage.Rejected)return q;
            Check(pBroker.ApplyNext(wall-8),"apply parity route command");pBroker.TryTakeFeedback(out var fb);return fb!;
        }
        var r2=Snap2();
        string aewId=r2.OwnUnits[^3].ActorId,altId=r2.OwnUnits[^1].ActorId;
        string harmId=r2.OwnUnits[^3].SurfaceWeapons!.Entries[0].WeaponId;
        Check(r2.OwnUnits[^3].Navigation.Availability==Availability.Eligible,"AEW orbit aircraft admits commander routes");
        var aewRoute=SurfaceCommandBrokerChecks.Command(r2,"aew-plan");aewRoute.ActorId=aewId;aewRoute.Waypoints=null;
        aewRoute.RouteLegs=new[]{new NativeRouteLeg {Point=new GeoPoint{LatitudeDegrees=40.1,LongitudeDegrees=30.1},ActiveSonar=false}};
        Check(Send2(aewRoute).Stage==FeedbackStage.TaskAdmitted&&aew.CommandPosition!=null,"no-op false on unfitted sensor accepted and AEW orbit publishes CommandPosition");
        var badSensor=SurfaceCommandBrokerChecks.Command(Snap2(),"aew-bad-sensor");badSensor.ActorId=aewId;badSensor.Waypoints=null;
        badSensor.TargetTaskId=nav.Inspect(aewId).TaskId;badSensor.ReplaceActiveLeg=true;
        badSensor.RouteLegs=new[]{new NativeRouteLeg {Point=new GeoPoint{LatitudeDegrees=40.2,LongitudeDegrees=30.2},ActiveSonar=true}};
        Check(Send2(badSensor).ReasonCode=="native_route_setting_not_fitted","turning ON an unfitted waypoint sensor still rejects");
        // SEAD AntiRadiationHoming attack waypoint succeeds via fallback even when SetAttackAtWaypointTask rejects due to current ESM distance.
        aew.RefuseAttackTask=true;
        var seadPlan=SurfaceCommandBrokerChecks.Command(Snap2(),"sead-plan");seadPlan.ActorId=aewId;seadPlan.Waypoints=null;
        seadPlan.TargetTaskId=nav.Inspect(aewId).TaskId;seadPlan.ReplaceActiveLeg=true;
        seadPlan.RouteLegs=new[]{new NativeRouteLeg {Point=new GeoPoint{LatitudeDegrees=40.3,LongitudeDegrees=30.3},Attack=new NativeWaypointAttack {TrackId=r2.Contacts[0].TrackId,WeaponId=harmId,Rounds=2}}};
        var seadFb=Send2(seadPlan);
        Check(seadFb.Stage==FeedbackStage.TaskAdmitted&&aew._userRoot.outConnections.Count==1&&
            ((NodeCanvas.BehaviourTrees.ActionNode)aew._userRoot.outConnections[0].targetNode).task is SeaPower.AttackAtWaypoint seadTask&&
            ReferenceEquals(seadTask._targetObject,samTarget)&&seadTask._ammunitionName=="agm88"&&seadTask._salvo==2,
            "SEAD AntiRadiationHoming attack waypoint succeeds via fallback: "+seadFb.ReasonCode);
        // Genuinely incompatible weapon returns weapon_incompatible_with_target.
        samTarget.RangeCompatible=false;
        var badTarget=SurfaceCommandBrokerChecks.Command(Snap2(),"bad-target-plan");badTarget.ActorId=aewId;badTarget.Waypoints=null;
        badTarget.TargetTaskId=nav.Inspect(aewId).TaskId;badTarget.ReplaceActiveLeg=true;
        badTarget.RouteLegs=new[]{new NativeRouteLeg {Point=new GeoPoint{LatitudeDegrees=40.4,LongitudeDegrees=30.4},Attack=new NativeWaypointAttack {TrackId=r2.Contacts[0].TrackId,WeaponId=harmId,Rounds=1}}};
        var badTargetFb=Send2(badTarget);
        Check(badTargetFb.Stage==FeedbackStage.Rejected&&badTargetFb.RouteAdmissionFailure?.Detail=="weapon_incompatible_with_target",
            "genuinely incompatible weapon reports weapon_incompatible_with_target: "+badTargetFb.RouteAdmissionFailure?.Detail);
        aew.RefuseAttackTask=false;samTarget.RangeCompatible=true;
        // Inoperable weapon mount rejects attack waypoint admission with route_weapon_unavailable.
        var deadMount=new SeaPower.WeaponSystem();deadMount.Inoperable.Value=true;
        aew._ammunitionToWeaponSystemsDictionary["agm88"]=new System.Collections.Generic.List<SeaPower.WeaponSystem>{deadMount};
        var deadMountPlan=SurfaceCommandBrokerChecks.Command(Snap2(),"dead-mount-plan");deadMountPlan.ActorId=aewId;deadMountPlan.Waypoints=null;
        deadMountPlan.TargetTaskId=nav.Inspect(aewId).TaskId;deadMountPlan.ReplaceActiveLeg=true;
        deadMountPlan.RouteLegs=new[]{new NativeRouteLeg {Point=new GeoPoint{LatitudeDegrees=40.45,LongitudeDegrees=30.45},Attack=new NativeWaypointAttack {TrackId=r2.Contacts[0].TrackId,WeaponId=harmId,Rounds=1}}};
        Check(Send2(deadMountPlan).ReasonCode=="route_weapon_unavailable","inoperable weapon mount rejects attack waypoint admission");
        aew._ammunitionToWeaponSystemsDictionary.Clear();
        // MoveToEngage also admits replacing the active route (previously failed with native_active_leg_not_editable).
        aew.StateMachine.CurrentState=new AircraftStates.MoveToEngage();
        var mtePlan=SurfaceCommandBrokerChecks.Command(Snap2(),"mte-plan");mtePlan.ActorId=aewId;mtePlan.Waypoints=null;
        mtePlan.TargetTaskId=nav.Inspect(aewId).TaskId;mtePlan.ReplaceActiveLeg=true;
        mtePlan.RouteLegs=new[]{new NativeRouteLeg {Point=new GeoPoint{LatitudeDegrees=40.5,LongitudeDegrees=30.5}}};
        Check(Send2(mtePlan).Stage==FeedbackStage.TaskAdmitted,"MoveToEngage aircraft admits replacing active route");
        // Explicit RTB with current home base actor_id succeeds even though native CanAcceptAircraft rejects same-base rebase.
        // Stock RTB (setting_value "start") preserves combat/afterburner speed by default.
        string homeId=r2.OwnUnits[^2].ActorId;
        aew._telegraph=5;aew.Speed.CommandSpeedInKnots=1034;
        var rtbHome=SurfaceCommandBrokerChecks.Command(Snap2(),"rtb-home");rtbHome.ActorId=aewId;rtbHome.Kind=CommandKind.SetPlatformSetting;rtbHome.Waypoints=null;
        rtbHome.NavigationPolicy=NavigationPolicy.Unspecified;rtbHome.SettingId="return-to-base";rtbHome.SettingValue="start";rtbHome.TargetActorId=homeId;
        Check(Send2(rtbHome).Stage==FeedbackStage.Completed&&ReferenceEquals(aew.HomeBase,homeDeck)&&ReferenceEquals(aew.CurrentOrder.Value?.Target,homeDeck)&&
            aew._telegraph==5&&aew.Speed.CommandSpeedInKnots==1034,
            "default return-to-base preserves stock speed while succeeding with explicit home base_actor_id");
        aew.CurrentOrder.Value=new SeaPower.Order();
        // Optional cruise RTB (setting_value "cruise") resets fixed-wing throttle to Cruise telegraph (3).
        var rtbAlt=SurfaceCommandBrokerChecks.Command(Snap2(),"rtb-alt");rtbAlt.ActorId=aewId;rtbAlt.Kind=CommandKind.SetPlatformSetting;rtbAlt.Waypoints=null;
        rtbAlt.NavigationPolicy=NavigationPolicy.Unspecified;rtbAlt.SettingId="return-to-base";rtbAlt.SettingValue="cruise";rtbAlt.TargetActorId=altId;
        Check(Send2(rtbAlt).Stage==FeedbackStage.Completed&&ReferenceEquals(aew.HomeBase,altDeck)&&ReferenceEquals(aew.CurrentOrder.Value?.Target,altDeck)&&
            aew._telegraph==3,
            "return-to-base with cruise option rebases and resets fixed-wing throttle to cruise telegraph");
        // When home base is destroyed, default RTB falls back to an undamaged compatible deck.
        aew.CurrentOrder.Value=new SeaPower.Order();aew.HomeBase=homeDeck;homeDeck.IsDestroyed=true;
        var r3=Snap2();
        Check(Array.IndexOf(r3.OwnUnits[^3].TacticalState?.NativeActions??Array.Empty<string>(),"return_to_base")>=0,
            "return_to_base remains advertised via alternate deck when home base is destroyed");
        var rtbFallback=SurfaceCommandBrokerChecks.Command(r3,"rtb-fallback");rtbFallback.ActorId=aewId;rtbFallback.Kind=CommandKind.SetPlatformSetting;rtbFallback.Waypoints=null;
        rtbFallback.NavigationPolicy=NavigationPolicy.Unspecified;rtbFallback.SettingId="return-to-base";rtbFallback.SettingValue="start";
        Check(Send2(rtbFallback).Stage==FeedbackStage.Completed&&ReferenceEquals(aew.HomeBase,altDeck)&&ReferenceEquals(aew.CurrentOrder.Value?.Target,altDeck),
            "default return-to-base falls back to live alternate deck when home base is destroyed");
        // Destroyed+despawned aircraft with an active native route retires cleanly via PollNative and TryStop.
        aew.CurrentOrder.Value=new SeaPower.Order();
        var activeRoute=SurfaceCommandBrokerChecks.Command(Snap2(),"active-route-destroyed");activeRoute.ActorId=aewId;activeRoute.Waypoints=null;
        activeRoute.TargetTaskId=nav.Inspect(aewId).TaskId;activeRoute.ReplaceActiveLeg=true;
        activeRoute.RouteLegs=new[]{new NativeRouteLeg {Point=new GeoPoint{LatitudeDegrees=40.6,LongitudeDegrees=30.6}}};
        Check(Send2(activeRoute).Stage==FeedbackStage.TaskAdmitted,"route admitted before aircraft loss");
        aew.IsDestroyed=true;world._taskforceUnits.Remove(aew);
        Check(pBroker.PollNative() && pBroker.TryTakeFeedback(out var routeDeadFb) && routeDeadFb!.Stage==FeedbackStage.Interrupted &&
            routeDeadFb.ReasonCode=="actor_destroyed","destroyed+despawned aircraft route retires with actor_destroyed");
        Check(pBroker.TryStop(out _),"TryStop confirms cleanup after destroyed aircraft route retirement");
    }
}
