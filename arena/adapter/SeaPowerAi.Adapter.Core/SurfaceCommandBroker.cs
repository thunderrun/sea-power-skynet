using System;
using System.Collections.Generic;
using System.IO;
using System.Security.Cryptography;
using System.Threading;
using SeaPowerAi.Contracts;

namespace SeaPowerAi.Adapter.Core;

/// <summary>
/// Bounded worker admission -> main-thread surface task application. Not installed/armed by the
/// observer. Only trusted adapter snapshots may enter Retain; transport command JSON enters Submit.
/// All decoding/hashing/copies stay on the worker. Native application rechecks the live registry.
/// One owner calls Retain/Submit/TakeFeedback; one main-thread owner calls ApplyNext.
/// </summary>
public sealed class SurfaceCommandBroker
{
    public const int MaximumRetainedSnapshots=16;
    public const long MinimumIdempotencyRetentionMs=15000;
    public const int MaximumCompanionSimulationRate=5000; // Highest step in this game's GameTime selector.

    public static bool AllowsCompanionCommandRate(double rate)=>rate>=0 && rate<=MaximumCompanionSimulationRate;

    public static bool AllowsCommandRate(double rate,int maximumRate)=>rate switch
    {
        0 or 1=>true,
        2=>maximumRate>=2,
        3 or 5=>maximumRate>=5, // The stock selector steps through 3x between 2x and 5x.
        10=>maximumRate>=10,
        _=>false
    };
    private readonly object gate=new object();
    private readonly NativeSurfaceNavigation native;
    private readonly NativeSurfaceEngagement? engagement;
    private readonly NativeRadioIdentification? radio;
    private readonly NativePlatformControls? controls;
    private readonly PlayerUnitControl? playerControl;
    private readonly Dictionary<string,Entry> activeEngagements=new Dictionary<string,Entry>(StringComparer.Ordinal);
    private readonly Dictionary<string,List<SurfaceEngagementStatus>> ownedEngagements=new Dictionary<string,List<SurfaceEngagementStatus>>(StringComparer.Ordinal);
    private sealed class PendingRadio
    {
        public Entry Entry=null!;
        public CommandFeedback Result=null!;
        public long DeadlineMs;
    }
    private readonly List<PendingRadio> pendingRadio=new List<PendingRadio>();
    private volatile bool hasPendingRadio;
    public int DeferRadioPlotMs {get;set;}
    public bool HasPendingRadio => hasPendingRadio;
    private readonly Queue<Entry> pending=new Queue<Entry>();
    private readonly Queue<CommandFeedback> feedback=new Queue<CommandFeedback>();
    private readonly Dictionary<long,long> captureTimes=new Dictionary<long,long>();
    private readonly Queue<long> snapshotOrder=new Queue<long>();
    private Dictionary<string,Entry> history=new Dictionary<string,Entry>(StringComparer.Ordinal);
    private readonly Dictionary<string,int> perActorHistory=new Dictionary<string,int>(StringComparer.Ordinal);
    private Retained? latest;
    private readonly Dictionary<string,Entry> activeNavigations=new Dictionary<string,Entry>(StringComparer.Ordinal);
    private readonly Dictionary<string,CommandFeedback> stopOutcomes=new Dictionary<string,CommandFeedback>(StringComparer.Ordinal);
    private readonly Dictionary<string,SurfaceNavigationStatus> owned=new Dictionary<string,SurfaceNavigationStatus>(StringComparer.Ordinal);
    private bool applying,stopping;
    private int workerThread,mainThread;

    private sealed class Retained
    {
        public string Session="",Profile="";
        public long Scene,Objective,Sequence,Wall;
        public double Simulation;
        public Dictionary<string,OwnUnitObservation> Actors=new Dictionary<string,OwnUnitObservation>(StringComparer.Ordinal);
        public HashSet<string> EngagementTracks=new HashSet<string>(StringComparer.Ordinal);
        public HashSet<string> CurrentPlotTracks=new HashSet<string>(StringComparer.Ordinal);
    }
    private sealed class Entry
    {
        public CommandEnvelope Command=null!;
        public string Fingerprint="";
        public long CapturedWall,RetainUntilWall;
        public CommandFeedback Latest=null!;
    }
    public SurfaceCommandBroker(NativeSurfaceNavigation native,NativeSurfaceEngagement? engagement=null,NativeRadioIdentification? radio=null,NativePlatformControls? controls=null,PlayerUnitControl? playerControl=null) {this.native=native;this.engagement=engagement;this.radio=radio;this.controls=controls;this.playerControl=playerControl;}
    public bool HasPendingApplications {get {lock (gate) return pending.Count!=0 || applying;}}
    public int DiscardUnappliedAfterTransportFailure()
    {
        Thread(ref mainThread);lock (gate)
        {
            if (!stopping || applying) throw new InvalidOperationException("command_broker_not_stopped");
            int count=pending.Count;pending.Clear();return count;
        }
    }
    private static void Thread(ref int owner)
    {
        int current=System.Threading.Thread.CurrentThread.ManagedThreadId;Interlocked.CompareExchange(ref owner,current,0);
        if (owner!=current) throw new InvalidOperationException("command_broker_owner_thread_changed");
    }
    private static bool Same(StampedMessage row,Retained value)=>row.SessionId==value.Session && row.SceneGeneration==value.Scene &&
        row.ObjectiveGeneration==value.Objective && row.ExecutionProfileId==value.Profile;
    private static ActionCapability Copy(ActionCapability value)=>new ActionCapability {Availability=value.Availability,Reason=value.Reason};
    private static UnitTacticalState? CopyAdmissionState(UnitTacticalState? state)
    {
        var actions=state?.NativeActions;
        var recoverable=state?.FlightDeck?.ForceRecoverableAircraft;
        if (actions==null && recoverable is not {Length:>0}) return null;
        return new UnitTacticalState {
            NativeActions=(string[]?)actions?.Clone(),
            FlightDeck=recoverable is {Length:>0} ? new FlightDeckStatus {ForceRecoverableAircraft=(string[])recoverable.Clone()} : null};
    }
    private static SurfaceWeapons? Copy(SurfaceWeapons? value)
    {
        if (value==null) return null;
        var result=new SurfaceWeapons {Known=value.Known,ReasonCode=value.ReasonCode,RemainingRequestBudget=value.RemainingRequestBudget,Entries=new SurfaceWeapon[value.Entries.Length]};
        for (int i=0;i<value.Entries.Length;i++) result.Entries[i]=new SurfaceWeapon {WeaponId=value.Entries[i].WeaponId,AvailableRounds=value.Entries[i].AvailableRounds,
             AlsoAirDefense=value.Entries[i].AlsoAirDefense,GunWindowSeconds=value.Entries[i].GunWindowSeconds,WeaponType=value.Entries[i].WeaponType,ReadyToLaunch=value.Entries[i].ReadyToLaunch};
        return result;
    }
    private static RadioIdentificationResult Copy(RadioIdentificationResult value)=>new RadioIdentificationResult {TrackId=value.TrackId,Outcome=value.Outcome,
        Affiliation=value.Affiliation,Identification=value.Identification,
        Classification=value.Classification==null ? null : new ContactClassification {Label=value.Classification.Label,Basis=value.Classification.Basis,DetailLabel=value.Classification.DetailLabel}};
    private static CommandFeedback Copy(CommandFeedback value)=>new CommandFeedback {SchemaVersion=value.SchemaVersion,SessionId=value.SessionId,
        SceneGeneration=value.SceneGeneration,ObjectiveGeneration=value.ObjectiveGeneration,ExecutionProfileId=value.ExecutionProfileId,
        CommandId=value.CommandId,ActorId=value.ActorId,TaskId=value.TaskId,Stage=value.Stage,ReasonCode=value.ReasonCode,
        CommandOnlyCompletion=value.CommandOnlyCompletion,
        RadioIdentification=value.RadioIdentification==null ? null : Copy(value.RadioIdentification),
         RadioIdentifications=value.RadioIdentifications==null ? null : Array.ConvertAll(value.RadioIdentifications,Copy),
          WaypointQueue=value.WaypointQueue==null?null:Array.ConvertAll(value.WaypointQueue,w=>new QueuedWaypoint {LegId=w.LegId,Kind=w.Kind,Source=w.Source,Started=w.Started,
              Point=w.Point==null?null:new GeoPoint{LatitudeDegrees=w.Point.LatitudeDegrees,LongitudeDegrees=w.Point.LongitudeDegrees},
              Speed=w.Speed,Vertical=w.Vertical,AltitudeFeet=w.AltitudeFeet,DepthFeet=w.DepthFeet,Emcon=w.Emcon,
              AirRadar=w.AirRadar,SurfaceRadar=w.SurfaceRadar,ActiveSonar=w.ActiveSonar,TowedSonar=w.TowedSonar,
              Posture=w.Posture,Finish=w.Finish,AttackWeapon=w.AttackWeapon,AttackRounds=w.AttackRounds}),
          FormationRouteEffects=value.FormationRouteEffects==null?null:Array.ConvertAll(value.FormationRouteEffects,e=>new FormationRouteEffect {
              ActorId=e.ActorId,RemovedWaypoints=e.RemovedWaypoints,DisplacedRouteId=e.DisplacedRouteId}),
        RouteLandIntersection=value.RouteLandIntersection is RouteLandIntersection land ? new RouteLandIntersection {LegNumber=land.LegNumber,
            Point=new GeoPoint {LatitudeDegrees=land.Point.LatitudeDegrees,LongitudeDegrees=land.Point.LongitudeDegrees}} : null,
        RouteAdmissionFailure=value.RouteAdmissionFailure is RouteAdmissionFailure admission ? new RouteAdmissionFailure {LegNumber=admission.LegNumber,Detail=admission.Detail} : null,
         SimulationSeconds=value.SimulationSeconds,MovementOwner=value.MovementOwner,InterruptionCheck=value.InterruptionCheck};

