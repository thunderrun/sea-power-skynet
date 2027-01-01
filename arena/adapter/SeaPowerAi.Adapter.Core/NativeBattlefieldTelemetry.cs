using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.Linq.Expressions;
using System.Reflection;
using System.Runtime.CompilerServices;
using SeaPowerAi.Contracts;
using Member = SeaPowerAi.Adapter.Core.NativePlayerObservationSource.Member;

namespace SeaPowerAi.Adapter.Core;

public enum NativeThreatAlert { UnderFire, Missile, Torpedo }

/// <summary>Reads the controlled force and stock contact display cues; event hooks pass facts, not log strings.</summary>
public sealed class NativeBattlefieldTelemetry
{
    private const float UnityDepthToFeet=220.47266f;
    private readonly NativePlayerObservationSource source;
    private readonly Type weapon,aircraft,helicopter,absoluteWaypoint;
    private readonly Type? torpedoType;
    private readonly Member weapons,launcher,launched,destroyed,destructionNotified,ammo,name,kind,ammoType,ammoSubtype,objectType,position,speed,formation,leaderStation,stationUnit,
        leader,following,tolerance,order,orderValue,orderTarget,alignments,alignmentTarget,blastWeapon,reportedAltitude,reportedValue,reportedEstimate,
        machine,stateName,waypointPoint,deployed,deployedValue,waypointActor,waypointPosition,waypointTolerance,subWaypoints,actorPosition,actorPositionValue,
        threateningMissile,isAirUnit,aircraftInFlight,helicopterInFlight;
    private readonly Member? weaponOnWire,weaponCanCutWire,torpCanControlDepth,torpOrderedDepth,torpOrderedDepthValue,torpHasWireSpeed,torpSpeedSetting,torpSpeedSettingValue,
        torpSpeedSettings,torpSpeedVecX,torpMaxSpeedOnWire,torpMaxDepthUnity;
    private readonly MethodInfo mapVehicle,mapType,instanceId,stationDistance,currentTarget,route,isLastWaypoint,waypointDistance;
    private readonly Func<object,double> height,heading;
    private readonly Func<float,double> toFeet;
    private readonly Func<float,object,double> toTrueHeading;
    private readonly ConditionalWeakTable<object,double[]> wireSpeedCache=new ConditionalWeakTable<object,double[]>();
    private readonly PlayerPlotSignalReader signals;
    private readonly NativeAlignmentActivity alignmentActivity;
    private readonly NativeOwnDamage damage;
    private readonly NativeOwnAircraftFuel aircraftFuel;
    private readonly NativeUnitLosses losses;
    private readonly Queue<BattlefieldEvent> events=new Queue<BattlefieldEvent>();
    private long sequence;
    public long EventSequence=>sequence;
    private bool eventHookFault;
    internal OpponentThreatWarnings? OpponentWarnings {get;}
    public Action<BattlefieldEvent>? PresentationCue {private get;set;}
    public Action<string,string>? PresentationIntercept {private get;set;}

