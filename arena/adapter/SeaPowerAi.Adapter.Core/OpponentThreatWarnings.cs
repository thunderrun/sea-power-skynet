using System.Collections.Generic;
using System.Runtime.CompilerServices;

namespace SeaPowerAi.Adapter.Core;

/// <summary>The stock alert history belongs to the player. Keep the opponent's history
/// on its own link so neither side consumes the other's warnings.</summary>
public sealed class OpponentThreatWarnings
{
    private readonly NativePlayerObservationSource source;
    private readonly ConditionalWeakTable<object,HashSet<string>> reported=new();
    private double lastGunfireAt=double.NegativeInfinity;

    public OpponentThreatWarnings(NativePlayerObservationSource source)=>this.source=source;

    // Mirror ObjectBase._reportedWeapons before the missile recipient check. The
    // selected weapon can be reported even when no map track exists.
    public bool FirstSelection(object receiver,object weapon)=>source.IsOpposing &&
        source.OwnActorId(receiver) is string id && reported.GetOrCreateValue(weapon).Add(id);

    public bool AcceptGunfire(object receiver,object? firingSide,bool ciws,double unscaledTime)
    {
        // TryRaisePlayerThreatAlert has one unscaled 30-second timer for all under-fire reports.
        if(unscaledTime-lastGunfireAt<30 || !source.IsOpposing || (ciws && !source.IsAircraft(receiver)) ||
            ReferenceEquals(firingSide,source.ControlledSide) || source.CurrentOwnActorId(receiver)==null)return false;
        lastGunfireAt=unscaledTime;
        return true;
    }
}