    public void Retain(ObservationEnvelope observation,long capturedWallMs)
    {
        if (ContractValidation.Observation(observation,true)!=null) throw new ArgumentException("invalid_trusted_command_snapshot");
        RetainValidated(observation,capturedWallMs);
    }

    internal void RetainValidated(ObservationEnvelope observation,long capturedWallMs)
    {
        Thread(ref workerThread);
        if (capturedWallMs<0) throw new ArgumentException("invalid_trusted_command_snapshot");
        var retained=new Retained {Session=observation.SessionId,Profile=observation.ExecutionProfileId,Scene=observation.SceneGeneration,
            Objective=observation.ObjectiveGeneration,Sequence=observation.SnapshotSequence,Simulation=observation.SimulationSeconds,Wall=capturedWallMs};
        // Keep only detached bounded admission state/eligible track IDs, never native objects or DTO aliases.
        foreach (var actor in observation.OwnUnits)
            retained.Actors.Add(actor.ActorId,new OwnUnitObservation {ActorId=actor.ActorId,Kind=actor.Kind,MovementOwner=actor.MovementOwner,
                FormationControl=actor.FormationControl,Navigation=Copy(actor.Navigation),MaximumWaypoints=actor.MaximumWaypoints,
                Speed=Copy(actor.Speed),MaximumSpeedKnots=actor.MaximumSpeedKnots,ExclusiveNavigationHandoff=Copy(actor.ExclusiveNavigationHandoff),CancelOwnTask=Copy(actor.CancelOwnTask),
                EngageEstimate=actor.EngageEstimate==null ? null : Copy(actor.EngageEstimate),EngageContact=actor.EngageContact==null ? null : Copy(actor.EngageContact),RadioIdentify=actor.RadioIdentify==null ? null : Copy(actor.RadioIdentify),SurfaceWeapons=Copy(actor.SurfaceWeapons),
                TacticalState=CopyAdmissionState(actor.TacticalState)});
        if (radio!=null || controls!=null) foreach (var contact in observation.Contacts) retained.CurrentPlotTracks.Add(contact.TrackId);
        if (engagement!=null || controls!=null)
            foreach (var contact in observation.Contacts)
                if (contact.LocationKind==ContactLocationKind.PositionEstimate && contact.PositionEstimate!=null &&
                    (engagement==null || engagement.PlatformCommand || contact.Affiliation==ContactAffiliation.Hostile || (engagement.AllowsUnidentified && contact.Affiliation==ContactAffiliation.Unknown))) retained.EngagementTracks.Add(contact.TrackId);
        lock (gate)
        {
            if (latest!=null && observation.SessionId==latest.Session && (observation.SnapshotSequence<=latest.Sequence || observation.SceneGeneration<latest.Scene ||
                (observation.SceneGeneration==latest.Scene && observation.SimulationSeconds<latest.Simulation) || capturedWallMs<latest.Wall))
                throw new InvalidOperationException("nonmonotonic_trusted_snapshot");
            if (latest==null || !Same(observation,latest))
            {
                captureTimes.Clear();snapshotOrder.Clear();
                // Intent/profile revisions invalidate citations, not idempotency history or
                // already accepted native work. A caller cannot reuse an old ID in a new
                // objective revision to turn a duplicate into another native insertion.
                if (latest==null || observation.SessionId!=latest.Session || observation.SceneGeneration!=latest.Scene)
                {history=new Dictionary<string,Entry>(StringComparer.Ordinal);perActorHistory.Clear();}
            }
            // Only the latest picture authorizes an action. Older citations need their
            // capture time, not another copy of every actor and track.
            captureTimes.Add(retained.Sequence,capturedWallMs);snapshotOrder.Enqueue(retained.Sequence);latest=retained;
            if (snapshotOrder.Count>MaximumRetainedSnapshots) captureTimes.Remove(snapshotOrder.Dequeue());
        }
    }

