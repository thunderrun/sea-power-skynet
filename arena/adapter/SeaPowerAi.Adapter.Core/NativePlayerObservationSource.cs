using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Threading;
using SeaPowerAi.Contracts;

namespace SeaPowerAi.Adapter.Core;

public enum CaptureState { Waiting, Snapshot, Fault }

/// <summary>Private observer diagnostics only; never part of a model-bound observation DTO.</summary>
public sealed class ClassificationDiagnostic
{
    public string TrackId {get;}
    public ClassificationAvailability Availability {get;}
    internal ClassificationDiagnostic(string trackId,ClassificationAvailability availability) {TrackId=trackId;Availability=availability;}
}

/// <summary>Detached data only. Freeze after publication; never put native objects in this worker mailbox.</summary>
public sealed class PlayerCapture
{
    public static PlayerCapture AwaitingCommandActor(long generation)=>new PlayerCapture(CaptureState.Waiting,"command_actor_unavailable",generation);
    public CaptureState State { get; }
    public string ReasonCode { get; }
    public long SceneGeneration { get; }
    public ObservationEnvelope? Observation { get; }
    public ExecutionProfileDeclaration? Profile { get; }
    public ClassificationDiagnostic[] ClassificationDiagnostics {get;}
    public long CapturedWallMilliseconds {get;}
    public CaptureFaultDiagnostic? Fault {get;}
    internal PlayerCapture(CaptureState state, string reason, long generation, ObservationEnvelope? observation = null, ExecutionProfileDeclaration? profile = null,
        ClassificationDiagnostic[]? diagnostics=null,long capturedWallMilliseconds=-1,CaptureFaultDiagnostic? fault=null)
    { State=state; ReasonCode=reason; SceneGeneration=generation; Observation=observation; Profile=profile; ClassificationDiagnostics=diagnostics ?? Array.Empty<ClassificationDiagnostic>();CapturedWallMilliseconds=capturedWallMilliseconds;Fault=fault; }
}

/// <summary>
/// Fingerprint-specific, read-only capture. Bind metadata on a worker; call Capture/Invalidate only
/// on the Unity main thread, at a bounded due/dirty boundary (not every frame). No I/O or native setters.
/// The caller must verify the game assembly fingerprint BEFORE binding this implementation.
/// </summary>
public sealed class NativePlayerObservationSource
{
    public const string SupportedAssemblySha256 = "5e9d1a19fb48fefdc1647eeab028021085dc3f34d6151591ec2c6865503a8b44";
    public const string SupportedModuleVersionId = "f8b0a944-adb6-4c08-bf6c-352196ebb729";
    public const string SupportedBetaAssemblySha256 = "adc9a5677d2b3cda087e66e38050e65daed14445d2b37b533f5f9937e90f8a74";
    public const string SupportedBetaModuleVersionId = "7da4c45c-2757-44ce-89cf-877006fe8545";
    public static readonly (string Version,int Build,string Sha256,string Mvid)[] SupportedBuilds = {
        ("0.9.3",261116,SupportedAssemblySha256,SupportedModuleVersionId),
        ("0.9.3",261216,SupportedBetaAssemblySha256,SupportedBetaModuleVersionId),
    };
    public static bool IsSupportedAssembly(string sha256,string mvid)
    {
        foreach (var build in SupportedBuilds)
            if (build.Sha256==sha256 && build.Mvid==mvid) return true;
        return false;
    }
    public static string? SupportedAssemblySha256ForModule(Assembly game)
    {
        string mvid=game.ManifestModule.ModuleVersionId.ToString("D");
        foreach (var build in SupportedBuilds)
            if (build.Mvid==mvid) return build.Sha256;
        return null;
    }
    private readonly string session;
    private readonly string assemblySha256;
    private readonly string profileNamespace;
    private readonly bool allowSurfaceCommands;
    private readonly CompanionMatchIdentity? companionIdentity;
    private readonly int maximumCommandRate;
    private readonly PlayerMissionObjectivesReader? objectiveReader;
    private readonly NativeMissionBriefingReader? briefingReader;
    private readonly NativeMissionAreasReader? areaReader;
    private readonly NativeMapAnnotationsReader? annotationReader;
    private readonly NativeMissionClockReader? clockReader;
    private long objectiveGeneration;
    private long objectiveRevision,briefingRevision,areaRevision;
    private MissionAreas? missionAreas;
    private readonly Member player, ready, side, units, plot, plotSide, vehicles, sim, tick, compression, enemyControl, reactiveBool;
    private readonly Member? opponent, actorTaskforce;
    private readonly Member isOwn, ownPosition, speed, latitude, longitude;
    private readonly Member trackTable, trackSide, self, reactive, trackId, estimate, tuplePoint, bearingFan;
    private readonly Member subAi, aircraftAi, experimentalAir;
    private readonly Member? advancedEvasion;
    private readonly MethodInfo paused, visible;
    private readonly MethodInfo reportedRelationship;
    private readonly Member sessionTime,detectedEpoch,hasDetectedEpoch;
    private readonly Member errorEllipse,ellipseMajor,ellipseMinor,ellipseHeading,fanOrigin,fanHeading,fanWidth;
    private readonly Member dormant,dormantValue,liveTrack,reportedClassKnowledge,knownSide;
    private readonly PlayerPlotClassificationReader classifications;
    internal bool TryGetCapturedSignal(object vehicle,out object? data)=>signals.TryGetCaptured(vehicle,out data);
    public (int Metadata,int? Catalog) ReferenceRevision => (classifications.MetadataVersion,classifications.CatalogVersion);
    private readonly PlayerPlotSignalReader signals;
    private readonly PlayerPlotMotionReader motion;
    private readonly NativeOwnUnitIdentityReader ownIdentity;
    private NativeUnitLosses? unitLosses;
    private readonly Type vessel, submarine, aircraft, helicopter, landUnit;
    private Dictionary<object, string> actorIds = new Dictionary<object, string>(IdentityComparer.Instance);
    private Dictionary<string, int> actorRosterIndices = new Dictionary<string, int>(StringComparer.Ordinal);
    private Dictionary<string,object> reportedContacts=new Dictionary<string,object>(StringComparer.Ordinal);
    private HashSet<string> lostContacts=new HashSet<string>(StringComparer.Ordinal);
    private object? activeSide, activePlot;
    private long generation, sequence, nextActor, profileRevision, lastTick;
    private double lastSimulation;
    private int ownerThread, settingsMask = -1, lastSide, metadataVersion;
    private int? catalogVersion;
    private ExecutionProfileDeclaration? profile;
    private string[] surfaceCommandActorIds=Array.Empty<string>();
    private bool ownedPlatform, inProjection;
    private object? projectionSide;
    private IList? projectionRegistry;
    private long projectionGeneration;
    internal string? SurfaceEngagementMode {get;}
    internal bool RadioIdentificationEnabled {get;}
    public bool CollectClassificationDiagnostics {get;set;}=true;

