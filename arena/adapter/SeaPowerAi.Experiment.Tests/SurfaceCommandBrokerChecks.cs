using System;
using System.Reflection;
using System.Runtime.Serialization;
using System.Text;
using SeaPowerAi.Adapter.Core;
using SeaPowerAi.Contracts;

namespace SeaPowerAi.Experiment.Tests;

public static class SurfaceCommandBrokerChecks
{
    private static int assertions;
    private static void Check(bool value,string name) {assertions++;if (!value) throw new Exception("Surface broker invariant: "+name);}
    private static (SeaPower.Vessel,NativePlayerObservationSource,SurfaceCommandBroker,ObservationEnvelope) World()
    {
        var side=PlayerObservationChecks.World();side._taskforceUnits.Clear();var ship=new SeaPower.Vessel();side._taskforceUnits.Add(ship);
        var source=new NativePlayerObservationSource(Assembly.GetExecutingAssembly(),"authored-broker",allowSurfaceCommands:true);
        var snapshot=source.Capture().Observation!;
        var native=new NativeSurfaceNavigation(Assembly.GetExecutingAssembly(),source,requireExplicitSelection:true);
        if (!native.TrySelectActor(snapshot.SceneGeneration,snapshot.OwnUnits[0].ActorId,out _)) throw new Exception("Authored selection failed");
        snapshot=source.Capture().Observation!;
        // Authored trusted backend declaration only. The real read-only observer is NOT armed.
        var actor=snapshot.OwnUnits[0];actor.MovementOwner=MovementOwner.NativeRoute;actor.FormationControl=FormationControl.Independent;
        actor.Navigation=new ActionCapability {Availability=Availability.Eligible,Reason=CapabilityReason.Supported};actor.MaximumWaypoints=1;
        actor.CancelOwnTask=new ActionCapability {Availability=Availability.Eligible,Reason=CapabilityReason.Supported};
        var broker=new SurfaceCommandBroker(native);broker.Retain(snapshot,1000);
        return (ship,source,broker,snapshot);
    }
    internal static CommandEnvelope Command(ObservationEnvelope snapshot,string id="request-1")=>new CommandEnvelope {
        SchemaVersion=1,SessionId=snapshot.SessionId,SceneGeneration=snapshot.SceneGeneration,ObjectiveGeneration=snapshot.ObjectiveGeneration,
        ExecutionProfileId=snapshot.ExecutionProfileId,CommandId=id,ActorId=snapshot.OwnUnits[0].ActorId,SourceSnapshotSequence=snapshot.SnapshotSequence,
        MaxSnapshotWallAgeMs=10000,ValidUntilSimulationSeconds=snapshot.SimulationSeconds+10,Kind=CommandKind.Navigate,
        NavigationPolicy=NavigationPolicy.AllowNativeTacticalDeviations,Waypoints=new[] {new GeoPoint {LatitudeDegrees=30.01,LongitudeDegrees=40.02}}};
    private static CommandFeedback Submit(SurfaceCommandBroker broker,CommandEnvelope command,long now=1001)=>broker.Submit(ContractJson.Encode(command),now);
    private static void ControllerInterruptionReleasesOnlyOwnedWaypoint()
    {
        var (ship,_,broker,snapshot)=World();var command=Command(snapshot);
        var original=new SeaPower.GoToWaypointTask {_baseObject=ship,status=NodeCanvas.Framework.Status.Running};
        original._setCourse.value=false;original._setTurn.value=false;original._toCurrentPosition.value=false;
        original._waypointGeoPos.value=new SeaPower.GeoPosition(31,41);
        var originalNode=new NodeCanvas.BehaviourTrees.ActionNode {task=original};
        var originalConnection=new NodeCanvas.Framework.Connection {targetNode=originalNode};
        ship._userRoot.outConnections.Add(originalConnection);ship.CommandPosition=original._waypointGeoPos.value;
        Check(Submit(broker,command).Stage==FeedbackStage.Queued && broker.ApplyNext(1002),"waypoint over retained native route applies once");
        Check(broker.TryTakeFeedback(out var admitted) && admitted!.Stage==FeedbackStage.TaskAdmitted,"waypoint admitted before controller interruption");
        var owned=(SeaPower.GoToWaypointTask)((NodeCanvas.BehaviourTrees.ActionNode)ship._userRoot.outConnections[0].targetNode).task;
        owned.status=NodeCanvas.Framework.Status.Running;ship.CommandPosition=owned._waypointGeoPos.value;
        Check(broker.PollNative() && broker.TryTakeFeedback(out var running) && running!.Stage==FeedbackStage.NativeTaskRunning &&
            running.TaskId==admitted!.TaskId,"same admitted waypoint confirmed Running before takeover");

        var competingController=new object();ship.StateMachine.CurrentState=competingController;
        // Only the controller changes. The matching command position still makes exact deletion safe.
        Check(broker.PollNative(),"competing native controller interrupts the owned waypoint");
        Check(broker.TryTakeFeedback(out var interrupted),"interruption reaches worker feedback");
        var update=ContractJson.Decode<CommandFeedback>(ContractJson.Encode(interrupted!));
        Check(ContractValidation.Feedback(update)==null && update.Stage==FeedbackStage.Interrupted && update.TaskId==admitted!.TaskId &&
            update.ReasonCode=="native_interruption_exact_task_released" && update.InterruptionCheck=="movement_owner_not_native_route",
            "pre-cleanup check survives worker copy and wire roundtrip, separately from exact release");
        Check(ship._userRoot.DeleteCalls==1 && ship._userRoot.outConnections.Count==1 && ReferenceEquals(ship._userRoot.outConnections[0],originalConnection) &&
            ReferenceEquals(originalNode.task,original) && original.status==NodeCanvas.Framework.Status.Running &&
            ReferenceEquals(ship.StateMachine.CurrentState,competingController),"exact release preserves native route work and competing controller");
        var replay=Submit(broker,command);
        Check(replay.Stage==FeedbackStage.Interrupted && replay.InterruptionCheck==update.InterruptionCheck &&
            !broker.ApplyNext(1003) && !broker.PollNative() && !broker.TryTakeFeedback(out _) &&
            ship._userRoot.AddCalls==1 && ship._userRoot.DeleteCalls==1,"duplicate and later poll never reissue or delete again");
    }
    private static void AcceleratedQueueKeepsNativeExpiry()
    {
        Check(SurfaceCommandBroker.AllowsCommandRate(1,1) && SurfaceCommandBroker.AllowsCommandRate(2,2) &&
            SurfaceCommandBroker.AllowsCommandRate(3,5) && SurfaceCommandBroker.AllowsCommandRate(5,5) && SurfaceCommandBroker.AllowsCommandRate(10,10),
            "approved stock speeds may drain one command per command tick");
        Check(!SurfaceCommandBroker.AllowsCommandRate(2,1) && !SurfaceCommandBroker.AllowsCommandRate(3,2) &&
            !SurfaceCommandBroker.AllowsCommandRate(5,2) &&
            !SurfaceCommandBroker.AllowsCommandRate(10,5) && !SurfaceCommandBroker.AllowsCommandRate(20,10),
            "unapproved native compression cannot apply queued work");
        foreach (float rate in new[]{.1f,.2f,.5f,1,2,3,5,10,20,30,50,100,200,300,500,1000,2000,3000,5000})
            Check(SurfaceCommandBroker.AllowsCompanionCommandRate(rate),"companion admits each stock compression step");
        Check(!SurfaceCommandBroker.AllowsCompanionCommandRate(5001) && !SurfaceCommandBroker.AllowsCompanionCommandRate(double.NaN),"invalid compression is not admitted");
        foreach (int rate in new[]{5,10,100,5000})
        {
            var (ship,source,broker,snapshot)=World();var command=Command(snapshot);
            command.ValidUntilSimulationSeconds=snapshot.SimulationSeconds+30;
            Check(Submit(broker,command).Stage==FeedbackStage.Queued,"fresh command is queued before the accelerated interval");
            SeaPower.GameTime.TimeCompression=rate;SeaPower.GameTime.missionElapsedTime=snapshot.SimulationSeconds+31;
            Check(source.CurrentSimulationRate==rate && broker.ApplyNext(1000+31000/rate) && broker.TryTakeFeedback(out var update) &&
                update!.Stage==FeedbackStage.Rejected && update.ReasonCode=="invalid_expiry" && ship._userRoot.AddCalls==0,
                "native simulation expiration still wins while the snapshot is wall-clock fresh at the accelerated rate");
        }
        var (escort,reader,queue,frame)=World();
        SeaPower.GameTime.TimeCompression=5001;
        Check(Submit(queue,Command(frame,"rate-crossed")).Stage==FeedbackStage.Queued &&
            queue.ApplyNext(1250,SurfaceCommandBroker.AllowsCompanionCommandRate(reader.CurrentSimulationRate)) &&
            queue.TryTakeFeedback(out var rejected) && rejected!.Stage==FeedbackStage.Rejected && rejected.ReasonCode=="unsupported_time_compression" && escort._userRoot.AddCalls==0,
            "rate change before execution rejects queued command without mutation");
        SeaPower.GameTime.TimeCompression=100;
        Check(!queue.ApplyNext(1500,SurfaceCommandBroker.AllowsCompanionCommandRate(reader.CurrentSimulationRate)) &&
            Submit(queue,Command(frame,"fresh-100x"),1501).Stage==FeedbackStage.Queued &&
            queue.ApplyNext(1750,SurfaceCommandBroker.AllowsCompanionCommandRate(reader.CurrentSimulationRate)) &&
            queue.TryTakeFeedback(out var applied) && applied!.Stage==FeedbackStage.TaskAdmitted && escort._userRoot.AddCalls==1,
             "a still-fresh order can apply at high compression, without replaying the rejected command");
    }