    private AdmissionContext Context(CommandEnvelope command,Retained current,long captured,long now)
    {
        var context=new AdmissionContext {SessionId=current.Session,SceneGeneration=current.Scene,ObjectiveGeneration=current.Objective,
            ExecutionProfileId=current.Profile,ActorId=command.ActorId,SourceSnapshotSequence=command.SourceSnapshotSequence,
            SourceSnapshotKnown=captured>=0 && now>=captured,SourceSnapshotWallAgeMs=now>=captured && captured>=0 ? now-captured : long.MaxValue,
             CurrentSimulationSeconds=current.Simulation,ControlledActorIds=current.Actors.Keys,CurrentPlotTrackIds=current.CurrentPlotTracks};
        if (controls!=null && command.Kind==CommandKind.SetPlatformSetting && command.SettingId=="mark-contact") context.PlatformCommand=true;
        if (controls?.Companion!=null && command.Kind==CommandKind.SetPlatformSetting && NativeCompanionOrders.Handles(command.SettingId) &&
            current.Actors.TryGetValue(command.ActorId,out var candidate) && candidate.TacticalState?.NativeActions!=null) context.PlatformCommand=true;
        if (current.Actors.TryGetValue(command.ActorId,out var actor) && (actor.Kind==UnitKind.Surface ||
            ((engagement?.PlatformCommand==true || radio?.BatchMode==true) && actor.Kind!=UnitKind.Unknown)))
        {
            bool air=actor.Kind is UnitKind.Aircraft or UnitKind.Helicopter;
            context.Navigation=actor.Navigation;context.MaximumWaypoints=Math.Min(1,actor.MaximumWaypoints);context.Speed=actor.Speed;
            context.ActorMaximumSpeedKnots=actor.MaximumSpeedKnots;context.CancelOwnTask=actor.CancelOwnTask;
            context.PlatformCommand=controls!=null || (air && command.Kind==CommandKind.EngageContact);
            context.AircraftEngagement=air;
            context.ExclusiveNavigationHandoff=actor.ExclusiveNavigationHandoff;context.MovementOwner=actor.MovementOwner;context.FormationControl=actor.FormationControl;
            if (radio!=null && actor.RadioIdentify!=null) {context.RadioIdentify=actor.RadioIdentify;context.BatchRadio=radio.BatchMode;}
            if (owned.TryGetValue(command.ActorId,out var task) && task.SceneGeneration==command.SceneGeneration)
            {
                if (task.CanCancelSafely) context.ActorOwnedTaskIds.Add(task.TaskId);
                if (task.NativeTaskPresent && activeNavigations.TryGetValue(command.ActorId,out var active) && active.Command.RouteLegs!=null)
                    context.ActorOwnedRouteId=task.TaskId;
            }
            if (engagement!=null || controls!=null) context.EligibleEngagementTrackIds=current.EngagementTracks;
            var engagementCapability=engagement?.IsGuided==true ? actor.EngageContact : actor.EngageEstimate;
            if (engagement!=null && engagementCapability!=null)
            {
                int maxActive=engagement.PlatformCommand ? ContractValidation.MaximumOwnedTasksPerUnit-1 : 1;
                if ((!engagement.AllowsSalvos && activeNavigations.ContainsKey(command.ActorId)) || ActiveEngagementCount(command.ActorId)>=maxActive)
                    engagementCapability=new ActionCapability {Availability=Availability.Unavailable,Reason=CapabilityReason.ActorUnavailable};
                if (engagement.IsGuided) context.EngageContact=engagementCapability;else context.EngageEstimate=engagementCapability;
                context.MaximumEngagementRounds=engagement.MaximumRounds;
                 if (actor.SurfaceWeapons!=null && actor.SurfaceWeapons.Known && (command.RouteLegs!=null || actor.SurfaceWeapons.RemainingRequestBudget>0))
                     foreach (var weapon in actor.SurfaceWeapons.Entries) if ((engagement.PlatformCommand && !air) || weapon.AvailableRounds>0) context.ActorWeaponIds.Add(weapon.WeaponId);
            }
            if (command.SonobuoyWeaponId!=null && air && actor.SurfaceWeapons is SurfaceWeapons stores && stores.Known && stores.RemainingRequestBudget>0)
                foreach (var weapon in stores.Entries)
                    if (weapon.WeaponType=="Sonobuoy" && weapon.AvailableRounds>0) context.ActorSonobuoyIds.Add(weapon.WeaponId);
            if (ownedEngagements.TryGetValue(command.ActorId,out var actorEngagements) && actorEngagements.Count>0)
            {
                if (engagement?.AllowsSalvos!=true)
                {context.Navigation=new ActionCapability {Availability=Availability.Unavailable,Reason=CapabilityReason.ActorUnavailable};context.MaximumWaypoints=0;}
                foreach (var ownedEngagement in actorEngagements)
                    if (ownedEngagement.SceneGeneration==command.SceneGeneration && ownedEngagement.CanRelease) context.ActorOwnedTaskIds.Add(ownedEngagement.TaskId);
            }
        }
        if (command.Kind==CommandKind.SetPlatformSetting && command.SettingId is "cease-fire" or "formation-cease-fire" or "evade")
            context.PlatformCommand=current.Actors.TryGetValue(command.ActorId,out var advertised) &&
                (command.SettingId!="evade" || controls?.Companion!=null && advertised.Kind==UnitKind.Submarine) &&
                advertised.TacticalState?.NativeActions is string[] actions && Array.IndexOf(actions,command.SettingId.Replace('-','_'))>=0;
        if (command.Kind==CommandKind.SetPlatformSetting && command.SettingId=="force-recover-launch")
            context.PlatformCommand=context.PlatformCommand && current.Actors.TryGetValue(command.ActorId,out var deck) &&
                deck.TacticalState?.FlightDeck?.ForceRecoverableAircraft is string[] aircraft && Array.IndexOf(aircraft,command.TargetActorId)>=0;
        return context;
    }
    private static CommandFeedback Outcome(CommandEnvelope command,FeedbackStage stage,string reason,double simulation,string? task=null)=>
        new CommandFeedback {SchemaVersion=command.SchemaVersion,SessionId=command.SessionId,SceneGeneration=command.SceneGeneration,ObjectiveGeneration=command.ObjectiveGeneration,
            ExecutionProfileId=command.ExecutionProfileId,CommandId=command.CommandId,ActorId=command.ActorId,TaskId=task,Stage=stage,
            ReasonCode=reason,SimulationSeconds=simulation,MovementOwner=MovementOwner.Unknown};

    private static CommandFeedback OrderOutcome(CommandEnvelope command,bool accepted,string reason,double simulation,string? releasedTask=null)
    {
        var result=Outcome(command,accepted ? FeedbackStage.Completed : FeedbackStage.Rejected,reason,simulation,releasedTask);
        result.CommandOnlyCompletion=accepted && releasedTask==null;
        return result;
    }

