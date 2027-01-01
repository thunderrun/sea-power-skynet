using System;
using System.Collections.Generic;
using System.Reflection;
using System.Reflection.Emit;
using System.Runtime.CompilerServices;
using System.Threading;
using HarmonyLib;
using SeaPower;
using SeaPowerAi.Adapter.Core;
using UnityEngine;

namespace SeaPowerAi.PlayerBridge;

// Optional spectator hooks. Each reports an observed effect, with no change to the stock producer.
internal sealed class CinemaNativeCues
{
    private static readonly Harmony harmony=new Harmony("studio.heyu.seapower.cinema.cues");
    private static CinemaNativeCues? active;
    private readonly NativePlayerObservationSource source;
    private readonly CinemaCamera camera;
    private readonly FieldInfo owner=AccessTools.Field(typeof(BaseSystem),"_baseObject"),deck=AccessTools.Field(typeof(FlightDeckTask),"_flightDeck");
    private static readonly Dictionary<Type,FieldInfo> tasks=new Dictionary<Type,FieldInfo>();
    private readonly ConditionalWeakTable<object,object> filmedFinals=new ConditionalWeakTable<object,object>();
    private readonly ConditionalWeakTable<ObjectBase,HashSet<(string Actor,string Track)>> identificationCues=new ConditionalWeakTable<ObjectBase,HashSet<(string,string)>>();
    private readonly Dictionary<WeaponBase,CinemaLink.Lock> locks=new Dictionary<WeaponBase,CinemaLink.Lock>();
    private readonly List<(WeaponBase Shot,string Id,string Launcher,float At)> awaitingPlot=new List<(WeaponBase,string,string,float)>();
    private readonly List<WeaponBase> expired=new List<WeaponBase>();
    private sealed class Burst { internal float RayAt, CueAt, RefuelAt; }
    private readonly ConditionalWeakTable<ObjectBase,Burst> bursts=new ConditionalWeakTable<ObjectBase,Burst>();
    private sealed class Focus { public ObjectBase? Target; }
    private readonly ConditionalWeakTable<WeaponBase,Focus> incoming=new ConditionalWeakTable<WeaponBase,Focus>();
    private bool locksChanged;private float nextLockCheck;
    private static readonly AccessTools.FieldRef<SeekerBase,ObjectBase> lockTarget=AccessTools.FieldRefAccess<SeekerBase,ObjectBase>("_lockedOnTarget");
    private static readonly AccessTools.FieldRef<WeaponBase,bool> launched=AccessTools.FieldRefAccess<WeaponBase,bool>("_isLaunched");
    private int thread;
    private static bool installed;
    internal CinemaNativeCues(NativePlayerObservationSource source,CinemaCamera camera){this.source=source;this.camera=camera;}
    internal void Start(){
        thread=Thread.CurrentThread.ManagedThreadId;active=this;
        if(installed)return;installed=true;
        void Patch(Type type,string method,string callback,bool il=false){try{
            var original=AccessTools.DeclaredMethod(type,method);if(original==null)return;var patch=new HarmonyMethod(typeof(CinemaNativeCues),callback);
            if(il)harmony.Patch(original,transpiler:patch);else harmony.Patch(original,postfix:patch);
        }catch(Exception e) when(!(e is OutOfMemoryException)){/* An optional cue must not disable camera or command execution. */}}
        foreach(var type in new[]{typeof(PlaneTakeOff),typeof(STOLTakeOff)}){
            if(AccessTools.Field(type,"_flightDeckTask") is FieldInfo field){tasks[type]=field;
                Patch(type,"onFixedUpdate",nameof(RollStarted),true);}
        }
        Patch(typeof(Approach),"onUpdate",nameof(FixedWingFinal));
        Patch(typeof(HelicopterTakeOff),"giveControl",nameof(HeloReleased));
        foreach(var type in new[]{typeof(HelicopterLanding),typeof(VTOL_Landing)})Patch(type,"onFixedUpdate",nameof(VerticalFinal));
        foreach(var type in new[]{typeof(Approach),typeof(HelicopterLanding),typeof(VTOL_Landing)})Patch(type,"onExit",nameof(EndFinal));
        Patch(typeof(Projectile),"fire",nameof(GunDischarged));
        Patch(typeof(TaskforceWeaponReportExtensions),"RecordWeaponLaunch",nameof(WeaponReleased));
        Patch(typeof(TaskforceWeaponReportExtensions),"RecordWeaponHitUnit",nameof(WeaponHit));
        Patch(typeof(CIWS),"CtrateTraces",nameof(TracerEmitted));
        Patch(typeof(SeekerBase),"update",nameof(SeekerUpdated));
        foreach(var type in new[]{typeof(Missile),typeof(Torpedo),typeof(WeaponBase)})try{
            harmony.Patch(AccessTools.DeclaredMethod(type,"destroyObject"),prefix:new HarmonyMethod(typeof(CinemaNativeCues),nameof(WeaponEnding)));
        }catch(Exception e) when(!(e is OutOfMemoryException)){}
        try{harmony.Patch(AccessTools.DeclaredMethod(typeof(WeaponBase),"Destruction"),prefix:new HarmonyMethod(typeof(CinemaNativeCues),nameof(WeaponEnding)));}
        catch(Exception e) when(!(e is OutOfMemoryException)){}
        try{
            harmony.Patch(AccessTools.DeclaredMethod(typeof(ObjectBase),"setDestroyedFlag"),prefix:new HarmonyMethod(typeof(CinemaNativeCues),nameof(HullDestroyed)));
            harmony.Patch(AccessTools.DeclaredMethod(typeof(Compartments),"Sink"),prefix:new HarmonyMethod(typeof(CinemaNativeCues),nameof(HullSinking)));
        }catch(Exception e) when(!(e is OutOfMemoryException)){}
        Patch(typeof(SupplySystem),"TransferAerialFuel",nameof(FuelTransferred));
        Patch(typeof(SensorUtils),"CheckClassificationOrIdentification",nameof(IdentifyWritten),true);
    }
    internal void Stop(){if(ReferenceEquals(active,this))active=null;locks.Clear();expired.Clear();awaitingPlot.Clear();}
    internal static void UnpatchAll(){active=null;if(!installed)return;installed=false;harmony.UnpatchSelf();}
    private static CinemaNativeCues? Here()=>active is {} p&&p.thread==Thread.CurrentThread.ManagedThreadId&&p.camera.AcceptsDetails?p:null;
    private static void WeaponEnding(WeaponBase __instance){try{Here()?.camera.WeaponEnding(__instance);}catch(Exception e) when(!(e is OutOfMemoryException)) {}}
    private static void WeaponHit(object __1){try{if(__1 is WeaponBase w&&w!=null)Here()?.camera.WeaponEnding(w);}catch(Exception e) when(!(e is OutOfMemoryException)) {}}
    internal static string? Store(WeaponBase w){
        var ammo=w._ap;if(ammo==null)return null;
        if(NativeBattlefieldTelemetry.StoreReleaseKind(ammo._type.ToString(),ammo._subType.ToString())!=null)return null;
        if(w._type==ObjectBase.ObjectType.AerialRocket||ammo._type==Ammunition.Type.AerialRocket)return "rocket";
        if(w is Torpedo)return "torpedo";
        if(ammo._type is Ammunition.Type.Bomb or Ammunition.Type.Cluster)return "bomb";
        return w is Missile?"missile":null;
    }
    internal static bool IsDropMissile(WeaponBase w)=>w is Missile&&w._ap is {} ammo&&ammo._dropDuration>=.8f;
    private static void HullDestroyed(ObjectBase __instance,bool __0){try{if(__0&&__instance is Vessel v&&!v.IsDestroyed)Here()?.camera.HullEvent(v,"hull-loss");}catch(Exception e) when(!(e is OutOfMemoryException)) {}}
    private static void HullSinking(ObjectBase ____baseObject,bool ____isSinking){try{if(!____isSinking&&____baseObject is Vessel v)Here()?.camera.HullEvent(v,"sinking");}catch(Exception e) when(!(e is OutOfMemoryException)) {}}
    private string? Owned(object? candidate)=>candidate is ObjectBase o&&o!=null?camera.ResolveActorId(o):null;