    public readonly struct ProjectionScope : IDisposable
    {
        private readonly NativePlayerObservationSource source;
        internal ProjectionScope(NativePlayerObservationSource source)=>this.source=source;
        public void Dispose()=>source.EndProjection();
    }

    public ProjectionScope BeginProjection()
    {
        AssertThread();
        object? current=CurrentTaskforce();
        if (activeSide!=null && ReferenceEquals(current,activeSide) && SceneReady(current) &&
            ReferenceEquals(plot.Read(current),activePlot) && ReferenceEquals(plotSide.Read(activePlot),current) &&
            Convert.ToInt32(side.Read(current),CultureInfo.InvariantCulture)==lastSide &&
            !(bool)reactiveBool.Read(enemyControl.Read())! && Number(sim.Read())>=lastSimulation && (long)tick.Read()!>=lastTick)
        {
            inProjection=true;projectionSide=current;projectionGeneration=generation;projectionRegistry=(IList)units.Read(current)!;
        }
        return new ProjectionScope(this);
    }

    private void EndProjection()
    {
        inProjection=false;projectionSide=null;projectionRegistry=null;
    }

    // Resolve the native read allowlist once. The plot readers use reported data only.
    // The optional loss tracker can read the stock Destroyed flag of already admitted units.
    public NativePlayerObservationSource(Assembly game, string sessionId,bool allowSurfaceCommands=false,bool capturePlayerObjectives=false,bool captureMissionBriefing=false,string? surfaceEngagementMode=null,bool enableRadioIdentification=false,CompanionMatchIdentity? companionIdentity=null,int maximumCommandRate=10,bool opposing=false,string? gameAssemblySha256=null)
    {
        session=sessionId;
        assemblySha256=gameAssemblySha256 ?? SupportedAssemblySha256ForModule(game) ?? SupportedAssemblySha256;
        this.companionIdentity=companionIdentity;
        this.maximumCommandRate=maximumCommandRate;
        if (companionIdentity!=null) clockReader=new NativeMissionClockReader(game);
        this.allowSurfaceCommands=allowSurfaceCommands;
        if (enableRadioIdentification && !allowSurfaceCommands) throw new ArgumentException("radio_requires_explicit_command_profile");
        RadioIdentificationEnabled=enableRadioIdentification&&!opposing;
        if (surfaceEngagementMode!=null && (!allowSurfaceCommands || !NativeSurfaceEngagement.SupportsMode(surfaceEngagementMode))) throw new ArgumentException("unsupported_surface_engagement_mode");
        SurfaceEngagementMode=surfaceEngagementMode;
        profileNamespace=(allowSurfaceCommands ? "surface-command-" : "read-only-")+Guid.NewGuid().ToString("N"); // cold worker construction
        Type globals=Type(game,"Globals"), taskforce=Type(game,"Taskforce"), table=Type(game,"PlottingTable"),
            vehicle=Type(game,"Vehicle"), unit=Type(game,"ObjectBase"), geo=Type(game,"GeoPosition"), clock=Type(game,"GameTime");
        player=Bind(globals,"_playerTaskforce"); ready=Bind(Type(game,"SaveLoadManager"),"IsSavingAllowed");
        if(opposing){opponent=Bind(globals,"_enemyTaskforce");actorTaskforce=Bind(unit,"_taskforce");}
        side=Bind(taskforce,"Side"); units=Bind(taskforce,"_taskforceUnits"); plot=Bind(taskforce,"PlottingTable");
        plotSide=Bind(table,"ReportingSide"); vehicles=Bind(table,"Vehicles");
        sim=Bind(clock,"missionElapsedTime");tick=Bind(clock,"simulationTick");compression=Bind(clock,"TimeCompression");
        paused=ReadMethod(clock,"IsPaused",true);visible=ReadMethod(vehicle,"IsVisible",false);
        sessionTime=Bind(clock,"missionSessionTime");hasDetectedEpoch=Bind(vehicle,"_detTrackHasComponent");detectedEpoch=Bind(vehicle,"_detTrackEpochLive");
        reportedRelationship=vehicle.GetMethod("CurrentRelationship",BindingFlags.Public|BindingFlags.NonPublic|BindingFlags.Instance,null,System.Type.EmptyTypes,null)
            ?? throw new MissingMethodException("player_plot_relationship");
        if (reportedRelationship.ReturnType!=Type(game,"RelationsState")) throw new InvalidOperationException("unsupported_relationship_shape");
        enemyControl=Bind(globals,"AllowControlOfEnemyUnits");reactiveBool=Bind(enemyControl.ValueType,"Value");
        isOwn=Bind(unit,"IsPlayerObject");ownPosition=Bind(unit,"_geoPosition");speed=Bind(unit,"_velocityInKnots");
        latitude=Bind(geo,"Latitude");longitude=Bind(geo,"Longitude");
        trackTable=Bind(vehicle,"Table");trackSide=Bind(vehicle,"ReportingSide");self=Bind(vehicle,"_isSelfCached");
        errorEllipse=Bind(vehicle,"ErrorEllipse");ellipseMajor=Bind(errorEllipse.ValueType,"SemiMajorAxis");ellipseMinor=Bind(errorEllipse.ValueType,"SemiMinorAxis");ellipseHeading=Bind(errorEllipse.ValueType,"Heading");
        reactive=Bind(vehicle,"HasReactiveState");trackId=Bind(vehicle,"Id");estimate=Bind(vehicle,"PositionEstimate");bearingFan=Bind(vehicle,"BearingFan");
        fanOrigin=Bind(bearingFan.ValueType,"Center");fanHeading=Bind(bearingFan.ValueType,"Heading");fanWidth=Bind(bearingFan.ValueType,"Width");
        dormant=Bind(vehicle,"IsDormant");dormantValue=Bind(dormant.ValueType,"Value");liveTrack=Bind(vehicle,"HasLiveTrack");
        reportedClassKnowledge=Bind(vehicle,"Class");knownSide=Bind(vehicle,"IsClassified");
        Type tuple=Nullable.GetUnderlyingType(estimate.ValueType) ?? throw new InvalidOperationException("unsupported_position_shape");
        tuplePoint=Bind(tuple,"Item1");
        if (tuplePoint.ValueType!=geo || ownPosition.ValueType!=geo) throw new InvalidOperationException("unsupported_position_shape");
        subAi=Bind(Type(game,"DM"),"_subAIAppliesToPlayer");aircraftAi=Bind(Type(game,"DM_TestTools"),"_aircraftAIWorksForPlayer");
        experimentalAir=Bind(globals,"useExperimentalAircraftAI");advancedEvasion=TryBind(globals,"useAdvancedEvasion");
        vessel=Type(game,"Vessel");submarine=Type(game,"Submarine");aircraft=Type(game,"Aircraft");helicopter=Type(game,"Helicopter");landUnit=Type(game,"LandUnit");
        classifications=new PlayerPlotClassificationReader(game);
        signals=new PlayerPlotSignalReader(game);
        motion=new PlayerPlotMotionReader(game,includeSignatures:companionIdentity!=null);
        ownIdentity=new NativeOwnUnitIdentityReader(game);
        if (capturePlayerObjectives&&!opposing) objectiveReader=new PlayerMissionObjectivesReader(game);
        if (captureMissionBriefing&&!opposing) {
            briefingReader=new NativeMissionBriefingReader(game);
            // Legacy runners validate the older area shape strictly.
            areaReader=new NativeMissionAreasReader(game,includeRadius:companionIdentity!=null);
        }
        else if (captureMissionBriefing&&opposing&&companionIdentity!=null) {
            areaReader=new NativeMissionAreasReader(game,includeRadius:true,opposing:true);
        }
        if (companionIdentity!=null) annotationReader=new NativeMapAnnotationsReader(game,opposing:opposing);
    }

