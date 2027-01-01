using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using System.Text;
using System.Threading;
using SeaPowerAi.Adapter.Core;
using SeaPowerAi.Contracts;

namespace SeaPowerAi.Experiment.Tests
{
    public static class PlayerObservationChecks
    {
        private static int assertions;
        private static void Check(bool value,string name) {assertions++;if (!value) throw new Exception("Player observation invariant: "+name);}
        private static NativePlayerObservationSource Source() => new NativePlayerObservationSource(Assembly.GetExecutingAssembly(),"authored-session");
        internal static SeaPower.Taskforce World()
        {
            var side=new SeaPower.Taskforce();side.PlottingTable.ReportingSide=side;
            side._taskforceUnits.Add(new SeaPower.Submarine());
            side.PlottingTable.Vehicles.Add(new SeaPower.Vehicle {Table=side.PlottingTable,ReportingSide=side});
            SeaPower.Globals._playerTaskforce=side;SeaPower.Globals._enemyTaskforce=null;SeaPower.SaveLoadManager.IsSavingAllowed=true;
            SeaPower.GameTime.missionElapsedTime=30;SeaPower.GameTime.simulationTick=300;SeaPower.GameTime.TimeCompression=1;SeaPower.GameTime.Paused=false;
            SeaPower.GameTime.missionSessionTime=30;
            SeaPower.Globals.AllowControlOfEnemyUnits.Value=false;SeaPower.Globals.useExperimentalAircraftAI=false;
            SeaPower.Globals.useAdvancedEvasion=true;SeaPower.Globals._testIsUnitDefenseActive=true;SeaPower.DM._subAIAppliesToPlayer=false;SeaPower.DM_TestTools._aircraftAIWorksForPlayer=true;
            SeaPower.Vehicle.ForbiddenReads=0;SeaPower.Vehicle.ExecutionTargetReads=0;SeaPower.ObjectBase.ForeignPositionReads=0;SeaPower.ObjectBase.ForeignIdentityReads=0;
            SeaPower.Singleton<SeaPower.OptionsManager>.Exists=true;SeaPower.OptionsManager.UseNatoNames=true;SeaPower.IniHandler.CacheVersion=0;
            SeaPower.Singleton<SeaPower.UnitMetadataProvider>.Exists=true;SeaPower.UnitMetadataProvider.Fixture._dataCacheVersion=0;
            SeaPower.UnitMetadataProvider.Cache.Clear();SeaPower.UnitMetadataProvider.LookupCount=0;
            Unity.Entities.World.DefaultGameObjectInjectionWorld=new Unity.Entities.World();
            SeaPower.Epoch.LiveOffset=0;SeaPower.VehicleAgeOut.Dilation=1;
            SeaPower.SharedSensorPicture.Report=null;SeaPower.SharedSensorPicture.ThrowOnRead=false;
            return side;
        }
        private static void Fault(Action<SeaPower.Taskforce> change,string label)
        {
            var side=World();var source=Source();var before=source.Capture();change(side);
            var after=source.Capture();
            Check(after.State==CaptureState.Fault && after.Observation==null && after.Profile==null && after.SceneGeneration>before.SceneGeneration,label);
        }
        private static void CompanionReconnect()
        {
            var side=World();var second=new SeaPower.Vessel();side._taskforceUnits.Add(second);
            var identity=new CompanionMatchIdentity();
            NativePlayerObservationSource Connect(string wire)=>new NativePlayerObservationSource(Assembly.GetExecutingAssembly(),wire,companionIdentity:identity);
            string Match(PlayerCapture capture)=>Array.Find(capture.Profile!.NativeSettings,s=>s.Code=="companion_match_id")!.Value!;
            var first=Connect("link-a").Capture();var before=first.Observation!;
            side._taskforceUnits.RemoveAt(0);side._taskforceUnits.Add(new SeaPower.Submarine());
            var nextSource=Connect("link-b");var next=nextSource.Capture();var after=next.Observation!;
            Check(Match(first)==Match(next) && after.SnapshotSequence>before.SnapshotSequence && after.SessionId!=before.SessionId && after.ExecutionProfileId!=before.ExecutionProfileId,"same running mission survives a fresh wire link without restoring old command authority");
            Check(after.OwnUnits[0].ActorId==before.OwnUnits[1].ActorId && after.OwnUnits[1].ActorId!=before.OwnUnits[0].ActorId,"reordered and replaced unit references do not inherit another assignment");
            SeaPower.GameTime.missionElapsedTime=1;Check(Match(nextSource.Capture())!=Match(first),"rewind starts a new companion match");
            var newSide=World();Check(!ReferenceEquals(side,newSide) && Match(Connect("link-c").Capture())!=Match(first),"reloading the same scenario does not resume its old match");
        }
        private static void MissionClock()
        {
            World();var source=new NativePlayerObservationSource(Assembly.GetExecutingAssembly(),"clock-link",companionIdentity:new CompanionMatchIdentity());
            Check(source.Capture().Observation!.MissionClock==null,"absent environment leaves the display clock unknown");
            SeaPower.Singleton<SeaPower.Environment>._instance=new SeaPower.Environment {DateTime=new DateTime(1987,4,30,22,10,30),
                Seconds=30.25f,TimeZoneAdjustedHour=1,TimeZoneAdjustedDay=1};
            try
            {
                SeaPower.GameTime.missionElapsedTime=30.25;
                var row=ContractJson.Decode<ObservationEnvelope>(ContractJson.Encode(source.Capture().Observation!));
                Check(row.MissionClock?.ZuluAtZeroSeconds==new DateTimeOffset(1987,4,30,22,10,0,TimeSpan.Zero).ToUnixTimeSeconds() &&
                    row.MissionClock.LocalOffsetHours==3,"scenario clock keeps its Zulu origin and native offset across midnight and on the wire");
            }
            finally {SeaPower.Singleton<SeaPower.Environment>._instance=null;}
        }
        private static void OpposingSide()
        {
            var human=World();var own=(SeaPower.ObjectBase)human._taskforceUnits[0]!;own._taskforce=human;
            var enemy=new SeaPower.Taskforce {Side=3};enemy.PlottingTable.ReportingSide=enemy;
            var ship=new SeaPower.Vessel {Owned=false,AllowNonPlayerRead=true,_taskforce=enemy,Position=new SeaPower.GeoPosition(31,41)};
            enemy._taskforceUnits.Add(own); // Deliberately stale foreign entry must not grant authority.
            enemy._taskforceUnits.Add(ship);human._taskforceUnits.Add(ship);
            enemy.PlottingTable.Vehicles.Add(new SeaPower.Vehicle {Table=enemy.PlottingTable,ReportingSide=enemy,CachedPosition=(new SeaPower.GeoPosition(46,56),0,0)});
            SeaPower.Globals._enemyTaskforce=enemy;
            var red=new NativePlayerObservationSource(Assembly.GetExecutingAssembly(),"opponent-link",allowSurfaceCommands:true,
                capturePlayerObjectives:true,captureMissionBriefing:true,enableRadioIdentification:true,opposing:true);
            var blue=Source();var r=red.Capture();var b=blue.Capture();
            Check(r.Profile!.Role==ControlRole.Adversary&&b.Profile!.Role==ControlRole.PlayerBenchmark&&r.Profile.ControlledSideId!=b.Profile.ControlledSideId,
                "running sides have distinct game-attested roles and profiles");
            Check(r.Observation!.OwnUnits.Length==1&&b.Observation!.OwnUnits.Length==1&&r.Observation.OwnUnits[0].Position!.LatitudeDegrees==31&&
                red.CinemaActorId(own)==null&&blue.CinemaActorId(ship)==null,"the enemy admits only its native roster and explicit taskforce membership");
            Check(r.Observation.Contacts[0].TrackId==b.Observation!.Contacts[0].TrackId&&r.Observation.Contacts[0].PositionEstimate!.LatitudeDegrees==46&&
                b.Observation.Contacts[0].PositionEstimate!.LatitudeDegrees==45,"identical track handles stay in their own plotting table");
            Check(r.Observation.PlayerObjectives==null&&r.Observation.MissionBriefing==null&&r.Observation.MissionAreas==null&&r.Observation.MissionReports==null&&
                Array.Find(r.Profile.NativeSettings,s=>s.Code=="radio_identification")==null,"opponent cannot inherit player mission caches or stock radio capability");
            var plane=new SeaPower.Aircraft {Owned=false,AllowNonPlayerRead=true,_taskforce=enemy};
            enemy._taskforceUnits.Add(plane);enemy.PlottingTable.Vehicles.Clear();
            Check(red.Capture().Observation!.Contacts.Length==0,"the opposing receiver can have an empty plot");
            var alerts=new OpponentThreatWarnings(red);var missile=new SeaPower.Missile();var torpedo=new SeaPower.Torpedo();
            Check(!new OpponentThreatWarnings(blue).FirstSelection(own,missile)&&!alerts.FirstSelection(own,missile),
                "only the opponent's native receivers use the extra warning path");
            Check(alerts.FirstSelection(ship,torpedo)&&!alerts.FirstSelection(ship,torpedo)&&alerts.FirstSelection(ship,missile)&&
                alerts.FirstSelection(plane,missile)&&!alerts.FirstSelection(plane,missile)&&alerts.FirstSelection(plane,new SeaPower.Missile()),
                "native selections need no map track and repeat only for a different receiver or weapon");
            Check(!alerts.AcceptGunfire(ship,enemy,false,1)&&!alerts.AcceptGunfire(own,human,false,2)&&!alerts.AcceptGunfire(ship,human,true,3),
                "same-side fire, foreign targets and CIWS against a ship do not consume the under-fire alert");
            Check(alerts.AcceptGunfire(ship,human,false,5)&&!alerts.AcceptGunfire(plane,human,true,34.99)&&
                alerts.AcceptGunfire(plane,human,true,35)&&!alerts.AcceptGunfire(ship,human,false,36),
                "gun and CIWS reports share the opponent's own 30 unscaled second cooldown");
            enemy._taskforceUnits.Remove(plane);
            ship._taskforce=human;
            Check(!alerts.FirstSelection(ship,new SeaPower.Torpedo())&&!alerts.AcceptGunfire(ship,human,false,80),
                "native warnings cannot follow a receiver to the other side");
            Check(red.CinemaActorId(ship)==null&&red.Capture().Observation!.OwnUnits.Length==0,"opponent live admission rejects a transferred unit even before its old roster is repaired");
            SeaPower.Globals._enemyTaskforce=human;
            Check(red.Capture().State==CaptureState.Waiting&&blue.Capture().State==CaptureState.Snapshot,"an invalid enemy side cannot adopt the player plot or halt its capture");
        }
        private static void CaptureFailureDiagnostics()
        {
            var side=World();var identity=new CompanionMatchIdentity();
            var source=new NativePlayerObservationSource(Assembly.GetExecutingAssembly(),"capture-link",companionIdentity:identity);
            var before=source.Capture(1000).Observation!;
            var plot=(SeaPower.Vehicle)side.PlottingTable.Vehicles[0]!;plot.ThrowOnEstimate=true;plot.EstimateError="estimate\r\n"+new string('x',350);
            var failed=source.Capture(2000);var diagnostic=failed.Fault;
            Check(failed.State==CaptureState.Fault && failed.Observation==null && failed.CapturedWallMilliseconds==2000 &&
                diagnostic?.Phase=="contact_geometry" && diagnostic.SubjectId=="track-7001" && diagnostic.ExceptionType=="Exception" &&
                diagnostic.InvariantCode==null && diagnostic.LastSnapshotSequence==before.SnapshotSequence &&
                diagnostic.LocalExceptionMessage=="estimate  "+new string('x',310)+"...",
                "local fault has the stage, admitted track, unwrapped type and bounded single-line message but no snapshot");
            var retry=new CaptureReattachBudget();
            Check(!retry.TryConsume(diagnostic,false,2000) && retry.TryConsume(diagnostic,true,2000) &&
                !retry.TryConsume(diagnostic,true,31999) && retry.TryConsume(diagnostic,true,32000),
                "capture recovery requires confirmed cleanup and one attempt per wall-time window");
            plot.ThrowOnEstimate=false;plot.ReportingSide=new SeaPower.Taskforce();
            var foreign=source.Capture().Fault;
            Check(foreign?.Phase=="plot_admission" && foreign.SubjectId==null && foreign.InvariantCode=="foreign_plot_record" &&
                !retry.TryConsume(foreign,true,62000),"a side-boundary violation is identified without exposing the plot or retrying");
            Check(CaptureReattachBudget.AllowsManual("native_capture_failed",diagnostic,true) &&
                 CaptureReattachBudget.AllowsManual("observation_encoding_failed",null,true) &&
                 !CaptureReattachBudget.AllowsManual("observation_encoding_failed",null,false) &&
                 !CaptureReattachBudget.AllowsManual("native_capture_failed",foreign,true) &&
                 !CaptureReattachBudget.AllowsManual("bridge_worker_fault",null,true),
                 "manual reconnect requires confirmed cleanup and a known read or encoding failure");
        }
        private static void LargeOpposingRoster()
        {
            World();
            var enemy=new SeaPower.Taskforce {Side=3};enemy.PlottingTable.ReportingSide=enemy;
            SeaPower.Globals._enemyTaskforce=enemy;
            var source=new NativePlayerObservationSource(Assembly.GetExecutingAssembly(),"large-opponent",opposing:true);
            SeaPower.Aircraft AddAircraft()
            {
                var plane=new SeaPower.Aircraft {Owned=false,AllowNonPlayerRead=true,_taskforce=enemy};
                enemy._taskforceUnits.Add(plane);
                enemy.PlottingTable.Vehicles.Add(new SeaPower.Vehicle {Table=enemy.PlottingTable,ReportingSide=enemy,_isSelfCached=true,ThrowOnEstimate=true});
                return plane;
            }
            for (int i=0;i<63;i++) AddAircraft();
            const int contactCount=500,unitCount=200;
            for (int i=0;i<contactCount;i++)
                enemy.PlottingTable.Vehicles.Add(new SeaPower.Vehicle {Table=enemy.PlottingTable,ReportingSide=enemy,Id=7001+i});
            var before=source.Capture().Observation!;
            AddAircraft();var newlyAirborne=AddAircraft();
            var after=source.Capture().Observation!;
            Check(after.SceneGeneration==before.SceneGeneration && after.ExecutionProfileId==before.ExecutionProfileId &&
                after.SnapshotSequence==before.SnapshotSequence+1 && after.OwnUnits.Length==65 &&
                after.OwnUnits[0].ActorId==before.OwnUnits[0].ActorId && source.CinemaActorId(newlyAirborne)==after.OwnUnits[64].ActorId,
                "opponent captures and resolves newly present aircraft across the former 64-unit cap without replacing the live profile");
            for (int i=after.OwnUnits.Length;i<unitCount;i++) AddAircraft();
            var capture=source.Capture();
            var full=ContractJson.Decode<ObservationEnvelope>(ContractJson.Encode(capture.Observation!));
            Check(full.OwnUnits.Length==unitCount && full.Contacts.Length==contactCount && ContractValidation.Observation(full,true)==null,
                "the full opponent roster and plot survive capture and codec beyond the old counts");
            enemy._taskforceUnits.RemoveAt(0);
            Check(source.CinemaActorId(newlyAirborne)==after.OwnUnits[64].ActorId,"roster reorder preserves the exact actor before the next capture");
            enemy._taskforceUnits.Remove(newlyAirborne);
            Check(source.CinemaActorId(newlyAirborne)==null,"removal from a large live roster revokes actor lookup before the next capture");
            using var stream=new MemoryStream();
            using var writer=new PlayerCaptureJsonlWriter(stream,NativePlayerObservationSource.SupportedAssemblySha256,
                NativePlayerObservationSource.SupportedModuleVersionId,CaptureProvenance.AuthoredFixture);
            Check(writer.Write(capture),"classification diagnostics beyond the former plot limit do not prevent recording");
        }
        private static void OwnSpeedDuringRecovery()
        {
            var side=World();var helicopter=new SeaPower.Helicopter();side._taskforceUnits.Add(helicopter);
            var source=Source();var before=source.Capture().Observation!;
            string actor=before.OwnUnits[1].ActorId;
            helicopter._velocityInKnots=-3.5f;
            var backing=source.Capture();
            var row=ContractJson.Decode<ObservationEnvelope>(ContractJson.Encode(backing.Observation!));
            Check(backing.State==CaptureState.Snapshot && ContractValidation.Observation(row,true)==null && row.SceneGeneration==before.SceneGeneration &&
                row.ExecutionProfileId==before.ExecutionProfileId && row.SnapshotSequence==before.SnapshotSequence+1 && row.OwnUnits[1].ActorId==actor &&
                row.OwnUnits[1].SpeedKnots==3.5 && row.Contacts.Length==before.Contacts.Length,
                "signed helicopter motion reports a speed magnitude without disconnecting or losing the picture");
            helicopter._velocityInKnots=float.NaN;
            row=source.Capture().Observation!;
            Check(ContractValidation.Observation(row,true)==null && row.OwnUnits[1].SpeedKnots==null && row.OwnUnits[0].SpeedKnots==12,
                "a nonfinite reading leaves just that unit's speed unknown");
            helicopter._velocityInKnots=0;
            Check(source.Capture().Observation!.OwnUnits[1].SpeedKnots==0,"an observed stop is distinct from unknown speed");
        }
        public static void Run()
        {
            CompanionReconnect();
            OpposingSide();
            LargeOpposingRoster();
            MissionClock();
            CaptureFailureDiagnostics();
            OwnSpeedDuringRecovery();
            var side=World();var source=Source();var result=source.Capture();var observation=result.Observation!;
            Check(result.State==CaptureState.Snapshot && ContractValidation.Observation(observation,true)==null,"sanitized snapshot validates");
            Check(ContractValidation.Profile(result.Profile)==null,"resolved read-only profile validates");
            Check(observation.OwnUnits.Length==1 && observation.OwnUnits[0].Kind==UnitKind.Submarine,"own registry only");
            Check(observation.OwnUnits[0].Identity!.DisplayName=="Authored own unit" && observation.OwnUnits[0].Identity!.ClassLabel=="Authored own class","cached owned labels bind mission names to opaque actors without a UI object");
            Check(observation.Contacts.Length==1 && observation.Contacts[0].TrackId=="track-7001","plot track namespace, not true enemy IDs");
            Check(observation.Contacts[0].PositionEstimate!.LatitudeDegrees==45,"cached plot estimate, not the underlying object's pose");
            Check(observation.Contacts[0].AgeSimulationSeconds==null && observation.Contacts[0].UncertaintyRadiusNauticalMiles==null,
                "UI refresh time and missing covariance never become fresh/exact fixes");
            Check(observation.Contacts[0].Affiliation==ContactAffiliation.Unknown && observation.Contacts[0].AffiliationBasis==AffiliationBasis.Unknown,
                "unmapped affiliation remains unknown");
            Check(observation.OwnUnits[0].Navigation.Reason==CapabilityReason.BackendNotImplemented &&
                observation.OwnUnits[0].MovementOwner==MovementOwner.Unknown && observation.OwnUnits[0].FormationControl==FormationControl.Unknown,
                "unimplemented actions/controllers/formation do not acquire authority");
            Check(observation.OwnUnits[0].OwnedTasksKnown && observation.OwnUnits[0].OwnedTasks.Length==0,"read-only plugin owns no command tasks");
            Check(result.Profile!.AutomaticBehaviors.Length==0 && !SeaPower.DM._subAIAppliesToPlayer,"no native automation claim or flag enablement");
            Check(result.Profile.NativeSettings[5].Known==false,"unmapped normal option is explicitly unknown");
            Check(Source().Capture().Profile!.ProfileId!=result.Profile.ProfileId,"profile IDs cannot alias changed settings across producer runs");
            var named=(SeaPower.ObjectBase)side._taskforceUnits[0]!;named.IdentityName.Value="艦 Alpha";named.IdentityClass=null;
            var renamed=source.Capture();
            Check(renamed.Observation!.OwnUnits[0].ActorId==observation.OwnUnits[0].ActorId && renamed.Profile!.ProfileId==result.Profile.ProfileId &&
                renamed.Observation.OwnUnits[0].Identity!.DisplayName=="艦 Alpha" && renamed.Observation.OwnUnits[0].Identity!.ClassLabel==null,
                "renamed owned label and unknown class preserve opaque actor/profile identity");
            named.IdentityName.Value=new string('x',129);named.IdentityClass="bad\nlabel";
            var unknownIdentity=source.Capture().Observation!.OwnUnits[0].Identity!;
            Check(unknownIdentity.DisplayName==null && unknownIdentity.ClassLabel==null,"unusable labels become unknown, never truncated IDs or snapshot failure");
            var next=source.Capture();
            Check(next.Observation!.OwnUnits[0].ActorId==observation.OwnUnits[0].ActorId && next.Observation.SnapshotSequence>observation.SnapshotSequence,"stable actor IDs and monotonic snapshots");
            var unit=(SeaPower.ObjectBase)side._taskforceUnits[0]!;unit.Position=new SeaPower.GeoPosition(99,99);
            ((SeaPower.Vehicle)side.PlottingTable.Vehicles[0]!).CachedPosition=(new SeaPower.GeoPosition(-20,-80),0,0);
            var detached=ContractJson.Decode<ObservationEnvelope>(ContractJson.Encode(observation));
            Check(detached.OwnUnits[0].Position!.LatitudeDegrees==30 && detached.Contacts[0].PositionEstimate!.LatitudeDegrees==45,
                "published DTOs contain no mutable game/Unity references");
            Check(detached.OwnUnits[0].Identity!.DisplayName=="Authored own unit","identity roundtrip is detached from subsequent native renames");

            side=World();source=Source();side._taskforceUnits.Add(new SeaPower.Vessel {Owned=false});
            source.Capture();Check(SeaPower.ObjectBase.ForeignPositionReads==0 && SeaPower.ObjectBase.ForeignIdentityReads==0,"ownership checked before reading own pose or identity labels");
            var track=(SeaPower.Vehicle)side.PlottingTable.Vehicles[0]!;track.BearingFan=new SeaPower.FanDisplay();track.ThrowOnEstimate=true;
            result=source.Capture();
            Check(result.State==CaptureState.Snapshot && result.Observation!.Contacts[0].LocationKind==ContactLocationKind.Unknown &&
                result.Observation.Contacts[0].PositionEstimate==null,"unmapped bearing origin cannot invent position/range/actor");
            track.BearingFan=null;track.Shown=false;
            Check(source.Capture().Observation!.Contacts.Length==0,"native UI-hidden plot entries excluded before estimate access");
            track.Shown=true;track.HasReactiveState=false;
            Check(source.Capture().Observation!.Contacts.Length==0,"non-UI-ready plot entries excluded");
            track.HasReactiveState=true;track._isSelfCached=true;
            Check(source.Capture().Observation!.Contacts.Length==0,"own-side self plot is not an enemy contact");
            Check(SeaPower.Vehicle.ForbiddenReads==0,"no direct target object, true pose/class/side, UI Position or refresh timestamp reads");

            side=World();source=Source();result=source.Capture();var old=result.Observation!;
            SeaPower.GameTime.missionElapsedTime=100;SeaPower.GameTime.simulationTick=1000;source.Capture();
            SeaPower.GameTime.missionElapsedTime=70;SeaPower.GameTime.simulationTick=700;result=source.Capture();
            Check(result.SceneGeneration>old.SceneGeneration && result.Observation!.OwnUnits[0].ActorId!=old.OwnUnits[0].ActorId,
                "rewind compared to last snapshot, not only initial time");
            long generation=result.SceneGeneration;SeaPower.GameTime.simulationTick=1;
            Check(source.Capture().SceneGeneration>generation,"tick reset invalidates even without a simulation-time rewind");
            generation=source.Capture().SceneGeneration;SeaPower.SaveLoadManager.IsSavingAllowed=false;
            var waiting=source.Capture();
            Check(waiting.State==CaptureState.Waiting && waiting.Observation==null && waiting.SceneGeneration>generation,"unload clears own identities and old snapshot");
            Check(source.Capture().SceneGeneration==waiting.SceneGeneration,"waiting does not invent a generation every tick");
            SeaPower.SaveLoadManager.IsSavingAllowed=true;
            Check(source.Capture().SceneGeneration>waiting.SceneGeneration,"reentry creates a fresh scene generation");
            generation=source.Capture().SceneGeneration;side.PlottingTable=new SeaPower.PlottingTable {ReportingSide=side};
            Check(source.Capture().SceneGeneration>generation,"plot replacement invalidates same-side work");
            generation=source.Capture().SceneGeneration;World();
            Check(source.Capture().SceneGeneration>generation,"player-side object replacement invalidates work");
            generation=source.Capture().SceneGeneration;SeaPower.Globals._playerTaskforce!.Side=2;
            result=source.Capture();
            Check(result.SceneGeneration>generation && result.Profile!.ControlledSideId=="side-2","in-place controlled-side identity changes invalidate work");
            var marker=source.Invalidate();Check(marker.State==CaptureState.Waiting && marker.Observation==null,"explicit scene-event invalidation is publishable");

            side=World();source=Source();result=source.Capture();string profile=result.Profile!.ProfileId;
            SeaPower.DM._subAIAppliesToPlayer=true;var changed=source.Capture();
            Check(changed.Profile!.ProfileId!=profile && result.Profile.NativeSettings[0].Value=="false" && changed.Profile.NativeSettings[0].Value=="true",
                "observed setting change creates a new immutable profile, not a silent mutation");
            Check(SeaPower.DM._subAIAppliesToPlayer,"reader preserves externally enabled setting");
            SeaPower.GameTime.Paused=true;SeaPower.GameTime.TimeCompression=10;
            Check(source.Capture().Observation!.SimulationRate==0,"native pause overrides selected compression in reported rate");
            Check(source.SamePausedPicture(),"unchanged paused clock can skip the full capture");
            SeaPower.GameTime.Paused=false;Check(!source.SamePausedPicture(),"resume needs a fresh running snapshot before the next simulation tick");
            SeaPower.GameTime.Paused=true;SeaPower.GameTime.simulationTick++;Check(!source.SamePausedPicture(),"a changed paused tick needs a fresh picture");
            source.Capture();side.PlottingTable=new SeaPower.PlottingTable {ReportingSide=side};Check(!source.SamePausedPicture(),"paused scene replacement must still reach invalidation");

            Fault(s=>SeaPower.Globals.AllowControlOfEnemyUnits.Value=true,"enemy-control debug mode refuses fair capture");
            Fault(s=>s.PlottingTable.ReportingSide=new SeaPower.Taskforce(),"foreign plotting table fails closed");
            Fault(s=>((SeaPower.Vehicle)s.PlottingTable.Vehicles[0]!).ReportingSide=new SeaPower.Taskforce(),"foreign plot record fails closed");
            Fault(s=>((SeaPower.Vehicle)s.PlottingTable.Vehicles[0]!).Table=new SeaPower.PlottingTable(),"record from another plot fails closed");
            Fault(s=>SeaPower.GameTime.missionElapsedTime=double.NaN,"nonfinite clock fails closed");
            Fault(s=>((SeaPower.ObjectBase)s._taskforceUnits[0]!).Position=new SeaPower.GeoPosition(91,0),"invalid own position has no partial snapshot");
            Fault(s=>((SeaPower.Vehicle)s.PlottingTable.Vehicles[0]!).CachedPosition=(new SeaPower.GeoPosition(0,181),0,0),"invalid plot geometry cannot fall back to truth");
            Fault(s=>s.PlottingTable.Vehicles.Add(new SeaPower.Vehicle {Table=s.PlottingTable,ReportingSide=s}),"duplicate plot IDs reject the whole snapshot");
            side=World();source=Source();source.Capture();
            Exception? threadError=null;
            var wrongThread=new Thread(()=>{try {source.Capture();} catch (Exception exception) {threadError=exception;}});
            wrongThread.Start();Check(wrongThread.Join(5000) && threadError is InvalidOperationException,"native capture cannot migrate to worker thread");

            side=World();source=Source();var snapshot=source.Capture();var invalidated=source.Invalidate();
            using (var mailbox=new LatestPlayerCapture())
            {
                Check(mailbox.Take(out var idle,0) && idle==null,"command pump timeout does not close an idle capture mailbox");
                mailbox.Publish(snapshot);mailbox.Publish(invalidated);
                Check(ReferenceEquals(mailbox.Take(),invalidated),"invalidation replaces an obsolete pending snapshot");
                mailbox.Publish(snapshot);mailbox.Publish(invalidated);mailbox.CloseAfterPending();
                Check(ReferenceEquals(mailbox.Take(),invalidated) && mailbox.Take()==null,"bounded final marker drains before completion");
                mailbox.Publish(snapshot);Check(mailbox.Take()==null,"completed mailbox never reopens");
            }
            using (var mailbox=new LatestPlayerCapture())
            using (var entered=new ManualResetEvent(false))
            {
                PlayerCapture? received=snapshot;
                var consumer=new Thread(()=>{entered.Set();received=mailbox.Take();});consumer.Start();entered.WaitOne(5000);
                mailbox.Close();Check(consumer.Join(5000) && received==null,"close wakes an idle blocking worker without polling");
                mailbox.Close();mailbox.CloseAfterPending();
            }
            using (var mailbox=new LatestPlayerCapture())
            using (var entered=new ManualResetEvent(false))
            {
                PlayerCapture? woken=snapshot;bool open=false;
                var consumer=new Thread(()=>{entered.Set();open=mailbox.Take(out woken,5000);});consumer.Start();entered.WaitOne(5000);
                mailbox.Signal();Check(consumer.Join(5000) && open && woken==null,"signal wakes timed wait immediately without a capture");
            }
            var disposed=new LatestPlayerCapture();disposed.Dispose();disposed.Dispose();disposed.Close();disposed.Signal();disposed.Publish(snapshot);
            Check(disposed.Take()==null,"closed/disposed mailbox operations remain terminal");

            World();source=Source();
            using (var stream=new MemoryStream())
            {
                using (var writer=new PlayerCaptureJsonlWriter(stream,NativePlayerObservationSource.SupportedAssemblySha256,NativePlayerObservationSource.SupportedModuleVersionId,CaptureProvenance.AuthoredFixture))
                {
                    Check(writer.Write(source.Capture()) && writer.Write(source.Capture()),"worker export encodes bounded snapshots");
                    SeaPower.Globals.useAdvancedEvasion=false;writer.Write(source.Capture());
                    var unavailable=source.Invalidate();writer.Write(unavailable);writer.Write(unavailable);
                    writer.Complete();writer.Complete();
                }
                string text=Encoding.UTF8.GetString(stream.ToArray());
                Check(text.Split(new[] {"\"profile_id\":"},StringSplitOptions.None).Length==3,"profiles emitted once per immutable revision");
                Check(text.Split(new[] {"scene_invalidated"},StringSplitOptions.None).Length==2,"idle invalidation markers coalesced");
                Check(text.EndsWith("{\"capture_state\":\"stopped\",\"reason_code\":\"stopped\"}\n",StringComparison.Ordinal),"explicit final marker, not fabricated by disposal");
            }
            using (var stream=new MemoryStream())
            {
                using (var writer=new PlayerCaptureJsonlWriter(stream,NativePlayerObservationSource.SupportedAssemblySha256,NativePlayerObservationSource.SupportedModuleVersionId,CaptureProvenance.AuthoredFixture,4096))
                {
                    int count=0;while (writer.Write(source.Capture()) && count<100) count++;
                    Check(count>0 && count<100,"writer stops at byte ceiling without unbounded growth");
                }
                string text=Encoding.UTF8.GetString(stream.ToArray());
                Check(stream.Length<=4096 && text.Contains("\"reason_code\":\"outputlimit\""),"byte limit includes a reserved honest completion marker");
            }
            World();source=Source();
            using (var stream=new MemoryStream())
            {
                using (var writer=new PlayerCaptureJsonlWriter(stream,NativePlayerObservationSource.SupportedAssemblySha256,NativePlayerObservationSource.SupportedModuleVersionId,CaptureProvenance.AuthoredFixture))
                {
                    var invalid=source.Capture();invalid.Observation!.Lane=ObservationLane.Referee;
                    try {writer.Write(invalid);throw new Exception("Expected model-lane refusal");}
                    catch (InvalidDataException) {Check(true,"worker refuses an invalid/privileged DTO before output");}
                }
                Check(!Encoding.UTF8.GetString(stream.ToArray()).Contains("\"capture_state\":\"stopped\""),"disposal after validation failure never claims completion");
            }
            Console.WriteLine("Player-observation invariants passed: "+assertions+" (authored fake native source; no game/model).");
        }
        public static void ExportAuthored(string path)
        {
            World();var source=Source();
            using (var stream=new FileStream(path,FileMode.CreateNew,FileAccess.Write))
            using (var writer=new PlayerCaptureJsonlWriter(stream,NativePlayerObservationSource.SupportedAssemblySha256,
                NativePlayerObservationSource.SupportedModuleVersionId,CaptureProvenance.AuthoredFixture))
            {
                writer.Write(source.Capture());SeaPower.GameTime.missionElapsedTime=31;SeaPower.GameTime.simulationTick=310;
                var vehicle=(SeaPower.Vehicle)SeaPower.Globals._playerTaskforce!.PlottingTable.Vehicles[0]!;
                vehicle.Identified.Value=true;vehicle.CachedClass=new SeaPower.SourcedProperty<string>("authored_private_species_code");
                var metadata=new SeaPower.SimpleObjectParameters();metadata._variants["Default"]=new SeaPower.VariantInfo("Whale");
                SeaPower.UnitMetadataProvider.Cache[("biologic","authored_private_species_code")]=metadata;
                writer.Write(source.Capture());writer.Write(source.Invalidate());writer.Complete();
            }
            Console.WriteLine("Authored observer-format fixture exported; NOT captured game data or native evidence.");
        }
    }
}

