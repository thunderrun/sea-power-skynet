namespace SeaPowerAi.Adapter.Core;

public sealed class MissionAutoExitPolicy
{
    private double? exitAt;
    public bool Continuing {get;private set;}
    public void Clear(){Continuing=false;exitAt=null;}

    public bool ExitDue(double missionSeconds,bool scored,bool nativeEndPending)
    {
        // A timed ending may score only in the debrief. Let its clock run and Sea Power open the report.
        Continuing=scored || nativeEndPending;
        if(!scored || nativeEndPending){exitAt=null;return false;}
        exitAt??=missionSeconds+10*60;
        return missionSeconds>=exitAt.Value;
    }
}
