using System;
using System.IO;
using SeaPowerAi.Contracts;
using SeaPowerAi.Transport;

namespace SeaPowerAi.Adapter.Core;

/// <summary>Worker-only DTO boundary. No diagnostics/raw traces/credentials become model observations; no commands execute.</summary>
public sealed class ReadOnlyBridgePublisher : IDisposable
{
    private readonly LoopbackClient client;
    private string? profileId;
    private ObservationEnvelope? last;
    private bool completed,disposed;
    public ReadOnlyBridgePublisher(int port,byte[] runKey) {client=new LoopbackClient(port,runKey);client.Start();}
    public void Publish(PlayerCapture capture)
    {
        if (completed || disposed) throw new InvalidOperationException("readonly_publisher_closed");
        if (client.FailureReason!=null || client.TryTakeCommand(out _)) throw new InvalidDataException("readonly_bridge_failed_or_command_forbidden");
        if (capture.State==CaptureState.Snapshot)
        {
            var observation=capture.Observation!;var profile=capture.Profile!;
            if (ContractValidation.Observation(observation,true)!=null || ContractValidation.Profile(profile)!=null || observation.ExecutionProfileId!=profile.ProfileId)
                throw new InvalidDataException("invalid_bridge_observation");
            if (profileId!=profile.ProfileId)
            {
                if (!client.TryPublish(new WireMessage(WireKind.Profile,ContractJson.Encode(profile)))) throw new InvalidDataException("profile_backpressure");
                profileId=profile.ProfileId;
            }
            if (!client.TryPublish(new WireMessage(WireKind.Observation,ContractJson.Encode(observation)))) throw new InvalidDataException("observation_bridge_closed");
            last=observation;
        }
        else if (last!=null)
        {
            var invalidation=new ObservationInvalidation {SchemaVersion=last.SchemaVersion,SessionId=last.SessionId,
                SceneGeneration=Math.Max(capture.SceneGeneration,last.SceneGeneration+1),ObjectiveGeneration=last.ObjectiveGeneration,
                ExecutionProfileId=last.ExecutionProfileId,LastSnapshotSequence=last.SnapshotSequence,ReasonCode=capture.ReasonCode};
            if (ContractValidation.Invalidation(invalidation)!=null || !client.TryPublish(new WireMessage(WireKind.Invalidate,ContractJson.Encode(invalidation))))
                throw new InvalidDataException("invalidation_bridge_failed");
            last=null;
        }
    }
    public void Complete()
    {
        if (disposed) throw new InvalidOperationException("readonly_publisher_closed");
        if (completed) return;
        if (client.TryTakeCommand(out _) || client.FailureReason!=null || !client.WaitForDrain(5000)) throw new InvalidDataException("readonly_bridge_not_drained");
        if (client.TryTakeCommand(out _) || client.FailureReason!=null) throw new InvalidDataException("readonly_bridge_failed_or_command_forbidden");
        client.RequestStop();if (!client.WaitForStop(7000)) throw new InvalidDataException("bridge_shutdown_timeout");
        if (client.FailureReason!=null) throw new InvalidDataException("readonly_bridge_shutdown_failed");
        completed=true;
    }
    public void Dispose() {if (disposed) return;client.RequestStop();if (client.WaitForStop(7000)) {client.Dispose();disposed=true;}}
}
