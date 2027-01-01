using System;
using System.Collections;
using System.Collections.Generic;
using System.Linq.Expressions;
using System.Reflection;
using SeaPowerAi.Contracts;
using Member = SeaPowerAi.Adapter.Core.NativePlayerObservationSource.Member;

namespace SeaPowerAi.Adapter.Core;

public sealed partial class NativeSurfaceNavigation
{
    private sealed class NativeRouteBinding
    {
        private readonly Type attackType;
        private readonly MethodInfo append,appendLast,attack,unityToNm,detach,disband,addMember,canJoin,feetToUnity,canRefuel,setOrder;
        private readonly MethodInfo unitCeaseFire,formationCeaseFire,setWeaponStatus,shiftKey;
        private readonly MethodInfo changeStation,reform;
        private readonly Func<float,double> unityToFeet;
        private readonly ConstructorInfo stationVector;
        private readonly object tight;
        private readonly Type aircraft,refuelSystem;
        private readonly object refuel;
        private readonly Member aircraftInFlight,parameters,equipment,canTanker,canReceive,currentOrder,orderValue,orderType,orderTarget;
        private readonly Member? supplySystems,isAerialRefuelSystem,supplyCanRefuel,fuelCargoCurrent,fuelCargoCapacity,
            activeAerialReceiver,activeAerialReceivers,connectedAerialReceivers,aerialRefuelReceivers;
        private readonly Member weaponStatus,plotTarget,stations,leaderStation,stationUnit,mode,attackTriggered,waypointPosition,attackAmmo,attackCount;
        private readonly Member stationPosition,rotationOverride,overrideEnabled,overrideRotates,rotateStations,pattern,spacing,east,up,north;
        private readonly Member airRadar,surfaceRadar,sonar,tow;
        private readonly Member weaponStatusEnabled,weaponStatusValue,sensorTupleEnabled,sensorTupleValue;
        private readonly Dictionary<object,string> weaponStatusNames=new Dictionary<object,string>();
        private readonly Dictionary<object,string> subHeightNames=new Dictionary<object,string>();
        private readonly Dictionary<object,string> airHeightNames=new Dictionary<object,string>();
        private readonly object? numberHeight,returnToBaseOrder,refuelOrder;
        private readonly Parameter speed;
        private readonly FieldInfo towedDuration;
        private readonly MethodInfo? getAmmo,compatible,createAttack,engageAtWaypointPos,terrainHeight;
        private readonly Member? ammoParams,guidanceType,launchAltitudes,vecX,vecY,altOffset,launchAltOffset,
            attackTarget,hasTarget,engageAtPos,triggerRange,salvoTypeField,areaRadiusField,formationAttackField,
            onlyDetectedField,targetRolesField,targetFiltersField,waypointTolerance,actorFormation,
            geoLat,geoLon,geoHeight;
        private readonly ConstructorInfo? makeGeo3;
        private readonly Parameter? attackPoint,minAltParam,maxAltParam,targetAltParam;
        private readonly FieldInfo? attackAmmoField,visualBaseObject,visualReachable;
        private readonly Parameter? visualHeightState;
        private readonly object? noHeightChange;
        private readonly Member[] exists;
        private readonly MethodInfo[] fitted;
        private static readonly string[] sensorNames={"air_radar","surface_radar","active_sonar","towed_sonar"};

