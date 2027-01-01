using System;
using System.Collections.Generic;
using SeaPowerAi.Contracts;

namespace SeaPowerAi.Adapter.Core;

/// <summary>
/// Tracks own units explicitly excluded from Player AI commanders for the current mission,
/// propagates player ownership once to aircraft launching from player-controlled decks and to whole
/// native formations, and blocks AI commands targeting excluded units on the game thread.
/// </summary>
public sealed class PlayerUnitControl
{
    private long currentScene=-1;
    private long lastBattlefieldSequence;
    private bool defaultToAi=true;
    private bool nextDefaultToAi=true;
    private bool missionStarted;
    private bool hasManualOverride;
    private readonly HashSet<string> knownActors=new HashSet<string>(StringComparer.Ordinal);
    private readonly HashSet<string> excludedActors=new HashSet<string>(StringComparer.Ordinal);
    private readonly HashSet<string> deckPropagatedActors=new HashSet<string>(StringComparer.Ordinal);
    private readonly Dictionary<string,string> actorFormation=new Dictionary<string,string>(StringComparer.Ordinal);
    private readonly Dictionary<string,List<string>> formationMembers=new Dictionary<string,List<string>>(StringComparer.Ordinal);
    private readonly Dictionary<string,string> formationLeader=new Dictionary<string,string>(StringComparer.Ordinal);
    private readonly HashSet<string> presentActors=new HashSet<string>(StringComparer.Ordinal);
    private readonly List<string> scratchKeys=new List<string>();

    public bool DefaultToAi=>defaultToAi;

    /// <summary>
    /// Updates whether units start delegated to AI. Applies immediately before the mission clock
    /// starts and before manual per-unit changes; otherwise takes effect on the next mission.
    /// </summary>
    public bool SetDefaultToAi(bool value)
    {
        nextDefaultToAi=value;
        if (missionStarted || hasManualOverride || defaultToAi==value) return false;
        defaultToAi=value;
        knownActors.Clear();
        excludedActors.Clear();
        deckPropagatedActors.Clear();
        return true;
    }

    public bool IsExcluded(string actorId)=>excludedActors.Contains(actorId) || (!defaultToAi && !knownActors.Contains(actorId));

    public bool IsAnyExcluded(IReadOnlyList<string> actorIds)
    {
        for (int i=0;i<actorIds.Count;i++) if (IsExcluded(actorIds[i])) return true;
        return false;
    }

    public void SetExcluded(IReadOnlyList<string> actorIds,bool excluded)
    {
        hasManualOverride=true;
        for (int i=0;i<actorIds.Count;i++)
        {
            string id=actorIds[i];
            if (string.IsNullOrEmpty(id)) continue;
            knownActors.Add(id);
            // Remember any explicit player choice so later deck propagation never reverts it.
            deckPropagatedActors.Add(id);
            if (excluded) excludedActors.Add(id);
            else excludedActors.Remove(id);
        }
    }

    public void ResetLinkSequence()=>lastBattlefieldSequence=0;

    public void Clear()
    {
        currentScene=-1;
        lastBattlefieldSequence=0;
        missionStarted=false;
        hasManualOverride=false;
        defaultToAi=nextDefaultToAi;
        knownActors.Clear();
        excludedActors.Clear();
        deckPropagatedActors.Clear();
        actorFormation.Clear();
        formationMembers.Clear();
        formationLeader.Clear();
    }

    /// <summary>Called while projecting LaunchTasks on a deck so spotting/elevator aircraft inherit deck control once.</summary>
    public void RecordDeckLaunchAircraft(string deckActorId,string aircraftActorId)
    {
        if (string.IsNullOrEmpty(deckActorId) || string.IsNullOrEmpty(aircraftActorId)) return;
        if (!knownActors.Contains(deckActorId))
        {
            knownActors.Add(deckActorId);
            if (!defaultToAi) excludedActors.Add(deckActorId);
        }
        bool deckExcluded=excludedActors.Contains(deckActorId);
        if (deckPropagatedActors.Add(aircraftActorId))
        {
            knownActors.Add(aircraftActorId);
            if (deckExcluded) excludedActors.Add(aircraftActorId);
            else excludedActors.Remove(aircraftActorId);
        }
    }

    public bool IsBlocked(CommandEnvelope command)
    {
        if (command==null || excludedActors.Count==0) return false;
        // Contact marking labels the shared plot rather than commanding a unit.
        if (command.Kind==CommandKind.SetPlatformSetting && command.SettingId=="mark-contact") return false;
        if (excludedActors.Contains(command.ActorId)) return true;
        if (command.TargetActorId!=null && command.SettingId is "force-recover-launch" or "join-formation" or "merge-formation" &&
            excludedActors.Contains(command.TargetActorId)) return true;
        if (command.FormationRoster!=null)
            for (int i=0;i<command.FormationRoster.Length;i++)
                if (excludedActors.Contains(command.FormationRoster[i])) return true;
        if (command.TargetFormationRoster!=null)
            for (int i=0;i<command.TargetFormationRoster.Length;i++)
                if (excludedActors.Contains(command.TargetFormationRoster[i])) return true;
        if (command.MovementScope==MovementScope.Formation &&
            actorFormation.TryGetValue(command.ActorId,out string? fid) &&
            formationMembers.TryGetValue(fid,out var members))
        {
            for (int i=0;i<members.Count;i++) if (excludedActors.Contains(members[i])) return true;
        }
        return false;
    }

