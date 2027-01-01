using System;
using System.Collections.Generic;
using System.Reflection;
using System.Reflection.Emit;
using HarmonyLib;
using SeaPowerAi.Adapter.Core;
using SeaPowerAi.Contracts;

namespace SeaPowerAi.PlayerBridge;

/// <summary>Capture released scenario popups and confirmed engine weapon events on the game thread.</summary>
internal sealed class NativeBattlefieldHooks
{
    private const string PatchId="SeaPowerAi.PlayerBridge.Battlefield";
    private static readonly Harmony harmony=new Harmony(PatchId);
    private static readonly List<NativeBattlefieldHooks> active=new List<NativeBattlefieldHooks>(2);
    private static bool patched,telemetryPatched,triggerPatched,ownHitsFromBlast,playerAlertsPatched,opponentAlertsPatched;
    private readonly NativeBattlefieldTelemetry? telemetry;
    private readonly NativeSurfaceNavigation navigation;
    private readonly NativeSurfaceEngagement? engagement;
    private readonly NativeLandingObservation? landings;
    private readonly NativeTakeoffObservation? takeoffs;
    private readonly bool dismiss,opposing;
    private readonly NativeMissionPopup popup;
    private readonly MethodInfo launch,hit,blastHit,intercept,destruction,samed,ciwsed,failure,sonobuoyDeployment,waypointFinish,waypointUpdate,relativeUpdate,relativeFinish,attackUpdate,waypointStart,relativeStart;
    private readonly MethodInfo? engageCancelled;
    private readonly MethodInfo triggerAction,formatMessage;
    private readonly PropertyInfo opposingMessage;
    private readonly FieldInfo messageActor;
    private readonly Assembly game;
    private readonly WorkshopOpeningReports? openings;
    private readonly Queue<object> popupsToDismiss=new Queue<object>();
    private readonly Queue<MissionReport> published=new Queue<MissionReport>();
    private bool reportChanged;
    private long capturedEvent;
    public bool PictureChanged=>reportChanged || opposing&&openings?.Pending==true || (telemetry?.EventSequence??0)!=capturedEvent;

