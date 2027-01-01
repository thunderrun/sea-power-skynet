namespace SeaPowerAi.Adapter.Core;

// Wall-clock override for the selection UI. Camera cuts do not use this timer.
public sealed class CinemaSelectionIdle
{
    private double resumeAt=double.NegativeInfinity;

    public void RecordSelection(double now)=>resumeAt=now+30;
    public bool CanFollow(double now)=>now>=resumeAt;
    public void Reset()=>resumeAt=double.NegativeInfinity;
}
