using System;
using System.Reflection;
using SeaPowerAi.Contracts;
using Member = SeaPowerAi.Adapter.Core.NativePlayerObservationSource.Member;

namespace SeaPowerAi.Adapter.Core;

/// <summary>Fuel state and stock range ring for a resolved owned airborne unit.</summary>
public sealed class NativeOwnAircraftFuel
{
    private readonly Type aircraft,helicopter;
    private readonly Member aircraftInFlight,helicopterInFlight,destroyed,unlimited,range,rangeValue;
    private readonly Member fuelBudget,fuelBudgetValue,parameters,maxFuelBudget;
    private readonly Member recovery,hasDestination,motion,commandVelocity;
    private readonly Func<float,float> toNauticalMiles,speedOfSound;

    public NativeOwnAircraftFuel(Assembly game)
    {
        var actor=game.GetType("SeaPower.ObjectBase",true)!;
        aircraft=game.GetType("SeaPower.Aircraft",true)!;helicopter=game.GetType("SeaPower.Helicopter",true)!;
        aircraftInFlight=Bind(aircraft,"_isInFlight");helicopterInFlight=Bind(helicopter,"_isInFlight");
        destroyed=Bind(actor,"IsDestroyed");unlimited=Bind(actor,"_unlimitedFuel");
        range=Bind(actor,"RangeOnMap");rangeValue=Bind(range.ValueType,"Value");
        fuelBudget=Bind(actor,"RangeInKm");fuelBudgetValue=Bind(fuelBudget.ValueType,"Value");
        parameters=Bind(actor,"_obp");maxFuelBudget=Bind(parameters.ValueType,"_maxRangeInKm");
        recovery=Bind(actor,"VirtualRecovery");hasDestination=Bind(recovery.ValueType,"HasDestination");
        motion=Bind(aircraft,"Motioncontroller");commandVelocity=Bind(motion.ValueType,"CommandVelocity");
        var convert=game.GetType("SeaPower.Utils",true)!.GetMethod("unityHeightToNauticalMiles",new[]{typeof(float)})
            ?? throw new MissingMethodException("native_aircraft_range_scale");
        toNauticalMiles=(Func<float,float>)convert.CreateDelegate(typeof(Func<float,float>));
        var sound=game.GetType("SeaPower.Atmosphere",true)!.GetMethod("SpeedOfSound",new[]{typeof(float)})
            ?? throw new MissingMethodException("native_aircraft_speed_of_sound");
        speedOfSound=(Func<float,float>)sound.CreateDelegate(typeof(Func<float,float>));
    }

    private static Member Bind(Type type,string field)=>NativePlayerObservationSource.Bind(type,field);

    public void Capture(object actor,UnitTacticalState state)
    {
        bool rotary=helicopter.IsInstanceOfType(actor);
        var inFlight=rotary ? helicopterInFlight : aircraft.IsInstanceOfType(actor) ? aircraftInFlight : null;
        if (inFlight==null || !(bool)inFlight.Read(actor)! || (bool)destroyed.Read(actor)!) return;
        // Unlimited overrides the ring with a huge sentinel, not a physical range.
        if ((bool)unlimited.Read(actor)!) {state.FuelRange=new AircraftFuelRange {Basis="unlimited"};return;}
        // Both flight models derive fuel mass from this budget and the current fitted maximum.
        if (parameters.Read(actor) is object fit && Finite(maxFuelBudget.Read(fit)) is double capacity && capacity>0 &&
            fuelBudget.Read(actor) is object budget && Finite(fuelBudgetValue.Read(budget)) is double remaining)
            state.FuelRemainingPercent=Math.Round(Math.Max(0,Math.Min(100,100*remaining/capacity)),1);

        if (recovery.Read(actor) is not object destination || range.Read(actor) is not object estimate || rangeValue.Read(estimate) is not float native) return;
        var miles=toNauticalMiles(native);
        if (float.IsNaN(miles) || float.IsInfinity(miles)) return;
        // With a destination, the ring budgets fuel for recovery already and may go negative.
        bool reservesRecovery=(bool)hasDestination.Read(destination)!;
        var fuelRange=new AircraftFuelRange {Basis=reservesRecovery ? "recovery_margin" : "remaining_range",
            EstimateNauticalMiles=Math.Round(reservesRecovery ? miles : Math.Max(0,miles),1)};
        if (!rotary && state.HeightMetres is double altitude && motion.Read(actor) is object controller &&
            Finite(commandVelocity.Read(controller)) is double speed && speed>=0 &&
            Finite(speedOfSound((float)altitude)) is double sound && sound>0)
            fuelRange.CommandMach=Math.Round(speed/sound,3);
        state.FuelRange=fuelRange;
    }

    private static double? Finite(object? value)=>NativePlayerObservationSource.FiniteNumber(value);
}