    // Malformed payloads have no safe command identity to acknowledge: terminate the channel.
    public CommandFeedback Submit(byte[] payload,long nowMs)
    {
        Thread(ref workerThread);
        if (nowMs<0) throw new ArgumentOutOfRangeException(nameof(nowMs));
        var command=ContractJson.Decode<CommandEnvelope>(payload);
        string fingerprint;
        using (var sha=SHA256.Create())
        using (var canonical=new CryptoStream(Stream.Null,sha,CryptoStreamMode.Write))
        {
            ContractJson.Write(canonical,command);
            canonical.FlushFinalBlock();
            fingerprint=BitConverter.ToString(sha.Hash!).Replace("-","").ToLowerInvariant();
        }
        lock (gate)
        {
            if (ContractValidation.Feedback(Outcome(command,FeedbackStage.Rejected,"command_not_admitted",latest?.Simulation ?? 0))!=null)
                throw new InvalidDataException("unacknowledgeable_command_identity");
            if (latest==null || !Same(command,latest))
            {
                var rejected=Outcome(command,FeedbackStage.Rejected,"stale_session_or_profile",latest?.Simulation ?? 0);
                if (latest!=null)
                {
                    // This is the current adapter's rejection, not authority to switch the
                    // consumer into a caller-asserted session/profile/lifecycle.
                    rejected.SessionId=latest.Session;rejected.SceneGeneration=latest.Scene;rejected.ObjectiveGeneration=latest.Objective;rejected.ExecutionProfileId=latest.Profile;
                }
                return rejected;
            }
            if (history.TryGetValue(command.CommandId,out var previous))
                return previous.Fingerprint==fingerprint ? Copy(previous.Latest) : Outcome(command,FeedbackStage.Rejected,"command_id_conflict",latest.Simulation);
            if (stopping) return Outcome(command,FeedbackStage.Rejected,"command_broker_stopping",latest.Simulation);
            long captured=captureTimes.TryGetValue(command.SourceSnapshotSequence,out var cited) ? cited : -1;
            string? error=ContractValidation.Command(command,Context(command,latest,captured,nowMs));
            if (command.Kind==CommandKind.SetSpeed && controls==null) error="speed_backend_not_implemented";
            if (command.Kind==CommandKind.Navigate && command.NavigationPolicy!=NavigationPolicy.AllowNativeTacticalDeviations) error="exclusive_handoff_not_supported";
            if (pending.Count+(applying ? 1 : 0)>=ContractValidation.MaximumCommandQueue) error="command_queue_full";
            // Keep exact command IDs for the lifecycle without making one busy unit spend
            // another unit's history. Unowned actor requests cannot occupy history.
            bool platform=engagement?.PlatformCommand==true;
            if (platform && !latest.Actors.ContainsKey(command.ActorId))
                return Outcome(command,FeedbackStage.Rejected,"actor_outside_command_profile",latest.Simulation);
            perActorHistory.TryGetValue(command.ActorId,out int count);
            if ((platform ? count : history.Count)>=ContractValidation.MaximumIdempotencyEntries)
            {
                RetireExpiredHistory(latest,nowMs);
                perActorHistory.TryGetValue(command.ActorId,out count);
                if ((platform ? count : history.Count)>=ContractValidation.MaximumIdempotencyEntries)
                    return Outcome(command,FeedbackStage.Rejected,"command_history_full",latest.Simulation);
            }
            if (platform) perActorHistory[command.ActorId]=count+1;
            long wallHorizon=captured>=0 ? captured+Math.Max(0L,Math.Min((long)command.MaxSnapshotWallAgeMs,10000L)) : nowMs;
            long minRetain=nowMs>long.MaxValue-MinimumIdempotencyRetentionMs ? long.MaxValue : nowMs+MinimumIdempotencyRetentionMs;
            var entry=new Entry {Command=command,Fingerprint=fingerprint,CapturedWall=captured,RetainUntilWall=Math.Max(wallHorizon,minRetain),
                Latest=Outcome(command,error==null ? FeedbackStage.Queued : FeedbackStage.Rejected,error ?? "worker_checked_not_applied",latest.Simulation)};
            history.Add(command.CommandId,entry);
            if (error==null) pending.Enqueue(entry);
            return Copy(entry.Latest);
        }
    }

    private bool IsTerminalAndInactive(Entry entry)
    {
        if (entry.Latest.Stage is not (FeedbackStage.Completed or FeedbackStage.Cancelled or FeedbackStage.Rejected or FeedbackStage.Expired or FeedbackStage.Interrupted))
            return false;
        if (activeNavigations.TryGetValue(entry.Command.ActorId,out var nav) && ReferenceEquals(nav,entry)) return false;
        if (entry.Latest.TaskId is string task && activeEngagements.TryGetValue(task,out var eng) && ReferenceEquals(eng,entry)) return false;
        return true;
    }

    private bool PastReplayHorizon(Entry entry,Retained current,long nowMs)
    {
        if (nowMs<=entry.RetainUntilWall) return false;
        var cmd=entry.Command;
        if (entry.CapturedWall>=0) return true;
        if (cmd.SourceSnapshotSequence<=current.Sequence && !captureTimes.ContainsKey(cmd.SourceSnapshotSequence)) return true;
        return double.IsNaN(cmd.ValidUntilSimulationSeconds) || double.IsInfinity(cmd.ValidUntilSimulationSeconds) ||
            current.Simulation>cmd.ValidUntilSimulationSeconds;
    }

    private void RetireExpiredHistory(Retained current,long nowMs)
    {
        List<string>? expired=null;
        foreach (var item in history)
            if (IsTerminalAndInactive(item.Value) && PastReplayHorizon(item.Value,current,nowMs))
                (expired ??= new List<string>()).Add(item.Key);
        if (expired==null) return;
        foreach (string key in expired)
        {
            if (!history.TryGetValue(key,out var entry)) continue;
            history.Remove(key);
            if (perActorHistory.TryGetValue(entry.Command.ActorId,out int actorCount))
            {
                if (actorCount<=1) perActorHistory.Remove(entry.Command.ActorId);
                else perActorHistory[entry.Command.ActorId]=actorCount-1;
            }
        }
    }

    public bool ApplyNext(long nowMs,bool rateAllowed=true)=>ApplyNextCore(nowMs,rateAllowed,null,null);

    // Skynet has some game operations outside Commander's wire vocabulary. They
    // still pass Submit, the retained actor profile, expiry, the native session
    // boundary, queue ownership and feedback. Only the local game-thread caller
    // can supply an implementation, bound to a single freshly queued command ID.
    // Receiving a setting name over the network can never register a callback.
    public bool ApplyLocalExtension(long nowMs,bool rateAllowed,string commandId,Func<bool> execute)
    {
        if (string.IsNullOrEmpty(commandId) || execute==null) throw new ArgumentException("invalid_local_extension");
        return ApplyNextCore(nowMs,rateAllowed,commandId,execute);
    }

