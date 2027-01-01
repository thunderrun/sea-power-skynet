using System;
using System.Globalization;
using System.IO;
using System.Text;
using SeaPowerAi.Contracts;

namespace SeaPowerAi.Adapter.Core;

public enum ObserverStopReason { Stopped, OutputLimit, SourceFault, UnsupportedAssembly, BindingFailed, WorkerFault, HostRequested, WatchdogExpired }
public enum CaptureProvenance { Native, AuthoredFixture }

/// <summary>Worker-only private smoke export, NOT a transport or a model-input file format.</summary>
public sealed class PlayerCaptureJsonlWriter : IDisposable
{
    public const string PluginVersion="0.2.1";
    public const int MaximumExportBytes=16*1024*1024;
    private const int FooterReserve=256;
    private readonly StreamWriter writer;
    private readonly long maximumBytes;
    private long bytes;
    private string? previousProfile, previousMarker;
    private bool completed, sawFault;
    public PlayerCaptureJsonlWriter(Stream stream,string assemblySha256,string moduleVersionId,CaptureProvenance provenance,int maximumBytes=MaximumExportBytes)
    {
        if (maximumBytes<1024 || maximumBytes>MaximumExportBytes) throw new ArgumentOutOfRangeException(nameof(maximumBytes));
        if (assemblySha256.Length!=64) throw new ArgumentException("invalid_fingerprint");
        foreach (char ch in assemblySha256) if (!(ch>='0'&&ch<='9') && !(ch>='a'&&ch<='f')) throw new ArgumentException("invalid_fingerprint");
        Guid mvid;if (!Guid.TryParse(moduleVersionId,out mvid)) throw new ArgumentException("invalid_module_id");
        if (!Enum.IsDefined(typeof(CaptureProvenance),provenance)) throw new ArgumentException("invalid_provenance");
        this.maximumBytes=maximumBytes;
        writer=new StreamWriter(stream,new UTF8Encoding(false),4096,true) {NewLine="\n"};
        Line("{\"observer_format\":1,\"read_only\":true,\"source_kind\":\""+(provenance==CaptureProvenance.Native ? "native" : "authored_fixture")+
            "\",\"plugin_version\":\""+PluginVersion+"\",\"game_assembly_sha256\":\""+
            assemblySha256+"\",\"game_module_version_id\":\""+mvid.ToString("D")+"\"}");writer.Flush();
    }
    private void Line(string line)
    {
        long length=Encoding.UTF8.GetByteCount(line)+1;
        if (bytes+length>maximumBytes) throw new InvalidDataException("export_byte_limit");
        writer.WriteLine(line);bytes+=length;
    }
    public bool Write(PlayerCapture capture)
    {
        if (completed) return false;
        if (capture.State==CaptureState.Snapshot)
        {
            var observation=capture.Observation;var profile=capture.Profile;
            if (ContractValidation.Observation(observation,true)!=null || ContractValidation.Profile(profile)!=null ||
                observation!.ExecutionProfileId!=profile!.ProfileId || observation.SceneGeneration!=capture.SceneGeneration)
                throw new InvalidDataException("invalid_observation");
            // Encode/validate the entire bounded batch before writing any of it.
            string data=Encoding.UTF8.GetString(ContractJson.Encode(observation));
            string? declaration=previousProfile==profile.ProfileId ? null : Encoding.UTF8.GetString(ContractJson.Encode(profile));
            string diagnostics=Diagnostics(capture);
            long length=Encoding.UTF8.GetByteCount(data)+1+Encoding.UTF8.GetByteCount(diagnostics)+1+(declaration==null ? 0 : Encoding.UTF8.GetByteCount(declaration)+1);
            if (bytes+length>maximumBytes-FooterReserve) {Complete(ObserverStopReason.OutputLimit);return false;}
            if (declaration!=null) {Line(declaration);previousProfile=profile.ProfileId;}
            Line(data);Line(diagnostics);previousMarker=null;
        }
        else
        {
            // All reasons originate as fixed adapter codes, never native exception messages.
            if (capture.ReasonCode!="mission_unavailable" && capture.ReasonCode!="scene_invalidated" && capture.ReasonCode!="native_capture_failed")
                throw new InvalidDataException("invalid_capture_marker");
            string marker=capture.State.ToString().ToLowerInvariant()+":"+capture.SceneGeneration.ToString(CultureInfo.InvariantCulture)+":"+capture.ReasonCode;
            if (marker==previousMarker) return true;
            string line="{\"capture_state\":\""+capture.State.ToString().ToLowerInvariant()+"\",\"scene_generation\":"+
                capture.SceneGeneration.ToString(CultureInfo.InvariantCulture)+",\"reason_code\":\""+capture.ReasonCode+"\"}";
            if (bytes+Encoding.UTF8.GetByteCount(line)+1>maximumBytes-FooterReserve) {Complete(ObserverStopReason.OutputLimit);return false;}
            Line(line);previousMarker=marker;sawFault|=capture.State==CaptureState.Fault;
        }
        writer.Flush();return true;
    }
    private static string Diagnostics(PlayerCapture capture)
    {
        var value=new StringBuilder("{\"classification_diagnostics\":{\"snapshot_sequence\":");
        value.Append(capture.Observation!.SnapshotSequence.ToString(CultureInfo.InvariantCulture));
        value.Append(",\"scene_generation\":").Append(capture.SceneGeneration.ToString(CultureInfo.InvariantCulture)).Append(",\"states\":[");
        for (int i=0;i<capture.ClassificationDiagnostics.Length;i++)
        {
            var item=capture.ClassificationDiagnostics[i];
            if (!Enum.IsDefined(typeof(ClassificationAvailability),item.Availability) || i>=capture.Observation.Contacts.Length ||
                item.TrackId!=capture.Observation.Contacts[i].TrackId) throw new InvalidDataException("invalid_diagnostic");
            if (i!=0) value.Append(',');
            value.Append("{\"track_id\":\"").Append(item.TrackId).Append("\",\"state\":\"").Append(item.Availability.ToString().ToLowerInvariant()).Append("\"}");
        }
        return value.Append("]}}").ToString();
    }
    public void Complete(ObserverStopReason reason=ObserverStopReason.Stopped)
    {
        if (completed) return;
        if (!Enum.IsDefined(typeof(ObserverStopReason),reason)) throw new ArgumentException("invalid_stop_reason");
        if (sawFault && reason==ObserverStopReason.Stopped) reason=ObserverStopReason.SourceFault;
        Line("{\"capture_state\":\"stopped\",\"reason_code\":\""+reason.ToString().ToLowerInvariant()+"\"}");
        writer.Flush();completed=true;
    }
    // An exception/abrupt shutdown must NOT synthesize a successful completion footer.
    public void Dispose() {writer.Dispose();}
}
