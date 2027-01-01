using System;
using System.Collections.Generic;
using System.Reflection;
using SeaPowerAi.Adapter.Core;
using SeaPowerAi.Contracts;

namespace SeaPowerAi.Experiment.Tests
{
    public static class NativeFlightDeckQueueChecks
    {
        private static void Check(bool value,string label) {if (!value) throw new Exception("Flight deck: "+label);}

        public static void Run()
        {
            RecoveryReceipts();
            var deck=new SeaPower.DeckQueueFixture();var other=new SeaPower.DeckQueueFixture();
            var plane=new SeaPower.VehicleTypeOnBoard("plane","Stock aircraft",2,4);
            plane.Loadouts.Add(new SeaPower.Loadout {DisplayName="Extended patrol",AmmunitionAmounts=new() {{"Survey-Buoy",4}}});
            plane.Loadouts.Add(new SeaPower.Loadout {DisplayName="Ferry",AmmunitionAmounts=new()});
            plane.Loadouts.Add(new SeaPower.Loadout {DisplayName="Unreported",AmmunitionAmounts=null});
            for (int i=0;i<40;i++) deck._vehiclesOnBoard.Add(new SeaPower.VehicleTypeOnBoard("empty-"+i,"Empty type",0));
            deck._vehiclesOnBoard.Add(plane);
            var planeIndex=deck._vehiclesOnBoard.IndexOf(plane);
            var prepared=new SeaPower.PendingLaunchTask(plane,2,"HandleAwaitSpawnTask"){_vehicleIndex=planeIndex};
            var preparing=new SeaPower.PendingLaunchTask(plane,2,"HandleReadyUpTask"){_vehicleIndex=planeIndex};
            deck.FlightDeckTasks.Add(prepared);deck.FlightDeckTasks.Add(preparing);
            var queue=new NativeFlightDeckQueue(Assembly.GetExecutingAssembly(),typeof(SeaPower.DeckQueueFixture),typeof(SeaPower.VehicleTypeOnBoard),
                typeof(SeaPower.Loadout),typeof(SeaPower.Squadron),typeof(SeaPower.LaunchTaskParameters));
            var stock=queue.Standby(deck);
            Check(stock.Length==1 && stock[0].AircraftId=="plane" && stock[0].Count==6 && stock[0].MaxLaunchCount==4,
                "positive stock precedes the output cap; a launch is limited to one squadron");
            Check(stock[0].Loadouts.Length==4 && stock[0].Loadouts[0].Available==true && stock[0].Loadouts[0].MaxLaunchCount==4,
                "loadout max_launch_count defaults to the squadron cap when stores permit");
            deck.MaxLaunchByLoadout[plane.Loadouts[1]]=1;
            deck.MaxLaunchByLoadout[plane.Loadouts[2]]=3;
            deck.MaxLaunchByLoadout[plane.Loadouts[3]]=0;
            var limitedStock=queue.Standby(deck);
            Check(limitedStock[0].MaxLaunchCount==4 &&
                limitedStock[0].Loadouts[0].Available==true && limitedStock[0].Loadouts[0].MaxLaunchCount==4 &&
                limitedStock[0].Loadouts[1].Available==true && limitedStock[0].Loadouts[1].MaxLaunchCount==1 &&
                limitedStock[0].Loadouts[2].Available==true && limitedStock[0].Loadouts[2].MaxLaunchCount==3 &&
                limitedStock[0].Loadouts[3].Available==false && limitedStock[0].Loadouts[3].MaxLaunchCount==null,
                "per-loadout max_launch_count reflects magazine limits separately from squadron capacity");
            var limitedPacket=new ObservationEnvelope {OwnUnits=new[]{new OwnUnitObservation {ActorId="actor-1",TacticalState=new UnitTacticalState {Aircraft=limitedStock}}}};
            var limitedDecoded=ContractJson.Decode<ObservationEnvelope>(ContractJson.Encode(limitedPacket)).OwnUnits[0].TacticalState!.Aircraft![0].Loadouts;
            Check(limitedDecoded[1].MaxLaunchCount==1 && limitedDecoded[2].MaxLaunchCount==3 && limitedDecoded[3].MaxLaunchCount==null,
                "per-loadout max_launch_count survives wire roundtrip");
            deck.MaxLaunchByLoadout.Clear();
            var groups=queue.Observe(deck,1,"actor-1")!.PendingGroups!;
            Check(groups.Length==2 && groups[0].LaunchId=="launch-1" && groups[1].LaunchId=="launch-2" &&
                groups[0].Phase=="ready" && groups[0].LoadoutName=="ASW" && groups[0].Count==2 && !groups[0].LaunchAllowed,
                "prepared group exposes short sequential launch_id and preloaded fit separately from launch authorization");
            var options=new SeaPower.OptionsManager {FlightDeckTimingsMode=SeaPower.FlightDeckTimingsMode.Arcade};
            SeaPower.Singleton<SeaPower.OptionsManager>._instance=options;
            preparing.AssignedGroundCrew=2;preparing._duration=1201;preparing.info="Preparing\n2 aircraft";
            var status=ContractJson.Decode<FlightDeckStatus>(ContractJson.Encode(queue.Observe(deck,1,"actor-1")!));
            Check(status.LaunchTaskCount==0 && status.PendingGroups is [{PreparationEtaSeconds:null},
                {Phase:"preparing",PreparationEtaSeconds:301,GroundCrew:2,Info:"Preparing 2 aircraft"}],
                "zero spawned launches can coexist with active preparation; time uses the current mode and crews");
            PendingAircraftGroup Progress()=>queue.Observe(deck,1,"actor-1")!.PendingGroups![1];
            options.FlightDeckTimingsMode=SeaPower.FlightDeckTimingsMode.Realistic;
            preparing.AssignedGroundCrew=1;preparing._duration=900;
            Check(Progress().PreparationEtaSeconds==900,"preparation estimate tracks current timing and assignment");
            preparing._stateMachine.CurrentStateName="HandleAwaitGroundCrewTask";
            preparing.AssignedGroundCrew=0;preparing.info=new string('x',129);
            var waiting=ContractJson.Decode<PendingAircraftGroup>(ContractJson.Encode(Progress()));
            Check(waiting is {Phase:"awaiting_ground_crew",GroundCrew:0,PreparationEtaSeconds:null,Info:null},
                "zero assigned crews survive the wire; waiting time stays unknown and invalid status text is omitted");
            preparing._stateMachine.CurrentStateName="HandleReadyUpTask";
            Check(Progress().PreparationEtaSeconds==null,"preparation without an assigned crew has no ETA");
            preparing.AssignedGroundCrew=1;deck.Inoperable.Value=true;
            Check(Progress().PreparationEtaSeconds==null,"halted preparation has no ETA");
            deck.Inoperable.Value=false;preparing._duration=float.NaN;
            Check(Progress().PreparationEtaSeconds==null,"nonfinite work has no ETA");
            preparing._duration=900;SeaPower.Singleton<SeaPower.OptionsManager>._instance=null;
            Check(Progress().PreparationEtaSeconds==null,"missing game timing stays unknown");
            deck.LaunchesDisabled=true;Check(!queue.LaunchPrepared(deck,groups[0].LaunchId),"disabled deck cannot launch");deck.LaunchesDisabled=false;
            Check(!queue.LaunchPrepared(other,groups[0].LaunchId) && !queue.LaunchPrepared(deck,groups[1].LaunchId),"foreign or unready task rejected");
            Check(queue.LaunchPrepared(deck,groups[0].LaunchId) && !queue.LaunchPrepared(deck,groups[0].LaunchId) &&
                prepared.launchAllowed && deck.FlightDeckTasks.Count==2,"authorize exact ready group once without creating a task");
            var command=new CommandEnvelope {ActorId="actor-1",SceneGeneration=1,AircraftId="plane",LoadoutId="loadout-0",AircraftCount=1,SettingValue="start"};
            deck.MaxLaunchByLoadout[plane.Loadouts[0]]=0;
            Check(!queue.Launch(deck,command)&&deck.FlightDeckTasks.Count==2,"stock eligibility is checked again after the loadout report");
            deck.MaxLaunchByLoadout.Clear();
            plane.Numbers=0;
            Check(!queue.Launch(deck,command)&&deck.FlightDeckTasks.Count==2,"stale squadron stock cannot exceed the remaining aircraft inventory");
            plane.Numbers=6;
            command.SettingValue=groups[1].LaunchId;
            preparing._stateMachine.CurrentStateName="HandleAwaitSpawnTask";
            deck.IgnoreAbort=true;
            Check(!queue.Cancel(deck,command)&&!queue.LaunchPrepared(deck,groups[1].LaunchId),"no-op abort is not acknowledged, and stock launch needs its command slot");
            preparing.Commands.Add(new object());
            var stillReady=queue.Observe(deck,1,"actor-1")!;
            Check(stillReady.PendingGroups![1].Phase=="ready"&&!stillReady.OwnedPending[1].CancelRequested&&queue.LaunchPrepared(deck,groups[1].LaunchId),
                "an earlier abort request does not prevent authorizing a group the game still offers for launch");
            deck.IgnoreAbort=false;
            Check(!queue.Cancel(other,command)&&queue.Cancel(deck,command)&&!queue.Cancel(deck,command),"cancel the named pending group only on its deck");
            var draining=new SeaPower.PendingLaunchTask(plane,1,"HandleAwaitSpawnTask");deck.FlightDeckTasks.Add(draining);
            string drainingId=queue.Observe(deck,1,"actor-1")!.PendingGroups![1].LaunchId;
            deck.abortLaunchTask(draining._uid,true);command.SettingValue=drainingId;
            Check(queue.Observe(deck,1,"actor-1")!.OwnedPending[1].CancelRequested&&!queue.Cancel(deck,command)&&!queue.LaunchPrepared(deck,drainingId),
                "an aborted group awaiting native removal has no aircraft left to authorize");
            deck.FlightDeckTasks.Remove(draining);deck._flightDeckTasksToRemove.Clear();
            var unknownFit=new SeaPower.PendingLaunchTask(plane,1,"HandleReadyUpTask"){_vehicleIndex=planeIndex,_loadoutIndex=-1};
            deck.FlightDeckTasks.Add(unknownFit);
            var obsUnknown=queue.Observe(deck,1,"actor-1")!;
            command.SettingValue="launch-4";
            Check(obsUnknown.OwnedPending.Length==1&&!queue.Cancel(deck,command),"stock abort cannot index a missing fit");
            unknownFit._loadoutIndex=0;string savedLabel=plane.Loadouts[0].DisplayName;plane.Loadouts[0].DisplayName="";
            var missing=queue.Observe(deck,1,"actor-1")!;
            command.SettingValue=missing.OwnedPending[1].LaunchId;
            Check(missing.PendingGroups!.Length==0&&missing.OwnedPending[1].LoadoutId==null&&queue.Cancel(deck,command),
                "a missing label does not hide an exact cancellable pending task");
            plane.Loadouts[0].DisplayName=savedLabel;
            command.SettingValue="start";
            Check(queue.Launch(deck,command) && deck.FlightDeckTasks[^1] is SeaPower.PendingLaunchTask {launchAllowed:true},
                "stock launch grants automatic launch permission");
            var report=queue.Observe(deck,1,"actor-1")!;
            var created=Array.Find(report.OwnedPending,p=>p.LaunchId!=groups[0].LaunchId&&p.LaunchId!=groups[1].LaunchId)!;
            command.SettingValue=created.LaunchId;
            Check(report.PendingCount==2 && report.OwnedPending.Length==2 && !queue.Cancel(other,command),"foreign deck cannot use a pending ID");
            var spawned=new SeaPower.LaunchTask();
            deck.FlightDeckTasks.Add(spawned);
            Check(queue.Cancel(deck,command) && !queue.Cancel(deck,command),"cancel only one exact pending request");
            var after=queue.Observe(deck,1,"actor-1")!;
            Check(deck.FlightDeckTasks.Count==2 && ReferenceEquals(deck.FlightDeckTasks[0],prepared) && ReferenceEquals(deck.FlightDeckTasks[1],spawned) &&
                after.OwnedPending.Length==1 && after.LaunchTaskCount==1,
                "cancel retires only the named pending group; other pending groups and already spawned aircraft remain");

            var blocker=new SeaPower.Aircraft();var sibling=new SeaPower.Aircraft();var arriving=new SeaPower.Aircraft();
            spawned.Vehicle=blocker;
            deck.FlightDeckTasks.Add(new SeaPower.LaunchTask {Vehicle=sibling});
            deck.FlightDeckTasks.Add(new SeaPower.RecoveryTask {Vehicle=arriving});
            string? SideId(object actor)=>ReferenceEquals(actor,blocker)?"actor-blocker":null;
            var observed=queue.Observe(deck,1,"actor-1",SideId)!;
            var packet=new ObservationEnvelope {OwnUnits=new[]{new OwnUnitObservation {ActorId="actor-1",TacticalState=new UnitTacticalState {FlightDeck=observed,Aircraft=stock}}}};
            var decoded=ContractJson.Decode<ObservationEnvelope>(ContractJson.Encode(packet));
            var state=decoded.OwnUnits[0].TacticalState!;
            var fits=state.Aircraft![0].Loadouts;
            Check(fits[0].Stores is [{ReferenceId:"ammunition:survey-buoy",RoundsPerAircraft:1}] &&
                fits[1].Stores is [{ReferenceId:"ammunition:survey-buoy",RoundsPerAircraft:4}] &&
                fits[2].Stores is {Length:0} && fits[3].Stores==null &&
                state.FlightDeck!.PendingGroups![0].Stores is [{ReferenceId:"ammunition:survey-buoy",RoundsPerAircraft:1}],
                "the wire preserves the exact fit's stores per aircraft for both standby and prepared groups, plus empty and unknown fits");
            var eligible=state.FlightDeck!.ForceRecoverableAircraft!;
            Check(eligible.Length==1 && eligible[0]=="actor-blocker","only side-admitted active launches are advertised and make the wire roundtrip");
            Check(!queue.ForceRecoverLaunch(other,blocker) && !queue.ForceRecoverLaunch(deck,arriving),"refuse the wrong deck and the stock ClearRunway path");
            spawned.CanRecover=false;
            Check(!queue.ForceRecoverLaunch(deck,blocker),"withdrawn stock eligibility is checked again at application");
            spawned.CanRecover=true;
            Check(queue.ForceRecoverLaunch(deck,blocker) && !queue.ForceRecoverLaunch(deck,blocker),"Force Recover exactly once even while native cleanup is still queued");
            var settling=queue.Observe(deck,1,"actor-1",SideId)!;
            Check(settling.LaunchTaskCount==2 && settling.ForceRecoverableAircraft!.Length==0 && deck.LastRecovered==blocker &&
                deck.FlightDeckTasks.Contains(prepared) && deck.FlightDeckTasks.Count==4,"request acknowledgement is separate from task clearance; unrelated work remains");
        }