    private bool ApplyNextCore(long nowMs,bool rateAllowed,string? localId,Func<bool>? localAction)
    {
        Thread(ref mainThread);Entry entry;Retained current;string? rejection;
        lock (gate)
        {
            // Reserve reliable feedback capacity BEFORE a native mutation, never drop an outcome.
            if (applying || pending.Count==0 || feedback.Count==ContractValidation.MaximumCommandQueue || latest==null) return false;
            if (localId!=null && pending.Peek().Command.CommandId!=localId) return false;
            applying=true;entry=pending.Dequeue();current=latest;
            rejection=stopping ? "stopped_before_native_admission" : !rateAllowed ? "unsupported_time_compression" :
                ContractValidation.Command(entry.Command,Context(entry.Command,current,entry.CapturedWall,nowMs));
        }
        CommandFeedback result=Outcome(entry.Command,FeedbackStage.Rejected,"native_application_not_completed",current.Simulation);
        try
        {
            var command=entry.Command;
            double simulation=current.Simulation;
            if (rejection==null && playerControl!=null && playerControl.IsBlocked(command)) rejection="player_controlled";
            if (rejection==null && !native.CheckCommandBoundary(command,out simulation,out string boundaryReason)) rejection=boundaryReason;
            if (rejection!=null) result=Outcome(command,FeedbackStage.Rejected,rejection,simulation);
            else if (command.Kind==CommandKind.SetPlatformSetting && command.SettingId=="skynet-extension")
            {
                if (localId!=command.CommandId || localAction==null)
                    result=Outcome(command,FeedbackStage.Rejected,"local_operation_unavailable",simulation);
                else
                {
                    bool ok=localAction();
                    result=OrderOutcome(command,ok,ok?"skynet_operation_returned_check_observation":"skynet_operation_declined",simulation);
                }
            }
            else if (command.Kind==CommandKind.SetPlatformSetting && command.SettingId is "cease-fire" or "formation-cease-fire")
            {
                bool ok=native.TryCeaseFire(command,out string reason);
                result=OrderOutcome(command,ok,reason,simulation);
            }
            else if (command.Kind==CommandKind.SetPlatformSetting && command.SettingId is "formation-mode" or "detach-formation" or "disband-formation" or "join-formation" or "merge-formation" or "formation-station" or "formation-reform")
            {
                result=ApplyFormationOrder(command,simulation);
            }
            else if(command.Kind==CommandKind.SetPlatformSetting&&command.SettingId=="refuel-aircraft")
            {
                bool ok=native.TryRefuel(command.SceneGeneration,command.ActorId,command.TargetActorId!,out string reason);
                result=OrderOutcome(command,ok,reason,simulation);
            }
            else if (command.Kind==CommandKind.SetPlatformSetting && command.SettingId=="return-to-station" && controls!=null)
            {
                bool applied=native.TryReturnToStation(command,out string reason,out string? released);
                result=OrderOutcome(command,applied,reason,simulation,released);
                if (released!=null) lock (gate)
                {
                    if (activeNavigations.TryGetValue(command.ActorId,out var active))
                        active.Latest=Outcome(active.Command,FeedbackStage.Cancelled,"native_station_ordered_waypoint_released",simulation,released);
                    activeNavigations.Remove(command.ActorId);
                }
            }
            else if ((command.Kind==CommandKind.SetSpeed || command.Kind==CommandKind.SetPlatformSetting) && controls!=null)
            {
                string reason="native_speed_scope_unavailable";
                bool applied=(command.Kind!=CommandKind.SetSpeed || native.CheckSpeedScope(command)) && controls.TryApply(command,out reason);
                result=OrderOutcome(command,applied,reason,simulation);
            }
            else if (command.Kind==CommandKind.Navigate)
            {
                if (command.RouteLegs!=null)
                {
                    bool ok=native.TryQueueRoute(command,engagement,out string route,out string routeReason,out var land,out var admissionFailure);
                    var view=native.Inspect(command.ActorId);
                    lock (gate)
                    {
                        owned[command.ActorId]=view;
                        if (view.TaskId.Length==0) activeNavigations.Remove(command.ActorId);
                        else if (route.Length>0) activeNavigations[command.ActorId]=entry;
                    }
                     result=Outcome(command,ok?(view.TaskId.Length==0?FeedbackStage.Completed:FeedbackStage.TaskAdmitted):route.Length>0||routeReason=="native_route_partially_replaced"?FeedbackStage.Interrupted:FeedbackStage.Rejected,
                         routeReason,simulation,route.Length==0?null:route);
                     result.RouteLandIntersection=land;
                     result.RouteAdmissionFailure=admissionFailure;
                     if(ok||routeReason=="native_route_partially_replaced")result.WaypointQueue=native.CurrentWaypointQueue(command.SceneGeneration,command.ActorId);
                }
                else
                {
                string task="",reason="sonobuoy_route_backend_unavailable";string? ammo=null;
                bool resolved=command.SonobuoyWeaponId==null || (engagement!=null && engagement.TryResolveRouteSonobuoy(
                    command.SceneGeneration,command.ActorId,command.SonobuoyWeaponId,out ammo,out reason));
                bool admitted=resolved && native.TryStart(command.SceneGeneration,command.ActorId,command.Waypoints?[0],out task,out reason,
                    command.MovementScope,command.RelativeWaypoint,ammo);
                if (ammo!=null && task.Length>0) engagement!.RecordRouteSonobuoyRequest(command.ActorId);
                result=Outcome(command,admitted ? FeedbackStage.TaskAdmitted : task.Length>0 ? FeedbackStage.Interrupted : FeedbackStage.Rejected,
                    reason,simulation,task.Length==0 ? null : task);
                if (task.Length>0) lock (gate) activeNavigations[command.ActorId]=entry;
                }
            }
            else if ((command.Kind==CommandKind.EngageEstimate || command.Kind==CommandKind.EngageContact) && engagement!=null)
            {
                bool admitted=engagement.TryStart(command.SceneGeneration,command.ActorId,command.TrackId,command.WeaponId,command.Rounds!.Value,
                    out string task,out string reason,command.Waypoints?[0]);
                if (task.Length==0) result=OrderOutcome(command,admitted,reason,simulation);
                else
                {
                    result=Outcome(command,admitted ? FeedbackStage.TaskAdmitted : FeedbackStage.Interrupted,reason,simulation,task);
                    lock (gate) activeEngagements[task]=entry;
                }
            }
            else if (command.Kind==CommandKind.RadioIdentify && radio!=null)
            {
                if (command.TrackIds!=null)
                {
                    var batch=radio.RequestBatch(command.SceneGeneration,command.ActorId,command.TrackIds);
                    result=Outcome(command,batch==null ? FeedbackStage.Rejected : FeedbackStage.Completed,
                        batch==null ? "radio_identification_unarmed_or_foreign_caller" : "radio_batch_processed",simulation);
                    result.RadioIdentifications=batch;
                }
                else
                {
                    bool attempted=radio.TryRequestResult(command.SceneGeneration,command.ActorId,command.TrackId!,out var item,out string reason);
                    result=Outcome(command,attempted ? item!.Outcome==RadioIdentificationOutcome.EffectsUnconfirmed ? FeedbackStage.Interrupted : FeedbackStage.Completed : FeedbackStage.Rejected,reason,simulation);
                    if (attempted) result.RadioIdentification=item;
                }
            }
            else
            {
                bool point=engagement!=null && engagement.HasTask(command.ActorId,command.TargetTaskId!);
                string reason;bool cancelled=point ? engagement!.TryRelease(command.ActorId,command.TargetTaskId!,out reason) : native.TryCancel(command.TargetTaskId!,out reason);
                result=Outcome(command,cancelled ? FeedbackStage.Cancelled : FeedbackStage.Rejected,reason,simulation,command.TargetTaskId);
                if (cancelled) lock (gate)
                {
                    if (point)
                    {
                        if (activeEngagements.TryGetValue(command.TargetTaskId!,out var active)) active.Latest=Outcome(active.Command,FeedbackStage.Cancelled,reason,simulation,command.TargetTaskId);
                        activeEngagements.Remove(command.TargetTaskId!);
                    }
                    else
                    {
                        if (activeNavigations.TryGetValue(command.ActorId,out var active)) active.Latest=Outcome(active.Command,FeedbackStage.Cancelled,reason,simulation,command.TargetTaskId);
                        activeNavigations.Remove(command.ActorId);
                    }
                }
            }
            var inspection=native.Inspect(command.ActorId);
            lock (gate) owned[command.ActorId]=inspection;
            if (engagement!=null) {var points=engagement.InspectAll(command.ActorId);lock (gate) KeepEngagementInspections(command.ActorId,points);}
        }
        catch (Exception exception) when (!(exception is OutOfMemoryException))
        {result=Outcome(entry.Command,result.TaskId==null ? FeedbackStage.Rejected : FeedbackStage.Interrupted,
            "native_application_fault_cleanup_unconfirmed",current.Simulation,result.TaskId);}
        bool deferRadio=DeferRadioPlotMs>0 && radio!=null && NeedsRadioPlotRefresh(result);
        lock (gate)
        {
            if (deferRadio && !stopping)
            {
                pendingRadio.Add(new PendingRadio {Entry=entry,Result=result,DeadlineMs=nowMs+DeferRadioPlotMs});
                hasPendingRadio=true;
            }
            else
            {
                entry.Latest=result;feedback.Enqueue(result);
            }
            applying=false;
        }
        return true;
    }

