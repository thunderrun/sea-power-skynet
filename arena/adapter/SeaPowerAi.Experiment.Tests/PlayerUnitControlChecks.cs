using System;
using System.Reflection;
using SeaPowerAi.Adapter.Core;
using SeaPowerAi.Contracts;

namespace SeaPowerAi.Experiment.Tests;

internal static class PlayerUnitControlChecks
{
    internal static void Run()
    {
        static void Check(bool test,string reason){if(!test)throw new Exception(reason);}

        static OwnUnitObservation Unit(string id,UnitKind kind,bool leader=false,string? formation=null)=>new OwnUnitObservation
        {
            ActorId=id,Kind=kind,MovementOwner=MovementOwner.NativeRoute,
            FormationControl=formation==null ? FormationControl.Independent : leader ? FormationControl.Leader : FormationControl.Follower,
            MovementOwnerReasonCode="ok",
            Navigation=new ActionCapability {Availability=Availability.Eligible,Reason=CapabilityReason.Supported},
            MaximumWaypoints=8,
            Speed=new ActionCapability {Availability=Availability.Eligible,Reason=CapabilityReason.Supported},
            MaximumSpeedKnots=30,
            ExclusiveNavigationHandoff=new ActionCapability {Availability=Availability.Unavailable,Reason=CapabilityReason.BackendNotImplemented},
            CancelOwnTask=new ActionCapability {Availability=Availability.Unavailable,Reason=CapabilityReason.TaskUnsupported},
            OwnedTasksKnown=true,OwnedTasks=Array.Empty<OwnedTaskObservation>(),
            Position=new GeoPoint {LatitudeDegrees=10,LongitudeDegrees=20},
            TacticalState=new UnitTacticalState {DamageState="undamaged",FormationId=formation,FormationLeaderId=formation!=null ? "lead-1" : null,IsLeader=leader}
        };

        static ObservationEnvelope Snap(long scene,long seq,double sim,OwnUnitObservation[] units,BattlefieldEvent[]? events=null)=>new ObservationEnvelope
        {
            SchemaVersion=ProtocolVersion.CandidateV1,SessionId="sess-1",SceneGeneration=scene,ObjectiveGeneration=1,ExecutionProfileId="prof-1",
            SnapshotSequence=seq,SimulationSeconds=sim,SimulationRate=1,Lane=ObservationLane.ControlledSideKnowledge,
            OwnUnits=units,Contacts=Array.Empty<ContactObservation>(),BattlefieldEvents=events
        };

        static CommandEnvelope Cmd(string actor,CommandKind kind,string? settingId=null,MovementScope scope=MovementScope.Unit)=>new CommandEnvelope
        {
            SchemaVersion=ProtocolVersion.CandidateV1,SessionId="sess-1",SceneGeneration=1,ObjectiveGeneration=1,ExecutionProfileId="prof-1",
            CommandId="cmd-"+actor+"-"+kind+"-"+(settingId ?? ""),SourceSnapshotSequence=1,ActorId=actor,Kind=kind,MaxSnapshotWallAgeMs=10000,ValidUntilSimulationSeconds=60,
            MovementScope=scope,SettingId=settingId
        };

        // 1. Single-unit toggle, formation toggle, detach persistence, and JSON serialization.
        var control=new PlayerUnitControl();
        var lead=Unit("lead-1",UnitKind.Surface,leader:true,formation:"tf-1");
        var fol=Unit("fol-1",UnitKind.Surface,leader:false,formation:"tf-1");
        var solo=Unit("solo-1",UnitKind.Surface);
        var s1=Snap(1,1,1,new[]{lead,fol,solo});
        control.Observe(s1);
        Check(!lead.PlayerControlled && !fol.PlayerControlled && !solo.PlayerControlled,"Units start under AI control");
        Check(!System.Text.Encoding.UTF8.GetString(ContractJson.Encode(s1)).Contains("player_controlled"),"player_controlled omitted when false");

        control.SetExcluded(new[]{"lead-1","fol-1"},true);
        var s2=Snap(1,2,2,new[]{Unit("lead-1",UnitKind.Surface,true,"tf-1"),Unit("fol-1",UnitKind.Surface,false,"tf-1"),Unit("solo-1",UnitKind.Surface)});
        control.Observe(s2);
        Check(s2.OwnUnits[0].PlayerControlled && s2.OwnUnits[1].PlayerControlled && !s2.OwnUnits[2].PlayerControlled,"Whole formation marked player_controlled");
        Check(ContractValidation.Observation(s2,true)==null,"Observation with player_controlled=true validates");
        var roundtrip=ContractJson.Decode<ObservationEnvelope>(ContractJson.Encode(s2));
        Check(roundtrip.OwnUnits[0].PlayerControlled && !roundtrip.OwnUnits[2].PlayerControlled,"player_controlled survives JSON roundtrip");

        // Detaching a follower from an excluded formation keeps the detached ship under player control.
        var sDetach=Snap(1,3,3,new[]{Unit("lead-1",UnitKind.Surface,true,"tf-1"),Unit("fol-1",UnitKind.Surface,false,null),Unit("solo-1",UnitKind.Surface)});
        control.Observe(sDetach);
        Check(sDetach.OwnUnits[0].PlayerControlled && sDetach.OwnUnits[1].PlayerControlled,"Detached former member stays player_controlled until unchecked");

        // Unchecking lead returns lead; fol-1 (detached) stays player_controlled.
        control.SetExcluded(new[]{"lead-1"},false);
        var sReturn=Snap(1,4,4,new[]{Unit("lead-1",UnitKind.Surface,true,"tf-1"),Unit("fol-1",UnitKind.Surface,false,null),Unit("solo-1",UnitKind.Surface)});
        control.Observe(sReturn);
        Check(!sReturn.OwnUnits[0].PlayerControlled && sReturn.OwnUnits[1].PlayerControlled,"Unchecking returns only the unchecked scope");

        // 2. Excluded deck propagates player control once (including LaunchTask elevator/spotting aircraft), and explicit uncheck is never reverted.
        var cvn=Unit("cvn-1",UnitKind.Surface);
        cvn.TacticalState!.FlightDeck=new FlightDeckStatus
        {
            PendingCount=0,LaunchTaskCount=1,LandingInProgress=false,OwnedPending=Array.Empty<PendingAircraftLaunch>(),
            ForceRecoverableAircraft=new[]{"air-spot"}
        };
        var elev=Unit("air-elev",UnitKind.Aircraft);
        var spot=Unit("air-spot",UnitKind.Aircraft);
        var airLead=Unit("air-1",UnitKind.Aircraft,leader:true,formation:"flight-1");
        var airWing=Unit("air-2",UnitKind.Aircraft,leader:false,formation:"flight-1");
        control.SetExcluded(new[]{"cvn-1"},true);
        control.RecordDeckLaunchAircraft("cvn-1","air-elev");
        var sLaunch=Snap(1,5,10,new[]{cvn,elev,spot,airLead,airWing},new[]{
            new BattlefieldEvent {Sequence=1,SimulationSeconds=10,Kind="own_aircraft_took_off",ActorId="air-1",DeckActorId="cvn-1"}
        });
        control.Observe(sLaunch);
        Check(cvn.PlayerControlled && elev.PlayerControlled && spot.PlayerControlled && airLead.PlayerControlled && airWing.PlayerControlled,
            "Elevator, spotting, and newly launched aircraft from a player-controlled deck start under player control with their flight");

        // Explicitly unchecking a spotting aircraft or an airborne flight is NOT reverted on the next tick or when its wingman lifts off.
        control.SetExcluded(new[]{"air-spot","air-1","air-2"},false);
        control.RecordDeckLaunchAircraft("cvn-1","air-spot");
        var sUnchecked=Snap(1,6,11,new[]{cvn,elev,spot,airLead,airWing},new[]{
            new BattlefieldEvent {Sequence=2,SimulationSeconds=11,Kind="own_aircraft_took_off",ActorId="air-2",DeckActorId="cvn-1"}
        });
        control.Observe(sUnchecked);
        Check(!spot.PlayerControlled && !airLead.PlayerControlled && !airWing.PlayerControlled,
            "Explicitly unchecked spotting aircraft and airborne flight are not reverted by repeated deck ticks or wingman takeoff");

        // Destroyed or absent units are pruned; reattach ResetLinkSequence preserves exclusions while Clear() resets on mission unload.
        var sLost=Snap(1,7,12,new[]{cvn});
        control.Observe(sLost);
        Check(!control.IsExcluded("air-elev") && control.IsExcluded("cvn-1"),"Absent/landed aircraft pruned while carrier stays excluded");
        control.ResetLinkSequence();
        var sReattach=Snap(2,1,13,new[]{Unit("cvn-1",UnitKind.Surface)});
        control.Observe(sReattach);
        Check(sReattach.OwnUnits[0].PlayerControlled,"Link reattach preserves player exclusions");
        control.Clear();
        var sUnload=Snap(3,1,0,new[]{Unit("cvn-1",UnitKind.Surface)});
        control.Observe(sUnload);
        Check(!sUnload.OwnUnits[0].PlayerControlled,"Mission unload Clear() resets player exclusions");

        // 3. End-to-end SurfaceCommandBroker enforcement: rejects excluded unit immediately, allows mark-contact, accepts once unchecked.
        var side=PlayerObservationChecks.World();side._taskforceUnits.Clear();var ship=new SeaPower.Vessel();side._taskforceUnits.Add(ship);
        var source=new NativePlayerObservationSource(Assembly.GetExecutingAssembly(),"broker-player-control",allowSurfaceCommands:true);
        var init=source.Capture().Observation!;
        var nav=new NativeSurfaceNavigation(Assembly.GetExecutingAssembly(),source,requireExplicitSelection:true);
        Check(nav.TrySelectActor(init.SceneGeneration,init.OwnUnits[0].ActorId,out _),"Select actor for broker player-control check");
        var brokerControl=new PlayerUnitControl();
        var broker=new SurfaceCommandBroker(nav,playerControl:brokerControl);

        ObservationEnvelope CaptureBrokerSnap(long wallMs)
        {
            var env=source.Capture().Observation!;
            var u=env.OwnUnits[0];
            u.MovementOwner=MovementOwner.NativeRoute;u.FormationControl=FormationControl.Independent;
            u.Navigation=new ActionCapability {Availability=Availability.Eligible,Reason=CapabilityReason.Supported};u.MaximumWaypoints=1;
            u.CancelOwnTask=new ActionCapability {Availability=Availability.Eligible,Reason=CapabilityReason.Supported};
            brokerControl.Observe(env);
            broker.Retain(env,wallMs);
            return env;
        }

        var b1=CaptureBrokerSnap(1000);
        string actorId=b1.OwnUnits[0].ActorId;
        brokerControl.SetExcluded(new[]{actorId},true);
        Check(!brokerControl.IsBlocked(Cmd(actorId,CommandKind.SetPlatformSetting,"mark-contact")),"Plot contact marking stays allowed");
        var forceRecover=Cmd("deck-1",CommandKind.SetPlatformSetting,"force-recover-launch");forceRecover.TargetActorId=actorId;
        Check(brokerControl.IsBlocked(forceRecover),"force-recover-launch targeting excluded aircraft is blocked");

        var blockedCmd=SurfaceCommandBrokerChecks.Command(b1,"blocked-player-owned");
        Check(broker.Submit(ContractJson.Encode(blockedCmd),1100).Stage==FeedbackStage.Queued,"Command queues before main-thread exclusion check");
        CommandFeedback? blockedFb=null;
        Check(broker.ApplyNext(1200) && broker.TryTakeFeedback(out blockedFb) && blockedFb!=null,"Broker processes queued command");
        Check(blockedFb!.Stage==FeedbackStage.Rejected && blockedFb.ReasonCode=="player_controlled" && ship._userRoot.outConnections.Count==0,
            "Broker rejects AI command for player-controlled unit with reason player_controlled");

        brokerControl.SetExcluded(new[]{actorId},false);
        var b2=CaptureBrokerSnap(2000);
        Check(!b2.OwnUnits[0].PlayerControlled,"Unchecked unit clears player_controlled");
        var allowedCmd=SurfaceCommandBrokerChecks.Command(b2,"allowed-after-return");
        Check(broker.Submit(ContractJson.Encode(allowedCmd),2100).Stage==FeedbackStage.Queued,"Returned unit command queues");
        Check(broker.ApplyNext(2200) && broker.TryTakeFeedback(out var allowedFb) && allowedFb!=null && allowedFb.Stage==FeedbackStage.TaskAdmitted,
            "Broker admits AI command once player returns control");

        // 4. DefaultToAi=false (opt-in delegation): units start under player control (even before first Observe),
        // pre-start toggle applies immediately, post-start toggle waits for next mission, aircraft launched from
        // a delegated deck inherit AI control, and explicit manual takeover is never reverted by deck propagation.
        var optIn=new PlayerUnitControl();
        Check(optIn.SetDefaultToAi(false),"SetDefaultToAi(false) applies before mission starts");
        Check(optIn.IsExcluded("opt-cvn") && optIn.IsAnyExcluded(new[]{"opt-cvn","opt-ship"}),"Units report excluded before first Observe when DefaultToAi is false");
        var optCvn=Unit("opt-cvn",UnitKind.Surface);
        var optShip=Unit("opt-ship",UnitKind.Surface);
        var optSnap0=Snap(1,1,0,new[]{optCvn,optShip});
        optIn.Observe(optSnap0);
        Check(optCvn.PlayerControlled && optShip.PlayerControlled,"Units start under player control when DefaultToAi is false");

        // Flipping back at t=0 before manual override re-applies immediately.
        Check(optIn.SetDefaultToAi(true),"Pre-start toggle applies at t=0");
        var optSnap0b=Snap(1,2,0,new[]{Unit("opt-cvn",UnitKind.Surface),Unit("opt-ship",UnitKind.Surface)});
        optIn.Observe(optSnap0b);
        Check(!optSnap0b.OwnUnits[0].PlayerControlled && !optSnap0b.OwnUnits[1].PlayerControlled,"Pre-start toggle restores AI delegation immediately");

        Check(optIn.SetDefaultToAi(false),"Pre-start toggle back to opt-in applies at t=0");
        var optSnap1=Snap(1,3,5,new[]{Unit("opt-cvn",UnitKind.Surface),Unit("opt-ship",UnitKind.Surface)});
        optIn.Observe(optSnap1);
        Check(optSnap1.OwnUnits[0].PlayerControlled && optSnap1.OwnUnits[1].PlayerControlled,"Mission begins with units under player control");

        // Post-start toggle does not hijack active units; waits until Clear().
        Check(!optIn.SetDefaultToAi(true),"Post-start toggle defers to next mission");
        var optSnap2=Snap(1,4,6,new[]{Unit("opt-cvn",UnitKind.Surface),Unit("opt-ship",UnitKind.Surface)});
        optIn.Observe(optSnap2);
        Check(optSnap2.OwnUnits[0].PlayerControlled && optSnap2.OwnUnits[1].PlayerControlled,"Active mission keeps current player control after mid-mission toggle");

        // Delegating the carrier lets aircraft launched from it inherit AI control even while defaultToAi is false,
        // while an explicit manual takeover on a spotting aircraft is NOT reverted by subsequent takeoff propagation.
        optIn.SetExcluded(new[]{"opt-cvn"},false);
        optIn.SetExcluded(new[]{"opt-air-manual"},true);
        optIn.RecordDeckLaunchAircraft("opt-cvn","opt-air-1");
        optIn.RecordDeckLaunchAircraft("opt-cvn","opt-air-manual");
        var optSnap3=Snap(1,5,10,new[]{Unit("opt-cvn",UnitKind.Surface),Unit("opt-ship",UnitKind.Surface),Unit("opt-air-1",UnitKind.Aircraft),Unit("opt-air-manual",UnitKind.Aircraft)},new[]{
            new BattlefieldEvent {Sequence=1,SimulationSeconds=10,Kind="own_aircraft_took_off",ActorId="opt-air-manual",DeckActorId="opt-cvn"}
        });
        optIn.Observe(optSnap3);
        Check(!optSnap3.OwnUnits[0].PlayerControlled && optSnap3.OwnUnits[1].PlayerControlled && !optSnap3.OwnUnits[2].PlayerControlled && optSnap3.OwnUnits[3].PlayerControlled,
            "Delegated deck propagates AI to new aircraft without overriding explicit manual player takeover");

        // Clear() on mission unload adopts the deferred next-mission default (true).
        optIn.Clear();
        var optSnapNext=Snap(2,1,0,new[]{Unit("opt-cvn",UnitKind.Surface)});
        optIn.Observe(optSnapNext);
        Check(!optSnapNext.OwnUnits[0].PlayerControlled,"Clear() adopts next-mission DefaultToAi=true");

        Console.WriteLine("Player unit control exclusion invariants passed (authored, offline).");
    }
}
