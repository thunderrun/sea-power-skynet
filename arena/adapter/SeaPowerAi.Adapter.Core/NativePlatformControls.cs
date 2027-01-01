using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.Reflection;
using SeaPowerAi.Contracts;
using Member = SeaPowerAi.Adapter.Core.NativePlayerObservationSource.Member;

namespace SeaPowerAi.Adapter.Core;

/// <summary>Owned native controls, without selected objects or tactical permission rules.</summary>
public sealed class NativePlatformControls
{
    // Sea Power's native towed-system deploy check converts these stored values before comparing them to knots.
    private const float TowedDeploySpeedToKnots=130.6266f;
    private readonly NativePlayerObservationSource source;
    private readonly Member parameters,sensors,speed,commandSpeed,maximumSpeed,emcon,on,label,text,boolValue,weaponStatus,vesselParameters,telegraphSpeeds,previousTelegraph;
    private readonly Member controllable,hasControl,destroyed,towedSonars,towedSystems,isDecoySystem,towedDecoy,isTowed,parentTowed,towedState,minimumDeploySpeed,maximumDeploySpeed,searchBelowLayer;
    private readonly MethodInfo deployConditions;
    private readonly MethodInfo? towedSpeedOk,towedAltOk,tooShallow,surfacedSub,subNearBottom,subBelowPeriscope,envExists;
    private readonly PropertyInfo? envInstance,envSeaState;
    private readonly Member? isSubMast,associatedTargets,subParameters,subTelegraphSpeeds,subSurfaceCoefficient,subSubmerged,subSubmergedValue;
    private readonly Type? madSensor;
    private readonly Member? isTowedMad,canDeployTowedMad,madAtDeployAltitude,towedMadMinSpeed,towedMadMaxSpeed,actorVelocityUnity,sensorAllowTurnOn;
    private readonly MethodInfo? retractTowedMad;
    private readonly Member sideWeapons,weaponLauncher,weaponLaunched;
    private readonly Member? weaponOnWire,weaponCanCutWire,weaponAmmo,torpSpeedSettings,torpCanControlDepth,torpHasWireSpeed;
    private readonly MethodInfo? weaponInstanceId,weaponCommandCutWire,torpOrderWireDepth,torpSetWireSpeed;
    private readonly NativeSensorModes sensorModes;
    private readonly NativeRadarRoles radarRoles;
    private readonly MethodInfo knots,setSpeed,setTelegraph,setEmcon,enable,disable,setWeaponStatus,overrideRelation,readRelation;
    private readonly Type landUnit,aircraft,helicopter,submarine,decoySystem,sonarSensor,weaponBase;
    private readonly Type? torpedoType;
    private readonly Member aircraftInFlight,helicopterInFlight;
    private readonly Member visualSensors,ecmSystems,currentOrder,orderValue,orderType,orderTarget,contactTarget;
    private readonly ConstructorInfo makePoint,jamAtPoint;
    private readonly MethodInfo setOrderValue,mapVehicle;
    private readonly MethodInfo? setOrder;
    private readonly object identify;
    private readonly Member ecm,inoperable,ecmParams,ecmType;
    private readonly object noOrder;
    private readonly MethodInfo ceaseJamming;
    private readonly Member pointTargeted,jamTarget;
    public NativeCompanionOrders? Companion {get;set;}
    public NativePlatformControls(Assembly game,NativePlayerObservationSource source)
    {
        this.source=source;
        Type actor=game.GetType("SeaPower.ObjectBase",true)!,request=game.GetType("SeaPower.SpeedRequest",true)!,sensor=game.GetType("SeaPower.SensorSystem",true)!,system=game.GetType("SeaPower.BaseSystem",true)!;
        parameters=Bind(actor,"_obp");sensors=Bind(parameters.ValueType,"_sensorSystems");
        controllable=Bind(actor,"IsControllable");hasControl=Bind(actor,"HasControl");destroyed=Bind(actor,"IsDestroyed");
        towedSonars=Bind(parameters.ValueType,"_towedSonarSystems");towedSystems=Bind(parameters.ValueType,"_towedSystems");
        isTowed=Bind(sensor,"IsTowedSensor");parentTowed=Bind(sensor,"_parentTowedSystem");searchBelowLayer=Bind(sensor,"SearchBelowLayer");
        towedState=Bind(parentTowed.ValueType,"TowedSystemState");isDecoySystem=Bind(parentTowed.ValueType,"_isDecoySystem");towedDecoy=Bind(parentTowed.ValueType,"_towedDecoy");
        decoySystem=game.GetType("SeaPower.DecoySystem",true)!;sonarSensor=game.GetType("SeaPower.SensorSystemSonar",true)!;
        deployConditions=system.GetMethod("getTowedSystemDeployConditions",BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic,null,Type.EmptyTypes,null)
            ?? throw new MissingMethodException("fitted_sensor_deploy_conditions");
        minimumDeploySpeed=Bind(deployConditions.ReturnType,"_minTowedSystemDeploySpeed");maximumDeploySpeed=Bind(deployConditions.ReturnType,"_maxTowedSystemDeploySpeed");
        sensorModes=new NativeSensorModes(game);
        radarRoles=new NativeRadarRoles(game,actor,parameters.ValueType);
        vesselParameters=Bind(game.GetType("SeaPower.Vessel",true)!,"VP");telegraphSpeeds=Bind(vesselParameters.ValueType,"_telegraphVelocities");previousTelegraph=Bind(actor,"_previousTelegraphSetting");
        speed=Bind(actor,"Speed");commandSpeed=Bind(speed.ValueType,"CommandSpeedInKnots");maximumSpeed=Bind(actor,"MaxForwardSpeedInKnots");
        emcon=Bind(actor,"Emcon");boolValue=Bind(emcon.ValueType,"Value");weaponStatus=Bind(actor,"_weaponStatus");
        setWeaponStatus=actor.GetMethod("SetWeaponStatus",new[]{weaponStatus.ValueType,typeof(bool)}) ?? throw new MissingMethodException("native_weapon_posture");
        on=Bind(system,"IsOn");label=Bind(system,"DisplayName");text=Bind(label.ValueType,"Value");
        knots=request.GetMethod("Knots",new[]{typeof(float)})!;
        setSpeed=actor.GetMethod("SetSpeedCommand",new[]{request.MakeByRefType()})!;
        setTelegraph=actor.GetMethod("setTelegraph",new[]{typeof(int)})!;
        setEmcon=actor.GetMethod("setEMCON",new[]{typeof(bool),typeof(bool)})!;
        enable=sensor.GetMethod("Enable",new[]{typeof(bool),typeof(bool)})!;disable=sensor.GetMethod("Disable",new[]{typeof(bool)})!;
        if (knots==null || setSpeed==null || setTelegraph==null || setEmcon==null || enable==null || disable==null) throw new MissingMethodException("platform_controls");
        landUnit=game.GetType("SeaPower.LandUnit",true)!;
        aircraft=game.GetType("SeaPower.Aircraft",true)!;helicopter=game.GetType("SeaPower.Helicopter",true)!;
        submarine=game.GetType("SeaPower.Submarine",true)!;
        aircraftInFlight=Bind(aircraft,"_isInFlight");helicopterInFlight=Bind(helicopter,"_isInFlight");
        subParameters=TryBind(submarine,"SP");
        if (subParameters!=null)
        {
            subTelegraphSpeeds=TryBind(subParameters.ValueType,"_telegraphVelocities");
            subSurfaceCoefficient=TryBind(subParameters.ValueType,"_surfaceCoefficient");
        }
        subSubmerged=TryBind(submarine,"IsSubmerged");
        if (subSubmerged!=null) subSubmergedValue=TryBind(subSubmerged.ValueType,"Value");
        subBelowPeriscope=submarine.GetMethod("isBelowPeriscopeDepth",BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic,null,Type.EmptyTypes,null);
        towedSpeedOk=system.GetMethod("isTowedSystemSpeedWithinDeployConditions",BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic,null,new[]{actor},null);
        towedAltOk=system.GetMethod("isTowedSystemAltitudeWithinDeployConditions",BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic,null,new[]{actor},null);
        tooShallow=system.GetMethod("itIsTooShallow",BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic,null,new[]{actor},null);
        surfacedSub=system.GetMethod("isSurfacedSubmarine",BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic,null,new[]{actor},null);
        subNearBottom=system.GetMethod("isSubmarineNearBottom",BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic,null,new[]{actor},null);
        madSensor=game.GetType("SeaPower.SensorSystemMAD",false);
        if (madSensor!=null)
        {
            isTowedMad=TryBind(madSensor,"IsTowedMAD");
            canDeployTowedMad=TryBind(madSensor,"CanDeployTowedMAD");
            madAtDeployAltitude=TryBind(madSensor,"IsAtDeploymentAltitude");
            towedMadMinSpeed=TryBind(madSensor,"_towedMadMinDeploySpeed");
            towedMadMaxSpeed=TryBind(madSensor,"_towedMadMaxDeploySpeed");
            actorVelocityUnity=TryBind(actor,"_velocityInUnity");
            sensorAllowTurnOn=TryBind(sensor,"_allowTurnOn");
            retractTowedMad=madSensor.GetMethod("RetractTowedMAD",BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic,null,Type.EmptyTypes,null);
        }
        isSubMast=TryBind(system,"_isSubmarineMast");
        associatedTargets=TryBind(sensor,"_associatedTargets");
        var envType=game.GetType("SeaPower.Environment",false);
        var singletonType=game.GetType("SeaPower.Singleton`1",false);
        if (envType!=null && singletonType!=null)
        {
            var envSingleton=singletonType.MakeGenericType(envType);
            envExists=envSingleton.GetMethod("InstanceExists",BindingFlags.Public|BindingFlags.NonPublic|BindingFlags.Static,null,new[]{typeof(bool)},null);
            envInstance=envSingleton.GetProperty("Instance",BindingFlags.Public|BindingFlags.NonPublic|BindingFlags.Static);
            envSeaState=envType.GetProperty("SeaState",BindingFlags.Public|BindingFlags.NonPublic|BindingFlags.Instance);
        }
        visualSensors=Bind(parameters.ValueType,"_visualSensors");ecmSystems=Bind(parameters.ValueType,"_ecmSystems");
        Type jammer=ecmSystems.ValueType.GetGenericArguments()[0];inoperable=Bind(system,"Inoperable");
        ecm=Bind(jammer,"_ecm");ecmParams=Bind(ecm.ValueType,"_ep");ecmType=Bind(ecmParams.ValueType,"_type");
        pointTargeted=Bind(jammer,"_geoPositionTargeted");jamTarget=Bind(jammer,"_associatedTarget");
        currentOrder=Bind(actor,"CurrentOrder");orderValue=Bind(currentOrder.ValueType,"Value");orderType=Bind(orderValue.ValueType,"OrderType");orderTarget=Bind(orderValue.ValueType,"TargetUnit");
        Type plot=game.GetType("SeaPower.Vehicle",true)!,side=game.GetType("SeaPower.Taskforce",true)!;
        sideWeapons=Bind(side,"_taskforceWeapons");
        weaponBase=game.GetType("SeaPower.WeaponBase",true)!;
        weaponLauncher=Bind(weaponBase,"_launchPlatform");weaponLaunched=Bind(weaponBase,"_isLaunched");
        weaponOnWire=TryBind(weaponBase,"_onWire");weaponCanCutWire=TryBind(weaponBase,"CanCutWire");weaponAmmo=TryBind(weaponBase,"_ap");
        weaponInstanceId=weaponBase.GetMethod("GetInstanceID",BindingFlags.Public|BindingFlags.NonPublic|BindingFlags.Instance,null,Type.EmptyTypes,null);
        weaponCommandCutWire=weaponBase.GetMethod("CommandCutWire",BindingFlags.Public|BindingFlags.NonPublic|BindingFlags.Instance,null,Type.EmptyTypes,null);
        torpedoType=game.GetType("SeaPower.Torpedo",false);
        torpSpeedSettings=weaponAmmo!=null ? TryBind(weaponAmmo.ValueType,"_torpedoSpeedSettings") : null;
        torpCanControlDepth=torpedoType!=null ? TryBind(torpedoType,"CanControlDepthOverWire") : null;
        torpHasWireSpeed=torpedoType!=null ? TryBind(torpedoType,"HasWireSpeedControl") : null;
        torpOrderWireDepth=torpedoType?.GetMethod("OrderWireDepth",BindingFlags.Public|BindingFlags.NonPublic|BindingFlags.Instance,null,new[]{typeof(float)},null);
        torpSetWireSpeed=torpedoType?.GetMethod("SetWireSpeedSetting",BindingFlags.Public|BindingFlags.NonPublic|BindingFlags.Instance,null,new[]{typeof(int)},null);
        mapVehicle=actor.GetMethod("GetMapVehicle",BindingFlags.Public|BindingFlags.NonPublic|BindingFlags.Instance,null,new[]{side},null) ?? throw new MissingMethodException("native_map_vehicle");
        contactTarget=Bind(plot,"Object");identify=Enum.Parse(orderType.ValueType,"Identify");
        noOrder=Enum.Parse(orderType.ValueType,"None");
        readRelation=plot.GetMethod("CurrentRelationship",Type.EmptyTypes) ?? throw new MissingMethodException("native_plot_relationship");
        overrideRelation=plot.GetMethod("OverrideRelationship",new[]{readRelation.ReturnType}) ?? throw new MissingMethodException("native_mark_contact");
        Type geo=game.GetType("SeaPower.GeoPosition",true)!;
        makePoint=geo.GetConstructor(new[]{typeof(double),typeof(double),typeof(double)}) ?? throw new MissingMethodException("platform_geo_point");
        jamAtPoint=game.GetType("SeaPower.JamTask",true)!.GetConstructor(new[]{actor,actor,geo,typeof(bool),typeof(bool)}) ?? throw new MissingMethodException("native_jam_point");
        setOrderValue=orderValue.ValueType.GetMethod("SetOrderValue",new[]{orderType.ValueType,actor,geo}) ?? throw new MissingMethodException("native_order_value");
        setOrder=orderValue.ValueType.GetMethod("setOrder",BindingFlags.Public|BindingFlags.NonPublic|BindingFlags.Instance,null,new[]{orderType.ValueType,actor,geo,typeof(bool)},null);
        // This is the per-emitter method called by the stock unit-wide stop.
        ceaseJamming=ecm.ValueType.GetMethod("ceaseOffensiveJam",BindingFlags.Public|BindingFlags.NonPublic|BindingFlags.Instance,null,Type.EmptyTypes,null) ?? throw new MissingMethodException("native_cancel_jamming");
    }
    private static Member Bind(Type type,string name)=>NativePlayerObservationSource.Bind(type,name);
    private static Member? TryBind(Type type,string name) {try {return Bind(type,name);} catch {return null;}}
    private bool IsTowedDeployment(object device)=>(bool)isTowed.Read(device)! || decoySystem.IsInstanceOfType(device) || IsTowedMadDevice(device);
    private bool IsTowedMadDevice(object device)=>madSensor!=null && isTowedMad!=null && madSensor.IsInstanceOfType(device) && isTowedMad.Read(device) is true;
    private void DisableSensor(object device)
    {
        if (IsTowedMadDevice(device) && retractTowedMad!=null) retractTowedMad.Invoke(device,null);
        else disable.Invoke(device,new object[]{false});
    }
    private bool HasTowedSearchDepth(object device)=>(bool)isTowed.Read(device)! && sonarSensor.IsInstanceOfType(device);
    private bool ApplyWireTorpedo(object actor,CommandEnvelope command,out string reason)
    {
        reason="wire_torpedo_unavailable";
        if (source.ControlledSide is not object side || sideWeapons.Read(side) is not IList active || weaponInstanceId==null || weaponOnWire==null) return false;
        object? shot=null;
        foreach (object? item in active)
        {
            if (item==null || !weaponBase.IsInstanceOfType(item) || !(bool)weaponLaunched.Read(item)! || (bool)destroyed.Read(item)!) continue;
            if (!ReferenceEquals(weaponLauncher.Read(item),actor)) continue;
            if ("shot-"+Convert.ToString(weaponInstanceId.Invoke(item,null),CultureInfo.InvariantCulture)==command.ShotId) {shot=item;break;}
        }
        if (shot==null) {reason="wire_torpedo_not_found";return false;}
        if (!(bool)weaponOnWire.Read(shot)!) {reason="torpedo_not_on_wire";return false;}
        if (command.WireDepthFeet!=null && (torpedoType==null || !torpedoType.IsInstanceOfType(shot) || torpCanControlDepth==null || !(bool)torpCanControlDepth.Read(shot)! || torpOrderWireDepth==null))
        {reason="wire_depth_control_unavailable";return false;}
        if (command.WireSpeedIndex!=null)
        {
            if (torpedoType==null || !torpedoType.IsInstanceOfType(shot) || torpHasWireSpeed==null || !(bool)torpHasWireSpeed.Read(shot)! || torpSetWireSpeed==null ||
                weaponAmmo?.Read(shot) is not object ap || torpSpeedSettings?.Read(ap) is not IList speeds || command.WireSpeedIndex<0 || command.WireSpeedIndex>=speeds.Count)
            {reason="wire_speed_control_unavailable";return false;}
        }
        if (command.CutWire==true && (weaponCanCutWire==null || !(bool)weaponCanCutWire.Read(shot)! || weaponCommandCutWire==null))
        {reason="wire_cut_unavailable";return false;}
        if (command.WireDepthFeet!=null) torpOrderWireDepth!.Invoke(shot,new object[]{(float)command.WireDepthFeet.Value});
        if (command.WireSpeedIndex!=null) torpSetWireSpeed!.Invoke(shot,new object[]{command.WireSpeedIndex.Value});
        if (command.CutWire==true) weaponCommandCutWire!.Invoke(shot,null);
        reason="native_wire_torpedo_ordered_check_observation";
        return true;
    }
    private string? SensorEnableBlockReason(object actor,object device)
    {
        if (IsTowedMadDevice(device))
        {
            if (madAtDeployAltitude!=null && madAtDeployAltitude.Read(device) is false) return "towed_altitude_out_of_range";
            if (sensorAllowTurnOn!=null && sensorAllowTurnOn.Read(device) is false) return "sensor_unavailable";
            if (towedMadMinSpeed!=null && towedMadMaxSpeed!=null && actorVelocityUnity!=null &&
                NativePlayerObservationSource.FiniteNumber(towedMadMinSpeed.Read(device)) is double minV &&
                NativePlayerObservationSource.FiniteNumber(towedMadMaxSpeed.Read(device)) is double maxV &&
                NativePlayerObservationSource.FiniteNumber(actorVelocityUnity.Read(actor)) is double curV &&
                (curV<minV || curV>maxV))
                return "towed_speed_out_of_range";
            if (canDeployTowedMad!=null && canDeployTowedMad.Read(device) is false) return "sensor_unavailable";
            return null;
        }
        if (IsTowedDeployment(device))
        {
            if (towedSpeedOk!=null && towedSpeedOk.Invoke(device,new[]{actor}) is false) return "towed_speed_out_of_range";
            if (towedAltOk!=null && towedAltOk.Invoke(device,new[]{actor}) is false) return "towed_altitude_out_of_range";
            if (tooShallow!=null && tooShallow.Invoke(device,new[]{actor}) is true) return "water_too_shallow";
            if (surfacedSub!=null && surfacedSub.Invoke(device,new[]{actor}) is true) return "submarine_surfaced";
            if (subNearBottom!=null && subNearBottom.Invoke(device,new[]{actor}) is true) return "submarine_near_bottom";
        }
        if (submarine.IsInstanceOfType(actor) && subSubmerged!=null && subSubmergedValue!=null &&
            subSubmerged.Read(actor) is object submergedState && subSubmergedValue.Read(submergedState) is true &&
            isSubMast!=null && isSubMast.Read(device) is true)
        {
            if (subBelowPeriscope!=null && subBelowPeriscope.Invoke(actor,null) is true) return "submarine_below_periscope_depth";
            if (envExists!=null && envInstance!=null && envSeaState!=null && envExists.Invoke(null,new object[]{false}) is true &&
                envInstance.GetValue(null) is object env && envSeaState.GetValue(env) is int seaState && seaState>5)
                return "sea_state_too_high";
        }
        return null;
    }
    private object? Actor(long scene,string actor)
    {
        if (source.SurfaceEngagementMode!=NativeSurfaceEngagement.PlatformMode || !source.CommandsSurfaceActor(scene,actor) ||
            source.ResolveControlledActor(scene,actor) is not object value || (bool)destroyed.Read(value)! ||
            !(bool)controllable.Read(value)! || !(bool)hasControl.Read(value)!) return null;
        return (source.CommandsOwnedPlatform(scene) ? source.Kind(value)!=UnitKind.Unknown : source.IsSurfaceShip(value)) ? value : null;
    }
    private IEnumerable<(string Id,object Device)> Sensors(object actor)
    {
        object? p=parameters.Read(actor);if (p==null) yield break;
        var seen=new HashSet<object>(NativePlayerObservationSource.IdentityComparer.Instance);
        foreach (var (member,prefix) in new[]{(sensors,"sensor-"),(towedSonars,"sensor-tow-")})
        {
            if (member.Read(p) is not IList list) continue;
            for (int i=0;i<Math.Min(64,list.Count) && seen.Count<64;i++)
                if (list[i] is object system && seen.Add(system)) yield return (prefix+i,system);
        }
        if (towedSystems.Read(p) is IList towedList)
        {
            int decoyIndex=0;
            for (int i=0;i<Math.Min(64,towedList.Count) && seen.Count<64;i++)
            {
                if (towedList[i] is not object tow || !(bool)isDecoySystem.Read(tow)!) continue;
                if (towedDecoy.Read(tow) is object decoy && seen.Add(decoy))
                    yield return ("decoy-tow-"+(decoyIndex++),decoy);
            }
        }
    }
    private PlatformSetting SensorSetting(string id,object device)
    {
        bool isDecoy=decoySystem.IsInstanceOfType(device);
        string? name=label.Read(device) is object display ? text.Read(display) as string : null;
        object? tow=parentTowed.Read(device);
        if (!ContractValidation.DisplayText(name) && tow!=null && label.Read(tow) is object towDisplay)
            name=text.Read(towDisplay) as string;
        bool powered=on.Read(device) is object power && (bool)boolValue.Read(power)!;
        bool deployment=IsTowedDeployment(device);
        bool operable=Operable(device) && !radarRoles.IsRadar(device);
        var setting=new PlatformSetting {SettingId=id,Label=ContractValidation.DisplayText(name) ? name! : isDecoy ? "Towed decoy" : "Sensor",
            Value=powered ? "on" : "off",Choices=operable ? deployment ? new[]{"deploy","retract"} : new[]{"on","off"} : Array.Empty<string>()};
        if (!deployment) return setting;
        setting.Powered=powered;
        object? state=tow!=null ? towedState.Read(tow) : null;
        setting.Value=state is Enum value && Enum.IsDefined(value.GetType(),value) ? value.ToString().ToLowerInvariant()
            : IsTowedMadDevice(device) ? (powered ? "systemdeployed" : "systemretracted") : "unknown";
        if (IsTowedMadDevice(device) && towedMadMinSpeed!=null && towedMadMaxSpeed!=null &&
            NativePlayerObservationSource.FiniteNumber(towedMadMinSpeed.Read(device)) is double madMin && madMin>=0 &&
            NativePlayerObservationSource.FiniteNumber(towedMadMaxSpeed.Read(device)) is double madMax && madMax>=madMin)
        {
            setting.MinimumDeployKnots=Math.Round((float)madMin*TowedDeploySpeedToKnots);
            setting.MaximumDeployKnots=Math.Round((float)madMax*TowedDeploySpeedToKnots);
            return setting;
        }
        if (deployConditions.Invoke(device,null) is object limits &&
            NativePlayerObservationSource.FiniteNumber(minimumDeploySpeed.Read(limits)) is double minimum && minimum>=0 &&
            NativePlayerObservationSource.FiniteNumber(maximumDeploySpeed.Read(limits)) is double maximum && maximum>=minimum)
        {
            setting.MinimumDeployKnots=Math.Round((float)minimum*TowedDeploySpeedToKnots);
            setting.MaximumDeployKnots=Math.Round((float)maximum*TowedDeploySpeedToKnots);
        }
        return setting;
    }
    private bool Powered(object device)=>on.Read(device) is object power && (bool)boolValue.Read(power)!;
    private bool Operable(object device)=>inoperable.Read(device) is object condition && !(bool)boolValue.Read(condition)!;
    private const string SensorGroupPrefix="sensor-group-", ActiveSonarGroup="sensor-group-active-sonar";