    // Wire the optional battlefield hooks during binding, before handing the source to Unity.
    public NativeUnitLosses TrackUnitLosses(Assembly game,Action<BattlefieldEvent> publish)
    {
        if(unitLosses!=null)throw new InvalidOperationException("unit_losses_already_tracked");
        return unitLosses=new NativeUnitLosses(game,this,publish);
    }

    private static Type Type(Assembly assembly, string name) => assembly.GetType("SeaPower."+name,true)!;
    internal sealed class IdentityComparer : IEqualityComparer<object>
    {
        public static readonly IdentityComparer Instance = new IdentityComparer();
        public new bool Equals(object? left, object? right) => ReferenceEquals(left,right);
        public int GetHashCode(object value) => RuntimeHelpers.GetHashCode(value);
    }
    internal sealed class Member
    {
        private readonly FieldInfo? field;
        private readonly PropertyInfo? property;
        internal MemberInfo ReflectedMember => (MemberInfo?)field ?? property!;
        public Type ValueType { get; }
        public Member(FieldInfo value) {field=value;ValueType=value.FieldType;}
        public Member(PropertyInfo value) {property=value;ValueType=value.PropertyType;}
        public object? Read(object? instance = null) => field!=null ? field.GetValue(instance) : property!.GetValue(instance,null);
        public void Write(object? instance,object value) {if (field!=null) field.SetValue(instance,value);else property!.SetValue(instance,value,null);}
    }
    internal static Member Bind(Type type, string name)
    {
        const BindingFlags flags=BindingFlags.Public|BindingFlags.NonPublic|BindingFlags.Instance|BindingFlags.Static|BindingFlags.DeclaredOnly;
        for (Type? current=type;current!=null;current=current.BaseType)
        {
            FieldInfo? field=current.GetField(name,flags);if (field!=null) return new Member(field);
            PropertyInfo? property=current.GetProperty(name,flags);
            if (property!=null && property.GetIndexParameters().Length==0 && property.GetGetMethod(true)!=null) return new Member(property);
        }
        throw new MissingMemberException(type.FullName,name);
    }

    internal static Member? TryBind(Type type, string name)
    {
        try {return Bind(type,name);}
        catch (MissingMemberException) {return null;}
    }

    // Only these locally defined codes may cross the capture diagnostic boundary.
    private sealed class CaptureInvariant : InvalidOperationException
    {
        internal string Code {get;}
        internal CaptureInvariant(string code):base(code) {Code=code;}
    }
    private static MethodInfo ReadMethod(Type type, string name, bool isStatic)
    {
        var method=type.GetMethod(name,BindingFlags.Public|BindingFlags.NonPublic|(isStatic ? BindingFlags.Static : BindingFlags.Instance),null,System.Type.EmptyTypes,null);
        if (method==null || method.ReturnType!=typeof(bool)) throw new MissingMethodException(type.FullName,name);
        return method;
    }
    private void AssertThread()
    {
        int current=Thread.CurrentThread.ManagedThreadId;
        Interlocked.CompareExchange(ref ownerThread,current,0);
        if (ownerThread!=current) throw new InvalidOperationException("capture_thread_changed");
    }
    private void Clear()
    {
        if (activeSide!=null) generation=checked(generation+1);
        activeSide=null;activePlot=null;profile=null;ownedPlatform=false;surfaceCommandActorIds=Array.Empty<string>();settingsMask=-1;actorIds.Clear();actorRosterIndices.Clear();reportedContacts.Clear();lostContacts.Clear();
        classifications.Clear();
        objectiveReader?.Reset();briefingReader?.Reset();areaReader?.Reset();annotationReader?.Reset();missionAreas=null;objectiveGeneration=objectiveRevision=briefingRevision=areaRevision=0;
    }
    public PlayerCapture Invalidate(string reason="scene_invalidated")
    {AssertThread();Clear();return new PlayerCapture(CaptureState.Waiting,reason,generation);}
    private static double Number(object? value)
    {
        if (!(value is double) && !(value is float)) throw new CaptureInvariant("invalid_native_number");
        double result=Convert.ToDouble(value,CultureInfo.InvariantCulture);
        if (double.IsNaN(result)||double.IsInfinity(result)) throw new CaptureInvariant("invalid_native_number");
        return result;
    }
    internal GeoPoint Point(object? value)
    {
        if (value==null) throw new CaptureInvariant("missing_native_position");
        double lat=Number(latitude.Read(value)),lon=Number(longitude.Read(value));
        if (lat < -90 || lat > 90 || lon < -180 || lon > 180) throw new CaptureInvariant("invalid_native_position");
        return new GeoPoint {LatitudeDegrees=lat,LongitudeDegrees=lon};
    }
    internal UnitKind Kind(object value) => helicopter.IsInstanceOfType(value) ? UnitKind.Helicopter :
        submarine.IsInstanceOfType(value) ? UnitKind.Submarine : vessel.IsInstanceOfType(value) ? UnitKind.Surface :
        aircraft.IsInstanceOfType(value) ? UnitKind.Aircraft : landUnit.IsInstanceOfType(value) ? UnitKind.Land : UnitKind.Unknown;
    internal bool IsAircraft(object value) => aircraft.IsInstanceOfType(value) || helicopter.IsInstanceOfType(value);
    internal bool IsSurfaceShip(object value)=>Kind(value)==UnitKind.Surface;
    private static ActionCapability Unsupported() => new ActionCapability {Availability=Availability.Unavailable,Reason=CapabilityReason.BackendNotImplemented};
    private static NativeSetting Setting(string code, bool value) => new NativeSetting {Code=code,Known=true,Value=value ? "true" : "false"};

