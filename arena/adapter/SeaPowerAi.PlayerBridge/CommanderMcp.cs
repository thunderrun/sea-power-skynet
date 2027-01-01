#nullable enable
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using SeaPower;
using SeaPowerAi.Adapter.Core;
using SeaPowerAi.Contracts;
using SeaPowerAi.PlayerBridge;

namespace SeaPowerAi.Skynet;

/// <summary>
/// Local player transport for Commander's C# adapter. Everything here, including
/// Submit and feedback draining, runs on Unity's main thread. The in-game AI
/// owns a different connection and excludes MCP writes while it is in command.
/// </summary>
internal sealed class CommanderMcp
{
    private static readonly Stopwatch clock = Stopwatch.StartNew();
    private static CommanderMcp? active;
    private static string? assemblyHash;
    internal static Func<bool>? PlayerAiActive;
    internal static BepInEx.Logging.ManualLogSource? PluginLog;
    private readonly int world = SessionRegistry.WorldGeneration;
    private readonly NativePlayerObservationSource source;
    private readonly NativeSurfaceNavigation navigation;
    private readonly NativePlatformControls controls;
    private readonly NativeCompanionOrders companion;
    private readonly NativeSurfaceEngagement engagement;
    private readonly NativeRadioIdentification radio;
    private readonly NativeBattlefieldHooks events;
    private readonly NativeJammingObservation? jamming;
    private NativeReferenceBook? references;
    private readonly SurfaceCommandBroker broker;
    private readonly Queue<JObject> feedback = new Queue<JObject>();
    private readonly Dictionary<int,OwnUnitObservation> actors = new Dictionary<int,OwnUnitObservation>();
    private long lastPoll;
    private int frame = -1;
    private bool selected;
    private string context = "";
    internal ObservationEnvelope Row { get; private set; } = null!;
    internal static string BrokerName => typeof(SurfaceCommandBroker).FullName;

    private static string Verify(Assembly game)
    {
        if (assemblyHash != null) return assemblyHash;
        using var sha = SHA256.Create();
        using var file = File.OpenRead(game.Location);
        var hash = BitConverter.ToString(sha.ComputeHash(file)).Replace("-", "").ToLowerInvariant();
        if (!NativePlayerObservationSource.IsSupportedAssembly(hash, game.ManifestModule.ModuleVersionId.ToString("D")))
            throw new ApiException(409, "unsupported_game_build", "Commander has no bindings for this game build.", false);
        return assemblyHash = hash;
    }

    private CommanderMcp()
    {
        Assembly game = typeof(GameMain).Assembly;
        source = new NativePlayerObservationSource(game, "mcp-" + Guid.NewGuid().ToString("N"),
            allowSurfaceCommands:true, capturePlayerObjectives:true, captureMissionBriefing:true,
            surfaceEngagementMode:NativeSurfaceEngagement.PlatformMode, enableRadioIdentification:true,
            companionIdentity:new CompanionMatchIdentity(), maximumCommandRate:SurfaceCommandBroker.MaximumCompanionSimulationRate,
            gameAssemblySha256:Verify(game)) { CollectClassificationDiagnostics=false };
        navigation = new NativeSurfaceNavigation(game,source,requireExplicitSelection:true);
        navigation.IsScenarioWaypoint=ScenarioWaypoints.Contains;
        controls = new NativePlatformControls(game,source);
        controls.Companion = companion = new NativeCompanionOrders(game,source);
        engagement = new NativeSurfaceEngagement(game,source,observeNativeEngagements:true);
        radio = new NativeRadioIdentification(game,source);
        events = new NativeBattlefieldHooks(game,new NativeBattlefieldTelemetry(game,source),navigation,
            dismiss:false,landings:new NativeLandingObservation(game,source),
            takeoffs:new NativeTakeoffObservation(game,source),engagement:engagement);
        if (PluginLog!=null) jamming = new NativeJammingObservation(source,PluginLog);
        try { references = new NativeReferenceBook(game); }
        catch (MissingMemberException) { Core.Log("Commander range reference unavailable"); }
        broker = new SurfaceCommandBroker(navigation,engagement,radio,controls);
    }

    internal static void Reset()
    {
        var old = active;
        active = null;
        if (old == null) return;
        try { old.broker.TryStop(out _); }
        catch (Exception e) { Core.Log("Commander cleanup: " + e.Message); }
        old.events.Stop();
        old.jamming?.Stop();
        old.source.Invalidate();
    }

    internal static void Tick()
    {
        if (active == null) return;
        if (active.world != SessionRegistry.WorldGeneration) { Reset(); return; }
        if (clock.ElapsedMilliseconds - active.lastPoll >= 250) active.Poll();
    }

    private void Poll()
    {
        lastPoll = clock.ElapsedMilliseconds;
        if (!selected) return;
        broker.PollNative();
        Drain();
    }

