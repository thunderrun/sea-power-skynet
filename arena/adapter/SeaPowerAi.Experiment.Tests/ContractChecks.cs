using System;
using System.IO;
using System.Runtime.Serialization;
using System.Runtime.Serialization.Json;
using System.Text;
using System.Xml;
using SeaPowerAi.Contracts;

namespace SeaPowerAi.Experiment.Tests;

public static class ContractChecks
{
    private static int assertions;
    private static void Check(bool condition, string name)
    {
        assertions++;
        if (!condition) throw new Exception("Contract invariant: " + name);
    }
    private static CommandEnvelope Command() => new CommandEnvelope {
        SchemaVersion=ProtocolVersion.CandidateV1, SessionId="session-1", SceneGeneration=1, ObjectiveGeneration=2,
        ExecutionProfileId="native-ai-execution-v0", CommandId="cmd-1", SourceSnapshotSequence=5, ActorId="own-1",
        Kind=CommandKind.Navigate, MaxSnapshotWallAgeMs=2000, ValidUntilSimulationSeconds=35,
        NavigationPolicy=NavigationPolicy.AllowNativeTacticalDeviations,
        Waypoints=new[] { new GeoPoint { LatitudeDegrees=30, LongitudeDegrees=45 } } };
    private static AdmissionContext Context()
    {
        var context = new AdmissionContext { SessionId="session-1", SceneGeneration=1, ObjectiveGeneration=2,
            ExecutionProfileId="native-ai-execution-v0", ActorId="own-1", SourceSnapshotSequence=5,
            SourceSnapshotKnown=true, SourceSnapshotWallAgeMs=250, CurrentSimulationSeconds=30,
            Navigation=new ActionCapability {Availability=Availability.Eligible,Reason=CapabilityReason.Supported}, MaximumWaypoints=1,
            Speed=new ActionCapability {Availability=Availability.Eligible,Reason=CapabilityReason.Supported},
            CancelOwnTask=new ActionCapability {Availability=Availability.Eligible,Reason=CapabilityReason.Supported},
            ActorMaximumSpeedKnots=30, MovementOwner=MovementOwner.NativeRoute, FormationControl=FormationControl.Independent };
        context.ControlledActorIds.Add("own-1"); context.ControlledActorIds.Add("own-2");
        context.ActorOwnedTaskIds.Add("our-task-1");
        return context;
    }
    private static T ReadLoose<T>(string text) => (T)new DataContractJsonSerializer(typeof(T)).ReadObject(new MemoryStream(Encoding.UTF8.GetBytes(text)))!;
    private static T Read<T>(string text) where T : StrictMessage => ContractJson.Decode<T>(Encoding.UTF8.GetBytes(text));
    private static string Write<T>(T value) where T : StrictMessage
    {
        return Encoding.UTF8.GetString(ContractJson.Encode(value));
    }
    private static void Reject(Action<CommandEnvelope> change, string reason)
    {
        var command=Command(); change(command);
        Check(ContractValidation.Command(command,Context())==reason,reason);
    }