    public NativeBattlefieldHooks(Assembly game,NativeBattlefieldTelemetry? telemetry,NativeSurfaceNavigation navigation,bool dismiss,NativeLandingObservation? landings=null,NativeTakeoffObservation? takeoffs=null,bool opposing=false,WorkshopOpeningReports? openings=null,NativeSurfaceEngagement? engagement=null)
    {
        this.game=game;this.telemetry=telemetry;this.navigation=navigation;this.engagement=engagement;this.dismiss=dismiss;this.landings=landings;this.takeoffs=takeoffs;this.opposing=opposing;this.openings=openings;
        Type reports=game.GetType("SeaPower.TaskforceWeaponReportExtensions",true)!;
        launch=Require(reports,"RecordWeaponLaunch");hit=Require(reports,"RecordWeaponHitUnit");
        samed=Require(reports,"RecordWeaponSamed");ciwsed=Require(reports,"RecordWeaponCiwsed");failure=Require(reports,"RecordWeaponFailure");
        var blast=game.GetType("SeaPower.Blastzone",true)!;
        blastHit=Require(blast,"OnHitUnit");intercept=Require(blast,"OnHitWeapon");
        var actorType=game.GetType("SeaPower.ObjectBase",true)!;
        destruction=Require(actorType,"set_IsDestroyed");
        engageCancelled=actorType.GetMethod("ReportCancelledEngagement",BindingFlags.Public|BindingFlags.NonPublic|BindingFlags.Instance,null,
            new[]{game.GetType("SeaPower.EngageTask",true)!,typeof(string),typeof(string),typeof(string),typeof(bool)},null);
        sonobuoyDeployment=Require(game.GetType("SeaPower.Bomb",true)!,"DeploySonobuoy");
        var waypoint=game.GetType("SeaPower.GoToWaypointTask",true)!;var relative=game.GetType("SeaPower.GoToRelativePoint",true)!;
        waypointFinish=Require(waypoint,"OnFinished");waypointUpdate=Require(waypoint,"OnUpdate");
        relativeFinish=Require(relative,"CompleteWaypoint");relativeUpdate=Require(relative,"OnUpdate");
        waypointStart=Require(waypoint,"OnExecute");relativeStart=Require(relative,"OnExecute");
        attackUpdate=Require(game.GetType("SeaPower.AttackAtWaypoint",true)!,"OnUpdate");
        popup=new NativeMissionPopup(game);
        var trigger=game.GetType("SeaPower.Trigger",true)!;
        triggerAction=Require(trigger,"TryActionTrigger");opposingMessage=AccessTools.Property(trigger,"RedSideMessageText");
        messageActor=AccessTools.Field(trigger,"_currentUnit");formatMessage=Require(popup.Factory.DeclaringType!,"FormatPopupMessageText");
    }
    private static MethodInfo Require(Type type,string name)=>type.GetMethod(name,BindingFlags.Public|BindingFlags.NonPublic|BindingFlags.Instance|BindingFlags.Static)
        ?? throw new MissingMethodException(type.FullName,name);
    private static HarmonyMethod Callback(string name)=>new HarmonyMethod(typeof(NativeBattlefieldHooks).GetMethod(name,BindingFlags.Static|BindingFlags.NonPublic));
    private void Hook(MethodInfo method,string callback,bool before=false)
    {
        var patch=Callback(callback);
        if (before) harmony.Patch(method,prefix:patch);else harmony.Patch(method,postfix:patch);
    }
    private void HookBoth(MethodInfo method,string prefix,string postfix)=>harmony.Patch(method,prefix:Callback(prefix),postfix:Callback(postfix));
    public void Start()
    {
        if (active.Contains(this)) return;
        active.Add(this);
        if (telemetry!=null && !telemetryPatched)
        {
            telemetryPatched=true;
            ownHitsFromBlast=false;
            try {harmony.Patch(blastHit,transpiler:Callback(nameof(ObserveFirstBlastHit)));}
            catch(Exception error) when (!(error is OutOfMemoryException)) {ownHitsFromBlast=false;}
            Hook(launch,nameof(OnLaunch));Hook(hit,nameof(OnHit));
            HookThreatAlerts();
            // Harmony shares __state only between prefix/postfix on the same declaring type.
            // Combine prefix+postfix into one Patch call per method to avoid double IL emission & JIT.
            HookBoth(intercept,nameof(BeforeIntercept),nameof(OnIntercept));
            Hook(destruction,nameof(OnDestruction));
            if (engageCancelled!=null) Hook(engageCancelled,nameof(OnEngagementCancelled),before:true);
            Hook(samed,nameof(OnOwnIntercepted));Hook(ciwsed,nameof(OnOwnIntercepted));Hook(failure,nameof(OnWeaponFailure));
            HookBoth(sonobuoyDeployment,nameof(BeforeSonobuoyDeployment),nameof(OnSonobuoyDeployment));
            HookBoth(waypointFinish,nameof(BeforeWaypointFinish),nameof(AfterWaypointFinish));
            HookBoth(relativeFinish,nameof(BeforeRelativeFinish),nameof(AfterWaypointFinish));
            Hook(waypointUpdate,nameof(BeforeWaypointUpdate),true);Hook(waypointStart,nameof(BeforeWaypointStart),true);
            HookBoth(relativeStart,nameof(BeforeRelativeWaypoint),nameof(AfterRelativeWaypoint));
            HookBoth(relativeUpdate,nameof(BeforeRelativeWaypoint),nameof(AfterRelativeWaypoint));
            Hook(attackUpdate,nameof(BeforeAttackWaypointUpdate),true);
            if(landings!=null)foreach(var exit in landings.Exits)HookBoth(exit,nameof(BeforeLandingExit),nameof(AfterLandingExit));
            if(takeoffs!=null)foreach(var exit in takeoffs.Exits)HookBoth(exit,nameof(BeforeTakeoffExit),nameof(AfterTakeoffExit));
        }
        // Either link may have installed these persistent patches before the other attached.
        if(!ownHitsFromBlast || !(opposing?opponentAlertsPatched:playerAlertsPatched))telemetry?.NoteEventHookFault();
        if (!patched) {patched=true;Hook(popup.Factory,nameof(OnPopup));}
        if (openings==null && !triggerPatched) {triggerPatched=true;Hook(triggerAction,nameof(OnTrigger));}
    }
    private void HookThreatAlerts()
    {
        bool Bind(string type,string method,string? callback=null,string? transpiler=null)
        {
            try
            {
                var target=AccessTools.DeclaredMethod(game.GetType(type,true)!,method) ?? throw new MissingMethodException(type,method);
                harmony.Patch(target,postfix:callback==null?null:Callback(callback),transpiler:transpiler==null?null:Callback(transpiler));
                return true;
            }
            catch(Exception error) when (!(error is OutOfMemoryException)) {return false;}
        }
        playerAlertsPatched=Bind("SeapowerUI.ViewModels.MainGameViewModel","TryRaisePlayerUnderFireAlert",nameof(OnUnderFireAlert));
        foreach(var type in new[]{"SeaPower.ObjectBase","SeaPower.Aircraft","SeaPower.Vessel"})
            playerAlertsPatched&=Bind(type,"RaiseMissileAlert",nameof(OnMissileAlert));
        bool torpedoPatched=Bind("SeaPower.ObjectBase","set_ThreatingTorpedo",nameof(OnOpponentThreat),nameof(ObservePlayerTorpedoAlert));
        playerAlertsPatched&=torpedoPatched;
        opponentAlertsPatched=Bind("SeaPower.ObjectBase","set_ThreateningMissile",nameof(OnOpponentThreat)) && torpedoPatched;
        opponentAlertsPatched&=Bind("SeaPower.WeaponSystemGun","fire",transpiler:nameof(ObserveOpponentGunfire));
        opponentAlertsPatched&=Bind("SeaPower.WeaponSystemCIWS","StartFire",transpiler:nameof(ObserveOpponentGunfire));
    }
    public void Stop()
    {
        active.Remove(this);
        popupsToDismiss.Clear();
    }
    internal static void UnpatchAll()
    {
        active.Clear();
        if (patched || telemetryPatched || triggerPatched)
        {
            patched=telemetryPatched=triggerPatched=false;
            harmony.UnpatchSelf();
        }
    }
    public void Capture(ObservationEnvelope row)
    {
        telemetry?.Capture(row,navigation);
        if(opposing)openings?.Drain(Publish);
        if (published.Count>0)
        {
            var reports=new List<MissionReport>(row.MissionReports ?? Array.Empty<MissionReport>());reports.AddRange(published);
            row.MissionReports=reports.ToArray();
        }
        reportChanged=false;capturedEvent=telemetry?.EventSequence??0;
        // The game has opened these popups by now. Invoke their primary action rather
        // than changing the clock or injecting input into whichever window has focus.
        while (popupsToDismiss.Count>0)
            try {popup.Acknowledge(popupsToDismiss.Dequeue());}catch (TargetInvocationException) { }
    }
    private static void TryOne(NativeBattlefieldHooks hooks,Action<NativeBattlefieldHooks> record,bool battlefieldEvent=true)
    {
        try {record(hooks);}
        catch (Exception error) when (!(error is OutOfMemoryException))
        {if (battlefieldEvent) hooks.telemetry?.NoteEventHookFault();}
    }
    private static void Try(Action<NativeBattlefieldHooks> record,bool battlefieldEvent=true,bool playerOnly=false)
    {
        foreach(var hooks in active)if(!playerOnly||!hooks.opposing)TryOne(hooks,record,battlefieldEvent);
    }
    private static void OnLaunch(object __0,object __1)=>Try(h=>h.telemetry?.RecordLaunch(__0,__1));
    private static void OnHit(object __0,object __1,object __2)=>Try(h=>h.telemetry?.RecordHit(__0,__1,__2,includeOwnVictim:!ownHitsFromBlast));
    private static void OnFirstBlastHit(object blast,object victim)=>Try(h=>h.telemetry?.RecordOwnBlastHit(blast,victim));
    private static void OnUnderFireAlert(object __0,bool __result)
    {if(__result)Try(h=>h.telemetry?.RecordOwnThreatAlert(__0,NativeThreatAlert.UnderFire),playerOnly:true);}
    private static void OnMissileAlert(object __instance)=>Try(h=>h.telemetry?.RecordOwnThreatAlert(__instance,NativeThreatAlert.Missile),playerOnly:true);
    private static void OnTorpedoAlert(object actor)=>Try(h=>h.telemetry?.RecordOwnThreatAlert(actor,NativeThreatAlert.Torpedo),playerOnly:true);