        private static void RecoveryReceipts()
        {
            var side=PlayerObservationChecks.World();side._taskforceUnits.Clear();
            var baseUnit=new SeaPower.LandUnit();var blocker=new SeaPower.Aircraft {_isInFlight=false};
            var carrier=new SeaPower.Vessel();var otherBlocker=new SeaPower.Aircraft {_isInFlight=false};
            side._taskforceUnits.Add(baseUnit);side._taskforceUnits.Add(blocker);
            side._taskforceUnits.Add(carrier);side._taskforceUnits.Add(otherBlocker);
            var launch=new SeaPower.LaunchTask {Vehicle=blocker};
            var nativeDeck=new SeaPower.DeckQueueFixture();nativeDeck.FlightDeckTasks.Add(launch);
            baseUnit._obp._flightDeck=nativeDeck;baseUnit._obp._unitRoles.Add(SeaPower.DeckRole.Airfield);
            var otherNativeDeck=new SeaPower.DeckQueueFixture();otherNativeDeck.FlightDeckTasks.Add(new SeaPower.LaunchTask {Vehicle=otherBlocker});
            carrier._obp._flightDeck=otherNativeDeck;carrier._obp._unitRoles.Add(SeaPower.DeckRole.Carrier);
            var game=Assembly.GetExecutingAssembly();
            var source=new NativePlayerObservationSource(game,"deck-admission",allowSurfaceCommands:true,surfaceEngagementMode:NativeSurfaceEngagement.PlatformMode);
            var nav=new NativeSurfaceNavigation(game,source,true);
            var orders=new NativeCompanionOrders(game,source);
            Check(nav.TrySelectOwnedPlatform(source.Capture().Observation!,orders.CanBootstrap),"arm owned-platform fixture");
            var broker=new SurfaceCommandBroker(nav,new NativeSurfaceEngagement(game,source),controls:new NativePlatformControls(game,source) {Companion=orders});
            ObservationEnvelope Capture(long wall)
            {
                var observation=source.Capture(wall).Observation!;
                orders.Project(observation,nav);
                broker.Retain(observation,wall);
                return observation;
            }
            void ExpectCompletion(byte[] request,long wall,string reason)
            {
                Check(broker.Submit(request,wall).Stage==FeedbackStage.Queued && broker.ApplyNext(wall+1),"native application reached for "+reason);
                Check(broker.TryTakeFeedback(out var result) && result is {Stage:FeedbackStage.Completed,TaskId:null} && result.ReasonCode==reason,
                    "native request acknowledged without claiming an owned task: "+reason);
                string? error=ContractValidation.Feedback(ContractJson.Decode<CommandFeedback>(ContractJson.Encode(result!)));
                Check(error==null,"publisher accepts "+reason+": "+error);
            }
            var row=Capture(1000);
            var deck=row.OwnUnits[0];var otherDeck=row.OwnUnits[2];
            var fit=new AircraftLoadout {LoadoutId="loadout-0",Name="Survey",Available=true,MaxLaunchCount=2};
            deck.TacticalState!.Aircraft=new[]{new AircraftInventory {AircraftId="plane",Name="Survey plane",Count=3,MaxLaunchCount=2,Loadouts=new[]{fit}}};
            Check(ContractValidation.Observation(row,true)==null,"loadout maximum within current stock and group size is valid");
            fit.MaxLaunchCount=3;
            Check(ContractValidation.Observation(row,true)=="invalid_loadout_launch_count","loadout maximum cannot exceed squadron capacity");
            fit.MaxLaunchCount=null;
            Check(ContractValidation.Observation(row,true)==null,"an unreported loadout maximum remains valid");
            string aircraft=row.OwnUnits[1].ActorId,otherAircraft=row.OwnUnits[3].ActorId;
            var eligible=deck.TacticalState!.FlightDeck!.ForceRecoverableAircraft!;
            Check(eligible.Length==1 && eligible[0]==aircraft,"observation advertises the exact grounded aircraft");
            var cmd=SurfaceCommandBrokerChecks.Command(row,"wrong-deck");cmd.Kind=CommandKind.SetPlatformSetting;
            cmd.Waypoints=null;cmd.NavigationPolicy=NavigationPolicy.Unspecified;cmd.SettingId="force-recover-launch";cmd.SettingValue="start";cmd.TargetActorId=aircraft;
            CommandFeedback Submit()=>broker.Submit(ContractJson.Encode(cmd),1001);
            cmd.ActorId=otherDeck.ActorId;
            Check(Submit().Stage==FeedbackStage.Rejected,"another owned deck cannot recover this aircraft");
            eligible[0]=otherAircraft; // The retained observation must own its copy of the exact IDs.
            cmd.ActorId=deck.ActorId;cmd.CommandId="eligible-aircraft";
            var receipt=Submit();
            Check(receipt.Stage==FeedbackStage.Queued,"eligible grounded aircraft reaches the application queue: "+receipt.ReasonCode);
            cmd.CommandId="unlisted-aircraft";cmd.TargetActorId=otherAircraft;
            Check(Submit().Stage==FeedbackStage.Rejected,"mutating the source array cannot authorize another target");
            launch.CanRecover=false;Capture(1002);
            Check(broker.ApplyNext(1003)&&broker.TryTakeFeedback(out var withdrawn)&&withdrawn!.Stage==FeedbackStage.Rejected&&withdrawn.ReasonCode=="unsupported_action",
                 "latest deck eligibility is rechecked before native execution of the queued order");

            launch.CanRecover=true;row=Capture(1004);
            cmd.SourceSnapshotSequence=row.SnapshotSequence;cmd.CommandId="recover-aircraft";cmd.TargetActorId=aircraft;
            byte[] request=ContractJson.Encode(cmd);
            ExpectCompletion(request,1005,"native_force_recover_requested_check_observation");
            Check(nativeDeck.LastRecovered==blocker && otherNativeDeck.LastRecovered==null,"Force Recover applies only to the addressed aircraft");
            var repeated=broker.Submit(request,1007);
            Check(repeated.Stage==FeedbackStage.Completed && ContractValidation.Feedback(repeated)==null && !broker.ApplyNext(1008),
                "retry returns the same valid receipt without applying recovery again");
            Check(Capture(1009).OwnUnits[0].TacticalState!.FlightDeck!.ForceRecoverableAircraft!.Length==0 && nativeDeck.FlightDeckTasks.Contains(launch),
                "fresh observation shows eligibility withdrawn while the launch task is still present");

            blocker._isInFlight=true;blocker.HomeBase=baseUnit;
            var beforeRtb=Capture(1010);
            Check(beforeRtb.OwnUnits[1].TacticalState!.HomeBaseActorId==beforeRtb.OwnUnits[0].ActorId && ContractValidation.Observation(beforeRtb,true)==null,
                "airborne aircraft reports its live home base actor id");
            cmd.ActorId=aircraft;cmd.TargetActorId=null;
            cmd.SourceSnapshotSequence=beforeRtb.SnapshotSequence;cmd.CommandId="return-to-base";cmd.SettingId="return-to-base";
            ExpectCompletion(ContractJson.Encode(cmd),1011,"native_recovery_ordered_not_landed");
            Check(blocker.CurrentOrder.Value!.OrderType==SeaPower.Order.Type.ReturnToBase && blocker.CurrentOrder.Value.Target==baseUnit,
                "return to base sets the native order for the home deck");
            blocker.CurrentOrder.Value.Target=carrier;
            var duringRtb=Capture(1012);
            Check(duringRtb.OwnUnits[1].TacticalState!.HomeBaseActorId==duringRtb.OwnUnits[2].ActorId,
                "active RTB reports the current recovery order target base");
            blocker.CurrentOrder.Value.Target=null;
            Check(Capture(1013).OwnUnits[1].TacticalState!.HomeBaseActorId==null,
                "active virtual recovery does not report a route back to the aircraft's home base");
            blocker.CurrentOrder.Value.Target=baseUnit;
            cmd.SourceSnapshotSequence=Capture(1014).SnapshotSequence;cmd.CommandId="cancel-rtb";cmd.SettingId="cancel-rtb";
            ExpectCompletion(ContractJson.Encode(cmd),1015,"native_rtb_cancel_requested_check_observation");
            Check(blocker.CurrentOrder.Value.OrderType==SeaPower.Order.Type.None,"Cancel RTB clears the native order");

            // Damaged/inoperable carrier flight deck reports critical effect and withdraws launch actions.
            var jetType=new SeaPower.VehicleTypeOnBoard("f14","F-14A",2);
            otherNativeDeck._vehiclesOnBoard.Add(jetType);
            var healthyCarrier=Capture(1016).OwnUnits[2].TacticalState!;
            Check(healthyCarrier.FlightDeck!.Inoperable==false &&
                healthyCarrier.NativeActions!=null && Array.IndexOf(healthyCarrier.NativeActions,"launch_aircraft")>=0 &&
                (healthyCarrier.CriticalEffects==null || Array.IndexOf(healthyCarrier.CriticalEffects,"flight_deck_inoperable")<0),
                "healthy carrier deck advertises launch and no flight_deck_inoperable effect");
            otherNativeDeck.Inoperable.Value=true;
            var damagedObs=Capture(1017);
            var damagedCarrier=damagedObs.OwnUnits[2].TacticalState!;
            Check(ContractValidation.Observation(damagedObs,true)==null &&
                damagedCarrier.FlightDeck!.Inoperable &&
                damagedCarrier.CriticalEffects!=null && Array.IndexOf(damagedCarrier.CriticalEffects,"flight_deck_inoperable")>=0 &&
                (damagedCarrier.NativeActions==null || Array.IndexOf(damagedCarrier.NativeActions,"launch_aircraft")<0),
                "inoperable carrier deck emits flight_deck_inoperable critical effect and withdraws launch_aircraft");
            otherNativeDeck.Inoperable.Value=false;
            otherNativeDeck.DisabledByMission=true;
            var missionDisabledObs=Capture(1018);
            var missionDisabledCarrier=missionDisabledObs.OwnUnits[2].TacticalState!;
            Check(ContractValidation.Observation(missionDisabledObs,true)==null &&
                missionDisabledCarrier.FlightDeck!.DisabledByMission && !missionDisabledCarrier.FlightDeck.Inoperable &&
                (missionDisabledCarrier.NativeActions==null || Array.IndexOf(missionDisabledCarrier.NativeActions,"launch_aircraft")<0),
                "mission-disabled carrier deck sets disabled_by_mission and withdraws launch_aircraft");
            otherNativeDeck.DisabledByMission=false;

            cmd.ActorId=otherDeck.ActorId;cmd.SourceSnapshotSequence=Capture(1019).SnapshotSequence;
            cmd.CommandId="invalid-launch";cmd.SettingId="launch-aircraft";cmd.SettingValue="other";
            cmd.AircraftId="f14";cmd.LoadoutId="loadout-0";cmd.AircraftCount=2;
            Check(broker.Submit(ContractJson.Encode(cmd),1020).Stage==FeedbackStage.Rejected,"unknown launch modes are rejected");
            cmd.CommandId="prepare-and-hold";cmd.SettingValue="hold";
            ExpectCompletion(ContractJson.Encode(cmd),1021,"native_aircraft_preparation_queued_for_hold");
            var held=(SeaPower.PendingLaunchTask)otherNativeDeck.FlightDeckTasks[^1];
            var pending=Capture(1023).OwnUnits[2].TacticalState!.FlightDeck!.PendingGroups![0];
            Check(!held.launchAllowed && pending is {Count:2,Phase:"preparing",LaunchAllowed:false},"Ready starts preparation with launch held");
            held._stateMachine.CurrentStateName="HandleAwaitSpawnTask";held.Commands.Add(new object());
            var ready=Capture(1024);
            Check(ready.OwnUnits[2].TacticalState!.FlightDeck!.PendingGroups![0] is {Phase:"ready",LaunchAllowed:false} group &&
                group.LaunchId==pending.LaunchId,"held launch retains its ID through preparation");
            cmd.CommandId="release-held";cmd.SettingId="launch-prepared-aircraft";cmd.SettingValue=pending.LaunchId;
            cmd.SourceSnapshotSequence=ready.SnapshotSequence;cmd.AircraftId=null;cmd.LoadoutId=null;cmd.AircraftCount=null;
            ExpectCompletion(ContractJson.Encode(cmd),1025,"native_prepared_launch_authorized_not_airborne");
            Check(held.launchAllowed && otherNativeDeck.FlightDeckTasks.Count==2,"release authorizes the existing group alongside the unrelated launch");

            // Verify Standby() cache hits and invalidation across ammo, stock, disabled, and Inoperable flags.
            var cachedDeck=new SeaPower.CachedDeckQueueFixture();
            var cachedJet=new SeaPower.VehicleTypeOnBoard("f14","F-14A",4);
            cachedDeck._vehiclesOnBoard.Add(cachedJet);
            var cachedQueue=new NativeFlightDeckQueue(game,typeof(SeaPower.CachedDeckQueueFixture),typeof(SeaPower.VehicleTypeOnBoard),
                typeof(SeaPower.Loadout),typeof(SeaPower.Squadron),typeof(SeaPower.LaunchTaskParameters));
            var s1=cachedQueue.Standby(cachedDeck);
            var s2=cachedQueue.Standby(cachedDeck);
            Check(ReferenceEquals(s1,s2),"unchanged standby stock returns cached reference with zero rebuild");
            cachedDeck.Inoperable.Value=true;
            var s3=cachedQueue.Standby(cachedDeck);
            Check(!ReferenceEquals(s2,s3),"Inoperable toggle invalidates standby cache");
            cachedDeck.Inoperable.Value=false;
            cachedDeck._currentAmmo=50f;
            var s4=cachedQueue.Standby(cachedDeck);
            Check(!ReferenceEquals(s3,s4),"_currentAmmo change invalidates standby cache");
            cachedDeck._accountableAmmunition["aim54"]=12;
            var s5=cachedQueue.Standby(cachedDeck);
            Check(!ReferenceEquals(s4,s5),"_accountableAmmunition change invalidates standby cache");
            cachedJet.Numbers=2;cachedJet.Squadrons[0].Numbers=2;
            var s6=cachedQueue.Standby(cachedDeck);
            Check(!ReferenceEquals(s5,s6) && s6[0].Count==2,"stock count change invalidates standby cache");
        }
    }
}