    // Unknown device types retain their explicit control instead of being swept into an unrelated switch.
    private (string Id,string Label)? PowerGroup(object device)
    {
        if (IsTowedDeployment(device)) return null; // Physical deployment is not a power group.
        return device.GetType().Name switch
        {
            "SensorSystemSonar"=>("sonar","Sonar power"),
            "SensorSystemESM"=>("esm","ESM"),
            "SensorSystemECM"=>("ecm","ECM power"),
            "SensorSystemVisual"=>("optics","Optics"),
            "SensorSystemMAD"=>("mad","Magnetic anomaly detection"),
            "SensorSystemLaserDesignator"=>("laser","Laser designator power"),
            "SensorSystemRadar"=>("other-radar","Other radars"),
            _=>null
        };
    }

    private void ProjectSensorSettings(object actor,List<PlatformSetting> settings)
    {
        var groups=new Dictionary<string,(string Label,int On,int Total,bool Writable)>(StringComparer.Ordinal);
        var details=new List<PlatformSetting>();
        object? fitted=parameters.Read(actor);
        void Tally(string id,string label,bool active,bool writable)
        {
            groups.TryGetValue(id,out var prior);
            groups[id]=(label,prior.On+(active ? 1 : 0),prior.Total+1,prior.Writable || writable);
        }
        foreach (var (id,device) in Sensors(actor))
        {
            var sensor=SensorSetting(id,device);details.Add(sensor);
            var mode=sensorModes.SonarMode(sensor,device,Powered(device));if (mode!=null) details.Add(mode);
            if (HasTowedSearchDepth(device) && searchBelowLayer.Read(device) is object depthProp)
            {
                string depthLabel=sensor.Label+" search depth";
                details.Add(new PlatformSetting {SettingId="depth-"+id,Label=ContractValidation.DisplayText(depthLabel) ? depthLabel : "Towed sonar search depth",
                    Value=(bool)boolValue.Read(depthProp)! ? "below_layer" : "above_layer",
                    Choices=Operable(device) ? new[]{"above_layer","below_layer"} : Array.Empty<string>()});
            }
            if (PowerGroup(device) is not { } group) continue;
            sensor.CoveredBySensorGroup=true;
            if (!radarRoles.IsRadar(device) || !radarRoles.IsSearchRadar(fitted,device))
                Tally(SensorGroupPrefix+group.Id,group.Label,sensor.Value=="on",sensor.Choices.Length>0);
            if (sensorModes.ActiveSonar(device) is bool active)
            {
                if (mode!=null) mode.CoveredBySensorGroup=true;
                Tally(ActiveSonarGroup,"Active sonar",sensor.Value=="on" && active,mode?.Choices.Length>0);
            }
        }
        foreach (var entry in groups)
        {
            var group=entry.Value;
            settings.Add(new PlatformSetting {SettingId=entry.Key,Label=group.Label,Value=group.On==0 ? "off" : group.On==group.Total ? "on" : "mixed",
                Choices=group.Writable ? new[]{"on","off"} : Array.Empty<string>()});
        }
        // Keep useful deployable/exception rows ahead of diagnostics if we reach the existing wire bound.
        foreach (bool covered in new[]{false,true})
            foreach (var detail in details)
                if (settings.Count<66 && detail.CoveredBySensorGroup==covered) settings.Add(detail);
    }

