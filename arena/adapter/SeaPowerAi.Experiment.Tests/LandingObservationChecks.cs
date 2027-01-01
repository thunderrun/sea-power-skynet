using System;
using System.Reflection;
using SeaPowerAi.Adapter.Core;

namespace SeaPowerAi.Experiment.Tests
{
    public static class LandingObservationChecks
    {
        public static void Run()
        {
            var side=PlayerObservationChecks.World();side._taskforceUnits.Clear();
            var plane=new SeaPower.Aircraft();var helo=new SeaPower.Helicopter();
            side._taskforceUnits.Add(plane);side._taskforceUnits.Add(helo);
            var game=Assembly.GetExecutingAssembly();var source=new NativePlayerObservationSource(game,"landing-check");
            var units=source.Capture().Observation!.OwnUnits;var observation=new NativeLandingObservation(game,source);
            var rollout=new SeaPower.Rollout();rollout._flightDeckTask.Vehicle=plane;
            var rotary=new SeaPower.HelicopterLanding();rotary._flightDeckTask.Vehicle=helo;
            var vtol=new SeaPower.VTOL_Landing();vtol._flightDeckTask.Vehicle=plane;
            if(observation.FinishedOwnedActor(rollout)!=null || observation.FinishedOwnedActor(rotary)!=null || observation.FinishedOwnedActor(vtol)!=null)
                throw new Exception("unfinished landing-state exit is not landing evidence");
            rollout.IsFinished=rotary._isFinished=vtol.IsFinished=true;
            if(observation.FinishedOwnedActor(rollout)!=units[0].ActorId || observation.FinishedOwnedActor(rotary)!=units[1].ActorId || observation.FinishedOwnedActor(vtol)!=units[0].ActorId)
                throw new Exception("completed physical landing must identify the exact owned aircraft");
            side._taskforceUnits.Remove(helo);plane.IsDestroyed=true;
            if(observation.FinishedOwnedActor(rotary)!=null || observation.FinishedOwnedActor(rollout)!=null)
                throw new Exception("no landing credited for a removed or destroyed aircraft");
            plane.IsDestroyed=false;plane.IsDespawned=true;
            if(observation.FinishedOwnedActor(vtol)!=null)throw new Exception("despawn is not a landing");
            Console.WriteLine("Landing observation passed: completed rollout, helicopter and VTOL exits; incomplete, removed, destroyed and despawned actors excluded (authored).");
        }
    }
}

namespace SeaPower
{
    public partial class ObjectBase { public bool IsDespawned {get;set;} }
    public class FlightDeckTask
    {
        public ObjectBase? Vehicle {get;set;}
        public System.Collections.Generic.List<object> Commands {get;}=new();
        public TakeoffDeckFixture _flightDeck=new TakeoffDeckFixture();
        public string? info;
        public float _duration;
    }
    public sealed class TakeoffDeckFixture { public ObjectBase? _baseObject; }
    public class Taxi { public FlightDeckTask _flightDeckTask=new FlightDeckTask(); }
    public sealed class Rollout : Taxi { public bool IsFinished {get;set;} public void onExit(){} }
    public sealed class HelicopterLanding { public FlightDeckTask _flightDeckTask=new FlightDeckTask(); public bool _isFinished; public void onExit(){} }
    public sealed class VTOL_Landing { public FlightDeckTask _flightDeckTask=new FlightDeckTask(); public bool IsFinished {get;set;} public void onExit(){} }
}