    // onEnter actually sets velocity to zero. The fixed update starts the stroke/roll once.
    private static IEnumerable<CodeInstruction> RollStarted(IEnumerable<CodeInstruction> instructions){
        var code=new List<CodeInstruction>(instructions);var setter=AccessTools.PropertySetter(typeof(MotionController),"CommandVelocity");
        int site=-1;for(int i=1;i<code.Count;i++)if(code[i].Calls(setter)&&code[i-1].opcode==OpCodes.Ldc_R4&&Equals(code[i-1].operand,1f)){if(site>=0)return code;site=i;}
        if(site>=0)code.InsertRange(site+1,new[]{new CodeInstruction(OpCodes.Ldarg_0),new CodeInstruction(OpCodes.Call,AccessTools.DeclaredMethod(typeof(CinemaNativeCues),nameof(DeckStateEntered)))});return code;
    }

    private static void DeckStateEntered(object __instance){try{if(Here() is {} p&&tasks.TryGetValue(__instance.GetType(),out var field)&&field.GetValue(__instance) is FlightDeckTask t&&
        t.Vehicle is Aircraft aircraft&&aircraft!=null&&!aircraft.IsDestroyed&&!aircraft.IsDespawned&&
        p.Owned(aircraft) is string receiver&&p.deck.GetValue(t) is object d&&p.owner.GetValue(d) is ObjectBase platform&&p.Owned(platform) is string host){
            p.camera.Detail("roll",receiver,host);}
    }catch(Exception e) when(!(e is OutOfMemoryException)) {}}
    // Stock Approach.onUpdate steers to the assigned recovery point on its final waypoint.
    // Compare the same transformed wheel pivot and deck point as Approach.IsFinished, while still airborne.
    private static void FixedWingFinal(Approach __instance,int ____numberOfWaypoints,bool ____vtolLanding,FlightDeckTask ____flightDeckTask){try{
        if(____vtolLanding||____numberOfWaypoints>1||Here() is not {} p||p.filmedFinals.TryGetValue(__instance,out _)||
            ____flightDeckTask.Vehicle is not Aircraft a||a==null||!p.camera.AdmittedTaskforce(a._taskforce)||a._obp==null||____flightDeckTask._recoveryPoint is not {} point||____flightDeckTask._flightDeck?._baseObject is not {} host)return;
        var gap=a.transform.TransformPoint(a._obp._onGroundPivot)-host.transform.TransformPoint(point._position);
        if(NearFinal(gap,a.getVelocityInKnots(),false))p.ReportFinal(__instance,____flightDeckTask);
    }catch(Exception e) when(!(e is OutOfMemoryException)) {}}
    // Both vertical states move in host-local space toward their own gear-corrected end position.
    private static void VerticalFinal(object __instance,bool ___hasLanded,Vector3 ____currentPosition,Vector3 ____endPosition,float ____currentlandingSpeedKnots,FlightDeckTask ____flightDeckTask){try{
        if(!___hasLanded&&Here() is {} p&&!p.filmedFinals.TryGetValue(__instance,out _)&&NearFinal(____currentPosition-____endPosition,____currentlandingSpeedKnots,true))p.ReportFinal(__instance,____flightDeckTask);
    }catch(Exception e) when(!(e is OutOfMemoryException)) {}}
    private static bool NearFinal(Vector3 gap,float speed,bool vertical){float y=gap.y;gap.y=0;return CinemaFraming.ShortFinal(Utils.unityHeightToMeter(gap.magnitude),Utils.unityHeightToMeter(y),speed,vertical);}
    private static void HeloReleased(FlightDeckTask ____flightDeckTask){try{if(Here() is {} p&&____flightDeckTask?.Vehicle is Helicopter helo&&
        ____flightDeckTask._flightDeck?._baseObject is Vessel ship&&p.Owned(ship) is string deckId&&p.Owned(helo) is string id)p.camera.Detail("helo-off-deck",id,deckId);}
        catch(Exception e) when(!(e is OutOfMemoryException)) {}}
    private void ReportFinal(object state,FlightDeckTask task){
        if(task.Vehicle is ObjectBase a&&a!=null&&!a.IsDestroyed&&!a.IsDespawned&&Owned(a) is string receiver&&Owned(task._flightDeck?._baseObject) is string host){
            filmedFinals.Add(state,state);camera.Detail("short-final",host,receiver);}
    }
    private static void EndFinal(object __instance)=>active?.filmedFinals.Remove(__instance);
    // Projectile.fire is called after the barrel creates the round; CtrateTraces appends an emitted CIWS tracer.
    private string? Filmable(ObjectBase o)=>o==null?null:Owned(o)??source.CinemaTrackId(o.GetMapVehicle(Globals._playerTaskforce));
    private static void WeaponReleased(object __1){try{if(Here() is not {} p||__1 is not WeaponBase w||w==null||!launched(w)||w._launchPlatform is not ObjectBase platform||platform==null)return;
        bool admitted=p.camera.AdmittedTaskforce(platform._taskforce);
        if(w.CurrentIntendedTargetObject is ObjectBase victim&&victim._taskforce!=platform._taskforce&&p.Owned(victim) is string receiver){
            float rangeM=Utils.unityHeightToMeter(Vector3.Distance(platform.getUnityPosition(),victim.getUnityPosition()));
            if(rangeM<=(victim is Aircraft or Helicopter?15000f:12000f))p.camera.Detail("pressure",receiver);
        }
        if(p.Filmable(platform) is not string id)return;
        if(Store(w) is string kind){var release=p.camera.RecordDeparture(w,platform,id,kind);
            if(!admitted&&p.awaitingPlot.Count<32)p.awaitingPlot.Add((w,release,id,Time.unscaledTime));}
        else if(!admitted)p.camera.Detail("release",id);
    }catch(Exception e) when(!(e is OutOfMemoryException)) {}}
    private static void GunDischarged(ObjectBase ____launchPlatform,ObjectBase ____targetObject,Vector3 __1){try{
        if(Here() is not {} p||____launchPlatform==null)return;float now=Time.unscaledTime;var burst=p.bursts.GetOrCreateValue(____launchPlatform);
        if(now>=burst.RayAt){burst.RayAt=now+.12f;p.camera.FiringDirection(____launchPlatform,__1);}
        if(now<burst.CueAt)return;burst.CueAt=now+2.5f;
        if(p.Filmable(____launchPlatform) is string actor)p.camera.Detail("gunfire",actor,p.Filmable(____targetObject)??"");
    }catch(Exception e) when(!(e is OutOfMemoryException)) {}}
    private static void TracerEmitted(ObjectBase ____baseObject){try{
        if(Here() is not {} p||____baseObject==null)return;
        float now=Time.unscaledTime;var burst=p.bursts.GetOrCreateValue(____baseObject);
        if(now<burst.CueAt)return;burst.CueAt=now+2.5f;
        if(p.Owned(____baseObject) is string actor)p.camera.Detail("gunfire",actor);
    }catch(Exception e) when(!(e is OutOfMemoryException)) {}}
    internal static bool Locked(WeaponBase w,bool broadcast=false){var seeker=w.getSeeker();return (w is Missile||w is Torpedo)&&launched(w)&&!w.IsDestroyed&&!w.IsDespawned&&w._taskforce!=null&&
        (w._taskforce==Globals._playerTaskforce||broadcast&&w._taskforce==Globals._enemyTaskforce)&&
        seeker!=null&&seeker.isActive()&&lockTarget(seeker)!=null&&seeker.getLockedOnCountermeasure()==null;}
    // Both missile and torpedo fixed updates dispatch their seeker search through this method.
    // Retain only admitted weapons and launchers; never publish the object held by the seeker.
    private static void SeekerUpdated(WeaponBase ____ammoObject){try{if(Here() is not {} p||____ammoObject is not WeaponBase w||w==null||(w is not Missile&&w is not Torpedo))return;
        // Producer-only: an incoming seeker's actual acquisition can ready a camera on the
        // recipient before its alert. In player-only mode no hidden shooter/weapon handle leaves the bridge.
        if(w._taskforce!=Globals._playerTaskforce||p.camera.Broadcast){var seeker=w.getSeeker();var victim=seeker!=null&&launched(w)&&seeker.isActive()&&seeker.getLockedOnCountermeasure()==null?lockTarget(seeker):null;
            var focus=p.incoming.GetOrCreateValue(w);if(!ReferenceEquals(victim,focus.Target)){focus.Target=victim;
                if(victim!=null&&victim._taskforce!=w._taskforce&&p.Owned(victim) is string id){
                    string threat=p.camera.Broadcast&&p.camera.AdmittedTaskforce(w._taskforce)?"shot-"+w.GetInstanceID().ToString(System.Globalization.CultureInfo.InvariantCulture):p.Filmable(w)??"";
                    p.camera.Detail("pressure",id,threat);}}}
        if(!p.camera.AdmittedTaskforce(w._taskforce))return;
        if(!Locked(w,p.camera.Broadcast)){p.locksChanged|=p.locks.Remove(w);return;}
        if(!p.locks.ContainsKey(w)&&p.Owned(w._launchPlatform) is string owner&&w._taskforce._taskforceWeapons.Contains(w)){
            p.locks[w]=new CinemaLink.Lock{shot="shot-"+w.GetInstanceID().ToString(System.Globalization.CultureInfo.InvariantCulture),launcher=owner,kind=w is Missile?"missile":"torpedo"};p.locksChanged=true;}
    }catch(Exception e) when(!(e is OutOfMemoryException)) {}}
    internal void ResetLocks(){locks.Clear();expired.Clear();awaitingPlot.Clear();locksChanged=true;nextLockCheck=0;}
    internal void PublishLocks(CinemaLink link,int epoch,float now){
        if(now>=nextLockCheck){nextLockCheck=now+.25f;
            for(int i=awaitingPlot.Count-1;i>=0;i--){var r=awaitingPlot[i];var w=r.Shot;
                if(w==null||w.IsDestroyed||w.IsDespawned||now-r.At>8){awaitingPlot.RemoveAt(i);continue;}
                if(source.CinemaTrackId(w.GetMapVehicle(Globals._playerTaskforce)) is string track){camera.Detail("release-track",r.Id,track);camera.RememberApproach(w,track,r.Launcher);awaitingPlot.RemoveAt(i);}}
            foreach(var row in locks){var w=row.Key;
            if(w==null||!Locked(w,camera.Broadcast)||!w._taskforce._taskforceWeapons.Contains(w)||!camera.MatchesActorId(w._launchPlatform,row.Value.launcher))expired.Add(row.Key);}
            foreach(var w in expired)locksChanged|=locks.Remove(w);expired.Clear();}
        if(locksChanged){locksChanged=false;var rows=new CinemaLink.Lock[locks.Count];locks.Values.CopyTo(rows,0);link.Locks(epoch,rows);}
    }
    private static void FuelTransferred(object __instance,object __0,float __result){try{
        if(__result<=0||Here() is not {} p||__0 is not ObjectBase target||target==null)return;
        float now=Time.unscaledTime;var burst=p.bursts.GetOrCreateValue(target);
        if(now<burst.RefuelAt)return;burst.RefuelAt=now+10f;
        if(p.Owned(target) is string receiver&&p.Owned(p.owner.GetValue(__instance)) is string tanker)p.camera.Detail("refuel",tanker,receiver);
    }catch(Exception e) when(!(e is OutOfMemoryException)) {}}