    public NativeBattlefieldTelemetry(Assembly game,NativePlayerObservationSource source)
    {
        this.source=source;
        if(source.IsOpposing)OpponentWarnings=new OpponentThreatWarnings(source);
        Type actor=game.GetType("SeaPower.ObjectBase",true)!,side=game.GetType("SeaPower.Taskforce",true)!,vehicle=game.GetType("SeaPower.Vehicle",true)!;
        weapon=game.GetType("SeaPower.WeaponBase",true)!;
        aircraft=game.GetType("SeaPower.Aircraft",true)!;helicopter=game.GetType("SeaPower.Helicopter",true)!;
        aircraftInFlight=Bind(aircraft,"_isInFlight");helicopterInFlight=Bind(helicopter,"_isInFlight");
        weapons=Bind(side,"_taskforceWeapons");launcher=Bind(weapon,"_launchPlatform");launched=Bind(weapon,"_isLaunched");destroyed=Bind(actor,"IsDestroyed");
        destructionNotified=Bind(actor,"_externalDestructionNotified");threateningMissile=Bind(actor,"ThreateningMissile");isAirUnit=Bind(actor,"IsAirUnit");
        ammo=Bind(weapon,"_ap");name=Bind(ammo.ValueType,"_displayedName");kind=Bind(ammo.ValueType,"_displayedType");
        ammoType=Bind(ammo.ValueType,"_type");ammoSubtype=Bind(ammo.ValueType,"_subType");
        weaponOnWire=TryBind(weapon,"_onWire");weaponCanCutWire=TryBind(weapon,"CanCutWire");
        torpedoType=game.GetType("SeaPower.Torpedo",false);
        torpCanControlDepth=torpedoType!=null ? TryBind(torpedoType,"CanControlDepthOverWire") : null;
        torpOrderedDepth=torpedoType!=null ? TryBind(torpedoType,"OrderedWireDepthFeet") : null;
        torpOrderedDepthValue=torpOrderedDepth!=null ? TryBind(torpOrderedDepth.ValueType,"Value") : null;
        torpHasWireSpeed=torpedoType!=null ? TryBind(torpedoType,"HasWireSpeedControl") : null;
        torpSpeedSetting=torpedoType!=null ? TryBind(torpedoType,"SpeedSetting") : null;
        torpSpeedSettingValue=torpSpeedSetting!=null ? TryBind(torpSpeedSetting.ValueType,"Value") : null;
        torpSpeedSettings=TryBind(ammo.ValueType,"_torpedoSpeedSettings");
        torpSpeedVecX=torpSpeedSettings!=null && torpSpeedSettings.ValueType.IsGenericType ? TryBind(torpSpeedSettings.ValueType.GetGenericArguments()[0],"x") : null;
        torpMaxSpeedOnWire=TryBind(ammo.ValueType,"_maxSpeedOnWireInKnots");
        torpMaxDepthUnity=TryBind(ammo.ValueType,"_maxDepthUnity");
        objectType=Bind(actor,"_type");position=Bind(actor,"_geoPosition");speed=Bind(actor,"_velocityInKnots");
        absoluteWaypoint=game.GetType("SeaPower.GoToWaypointTask",true)!;
        waypointActor=Bind(absoluteWaypoint,"_baseObject");waypointPosition=Bind(absoluteWaypoint.BaseType!,"WaypointPosition");
        waypointTolerance=Bind(absoluteWaypoint,"Tolerance");subWaypoints=Bind(absoluteWaypoint,"_waypointsData");
        actorPosition=Bind(actor,"Position");actorPositionValue=Bind(actorPosition.ValueType,"Value");
        waypointDistance=Method(waypointPosition.ValueType,"GetDistance",waypointPosition.ValueType,typeof(bool));
        isLastWaypoint=Method(actor,"isLastWaypoint");
        mapVehicle=Method(actor,"GetMapVehicle",side);mapType=Method(vehicle,"GetMapType");instanceId=Method(weapon,"GetInstanceID");currentTarget=Method(weapon,"get_CurrentIntendedTargetObject");
        var heightMethod=Method(actor,"getHeightInMeters");
        var headingMethod=Method(actor,"getHeading");
        var actorParam=Expression.Parameter(typeof(object),"a");
        height=Expression.Lambda<Func<object,double>>(Expression.Convert(Expression.Call(Expression.Convert(actorParam,actor),heightMethod),typeof(double)),actorParam).Compile();
        heading=Expression.Lambda<Func<object,double>>(Expression.Convert(Expression.Call(Expression.Convert(actorParam,actor),headingMethod),typeof(double)),actorParam).Compile();
        formation=Bind(actor,"Formation");leader=Bind(actor,"IsFormationLeader");following=Bind(actor,"FollowingFormation");tolerance=Bind(actor,"WaypointTolerance");
        leaderStation=Bind(formation.ValueType,"LeaderStation");stationUnit=Bind(leaderStation.ValueType,"UnitObject");stationDistance=Method(formation.ValueType,"GetDistanceToStation",actor);
        order=Bind(actor,"CurrentOrder");orderValue=Bind(order.ValueType,"Value");orderTarget=Bind(orderValue.ValueType,"TargetUnit");
        alignments=Bind(actor,"_alignmentTasks");alignmentTarget=Bind(alignments.ValueType.GetGenericArguments()[0],"_targetObject");
        blastWeapon=Bind(game.GetType("SeaPower.Blastzone",true)!,"_weapon");
        deployed=Bind(game.GetType("SeaPower.Bomb",true)!,"Deployed");deployedValue=Bind(deployed.ValueType,"Value");
        reportedAltitude=Bind(vehicle,"Altitude");reportedValue=Bind(Nullable.GetUnderlyingType(reportedAltitude.ValueType)!,"Value");reportedEstimate=Bind(reportedValue.ValueType,"Estimate");
        Type utils=game.GetType("SeaPower.Utils",true)!;
        var toFeetMethod=utils.GetMethod("unityHeightToFeet",new[]{typeof(float)}) ?? throw new MissingMethodException("native_height_conversion");
        var toTrueHeadingMethod=utils.GetMethod("UnityYawToTrueHeading",new[]{typeof(float),position.ValueType}) ?? throw new MissingMethodException("native_heading_conversion");
        var fParam=Expression.Parameter(typeof(float),"f");
        var posParam=Expression.Parameter(typeof(object),"pos");
        toFeet=Expression.Lambda<Func<float,double>>(Expression.Convert(Expression.Call(toFeetMethod,fParam),typeof(double)),fParam).Compile();
        toTrueHeading=Expression.Lambda<Func<float,object,double>>(Expression.Convert(Expression.Call(toTrueHeadingMethod,fParam,Expression.Convert(posParam,position.ValueType)),typeof(double)),fParam,posParam).Compile();
        machine=Bind(actor,"StateMachine");stateName=Bind(machine.ValueType,"CurrentStateName");
        route=Method(actor,"GetAllWaypointsGeoPositions",typeof(bool));waypointPoint=Bind(route.ReturnType.GetGenericArguments()[0],"Item1");
        signals=new PlayerPlotSignalReader(game,true);
        alignmentActivity=new NativeAlignmentActivity(game);
        damage=new NativeOwnDamage(game);
        aircraftFuel=new NativeOwnAircraftFuel(game);
        losses=source.TrackUnitLosses(game,value=>{
            Enqueue(value);
            if(value.ActorId!=null)PresentationCue?.Invoke(value);
        });
    }

