using System;
using System.Globalization;
using System.Runtime.CompilerServices;

namespace SeaPowerAi.Adapter.Core;

/// <summary>Game-process-only continuity for companion connections. Called only on the capture thread.
/// A new wire link still receives a fresh native session, broker and execution profile.</summary>
public sealed class CompanionMatchIdentity
{
    private object? side,plot;
    private int sideCode;
    private double seconds;
    private long tick,nextActor,nextFormation,sequence;
    private ConditionalWeakTable<object,string> actors=new ConditionalWeakTable<object,string>();
    private ConditionalWeakTable<object,string> formations=new ConditionalWeakTable<object,string>();
    internal string MatchId { get; private set; }="";

    internal void Update(object currentSide,object currentPlot,int code,double time,long currentTick)
    {
        if(!ReferenceEquals(side,currentSide)||!ReferenceEquals(plot,currentPlot)||code!=sideCode||time<seconds||currentTick<tick)
        {
            MatchId=Guid.NewGuid().ToString("D");actors=new ConditionalWeakTable<object,string>();nextActor=0;sequence=0;
            formations=new ConditionalWeakTable<object,string>();nextFormation=0;
        }
        side=currentSide;plot=currentPlot;sideCode=code;seconds=time;tick=currentTick;
    }
    public void Invalidate(){side=null;plot=null;MatchId="";}
    internal string ActorId(object unit)=>actors.GetValue(unit,_=>"actor-"+(++nextActor).ToString(CultureInfo.InvariantCulture));
    internal string FormationId(object group)=>formations.GetValue(group,_=>"formation-"+(++nextFormation).ToString(CultureInfo.InvariantCulture));
    internal long NextSequence()=>checked(++sequence);
}