    public bool IsOpposing=>opponent!=null;
    private object? CurrentTaskforce()
    {
        var human=player.Read();
        if(opponent==null)return human;
        var enemy=opponent.Read();
        return human==null||ReferenceEquals(enemy,human)?null:enemy;
    }
    private bool BelongsTo(object actor,object taskforce)=>actorTaskforce==null ? (bool)isOwn.Read(actor)! : ReferenceEquals(actorTaskforce.Read(actor),taskforce);

    // Saving is a loading gate, not the lifetime of an attached companion. Exit/unload
    // stops the link before graph teardown. Never extend this latch across a side/plot change.
    private bool SceneReady(object? current)=>current!=null && ((bool)ready.Read()! ||
        companionIdentity!=null && ReferenceEquals(current,activeSide) && activePlot!=null && ReferenceEquals(plot.Read(current),activePlot) &&
        Convert.ToInt32(side.Read(current),CultureInfo.InvariantCulture)==lastSide && Number(sim.Read())>=lastSimulation && (long)tick.Read()!>=lastTick);

    // Internal actuator lookup. Recheck live side authority rather than trusting a retained DTO.
    internal object? ResolveControlledActor(long sceneGeneration,string actorId)
    {
        AssertThread();
        object? current;
        IList registry;
        if (inProjection && sceneGeneration==projectionGeneration && projectionSide!=null && projectionRegistry!=null)
        {
            current=projectionSide;registry=projectionRegistry;
        }
        else
        {
            current=CurrentTaskforce();
            if (sceneGeneration!=generation || activeSide==null || !ReferenceEquals(current,activeSide) || !SceneReady(current) ||
                !ReferenceEquals(plot.Read(current),activePlot) || !ReferenceEquals(plotSide.Read(activePlot),current) || Convert.ToInt32(side.Read(current),CultureInfo.InvariantCulture)!=lastSide ||
                (bool)reactiveBool.Read(enemyControl.Read())! || Number(sim.Read())<lastSimulation || (long)tick.Read()!<lastTick) return null;
            registry=(IList)units.Read(current)!;
        }
        // Most lookups run during projection of the same roster. A moved or removed
        // actor still needs a fresh identity and authority check against the live list.
        if (actorRosterIndices.TryGetValue(actorId,out int index) && index<registry.Count && registry[index] is object actor &&
            actorIds.TryGetValue(actor,out string indexedId) && indexedId==actorId && BelongsTo(actor,current)) return actor;
        foreach (object? candidate in registry)
            if (candidate!=null && actorIds.TryGetValue(candidate,out string id) && id==actorId && BelongsTo(candidate,current)) return candidate;
        return null;
    }

    internal IEnumerable<string> CurrentOwnActorIds(long sceneGeneration)
    {
        AssertThread();
        if (inProjection && sceneGeneration==projectionGeneration) return actorRosterIndices.Keys;
        return sceneGeneration==generation && activeSide!=null ? actorRosterIndices.Keys : Array.Empty<string>();
    }

    internal sealed class ActorCleanupAuthority
    {
        internal readonly object Actor,Side;
        internal readonly int SideValue;
        internal readonly long Scene;
        internal ActorCleanupAuthority(object actor,object side,int sideValue,long scene) {Actor=actor;Side=side;SideValue=sideValue;Scene=scene;}
    }
    internal ActorCleanupAuthority? RetainCleanupAuthority(long sceneGeneration,string actorId)
    {
        object? actor=ResolveControlledActor(sceneGeneration,actorId);
        return actor==null ? null : new ActorCleanupAuthority(actor,activeSide!,lastSide,sceneGeneration);
    }
    internal bool ConfigureSurfaceCommandActors(long sceneGeneration,string[] actors)
    {
        if (!allowSurfaceCommands || surfaceCommandActorIds.Length!=0 || actors.Length<1 || actors.Length>NativeSurfaceNavigation.MaximumCommandActors || ((SurfaceEngagementMode!=null || RadioIdentificationEnabled) && actors.Length!=1)) return false;
        var unique=new HashSet<string>(StringComparer.Ordinal);
        foreach (string actor in actors) if (!unique.Add(actor) || ResolveControlledActor(sceneGeneration,actor)==null) return false;
        surfaceCommandActorIds=(string[])actors.Clone();profile=null;return true;
    }
    internal bool IsSingleSurfaceCommandActor(long scene,string actorId)=>scene==generation && surfaceCommandActorIds.Length==1 && surfaceCommandActorIds[0]==actorId;
    internal bool ConfigureOwnedPlatform(long scene)
    {
        if (!allowSurfaceCommands || ownedPlatform || surfaceCommandActorIds.Length!=0 || scene!=generation || activeSide==null || SurfaceEngagementMode!=NativeSurfaceEngagement.PlatformMode) return false;
        ownedPlatform=true;profile=null;return true;
    }
    internal bool CommandsOwnedPlatform(long scene)=>ownedPlatform && scene==generation;
    internal bool CommandsSurfaceActor(long scene,string actorId)=>CommandsOwnedPlatform(scene) || IsSingleSurfaceCommandActor(scene,actorId);
    internal bool TryResolveReportedEstimate(long scene,string trackId,out GeoPoint? destination,out ContactAffiliation affiliation)
        =>TryResolveReportedContact(scene,trackId,out _,out destination,out affiliation);
    // Native execution only: this returns an admitted side-plot handle, never its hidden
    // target/pose/class to a worker or observation. Trusted executors own target binding.
    internal bool TryResolveReportedContact(long scene,string trackId,out object? reportedVehicle,out GeoPoint? destination,out ContactAffiliation affiliation)
    {
        AssertThread();destination=null;affiliation=ContactAffiliation.Unknown;
        if (!TryResolveCurrentReportedVehicle(scene,trackId,out reportedVehicle) || bearingFan.Read(reportedVehicle)!=null) return false;
        object? position=estimate.Read(reportedVehicle);if (position==null) return false;
        destination=Point(tuplePoint.Read(position));int relationship=Convert.ToInt32(reportedRelationship.Invoke(reportedVehicle,null),CultureInfo.InvariantCulture);
        affiliation=relationship==1 ? ContactAffiliation.Hostile : relationship==2 ? ContactAffiliation.Neutral : relationship==3 ? ContactAffiliation.Friendly : ContactAffiliation.Unknown;
        return true;
    }
    internal void ReadReportedPlotIdentity(object vehicle,out ContactAffiliation affiliation,out ContactIdentification identification,out ContactClassification? classification,out ClassificationAvailability availability,bool beginCapture=false)
    {
        AssertThread();
        if (beginCapture) classifications.BeginCapture();
        classification=classifications.Read(vehicle,out availability);
        bool identifiedInDetails=reportedClassKnowledge.Read(vehicle)!=null;
        identification=identifiedInDetails ? ContactIdentification.Identified : (bool)knownSide.Read(vehicle)! ? ContactIdentification.Classified : ContactIdentification.Detected;
        // Same reported relationship as the player map, not GetActualRelationship.
        // That UI projection uses known-side/forced belief; it does not disclose true faction.
        int relationship=Convert.ToInt32(reportedRelationship.Invoke(vehicle,null),CultureInfo.InvariantCulture);
        affiliation=relationship==1 ? ContactAffiliation.Hostile : relationship==2 ? ContactAffiliation.Neutral :
            relationship==3 ? ContactAffiliation.Friendly : ContactAffiliation.Unknown;
    }