    private static void OnOpponentThreat(SeaPower.ObjectBase __instance,SeaPower.WeaponBase? __0)
    {
        if(__0==null)return;
        foreach(var hooks in active)
        {
            if(hooks.telemetry?.OpponentWarnings is not { } warnings)continue;
            try
            {
                if(!warnings.FirstSelection(__instance,__0))continue;
                // CheckForThreateningMissile also selects dangers to formation mates.
                // Only the actual target gets RaiseMissileAlert. TorpedoIncoming has no such test.
                if(__0 is SeaPower.Torpedo)hooks.telemetry.RecordOwnThreatAlert(__instance,NativeThreatAlert.Torpedo);
                else if(__0 is SeaPower.Missile missile && missile.CurrentTarget==__instance)
                    hooks.telemetry.RecordOwnThreatAlert(__instance,NativeThreatAlert.Missile);
            }
            catch(Exception error) when(error is not OutOfMemoryException){hooks.telemetry.NoteEventHookFault();}
        }
    }

    private static void OnOpponentGunfire(SeaPower.ObjectBase receiver,SeaPower.BaseSystem gun)
    {
        foreach(var hooks in active)
        {
            if(hooks.telemetry?.OpponentWarnings is not { } warnings)continue;
            try
            {
                if(gun._baseObject!=null && receiver.isUnit() &&
                    warnings.AcceptGunfire(receiver,gun._baseObject._taskforce,gun is SeaPower.WeaponSystemCIWS,SeaPower.GameTime.unscaledTime))
                    hooks.telemetry.RecordOwnThreatAlert(receiver,NativeThreatAlert.UnderFire);
            }
            catch(Exception error) when(error is not OutOfMemoryException){hooks.telemetry.NoteEventHookFault();}
        }
    }

