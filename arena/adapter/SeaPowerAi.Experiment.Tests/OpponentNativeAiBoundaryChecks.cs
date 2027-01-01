using System;
using System.Collections.Generic;
using SeaPowerAi.Adapter.Core;

namespace SeaPowerAi.Experiment.Tests
{
internal static class OpponentNativeAiBoundaryChecks
{
    public static void Run()
    {
        var boundary=new OpponentNativeAiBoundary();
        var enemy=new StubTaskforce();
        var player=new StubTaskforce();

        // Starts inactive: nothing suppressed, neither side touched.
        Check(!boundary.Active && !boundary.Suppresses(enemy) && !boundary.Suppresses(player),"inactive boundary must not suppress either side");

        boundary.Bind(enemy);
        Check(!boundary.Suppresses(enemy),"bound but inactive boundary must not suppress enemy");

        // Prepare mid-game state before enabling Opponent AI:
        // - enemy submarine is mid-baffle-clear with stale radar/alert timers and auto-missile targets
        // - enemy vessel is in FormationSprint
        // - enemy vessel2 is in shared AvoidingCollision (must NOT be disrupted!)
        // - enemy destroyed sub is in TorpedoEvasion (must be skipped!)
        var sub=new StubSubmarine(new SubmarineStates.ClearBafflesTurningBack()) { _clearDatumUntil=1200.0, _pendingClearDatum=true };
        sub._ai._onAlert=true;
        sub._ai._turnOffAirSearchRadarsTime=950.0;
        sub._ai._turnOffSurfaceSearchRadarsTime=960.0;
        sub._ai._turnOffTowedSonarsTime=970.0;
        sub._ai._objectToAttack=new object();
        sub._ai._objectToClassify=new object();
        sub._ai._objectToIdentify=new object();
        sub._ai._objectToReacquire=new object();
        sub._ai._autoSelectedMissileTargets.Add(new object());
        sub._ai._defensiveMissileTargets.Add(new object());
        sub._ai._taskforceCuedMissileTargets.Add(new object());

        var vessel=new StubVessel(new VesselStates.FormationSprint());
        vessel._ai._onAlert=true;
        vessel._ai._turnOffAirSearchRadarsTime=880.0;

        var baffleVessel=new StubVessel(new VesselStates.ClearBafflesTurningBack());
        baffleVessel.CourseCommand.Value=new object();

        var avoiding=new StubVessel(new VesselStates.AvoidingCollision());
        var wreck=new StubSubmarine(new SubmarineStates.TorpedoEvasion()) { IsDestroyed=true };

        var aiCapUid=Guid.NewGuid();
        var commanderUid=Guid.NewGuid();
        var scriptedUid=Guid.NewGuid();
        var savedUid=Guid.NewGuid();
        var heldUid=Guid.NewGuid();
        var airbase=new StubAirbase();
        airbase._obp._flightDeck.FlightDeckTasks.Add(new PendingLaunchTask {_uid=aiCapUid,launchAllowed=true,_ltp=new StubLaunchParams {_missionType=StubMissionType.CAP}});
        airbase._obp._flightDeck.FlightDeckTasks.Add(new PendingLaunchTask {_uid=commanderUid,launchAllowed=true,_ltp=new StubLaunchParams {_missionType=StubMissionType.None}});
        airbase._obp._flightDeck.FlightDeckTasks.Add(new PendingLaunchTask {_uid=scriptedUid,launchAllowed=true,_ltp=new StubLaunchParams {_missionType=StubMissionType.CAP,_fromScript=true}});
        airbase._obp._flightDeck.FlightDeckTasks.Add(new PendingLaunchTask {_uid=savedUid,launchAllowed=true,_ltp=new StubLaunchParams {_missionType=StubMissionType.CAP,_fromSave=true}});
        airbase._obp._flightDeck.FlightDeckTasks.Add(new PendingLaunchTask {_uid=heldUid,launchAllowed=false,_ltp=new StubLaunchParams {_missionType=StubMissionType.CAP}});
        airbase._obp._flightDeck.FlightDeckTasks.Add(new PendingLaunchTask {_uid=Guid.NewGuid(),launchAllowed=true,_isCancelled=true,_ltp=new StubLaunchParams {_missionType=StubMissionType.CAP}});

        enemy._isOnAlert=true;
        var formation=new StubFormation { _isOnAlert=true };
        enemy.Formations.Add(formation);
        enemy._taskforceUnits.Add(sub);
        enemy._taskforceUnits.Add(vessel);
        enemy._taskforceUnits.Add(baffleVessel);
        enemy._taskforceUnits.Add(avoiding);
        enemy._taskforceUnits.Add(wreck);
        enemy._taskforceUnits.Add(airbase);

        // Mid-game enable: false -> true runs takeover sweep once.
        int enableCount=0,disableCount=0,swept=0;
        Check(boundary.Sync(true,onEnable:()=>{ enableCount++; swept=OpponentNativeAiBoundary.SweepTakeover(enemy); }),"false->true must report transition");
        Check(enableCount==1 && swept==3,"sweep must exit exactly the three live opponent-only states");
        Check(boundary.Active && boundary.Suppresses(enemy) && !boundary.Suppresses(player),"enemy suppressed, player untouched");
        Check(!enemy._isOnAlert && !formation._isOnAlert,"taskforce and formation alert flags cleared on takeover");
        Check(ReferenceEquals(sub.StateMachine.CurrentState,sub.state_default),"submarine exited ClearBafflesTurningBack to default");
        Check(ReferenceEquals(vessel.StateMachine.CurrentState,vessel.state_default),"vessel exited FormationSprint to default");
        Check(ReferenceEquals(baffleVessel.StateMachine.CurrentState,baffleVessel.state_default) && baffleVessel.CourseCommand.Value==null,
            "vessel exiting ClearBafflesTurningBack must clear reciprocal CourseCommand.Value");
        Check(avoiding.StateMachine.CurrentState is VesselStates.AvoidingCollision,"shared AvoidingCollision state must be preserved");
        Check(wreck.StateMachine.CurrentState is SubmarineStates.TorpedoEvasion,"destroyed unit must not be mutated");
        Check(!sub._ai._onAlert && sub._ai._turnOffAirSearchRadarsTime==-1.0 && sub._ai._turnOffSurfaceSearchRadarsTime==-1.0 && sub._ai._turnOffTowedSonarsTime==970.0,
            "stale alert and radar-scan timers reset to native -1 sentinel while preserving shared towed-sonar dip timer");
        Check(sub._clearDatumUntil==0.0 && !sub._pendingClearDatum,"submarine clear-datum state cleared");
        Check(sub._ai._objectToAttack==null && sub._ai._objectToClassify==null && sub._ai._objectToIdentify==null && sub._ai._objectToReacquire==null,
            "stale autonomous contact-prosecution targets cleared");
        Check(sub._ai._autoSelectedMissileTargets.Count==0 && sub._ai._defensiveMissileTargets.Count==0 && sub._ai._taskforceCuedMissileTargets.Count==0,
            "stale auto-selected missile target lists cleared");
        Check(airbase._obp._flightDeck.Aborted.Count==1 && airbase._obp._flightDeck.Aborted[0]==aiCapUid,
            "takeover sweep aborts pre-takeover native-AI pending launch while preserving manual, scripted, saved, and held tasks");

        // Idempotent enable does not re-sweep.
        Check(!boundary.Sync(true,onEnable:()=>enableCount++),"repeated true->true must be a no-op");
        Check(enableCount==1,"idempotent Sync must not re-run onEnable");

        // Transition filtering: opponent-only high-priority transitions are skipped without blocking lower-priority shared transitions.
        var anyTransitions=new List<StubTransition>
        {
            new(new SubmarineStates.TorpedoEvasion(),()=>true),
            new(new SubmarineStates.GoingToPeriscopeDepth(),()=>true),
            new(new SubmarineStates.AvoidingCollision(),()=>true),
        };
        var currentTransitions=new List<StubTransition>
        {
            new(new SubmarineStates.Sprint(),()=>true),
            new(new SubmarineStates.Default(),()=>true),
        };
        var chosen=OpponentNativeAiBoundary.SelectAllowedTransition(anyTransitions,currentTransitions,t=>t.To.GetType().FullName,t=>t.Condition());
        Check(chosen?.To is SubmarineStates.AvoidingCollision,"opponent-only transitions must be skipped while preserving AvoidingCollision");
        var blockedTypes=new HashSet<Type>
        {
            typeof(SubmarineStates.TorpedoEvasion),typeof(SubmarineStates.GoingToPeriscopeDepth),
            typeof(SubmarineStates.Sprint),typeof(SubmarineStates.ClearBafflesTurningBack),typeof(VesselStates.BuildContactSolution),
        };
        var fastChosen=OpponentNativeAiBoundary.SelectAllowedTransition(anyTransitions,currentTransitions,blockedTypes,t=>t.To.GetType(),t=>t.Condition());
        Check(fastChosen?.To is SubmarineStates.AvoidingCollision,"Type-set transition filter matches FullName filter");

        var evasionExit=new StubTransition(new SubmarineStates.Default(),()=>true);
        var automaticDefense=new List<StubTransition>{new(new SubmarineStates.CounterLaunch(),()=>true),new(new SubmarineStates.TorpedoEvasion(),()=>true)};
        Check(ReferenceEquals(OpponentNativeAiBoundary.SelectAllowedTransition(automaticDefense,new[]{evasionExit},
            t=>t.To.GetType().FullName,t=>t.Condition()),evasionExit),"explicit evasion can finish without enabling automatic counter-launch or re-entry");

        // When only opponent-only transitions match, returns null.
        var onlyOpponent=new List<StubTransition>
        {
            new(new SubmarineStates.ClearBafflesTurningBack(),()=>true),
            new(new VesselStates.BuildContactSolution(),()=>true),
        };
        Check(OpponentNativeAiBoundary.SelectAllowedTransition(onlyOpponent,null,t=>t.To.GetType().FullName,t=>t.Condition())==null,
            "opponent-only transitions must yield null when no shared transition matches");

        // Shared vessel SprintAndDrift (doctrine-gated, not opponent-only) stays allowed.
        Check(!OpponentNativeAiBoundary.IsOpponentOnlyState("VesselStates.Sprint")
            && !OpponentNativeAiBoundary.IsOpponentOnlyState("VesselStates.Drift")
            && !OpponentNativeAiBoundary.IsOpponentOnlyState("SubmarineStates.EmergencySurface")
            && !OpponentNativeAiBoundary.IsOpponentOnlyState("SubmarineStates.Aligning")
            && !OpponentNativeAiBoundary.IsOpponentOnlyState("VesselStates.Aligning"),
            "shared/safety states must never be classified as opponent-only");

        // Mid-game disable: true -> false restores native opponent AI immediately.
        Check(boundary.Sync(false,onDisable:()=>disableCount++),"true->false must report transition");
        Check(disableCount==1 && !boundary.Active && !boundary.Suppresses(enemy),"mid-game disable must restore native opponent AI");

        // Mid-game re-enable: if native AI re-entered GoingToPeriscopeDepth while off, re-enabling sweeps it back cleanly.
        sub.StateMachine.setState(new SubmarineStates.GoingToPeriscopeDepth());
        Check(boundary.Sync(true,onEnable:()=>{ enableCount++; swept=OpponentNativeAiBoundary.SweepTakeover(enemy); }),"mid-game re-enable must transition");
        Check(enableCount==2 && swept==1 && ReferenceEquals(sub.StateMachine.CurrentState,sub.state_default),
            "mid-game re-enable must exit GoingToPeriscopeDepth back to default");

        // Reset clears everything cleanly.
        boundary.Reset();
        Check(!boundary.Active && boundary.ControlledSide==null && !boundary.Suppresses(enemy),"Reset must clear active and side binding");

        Console.WriteLine("Opponent native AI boundary checks passed: systematic state filter, takeover sweep, and mid-game toggle/restore (authored).");
    }

