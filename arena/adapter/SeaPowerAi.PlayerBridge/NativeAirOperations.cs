using System;
using System.Collections.Generic;
using System.Reflection;
using System.Reflection.Emit;
using HarmonyLib;
using SeaPower;
using UnityEngine;

namespace SeaPowerAi.PlayerBridge;

/// <summary>Preserve native airfield staging motion and keep shipboard VTOL approaches turn-capable.</summary>
internal sealed class NativeAirOperations
{
    private readonly Harmony harmony=new Harmony("SeaPowerAi.PlayerBridge.AirOperations");
    private static Func<Taskforce,bool>? controlsSide;

    public void Start(Func<Taskforce,bool> controls)
    {
        controlsSide=controls;
        harmony.Patch(Require(typeof(Approach),nameof(Approach.onEnter)),
            postfix:new HarmonyMethod(typeof(NativeAirOperations),nameof(AfterApproachStarts)));
        var groundTaxi=typeof(MotionController).Assembly.GetType("SeaPower.GroundTaxiPhysics",true)!;
        harmony.Patch(Require(groundTaxi,nameof(MotionController.OnFixedUpdate)),transpiler:Hook(nameof(LocalTaxiPose)));
        harmony.Patch(Require(typeof(EmbarkElevator),"MoveToRidePosition"),transpiler:Hook(nameof(LocalRidePosition)));
    }

    public void Stop(){controlsSide=null;harmony.UnpatchSelf();}

    private static MethodInfo Require(Type type,string method)=>AccessTools.DeclaredMethod(type,method)
        ?? throw new MissingMethodException(type.FullName,method);
    private static HarmonyMethod Hook(string method)=>new HarmonyMethod(Require(typeof(NativeAirOperations),method));

    private static Transform? StagingParent(ObjectBase? unit)
    {
        if(unit is not Aircraft aircraft || aircraft._flightDeckState!=nameof(EmbarkElevator) || aircraft._isInFlight ||
            aircraft.IsDestroyed || aircraft._taskforce is not Taskforce side || controlsSide?.Invoke(side)!=true ||
            aircraft._homeBase is not LandUnit airfield || !ReferenceEquals(airfield._taskforce,side) ||
            !airfield.HasRole(ObjectBaseParameters.UnitRoles.Airfield))return null;
        var parent=airfield.transform;
        return aircraft.transform.parent==parent ? parent : null;
    }

    private static Transform? TaxiParent(MotionController taxi)=>StagingParent(taxi._ac);
    private static Transform? RideParent(EmbarkElevator staging)=>StagingParent(staging._flightDeckTask.Vehicle);

    private static IEnumerable<CodeInstruction> LocalTaxiPose(IEnumerable<CodeInstruction> instructions,ILGenerator generator)=>
        UseLocalParent(instructions,generator,nameof(TaxiParent),
            (AccessTools.Method(typeof(Transform),nameof(Transform.Translate),new[]{typeof(Vector3),typeof(Space)}),nameof(TranslateTaxi),1),
            (AccessTools.Method(typeof(Transform),nameof(Transform.RotateAround),new[]{typeof(Vector3),typeof(Vector3),typeof(float)}),nameof(RotateTaxi),2));

    private static IEnumerable<CodeInstruction> LocalRidePosition(IEnumerable<CodeInstruction> instructions,ILGenerator generator)=>
        UseLocalParent(instructions,generator,nameof(RideParent),
            (AccessTools.Method(typeof(Transform),nameof(Transform.Translate),new[]{typeof(Vector3),typeof(Transform)}),nameof(TranslateRide),1));