    internal static CommanderMcp Current(bool fresh=false)
    {
        if (!Core.IsMain) throw new ApiException(500,"off_main_thread","Commander requires the Unity thread.",false);
        if (System.Environment.GetEnvironmentVariable("SKYNET_ARENA")=="1")
            throw new ApiException(403,"duel_isolated","Private matches only accept side-specific Commander links.",false);
        if (active != null && active.world != SessionRegistry.WorldGeneration) Reset();
        var session = active ??= new CommanderMcp();
        if (fresh || session.frame != UnityEngine.Time.frameCount)
            session.Refresh();
        return session;
    }

    private PlayerCapture Capture()
    {
        var capture = source.Capture(clock.ElapsedMilliseconds);
        if (capture.State != CaptureState.Snapshot || capture.Observation == null)
        {
            if (selected) Reset();
            throw new ApiException(409,"commander_unavailable","Commander observation unavailable: " + capture.ReasonCode,true);
        }
        return capture;
    }

    private void Refresh()
    {
        frame = -1;
        Poll();
        var capture = Capture();
        if (!selected)
        {
            if (!navigation.TrySelectOwnedPlatform(capture.Observation!,companion.CanBootstrap))
                throw new ApiException(409,"commander_no_actor","Waiting for an available player unit.",true);
            selected = true;
            try
            {
                events.Start();
                jamming?.Start();
            }
            catch { Reset(); throw; }
            capture = Capture(); // Selection changes the profile. Never admit against the initial picture.
        }
        var observation = capture.Observation!;
        if (Row != null && Row.SceneGeneration != observation.SceneGeneration)
        {
            Reset();
            throw new ApiException(409,"scene_changed","Load a fresh Commander snapshot.",true);
        }
        using (source.BeginProjection())
        {
            controls.ProjectCapabilities(observation);
            navigation.ProjectCapabilities(observation);
            engagement.ProjectCapabilities(observation);
            radio.ProjectCapabilities(observation);
            events.Capture(observation);
            jamming?.Project(observation);
            companion.Project(observation,navigation);
            if (references!=null)
                try { references.ProjectRanges(observation,source.ReferenceRevision); }
                catch (Exception e) when (!(e is OutOfMemoryException))
                { references=null; Core.Log("Commander range projection unavailable: " + e.GetType().Name); }
        }
        var error = ContractValidation.Observation(observation,true);
        if (error != null) throw new ApiException(409,"commander_invalid_observation",error,true);
        broker.Retain(observation,capture.CapturedWallMilliseconds);
        if (Row == null || Row.ObjectiveGeneration != observation.ObjectiveGeneration ||
            Row.ExecutionProfileId != observation.ExecutionProfileId || Row.SessionId != observation.SessionId)
            context = Guid.NewGuid().ToString("N");
        Row = observation;
        actors.Clear();
        foreach (var actor in Row.OwnUnits)
            if (source.CameraSubject(Row.SceneGeneration,actor.ActorId) is ObjectBase unit)
                actors.Add(unit.UniqueID,actor);
        frame = UnityEngine.Time.frameCount;
    }

    internal bool Knows(ObjectBase unit) => actors.TryGetValue(unit.UniqueID,out var actor) &&
        source.CinemaActorId(unit)==actor.ActorId;
    internal OwnUnitObservation Actor(ObjectBase unit) => Knows(unit) ? actors[unit.UniqueID] :
        throw new ApiException(404,"unit_not_found","Unit is outside the Commander player roster.",false);
    internal bool Reports(Vehicle vehicle) => source.CinemaTrackId(vehicle) is string id &&
        Array.Exists(Row.Contacts,c => c.TrackId==id);
    internal static string? ActorId(ObjectBase unit) =>
        active != null && active.Knows(unit) ? active.actors[unit.UniqueID].ActorId : null;

    internal List<ObjectBase> Fleet()
    {
        var fleet = new List<ObjectBase>();
        foreach (var actor in Row.OwnUnits)
            if (source.CameraSubject(Row.SceneGeneration,actor.ActorId) is ObjectBase unit) fleet.Add(unit);
        return fleet;
    }

    private static JObject Json<T>(T row) where T:StrictMessage =>
        JObject.Parse(Encoding.UTF8.GetString(ContractJson.Encode(row)));

    internal JObject Snapshot(int? unitId)
    {
        var picture = Json(Row);
        var roster = new JObject();
        foreach (var pair in actors) roster[pair.Value.ActorId] = pair.Key;
        if (unitId.HasValue)
        {
            if (!actors.TryGetValue(unitId.Value,out var owned))
                throw new ApiException(404,"unit_not_found","Unknown Commander unit.",false);
            picture["own_units"] = new JArray(picture["own_units"]!.Where(u => (string?)u["actor_id"]==owned.ActorId));
        }
        return new JObject { ["engine"]="commander", ["broker"]=BrokerName,
            ["context"]=context, ["unit_ids"]=roster, ["observation"]=picture,
            ["writable"]=!CommsBridge.Hold && PlayerAiActive?.Invoke()!=true };
    }

