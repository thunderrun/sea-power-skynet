using System;
using System.Reflection;
using System.Runtime.CompilerServices;
using HarmonyLib;
using SeaPower;

namespace SeaPowerAi.PlayerBridge;

// A manual waypoint and a scenario waypoint have the same native type. Record provenance at creation.
internal static class ScenarioWaypoints
{
    private static readonly ConditionalWeakTable<object,object> scenario=new ConditionalWeakTable<object,object>();
    [ThreadStatic] private static ObjectBase? authoring;
    public static bool Contains(object task)=>scenario.TryGetValue(task,out _);
    public static void Start(Harmony harmony)
    {
        harmony.Patch(AccessTools.Method(typeof(SceneCreator),"AddWaypoints"),prefix:new HarmonyMethod(typeof(ScenarioWaypoints),nameof(Begin)),
            finalizer:new HarmonyMethod(typeof(ScenarioWaypoints),nameof(End)));
        foreach(var m in typeof(UserRootNode).GetMethods(BindingFlags.Public|BindingFlags.Instance|BindingFlags.DeclaredOnly))
            if(!m.IsGenericMethod && (m.Name=="AddTask"||m.Name=="AddTaskNow"))harmony.Patch(m,postfix:new HarmonyMethod(typeof(ScenarioWaypoints),nameof(Added)));
    }
    private static void Begin(ObjectBase __1,out ObjectBase? __state){__state=authoring;authoring=__1;}
    private static void End(ObjectBase? __state)=>authoring=__state;
    private static void Added(object __0){if(authoring!=null && __0 is VisualActionTask task && ReferenceEquals(task._baseObject,authoring))scenario.GetValue(task,_=>new object());}
}
