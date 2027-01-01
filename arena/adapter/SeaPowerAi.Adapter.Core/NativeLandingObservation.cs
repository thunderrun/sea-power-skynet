using System;
using System.Reflection;
using Member = SeaPowerAi.Adapter.Core.NativePlayerObservationSource.Member;

namespace SeaPowerAi.Adapter.Core;

/// <summary>Observe only the stock physical landing/rollout completion paths. The shared
/// inventory registration method also runs during cancellation/despawn and is not landing proof.</summary>
public sealed class NativeLandingObservation
{
    private readonly NativePlayerObservationSource source;
    private readonly Member vehicle,destroyed,despawned;
    private readonly (Type Type,Member Task,Member Finished)[] states;
    public MethodInfo[] Exits {get;}

    public NativeLandingObservation(Assembly game,NativePlayerObservationSource source)
    {
        this.source=source;
        var actor=game.GetType("SeaPower.ObjectBase",true)!;
        vehicle=NativePlayerObservationSource.Bind(game.GetType("SeaPower.FlightDeckTask",true)!,"Vehicle");
        destroyed=NativePlayerObservationSource.Bind(actor,"IsDestroyed");despawned=NativePlayerObservationSource.Bind(actor,"IsDespawned");
        var names=new[]{"Rollout","HelicopterLanding","VTOL_Landing"};
        states=new (Type,Member,Member)[names.Length];Exits=new MethodInfo[names.Length];
        for(int i=0;i<names.Length;i++){
            var type=game.GetType("SeaPower."+names[i],true)!;
            states[i]=(type,NativePlayerObservationSource.Bind(type,"_flightDeckTask"),NativePlayerObservationSource.Bind(type,names[i]=="HelicopterLanding"?"_isFinished":"IsFinished"));
            Exits[i]=type.GetMethod("onExit",BindingFlags.Public|BindingFlags.NonPublic|BindingFlags.Instance|BindingFlags.DeclaredOnly,null,Type.EmptyTypes,null)??throw new MissingMethodException(type.FullName,"onExit");
        }
    }

    public string? FinishedOwnedActor(object state)
    {
        foreach(var b in states)if(state.GetType()==b.Type && b.Task.Read(state) is object task && vehicle.Read(task) is object actor &&
            source.IsAircraft(actor) && source.CurrentOwnActorId(actor) is string id && !(bool)destroyed.Read(actor)! && !(bool)despawned.Read(actor)! && (bool)b.Finished.Read(state)!)return id;
        return null;
    }
}
