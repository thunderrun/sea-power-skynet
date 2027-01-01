using System;
using System.Reflection;
using Member = SeaPowerAi.Adapter.Core.NativePlayerObservationSource.Member;

namespace SeaPowerAi.Adapter.Core;

/// <summary>Stock aircraft recovery order, without UI selection or alternate-base search.</summary>
internal sealed class NativeAircraftRecovery
{
    private readonly Member currentOrder,orderValue,orderType,orderTarget,landing,flightDeckState,virtualRecovery,virtualAvailable;
    private readonly MethodInfo homeBase,setOrder;
    private readonly MethodInfo? canAcceptAircraft,rebase,setTelegraph;
    private readonly Type? aircraft;
    private readonly object returnToBase,noOrder;

    public NativeAircraftRecovery(Type actor)
    {
        currentOrder=Bind(actor,"CurrentOrder");orderValue=Bind(currentOrder.ValueType,"Value");orderType=Bind(orderValue.ValueType,"OrderType");orderTarget=Bind(orderValue.ValueType,"TargetUnit");
        returnToBase=Enum.Parse(orderType.ValueType,"ReturnToBase");
        noOrder=Enum.Parse(orderType.ValueType,"None");
        landing=Bind(actor,"IsLanding");flightDeckState=Bind(actor,"_flightDeckState");
        virtualRecovery=Bind(actor,"VirtualRecovery");virtualAvailable=Bind(virtualRecovery.ValueType,"Available");
        homeBase=actor.GetMethod("getHomeBase",Type.EmptyTypes) ?? throw new MissingMethodException("native_home_base");
        setOrder=actor.GetMethod("setOrder",new[]{orderType.ValueType,actor,typeof(bool)}) ?? throw new MissingMethodException("native_recovery_order");
        canAcceptAircraft=actor.GetMethod("CanAcceptAircraft",BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic,null,new[]{actor,typeof(bool),typeof(bool),typeof(bool)},null);
        rebase=actor.GetMethod("Rebase",BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic,null,new[]{actor},null);
        aircraft=actor.Assembly.GetType("SeaPower.Aircraft",false);
        setTelegraph=actor.GetMethod("setTelegraph",BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic,null,new[]{typeof(int)},null);
    }

    private static Member Bind(Type type,string field)=>NativePlayerObservationSource.Bind(type,field);
    public bool Returning(object actor)=>currentOrder.Read(actor) is object current && orderValue.Read(current) is object order &&
        Equals(orderType.Read(order),returnToBase);

    public bool CanCancel(object actor)=>Returning(actor) && !(bool)landing.Read(actor)! &&
        flightDeckState.Read(actor) is null or "" or "ReturnToBase";

    public bool TryCancel(object actor)
    {
        if(!CanCancel(actor))return false;
        // Stock order clearing cancels virtual recovery; an en-route deck task exits on its own tick.
        setOrder.Invoke(actor,new[]{noOrder,null,(object)false});
        return !Returning(actor);
    }

    public object? RecoveryBase(object actor)
    {
        if (currentOrder.Read(actor) is object current && orderValue.Read(current) is object order &&
            Equals(orderType.Read(order),returnToBase))
            return orderTarget.Read(order); // Virtual recovery has no map destination.
        return homeBase.Invoke(actor,null);
    }

    public bool Accepts(object candidate,object aircraft)=>ReferenceEquals(candidate,homeBase.Invoke(aircraft,null)) ||
        canAcceptAircraft==null || (bool)canAcceptAircraft.Invoke(candidate,new object[]{aircraft,false,true,false})!;

    public bool CanStartRecovery(object actor)=>!(bool)landing.Read(actor)! && string.IsNullOrEmpty(flightDeckState.Read(actor) as string) && !Returning(actor);

    public bool TryDestination(object actor,Func<object,bool> ownedDeck,out object? destination,Func<object?>? alternateDeck=null)
    {
        destination=null;
        if (!CanStartRecovery(actor)) return false;
        if (homeBase.Invoke(actor,null) is object home && ownedDeck(home)) {destination=home;return true;}
        if (virtualRecovery.Read(actor) is object recovery && (bool)virtualAvailable.Read(recovery)!) return true;
        if (alternateDeck?.Invoke() is object alternate && ownedDeck(alternate)) {destination=alternate;return true;}
        return false;
    }

    public bool TryRequest(object actor,object? destination,bool cruise=false)
    {
        if (destination!=null && !ReferenceEquals(destination,homeBase.Invoke(actor,null)) && rebase!=null)
            rebase.Invoke(actor,new[]{destination});
        // This overload dispatches the specific stock RTB branch with display/voice disabled.
        setOrder.Invoke(actor,new[]{returnToBase,destination,(object)false});
        if (!Returning(actor)) return false;
        // Stock RTB preserves prior combat/evasion speed (e.g. afterburner); only reset
        // fixed-wing aircraft to Cruise telegraph (3) when explicitly requested.
        if (cruise && aircraft!=null && aircraft.IsInstanceOfType(actor) && setTelegraph!=null)
            setTelegraph.Invoke(actor,new object[]{3});
        return true;
    }
}