    private static Member Bind(Type type,string field)=>NativePlayerObservationSource.Bind(type,field);
    private static Member? TryBind(Type type,string field) {try {return Bind(type,field);} catch {return null;}}
    private static MethodInfo Method(Type type,string name,params Type[] args)=>type.GetMethod(name,BindingFlags.Public|BindingFlags.NonPublic|BindingFlags.Instance,null,args,null)
        ?? throw new MissingMethodException(type.FullName,name);
    private static double? Number(object? value)=>NativePlayerObservationSource.FiniteNumber(value);
    private static string? Display(object? text)=>text is string s && s.Length<=128 && ContractValidation.DisplayText(s) ? s : null;
    private string? Track(object? actor,object controlledSide)=>actor==null ? null : source.AdmittedTrackId(mapVehicle.Invoke(actor,new[]{controlledSide}));
    private string ShotId(object shot)=>"shot-"+Convert.ToString(instanceId.Invoke(shot,null),CultureInfo.InvariantCulture);
    public static double? NormalizeHeadingDegrees(object? value)=>Number(value) is double d ? (d%360+360)%360 : (double?)null;
    public static double? TrueHeadingDegrees(object? rawYaw,object? fix,Func<float,object,object?> convert)
        =>Number(rawYaw) is double yaw && fix!=null ? NormalizeHeadingDegrees(convert((float)yaw,fix)) : null;
    private static double? FiniteDouble(double value)=>double.IsNaN(value)||double.IsInfinity(value)?(double?)null:value;
    private double? Heading(object actor,object? fix)
    {
        if (fix==null) return null;
        double yaw=heading(actor);
        if (double.IsNaN(yaw)||double.IsInfinity(yaw)) return null;
        double deg=toTrueHeading((float)yaw,fix);
        return double.IsNaN(deg)||double.IsInfinity(deg) ? (double?)null : (deg%360+360)%360;
    }