        public NativeRouteBinding(Assembly game,Type actor,Type waypoint,Type geo,Type root)
        {
            var visual=waypoint.BaseType!;
            waypointPosition=Bind(visual,"WaypointPosition");
            attackType=game.GetType("SeaPower.AttackAtWaypoint",true)!;
            var salvo=game.GetType("SeaPower.EngageTask+SalvoType",true)!;
            attack=actor.GetMethod("SetAttackAtWaypointTask",new[]{typeof(string),actor,geo,geo,typeof(int),visual,salvo,
                typeof(float),typeof(bool),typeof(bool),typeof(string),typeof(string)}) ?? throw new MissingMethodException("native_attack_waypoint");
            getAmmo=actor.GetMethod("getAmmunitionByName",new[]{typeof(string)});
            compatible=actor.GetMethod("DoesAmmoMatchTarget",new[]{typeof(string),actor,typeof(bool)});
            if (getAmmo!=null)
            {
                ammoParams=TryBind(getAmmo.ReturnType,"_ap");
                if (ammoParams!=null)
                {
                    guidanceType=TryBind(ammoParams.ValueType,"_guidanceType");
                    launchAltitudes=TryBind(ammoParams.ValueType,"_launchAltitudesInUnity");
                    if (launchAltitudes!=null) {vecX=TryBind(launchAltitudes.ValueType,"x");vecY=TryBind(launchAltitudes.ValueType,"y");}
                    engageAtWaypointPos=actor.GetMethod("EngageAtWaypointPosition",BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic,null,new[]{actor,ammoParams.ValueType},null);
                }
            }
            actorFormation=TryBind(actor,"Formation");
            waypointTolerance=TryBind(actor,"WaypointTolerance");
            var globals=game.GetType("SeaPower.Globals",false);
            if (globals!=null) launchAltOffset=TryBind(globals,"_weaponLaunchAltitudeOffset");
            var terrain=game.GetType("SeaPower.TerrainUtils",false);
            terrainHeight=terrain?.GetMethod("GetHeightAt",BindingFlags.Static|BindingFlags.Public|BindingFlags.NonPublic,null,new[]{geo,typeof(bool),typeof(bool),typeof(bool)},null);
            geoLat=TryBind(geo,"_latitude");geoLon=TryBind(geo,"_longitude");geoHeight=TryBind(geo,"_height");
            makeGeo3=geo.GetConstructor(new[]{typeof(double),typeof(double),typeof(double)});
            attackAmmoField=attackType.GetField("_ammo",BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic);
            visualBaseObject=visual.GetField("_baseObject",BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic);
            visualReachable=visual.GetField("_isReachable",BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic);
            try {visualHeightState=new Parameter(visual,"_heightState");noHeightChange=Enum.Parse(visualHeightState.ValueType,"NoChange",true);} catch {}
            altOffset=TryBind(attackType,"_altOffset");
            attackTarget=TryBind(attackType,"_targetObject");hasTarget=TryBind(attackType,"_hasTargetObject");
            engageAtPos=TryBind(attackType,"_engageAtWaypointPosition");triggerRange=TryBind(attackType,"_triggerRange");
            salvoTypeField=TryBind(attackType,"_salvoType");areaRadiusField=TryBind(attackType,"_areaRadius");
            formationAttackField=TryBind(attackType,"_formationAttack");onlyDetectedField=TryBind(attackType,"_attackOnlyDetected");
            targetRolesField=TryBind(attackType,"_attackTargetRoles");targetFiltersField=TryBind(attackType,"_attackTargetFilters");
            try {attackPoint=new Parameter(waypoint,"_waypointGeoPos");} catch {}
            try {minAltParam=new Parameter(attackType,"_minAltitude");} catch {}
            try {maxAltParam=new Parameter(attackType,"_maxAltitude");} catch {}
            try {targetAltParam=new Parameter(attackType,"_targetAltitude");} catch {}
            var graphProp=root.GetProperty("graph",BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic);
            Type? taskBase=waypoint;
            while (taskBase!=null && taskBase.FullName!="NodeCanvas.Framework.Task") taskBase=taskBase.BaseType;
            if (taskBase!=null && graphProp!=null)
                foreach (var method in taskBase.GetMethods(BindingFlags.Public|BindingFlags.Static))
                    if (method.Name=="Create" && method.IsGenericMethodDefinition && method.GetGenericArguments().Length==1 && method.GetParameters().Length==1 &&
                        method.GetParameters()[0].ParameterType.IsAssignableFrom(graphProp.PropertyType))
                    {createAttack=method.MakeGenericMethod(attackType);break;}
            append=root.GetMethod("AddTask",new[]{visual,visual}) ?? throw new MissingMethodException("native_waypoint_append");
            appendLast=root.GetMethod("AddTask",new[]{visual}) ?? throw new MissingMethodException("native_waypoint_append");
            var utils=game.GetType("SeaPower.Utils",true)!;
            unityToNm=utils.GetMethod("unityHeightToNauticalMiles",new[]{typeof(float)})!;
            feetToUnity=utils.GetMethod("heightInFeetToUnity",new[]{typeof(float)}) ?? throw new MissingMethodException("native_waypoint_height_scale");
            var group=Bind(actor,"Formation").ValueType;
            stations=Bind(group,"Stations");leaderStation=Bind(group,"LeaderStation");stationUnit=Bind(leaderStation.ValueType,"UnitObject");mode=Bind(group,"SelectedControlMode");
            var station=leaderStation.ValueType;
            stationPosition=Bind(station,"StationPosition");rotationOverride=Bind(station,"rotationOverride");
            overrideEnabled=Bind(rotationOverride.ValueType,"Item1");overrideRotates=Bind(rotationOverride.ValueType,"Item2");
            rotateStations=Bind(group,"RotateStationsAroundLeader");pattern=Bind(group,"Pattern");spacing=Bind(group,"Spacing");
            var vector=stationPosition.ValueType;
            east=Bind(vector,"x");up=Bind(vector,"y");north=Bind(vector,"z");
            stationVector=vector.GetConstructor(new[]{typeof(float),typeof(float),typeof(float)}) ?? throw new MissingMethodException("native_station_vector");
            var unityToFeetMethod=utils.GetMethod("unityHeightToFeet",new[]{typeof(float)}) ?? throw new MissingMethodException("native_station_height_scale");
            var fParam=Expression.Parameter(typeof(float),"f");
            unityToFeet=Expression.Lambda<Func<float,double>>(Expression.Convert(Expression.Call(unityToFeetMethod,fParam),typeof(double)),fParam).Compile();
            changeStation=group.GetMethod("ChangeStationPosition",new[]{station,vector,typeof(bool)}) ?? throw new MissingMethodException("native_change_station");
            reform=group.GetMethod("Reform",new[]{pattern.ValueType,typeof(float),typeof(bool)}) ?? throw new MissingMethodException("native_formation_reform");
            if(group.GetProperty("Spacing")?.GetSetMethod(true)==null)throw new MissingMethodException("native_formation_spacing_setter");
            unitCeaseFire=actor.GetMethod("CeaseFire",new[]{typeof(bool),typeof(bool),typeof(bool),typeof(bool),typeof(bool),typeof(bool)}) ?? throw new MissingMethodException("native_unit_cease_fire");
            formationCeaseFire=group.GetMethod("CeaseFire",new[]{typeof(bool),typeof(bool)}) ?? throw new MissingMethodException("native_formation_cease_fire");
            var posture=Bind(actor,"_weaponStatus").ValueType;
            setWeaponStatus=actor.GetMethod("SetWeaponStatus",new[]{posture,typeof(bool)}) ?? throw new MissingMethodException("native_weapons_posture");tight=Enum.Parse(posture,"Tight");
            var input=game.GetType("UnityEngine.Input")??Type.GetType("UnityEngine.Input, UnityEngine.InputLegacyModule",false);
            shiftKey=input?.GetMethod("GetKey",new[]{typeof(string)}) ?? throw new MissingMethodException("native_shift_modifier");
            detach=group.GetMethod("DetachUnit",new[]{actor}) ?? throw new MissingMethodException("native_formation_detach");
            disband=Require(group,"Disband");
            addMember=group.GetMethod("AddUnit",new[]{actor,typeof(bool)})!;
            canJoin=group.GetMethod("CheckFormationJoin",new[]{actor,actor})!;
            aircraft=game.GetType("SeaPower.Aircraft",true)!;aircraftInFlight=Bind(aircraft,"_isInFlight");
            parameters=Bind(actor,"_obp");equipment=Bind(parameters.ValueType,"_aerialRefuelingEquipment");
            canTanker=Bind(equipment.ValueType,"CanTanker");canReceive=Bind(equipment.ValueType,"CanReceive");
            refuelSystem=game.GetType("SeaPower.AerialRefuelingSystemType",true)!;
            canRefuel=equipment.ValueType.GetMethod("TryGetCompatibleSystem",new[]{actor,actor,refuelSystem.MakeByRefType()})!;
            var order=game.GetType("SeaPower.Order+Type",true)!;refuel=Enum.Parse(order,"Refuel");
            setOrder=actor.GetMethod("setOrder",new[]{order,actor,typeof(bool)})!;
            currentOrder=Bind(actor,"CurrentOrder");orderValue=Bind(currentOrder.ValueType,"Value");orderType=Bind(orderValue.ValueType,"OrderType");orderTarget=Bind(orderValue.ValueType,"TargetUnit");
            supplySystems=TryBind(parameters.ValueType,"_supplySystems");
            if (supplySystems!=null && game.GetType("SeaPower.SupplySystem",false) is Type supplyType)
            {
                isAerialRefuelSystem=Bind(supplyType,"IsAerialRefuelSystem");
                supplyCanRefuel=Bind(supplyType,"CanRefuel");
                fuelCargoCurrent=Bind(supplyType,"FuelCargoCurrent");
                fuelCargoCapacity=Bind(supplyType,"FuelCargoCapacity");
                activeAerialReceiver=TryBind(supplyType,"_activeAerialRefuelReceiver");
                activeAerialReceivers=TryBind(supplyType,"_aerialRefuelActive");
                connectedAerialReceivers=TryBind(supplyType,"_aerialRefuelConnected");
                if (activeAerialReceiver==null && activeAerialReceivers==null)
                    throw new MissingMemberException(supplyType.FullName,"_activeAerialRefuelReceiver");
                aerialRefuelReceivers=Bind(supplyType,"_aerialRefuelReceivers");
            }
            plotTarget=Bind(game.GetType("SeaPower.Vehicle",true)!,"Object");
            attackTriggered=Bind(attackType,"_isEngageTriggered");
            attackAmmo=Bind(attackType,"_ammunitionName");attackCount=Bind(attackType,"_salvo");
            weaponStatus=Bind(visual,"_setWeaponStatus");airRadar=Bind(visual,"_setAirSearchRadars");surfaceRadar=Bind(visual,"_setSurfaceSearchRadars");
            sonar=Bind(visual,"_setActiveSonars");tow=Bind(visual,"_setTowedSonars");towedDuration=Field(visual,"_towedSonarsEnabledTime");
            weaponStatusEnabled=Bind(weaponStatus.ValueType,"Item1");weaponStatusValue=Bind(weaponStatus.ValueType,"Item2");
            sensorTupleEnabled=Bind(airRadar.ValueType,"Item1");sensorTupleValue=Bind(airRadar.ValueType,"Item2");
            var wsEnum=weaponStatus.ValueType.GetGenericArguments()[1];
            foreach (var (name,label) in new[]{("Hold","hold"),("Tight","tight"),("Free","free")})
                if (TryEnum(wsEnum,name) is object val) weaponStatusNames[val]=label;
            if (visualHeightState!=null)
            {
                numberHeight=TryEnum(visualHeightState.ValueType,"Number");
                foreach (var (name,sub,air) in new[]{
                    ("Surface","surface",(string?)null),("Periscope","periscope",(string?)null),
                    ("VeryLow","shallow","very_low"),("Low","above_layer","low"),("Medium","below_layer","medium"),
                    ("High","deep","high"),("VeryHigh","very_deep","very_high"),
                    ("Cruise",(string?)null,"cruise"),("Ceiling",(string?)null,"ceiling")})
                {
                    if (TryEnum(visualHeightState.ValueType,name) is not object val) continue;
                    if (sub!=null) subHeightNames[val]=sub;
                    if (air!=null) airHeightNames[val]=air;
                }
            }
            var compType=Field(waypoint,"_completionOrder").FieldType;
            returnToBaseOrder=TryEnum(compType,"ReturnToBase");refuelOrder=TryEnum(compType,"Refuel");
            speed=new Parameter(visual,"_speedState");
            fitted=new[]{Require(actor,"HasAirSearchRadar"),Require(actor,"HasSurfaceSearchRadar"),Require(actor,"HasActiveSonar"),Require(actor,"HasTowedSonar")};
            exists=new[]{airRadar,surfaceRadar,sonar,tow};
        }
        private static object? TryEnum(Type enumType,string name)
        {
            try {return Enum.Parse(enumType,name,true);}
            catch {return null;}
        }
        private static Member? TryBind(Type type,string name)
        {
            try {return Bind(type,name);}
            catch {return null;}
        }
        private static MethodInfo Require(Type type,string name)=>type.GetMethod(name,Type.EmptyTypes) ?? throw new MissingMethodException(type.FullName,name);
        public bool IsAttack(object task)=>task.GetType()==attackType;
        public bool Triggered(object task)=>(bool)attackTriggered.Read(task)!;
        public int PendingDrops(object task,string ammo)=>IsAttack(task)&&!Triggered(task)&&Equals(attackAmmo.Read(task),ammo)?(int)attackCount.Read(task)!:0;
        public double Height(double feet)=>(float)feetToUnity.Invoke(null,new object[]{(float)feet})!;
        public bool IsLocal(object group)=>Convert.ToInt32(mode.Read(group))==0;
        public string? Mode(object? group)=>group==null?null:Convert.ToInt32(mode.Read(group)) switch {0=>"local",1=>"follow_leader",2=>"synchronized",_=>null};
        public void SetMode(object group,string value)=>mode.Write(group,Enum.ToObject(mode.ValueType,value switch {"local"=>0,"follow_leader"=>1,_=>2}));
        public void Detach(object group,object actor)=>detach.Invoke(group,new[]{actor});
        public void Disband(object group)=>disband.Invoke(group,null);
        public bool ShiftHeld()=>Equals(shiftKey.Invoke(null,new object[]{"left shift"}),true)||Equals(shiftKey.Invoke(null,new object[]{"right shift"}),true);
        public void CeaseUnitFire(object actor)
        {
            // Same stop as the unit menu, except no alert or implicit formation propagation.
            unitCeaseFire.Invoke(actor,new object[]{false,true,false,true,false,true});
            setWeaponStatus.Invoke(actor,new[]{tight,(object)false});
        }
        public void CeaseFormationFire(object group)=>formationCeaseFire.Invoke(group,new object[]{false,false}); // No recall or alert.
        public void Join(object group,object unit)=>addMember.Invoke(group,new[]{unit,(object)false});
        public bool CanJoin(object member,object leader)=>(bool)canJoin.Invoke(null,new[]{member,leader})!;
        public bool IsAirborne(object unit)=>aircraft.IsInstanceOfType(unit)&&(bool)aircraftInFlight.Read(unit)!;
        public bool IsTanker(object unit)=>IsAirborne(unit)&&parameters.Read(unit) is object data&&equipment.Read(data) is object fit&&(bool)canTanker.Read(fit)!;
        public bool CanReceive(object unit)=>IsAirborne(unit)&&parameters.Read(unit) is object data&&equipment.Read(data) is object fit&&(bool)canReceive.Read(fit)!;
        public bool Compatible(object tanker,object receiver)=>(bool)canRefuel.Invoke(null,new[]{tanker,receiver,Activator.CreateInstance(refuelSystem)})!;
        public void Refuel(object receiver,object tanker)=>setOrder.Invoke(receiver,new[]{refuel,tanker,(object)false});
        public bool Refueling(object receiver)=>currentOrder.Read(receiver) is object value&&orderValue.Read(value) is object order&&Equals(orderType.Read(order),refuel);
        public object? RefuelTarget(object receiver)=>currentOrder.Read(receiver) is object value&&orderValue.Read(value) is object order&&Equals(orderType.Read(order),refuel)?orderTarget.Read(order):null;
        public object? AerialSupplySystem(object tanker)
        {
            if (supplySystems==null || isAerialRefuelSystem==null || parameters.Read(tanker) is not object data || supplySystems.Read(data) is not IList list) return null;
            for (int i=0;i<list.Count;i++)
                if (list[i] is object system && Equals(isAerialRefuelSystem.Read(system),true)) return system;
            return null;
        }
        public bool TankerHasFuel(object tanker)=>AerialSupplySystem(tanker) is not object system || Equals(supplyCanRefuel!.Read(system),true);
        private string? FirstActiveReceiverId(object system,Func<object,string?> ownActorId)
        {
            if (activeAerialReceiver!=null)
                return activeAerialReceiver.Read(system) is object active ? ownActorId(active) : null;
            if (connectedAerialReceivers?.Read(system) is IEnumerable connected)
                foreach (object? member in connected)
                    if (member!=null && ownActorId(member) is string id) return id;
            if (activeAerialReceivers?.Read(system) is IEnumerable activeSet)
                foreach (object? member in activeSet)
                    if (member!=null && ownActorId(member) is string id) return id;
            return null;
        }
        private bool IsActiveReceiver(object system,object receiver)
        {
            if (activeAerialReceiver!=null) return ReferenceEquals(activeAerialReceiver.Read(system),receiver);
            if (connectedAerialReceivers?.Read(system) is IEnumerable connected)
                foreach (object? member in connected) if (ReferenceEquals(member,receiver)) return true;
            if (activeAerialReceivers?.Read(system) is IEnumerable activeSet)
                foreach (object? member in activeSet) if (ReferenceEquals(member,receiver)) return true;
            return false;
        }
        public TankerRefuelStatus? ReadTankerStatus(object tanker,Func<object,string?> ownActorId)
        {
            if (AerialSupplySystem(tanker) is not object system) return null;
            bool can=Equals(supplyCanRefuel!.Read(system),true);
            double? cargoPct=null;
            if (NativePlayerObservationSource.FiniteNumber(fuelCargoCurrent!.Read(system)) is double current &&
                NativePlayerObservationSource.FiniteNumber(fuelCargoCapacity!.Read(system)) is double capacity)
                cargoPct=capacity>0 ? Math.Round(Math.Max(0,Math.Min(100,100*current/capacity)),1) : 0;
            string? activeId=FirstActiveReceiverId(system,ownActorId);
            string[]? queueIds=null;
            if (aerialRefuelReceivers!.Read(system) is IList receivers && receivers.Count>0)
            {
                var ids=new List<string>(Math.Min(TankerRefuelStatus.MaximumQueue,receivers.Count));
                for (int i=0;i<receivers.Count && ids.Count<TankerRefuelStatus.MaximumQueue;i++)
                    if (receivers[i] is object member && ownActorId(member) is string id) ids.Add(id);
                if (ids.Count>0) queueIds=ids.ToArray();
            }
            return new TankerRefuelStatus {CanRefuel=can,FuelCargoPercent=cargoPct,ActiveReceiverId=activeId,QueueActorIds=queueIds};
        }
        public AerialRefuelStatus? ReadReceiverStatus(object receiver,Func<object,string?> ownActorId)
        {
            if (RefuelTarget(receiver) is not object tanker || ownActorId(tanker) is not string tankerId) return null;
            bool active=false;int? position=null;string? activeId=null;
            if (AerialSupplySystem(tanker) is object system)
            {
                active=IsActiveReceiver(system,receiver);
                if (!active) activeId=FirstActiveReceiverId(system,ownActorId);
                if (aerialRefuelReceivers!.Read(system) is IList receivers)
                    for (int i=0;i<receivers.Count;i++)
                        if (ReferenceEquals(receivers[i],receiver)) {position=i+1;break;}
            }
            return new AerialRefuelStatus {TankerId=tankerId,Phase=active ? "active" : "queued",QueuePosition=position,ActiveReceiverId=active ? null : activeId};
        }
        public IEnumerable Stations(object group)=>(IEnumerable)stations.Read(group)!;
        public object? StationUnit(object? station)=>station==null?null:stationUnit.Read(station);
        public object? Leader(object group)=>leaderStation.Read(group) is object station?StationUnit(station):null;
        public string GroupFrame(object group)=>(bool)rotateStations.Read(group)!?"heading":"chart";
        public string StationFrame(object group,object station)
        {
            object? setting=rotationOverride.Read(station);
            return (bool)overrideEnabled.Read(setting)!?((bool)overrideRotates.Read(setting)!?"heading":"chart"):GroupFrame(group);
        }
        public FormationDetails DescribeStation(object group,object station,bool canChange)
        {
            object? position=stationPosition.Read(station);
            double x=(float)east.Read(position)!,z=(float)north.Read(position)!;
            double? distance=NativePlayerObservationSource.FiniteNumber(unityToNm.Invoke(null,new object[]{(float)Math.Sqrt(x*x+z*z)}));
            return new FormationDetails {
                Station=distance is double nm?new FormationStationOffset {
                    BearingDegrees=(Math.Atan2(x,z)*180/Math.PI+360)%360,DistanceNauticalMiles=nm,BearingFrame=StationFrame(group,station)}:null,
                StationHeightOffsetFeet=up.Read(position) is float upVal ? NativePlayerObservationSource.FiniteNumber(unityToFeet(upVal)) : null,
                CanChangeStation=canChange&&distance!=null};
        }
        public string? Pattern(object group)=>pattern.Read(group)?.ToString() switch {
            "LineAbreast"=>"line_abreast","LineAstern"=>"line_astern",
            string value when !string.IsNullOrEmpty(value)=>value.ToLowerInvariant(),_=>null};
        public double? Spacing(object group)=>NativePlayerObservationSource.FiniteNumber(spacing.Read(group)) is double nm&&nm>=0?nm:null;
        public bool ChangeStation(object group,object station,FormationStationOffset order)
        {
            if(StationFrame(group,station)!=order.BearingFrame)return false;
            double radians=order.BearingDegrees*Math.PI/180;
            double distance=order.DistanceNauticalMiles/(float)unityToNm.Invoke(null,new object[]{1f})!;
            object? previous=stationPosition.Read(station);
            object position=stationVector.Invoke(new[]{(object)(float)(distance*Math.Sin(radians)),up.Read(previous),(float)(distance*Math.Cos(radians))});
            if(Equals(previous,position))return true;
            changeStation.Invoke(group,new[]{station,position,(object)false});
            return Equals(stationPosition.Read(station),position);
        }
        public bool ReformFlight(object group,string? requestedPattern,string? requestedSpacing)
        {
            string? layout=requestedPattern??Pattern(group);
            if(!ContractValidation.FlightFormationPattern(layout))return false;
            float separation=requestedSpacing switch {"parade"=>.05f,"tight"=>.1f,"spread"=>.5f,"loose"=>1f,_=>(float)spacing.Read(group)!};
            if(float.IsNaN(separation)||float.IsInfinity(separation)||separation<0)return false;
            string nativePattern=layout switch {"line_abreast"=>"LineAbreast","line_astern"=>"LineAstern",_=>layout!};
            // Some stock patterns read Spacing while laying out stations, before Reform stores it.
            spacing.Write(group,separation);
            reform.Invoke(group,new[]{Enum.Parse(pattern.ValueType,nativePattern,true),(object)separation,false});
            return Pattern(group)==layout && Equals(spacing.Read(group),separation);
        }
        public object? Target(object vehicle)=>plotTarget.Read(vehicle);
        public object? WaypointPosition(object task)=>waypointPosition.Read(task);
        public void Append(object root,object task,object? after)
        {
            // The two-argument native overload inserts after an exact task, without using selection.
            if (after==null) appendLast.Invoke(root,new[]{task});else append.Invoke(root,new[]{task,after});
        }
        public object? Attack(object actor,object userRoot,object graphValue,object? after,object waypoint,object targetPoint,object? target,string ammo,NativeWaypointAttack order,bool formationAttack)
        {
            object salvo=Enum.ToObject(attack.GetParameters()[6].ParameterType,order.Salvo switch {"per_target"=>1,"total"=>2,_=>0});
            float radius=order.Radius is double nmi ? (float)nmi/(float)unityToNm.Invoke(null,new object[]{1f})! : 0f;
            int rounds=order.Rounds??1;
            string? filter=order.Radius!=null ? "All" : null;
            object? task=attack.Invoke(actor,new object?[]{ammo,target,targetPoint,waypoint,rounds,after,salvo,radius,formationAttack,true,null,filter});
            if (task!=null || target==null || ammo=="Auto" || getAmmo==null || compatible==null) return task;
            // Check compatibility ignoring situational ESM signal strength (AntiRadiationHoming fails at plan time when still far from emitter).
            if (!(bool)compatible.Invoke(actor,new[]{ammo,target,(object)true})!)
                throw new InvalidOperationException("weapon_incompatible_with_target");
            object? ammoObj=getAmmo.Invoke(actor,new[]{ammo});
            object? ap=ammoObj!=null && ammoParams!=null ? ammoParams.Read(ammoObj) : null;
            if (ap==null || guidanceType?.Read(ap)?.ToString()!="AntiRadiationHoming") return null;
            if (actorFormation!=null && actorFormation.Read(actor) is object f && ReferenceEquals(f,actorFormation.Read(target))) return null;
            return CreateSeadAttackTask(actor,userRoot,graphValue,after,waypoint,targetPoint,target,ammo,ammoObj!,ap,rounds,salvo,radius,formationAttack,filter);
        }