    private static void Check(bool ok,string message)
    {
        if (!ok) throw new Exception("OpponentNativeAiBoundary check failed: "+message);
    }

    private sealed class StubTaskforce
    {
        public bool _isOnAlert;
        public List<StubFormation> Formations {get;}=new();
        public List<object> _taskforceUnits {get;}=new();
    }

    private sealed class StubFormation
    {
        public bool _isOnAlert;
    }

    private sealed class StubAi
    {
        public bool _onAlert;
        public double _turnOffAirSearchRadarsTime=-1.0;
        public double _turnOffSurfaceSearchRadarsTime=-1.0;
        public double _turnOffTowedSonarsTime=-1.0;
        public object? _objectToAttack,_objectToClassify,_objectToIdentify,_objectToReacquire;
        public List<object> _autoSelectedMissileTargets=new();
        public List<object> _defensiveMissileTargets=new();
        public List<object> _taskforceCuedMissileTargets=new();
    }

    private sealed class StubStateMachine
    {
        public object CurrentState {get;private set;}
        public StubStateMachine(object initial)=>CurrentState=initial;
        public void setState(object next)=>CurrentState=next;
    }

    private sealed class StubSubmarine
    {
        public bool IsDestroyed {get;set;}
        public StubAi _ai=new();
        public double _clearDatumUntil;
        public bool _pendingClearDatum;
        public SubmarineStates.Default state_default=new();
        public StubStateMachine StateMachine {get;}
        public StubSubmarine(object initialState)=>StateMachine=new StubStateMachine(initialState);
    }

