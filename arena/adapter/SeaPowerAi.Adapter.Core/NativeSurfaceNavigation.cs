using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.Reflection;
using System.Threading;
using SeaPowerAi.Contracts;
using Member = SeaPowerAi.Adapter.Core.NativePlayerObservationSource.Member;

namespace SeaPowerAi.Adapter.Core;

public sealed class SurfaceNavigationStatus
{
    public string TaskId {get;internal set;}="";
    public string ActorId {get;internal set;}="";
    public long SceneGeneration {get;internal set;}
    public OwnedTaskState State {get;internal set;}
    public string ReasonCode {get;internal set;}="unverified";
    public bool NativeTaskPresent {get;internal set;}
    public bool NativeTaskPresenceKnown {get;internal set;}
    public bool CommandPositionMatches {get;internal set;}
    public bool CanCancelSafely {get;internal set;}
    public bool RetainedRouteIntact {get;internal set;}
    public bool RelativeAnchorUnavailable {get;internal set;}
    public bool SonobuoyRouteFinished {get;internal set;}
    public bool WaypointArrivalObserved {get;internal set;}
    public bool NativeRouteFinished {get;internal set;}
    public GeoPoint? ActiveRelativeTarget {get;internal set;}
    public MovementOwner MovementOwner {get;internal set;}
}

/// <summary>
/// Fingerprint-specific bounded native waypoint and formation primitives. Bind on a worker;
/// all other methods on the source's main thread. NOT a wire command handler or admission broker.
/// No profile/AI/state/rudder/selection setters, speed commands or automatic deployment/arming.
/// The caller must validate command stamps, freshness, expiry, capabilities and idempotency first.
/// </summary>
public sealed partial class NativeSurfaceNavigation
{
    public const string BackendCode="surface-navigation-v0";
    public const string GroupBackendCode="surface-group-navigation-v1";
    public const string OwnedPlatformBackendCode="owned-platform-v1";
    public const int MaximumCommandActors=2;
    public const int MaximumRootConnections=64;
    private readonly NativePlayerObservationSource source;
    private readonly Type vessel,submarine,defaultState,vesselLoitering,submarineLoitering,submarineEvasion,vesselAirOps,headingCommand,actionNodeType,actionListType,waypointType;
    private readonly Member controllable,hasControl,formation,manual,stateMachine,currentState,course,courseValue,root,graph,connections,nodeTask,
        graphDestroyed,rootActor,commandPosition,latitude,longitude,status;
    private readonly FieldInfo baseObject,reachable,setEmcon,returnToFormation,completionOrder,completionTarget,presetAttack;
    private readonly FieldInfo[] listEffects;
    private readonly FieldInfo[] tupleEffects;
    private readonly Parameter point,name,height,setSpeed,setCourse,setTurn,toCurrent,formationManeuver;
    private readonly object noHeightChange;
    private readonly ConstructorInfo makePoint;
    private readonly MethodInfo create,add,delete;
    private readonly PlatformMovement? platformMovement;
    private readonly NativeSonobuoyWaypoint? sonobuoyWaypoint;
    private readonly Dictionary<string,Owned> owned=new Dictionary<string,Owned>(StringComparer.Ordinal);
    private long nextTask;
    private int thread;
    private readonly bool explicitSelectionRequired;
    private string[] selectedActors=Array.Empty<string>();
    private long selectedScene;

    private sealed class Owned
    {
        public object Actor=null!,Root=null!,Task=null!;
        public NativePlayerObservationSource.ActorCleanupAuthority Authority=null!;
        public string Id="",ActorId="";
        public long Scene;
        public double Latitude,Longitude;
        public NativePlayerObservationSource.ActorCleanupAuthority? RelativeAnchor;
        public bool CleanupAttempted;
        public bool AppendedSonobuoy;
        public bool ArrivalObserved;
        public object[] PriorConnections=Array.Empty<object>(),PriorTasks=Array.Empty<object>();
    }
    private sealed class Parameter
    {
        private readonly FieldInfo field;
        private readonly ConstructorInfo constructor;
        private readonly PropertyInfo value;
        public Type ValueType {get;}
        public Parameter(Type task,string name)
        {
            field=Field(task,name);ValueType=field.FieldType.GetGenericArguments()[0];
            constructor=field.FieldType.GetConstructor(Type.EmptyTypes) ?? throw new MissingMethodException("native_parameter_constructor");
            value=field.FieldType.GetProperty("value",BindingFlags.Public|BindingFlags.Instance,null,ValueType,Type.EmptyTypes,null)
                ?? throw new MissingMemberException("native_parameter_value");
        }
        public void Set(object task,object data)
        {
            object parameter=field.GetValue(task) ?? constructor.Invoke(null);
            value.SetValue(parameter,data,null);field.SetValue(task,parameter);
        }
        public object? Read(object task)
        {object? parameter=field.GetValue(task);return parameter==null ? null : value.GetValue(parameter,null);}
    }

