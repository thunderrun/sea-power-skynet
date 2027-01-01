using System;
using System.Collections.Generic;
using System.Reflection;
using System.Runtime.CompilerServices;
using SeaPowerAi.Contracts;
using Member = SeaPowerAi.Adapter.Core.NativePlayerObservationSource.Member;

namespace SeaPowerAi.Adapter.Core;

/// <summary>Stock map's Destroyed flag, limited to own units and admitted side-plot records.</summary>
public sealed class NativeUnitLosses
{
    private readonly NativePlayerObservationSource source;
    private readonly Action<BattlefieldEvent> publish;
    private readonly Member destroyed,baseObject;
    private readonly MethodInfo isUnit,mapVehicle;
    private ConditionalWeakTable<object,object> reported=new ConditionalWeakTable<object,object>();
    private readonly Dictionary<string,string> labels=new Dictionary<string,string>(StringComparer.Ordinal);
    private long scene;

    internal NativeUnitLosses(Assembly game,NativePlayerObservationSource source,Action<BattlefieldEvent> publish)
    {
        this.source=source;this.publish=publish;
        var actor=game.GetType("SeaPower.ObjectBase",true)!;
        destroyed=NativePlayerObservationSource.Bind(actor,"IsDestroyed");
        baseObject=NativePlayerObservationSource.Bind(game.GetType("SeaPower.Vehicle",true)!,"BaseObject");
        isUnit=actor.GetMethod("isUnit",Type.EmptyTypes)??throw new MissingMethodException("native_loss_unit");
        mapVehicle=actor.GetMethod("GetMapVehicle",new[]{game.GetType("SeaPower.Taskforce",true)!})??throw new MissingMethodException("native_loss_side_plot");
    }

    internal bool IsUnitWreck(object? actor)=>actor!=null&&(bool)destroyed.Read(actor)!&&(bool)isUnit.Invoke(actor,null)!;
    // Called only after the native display predicate has admitted this side's map record.
    internal object? ContactWreck(object vehicle)=>baseObject.Read(vehicle) is object actor&&IsUnitWreck(actor) ? actor : null;

    // Called at the native flag change, before a wreck can leave the plot or roster.
    public void Observe(object actor)
    {
        if(source.ControlledSide is not object side||!IsUnitWreck(actor))return;
        if(source.CurrentOwnActorId(actor) is string id){RecordOwn(actor,id,null);return;}
        var vehicle=mapVehicle.Invoke(actor,new[]{side});
        if(source.AdmittedTrackId(vehicle) is string track&&source.TryResolveCurrentReportedVehicle(scene,track,out _))
        {
            source.RetireReportedContact(track); // Invalidate the handle between captures too.
            RecordContact(actor,track,null);
        }
    }

    internal void BeginPicture(long generation)
    {
        if(scene==generation)return;
        scene=generation;labels.Clear();reported=new ConditionalWeakTable<object,object>();
    }

    internal void RememberPicture(List<OwnUnitObservation> units,List<ContactObservation> contacts)
    {
        // Keep labels for the last admitted picture, not for unbounded old track numbers.
        labels.Clear();
        foreach(var unit in units)if(unit.Identity?.DisplayName is string name)labels[unit.ActorId]=name;
        foreach(var contact in contacts)if(contact.Classification?.Label is string label)labels[contact.TrackId]=label;
    }

    internal void RecordOwn(object nativeActor,string actor,string? currentLabel)=>Record(nativeActor,actor,null,currentLabel);
    internal void RecordContact(object nativeActor,string track,string? currentLabel)=>Record(nativeActor,null,track,currentLabel);

    private void Record(object nativeActor,string? actor,string? track,string? currentLabel)
    {
        if(reported.TryGetValue(nativeActor,out _))return;
        reported.Add(nativeActor,nativeActor);
        labels.TryGetValue(actor??track!,out var label);
        publish(new BattlefieldEvent {Kind=actor!=null?"own_unit_destroyed":"contact_destroyed",SimulationSeconds=source.CurrentSimulationSeconds,
            ActorId=actor,TrackId=track,Label=label??currentLabel});
    }
}
