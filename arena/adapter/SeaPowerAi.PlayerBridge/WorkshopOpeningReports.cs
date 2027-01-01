using System;
using System.Collections.Generic;
using System.Reflection;
using HarmonyLib;
using SeaPower;
using SeaPowerAi.Adapter.Core;
using SeaPowerAi.Contracts;

namespace SeaPowerAi.PlayerBridge;

// Node may still be starting when a game-menu or campaign launch fires its
// first trigger. Retain only actually delivered opposing-side messages.
internal sealed class WorkshopOpeningReports
{
    private static WorkshopOpeningReports? current;
    private readonly NativeMissionPopup popup;
    private readonly MethodInfo format;
    private readonly FieldInfo actor;
    private readonly Queue<MissionReport> reports=new Queue<MissionReport>();
    internal bool Pending=>reports.Count!=0;
    internal WorkshopOpeningReports(Assembly game){
        popup=new NativeMissionPopup(game);
        format=AccessTools.DeclaredMethod(popup.Factory.DeclaringType,"FormatPopupMessageText");
        actor=AccessTools.Field(typeof(Trigger),"_currentUnit");
    }
    internal void Start(Harmony harmony){
        current=this;
        harmony.Patch(AccessTools.DeclaredMethod(typeof(Trigger),"TryActionTrigger"),postfix:new HarmonyMethod(typeof(WorkshopOpeningReports),nameof(Released)));
    }
    private static void Released(Trigger __instance,bool __result){
        if(!__result||current is not {} c||string.IsNullOrWhiteSpace(__instance.RedSideMessageText))return;
        try{
            var data=c.format.Invoke(null,new[]{__instance.RedSideMessageText,c.actor.GetValue(__instance)});
            if(data!=null&&c.popup.ReadReport(data) is {} report){if(c.reports.Count==8)c.reports.Dequeue();c.reports.Enqueue(report);}
        }catch(TargetInvocationException){/* Optional read must not interrupt a native scenario trigger. */}
    }
    internal void Drain(Action<MissionReport> accept){while(reports.Count!=0)accept(reports.Dequeue());}
    internal void Clear()=>reports.Clear();
    internal void Stop(){current=null;Clear();}
}
