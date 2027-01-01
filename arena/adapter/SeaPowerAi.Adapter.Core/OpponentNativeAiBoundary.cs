using System;
using System.Collections;
using System.Collections.Generic;
using System.Reflection;

namespace SeaPowerAi.Adapter.Core;

/// <summary>
/// Systematic opponent-side native AI boundary. Suppresses opponent-only native automation while the
/// companion's opponent AI commander is enabled, and restores it immediately when turned off (including mid-game).
/// Shared native execution (damage control, collision/grounding avoidance, CIWS/chaff, aircraft missile evasion,
/// formation target distribution, and admitted weapon/route execution) stays untouched.
/// </summary>
public sealed class OpponentNativeAiBoundary
{
    private const BindingFlags MemberFlags=BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic;

    private static readonly HashSet<string> OpponentOnlyStates=new(StringComparer.Ordinal)
    {
        // SubmarineStates gated by !IsPlayerObject / DM._subAIAppliesToPlayer in Submarine.initStates
        "SubmarineStates.SelectMovementType",
        "SubmarineStates.Sprint",
        "SubmarineStates.Drift",
        "SubmarineStates.ClearBafflesTurningBack",
        "SubmarineStates.ClearBafflesListening",
        "SubmarineStates.GoingToPeriscopeDepth",
        "SubmarineStates.CounterLaunch",
        "SubmarineStates.TorpedoEvasion",
        "SubmarineStates.BuildContactSolution",
        "SubmarineStates.IdentifyContact",
        "SubmarineStates.ClassifyContact",
        "SubmarineStates.Snorkelling",
        "SubmarineStates.ClearingDatum",
        "SubmarineStates.GuidingMissiles",
        "SubmarineStates.OpeningToFiringRange",
        "SubmarineStates.ReacquireContact",

        // VesselStates gated by !IsPlayerObject / DM._subAIAppliesToPlayer in Vessel.initStates
        "VesselStates.FormationSprint",
        "VesselStates.FormationDrift",
        "VesselStates.ClearBafflesTurningBack",
        "VesselStates.FormationClearBafflesListening",
        "VesselStates.CounterLaunch",
        "VesselStates.TorpedoEvasion",
        "VesselStates.BuildContactSolution",
        "VesselStates.IdentifySubmergedContact",
        "VesselStates.ClassifySubmergedContact",
    };

    private object? controlledSide;
    private volatile bool active;

    public bool Active=>active;
    public object? ControlledSide=>controlledSide;

    public void Bind(object? side)=>controlledSide=side;

    /// <summary>Transition suppression state. Runs <paramref name="onEnable"/> on false->true and <paramref name="onDisable"/> on true->false.</summary>
    public bool Sync(bool enabled,Action? onEnable=null,Action? onDisable=null)
    {
        if (enabled==active) return false;
        active=enabled;
        if (enabled) onEnable?.Invoke();
        else onDisable?.Invoke();
        return true;
    }

    public void Reset()
    {
        active=false;
        controlledSide=null;
    }

    public bool Suppresses(object? side)=>active && controlledSide!=null && ReferenceEquals(controlledSide,side);

    public static IReadOnlyCollection<string> OpponentOnlyStateNames=>OpponentOnlyStates;

    public static bool IsOpponentOnlyState(string? fullStateTypeName)=>
        fullStateTypeName!=null && OpponentOnlyStates.Contains(fullStateTypeName);

    /// <summary>Fast transition filter using pre-resolved state Type references (zero Type.FullName/string hashing).</summary>
    public static T? SelectAllowedTransition<T>(IList<T>? anyTransitions,IList<T>? currentTransitions,
        HashSet<Type> blockedTypes,Func<T,Type?> targetStateType,Func<T,bool> condition) where T : class
    {
        if (anyTransitions!=null)
        {
            for (int i=0;i<anyTransitions.Count;i++)
            {
                var t=anyTransitions[i];
                var type=targetStateType(t);
                if ((type==null || !blockedTypes.Contains(type)) && condition(t)) return t;
            }
        }
        if (currentTransitions!=null)
        {
            for (int i=0;i<currentTransitions.Count;i++)
            {
                var t=currentTransitions[i];
                var type=targetStateType(t);
                if ((type==null || !blockedTypes.Contains(type)) && condition(t)) return t;
            }
        }
        return null;
    }