    internal bool TryResolveCurrentReportedVehicle(long scene,string trackId,out object? reportedVehicle)
    {
        AssertThread();reportedVehicle=null;
        if (scene!=generation || activeSide==null || !ReferenceEquals(CurrentTaskforce(),activeSide) || !SceneReady(activeSide) ||
            !reportedContacts.TryGetValue(trackId,out object vehicle) || !ReferenceEquals(trackTable.Read(vehicle),activePlot) ||
            !ReferenceEquals(trackSide.Read(vehicle),activeSide) || (bool)self.Read(vehicle)! || !(bool)reactive.Read(vehicle)! || !(bool)visible.Invoke(vehicle,null)!) return false;
        if ("track-"+((int)this.trackId.Read(vehicle)!).ToString(CultureInfo.InvariantCulture)!=trackId) return false;
        var current=vehicles.Read(activePlot) as IList;
        if (current==null) return false;
        bool present=false;foreach (object? record in current) if (ReferenceEquals(record,vehicle)) {present=true;break;}
        if (!present) return false;
        reportedVehicle=vehicle;
        return true;
    }

    internal object? ControlledSide => activeSide!=null && ReferenceEquals(activeSide,CurrentTaskforce()) ? activeSide : null;
    internal bool IsCurrentTerrainScene(long scene)=>scene==generation && SceneReady(ControlledSide);
    public string? CinemaActorId(object actor)=>CurrentOwnActorId(actor);
    public string? CinemaTrackId(object? vehicle)=>AdmittedTrackId(vehicle);
    // Presentation receives the admitted map entry; only the camera resolves its native 3D subject.
    public object? CameraSubject(long scene,string id)
    {
        if(!id.StartsWith("track-",StringComparison.Ordinal))return ResolveControlledActor(scene,id);
        return TryResolveReportedContact(scene,id,out var vehicle,out _,out var relation)&&relation==ContactAffiliation.Hostile&&
            reportedClassKnowledge.Read(vehicle)!=null&&(bool)liveTrack.Read(vehicle)!&&!(bool)dormantValue.Read(dormant.Read(vehicle))! ? vehicle : null;
    }
    internal double CurrentSimulationSeconds => Number(sim.Read());
    public double CurrentSimulationRate => (bool)paused.Invoke(null,null)! ? 0 : Number(compression.Read());
    // Called only after publishing the pause edge. A replaced scene/side or an advanced
    // clock still goes through ordinary capture/invalidation, even if it is paused again.
    public bool SamePausedPicture()
    {
        AssertThread();var current=CurrentTaskforce();
        return current!=null && ReferenceEquals(current,activeSide) && SceneReady(current) &&
            ReferenceEquals(plot.Read(current),activePlot) && ReferenceEquals(plotSide.Read(activePlot),current) &&
            Convert.ToInt32(side.Read(current),CultureInfo.InvariantCulture)==lastSide && !(bool)reactiveBool.Read(enemyControl.Read())! &&
            CurrentSimulationRate==0 && Number(sim.Read())==lastSimulation && (long)tick.Read()! == lastTick;
    }
    internal string? OwnActorId(object? actor)=>actor!=null && actorIds.TryGetValue(actor,out string id) &&
        (!IsOpposing||ControlledSide is object taskforce&&BelongsTo(actor,taskforce)) ? id : null;
    internal string? FormationId(object group)=>companionIdentity?.FormationId(group);
    internal bool HasCompanionIdentity=>companionIdentity!=null;
    internal string? CurrentOwnActorId(object actor)=>OwnActorId(actor) is string id && ReferenceEquals(ResolveControlledActor(generation,id),actor) ? id : null;
    internal object? AdmittedVehicle(string track)=>reportedContacts.TryGetValue(track,out object vehicle) ? vehicle : null;
    internal void RetireReportedContact(string track){reportedContacts.Remove(track);lostContacts.Remove(track);}
    internal bool IsLivePlotRecord(string trackId,object vehicle)=>!(bool)dormantValue.Read(dormant.Read(vehicle))!&&!lostContacts.Contains(trackId);
    internal string? AdmittedTrackId(object? vehicle)
    {
        if (vehicle==null) return null;
        string id="track-"+((int)trackId.Read(vehicle)!).ToString(CultureInfo.InvariantCulture);
        return reportedContacts.TryGetValue(id,out object reported) && ReferenceEquals(vehicle,reported) ? id : null;
    }
    internal static double? FiniteNumber(object? value)
    {
        if (value==null) return null;
        double result=Convert.ToDouble(value,CultureInfo.InvariantCulture);
        return double.IsNaN(result) || double.IsInfinity(result) ? (double?)null : result;
    }
    internal enum CleanupAuthorityState { Invalid, OwnedInRegistry, MissingFromRegistry }

    internal bool IsSameSideAndScene(ActorCleanupAuthority authority)
    {
        AssertThread();
        object? current=CurrentTaskforce();
        // Observation faults may invalidate handles while accepted native work still exists.
        // Only this pre-retained exact resource can be cleaned up, and only while fresh native
        // player/side/registry authority still agrees. No stale commander admission is restored.
        return ReferenceEquals(current,authority.Side) && SceneReady(current) &&
            Convert.ToInt32(side.Read(current),CultureInfo.InvariantCulture)==authority.SideValue && !(bool)reactiveBool.Read(enemyControl.Read())!;
    }
    internal CleanupAuthorityState InspectCleanupAuthority(ActorCleanupAuthority authority)
    {
        if (!IsSameSideAndScene(authority)) return CleanupAuthorityState.Invalid;
        var registry=(IList)units.Read(authority.Side)!;
        for (int i=0;i<registry.Count;i++)
            if (ReferenceEquals(registry[i],authority.Actor))
                return BelongsTo(authority.Actor,authority.Side) ? CleanupAuthorityState.OwnedInRegistry : CleanupAuthorityState.Invalid;
        return CleanupAuthorityState.MissingFromRegistry;
    }
    internal bool CanCleanUpOwnedActor(ActorCleanupAuthority authority)=>InspectCleanupAuthority(authority)==CleanupAuthorityState.OwnedInRegistry;
    internal bool CanCleanUpDestroyedActor(ActorCleanupAuthority authority)=>InspectCleanupAuthority(authority)!=CleanupAuthorityState.Invalid;
    internal bool TryReadOwnedClock(ActorCleanupAuthority authority,out double simulation)
    {
        simulation=0;if (authority.Scene!=generation || !CanCleanUpOwnedActor(authority)) return false;
        simulation=Number(sim.Read());return simulation>=0;
    }
    internal bool TryReadDestroyedActorClock(ActorCleanupAuthority authority,out double simulation)
    {
        simulation=0;if (authority.Scene!=generation || !CanCleanUpDestroyedActor(authority)) return false;
        simulation=Number(sim.Read());return simulation>=0;
    }