    private static void DisplayMetadataDoesNotInvalidateQueuedOrders()
    {
        foreach (bool publishRefresh in new[]{false,true})
        {
            var (ship,source,broker,snapshot)=World();
            Check(Submit(broker,Command(snapshot)).Stage==FeedbackStage.Queued,"order queued under the original display metadata");
            SeaPower.OptionsManager.UseNatoNames=false;
            SeaPower.IniHandler.CacheVersion++;
            SeaPower.UnitMetadataProvider.Fixture._dataCacheVersion++;

            if (publishRefresh)
            {
                var refreshed=source.Capture().Observation!;
                Check(refreshed.ExecutionProfileId==snapshot.ExecutionProfileId,"display metadata refresh keeps the command profile unchanged");
                var actor=refreshed.OwnUnits[0];var previous=snapshot.OwnUnits[0];
                actor.MovementOwner=previous.MovementOwner;actor.FormationControl=previous.FormationControl;
                actor.Navigation=previous.Navigation;actor.MaximumWaypoints=previous.MaximumWaypoints;
                broker.Retain(refreshed,1002);
            }

            Check(broker.ApplyNext(1003) && broker.TryTakeFeedback(out var update) &&
                update!.Stage==FeedbackStage.TaskAdmitted && ship._userRoot.AddCalls==1,
                "display metadata churn cannot reject an otherwise valid native order before or after a refreshed snapshot");
        }
    }

