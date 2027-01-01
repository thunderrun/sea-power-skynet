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

public sealed class SurfaceEngagementStatus
{
    public string TaskId {get;internal set;}="";
    public string ActorId {get;internal set;}="";
    public long SceneGeneration {get;internal set;}
    public bool PresenceKnown {get;internal set;}
    public bool RequestPresent {get;internal set;}
    public bool CanRelease {get;internal set;}
    public int? RoundsRemaining {get;internal set;}
    public bool NativeExecutionAccepted {get;internal set;}
    public bool GunWindowEnded {get;internal set;}
    public bool GunExecutionObserved {get;internal set;}
    public bool ActorDestroyed {get;internal set;}
    public bool SalvoProcessed=>RoundsRemaining==0;
    public string ReasonCode {get;internal set;}="unverified";
}

/// <summary>
/// Main-thread finite point/contact scheduling primitive, disabled unless explicitly armed.
/// No selected ammunition/keys, native AI gates or UI. A guided profile resolves only the
/// admitted plot's target handle within execution; target truth never enters observations.
/// The caller still owns command admission/citations. Removing this exact queue request cannot
/// undo a launch or guarantee a weapon system has not already accepted native execution.
/// </summary>
public sealed class NativeSurfaceEngagement
{
    public const string HostileMode="finite-hostile-point-v1",KnownMode="finite-known-point-v1";
    public const string GuidedMode="finite-hostile-contact-v1", SalvoMode="finite-hostile-surface-salvo-v1";
    public const string PlatformMode="platform-command-v1";
    public const int MaximumAmmunitionEntries=64,MaximumWeaponOptions=8,MaximumEngagementQueue=64,MaximumRequests=1;
    private const int GunWindowSeconds=ContractValidation.SurfaceGunWindowSeconds, MaximumGunMounts=32;
    private const string MainGunAmmo="usn_cal_127mm";
    private readonly NativePlayerObservationSource source;
    private readonly Type vessel,submarine,defaultState;
    private readonly Member controllable,hasControl,destroyed,formation,manual,stateMachine,currentState,course,courseValue,currentOrder,orderValue,orderType,
        ammunition,ammunitionCount,entryKey,entryValue,parameters,ammoType,targetType,label,queue,shots,requestUid,center;
    private readonly object missileType,surfaceTarget,airTarget;
    private readonly Member? hasSecondaryTarget,secondaryTarget,ammoSubtype,despawned;
    private readonly object? projectileType;
    private readonly Member? actorParameters,gunMounts,mountExecuting,mountUid,mountInoperable,inoperableValue,mountOffline;
    private readonly MethodInfo? endMountTask,ammoCompatible;
    private readonly Func<object,string,bool,object?>? ammoSystems;
    private readonly ConstructorInfo makeGeo,makeTask;
    private readonly ConstructorInfo makeContactTask;
    private readonly Member? contactTarget;
    private readonly MethodInfo toLocal,add,remove,anyExecuting;
    private readonly Func<object,string,int> amount;
    private readonly Func<object,object,bool> requiresTarget;
    private readonly MethodInfo? defaultWeapon, ownPosition, chaffReady, launchChaff, chaffLaunchRound;
    private readonly Func<object,object,bool>? chaffRoundReady;
    private readonly Member? chaffMounts,chaffAmmo,chaffRounds,chaffRoundAmmo,chaffEmpty,airborne,helicopterAirborne;
    private readonly Type? helicopter;
    private readonly AirDefenseActivity? airDefense;
    private ConditionalWeakTable<object,Dictionary<string,string>> weaponIds=new ConditionalWeakTable<object,Dictionary<string,string>>();
    private readonly ConditionalWeakTable<object,string> cancelledReasons=new ConditionalWeakTable<object,string>();
    private readonly Dictionary<string,List<Owned>> owned=new Dictionary<string,List<Owned>>(StringComparer.Ordinal);
    private long cacheScene,nextWeapon;private int issued,nextTask;
    private sealed class Owned
    {
        public string Id="",ActorId="",AmmunitionCode="";public long Scene;public object Actor=null!,Task=null!;
        public NativePlayerObservationSource.ActorCleanupAuthority Authority=null!;
        public bool ReleaseAttempted;public int RequestedRounds;
        public bool IsGun;public double? GunDeadline;public bool GunExecutionObserved;
        public bool ExecutionObserved;
    }
    public NativeSurfaceEngagement(Assembly game,NativePlayerObservationSource source,bool observeNativeEngagements=false)
    {
        this.source=source;
        Type actor=game.GetType("SeaPower.ObjectBase",true)!,ammo=game.GetType("SeaPower.Ammunition",true)!,request=game.GetType("SeaPower.EngageTask",true)!;
        vessel=game.GetType("SeaPower.Vessel",true)!;submarine=game.GetType("SeaPower.Submarine",true)!;defaultState=game.GetType("VesselStates.Default",true)!;
        controllable=Bind(actor,"IsControllable");hasControl=Bind(actor,"HasControl");destroyed=Bind(actor,"IsDestroyed");despawned=TryBind(actor,"IsDespawned");formation=Bind(actor,"Formation");manual=Bind(actor,"_playerCommandOverride");
        stateMachine=Bind(actor,"StateMachine");currentState=Bind(stateMachine.ValueType,"CurrentState");course=Bind(actor,"CourseCommand");courseValue=Bind(course.ValueType,"Value");
        currentOrder=Bind(actor,"CurrentOrder");orderValue=Bind(currentOrder.ValueType,"Value");orderType=Bind(orderValue.ValueType,"OrderType");
        ammunition=Bind(actor,"AmmunitionNameToAmmunitionDictionary");ammunitionCount=Bind(ammunition.ValueType,"Count");
        Type pair=typeof(KeyValuePair<,>).MakeGenericType(typeof(string),ammo);entryKey=Bind(pair,"Key");entryValue=Bind(pair,"Value");
        parameters=Bind(ammo,"_ap");ammoType=Bind(parameters.ValueType,"_type");targetType=Bind(parameters.ValueType,"_targetType");
        label=Bind(parameters.ValueType,"_displayedName");
        var requiresTargetMethod=actor.GetMethod("DoesEngageRequiresTarget",new[] {parameters.ValueType}) ?? throw new MissingMethodException("explicit_weapon_target_requirement");
        {
            var pActor=Expression.Parameter(typeof(object),"a");
            var pData=Expression.Parameter(typeof(object),"d");
            requiresTarget=Expression.Lambda<Func<object,object,bool>>(
                Expression.Call(Expression.Convert(pActor,actor),requiresTargetMethod,Expression.Convert(pData,parameters.ValueType)),pActor,pData).Compile();
        }
        missileType=Enum.Parse(ammoType.ValueType,"Missile");surfaceTarget=Enum.Parse(targetType.ValueType,"ASuW");airTarget=Enum.Parse(targetType.ValueType,"AAW");
        if (AllowsSalvos)
        {
            hasSecondaryTarget=Bind(parameters.ValueType,"_hasSecondaryTargetType");
            secondaryTarget=Bind(parameters.ValueType,"_secondaryTargetType");
            projectileType=Enum.Parse(ammoType.ValueType,"Projectile");
            actorParameters=Bind(actor,"_obp");gunMounts=Bind(actorParameters.ValueType,"_gunWeapons");
            Type system=game.GetType("SeaPower.WeaponSystem",true)!;
            mountExecuting=Bind(system,"_executingEngageTask");mountUid=Bind(system,"_alignmentUID");
            endMountTask=system.GetMethod("EndEngageTask",new[] {typeof(bool)}) ?? throw new MissingMethodException("exact_gun_mount_stop");
        }
        queue=Bind(actor,"_currentEngageTasks");shots=Bind(request,"_shotsToFire");requestUid=Bind(request,"_uid");
        anyExecuting=actor.GetMethod("AnySystemExecutingEngageTask",BindingFlags.NonPublic|BindingFlags.Instance,null,new[] {typeof(int)},null)
            ?? throw new MissingMethodException("exact_native_engagement_execution");
        var amountMethod=actor.GetMethod("getAmmunitionAmountByName",new[] {typeof(string)}) ?? throw new MissingMethodException("owned_ammunition_amount");
        {
            var pActor=Expression.Parameter(typeof(object),"a");
            var pCode=Expression.Parameter(typeof(string),"c");
            amount=Expression.Lambda<Func<object,string,int>>(
                Expression.Call(Expression.Convert(pActor,actor),amountMethod,pCode),pActor,pCode).Compile();
        }
        Type geo=game.GetType("SeaPower.GeoPosition",true)!;
        center=Bind(game.GetType("SeaPower.Globals",true)!,"_currentCenterTile");
        makeGeo=geo.GetConstructor(new[] {typeof(double),typeof(double),typeof(double)}) ?? throw new MissingMethodException("engagement_geographic_point");
        toLocal=game.GetType("SeaPower.Utils",true)!.GetMethod("longLatToLocalV3",new[] {geo,center.ValueType}) ?? throw new MissingMethodException("known_point_conversion");
        makeTask=request.GetConstructor(new[] {typeof(string),toLocal.ReturnType,actor,typeof(int),typeof(int),typeof(bool),typeof(bool)}) ?? throw new MissingMethodException("finite_point_engagement_constructor");
        makeContactTask=request.GetConstructor(new[] {typeof(string),actor,actor,typeof(int),typeof(int),typeof(bool),typeof(bool)}) ?? throw new MissingMethodException("finite_contact_engagement_constructor");
        if (IsGuided) contactTarget=Bind(game.GetType("SeaPower.Vehicle",true)!,"Object");
        if (PlatformCommand)
        {
            ammoSubtype=Bind(parameters.ValueType,"_subType");
            airborne=Bind(game.GetType("SeaPower.Aircraft",true)!,"_isInFlight");
            helicopter=game.GetType("SeaPower.Helicopter",true)!;helicopterAirborne=Bind(helicopter,"_isInFlight");
            defaultWeapon=actor.GetMethod("GetDefaultAmmunitionForEngage",new[] {actor,typeof(bool)}) ?? throw new MissingMethodException("native_default_engagement_weapon");
            ownPosition=actor.GetMethod("getGeoPosition",Type.EmptyTypes) ?? throw new MissingMethodException("native_actor_position");
            Type chaff=game.GetType("SeaPower.WeaponSystemChaff",true)!;
            chaffMounts=Bind(actorParameters!.ValueType,"_chaffWeapons");chaffAmmo=Bind(chaff,"_ammoInUse");
            chaffReady=chaff.GetMethod("readyToLaunch",Type.EmptyTypes) ?? throw new MissingMethodException("native_chaff_readiness");
            launchChaff=chaff.GetMethod("launchChaff",Type.EmptyTypes) ?? throw new MissingMethodException("native_chaff_launch");
            chaffRounds=TryBind(chaff,"_rounds");
            if (chaffRounds!=null && chaffRounds.ValueType.IsGenericType)
            {
                Type roundType=chaffRounds.ValueType.GetGenericArguments()[0];
                chaffRoundAmmo=TryBind(roundType,"Ammo");
                chaffEmpty=TryBind(chaff,"_isEmpty");
                var chaffRoundReadyMethod=chaff.GetMethod("RoundReady",BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic,null,new[]{roundType},null);
                if (chaffRoundReadyMethod!=null)
                {
                    if (chaffRoundReadyMethod.IsPublic)
                    {
                        var pMount=Expression.Parameter(typeof(object),"m");
                        var pRound=Expression.Parameter(typeof(object),"r");
                        chaffRoundReady=Expression.Lambda<Func<object,object,bool>>(
                            Expression.Call(Expression.Convert(pMount,chaff),chaffRoundReadyMethod,Expression.Convert(pRound,roundType)),pMount,pRound).Compile();
                    }
                    else chaffRoundReady=(mount,round)=>chaffRoundReadyMethod.Invoke(mount,new[]{round}) is true;
                }
                chaffLaunchRound=chaff.GetMethod("LaunchRound",BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic,null,new[]{roundType,typeof(string)},null);
            }
            var ammoSystemsMethod=actor.GetMethod("GetWeaponSystemsForAmmunition",BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic,null,new[]{typeof(string),typeof(bool)},null);
            if (ammoSystemsMethod!=null)
            {
                var pActor=Expression.Parameter(typeof(object),"a");
                var pCode=Expression.Parameter(typeof(string),"c");
                var pFlag=Expression.Parameter(typeof(bool),"f");
                ammoSystems=Expression.Lambda<Func<object,string,bool,object?>>(
                    Expression.Convert(Expression.Call(Expression.Convert(pActor,actor),ammoSystemsMethod,pCode,pFlag),typeof(object)),pActor,pCode,pFlag).Compile();
            }
            ammoCompatible=actor.GetMethod("DoesAmmoMatchTarget",BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic,null,new[]{typeof(string),actor,typeof(bool)},null);
            Type weaponSystem=game.GetType("SeaPower.WeaponSystem",true)!;
            mountInoperable=TryBind(weaponSystem,"Inoperable");
            if (mountInoperable!=null) inoperableValue=TryBind(mountInoperable.ValueType,"Value");
            mountOffline=TryBind(weaponSystem,"_isOffline");
        }
        add=actor.GetMethod("AddEngageTask",new[] {request}) ?? throw new MissingMethodException("add_exact_engagement_request");
        remove=actor.GetMethod("RemoveEngageTask",new[] {request}) ?? throw new MissingMethodException("remove_exact_engagement_request");
        if (PlatformCommand && observeNativeEngagements) airDefense=new AirDefenseActivity(game,source,actor,request,queue,shots,destroyed,ammoType,missileType);
    }
    private static Member Bind(Type type,string name)=>NativePlayerObservationSource.Bind(type,name);
    private static Member? TryBind(Type type,string name) {try {return Bind(type,name);} catch {return null;}}
    private bool HasOperableMount(object actor,string code)
    {
        if (ammoSystems==null || mountInoperable==null || inoperableValue==null) return true;
        if (ammoSystems(actor,code,false) is not IList mounts || mounts.Count==0) return true;
        foreach (object? mount in mounts)
        {
            if (mount==null) continue;
            if (mountInoperable.Read(mount) is object state && inoperableValue.Read(state) is true) continue;
            if (mountOffline!=null && mountOffline.Read(mount) is true) continue;
            return true;
        }
        return false;
    }
    private bool IsSonobuoySubtype(object data)=>ammoSubtype!=null && Convert.ToString(ammoSubtype.Read(data),CultureInfo.InvariantCulture)=="Sonobuoy";
    public static bool SupportsMode(string mode)=>mode==HostileMode || mode==KnownMode || mode==GuidedMode || mode==SalvoMode || mode==PlatformMode;
    public bool PlatformCommand=>source.SurfaceEngagementMode==PlatformMode;
    public bool AllowsUnidentified=>PlatformCommand || source.SurfaceEngagementMode==KnownMode;
    public bool AllowsSalvos=>PlatformCommand || source.SurfaceEngagementMode==SalvoMode;
    public bool IsGuided=>AllowsSalvos || source.SurfaceEngagementMode==GuidedMode;
    public int MaximumRounds=>PlatformCommand ? ContractValidation.MaximumPlatformRounds : AllowsSalvos ? ContractValidation.MaximumSurfaceSalvoRounds : 1;
    private int RequestLimit=>AllowsSalvos ? ContractValidation.MaximumSurfaceSalvoRequests : MaximumRequests;
    public int RequestsIssued=>issued;
    internal string? PreviewWeaponCode(long scene,object actor,string weaponId)
    {
        if(cacheScene!=scene||!weaponIds.TryGetValue(actor,out var codes))return null;
        foreach(var choice in codes)if(choice.Value==weaponId)return choice.Key;
        return null;
    }
    private int MaxConcurrentOwned=>PlatformCommand ? ContractValidation.MaximumOwnedTasksPerUnit-1 : 1;
    private List<Owned>? ActorOwned(string actorId)=>owned.TryGetValue(actorId,out var list) && list.Count>0 ? list : null;
    private Owned? FindOwned(string actorId,string? taskId=null)
    {
        if (ActorOwned(actorId) is not { } list) return null;
        if (taskId==null) return list[0];
        foreach (var item in list) if (item.Id==taskId) return item;
        return null;
    }
    private bool TryFindReadyChaffRound(object mount,object ammo,out object? round)
    {
        round=null;
        if (chaffRounds!=null && chaffRoundAmmo!=null && chaffRoundReady!=null)
        {
            if (chaffEmpty!=null && chaffEmpty.Read(mount) is true) return false;
            if (chaffRounds.Read(mount) is not IList rounds) return false;
            for (int i=0;i<rounds.Count;i++)
                if (rounds[i] is object candidate && ReferenceEquals(chaffRoundAmmo.Read(candidate),ammo) && chaffRoundReady(mount,candidate))
                {round=candidate;return true;}
            return false;
        }
        return ReferenceEquals(chaffAmmo!.Read(mount),ammo) && (bool)chaffReady!.Invoke(mount,null)!;
    }
    private bool HasReadyChaffMount(object actor,object? ammo)
    {
        if (ammo==null || chaffMounts==null || chaffAmmo==null || chaffReady==null || actorParameters==null) return false;
        if (chaffMounts.Read(actorParameters.Read(actor)) is not IList mounts) return false;
        foreach (object? mount in mounts)
            if (mount!=null && TryFindReadyChaffRound(mount,ammo,out _)) return true;
        return false;
    }
    private int Remaining(string actorId)=>PlatformCommand ? Math.Max(0,MaxConcurrentOwned-(ActorOwned(actorId)?.Count ?? 0)) : RequestLimit-issued;
    private void CountRequest(string actorId)=>issued++;
    private object? Actor(long scene,string actor,out string reason)
    {
        reason="engagement_backend_unarmed";
        if (source.SurfaceEngagementMode==null) return null;
        object? value=source.ResolveControlledActor(scene,actor);reason="stale_or_foreign_actor";
        if (value==null) return null;
        if (PlatformCommand && source.CommandsOwnedPlatform(scene)) return source.Kind(value)!=UnitKind.Unknown ? value : null;
        if (PlatformCommand && source.IsAircraft(value)) return value;
        reason="independent_surface_actor_required";
        return source.CommandsSurfaceActor(scene,actor) && vessel.IsInstanceOfType(value) && !submarine.IsInstanceOfType(value) ? value : null;
    }
    private string? Preflight(object actor)
    {
        if ((bool)destroyed.Read(actor)! || !(bool)controllable.Read(actor)! || !(bool)hasControl.Read(actor)!) return "actor_not_controllable";
        if (PlatformCommand && source.IsAircraft(actor))
            return (bool)(helicopter!.IsInstanceOfType(actor) ? helicopterAirborne : airborne)!.Read(actor)! ? null : "aircraft_not_airborne";
        if (PlatformCommand) return null; // Temporary tactical movement states do not prohibit weapon requests.
        if (formation.Read(actor)!=null) return "unsupported_formation_control";
        if ((bool)manual.Read(actor)!) return "human_override";
        object? machine=stateMachine.Read(actor);
        if (machine==null || currentState.Read(machine)?.GetType()!=defaultState || courseValue.Read(course.Read(actor))!=null) return "competing_movement_controller";
        object? order=orderValue.Read(currentOrder.Read(actor));
        if (order==null || Convert.ToInt32(orderType.Read(order),CultureInfo.InvariantCulture)!=0) return "existing_native_order";
        return null;
    }
    public SurfaceWeapons CaptureWeapons(long scene,string actorId)
    {
        var result=new SurfaceWeapons {RemainingRequestBudget=source.SurfaceEngagementMode==null ? 0 : Remaining(actorId)};object? actor=Actor(scene,actorId,out string reason);result.ReasonCode=reason;
        if (actor==null) return result;
        if (cacheScene!=scene) {weaponIds=new ConditionalWeakTable<object,Dictionary<string,string>>();nextWeapon=0;cacheScene=scene;}
        object? dictionary=ammunition.Read(actor);
        if (dictionary==null) {result.ReasonCode="owned_ammunition_unavailable";return result;}
        if ((int)ammunitionCount.Read(dictionary)!>MaximumAmmunitionEntries) {result.ReasonCode="owned_ammunition_limit";return result;}
        var codes=weaponIds.GetValue(actor,_=>new Dictionary<string,string>(StringComparer.Ordinal));
        var entries=new List<SurfaceWeapon>();
        foreach (object entry in (IEnumerable)dictionary)
        {
            string? code=entryKey.Read(entry) as string;object? ammo=entryValue.Read(entry);object? data=ammo==null ? null : parameters.Read(ammo);
            if (string.IsNullOrEmpty(code) || code!.Length>128 || data==null) continue;
            object? type=ammoType.Read(data);
            bool gun=AllowsSalvos && (PlatformCommand || code==MainGunAmmo) && Equals(type,projectileType);
            if (!PlatformCommand && !gun && !Equals(type,missileType)) continue;
            object? primary=targetType.Read(data), secondary=AllowsSalvos && (bool)hasSecondaryTarget!.Read(data)! ? secondaryTarget!.Read(data) : null;
            if (!PlatformCommand && ((!Equals(primary,surfaceTarget) && !Equals(secondary,surfaceTarget)) || (!IsGuided && requiresTarget(actor,data)))) continue;
            if (entries.Count==(PlatformCommand ? MaximumAmmunitionEntries : MaximumWeaponOptions)) {result.ReasonCode="supported_weapon_limit";return result;}
            if (!codes.TryGetValue(code,out var weaponId))
            {
                if (!PlatformCommand && nextWeapon>=16) {result.ReasonCode="weapon_reference_limit";return result;}
                weaponId="weapon-"+(++nextWeapon).ToString(CultureInfo.InvariantCulture);codes.Add(code,weaponId);
            }
            string? text=label.Read(data) as string;int count=amount(actor,code);
            string? typeName=PlatformCommand ? Convert.ToString(type,CultureInfo.InvariantCulture) : null;
            // Stock sonobuoys have primary type Bomb and subtype Sonobuoy.
            if (IsSonobuoySubtype(data)) typeName="Sonobuoy";
            bool aircraftSonobuoy=typeName=="Sonobuoy" && source.IsAircraft(actor);
            entries.Add(new SurfaceWeapon {WeaponId=weaponId,AmmunitionCode=code,Label=ContractValidation.DisplayText(text) ? text : null,AvailableRounds=count<0 ? (int?)null : count,
                AlsoAirDefense=AllowsSalvos && (Equals(primary,airTarget) || Equals(secondary,airTarget)),GunWindowSeconds=!PlatformCommand && gun ? GunWindowSeconds : 0,
                WeaponType=typeName,AcceptsPoint=PlatformCommand && typeName!="Chaff" && typeName!="Noisemaker" && (aircraftSonobuoy || !requiresTarget(actor,data)),
                ReadyToLaunch=PlatformCommand ? typeName=="Chaff" ? HasReadyChaffMount(actor,ammo) : typeName!="Noisemaker" && !HasOperableMount(actor,code) ? false : (bool?)null : (bool?)null,
                TargetRoles=PlatformCommand ? Convert.ToString(primary,CultureInfo.InvariantCulture)+(secondary==null ? "" : ","+Convert.ToString(secondary,CultureInfo.InvariantCulture)) : null});
        }
        result.Known=true;result.ReasonCode=PlatformCommand ? "owned_platform_inventory" : AllowsSalvos ? "owned_surface_capable_salvo_options" : IsGuided ? "owned_contact_guided_missiles_only" : "owned_point_launch_missiles_only";result.Entries=entries.ToArray();return result;
    }
    private IList Queue(object actor)
    {
        var list=queue.Read(actor) as IList ?? throw new InvalidOperationException("engagement_queue_unavailable");
        if (list.Count>MaximumEngagementQueue) throw new InvalidOperationException("engagement_queue_limit");
        return list;
    }
    private object? FindRequest(Owned item)
    {
        foreach (object request in Queue(item.Actor))
            if (ReferenceEquals(request,item.Task) || (item.IsGun && Equals(requestUid.Read(request),requestUid.Read(item.Task)))) return request;
        return null;
    }
    private bool Present(Owned item)=>FindRequest(item)!=null;