    private int BehaviorSettingsMask()=>((bool)subAi.Read()! ? 1 : 0)|((bool)aircraftAi.Read()! ? 2 : 0)|
        ((bool)experimentalAir.Read()! ? 4 : 0)|((advancedEvasion==null || (bool)advancedEvasion.Read()!) ? 8 : 0);

    internal bool CheckCommandBoundary(CommandEnvelope command,out double simulation,out string reason)
    {
        AssertThread();reason="stale_session_or_profile";simulation=lastSimulation;
        if (!allowSurfaceCommands || (!ownedPlatform && surfaceCommandActorIds.Length==0)) {reason="surface_commands_unarmed";return false;}
        CaptureMissionIntent(out _,out _);
        if (command.SessionId!=session || command.SceneGeneration!=generation || command.ObjectiveGeneration!=objectiveGeneration || profile==null || command.ExecutionProfileId!=profile.ProfileId) return false;
        if (ownedPlatform)
        {
            if (ResolveControlledActor(generation,command.ActorId)==null) {reason="actor_outside_command_profile";return false;}
        }
        else if (Array.IndexOf(surfaceCommandActorIds,command.ActorId)<0)
        {
            object? candidate=SurfaceEngagementMode==NativeSurfaceEngagement.PlatformMode ? ResolveControlledActor(generation,command.ActorId) : null;
            bool companion=command.Kind==CommandKind.SetPlatformSetting && NativeCompanionOrders.Handles(command.SettingId);
            if (candidate==null || (!companion && (!(command.Kind is CommandKind.EngageContact or CommandKind.CancelOwnTask) || !IsAircraft(candidate))))
            {reason="actor_outside_command_profile";return false;}
        }
        if (BehaviorSettingsMask()!=settingsMask || (bool)reactiveBool.Read(enemyControl.Read())!)
        {reason="native_settings_changed";return false;}
        double now=Number(sim.Read());
        if (now<lastSimulation || (long)tick.Read()!<lastTick) {reason="unmarked_clock_rewind";return false;}
        simulation=now;
        if (command.ValidUntilSimulationSeconds<now || command.ValidUntilSimulationSeconds-now>60) {reason="invalid_expiry";return false;}
        reason="native_boundary_checked";return true;
    }