    private bool ApplySensorGroup(object actor,string id,string? value,out string? blocked)
    {
        blocked=null;
        if (value!="on" && value!="off") return false;
        bool applied=false;
        foreach (var (_,device) in Sensors(actor))
        {
            if (!Operable(device) || PowerGroup(device) is not { } group || radarRoles.IsRadar(device)) continue;
            if (id==ActiveSonarGroup)
                applied|=sensorModes.TrySetSonarMode(device,Powered(device),value=="on" ? "active" : "passive");
            else if (id==SensorGroupPrefix+group.Id)
            {
                if (value=="on")
                {
                    if (SensorEnableBlockReason(actor,device) is string reason) {blocked??=reason;continue;}
                    enable.Invoke(device,new object[]{false,false});
                }
                else DisableSensor(device);
                applied=true;
            }
        }
        return applied;
    }
    private bool CanMoveForVisualId(object actor)=>!landUnit.IsInstanceOfType(actor) &&
        (helicopter.IsInstanceOfType(actor) ? (bool)helicopterInFlight.Read(actor)! :
         aircraft.IsInstanceOfType(actor) ? (bool)aircraftInFlight.Read(actor)! : true);
    private object? Order(object actor)=>currentOrder.Read(actor) is object order ? orderValue.Read(order) : null;
    private bool HasVisualOrder(object actor)=>Order(actor) is object order && Equals(orderType.Read(order),identify);
    private bool CanIdentify(object actor,object? order)=>order!=null && CanMoveForVisualId(actor) &&
        orderType.Read(order) is object type && (Equals(type,noOrder)||Equals(type,identify)) &&
        parameters.Read(actor) is object p && visualSensors.Read(p) is IList visual && visual.Count>0;
    private void ApplyOrder(object order,object kind,object? target,object position)
    {
        if (setOrder!=null) setOrder.Invoke(order,new[]{kind,target,position,(object)false});
        else setOrderValue.Invoke(order,new[]{kind,target,position});
    }
    private IList? Emitters(object actor)=>parameters.Read(actor) is object p ? ecmSystems.Read(p) as IList : null;
    private object? OffensiveController(object emitter)=>ecm.Read(emitter) is object controller && ecmParams.Read(controller) is object config &&
        Convert.ToInt32(ecmType.Read(config),CultureInfo.InvariantCulture) is 1 or 2 ? controller : null;
    private bool CanJam(object actor)
    {
        if (Emitters(actor) is IList emitters) foreach (object? emitter in emitters)
            if (emitter!=null && Powered(emitter) && Operable(emitter) && OffensiveController(emitter)!=null) return true;
        return false;
    }
    private bool IsJamming(object emitter)=>(bool)pointTargeted.Read(emitter)! || jamTarget.Read(emitter)!=null;
    private bool CheckActiveJams(object actor,bool stop=false)
    {
        if (Emitters(actor) is not IList emitters) return false;
        bool matched=false;
        foreach (object? emitter in emitters)
        {
            if (emitter==null || !IsJamming(emitter) || OffensiveController(emitter) is not object controller) continue;
            matched=true;
            if (!stop) return true;
            ceaseJamming.Invoke(controller,null);
        }
        return matched;
    }
    private bool AlreadyJammingTarget(object actor,object target)
    {
        if (Emitters(actor) is not IList emitters) return false;
        foreach (object? emitter in emitters)
        {
            if (emitter==null || !Powered(emitter) || !Operable(emitter) || OffensiveController(emitter)==null) continue;
            if (ReferenceEquals(jamTarget.Read(emitter),target)) return true;
            if (associatedTargets?.Read(emitter) is IList targets && targets.Contains(target)) return true;
        }
        return false;
    }
    private bool StartPointJam(object actor,object point)
    {
        if (!CanJam(actor)) return false;
        jamAtPoint.Invoke(new[]{actor,null,point,(object)false,true});
        return CheckActiveJams(actor);
    }
    private bool StartTrackJam(object actor,object target,object point)
    {
        if (!CanJam(actor)) return false;
        // Stock JamTask toggles jamming OFF (and emits a StopJam alert) if an active ECM emitter
        // already tracks this target; treat re-targeting the same contact as idempotent instead.
        if (AlreadyJammingTarget(actor,target)) return true;
        jamAtPoint.Invoke(new[]{actor,target,point,(object)false,true});
        return CheckActiveJams(actor);
    }
    private string? Track(object? target,object? side)=>target!=null && side!=null ? source.AdmittedTrackId(mapVehicle.Invoke(target,new[]{side})) : null;
    private bool ActiveVisualIdentify(object actor,object? side,out string? trackId)
    {
        trackId=null;
        if (Order(actor) is not object order || !Equals(orderType.Read(order),identify)) return false;
        trackId=Track(orderTarget.Read(order),side);
        return true;
    }
    private static readonly string[] OnOffChoices={"on","off"};
    private static readonly string[] WeaponsChoices={"tight","free","hold"};
    private void TryAddTrack(object? target,object? side,ref List<string>? tracks)
    {
        if (Track(target,side) is not string id) return;
        tracks??=new List<string>();
        if (tracks.Count<16 && !tracks.Contains(id)) tracks.Add(id);
    }
    private bool ActiveJamming(object actor,object? side,out bool point,out string[]? trackIds)
    {
        point=false;trackIds=null;
        if (Emitters(actor) is not IList emitters) return false;
        bool active=false;
        List<string>? tracks=null;
        foreach (object? emitter in emitters)
        {
            if (emitter==null || !IsJamming(emitter) || OffensiveController(emitter)==null) continue;
            active=true;
            if ((bool)pointTargeted.Read(emitter)!) point=true;
            TryAddTrack(jamTarget.Read(emitter),side,ref tracks);
            if (associatedTargets?.Read(emitter) is IList extra)
                for (int i=0;i<extra.Count;i++) TryAddTrack(extra[i],side,ref tracks);
        }
        if (tracks is {Count:>0}) trackIds=tracks.ToArray();
        return active;
    }
    private object Position(GeoPoint p)=>makePoint.Invoke(new object[]{p.LatitudeDegrees,p.LongitudeDegrees,0d});
    public void ProjectCapabilities(ObservationEnvelope row)
    {
        object? side=source.ControlledSide;
        foreach (var unit in row.OwnUnits)
        {
            object? actor=Actor(row.SceneGeneration,unit.ActorId);if (actor==null) continue;
            var settings=new List<PlatformSetting> {
                new PlatformSetting {SettingId="emcon",Label="Emission control",Value=(bool)boolValue.Read(emcon.Read(actor))! ? "on" : "off",Choices=OnOffChoices},
                new PlatformSetting {SettingId="weapons",Label="Weapons posture",Value=Convert.ToString(weaponStatus.Read(actor),CultureInfo.InvariantCulture)!.ToLowerInvariant(),Choices=WeaponsChoices}};
            settings.AddRange(radarRoles.Settings(parameters.Read(actor),Powered,Operable));
            if (sensorModes.SnorkelSetting(actor) is PlatformSetting snorkelSetting) settings.Add(snorkelSetting);
            ProjectSensorSettings(actor,settings);
            bool visualActive=ActiveVisualIdentify(actor,side,out string? visualTrack);
            bool jamActive=ActiveJamming(actor,side,out bool jamPoint,out string[]? jamTracks);
            unit.PlatformControls=new PlatformControls {CommandSpeedKnots=speed.Read(actor) is object state ? NativePlayerObservationSource.FiniteNumber(commandSpeed.Read(state)) : null,Settings=settings.ToArray(),
                CanVisualIdentify=CanIdentify(actor,Order(actor)),CanJam=CanJam(actor),CanCancelAction=visualActive || jamActive,
                JammingActive=jamActive,JammingTrackIds=jamTracks,JammingPoint=jamPoint,
                VisualIdentifyActive=visualActive,VisualIdentifyTrackId=visualTrack};
            if (unit.Kind==UnitKind.Surface)
            {
                unit.MaximumSpeedKnots=Convert.ToDouble(maximumSpeed.Read(actor),CultureInfo.InvariantCulture);
                unit.Speed=new ActionCapability {Availability=Availability.Eligible,Reason=CapabilityReason.Supported};
            }
        }
    }
    public bool TryApply(CommandEnvelope command,out string reason)
    {
        if (Companion!=null && NativeCompanionOrders.Handles(command.SettingId)) return Companion.Apply(command,out reason);
        reason="platform_actor_unavailable";
        object? actor=command.Kind==CommandKind.SetSpeed && source.CommandsOwnedPlatform(command.SceneGeneration) ?
            source.ResolveControlledActor(command.SceneGeneration,command.ActorId) : Actor(command.SceneGeneration,command.ActorId);
        if (actor==null) return false;
        if (command.Kind==CommandKind.SetSpeed)
        {
            if (source.IsSurfaceShip(actor) || submarine.IsInstanceOfType(actor))
            {
                // Surface and submarine alignment/collision exit restores the native telegraph, not a
                // prior Knots request. Preserve the same intent as a normal order.
                object? sp=source.IsSurfaceShip(actor) ? null : subParameters?.Read(actor);
                var table=source.IsSurfaceShip(actor) ? telegraphSpeeds.Read(vesselParameters.Read(actor)) as float[] :
                    sp!=null && subTelegraphSpeeds!=null ? subTelegraphSpeeds.Read(sp) as float[] : null;
                if (source.IsSurfaceShip(actor) && (table==null || table.Length<2 || table.Length>32)) {reason="native_telegraph_unavailable";return false;}
                if (table!=null && table.Length>=2 && table.Length<=32)
                {
                    double scale=1;
                    if (!source.IsSurfaceShip(actor) && sp!=null && subSurfaceCoefficient!=null &&
                        subSubmerged!=null && subSubmergedValue!=null && subSubmerged.Read(actor) is object subState &&
                        Equals(subSubmergedValue.Read(subState),false) &&
                        NativePlayerObservationSource.FiniteNumber(subSurfaceCoefficient.Read(sp)) is double coef && coef>0)
                        scale=coef;
                    int nearest=0;double error=double.PositiveInfinity;
                    for (int i=0;i<table.Length;i++)
                    {
                        double entry=i>=1 ? table[i]*scale : table[i];
                        double candidate=Math.Abs(entry-command.SpeedKnots!.Value);
                        if (candidate<error) {nearest=i;error=candidate;}
                    }
                    int step=nearest-1;
                    setTelegraph.Invoke(actor,new object[]{step});previousTelegraph.Write(actor,step);
                }
            }
            setSpeed.Invoke(actor,new[]{knots.Invoke(null,new object[]{(float)command.SpeedKnots!.Value})});
            reason="native_speed_order_returned_not_motion_proof";return true;
        }
        string? value=command.SettingValue;
        if (command.SettingId=="cancel-action")
        {
            if (value=="visual_identify" && HasVisualOrder(actor))
                ApplyOrder(Order(actor)!,noOrder,null,makePoint.Invoke(new object[]{0d,0d,0d}));
            else if (value=="jam") {if (!CheckActiveJams(actor,stop:true)) {reason="no_matching_owned_action";return false;}}
            else {reason="no_matching_owned_action";return false;}
        }
        else if (command.SettingId=="mark-contact")
        {
            if (!source.TryResolveCurrentReportedVehicle(command.SceneGeneration,command.TrackId!,out var plot))
            {reason="current_side_contact_required";return false;}
            object relation=Enum.Parse(readRelation.ReturnType,value!,true);
            overrideRelation.Invoke(plot,new[]{relation});
            if (!Equals(readRelation.Invoke(plot,null),relation)) {reason="native_contact_mark_not_applied";return false;}
        }
        else if (command.SettingId=="visual-identify")
        {
            object? order=Order(actor);
            if (!CanIdentify(actor,order)) {reason="native_visual_identification_unavailable";return false;}
            if (!source.TryResolveReportedContact(command.SceneGeneration,command.TrackId!,out var plot,out var estimate,out _) || !(contactTarget.Read(plot) is object target))
            {reason="native_visual_contact_unavailable";return false;}
            ApplyOrder(order!,identify,target,Position(estimate!));
            if (!HasVisualOrder(actor)) {reason="native_visual_identification_unavailable";return false;}
        }
        else if (command.SettingId=="jam-point")
        {
            if (!StartPointJam(actor,Position(command.Waypoints![0]))) {reason="native_jammer_unavailable";return false;}
        }
        else if (command.SettingId=="jam-track")
        {
            if (!source.TryResolveReportedContact(command.SceneGeneration,command.TrackId!,out var plot,out var estimate,out _) || !(contactTarget.Read(plot) is object target))
            {reason="native_jam_contact_unavailable";return false;}
            if (!StartTrackJam(actor,target,Position(estimate!))) {reason="native_jammer_unavailable";return false;}
        }
        else if (command.SettingId=="weapons")
        {
            if (value!="tight" && value!="free" && value!="hold") {reason="unknown_setting_value";return false;}
            setWeaponStatus.Invoke(actor,new[]{Enum.Parse(weaponStatus.ValueType,value,true),(object)false});
        }
        else if (command.SettingId=="emcon")
        {
            if (value!="on" && value!="off") {reason="unknown_setting_value";return false;}
            setEmcon.Invoke(actor,new object[]{value=="on",false});
        }
        else if (command.SettingId=="snorkel")
        {
            if (!sensorModes.TrySetSnorkel(actor,value,out reason)) return false;
        }
        else if (command.SettingId=="control-wire-torpedo")
        {
            return ApplyWireTorpedo(actor,command,out reason);
        }
        else if (radarRoles.Handles(command.SettingId))
        {
            if (!radarRoles.Apply(actor,parameters.Read(actor),command.SettingId!,value,Operable,d=>SensorEnableBlockReason(actor,d),out var radarBlock))
            {reason=radarBlock??"native_radar_role_unavailable";return false;}
        }
        else if (command.SettingId?.StartsWith(SensorGroupPrefix,StringComparison.Ordinal)==true)
        {
            if (!ApplySensorGroup(actor,command.SettingId,value,out var groupBlock))
            {reason=groupBlock??"native_sensor_group_unavailable";return false;}
        }
        else
        {
            foreach (var (id,device) in Sensors(actor)) if (id==command.SettingId || "mode-"+id==command.SettingId || "depth-"+id==command.SettingId)
            {
                if ((bool)boolValue.Read(inoperable.Read(device))!) {reason="fitted_system_inoperable";return false;}
                if ("mode-"+id==command.SettingId)
                {
                    if (!sensorModes.TrySetSonarMode(device,Powered(device),value)) {reason="native_sonar_mode_unavailable";return false;}
                    reason="native_setting_order_returned_check_observation";return true;
                }
                if ("depth-"+id==command.SettingId)
                {
                    if (!HasTowedSearchDepth(device) || searchBelowLayer.Read(device) is not object depthProp) {reason="native_towed_search_depth_unavailable";return false;}
                    if (value!="above_layer" && value!="below_layer") {reason="unknown_setting_value";return false;}
                    boolValue.Write(depthProp,value=="below_layer");
                    reason="native_setting_order_returned_check_observation";return true;
                }
                if (radarRoles.IsRadar(device)) {reason="use_advertised_radar_role";return false;}
                bool deployment=IsTowedDeployment(device);
                bool deployWithDepth=HasTowedSearchDepth(device) && (value=="deploy_above_layer" || value=="deploy_below_layer");
                if (deployment ? value!="deploy" && value!="retract" && !deployWithDepth : value!="on" && value!="off") {reason="unknown_setting_value";return false;}
                if (value=="on" || value=="deploy" || deployWithDepth)
                {
                    if (SensorEnableBlockReason(actor,device) is string block) {reason=block;return false;}
                    if (deployWithDepth && searchBelowLayer.Read(device) is object depthProp) boolValue.Write(depthProp,value=="deploy_below_layer");
                    enable.Invoke(device,new object[]{false,false});
                }
                else DisableSensor(device);
                reason="native_setting_order_returned_check_observation";return true;
            }
            reason="unknown_platform_setting";return false;
        }
        reason="native_setting_order_returned_check_observation";return true;
    }

}
