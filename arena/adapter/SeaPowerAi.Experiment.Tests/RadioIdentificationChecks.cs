using System;
using System.Collections.Generic;
using System.Reflection;
using System.Text;
using SeaPowerAi.Adapter.Core;
using SeaPowerAi.Contracts;

namespace SeaPowerAi.Experiment.Tests
{
    public static class RadioIdentificationChecks
    {
        private static void Check(bool value,string label) {if (!value) throw new Exception("Radio identification: "+label);}
        private static (SeaPower.Taskforce,SeaPower.Vessel,SeaPower.Vehicle,SeaPower.Vessel,NativePlayerObservationSource,NativeSurfaceNavigation,NativeRadioIdentification) World(bool armed=true, string? mode=null)
        {
            var side=PlayerObservationChecks.World();side._taskforceUnits.Clear();var caller=new SeaPower.Vessel();side._taskforceUnits.Add(caller);
            var contact=(SeaPower.Vehicle)side.PlottingTable.Vehicles[0]!;var target=new SeaPower.Vessel {Owned=false};target.IdentityName.Value="private target name";
            contact.AllowExecutionTargetRead=true;contact.ExecutionTarget=target;
            SeaPower.RadioFixture.Reset();var source=new NativePlayerObservationSource(Assembly.GetExecutingAssembly(),"authored-radio",allowSurfaceCommands:true,enableRadioIdentification:armed,surfaceEngagementMode:mode);
            var first=source.Capture();var nav=new NativeSurfaceNavigation(Assembly.GetExecutingAssembly(),source,requireExplicitSelection:true);
            Check(nav.TrySelectActor(first.SceneGeneration,first.Observation!.OwnUnits[0].ActorId,out _),"explicit current owned caller selected");
            return (side,caller,contact,target,source,nav,new NativeRadioIdentification(Assembly.GetExecutingAssembly(),source));
        }
        public static void Run()
        {
            foreach (int response in new[] {1,2,3})
            {
                var (side,caller,contact,target,source,nav,radio)=World();target._ai!.CurrentCompliance=(SeaPower.AI.Compliance)response;
                contact.BearingFan=new SeaPower.FanDisplay();contact.ThrowOnEstimate=true; // Radio needs a current plot, not an invented fix.
                var capture=source.Capture(1000);nav.ProjectCapabilities(capture.Observation!);radio.ProjectCapabilities(capture.Observation!);
                Check(SeaPower.Vehicle.ExecutionTargetReads==0 && SeaPower.RadioFixture.Reads==0,"capture/projection never reads target geometry/compliance or executes a request");
                var broker=new SurfaceCommandBroker(nav,radio:radio);broker.Retain(capture.Observation!,1000);
                var cmd=SurfaceCommandBrokerChecks.Command(capture.Observation!,"radio-request");cmd.Kind=CommandKind.RadioIdentify;cmd.Waypoints=null;cmd.NavigationPolicy=NavigationPolicy.Unspecified;cmd.TrackId="track-7001";
                Check(broker.Submit(ContractJson.Encode(cmd),1001).Stage==FeedbackStage.Queued && SeaPower.RadioFixture.Reveals.Count==0,"worker never invokes native communication");
                CommandFeedback? result=null;
                Check(broker.ApplyNext(1002) && broker.TryTakeFeedback(out result) && result!.Stage==FeedbackStage.Completed && result.TaskId==null &&
                    result.RadioIdentification!.Outcome==(response==1 ? RadioIdentificationOutcome.NoResponse : response==2 ? RadioIdentificationOutcome.Refused : RadioIdentificationOutcome.ReplyReceived),"typed communication outcome, not a fictional owned task");
                var pair=SeaPower.RadioFixture.Reveals[0];Check(ReferenceEquals(pair.Item1,target) && ReferenceEquals(pair.Item2,caller),"caller disclosed first, even when ignored or refused");
                Check(SeaPower.RadioFixture.Reveals.Count==(response==3 ? 2 : 1),"target disclosure only after a compliant reply");
                if (response==3) Check(ReferenceEquals(SeaPower.RadioFixture.Reveals[1].Item1,caller) && ReferenceEquals(SeaPower.RadioFixture.Reveals[1].Item2,target),"reply reveals the requested target back to the caller");
                Check(contact.ReportedRelation==SeaPower.RelationsState.Unknown && !contact.Identified.Value,"adapter never assigns identification or hostile belief itself");
                string json=Encoding.UTF8.GetString(ContractJson.Encode(result!));Check(ContractValidation.Feedback(ContractJson.Decode<CommandFeedback>(ContractJson.Encode(result!)))==null && !json.Contains("private target name") && !json.Contains("Compliance") && !json.Contains("position"),"typed result roundtrip contains no hidden identity/compliance/pose");
                result!.RadioIdentification!.Outcome=RadioIdentificationOutcome.Unavailable;
                var duplicate=broker.Submit(ContractJson.Encode(cmd),1003);
                Check(duplicate.Stage==FeedbackStage.Completed && duplicate.RadioIdentification!.Outcome==(response==1 ? RadioIdentificationOutcome.NoResponse : response==2 ? RadioIdentificationOutcome.Refused : RadioIdentificationOutcome.ReplyReceived) && !broker.ApplyNext(1003),"same command ID preserves detached typed outcome and cannot repeat disclosure");
                cmd.CommandId="second-attempt";broker.Submit(ContractJson.Encode(cmd),1004);broker.ApplyNext(1005);broker.TryTakeFeedback(out var spent);
                Check(spent!.Stage==FeedbackStage.Rejected && spent.ReasonCode=="radio_request_budget_exhausted" && radio.RequestsIssued==1,"native budget holds against an older eligible DTO");
                Check(broker.TryStop(out _) && caller.EngagementRemoveCalls==0 && caller._userRoot.AddCalls==0,"no navigation/weapon mutation or cleanup of irreversible communication");
                Check(SeaPower.ObjectBase.ForeignPositionReads==0 && SeaPower.ObjectBase.ForeignIdentityReads==0,"no hidden geographic/class/name DTO fallback");
            }
            // Same coarse communication failure for LOS and horizon; no hidden range/obstacle oracle.
            foreach (bool los in new[] {false,true})
            {
                var (_,_,_,_,source,_,radio)=World();SeaPower.RadioFixture.Los=los;SeaPower.RadioFixture.Distance=121;
                var row=source.Capture().Observation!;
                Check(radio.TryRequest(row.SceneGeneration,row.OwnUnits[0].ActorId,"track-7001",out var outcome,out _) && outcome==RadioIdentificationOutcome.CommunicationFailed && SeaPower.RadioFixture.Reveals.Count==0,"LOS and1.2 native radio-horizon gates precede disclosure");
            }
            {
                var (_,_,_,target,source,_,radio)=World();target.Submerged=true;var row=source.Capture().Observation!;
                Check(radio.TryRequest(row.SceneGeneration,row.OwnUnits[0].ActorId,"track-7001",out var outcome,out _) && outcome==RadioIdentificationOutcome.Unavailable && SeaPower.RadioFixture.Reads==0,"hidden submerged state yields only unavailable, never compliance/identity");
            }
            {
                var (_,_,_,_,source,_,radio)=World();SeaPower.RadioFixture.ThrowAfterReveal=true;var row=source.Capture().Observation!;
                Check(radio.TryRequest(row.SceneGeneration,row.OwnUnits[0].ActorId,"track-7001",out var outcome,out _) && outcome==RadioIdentificationOutcome.EffectsUnconfirmed && radio.RequestsIssued==1 && SeaPower.RadioFixture.Reveals.Count==1,"partial native effects remain unconfirmed and consume the attempt");
            }
            foreach (string change in new[] {"unarmed","foreign_caller","removed_contact","foreign_plot","reused_id","lost_authority","no_control","scene_changed"})
            {
                var (side,caller,contact,_,source,_,radio)=World(change!="unarmed");var row=source.Capture().Observation!;string actor=row.OwnUnits[0].ActorId;
                if (change=="foreign_caller") actor="foreign";
                if (change=="removed_contact") side.PlottingTable.Vehicles.Clear();
                if (change=="foreign_plot") contact.ReportingSide=new SeaPower.Taskforce();
                if (change=="reused_id") contact.Id++;
                if (change=="lost_authority") caller.Owned=false;
                if (change=="no_control") caller.HasControl=false;
                if (change=="scene_changed") source.Invalidate();
                Check(!radio.TryRequest(row.SceneGeneration,actor,"track-7001",out _,out _) && SeaPower.RadioFixture.Reveals.Count==0 && SeaPower.Vehicle.ExecutionTargetReads==0,"current authority/contact before native target resolution: "+change);
            }
            {
                var (side,_,first,target,source,nav,radio)=World(mode:NativeSurfaceEngagement.PlatformMode);
                target._ai!.CurrentCompliance=SeaPower.AI.Compliance.Ignore;
                SeaPower.Vehicle NewTrack(int track,SeaPower.Vessel contact)=>new SeaPower.Vehicle {Id=track,Table=side.PlottingTable,
                    ReportingSide=side,AllowExecutionTargetRead=true,ExecutionTarget=contact};
                side.PlottingTable.Vehicles.Add(NewTrack(7002,new SeaPower.Vessel {Owned=false}));
                var capture=source.Capture(1000);var row=capture.Observation!;nav.ProjectCapabilities(row);radio.ProjectCapabilities(row);
                var broker=new SurfaceCommandBroker(nav,radio:radio);broker.Retain(row,1000);
                var command=SurfaceCommandBrokerChecks.Command(row,"batch-hail");command.Kind=CommandKind.RadioIdentify;
                command.TrackIds=new[]{"track-7001","track-7099","track-7002"};command.Waypoints=null;command.NavigationPolicy=NavigationPolicy.Unspecified;
                Check(broker.Submit(ContractJson.Encode(command),1001).Stage==FeedbackStage.Queued,"one wire command queues multiple hails");
                CommandFeedback? outcome=null;
                Check(broker.ApplyNext(1002) && broker.TryTakeFeedback(out outcome) && outcome!.Stage==FeedbackStage.Completed &&
                    outcome.RadioIdentifications![0].Outcome==RadioIdentificationOutcome.NoResponse &&
                    outcome.RadioIdentifications[1].Outcome==RadioIdentificationOutcome.Unavailable &&
                    outcome.RadioIdentifications[2].Outcome==RadioIdentificationOutcome.ReplyReceived && ContractValidation.Feedback(outcome)==null,"missing track does not discard the two live outcomes");
                side.PlottingTable.Vehicles.Remove(first);side.PlottingTable.Vehicles.Add(NewTrack(7003,target));
                row=source.Capture().Observation!;radio.ProjectCapabilities(row);
                Check(Array.Find(row.Contacts,c=>c.TrackId=="track-7003")!.Details!.HailAttempted,"re-tracked target still marked as attempted");
                var retry=radio.RequestBatch(row.SceneGeneration,row.OwnUnits[0].ActorId,new[]{"track-7003"});
                Check(retry![0].Outcome==RadioIdentificationOutcome.AlreadyAttempted && radio.RequestsIssued==2 && SeaPower.RadioFixture.Reveals.Count==3,"no duplicate attempt after a track-number change");
            }
            // Platform mode allows airborne/surfaced-sub callers, and out-of-range communication_failed never burns the target attempt.
            {
                var side=PlayerObservationChecks.World();side._taskforceUnits.Clear();
                var ship=new SeaPower.Vessel();var jet=new SeaPower.Aircraft {_isInFlight=true};var parked=new SeaPower.Aircraft {_isInFlight=false};
                var sub=new SeaPower.Submarine {Submerged=false};var deepSub=new SeaPower.Submarine {Submerged=true};
                foreach (var u in new SeaPower.ObjectBase[]{ship,jet,parked,sub,deepSub}) side._taskforceUnits.Add(u);
                var contact=(SeaPower.Vehicle)side.PlottingTable.Vehicles[0]!;var target=new SeaPower.Vessel {Owned=false};
                target._ai!.CurrentCompliance=SeaPower.AI.Compliance.Follow;
                contact.AllowExecutionTargetRead=true;contact.ExecutionTarget=target;
                SeaPower.RadioFixture.Reset();
                var source=new NativePlayerObservationSource(Assembly.GetExecutingAssembly(),"radio-parity",allowSurfaceCommands:true,enableRadioIdentification:true,surfaceEngagementMode:NativeSurfaceEngagement.PlatformMode);
                var nav=new NativeSurfaceNavigation(Assembly.GetExecutingAssembly(),source,requireExplicitSelection:true);
                Check(nav.TrySelectOwnedPlatform(source.Capture().Observation!,(_,_)=>true),"platform profile selected");
                var radio=new NativeRadioIdentification(Assembly.GetExecutingAssembly(),source);
                var row=source.Capture(1000).Observation!;nav.ProjectCapabilities(row);radio.ProjectCapabilities(row);
                Check(row.OwnUnits[0].RadioIdentify?.Availability==Availability.Eligible &&
                    row.OwnUnits[1].RadioIdentify?.Availability==Availability.Eligible &&
                    row.OwnUnits[2].RadioIdentify?.Availability==Availability.Unavailable &&
                    row.OwnUnits[3].RadioIdentify?.Availability==Availability.Eligible &&
                    row.OwnUnits[4].RadioIdentify?.Availability==Availability.Unavailable,
                    "surfaced ship, airborne jet and surfaced sub can hail; grounded aircraft and submerged sub cannot");
                // Out-of-range hail from ship returns communication_failed and does NOT burn the attempt.
                SeaPower.RadioFixture.Distance=150;
                var far=radio.RequestBatch(row.SceneGeneration,row.OwnUnits[0].ActorId,new[]{"track-7001"});
                Check(far![0].Outcome==RadioIdentificationOutcome.CommunicationFailed && radio.RequestsIssued==0 && SeaPower.RadioFixture.Reveals.Count==0,"out-of-range hail fails without disclosure or burning attempt");
                row=source.Capture(1001).Observation!;radio.ProjectCapabilities(row);
                Check(!row.Contacts[0].Details!.HailAttempted,"communication_failed does not mark hail_attempted");
                // In-range hail from airborne jet subsequently succeeds on the same target and returns immediate plot identification.
                var merchantMeta=new SeaPower.SimpleObjectParameters();merchantMeta._variants["Default"]=new SeaPower.VariantInfo("Neutral Merchant",detail:"Merchant Ship");
                SeaPower.UnitMetadataProvider.Cache[("vessels","merchant_code")]=merchantMeta;
                SeaPower.RadioFixture.Distance=50;
                SeaPower.RadioFixture.OnReveal=(receiver,subject)=>{
                    if (ReferenceEquals(receiver,jet) && ReferenceEquals(subject,target))
                    {contact.ReportedRelation=SeaPower.RelationsState.Neutral;contact.Identified.Value=true;contact.CachedClass=new SeaPower.SourcedProperty<string>("merchant_code");}
                };
                var near=radio.RequestBatch(row.SceneGeneration,row.OwnUnits[1].ActorId,new[]{"track-7001"});
                Check(near![0].Outcome==RadioIdentificationOutcome.ReplyReceived && radio.RequestsIssued==1 && SeaPower.RadioFixture.Reveals.Count==2 &&
                    near[0].Affiliation==ContactAffiliation.Neutral && near[0].Identification==ContactIdentification.Identified &&
                    near[0].Classification?.Label=="Neutral Merchant" && near[0].Classification?.DetailLabel=="Merchant Ship","airborne caller succeeds after an earlier out-of-range failure and returns updated player-plot identity");
                // ContractValidation accepts plot identity on ReplyReceived and rejects it on non-ReplyReceived outcomes.
                var validFb=new CommandFeedback {SchemaVersion=ProtocolVersion.CandidateV1,SessionId=row.SessionId,SceneGeneration=row.SceneGeneration,
                    ObjectiveGeneration=row.ObjectiveGeneration,ExecutionProfileId=row.ExecutionProfileId,CommandId="radio-ok",ActorId=row.OwnUnits[1].ActorId,
                    Stage=FeedbackStage.Completed,MovementOwner=MovementOwner.Unknown,SimulationSeconds=1001,ReasonCode="radio_batch_processed",
                    RadioIdentifications=near};
                Check(ContractValidation.Feedback(ContractJson.Decode<CommandFeedback>(ContractJson.Encode(validFb)))==null,"reply_received with player-plot identity passes ContractValidation roundtrip");
                var invalidFb=new CommandFeedback {SchemaVersion=ProtocolVersion.CandidateV1,SessionId=row.SessionId,SceneGeneration=row.SceneGeneration,
                    ObjectiveGeneration=row.ObjectiveGeneration,ExecutionProfileId=row.ExecutionProfileId,CommandId="radio-bad",ActorId=row.OwnUnits[1].ActorId,
                    Stage=FeedbackStage.Completed,MovementOwner=MovementOwner.Unknown,SimulationSeconds=1001,ReasonCode="radio_batch_processed",
                    RadioIdentifications=new[]{new RadioIdentificationResult {TrackId="track-7001",Outcome=RadioIdentificationOutcome.NoResponse,Affiliation=ContactAffiliation.Neutral}}};
                Check(ContractValidation.Feedback(invalidFb)=="invalid_radio_batch_result","plot identity is rejected on non-reply_received outcomes");
                row=source.Capture(1002).Observation!;radio.ProjectCapabilities(row);
                Check(row.Contacts[0].Details!.HailAttempted,"in-range hail marks hail_attempted");
                // Deferred ECS plot refresh: broker waits for PollPendingRadio until Identified arrives, or publishes on deadline.
                var target2=new SeaPower.Vessel {Owned=false};target2._ai!.CurrentCompliance=SeaPower.AI.Compliance.Follow;
                var contact2=new SeaPower.Vehicle {Id=7002,Table=side.PlottingTable,ReportingSide=side,AllowExecutionTargetRead=true,ExecutionTarget=target2};
                side.PlottingTable.Vehicles.Add(contact2);
                SeaPower.RadioFixture.OnReveal=null; // Simulate ECS fusion occurring on a subsequent frame, not synchronously.
                row=source.Capture(1003).Observation!;nav.ProjectCapabilities(row);radio.ProjectCapabilities(row);
                var deferBroker=new SurfaceCommandBroker(nav,radio:radio) {DeferRadioPlotMs=500};deferBroker.Retain(row,1003);
                var deferCmd=SurfaceCommandBrokerChecks.Command(row,"defer-hail");deferCmd.Kind=CommandKind.RadioIdentify;deferCmd.ActorId=row.OwnUnits[1].ActorId;
                deferCmd.Waypoints=null;deferCmd.NavigationPolicy=NavigationPolicy.Unspecified;deferCmd.TrackIds=new[]{"track-7002"};
                Check(deferBroker.Submit(ContractJson.Encode(deferCmd),1004).Stage==FeedbackStage.Queued && deferBroker.ApplyNext(1005),"deferred radio hail applied");
                Check(deferBroker.HasPendingRadio && !deferBroker.TryTakeFeedback(out _),"receipt deferred while waiting for ECS plot fusion");
                Check(!deferBroker.PollPendingRadio(1050) && deferBroker.HasPendingRadio,"still pending before plot updates or deadline");
                contact2.ReportedRelation=SeaPower.RelationsState.Neutral;contact2.Identified.Value=true;contact2.CachedClass=new SeaPower.SourcedProperty<string>("merchant_code");
                Check(deferBroker.PollPendingRadio(1100) && !deferBroker.HasPendingRadio && deferBroker.TryTakeFeedback(out var deferFb) &&
                    deferFb!.RadioIdentifications![0].Outcome==RadioIdentificationOutcome.ReplyReceived &&
                    deferFb.RadioIdentifications[0].Affiliation==ContactAffiliation.Neutral &&
                    deferFb.RadioIdentifications[0].Identification==ContactIdentification.Identified &&
                    deferFb.RadioIdentifications[0].Classification?.Label=="Neutral Merchant","PollPendingRadio publishes receipt with fused plot identity once Identified");
            }
            Console.WriteLine("Radio-identification checks passed (authored native doubles; no game/hail/model).");
        }
    }
}