    public PlayerCapture Capture()
    {
        AssertThread();
        string phase="authority";string? subject=null;
        try {return Read(ref phase,ref subject);}
        catch (Exception exception) when (!(exception is OutOfMemoryException))
        {
            // Never publish a partial snapshot or a previous scene after a failed native read.
            // Reflective getters wrap native errors. Keep the bounded message local, never on the wire.
            for(int i=0;i<2 && exception is TargetInvocationException && exception.InnerException is Exception inner;i++)exception=inner;
            var fault=new CaptureFaultDiagnostic(phase,subject,exception.GetType().Name,(exception as CaptureInvariant)?.Code,exception.Message,sequence,lastSimulation);
            Clear();return new PlayerCapture(CaptureState.Fault,"native_capture_failed",generation,fault:fault);
        }
    }
    public PlayerCapture Capture(long capturedWallMilliseconds)
    {
        if (capturedWallMilliseconds<0) throw new ArgumentOutOfRangeException(nameof(capturedWallMilliseconds));
        var result=Capture();
        return new PlayerCapture(result.State,result.ReasonCode,result.SceneGeneration,result.Observation,result.Profile,result.ClassificationDiagnostics,capturedWallMilliseconds,result.Fault);
    }
    private void CaptureMissionIntent(out PlayerObjectives? goals,out MissionBriefing? briefing)
    {
        goals=null;long goalsRevision=0;
        if (objectiveReader!=null) {var capture=objectiveReader.Capture();goals=capture.Objectives;goalsRevision=capture.Generation;}
        briefing=briefingReader?.Capture();
        missionAreas=areaReader?.Capture();
        long textRevision=briefingReader?.Revision ?? 0;
        long regionsRevision=areaReader?.Revision ?? 0;
        if (objectiveRevision!=goalsRevision || briefingRevision!=textRevision || areaRevision!=regionsRevision)
        {objectiveGeneration++;objectiveRevision=goalsRevision;briefingRevision=textRevision;areaRevision=regionsRevision;}
    }
    private PlayerCapture Read(ref string phase,ref string? subject)
    {
        object? current=CurrentTaskforce();
        if (current==null || !SceneReady(current))
        {companionIdentity?.Invalidate();Clear();return new PlayerCapture(CaptureState.Waiting,"mission_unavailable",generation);}
        if ((bool)reactiveBool.Read(enemyControl.Read())!) throw new CaptureInvariant("enemy_control_enabled");
        object currentPlot=plot.Read(current) ?? throw new CaptureInvariant("missing_player_plot");
        if (!ReferenceEquals(plotSide.Read(currentPlot),current)) throw new CaptureInvariant("foreign_plot");
        phase="clock";
        double seconds=Number(sim.Read()),rate=CurrentSimulationRate;long currentTick=(long)tick.Read()!;
        int sideValue=Convert.ToInt32(side.Read(current),CultureInfo.InvariantCulture);
        if (seconds<0||rate<0||currentTick<0) throw new CaptureInvariant("invalid_clock");
        companionIdentity?.Update(current,currentPlot,sideValue,seconds,currentTick);
        if (!ReferenceEquals(current,activeSide)||!ReferenceEquals(currentPlot,activePlot)||sideValue!=lastSide||seconds<lastSimulation||currentTick<lastTick)
        {
            Clear();generation=checked(generation+1);activeSide=current;activePlot=currentPlot;
        }
        lastSimulation=seconds;lastTick=currentTick;lastSide=sideValue;
        double liveSeconds=Number(sessionTime.Read());
        phase="roster";
        var own=(IList)(units.Read(current) ?? throw new CaptureInvariant("missing_own_units"));
        var plots=(IList)(vehicles.Read(currentPlot) ?? throw new CaptureInvariant("missing_plot_records"));
        phase="profile";
        classifications.BeginCapture();
        signals.BeginCapture();
        motion.BeginCapture(current,currentPlot);
        // The read-only observer records display provenance. Command profiles must stay
        // stable when only labels change; BeginCapture still refreshes the label cache.
        bool recordDisplayMetadata=!allowSurfaceCommands;
        int mask=BehaviorSettingsMask();
        if (recordDisplayMetadata && classifications.NatoNamesEnabled is bool natoNames) mask|=natoNames ? 32 : 16;
        bool displayMetadataChanged=recordDisplayMetadata &&
            (metadataVersion!=classifications.MetadataVersion || catalogVersion!=classifications.CatalogVersion);
        if (profile==null || mask!=settingsMask || displayMetadataChanged)
        {
            settingsMask=mask;profileRevision=checked(profileRevision+1);
            profile=new ExecutionProfileDeclaration {SchemaVersion=ProtocolVersion.CandidateV1,ProfileId=profileNamespace+"-"+profileRevision.ToString(CultureInfo.InvariantCulture),
                GameAssemblySha256=assemblySha256,ControlledSideId="side-"+sideValue.ToString(CultureInfo.InvariantCulture),
                Role=IsOpposing ? ControlRole.Adversary : ControlRole.PlayerBenchmark,Scope=ExecutionScope.ControlledUnits,
                NativeSettings=new[] {Setting("sub_ai_gate",(mask&1)!=0),Setting("aircraft_ai_player",(mask&2)!=0),
                    Setting("experimental_aircraft_ai",(mask&4)!=0),Setting("advanced_evasion",(mask&8)!=0),
                    Setting("enemy_control",false),new NativeSetting {Code="aircraft_missile_evasion",Known=false}}};
            if (recordDisplayMetadata)
            {
                metadataVersion=classifications.MetadataVersion;catalogVersion=classifications.CatalogVersion;
                var settings=new List<NativeSetting>(profile.NativeSettings) {
                    new NativeSetting {Code="nato_unit_names",Known=classifications.NatoNamesEnabled!=null,
                        Value=classifications.NatoNamesEnabled==null ? null : classifications.NatoNamesEnabled==true ? "true" : "false"},
                    new NativeSetting {Code="unit_metadata_cache_version",Known=true,Value=metadataVersion.ToString(CultureInfo.InvariantCulture)},
                    new NativeSetting {Code="unit_catalog_revision",Known=catalogVersion!=null,Value=catalogVersion?.ToString(CultureInfo.InvariantCulture)}};
                profile.NativeSettings=settings.ToArray();
            }
            if(companionIdentity!=null)
            {
                var settings=new List<NativeSetting>(profile.NativeSettings);
                settings.Add(new NativeSetting{Code="companion_match_id",Known=true,Value=companionIdentity.MatchId});
                if (ownedPlatform)
                {
                    settings.Add(new NativeSetting{Code="command_max_simulation_rate",Known=true,Value=maximumCommandRate.ToString(CultureInfo.InvariantCulture)});
                    if(IsOpposing)settings.Add(new NativeSetting{Code="opponent_assignment",Known=true,Value="companion-player-parity-v1"});
                }
                profile.NativeSettings=settings.ToArray();
            }
            if (ownedPlatform || surfaceCommandActorIds.Length>0)
            {
                var settings=new List<NativeSetting>(profile.NativeSettings);
                bool group=surfaceCommandActorIds.Length>1;
                settings.Add(new NativeSetting {Code="command_backend",Known=true,Value=ownedPlatform ? NativeSurfaceNavigation.OwnedPlatformBackendCode : group ? NativeSurfaceNavigation.GroupBackendCode : NativeSurfaceNavigation.BackendCode});
                if (!ownedPlatform) settings.Add(new NativeSetting {Code=group ? "command_actor_ids" : "command_actor_id",Known=true,Value=string.Join(",",surfaceCommandActorIds)});
                profile.NativeSettings=settings.ToArray();
            }
            if (SurfaceEngagementMode!=null)
            {
                var settings=new List<NativeSetting>(profile.NativeSettings);
                settings.Add(new NativeSetting {Code="surface_engagement",Known=true,Value=SurfaceEngagementMode});profile.NativeSettings=settings.ToArray();
            }
            if (RadioIdentificationEnabled)
            {
                var settings=new List<NativeSetting>(profile.NativeSettings);
                settings.Add(new NativeSetting {Code="radio_identification",Known=true,Value=NativeRadioIdentification.Mode});profile.NativeSettings=settings.ToArray();
            }
            if (objectiveReader!=null)
            {
                var settings=new List<NativeSetting>(profile.NativeSettings);
                settings.Add(new NativeSetting {Code="player_objectives_ui",Known=true,Value=PlayerMissionObjectivesReader.CapabilityCode});
                profile.NativeSettings=settings.ToArray();
            }
            if (briefingReader!=null)
            {
                var settings=new List<NativeSetting>(profile.NativeSettings);
                settings.Add(new NativeSetting {Code="mission_briefing",Known=true,Value=NativeMissionBriefingReader.CapabilityCode});
                profile.NativeSettings=settings.ToArray();
            }
        }
        var ownRecords=new List<OwnUnitObservation>(own.Count);
        var retained=new Dictionary<object,string>(IdentityComparer.Instance);
        var rosterIndices=new Dictionary<string,int>(own.Count,StringComparer.Ordinal);
        var observers=new Dictionary<object,string>();
        unitLosses?.BeginPicture(generation);
        for (int i=0;i<own.Count;i++)
        {
            object? unit=own[i];
            phase="own_identity";subject=null;
            if (unit==null || !BelongsTo(unit,current)) continue;
            string id;
            if (!actorIds.TryGetValue(unit,out id)) id=companionIdentity?.ActorId(unit)??("actor-"+(nextActor=checked(nextActor+1)).ToString(CultureInfo.InvariantCulture));
            // Keep native identity for loss and launch attribution, not for live observer links.
            retained.Add(unit,id);
            rosterIndices.Add(id,i);
            phase="own_telemetry";subject=id;
            var identity=ownIdentity.Read(unit);
            if(unitLosses?.IsUnitWreck(unit)==true){unitLosses.RecordOwn(unit,id,identity?.DisplayName);continue;}
            // Native own-unit velocity is signed (e.g. astern or helicopter backing).
            // The public speed field is its magnitude, not an inferred course over ground.
            double? velocity=FiniteNumber(speed.Read(unit));
            ownRecords.Add(new OwnUnitObservation {ActorId=id,Kind=Kind(unit),Identity=identity,Position=Point(ownPosition.Read(unit)),
                SpeedKnots=velocity is double knots ? Math.Abs(knots) : (double?)null,
                MovementOwner=MovementOwner.Unknown,MovementOwnerReasonCode="controller_not_mapped",FormationControl=FormationControl.Unknown,
                Navigation=Unsupported(),Speed=Unsupported(),CancelOwnTask=Unsupported(),ExclusiveNavigationHandoff=Unsupported(),OwnedTasksKnown=true});
            phase="observers";
            motion.AddOwnObserver(observers,unit,id);
        }
        var contacts=new List<ContactObservation>();
        var retainedContacts=new Dictionary<string,object>(StringComparer.Ordinal);
        var retainedLost=new HashSet<string>(StringComparer.Ordinal);
        var diagnostics=CollectClassificationDiagnostics ? new List<ClassificationDiagnostic>() : null;
        var trackIds=new HashSet<int>();
        foreach (object? vehicle in plots)
        {
            phase="plot_admission";subject=null;
            if (vehicle==null) throw new CaptureInvariant("null_plot_record");
            if (!ReferenceEquals(trackTable.Read(vehicle),currentPlot)||!ReferenceEquals(trackSide.Read(vehicle),current)) throw new CaptureInvariant("foreign_plot_record");
            // Use the same fixed native display-admission predicate as the UI. Its internal
            // object/type checks are not exported or reused as contact knowledge.
            if ((bool)self.Read(vehicle)! || !(bool)reactive.Read(vehicle)! || !(bool)visible.Invoke(vehicle,null)!) continue;
            int id=(int)trackId.Read(vehicle)!;if (id<=0 || !trackIds.Add(id)) throw new CaptureInvariant("invalid_plot_id");
            string plotId="track-"+id.ToString(CultureInfo.InvariantCulture);subject=plotId;
            if(unitLosses?.ContactWreck(vehicle) is object wreck)
            {unitLosses.RecordContact(wreck,plotId,classifications.Read(vehicle,out _)?.Label);continue;}
            phase="contact_geometry";
            // PositionEstimate reads only cached detected/extrapolated plot estimates in this
            // fingerprint. NEVER use Position.Value, Known/RealUnityPosition or Vehicle.Object.
            // A bearing fan exports its UI origin/angles separately, without inventing a
            // target point/range or an observing actor, or inspecting raw Track/target objects.
            object? fan=bearingFan.Read(vehicle);
            object? position=fan==null ? estimate.Read(vehicle) : null;
            ContactUncertaintyEllipse? uncertainty=null;ContactBearingSector? sector=null;
            if (position!=null)
            {
                object? shownEllipse=errorEllipse.Read(vehicle);
                if (shownEllipse!=null)
                    uncertainty=new ContactUncertaintyEllipse {SemiMajorNauticalMiles=Number(ellipseMajor.Read(shownEllipse))*60,
                        SemiMinorNauticalMiles=Number(ellipseMinor.Read(shownEllipse))*60,MajorAxisTrueDegrees=(Number(ellipseHeading.Read(shownEllipse))%360+360)%360,ConfidenceProbability=null};
            }
            else if (fan!=null)
                sector=new ContactBearingSector {OriginEstimate=Point(fanOrigin.Read(fan)),BearingTrueDegrees=(Number(fanHeading.Read(fan))%360+360)%360,
                    HalfWidthDegrees=Number(fanWidth.Read(fan))/2,DisplayRangeNauticalMiles=null};
            retainedContacts.Add(plotId,vehicle);
            phase="contact_details";
            ReadReportedPlotIdentity(vehicle,out ContactAffiliation affiliation,out ContactIdentification identification,out ContactClassification? classification,out ClassificationAvailability availability);
            bool identifiedInDetails=identification==ContactIdentification.Identified;
            var contactDetails=new ContactDetails {TrackState=(bool)dormantValue.Read(dormant.Read(vehicle))! ? ContactTrackState.Dormant :
                    (bool)liveTrack.Read(vehicle)! ? ContactTrackState.Tracking : ContactTrackState.Unknown,
                Identification=identification,DetectionsKnown=false};
            double? age=null;
            if ((bool)hasDetectedEpoch.Read(vehicle)!)
            {
                double epoch=Number(detectedEpoch.Read(vehicle));
                if (epoch>=0 && liveSeconds>=epoch) age=liveSeconds-epoch;
            }
            diagnostics?.Add(new ClassificationDiagnostic(plotId,availability));
            SharedPositionReport? sharedPosition=null;
            phase="contact_motion";
            var reportedMotion=motion.Read(vehicle,liveSeconds,contactDetails,observers,out sharedPosition);
            if (contactDetails.TrackState==ContactTrackState.Lost) retainedLost.Add(plotId);
            phase="contact_signal";
            if (!identifiedInDetails && contactDetails.TrackState!=ContactTrackState.Lost) signals.Read(vehicle,contactDetails);
            phase="contact_geometry";
            contacts.Add(new ContactObservation {TrackId=plotId,AgeSimulationSeconds=age,Affiliation=affiliation,
                AffiliationBasis=affiliation==ContactAffiliation.Unknown ? AffiliationBasis.Unknown : AffiliationBasis.ControlledSidePlot,
                LocationKind=position==null ? ContactLocationKind.Unknown : ContactLocationKind.PositionEstimate,
                PositionEstimate=position==null ? null : Point(tuplePoint.Read(position)),Classification=classification,Details=contactDetails,
                 ReportedMotion=reportedMotion,SharedPositionReport=position==null ? null : sharedPosition});
            contacts[contacts.Count-1].UncertaintyEllipse=uncertainty;contacts[contacts.Count-1].BearingSector=sector;
        }
        actorIds=retained;actorRosterIndices=rosterIndices;reportedContacts=retainedContacts;lostContacts=retainedLost;
        phase="mission_reports";subject=null;
        CaptureMissionIntent(out var playerObjectives,out var missionBriefing);
        unitLosses?.RememberPicture(ownRecords,contacts);
        phase="map_annotations";subject=null;
        var mapAnnotations=annotationReader?.Capture(current);
        phase="mission_reports";subject=null;
        var observation=new ObservationEnvelope {SchemaVersion=ProtocolVersion.CandidateV1,SessionId=session,SceneGeneration=generation,
            ObjectiveGeneration=objectiveGeneration,ExecutionProfileId=profile.ProfileId,SnapshotSequence=(sequence=companionIdentity?.NextSequence()??checked(sequence+1)),PlayerObjectives=playerObjectives,
             MissionBriefing=missionBriefing,MissionReports=briefingReader?.ReleasedIntelligence(),
            MissionAreas=missionAreas,
            MapAnnotations=mapAnnotations,
             SimulationSeconds=seconds,SimulationRate=rate,MissionClock=clockReader?.Capture(seconds),Lane=ObservationLane.ControlledSideKnowledge,
            OwnUnits=ownRecords.ToArray(),Contacts=contacts.ToArray()};
        return new PlayerCapture(CaptureState.Snapshot,IsOpposing?"opponent_plot":"player_plot",generation,observation,profile,diagnostics==null ? Array.Empty<ClassificationDiagnostic>() : diagnostics.ToArray());
    }
}
