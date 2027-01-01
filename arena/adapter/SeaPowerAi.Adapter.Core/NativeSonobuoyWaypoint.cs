using System;
using System.Reflection;
using Member = SeaPowerAi.Adapter.Core.NativePlayerObservationSource.Member;

namespace SeaPowerAi.Adapter.Core;

/// <summary>One fitted store at one geographic waypoint, using the stock native route task.</summary>
internal sealed class NativeSonobuoyWaypoint
{
    private readonly Type taskType;
    private readonly MethodInfo append;
    private readonly Member finished,sonobuoy,ammunitionName;
    private readonly object perLauncher;

    public NativeSonobuoyWaypoint(Assembly game,Type actor,Type geo)
    {
        taskType=game.GetType("SeaPower.AttackAtWaypoint",true)!;
        Type visual=game.GetType("SeaPower.VisualActionTask",true)!;
        Type salvo=game.GetType("SeaPower.EngageTask+SalvoType",true)!;
        append=actor.GetMethod("SetAttackAtWaypointTask",new[]{typeof(string),actor,geo,geo,typeof(int),visual,salvo,
            typeof(float),typeof(bool),typeof(bool),typeof(string),typeof(string)}) ?? throw new MissingMethodException("native_sonobuoy_waypoint");
        finished=NativePlayerObservationSource.Bind(taskType,"_isCompleted");
        sonobuoy=NativePlayerObservationSource.Bind(taskType,"_isSonobouyDrop");
        ammunitionName=NativePlayerObservationSource.Bind(taskType,"_ammunitionName");
        perLauncher=Enum.Parse(salvo,"PerLauncher");
    }

    public object? Append(object actor,string ammo,object point) =>
        // Same route and drop point; no target object, area selection, or formation propagation.
        append.Invoke(actor,new object?[]{ammo,null,point,point,1,null,perLauncher,0f,false,true,null,null});

    public bool IsDrop(object task)=>taskType.IsInstanceOfType(task) && (bool)sonobuoy.Read(task)!;
    public bool MatchesAmmo(object task,string ammo)=>IsDrop(task) && Equals(ammunitionName.Read(task),ammo);
    public bool Finished(object task)=>(bool)finished.Read(task)!;
}
