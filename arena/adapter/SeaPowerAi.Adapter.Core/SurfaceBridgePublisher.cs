using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Runtime.Serialization;
using SeaPowerAi.Contracts;
using SeaPowerAi.Transport;

namespace SeaPowerAi.Adapter.Core;

public sealed class ObservationEncodingException : Exception
{
    internal ObservationEncodingException(SerializationException error):base("observation_encoding_failed",error) { }
}

/// <summary>Local invariant code only; never includes data from the rejected frame.</summary>
public sealed class SurfaceBridgeContractException : Exception
{
    public string Code {get;}
    internal SurfaceBridgeContractException(string code):base(code) {Code=code;}
}

/// <summary>Dedicated worker-only surface-command transport. Never used by the read-only publisher.</summary>
public sealed class SurfaceBridgePublisher : IDisposable
{
    private readonly LoopbackClient client;
    private readonly SurfaceCommandBroker broker;
    private readonly Func<long> milliseconds;
    private readonly Action<ReferenceRequest>? onReference;
    private readonly Action<bool,bool,bool>? onPlayerMode;
    private readonly Action<HashSet<string>>? onCoastalShips;
    private readonly Action<CommanderReport>? onCommanderReport;
    private readonly Action<CommanderPromptStatus>? onCommanderPromptStatus;
    private readonly bool hasTerrainMap,hasEngagementRange,compressObservations;
    private WireMessage? blocked;
    private ObservationEnvelope? last,pendingWireRow;
    private string? profile;
    private string? wireSession;
    private long wireScene,lastSentEventSequence,nextObservationTag,pendingWireTag;
    private readonly Dictionary<string,AircraftInventory[]> lastSentAircraft=new(StringComparer.Ordinal);
    private readonly Dictionary<string,VerticalPreset[]> lastSentVerticalPresets=new(StringComparer.Ordinal);
    private MapAnnotations? lastSentMapAnnotations;
    private readonly HashSet<string> liveWireActors=new(StringComparer.Ordinal);
    private readonly List<string> staleWireActors=new();
    private bool completed,disposed;
    public bool LinkFailed=>client.FailureReason!=null;
    public bool TransportStopped=>disposed;
    // Blocking host/probe worker wait only; never call from Unity callbacks.
    public bool WaitForCommand(int milliseconds)=>client.WaitForCommand(milliseconds);
    public SurfaceBridgePublisher(int port,byte[] key,SurfaceCommandBroker broker,Func<long> monotonicMilliseconds,Action<ReferenceRequest>? onReference=null,bool hasTerrainMap=false,bool hasEngagementRange=false,Action<bool,bool,bool>? onPlayerMode=null,Action<HashSet<string>>? onCoastalShips=null,bool compressObservations=false,Action<CommanderReport>? onCommanderReport=null,Action<CommanderPromptStatus>? onCommanderPromptStatus=null,Action? onIncoming=null)
    {
        this.broker=broker;milliseconds=monotonicMilliseconds;this.onReference=onReference;this.hasTerrainMap=hasTerrainMap;this.hasEngagementRange=hasEngagementRange;
        this.onPlayerMode=onPlayerMode;this.onCoastalShips=onCoastalShips;this.compressObservations=compressObservations;
        this.onCommanderReport=onCommanderReport;this.onCommanderPromptStatus=onCommanderPromptStatus;
        client=new LoopbackClient(port,key,onIncoming);client.Start();
    }
    private void Check()
    {
        if (completed || disposed || client.FailureReason!=null) throw new InvalidDataException("surface_bridge_closed_or_failed");
    }
    private bool Send(CommandFeedback feedback)
    {
        if (ContractValidation.Feedback(feedback) is string error) throw new SurfaceBridgeContractException(error);
        var message=WireMessage.FromWriter(WireKind.Feedback,stream=>ContractJson.Write(stream,feedback));
        if (client.TryPublish(message)) return true;
        blocked=message;return false;
    }
    public bool Pump(int maximumCommands=8)
    {
        Check();
        if (maximumCommands<0 || maximumCommands>64) throw new ArgumentOutOfRangeException(nameof(maximumCommands));
        if (blocked!=null) {if (!client.TryPublish(blocked)) return false;blocked=null;}
        // Reliable outcomes precede admission of more work. A dequeued frame remains in
        // this one bounded blocked slot if transport backpressures; it is never dropped.
        while (broker.TryTakeFeedback(out var feedback)) if (!Send(feedback!)) return false;
        for (int i=0;i<maximumCommands && client.TryTakeCommand(out var command);i++)
        {
            if (command!.Kind==WireKind.PlayerMode)
            {
                int flags=command.CopyPayload()[0]-'0';
                if(onPlayerMode==null || flags<0 || flags>7)throw new InvalidDataException("unexpected_player_mode");
                onPlayerMode((flags&1)!=0,(flags&2)!=0,(flags&4)!=0);
            }
            else if (command.Kind==WireKind.CoastalShips)
            {
                var watch=ContractJson.Decode<CoastalShipSelection>(command.CopyPayload());
                if(onCoastalShips==null || watch.ActorIds==null)
                    throw new InvalidDataException("unexpected_coastal_ship_selection");
                if(last!=null && watch.SessionId==last.SessionId && watch.SceneGeneration==last.SceneGeneration)
                {
                    var ids=new HashSet<string>(watch.ActorIds,StringComparer.Ordinal);
                    ids.IntersectWith(Array.ConvertAll(last.OwnUnits,u=>u.ActorId));
                    onCoastalShips(ids);
                }
            }
            else if (command.Kind==WireKind.ReferenceRequest)
            {
                if(onReference!=null)
                {
                    ReferenceRequest request;
                    try {request=ContractJson.Decode<ReferenceRequest>(command.CopyPayload());}
                    catch (System.Runtime.Serialization.SerializationException) {continue;}
                    onReference(request);
                }
            }
            else if(command.Kind==WireKind.CommanderReport)
            {
                if(onCommanderReport==null||last==null)continue;
                CommanderReport report;
                try{report=ContractJson.Decode<CommanderReport>(command.CopyPayload());}
                catch(Exception e) when(e is SerializationException or System.Xml.XmlException){continue;}
                if(report.SessionId==last.SessionId&&report.SceneGeneration==last.SceneGeneration&&
                    ContractValidation.DisplayText(report.Time)&&report.Time!.Length<=24&&
                    ContractValidation.DisplayText(report.Sender)&&report.Sender!.Length<=80&&report.SenderColor is >=0 and <=0xffffff&&
                    (report.Recipient==null?report.RecipientColor==null:ContractValidation.DisplayText(report.Recipient)&&report.Recipient.Length<=80&&report.RecipientColor is >=0 and <=0xffffff)&&
                    !string.IsNullOrWhiteSpace(report.Text))
                    onCommanderReport(report);
            }
            else if(command.Kind==WireKind.CommanderPromptStatus)
            {
                if(onCommanderPromptStatus==null||last==null)continue;
                CommanderPromptStatus status;
                try{status=ContractJson.Decode<CommanderPromptStatus>(command.CopyPayload());}
                catch(Exception e) when(e is SerializationException or System.Xml.XmlException){continue;}
                if(status.SessionId!=last.SessionId||status.SceneGeneration!=last.SceneGeneration||status.PlayEpoch<0)continue;
                bool valid=status.RequestId==null?status.Time==null&&status.Reason==null&&!status.NewRequest:
                    Guid.TryParseExact(status.RequestId,"D",out _)&&(status.Reason==null?
                        !status.NewRequest&&ContractValidation.DisplayText(status.Time)&&status.Time!.Length<=24:
                        status.Time==null&&ContractValidation.DisplayText(status.Reason));
                if(valid)onCommanderPromptStatus(status);
            }
            else if (!Send(broker.Submit(command.CopyPayload(),milliseconds()))) return false;
        }
        return true;
    }
    public void PublishReference(Action<Stream> write)
    {
        Check();
        // A dropped best-effort lookup times out at the host; it never blocks command feedback.
        client.TryPublish(WireMessage.FromWriter(WireKind.ReferenceResult,write));
    }
    public bool TryPublishReplayMetadata(Action<Stream> write)=>client.TryPublish(WireMessage.FromWriter(WireKind.ReplayMetadata,write));
    public bool TryPublishCommanderPrompt(CommanderPrompt prompt)=>onCommanderPromptStatus!=null&&
        last!=null&&last.SessionId==prompt.SessionId&&last.SceneGeneration==prompt.SceneGeneration&&
        client.TryPublish(WireMessage.FromWriter(WireKind.CommanderPrompt,stream=>ContractJson.Write(stream,prompt)));
    public void Publish(PlayerCapture capture)
    {
        Check();
        if (capture.State==CaptureState.Snapshot)
        {
            var row=capture.Observation!;var declaration=capture.Profile!;
            bool backend=false,actor=false,ownedPlatform=false;
            foreach (var setting in declaration.NativeSettings)
            {
                if (setting.Code=="command_backend" && setting.Known && (setting.Value==NativeSurfaceNavigation.BackendCode || setting.Value==NativeSurfaceNavigation.GroupBackendCode)) backend=true;
                if (setting.Code=="command_backend" && setting.Known && setting.Value==NativeSurfaceNavigation.OwnedPlatformBackendCode) ownedPlatform=true;
                if ((setting.Code=="command_actor_id" || setting.Code=="command_actor_ids") && setting.Known && setting.Value!=null) actor=true;
            }
            if (!(backend && actor || ownedPlatform) || capture.CapturedWallMilliseconds<0 || row.ExecutionProfileId!=declaration.ProfileId)
                throw new SurfaceBridgeContractException("invalid_surface_capture");
            if ((ContractValidation.Profile(declaration)??ContractValidation.Observation(row,true)) is string contractError)
                throw new SurfaceBridgeContractException(contractError);
            if (compressObservations && pendingWireRow!=null && client.DequeuedObservationTag>=pendingWireTag)
            {
                CommitCompressedWireState(pendingWireRow);
                pendingWireRow=null;pendingWireTag=0;
            }
            WireMessage observation;
            var wireRow=compressObservations ? PrepareCompressedWireRow(row) : row;
            try
            {
                observation=compressObservations
                    ? WireMessage.FromWriter(WireKind.CompressedObservation,stream=>{
                        using (var compressed=new GZipStream(stream,CompressionLevel.Fastest,true)) ContractJson.WriteValidated(compressed,wireRow);
                    },initialCapacity:32768)
                    : WireMessage.FromWriter(WireKind.Observation,stream=>ContractJson.WriteValidated(stream,row),initialCapacity:131072);
            }
            catch(SerializationException error) {throw new ObservationEncodingException(error);}
            broker.RetainValidated(row,capture.CapturedWallMilliseconds);
            if (profile!=declaration.ProfileId)
            {
                if(onReference!=null || onCoastalShips!=null || onCommanderReport!=null || onCommanderPromptStatus!=null)
                {
                    // Advertise only to peers of the companion publisher; legacy profiles stay unchanged.
                    var settings=new List<NativeSetting>(declaration.NativeSettings);
                    if(onReference!=null)
                    {
                        settings.Add(new NativeSetting{Code="reference_lookup",Known=true,Value="resolved-v1"});
                        if(hasTerrainMap)settings.Add(new NativeSetting{Code="terrain_map",Known=true,Value="sampled-v1"});
                        if(hasEngagementRange)settings.Add(new NativeSetting{Code="engagement_range",Known=true,Value="native-hover-v1"});
                    }
                    if(onCoastalShips!=null)settings.Add(new NativeSetting{Code="course_forecast",Known=true,Value="coastal-watch-v1"});
                    if(onCommanderReport!=null)settings.Add(new NativeSetting{Code="commander_reports",Known=true,Value="plain-text-v2"});
                    if(onCommanderPromptStatus!=null)settings.Add(new NativeSetting{Code="commander_prompt",Known=true,Value="theater-v1"});
                    settings.Add(new NativeSetting{Code="heading_frame",Known=true,Value="true-v1"});
                    declaration=new ExecutionProfileDeclaration {SchemaVersion=declaration.SchemaVersion,ProfileId=declaration.ProfileId,
                        ControlledSideId=declaration.ControlledSideId,GameAssemblySha256=declaration.GameAssemblySha256,Role=declaration.Role,Scope=declaration.Scope,
                        NativeSettings=settings.ToArray(),AutomaticBehaviors=declaration.AutomaticBehaviors};
                }
                if (!client.TryPublish(WireMessage.FromWriter(WireKind.Profile,stream=>ContractJson.Write(stream,declaration)))) throw new InvalidDataException("surface_profile_backpressure");
                profile=declaration.ProfileId;
            }
            long observationTag=compressObservations ? ++nextObservationTag : 0;
            if (!client.TryPublish(observation,observationTag)) throw new InvalidDataException("surface_snapshot_closed");
            if (compressObservations) {pendingWireRow=row;pendingWireTag=observationTag;}
            last=row;
        }
        else if (last!=null)
        {
            var barrier=new ObservationInvalidation {SchemaVersion=last.SchemaVersion,SessionId=last.SessionId,SceneGeneration=Math.Max(capture.SceneGeneration,last.SceneGeneration+1),
                ObjectiveGeneration=last.ObjectiveGeneration,ExecutionProfileId=last.ExecutionProfileId,LastSnapshotSequence=last.SnapshotSequence,ReasonCode=capture.ReasonCode};
            if (ContractValidation.Invalidation(barrier) is string error) throw new SurfaceBridgeContractException(error);
            if (!client.TryPublish(WireMessage.FromWriter(WireKind.Invalidate,stream=>ContractJson.Write(stream,barrier))))
                throw new InvalidDataException("surface_invalidation_backpressure");
            ResetCompressedWireState();
            last=null;
        }
        Pump();
    }
    private void ResetCompressedWireState()
    {
        wireSession=null;wireScene=0;lastSentEventSequence=0;
        pendingWireRow=null;pendingWireTag=0;
        lastSentAircraft.Clear();lastSentVerticalPresets.Clear();
        lastSentMapAnnotations=null;
    }
    private ObservationEnvelope PrepareCompressedWireRow(ObservationEnvelope row)
    {
        if (wireSession==null || row.SimulationSeconds<=0 ||
            wireSession!=row.SessionId || wireScene!=row.SceneGeneration)
            return row;
        BattlefieldEvent[]? trimmedEvents=row.BattlefieldEvents;
        bool eventsTrimmed=false;
        if (trimmedEvents is {Length:>0})
        {
            int count=0;
            for (int i=0;i<trimmedEvents.Length;i++) if (trimmedEvents[i].Sequence>lastSentEventSequence) count++;
            if (count<trimmedEvents.Length)
            {
                eventsTrimmed=true;
                if (count==0) trimmedEvents=Array.Empty<BattlefieldEvent>();
                else
                {
                    var next=new BattlefieldEvent[count];int p=0;
                    for (int i=0;i<trimmedEvents.Length;i++) if (trimmedEvents[i].Sequence>lastSentEventSequence) next[p++]=trimmedEvents[i];
                    trimmedEvents=next;
                }
            }
        }
        OwnUnitObservation[]? trimmedUnits=null;
        for (int i=0;i<row.OwnUnits.Length;i++)
        {
            var unit=row.OwnUnits[i];
            var ts=unit.TacticalState;
            if (ts==null) continue;
            bool sameAir=ts.Aircraft!=null && lastSentAircraft.TryGetValue(unit.ActorId,out var prevAir) && SameAircraft(prevAir,ts.Aircraft);
            bool sameVert=ts.VerticalPresets!=null && lastSentVerticalPresets.TryGetValue(unit.ActorId,out var prevVert) && SameVerticalPresets(prevVert,ts.VerticalPresets);
            if (!sameAir && !sameVert) continue;
            if (trimmedUnits==null) {trimmedUnits=new OwnUnitObservation[row.OwnUnits.Length];Array.Copy(row.OwnUnits,trimmedUnits,row.OwnUnits.Length);}
            var copyUnit=unit.ShallowCopy();
            var copyState=ts.ShallowCopy();
            if (sameAir) {copyState.Aircraft=null;copyState.AircraftUnchanged=true;}
            if (sameVert) {copyState.VerticalPresets=null;copyState.VerticalPresetsUnchanged=true;}
            copyUnit.TacticalState=copyState;
            trimmedUnits[i]=copyUnit;
        }
        bool sameAnnotations=row.MapAnnotations!=null && lastSentMapAnnotations!=null && SameMapAnnotations(lastSentMapAnnotations,row.MapAnnotations);
        if (!eventsTrimmed && trimmedUnits==null && !sameAnnotations) return row;
        var copy=row.ShallowCopy();
        if (eventsTrimmed) copy.BattlefieldEvents=trimmedEvents;
        if (trimmedUnits!=null) copy.OwnUnits=trimmedUnits;
        if (sameAnnotations) {copy.MapAnnotations=null;copy.MapAnnotationsUnchanged=true;}
        return copy;
    }
    private void CommitCompressedWireState(ObservationEnvelope row)
    {
        if (row.SimulationSeconds<=0) return;
        if (wireSession!=row.SessionId || wireScene!=row.SceneGeneration)
        {
            ResetCompressedWireState();
            wireSession=row.SessionId;wireScene=row.SceneGeneration;
        }
        lastSentMapAnnotations=row.MapAnnotations;
        if (row.BattlefieldEvents is {Length:>0} evs)
            for (int i=0;i<evs.Length;i++) if (evs[i].Sequence>lastSentEventSequence) lastSentEventSequence=evs[i].Sequence;
        liveWireActors.Clear();
        int seenAircraft=0,seenVertical=0;
        for (int i=0;i<row.OwnUnits.Length;i++)
        {
            var unit=row.OwnUnits[i];
            liveWireActors.Add(unit.ActorId);
            if (unit.TacticalState?.Aircraft is { } air) {lastSentAircraft[unit.ActorId]=air;seenAircraft++;}
            else lastSentAircraft.Remove(unit.ActorId);
            if (unit.TacticalState?.VerticalPresets is { } vert) {lastSentVerticalPresets[unit.ActorId]=vert;seenVertical++;}
            else lastSentVerticalPresets.Remove(unit.ActorId);
        }
        if (lastSentAircraft.Count>seenAircraft)
        {
            staleWireActors.Clear();
            foreach (string id in lastSentAircraft.Keys) if (!liveWireActors.Contains(id)) staleWireActors.Add(id);
            for (int i=0;i<staleWireActors.Count;i++) lastSentAircraft.Remove(staleWireActors[i]);
        }
        if (lastSentVerticalPresets.Count>seenVertical)
        {
            staleWireActors.Clear();
            foreach (string id in lastSentVerticalPresets.Keys) if (!liveWireActors.Contains(id)) staleWireActors.Add(id);
            for (int i=0;i<staleWireActors.Count;i++) lastSentVerticalPresets.Remove(staleWireActors[i]);
        }
    }
    private static bool SameAircraft(AircraftInventory[] a,AircraftInventory[] b)
    {
        if (ReferenceEquals(a,b)) return true;
        if (a.Length!=b.Length) return false;
        for (int i=0;i<a.Length;i++)
        {
            var x=a[i];var y=b[i];
            if (x.AircraftId!=y.AircraftId || x.Name!=y.Name || x.Count!=y.Count || x.MaxLaunchCount!=y.MaxLaunchCount || x.Loadouts.Length!=y.Loadouts.Length) return false;
            for (int j=0;j<x.Loadouts.Length;j++)
            {
                var lx=x.Loadouts[j];var ly=y.Loadouts[j];
                if (lx.LoadoutId!=ly.LoadoutId || lx.Name!=ly.Name || lx.Available!=ly.Available || lx.MaxLaunchCount!=ly.MaxLaunchCount) return false;
                if (!ReferenceEquals(lx.Stores,ly.Stores))
                {
                    if (lx.Stores==null || ly.Stores==null || lx.Stores.Length!=ly.Stores.Length) return false;
                    for (int k=0;k<lx.Stores.Length;k++)
                        if (lx.Stores[k].ReferenceId!=ly.Stores[k].ReferenceId || lx.Stores[k].RoundsPerAircraft!=ly.Stores[k].RoundsPerAircraft) return false;
                }
            }
        }
        return true;
    }
    private static bool SameVerticalPresets(VerticalPreset[] a,VerticalPreset[] b)
    {
        if (ReferenceEquals(a,b)) return true;
        if (a.Length!=b.Length) return false;
        for (int i=0;i<a.Length;i++)
            if (a[i].PresetId!=b[i].PresetId || a[i].Feet!=b[i].Feet) return false;
        return true;
    }
    private static bool SameGeoPoint(GeoPoint? a,GeoPoint? b)
        => ReferenceEquals(a,b) || (a!=null && b!=null && a.LatitudeDegrees==b.LatitudeDegrees && a.LongitudeDegrees==b.LongitudeDegrees);
    private static bool SameMapAnnotations(MapAnnotations a,MapAnnotations b)
    {
        if (ReferenceEquals(a,b)) return true;
        if (a.Known!=b.Known || a.ReasonCode!=b.ReasonCode || a.Entries.Length!=b.Entries.Length) return false;
        for (int i=0;i<a.Entries.Length;i++)
        {
            var x=a.Entries[i];var y=b.Entries[i];
            if (ReferenceEquals(x,y)) continue;
            if (x.AnnotationId!=y.AnnotationId || x.Kind!=y.Kind || x.Source!=y.Source || x.Label!=y.Label ||
                x.Color!=y.Color || x.ZoneType!=y.ZoneType || !SameGeoPoint(x.Center,y.Center) ||
                x.RadiusNauticalMiles!=y.RadiusNauticalMiles || x.RadiusXNauticalMiles!=y.RadiusXNauticalMiles ||
                x.RadiusZNauticalMiles!=y.RadiusZNauticalMiles || x.WidthNauticalMiles!=y.WidthNauticalMiles ||
                x.HeightNauticalMiles!=y.HeightNauticalMiles || x.BearingDegrees!=y.BearingDegrees ||
                x.AltitudeFeet!=y.AltitudeFeet || x.Moving!=y.Moving) return false;
            if (!ReferenceEquals(x.Points,y.Points))
            {
                if (x.Points==null || y.Points==null || x.Points.Length!=y.Points.Length) return false;
                for (int j=0;j<x.Points.Length;j++)
                    if (!SameGeoPoint(x.Points[j],y.Points[j])) return false;
            }
        }
        return true;
    }
    public void Complete()
    {
        if (completed) return;
        var deadline=Stopwatch.StartNew();
        while (!Pump(64))
        {
            if (deadline.ElapsedMilliseconds>=15000 || !client.WaitForDrain(5000)) throw new InvalidDataException("surface_terminal_backpressure");
        }
        if (!client.WaitForDrain(5000)) throw new InvalidDataException("surface_terminal_not_drained");
        client.RequestStop();if (!client.WaitForStop(7000) || client.FailureReason!=null) throw new InvalidDataException("surface_shutdown_unconfirmed");
        completed=true;
    }
    public void Dispose()
    {
        if (disposed) return;client.RequestStop();
        if (client.WaitForStop(7000)) {client.Dispose();disposed=true;}
    }
}
