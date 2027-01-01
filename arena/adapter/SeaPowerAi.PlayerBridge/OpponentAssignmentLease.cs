using System;
using System.Collections.Generic;
using HarmonyLib;
using SeaPower;
using SeaPowerAi.Adapter.Core;

namespace SeaPowerAi.PlayerBridge;

/// <summary>
/// Systematic opponent native-AI boundary. While Opponent AI is enabled, disables special opponent-only
/// native AI behaviors (strategic/formation/carrier producers, periodic radar scans, alert EMCON/weapon breaks,
/// jammer positioning, weapons-expended retreat, towed-array/cued-missile/sub-missile automation, wire-torpedo
/// AI, likely-hostile shortcuts, aircraft AI-state/combat-speed asymmetries, and opponent-only submarine/vessel
/// state transitions) while leaving shared unit reactions and scenario scripts running.
/// Supports mid-game enable/disable transitions cleanly.
/// </summary>
internal sealed class OpponentAssignmentLease
{
    private readonly Harmony harmony=new Harmony("SeaPowerAi.PlayerBridge.OpponentAssignment");
    private static readonly OpponentNativeAiBoundary Boundary=new();
    private static readonly HashSet<Type> BlockedStateTypes=new();
    private static NativeTacticalDoctrine? doctrineAdapter;
    [ThreadStatic] private static ObjectBase? activeStateMachineOwner;
    private bool installed;

    public OpponentAssignmentLease(NativeTacticalDoctrine? doctrine=null)
    {
        if (doctrine!=null) doctrineAdapter=doctrine;
    }

    public bool Installed=>installed;
    public bool Active=>Boundary.Active;

    /// <summary>
    /// Synchronize the boundary with the current Opponent AI enabled state on Unity's main thread.
    /// Installs Harmony hooks on first enable, runs a one-shot takeover sweep on false->true,
    /// and immediately restores all native opponent AI on true->false.
    /// </summary>
    public void Sync(bool enabled)
    {
        var enemy=Globals._enemyTaskforce;
        if (enabled && enemy==null) return;
        if (!installed)
        {
            if (!enabled) return;
            Install();
        }
        Boundary.Bind(enemy);
        Boundary.Sync(enabled,onEnable:()=>OpponentNativeAiBoundary.SweepTakeover(enemy));
    }