    private sealed class PlatformMovement
    {
        private readonly Member leaderStation,stationUnit,independent,independentValue,maximumSpeed;
        private readonly Member? maximumSpeedSubmerged,subSubmerged,subSubmergedValue,helicopterMaxSpeed,despawned;
        private readonly Member aircraftInFlight,helicopterInFlight,destroyed,landing,flightDeckState,landMobility;
        private readonly MethodInfo getStation,actIndependently,returnToStation;
        private readonly NativeAircraftRecovery recovery;
        private readonly Type aircraft,helicopter,submarine,landUnit;
        public readonly Type Relative,RelativeToStation;
        private readonly Parameter relativeTarget,relativeOffset,relativeHeading,relativeSetHeight,relativeName,relativeDuration;
        public readonly Parameter LastRelativePosition;
        private readonly Member chartCenter,gridX,gridZ;
        private readonly MethodInfo createRelative,geoPosition,offsetOnBearing,toGrid,unityToNm;
        private readonly ConstructorInfo makeVector;
        public PlatformMovement(Assembly game,Type actor,Type group,Type submarine,Type geo,MethodInfo factory)
        {
            this.submarine=submarine;
            aircraft=game.GetType("SeaPower.Aircraft",true)!;helicopter=game.GetType("SeaPower.Helicopter",true)!;
            landUnit=game.GetType("SeaPower.LandUnit",true)!;landMobility=Bind(landUnit,"_isMobileAndCanMove");
            aircraftInFlight=Bind(aircraft,"_isInFlight");helicopterInFlight=Bind(helicopter,"_isInFlight");
            destroyed=Bind(actor,"IsDestroyed");despawned=TryBind(actor,"IsDespawned");landing=Bind(actor,"IsLanding");flightDeckState=Bind(actor,"_flightDeckState");maximumSpeed=Bind(actor,"MaxForwardSpeedInKnots");
            maximumSpeedSubmerged=TryBind(actor,"MaxForwardSpeedSubmergedInKnots");
            subSubmerged=TryBind(submarine,"IsSubmerged");
            if (subSubmerged!=null) subSubmergedValue=TryBind(subSubmerged.ValueType,"Value");
            helicopterMaxSpeed=TryBind(helicopter,"_maxSpeedSeaLevel");
            recovery=new NativeAircraftRecovery(actor);
            leaderStation=Bind(group,"LeaderStation");Type station=leaderStation.ValueType;
            stationUnit=Bind(station,"UnitObject");
            independent=Bind(station,"UnitActsIndependently");independentValue=Bind(independent.ValueType,"Value");
            getStation=group.GetMethod("GetStationForUnit",new[]{actor}) ?? throw new MissingMethodException("formation_station");
            actIndependently=group.GetMethod("MakeUnitActIndependently",new[]{actor}) ?? throw new MissingMethodException("formation_individual_maneuver");
            returnToStation=group.GetMethod("ReturnToFormation",new[]{actor,typeof(bool)}) ?? throw new MissingMethodException("formation_return_to_station");
            Relative=game.GetType("SeaPower.GoToRelativePoint",true)!;RelativeToStation=game.GetType("SeaPower.GoToRelativeToStationPoint",true)!;
            createRelative=factory.MakeGenericMethod(Relative);
            relativeTarget=new Parameter(Relative,"target");relativeOffset=new Parameter(Relative,"relativePosition");
            relativeHeading=new Parameter(Relative,"rotatesWithTarget");relativeSetHeight=new Parameter(Relative,"setHeight");
            relativeName=new Parameter(Relative,"wpName");relativeDuration=new Parameter(Relative,"_timeToFollow");
            LastRelativePosition=new Parameter(Relative,"targetPosition");
            Type vector=relativeOffset.ValueType;makeVector=vector.GetConstructor(new[]{typeof(float),typeof(float),typeof(float)})
                ?? throw new MissingMethodException("relative_native_vector");
            gridX=Bind(vector,"x");gridZ=Bind(vector,"z");
            chartCenter=Bind(game.GetType("SeaPower.Globals",true)!,"_currentCenterTile");
            Type utils=game.GetType("SeaPower.Utils",true)!;
            toGrid=utils.GetMethod("longLatToLocalV3",new[]{geo,chartCenter.ValueType}) ?? throw new MissingMethodException("relative_chart_projection");
            unityToNm=utils.GetMethod("unityHeightToNauticalMiles",new[]{typeof(float)}) ?? throw new MissingMethodException("relative_distance_conversion");
            geoPosition=actor.GetMethod("getGeoPosition",Type.EmptyTypes) ?? throw new MissingMethodException("relative_anchor_position");
            offsetOnBearing=geo.GetMethod("GeoOffsetByDistanceOnHeading",new[]{typeof(float),typeof(float)}) ?? throw new MissingMethodException("relative_true_bearing");
        }
        public bool Ready(object actor)=>!(bool)destroyed.Read(actor)! && (!(aircraft.IsInstanceOfType(actor) || helicopter.IsInstanceOfType(actor)) ||
            ((bool)(helicopter.IsInstanceOfType(actor) ? helicopterInFlight : aircraftInFlight).Read(actor)! &&
             !(bool)landing.Read(actor)! && string.IsNullOrEmpty(flightDeckState.Read(actor) as string) && !recovery.Returning(actor)));
        public bool LandMobile(object actor)=>landUnit.IsInstanceOfType(actor) && (bool)landMobility.Read(actor)!;
        public bool IsMobile(object actor)=>submarine.IsInstanceOfType(actor) || aircraft.IsInstanceOfType(actor) || helicopter.IsInstanceOfType(actor) || LandMobile(actor);
        public (FormationControl Role,object? Station,object? Leader) Read(object actor,object? group)
        {
            if (group==null) return (FormationControl.Independent,null,null);
            object? own=getStation.Invoke(group,new[]{actor}),lead=leaderStation.Read(group);
            object? leader=lead==null ? null : stationUnit.Read(lead);
            if (own==null || leader==null || (bool)destroyed.Read(leader)!) return (FormationControl.Unknown,null,null);
            return (ReferenceEquals(own,lead) ? FormationControl.Leader : FormationControl.Follower,own,leader);
        }
        public bool Following(object station)=>!(bool)independentValue.Read(independent.Read(station))!;
        public void Maneuver(object group,object actor)=>actIndependently.Invoke(group,new[]{actor});
        public void Return(object group,object actor)=>returnToStation.Invoke(group,new[]{actor,(object)false});
        public double? MaximumSpeed(object actor)
        {
            if (submarine.IsInstanceOfType(actor))
            {
                bool submerged=subSubmerged==null || subSubmergedValue==null ||
                    (subSubmerged.Read(actor) is object state && Equals(subSubmergedValue.Read(state),true));
                if (submerged && maximumSpeedSubmerged!=null &&
                    NativePlayerObservationSource.FiniteNumber(maximumSpeedSubmerged.Read(actor)) is double subMax && subMax>0)
                    return subMax;
            }
            else if (helicopter.IsInstanceOfType(actor) && helicopterMaxSpeed!=null &&
                NativePlayerObservationSource.FiniteNumber(helicopterMaxSpeed.Read(actor)) is double heloMax && heloMax>0)
                return heloMax;
            return NativePlayerObservationSource.FiniteNumber(maximumSpeed.Read(actor));
        }
        private static Member? TryBind(Type type,string name) {try {return Bind(type,name);} catch {return null;}}
        public bool IsRelative(object task)=>task.GetType()==Relative || task.GetType()==RelativeToStation;
        public bool IsAlive(object actor)=>!(bool)destroyed.Read(actor)! && !(despawned!=null && despawned.Read(actor) is true);

        public object CreateRelative(object graph,object anchor,RelativeWaypoint order)
        {
            float east,north;
            if (order.RotateWithReference)
            {
                double radians=order.BearingDegrees*Math.PI/180;
                double distance=order.DistanceNauticalMiles/(float)unityToNm.Invoke(null,new object[]{1f})!;
                east=(float)(distance*Math.Sin(radians));north=(float)(distance*Math.Cos(radians));
            }
            else
            {
                // Establish the requested true bearing in the game's chart at admission.
                // Stock GoToRelativePoint then translates this fixed chart vector as the anchor moves.
                object origin=geoPosition.Invoke(anchor,null)!;
                object destination=offsetOnBearing.Invoke(origin,new object[]{(float)order.DistanceNauticalMiles,(float)order.BearingDegrees})!;
                object? center=chartCenter.Read();object a=toGrid.Invoke(null,new[]{origin,center})!, b=toGrid.Invoke(null,new[]{destination,center})!;
                east=(float)gridX.Read(b)!-(float)gridX.Read(a)!;north=(float)gridZ.Read(b)!-(float)gridZ.Read(a)!;
            }
            object task=createRelative.Invoke(null,new[]{graph})!;
            relativeTarget.Set(task,anchor);relativeOffset.Set(task,makeVector.Invoke(new object[]{east,0f,north}));
            relativeHeading.Set(task,order.RotateWithReference);relativeSetHeight.Set(task,false);
            relativeName.Set(task,"Commander relative waypoint");relativeDuration.Set(task,float.MaxValue);
            return task;
        }
    }