    /// <summary>
    /// Evaluate state-machine transitions while filtering out opponent-only target states,
    /// preserving lower-priority shared transitions (e.g. collision avoidance, aligning, default).
    /// </summary>
    public static T? SelectAllowedTransition<T>(IList<T>? anyTransitions,IList<T>? currentTransitions,
        Func<T,string?> targetStateType,Func<T,bool> condition) where T : class
    {
        if (anyTransitions!=null)
        {
            for (int i=0;i<anyTransitions.Count;i++)
            {
                var t=anyTransitions[i];
                if (!IsOpponentOnlyState(targetStateType(t)) && condition(t)) return t;
            }
        }
        if (currentTransitions!=null)
        {
            for (int i=0;i<currentTransitions.Count;i++)
            {
                var t=currentTransitions[i];
                if (!IsOpponentOnlyState(targetStateType(t)) && condition(t)) return t;
            }
        }
        return null;
    }

    /// <summary>
    /// One-shot takeover sweep when opponent AI is enabled (at start or mid-game):
    /// exits active opponent-only submarine/vessel states cleanly back to <c>state_default</c>,
    /// and clears stale native alert/radar-scan timers and auto-selected missile target lists.
    /// Returns the number of units exited from an opponent-only state.
    /// </summary>
    public static int SweepTakeover(object? taskforce)
    {
        if (taskforce==null) return 0;
        var tfType=taskforce.GetType();
        SetField(tfType,taskforce,"_isOnAlert",false);
        if (ReadMember(tfType,taskforce,"Formations") is IEnumerable formations)
        {
            foreach (object? formation in formations)
            {
                if (formation!=null) SetField(formation.GetType(),formation,"_isOnAlert",false);
            }
        }
        int exitedStates=0;
        if (ReadMember(tfType,taskforce,"_taskforceUnits") is IEnumerable units)
        {
            foreach (object? unit in units)
            {
                if (unit==null) continue;
                var unitType=unit.GetType();
                if (ReadMember(unitType,unit,"IsDestroyed") is true) continue;
                if (TryExitOpponentOnlyState(unitType,unit)) exitedStates++;
                ClearStaleAiState(unitType,unit);
                AbortNativeAiPendingLaunches(unitType,unit);
            }
        }
        return exitedStates;
    }

    private static void AbortNativeAiPendingLaunches(Type unitType,object unit)
    {
        object? obp=ReadMember(unitType,unit,"_obp");
        if (obp==null) return;
        object? deck=ReadMember(obp.GetType(),obp,"_flightDeck");
        if (deck==null) return;
        var deckType=deck.GetType();
        if (ReadMember(deckType,deck,"FlightDeckTasks") is not IEnumerable tasks) return;
        var abort=deckType.GetMethod("abortLaunchTask",MemberFlags,null,new[]{typeof(Guid),typeof(bool)},null);
        if (abort==null) return;
        List<Guid>? toAbort=null;
        foreach (object? task in tasks)
        {
            if (task==null) continue;
            var taskType=task.GetType();
            if (taskType.Name!="PendingLaunchTask") continue;
            if (ReadMember(taskType,task,"_isCancelled") is true) continue;
            if (ReadMember(taskType,task,"launchAllowed") is not true) continue;
            object? ltp=ReadMember(taskType,task,"_ltp");
            if (ltp==null) continue;
            var ltpType=ltp.GetType();
            if (ReadMember(ltpType,ltp,"_fromScript") is true || ReadMember(ltpType,ltp,"_fromSave") is true) continue;
            object? missionType=ReadMember(ltpType,ltp,"_missionType");
            if (missionType==null || Convert.ToInt32(missionType)==0) continue;
            if (ReadMember(taskType,task,"_uid") is Guid uid && uid!=Guid.Empty)
            {
                toAbort??=new List<Guid>();
                toAbort.Add(uid);
            }
        }
        if (toAbort==null) return;
        foreach (var uid in toAbort)
            abort.Invoke(deck,new object[]{uid,false});
    }

