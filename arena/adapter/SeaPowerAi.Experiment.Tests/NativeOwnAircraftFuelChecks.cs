using System;
using System.Reflection;
using SeaPowerAi.Adapter.Core;
using SeaPowerAi.Contracts;

namespace SeaPowerAi.Experiment.Tests
{
    internal static class NativeOwnAircraftFuelChecks
    {
        private static void Check(bool good,string label) {if(!good)throw new Exception("Aircraft range invariant: "+label);}

        public static void Run()
        {
            var game=Assembly.GetExecutingAssembly();var side=PlayerObservationChecks.World();
            var plane=new SeaPower.Aircraft {Motioncontroller=new SeaPower.MotionController {CommandVelocity=170}};
            var helo=new SeaPower.Helicopter();side._taskforceUnits.Add(helo);
            var source=new NativePlayerObservationSource(game,"aircraft-fuel-fixture");
            var row=source.Capture().Observation!;var reader=new NativeOwnAircraftFuel(game);
            UnitTacticalState Read(SeaPower.ObjectBase unit) {var state=new UnitTacticalState {HeightMetres=600};reader.Capture(unit,state);return state;}

            plane.RangeInKm.Value=240;plane._obp._maxRangeInKm=600;
            plane.RangeOnMap.Value=27.559496f*42.56f;
            Check(Read(plane) is {FuelRemainingPercent:40,FuelRange:{Basis:"remaining_range",EstimateNauticalMiles:42.6,CommandMach:0.5}},"capacity and stock range have separate units");
            plane.RangeOnMap.Value=27.559496f*70;
            Check(Read(plane) is {FuelRemainingPercent:40,FuelRange.EstimateNauticalMiles:70},"ring can change without a change in fuel");
            plane._obp._maxRangeInKm=480;
            Check(Read(plane).FuelRemainingPercent==50,"percent uses the current fitted capacity");

            helo.VirtualRecovery.HasDestination=true;
            helo.RangeOnMap.Value=-27.559496f*3.1f;helo.RangeInKm.Value=-1;helo._obp._maxRangeInKm=200;
            var margin=Read(helo);
            Check(margin is {FuelRemainingPercent:0,FuelRange:{Basis:"recovery_margin",EstimateNauticalMiles:-3.1,CommandMach:null}},
                "signed helicopter deficit does not invent fixed-wing inputs");

            plane.RangeOnMap.Value=float.NaN;
            Check(Read(plane) is {FuelRemainingPercent:50,FuelRange:null}&&Read(new SeaPower.Vessel()) is {FuelRemainingPercent:null,FuelRange:null},"unavailable ring does not hide fuel percentage");
            plane._obp._maxRangeInKm=0;
            Check(Read(plane).FuelRemainingPercent==null,"invalid capacity is unknown");
            plane._unlimitedFuel=true;
            Check(Read(plane) is {FuelRemainingPercent:null,FuelRange:{Basis:"unlimited",EstimateNauticalMiles:null}},"unlimited fuel has no numeric percentage or range");
            plane._isInFlight=false;helo.IsDestroyed=true;
            Check(Read(plane) is {FuelRemainingPercent:null,FuelRange:null}&&Read(helo) is {FuelRemainingPercent:null,FuelRange:null},"deck aircraft and lost aircraft have no fuel report");

            row.OwnUnits[1].TacticalState=margin;
            var decoded=ContractJson.Decode<ObservationEnvelope>(ContractJson.Encode(row));
            var fuel=decoded.OwnUnits[1].TacticalState!;
            Check(ContractValidation.Observation(decoded,true)==null && fuel is
                {FuelRemainingPercent:0,FuelRange:{Basis:"recovery_margin",EstimateNauticalMiles:-3.1}},
                "zero percent and signed range cross the strict observation contract");
            fuel.FuelRemainingPercent=101;
            Check(ContractValidation.Observation(decoded,true)=="invalid_aircraft_fuel_percent","out-of-range percentage is invalid");
            fuel.FuelRemainingPercent=0;fuel.FuelRange!.Basis="remaining_range";
            Check(ContractValidation.Observation(decoded,true)=="invalid_aircraft_fuel_range","negative unrestricted range is invalid");
            Console.WriteLine("Owned airborne fuel and stock range passed (authored percent, profile, recovery, unlimited, absence and observation roundtrip).");
        }
    }
}

namespace SeaPower
{
    public partial class ObjectBase
    {
        public bool _unlimitedFuel;
        public FloatValue RangeOnMap {get;}=new FloatValue();
        public FloatValue RangeInKm {get;}=new FloatValue();
    }
    public sealed class FloatValue {public float Value {get;set;}}
    public sealed class MotionController {public float CommandVelocity {get;set;}}
    public static class Atmosphere {public static float SpeedOfSound(float height)=>height==600?340:float.NaN;}
}