    internal JObject Feedback() => new JObject { ["broker"]=BrokerName,
        ["context"]=context, ["feedback"]=new JArray(feedback) };

    private void Remember(CommandFeedback item)
    {
        while (feedback.Count>=128) feedback.Dequeue();
        feedback.Enqueue(Json(item));
    }

    private CommandFeedback? Drain(string? commandId=null)
    {
        CommandFeedback? last=null;
        while (broker.TryTakeFeedback(out var item))
        {
            Remember(item!);
            if (item!.CommandId==commandId) last=item;
        }
        return last;
    }

    private static readonly string[] stamped = { "schema_version","session_id","scene_generation","objective_generation",
        "execution_profile_id","command_id","source_snapshot_sequence","max_snapshot_wall_age_ms","valid_until_sim_s" };

    internal JObject Order(JObject request)
    {
        if (request.Count!=2 || request["context"]?.Type!=JTokenType.String || request["order"] is not JObject input)
            throw new ApiException(400,"bad_order","Pass context and an order object from the player snapshot.",false);
        if ((string?)request["context"]!=context)
            throw new ApiException(409,"stale_context","The Commander mission or objectives changed. Read a new snapshot.",false);
        if (stamped.Any(key=>input.Property(key)!=null) || (string?)input["setting_id"]=="skynet-extension")
            throw new ApiException(400,"reserved_order_field","Commander owns the session, timestamps and local extension channel.",false);
        if (input["actor_id"]?.Type!=JTokenType.String || input["kind"]?.Type!=JTokenType.Integer)
            throw new ApiException(400,"bad_order","An order needs an actor_id string and a numeric kind.",false);
        var body=(JObject)input.DeepClone();
        Stamp(body);
        return Apply(body,null);
    }

    private void Stamp(JObject body)
    {
        body["schema_version"]=Row.SchemaVersion;
        body["session_id"]=Row.SessionId;
        body["scene_generation"]=Row.SceneGeneration;
        body["objective_generation"]=Row.ObjectiveGeneration;
        body["execution_profile_id"]=Row.ExecutionProfileId;
        body["command_id"]="mcp-"+Guid.NewGuid().ToString("N");
        body["source_snapshot_sequence"]=Row.SnapshotSequence;
        body["max_snapshot_wall_age_ms"]=10000;
        body["valid_until_sim_s"]=Row.SimulationSeconds+30;
    }

    internal JObject Issue(OwnUnitObservation unit,JObject body,Func<bool>? extension=null)
    {
        body["actor_id"]=unit.ActorId;
        Stamp(body);
        return Apply(body,extension);
    }

    private JObject Apply(JObject body,Func<bool>? extension)
    {
        if (CommsBridge.Hold) throw new ApiException(409,"held","Operator HOLD is on.",true);
        if (PlayerAiActive?.Invoke()==true)
            throw new ApiException(409,"commander_ai_active","Turn off the in-game player AI before sending MCP orders.",true);
        var wire=Encoding.UTF8.GetBytes(body.ToString(Formatting.None));
        CommandFeedback result;
        try { result=broker.Submit(wire,clock.ElapsedMilliseconds); }
        catch (Exception e) when (e is System.Runtime.Serialization.SerializationException ||
            e is ArgumentException || e is InvalidDataException || e is System.Xml.XmlException || e is FormatException)
        { throw new ApiException(400,"invalid_commander_order","Invalid Commander envelope: "+e.Message,false); }
        if (result.Stage==FeedbackStage.Queued)
        {
            var allowed=SurfaceCommandBroker.AllowsCompanionCommandRate(source.CurrentSimulationRate);
            bool applied=extension==null ? broker.ApplyNext(clock.ElapsedMilliseconds,allowed) :
                broker.ApplyLocalExtension(clock.ElapsedMilliseconds,allowed,result.CommandId,extension);
            frame=-1;
            var receipt=Drain(result.CommandId);
            if (!applied || receipt==null)
            {
                Reset();
                broker.DiscardUnappliedAfterTransportFailure();
                throw new ApiException(409,"commander_result_unknown","Check feedback before retrying "+result.CommandId,false);
            }
            result=receipt;
        }
        else Remember(result);
        var response=Json(result);
        response["broker"]=BrokerName;
        response["stage_name"]=result.Stage.ToString();
        response["operation"]=extension==null ? "native" : "skynet-extension";
        response["ok"]=result.Stage is not (FeedbackStage.Rejected or FeedbackStage.Expired or FeedbackStage.Interrupted or FeedbackStage.Cancelled);
        return response;
    }
}