    public NativeSurfaceNavigation(Assembly game,NativePlayerObservationSource source,bool requireExplicitSelection=false)
    {
        this.source=source;
        explicitSelectionRequired=requireExplicitSelection;
        Type actor=game.GetType("SeaPower.ObjectBase",true)!,task=game.GetType("SeaPower.GoToWaypointTask",true)!;
        waypointType=task;
        vessel=game.GetType("SeaPower.Vessel",true)!;submarine=game.GetType("SeaPower.Submarine",true)!;defaultState=game.GetType("VesselStates.Default",true)!;
        vesselLoitering=game.GetType("VesselStates.Loitering",true)!;submarineLoitering=game.GetType("SubmarineStates.Loitering",true)!;
        submarineEvasion=game.GetType("SubmarineStates.TorpedoEvasion",true)!;
        vesselAirOps=game.GetType("VesselStates.PerformingAirOps",true)!;headingCommand=game.GetType("SeaPower.SetCourse",true)!;
        controllable=Bind(actor,"IsControllable");hasControl=Bind(actor,"HasControl");formation=Bind(actor,"Formation");manual=Bind(actor,"_playerCommandOverride");
        stateMachine=Bind(actor,"StateMachine");currentState=Bind(stateMachine.ValueType,"CurrentState");
        course=Bind(actor,"CourseCommand");courseValue=Bind(course.ValueType,"Value");root=Bind(actor,"_userRoot");
        graph=Bind(root.ValueType,"graph");connections=Bind(root.ValueType,"outConnections");graphDestroyed=Bind(root.ValueType,"IsGraphDestroyed");
        // TargetObject is a write-only native initialization property in this build. Read
        // its cached actor identity, never invoke that setter or assume metadata implies a getter.
        rootActor=Bind(root.ValueType,"_target");
        commandPosition=Bind(actor,"CommandPosition");
        Type geo=game.GetType("SeaPower.GeoPosition",true)!;
        latitude=Bind(geo,"Latitude");longitude=Bind(geo,"Longitude");
        makePoint=geo.GetConstructor(new[] {typeof(double),typeof(double),typeof(double)}) ?? throw new MissingMethodException("native_geographic_point");
        point=new Parameter(task,"_waypointGeoPos");name=new Parameter(task,"wpName");height=new Parameter(task,"_heightState");
        setSpeed=new Parameter(task,"_setSpeed");setCourse=new Parameter(task,"_setCourse");setTurn=new Parameter(task,"_setTurn");
        toCurrent=new Parameter(task,"_toCurrentPosition");formationManeuver=new Parameter(task,"_allowFormationManeuver");
        noHeightChange=Enum.Parse(height.ValueType,"NoChange");
        baseObject=Field(task,"_baseObject");reachable=Field(task,"_isReachable");
        setEmcon=Field(task,"_setEmcon");returnToFormation=Field(task,"_returnToFormation");
        completionOrder=Field(task,"_completionOrder");completionTarget=Field(task,"_completionTargetKey");presetAttack=Field(task,"_presetAttackData");
        listEffects=new[] {Field(task,"_objectsToVIDList"),Field(task,"_waypointsData")};
        tupleEffects=new[] {Field(task,"_setWeaponStatus"),Field(task,"_setAirSearchRadars"),Field(task,"_setSurfaceSearchRadars"),Field(task,"_setActiveSonars"),Field(task,"_setTowedSonars")};
        Type? taskBase=task;
        while (taskBase!=null && taskBase.FullName!="NodeCanvas.Framework.Task") taskBase=taskBase.BaseType;
        if (taskBase==null) throw new InvalidOperationException("native_task_base_missing");
        MethodInfo? factory=null;
        foreach (var method in taskBase.GetMethods(BindingFlags.Public|BindingFlags.Static))
            if (method.Name=="Create" && method.IsGenericMethodDefinition && method.GetGenericArguments().Length==1 && method.GetParameters().Length==1 &&
                method.GetParameters()[0].ParameterType.IsAssignableFrom(graph.ValueType)) factory=method;
        create=(factory ?? throw new MissingMethodException("native_task_factory")).MakeGenericMethod(task);
        if (source.SurfaceEngagementMode==NativeSurfaceEngagement.PlatformMode)
        {
            platformMovement=new PlatformMovement(game,actor,formation.ValueType,submarine,geo,factory);
            sonobuoyWaypoint=new NativeSonobuoyWaypoint(game,actor,geo);
            // Legacy authored probes need only the single-waypoint binding.
            if (source.HasCompanionIdentity)
            {
                routeBinding=new NativeRouteBinding(game,actor,task,geo,root.ValueType);
                routeTerrain=new NativeRouteTerrain(game,actor,geo,source);
            }
        }
        Type action=task.BaseType!;
        while (action.FullName!="NodeCanvas.Framework.ActionTask") action=action.BaseType ?? throw new InvalidOperationException("native_action_base_missing");
        status=Bind(action,"status");
        actionListType=action.Assembly.GetType("NodeCanvas.Framework.ActionList",true)!;
        add=root.ValueType.GetMethod("AddTaskNow",BindingFlags.Public|BindingFlags.Instance,null,new[] {action},null) ?? throw new MissingMethodException("native_add_exact_task");
        delete=root.ValueType.GetMethod("DeleteTask",BindingFlags.Public|BindingFlags.Instance,null,new[] {baseObject.DeclaringType!},null) ?? throw new MissingMethodException("native_delete_exact_task");
        actionNodeType=root.ValueType.BaseType!.Assembly.GetType("NodeCanvas.BehaviourTrees.ActionNode",true)!;
        nodeTask=Bind(actionNodeType,"task");
        Type connection=connections.ValueType.GetGenericArguments()[0];
        connectionTarget=Bind(connection,"targetNode");
    }
    internal bool CheckCommandBoundary(CommandEnvelope command,out double simulation,out string reason)=>source.CheckCommandBoundary(command,out simulation,out reason);
    public bool HasTerrainMap=>routeTerrain!=null;
    public void ProjectCourseTerrain(ObservationEnvelope observation,long wallMilliseconds,ISet<string>? coastalShips)=>routeTerrain?.ProjectCourses(observation,wallMilliseconds,coastalShips);
    public NativeTerrainMap? ReadTerrainMap(ReferenceRequest request)=>routeTerrain?.ReadMap(request);
    private bool IsOwnedActorDestroyed(object actor)=>platformMovement!=null ? !platformMovement.IsAlive(actor) : false;
    internal bool TryReadOwnedClock(string actorId,out double simulation)
    {
        AssertThread();simulation=0;
        if (owned.TryGetValue(actorId,out var item))
        {
            var state=source.InspectCleanupAuthority(item.Authority);
            if (state==NativePlayerObservationSource.CleanupAuthorityState.Invalid) return false;
            if (state==NativePlayerObservationSource.CleanupAuthorityState.OwnedInRegistry) return source.TryReadOwnedClock(item.Authority,out simulation);
            return IsOwnedActorDestroyed(item.Actor) && source.TryReadDestroyedActorClock(item.Authority,out simulation);
        }
        if (nativeRoutes.TryGetValue(actorId,out var route))
        {
            var state=source.InspectCleanupAuthority(route.Authority);
            if (state==NativePlayerObservationSource.CleanupAuthorityState.Invalid) return false;
            if (state==NativePlayerObservationSource.CleanupAuthorityState.OwnedInRegistry) return source.TryReadOwnedClock(route.Authority,out simulation);
            return IsOwnedActorDestroyed(route.Authority.Actor) && source.TryReadDestroyedActorClock(route.Authority,out simulation);
        }
        return false;
    }
    private readonly Member connectionTarget;
    private static Member Bind(Type type,string name)=>NativePlayerObservationSource.Bind(type,name);
    private static FieldInfo Field(Type type,string name)
    {
        for (Type? current=type;current!=null;current=current.BaseType)
        {
            var value=current.GetField(name,BindingFlags.DeclaredOnly|BindingFlags.Public|BindingFlags.NonPublic|BindingFlags.Instance);
            if (value!=null) return value;
        }
        throw new MissingFieldException("native_surface_task_field");
    }
    private void AssertThread()
    {
        int current=Thread.CurrentThread.ManagedThreadId;Interlocked.CompareExchange(ref thread,current,0);
        if (thread!=current) throw new InvalidOperationException("surface_navigation_thread_changed");
    }
    private Type? MovementState(object actor)=>stateMachine.Read(actor) is object machine ? currentState.Read(machine)?.GetType() : null;

    private bool RouteController(object actor,bool platform,Type? state)
    {
        // The queue on _userRoot can remain intact while a native reaction steers.
        if (state==defaultState) return true;
        if (!platform) return false;
        if (state==vesselLoitering || state==submarineLoitering || state?.Name is "Default" or "MovingInFormation" || platformMovement!.LandMobile(actor)) return true;
        if (state?.FullName is "AircraftStates.CAP" or "AircraftStates.MPA")
            return platformMovement!.Read(actor,formation.Read(actor)).Role==FormationControl.Follower;
        return state?.FullName is
            "VesselStates.Sprint" or "VesselStates.Drift" or "VesselStates.FormationSprint" or "VesselStates.FormationDrift" or
            "VesselStates.ClearBafflesListening" or "VesselStates.FormationClearBafflesListening" or
            "VesselStates.Aligning" or "VesselStates.VisualIdentify" or "VesselStates.ClassifySubmergedContact" or
            "VesselStates.IdentifySubmergedContact" or "VesselStates.BuildContactSolution" or
            "SubmarineStates.Sprint" or "SubmarineStates.Drift" or "SubmarineStates.ClearBafflesListening" or
            "SubmarineStates.Aligning" or "SubmarineStates.VisualIdentify" or "SubmarineStates.ClassifyContact" or
            "SubmarineStates.IdentifyContact" or "SubmarineStates.BuildContactSolution" or
            "SubmarineStates.GoingToPeriscopeDepth" or "SubmarineStates.Snorkelling" or
            "SubmarineStates.OpeningToFiringRange" or "SubmarineStates.ReacquireContact" or "SubmarineStates.ClearingDatum" or
            "AircraftStates.Loitering" or "AircraftStates.CombatAirPatrol" or
            "AircraftStates.MaritimePatrol" or "AircraftStates.AirborneEarlyWarningOrbit" or "AircraftStates.AirborneEarlyWarningLine" or
            "AircraftStates.MoveToEngage" or "AircraftStates.MoveToEngagementPosition" or "AircraftStates.EngageAirContact" or
            "AircraftStates.EngageSurfaceContact" or "AircraftStates.EngageSubSurfaceContact" or "AircraftStates.Intercept" or
            "AircraftStates.IdentifyAirContact" or "AircraftStates.IdentifySurfaceContact" or "AircraftStates.IdentifySubSurfaceContact" or
            "AircraftStates.Aligning" or
            "HelicopterStates.MaritimePatrol" or "HelicopterStates.Aligning" or "HelicopterStates.VisualIdentify";
    }