// Authored poison-source doubles, not extracted game implementation or captured native data.
namespace SeaPower
{
    public sealed class BoolValue {public bool Value {get;set;}}
    public class Singleton<T> where T : class
    {
        public static T? _instance;
        public static bool Exists=true;
        public static bool InstanceExists(bool log) => log ? throw new Exception("must not enable native debug logging") : Exists;
        public static T Instance => !Exists ? throw new Exception("must not create a singleton") : typeof(T)==typeof(UnitMetadataProvider) ? (T)(object)UnitMetadataProvider.Fixture :
            typeof(T)==typeof(MissionManager) ? (T)(object)MissionManager.Fixture : typeof(T)==typeof(EventLog) ? (T)(object)EventLog.Fixture :
            typeof(T)==typeof(SceneCreator) ? (T)(object)SceneCreator.Fixture : typeof(T)==typeof(LanguageResourceHandler) ? (T)(object)LanguageResourceHandler.Fixture :
            typeof(T)==typeof(EncyclopedicDataManager) ? (T)(object)EncyclopedicDataManager.Fixture :
            typeof(T)==typeof(SensorMetadataProvider) ? (T)(object)SensorMetadataProvider.Fixture : throw new Exception("must not create a singleton");
    }
    public enum FlightDeckTimingsMode {Cheater,Arcade,Realistic}
    public sealed class OptionsManager
    {
        public FlightDeckTimingsMode FlightDeckTimingsMode {get;set;}
        public static bool UseNatoNames=true;
        public static bool NatoUnitNamesEnabled => Singleton<OptionsManager>.Exists ? UseNatoNames : throw new Exception("must not create options");
    }
    public sealed class IniHandler
    {
        public static int CacheVersion {get;set;}
        internal static readonly System.Collections.Concurrent.ConcurrentDictionary<string,System.Collections.Generic.Dictionary<string,System.Collections.Generic.Dictionary<string,string>>> _cache=
            new System.Collections.Concurrent.ConcurrentDictionary<string,System.Collections.Generic.Dictionary<string,System.Collections.Generic.Dictionary<string,string>>>();
        public System.Collections.Generic.Dictionary<(string,string),string> Values=new System.Collections.Generic.Dictionary<(string,string),string>();
        public string readValue(string section,string key,string fallback,bool performLogging)
        {if (performLogging) throw new Exception("capture must not emit native INI logs");return Values.TryGetValue((section,key),out var value) ? value : fallback;}
    }
    public readonly struct SourcedProperty<T>
    {
        private readonly T value;private readonly bool released;
        public SourcedProperty(T value,bool released=true) {this.value=value;this.released=released;}
        public T Value => released ? value : throw new Exception("unidentified class value must not be read");
        internal T UnsafeAuthoredFixtureValue=>value;
        public object Source => throw new Exception("raw sensor/true target must not be read");
    }
    public readonly struct VariantInfo
    {
        public VariantInfo(string nativeName,string natoName="",string detail="") {NativeName=nativeName;NatoName=natoName;DefaultName=detail;}
        public string NativeName {get;}public string NatoName {get;}
        public string DefaultName {get;}
        public string ClassName => OptionsManager.NatoUnitNamesEnabled && NatoName.Length!=0 ? NatoName : NativeName;
    }
    public sealed class SimpleObjectParameters
    {
        public IDictionary _variants=new System.Collections.Generic.Dictionary<string,VariantInfo>();
        public object _objectType => throw new Exception("hidden catalog attributes must not be read");
        public IDictionary? _loadouts;
        public object? _sensorData;
        public int _taskForceCost;
    }
    public sealed class UnitMetadataProvider
    {
        public static readonly UnitMetadataProvider Fixture=new UnitMetadataProvider();
        public int _dataCacheVersion=0;
        private readonly System.Collections.Generic.Dictionary<(string,string),(int,SimpleObjectParameters)> data=new System.Collections.Generic.Dictionary<(string,string),(int,SimpleObjectParameters)>();
        public System.Collections.Generic.Dictionary<(string,string),(int,SimpleObjectParameters)> UnitData
        {
            get {data.Clear();foreach (var entry in Cache) data[entry.Key]=(0,entry.Value);return data;}
        }
        public static readonly System.Collections.Generic.Dictionary<(string,string),SimpleObjectParameters> Cache=new System.Collections.Generic.Dictionary<(string,string),SimpleObjectParameters>();
        public static int LookupCount=0;
        public static SimpleObjectParameters? FindCached(string folder,string code)
        {LookupCount++;return Cache.TryGetValue((folder,code),out var value) ? value : null;}
    }
    public static class Globals
    {
        public static readonly System.Collections.Generic.Dictionary<FlightDeckTimingsMode,float> _multipliers=new()
            {{FlightDeckTimingsMode.Arcade,2f},{FlightDeckTimingsMode.Realistic,1f}};
        public static Taskforce? _playerTaskforce=null,_enemyTaskforce=null;
        public static string currentMissionFilePath {get;set;}="";
        public static BoolValue AllowControlOfEnemyUnits {get;}=new BoolValue();
        public static bool useExperimentalAircraftAI=false,useAdvancedEvasion=true;
        public static bool _testIsUnitDefenseActive=true;
        public static UnityEngine.Vector2 _currentCenterTile;
        public static object AllObjects=>throw new Exception("global registry must never be scanned");
    }
    public static class DM {public static bool _subAIAppliesToPlayer=false;}
    public static class DM_TestTools {public static bool _aircraftAIWorksForPlayer=true,_allowAircraftReadyUpTime=true;}
    public static class SaveLoadManager {public static bool IsSavingAllowed {get;set;}}
    public static class GameTime
    {
        public static double missionElapsedTime {get;set;}
        public static long simulationTick {get;set;}
        public static float TimeCompression {get;set;}
        public static bool Paused {get;set;}
        public static float missionSessionTime=0;
        public static bool IsPaused()=>Paused;
    }
    public sealed class Environment
    {
        public DateTime DateTime {get;set;}
        public float Seconds {get;set;}
        public int TimeZoneAdjustedHour {get;set;}
        public int TimeZoneAdjustedDay {get;set;}
    }
    public sealed class Taskforce
    {
        public int Side {get;set;}=1;
        public Unity.Entities.Entity Entity {get;}=new Unity.Entities.Entity(10);
        public IList _taskforceUnits=new ArrayList();
        public IList _taskforceWeapons=new ArrayList();
        public IList _patrolZones=new ArrayList();
        public PlottingTable PlottingTable=new PlottingTable();
    }
    public sealed class PlottingTable
    {
        public Unity.Entities.Entity Entity {get;}=new Unity.Entities.Entity(20);
        public Taskforce? ReportingSide {get;set;}
        public IList Vehicles {get;set;}=new ArrayList();
    }
    public readonly struct GeoPosition
    {
        public GeoPosition(double latitude,double longitude) {Latitude=latitude;Longitude=longitude;}
        public GeoPosition(double latitude,double longitude,double height) {Latitude=latitude;Longitude=longitude==180 ? -180 : longitude;}
        public GeoPosition(UnityEngine.Vector3 projected):this(projected.z/1600d,projected.x/1600d) {}
        public double Latitude {get;}public double Longitude {get;}
        public UnityEngine.Vector3 ToUnity()=>new UnityEngine.Vector3((float)(Longitude*1600),0,(float)(Latitude*1600));
        public GeoPosition GeoOffsetByDistanceOnHeading(float distance,float bearing)=>new GeoPosition(
            Latitude+distance*Math.Cos(bearing*Math.PI/180)/60,Longitude+distance*Math.Sin(bearing*Math.PI/180)/60);
    }
    public partial class ObjectBase
    {
        public ObjectBase() {_userRoot=new UserRootNode {TargetObject=this};}
        public static int ForeignPositionReads=0,ForeignIdentityReads=0;
        public bool Owned=true,AllowNonPlayerRead;
        public Taskforce? _taskforce;
        public bool IsPlayerObject=>Owned;
        public StringValue IdentityName=new StringValue {Value="Authored own unit"};
        public Unity.Entities.Entity Entity;
        public TacticalDoctrine TacticalDoctrine {get;}=new TacticalDoctrine();
        public BoolValue SprintAndDriftDoctrine {get;}=new BoolValue();
        public BoolValue FighterDoNotEngageAntiShipMissilesDoctrine {get;}=new BoolValue();
        public Vehicle? PublishedVehicle;
        public Vehicle? GetMapVehicle(Taskforce side)=>PublishedVehicle?.ReportingSide==side?PublishedVehicle:null;
        public readonly System.Collections.Generic.List<AlignUnitToTarget> _alignmentTasks=new System.Collections.Generic.List<AlignUnitToTarget>();
        public bool ThrowOnDisplayNameShort;
        public string? DisplayNameShort=>ThrowOnDisplayNameShort?throw new Exception("unreleased observer identity"):IdentityName.Value;
        public string? IdentityClass="Authored own class";
        public StringValue Name {get {if (!Owned&&!AllowNonPlayerRead) {ForeignIdentityReads++;throw new Exception("foreign name");}return IdentityName;}}
        public string? ClassNameShort {get {if (!Owned&&!AllowNonPlayerRead) {ForeignIdentityReads++;throw new Exception("foreign class");}return IdentityClass;}}
        public GeoPosition Position=new GeoPosition(30,40);
        public GeoPosition _geoPosition {get {if (!Owned&&!AllowNonPlayerRead) {ForeignPositionReads++;throw new Exception("foreign pose");}return Position;}}
        public float _velocityInKnots=12;
        public UnityEngine.Vector3 _velocityVecInUnity;
        public virtual float MaxForwardSpeedInKnots=>32;
        public virtual float MaxForwardSpeedSubmergedInKnots=>0;
        public SpeedState Speed {get;}=new SpeedState();
        public int _telegraph=2,_previousTelegraphSetting=2;
        public ObjectBaseParameters VP=>_obp;
        public void setTelegraph(int step) {_telegraph=step;Speed.CommandSpeedInKnots=_obp._telegraphVelocities[step+1];}
        public void RestoreSpeedAfterAlignment() {setTelegraph(_previousTelegraphSetting);}
        public void SetSpeedCommand(ref SpeedRequest request) {Speed.CommandSpeedInKnots=request.Value;}
        public BoolValue Emcon {get;}=new BoolValue();
        public BoolValue CavitationForbidden {get;}=new BoolValue();
        public LoadoutCapabilities _initialLoadoutCapabilities=new LoadoutCapabilities();
        public ReferenceValue<SonobuoyMode> SonoDeployState {get;}=new ReferenceValue<SonobuoyMode>();
        public enum WeaponStatus {Tight,Free,Hold}
        public ReferenceValue<WeaponStatus> WeaponState {get;}=new ReferenceValue<WeaponStatus>();
        public WeaponStatus _weaponStatus;
        public void SetWeaponStatus(WeaponStatus status,bool propagate) {if (propagate) throw new Exception("unexpected group posture");_weaponStatus=status;}
        public void setEMCON(bool active,bool group) {if (group) throw new Exception("foreign group");Emcon.Value=active;}
        public void EnableAirSearchRadars(bool ui,bool group) {foreach (var radar in _obp._airSearchRadars) radar.Enable(ui,group);}
        public void DisableAirSearchRadars(bool group) {foreach (var radar in _obp._airSearchRadars) radar.Disable(group);}
        public void EnableSurfaceSearchRadars(bool ui,bool group) {foreach (var radar in _obp._surfaceSearchRadars) radar.Enable(ui,group);}
        public void DisableSurfaceSearchRadars(bool group) {foreach (var radar in _obp._surfaceSearchRadars) radar.Disable(group);}
        public Func<Torpedo?> ReadTorpedoThreat=static()=>throw new Exception("unexpected torpedo threat read");
        public Torpedo? ThreatingTorpedo=>ReadTorpedoThreat();
        public bool IsControllable {get;set;}=true;
        public bool HasControl {get;set;}=true;
        public AI? _ai=new AI();
        public bool Submerged;
        public bool isUnit()=>!(this is Biologic or WeaponBase);
        public bool isSubmerged()=>Submerged;
        public float VisibleAltitude=>10;
        public UnityEngine.Transform transform {get;}=new UnityEngine.Transform();
        public UnitFormation? Formation {get;set;}
        public bool IsFormationLeader=>ReferenceEquals(Formation?.LeaderStation?.UnitObject,this);
        public bool IsDestroyed {get;set;}
        public bool isAirTarget()=>this is Aircraft or Helicopter or Missile;
        public bool IsLanding {get;set;}
        public string _flightDeckState="";
        public ObjectBase? HomeBase;
        public VirtualAircraftRecovery VirtualRecovery {get;}=new VirtualAircraftRecovery();
        public bool AcceptsAircraft=true;
        public bool CanAcceptAircraft(ObjectBase aircraft,bool a,bool b,bool c)=>AcceptsAircraft && _obp._flightDeck!=null && !ReferenceEquals(aircraft.HomeBase,this);
        public void Rebase(ObjectBase homeBase) {HomeBase=homeBase;}
        public ObjectBase? getHomeBase()=>HomeBase;
        public void setOrder(Order.Type type,ObjectBase? destination,bool display)
        {
            if (display || type is not (Order.Type.ReturnToBase or Order.Type.Refuel or Order.Type.None)) throw new Exception("wrong recovery order");
            CurrentOrder.Value!.OrderType=type;CurrentOrder.Value.Target=destination;
        }
        public bool _playerCommandOverride=false;
        public StateMachine StateMachine {get;}=new StateMachine();
        public ReferenceValue<object> CourseCommand {get;}=new ReferenceValue<object>();
        public UserRootNode _userRoot;
        public GeoPosition? CommandPosition {get;set;}
        public ReferenceValue<Order> CurrentOrder {get;}=new ReferenceValue<Order> {Value=new Order()};
        public System.Collections.Generic.Dictionary<string,Ammunition> AmmunitionNameToAmmunitionDictionary {get;}=new System.Collections.Generic.Dictionary<string,Ammunition>();
        public System.Collections.Generic.Dictionary<string,int> AmmunitionAmountDictionary {get;}=new System.Collections.Generic.Dictionary<string,int>();
        public System.Collections.Generic.Dictionary<string,System.Collections.Generic.List<WeaponSystem>> _ammunitionToWeaponSystemsDictionary {get;}=new System.Collections.Generic.Dictionary<string,System.Collections.Generic.List<WeaponSystem>>();
        public System.Collections.Generic.List<WeaponSystem>? GetWeaponSystemsForAmmunition(string name,bool copy)=>_ammunitionToWeaponSystemsDictionary.TryGetValue(name,out var list)?(copy?new System.Collections.Generic.List<WeaponSystem>(list):list):null;
        public System.Collections.Generic.List<EngageTask> _currentEngageTasks=new System.Collections.Generic.List<EngageTask>();
        public bool ThrowAfterEngagementAdd,EngagementRemoveNoop;
        public int EngagementAddCalls,EngagementRemoveCalls;
        public (bool Report,bool ResetOrder,bool Propagate,bool StopJamming,bool AirFormation,bool ClearAttackTasks)? LastCeaseFire;
        public void CeaseFire(bool report,bool resetOrder,bool propagate,bool stopJamming,bool airFormation,bool clearAttackTasks)
        {
            LastCeaseFire=(report,resetOrder,propagate,stopJamming,airFormation,clearAttackTasks);
            _currentEngageTasks.Clear();
            if(clearAttackTasks)
                for(int i=_userRoot.outConnections.Count-1;i>=0;i--)
                    if(((NodeCanvas.BehaviourTrees.ActionNode)_userRoot.outConnections[i].targetNode).task is AttackAtWaypoint attack)
                        _userRoot.DeleteTask(attack);
        }
        public int? ExecutingEngagementUid;
        public ObjectBaseParameters _obp=new ObjectBaseParameters();
        private bool AnySystemExecutingEngageTask(int uid)=>ExecutingEngagementUid==uid ||
            _obp._gunWeapons.Exists(mount=>mount._executingEngageTask && mount._alignmentUID==uid);
        public int getAmmunitionAmountByName(string name)=>AmmunitionAmountDictionary.TryGetValue(name,out int count) ? count : 0;
        public Ammunition? getAmmunitionByName(string name)=>AmmunitionNameToAmmunitionDictionary.GetValueOrDefault(name);
        public bool RangeCompatible=true;
        public bool DoesAmmoMatchTarget(string name,ObjectBase target,bool allowEmitter)=>getAmmunitionByName(name)!=null&&target.RangeCompatible;
        public struct EngagementRange {public float KinematicRange,SensorRange,TerrainRange,UnscreenedSensorRange;}
        public EngagementRange HoverRange;
        public EngagementRange GetMaxEngagementRanges(ObjectBase target,Ammunition ammo,bool openChannel,bool shortCircuit,bool precise,UnityEngine.Vector3? point)
        {
            if(openChannel||shortCircuit||!precise||point!=null)throw new Exception("not stock contact hover");
            return HoverRange;
        }
        public bool DoesEngageRequiresTarget(AmmunitionParameters data)=>data._targetRequired || data.GuidanceRequiresTarget;
        public string? GetDefaultAmmunitionForEngage(ObjectBase target,bool secondary)=>
            target is Aircraft && AmmunitionNameToAmmunitionDictionary.ContainsKey("authored-air") ? "authored-air" : null;
        public GeoPosition getGeoPosition()=>_geoPosition;
        public void AddEngageTask(EngageTask task) {EngagementAddCalls++;_currentEngageTasks.Add(task);if (ThrowAfterEngagementAdd) throw new Exception("authored partial admission");}
        public void RemoveEngageTask(EngageTask task) {EngagementRemoveCalls++;if (!EngagementRemoveNoop) _currentEngageTasks.Remove(task);}
    }
    public sealed class Vessel : ObjectBase {}
    public sealed class LandUnit : ObjectBase {public bool _isMobileAndCanMove;}
    public sealed class StringValue {public string? Value {get;set;}}
    public sealed class Submarine : ObjectBase
    {
        internal readonly SubmarineStates.Default state_default=new();
        internal readonly SubmarineStates.TorpedoEvasion _state_torpedoEvasion=new();
        public Submarine(){StateMachine.CurrentState=state_default;}
        public SubmarineParameters SP {get;}=new SubmarineParameters();
        public BoolValue IsSubmerged {get;}=new BoolValue();
        public float? SurfacedMaxSpeedKnots;
        public float? SubmergedMaxSpeedKnots;
        public override float MaxForwardSpeedInKnots=>SurfacedMaxSpeedKnots ?? base.MaxForwardSpeedInKnots;
        public override float MaxForwardSpeedSubmergedInKnots=>SubmergedMaxSpeedKnots ?? base.MaxForwardSpeedSubmergedInKnots;
        public bool BelowPeriscopeDepth;
        public bool isBelowPeriscopeDepth()=>BelowPeriscopeDepth;
        public bool isSnorkelMastOut()=>SP._snorkelMast?.Raised==true;
        public void setPresetDepth(int preset,bool display) {}
    }
    public sealed class SubmarineParameters {public float[] _telegraphVelocities={-6,0,6.4f,12.8f,19.2f,25.6f,32};public float _surfaceCoefficient=1f;public SnorkelMastSystem? _snorkelMast;public float _periscopeDepth=0.204107f;}
    public sealed class SnorkelMastSystem
    {
        public bool Raised;
        public float MaxForwardVelocity {get;set;}=12f;
        public void Enable(bool feedback)=>Raised=true;
        public void disable(bool feedback)=>Raised=false;
    }
    public sealed class LoadoutCapabilities {public bool _hasSonobuoys;}
    public enum SonobuoyMode {AboveLayer,BelowLayer,Intermittent}
    public sealed class AircraftHeightPresets {public float[] _presetAltitudes=Array.Empty<float>();}
    public class Aircraft : ObjectBase
    {
        public bool _isInFlight=true;
        public MotionController? Motioncontroller {get;set;}
        public AircraftHeightPresets Ap {get;}=new AircraftHeightPresets();
        public void setPresetHeight(int preset,bool display) {}
    }
    public sealed class Helicopter : Aircraft
    {
        public AircraftHeightPresets _hp=new AircraftHeightPresets();
        public float _maxSpeedSeaLevel;
        public float? BaseMaxSpeedOverride;
        public override float MaxForwardSpeedInKnots=>BaseMaxSpeedOverride ?? base.MaxForwardSpeedInKnots;
    }
    public sealed class VirtualAircraftRecovery {public bool Available {get;set;} public bool HasDestination {get;set;}}
    public sealed class Station
    {
        public ObjectBase? UnitObject;
        public BoolValue UnitActsIndependently {get;}=new BoolValue();
        public UnityEngine.Vector3 StationPosition {get;set;}
        public (bool enabled,bool rotates) rotationOverride;
    }
    public sealed class UnitFormation
    {
        public enum ControlMode {Local,FollowLeader,Synchronized}
        public enum FormationPattern {None,Loose,Circle,Vic,Echelon,LineAbreast,LineAstern,Box,Convoy,Battlegroup}
        public ControlMode SelectedControlMode=ControlMode.FollowLeader;
        public FormationPattern Pattern {get;private set;}=FormationPattern.LineAbreast;
        public float Spacing {get;private set;}=.1f;
        public bool RotateStationsAroundLeader {get;set;}=true;
        public Station? LeaderStation;
        public System.Collections.Generic.List<Station> Stations {get;}=new System.Collections.Generic.List<Station>();
        public Station? GetStationForUnit(ObjectBase actor)=>Stations.Find(s=>ReferenceEquals(s.UnitObject,actor));
        public static bool CheckFormationJoin(ObjectBase a,ObjectBase b)=>a.GetType()==b.GetType();
        public void AddUnit(ObjectBase actor,bool lead)
        {
            if(actor.Formation is UnitFormation other){if(ReferenceEquals(other.LeaderStation?.UnitObject,actor))other.Disband();else other.DetachUnit(actor);}
            var station=new Station{UnitObject=actor};Stations.Add(station);actor.Formation=this;if(lead||LeaderStation==null)LeaderStation=station;
        }
        public void DetachUnit(ObjectBase actor){var s=GetStationForUnit(actor);Stations.Remove(s!);if(ReferenceEquals(s,LeaderStation))LeaderStation=Stations.Count>0?Stations[0]:null;actor.Formation=null;}
        public void Disband(){foreach(var station in Stations)if(station.UnitObject!=null)station.UnitObject.Formation=null;Stations.Clear();LeaderStation=null;}
        public (bool Recall,bool Report)? LastCeaseFire;
        public void CeaseFire(bool recall,bool report)
        {
            LastCeaseFire=(recall,report);
            foreach(var station in Stations)
                if(station.UnitObject is object && (recall||!station.UnitActsIndependently.Value))
                    station.UnitObject.CeaseFire(false,true,true,true,true,true);
        }
        public void MakeUnitActIndependently(ObjectBase actor)=>GetStationForUnit(actor)!.UnitActsIndependently.Value=true;
        public void ChangeStationPosition(Station station,UnityEngine.Vector3 position,bool setHeight=false)
        {
            station.StationPosition=position;
            if(station.UnitObject is not ObjectBase actor)return;
            actor._userRoot.outConnections.Clear();
            var task=new GoToRelativePoint {_baseObject=actor};task.target.value=LeaderStation!.UnitObject!;
            task.relativePosition.value=position;task.setHeight.value=setHeight;
            task.rotatesWithTarget.value=station.rotationOverride.enabled?station.rotationOverride.rotates:RotateStationsAroundLeader;
            actor._userRoot.AddTaskNow(task);
        }
        public void Reform(FormationPattern pattern,float spacing,bool teleportToPositions=false)
        {
            if(teleportToPositions)throw new Exception("must not teleport a flight");
            if(pattern!=FormationPattern.LineAbreast)throw new Exception("fixture only implements line abreast");
            // Stock LineAbreast reads the current Spacing before storing the requested spacing.
            foreach(var station in Stations)
                if(station.UnitObject!=null && station!=LeaderStation)ChangeStationPosition(station,new UnityEngine.Vector3(Spacing*27.559496f,0,0));
            Pattern=pattern;Spacing=spacing;
        }
        public void ReturnToFormation(ObjectBase actor,bool display)
        {
            if (display) throw new Exception("must not display native order");
            GetStationForUnit(actor)!.UnitActsIndependently.Value=false;
            actor._userRoot.outConnections.Clear();actor.CommandPosition=null;actor._userRoot.AddTaskNow(new GoToRelativePoint {_baseObject=actor});
        }
    }
    public sealed class Vehicle
    {
        public static int ForbiddenReads=0;
        private static object Forbidden() {ForbiddenReads++;throw new Exception("hidden native state");}
        public PlottingTable? Table=null;public Taskforce? ReportingSide=null;
        public bool _isSelfCached=false,Shown=true,ThrowOnEstimate=false;
        public string EstimateError="estimate must not be read";
        public bool HasReactiveState {get;set;}=true;
        public int Id {get;set;}=7001;
        public RelationsState ReportedRelation=RelationsState.Unknown;
        public RelationsState CurrentRelationship()=>ReportedRelation;
        public void OverrideRelationship(RelationsState value)=>ReportedRelation=value;
        public bool _detTrackHasComponent=false;
        public float _detTrackEpochLive=0;
        public FanDisplay? BearingFan {get;set;}
        public EllipseDisplay? ErrorEllipse {get;set;}
        public BoolValue Identified {get;}=new BoolValue();
        public SourcedProperty<string>? CachedClass {get;set;}
        public SourcedProperty<string>? Class => CachedClass==null ? null : new SourcedProperty<string>(CachedClass.Value.UnsafeAuthoredFixtureValue,Identified.Value);
        public bool IsClassified => ReportedRelation!=RelationsState.Unknown;
        public BoolValue IsDormant {get;}=new BoolValue();
        public bool HasLiveTrack {get;set;}=true;
        public string _lastIncomingSignalInfo="";
        public Unity.Entities.Entity Entity=new Unity.Entities.Entity(1);
        public Unity.Entities.Entity _bestTrack=new Unity.Entities.Entity(2);
        public (GeoPosition,int,int)? CachedPosition=(new GeoPosition(45,55),0,0);
        public (GeoPosition,int,int)? PositionEstimate=>ThrowOnEstimate ? throw new Exception(EstimateError) : CachedPosition;
        public bool IsVisible()=>Shown;
        public static int ExecutionTargetReads;
        public bool AllowExecutionTargetRead;
        public ObjectBase? ExecutionTarget;
        public object? Object {get {if (!AllowExecutionTargetRead) return Forbidden();ExecutionTargetReads++;return ExecutionTarget;}}
        public object? BaseObject=>AllowExecutionTargetRead?ExecutionTarget:Forbidden();public object RealUnityPosition=>Forbidden();
        public object Position=>Forbidden();public object Side=>Forbidden();public object UpdateEpoch=>Forbidden();
        public object UnityVelocityVector=>Forbidden();public object Velocity=>Forbidden();
    }
    public enum RelationsState {Unknown=0,Hostile=1,Neutral=2,Friendly=3}
    public sealed class TacticalDoctrineToggleViewModel
    {
        private bool fallback;
        public bool IsSet,Value;
        public bool ResolvedValue {get=>IsSet ? Value : fallback;set {fallback=value;if (IsSet) Value=value;}}
    }
    public sealed class TacticalDoctrineOptionViewModel<T> where T : struct
    {
        private T fallback;
        public bool IsSet;
        public T Value;
        public T ResolvedValue {get=>IsSet ? Value : fallback;set {fallback=value;if (IsSet) Value=value;}}
    }
    public sealed class TacticalDoctrine
    {
        public enum PlayerAASalvoSize {One=0,Two=1,Saturation=2}
        public TacticalDoctrineToggleViewModel ShipsOnWeaponsTightEngageHostileAircraft {get;}=new TacticalDoctrineToggleViewModel();
        public TacticalDoctrineToggleViewModel AutoAttackSurface {get;}=new TacticalDoctrineToggleViewModel();
        public TacticalDoctrineToggleViewModel ShipsAutoUseSAMsAgainstSurfaceTargets {get;}=new TacticalDoctrineToggleViewModel {ResolvedValue=true};
        public TacticalDoctrineToggleViewModel ShipsAutoUseAntiShipMissilesAgainstSurfaceTargets {get;}=new TacticalDoctrineToggleViewModel {ResolvedValue=true};
        public TacticalDoctrineToggleViewModel AllowAlignment {get;}=new TacticalDoctrineToggleViewModel {ResolvedValue=true};
        public TacticalDoctrineOptionViewModel<PlayerAASalvoSize> AASalvoSize {get;}=new TacticalDoctrineOptionViewModel<PlayerAASalvoSize> {ResolvedValue=PlayerAASalvoSize.Saturation};
        public TacticalDoctrineToggleViewModel FightersDoNotEngageAntiShipMissiles {get;}=new TacticalDoctrineToggleViewModel {ResolvedValue=true};
    }
    public sealed class EllipseDisplay
    {
        public float SemiMajorAxis {get;set;}public float SemiMinorAxis {get;set;}public float Heading {get;set;}
    }
    public sealed class FanDisplay
    {
        public GeoPosition Center {get;set;}=new GeoPosition(30,40);
        public float Heading {get;set;}=90;public float Width {get;set;}=20;
    }
    public struct IncomingSignalData
    {
        public int _sensorType;
        public double _incomingSignalValue;
    }
    public struct SharedSensorSignal {public IncomingSignalData Data;}
    public struct SharedSensorReport
    {
        public byte HasSignal,IsSelfReport;public SharedSensorSignal Signal;
        public Epoch Epoch;public float MaxAge;public GeoPosition Position;public PositionEigpairs Error;
        public Unity.Entities.Entity SourceObserver;
        public Unity.Entities.DynamicBuffer<SharedSensorObservation> Observations;
        public object ReportedVelocity=>throw new Exception("mixed-provenance velocity fallback forbidden");
        public object SourceVehicle=>throw new Exception("sender state is not receiver knowledge");
    }
    public struct PositionEigpairs {public double MajorStdDev,MinorStdDev;}
    public struct VehicleComponent
    {
        public Unity.Entities.Entity Table,ReportingSide,CurrentState;public int Id,TrackBack;
        public object Object=>throw new Exception("true object ECS component forbidden");
    }
    public struct DetectedVelocity {public UnityEngine.Vector2 VelocityVecInUnity;public UnityEngine.Vector3 Covariance;}
    public struct DetectedSignature {public int[] SetBits;}
    public static class ClassInfoUtils
    {
        public static IEnumerable<int> EachBit<T>(T value) where T:struct=>(value is DetectedSignature s ? s.SetBits : throw new Exception("unadmitted bitset"));
    }
    public sealed class SensorMetadataProvider
    {
        public static SensorMetadataProvider Fixture=new SensorMetadataProvider();
        public readonly Dictionary<int,string> SignatureIdMap=new Dictionary<int,string>();
        public readonly Dictionary<string,string> CategoryMap=new Dictionary<string,string>();
    }
    public struct Epoch
    {
        public static float LiveOffset;public float Value;
        public float AgeFrom(float liveSeconds)=>liveSeconds-(Value+LiveOffset);
    }
    public struct DetectedPosition {public Epoch Epoch;public float MaxAge;public Unity.Entities.Entity Track;}
    public struct EstimatedPosition {public Epoch Epoch;public float MaxAge;public Unity.Entities.Entity Track;}
    public struct SelfTrack {}
    public struct DeleteVehicle {}
    public struct TrackBufferElement
    {
        public Unity.Entities.Entity Track;
        // A case-insensitive property lookup would choose this instead of the admitted field.
        public Unity.Entities.Entity track=>throw new Exception("wrong detection ring member");
    }
    public struct TrackComponent {public Unity.Entities.Entity Source;public string SensorType;public Epoch Epoch;public float MaxAge;}
    public struct SharedSensorObservation {public string SensorType;public Epoch Epoch;public float MaxAge;}
    public sealed class SPObject {public ObjectBase? Object;}
    public struct SharedSensorFix {public byte HasReport;public SharedSensorReport Report;}
    public static class VehicleAgeOut {public static float Dilation {get;set;}=1;}
    public static class SharedSensorPicture
    {
        public static SharedSensorReport? Report;
        public static bool ThrowOnRead;
        public static bool TryGetSignalReport(Unity.Entities.EntityManager manager,Unity.Entities.Entity vehicle,Unity.Entities.Entity best,out SharedSensorReport report)
        {
            if (ThrowOnRead) throw new Exception("signal must not be read behind the identified details gate");
            report=Report.GetValueOrDefault();return Report.HasValue;
        }
    }
}

