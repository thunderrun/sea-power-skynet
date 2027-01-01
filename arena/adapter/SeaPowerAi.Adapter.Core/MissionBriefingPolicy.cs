namespace SeaPowerAi.Adapter.Core;

/// <summary>Clock ownership is established at the native pause call, never inferred from how long time has stood still.</summary>
public sealed class MissionBriefingPolicy
{
    public bool OwnsPause {get;private set;}
    public void Pausing(bool loadingMessage,bool alreadyPaused,bool inMessagePause)=>OwnsPause=loadingMessage && (!alreadyPaused || OwnsPause && inMessagePause);
    public void Clear(){OwnsPause=false;Reset();}
    private object? reading;
    private double due;
    public static bool CanAcknowledge(bool playerAi,bool outro,bool continuing)=>continuing || playerAi && !outro;
    public bool Elapsed(object? eligible,double wallSeconds,bool immediate=false)
    {
        if(!ReferenceEquals(eligible,reading)){reading=eligible;due=wallSeconds+30;}
        if(eligible==null || double.IsPositiveInfinity(due) || !immediate && wallSeconds<due)return false;
        due=double.PositiveInfinity;return true;
    }
    public void Reset()=>reading=null;
}