    private bool IsExecuting(Owned item)=>(bool)anyExecuting.Invoke(item.Actor,new[] {requestUid.Read(item.Task)})!;
    private void StopGunMounts(Owned item)
    {
        if (!IsExecuting(item)) return;
        object? parametersValue=actorParameters!.Read(item.Actor);
        if (parametersValue==null || !(gunMounts!.Read(parametersValue) is IList mounts) || mounts.Count>MaximumGunMounts)
            throw new InvalidOperationException("owned_gun_mounts_unavailable");
        foreach (object? mount in mounts)
            if (mount!=null && (bool)mountExecuting!.Read(mount)! && Equals(mountUid!.Read(mount),requestUid.Read(item.Task)))
                endMountTask!.Invoke(mount,new object[] {true});
    }
    public bool CanStart(long scene,string actorId,out string reason)
    {
        object? actor=Actor(scene,actorId,out reason);if (actor==null) return false;
        if (!PlatformCommand && Remaining(actorId)<=0) {reason="engagement_request_budget_exhausted";return false;}
        if (ActorOwned(actorId)?.Count>=MaxConcurrentOwned) {reason="owned_engagement_request_present";return false;}
        string? blocked=Preflight(actor);if (blocked!=null) {reason=blocked;return false;}
        if (!PlatformCommand && Queue(actor).Count!=0) {reason="existing_native_engagement_work";return false;}
        if (PlatformCommand && queue.Read(actor) is IList currentQueue && currentQueue.Count>=MaximumEngagementQueue) {reason="engagement_queue_limit";return false;}
        reason="finite_point_request_eligible";return true;
    }
    internal bool TryResolveRouteSonobuoy(long scene,string actorId,string weaponId,out string? code,out string reason)
    {
        code=null;reason="unsupported_sonobuoy_route_actor";
        if (!PlatformCommand || !CanStart(scene,actorId,out reason)) return false;
        object? actor=source.ResolveControlledActor(scene,actorId);
        if (actor==null || !source.IsAircraft(actor)) {reason="unsupported_sonobuoy_route_actor";return false;}
        var inventory=CaptureWeapons(scene,actorId);
        foreach (var offer in inventory.Entries)
            if (offer.WeaponId==weaponId && offer.WeaponType=="Sonobuoy" && offer.AvailableRounds>0)
                foreach (object entry in (IEnumerable)ammunition.Read(actor)!)
                    if (Equals(entryKey.Read(entry),offer.AmmunitionCode) && entryValue.Read(entry) is object item && parameters.Read(item) is object data &&
                        IsSonobuoySubtype(data) && !requiresTarget(actor,data))
                    {code=offer.AmmunitionCode;return true;}
        reason="owned_sonobuoy_unavailable";return false;
    }
    internal void RecordRouteSonobuoyRequest(string actorId)=>CountRequest(actorId);