namespace SeaPower
{
    public static class RadioFixture
    {
        public static bool Los=true,ThrowAfterReveal;public static float Distance=100;public static int Reads;
        public static List<(ObjectBase,ObjectBase)> Reveals=new List<(ObjectBase,ObjectBase)>();
        public static Action<ObjectBase,ObjectBase>? OnReveal;
        public static void Reset() {Los=true;ThrowAfterReveal=false;Distance=100;Reads=0;Reveals.Clear();OnReveal=null;}
    }
    public sealed class AI
    {
        public enum Compliance {Ignore=1,Refuse=2,Follow=3}
        private Compliance response=Compliance.Follow;
        public Compliance CurrentCompliance {get {RadioFixture.Reads++;return response;}set {response=value;}}
    }
    public sealed class Biologic : ObjectBase {}
    public struct LineOfSightResult {public bool _los;}
    public static class TerrainManager {public static bool Ready=true;public static bool InstanceExists(bool log)=>Ready;}
    public static class TerrainUtils
    {
        public static Func<GeoPosition,float>? RouteHeight;
        public static float GetHeightAt(GeoPosition point,bool log,bool isCalledFromJob,bool demPeak)=>RouteHeight?.Invoke(point)??-10000f;
        public static LineOfSightResult IsLineOfSightBetween(ObjectBase a,ObjectBase b,float height)=>new LineOfSightResult {_los=RadioFixture.Los};
    }
    public static class RadarCalculator
    {
        public static float GetCommPosition(ObjectBase actor)=>10;
        public static float getRadarHorizon(float a,float b,bool radar,float terrain)=>100;
    }
}

namespace UnityEngine
{
    public sealed class Transform {public Vector3 position {get;set;}=new Vector3();}
}