    private sealed class StubReactiveProperty
    {
        public object? Value {get;set;}
    }

    private sealed class StubVessel
    {
        public bool IsDestroyed {get;set;}
        public StubAi _ai=new();
        public StubReactiveProperty CourseCommand {get;}=new();
        public VesselStates.Default state_default=new();
        public StubStateMachine StateMachine {get;}
        public StubVessel(object initialState)=>StateMachine=new StubStateMachine(initialState);
    }

    private sealed class StubTransition
    {
        public object To {get;}
        public Func<bool> Condition {get;}
        public StubTransition(object to,Func<bool> condition){To=to;Condition=condition;}
    }

    private enum StubMissionType { None=0, CAP=1 }
    private sealed class StubLaunchParams { public StubMissionType _missionType; public bool _fromScript,_fromSave; }
    private sealed class PendingLaunchTask { public Guid _uid; public bool launchAllowed,_isCancelled; public StubLaunchParams? _ltp; }
    private sealed class StubFlightDeck
    {
        public List<object> FlightDeckTasks {get;}=new();
        public List<Guid> Aborted {get;}=new();
        public void abortLaunchTask(Guid uid,bool delayed)
        {
            Aborted.Add(uid);
            FlightDeckTasks.RemoveAll(t=>t is PendingLaunchTask p && p._uid==uid);
        }
    }
    private sealed class StubAirbaseParams { public StubFlightDeck _flightDeck=new(); }
    private sealed class StubAirbase { public bool IsDestroyed {get;set;} public StubAirbaseParams _obp=new(); }
}
}

namespace SubmarineStates
{
    internal sealed class Default : IState {public int Priority=>10;}
    internal sealed class ClearBafflesTurningBack {}
    internal sealed class GoingToPeriscopeDepth {}
    internal sealed class CounterLaunch {}
    internal sealed class TorpedoEvasion : IState {public int Priority=>2;}
    internal sealed class EmergencySurface : IState {public int Priority=>0;}
    internal sealed class AvoidingCollision {}
}

namespace VesselStates
{
    internal sealed class FormationSprint {}
    internal sealed class ClearBafflesTurningBack {}
    internal sealed class AvoidingCollision {}
    internal sealed class BuildContactSolution {}
}