    public static bool HasReportedHeight(string? reportedType)=>reportedType is not ("surface" or "sonobuoy");
    private string? StoreRelease(object data)=>StoreReleaseKind(ammoType.Read(data)?.ToString(),ammoSubtype.Read(data)?.ToString());
    public static string? StoreReleaseKind(string? type,string? subtype)=>StoreReleaseKind(type)??StoreReleaseKind(subtype);
    private static string? StoreReleaseKind(string? type)=>type switch {
        "Fueltank"=>"fuel_tank_jettisoned",
        "Sonobuoy"=>"sonobuoy_released",
        "Chaff" or "Flare" or "Noisemaker" or "MOSS"=>"countermeasure_released",
        "Paratrooper"=>"parachute_released",
        _=>null
    };

    public void Capture(ObservationEnvelope observation,NativeSurfaceNavigation? navigation=null)
    {
        object? side=source.ControlledSide;if (side==null) return;
        foreach (var unit in observation.OwnUnits)
        {
            object? actor=source.ResolveControlledActor(observation.SceneGeneration,unit.ActorId);if (actor==null) continue;
            // Capability projection can already have advertised actions on this observation.
            var state=unit.TacticalState??(unit.TacticalState=new UnitTacticalState());
            state.HeightMetres=FiniteDouble(height(actor));state.HeadingDegrees=Heading(actor,position.Read(actor));
            damage.Read(actor,state);
            if (unit.Kind is UnitKind.Aircraft or UnitKind.Helicopter)
            {
                state.InFlight=(bool)(helicopter.IsInstanceOfType(actor)?helicopterInFlight:aircraftInFlight).Read(actor)!;
                aircraftFuel.Capture(actor,state);
            }
            state.CanTanker=navigation?.CanTanker(actor)==true;state.CanReceiveFuel=navigation?.CanReceiveFuel(actor)==true;
            if (unit.Kind==UnitKind.Aircraft && navigation!=null)
            {
                state.Refuel=navigation.ReceiverRefuelStatus(actor);
                state.Tanker=navigation.TankerStatus(actor);
            }
            if (unit.PlatformControls?.Activity==null)
            {
                if (navigation?.IsRefueling(actor)==true) state.Activity="Refueling";
                else if (machine.Read(actor) is object controller) state.Activity=Display(stateName.Read(controller));
            }
            if (unit.PlatformControls?.Waypoints==null && unit.PlatformControls?.RouteFromQueue!=true &&
                unit.Kind is UnitKind.Aircraft or UnitKind.Helicopter or UnitKind.Submarine &&
                route.Invoke(actor,new object[]{false}) is IList nativeRoute)
            {
                var points=new List<GeoPoint>();
                for (int i=0;i<Math.Min(64,nativeRoute.Count);i++) if (nativeRoute[i]!=null && waypointPoint.Read(nativeRoute[i]) is object p) points.Add(source.Point(p));
                state.Waypoints=points.ToArray();
            }
            object? group=formation.Read(actor);
            if (group!=null) state.FormationId=source.FormationId(group);
            state.FormationMode=navigation?.FormationMode(group);
            if (group!=null && leaderStation.Read(group) is object station)
            {
                if (stationUnit.Read(station) is object lead && !(bool)destroyed.Read(lead)!) state.FormationLeaderId=source.OwnActorId(lead);
                state.IsLeader=(bool)leader.Read(actor)!;
                if (state.IsLeader==false) state.FollowingFormation=(bool)following.Read(actor)!;
                if (state.FormationLeaderId!=null)
                {
                    if (state.FollowingFormation==true && stationDistance.Invoke(group,new[]{actor}) is float distance && distance>=0)
                        state.OnStation=distance<=(float)tolerance.Read(actor)!;
                    else if (state.IsLeader==false) state.OnStation=false;
                }
            }
            // The previous offensive order can still have a target while evasion steers.
            if (unit.MovementOwner!=MovementOwner.NativeEmergency && !alignmentActivity.TryRead(actor,target=>Track(target,side),state))
            {
                object? currentOrder=orderValue.Read(order.Read(actor));
                if (currentOrder!=null) state.ActivityTargetTrackId=Track(orderTarget.Read(currentOrder),side);
                if (state.ActivityTargetTrackId==null && unit.PlatformControls?.Activity=="Aligning" && alignments.Read(actor) is IList tasks && tasks.Count>0 && tasks[0]!=null)
                    state.ActivityTargetTrackId=Track(alignmentTarget.Read(tasks[0]),side);
            }
        }
        signals.BeginCapture();
        foreach (var contact in observation.Contacts)
            if (contact.Details!=null && source.AdmittedVehicle(contact.TrackId) is object plot)
            {
                string? type=mapType.Invoke(plot,null)?.ToString();
                contact.Details.ReportedType=type switch {
                    "Air"=>"aircraft", "Helicopter"=>"helicopter", "Submarine"=>"submarine", "Surface"=>"surface",
                    "Missile"=>"missile", "Torpedo"=>"torpedo", "Biologic"=>"biologic", "AirDecoy"=>"air_decoy", "SubDecoy"=>"underwater_decoy",
                    "ActiveSonobouy" or "PassiveSonobouy"=>"sonobuoy", "Invisible" or null=>null, _=>"land"};
                contact.Details.RadarEchoSize=signals.RadarEcho(plot,source);
                if (HasReportedHeight(contact.Details.ReportedType) && reportedAltitude.Read(plot) is object estimatedHeight && reportedEstimate.Read(reportedValue.Read(estimatedHeight)) is float nativeHeight)
                    contact.Details.ReportedHeightFeet=FiniteDouble(toFeet(nativeHeight));
                else contact.Details.ReportedHeightFeet=null;
            }
        var inFlight=new List<OwnWeaponInFlight>();
        if (weapons.Read(side) is IList active)
            foreach (object? shot in active)
            {
                if (shot==null || !weapon.IsInstanceOfType(shot) || !(bool)launched.Read(shot)! || DestructionReported(shot)) continue;
                string? owner=source.OwnActorId(launcher.Read(shot));if (owner==null) continue;
                object? data=ammo.Read(shot);
                bool isMoss=data!=null && ammoType.Read(data)?.ToString()=="MOSS";
                if (data==null || (!isMoss && StoreRelease(data)!=null)) continue;
                object? target=currentTarget.Invoke(shot,null);
                object? fix=position.Read(shot);
                var entry=new OwnWeaponInFlight {ShotId=ShotId(shot),LauncherId=owner,Name=Display(name.Read(data)) ?? "Unknown weapon",
                    WeaponType=isMoss ? "MOSS" : Display(kind.Read(data)) ?? "Unknown",WeaponDomain=isMoss ? "unknown" : objectType.Read(shot)?.ToString() switch {
                        "Missile" or "ASROC"=>"missile", "Torpedo"=>"torpedo", _=>"unknown"},
                    TargetTrackId=Track(target,side),Position=fix!=null ? source.Point(fix) : null,
                    SpeedKnots=Number(speed.Read(shot)),HeadingDegrees=Heading(shot,fix),HeightMetres=FiniteDouble(height(shot))};
                if (weaponOnWire!=null && weaponOnWire.Read(shot) is true)
                {
                    entry.OnWire=true;
                    if (weaponCanCutWire!=null && weaponCanCutWire.Read(shot) is bool cut) entry.CanCutWire=cut;
                    if (torpedoType!=null && torpedoType.IsInstanceOfType(shot))
                    {
                        if (torpCanControlDepth!=null && torpCanControlDepth.Read(shot) is true)
                        {
                            entry.CanControlWireDepth=true;
                            object? ordered=torpOrderedDepth?.Read(shot);
                            if (ordered!=null && torpOrderedDepthValue!=null) ordered=torpOrderedDepthValue.Read(ordered);
                            if (Number(ordered) is double depthFt && depthFt>=0) entry.WireDepthFeet=Math.Round(depthFt);
                            if (torpMaxDepthUnity!=null && Number(torpMaxDepthUnity.Read(data)) is double maxU && maxU>0)
                                entry.WireMaxDepthFeet=Math.Round(maxU*UnityDepthToFeet);
                        }
                        if (torpHasWireSpeed!=null && torpHasWireSpeed.Read(shot) is true && torpSpeedSettings!=null && torpSpeedVecX!=null)
                        {
                            if (!wireSpeedCache.TryGetValue(data,out var cachedOpts))
                            {
                                if (torpSpeedSettings.Read(data) is IList speedList && speedList.Count>0)
                                {
                                    var opts=new List<double>(Math.Min(16,speedList.Count));
                                    for (int i=0;i<Math.Min(16,speedList.Count);i++)
                                        if (speedList[i] is object vec && Number(torpSpeedVecX.Read(vec)) is double kt && kt>0) opts.Add(Math.Round(kt));
                                    cachedOpts=opts.Count>0 ? opts.ToArray() : Array.Empty<double>();
                                }
                                else cachedOpts=Array.Empty<double>();
                                wireSpeedCache.Add(data,cachedOpts);
                            }
                            if (cachedOpts.Length>0)
                            {
                                entry.WireSpeedOptionsKnots=cachedOpts;
                                object? idxObj=torpSpeedSetting?.Read(shot);
                                if (idxObj!=null && torpSpeedSettingValue!=null) idxObj=torpSpeedSettingValue.Read(idxObj);
                                if (idxObj is int idx && idx>=0 && idx<cachedOpts.Length) entry.WireSpeedIndex=idx;
                                if (torpMaxSpeedOnWire!=null && Number(torpMaxSpeedOnWire.Read(data)) is double maxSpd && maxSpd>0)
                                    entry.WireMaxSpeedKnots=Math.Round(maxSpd);
                            }
                        }
                    }
                }
                inFlight.Add(entry);
            }
        observation.OwnWeaponsInFlight=inFlight.ToArray();observation.BattlefieldEvents=events.ToArray();
        observation.BattlefieldEventsDegraded=eventHookFault;
    }