    private bool AircraftOrbiting(object actor)=>MovementState(actor)?.FullName is
        "AircraftStates.Loitering" or "AircraftStates.AirborneEarlyWarningOrbit" or "AircraftStates.AirborneEarlyWarningLine";

    private string? RouteAdmissionBlock(object actor,bool platform)
    {
        // Air ops steer by CourseCommand. Submarine evasion drives the rudder directly.
        // Both can keep waypoints queued, including the next circuit of a patrol loop.
        var state=MovementState(actor);
        bool airOps=platform&&state==vesselAirOps;
        if(!airOps&&!(platform&&state==submarineEvasion)&&!RouteController(actor,platform,state))return "unmapped_or_competing_controller";
        if(courseValue.Read(course.Read(actor)) is object currentCourse&&!(airOps&&currentCourse.GetType()==headingCommand))
            return "external_course_command";
        return null;
    }

    private (FormationControl Role,object? Station,object? Leader) MovementRole(object actor,object? group,long scene)
    {
        var binding=platformMovement!.Read(actor,group);
        return binding.Leader!=null && (source.OwnActorId(binding.Leader) is not string id || source.ResolveControlledActor(scene,id)==null) ?
            (FormationControl.Unknown,null,null) : binding;
    }
    private bool MoveScopeAllowed(FormationControl role,MovementScope scope)=>scope==MovementScope.Formation ? role==FormationControl.Leader :
        role is FormationControl.Independent or FormationControl.Follower;
    private bool Mobile(object actor)=>source.IsSurfaceShip(actor) || platformMovement!.IsMobile(actor);
    private string? Preflight(object actor,out object? nativeRoot,bool platform=false)
    {
        nativeRoot=null;
        if (platform ? !Mobile(actor) || !platformMovement!.Ready(actor) : !vessel.IsInstanceOfType(actor) || submarine.IsInstanceOfType(actor))
            return platform ? "movement_actor_unavailable" : "surface_actor_required";
        if (!(bool)controllable.Read(actor)! || !(bool)hasControl.Read(actor)!) return "actor_not_controllable";
        if (!platform && formation.Read(actor)!=null) return "unsupported_formation_control";
        if ((bool)manual.Read(actor)!) return "human_override";
        if (RouteAdmissionBlock(actor,platform) is string blocked) return blocked;
        nativeRoot=root.Read(actor);
        if (nativeRoot==null || (bool)graphDestroyed.Read(nativeRoot)! || !ReferenceEquals(rootActor.Read(nativeRoot),actor)) return "native_root_unavailable";
        return null;
    }
    private IList RootConnections(object nativeRoot)
    {
        var list=connections.Read(nativeRoot) as IList ?? throw new InvalidOperationException("native_root_connection_shape");
        if (list.Count>MaximumRootConnections) throw new InvalidOperationException("native_root_connection_limit");
        return list;
    }
    private bool Present(Owned item)
    {
        bool found=false;
        foreach (object connection in RootConnections(item.Root))
        {
            object? node=connectionTarget.Read(connection);
            if (node==null || !actionNodeType.IsInstanceOfType(node)) throw new InvalidOperationException("unsupported_native_task_graph");
            object? task=nodeTask.Read(node);
            if (task==null || actionListType.IsInstanceOfType(task)) throw new InvalidOperationException("unsupported_native_task_graph");
            if (ReferenceEquals(task,item.Task)) found=true;
        }
        return found;
    }
    private bool PointMatches(object? left,object? right)=>left!=null && right!=null &&
        Math.Abs(Convert.ToDouble(latitude.Read(left),CultureInfo.InvariantCulture)-Convert.ToDouble(latitude.Read(right),CultureInfo.InvariantCulture))<1e-8 &&
        Math.Abs(Convert.ToDouble(longitude.Read(left),CultureInfo.InvariantCulture)-Convert.ToDouble(longitude.Read(right),CultureInfo.InvariantCulture))<1e-8;
    private bool ReadPreservableRoute(object actor,object nativeRoot,out object[] links,out object[] tasks,bool platform=false)
    {
        var existing=RootConnections(nativeRoot);links=Array.Empty<object>();tasks=Array.Empty<object>();
        if (existing.Count>=MaximumRootConnections) return false; // Reserve one connection for our exact task.
        var savedLinks=new object[existing.Count];var savedTasks=new object[existing.Count];
        for (int i=0;i<existing.Count;i++)
        {
            object link=existing[i]!;object? node=connectionTarget.Read(link);
            if (node==null || !actionNodeType.IsInstanceOfType(node)) return false;
            object? task=nodeTask.Read(node);
            if (task==null) return false;
            if (platform&&routeBinding!=null)
            {
                if (!CanReplaceUserTask(task,actor)) return false;
            }
            else
            {
                bool absolute=task.GetType()==waypointType;
                if (!absolute && (!platform || !platformMovement!.IsRelative(task))) return false;
                if (!ReferenceEquals(baseObject.GetValue(task),actor)) return false;
                if (absolute && ((bool)setCourse.Read(task)! || (bool)setTurn.Read(task)! || (bool)toCurrent.Read(task)!)) return false;
                string taskState=Convert.ToString(status.Read(task),CultureInfo.InvariantCulture) ?? "";
                if (i==0 ? taskState!="Resting" && taskState!="Running" : taskState!="Resting") return false;
            }
            savedLinks[i]=link;savedTasks[i]=task;
        }
        if (!platform||routeBinding==null)
        {
            object? current=commandPosition.Read(actor);
            if (current!=null && (savedTasks.Length==0 || (savedTasks[0].GetType()==waypointType && !PointMatches(current,point.Read(savedTasks[0]))))) return false;
        }
        links=savedLinks;tasks=savedTasks;return true;
    }
    private bool RetainedRouteMatches(Owned item,bool containsOwned)
    {
        var current=RootConnections(item.Root);int offset=containsOwned ? 1 : 0;
        if (item.AppendedSonobuoy)
        {
            // The stock task is at the tail: earlier route nodes may naturally retire,
            // but no new or reordered unrelated native work is accepted as ours.
            int remaining=current.Count-offset;
            if (remaining<0 || remaining>item.PriorConnections.Length || (containsOwned && !ReferenceEquals(TaskAt(current,remaining),item.Task))) return false;
            int start=item.PriorConnections.Length-remaining;
            for (int i=0;i<remaining;i++)
                if (!ReferenceEquals(current[i],item.PriorConnections[start+i]) || !ReferenceEquals(TaskAt(current,i),item.PriorTasks[start+i])) return false;
            return true;
        }
        if (current.Count!=item.PriorConnections.Length+offset) return false;
        if (containsOwned)
        {
            object? first=connectionTarget.Read(current[0]);
            if (first==null || !actionNodeType.IsInstanceOfType(first) || !ReferenceEquals(nodeTask.Read(first),item.Task)) return false;
        }
        for (int i=0;i<item.PriorConnections.Length;i++)
        {
            if (!ReferenceEquals(current[i+offset],item.PriorConnections[i])) return false;
            object? node=connectionTarget.Read(current[i+offset]);
            if (node==null || !actionNodeType.IsInstanceOfType(node) || !ReferenceEquals(nodeTask.Read(node),item.PriorTasks[i])) return false;
        }
        return true;
    }
    private object? TaskAt(IList links,int index)
    {
        object? node=links[index] is object connection ? connectionTarget.Read(connection) : null;
        return node!=null && actionNodeType.IsInstanceOfType(node) ? nodeTask.Read(node) : null;
    }
    private bool CanRemoveWithoutOverwriting(Owned item)
    {
        object? current=commandPosition.Read(item.Actor);
        if (current==null || Matches(item)) return true;
        if (item.AppendedSonobuoy || item.ArrivalObserved)
            return Convert.ToString(status.Read(item.Task),CultureInfo.InvariantCulture)!="Running";
        // Native ActionTask.EndAction only invokes waypoint OnStop while Running. Removing
        // our never-started Resting node must leave the still-running original route intact.
        return Convert.ToString(status.Read(item.Task),CultureInfo.InvariantCulture)=="Resting" && item.PriorTasks.Length>0 &&
            (platformMovement?.IsRelative(item.PriorTasks[0])==true || PointMatches(current,point.Read(item.PriorTasks[0])));
    }
    public bool CanSelectActor(long sceneGeneration,string actorId,out string reason)
    {
        AssertThread();
        object? actor=source.ResolveControlledActor(sceneGeneration,actorId);
        if (actor==null) {reason="stale_or_foreign_actor";return false;}
        string? blocked=Preflight(actor,out object? nativeRoot);
        if (blocked!=null) {reason=blocked;return false;}
        if (!ReadPreservableRoute(actor,nativeRoot!,out _,out _)) {reason="unsupported_existing_native_work";return false;}
        reason="independent_surface_actor_eligible";return true;
    }
    public bool TrySelectActor(long sceneGeneration,string actorId,out string reason)=>TrySelectActors(sceneGeneration,new[] {actorId},out reason);
    public bool TrySelectOwnedPlatform(ObservationEnvelope observation,Func<long,string,bool> canBootstrap)
    {
        AssertThread();
        foreach (var actor in observation.OwnUnits)
            if (canBootstrap(observation.SceneGeneration,actor.ActorId) && source.ConfigureOwnedPlatform(observation.SceneGeneration))
            {selectedScene=observation.SceneGeneration;return true;}
        return false;
    }
    public bool TrySelectFromObservation(ObservationEnvelope observation,int count,string? displayName,out string reason,Func<long,string,bool>? alternate=null)
    {
        AssertThread();reason="command_actor_unavailable";
        if (count<1 || count>MaximumCommandActors || (displayName!=null && (count!=1 || !ContractValidation.DisplayText(displayName)))) return false;
        var candidates=new List<string>(count);
        if (displayName!=null)
        {
            foreach (var actor in observation.OwnUnits)
                if (string.Equals(actor.Identity?.DisplayName,displayName,StringComparison.Ordinal)) candidates.Add(actor.ActorId);
            if (candidates.Count!=1) {reason="requested_actor_missing_or_ambiguous";return false;}
        }
        else
            foreach (var actor in observation.OwnUnits)
                if (actor.Kind==UnitKind.Surface && CanSelectActor(observation.SceneGeneration,actor.ActorId,out _))
                {candidates.Add(actor.ActorId);if (candidates.Count==count) break;}
        if (candidates.Count==0 && displayName==null && count==1 && alternate!=null)
            foreach (var actor in observation.OwnUnits)
                if (alternate(observation.SceneGeneration,actor.ActorId)) {candidates.Add(actor.ActorId);break;}
        return candidates.Count==count && TrySelectActors(observation.SceneGeneration,candidates.ToArray(),out reason,alternate);
    }
    public bool TrySelectActors(long sceneGeneration,string[] actors,out string reason,Func<long,string,bool>? alternate=null)
    {
        AssertThread();reason="command_actors_already_selected_or_invalid";
        if (!explicitSelectionRequired || selectedActors.Length!=0 || owned.Count!=0 || actors.Length<1 || actors.Length>MaximumCommandActors) return false;
        foreach (string actor in actors) if (!CanSelectActor(sceneGeneration,actor,out reason) && !(alternate?.Invoke(sceneGeneration,actor) ?? false)) return false;
        if (!source.ConfigureSurfaceCommandActors(sceneGeneration,actors)) {reason="command_profile_not_configured";return false;}
        selectedActors=(string[])actors.Clone();selectedScene=sceneGeneration;reason="explicit_surface_actor_profile_selected";return true;
    }

