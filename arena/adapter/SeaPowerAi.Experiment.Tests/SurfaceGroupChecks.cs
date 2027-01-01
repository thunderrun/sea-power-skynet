using System;
using System.Reflection;
using SeaPowerAi.Adapter.Core;
using SeaPowerAi.Contracts;

namespace SeaPowerAi.Experiment.Tests;

/// <summary>Two independent members, not a formation or evidence of game movement.</summary>
public static class SurfaceGroupChecks
{
    private static void Check(bool value,string name) {if (!value) throw new Exception("Surface group invariant: "+name);}
    private static (SeaPower.Vessel[],NativePlayerObservationSource,NativeSurfaceNavigation,SurfaceCommandBroker,PlayerCapture) World()
    {
        var side=PlayerObservationChecks.World();side._taskforceUnits.Clear();
        var ships=new[] {new SeaPower.Vessel(),new SeaPower.Vessel(),new SeaPower.Vessel()};
        foreach (var ship in ships) side._taskforceUnits.Add(ship);
        var source=new NativePlayerObservationSource(Assembly.GetExecutingAssembly(),"authored-group",allowSurfaceCommands:true);
        var first=source.Capture();var ids=new[] {first.Observation!.OwnUnits[0].ActorId,first.Observation.OwnUnits[1].ActorId};
        var native=new NativeSurfaceNavigation(Assembly.GetExecutingAssembly(),source,requireExplicitSelection:true);
        ships[1].Formation=new SeaPower.UnitFormation();
        Check(!native.TrySelectActors(first.SceneGeneration,ids,out _),"unsupported member prevents partial profile selection");
        ships[1].Formation=null;
        Check(native.TrySelectActors(first.SceneGeneration,ids,out _),"exactly two current independent actors frozen together");
        Check(!native.TrySelectActor(first.SceneGeneration,first.Observation.OwnUnits[2].ActorId,out _),"membership cannot expand after selection");
        var capture=source.Capture(1000);native.ProjectCapabilities(capture.Observation!);
        var settings=capture.Profile!.NativeSettings;
        Check(Array.Exists(settings,s=>s.Code=="command_backend" && s.Known && s.Value==NativeSurfaceNavigation.GroupBackendCode) &&
            Array.Exists(settings,s=>s.Code=="command_actor_ids" && s.Known && s.Value==string.Join(",",ids)),"group profile explicitly names bounded members");
        Check(capture.Observation!.OwnUnits[0].Navigation.Availability==Availability.Eligible &&
            capture.Observation.OwnUnits[1].Navigation.Availability==Availability.Eligible &&
            capture.Observation.OwnUnits[2].Navigation.Availability==Availability.Unavailable,"unselected third actor remains read-only");
        var broker=new SurfaceCommandBroker(native);broker.Retain(capture.Observation,1000);
        return (ships,source,native,broker,capture);
    }
    private static CommandEnvelope Command(ObservationEnvelope row,int member,string id,string? task=null)
    {
        var command=SurfaceCommandBrokerChecks.Command(row,id);command.ActorId=row.OwnUnits[member].ActorId;
        if (task!=null) {command.Kind=CommandKind.CancelOwnTask;command.Waypoints=null;command.NavigationPolicy=NavigationPolicy.Unspecified;command.TargetTaskId=task;}
        return command;
    }
    private static void QueueBoth(SurfaceCommandBroker broker,ObservationEnvelope row)
    {
        for (int i=0;i<2;i++) Check(broker.Submit(ContractJson.Encode(Command(row,i,"member-"+i)),1001).Stage==FeedbackStage.Queued,"members admitted independently on worker");
    }
    private static CommandFeedback Applied(SurfaceCommandBroker broker,long wall)
    {
        Check(broker.ApplyNext(wall),"main-thread application available");
        Check(broker.TryTakeFeedback(out var result),"application feedback available");
        return result!;
    }
    private static string[] StartBoth(SeaPower.Vessel[] ships,SurfaceCommandBroker broker,ObservationEnvelope row)
    {
        QueueBoth(broker,row);var tasks=new string[2];
        for (int i=0;i<2;i++)
        {
            var result=Applied(broker,1002+i);
            Check(result.Stage==FeedbackStage.TaskAdmitted && result.ActorId==row.OwnUnits[i].ActorId,"each task result retains its actor");tasks[i]=result.TaskId!;
            var task=(SeaPower.GoToWaypointTask)((NodeCanvas.BehaviourTrees.ActionNode)ships[i]._userRoot.outConnections[0].targetNode).task;
            task.status=NodeCanvas.Framework.Status.Running;ships[i].CommandPosition=task._waypointGeoPos.value;
        }
        Check(tasks[0]!=tasks[1],"native task identities cannot collide between members");return tasks;
    }
    public static void Run()
    {
        var (ships,source,native,broker,capture)=World();var row=capture.Observation!;var tasks=StartBoth(ships,broker,row);
        Check(broker.PollNative(),"both member tasks polled without a world scan");
        for (int i=0;i<2;i++) Check(broker.TryTakeFeedback(out var running) && running!.Stage==FeedbackStage.NativeTaskRunning,"Running reported separately per member, not effect");
        var next=source.Capture(1005);native.ProjectCapabilities(next.Observation!);broker.Retain(next.Observation!,1005);row=next.Observation!;
        Check(next.Profile!.ProfileId==capture.Profile!.ProfileId && row.OwnUnits[0].OwnedTasks[0].TaskId==tasks[0] && row.OwnUnits[1].OwnedTasks[0].TaskId==tasks[1],"stable profile and per-actor observed owned tasks");
        Check(broker.Submit(ContractJson.Encode(Command(row,0,"cross-member",tasks[1])),1006).Stage==FeedbackStage.Rejected,"member one cannot release member two's task");
        Check(broker.Submit(ContractJson.Encode(Command(row,0,"release-one",tasks[0])),1006).Stage==FeedbackStage.Queued && broker.ApplyNext(1007),"exact first-member release admitted");
        Check(broker.TryTakeFeedback(out var released) && released!.Stage==FeedbackStage.Cancelled && ships[0]._userRoot.outConnections.Count==0 &&
            ships[1]._userRoot.outConnections.Count==1 && ships[1].CommandPosition!=null && ships[2]._userRoot.AddCalls==0,"first cleanup preserves other member and foreign actor");
        source.Invalidate();Check(broker.TryStop(out _) && ships[1]._userRoot.outConnections.Count==0,"stop cleans remaining pre-retained member after observation invalidation");

        (ships,source,native,broker,capture)=World();row=capture.Observation!;QueueBoth(broker,row);ships[0].Formation=new SeaPower.UnitFormation();
        Check(broker.ApplyNext(1002) && broker.TryTakeFeedback(out var rejected) && rejected!.Stage==FeedbackStage.Rejected && ships[0]._userRoot.AddCalls==0,"fresh first-member formation change defeats queued command");
        Check(broker.ApplyNext(1003) && broker.TryTakeFeedback(out var admitted) && admitted!.Stage==FeedbackStage.TaskAdmitted && ships[1]._userRoot.AddCalls==1,"one member rejection does not cancel unrelated member admission");
        Check(broker.TryStop(out _),"partial admission cleans only the accepted member");

        (ships,source,native,broker,capture)=World();row=capture.Observation!;StartBoth(ships,broker,row);
        ships[0].CommandPosition=new SeaPower.GeoPosition(31,41);
        Check(broker.PollNative(),"member interruption and unaffected member progress reported");
        bool interrupted=false,runningOther=false;
        while (broker.TryTakeFeedback(out var update))
        {
            interrupted|=update!.ActorId==row.OwnUnits[0].ActorId && update.ReasonCode=="native_interruption_cleanup_unconfirmed" &&
                update.InterruptionCheck=="running_command_position_mismatch";
            runningOther|=update.ActorId==row.OwnUnits[1].ActorId && update.Stage==FeedbackStage.NativeTaskRunning;
        }
        Check(interrupted && runningOther && !broker.PollNative() && ships[0]._userRoot.DeleteCalls==0,"unsafe cleanup is not retried per tick and does not freeze another member");
        Check(!broker.TryStop(out _) && ships[0]._userRoot.DeleteCalls==0 && ships[1]._userRoot.outConnections.Count==0,"partial stop preserves newer human work while releasing safe member");
        int outcomes=0;while (broker.TryTakeFeedback(out _)) outcomes++;
        Check(outcomes==2,"stop reserves a reliable outcome for each accepted member");
        Console.WriteLine("Surface-group checks passed (two independent authored native doubles; no formation, game movement or model claim).");
    }
}