    public void NoteEventHookFault()=>eventHookFault=true;

    public void RecordAircraftLanded(string actorId)=>Add("own_aircraft_landed",null,null,actorId,null);
    public void RecordAircraftTakeoff(string actorId,string deckId)=>Add("own_aircraft_took_off",null,null,actorId,null,deckActorId:deckId);
    public static string ThreatAlertKind(NativeThreatAlert alert,bool targetIsAircraft,bool hasLaunchPlatform,bool launcherIsAirUnit)=>alert switch
    {
        NativeThreatAlert.UnderFire=>"own_unit_under_fire",
        NativeThreatAlert.Torpedo=>"own_unit_torpedo_inbound",
        NativeThreatAlert.Missile when targetIsAircraft && hasLaunchPlatform && !launcherIsAirUnit=>"own_unit_sam_inbound",
        NativeThreatAlert.Missile=>"own_unit_missile_inbound",
        _=>throw new ArgumentOutOfRangeException(nameof(alert))
    };
    public void RecordOwnThreatAlert(object target,NativeThreatAlert alert)
    {
        if(source.CurrentOwnActorId(target) is string actor && !DestructionReported(target))
        {
            // Match Aircraft.RaiseMissileAlert's voice warning on either side.
            bool targetIsAircraft=alert==NativeThreatAlert.Missile && aircraft.IsInstanceOfType(target) && !helicopter.IsInstanceOfType(target);
            object? launchPlatform=targetIsAircraft && threateningMissile.Read(target) is object missile && !missile.Equals(null) && weapon.IsInstanceOfType(missile)
                ? launcher.Read(missile) : null;
            bool hasLauncher=launchPlatform!=null && !launchPlatform.Equals(null);
            bool launcherIsAir=hasLauncher && isAirUnit.Read(launchPlatform) is true;
            Add(ThreatAlertKind(alert,targetIsAircraft,hasLauncher,launcherIsAir),null,null,actor,null);
        }
    }

