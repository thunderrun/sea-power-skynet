using System;
using System.Reflection;
using SeaPowerAi.Adapter.Core;

namespace SeaPowerAi.Experiment.Tests
{
    public static class TakeoffObservationChecks
    {
        public static void Run()
        {
            var side=PlayerObservationChecks.World();side._taskforceUnits.Clear();
            var plane=new SeaPower.Aircraft {_isInFlight=false};var helo=new SeaPower.Helicopter {_isInFlight=false};var deck=new SeaPower.Vessel();
            side._taskforceUnits.Add(plane);side._taskforceUnits.Add(helo);side._taskforceUnits.Add(deck);
            var game=Assembly.GetExecutingAssembly();var source=new NativePlayerObservationSource(game,"takeoff-check");
            var units=source.Capture().Observation!.OwnUnits;var observation=new NativeTakeoffObservation(game,source);
            var task=new SeaPower.FlightDeckTask {Vehicle=plane};task._flightDeck._baseObject=deck;
            foreach(var state in new object[]{new SeaPower.PlaneTakeOff {_flightDeckTask=task},new SeaPower.HelicopterTakeOff {_flightDeckTask=task},new SeaPower.VTOLTakeOff {_flightDeckTask=task},new SeaPower.STOLTakeOff {_flightDeckTask=task}}){
                bool rotary=state is SeaPower.HelicopterTakeOff;var actor=rotary?helo:plane;task.Vehicle=actor;actor._isInFlight=false;
                var before=observation.Before(state);
                if(before==null || observation.After(before)!=null)throw new Exception("takeoff needs a positive transition");
                actor._isInFlight=true;var result=observation.After(before);
                if(result?.Actor!=units[rotary?1:0].ActorId || result?.Deck!=units[2].ActorId || observation.Before(state)!=null)
                    throw new Exception("takeoff must name the exact owned actor and deck, once per transition");
            }
            plane._isInFlight=false;var takeoff=new SeaPower.PlaneTakeOff {_flightDeckTask=task};var pending=observation.Before(takeoff);
            plane._isInFlight=true;plane.IsDestroyed=true;if(observation.After(pending)!=null)throw new Exception("destroyed actor counted as airborne");
            plane.IsDestroyed=false;side._taskforceUnits.Remove(deck);if(observation.After(pending)!=null)throw new Exception("foreign deck credited with takeoff");
            Console.WriteLine("Takeoff observation passed: plane, helo, VTOL and STOL in-flight transitions on an owned deck; no credit for unchanged, destroyed or foreign state (authored).");
        }
    }
}
namespace SeaPower
{
    public sealed class PlaneTakeOff : Taxi { public void onExit(){} }
    public sealed class HelicopterTakeOff { public FlightDeckTask _flightDeckTask=new FlightDeckTask(); public void onExit(){} }
    public sealed class VTOLTakeOff { public FlightDeckTask _flightDeckTask=new FlightDeckTask(); public void onExit(){} }
    public sealed class STOLTakeOff { public FlightDeckTask _flightDeckTask=new FlightDeckTask(); public void onExit(){} }
}
