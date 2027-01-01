using System;
using System.Runtime.Serialization;
using System.Text;
using SeaPowerAi.Contracts;

namespace SeaPowerAi.Experiment.Tests;

public static class CapabilityChecks
{
    private static int assertions;
    private static void Check(bool condition, string name)
    {
        assertions++;
        if (!condition) throw new Exception("Capability/task invariant: " + name);
    }

    private static ActionCapability Supported() => new ActionCapability {Availability=Availability.Eligible,Reason=CapabilityReason.Supported};
    private static OwnedTaskObservation Task(string id = "task-1") => new OwnedTaskObservation {
        TaskId=id, Kind=CommandKind.Navigate, State=OwnedTaskState.NativeRunning, ReasonCode="native_task_running"};
    private static ObservationEnvelope Observation() => new ObservationEnvelope {
        SchemaVersion=1, SessionId="session-1", SceneGeneration=1, ObjectiveGeneration=0, ExecutionProfileId="profile-1",
        SnapshotSequence=1, SimulationSeconds=30, SimulationRate=1, Lane=ObservationLane.ControlledSideKnowledge,
        OwnUnits=new[] {new OwnUnitObservation {ActorId="actor-1",Kind=UnitKind.Submarine,MovementOwner=MovementOwner.NativeProsecution,
            MovementOwnerReasonCode="classification_active",FormationControl=FormationControl.Independent,
            Navigation=Supported(),MaximumWaypoints=1,Speed=Supported(),MaximumSpeedKnots=30,CancelOwnTask=Supported(),
            OwnedTasksKnown=true,OwnedTasks=new[] {Task()}}} };
    private static CommandEnvelope Command(CommandKind kind) => new CommandEnvelope {
        SchemaVersion=1, SessionId="session-1", SceneGeneration=1, ObjectiveGeneration=0, ExecutionProfileId="profile-1",
        CommandId="cmd-1", SourceSnapshotSequence=1, ActorId="actor-1", MaxSnapshotWallAgeMs=2000, ValidUntilSimulationSeconds=35,
        Kind=kind, NavigationPolicy=kind == CommandKind.Navigate ? NavigationPolicy.AllowNativeTacticalDeviations : NavigationPolicy.Unspecified,
        Waypoints=kind == CommandKind.Navigate ? new[] {new GeoPoint()} : null,
        SpeedKnots=kind == CommandKind.SetSpeed ? 12 : (double?)null,
        TargetTaskId=kind == CommandKind.CancelOwnTask ? "task-1" : null };
    private static AdmissionContext Context()
    {
        var context = new AdmissionContext {SessionId="session-1",SceneGeneration=1,ObjectiveGeneration=0,ExecutionProfileId="profile-1",
            ActorId="actor-1",SourceSnapshotKnown=true,SourceSnapshotSequence=1,SourceSnapshotWallAgeMs=10,CurrentSimulationSeconds=30,
            Navigation=Supported(),MaximumWaypoints=1,Speed=Supported(),ActorMaximumSpeedKnots=30,CancelOwnTask=Supported(),
            MovementOwner=MovementOwner.NativeRoute,FormationControl=FormationControl.Independent};
        context.ControlledActorIds.Add("actor-1"); context.ActorOwnedTaskIds.Add("task-1");
        return context;
    }
    private static ExecutionProfileDeclaration Profile() => new ExecutionProfileDeclaration {
        SchemaVersion=1,ProfileId="profile-1",GameAssemblySha256=new string('a',64),ControlledSideId="side-1",
        Role=ControlRole.PlayerBenchmark,Scope=ExecutionScope.ControlledUnits,
        AutomaticBehaviors=new[] {new AutomaticBehavior {Code="contact_classification",Kind=UnitKind.Submarine,Source=BehaviorSource.Native,
            Availability=Availability.Eligible,Reason=CapabilityReason.Supported,Observed=true}} };
    private static void RejectObservation(Action<OwnUnitObservation> change, string reason)
    {
        var observation=Observation(); change(observation.OwnUnits[0]);
        Check(ContractValidation.Observation(observation,true)==reason,reason);
    }
    private static void BadJson<T>(string text, string label) where T : StrictMessage
    {
        try { ContractJson.Decode<T>(Encoding.UTF8.GetBytes(text)); throw new Exception("Decoder accepted " + label); }
        catch (SerializationException) { Check(true,label); }
    }
    private static string Json<T>(T value) where T : StrictMessage => Encoding.UTF8.GetString(ContractJson.Encode(value));