    public BattlefieldEvent? ReadWaypointFinish(object task,NativeSurfaceNavigation navigation)
    {
        // Only ordinary stock waypoints or exact companion tasks; native attack finish is not arrival.
        bool planned=navigation.IsPlannedWaypoint(task);
        if ((!planned&&task.GetType()!=absoluteWaypoint) || source.ControlledSide==null || waypointActor.Read(task) is not object actor ||
            source.OwnActorId(actor) is not string actorId || waypointPosition.Read(task) is not object destination) return null;
        object? actual=actorPositionValue.Read(actorPosition.Read(actor));
        // Ordinary OnFinished also covers native failsafe and time-to-follow expiry.
        // Only report arrival if the actual position meets the same distance test.
        bool arrived=!(planned&&navigation.IsPlannedAttack(task))&&actual!=null && Number(waypointDistance.Invoke(actual,new[]{destination,(object)true})) is double distance &&
            distance>=0 && Number((absoluteWaypoint.IsInstanceOfType(task)?waypointTolerance:tolerance).Read(absoluteWaypoint.IsInstanceOfType(task)?task:actor)) is double bound && distance<bound;
        bool final=arrived && subWaypoints.Read(task) is IList children && children.Count==0 && (bool)isLastWaypoint.Invoke(actor,null)!;
        string? ownedTask=planned?navigation.ObservePlannedWaypointFinish(task,arrived):navigation.ObserveWaypointFinish(actorId,task,arrived);
        // Capture arrival and exact task before native completion can retire it.
        return new BattlefieldEvent {Kind=planned&&navigation.PlannedAttackTriggered(task)?"attack_waypoint_triggered":
            final?"final_waypoint_reached":arrived?"waypoint_arrived":"waypoint_finished_unconfirmed",
            SimulationSeconds=source.CurrentSimulationSeconds,ActorId=actorId,TaskId=ownedTask,Waypoint=source.Point(destination)};
    }

