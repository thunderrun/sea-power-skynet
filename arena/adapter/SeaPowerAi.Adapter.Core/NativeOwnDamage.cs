using System;
using System.Reflection;
using SeaPowerAi.Contracts;
using Member = SeaPowerAi.Adapter.Core.NativePlayerObservationSource.Member;

namespace SeaPowerAi.Adapter.Core;

/// <summary>Read-only owned-unit damage, independent of the damage-control UI.</summary>
public sealed class NativeOwnDamage
{
    private readonly MethodInfo integrity;
    private readonly Member destroyed,compartments,immobile,sinking,fires;
    private readonly object severeFire;

    public NativeOwnDamage(Assembly game)
    {
        var actor=game.GetType("SeaPower.ObjectBase",true)!;
        var condition=game.GetType("SeaPower.Condition",true)!;
        integrity=condition.GetMethod("TryGetUnitIntegrityPercent",BindingFlags.Static|BindingFlags.NonPublic,null,
            new[]{actor,typeof(float).MakeByRefType()},null) ?? throw new MissingMethodException("native_unit_integrity");
        destroyed=Bind(actor,"IsDestroyed");compartments=Bind(actor,"Compartments");
        immobile=Bind(compartments.ValueType,"_immobile");sinking=Bind(compartments.ValueType,"_isSinking");fires=Bind(compartments.ValueType,"_currentFires");
        severeFire=Enum.Parse(fires.ValueType.GetElementType()!,"Severe");
    }

    private static Member Bind(Type type,string field)=>NativePlayerObservationSource.Bind(type,field);

    public void Read(object actor,UnitTacticalState state)
    {
        if ((bool)destroyed.Read(actor)!) state.DamageState="destroyed";
        else
        {
            // The game uses cached compartment integrity for ships/subs and weighted
            // fitted component integrity otherwise. The out value starts at 100 even on failure.
            object?[] args={actor,null};
            state.DamageState=(bool)integrity.Invoke(null,args)! && args[1] is float value ? Band(value) : "unknown";
        }
        if (compartments.Read(actor) is not object hull) return; // No audited critical-effect source for this platform.
        bool stopped=(bool)immobile.Read(hull)!,goingDown=(bool)sinking.Read(hull)!;
        bool burning=false;
        if (fires.Read(hull) is not Array fireStates) return;
        foreach (object? fire in fireStates) if (Equals(fire,severeFire)) {burning=true;break;}
        int size=(stopped?1:0)+(goingDown?1:0)+(burning?1:0);
        var effects=size==0?Array.Empty<string>():new string[size];int count=0;
        if (stopped) effects[count++]="immobile";
        if (goingDown) effects[count++]="sinking";
        if (burning) effects[count]="severe_fire";
        state.CriticalEffects=effects;
    }

    private static string Band(float value)=>value switch
    {
        >=99.9f and <=100.1f=>"undamaged",
        >=90 and <99.9f=>"light",
        >=70 and <90=>"moderate",
        >=35 and <70=>"severe",
        >=0 and <35=>"critical",
        _=>"unknown"
    };
}