    private void Install()
    {
        try
        {
            doctrineAdapter??=new NativeTacticalDoctrine(typeof(ObjectBase).Assembly);
            // 1. Taskforce / formation / carrier producers
            PatchPrefix(typeof(Taskforce),"CheckAI",nameof(SkipTaskforce));
            PatchPrefix(typeof(UnitFormation),"CheckAI",nameof(SkipFormation));
            PatchPrefix(typeof(AI),"HandleCarrierFunctions",nameof(SkipAi));
            var launchMethod=FindLaunchVehicleMethod() ?? throw new MissingMethodException(typeof(FlightDeck).FullName,"launchVehicle");
            harmony.Patch(launchMethod,postfix:new HarmonyMethod(typeof(OpponentAssignmentLease),nameof(AfterOpponentLaunch)));

            // 2. Periodic radar scans and automatic alert EMCON / Weapons Free overrides
            PatchPrefix(typeof(UnitFormation),"CheckForRadarScan",nameof(SkipFormation));
            PatchPrefix(typeof(UnitFormation),"RaiseAlert",nameof(SkipFormation));
            PatchPrefix(typeof(Taskforce),"CheckAlertState",nameof(SkipTaskforce));
            PatchPrefix(typeof(Taskforce),"RaiseAlert",nameof(SkipTaskforce));
            PatchPrefix(typeof(Taskforce),"CancelAlert",nameof(SkipTaskforce));
            PatchPrefix(typeof(AI),"CheckForRaiseAlert",nameof(SkipAi));
            PatchPrefix(typeof(AI),"CancelAlert",nameof(SkipAi));

            // 3. Opponent-only unit autonomous behaviors
            PatchPrefix(typeof(AI),"UpdateJammerPositioning",nameof(SkipAi));
            PatchPrefix(typeof(AI),"CheckRetreatAfterWeaponsExpended",nameof(SkipAi));
            PatchPrefix(typeof(AI),"KeepTowedArrayStreamed",nameof(SkipAi));
            PatchPrefix(typeof(AI),"UpdateAutoCruiseMissileTargets",nameof(SkipAi));
            PatchPrefix(typeof(AI),"UpdateDefensiveMissileTargets",nameof(SkipAi));
            PatchPrefix(typeof(AI),"UpdateTaskforceCuedMissileTargets",nameof(SkipAi));
            PatchPrefix(typeof(AI),"FireSubmarineMissileVolley",nameof(SkipAi));
            PatchPrefix(typeof(AI),"FireTaskforceCuedMissiles",nameof(SkipAi));
            PatchPrefix(typeof(Submarine),"HoldCuedFiringConnection",nameof(SkipUnit));
            PatchPrefix(typeof(TorpedoWireController),"get_CanControl",nameof(BlockTorpedoWireControl));

            // 4. Sensor, aircraft AI-state, and combat-speed player-parity gates
            PatchPrefix(typeof(SensorUtils),"CheckForLikelyHostile",nameof(BlockLikelyHostileShortcut));
            PatchPrefix(typeof(Aircraft),"get_CanUseAIStates",nameof(MatchPlayerAircraftAiStates));
            PatchPrefix(typeof(ObjectBase),"get_AllowCombatSpeedControl",nameof(MatchPlayerCombatSpeedControl));

            // 5. Opponent-only Submarine and Vessel state-machine transition filtering
            if (BlockedStateTypes.Count==0)
            {
                var gameAssembly=typeof(Submarine).Assembly;
                foreach (var name in OpponentNativeAiBoundary.OpponentOnlyStateNames)
                    if (gameAssembly.GetType(name,false) is Type stateType) BlockedStateTypes.Add(stateType);
            }
            harmony.Patch(AccessTools.DeclaredMethod(typeof(Submarine),"OnFixedUpdate")
                ?? throw new MissingMethodException(typeof(Submarine).FullName,"OnFixedUpdate"),
                prefix:new HarmonyMethod(typeof(OpponentAssignmentLease),nameof(EnterUnitFixedUpdate)),
                finalizer:new HarmonyMethod(typeof(OpponentAssignmentLease),nameof(ExitUnitFixedUpdate)));
            harmony.Patch(AccessTools.DeclaredMethod(typeof(Vessel),"OnFixedUpdate")
                ?? throw new MissingMethodException(typeof(Vessel).FullName,"OnFixedUpdate"),
                prefix:new HarmonyMethod(typeof(OpponentAssignmentLease),nameof(EnterUnitFixedUpdate)),
                finalizer:new HarmonyMethod(typeof(OpponentAssignmentLease),nameof(ExitUnitFixedUpdate)));
            PatchPrefix(typeof(StateMachine),"getTransition",nameof(FilterStateMachineTransition));
            installed=true;
        }
        catch
        {
            harmony.UnpatchSelf();
            installed=false;
            throw;
        }
    }

    private void PatchPrefix(Type type,string method,string prefix)=>harmony.Patch(AccessTools.DeclaredMethod(type,method)
        ?? throw new MissingMethodException(type.FullName,method),prefix:new HarmonyMethod(typeof(OpponentAssignmentLease),prefix));

    private static bool Suppressed(Taskforce? side)=>Boundary.Suppresses(side);
    private static bool Suppressed(ObjectBase? unit)=>unit!=null && Boundary.Suppresses(unit._taskforce);

    private static bool SkipTaskforce(Taskforce __instance)=>!Suppressed(__instance);
    private static bool SkipFormation(UnitFormation __instance)=>!Suppressed(__instance._taskforce);
    private static bool SkipAi(ObjectBase? ____baseObject)=>!Suppressed(____baseObject);
    private static bool SkipUnit(ObjectBase __instance)=>!Suppressed(__instance);