namespace SeaPower
{
    public sealed class PendingLaunchTask : FlightDeckTask
    {
        public Guid _uid=Guid.NewGuid();
        public bool launchAllowed,_isCancelled;
        public int _loadoutIndex,_vehicleIndex,_squadronIndex;
        public VehicleTypeOnBoard VehicleType {get;}
        public int LaunchCount {get;set;}
        public int AssignedGroundCrew {get;set;}
        public DeckPhaseFixture _stateMachine;
        public PendingLaunchTask(VehicleTypeOnBoard type,int count,string state)
        {VehicleType=type;LaunchCount=count;_stateMachine=new DeckPhaseFixture {CurrentStateName=state};Commands.Add(new object());if(state=="HandleAwaitSpawnTask")Commands.Add(new object());}
        public void AllowLaunchFunc(object? unused) {Commands.RemoveAt(1);launchAllowed=true;}
    }
    public sealed class LaunchTask : FlightDeckTask { public bool CanRecover=true; }
    public sealed class RecoveryTask : FlightDeckTask {}
    public sealed class DeckPhaseFixture {public string CurrentStateName="";}
    public enum DeckRole {Airfield,Carrier,CVS,CVL,Fighter}
    public sealed class Loadout
    {
        public string DisplayName="ASW";
        public Dictionary<string,int>? AmmunitionAmounts {get;set;}=new() {{"Survey-Buoy",1}};
    }
    public sealed class LaunchTaskParameters {public int _vehicleIndex,_squadronIndex,_loadoutIndex,_launchCount;}
    public sealed class Squadron
    {
        public int Numbers;
        public List<string> Callsigns=new List<string>{"Patrol"};
    }
    public sealed class VehicleTypeOnBoard
    {
        public string _fileName,DisplayName;
        public int Numbers;
        public List<Loadout> Loadouts=new List<Loadout>{new Loadout()};
        public List<Squadron> Squadrons=new List<Squadron>();
        public VehicleTypeOnBoard(string id,string name,params int[] counts)
        {_fileName=id;DisplayName=name;foreach (int count in counts) {Numbers+=count;Squadrons.Add(new Squadron {Numbers=count});}}
    }
    public sealed class DeckBoolProperty { public bool Value {get;set;} }
    public sealed class CachedDeckQueueFixture : DeckQueueFixture
    {
        public float _currentAmmo=100f;
        public Dictionary<string,int> _accountableAmmunition=new();
    }
    public class DeckQueueFixture
    {
        public List<object> FlightDeckTasks {get;}=new List<object>();
        public List<VehicleTypeOnBoard> _vehiclesOnBoard=new List<VehicleTypeOnBoard>();
        public bool LaunchesDisabled {get;set;}
        public bool DisabledByMission {get;set;}
        public DeckBoolProperty Inoperable {get;}=new DeckBoolProperty();
        public bool IsDestroyed {get;set;}
        public List<object> _flightDeckTasksToRemove=new();
        public bool IgnoreAbort;
        public bool LandingInProgress {get;set;}
        public ObjectBase? LastRecovered {get;private set;}
        public Dictionary<Loadout,int> MaxLaunchByLoadout {get;}=new Dictionary<Loadout,int>();
        public bool CanLaunchVehicle(Loadout fit,int count)=>count<=(MaxLaunchByLoadout.TryGetValue(fit,out int limit)?limit:4);
        public bool CanForceRecover(ObjectBase aircraft)=>
            FlightDeckTasks.Find(item=>ReferenceEquals(((FlightDeckTask)item).Vehicle,aircraft)) is LaunchTask {CanRecover:true} or RecoveryTask;
        public bool TryForceRecover(ObjectBase aircraft)
        {
            if(!CanForceRecover(aircraft))return false;
            var task=(LaunchTask)FlightDeckTasks.Find(item=>ReferenceEquals(((FlightDeckTask)item).Vehicle,aircraft))!;
            task.CanRecover=false;
            LastRecovered=aircraft;
            return true;
        }
        public PendingLaunchTask createLaunchTask(VehicleTypeOnBoard vehicle,Loadout fit,Squadron squadron,string callsign,
            LaunchTaskParameters parameters,bool launch,float delay)
        {
            if (!float.IsNaN(delay) || !ReferenceEquals(vehicle,_vehiclesOnBoard[parameters._vehicleIndex]) ||
                !ReferenceEquals(squadron,vehicle.Squadrons[parameters._squadronIndex]) || !ReferenceEquals(fit,vehicle.Loadouts[parameters._loadoutIndex]))
                throw new Exception("not the stock explicit launch parameters");
            var task=new PendingLaunchTask(vehicle,parameters._launchCount,"HandleReadyUpTask") {launchAllowed=launch,
                _vehicleIndex=parameters._vehicleIndex,_squadronIndex=parameters._squadronIndex,_loadoutIndex=parameters._loadoutIndex};FlightDeckTasks.Add(task);return task;
        }
        public void abortLaunchTask(Guid uid,bool deferRemoval)
        {
            if(IgnoreAbort||FlightDeckTasks.Find(t=>t is PendingLaunchTask launch&&launch._uid==uid) is not PendingLaunchTask group)return;
            group.LaunchCount=0;
            if(deferRemoval)_flightDeckTasksToRemove.Add(group);else FlightDeckTasks.Remove(group);
        }
    }
}