    private static bool NeedsRadioPlotRefresh(CommandFeedback feedback)
    {
        if (feedback.Stage!=FeedbackStage.Completed) return false;
        if (feedback.RadioIdentification is RadioIdentificationResult single)
            return single.Outcome==RadioIdentificationOutcome.ReplyReceived && single.Identification!=ContactIdentification.Identified;
        if (feedback.RadioIdentifications is RadioIdentificationResult[] batch)
            foreach (var item in batch)
                if (item.Outcome==RadioIdentificationOutcome.ReplyReceived && item.Identification!=ContactIdentification.Identified) return true;
        return false;
    }

    public bool PollPendingRadio(long nowMs)
    {
        Thread(ref mainThread);
        PendingRadio[] items;
        lock (gate)
        {
            if (pendingRadio.Count==0) {hasPendingRadio=false;return false;}
            if (stopping || applying || feedback.Count==ContractValidation.MaximumCommandQueue) return false;
            items=pendingRadio.ToArray();
        }
        bool published=false;
        foreach (var item in items)
        {
            bool ready=true;
            if (radio!=null)
            {
                long scene=item.Result.SceneGeneration;
                if (item.Result.RadioIdentification is RadioIdentificationResult single)
                    ready=radio.RefreshPlotIdentity(scene,single);
                else if (item.Result.RadioIdentifications is RadioIdentificationResult[] batch)
                    foreach (var r in batch) ready&=radio.RefreshPlotIdentity(scene,r);
            }
            if (!ready && nowMs<item.DeadlineMs) continue;
            lock (gate)
            {
                if (feedback.Count==ContractValidation.MaximumCommandQueue) break;
                if (!pendingRadio.Remove(item)) continue;
                hasPendingRadio=pendingRadio.Count>0;
                item.Entry.Latest=item.Result;
                feedback.Enqueue(item.Result);
                published=true;
            }
        }
        return published;
    }

