using System;
using System.Reflection;
using Member = SeaPowerAi.Adapter.Core.NativePlayerObservationSource.Member;

namespace SeaPowerAi.Adapter.Core;

/// <summary>Bracket the stock takeoff state exit and require a transition of the same owned
/// aircraft's in-flight flag. No pending group is inferred from type, count, or timing.</summary>
public sealed class NativeTakeoffObservation
{
    private readonly NativePlayerObservationSource source;
    private readonly Member vehicle,deck,host,airborne,helicopterAirborne,destroyed,despawned;
    private readonly Type helicopter;
    private readonly (Type Type,Member Task)[] states;
    public MethodInfo[] Exits {get;}

    public sealed class Start
    {
        internal readonly object Actor,Host;
        internal readonly string ActorId,HostId;
        internal Start(object actor,object host,string actorId,string hostId){Actor=actor;Host=host;ActorId=actorId;HostId=hostId;}
    }

    public NativeTakeoffObservation(Assembly game,NativePlayerObservationSource source)
    {
        this.source=source;
        var task=game.GetType("SeaPower.FlightDeckTask",true)!;vehicle=NativePlayerObservationSource.Bind(task,"Vehicle");
        deck=NativePlayerObservationSource.Bind(task,"_flightDeck");host=NativePlayerObservationSource.Bind(deck.ValueType,"_baseObject");
        var actor=game.GetType("SeaPower.ObjectBase",true)!;helicopter=game.GetType("SeaPower.Helicopter",true)!;
        destroyed=NativePlayerObservationSource.Bind(actor,"IsDestroyed");despawned=NativePlayerObservationSource.Bind(actor,"IsDespawned");
        airborne=NativePlayerObservationSource.Bind(game.GetType("SeaPower.Aircraft",true)!,"_isInFlight");helicopterAirborne=NativePlayerObservationSource.Bind(helicopter,"_isInFlight");
        var names=new[]{"PlaneTakeOff","HelicopterTakeOff","VTOLTakeOff","STOLTakeOff"};
        states=new (Type,Member)[names.Length];Exits=new MethodInfo[names.Length];
        for(int i=0;i<names.Length;i++){
            var type=game.GetType("SeaPower."+names[i],true)!;states[i]=(type,NativePlayerObservationSource.Bind(type,"_flightDeckTask"));
            Exits[i]=type.GetMethod("onExit",BindingFlags.Public|BindingFlags.NonPublic|BindingFlags.Instance|BindingFlags.DeclaredOnly,null,Type.EmptyTypes,null)??throw new MissingMethodException(type.FullName,"onExit");
        }
    }
    private bool InFlight(object actor)=>(bool)(helicopter.IsInstanceOfType(actor)?helicopterAirborne:airborne).Read(actor)!;
    private bool Alive(object actor)=>!(bool)destroyed.Read(actor)! && !(bool)despawned.Read(actor)!;
    public Start? Before(object state)
    {
        foreach(var b in states)if(state.GetType()==b.Type && b.Task.Read(state) is object task && deck.Read(task) is object d && host.Read(d) is object h &&
            source.CurrentOwnActorId(h) is string hid && vehicle.Read(task) is object a && source.IsAircraft(a) && source.CurrentOwnActorId(a) is string aid && Alive(a) && !InFlight(a))return new Start(a,h,aid,hid);
        return null;
    }
    public (string Actor,string Deck)? After(Start? start)
    {
        if(start!=null && source.CurrentOwnActorId(start.Actor)==start.ActorId && source.CurrentOwnActorId(start.Host)==start.HostId && Alive(start.Actor) && InFlight(start.Actor))
            return (start.ActorId,start.HostId);
        return null;
    }
}