    private static bool BlockTorpedoWireControl(Submarine? ____submarine,ref bool __result)
    {
        if (!Suppressed(____submarine)) return true;
        __result=false;
        return false;
    }

    private static bool BlockLikelyHostileShortcut(SensorSystem? sys,ref bool __result)
    {
        if (!Suppressed(sys?._baseObject)) return true;
        __result=false;
        return false;
    }

    private static bool MatchPlayerAircraftAiStates(Aircraft __instance,ref bool __result)
    {
        if (!Suppressed(__instance)) return true;
        __result=Globals.useExperimentalAircraftAI;
        return false;
    }

    private static bool MatchPlayerCombatSpeedControl(ObjectBase __instance,bool ____speedSetByPlayer,ref bool __result)
    {
        if (!Suppressed(__instance)) return true;
        __result=!____speedSetByPlayer;
        return false;
    }

    private static void EnterUnitFixedUpdate(ObjectBase __instance,out ObjectBase? __state)
    {
        __state=activeStateMachineOwner;
        activeStateMachineOwner=Suppressed(__instance) ? __instance : null;
    }

    private static void ExitUnitFixedUpdate(ObjectBase? __state)
    {
        activeStateMachineOwner=__state;
    }

    private static bool FilterStateMachineTransition(
        List<StateMachine.Transition>? ____anyTransitions,
        List<StateMachine.Transition>? ____currentTransitions,
        ref StateMachine.Transition? __result)
    {
        if (activeStateMachineOwner==null || !Suppressed(activeStateMachineOwner)) return true;
        __result=BlockedStateTypes.Count>0
            ? OpponentNativeAiBoundary.SelectAllowedTransition(
                ____anyTransitions,
                ____currentTransitions,
                BlockedStateTypes,
                static t=>t.To?.GetType(),
                static t=>t.Condition())
            : OpponentNativeAiBoundary.SelectAllowedTransition(
                ____anyTransitions,
                ____currentTransitions,
                static t=>t.To?.GetType().FullName,
                static t=>t.Condition());
        return false;
    }

    private static System.Reflection.MethodInfo? FindLaunchVehicleMethod()
    {
        const System.Reflection.BindingFlags declared=System.Reflection.BindingFlags.DeclaredOnly|System.Reflection.BindingFlags.Instance|
            System.Reflection.BindingFlags.Public|System.Reflection.BindingFlags.NonPublic;
        var deck=typeof(FlightDeck);
        var slot=deck.Assembly.GetType("SeaPower.FlightDeckParking+Slot",false);
        var launchPoint=deck.Assembly.GetType("SeaPower.LaunchPoint",false);
        if (slot!=null && launchPoint!=null)
        {
            var beta=deck.GetMethod("launchVehicle",declared,null,new[]{typeof(Elevator),typeof(int),typeof(int),
                typeof(int),typeof(int),typeof(UnitFormation).MakeByRefType(),typeof(bool),typeof(LaunchTaskParameters),slot,launchPoint},null);
            if (beta!=null) return beta;
        }
        return deck.GetMethod("launchVehicle",declared,null,new[]{typeof(Elevator),typeof(int),typeof(int),
            typeof(int),typeof(int),typeof(UnitFormation).MakeByRefType(),typeof(bool),typeof(LaunchTaskParameters)},null);
    }

    private static void AfterOpponentLaunch(ObjectBase? __result)
    {
        if (__result==null || __result is not (Aircraft or Helicopter) || !Suppressed(__result)) return;
        doctrineAdapter?.TryDisableSurfaceAutoAttack(__result);
        __result.SetWeaponStatus(ObjectBase.WeaponStatus.Tight,false);
    }

    public void Stop()
    {
        if (!installed) return;
        activeStateMachineOwner=null;
        Boundary.Reset();
        harmony.UnpatchSelf();
        installed=false;
    }
}