    private static IEnumerable<CodeInstruction> ObserveOpponentGunfire(IEnumerable<CodeInstruction> instructions,MethodBase __originalMethod)
    {
        // Both firing methods skip ReportUnderFireFrom for non-player targets. At the
        // discharge site the receiver is already on the stack, past the dry-fire exits.
        // Duplicate it for observation without changing any stock branch or UI timer.
        var code=new List<CodeInstruction>(instructions);
        var actor=typeof(SeaPower.ObjectBase);
        var player=AccessTools.DeclaredMethod(actor,"get_IsPlayerObject");
        var eligible=AccessTools.DeclaredMethod(actor,__originalMethod.DeclaringType==typeof(SeaPower.WeaponSystemCIWS)?"get_IsAirUnit":"isUnit");
        var report=AccessTools.DeclaredMethod(actor,"ReportUnderFireFrom");
        int site=-1;
        for(int i=0;i+10<code.Count;i++)
        {
            if(!code[i].Calls(player) || !code[i+4].Calls(eligible) || !code[i+10].Calls(report))continue;
            if(site>=0)throw new InvalidOperationException("ambiguous_gunfire_alert_site");
            site=i;
        }
        if(site<0)throw new InvalidOperationException("missing_gunfire_alert_site");
        code.InsertRange(site,new[]{new CodeInstruction(OpCodes.Dup),new CodeInstruction(OpCodes.Ldarg_0),
            new CodeInstruction(OpCodes.Call,AccessTools.DeclaredMethod(typeof(NativeBattlefieldHooks),nameof(OnOpponentGunfire)))});
        return code;
    }

    private static IEnumerable<CodeInstruction> ObservePlayerTorpedoAlert(IEnumerable<CodeInstruction> instructions)
    {
        // The setter runs on repeats and clears too. Only the stock TorpedoIncoming alert
        // passes the player and already-reported checks. Forward just the receiving unit.
        var raise=AccessTools.DeclaredMethod(typeof(SeapowerUI.ViewModels.MainGameViewModel),"RaiseAlert",new[]{typeof(SeaPower.ObjectBase),typeof(string)});
        int matches=0;
        foreach(var instruction in instructions)
        {
            yield return instruction;
            if(!instruction.Calls(raise))continue;
            matches++;
            yield return new CodeInstruction(OpCodes.Ldarg_0);
            yield return new CodeInstruction(OpCodes.Call,AccessTools.DeclaredMethod(typeof(NativeBattlefieldHooks),nameof(OnTorpedoAlert)));
        }
        if(matches!=1)throw new InvalidOperationException("unexpected_torpedo_alert_shape");
    }

