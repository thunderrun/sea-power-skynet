namespace SeaPowerAi.Adapter.Core;

/// <summary>Local-only diagnostic. Not part of the transport, recording or model contracts.</summary>
public sealed class CaptureFaultDiagnostic
{
    public string Phase {get;}
    public string? SubjectId {get;}
    public string ExceptionType {get;}
    public string? InvariantCode {get;}
    public string LocalExceptionMessage {get;}
    public long LastSnapshotSequence {get;}
    public double LastReadSimulationSeconds {get;}

    internal CaptureFaultDiagnostic(string phase,string? subject,string type,string? invariant,string message,long sequence,double simulation)
    {
        Phase=phase;SubjectId=subject;ExceptionType=SafeTypeName(type);InvariantCode=invariant;LocalExceptionMessage=OneLine(message);
        LastSnapshotSequence=sequence;LastReadSimulationSeconds=simulation;
    }

    private static string SafeTypeName(string type)
    {
        if(type.Length==0||type.Length>80)return "unknown";
        foreach(char c in type)if(!char.IsLetterOrDigit(c)&&c!='_'&&c!='`')return "unknown";
        return type;
    }

    private static string OneLine(string message)
    {
        int length=System.Math.Min(message.Length,320);
        var text=new char[length];
        for(int i=0;i<length;i++)text[i]=char.IsControl(message[i])||message[i]=='\u2028'||message[i]=='\u2029'?' ':message[i];
        return new string(text)+(message.Length>length?"...":"");
    }

    // Admission, authority, identity, clock and binding failures are never retried here.
    internal bool IsRetriableRead=>ExceptionType is not ("MissingMemberException" or "MissingMethodException" or "MissingFieldException" or "OutOfMemoryException") &&
        Phase is ("own_telemetry" or "contact_geometry" or "contact_details" or "contact_motion" or "contact_signal" or "mission_reports");
}

/// <summary>One new attachment after a capture read failure, at most once in 30 wall seconds.</summary>
public sealed class CaptureReattachBudget
{
    private const long CooldownMs=30_000;
    private long? lastAttempt;

    public static bool AllowsManual(string? stopReason,CaptureFaultDiagnostic? fault,bool cleanupConfirmed)=>cleanupConfirmed&&
        (stopReason=="observation_encoding_failed" || stopReason=="native_capture_failed"&&fault?.IsRetriableRead==true);

    public bool TryConsume(CaptureFaultDiagnostic? fault,bool cleanupConfirmed,long nowMs)
    {
        if(!cleanupConfirmed||fault?.IsRetriableRead!=true||(lastAttempt is long prior&&nowMs-prior<CooldownMs))return false;
        lastAttempt=nowMs;
        return true;
    }
}