    public static void Run()
    {
        foreach (Availability availability in Enum.GetValues(typeof(Availability)))
        foreach (CapabilityReason reason in Enum.GetValues(typeof(CapabilityReason)))
        {
            bool expected = availability == Availability.Unknown ? reason == CapabilityReason.Unverified || reason == CapabilityReason.SettingUnknown :
                availability == Availability.Eligible ? reason == CapabilityReason.Supported :
                reason != CapabilityReason.Unverified && reason != CapabilityReason.Supported && reason != CapabilityReason.SettingUnknown;
            Check(ContractValidation.Capability(availability,reason)==expected,"availability/reason matrix " + availability + "/" + reason);
        }
        Check(!ContractValidation.Capability((ActionCapability?)null),"missing capability is not supported");
        Check(!ContractValidation.Capability((Availability)99,CapabilityReason.Supported),"invalid availability");
        Check(!ContractValidation.Capability(Availability.Unavailable,(CapabilityReason)99),"invalid reason");

        var observation=Observation();
        var decoded=ContractJson.Decode<ObservationEnvelope>(ContractJson.Encode(observation));
        Check(ContractValidation.Observation(decoded,true)==null,"current broker tasks/capabilities round trip");
        Check(decoded.OwnUnits[0].OwnedTasks[0].LastUpdateSimulationSeconds==null,"unknown task timestamp is not fresh zero");
        Check(decoded.OwnUnits[0].OwnedTasks[0].State==OwnedTaskState.NativeRunning && decoded.OwnUnits[0].MovementOwner==MovementOwner.NativeProsecution,
            "native running is not actuator ownership");
        Check(decoded.OwnUnits[0].ExclusiveNavigationHandoff.Availability==Availability.Unknown,"handoff defaults to unverified, never supported");
        var defaults=new OwnUnitObservation {ActorId="actor-1"};
        observation.OwnUnits=new[] {defaults};
        Check(ContractValidation.Observation(observation,true)==null,"unknown availability/controller/task registry is representable");
        Check(!defaults.OwnedTasksKnown && defaults.OwnedTasks.Length==0,"unknown registry is distinct from known empty");
        defaults.OwnedTasksKnown=true;
        Check(ContractValidation.Observation(observation,true)==null,"known-empty task registry is representable");

        RejectObservation(u=>u.Navigation=null!,"invalid_action_capability");
        RejectObservation(u=>u.Navigation.Reason=CapabilityReason.Unverified,"invalid_action_capability");
        RejectObservation(u=>u.Speed=new ActionCapability {Availability=Availability.Unavailable,Reason=CapabilityReason.SettingUnknown},"invalid_action_capability");
        RejectObservation(u=>u.MaximumWaypoints=0,"invalid_action_capability");
        RejectObservation(u=>u.MaximumWaypoints=9,"invalid_action_capability");
        RejectObservation(u=>u.MaximumSpeedKnots=null,"invalid_action_capability");
        RejectObservation(u=>u.MaximumSpeedKnots=double.PositiveInfinity,"invalid_action_capability");
        RejectObservation(u=>u.MaximumSpeedKnots=-1,"invalid_action_capability");
        RejectObservation(u=>{u.Navigation=new ActionCapability();u.MaximumWaypoints=0;u.ExclusiveNavigationHandoff=Supported();},"invalid_action_capability");
        RejectObservation(u=>{u.Navigation=new ActionCapability();u.MaximumWaypoints=1;},"invalid_action_capability");
        RejectObservation(u=>u.MovementOwnerReasonCode="","invalid_controller");
        RejectObservation(u=>u.FormationControl=(FormationControl)99,"invalid_controller");
        RejectObservation(u=>u.OwnedTasksKnown=false,"unknown_owned_tasks");
        RejectObservation(u=>{u.OwnedTasksKnown=false;u.OwnedTasks=Array.Empty<OwnedTaskObservation>();},"unknown_owned_tasks");
        RejectObservation(u=>u.OwnedTasks=null!,"payload_limit");
        RejectObservation(u=>u.OwnedTasks=new OwnedTaskObservation[9],"payload_limit");
        RejectObservation(u=>u.OwnedTasks=new[] {Task(),Task()},"invalid_owned_task");
        RejectObservation(u=>u.OwnedTasks[0]=null!,"invalid_owned_task");
        RejectObservation(u=>u.OwnedTasks[0].State=OwnedTaskState.Unknown,"invalid_owned_task");
        RejectObservation(u=>u.OwnedTasks[0].State=(OwnedTaskState)99,"invalid_owned_task");
        RejectObservation(u=>u.OwnedTasks[0].Kind=CommandKind.CancelOwnTask,"invalid_owned_task");
        RejectObservation(u=>u.OwnedTasks[0].TaskId="foreign|task","invalid_owned_task");
        RejectObservation(u=>u.OwnedTasks[0].ReasonCode="","invalid_owned_task");
        RejectObservation(u=>u.OwnedTasks[0].LastUpdateSimulationSeconds=31,"invalid_task_clock");
        RejectObservation(u=>u.OwnedTasks[0].LastUpdateSimulationSeconds=-1,"invalid_task_clock");
        RejectObservation(u=>u.OwnedTasks[0].LastUpdateSimulationSeconds=double.NaN,"invalid_task_clock");
        foreach (OwnedTaskState state in Enum.GetValues(typeof(OwnedTaskState)))
        {
            if (state==OwnedTaskState.Unknown) continue;
            observation=Observation(); observation.OwnUnits[0].OwnedTasks[0].State=state;
            observation.OwnUnits[0].OwnedTasks[0].LastUpdateSimulationSeconds=30;
            Check(ContractValidation.Observation(observation,true)==null,"owned task state " + state);
        }
        observation=Observation();
        observation.OwnUnits=new[] {observation.OwnUnits[0],new OwnUnitObservation {ActorId="actor-2",OwnedTasksKnown=true,OwnedTasks=new[] {Task()}}};
        Check(ContractValidation.Observation(observation,true)=="invalid_owned_task","same task handle cannot be advertised for two actors");

        foreach (CommandKind kind in new[] {CommandKind.Navigate,CommandKind.SetSpeed,CommandKind.CancelOwnTask})
        {
            var context=Context();
            Check(ContractValidation.Command(Command(kind),context)==null,"supported " + kind);
            ActionCapability capability = kind == CommandKind.Navigate ? context.Navigation : kind == CommandKind.SetSpeed ? context.Speed : context.CancelOwnTask;
            capability.Availability=Availability.Unknown; capability.Reason=CapabilityReason.Unverified;
            if (kind==CommandKind.Navigate) context.MaximumWaypoints=0;
            Check(ContractValidation.Command(Command(kind),context)=="action_availability_unknown","unknown action fails closed " + kind);
            capability.Availability=Availability.Unavailable; capability.Reason=CapabilityReason.BackendNotImplemented;
            Check(ContractValidation.Command(Command(kind),context)=="unsupported_action","unimplemented action fails closed " + kind);
            capability.Availability=Availability.Eligible;
            Check(ContractValidation.Command(Command(kind),context)=="invalid_trusted_context","contradictory trusted capability rejected " + kind);
        }
        var cancellationOnly=Context(); cancellationOnly.Navigation=new ActionCapability();cancellationOnly.MaximumWaypoints=0;
        cancellationOnly.Speed=new ActionCapability();cancellationOnly.ActorMaximumSpeedKnots=null;
        Check(ContractValidation.Command(Command(CommandKind.CancelOwnTask),cancellationOnly)==null,"safe cancellation need not advertise navigation/speed");
        var missingLimit=Context();missingLimit.ActorMaximumSpeedKnots=null;
        Check(ContractValidation.Command(Command(CommandKind.SetSpeed),missingLimit)=="invalid_trusted_context","unknown max speed cannot become zero/default eligibility");
        var unavailable=Observation();unavailable.OwnUnits[0].Speed=new ActionCapability {Availability=Availability.Unavailable,Reason=CapabilityReason.SettingDisabled};
        unavailable.OwnUnits[0].MaximumSpeedKnots=null;
        Check(ContractValidation.Observation(unavailable,true)==null,"unavailable speed may have unknown limits");

        foreach (FormationControl formation in Enum.GetValues(typeof(FormationControl)))
        {
            var context=Context();context.FormationControl=formation;
            foreach (var kind in new[] {CommandKind.Navigate,CommandKind.SetSpeed})
                Check(ContractValidation.Command(Command(kind),context)==(formation==FormationControl.Independent ? null : "unsupported_formation_control"),
                    "no implicit leader propagation/follower detachment " + formation + "/" + kind);
            Check(ContractValidation.Command(Command(CommandKind.CancelOwnTask),context)==null,"exact safe cancel independent of formation state");
        }
        var exclusive=Command(CommandKind.Navigate);exclusive.NavigationPolicy=NavigationPolicy.ExclusiveAssignedRoute;
        var prosecution=Context();prosecution.MovementOwner=MovementOwner.NativeProsecution;
        Check(ContractValidation.Command(exclusive,prosecution)=="unsupported_navigation_policy_or_owner","unverified handoff is never inferred");
        prosecution.ExclusiveNavigationHandoff=Supported();
        Check(ContractValidation.Command(exclusive,prosecution)==null &&
            MovementArbitration.Decide(prosecution.MovementOwner,exclusive.NavigationPolicy,true)==NavigationAdmission.RequiresExplicitHandoff,
            "supported handoff still requires native implementation, not immediate Apply");

        var profile=Profile();
        Check(ContractValidation.Profile(ContractJson.Decode<ExecutionProfileDeclaration>(ContractJson.Encode(profile)))==null,"profile reason/source/evidence round trip");
        profile.AutomaticBehaviors[0].Source=BehaviorSource.Harness;
        var harness=ContractJson.Decode<ExecutionProfileDeclaration>(ContractJson.Encode(profile));
        Check(ContractValidation.Profile(harness)==null && harness.AutomaticBehaviors[0].Source==BehaviorSource.Harness,
            "harness assistance remains explicitly attributed, not native evidence");
        profile.AutomaticBehaviors[0].Source=BehaviorSource.Unknown;
        Check(ContractValidation.Profile(profile)=="invalid_automatic_behavior","unattributed producer rejected");
        profile=Profile();profile.AutomaticBehaviors[0].Kind=UnitKind.Unknown;
        Check(ContractValidation.Profile(profile)=="invalid_automatic_behavior","unknown platform cannot assert a blanket automatic behavior");
        profile=Profile();profile.AutomaticBehaviors[0].Reason=CapabilityReason.SettingUnknown;
        Check(ContractValidation.Profile(profile)=="invalid_automatic_behavior","unresolved settings cannot imply eligibility");
        profile.AutomaticBehaviors[0].Availability=Availability.Unknown;
        Check(ContractValidation.Profile(profile)==null,"historical observation does not fabricate current eligibility");
        profile.AutomaticBehaviors=new[] {profile.AutomaticBehaviors[0],profile.AutomaticBehaviors[0]};
        Check(ContractValidation.Profile(profile)=="invalid_automatic_behavior","cannot double-count the same producer/platform");

        var wire=Json(Observation());
        BadJson<ObservationEnvelope>(wire.Replace("\"reason\":1","\"reason\":1,\"invoke_method\":\"enable_ai\""),"nested capability cannot smuggle a native RPC");
        BadJson<ObservationEnvelope>(wire.Replace("\"availability\":2,",""),"missing required capability status rejected, not defaulted");
        BadJson<ObservationEnvelope>(wire.Replace("\"owned_tasks_known\":true,",""),"missing task-knowledge flag rejected");
        BadJson<ObservationEnvelope>(wire.Replace("\"reason_code\":\"native_task_running\"","\"reason_code\":\"native_task_running\",\"true_target_id\":\"hidden\""),
            "task descriptions cannot add hidden target fields");
        BadJson<ObservationEnvelope>(wire.Replace("\"formation_control\":1","\"formation_control\":\"1\""),"formation enum coercion rejected");
        BadJson<ObservationEnvelope>(wire.Replace("\"navigation\":{\"availability\":2,\"reason\":1}","\"navigation_available\":true"),
            "legacy capability Boolean is not a supported fallback");
        BadJson<ExecutionProfileDeclaration>(Json(Profile()).Replace(",\"source\":1",""),"missing behavior attribution rejected");
        BadJson<ExecutionProfileDeclaration>(Json(Profile()).Replace("\"observed\":true","\"native_observed\":true"),
            "legacy evidence flag cannot lose source attribution");
        var nullCapability=ContractJson.Decode<ObservationEnvelope>(Encoding.UTF8.GetBytes(wire.Replace("\"navigation\":{\"availability\":2,\"reason\":1}","\"navigation\":null")));
        Check(ContractValidation.Observation(nullCapability,true)=="invalid_action_capability","explicit null capability fails semantic validation");
        var tooMany=Observation();tooMany.OwnUnits[0].OwnedTasks=new OwnedTaskObservation[9];
        try { ContractJson.Encode(tooMany); throw new Exception("Expected task-array limit"); }
        catch (SerializationException) { Check(true,"task-array bound before encoding"); }
        var taskJson=Json(Task());
        var oversizedTasks="[" + string.Join(",",new[] {taskJson,taskJson,taskJson,taskJson,taskJson,taskJson,taskJson,taskJson,taskJson}) + "]";
        BadJson<ObservationEnvelope>(wire.Replace("["+taskJson+"]",oversizedTasks),"task-array bound before typed decoding");

        var maximum=Observation();maximum.OwnUnits=new OwnUnitObservation[256];
        maximum.Contacts=new ContactObservation[512];
        for (int i=0;i<maximum.OwnUnits.Length;i++)
        {
            var unit=Observation().OwnUnits[0];unit.ActorId="actor-"+i;
            unit.OwnedTasks=new OwnedTaskObservation[ContractValidation.MaximumOwnedTasksPerUnit];
            for (int task=0;task<unit.OwnedTasks.Length;task++) unit.OwnedTasks[task]=Task("task-"+i+"-"+task);
            maximum.OwnUnits[i]=unit;
        }
        for (int i=0;i<maximum.Contacts.Length;i++) maximum.Contacts[i]=new ContactObservation {TrackId="track-"+i};
        Check(ContractValidation.Observation(ContractJson.Decode<ObservationEnvelope>(ContractJson.Encode(maximum)),true)==null,
             "large own roster and contact plot fit the codec with full per-unit tasks");
        Console.WriteLine("Capability/task invariants passed: " + assertions + " (offline, no game/model/credentials).");
    }
}