    private object?[]? ReadRootTasks(object actor,object? nativeRoot)
    {
        if (nativeRoot==null || (bool)graphDestroyed.Read(nativeRoot)! || !ReferenceEquals(rootActor.Read(nativeRoot),actor)) return null;
        if (connections.Read(nativeRoot) is not IList links || links.Count>MaximumRootConnections) return null;
        if (links.Count==0) return Array.Empty<object?>();
        var tasks=new object?[links.Count];
        for (int i=0;i<links.Count;i++) tasks[i]=TaskAt(links,i);
        return tasks;
    }

    private bool IsPreservableRoute(object actor,object?[]? tasks,bool platform=false)
    {
        if (tasks==null || tasks.Length>=MaximumRootConnections) return false;
        for (int i=0;i<tasks.Length;i++)
        {
            object? task=tasks[i];
            if (task==null) return false;
            if (platform&&routeBinding!=null)
            {
                if (!CanReplaceUserTask(task,actor)) return false;
            }
            else
            {
                bool absolute=task.GetType()==waypointType;
                if (!absolute && (!platform || !platformMovement!.IsRelative(task))) return false;
                if (!ReferenceEquals(baseObject.GetValue(task),actor)) return false;
                if (absolute && ((bool)setCourse.Read(task)! || (bool)setTurn.Read(task)! || (bool)toCurrent.Read(task)!)) return false;
                string taskState=Convert.ToString(status.Read(task),CultureInfo.InvariantCulture) ?? "";
                if (i==0 ? taskState!="Resting" && taskState!="Running" : taskState!="Resting") return false;
            }
        }
        if (!platform||routeBinding==null)
        {
            object? current=commandPosition.Read(actor);
            if (current!=null && (tasks.Length==0 || (tasks[0]!.GetType()==waypointType && !PointMatches(current,point.Read(tasks[0]!))))) return false;
        }
        return true;
    }

    private GeoPoint[]? ProjectWaypoints(object actor,object?[]? tasks)
    {
        if (tasks==null) return null;
        if (tasks.Length==0) return Array.Empty<GeoPoint>();
        var route=new GeoPoint[tasks.Length];
        for (int i=0;i<tasks.Length;i++)
        {
            object? task=tasks[i];
            if (task==null || (task.GetType()!=waypointType && sonobuoyWaypoint?.IsDrop(task)!=true && routeBinding?.IsAttack(task)!=true) || !ReferenceEquals(baseObject.GetValue(task),actor)) return null;
            if ((bool)setCourse.Read(task)! || (bool)setTurn.Read(task)! || (bool)toCurrent.Read(task)!) return null;
            object? destination=point.Read(task);
            if (destination==null) return null;
            var geo=new GeoPoint {LatitudeDegrees=Convert.ToDouble(latitude.Read(destination),CultureInfo.InvariantCulture),
                LongitudeDegrees=Convert.ToDouble(longitude.Read(destination),CultureInfo.InvariantCulture)};
            if (double.IsNaN(geo.LatitudeDegrees) || geo.LatitudeDegrees< -90 || geo.LatitudeDegrees>90 ||
                double.IsNaN(geo.LongitudeDegrees) || geo.LongitudeDegrees< -180 || geo.LongitudeDegrees>180) return null;
            route[i]=geo;
        }
        return route;
    }

