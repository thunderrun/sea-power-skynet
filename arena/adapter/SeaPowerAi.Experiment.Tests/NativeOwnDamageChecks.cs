using System;
using System.Reflection;
using SeaPowerAi.Adapter.Core;
using SeaPowerAi.Contracts;

namespace SeaPowerAi.Experiment.Tests
{
    internal static class NativeOwnDamageChecks
    {
        private static void Check(bool good,string label) {if(!good)throw new Exception("Own damage invariant: "+label);}

        public static void Run()
        {
            var reader=new NativeOwnDamage(Assembly.GetExecutingAssembly());
            UnitTacticalState Read(SeaPower.ObjectBase unit){var state=new UnitTacticalState();reader.Read(unit,state);return state;}
            var ship=new SeaPower.Vessel {Compartments=new SeaPower.Compartments()};
            foreach(var (percent,expected) in new[]{(100f,"undamaged"),(90f,"light"),(70f,"moderate"),(35f,"severe"),(34.9f,"critical"),(float.NaN,"unknown")})
            {
                ship.Compartments.IntegrityPercentage=percent;
                Check(Read(ship).DamageState==expected,"native integrity maps to "+expected);
            }
            ship.Compartments.IntegrityPercentage=95;
            ship.Compartments._immobile=true;
            ship.Compartments._currentFires=new[]{SeaPower.DamageValues.FireType.Moderate,SeaPower.DamageValues.FireType.Severe};
            var state=Read(ship);
            Check(state.DamageState=="light"&&string.Join(",",state.CriticalEffects!)=="immobile,severe_fire","localized functional loss does not inflate integrity band");
            ship.IsDestroyed=true;ship.Compartments._isSinking=true;
            Check(Read(ship).DamageState=="destroyed"&&Array.IndexOf(Read(ship).CriticalEffects!,"sinking")>=0,"native destruction and sinking are distinct facts");
            var plane=new SeaPower.Aircraft {ComponentIntegrity=76};
            Check(Read(plane).DamageState=="moderate"&&Read(plane).CriticalEffects==null,"component-based platform does not invent hull effects");
            Check(Read(new SeaPower.LandUnit()).DamageState=="unknown","declined out parameter is not full health");

            var side=PlayerObservationChecks.World();side._taskforceUnits.Add(ship);
            var source=new NativePlayerObservationSource(Assembly.GetExecutingAssembly(),"damage-fixture");
            var row=source.Capture().Observation!;row.OwnUnits[1].TacticalState=state;
            var decoded=ContractJson.Decode<ObservationEnvelope>(ContractJson.Encode(row));
            Check(ContractValidation.Observation(decoded,true)==null&&decoded.OwnUnits[1].TacticalState?.DamageState=="light"&&
                decoded.OwnUnits[1].TacticalState?.CriticalEffects?.Length==2,"damage report crosses the strict observation codec");
            Console.WriteLine("Owned damage bands, independent compartment effects, unknown values and observation roundtrip passed (authored).");
        }
    }
}

namespace SeaPower
{
    public partial class ObjectBase
    {
        public Compartments? Compartments {get;set;}
        public float? ComponentIntegrity {get;set;}
    }
    public sealed class Compartments
    {
        public float IntegrityPercentage=100;
        public bool _immobile,_isSinking;
        public DamageValues.FireType[] _currentFires=Array.Empty<DamageValues.FireType>();
    }
    public static class DamageValues {public enum FireType {No,SelfExtinguishing,Moderate,Severe}}
    public sealed partial class Condition
    {
        private static bool TryGetUnitIntegrityPercent(ObjectBase unit,out float percent)
        {
            float? native=unit.Compartments?.IntegrityPercentage??unit.ComponentIntegrity;
            percent=native??100;return native.HasValue;
        }
    }
}