    internal bool TryResolveWaypointWeapon(long scene,string actorId,string weaponId,int rounds,bool hasTarget,out string? code,out int? buoyStock)
    {
        code=null;buoyStock=null;var inventory=CaptureWeapons(scene,actorId);
        if (!inventory.Known) return false;
        foreach (var offer in inventory.Entries)
            if (offer.WeaponId==weaponId && (offer.AvailableRounds==null || offer.AvailableRounds>0) &&
                offer.ReadyToLaunch!=false && (hasTarget || offer.AcceptsPoint) && offer.WeaponType is not ("Chaff" or "Noisemaker") && (offer.GunWindowSeconds==0 || rounds==1))
            {code=offer.AmmunitionCode;if (offer.WeaponType=="Sonobuoy") buoyStock=offer.AvailableRounds;return true;}
        return false;
    }

    public bool TryStart(long scene,string actorId,string trackId,string weaponId,out string taskId,out string reason)
        =>TryStart(scene,actorId,trackId,weaponId,1,out taskId,out reason);
    public bool TryStart(long scene,string actorId,string? trackId,string? weaponId,int rounds,out string taskId,out string reason,GeoPoint? explicitPoint=null)
    {
        taskId="";reason="finite_round_limit";
        if (rounds<1 || rounds>MaximumRounds || !CanStart(scene,actorId,out reason)) return false;
        var authority=source.RetainCleanupAuthority(scene,actorId);if (authority==null) {reason="stale_or_foreign_actor";return false;}
        object? reportedVehicle=null;
        GeoPoint? destination=explicitPoint;
        if (trackId!=null)
        {
            if (!source.TryResolveReportedContact(scene,trackId,out reportedVehicle,out destination,out var affiliation)) {reason="reported_contact_position_unavailable";return false;}
            if (!PlatformCommand && affiliation!=ContactAffiliation.Hostile && (!AllowsUnidentified || affiliation!=ContactAffiliation.Unknown)) {reason="reported_hostile_contact_required";return false;}
        }
        else if (!PlatformCommand) {reason="reported_contact_position_unavailable";return false;}
        bool guided=IsGuided && trackId!=null;
        object? target=guided ? contactTarget!.Read(reportedVehicle) : null;
        if (guided && (target==null || (!PlatformCommand && AllowsSalvos && (!vessel.IsInstanceOfType(target) || submarine.IsInstanceOfType(target)))))
            {reason="reported_contact_execution_target_unavailable";return false;}
        var inventory=CaptureWeapons(scene,actorId);SurfaceWeapon? offer=null;
        if (PlatformCommand && guided && weaponId==null)
        {
            string? selected=defaultWeapon!.Invoke(authority.Actor,new[] {target,(object)false}) as string;
            if (selected==null || selected.Length==0 || !weaponIds.TryGetValue(authority.Actor,out var codes) ||
                !codes.TryGetValue(selected,out weaponId)) {reason="native_no_default_weapon";return false;}
        }
        foreach (var item in inventory.Entries) if (item.WeaponId==weaponId) offer=item;
        bool gun=offer!=null && AllowsSalvos && (PlatformCommand ? offer.WeaponType=="Projectile" : offer.GunWindowSeconds>0);
        if (!PlatformCommand && gun && rounds!=1) {reason="gun_request_requires_one_window";return false;}
        int taskRounds=gun ? 1 : rounds;
        bool aircraft=source.IsAircraft(authority.Actor);
        if (!inventory.Known || offer==null || offer.AmmunitionCode is not string ammunitionCode ||
            ((!PlatformCommand || aircraft) && (offer.AvailableRounds==null || offer.AvailableRounds<taskRounds))) {reason="owned_weapon_unavailable";return false;}
        if (PlatformCommand && offer.WeaponType!="Chaff" && offer.WeaponType!="Noisemaker" && !HasOperableMount(authority.Actor,ammunitionCode))
            {reason="no_operable_weapon_mount";return false;}
        if (PlatformCommand && guided && target!=null && ammoCompatible!=null &&
            !(bool)ammoCompatible.Invoke(authority.Actor,new[]{ammunitionCode,target,(object)true})!)
            {reason="weapon_incompatible_with_target";return false;}
        bool launch=trackId==null && explicitPoint==null;
        if (explicitPoint!=null && (!PlatformCommand || !offer.AcceptsPoint)) {reason="weapon_requires_target_or_launch_order";return false;}
        bool sonobuoy=aircraft && offer.WeaponType=="Sonobuoy";
        if (launch && offer.WeaponType!="Chaff" && offer.WeaponType!="Noisemaker" && !sonobuoy) {reason="weapon_has_no_untargeted_launch";return false;}
        if (launch && offer.WeaponType=="Chaff")
        {
            // The broad ship chaff command fires every ready mount. Select only a ready
            // mount currently loaded with the requested owned ammunition instead.
            var ammunitionData=ammunition.Read(authority.Actor);
            object? requested=null;
            foreach (object entry in (IEnumerable)ammunitionData!)
                 if (Equals(entryKey.Read(entry),ammunitionCode)) {requested=entryValue.Read(entry);break;}
            if (requested!=null && chaffMounts!.Read(actorParameters!.Read(authority.Actor)) is IList mounts)
                foreach (object? mount in mounts)
                    if (mount!=null && TryFindReadyChaffRound(mount,requested,out object? round))
                    {
                        if (round!=null && chaffLaunchRound!=null) chaffLaunchRound.Invoke(mount,new[]{round,"release"});
                        else launchChaff!.Invoke(mount,null);
                        CountRequest(actorId);reason="native_chaff_order_returned_check_observation";return true;
                    }
            reason="no_ready_chaff_mount";return false;
        }
        double? gunDeadline=null;
        if (!PlatformCommand && gun)
        {
            if (!source.TryReadOwnedClock(authority,out double now)) {reason="owned_gun_clock_unavailable";return false;}
            gunDeadline=now+GunWindowSeconds;
        }
        object task;
        if (guided)
        {
             task=makeContactTask.Invoke(new object[] {ammunitionCode,target!,authority.Actor,taskRounds,1000,false,false});
        }
        else
        {
            if (launch && sonobuoy) destination=source.Point(ownPosition!.Invoke(authority.Actor,null));
            object point=launch && !sonobuoy ? ownPosition!.Invoke(authority.Actor,null)! : makeGeo.Invoke(new object[] {destination!.LatitudeDegrees,destination.LongitudeDegrees,0d});
            object local=toLocal.Invoke(null,new[] {point,center.Read()})!;
             task=makeTask.Invoke(new object[] {ammunitionCode,local,authority.Actor,taskRounds,1000,false,false});
        }
        var resource=new Owned {Id="engagement-"+(++nextTask).ToString(CultureInfo.InvariantCulture),ActorId=actorId,AmmunitionCode=ammunitionCode,Scene=scene,Actor=authority.Actor,Authority=authority,Task=task,RequestedRounds=taskRounds,IsGun=gun,GunDeadline=gunDeadline};
        if (!owned.TryGetValue(actorId,out var list)) {list=new List<Owned>();owned[actorId]=list;}
        list.Add(resource);CountRequest(actorId);taskId=resource.Id;
        try {add.Invoke(resource.Actor,new[] {task});}
        catch (Exception exception) when (!(exception is OutOfMemoryException)) {reason="native_engagement_admission_fault_cleanup_required";return false;}
        if (!Present(resource)) {reason="native_engagement_admission_unconfirmed";return false;}
        reason=guided ? "native_contact_request_admitted_not_launch" : "native_point_request_admitted_not_launch";return true;
    }
    // Single-resource access for the legacy finite engagement probes.
    public SurfaceEngagementStatus Inspect()
    {
        if (owned.Count>1) throw new InvalidOperationException("explicit_actor_required_for_group_inspection");
        foreach (var actor in owned.Keys) return Inspect(actor);
        return new SurfaceEngagementStatus();
    }
    private bool OwnsTask(object task)
    {
        foreach (var list in owned.Values)
            foreach (var item in list)
                if (ReferenceEquals(item.Task,task)) return true;
        return false;
    }
    public void RecordNativeCancellation(object? task,string? reasonKey)
    {
        if (task==null || !OwnsTask(task)) return;
        string code=reasonKey switch {
            "Issue_CantSeeTarget"=>"native_engagement_cancelled_cant_see_target",
            "Weapon_TargetIsNotInFiringArcs"=>"native_engagement_cancelled_not_in_firing_arc",
            "Weapon_NoLauncherAvailable"=>"native_engagement_cancelled_no_launcher",
            "Weapon_LaunchersEmpty"=>"native_engagement_cancelled_launchers_empty",
            _=>"native_engagement_cancelled"
        };
        cancelledReasons.Remove(task);
        cancelledReasons.Add(task,code);
    }
    private bool IsActorDestroyed(object actor)=>(bool)destroyed.Read(actor)! || (despawned!=null && despawned.Read(actor) is true);
    private SurfaceEngagementStatus InspectItem(Owned item)
    {
        var result=new SurfaceEngagementStatus {TaskId=item.Id,ActorId=item.ActorId,SceneGeneration=item.Scene};
        var state=source.InspectCleanupAuthority(item.Authority);
        if (state==NativePlayerObservationSource.CleanupAuthorityState.Invalid) {result.ReasonCode="actor_or_authority_changed";return result;}
        if (IsActorDestroyed(item.Actor))
        {
            result.PresenceKnown=true;result.RequestPresent=false;result.CanRelease=true;result.ActorDestroyed=true;
            result.ReasonCode="actor_destroyed";
            return result;
        }
        if (state!=NativePlayerObservationSource.CleanupAuthorityState.OwnedInRegistry) {result.ReasonCode="actor_or_authority_changed";return result;}
        result.RequestPresent=Present(item);result.PresenceKnown=true;result.CanRelease=!result.RequestPresent || !item.ReleaseAttempted;
        if (item.IsGun)
        {
            // The queue may retire before the mount stops. Keep the owned resource until
            // the mount ends (or the legacy salvo window expires); a queue counter is not a shell count.
            bool executing=IsExecuting(item);
            item.GunExecutionObserved|=executing;
            result.RequestPresent|=executing;
            result.CanRelease=!item.ReleaseAttempted;
            result.GunExecutionObserved=item.GunExecutionObserved;
            result.GunWindowEnded=item.GunDeadline is double deadline && source.TryReadOwnedClock(item.Authority,out double now) && now>=deadline;
            result.ReasonCode=executing ? "native_gun_mount_active_not_effect_proof" :
                !result.RequestPresent && cancelledReasons.TryGetValue(item.Task,out var gunCancel) ? gunCancel :
                "native_gun_request_pending_not_fire_proof";
            return result;
        }
        int remaining=(int)shots.Read(item.Task)!;result.RoundsRemaining=remaining>=0 && remaining<=item.RequestedRounds ? remaining : (int?)null;
        bool executingNow=IsExecuting(item);
        if (executingNow || (result.RoundsRemaining is int left && left<item.RequestedRounds)) item.ExecutionObserved=true;
        if (!result.RequestPresent)
        {
            string? cancelled=cancelledReasons.TryGetValue(item.Task,out var cancelCode) ? cancelCode : null;
            bool ammoEmpty=item.AmmunitionCode.Length>0 && amount(item.Actor,item.AmmunitionCode)<=0;
            if (cancelled=="native_engagement_cancelled_no_launcher" && ammoEmpty) cancelled="native_engagement_cancelled_launchers_empty";
            // The native final-round path removes the scheduler entry without zeroing its salvo counter.
            // Latching exact-UID mount execution or round decrements preserves handoff when the mount
            // finishes launching between polls or empties the final launcher.
            bool emptyAfterHandoff=cancelled=="native_engagement_cancelled_launchers_empty" && item.ExecutionObserved && ammoEmpty;
            result.NativeExecutionAccepted=executingNow || (item.ExecutionObserved && (cancelled==null || emptyAfterHandoff));
            if (result.NativeExecutionAccepted) cancelled=null;
            result.ReasonCode=result.NativeExecutionAccepted ? "native_request_handed_off_not_launch_proof" : result.SalvoProcessed ? "native_salvo_processed_not_launch_proof" :
                cancelled ?? "native_point_request_absent_not_launch_proof";
        }
        else
        {
            result.ReasonCode=result.SalvoProcessed ? "native_salvo_processed_not_launch_proof" :
                IsGuided ? "native_contact_request_pending_not_launch" : "native_point_request_pending_not_launch";
        }
        return result;
    }
    public SurfaceEngagementStatus Inspect(string actorId)=>FindOwned(actorId) is { } item ? InspectItem(item) : new SurfaceEngagementStatus();
    public SurfaceEngagementStatus Inspect(string actorId,string taskId)=>FindOwned(actorId,taskId) is { } item ? InspectItem(item) : new SurfaceEngagementStatus();
    public SurfaceEngagementStatus[] InspectAll(string actorId)
    {
        if (ActorOwned(actorId) is not { } list) return Array.Empty<SurfaceEngagementStatus>();
        var results=new SurfaceEngagementStatus[list.Count];
        for (int i=0;i<list.Count;i++) results[i]=InspectItem(list[i]);
        return results;
    }
    public bool HasTask(string actorId,string taskId)=>FindOwned(actorId,taskId)!=null;
    internal bool TryReadOwnedClock(string actor,out double simulation)
    {
        simulation=0;
        if (FindOwned(actor) is not { } item) return false;
        var state=source.InspectCleanupAuthority(item.Authority);
        if (state==NativePlayerObservationSource.CleanupAuthorityState.Invalid) return false;
        if (state==NativePlayerObservationSource.CleanupAuthorityState.OwnedInRegistry) return source.TryReadOwnedClock(item.Authority,out simulation);
        return IsActorDestroyed(item.Actor) && source.TryReadDestroyedActorClock(item.Authority,out simulation);
    }
    internal bool TryReadOwnedClock(string actor,string taskId,out double simulation)
    {
        simulation=0;
        if (FindOwned(actor,taskId) is not { } item) return false;
        var state=source.InspectCleanupAuthority(item.Authority);
        if (state==NativePlayerObservationSource.CleanupAuthorityState.Invalid) return false;
        if (state==NativePlayerObservationSource.CleanupAuthorityState.OwnedInRegistry) return source.TryReadOwnedClock(item.Authority,out simulation);
        return IsActorDestroyed(item.Actor) && source.TryReadDestroyedActorClock(item.Authority,out simulation);
    }
    public void ProjectCapabilities(ObservationEnvelope observation)
    {
        if (source.SurfaceEngagementMode==null) return;
        var defending=airDefense?.InFlightWork();
        foreach (var actor in observation.OwnUnits)
        {
            bool ownedPlatform=PlatformCommand && source.CommandsOwnedPlatform(observation.SceneGeneration);
            bool air=PlatformCommand && actor.Kind is UnitKind.Aircraft or UnitKind.Helicopter;
            if (ownedPlatform ? actor.Kind==UnitKind.Unknown : !air && (actor.Kind!=UnitKind.Surface || !source.CommandsSurfaceActor(observation.SceneGeneration,actor.ActorId))) continue;
            var inventory=CaptureWeapons(observation.SceneGeneration,actor.ActorId);
            if (airDefense!=null && source.ResolveControlledActor(observation.SceneGeneration,actor.ActorId) is object nativeActor)
                airDefense.Project(nativeActor,defending!.TryGetValue(nativeActor,out var inFlight)?inFlight:null,actor);
            bool hasOwned=ActorOwned(actor.ActorId)!=null;
            if (ownedPlatform && inventory.Known && inventory.Entries.Length==0 && !hasOwned) continue;
            actor.SurfaceWeapons=inventory;
            bool stocked=false;foreach (var entry in actor.SurfaceWeapons.Entries) if (entry.AvailableRounds>0) stocked=true;
            bool eligible=actor.SurfaceWeapons.Known && ((PlatformCommand && !air) || stocked) && (AllowsSalvos || actor.OwnedTasks.Length==0) && CanStart(observation.SceneGeneration,actor.ActorId,out _);
            var capability=new ActionCapability {Availability=eligible ? Availability.Eligible : Availability.Unavailable,Reason=eligible ? CapabilityReason.Supported : CapabilityReason.ActorUnavailable};
            if (IsGuided) actor.EngageContact=capability;else actor.EngageEstimate=capability;
            if (PlatformCommand && actor.OwnedTasks.Length==0) actor.CancelOwnTask=new ActionCapability {Availability=Availability.Unavailable,Reason=CapabilityReason.ActorUnavailable};
            var statuses=InspectAll(actor.ActorId);
            if (statuses.Length==0) continue;
            var projected=new List<OwnedTaskObservation>(actor.OwnedTasks.Length+statuses.Length);
            if (AllowsSalvos) projected.AddRange(actor.OwnedTasks);
            bool anyReleasable=false;
            foreach (var status in statuses)
            {
                if (projected.Count>=ContractValidation.MaximumOwnedTasksPerUnit) break;
                projected.Add(new OwnedTaskObservation {TaskId=status.TaskId,Kind=IsGuided ? CommandKind.EngageContact : CommandKind.EngageEstimate,
                    State=status.RequestPresent ? OwnedTaskState.NativeRunning : OwnedTaskState.Interrupted,LastUpdateSimulationSeconds=observation.SimulationSeconds,ReasonCode=status.ReasonCode});
                anyReleasable|=status.CanRelease;
            }
            if (!AllowsSalvos)
            {
                actor.Navigation=new ActionCapability {Availability=Availability.Unavailable,Reason=CapabilityReason.ActorUnavailable};actor.MaximumWaypoints=0;
            }
            actor.OwnedTasks=projected.ToArray();
            if (!AllowsSalvos || anyReleasable)
                actor.CancelOwnTask=new ActionCapability {Availability=anyReleasable ? Availability.Eligible : Availability.Unavailable,Reason=anyReleasable ? CapabilityReason.Supported : CapabilityReason.ActorUnavailable};
        }
    }
    public bool TryRelease(string taskId,out string reason)
    {
        foreach (var list in owned.Values)
            foreach (var item in list)
                if (item.Id==taskId) return TryRelease(item.ActorId,taskId,out reason);
        reason="foreign_or_unknown_task";return false;
    }
    private void RemoveOwned(string actorId,Owned item)
    {
        if (owned.TryGetValue(actorId,out var list))
        {
            list.Remove(item);
            if (list.Count==0) owned.Remove(actorId);
        }
    }
    public bool TryRelease(string actorId,string taskId,out string reason)
    {
        if (FindOwned(actorId,taskId) is not { } item) {reason="foreign_or_unknown_task";return false;}
        var state=source.InspectCleanupAuthority(item.Authority);
        if (state==NativePlayerObservationSource.CleanupAuthorityState.Invalid) {reason="actor_or_authority_changed";return false;}
        if (IsActorDestroyed(item.Actor))
        {
            // A destroyed or despawned actor can no longer execute weapon tasks; best-effort clear any
            // leftover entries while the wreck is still in the registry, then retire the owned record.
            if (state==NativePlayerObservationSource.CleanupAuthorityState.OwnedInRegistry)
            {
                try
                {
                    if (item.IsGun)
                    {
                        var request=FindRequest(item);
                        if (request!=null) remove.Invoke(item.Actor,new[] {request});
                        StopGunMounts(item);
                    }
                    else if (Present(item)) remove.Invoke(item.Actor,new[] {item.Task});
                }
                catch (Exception exception) when (!(exception is OutOfMemoryException)) {}
            }
            RemoveOwned(actorId,item);reason="actor_destroyed";return true;
        }
        if (state!=NativePlayerObservationSource.CleanupAuthorityState.OwnedInRegistry) {reason="actor_or_authority_changed";return false;}
        try
        {
            if (item.IsGun)
            {
                if (item.ReleaseAttempted) {reason="native_engagement_cleanup_already_attempted";return false;}
                item.ReleaseAttempted=true;
                var request=FindRequest(item);
                if (request!=null) remove.Invoke(item.Actor,new[] {request});
                StopGunMounts(item);
                if (Present(item) || IsExecuting(item))
                    {reason="native_engagement_cleanup_unconfirmed";return false;}
                RemoveOwned(actorId,item);reason="exact_native_gun_request_ended";return true;
            }
            if (Present(item))
            {
                if (item.ReleaseAttempted) {reason="native_engagement_cleanup_already_attempted";return false;}
                item.ReleaseAttempted=true;remove.Invoke(item.Actor,new[] {item.Task});
            }
            if (Present(item)) {reason="native_engagement_cleanup_unconfirmed";return false;}
        }
        catch (Exception exception) when (!(exception is OutOfMemoryException)) {reason="native_engagement_cleanup_fault_unconfirmed";return false;}
        RemoveOwned(actorId,item);reason="exact_point_request_absent_handoff_may_continue";return true;
    }
}