        private object? CreateSeadAttackTask(object actor,object userRoot,object graphValue,object? after,object waypoint,object targetPoint,object target,
            string ammo,object ammoObj,object ap,int rounds,object salvo,float radius,bool formationAttack,string? filter)
        {
            if (createAttack==null || attackAmmoField==null || attackTarget==null || hasTarget==null || attackPoint==null ||
                salvoTypeField==null || areaRadiusField==null || formationAttackField==null || onlyDetectedField==null) return null;
            object task=createAttack.Invoke(null,new[]{graphValue})!;
            // Match stock SetAttackAtWaypointTask: initialize _baseObject, _isReachable, and _heightState
            // BEFORE Append() triggers UserRootNode.UpdateSimulation() -> WaypointViewModel.SetSimulated().
            visualBaseObject?.SetValue(task,actor);
            visualReachable?.SetValue(task,true);
            if (visualHeightState!=null && noHeightChange!=null) visualHeightState.Set(task,noHeightChange);
            attackAmmoField.SetValue(task,ammoObj);
            if (launchAltitudes!=null && vecX!=null && vecY!=null && altOffset!=null && minAltParam!=null && maxAltParam!=null)
            {
                object range=launchAltitudes.Read(ap)!;
                float offset=(float)altOffset.Read(task)!;
                float minVal=(float)vecX.Read(range)!+offset,maxVal=(float)vecY.Read(range)!-offset;
                float launchOff=launchAltOffset!=null ? (float)launchAltOffset.Read()! : 0f;
                if (maxVal<minVal+launchOff) maxVal=minVal+launchOff+0.001f;
                minAltParam.Set(task,minVal);maxAltParam.Set(task,maxVal);
            }
            attackTarget.Write(task,target);hasTarget.Write(task,true);
            attackCount.Write(task,rounds);attackAmmo.Write(task,ammo);
            bool engageAtWp=engageAtWaypointPos!=null && (bool)engageAtWaypointPos.Invoke(actor,new[]{target,ap})!;
            engageAtPos?.Write(task,engageAtWp);
            float tol=waypointTolerance!=null ? (float)waypointTolerance.Read(actor)! : 1f;
            triggerRange?.Write(task,engageAtWp ? 68.89874f : 5f*tol);
            object dest=engageAtWp ? targetPoint : waypoint;
            if (geoLat!=null && geoLon!=null && geoHeight!=null && makeGeo3!=null)
                dest=makeGeo3.Invoke(new object[]{(double)geoLat.Read(dest)!,(double)geoLon.Read(dest)!,(double)geoHeight.Read(waypoint)!});
            attackPoint.Set(task,dest);
            if (targetAltParam!=null && terrainHeight!=null)
            {
                float h=(float)terrainHeight.Invoke(null,new object[]{dest,false,false,false})!;
                targetAltParam.Set(task,h<0f ? 0f : h);
            }
            salvoTypeField.Write(task,salvo);areaRadiusField.Write(task,radius);
            formationAttackField.Write(task,formationAttack);onlyDetectedField.Write(task,true);
            targetRolesField?.Write(task,"");targetFiltersField?.Write(task,filter ?? "");
            Append(userRoot,task,after);
            return task;
        }
        public bool Fits(object actor,NativeRouteLeg leg)
        {
            // Reject turning ON an unfitted sensor; a no-op false on an unfitted sensor is skipped in Configure.
            if(leg.AirRadar==true&&!(bool)fitted[0].Invoke(actor,null)!)return false;
            if(leg.SurfaceRadar==true&&!(bool)fitted[1].Invoke(actor,null)!)return false;
            if(leg.ActiveSonar==true&&!(bool)fitted[2].Invoke(actor,null)!)return false;
            if(leg.TowedSonar==true&&!(bool)fitted[3].Invoke(actor,null)!)return false;
            return true;
        }
        public string[] Sensors(object actor)
        {
            var names=new System.Collections.Generic.List<string>(fitted.Length);
            for(int i=0;i<fitted.Length;i++)if((bool)fitted[i].Invoke(actor,null)!)names.Add(sensorNames[i]);
            return names.ToArray();
        }
        public void Configure(object task,object actor,NativeRouteLeg leg)
        {
            if (leg.Speed is string pace) speed.Set(task,Enum.ToObject(speed.ValueType,pace switch
                {"reverse"=>-1,"stop"=>0,"slow"=>1,"half"=>2,"standard"=>3,"full"=>4,_=>5}));
            if (leg.Posture is string posture) weaponStatus.Write(task,Activator.CreateInstance(weaponStatus.ValueType,true,
                Enum.Parse(weaponStatus.ValueType.GetGenericArguments()[1],posture,true)));
            bool?[] choices={leg.AirRadar,leg.SurfaceRadar,leg.ActiveSonar,leg.TowedSonar};
            for (int i=0;i<choices.Length;i++) if (choices[i] is bool value && (bool)fitted[i].Invoke(actor,null)!) exists[i].Write(task,(true,value));
            if (leg.TowedDuration is double duration && (bool)fitted[3].Invoke(actor,null)!) towedDuration.SetValue(task,(float)duration);
        }
        public void ReadInheritedOrders(object task,bool isSubmarine,bool isAircraft,bool relative,bool attack,
            object? heightVal,bool hasSetSpeed,bool emcon,bool returnToFormation,object? completionOrderVal,object? geoPoint,QueuedWaypoint target)
        {
            if (hasSetSpeed && speed.Read(task) is object pace)
                target.Speed=Convert.ToInt32(pace) switch {-1=>"reverse",0=>"stop",1=>"slow",2=>"half",3=>"standard",4=>"full",5=>"flank",_=>null};
            if (!relative && (isSubmarine || isAircraft) && heightVal!=null)
            {
                if (numberHeight!=null && Equals(heightVal,numberHeight))
                {
                    if (geoPoint!=null && geoHeight!=null && NativePlayerObservationSource.FiniteNumber(geoHeight.Read(geoPoint)) is double raw &&
                        NativePlayerObservationSource.FiniteNumber(unityToFeet((float)raw)) is double feet)
                    {
                        if (isSubmarine) {double depth=Math.Round(-feet);if (depth>=0 && depth<=10000) target.DepthFeet=depth;}
                        else {double alt=Math.Round(feet);if (alt>=0 && alt<=100000) target.AltitudeFeet=alt;}
                    }
                }
                else if ((isSubmarine ? subHeightNames : airHeightNames).TryGetValue(heightVal,out var band)) target.Vertical=band;
            }
            if (emcon) target.Emcon=true;
            for (int i=0;i<exists.Length;i++)
            {
                if (exists[i].Read(task) is not object tuple || !Equals(sensorTupleEnabled.Read(tuple),true)) continue;
                bool on=Equals(sensorTupleValue.Read(tuple),true);
                if (emcon && !on) continue;
                if (i==0) target.AirRadar=on;
                else if (i==1) target.SurfaceRadar=on;
                else if (i==2) target.ActiveSonar=on;
                else target.TowedSonar=on;
            }
            if (weaponStatus.Read(task) is object ws && Equals(weaponStatusEnabled.Read(ws),true) &&
                weaponStatusValue.Read(ws) is object wsVal && weaponStatusNames.TryGetValue(wsVal,out var posture))
                target.Posture=posture;
            if (returnToBaseOrder!=null && Equals(completionOrderVal,returnToBaseOrder)) target.Finish="return_to_base";
            else if (refuelOrder!=null && Equals(completionOrderVal,refuelOrder)) target.Finish="refuel";
            else if (returnToFormation) target.Finish="return_to_station";
            if (attack)
            {
                if (attackAmmo.Read(task) is string ammo && ammo.Length>0 && ammo.Length<=128 && ContractValidation.DisplayText(ammo))
                    target.AttackWeapon=ammo;
                if (attackCount.Read(task) is int rounds && rounds>=1 && rounds<=ContractValidation.MaximumPlatformRounds)
                    target.AttackRounds=rounds;
            }
        }
    }
}