    private static IEnumerable<CodeInstruction> UseLocalParent(IEnumerable<CodeInstruction> instructions,ILGenerator generator,
        string parentLookup,params (MethodInfo Native,string Replacement,int Expected)[] calls)
    {
        var code=new List<CodeInstruction>(instructions);
        var parent=generator.DeclareLocal(typeof(Transform));
        var result=new List<CodeInstruction>{new CodeInstruction(OpCodes.Ldarg_0),new CodeInstruction(OpCodes.Call,Require(typeof(NativeAirOperations),parentLookup)),new CodeInstruction(OpCodes.Stloc,parent)};
        var found=new int[calls.Length];
        // Resolve eligibility once per native update. Add the cached parent to each matching pose call.
        foreach(var instruction in code)
        {
            for(int i=0;i<calls.Length;i++)
            {
                if(!instruction.Calls(calls[i].Native))continue;
                var argument=new CodeInstruction(OpCodes.Ldloc,parent);
                argument.labels.AddRange(instruction.labels);instruction.labels.Clear();
                argument.blocks.AddRange(instruction.blocks);instruction.blocks.Clear();
                result.Add(argument);
                instruction.opcode=OpCodes.Call;instruction.operand=Require(typeof(NativeAirOperations),calls[i].Replacement);
                found[i]++;break;
            }
            result.Add(instruction);
        }
        for(int i=0;i<calls.Length;i++)if(found[i]!=calls[i].Expected)throw new MissingMethodException("Unexpected staging pose call sites: "+calls[i].Replacement);
        return result;
    }

    // At remote airfields a normal slow-taxi step can be smaller than half a world-coordinate float step.
    // Accumulate in the parent frame so rotation and the final positioning step keep the same precision.
    private static void TranslateTaxi(Transform aircraft,Vector3 displacement,Space space,Transform? parent)
    {
        if(parent==null || space!=Space.World){aircraft.Translate(displacement,space);return;}
        aircraft.localPosition+=parent.InverseTransformVector(displacement);
    }

    private static void RotateTaxi(Transform aircraft,Vector3 point,Vector3 axis,float angle,Transform? parent)
    {
        if(parent==null){aircraft.RotateAround(point,axis,angle);return;}
        if(angle==0)return;
        var pivot=parent.InverseTransformPoint(point);
        var offset=parent.TransformVector(aircraft.localPosition-pivot);
        var turn=Quaternion.AngleAxis(angle,axis);
        aircraft.localPosition=pivot+parent.InverseTransformVector(turn*offset);
        aircraft.localRotation=Quaternion.AngleAxis(angle,parent.InverseTransformDirection(axis))*aircraft.localRotation;
    }

    private static void TranslateRide(Transform aircraft,Vector3 displacement,Transform relativeTo,Transform? parent)
    {
        if(parent==null || relativeTo!=parent){aircraft.Translate(displacement,relativeTo);return;}
        aircraft.localPosition+=parent.InverseTransformVector(parent.TransformDirection(displacement));
    }

    private static void AfterApproachStarts(FlightDeckTask ____flightDeckTask)
    {
        var deck=____flightDeckTask._flightDeck;
        if(deck._baseObject is not Vessel ship || ship._taskforce is not Taskforce side || controlsSide?.Invoke(side)!=true ||
            ____flightDeckTask.Vehicle is not Aircraft aircraft || !ReferenceEquals(aircraft._taskforce,side) || !aircraft.Ap._isVTOL ||
            ____flightDeckTask._recoveryPoint is not RecoveryPoint point || !point._allowedTypes.Contains(VehicleType.VTOL) ||
            point._allowedTypes.Contains(VehicleType.Plane) || point._allowedTypes.Contains(VehicleType.STOL))return;

        // The approach is still fixed-wing. At stall speed a slow-pitch aircraft
        // can use all of its available lift just to stay level, leaving no turn.
        // Reserve lateral authority at the lowest native crew efficiency (0.8).
        float pitchRate=aircraft.Ap._maxTurnRates.x;
        if(!(pitchRate>0) || float.IsInfinity(pitchRate))return;
        float turnSpeed=1.3f*9.81f/(0.8f*pitchRate*Mathf.Deg2Rad)*1.94384f;
        float knots=Mathf.Clamp(turnSpeed,deck._approachVelocity,Mathf.Max(deck._approachVelocity,deck._circuitVelocity));
        aircraft.SetSpeedCommand<ConstantSpeed>(new ConstantSpeed(knots,aircraft));
    }
}