    public static void Run()
    {
        AcceleratedQueueKeepsNativeExpiry();
        DisplayMetadataDoesNotInvalidateQueuedOrders();
        ControllerInterruptionReleasesOnlyOwnedWaypoint();
        var (ship,source,broker,snapshot)=World();var command=Command(snapshot);
        var receipt=Submit(broker,command);
        Check(receipt.Stage==FeedbackStage.Queued && receipt.TaskId==null && ship._userRoot.AddCalls==0,"worker admission cannot execute native work or claim native admission");
        receipt.Stage=FeedbackStage.ObservedEffect;receipt.ReasonCode="forged";
        Check(Submit(broker,command).Stage==FeedbackStage.Queued,"returned receipt cannot mutate trusted command history");
        Check(broker.ApplyNext(1002) && ship._userRoot.AddCalls==1,"one main-thread application inserts one native task");
        Check(broker.TryTakeFeedback(out var admitted) && admitted!.Stage==FeedbackStage.TaskAdmitted && admitted.MovementOwner==MovementOwner.Unknown &&
            ContractValidation.Feedback(admitted)==null,"task admission is not applied/observed-effect ownership success");
        string task=admitted!.TaskId!;
        string json=Encoding.UTF8.GetString(ContractJson.Encode(command));
        Check(broker.Submit(Encoding.UTF8.GetBytes(" \n"+json+"\n "),999999).Stage==FeedbackStage.TaskAdmitted && !broker.ApplyNext(1003) && ship._userRoot.AddCalls==1,
            "semantic duplicate replays prior feedback even after source-age expiry, never reissues native work");
        command.Waypoints![0].LatitudeDegrees+=.001;
        Check(Submit(broker,command).ReasonCode=="command_id_conflict" && ship._userRoot.AddCalls==1,"same ID with different semantic content conflicts");
        var cancel=Command(snapshot,"cancel-1");cancel.Kind=CommandKind.CancelOwnTask;cancel.Waypoints=null;cancel.NavigationPolicy=NavigationPolicy.Unspecified;cancel.TargetTaskId=task;
        Check(Submit(broker,cancel).Stage==FeedbackStage.Queued && broker.ApplyNext(1004),"cancellation authority comes from exact broker-owned registry, not a caller task assertion");
        Check(broker.TryTakeFeedback(out var cancelled) && cancelled!.Stage==FeedbackStage.Cancelled && ship._userRoot.outConnections.Count==0 &&
            ContractValidation.Feedback(cancelled)==null,"native exact-task absence confirms cancellation");

        foreach (Action<CommandEnvelope> change in new Action<CommandEnvelope>[] {
            c=>c.SessionId="foreign",c=>c.SceneGeneration++,c=>c.ExecutionProfileId="foreign-profile",c=>c.ActorId="foreign-actor",
            c=>c.SourceSnapshotSequence=999,c=>c.ValidUntilSimulationSeconds=29,c=>c.MaxSnapshotWallAgeMs=10001,
            c=>c.Waypoints=new[] {new GeoPoint(),new GeoPoint()},c=>c.NavigationPolicy=NavigationPolicy.ExclusiveAssignedRoute,
            c=>{c.Kind=CommandKind.SetSpeed;c.Waypoints=null;c.NavigationPolicy=NavigationPolicy.Unspecified;c.SpeedKnots=12;}})
        {
            (ship,source,broker,snapshot)=World();command=Command(snapshot);change(command);
            Check(Submit(broker,command).Stage==FeedbackStage.Rejected && !broker.ApplyNext(1002) && ship._userRoot.AddCalls==0,
                "foreign/stale/expired/unsupported/oversized request never reaches native application");
        }
        foreach (Action<SeaPower.Vessel,NativePlayerObservationSource> change in new Action<SeaPower.Vessel,NativePlayerObservationSource>[] {
            (_,s)=>s.Invalidate(),(s,_)=>s.Owned=false,(s,_)=>s.StateMachine.CurrentState=new object(),(s,_)=>s._playerCommandOverride=true,
            (s,_)=>s.Formation=new SeaPower.UnitFormation(),(_,s)=>SeaPower.GameTime.missionElapsedTime=41,(_,s)=>SeaPower.Globals.useAdvancedEvasion=false,
            (_,s)=>SeaPower.Globals.AllowControlOfEnemyUnits.Value=true})
        {
            (ship,source,broker,snapshot)=World();command=Command(snapshot);Submit(broker,command);change(ship,source);
            Check(broker.ApplyNext(1003) && broker.TryTakeFeedback(out var rejected) && rejected!.Stage==FeedbackStage.Rejected && ship._userRoot.AddCalls==0,
                "fresh main-thread authority/controller/clock/profile change defeats previously queued work");
        }
        (ship,source,broker,snapshot)=World();command=Command(snapshot);Submit(broker,command);
        Check(broker.ApplyNext(11002) && broker.TryTakeFeedback(out var stale) && stale!.ReasonCode=="stale_snapshot" && ship._userRoot.AddCalls==0,
            "queue wait counts toward adapter-measured snapshot wall age");
        (ship,source,broker,snapshot)=World();Submit(broker,Command(snapshot));SeaPower.GameTime.missionElapsedTime=35;
        Check(broker.ApplyNext(1002) && broker.TryTakeFeedback(out var timed) && timed!.SimulationSeconds==35,"native application feedback uses fresh engine time, not stale snapshot time");
        (ship,source,broker,snapshot)=World();snapshot.OwnUnits[0].Navigation.Availability=Availability.Unavailable;
        Check(Submit(broker,Command(snapshot)).Stage==FeedbackStage.Queued,"trusted DTO mutation after Retain cannot alter the detached admission registry");

        (ship,source,broker,snapshot)=World();
        for (int i=0;i<64;i++) Check(Submit(broker,Command(snapshot,"bounded-"+i)).Stage==FeedbackStage.Queued,"bounded ingress capacity");
        Check(Submit(broker,Command(snapshot,"overflow")).ReasonCode=="command_queue_full","command queue overflows explicitly, without evicting accepted work");
        for (int i=0;i<64;i++) Check(broker.ApplyNext(1002),"one reliable application outcome per queued command");
        Check(Submit(broker,Command(snapshot,"after-drain")).Stage==FeedbackStage.Queued && !broker.ApplyNext(1003) && ship._userRoot.AddCalls==1,
            "feedback backpressure prevents any further mutation before reserving reliable outcome capacity");
        Check(broker.TryTakeFeedback(out _) && broker.ApplyNext(1003) && ship._userRoot.AddCalls==1,"draining feedback resumes bounded processing, not order reassertion");

        (ship,source,broker,snapshot)=World();
        var activeCmd=Command(snapshot,"history-active");
        Check(Submit(broker,activeCmd).Stage==FeedbackStage.Queued && broker.ApplyNext(1002) && broker.TryTakeFeedback(out var activeFb) &&
            activeFb!.Stage==FeedbackStage.TaskAdmitted,"live work occupies one non-evictable history slot");
        CommandEnvelope? firstRejected=null;
        for (int i=0;i<255;i++)
        {
            command=Command(snapshot,"history-"+i);command.Waypoints![0].LatitudeDegrees=91;
            firstRejected??=command;
            Check(Submit(broker,command).Stage==FeedbackStage.Rejected,"rejected semantic requests retain bounded idempotency receipts");
        }
        Check(Submit(broker,Command(snapshot,"history-overflow")).ReasonCode=="command_history_full" && ship._userRoot.AddCalls==1,
            "history limit never silently reuses IDs/evicts live native work");
        long afterHorizon=1001+SurfaceCommandBroker.MinimumIdempotencyRetentionMs+1;
        var freshSnapshot=source.Capture().Observation!;
        var freshActor=freshSnapshot.OwnUnits[0];freshActor.MovementOwner=MovementOwner.NativeRoute;freshActor.FormationControl=FormationControl.Independent;
        freshActor.Navigation=new ActionCapability {Availability=Availability.Eligible,Reason=CapabilityReason.Supported};freshActor.MaximumWaypoints=1;
        freshActor.CancelOwnTask=new ActionCapability {Availability=Availability.Eligible,Reason=CapabilityReason.Supported};
        broker.Retain(freshSnapshot,afterHorizon);
        var afterCmd=Command(freshSnapshot,"history-after-horizon");
        Check(Submit(broker,afterCmd,afterHorizon+1).Stage==FeedbackStage.Queued,
            "terminal history entries past their replay horizon retire when capacity is needed");
        Check(Submit(broker,activeCmd,afterHorizon+2).Stage==FeedbackStage.TaskAdmitted && ship._userRoot.AddCalls==1,
            "active native work is never evicted from idempotency history even past the replay horizon");
        Check(Submit(broker,firstRejected!,afterHorizon+3).ReasonCode=="stale_snapshot" && ship._userRoot.AddCalls==1,
            "replaying a retired command past its horizon is still rejected and cannot execute");
        (ship,source,broker,snapshot)=World();Submit(broker,Command(snapshot,"stop-pending"));
        Check(broker.TryStop(out _) && broker.ApplyNext(1003) && broker.TryTakeFeedback(out var stopped) &&
            stopped!.ReasonCode=="stopped_before_native_admission" && ship._userRoot.AddCalls==0,"explicit stop rejects queued work without native admission");
        Check(Submit(broker,Command(snapshot,"after-stop")).ReasonCode=="command_broker_stopping","stopped broker cannot acquire new work");
        (ship,source,broker,snapshot)=World();Submit(broker,Command(snapshot));broker.ApplyNext(1002);source.Invalidate();
        Check(broker.TryStop(out _) && ship._userRoot.outConnections.Count==0,"explicit broker stop can release retained exact resources after source invalidation");
        var unarmedWorld=PlayerObservationChecks.World();unarmedWorld._taskforceUnits.Clear();ship=new SeaPower.Vessel();unarmedWorld._taskforceUnits.Add(ship);
        source=new NativePlayerObservationSource(Assembly.GetExecutingAssembly(),"authored-default-readonly");snapshot=source.Capture().Observation!;
        var alleged=snapshot.OwnUnits[0];alleged.Navigation=new ActionCapability {Availability=Availability.Eligible,Reason=CapabilityReason.Supported};
        alleged.MaximumWaypoints=1;alleged.FormationControl=FormationControl.Independent;alleged.MovementOwner=MovementOwner.NativeRoute;
        broker=new SurfaceCommandBroker(new NativeSurfaceNavigation(Assembly.GetExecutingAssembly(),source));broker.Retain(snapshot,1000);
        Submit(broker,Command(snapshot));broker.ApplyNext(1002);
        Check(broker.TryTakeFeedback(out var unarmed) && unarmed!.ReasonCode=="surface_commands_unarmed" && ship._userRoot.AddCalls==0,
            "read-only source constructor remains unarmed even if a trusted DTO is accidentally annotated with alleged eligibility");
        (ship,source,broker,snapshot)=World();command=Command(snapshot);
        json=Encoding.UTF8.GetString(ContractJson.Encode(command));
        foreach (string malformed in new[] {json.Replace("{","{\"admission_context\":{},",StringComparison.Ordinal),"null","{}"})
        {
            try {broker.Submit(Encoding.UTF8.GetBytes(malformed),1001);throw new Exception("Expected strict command JSON rejection");}
            catch (SerializationException) {Check(ship._userRoot.AddCalls==0,"unknown/forged admission or malformed JSON is not a native invocation");}
        }
        Console.WriteLine("Surface-command broker invariants passed: "+assertions+" (authored authority/native doubles; no game/model/transport arming).");
    }
}