    // The pinned build has two explicit ID writes: ForceID and the no-metadata override.
    // The disguise-only classification branch is intentionally excluded. The game still releases the player-plot identification independently.
    private static IEnumerable<CodeInstruction> IdentifyWritten(IEnumerable<CodeInstruction> instructions){
        var code=new List<CodeInstruction>(instructions);var sites=new List<int>();
        for(int i=1;i<code.Count;i++)if(code[i].operand is MethodInfo m&&m.Name=="AddComponentData"&&m.IsGenericMethod&&m.GetGenericArguments()[0].Name=="ClassInformation"&&m.ReturnType==typeof(bool))sites.Add(i);
        if(sites.Count!=3||code[sites[1]-1].operand is not MethodInfo force||force.Name!="ForceID")return code;
        var report=AccessTools.DeclaredMethod(typeof(CinemaNativeCues),nameof(Identification));
        for(int i=2;i>=1;i--)code.InsertRange(sites[i]+1,new[]{new CodeInstruction(OpCodes.Dup),new CodeInstruction(OpCodes.Ldarg_1),new CodeInstruction(OpCodes.Ldarg_2),new CodeInstruction(OpCodes.Call,report)});
        return code;
    }
    private static void Identification(bool written,ObjectBase observer,ObjectBase target){try{
        if(!written||Here() is not {} p||p.camera.Broadcast||p.source.CinemaActorId(observer) is not string actor||target==null)return;
        var v=target.GetMapVehicle(Globals._playerTaskforce);if(p.source.CinemaTrackId(v) is not string track)return;
        // The native write can succeed repeatedly for the same observer and plot ID.
        var cues=p.identificationCues.GetOrCreateValue(target);
        if(cues.Add((actor,track)))p.camera.Detail("identification",actor,track);
    }catch(Exception e) when(!(e is OutOfMemoryException)) {}}
}