    private CommandFeedback ApplyFormationOrder(CommandEnvelope command,double simulation)
    {
        var actors=new HashSet<string>(StringComparer.Ordinal){command.ActorId};
        if(command.SettingId!="formation-station" && command.FormationRoster is {} roster)actors.UnionWith(roster);
        if(command.TargetFormationRoster is {} target)actors.UnionWith(target);
        var before=new List<(string Actor,QueuedWaypoint[]? Queue,SurfaceNavigationStatus Route)>();
        foreach(string actor in actors)before.Add((actor,native.CurrentWaypointQueue(command.SceneGeneration,actor),native.Inspect(actor)));

        bool ok;string reason;
        try {ok=native.TryFormationOrder(command,out reason);}
        catch(Exception ex) when (!(ex is OutOfMemoryException)) {ok=false;reason="native_formation_edit_unconfirmed";}

        var effects=new List<FormationRouteEffect>();
        foreach(var prior in before)
        {
            var after=native.Inspect(prior.Actor);
            string? displaced=null;
            if(prior.Route.NativeTaskPresent && (after.TaskId.Length==0 ||
               after.TaskId==prior.Route.TaskId && after.NativeTaskPresenceKnown && !after.NativeTaskPresent && native.TryRetireAbsent(prior.Actor,out _)))
            {
                displaced=prior.Route.TaskId;
                after=native.Inspect(prior.Actor);
            }
            lock(gate)
            {
                owned[prior.Actor]=after;
                if(displaced!=null && activeNavigations.TryGetValue(prior.Actor,out var active) && active.Latest.TaskId==displaced)
                {
                    active.Latest=Outcome(active.Command,FeedbackStage.Interrupted,"native_formation_route_displaced",simulation,displaced);
                    activeNavigations.Remove(prior.Actor);
                }
            }
            int removed=0;
            if(prior.Queue is {Length:>0} queue && native.CurrentWaypointQueue(command.SceneGeneration,prior.Actor) is {} remaining)
            {
                var ids=new HashSet<string>(Array.ConvertAll(remaining,w=>w.LegId),StringComparer.Ordinal);
                foreach(var waypoint in queue)if(!ids.Contains(waypoint.LegId))removed++;
            }
            if(removed>0 || displaced!=null)effects.Add(new FormationRouteEffect {
                ActorId=prior.Actor,RemovedWaypoints=removed>0?removed:(int?)null,DisplacedRouteId=displaced});
        }
        var result=OrderOutcome(command,ok,reason,simulation);
        if(effects.Count>0)result.FormationRouteEffects=effects.ToArray();
        return result;
    }
    public bool TryTakeFeedback(out CommandFeedback? value)
    {
        Thread(ref workerThread);lock (gate)
        {
            if (feedback.Count>0) value=Copy(feedback.Dequeue());
            else
            {
                value=null;
                foreach (var terminal in stopOutcomes.Values) {value=Copy(terminal);break;}
                if (value!=null) stopOutcomes.Remove(value.CommandId);
            }
            return value!=null;
        }
    }
    public bool PollNative()
    {
        Thread(ref mainThread);Entry[] entries,engagementEntries;
        lock (gate)
        {
            if (stopping || applying) return false;
            entries=new Entry[activeNavigations.Count];activeNavigations.Values.CopyTo(entries,0);
            engagementEntries=new Entry[activeEngagements.Count];activeEngagements.Values.CopyTo(engagementEntries,0);
        }
        bool changed=false;
        foreach (var entry in engagementEntries) changed=PollEngagement(entry) || changed;
        foreach (var entry in entries)
        {
            bool cleanupUnconfirmed;
            lock (gate)
            {
                if (feedback.Count==ContractValidation.MaximumCommandQueue) return changed;
                // An unresolved member interruption is reported once. Do not retry its
                // native deletion each tick or stop unrelated members from making progress,
                // but refresh read-only inspection so explicit release/replace sees recovered safety.
                cleanupUnconfirmed=entry.Latest.Stage==FeedbackStage.Interrupted && entry.Latest.ReasonCode=="native_interruption_cleanup_unconfirmed";
            }
            if (cleanupUnconfirmed)
            {
                string actor=entry.Command.ActorId;
                var refreshed=native.Inspect(actor);
                bool retired=refreshed.NativeTaskPresenceKnown&&!refreshed.NativeTaskPresent&&native.TryRetireAbsent(actor,out _);
                lock (gate)
                {
                    if (retired) {owned.Remove(actor);activeNavigations.Remove(actor);}
                    else owned[actor]=refreshed;
                }
                continue;
            }
            changed=PollMember(entry) || changed;
        }
        return changed;
    }
    private int ActiveEngagementCount(string actor)
    {
        int count=0;
        foreach (var entry in activeEngagements.Values) if (entry.Command.ActorId==actor) count++;
        return count;
    }
    // Called with gate held: worker admission uses these detached statuses, not native objects.
    private void KeepEngagementInspections(string actor,SurfaceEngagementStatus[] statuses)
    {
        if (statuses.Length==0) ownedEngagements.Remove(actor);
        else ownedEngagements[actor]=new List<SurfaceEngagementStatus>(statuses);
    }
    private bool PollEngagement(Entry entry)
    {
        string? taskId;
        lock (gate)
        {
            if (engagement==null || feedback.Count==ContractValidation.MaximumCommandQueue || entry.Latest.Stage==FeedbackStage.Interrupted) return false;
            taskId=entry.Latest.TaskId;
        }
        if (string.IsNullOrEmpty(taskId)) return false;
        string actor=entry.Command.ActorId;
        var inspection=engagement.Inspect(actor,taskId!);double simulation=engagement.TryReadOwnedClock(actor,taskId!,out double now) ? now : entry.Latest.SimulationSeconds;
        CommandFeedback? update=null;bool retired=false;
        if (!inspection.PresenceKnown) update=Outcome(entry.Command,FeedbackStage.Interrupted,"engagement_cleanup_authority_unconfirmed",simulation,taskId);
        else if (inspection.ActorDestroyed || inspection.GunWindowEnded || inspection.SalvoProcessed || !inspection.RequestPresent)
        {
            retired=engagement.TryRelease(actor,inspection.TaskId,out string releaseReason);
            bool processed=!inspection.ActorDestroyed && (inspection.SalvoProcessed || inspection.NativeExecutionAccepted || inspection.GunExecutionObserved);
            string reason=!retired ? "native_engagement_cleanup_unconfirmed" :
                inspection.ActorDestroyed ? releaseReason :
                !processed && inspection.ReasonCode.StartsWith("native_engagement_cancelled",StringComparison.Ordinal) ? inspection.ReasonCode :
                releaseReason=="exact_native_gun_request_ended" ? releaseReason :
                inspection.NativeExecutionAccepted ? "native_request_handed_off_not_launch_proof" :
                inspection.SalvoProcessed ? "native_salvo_processed_request_released_not_launch_proof" :
                "native_point_request_absent_not_launch_proof";
            update=Outcome(entry.Command,retired && processed ? FeedbackStage.Completed : FeedbackStage.Interrupted,
                reason,simulation,taskId);
        }
        else if (entry.Latest.Stage!=FeedbackStage.NativeTaskRunning || entry.Latest.ReasonCode!=inspection.ReasonCode)
            update=Outcome(entry.Command,FeedbackStage.NativeTaskRunning,inspection.ReasonCode,simulation,taskId);
        if (update==null) return false;
        var after=engagement.InspectAll(actor);
        lock (gate) {KeepEngagementInspections(actor,after);entry.Latest=update;feedback.Enqueue(update);if (retired) activeEngagements.Remove(taskId!);}
        return true;
    }
    private static string? InterruptionCheck(SurfaceNavigationStatus inspection)
    {
        // Inspect can return before reading movement ownership if membership is unknown.
        if (!inspection.NativeTaskPresenceKnown) return "task_membership_unknown";
        if (inspection.RelativeAnchorUnavailable) return "relative_anchor_unavailable";
        if (inspection.MovementOwner!=MovementOwner.NativeRoute) return "movement_owner_not_native_route";
        if (!inspection.RetainedRouteIntact) return "retained_route_changed";
        if (inspection.State==OwnedTaskState.NativeRunning && !inspection.CommandPositionMatches) return "running_command_position_mismatch";
        return null;
    }
    private bool PollMember(Entry entry)
    {
        string actor=entry.Command.ActorId;
        var inspection=native.Inspect(actor);
        double simulation=native.TryReadOwnedClock(actor,out double now) ? now : entry.Latest.SimulationSeconds;
        CommandFeedback? update=null;
        bool retired=false;
        if (entry.Command.RouteLegs!=null)
        {
            if (inspection.ReasonCode=="actor_destroyed")
            {
                retired=native.TryStopOwned(actor,out string stopReason);
                update=Outcome(entry.Command,FeedbackStage.Interrupted,retired?stopReason:"native_interruption_cleanup_unconfirmed",simulation,entry.Latest.TaskId);
            }
            else if (inspection.NativeTaskPresenceKnown && !inspection.NativeTaskPresent)
            {
                if(inspection.NativeRouteFinished&&native.TryContinueRouteLoop(actor))
                {
                    var continued=native.Inspect(actor);
                    lock (gate) owned[actor]=continued;
                    return true;
                }
                inspection=native.Inspect(actor);
                if(inspection.NativeTaskPresent)
                {
                    retired=native.TryStopOwned(actor,out _);
                    update=Outcome(entry.Command,FeedbackStage.Interrupted,retired?"native_route_interrupted_exact_tasks_released":"native_interruption_cleanup_unconfirmed",simulation,entry.Latest.TaskId);
                }
                else
                {
                retired=native.TryRetireAbsent(actor,out _);
                update=Outcome(entry.Command,inspection.NativeRouteFinished?FeedbackStage.Completed:FeedbackStage.Interrupted,
                    inspection.NativeRouteFinished?"native_route_finished_not_effect_proof":"native_route_absent_unconfirmed",simulation,entry.Latest.TaskId);
                }
            }
            else if (!inspection.RetainedRouteIntact || inspection.RelativeAnchorUnavailable || inspection.MovementOwner==MovementOwner.HumanOverride || inspection.State==OwnedTaskState.Interrupted)
            {
                retired=native.TryStopOwned(actor,out _);
                update=Outcome(entry.Command,FeedbackStage.Interrupted,
                    retired?"native_route_interrupted_exact_tasks_released":"native_interruption_cleanup_unconfirmed",simulation,entry.Latest.TaskId);
            }
            else if (inspection.State==OwnedTaskState.NativeRunning && entry.Latest.Stage!=FeedbackStage.NativeTaskRunning)
                update=Outcome(entry.Command,FeedbackStage.NativeTaskRunning,"native_route_running",simulation,entry.Latest.TaskId);
        }
        else if (inspection.ReasonCode=="actor_destroyed")
        {
            retired=native.TryStopOwned(actor,out string stopReason);
            update=Outcome(entry.Command,FeedbackStage.Interrupted,retired?stopReason:"native_interruption_cleanup_unconfirmed",simulation,entry.Latest.TaskId);
        }
        else if (inspection.NativeTaskPresenceKnown && inspection.SonobuoyRouteFinished)
        {
            retired=inspection.NativeTaskPresent ? native.TryStopOwned(actor,out _) : native.TryRetireAbsent(actor,out _);
            update=Outcome(entry.Command,retired ? FeedbackStage.Completed : FeedbackStage.Interrupted,
                retired ? "native_sonobuoy_route_finished_not_deployment_proof" : "native_interruption_cleanup_unconfirmed",simulation,entry.Latest.TaskId);
        }
        else if (inspection.NativeTaskPresenceKnown && inspection.WaypointArrivalObserved)
        {
            retired=inspection.NativeTaskPresent ? native.TryStopOwned(actor,out _) : native.TryRetireAbsent(actor,out _);
            update=Outcome(entry.Command,retired ? FeedbackStage.Completed : FeedbackStage.Interrupted,
                retired ? "native_waypoint_arrival_confirmed" : "native_interruption_cleanup_unconfirmed",simulation,entry.Latest.TaskId);
        }
        else if (inspection.NativeTaskPresenceKnown && !inspection.NativeTaskPresent)
        {
            retired=native.TryRetireAbsent(actor,out string reason);
            update=Outcome(entry.Command,FeedbackStage.Interrupted,reason,simulation,entry.Latest.TaskId);
        }
        else if (InterruptionCheck(inspection) is string interruptionCheck &&
            !(controls!=null && !inspection.RelativeAnchorUnavailable && inspection.NativeTaskPresent && inspection.RetainedRouteIntact &&
              inspection.MovementOwner!=MovementOwner.HumanOverride &&
              (inspection.State==OwnedTaskState.Admitted || inspection.State==OwnedTaskState.NativeRunning)))
        {
            // Default-only profile: observe interruption, then release only our still-owned
            // task. Never force the native controller back to Default or resend the waypoint.
            retired=native.TryStopOwned(actor,out _);
            update=Outcome(entry.Command,FeedbackStage.Interrupted,retired ? "native_interruption_exact_task_released" : "native_interruption_cleanup_unconfirmed",simulation,entry.Latest.TaskId);
            update.InterruptionCheck=interruptionCheck;
        }
        else if (inspection.State==OwnedTaskState.NativeRunning &&
            (entry.Latest.Stage!=FeedbackStage.NativeTaskRunning || entry.Latest.ReasonCode!=inspection.ReasonCode))
        {
            update=Outcome(entry.Command,FeedbackStage.NativeTaskRunning,inspection.ReasonCode,simulation,inspection.TaskId);
            update.MovementOwner=inspection.MovementOwner;
        }
        // Exact release can become safe (or unsafe) while the same route stays Running.
        // Refresh admission even when there is no new feedback stage to publish.
        var after=update==null ? inspection : native.Inspect(actor);
        lock (gate)
        {
            owned[actor]=after;
            if (update==null) return false;
            entry.Latest=update;feedback.Enqueue(update);
            if (retired) activeNavigations.Remove(actor);
        }
        return true;
    }
    // Main-thread explicit stop: prevent further admission first, then release only our exact
    // native resources. Caller must retain/report unconfirmed cleanup and drain queued outcomes;
    // disconnecting a transport is not itself proof that accepted native work was cancelled.
    public bool TryStop(out string reason)
    {
        Thread(ref mainThread);Entry[] entries,points;PendingRadio[] radioItems;
        lock (gate)
        {
            stopping=true;entries=new Entry[activeNavigations.Count];activeNavigations.Values.CopyTo(entries,0);
            points=new Entry[activeEngagements.Count];activeEngagements.Values.CopyTo(points,0);
            radioItems=pendingRadio.ToArray();pendingRadio.Clear();hasPendingRadio=false;
        }
        foreach (var item in radioItems)
        {
            if (radio!=null)
            {
                try
                {
                    if (item.Result.RadioIdentification is RadioIdentificationResult single) radio.RefreshPlotIdentity(item.Result.SceneGeneration,single);
                    else if (item.Result.RadioIdentifications is RadioIdentificationResult[] batch) foreach (var r in batch) radio.RefreshPlotIdentity(item.Result.SceneGeneration,r);
                }
                catch (Exception exception) when (!(exception is OutOfMemoryException)) {}
            }
            lock (gate) {item.Entry.Latest=item.Result;stopOutcomes[item.Result.CommandId]=item.Result;}
        }
        bool allStopped=true;reason="no_owned_native_resource";
        foreach (var entry in entries)
        {
            string actor=entry.Command.ActorId;
            double simulation=native.TryReadOwnedClock(actor,out double now) ? now : entry.Latest.SimulationSeconds;
            bool stopped=native.TryStopOwned(actor,out string memberReason);
            var after=native.Inspect(actor);
            if (!stopped || allStopped) reason=memberReason;
            allStopped=stopped && allStopped;
            lock (gate)
            {
                owned[actor]=after;
                // One reserved outcome per owned resource, independent of the normal queue.
                var stage=stopped && memberReason=="exact_native_task_absence_confirmed" ? FeedbackStage.Cancelled : FeedbackStage.Interrupted;
                var outcome=Outcome(entry.Command,stage,memberReason,simulation,entry.Latest.TaskId);
                stopOutcomes[outcome.CommandId]=outcome;entry.Latest=outcome;
                if (stopped) activeNavigations.Remove(actor);
            }
        }
        if (engagement!=null) foreach (var point in points)
        {
            string actor=point.Command.ActorId,taskId=point.Latest.TaskId!;
            double simulation=engagement.TryReadOwnedClock(actor,taskId,out double now) ? now : point.Latest.SimulationSeconds;
            bool released=engagement.TryRelease(actor,taskId,out string pointReason);var after=engagement.InspectAll(actor);
            if (!released || allStopped) reason=pointReason;allStopped=released && allStopped;
            var stage=released && pointReason!="actor_destroyed" ? FeedbackStage.Cancelled : FeedbackStage.Interrupted;
            var outcome=Outcome(point.Command,stage,pointReason,simulation,taskId);
            lock (gate) {KeepEngagementInspections(actor,after);point.Latest=outcome;stopOutcomes[outcome.CommandId]=outcome;if (released) activeEngagements.Remove(taskId);}
        }
        return allStopped;
    }
}