    public void RecordWaypointFinish(BattlefieldEvent finished,object task,NativeSurfaceNavigation navigation,bool refuelOrdered)
    {
        // The native callback returned; do not infer power state, identification or landing.
        finished.WaypointActions=navigation.PlannedCompletionActions(task,refuelOrdered,finished.Kind=="attack_waypoint_triggered");
        Enqueue(finished);
    }

    private void Add(string kindName,object? shot,string? owner,string? actor,string? track,string? taskId=null,GeoPoint? waypoint=null,string? deckActorId=null)
    {
        string? weaponName=shot!=null && ammo.Read(shot) is object data ? Display(name.Read(data)) : null;
        var value=new BattlefieldEvent {Kind=kindName,SimulationSeconds=source.CurrentSimulationSeconds,
            ShotId=shot!=null ? ShotId(shot) : null,WeaponName=weaponName,LauncherId=owner,ActorId=actor,TrackId=track,TaskId=taskId,Waypoint=waypoint,DeckActorId=deckActorId};Enqueue(value);
        if(kindName is "own_unit_hit" or "own_unit_under_fire" or "own_unit_missile_inbound" or "own_unit_sam_inbound" or "own_unit_destroyed" or "weapon_launched" or
            "fuel_tank_jettisoned" or "countermeasure_released" or "own_aircraft_took_off" or "own_aircraft_landed" or "sonobuoy_deployed")PresentationCue?.Invoke(value);
    }
    private void Enqueue(BattlefieldEvent value)
    {
        if(events.Count==64)events.Dequeue();value.Sequence=++sequence;events.Enqueue(value);
    }

