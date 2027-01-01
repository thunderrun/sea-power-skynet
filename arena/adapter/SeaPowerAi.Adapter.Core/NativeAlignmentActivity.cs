using System;
using System.Collections;
using System.Reflection;
using SeaPowerAi.Contracts;
using Member = SeaPowerAi.Adapter.Core.NativePlayerObservationSource.Member;

namespace SeaPowerAi.Adapter.Core;

/// <summary>Reads the owned unit's cached status used by the stock alignment display, without calling it.</summary>
public sealed class NativeAlignmentActivity
{
    private readonly Member machine,currentState,tasks,taskTarget,taskUid,taskWeapon;
    private readonly Type vessel,helicopter;
    private readonly Member vesselUid,vesselStatus,helicopterUid,helicopterStatus;

    public NativeAlignmentActivity(Assembly game)
    {
        var actor=game.GetType("SeaPower.ObjectBase",true)!;
        machine=B(actor,"StateMachine");currentState=B(machine.ValueType,"CurrentState");tasks=B(actor,"_alignmentTasks");
        var task=tasks.ValueType.GetGenericArguments()[0];
        taskTarget=B(task,"_targetObject");taskUid=B(task,"_uid");taskWeapon=B(task,"_weaponSystem");
        vessel=game.GetType("VesselStates.Aligning",true)!;helicopter=game.GetType("HelicopterStates.Aligning",true)!;
        vesselUid=B(vessel,"_alignmentUId");vesselStatus=B(vessel,"_wsEngageState");
        helicopterUid=B(helicopter,"_alignmentUId");helicopterStatus=B(helicopter,"_wsEngageState");
    }

    private static Member B(Type type,string field)=>NativePlayerObservationSource.Bind(type,field);

    public bool TryRead(object ownedActor,Func<object,string?> admittedTrack,UnitTacticalState observation)
    {
        if(machine.Read(ownedActor) is not object controller||currentState.Read(controller) is not object state)return false;
        var type=state.GetType();if(type!=vessel&&type!=helicopter)return false;
        if(tasks.Read(ownedActor) is not IList list||list.Count==0||list[list.Count-1] is not object task)return true;
        // SetStatus/CheckIfStatusChanged use the last alignment, not an earlier queued task.
        observation.ActivityTargetTrackId=taskTarget.Read(task) is object target ? admittedTrack(target) : null;
        if(observation.ActivityTargetTrackId==null||taskWeapon.Read(task)==null)return true;
        var uid=type==vessel?vesselUid:helicopterUid;
        if(!Equals(uid.Read(state),taskUid.Read(task)))return true;
        var status=type==vessel?vesselStatus:helicopterStatus;
        // These are the two range reasons the audited native activity display uses.
        observation.ActivityReason=status.Read(state)?.ToString() switch {
            "TargetTooFar"=>"target_too_far", "TargetTooClose"=>"target_too_close", _=>null};
        return true;
    }
}