    public static void Run()
    {
        Check(ContractValidation.Command(Command(),Context())==null,"valid navigation is mechanically admissible");
        var json=Write(Command());
        Check(ContractValidation.Command(Read<CommandEnvelope>(json),Context())==null,"portable JSON round trip");
        Reject(c=>c.SchemaVersion=99,"unsupported_schema");
        Reject(c=>c.SessionId="old-session","stale_session");
        Reject(c=>c.SceneGeneration=2,"stale_session");
        Reject(c=>c.ObjectiveGeneration=1,"stale_objective");
        Reject(c=>c.ExecutionProfileId="different-assistance","execution_profile_changed");
        Reject(c=>c.SourceSnapshotSequence=4,"unknown_snapshot");
        Reject(c=>c.ActorId="opponent-1","foreign_actor");
        Reject(c=>c.ActorId="own-2","actor_context_mismatch");
        Reject(c=>c.MaxSnapshotWallAgeMs=100,"stale_snapshot");
        Reject(c=>c.MaxSnapshotWallAgeMs=int.MaxValue,"stale_snapshot");
        Reject(c=>c.ValidUntilSimulationSeconds=29,"invalid_expiry");
        Reject(c=>c.ValidUntilSimulationSeconds=double.NaN,"invalid_expiry");
        Reject(c=>c.ValidUntilSimulationSeconds=1000,"invalid_expiry");
        Reject(c=>c.CommandId="invalid|delimiter","invalid_identity");
        Reject(c=>c.Waypoints=Array.Empty<GeoPoint>(),"invalid_waypoints");
        Reject(c=>c.Waypoints=new GeoPoint[ContractValidation.MaximumWaypoints+1],"invalid_waypoints");
        Reject(c=>c.Waypoints![0].LatitudeDegrees=91,"invalid_waypoint");
        Reject(c=>c.Waypoints![0].LongitudeDegrees=double.PositiveInfinity,"invalid_waypoint");
        Reject(c=>c.NavigationPolicy=NavigationPolicy.Unspecified,"unsupported_navigation_policy_or_owner");
        Reject(c=>c.SpeedKnots=10,"unexpected_body");
        Reject(c=>c.TargetTaskId="native-task","unexpected_body");
        Reject(c=>c.Kind=(CommandKind)999,"unsupported_action");
        var aged=Context();aged.SourceSnapshotWallAgeMs=2001;
        Check(ContractValidation.Command(Command(),aged)=="stale_snapshot","adapter-measured snapshot age, not client time");
        var unknown=Context();unknown.SourceSnapshotKnown=false;
        Check(ContractValidation.Command(Command(),unknown)=="unknown_snapshot","unknown snapshot fails closed");
        var invalidContext=Context();invalidContext.MaximumAdmissionHorizonSeconds=double.NaN;
        Check(ContractValidation.Command(Command(),invalidContext)=="invalid_trusted_context","bad trusted policy fails closed");
        var unknownFields=ReadLoose<CommandEnvelope>(json.Substring(0,json.Length-1)+",\"invoke_method\":\"turn_off_all_ai\"}");
        Check(ContractValidation.Command(unknownFields,Context())=="unknown_fields","unknown privileged fields rejected");
        var nested=Command();nested.Waypoints=new[] {ReadLoose<GeoPoint>("{\"latitude_deg\":30,\"longitude_deg\":45,\"true_object_id\":\"enemy\"}")};
        Check(ContractValidation.Command(nested,Context())=="invalid_waypoint","unknown nested fields rejected");
        try { Read<CommandEnvelope>("{\"kind\":1}"); throw new Exception("missing required JSON should fail"); }
        catch (SerializationException) { Check(true,"required wire members"); }
        void BadJson(string value, string label)
        {
            try { Read<CommandEnvelope>(value); throw new Exception("Decoder accepted " + label); }
            catch (SerializationException) { Check(true,label); }
            catch (XmlException) { Check(true,label); }
        }
        BadJson(json.Substring(0,json.Length-1)+",\"invoke_method\":\"turn_off_all_ai\"}","codec rejects unknown fields before typed decoding");
        BadJson(json.Replace("\"kind\":1","\"kind\":1,\"kind\":2"),"duplicate JSON members rejected");
        BadJson(json.Replace("\"latitude_deg\":30","\"latitude_deg\":30,\"true_position\":123"),"nested unknown JSON fields rejected");
        BadJson(json.Replace("\"kind\":1","\"kind\":\"1\""),"enum string/number coercion rejected");
        BadJson("null","null root rejected");
        BadJson("{\"__type\":\"CommandEnvelope:#SeaPowerAi.Contracts\","+json.Substring(1),"root CLR type annotation rejected");
        BadJson(json.Replace("\"latitude_deg\":30","\"__type\":\"GeoPoint:#SeaPowerAi.Contracts\",\"latitude_deg\":30"),"nested CLR type annotation rejected");
        BadJson(json.Replace("\"kind\":1","\"kind\":1,\"k\\u0069nd\":2"),"escaped duplicate field rejected");
        BadJson(json.Replace("\"kind\":1","\"kind\":1.0"),"fractional enum rejected");
        BadJson(json.Replace("\"latitude_deg\":30","\"latitude_deg\":1e9999"),"overflow numeric literal rejected");
        BadJson(json+"{}","second root rejected");
        BadJson(json.Replace("\"kind\":1","\"kind\":01"),"leading-zero number rejected");
        BadJson(json.Replace("\"kind\":1","\"kind\":+1"),"leading-plus number rejected");
        BadJson(json.Replace("\"latitude_deg\":30","\"latitude_deg\":.5"),"missing integer-part number rejected");
        BadJson(json.Replace("\"latitude_deg\":30","\"latitude_deg\":30."),"missing fractional-part number rejected");
        BadJson(json.Substring(0,json.Length-1)+",}","trailing object comma rejected");
        BadJson(json.Replace("\"longitude_deg\":45}]","\"longitude_deg\":45},]"),"trailing array comma rejected");
        BadJson(json.Replace("\"actor_id\":\"own-1\"","\"actor_id\":\"own\n1\""),"unescaped string control rejected");
        BadJson(json.Replace("\"actor_id\":\"own-1\"","\"actor_id\":\"own\\v1\""),"non-JSON escape rejected");
        Check(Read<CommandEnvelope>(" \n"+json+"\t").CommandId=="cmd-1","ordinary JSON whitespace accepted");
        Check(Read<CommandEnvelope>(json.Replace("\"latitude_deg\":30","\"latitude_deg\":3e1")).Waypoints![0].LatitudeDegrees==30,"finite exponent for floating-point fields");
        var malformedUtf8=Encoding.UTF8.GetBytes(json.Replace("own-1","own-!"));
        malformedUtf8[Array.IndexOf(malformedUtf8,(byte)'!')]=255;
        try { ContractJson.Decode<CommandEnvelope>(malformedUtf8); throw new Exception("Expected UTF-8 rejection"); }
        catch (SerializationException) { Check(true,"malformed UTF-8 rejected before framework reader"); }

        var speed=Command();speed.Kind=CommandKind.SetSpeed;speed.Waypoints=null;speed.NavigationPolicy=NavigationPolicy.Unspecified;speed.SpeedKnots=12;
        Check(ContractValidation.Command(speed,Context())==null,"bounded speed");
        speed.SpeedKnots=31;Check(ContractValidation.Command(speed,Context())=="invalid_speed","speed capability bound");
        var cancel=Command();cancel.Kind=CommandKind.CancelOwnTask;cancel.Waypoints=null;cancel.NavigationPolicy=NavigationPolicy.Unspecified;cancel.TargetTaskId="native-authored-task";
        Check(ContractValidation.Command(cancel,Context())=="foreign_task","cannot cancel native/user work");
        cancel.TargetTaskId="our-task-1";Check(ContractValidation.Command(cancel,Context())==null,"cancel recorded actor-owned work");
        cancel.ActorId="own-2";Check(ContractValidation.Command(cancel,Context())=="actor_context_mismatch","cross-actor cancellation rejected");

        var recover=Command();recover.Kind=CommandKind.SetPlatformSetting;recover.Waypoints=null;recover.NavigationPolicy=NavigationPolicy.Unspecified;
        recover.SettingId="force-recover-launch";recover.SettingValue="start";recover.TargetActorId="own-2";
        var deckContext=Context();deckContext.PlatformCommand=true;
        Check(ContractValidation.Command(Read<CommandEnvelope>(Write(recover)),deckContext)==null,"Force Recover carries one exact same-side aircraft over the wire");
        deckContext.PlatformCommand=false;
        Check(ContractValidation.Command(recover,deckContext)=="unsupported_action","Force Recover requires the deck's current advertised capability");
        deckContext.PlatformCommand=true;
        foreach (var target in new[]{null,"own-1","opponent-1"})
        {
            recover.TargetActorId=target;
            Check(ContractValidation.Command(recover,deckContext)=="unexpected_body","Force Recover rejects missing, self and foreign aircraft IDs");
        }

        foreach (MovementOwner owner in Enum.GetValues(typeof(MovementOwner)))
        {
            var decision=MovementArbitration.Decide(owner,NavigationPolicy.ExclusiveAssignedRoute,true);
            if (owner==MovementOwner.NativeRoute) Check(decision==NavigationAdmission.Apply,"route owner");
            else if (owner==MovementOwner.NativeProsecution) Check(decision==NavigationAdmission.RequiresExplicitHandoff,"handoff is not applied");
            else if (owner==MovementOwner.Unknown) Check(decision==NavigationAdmission.Reject,"unknown owner");
            else Check(decision==NavigationAdmission.Defer,"emergency/guidance/human retained");
        }
        Check(MovementArbitration.Decide(MovementOwner.NativeProsecution,NavigationPolicy.AllowNativeTacticalDeviations,false)==NavigationAdmission.Defer,"classification defers cooperative route");
        Check(MovementArbitration.Decide(MovementOwner.NativeProsecution,NavigationPolicy.ExclusiveAssignedRoute,false)==NavigationAdmission.Reject,"unsupported handoff rejected");
        Check(MovementArbitration.Decide((MovementOwner)900,NavigationPolicy.ExclusiveAssignedRoute,true)==NavigationAdmission.Reject,"invalid owner rejected");
        Check(MovementArbitration.Decide(MovementOwner.NativeRoute,(NavigationPolicy)900,true)==NavigationAdmission.Reject,"invalid policy rejected");
        Check(MovementArbitration.Speed(MovementOwner.NativeEmergency)==NavigationAdmission.Defer,"speed cannot override native emergency");

        var observation=new ObservationEnvelope { SchemaVersion=1, SessionId="session-1", SceneGeneration=1, ObjectiveGeneration=2,
            ExecutionProfileId="native-ai-execution-v0", SnapshotSequence=5, SimulationSeconds=30, SimulationRate=1,
            Lane=ObservationLane.ControlledSideKnowledge,
            OwnUnits=new[] {new OwnUnitObservation {ActorId="own-1",Kind=UnitKind.Submarine,MovementOwner=MovementOwner.NativeProsecution}},
            Contacts=new[] {new ContactObservation {TrackId="track-1",AgeSimulationSeconds=3,LocationKind=ContactLocationKind.BearingOnly,BearingDegrees=90,BearingFromActorId="own-1"}} };
        Check(ContractValidation.Observation(Read<ObservationEnvelope>(Write(observation)),true)==null,"side-knowledge bearing-only observation round trip");
        using (var validated=new MemoryStream())
        {
            ContractJson.WriteValidated(validated,observation);
            Check(Encoding.UTF8.GetString(validated.ToArray())==Write(observation),"WriteValidated matches Write byte-for-byte");
        }
        var receivingUnit=observation.OwnUnits[0];var jammerTrack=observation.Contacts[0];
        receivingUnit.Position=new GeoPoint();
        receivingUnit.ElectronicWarfare=new ElectronicWarfareObservation{Jammed=true,JamBearingsTrueDegrees=new[]{0.0,290.0},JamBearingsObservedSimulationSeconds=29};
        jammerTrack.Details=new ContactDetails{TrackState=ContactTrackState.Unknown,Identification=ContactIdentification.Detected};
        jammerTrack.ElectronicWarfare=new ElectronicWarfareObservation{JammingObservedSimulationSeconds=28};
        var withJamming=Read<ObservationEnvelope>(Write(observation));
        Check(ContractValidation.Observation(withJamming,true)==null&&withJamming.Contacts[0].ElectronicWarfare!.JammingObservedSimulationSeconds==28&&
            withJamming.Contacts[0].PositionEstimate==null&&withJamming.OwnUnits[0].ElectronicWarfare!.JamBearingsTrueDegrees![0]==0,
            "reported jammer needs no position or identification; own bearings survive round trip");
        jammerTrack.ElectronicWarfare.Jammed=true;
        Check(ContractValidation.Observation(observation,true)=="invalid_contact_electronic_warfare","coverage requires identified contact");
        jammerTrack.ElectronicWarfare.Jammed=null;jammerTrack.Details.TrackState=ContactTrackState.Dormant;
        Check(ContractValidation.Observation(observation,true)=="invalid_contact_electronic_warfare","dormant contact has no current jamming cue");
        jammerTrack.Details=null;jammerTrack.ElectronicWarfare=null;
        receivingUnit.ElectronicWarfare.JamBearingsTrueDegrees![0]=360;
        Check(ContractValidation.Observation(observation,true)=="invalid_own_electronic_warfare","own bearings are true angles within the course circle");
        receivingUnit.ElectronicWarfare=null;
        var estimatedCoverage=new ElectronicWarfareObservation{Jammed=true,JamBearingsTrueDegrees=new[]{237.0}};
        observation.Contacts[0]=new ContactObservation{TrackId="position-1",LocationKind=ContactLocationKind.PositionEstimate,PositionEstimate=new GeoPoint(),
            Details=new ContactDetails{TrackState=ContactTrackState.Tracking,Identification=ContactIdentification.Identified},ElectronicWarfare=estimatedCoverage};
        Check(ContractValidation.Observation(Read<ObservationEnvelope>(Write(observation)),true)==null,"identified live fix can carry estimated bearings in snapshot time");
        observation.Contacts[0].Details!.TrackState=ContactTrackState.Unknown;
        Check(ContractValidation.Observation(observation,true)=="invalid_contact_electronic_warfare","extrapolated fix must not carry a current estimated jammer bearing");
        observation.Contacts[0]=jammerTrack;
        observation.Lane=ObservationLane.Referee;
        Check(ContractValidation.Observation(observation,true)=="forbidden_information_lane","referee truth never model input");
        Check(ContractValidation.Observation(observation,false)==null,"referee remains separately marked");
        observation.Lane=ObservationLane.ControlledSideKnowledge;
        observation.Contacts[0].AgeSimulationSeconds=null;
        Check(ContractValidation.Observation(Read<ObservationEnvelope>(Write(observation)),true)==null,"unknown age stays unknown rather than fresh zero");
        observation.Contacts[0]=new ContactObservation {TrackId="position-1",AgeSimulationSeconds=null,LocationKind=ContactLocationKind.PositionEstimate,PositionEstimate=new GeoPoint()};
        Check(ContractValidation.Observation(Read<ObservationEnvelope>(Write(observation)),true)==null,"unknown uncertainty radius does not invent an exact fix");
        observation.Contacts[0]=new ContactObservation {TrackId="track-1",LocationKind=ContactLocationKind.BearingOnly,BearingDegrees=90,BearingFromActorId="own-1"};
        observation.Contacts[0].PositionEstimate=new GeoPoint();
        Check(ContractValidation.Observation(observation,true)=="invalid_bearing_track","bearing-only cannot invent position");
        observation.Contacts[0].PositionEstimate=null;observation.Contacts[0].BearingFromActorId="opponent";
        Check(ContractValidation.Observation(observation,true)=="invalid_bearing_track","bearing origin must be controlled actor");
        observation.Contacts=Array.Empty<ContactObservation>();observation.OwnUnits=null!;
        Check(ContractValidation.Observation(observation,true)=="payload_limit","own roster is required");

        var feedback=new CommandFeedback {SchemaVersion=1,SessionId="session-1",SceneGeneration=1,ObjectiveGeneration=2,
            ExecutionProfileId="native-ai-execution-v0",CommandId="cmd-1",ActorId="own-1",TaskId="our-task-1",Stage=FeedbackStage.NativeTaskRunning,
            MovementOwner=MovementOwner.NativeProsecution,SimulationSeconds=55,ReasonCode="classification_active"};
        Check(ContractValidation.Feedback(feedback)==null,"native task running can coexist with conflicting controller");
        feedback.Stage=FeedbackStage.ActuationApplied;
        Check(ContractValidation.Feedback(feedback)=="conflicting_actuator_owner","cannot call classification-owned route applied");
        feedback.MovementOwner=MovementOwner.NativeRoute;
        Check(ContractValidation.Feedback(feedback)==null,"applied needs route ownership");
        feedback.TaskId=null;
        Check(ContractValidation.Feedback(feedback)=="missing_task_identity","task identity required after admission");
        feedback.Stage=FeedbackStage.Completed;feedback.MovementOwner=MovementOwner.Unknown;
        feedback.ReasonCode="native_new_order_requested_check_observation";
        Check(ContractValidation.Feedback(feedback)=="missing_task_identity","a completion without a task needs an explicit command-only receipt");
        feedback.CommandOnlyCompletion=true;
        Check(ContractValidation.Feedback(Read<CommandFeedback>(Write(feedback)))==null,
            "a command-only completion survives the codec without listing its reason in the validator");
        feedback.Stage=FeedbackStage.NativeTaskRunning;
        Check(ContractValidation.Feedback(feedback)=="invalid_command_only_completion","a command-only receipt cannot report task progress");
        feedback.Stage=FeedbackStage.Completed;feedback.TaskId="our-task-1";
        Check(ContractValidation.Feedback(feedback)=="invalid_command_only_completion","a command-only completion cannot carry a task ID");
        feedback.TaskId=null;feedback.MovementOwner=MovementOwner.NativeRoute;
        Check(ContractValidation.Feedback(feedback)=="invalid_command_only_completion","a command-only completion cannot claim movement ownership");
        feedback.MovementOwner=MovementOwner.Unknown;
        feedback.ReasonCode="native_route_partially_replaced";
        Check(ContractValidation.Feedback(feedback)=="invalid_command_only_completion","a partial replacement cannot declare a command-only completion");
        feedback.CommandOnlyCompletion=false;
        Check(ContractValidation.Feedback(feedback)=="missing_task_identity","taskless partial replacement cannot report completion");
        feedback.Stage=FeedbackStage.Interrupted;feedback.MovementOwner=MovementOwner.NativeRoute;
        Check(ContractValidation.Feedback(feedback)=="missing_task_identity","taskless partial replacement cannot claim movement ownership");

        var profile=new ExecutionProfileDeclaration {SchemaVersion=1,ProfileId="native-ai-execution-v0",GameAssemblySha256=new string('a',64),
            ControlledSideId="side-1",Role=ControlRole.PlayerBenchmark,Scope=ExecutionScope.WholeControlledSideExperiment,
            NativeSettings=new[] {new NativeSetting {Code="sub_ai_gate",Known=true,Value="true"}},
            AutomaticBehaviors=new[] {new AutomaticBehavior {Code="contact_classification",Kind=UnitKind.Submarine,Availability=Availability.Eligible,
                                         Reason=CapabilityReason.Supported,Source=BehaviorSource.Native,Observed=true},
                                     new AutomaticBehavior {Code="torpedo_evasion",Kind=UnitKind.Submarine,Availability=Availability.Eligible,
                                         Reason=CapabilityReason.Supported,Source=BehaviorSource.Native,Observed=false}}};
        Check(ContractValidation.Profile(Read<ExecutionProfileDeclaration>(Write(profile)))==null,"profile scope/settings distinguish eligibility from evidence");
        profile.NativeSettings[0].Known=false;
        Check(ContractValidation.Profile(profile)=="invalid_native_setting_value","unknown is not a silently known value");

        var ledger=new CommandLedger(2);string firstHash=new string('a',64),secondHash=new string('b',64);
        Check(ledger.Register("one",firstHash,0,100)==LedgerRegistration.New,"new command");
        Check(ledger.Register("one",firstHash,1,100)==LedgerRegistration.Duplicate,"duplicate does not redispatch");
        Check(ledger.Register("one",secondHash,1,100)==LedgerRegistration.Conflict,"same id different content rejected");
        Check(ledger.Register("two",firstHash,1,100)==LedgerRegistration.New,"second command");
        Check(ledger.Register("three",firstHash,200,300)==LedgerRegistration.Full,"in-flight work never evicted even after input expiry");
        ledger.MarkTerminal("one");
        Check(ledger.Register("three",firstHash,200,300)==LedgerRegistration.New && ledger.Count==2,"only terminal expired history retired");
        Check(!ledger.MarkTerminal("unknown"),"unknown completion cannot allocate ledger state");
        var tooMany=Command();tooMany.Waypoints=new[] {new GeoPoint(),new GeoPoint()};
        Check(ContractValidation.Command(tooMany,Context())=="invalid_waypoints","actor waypoint capacity can be below protocol ceiling");
        var excessive=Command();excessive.Waypoints=new GeoPoint[ContractValidation.MaximumWaypoints+1];
        try { ContractJson.Encode(excessive); throw new Exception("Expected encode array cap"); }
        catch (SerializationException) { Check(true,"encoder rejects oversized arrays before serialization"); }
        var hugeToken=Command();hugeToken.ActorId=new string('x',129);
        try { ContractJson.Encode(hugeToken); throw new Exception("Expected encode string cap"); }
        catch (SerializationException) { Check(true,"encoder rejects oversized strings before serialization"); }
        var nonfinite=Command();nonfinite.Waypoints![0].LatitudeDegrees=double.NaN;
        try { ContractJson.Encode(nonfinite); throw new Exception("Expected encode finite-number check"); }
        catch (SerializationException) { Check(true,"encoder cannot emit non-JSON NaN"); }
        try { ContractJson.Encode<CommandEnvelope>(null!); throw new Exception("Expected encode root check"); }
        catch (SerializationException) { Check(true,"encoder rejects null root"); }
        var largeObservation=new ObservationEnvelope {SchemaVersion=1,SessionId="session-1",SceneGeneration=1,ObjectiveGeneration=0,
             ExecutionProfileId="native-ai-execution-v0",SnapshotSequence=1,Lane=ObservationLane.ControlledSideKnowledge,
             OwnUnits=new OwnUnitObservation[256],Contacts=new ContactObservation[512],OwnWeaponsInFlight=new OwnWeaponInFlight[96]};
        for (int i=0;i<largeObservation.OwnUnits.Length;i++) largeObservation.OwnUnits[i]=new OwnUnitObservation {ActorId="own-"+i};
        for (int i=0;i<largeObservation.Contacts.Length;i++) largeObservation.Contacts[i]=new ContactObservation {TrackId="track-"+i};
        for (int i=0;i<largeObservation.OwnWeaponsInFlight.Length;i++)
            largeObservation.OwnWeaponsInFlight[i]=new OwnWeaponInFlight {ShotId="shot-"+i,LauncherId="own-1",Name="Test",WeaponType="Test"};
        var roundTrip=Read<ObservationEnvelope>(Write(largeObservation));
        Check(ContractValidation.Observation(roundTrip,true)==null && roundTrip.OwnWeaponsInFlight?.Length==96,
            "large roster, plot and in-flight weapon list fit one snapshot");
        var coast=new CoastalShipSelection {SessionId="session-1",SceneGeneration=1,
            ActorIds=Array.ConvertAll(largeObservation.OwnUnits,unit=>unit.ActorId)};
        Check(Read<CoastalShipSelection>(Write(coast)).ActorIds.Length==256,"coastal watch accepts the full own-unit roster");
        var join=Command();join.Kind=CommandKind.SetPlatformSetting;join.Waypoints=null;join.NavigationPolicy=NavigationPolicy.Unspecified;
        join.SettingId="join-formation";join.SettingValue="start";join.TargetActorId="own-2";
        var largeSide=Context();largeSide.PlatformCommand=true;
        foreach (var actor in coast.ActorIds) largeSide.ControlledActorIds.Add(actor);
        var largeRoster=new string[2048];
        largeRoster[0]="own-2";
        for(int i=1;i<largeRoster.Length;i++)largeRoster[i]="actor-"+(i+1000);
        foreach (var actor in largeRoster) largeSide.ControlledActorIds.Add(actor);
        join.TargetFormationRoster=largeRoster;
        var commandJson=Write(join);
        Check(Encoding.UTF8.GetByteCount(commandJson)>16384 && ContractValidation.Command(Read<CommandEnvelope>(commandJson),largeSide)==null,
            "large formation command survives the old 16 KiB cutoff and passes exact admission");
        feedback.Stage=FeedbackStage.Completed;feedback.MovementOwner=MovementOwner.Unknown;feedback.CommandOnlyCompletion=true;
        feedback.ReasonCode="native_setting_order_returned_check_observation";
        feedback.FormationRouteEffects=Array.ConvertAll(join.TargetFormationRoster,id=>new FormationRouteEffect {ActorId=id,RemovedWaypoints=1});
        var receipt=Read<CommandFeedback>(Write(feedback));
        Check(ContractValidation.Feedback(receipt)==null && receipt.FormationRouteEffects?.Length==largeRoster.Length,"large formation receipt keeps every affected actor");
        join.TargetFormationRoster[^1]="foreign-actor";
        Check(ContractValidation.Command(Read<CommandEnvelope>(Write(join)),largeSide)=="invalid_formation_roster","a late foreign actor still rejects the entire roster");
        coast.ActorIds=largeRoster;
        Check(Read<CoastalShipSelection>(Write(coast)).ActorIds.Length==largeRoster.Length,"large coastal selection survives serialization");
        largeObservation.OwnUnits=new OwnUnitObservation[3500];
        for (int i=0;i<largeObservation.OwnUnits.Length;i++) largeObservation.OwnUnits[i]=new OwnUnitObservation {ActorId="own-"+i};
        var largePayload=ContractJson.Encode(largeObservation);
        Check(largePayload.Length>1048576 && ContractValidation.Observation(ContractJson.Decode<ObservationEnvelope>(largePayload),true)==null,
            "snapshot codec preserves a valid picture above the former 1 MiB cutoff");
        var shot=new OwnWeaponInFlight {ShotId="shot-1",LauncherId="own-1",Name="AIM-54A",WeaponType="AR AAM"};
        Check(Read<OwnWeaponInFlight>(Write(shot)).WeaponDomain==null,"legacy in-flight weapon has no native chart domain");
        shot.WeaponDomain="missile";
        var classified=Read<OwnWeaponInFlight>(Write(shot));
        Check(classified.WeaponDomain=="missile"&&classified.WeaponType=="AR AAM","native chart domain preserves the weapon display label");
        Console.WriteLine("Candidate-v1 contract/arbitration invariants passed: " + assertions + " (offline, no game/model/credentials).");
    }
}