    public void RecordLaunch(object side,object shot)
    {
        if (!ReferenceEquals(source.ControlledSide,side) || !(bool)launched.Read(shot)!) return;
        string? owner=source.OwnActorId(launcher.Read(shot));if (owner==null) return;
        string? store=ammo.Read(shot) is object data?StoreRelease(data):null;
        Add(store??"weapon_launched",shot,owner,null,store==null?Track(currentTarget.Invoke(shot,null),side):null);
    }

    public void RecordOwnBlastHit(object blast,object target)
    {
        if(source.CurrentOwnActorId(target) is not string victim)return;
        object? shot=blastWeapon.Read(blast);
        string? owner=shot!=null && launcher.Read(shot) is object launchActor ? source.CurrentOwnActorId(launchActor) : null;
        Add("own_unit_hit",owner!=null ? shot : null,owner,victim,null);
    }

    public void RecordHit(object shooterSide,object shot,object target,bool includeOwnVictim)
    {
        object? side=source.ControlledSide;if (side==null) return;
        string? victim=source.OwnActorId(target);
        string? owner=ReferenceEquals(shooterSide,side) ? source.OwnActorId(launcher.Read(shot)) : null;
        if (victim!=null) {if(includeOwnVictim) Add("own_unit_hit",owner!=null ? shot : null,owner,victim,null);}
        else if (owner!=null) Add("weapon_hit",shot,owner,null,Track(target,side));
    }

    public void RecordOwnedWeaponOutcome(string outcome,object side,object shot)
    {
        if (!ReferenceEquals(source.ControlledSide,side) || !weapon.IsInstanceOfType(shot)) return;
        // The native report is attributed to the weapon's side. Do not query or expose the interceptor.
        string id=ShotId(shot);
        foreach (var e in events) if (e.ShotId==id && e.Kind==outcome) return;
        Add(outcome,shot,source.OwnActorId(launcher.Read(shot)),null,null);
    }

    public bool SonobuoyDeployed(object shot)=>(bool)deployedValue.Read(deployed.Read(shot))!;

    public void RecordSonobuoyDeployment(object shot)
    {
        if (source.ControlledSide!=null && source.OwnActorId(launcher.Read(shot)) is string owner && SonobuoyDeployed(shot))
            Add("sonobuoy_deployed",shot,owner,null,null);
    }

    public bool DestructionReported(object target)=>(bool)destroyed.Read(target)! || (bool)destructionNotified.Read(target)!;

    public void RecordIntercept(object blast,object target)
    {
        object? side=source.ControlledSide;object? shot=blastWeapon.Read(blast);
        if (side==null || shot==null || !DestructionReported(target)) return;
        string? owner=source.OwnActorId(launcher.Read(shot));if (owner==null) return;
        string? track=Track(target,side);
        Add("weapon_hit",shot,owner,null,track);
        if(track!=null)PresentationIntercept?.Invoke(owner,track);
    }

    public object? CinemaWeapon(string id)
    {
        if(source.ControlledSide is not object side||weapons.Read(side) is not IList list)return null;
        for(int i=0;i<Math.Min(256,list.Count);i++)if(list[i] is object shot&&weapon.IsInstanceOfType(shot)&&ShotId(shot)==id&&(bool)launched.Read(shot)!&&!DestructionReported(shot)&&launcher.Read(shot) is object actor&&source.CurrentOwnActorId(actor)!=null)return shot;
        return null;
    }

    public void RecordDestruction(object target)=>losses.Observe(target);
}