    private static bool TryExitOpponentOnlyState(Type unitType,object unit)
    {
        object? machine=ReadMember(unitType,unit,"StateMachine");
        if (machine==null) return false;
        var machineType=machine.GetType();
        object? current=ReadMember(machineType,machine,"CurrentState");
        string? currentName=current?.GetType().FullName;
        if (currentName==null || !IsOpponentOnlyState(currentName)) return false;
        object? defaultState=ReadMember(unitType,unit,"state_default");
        if (defaultState==null) return false;
        var setState=FindSingleArgSetState(machineType);
        if (setState==null) return false;
        setState.Invoke(machine,new[]{defaultState});
        // VesselStates.ClearBafflesTurningBack sets a 180-degree CourseCommand on enter and has an empty onExit().
        // Clear CourseCommand.Value so the ship does not stay locked on a reciprocal course after takeover.
        if (currentName=="VesselStates.ClearBafflesTurningBack") ClearCourseCommand(unitType,unit);
        return true;
    }

    private static void ClearCourseCommand(Type unitType,object unit)
    {
        object? course=ReadMember(unitType,unit,"CourseCommand");
        if (course==null) return;
        var valueProp=course.GetType().GetProperty("Value",MemberFlags);
        if (valueProp!=null && valueProp.CanWrite) valueProp.SetValue(course,null,null);
    }

    private static void ClearStaleAiState(Type unitType,object unit)
    {
        SetField(unitType,unit,"_clearDatumUntil",0.0);
        SetField(unitType,unit,"_pendingClearDatum",false);
        object? ai=ReadMember(unitType,unit,"_ai");
        if (ai==null) return;
        var aiType=ai.GetType();
        SetField(aiType,ai,"_onAlert",false);
        SetField(aiType,ai,"_turnOffAirSearchRadarsTime",-1.0);
        SetField(aiType,ai,"_turnOffSurfaceSearchRadarsTime",-1.0);
        SetField(aiType,ai,"_objectToAttack",null);
        SetField(aiType,ai,"_objectToClassify",null);
        SetField(aiType,ai,"_objectToIdentify",null);
        SetField(aiType,ai,"_objectToReacquire",null);
        ClearList(aiType,ai,"_autoSelectedMissileTargets");
        ClearList(aiType,ai,"_defensiveMissileTargets");
        ClearList(aiType,ai,"_taskforceCuedMissileTargets");
    }

    private static MethodInfo? FindSingleArgSetState(Type machineType)
    {
        foreach (var method in machineType.GetMethods(MemberFlags))
        {
            if (method.Name=="setState" && method.GetParameters().Length==1) return method;
        }
        return null;
    }

    private static object? ReadMember(Type type,object instance,string name)
    {
        var prop=type.GetProperty(name,MemberFlags);
        if (prop!=null && prop.GetIndexParameters().Length==0) return prop.GetValue(instance,null);
        var field=FindField(type,name);
        return field?.GetValue(instance);
    }

    private static void SetField(Type type,object instance,string name,object? value)
    {
        var field=FindField(type,name);
        if (field==null) return;
        if (value is double d && field.FieldType==typeof(float)) value=(float)d;
        field.SetValue(instance,value);
    }

    private static void ClearList(Type type,object instance,string name)
    {
        if (FindField(type,name)?.GetValue(instance) is IList list) list.Clear();
    }

    private static FieldInfo? FindField(Type? type,string name)
    {
        while (type!=null)
        {
            var field=type.GetField(name,MemberFlags|BindingFlags.DeclaredOnly);
            if (field!=null) return field;
            type=type.BaseType;
        }
        return null;
    }
}
