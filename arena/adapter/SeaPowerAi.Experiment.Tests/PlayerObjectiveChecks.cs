using System;
using System.Collections;
using System.Reflection;
using SeaPowerAi.Adapter.Core;
using SeaPowerAi.Contracts;

namespace SeaPowerAi.Experiment.Tests
{
    public static class PlayerObjectiveChecks
    {
        private static int assertions;
        private static void Check(bool value,string name) {assertions++;if (!value) throw new Exception("Player objective invariant: "+name);}
        public static void Run()
        {
            SeaPower.Singleton<SeaPower.MissionManager>.Exists=true;SeaPower.MissionManager.Fixture=new SeaPower.MissionManager();
            var manager=SeaPower.MissionManager.Fixture;var visible=new SeaPower.MissionManager.MissionObjective {ShownText="Transit to the released area.",CompleteOnMissionEnd=true};
            var concealed=new SeaPower.MissionManager.MissionObjective {Hidden=true,ShownText="authored hidden future objective poison"};
            manager.Objectives.Add(visible);manager.Objectives.Add(concealed);
            var source=new PlayerMissionObjectivesReader(Assembly.GetExecutingAssembly());var first=source.Capture();
            Check(first.Objectives.Known && first.Objectives.Entries.Length==1 && concealed.TextReads==0 && concealed.StatusReads==0,
                "UI hidden gate precedes all hidden text/status/ID/default reads");
            var goal=first.Objectives.Entries[0];string id=goal.ObjectiveId;
            Check(goal.State==PlayerObjectiveState.Active && visible.CompleteOnMissionEnd,"Complete-on-end default is not actual Completed state");
            Check(source.Capture().Generation==first.Generation,"unchanged UI projection does not churn objective generation");
            visible.Completed=true;var completed=source.Capture();
            Check(completed.Generation==first.Generation+1 && completed.Objectives.Entries[0].State==PlayerObjectiveState.Completed && completed.Objectives.Entries[0].ObjectiveId==id,
                "direct native field change observed without relying on PropertyChanged; identity remains stable");
            visible.Failed=true;visible.Canceled=true;var canceled=source.Capture();
            Check(canceled.Objectives.Entries[0].State==PlayerObjectiveState.Cancelled,"UI cancellation precedence is not mislabeled Completed/Failed");
            visible.Canceled=false;visible.Completed=false;
            Check(source.Capture().Objectives.Entries[0].State==PlayerObjectiveState.Failed,"native -1 maps to explicit Failed");
            visible.ShownText="Updated released orders.";var updated=source.Capture();
            Check(updated.Objectives.Entries[0].ObjectiveId==id && updated.Generation>completed.Generation,"released text edits advance generation without replacing unrelated identity");
            concealed.Hidden=false;concealed.ShownText="Newly released objective.";
            Check(source.Capture().Objectives.Entries.Length==2,"unhidden text admitted only after UI release");
            visible.Hidden=true;var hidden=source.Capture();
            Check(hidden.Objectives.Entries.Length==1 && hidden.Objectives.Entries[0].ObjectiveId!=id,"rehidden goal removed rather than leaked as current intent");
            visible.Hidden=false;var shownAgain=source.Capture();
            Check(shownAgain.Objectives.Entries[0].ObjectiveId!=id,"hidden-era identity not silently reused when goal is released again");
            Check(ContractValidation.Objectives(ContractJson.Decode<PlayerObjectives>(ContractJson.Encode(shownAgain.Objectives)))==null,"bounded visible objectives contract round trip");
            visible.ShownText=new string('x',127)+"\U0001f6a2"+new string('y',140);
            var unicode=source.Capture();
            Check(unicode.Objectives.Known && unicode.Objectives.Entries[0].TextChunks[0].Length==127 && string.Concat(unicode.Objectives.Entries[0].TextChunks)==visible.ShownText,
                "text chunks preserve complete Unicode without splitting surrogate pairs");
            visible.ShownText="Released\nmultiline\tobjective";
            Check(ContractValidation.Objectives(source.Capture().Objectives)==null,"UI newline/tab text preserved as data");
            visible.ShownText="bad\0text";Check(!source.Capture().Objectives.Known,"control-poison text unknown, never silently sanitized into different intent");
            visible.ShownText=new string('x',2049);Check(!source.Capture().Objectives.Known,"oversized text is explicit unknown, not a secretly truncated complete objective");
            visible.ShownText="Valid again";var recovered=source.Capture();
            Check(recovered.Objectives.Known,"projection can recover from a local optional text-budget failure");
            SeaPower.Singleton<SeaPower.MissionManager>.Exists=false;var absent=source.Capture();
            Check(!absent.Objectives.Known && absent.Objectives.Entries.Length==0,"missing singleton not created or called known-empty");
            Check(source.Capture().Generation==absent.Generation,"repeated unavailable state is stable");
            SeaPower.Singleton<SeaPower.MissionManager>.Exists=true;manager.Objectives=new CountOnly(129);
            Check(source.Capture().Objectives.ReasonCode=="objective_record_limit","native count checked before enumeration");
            manager.Objectives=new ArrayList();
            for (int i=0;i<33;i++) manager.Objectives.Add(new SeaPower.MissionManager.MissionObjective {ShownText="Released "+i});
            Check(!source.Capture().Objectives.Known,"visible objective count overflows to unknown, never partial known list");
            manager.Objectives.Clear();
            for (int i=0;i<5;i++) manager.Objectives.Add(new SeaPower.MissionManager.MissionObjective {ShownText=new string('x',2048)});
            Check(!source.Capture().Objectives.Known,"aggregate objective text work/payload bounded");
            manager.Objectives.Clear();Check(source.Capture().Objectives.Known,"known-empty UI objective list remains distinct from missing manager");
            source.Reset();Check(source.Capture().Generation==1,"trusted scene reset begins a new objective generation within new scene scope");
            var invalid=new PlayerObjectives {Known=false,ReasonCode="not_captured",Entries=new[] {goal}};
            Check(ContractValidation.Objectives(invalid)!=null,"unknown cannot carry stale/current objective entries");
            var world=PlayerObservationChecks.World();world._taskforceUnits.Clear();var ship=new SeaPower.Vessel();world._taskforceUnits.Add(ship);
            SeaPower.Singleton<SeaPower.MissionManager>.Exists=true;SeaPower.MissionManager.Fixture=new SeaPower.MissionManager();
            var liveGoal=new SeaPower.MissionManager.MissionObjective {ShownText="Keep the current released goal active."};SeaPower.MissionManager.Fixture.Objectives.Add(liveGoal);
            var nativeSource=new NativePlayerObservationSource(Assembly.GetExecutingAssembly(),"authored-objective-integration",allowSurfaceCommands:true,capturePlayerObjectives:true);
            var capture=nativeSource.Capture(1000);var navigator=new NativeSurfaceNavigation(Assembly.GetExecutingAssembly(),nativeSource,requireExplicitSelection:true);
            navigator.TrySelectActor(capture.SceneGeneration,capture.Observation!.OwnUnits[0].ActorId,out _);capture=nativeSource.Capture(1001);navigator.ProjectCapabilities(capture.Observation!);
            var initial=capture.Observation!;
            Check(initial.ObjectiveGeneration==1 && initial.PlayerObjectives!.Known &&
                Array.Exists(capture.Profile!.NativeSettings,s=>s.Code=="player_objectives_ui" && s.Known && s.Value==PlayerMissionObjectivesReader.CapabilityCode) &&
                ContractValidation.Observation(ContractJson.Decode<ObservationEnvelope>(ContractJson.Encode(initial)),true)==null,"explicit objective feature integrates fixed DTO/profile/positive objective generation");
            var broker=new SurfaceCommandBroker(navigator);broker.Retain(initial,1001);
            var command=new CommandEnvelope {SchemaVersion=1,SessionId=initial.SessionId,SceneGeneration=initial.SceneGeneration,ObjectiveGeneration=initial.ObjectiveGeneration,
                ExecutionProfileId=initial.ExecutionProfileId,CommandId="objective-bound-request",ActorId=initial.OwnUnits[0].ActorId,SourceSnapshotSequence=initial.SnapshotSequence,
                MaxSnapshotWallAgeMs=10000,ValidUntilSimulationSeconds=initial.SimulationSeconds+10,Kind=CommandKind.Navigate,NavigationPolicy=NavigationPolicy.AllowNativeTacticalDeviations,
                Waypoints=new[] {new GeoPoint {LatitudeDegrees=30.01,LongitudeDegrees=40.02}}};
            Check(broker.Submit(ContractJson.Encode(command),1002).Stage==FeedbackStage.Queued,"current released-goal generation can queue a mechanically supported task");
            liveGoal.Completed=true; // No new observation/event: application boundary must read current UI state.
            Check(broker.ApplyNext(1003) && broker.TryTakeFeedback(out var staleGoal) && staleGoal!.Stage==FeedbackStage.Rejected && ship._userRoot.AddCalls==0,
                "direct goal mutation after worker admission is caught at the fresh main-thread boundary");
            capture=nativeSource.Capture(1004);navigator.ProjectCapabilities(capture.Observation!);var latest=capture.Observation!;
            Check(latest.ObjectiveGeneration==2 && latest.SceneGeneration==initial.SceneGeneration && latest.ExecutionProfileId==initial.ExecutionProfileId &&
                latest.OwnUnits[0].ActorId==initial.OwnUnits[0].ActorId && latest.PlayerObjectives!.Entries[0].State==PlayerObjectiveState.Completed,
                "goal revision does not reset unrelated scene/profile/actor identities");
            broker.Retain(latest,1004);command.ObjectiveGeneration=latest.ObjectiveGeneration;command.SourceSnapshotSequence=latest.SnapshotSequence;
            Check(broker.Submit(ContractJson.Encode(command),1005).ReasonCode=="command_id_conflict" && !broker.ApplyNext(1006),
                "objective revisions preserve idempotency history rather than permitting old-ID reissue");
            foreach(bool victory in new[]{true,false}){
                SeaPower.SaveLoadManager.IsSavingAllowed=true;liveGoal.Completed=false;liveGoal.Failed=false;
                var companion=new NativePlayerObservationSource(Assembly.GetExecutingAssembly(),"continue",allowSurfaceCommands:true,capturePlayerObjectives:true,
                    companionIdentity:new CompanionMatchIdentity(),surfaceEngagementMode:NativeSurfaceEngagement.PlatformMode);
                var opening=companion.Capture().Observation!;var nav=new NativeSurfaceNavigation(Assembly.GetExecutingAssembly(),companion,true);
                Check(nav.TrySelectOwnedPlatform(opening,(_,_)=>true),"attached to loaded scenario");
                liveGoal.Completed=victory;liveGoal.Failed=!victory;SeaPower.GameTime.Paused=true;SeaPower.SaveLoadManager.IsSavingAllowed=false;
                var scored=companion.Capture().Observation!;Check(scored.SimulationRate==0 && scored.SceneGeneration==opening.SceneGeneration &&
                    scored.PlayerObjectives!.Entries[0].State==(victory?PlayerObjectiveState.Completed:PlayerObjectiveState.Failed),"result dialog stays on the same scene");
                SeaPower.GameTime.Paused=false;var continued=companion.Capture().Observation!;nav.ProjectCapabilities(continued);
                Check(continued.SessionId==opening.SessionId&&continued.OwnUnits[0].ActorId==opening.OwnUnits[0].ActorId&&continued.OwnUnits[0].Navigation.Availability==Availability.Eligible,"Continue retains identities and command authority");
                Check(companion.Invalidate("scene_changed").SceneGeneration>opening.SceneGeneration&&companion.Capture().State==CaptureState.Waiting,"unload clears the attached session");
            }
            SeaPower.SaveLoadManager.IsSavingAllowed=true;
            Console.WriteLine("Player-objective invariants passed: "+assertions+" (authored hidden-text/default-status poison; no game/model).");
        }
        private sealed class CountOnly : IList
        {
            public CountOnly(int count) {Count=count;}public int Count {get;}
            public object? this[int index] {get=>throw new Exception("must not enumerate over bound");set=>throw new NotSupportedException();}
            public bool IsReadOnly=>false;public bool IsFixedSize=>false;public bool IsSynchronized=>false;public object SyncRoot=>this;
            public IEnumerator GetEnumerator()=>throw new Exception("must not enumerate over bound");
            public int Add(object? value)=>throw new NotSupportedException();public void Clear()=>throw new NotSupportedException();public bool Contains(object? value)=>false;public int IndexOf(object? value)=>-1;
            public void Insert(int index,object? value)=>throw new NotSupportedException();public void Remove(object? value)=>throw new NotSupportedException();public void RemoveAt(int index)=>throw new NotSupportedException();public void CopyTo(Array array,int index)=>throw new NotSupportedException();
        }
    }
}

namespace SeaPower
{
    public sealed class MissionManager
    {
        public static MissionManager Fixture=new MissionManager();
        public IList Objectives {get;set;}=new ArrayList();
        public IList OnMapAreas {get;set;}=new ArrayList();
        public IList OnMapPoints {get;set;}=new ArrayList();
        public object _triggers=>throw new Exception("future trigger store must not be read");
        public sealed class MissionObjective
        {
            public bool Hidden,Completed,Failed,Canceled,CompleteOnMissionEnd,FailOnMissionEnd;
            public string ShownText="";
            public int TextReads,StatusReads;
            public bool IsHidden=>Hidden;
            public string Text {get {TextReads++;if (Hidden) throw new Exception("hidden objective text");return ShownText;}}
            public int Status {get {StatusReads++;if (Hidden) throw new Exception("hidden objective status");return Canceled ? 2 : Completed ? 1 : Failed ? -1 : 0;}}
            public object _id=>throw new Exception("native objective IDs must not leak");
            public object _completedScore=>throw new Exception("hidden score weights must not leak");
        }
    }
}