namespace Unity.Entities
{
    public readonly struct Entity
    {
        public Entity(int value) {Id=value;}
        public int Id {get;}
    }
    public sealed class World
    {
        public static World? DefaultGameObjectInjectionWorld {get;set;}
        public bool IsCreated {get;set;}=true;
        public EntityManager EntityManager {get;}=new EntityManager();
    }
    public sealed class EntityManager
    {
        public SeaPower.IncomingSignalData? Signal;
        public readonly System.Collections.Generic.Dictionary<(Type,int),object> Components=new System.Collections.Generic.Dictionary<(Type,int),object>();
        public readonly System.Collections.Generic.Dictionary<(Type,int),object> Buffers=new System.Collections.Generic.Dictionary<(Type,int),object>();
        public int MotionReads,SignatureReads;
        public bool HasComponent<T>(Entity entity)
        {
            if (typeof(T)==typeof(SeaPower.IncomingSignalData)) return entity.Id==2 && Signal.HasValue;
            if (typeof(T)!=typeof(SeaPower.VehicleComponent) && typeof(T)!=typeof(SeaPower.DetectedVelocity) && typeof(T)!=typeof(SeaPower.DetectedPosition) &&
                 typeof(T)!=typeof(SeaPower.EstimatedPosition) && typeof(T)!=typeof(SeaPower.SelfTrack) && typeof(T)!=typeof(SeaPower.SharedSensorFix) && typeof(T)!=typeof(SeaPower.SharedSensorReport) &&
                 typeof(T)!=typeof(SeaPower.DeleteVehicle) && typeof(T)!=typeof(SeaPower.TrackComponent) && typeof(T)!=typeof(SeaPower.SPObject) &&
                 typeof(T)!=typeof(SeaPower.DetectedSignature)) throw new Exception("unadmitted component read");
            return Components.ContainsKey((typeof(T),entity.Id));
        }
        public T GetComponentData<T>(Entity entity)
        {
            if (!HasComponent<T>(entity)) throw new Exception("component must be checked before access");
            if (typeof(T)==typeof(SeaPower.IncomingSignalData)) return (T)(object)Signal!.Value;
            if (typeof(T)==typeof(SeaPower.DetectedVelocity)) {if (entity.Id==2) throw new Exception("best track is not the admitted motion state");MotionReads++;}
            if (typeof(T)==typeof(SeaPower.DetectedSignature)) {if (entity.Id==2) throw new Exception("best track is not the admitted signature state");SignatureReads++;}
            return (T)Components[(typeof(T),entity.Id)];
        }
        public bool HasBuffer<T>(Entity entity)=>Buffers.ContainsKey((typeof(T),entity.Id));
        public DynamicBuffer<T> GetBuffer<T>(Entity entity,bool readOnly)=>readOnly?(DynamicBuffer<T>)Buffers[(typeof(T),entity.Id)]:throw new Exception("write buffer forbidden");
    }
    public readonly struct DynamicBuffer<T>
    {
        private readonly T[]? rows;
        public DynamicBuffer(params T[] rows) {this.rows=rows;}
        public int Length=>rows?.Length??0;
        public T this[int index]=>rows![index];
    }
    public static class EntityManagerManagedComponentExtensions
    {
        public static T GetComponentData<T>(EntityManager manager,Entity entity)=>manager.GetComponentData<T>(entity);
    }
}