    private static IEnumerable<CodeInstruction> ObserveFirstBlastHit(IEnumerable<CodeInstruction> instructions,MethodBase __originalMethod)
    {
        var code=new List<CodeInstruction>(instructions);
        var distinct=__originalMethod.DeclaringType?.GetField("_checkedObjects",BindingFlags.Instance|BindingFlags.NonPublic);
        var contains=distinct?.FieldType.GetMethod("Contains",new[]{__originalMethod.GetParameters()[0].ParameterType});
        int insertion=-1;
        // This fallthrough is the stock first-hit branch, after its early ignores and before
        // it separates weapon objects from projectiles. A hit is not a damage estimate.
        if(contains!=null)for(int i=1;i+3<code.Count;i++)
        {
            if(code[i-1].opcode!=OpCodes.Ldarg_0||code[i].opcode!=OpCodes.Ldfld||!Equals(code[i].operand,distinct)||
                code[i+1].opcode!=OpCodes.Ldarg_1||code[i+2].opcode!=OpCodes.Callvirt||!Equals(code[i+2].operand,contains)||
                (code[i+3].opcode!=OpCodes.Brtrue&&code[i+3].opcode!=OpCodes.Brtrue_S))continue;
            if(insertion>=0)return code; // Leave the weapon-report fallback intact for an unexpected shape.
            insertion=i+4;
        }
        if(insertion<0||insertion>=code.Count)return code;
        code.InsertRange(insertion,new[]{new CodeInstruction(OpCodes.Ldarg_0),new CodeInstruction(OpCodes.Ldarg_1),
            new CodeInstruction(OpCodes.Call,typeof(NativeBattlefieldHooks).GetMethod(nameof(OnFirstBlastHit),BindingFlags.Static|BindingFlags.NonPublic))});
        ownHitsFromBlast=true;
        return code;
    }
    private static void BeforeIntercept(object __0,out bool __state)
    {
        bool alreadyReported=true;
        Try(h=>{if(h.telemetry!=null)alreadyReported=h.telemetry.DestructionReported(__0);});
        __state=alreadyReported;
    }
    private static void OnIntercept(object __instance,object __0,bool __state)
    {if (!__state) Try(h=>h.telemetry?.RecordIntercept(__instance,__0));}
    private static void OnOwnIntercepted(object __0,object __1)=>Try(h=>h.telemetry?.RecordOwnedWeaponOutcome("own_weapon_intercepted",__0,__1));
    private static void OnWeaponFailure(object __0,object __1)=>Try(h=>h.telemetry?.RecordOwnedWeaponOutcome("own_weapon_failed",__0,__1));
    private static void BeforeSonobuoyDeployment(object __instance,out bool __state)
    {
        bool alreadyDeployed=true;
        Try(h=>{if(h.telemetry!=null)alreadyDeployed=h.telemetry.SonobuoyDeployed(__instance);});
        __state=alreadyDeployed;
    }
    private static void OnSonobuoyDeployment(object __instance,bool __state)
    {if (!__state) Try(h=>h.telemetry?.RecordSonobuoyDeployment(__instance));}
    private static void BeforeWaypointFinish(object __instance,out (NativeBattlefieldHooks Hooks,BattlefieldEvent Value)? __state)
    {
        (NativeBattlefieldHooks,BattlefieldEvent)? result=null;
        Try(h=>{if(h.telemetry?.ReadWaypointFinish(__instance,h.navigation) is { } value)result=(h,value);});__state=result;
    }
    private static void BeforeRelativeFinish(object __instance,out (NativeBattlefieldHooks Hooks,BattlefieldEvent Value)? __state)=>BeforeWaypointFinish(__instance,out __state);
    private static void AfterWaypointFinish(object __instance,(NativeBattlefieldHooks Hooks,BattlefieldEvent Value)? __state)
    {
        if(__state is not { } entry)return;
        TryOne(entry.Hooks,h=>{
            bool refuelOrdered=false;
            try {refuelOrdered=h.navigation.FinishPlannedRefuel(__instance);}
            finally {h.telemetry?.RecordWaypointFinish(entry.Value,__instance,h.navigation,refuelOrdered);}
        });
    }
    private static bool BeforeWaypointUpdate(object __instance)=>AllowWaypoint(__instance,false);
    private static bool BeforeWaypointStart(object __instance)=>AllowWaypoint(__instance,false,starting:true);
    private static bool BeforeAttackWaypointUpdate(object __instance)=>AllowWaypoint(__instance,true);
    private static bool BeforeRelativeWaypoint(object __instance,MethodBase __originalMethod,out NativeBattlefieldHooks? __state)
    {
        __state=null;
        for(int i=0;i<active.Count;i++)
        {
            var hooks=active[i];
            if(!hooks.navigation.IsPlannedWaypoint(__instance))continue;
            bool allowed=false;
            try {allowed=hooks.navigation.AllowPlannedWaypointUpdate(__instance,__originalMethod.Name=="OnExecute");}
            catch (Exception error) when (!(error is OutOfMemoryException)) {hooks.telemetry?.NoteEventHookFault();}
            if(allowed)__state=hooks;
            return allowed;
        }
        return true;
    }
    private static void AfterRelativeWaypoint(object __instance,MethodBase __originalMethod,NativeBattlefieldHooks? __state,bool __runOriginal)
    {
        if(__runOriginal&&__state!=null)
        {
            try {__state.navigation.ObserveRelativeWaypointCommand(__instance,__originalMethod.Name=="OnExecute");}
            catch (Exception error) when (!(error is OutOfMemoryException)) {__state.telemetry?.NoteEventHookFault();}
        }
    }
    private static bool AllowWaypoint(object task,bool attack,bool starting=false)
    {
        for(int i=0;i<active.Count;i++)
        {
            var hooks=active[i];
            if(!hooks.navigation.IsPlannedWaypoint(task))continue;
            bool allowed=false;
            try {allowed=attack?hooks.navigation.AllowPlannedWaypointAttack(task):hooks.navigation.AllowPlannedWaypointUpdate(task,starting);}
            catch (Exception error) when (!(error is OutOfMemoryException)) {hooks.telemetry?.NoteEventHookFault();}
            return allowed;
        }
        return true;
    }
    private static void BeforeLandingExit(object __instance,out (NativeBattlefieldHooks Hooks,string Actor)? __state)
    {
        (NativeBattlefieldHooks,string)? result=null;Try(h=>{if(h.landings?.FinishedOwnedActor(__instance) is string actor)result=(h,actor);});__state=result;
    }
    private static void AfterLandingExit((NativeBattlefieldHooks Hooks,string Actor)? __state){if(__state is { } entry)TryOne(entry.Hooks,h=>h.telemetry?.RecordAircraftLanded(entry.Actor));}
    private static void BeforeTakeoffExit(object __instance,out (NativeBattlefieldHooks Hooks,NativeTakeoffObservation.Start Start)? __state)
    {
        (NativeBattlefieldHooks,NativeTakeoffObservation.Start)? result=null;Try(h=>{if(h.takeoffs?.Before(__instance) is { } start)result=(h,start);});__state=result;
    }
    private static void AfterTakeoffExit((NativeBattlefieldHooks Hooks,NativeTakeoffObservation.Start Start)? __state)
    {if(__state is { } entry)TryOne(entry.Hooks,h=>{if(h.takeoffs?.After(entry.Start) is { } e)h.telemetry?.RecordAircraftTakeoff(e.Actor,e.Deck);});}
    private static void OnEngagementCancelled(object? __0,string? __2,string? __3)
    {
        if (__0!=null && __3=="EngageCancelled") Try(h=>h.engagement?.RecordNativeCancellation(__0,__2));
    }
    private static void OnDestruction(object __instance,bool __0)
    {
        if(!__0||active.Count==0)return;
        for(int i=0;i<active.Count;i++)
        {
            var hooks=active[i];
            try {hooks.telemetry?.RecordDestruction(__instance);}
            catch (Exception error) when (!(error is OutOfMemoryException)) {hooks.telemetry?.NoteEventHookFault();}
        }
    }
    private static void OnPopup(object __0,object __result)=>Try(h=>{
        var report=h.popup.ReadReport(__0);
        if (report==null) return;
        h.Publish(report);
        if (h.dismiss && __result!=null && h.popupsToDismiss.Count<8) h.popupsToDismiss.Enqueue(__result);
    },battlefieldEvent:false,playerOnly:true);

    // LoadTriggers maps EnemySideName into RedSideMessageText. A true return
    // means the native action ran; merely loaded trigger text is not a report.
    private static void OnTrigger(object __instance,bool __result)
    {
        if(!__result)return;
        Try(h=>{
            if(!h.opposing||h.opposingMessage.GetValue(__instance,null) is not string text||string.IsNullOrWhiteSpace(text))return;
            var data=h.formatMessage.Invoke(null,new[]{text,h.messageActor.GetValue(__instance)});
            if(data!=null&&h.popup.ReadReport(data) is { } report)h.Publish(report);
        });
    }
    private void Publish(MissionReport report){if(published.Count==8)published.Dequeue();published.Enqueue(report);reportChanged=true;}
}