    public void Observe(ObservationEnvelope observation)
    {
        if (observation==null) return;
        if (currentScene!=-1 && currentScene!=observation.SceneGeneration)
        {
            // A scene generation increment on the same match can occur on link reattach; Clear() resets on mission unload.
            lastBattlefieldSequence=0;
        }
        currentScene=observation.SceneGeneration;
        if (observation.SimulationSeconds>0) missionStarted=true;

        actorFormation.Clear();
        formationLeader.Clear();
        foreach (var list in formationMembers.Values) list.Clear();
        presentActors.Clear();

        foreach (var unit in observation.OwnUnits)
        {
            if (unit.TacticalState?.DamageState=="destroyed") continue;
            presentActors.Add(unit.ActorId);
            string? fid=unit.TacticalState?.FormationId;
            if (string.IsNullOrEmpty(fid)) continue;
            actorFormation[unit.ActorId]=fid!;
            if (!formationMembers.TryGetValue(fid!,out var list)) {list=new List<string>(4);formationMembers[fid!]=list;}
            list.Add(unit.ActorId);
            if (unit.FormationControl==FormationControl.Leader || unit.TacticalState?.IsLeader==true)
                formationLeader[fid!]=unit.ActorId;
        }

        // Prune destroyed or landed actors from exclusion and propagation state.
        PruneSet(knownActors);
        PruneSet(excludedActors);
        PruneSet(deckPropagatedActors);

        // Apply the match-start delegation default to newly observed decks before propagating to launched aircraft.
        foreach (var unit in observation.OwnUnits)
        {
            if (unit.TacticalState?.DamageState=="destroyed") continue;
            if (unit.TacticalState?.FlightDeck==null) continue;
            if (knownActors.Add(unit.ActorId) && !defaultToAi) excludedActors.Add(unit.ActorId);
        }

        // Fallback propagation for grounded aircraft listed in ForceRecoverableAircraft and takeoffs from decks.
        foreach (var unit in observation.OwnUnits)
        {
            if (unit.TacticalState?.DamageState=="destroyed") continue;
            var grounded=unit.TacticalState?.FlightDeck?.ForceRecoverableAircraft;
            if (grounded!=null)
            {
                bool deckExcluded=excludedActors.Contains(unit.ActorId);
                for (int i=0;i<grounded.Length;i++)
                    if (presentActors.Contains(grounded[i]) && deckPropagatedActors.Add(grounded[i]))
                    {
                        knownActors.Add(grounded[i]);
                        if (deckExcluded) excludedActors.Add(grounded[i]);
                        else excludedActors.Remove(grounded[i]);
                    }
            }
        }

        if (observation.BattlefieldEvents!=null)
        {
            long maxSeq=lastBattlefieldSequence;
            for (int i=0;i<observation.BattlefieldEvents.Length;i++)
            {
                var ev=observation.BattlefieldEvents[i];
                if (ev.Sequence<=lastBattlefieldSequence) continue;
                if (ev.Sequence>maxSeq) maxSeq=ev.Sequence;
                if (ev.Kind=="own_aircraft_took_off" && ev.DeckActorId!=null && ev.ActorId!=null && presentActors.Contains(ev.ActorId))
                {
                    if (deckPropagatedActors.Add(ev.ActorId))
                    {
                        knownActors.Add(ev.ActorId);
                        if (excludedActors.Contains(ev.DeckActorId)) excludedActors.Add(ev.ActorId);
                        else excludedActors.Remove(ev.ActorId);
                    }
                }
            }
            lastBattlefieldSequence=maxSeq;
        }

        // Apply the match-start delegation default to any remaining newly observed units.
        foreach (string id in presentActors)
        {
            if (knownActors.Add(id) && !defaultToAi) excludedActors.Add(id);
        }

        // Keep whole native formations aligned with their current leader's player-control state.
        foreach (var item in formationMembers)
        {
            var members=item.Value;
            if (members.Count<2) continue;
            if (!formationLeader.TryGetValue(item.Key,out string? leader)) continue;
            bool leaderExcluded=excludedActors.Contains(leader);
            for (int i=0;i<members.Count;i++)
            {
                knownActors.Add(members[i]);
                if (leaderExcluded) excludedActors.Add(members[i]);
                else excludedActors.Remove(members[i]);
            }
        }

        foreach (var unit in observation.OwnUnits)
            unit.PlayerControlled=excludedActors.Contains(unit.ActorId);
    }

    private void PruneSet(HashSet<string> set)
    {
        if (set.Count==0) return;
        scratchKeys.Clear();
        foreach (string id in set) if (!presentActors.Contains(id)) scratchKeys.Add(id);
        for (int i=0;i<scratchKeys.Count;i++) set.Remove(scratchKeys[i]);
        scratchKeys.Clear();
    }
}