    // Main-thread projection for the separately armed command plugin only. The read-only
    // observer never calls this or configures a command profile. No native state is mutated.
    public void ProjectCapabilities(ObservationEnvelope observation)
    {
        AssertThread();
        if (!explicitSelectionRequired || observation.SceneGeneration!=selectedScene) return;
        bool ownedPlatform=source.CommandsOwnedPlatform(observation.SceneGeneration);
        foreach (var actor in observation.OwnUnits)
        {
            if (ownedPlatform ? actor.Kind==UnitKind.Unknown :
                actor.Kind!=UnitKind.Surface || Array.IndexOf(selectedActors,actor.ActorId)<0) continue;
            object? nativeActor=source.ResolveControlledActor(observation.SceneGeneration,actor.ActorId);
            if (nativeActor==null) continue;
            if (CanOrderCeaseFire(observation.SceneGeneration,nativeActor))
            {
                var tactical=actor.TacticalState??(actor.TacticalState=new UnitTacticalState());
                tactical.NativeActions=CanOrderFormationCeaseFire(observation.SceneGeneration,nativeActor)?
                    new[]{"cease_fire","formation_cease_fire"}:new[]{"cease_fire"};
            }
            if (ownedPlatform && !Mobile(nativeActor)) continue;
            object? group=formation.Read(nativeActor);
            var binding=ownedPlatform ? MovementRole(nativeActor,group,observation.SceneGeneration) : default;
            actor.FormationControl=ownedPlatform ? binding.Role : group==null ? FormationControl.Independent : FormationControl.Unknown;
            if (ownedPlatform)
            {
                actor.FormationDetails=DescribeFormation(nativeActor,group,binding);
                actor.MaximumSpeedKnots=platformMovement!.MaximumSpeed(nativeActor) is double max && max>=0 ? max : (double?)null;
                actor.Speed=Capability(actor.MaximumSpeedKnots!=null && CanChangeSpeed(nativeActor,binding.Role,binding.Station));
            }
            else if (actor.FormationControl!=FormationControl.Independent && actor.Speed.Availability==Availability.Eligible) actor.Speed=Capability(false);
            bool human=(bool)manual.Read(nativeActor)!;
            Type? state=MovementState(nativeActor);
            bool route=!human && RouteController(nativeActor,ownedPlatform,state) && courseValue.Read(course.Read(nativeActor))==null;
            string? blocked=Preflight(nativeActor,out object? nativeRoot,ownedPlatform);
            object?[]? rootTasks=ReadRootTasks(nativeActor,nativeRoot ?? root.Read(nativeActor));
            if (actor.PlatformControls is PlatformControls platform)
            {
                platform.Waypoints=ProjectWaypoints(nativeActor,rootTasks);
                platform.Activity=human ? "Manual override" : routeBinding?.Refueling(nativeActor)==true ? "Refueling" :
                    route && platform.Waypoints?.Length>0 && commandPosition.Read(nativeActor)!=null ?
                    "Heading to waypoint" : state?.Name;
            }
            actor.MovementOwner=human ? MovementOwner.HumanOverride : state==submarineEvasion ? MovementOwner.NativeEmergency :
                route ? MovementOwner.NativeRoute : MovementOwner.Unknown;
            actor.MovementOwnerReasonCode=human ? "human_override" : route ? "surface_default_route_controller" :
                state==vesselAirOps ? "native_air_operations_steering" : state==submarineEvasion ? "native_torpedo_evasion_steering" : "unmapped_or_competing_controller";
            bool eligible=blocked==null && actor.FormationControl!=FormationControl.Unknown && !owned.ContainsKey(actor.ActorId) && !nativeRoutes.ContainsKey(actor.ActorId) &&
                IsPreservableRoute(nativeActor,rootTasks,ownedPlatform);
            actor.Navigation=Capability(eligible);
            actor.MaximumWaypoints=eligible ? 1 : 0;
            var inspection=Inspect(actor.ActorId);
            if (routeBinding!=null&&(eligible||nativeRoutes.ContainsKey(actor.ActorId))) actor.NativeWaypointSensors=routeBinding.Sensors(nativeActor);
            if(routeBinding!=null && (eligible||nativeRoutes.ContainsKey(actor.ActorId)))actor.WaypointQueue=WaypointQueueFromTasks(nativeActor,rootTasks);
            if(source.HasCompanionIdentity && actor.PlatformControls is {Waypoints:{Length:>0} absolute} map &&
                actor.WaypointQueue is { } queue && SameRoutePoints(absolute,queue))
            {map.Waypoints=null;map.RouteFromQueue=true;}
            if (nativeRoutes.TryGetValue(actor.ActorId,out var running)) {actor.NativeRoute=PendingLegs(running);actor.NativeRouteLoop=running.Loop!=null;}
            if (actor.PlatformControls is PlatformControls controls && inspection.ActiveRelativeTarget!=null)
            {controls.ActiveWaypoint=inspection.ActiveRelativeTarget;if (route) controls.Activity="Following relative waypoint";}
            actor.CancelOwnTask=new ActionCapability {Availability=inspection.CanCancelSafely ? Availability.Eligible : Availability.Unavailable,
                Reason=inspection.CanCancelSafely ? CapabilityReason.Supported : CapabilityReason.ActorUnavailable};
            if (inspection.TaskId.Length>0)
                actor.OwnedTasks=new[] {new OwnedTaskObservation {TaskId=inspection.TaskId,Kind=CommandKind.Navigate,State=inspection.State,
                    LastUpdateSimulationSeconds=observation.SimulationSeconds,ReasonCode=inspection.ReasonCode}};
        }
    }

    private static bool SameRoutePoints(GeoPoint[] absolute,QueuedWaypoint[] queue)
    {
        if(absolute.Length!=queue.Length)return false;
        for(int i=0;i<absolute.Length;i++)
            if(queue[i].Point is not GeoPoint point || point.LatitudeDegrees!=absolute[i].LatitudeDegrees ||
                point.LongitudeDegrees!=absolute[i].LongitudeDegrees)return false;
        return true;
    }

    private static ActionCapability Capability(bool eligible)=>new ActionCapability {Availability=eligible ? Availability.Eligible : Availability.Unavailable,
        Reason=eligible ? CapabilityReason.Supported : CapabilityReason.ActorUnavailable};

    private bool CanChangeSpeed(object actor,FormationControl role,object? station)=>role!=FormationControl.Unknown && platformMovement!.Ready(actor) &&
        (bool)controllable.Read(actor)! && (bool)hasControl.Read(actor)! && !(bool)manual.Read(actor)! &&
        (role!=FormationControl.Follower || !platformMovement.Following(station!));

    internal bool CheckSpeedScope(CommandEnvelope command)
    {
        if (!source.CommandsOwnedPlatform(command.SceneGeneration)) return command.MovementScope==MovementScope.Unit;
        if (source.ResolveControlledActor(command.SceneGeneration,command.ActorId) is not object actor || !Mobile(actor)) return false;
        var binding=MovementRole(actor,formation.Read(actor),command.SceneGeneration);
        return MoveScopeAllowed(binding.Role,command.MovementScope) && CanChangeSpeed(actor,binding.Role,binding.Station);
    }

    public bool TryStart(long sceneGeneration,string actorId,GeoPoint? waypoint,out string taskId,out string reason,MovementScope scope=MovementScope.Unit,RelativeWaypoint? relative=null,string? sonobuoyAmmo=null)
    {
        AssertThread();taskId="";reason="unverified";
        bool platform=source.CommandsOwnedPlatform(sceneGeneration);
        if (explicitSelectionRequired && (selectedScene!=sceneGeneration || (!platform && Array.IndexOf(selectedActors,actorId)<0))) {reason="actor_outside_command_profile";return false;}
        if (owned.ContainsKey(actorId) || nativeRoutes.ContainsKey(actorId)) {reason="owned_navigation_already_present";return false;}
        if (!platform && owned.Count>=MaximumCommandActors) {reason="owned_navigation_actor_limit";return false;}
        NativePlayerObservationSource.ActorCleanupAuthority? anchor=null;
        if (relative!=null)
        {
            if (!platform || waypoint!=null || !ContractValidation.ValidRelativeWaypoint(relative,actorId)) {reason="invalid_relative_waypoint";return false;}
            anchor=source.RetainCleanupAuthority(sceneGeneration,relative.ReferenceActorId);
            if (anchor==null || !platformMovement!.IsAlive(anchor.Actor)) {reason="relative_anchor_unavailable";return false;}
        }
        else if (waypoint==null || waypoint.ExtensionData!=null || double.IsNaN(waypoint.LatitudeDegrees) || double.IsNaN(waypoint.LongitudeDegrees) ||
            waypoint.LatitudeDegrees< -90 || waypoint.LatitudeDegrees>90 || waypoint.LongitudeDegrees< -180 || waypoint.LongitudeDegrees>180)
        {reason="invalid_waypoint";return false;}
        var authority=source.RetainCleanupAuthority(sceneGeneration,actorId);
        if (authority==null) {reason="stale_or_foreign_actor";return false;}
        object actor=authority.Actor;
        if (sonobuoyAmmo!=null && (!platform || !source.IsAircraft(actor) || scope!=MovementScope.Unit || relative!=null))
        {reason="unsupported_sonobuoy_route_actor";return false;}
        object? group=formation.Read(actor);
        var binding=platform ? MovementRole(actor,group,sceneGeneration) : default;
        if (platform ? !MoveScopeAllowed(binding.Role,scope) : scope!=MovementScope.Unit) {reason="unsupported_formation_control";return false;}
        string? blocked=Preflight(actor,out object? nativeRoot,platform);
        if (blocked!=null) {reason=blocked;return false;}
        // Ordinary immediate native insertion preserves a simple unfinished waypoint queue;
        // never clear it or preempt engagement/other tasks or a competing movement controller.
        if (!ReadPreservableRoute(actor,nativeRoot!,out var priorLinks,out var priorTasks,platform)) {reason="unsupported_existing_native_work";return false;}
        if (sonobuoyAmmo!=null)
        {
            var drop=new Owned {Actor=actor,Root=nativeRoot!,ActorId=actorId,Scene=sceneGeneration,Authority=authority,PriorConnections=priorLinks,
                PriorTasks=priorTasks,Latitude=waypoint!.LatitudeDegrees,Longitude=waypoint.LongitudeDegrees,AppendedSonobuoy=true};
            object destination=makePoint.Invoke(new object[]{drop.Latitude,drop.Longitude,0d});
            if (!TryAppendSonobuoy(drop,sonobuoyAmmo,destination,out taskId,out reason)) return false;
            if (binding.Role==FormationControl.Follower && platformMovement!.Following(binding.Station!))
                try
                {
                    platformMovement.Maneuver(group!,actor);
                    if (platformMovement.Following(binding.Station!)) {reason="native_independent_maneuver_unconfirmed";return false;}
                }
                catch (Exception exception) when (!(exception is OutOfMemoryException)) {reason="native_admission_fault_cleanup_required";return false;}
            return true;
        }
        object task;object? absoluteDestination=null;
        if (relative!=null) task=platformMovement!.CreateRelative(graph.Read(nativeRoot)!,anchor!.Actor,relative);
        else
        {
            task=create.Invoke(null,new[] {graph.Read(nativeRoot)})!;
            absoluteDestination=makePoint.Invoke(new object[]{waypoint!.LatitudeDegrees,waypoint.LongitudeDegrees,0d});
            point.Set(task,absoluteDestination);
            name.Set(task,"Commander navigation");
            setCourse.Set(task,false);setTurn.Set(task,false);toCurrent.Set(task,false);formationManeuver.Set(task,false);
            presetAttack.SetValue(task,null);
        }
        baseObject.SetValue(task,actor);reachable.SetValue(task,relative?.HoldStation!=true);
        height.Set(task,noHeightChange);setSpeed.Set(task,false);
        setEmcon.SetValue(task,false);returnToFormation.SetValue(task,false);
        completionOrder.SetValue(task,Enum.Parse(completionOrder.FieldType,"None"));completionTarget.SetValue(task,"");
        foreach (var listField in listEffects)
        {
            var list=listField.GetValue(task) as IList;
            if (list==null || list.Count>8) throw new InvalidOperationException("unexpected_native_waypoint_side_effect_list");
            list.Clear();
        }
        foreach (var effect in tupleEffects) effect.SetValue(task,Activator.CreateInstance(effect.FieldType));
        var item=new Owned {Actor=actor,Root=nativeRoot!,Task=task,ActorId=actorId,Scene=sceneGeneration,Authority=authority,PriorConnections=priorLinks,PriorTasks=priorTasks,
            Latitude=absoluteDestination==null ? 0 : Convert.ToDouble(latitude.Read(absoluteDestination),CultureInfo.InvariantCulture),
            Longitude=absoluteDestination==null ? 0 : Convert.ToDouble(longitude.Read(absoluteDestination),CultureInfo.InvariantCulture),RelativeAnchor=anchor,
            Id="navigation-"+(nextTask=checked(nextTask+1)).ToString(CultureInfo.InvariantCulture)};
        owned.Add(actorId,item);taskId=item.Id; // Record exact resource BEFORE a native call can partially admit/throw.
        try
        {
            add.Invoke(nativeRoot,new[] {task});
            if (!Present(item) || !RetainedRouteMatches(item,true)) {reason="native_task_admission_not_confirmed";return false;}
            if (platform && binding.Role==FormationControl.Follower && platformMovement!.Following(binding.Station!))
            {
                // This is the stock station override, not DetachUnit or a route clear.
                platformMovement.Maneuver(group!,actor);
                if (platformMovement.Following(binding.Station!)) {reason="native_independent_maneuver_unconfirmed";return false;}
            }
        }
        catch (Exception exception) when (!(exception is OutOfMemoryException)) {reason="native_admission_fault_cleanup_required";return false;}
        reason="native_task_admitted_not_applied";return true;
    }

    private bool TryAppendSonobuoy(Owned item,string ammo,object destination,out string taskId,out string reason)
    {
        taskId="";reason="native_sonobuoy_route_not_admitted";
        object? task;bool fault=false;
        try {task=sonobuoyWaypoint!.Append(item.Actor,ammo,destination);}
        catch (TargetInvocationException error) when (!(error.InnerException is OutOfMemoryException))
        {
            fault=true;task=null;
            // If native threw after insertion, recover only a single matching newly
            // appended task. Retain its exact identity so normal cleanup can still run.
            var links=RootConnections(item.Root);
            if (links.Count==item.PriorConnections.Length+1 && TaskAt(links,links.Count-1) is object candidate &&
                sonobuoyWaypoint!.MatchesAmmo(candidate,ammo) && ReferenceEquals(baseObject.GetValue(candidate),item.Actor) && PointMatches(point.Read(candidate),destination))
            {
                item.Task=candidate;
                if (RetainedRouteMatches(item,true)) task=candidate;
            }
        }
        if (task==null) return false;
        item.Task=task;item.Id="navigation-"+(nextTask=checked(nextTask+1)).ToString(CultureInfo.InvariantCulture);
        owned.Add(item.ActorId,item);taskId=item.Id;
        if (fault || !sonobuoyWaypoint!.MatchesAmmo(task,ammo) || !Present(item) || !RetainedRouteMatches(item,true))
        {reason="native_sonobuoy_route_admission_unconfirmed";return false;}
        reason="native_sonobuoy_route_admitted_not_deployed";return true;
    }

    internal bool TryReturnToStation(CommandEnvelope command,out string reason,out string? releasedTask)
    {
        AssertThread();releasedTask=null;reason="native_station_unavailable";
        if (!source.CommandsOwnedPlatform(command.SceneGeneration) || source.ResolveControlledActor(command.SceneGeneration,command.ActorId) is not object actor ||
            !Mobile(actor) || !platformMovement!.Ready(actor) || !(bool)controllable.Read(actor)! || !(bool)hasControl.Read(actor)! || (bool)manual.Read(actor)!) return false;
        object? group=formation.Read(actor);var binding=MovementRole(actor,group,command.SceneGeneration);
        if (binding.Role!=FormationControl.Follower) return false;
        bool returned=true;
        // Stock ReturnToFormation replaces ONLY this follower's waypoint route with the
        // station approach. That is the explicit command's effect, not generic cleanup.
        try {platformMovement.Return(group!,actor);}
        catch (TargetInvocationException) {returned=false;}
        if (owned.TryGetValue(command.ActorId,out var item) && !Present(item))
        {owned.Remove(command.ActorId);releasedTask=item.Id;}
        if (nativeRoutes.TryGetValue(command.ActorId,out var route) && PendingLegs(route).Length==0)
        {ForgetRoute(route);releasedTask=route.Id;}
        if (!returned || !platformMovement.Following(binding.Station!) || owned.ContainsKey(command.ActorId) || nativeRoutes.ContainsKey(command.ActorId))
        {reason=releasedTask==null ? "native_station_order_unconfirmed" : "native_station_order_unconfirmed_waypoint_released";return false;}
        reason=releasedTask==null ? "native_station_ordered_not_on_station" : "native_station_ordered_waypoint_released";
        return true;
    }

    private bool Matches(Owned item)
    {
        object? position=commandPosition.Read(item.Actor);
        if (item.RelativeAnchor!=null) return PointMatches(position,platformMovement!.LastRelativePosition.Read(item.Task));
        return position!=null && Math.Abs(Convert.ToDouble(latitude.Read(position),CultureInfo.InvariantCulture)-item.Latitude)<1e-8 &&
            Math.Abs(Convert.ToDouble(longitude.Read(position),CultureInfo.InvariantCulture)-item.Longitude)<1e-8;
    }
    // Legacy single-actor probes must not silently inspect an arbitrary group member.
    private string SingleOwnedActor()
    {
        if (owned.Count>1) throw new InvalidOperationException("explicit_actor_required_for_group_inspection");
        foreach (string actor in owned.Keys) return actor;
        return "";
    }
    public SurfaceNavigationStatus Inspect()=>Inspect(SingleOwnedActor());

    public string? ObserveWaypointFinish(string actorId,object nativeTask,bool arrivalVerified)
    {
        AssertThread();
        if (!owned.TryGetValue(actorId,out var item) || item.AppendedSonobuoy || !ReferenceEquals(item.Task,nativeTask)) return null;
        if (arrivalVerified) item.ArrivalObserved=true;
        return item.Id;
    }

    public SurfaceNavigationStatus Inspect(string actorId)
    {
        AssertThread();var result=new SurfaceNavigationStatus();
        if (nativeRoutes.TryGetValue(actorId,out var route)) return InspectRoute(route);
        if (!owned.TryGetValue(actorId,out var item)) return result;
        result.TaskId=item.Id;result.ActorId=item.ActorId;result.SceneGeneration=item.Scene;result.State=OwnedTaskState.Interrupted;
        var authorityState=source.InspectCleanupAuthority(item.Authority);
        if (authorityState!=NativePlayerObservationSource.CleanupAuthorityState.Invalid && IsOwnedActorDestroyed(item.Actor))
        {
            result.NativeTaskPresenceKnown=true;result.NativeTaskPresent=false;result.ReasonCode="actor_destroyed";
            return result;
        }
        if (!ReferenceEquals(source.ResolveControlledActor(item.Scene,item.ActorId),item.Actor)) {result.ReasonCode="actor_or_lifecycle_changed";return result;}
        if (!ReferenceEquals(root.Read(item.Actor),item.Root)) {result.ReasonCode="native_root_changed";return result;}
        if (!(bool)hasControl.Read(item.Actor)! || !(bool)controllable.Read(item.Actor)! || (bool)graphDestroyed.Read(item.Root)! ||
            !ReferenceEquals(rootActor.Read(item.Root),item.Actor)) {result.ReasonCode="native_actor_or_root_unavailable";return result;}
        try {result.NativeTaskPresent=Present(item);result.NativeTaskPresenceKnown=true;}
        catch (Exception exception) when (!(exception is OutOfMemoryException)) {result.ReasonCode="native_task_membership_unavailable";return result;}
        result.SonobuoyRouteFinished=item.AppendedSonobuoy && sonobuoyWaypoint!.Finished(item.Task);
        result.WaypointArrivalObserved=item.ArrivalObserved;
        result.CommandPositionMatches=Matches(item);
        result.RetainedRouteIntact=RetainedRouteMatches(item,result.NativeTaskPresent);
        result.CanCancelSafely=result.NativeTaskPresent && result.RetainedRouteIntact && CanRemoveWithoutOverwriting(item) && !item.CleanupAttempted;
        if (item.RelativeAnchor is NativePlayerObservationSource.ActorCleanupAuthority anchor)
        {
            result.RelativeAnchorUnavailable=!source.CanCleanUpOwnedActor(anchor) || !platformMovement!.IsAlive(anchor.Actor);
            if (result.NativeTaskPresent && !result.RelativeAnchorUnavailable && result.CommandPositionMatches && commandPosition.Read(item.Actor) is object destination)
                result.ActiveRelativeTarget=source.Point(destination);
        }
        if (!result.NativeTaskPresent) {result.ReasonCode="owned_task_absent_not_completion_proof";return result;}
        string nativeStatus=Convert.ToString(status.Read(item.Task),CultureInfo.InvariantCulture) ?? "";
        bool human=(bool)manual.Read(item.Actor)!;
        var state=MovementState(item.Actor);
        result.MovementOwner=human ? MovementOwner.HumanOverride : state==submarineEvasion ? MovementOwner.NativeEmergency :
            RouteController(item.Actor,source.CommandsOwnedPlatform(item.Scene),state) && courseValue.Read(course.Read(item.Actor))==null ? MovementOwner.NativeRoute : MovementOwner.Unknown;
        if (nativeStatus=="Running") {result.State=OwnedTaskState.NativeRunning;result.ReasonCode=result.CommandPositionMatches && result.MovementOwner==MovementOwner.NativeRoute ? "native_running_target_matches" : "native_running_not_actuator_proof";}
        else if (nativeStatus=="Resting") {result.State=OwnedTaskState.Admitted;result.ReasonCode="native_task_waiting";}
        else result.ReasonCode="native_task_terminal_requires_observation";
        return result;
    }

    public bool TryCancel(string taskId,out string reason)
    {
        AssertThread();
        foreach (var route in nativeRoutes.Values)
            if (route.Id==taskId) return StopRoute(route,out reason);
        foreach (var item in owned.Values)
            if (item.Id==taskId)
            {
                if (!Inspect(item.ActorId).CanCancelSafely) {reason="unsafe_or_unconfirmed_exact_cleanup";return false;}
                return CleanUp(item,out reason);
            }
        reason="foreign_or_unknown_task";return false;
    }
    private bool CleanUp(Owned item,out string reason)
    {
        var state=source.InspectCleanupAuthority(item.Authority);
        if (state!=NativePlayerObservationSource.CleanupAuthorityState.Invalid && IsOwnedActorDestroyed(item.Actor))
        {
            if (state==NativePlayerObservationSource.CleanupAuthorityState.OwnedInRegistry &&
                ReferenceEquals(root.Read(item.Actor),item.Root) && ReferenceEquals(rootActor.Read(item.Root),item.Actor) &&
                !(bool)graphDestroyed.Read(item.Root)!)
            {
                try { if (Present(item)) delete.Invoke(item.Root,new[] {item.Task}); }
                catch (Exception exception) when (!(exception is OutOfMemoryException)) {}
            }
            owned.Remove(item.ActorId);reason="actor_destroyed";return true;
        }
        if (item.CleanupAttempted || state!=NativePlayerObservationSource.CleanupAuthorityState.OwnedInRegistry || !ReferenceEquals(root.Read(item.Actor),item.Root) ||
            !ReferenceEquals(rootActor.Read(item.Root),item.Actor) || (bool)graphDestroyed.Read(item.Root)! ||
            !(bool)hasControl.Read(item.Actor)! || !(bool)controllable.Read(item.Actor)! ||
            !CanRemoveWithoutOverwriting(item)) {reason="unsafe_or_unconfirmed_exact_cleanup";return false;}
        if (!Present(item)) {owned.Remove(item.ActorId);reason="recorded_native_task_already_absent";return true;}
        if (!RetainedRouteMatches(item,true)) {reason="native_root_contains_external_work";return false;}
        int preservedRouteCount=RootConnections(item.Root).Count-1;
        object? before=commandPosition.Read(item.Actor);
        bool preserveBefore=before!=null && !Matches(item);
        item.CleanupAttempted=true; // No blind per-tick retries after partial/failed native cleanup.
        try
        {
            delete.Invoke(item.Root,new[] {item.Task});
            if (Present(item) || RootConnections(item.Root).Count!=preservedRouteCount || !RetainedRouteMatches(item,false) ||
                (preserveBefore && !PointMatches(before,commandPosition.Read(item.Actor))))
                {reason="native_cleanup_not_confirmed";return false;}
        }
        catch (Exception exception) when (!(exception is OutOfMemoryException)) {reason="native_cleanup_fault_unconfirmed";return false;}
        owned.Remove(item.ActorId);reason="exact_native_task_absence_confirmed";return true;
    }
    // Trusted lifecycle/stop path only, not a way for caller JSON to regain invalidated handles.
    // May clean a pre-retained exact resource after a contact-capture fault, but cannot mutate an
    // actor that left the original player registry/side or overwrite a newer command position.
    public bool TryStopOwned(out string reason)=>TryStopOwned(SingleOwnedActor(),out reason);
    public bool TryStopOwned(string actorId,out string reason)
    {
        AssertThread();
        if (nativeRoutes.TryGetValue(actorId,out var route)) return StopRoute(route,out reason,preserveOtherSteering:true);
        if (!owned.TryGetValue(actorId,out var item)) {reason="no_owned_native_resource";return true;}
        try {return CleanUp(item,out reason);}
        catch (Exception exception) when (!(exception is OutOfMemoryException)) {reason="native_cleanup_fault_unconfirmed";return false;}
    }
    public bool TryRetireAbsent(out string reason)=>TryRetireAbsent(SingleOwnedActor(),out reason);
    public bool TryRetireAbsent(string actorId,out string reason)
    {
        AssertThread();var inspection=Inspect(actorId);
        if (nativeRoutes.TryGetValue(actorId,out var route) && inspection.NativeTaskPresenceKnown && !inspection.NativeTaskPresent)
        {ForgetRoute(route);reason="native_route_absent";return true;}
        if (!owned.ContainsKey(actorId) || !inspection.NativeTaskPresenceKnown || inspection.NativeTaskPresent) {reason="native_task_absence_unconfirmed";return false;}
        owned.Remove(actorId);reason="native_task_absent_not_arrival_proof";return true;
    }
}
