using System;
using System.Reflection;
using SeaPowerAi.Adapter.Core;
using SeaPowerAi.Contracts;

namespace SeaPowerAi.Experiment.Tests;

public static class PlatformControlChecks
{
    private static void Check(bool value,string label) {if (!value) throw new Exception("Platform controls: "+label);}
    public static void Run()
    {
        NativeRouteChecks.Run();
        MultiUnit();
        FormationMovement();
        FittedControlsAcrossDomains();
        SubmarineAndHelicopterSpeedLimits();
        RadarRolesAndRelativeWaypoint();
        WaypointSonobuoy();
        NativeFlightDeckQueueChecks.Run();
        Check(NativeBattlefieldTelemetry.StoreReleaseKind("Bomb","Fueltank")=="fuel_tank_jettisoned" &&
            NativeBattlefieldTelemetry.StoreReleaseKind("Bomb","Sonobuoy")=="sonobuoy_released" &&
            NativeBattlefieldTelemetry.StoreReleaseKind("Chaff",null)=="countermeasure_released" &&
            NativeBattlefieldTelemetry.StoreReleaseKind("Bomb",null)==null && NativeBattlefieldTelemetry.StoreReleaseKind("Missile",null)==null,
            "native store types and subtypes distinguish expendables from combat launches");
        Check(NativeBattlefieldTelemetry.ThreatAlertKind(NativeThreatAlert.Missile,targetIsAircraft:true,hasLaunchPlatform:true,launcherIsAirUnit:false)=="own_unit_sam_inbound" &&
            NativeBattlefieldTelemetry.ThreatAlertKind(NativeThreatAlert.Missile,targetIsAircraft:true,hasLaunchPlatform:true,launcherIsAirUnit:true)=="own_unit_missile_inbound" &&
            NativeBattlefieldTelemetry.ThreatAlertKind(NativeThreatAlert.Missile,targetIsAircraft:true,hasLaunchPlatform:false,launcherIsAirUnit:false)=="own_unit_missile_inbound" &&
            NativeBattlefieldTelemetry.ThreatAlertKind(NativeThreatAlert.Missile,targetIsAircraft:false,hasLaunchPlatform:true,launcherIsAirUnit:false)=="own_unit_missile_inbound" &&
            NativeBattlefieldTelemetry.ThreatAlertKind(NativeThreatAlert.UnderFire,targetIsAircraft:true,hasLaunchPlatform:true,launcherIsAirUnit:false)=="own_unit_under_fire" &&
            NativeBattlefieldTelemetry.ThreatAlertKind(NativeThreatAlert.Torpedo,targetIsAircraft:false,hasLaunchPlatform:false,launcherIsAirUnit:false)=="own_unit_torpedo_inbound",
            "both sides distinguish torpedoes, gunfire, SAMs and other missiles");
        Check(Math.Abs(NativeBattlefieldTelemetry.TrueHeadingDegrees(346.53f,new SeaPower.GeoPosition(35.15,35.42),(yaw,_)=>yaw+36.68f)!.Value-23.21)<.01 &&
            Math.Abs(NativeBattlefieldTelemetry.TrueHeadingDegrees(10f,new SeaPower.GeoPosition(35.15,35.42),(yaw,_)=>yaw-30f)!.Value-340)<.01 &&
            NativeBattlefieldTelemetry.TrueHeadingDegrees(346.53f,null,(yaw,_)=>yaw+36.68f)==null &&
            NativeBattlefieldTelemetry.TrueHeadingDegrees(346.53f,new SeaPower.GeoPosition(35.15,35.42),(_,_)=>float.NaN)==null,
            "telemetry heading conversion maps Unity grid yaw to normalized true heading and rejects missing positions or non-finite values");
        Check(!NativeBattlefieldTelemetry.HasReportedHeight("surface") && !NativeBattlefieldTelemetry.HasReportedHeight("sonobuoy") &&
            NativeBattlefieldTelemetry.HasReportedHeight("submarine") && NativeBattlefieldTelemetry.HasReportedHeight("aircraft") &&
            NativeBattlefieldTelemetry.HasReportedHeight("land") && NativeBattlefieldTelemetry.HasReportedHeight("missile"),
            "reported contact height omits passive-sonar surface/sonobuoy noise while keeping 3D and land terrain elevations");
        var side=PlayerObservationChecks.World();side._taskforceUnits.Clear();var ship=new SeaPower.Vessel();side._taskforceUnits.Add(ship);
        var sensor=new SeaPower.SensorSystem();ship._obp._sensorSystems.Add(sensor);
        ship.AmmunitionNameToAmmunitionDictionary.Add("authored-air",new SeaPower.Ammunition { _ap=new SeaPower.AmmunitionParameters {_targetType=SeaPower.Ammunition.Target.AAW}});
        ship.AmmunitionNameToAmmunitionDictionary.Add("authored-torpedo",new SeaPower.Ammunition { _ap=new SeaPower.AmmunitionParameters {_type=SeaPower.Ammunition.Type.Torpedo,_targetType=SeaPower.Ammunition.Target.ASW}});
        ship.AmmunitionAmountDictionary.Add("authored-air",8);ship.AmmunitionAmountDictionary.Add("authored-torpedo",6);
        var track=(SeaPower.Vehicle)side.PlottingTable.Vehicles[0]!;track.AllowExecutionTargetRead=true;
        var source=new NativePlayerObservationSource(Assembly.GetExecutingAssembly(),"platform-test",allowSurfaceCommands:true,surfaceEngagementMode:NativeSurfaceEngagement.PlatformMode);
        var nav=new NativeSurfaceNavigation(Assembly.GetExecutingAssembly(),source,requireExplicitSelection:true);
        var engage=new NativeSurfaceEngagement(Assembly.GetExecutingAssembly(),source);var controls=new NativePlatformControls(Assembly.GetExecutingAssembly(),source);
        var first=source.Capture().Observation!;
        Check(nav.TrySelectActor(first.SceneGeneration,first.OwnUnits[0].ActorId,out _),"select own ship");
        var broker=new SurfaceCommandBroker(nav,engage,controls:controls);long wall=1000;
        ObservationEnvelope Capture()
        {
            var row=source.Capture(wall).Observation!;controls.ProjectCapabilities(row);nav.ProjectCapabilities(row);engage.ProjectCapabilities(row);broker.Retain(row,wall);wall+=10;return row;
        }
        CommandFeedback Apply(CommandEnvelope cmd)
        {
            Check(broker.Submit(ContractJson.Encode(cmd),wall-9).Stage==FeedbackStage.Queued,"worker admits mechanical request");
            Check(broker.ApplyNext(wall-8),"native applies");
            Check(broker.TryTakeFeedback(out var update) && ContractValidation.Feedback(update)==null,"native feedback passes the actual publisher contract");
            return broker.Submit(ContractJson.Encode(cmd),wall-7);
        }
        var snapshot=Capture();var unit=snapshot.OwnUnits[0];
        var wire=ContractJson.Decode<ObservationEnvelope>(ContractJson.Encode(snapshot));
        Check(wire.OwnUnits[0].PlatformControls!.Settings.Length==3 && wire.OwnUnits[0].SurfaceWeapons!.Entries[1].WeaponType=="Torpedo" &&
            ContractValidation.Observation(wire,true)==null,"new platform DTOs survive the actual worker codec");
        var full=ContractJson.Decode<ObservationEnvelope>(ContractJson.Encode(snapshot));
        full.OwnUnits[0].SurfaceWeapons!.Entries=new SurfaceWeapon[64];
        for (int i=0;i<64;i++) full.OwnUnits[0].SurfaceWeapons!.Entries[i]=new SurfaceWeapon {WeaponId="weapon-"+i,AvailableRounds=1,WeaponType="Missile",TargetRoles="AAW"};
        full.OwnUnits[0].PlatformControls!.Settings=new PlatformSetting[66];
        for (int i=0;i<66;i++) full.OwnUnits[0].PlatformControls!.Settings[i]=new PlatformSetting {SettingId="setting-"+i,Label="Sensor",Value="off",Choices=new[]{"on","off"}};
        var roundtrip=ContractJson.Decode<ObservationEnvelope>(ContractJson.Encode(full));
        Check(roundtrip.OwnUnits[0].SurfaceWeapons!.Entries.Length==64 && roundtrip.OwnUnits[0].PlatformControls!.Settings.Length==66 &&
            ContractValidation.Observation(roundtrip,true)==null,"full bounded inventory and sensor list survive the actual codec");
        Check(ContractValidation.Observation(snapshot,true)==null && unit.SurfaceWeapons!.Entries.Length==2 && unit.SurfaceWeapons.Entries[1].WeaponType=="Torpedo" &&
            unit.PlatformControls!.Settings.Length==3 && unit.Speed.Availability==Availability.Eligible,"detached inventory, controls and speed projected");
        var speed=SurfaceCommandBrokerChecks.Command(snapshot,"speed");speed.Kind=CommandKind.SetSpeed;speed.Waypoints=null;speed.NavigationPolicy=NavigationPolicy.Unspecified;speed.SpeedKnots=27;
        Check(Apply(speed).Stage==FeedbackStage.Completed && ship.Speed.CommandSpeedInKnots==27 && ship._userRoot.AddCalls==0,"speed is native setpoint, not route replacement");
        Check(ship._telegraph==4 && ship._previousTelegraphSetting==4,"non-step knots also updates nearest native restoration intent");
        ship.RestoreSpeedAfterAlignment();
        Check(Math.Abs(ship.Speed.CommandSpeedInKnots-25.6)<.001,"native restoration uses the nearest step, not the original scenario cruise speed");
        snapshot=Capture();speed=SurfaceCommandBrokerChecks.Command(snapshot,"full-speed");speed.Kind=CommandKind.SetSpeed;speed.Waypoints=null;speed.NavigationPolicy=NavigationPolicy.Unspecified;speed.SpeedKnots=32;
        Check(Apply(speed).Stage==FeedbackStage.Completed,"full-speed request accepted");ship.RestoreSpeedAfterAlignment();
        Check(ship.Speed.CommandSpeedInKnots==32 && ship._userRoot.AddCalls==0,"native alignment return preserves full-speed intent without a host reissue");
        foreach (var pair in new[]{("sensor-0","on"),("sensor-0","off"),("emcon","on"),("weapons","free"),("weapons","hold"),("weapons","tight")})
        {
            snapshot=Capture();var cmd=SurfaceCommandBrokerChecks.Command(snapshot,"setting-"+wall);cmd.Kind=CommandKind.SetPlatformSetting;cmd.Waypoints=null;cmd.NavigationPolicy=NavigationPolicy.Unspecified;
            cmd.SettingId=pair.Item1;cmd.SettingValue=pair.Item2;
            Check(Apply(cmd).Stage==FeedbackStage.Completed,"native setting returns");
            var state=Capture().OwnUnits[0].PlatformControls!;
            Check(Array.Find(state.Settings,s=>s.SettingId==pair.Item1)!.Value==pair.Item2,"later observation reports changed setting");
        }
        snapshot=Capture();var mark=SurfaceCommandBrokerChecks.Command(snapshot,"mark");mark.Kind=CommandKind.SetPlatformSetting;
        mark.TrackId="track-7001";mark.SettingId="mark-contact";mark.SettingValue="hostile";mark.Waypoints=null;mark.NavigationPolicy=NavigationPolicy.Unspecified;
        Check(Apply(mark).Stage==FeedbackStage.Completed && Capture().Contacts[0].Affiliation==ContactAffiliation.Hostile,"mark changes the native plot, not just model memory");
        snapshot=Capture();var invalid=SurfaceCommandBrokerChecks.Command(snapshot,"bad-setting");invalid.Kind=CommandKind.SetPlatformSetting;invalid.Waypoints=null;invalid.NavigationPolicy=NavigationPolicy.Unspecified;
        invalid.SettingId="sensor-999";invalid.SettingValue="on";
        Check(Apply(invalid).Stage==FeedbackStage.Rejected && ship._userRoot.AddCalls==0,"invalid native control fails quietly without route changes");
        // An MCP-only control must pass the same gates as all other commands.
        CommandEnvelope Extension(string id)
        {
            var order=SurfaceCommandBrokerChecks.Command(Capture(),id);
            order.Kind=CommandKind.SetPlatformSetting;order.Waypoints=null;order.NavigationPolicy=NavigationPolicy.Unspecified;
            order.SettingId="skynet-extension";order.SettingValue="telegraph";
            return order;
        }
        int executions=0;
        bool Change(){executions++;return true;}
        Check(Apply(Extension("untrusted-wire")).Stage==FeedbackStage.Rejected,"wire input alone cannot invoke a local extension");
        var local=Extension("guarded");
        var bytes=ContractJson.Encode(local);
        Check(broker.Submit(bytes,wall-9).Stage==FeedbackStage.Queued,"local action queued");
        Check(!broker.ApplyLocalExtension(wall-8,true,"wrong-id",Change) && executions==0,"wrong callback binding leaves the queue intact");
        Check(broker.ApplyLocalExtension(wall-7,true,local.CommandId,Change) && executions==1,"bound callback applied once");
        Check(broker.TryTakeFeedback(out var localResult) && localResult?.Stage==FeedbackStage.Completed &&
              ContractValidation.Feedback(localResult)==null,"local action has normal native feedback");
        Check(broker.Submit(bytes,wall-6).Stage==FeedbackStage.Completed && !broker.HasPendingApplications && executions==1,"a replay never repeats application");
        var foreign=Extension("foreign");foreign.ActorId="actor-not-ours";
        Check(broker.Submit(ContractJson.Encode(foreign),wall-9).Stage==FeedbackStage.Rejected && !broker.HasPendingApplications,"foreign actor rejected before callback");
        foreach(var condition in new[]{"rate","stale"})
        {
            var veto=Extension("veto-"+condition);
            Check(broker.Submit(ContractJson.Encode(veto),wall-9).Stage==FeedbackStage.Queued,"guard test queued");
            Check(broker.ApplyLocalExtension(condition=="stale"?wall+12000:wall-8,condition!="rate",veto.CommandId,Change) &&
                  broker.TryTakeFeedback(out var rejected) && rejected?.Stage==FeedbackStage.Rejected && executions==1,
                  "command admission vetoes the callback on "+condition);
        }
        foreach (var target in new SeaPower.ObjectBase[]{new SeaPower.Aircraft {Owned=false},new SeaPower.Submarine {Owned=false},new SeaPower.ObjectBase {Owned=false}})
        {
            track.ExecutionTarget=target;track.ReportedRelation=SeaPower.RelationsState.Unknown;
            snapshot=Capture();var cmd=SurfaceCommandBrokerChecks.Command(snapshot,"engage-"+wall);cmd.Kind=CommandKind.EngageContact;cmd.Waypoints=null;cmd.NavigationPolicy=NavigationPolicy.Unspecified;
            cmd.TrackId="track-7001";cmd.WeaponId=snapshot.OwnUnits[0].SurfaceWeapons!.Entries[0].WeaponId;cmd.Rounds=2;
            Check(Apply(cmd).Stage==FeedbackStage.TaskAdmitted && ship._currentEngageTasks.Count==1,"unidentified target reaches native executor in any domain");
            ship._currentEngageTasks[0]._shotsToFire=0;
            Check(broker.PollNative() && ship._currentEngageTasks.Count==0,"processed scheduler released exactly");
            while (broker.TryTakeFeedback(out _)) { }
        }
        track.ExecutionTarget=new SeaPower.Aircraft {Owned=false};
        snapshot=Capture();var attack=SurfaceCommandBrokerChecks.Command(snapshot,"attack");attack.Kind=CommandKind.EngageContact;
        attack.TrackId="track-7001";attack.Rounds=1;attack.NavigationPolicy=NavigationPolicy.Unspecified;attack.Waypoints=null;
        Check(Apply(attack).Stage==FeedbackStage.TaskAdmitted && ship._currentEngageTasks[0].NativeTarget is SeaPower.Aircraft,"attack uses the native default selector");
        ship._currentEngageTasks[0]._shotsToFire=0;broker.PollNative();while (broker.TryTakeFeedback(out _)) { }
        snapshot=Capture();var aim=SurfaceCommandBrokerChecks.Command(snapshot,"point");aim.Kind=CommandKind.EngageContact;
        aim.WeaponId=snapshot.OwnUnits[0].SurfaceWeapons!.Entries[1].WeaponId;aim.Rounds=2;aim.NavigationPolicy=NavigationPolicy.Unspecified;
        Check(Apply(aim).Stage==FeedbackStage.TaskAdmitted && ship._currentEngageTasks[0].NativeTarget==null && ship._currentEngageTasks[0]._shotsToFire==2,
            "explicit point submits a native two-round request without a contact handle");
        ship._currentEngageTasks[0]._shotsToFire=0;broker.PollNative();while (broker.TryTakeFeedback(out _)) { }
        var chaff=new SeaPower.Ammunition {_ap=new SeaPower.AmmunitionParameters {_type=SeaPower.Ammunition.Type.Chaff}};
        ship.AmmunitionNameToAmmunitionDictionary.Add("authored-chaff",chaff);ship.AmmunitionAmountDictionary.Add("authored-chaff",2);
        var mount=new SeaPower.WeaponSystemChaff {_ammoInUse=chaff};ship._obp._chaffWeapons.Add(mount);
        snapshot=Capture();var launch=SurfaceCommandBrokerChecks.Command(snapshot,"launch");launch.Kind=CommandKind.EngageContact;
        launch.WeaponId=snapshot.OwnUnits[0].SurfaceWeapons!.Entries[2].WeaponId;launch.Rounds=1;launch.NavigationPolicy=NavigationPolicy.Unspecified;launch.Waypoints=null;
        var launched=Apply(launch);
        Check(launched.Stage==FeedbackStage.Completed && launched.TaskId==null && mount.Launches==1,"one exact chaff mount, no invented owned task");

        var plane=new SeaPower.Aircraft {_isInFlight=false};side._taskforceUnits.Add(plane);
        plane.AmmunitionNameToAmmunitionDictionary.Add("air-torpedo",new SeaPower.Ammunition {_ap=new SeaPower.AmmunitionParameters {_type=SeaPower.Ammunition.Type.Torpedo,_targetType=SeaPower.Ammunition.Target.ASW}});
        plane.AmmunitionNameToAmmunitionDictionary.Add("passive-buoy",new SeaPower.Ammunition {_ap=new SeaPower.AmmunitionParameters {_type=SeaPower.Ammunition.Type.Sonobuoy,_targetRequired=true}});
        plane.AmmunitionAmountDictionary.Add("air-torpedo",2);plane.AmmunitionAmountDictionary.Add("passive-buoy",4);
        snapshot=Capture();Check(snapshot.OwnUnits[1].EngageContact!.Availability==Availability.Unavailable,"parked aircraft cannot order a release");
        plane._isInFlight=true;track.ExecutionTarget=new SeaPower.Submarine {Owned=false};
        snapshot=Capture();var flight=snapshot.OwnUnits[1];string planeId=flight.ActorId;
        Check(flight.EngageContact!.Availability==Availability.Eligible && flight.SurfaceWeapons!.Entries[0].AvailableRounds==2 && flight.SurfaceWeapons.Entries[1].AcceptsPoint,
            "new airborne aircraft reports its own torpedo and sonobuoys through the platform inventory");
        CommandEnvelope AirOrder(string id)
        {
            var command=SurfaceCommandBrokerChecks.Command(snapshot,id);command.ActorId=planeId;command.Kind=CommandKind.EngageContact;
            command.Waypoints=null;command.NavigationPolicy=NavigationPolicy.Unspecified;command.Rounds=1;return command;
        }
        var torpedo=AirOrder("air-torpedo");torpedo.TrackId="track-7001";torpedo.WeaponId=flight.SurfaceWeapons!.Entries[0].WeaponId;
        var airEngagement=Apply(torpedo);
        Check(airEngagement.Stage==FeedbackStage.TaskAdmitted && plane._currentEngageTasks.Count==1 && plane._currentEngageTasks[0].NativeTarget is SeaPower.Submarine && ship._currentEngageTasks.Count==0,
            "aircraft engagement reaches the same native queue on the aircraft, not the ship");
        snapshot=Capture();var release=SurfaceCommandBrokerChecks.Command(snapshot,"release-air");release.Kind=CommandKind.CancelOwnTask;release.TargetTaskId=airEngagement.TaskId;
        release.Waypoints=null;release.NavigationPolicy=NavigationPolicy.Unspecified;
        Check(broker.Submit(ContractJson.Encode(release),wall-9).Stage==FeedbackStage.Rejected,"another actor cannot cancel the aircraft task");
        release.ActorId=planeId;release.CommandId="release-own-air";
        Check(Apply(release).Stage==FeedbackStage.Cancelled && plane._currentEngageTasks.Count==0,"aircraft release removes its exact owned task");
        snapshot=Capture();var buoy=AirOrder("air-buoy");buoy.WeaponId=snapshot.OwnUnits[1].SurfaceWeapons!.Entries[1].WeaponId;
        Check(Apply(buoy).Stage==FeedbackStage.TaskAdmitted && plane._currentEngageTasks.Count==1 && plane._currentEngageTasks[0].NativeTarget==null,
            "untargeted sonobuoy uses the native point queue");
        plane._currentEngageTasks[0]._shotsToFire=0;broker.PollNative();while (broker.TryTakeFeedback(out _)) { }

        ship._obp._visualSensors.Add(sensor);
        var jammer=new SeaPower.SensorSystemECM();jammer.IsOn.Value=true;ship._obp._ecmSystems.Add(jammer);
        var retasked=new SeaPower.SensorSystemECM();retasked.IsOn.Value=true;ship._obp._ecmSystems.Add(retasked);
        snapshot=Capture();var identify=SurfaceCommandBrokerChecks.Command(snapshot,"visual-identify");identify.Kind=CommandKind.SetPlatformSetting;
        identify.SettingId="visual-identify";identify.SettingValue="start";identify.TrackId="track-7001";identify.Waypoints=null;identify.NavigationPolicy=NavigationPolicy.Unspecified;
        Check(snapshot.OwnUnits[0].PlatformControls!.CanVisualIdentify && Apply(identify).Stage==FeedbackStage.Completed &&
            ship.CurrentOrder.Value!.OrderType==SeaPower.Order.Type.Identify && ship.CurrentOrder.Value.Target==track.ExecutionTarget,"visual identify sets a native order on the supplied current contact");
        snapshot=Capture();Check(snapshot.OwnUnits[0].PlatformControls!.CanVisualIdentify,"existing visual identify order can be retargeted");
        var jam=SurfaceCommandBrokerChecks.Command(snapshot,"jam-point");jam.Kind=CommandKind.SetPlatformSetting;
        jam.SettingId="jam-point";jam.SettingValue="start";jam.NavigationPolicy=NavigationPolicy.Unspecified;
        Check(snapshot.OwnUnits[0].PlatformControls!.CanJam && Apply(jam).Stage==FeedbackStage.Completed && jammer._geoPositionTargeted && retasked._geoPositionTargeted,"owned ECM runs native point jam");

        CommandEnvelope VisualAction(string id,bool cancel)
        {
            var cmd=SurfaceCommandBrokerChecks.Command(snapshot,id);cmd.Kind=CommandKind.SetPlatformSetting;
            cmd.SettingId=cancel?"cancel-action":"visual-identify";cmd.SettingValue=cancel?"visual_identify":"start";
            cmd.TrackId=cancel?null:"track-7001";cmd.Waypoints=null;cmd.NavigationPolicy=NavigationPolicy.Unspecified;return cmd;
        }
        snapshot=Capture();var originalOrder=ship.CurrentOrder.Value!;
        Check(snapshot.OwnUnits[0].PlatformControls!.CanCancelAction && Apply(VisualAction("cancel-visual",true)).Stage==FeedbackStage.Completed &&
            originalOrder.OrderType==SeaPower.Order.Type.None && originalOrder.Target==null && jammer._geoPositionTargeted,"visual cancellation clears the visual order and preserves the unrelated jam");
        snapshot=Capture();var preExisting=new SeaPower.Order {OrderType=SeaPower.Order.Type.Identify,Target=track.ExecutionTarget};
        ship.CurrentOrder.Value=preExisting; // Pre-existing visual order (e.g. before enabling Commander).
        snapshot=Capture();
        Check(snapshot.OwnUnits[0].PlatformControls!.CanCancelAction && Apply(VisualAction("cancel-preexisting-visual",true)).Stage==FeedbackStage.Completed &&
            preExisting.OrderType==SeaPower.Order.Type.None && preExisting.Target==null && jammer._geoPositionTargeted,"pre-existing visual identify order can be cancelled");
        Console.WriteLine("Visual cancellation passed: any active visual order cleared while preserving unrelated jam.");

        snapshot=Capture();var waypoint=Apply(SurfaceCommandBrokerChecks.Command(snapshot,"route"));
        var route=(SeaPower.GoToWaypointTask)((NodeCanvas.BehaviourTrees.ActionNode)ship._userRoot.outConnections[0].targetNode).task;
        snapshot=Capture();var cancelJam=VisualAction("cancel-point-jam",true);cancelJam.SettingValue="jam";
        var operatorPoint=new SeaPower.GeoPosition(22,33);retasked._associatedTargetPosition=operatorPoint;
        var defensive=new SeaPower.SensorSystemECM {_associatedTarget=track.ExecutionTarget};defensive._ecm._ep._type=0;
        ship._obp._ecmSystems.Add(defensive);
        Check(Apply(cancelJam).Stage==FeedbackStage.Completed && !jammer._geoPositionTargeted && !retasked._geoPositionTargeted &&
            ReferenceEquals(defensive._associatedTarget,track.ExecutionTarget) &&
            ship._userRoot.outConnections.Count==1 && ReferenceEquals(((NodeCanvas.BehaviourTrees.ActionNode)ship._userRoot.outConnections[0].targetNode).task,route),
            "jam cancellation stops all active offensive jams on the unit while preserving the waypoint");
        snapshot=Capture();var again=VisualAction("no-active-jam",true);again.SettingValue="jam";
        Check(!snapshot.OwnUnits[0].PlatformControls!.CanCancelAction && Apply(again).ReasonCode=="no_matching_owned_action",
            "cancel jam rejects once no active jam remains");
        Console.WriteLine("Jam cancellation passed: active emitters stopped while preserving waypoint.");
        route.status=NodeCanvas.Framework.Status.Running;ship.CommandPosition=route._waypointGeoPos.value;
        broker.PollNative();while (broker.TryTakeFeedback(out _)) { }
        ship.StateMachine.CurrentState=new object();
        var deviating=Capture().OwnUnits[0].PlatformControls!;
        Check(deviating.Activity!="Heading to waypoint" && deviating.Waypoints!.Length==1,"activity and native queue are independent");
        Check(broker.PollNative() && broker.TryTakeFeedback(out var temporary) && temporary!.Stage==FeedbackStage.NativeTaskRunning && temporary.TaskId==waypoint.TaskId &&
            ship._userRoot.DeleteCalls==0,"temporary controller change keeps the same task and does not clear the queue");
        ship.StateMachine.CurrentState=new VesselStates.Default();
        Check(broker.PollNative() && broker.TryTakeFeedback(out var resumed) && resumed!.TaskId==waypoint.TaskId &&
            resumed.ReasonCode=="native_running_target_matches" && ship._userRoot.AddCalls==1,"native controller resumes the same waypoint without reissue");
        Check(broker.TryStop(out _),"stop still releases the exact owned waypoint");
        Check(SeaPower.ObjectBase.ForeignPositionReads==0 && SeaPower.ObjectBase.ForeignIdentityReads==0,"target handles never expose target pose or identity");
        Console.WriteLine("Platform controls passed (authored doubles: speed, emissions, posture, unknown air/sub/land requests; not native effects).");
    }

    private static void WaypointSonobuoy()
    {
        var side=PlayerObservationChecks.World();side._taskforceUnits.Clear();var plane=new SeaPower.Aircraft();side._taskforceUnits.Add(plane);
        plane.AmmunitionNameToAmmunitionDictionary.Add("fitted-buoy",new SeaPower.Ammunition {_ap=new SeaPower.AmmunitionParameters {
            _type=SeaPower.Ammunition.Type.Bomb,_subType=SeaPower.Ammunition.Type.Sonobuoy}});
        plane.AmmunitionAmountDictionary.Add("fitted-buoy",2);
        var prior=new SeaPower.GoToWaypointTask {_baseObject=plane,status=NodeCanvas.Framework.Status.Running};
        prior._waypointGeoPos.value=new SeaPower.GeoPosition(31,41);
        prior._setCourse.value=prior._setTurn.value=prior._toCurrentPosition.value=false;
        plane._userRoot.AddTaskNow(prior);plane.CommandPosition=prior._waypointGeoPos.value;
        var priorLink=plane._userRoot.outConnections[0];
        var game=Assembly.GetExecutingAssembly();
        var source=new NativePlayerObservationSource(game,"sonobuoy-route-test",allowSurfaceCommands:true,surfaceEngagementMode:NativeSurfaceEngagement.PlatformMode);
        var nav=new NativeSurfaceNavigation(game,source,requireExplicitSelection:true);
        var engagement=new NativeSurfaceEngagement(game,source);var controls=new NativePlatformControls(game,source);
        Check(nav.TrySelectOwnedPlatform(source.Capture().Observation!,(_,_)=>true),"enable owned-aircraft navigation");
        var broker=new SurfaceCommandBroker(nav,engagement,controls:controls);long wall=1000;
        ObservationEnvelope Capture()
        {
            var row=source.Capture(wall).Observation!;nav.ProjectCapabilities(row);engagement.ProjectCapabilities(row);broker.Retain(row,wall);wall+=10;return row;
        }
        CommandFeedback Apply(CommandEnvelope command)
        {
            Check(broker.Submit(ContractJson.Encode(command),wall-9).Stage==FeedbackStage.Queued,"sonobuoy operation queued");
            Check(broker.ApplyNext(wall-8) && broker.TryTakeFeedback(out _),"sonobuoy operation returned feedback");
            return broker.Submit(ContractJson.Encode(command),wall-7);
        }
        CommandEnvelope Drop(ObservationEnvelope row,string id,string weapon)
        {
            var drop=SurfaceCommandBrokerChecks.Command(row,id);drop.SonobuoyWeaponId=weapon;return drop;
        }

        var snapshot=Capture();var ammo=snapshot.OwnUnits[0].SurfaceWeapons!.Entries[0];
        Check(ammo.WeaponType=="Sonobuoy","native subtype distinguishes a sonobuoy from a conventional bomb");
        Check(broker.Submit(ContractJson.Encode(Drop(snapshot,"foreign-buoy","unknown")),wall-9).ReasonCode=="invalid_sonobuoy_route","unoffered inventory not admitted");
        var admitted=Apply(Drop(snapshot,"append-buoy",ammo.WeaponId));
        Check(admitted.Stage==FeedbackStage.TaskAdmitted && admitted.ReasonCode=="native_sonobuoy_route_admitted_not_deployed" &&
            plane._userRoot.outConnections.Count==2 && ReferenceEquals(plane._userRoot.outConnections[0],priorLink) && plane._currentEngageTasks.Count==0,
            "one exact route task appended, no immediate engagement and no overwrite");
        snapshot=Capture();var cancel=SurfaceCommandBrokerChecks.Command(snapshot,"cancel-drop");cancel.Kind=CommandKind.CancelOwnTask;
        cancel.TargetTaskId=admitted.TaskId;cancel.Waypoints=null;cancel.NavigationPolicy=NavigationPolicy.Unspecified;
        Check(Apply(cancel).Stage==FeedbackStage.Cancelled && plane._userRoot.outConnections.Count==1 && plane.CommandPosition?.Latitude==31,
            "cancelled exact appended task preserves the live original route and command position");

        snapshot=Capture();plane._userRoot.ThrowAfterAdd=true;var partial=Apply(Drop(snapshot,"partial-drop",ammo.WeaponId));
        plane._userRoot.ThrowAfterAdd=false;
        Check(partial.Stage==FeedbackStage.Interrupted && partial.TaskId!=null,"native failure after append retains the exact task handle");
        snapshot=Capture();cancel=SurfaceCommandBrokerChecks.Command(snapshot,"cancel-partial-drop");cancel.Kind=CommandKind.CancelOwnTask;
        cancel.TargetTaskId=partial.TaskId;cancel.Waypoints=null;cancel.NavigationPolicy=NavigationPolicy.Unspecified;
        Check(Apply(cancel).Stage==FeedbackStage.Cancelled && ReferenceEquals(plane._userRoot.outConnections[0],priorLink),"partial admission has exact cleanup");

        snapshot=Capture();admitted=Apply(Drop(snapshot,"run-buoy",ammo.WeaponId));
        var task=(SeaPower.AttackAtWaypoint)((NodeCanvas.BehaviourTrees.ActionNode)plane._userRoot.outConnections[1].targetNode).task;
        plane._userRoot.outConnections.RemoveAt(0); // Native controller finished the earlier waypoint.
        task.status=NodeCanvas.Framework.Status.Running;plane.CommandPosition=task._waypointGeoPos.value;
        Check(broker.PollNative() && broker.TryTakeFeedback(out var running) && running!.Stage==FeedbackStage.NativeTaskRunning,
            "natural prefix retirement does not interrupt the exact drop route");
        task._isCompleted=true;plane._userRoot.outConnections.Clear();plane.CommandPosition=null;
        Check(broker.PollNative() && broker.TryTakeFeedback(out var done) && done!.TaskId==admitted.TaskId && done.Stage==FeedbackStage.Completed &&
            done.ReasonCode=="native_sonobuoy_route_finished_not_deployment_proof" && ContractValidation.Feedback(done)==null,
            "the exact task retires without claiming a deployed buoy");

        snapshot=Capture();var ordinary=Apply(SurfaceCommandBrokerChecks.Command(snapshot,"arriving-waypoint"));
        string actor=snapshot.OwnUnits[0].ActorId;
        var exact=((NodeCanvas.BehaviourTrees.ActionNode)plane._userRoot.outConnections[0].targetNode).task;
        Check(nav.ObserveWaypointFinish(actor,new SeaPower.GoToWaypointTask(),true)==null &&
            nav.ObserveWaypointFinish(actor,exact,false)==ordinary.TaskId && !nav.Inspect(actor).WaypointArrivalObserved,
            "same-actor different task and native finish without proximity are not arrival proof");
        Check(nav.ObserveWaypointFinish(actor,exact,true)==ordinary.TaskId,"verified proximity is stored on the exact owned route");
        plane._userRoot.outConnections.Clear();
        Check(broker.PollNative() && broker.TryTakeFeedback(out var reached) && reached!.TaskId==ordinary.TaskId &&
            reached.Stage==FeedbackStage.Completed && reached.ReasonCode=="native_waypoint_arrival_confirmed",
            "native cleanup retires a verified arrival instead of interrupting the program");
    }

    private static void MultiUnit()
    {
        var side=PlayerObservationChecks.World();side._taskforceUnits.Clear();
        var a=new SeaPower.Vessel();var b=new SeaPower.Vessel {Formation=new SeaPower.UnitFormation()};var air=new SeaPower.Aircraft();
        foreach (var actor in new SeaPower.ObjectBase[]{a,b,air})
        {
            side._taskforceUnits.Add(actor);
            actor.AmmunitionNameToAmmunitionDictionary.Add("authored",new SeaPower.Ammunition());actor.AmmunitionAmountDictionary.Add("authored",4);
        }
        var game=Assembly.GetExecutingAssembly();
        var source=new NativePlayerObservationSource(game,"multi-unit-test",allowSurfaceCommands:true,surfaceEngagementMode:NativeSurfaceEngagement.PlatformMode);
        var nav=new NativeSurfaceNavigation(game,source,requireExplicitSelection:true);
        var engagement=new NativeSurfaceEngagement(game,source);var controls=new NativePlatformControls(game,source);
        Check(nav.TrySelectOwnedPlatform(source.Capture().Observation!,(_,_)=>true),"arm owned-platform profile without a named or counted roster");
        var capture=source.Capture();var row=capture.Observation!;
        Check(Array.Exists(capture.Profile!.NativeSettings,s=>s.Value==NativeSurfaceNavigation.OwnedPlatformBackendCode) &&
            !Array.Exists(capture.Profile.NativeSettings,s=>s.Code.StartsWith("command_actor",StringComparison.Ordinal)),"profile declares capability authority, not a frozen roster");
        controls.ProjectCapabilities(row);nav.ProjectCapabilities(row);engagement.ProjectCapabilities(row);
        var broker=new SurfaceCommandBroker(nav,engagement,controls:controls);broker.Retain(row,1000);
        CommandEnvelope Fire(int index)
        {
            var unit=row.OwnUnits[index];var command=SurfaceCommandBrokerChecks.Command(row,"fire-"+index);
            command.ActorId=unit.ActorId;command.Kind=CommandKind.EngageContact;command.NavigationPolicy=NavigationPolicy.Unspecified;
            command.WeaponId=unit.SurfaceWeapons!.Entries[0].WeaponId;command.Rounds=1;return command;
        }
        for (int i=0;i<3;i++)
        {
            var cmd=Fire(i);
            Check(broker.Submit(ContractJson.Encode(cmd),1001).Stage==FeedbackStage.Queued && broker.ApplyNext(1002) &&
                broker.TryTakeFeedback(out var update) && update!.Stage==FeedbackStage.TaskAdmitted,"each ship and the airborne aircraft can retain a pending native request concurrently");
        }
        string first=row.OwnUnits[0].ActorId,second=row.OwnUnits[1].ActorId,flight=row.OwnUnits[2].ActorId;
        Check(!engagement.TryRelease(second,engagement.Inspect(first).TaskId,out _) && b._currentEngageTasks.Count==1,"one member cannot cancel another member's task");
        a._currentEngageTasks[0]._shotsToFire=0;
        Check(broker.PollNative() && a._currentEngageTasks.Count==0 && b._currentEngageTasks.Count==1 && air._currentEngageTasks.Count==1,
            "one completed engagement leaves the other live requests alone");
        Check(broker.TryStop(out _) && b._currentEngageTasks.Count==0 && air._currentEngageTasks.Count==0,"stop cleans every active unit separately");
        int maxConcurrent=ContractValidation.MaximumOwnedTasksPerUnit-1;
        for (int i=0;i<ContractValidation.MaximumPlatformRequests+10;i++)
        {
            var cmd=Fire(0);
            Check(engagement.TryStart(row.SceneGeneration,first,null,cmd.WeaponId,1,out string task,out _,cmd.Waypoints![0]) &&
                engagement.TryRelease(first,task,out _),"sequential engagements in platform mode never exhaust a lifetime quota");
        }
        Check(engagement.CaptureWeapons(row.SceneGeneration,first).RemainingRequestBudget==maxConcurrent &&
            engagement.CanStart(row.SceneGeneration,first,out _),"released engagements restore full concurrent capacity");
        var held=new string[maxConcurrent];
        for (int i=0;i<maxConcurrent;i++)
        {
            var cmd=Fire(0);
            Check(engagement.TryStart(row.SceneGeneration,first,null,cmd.WeaponId,1,out string task,out _,cmd.Waypoints![0]),"concurrent slot admitted");
            held[i]=task;
        }
        Check(engagement.CaptureWeapons(row.SceneGeneration,first).RemainingRequestBudget==0 &&
            !engagement.CanStart(row.SceneGeneration,first,out string limitReason) && limitReason=="owned_engagement_request_present" &&
            engagement.CaptureWeapons(row.SceneGeneration,second).RemainingRequestBudget==maxConcurrent && engagement.CanStart(row.SceneGeneration,flight,out _),
            "platform engagement enforces per-actor concurrent bounds without blocking other actors");
        Check(engagement.TryRelease(first,held[0],out _) && engagement.CaptureWeapons(row.SceneGeneration,first).RemainingRequestBudget==1 &&
            engagement.CanStart(row.SceneGeneration,first,out _),"releasing one concurrent engagement restores capacity immediately");
        for (int i=1;i<held.Length;i++) Check(engagement.TryRelease(first,held[i],out _),"release remaining concurrent engagements");

        // Platform per-actor command history retires terminal entries past their replay horizon instead of permanently exhausting at 256.
        long historyWall=2000;
        var historyRow=source.Capture(historyWall).Observation!;controls.ProjectCapabilities(historyRow);nav.ProjectCapabilities(historyRow);engagement.ProjectCapabilities(historyRow);
        var historyBroker=new SurfaceCommandBroker(nav,engagement,controls:controls);historyBroker.Retain(historyRow,historyWall);
        for (int i=0;i<ContractValidation.MaximumIdempotencyEntries;i++)
        {
            var reject=SurfaceCommandBrokerChecks.Command(historyRow,"plat-hist-"+i);reject.ActorId=first;reject.Kind=CommandKind.EngageContact;
            reject.NavigationPolicy=NavigationPolicy.Unspecified;reject.WeaponId=historyRow.OwnUnits[0].SurfaceWeapons!.Entries[0].WeaponId;reject.Rounds=99;
            Check(historyBroker.Submit(ContractJson.Encode(reject),historyWall+1).Stage==FeedbackStage.Rejected,"platform semantic reject recorded");
        }
        var blocked=SurfaceCommandBrokerChecks.Command(historyRow,"plat-hist-burst");blocked.ActorId=first;blocked.Kind=CommandKind.EngageContact;
        blocked.NavigationPolicy=NavigationPolicy.Unspecified;blocked.WeaponId=historyRow.OwnUnits[0].SurfaceWeapons!.Entries[0].WeaponId;blocked.Rounds=1;
        Check(historyBroker.Submit(ContractJson.Encode(blocked),historyWall+1).ReasonCode=="command_history_full","burst within replay horizon still bounded");
        long laterWall=historyWall+SurfaceCommandBroker.MinimumIdempotencyRetentionMs+2;
        var laterRow=source.Capture(laterWall).Observation!;controls.ProjectCapabilities(laterRow);nav.ProjectCapabilities(laterRow);engagement.ProjectCapabilities(laterRow);
        historyBroker.Retain(laterRow,laterWall);
        var resumed=SurfaceCommandBrokerChecks.Command(laterRow,"plat-hist-after");resumed.ActorId=first;resumed.Kind=CommandKind.EngageContact;
        resumed.NavigationPolicy=NavigationPolicy.Unspecified;resumed.WeaponId=laterRow.OwnUnits[0].SurfaceWeapons!.Entries[0].WeaponId;resumed.Rounds=1;
        Check(historyBroker.Submit(ContractJson.Encode(resumed),laterWall+1).Stage==FeedbackStage.Queued && historyBroker.ApplyNext(laterWall+2) &&
            historyBroker.TryTakeFeedback(out var resumedFb) && resumedFb!.Stage==FeedbackStage.TaskAdmitted,
            "expired terminal platform history retires so the same actor can continue issuing commands");
        Check(historyBroker.TryStop(out _),"clean up after platform history retirement check");
    }

    private static void FormationMovement()
    {
        var side=PlayerObservationChecks.World();side._taskforceUnits.Clear();
        var group=new SeaPower.UnitFormation();
        var leader=new SeaPower.Vessel {Formation=group};var follower=new SeaPower.Vessel {Formation=group};
        side._taskforceUnits.Add(leader);side._taskforceUnits.Add(follower);
        var lead=new SeaPower.Station {UnitObject=leader};var wing=new SeaPower.Station {UnitObject=follower};
        group.LeaderStation=lead;group.Stations.Add(lead);group.Stations.Add(wing);
        var sibling=new SeaPower.Vessel {Formation=group};side._taskforceUnits.Add(sibling);
        group.Stations.Add(new SeaPower.Station {UnitObject=sibling});
        sibling._userRoot.AddTaskNow(new SeaPower.GoToRelativePoint {_baseObject=sibling});
        var siblingRoute=sibling._userRoot.outConnections[0];
        follower._userRoot.AddTaskNow(new SeaPower.GoToRelativePoint {_baseObject=follower});
        var prior=follower._userRoot.outConnections[0];
        var game=Assembly.GetExecutingAssembly();
        var source=new NativePlayerObservationSource(game,"formation-movement",allowSurfaceCommands:true,surfaceEngagementMode:NativeSurfaceEngagement.PlatformMode);
        var nav=new NativeSurfaceNavigation(game,source,requireExplicitSelection:true);
        var controls=new NativePlatformControls(game,source);var broker=new SurfaceCommandBroker(nav,controls:controls);
        Check(nav.TrySelectOwnedPlatform(source.Capture().Observation!,(_,_)=>true),"formation does not require independent bootstrap");
        long wall=1000;
        ObservationEnvelope Capture()
        {
            var snapshot=source.Capture(wall).Observation!;controls.ProjectCapabilities(snapshot);nav.ProjectCapabilities(snapshot);
            broker.Retain(snapshot,wall);wall+=10;return snapshot;
        }
        CommandFeedback Apply(CommandEnvelope command)
        {
            Check(broker.Submit(ContractJson.Encode(command),wall-9).Stage==FeedbackStage.Queued && broker.ApplyNext(wall-8) &&
                broker.TryTakeFeedback(out _),"scoped formation command traverses the broker");
            return broker.Submit(ContractJson.Encode(command),wall-7);
        }
        var row=Capture();string wingId=row.OwnUnits[1].ActorId;
        string[] roster={row.OwnUnits[0].ActorId,wingId,row.OwnUnits[2].ActorId};
        foreach (var (id,value) in new[]{("set-doctrine","free_air"),("emcon","on"),("radar-air-search","on"),("sensor-group-esm","on"),("sensor-group-active-sonar","on")})
        {
            var old=SurfaceCommandBrokerChecks.Command(row,"retired-"+id);old.Kind=CommandKind.SetPlatformSetting;
            old.Waypoints=null;old.NavigationPolicy=NavigationPolicy.Unspecified;old.SettingId=id;old.SettingValue=value;old.FormationMemberIds=roster;
            var refusal=broker.Submit(ContractJson.Encode(old),wall-9);
            Check(refusal.Stage==FeedbackStage.Rejected && refusal.ReasonCode=="formation_settings_not_supported" &&
                ContractValidation.Feedback(refusal)==null && !broker.ApplyNext(wall-8),"retired formation request yields a valid rejection without native application");
        }
        Check(row.OwnUnits[0].FormationControl==FormationControl.Leader && row.OwnUnits[1].FormationControl==FormationControl.Follower &&
            row.OwnUnits[1].Navigation.Availability==Availability.Eligible && row.OwnUnits[1].Speed.Availability==Availability.Unavailable,
            "follower can take a waypoint, but station keeping owns speed while following");
        var leadMove=SurfaceCommandBrokerChecks.Command(row,"leader-route");
        Check(broker.Submit(ContractJson.Encode(leadMove),wall-9).Stage==FeedbackStage.Rejected,"an implicit unit move cannot change the whole formation");
        leadMove.CommandId="formation-route";leadMove.MovementScope=MovementScope.Formation;
        Check(Apply(leadMove).Stage==FeedbackStage.TaskAdmitted && follower._userRoot.outConnections.Count==1,
             "formation move reaches only the leader route");
        row=Capture();var wingMove=SurfaceCommandBrokerChecks.Command(row,"follower-maneuver");wingMove.ActorId=wingId;
        var maneuver=Apply(wingMove);
        Check(maneuver.Stage==FeedbackStage.TaskAdmitted && ReferenceEquals(follower.Formation,group) && wing.UnitActsIndependently.Value &&
            follower._userRoot.outConnections.Count==2 && ReferenceEquals(follower._userRoot.outConnections[1],prior),
            "individual waypoint overrides station keeping without detaching or discarding prior route");
        row=Capture();var pace=SurfaceCommandBrokerChecks.Command(row,"formation-pace");pace.Kind=CommandKind.SetSpeed;
        pace.Waypoints=null;pace.NavigationPolicy=NavigationPolicy.Unspecified;pace.MovementScope=MovementScope.Formation;pace.SpeedKnots=18;
        Check(Apply(pace).Stage==FeedbackStage.Completed && leader.Speed.CommandSpeedInKnots==18 && follower.Speed.CommandSpeedInKnots!=18,
            "formation pace only commands the leader directly");
        var restore=SurfaceCommandBrokerChecks.Command(row,"follower-return");restore.ActorId=wingId;restore.Kind=CommandKind.SetPlatformSetting;
        restore.Waypoints=null;restore.NavigationPolicy=NavigationPolicy.Unspecified;restore.SettingId="return-to-station";restore.SettingValue="start";
        var leaderRoute=leader._userRoot.outConnections[0];var returned=Apply(restore);
        Check(returned.Stage==FeedbackStage.Completed && returned.TaskId==maneuver.TaskId && !wing.UnitActsIndependently.Value &&
            !follower._userRoot.outConnections.Contains(prior) && follower._userRoot.outConnections.Count==1 &&
            leader._userRoot.outConnections.Count==1 && ReferenceEquals(leaderRoute,leader._userRoot.outConnections[0]) &&
            sibling._userRoot.outConnections.Count==1 && ReferenceEquals(siblingRoute,sibling._userRoot.outConnections[0]),
            "stock return replaces only the addressed follower's route; leader and sibling retain their exact prior tasks");
    }

    private static void SubmarineAndHelicopterSpeedLimits()
    {
        var side=PlayerObservationChecks.World();side._taskforceUnits.Clear();
        var sub=new SeaPower.Submarine {SurfacedMaxSpeedKnots=14f,SubmergedMaxSpeedKnots=41f};
        sub.SP._telegraphVelocities=new[]{-8f,0f,8f,16f,24f,32f,41f};
        sub.SP._surfaceCoefficient=14f/41f;
        sub.IsSubmerged.Value=true;
        var helo=new SeaPower.Helicopter {BaseMaxSpeedOverride=0f,_maxSpeedSeaLevel=130f};
        side._taskforceUnits.Add(sub);side._taskforceUnits.Add(helo);
        var game=Assembly.GetExecutingAssembly();
        var source=new NativePlayerObservationSource(game,"speed-limit-test",allowSurfaceCommands:true,
            surfaceEngagementMode:NativeSurfaceEngagement.PlatformMode,companionIdentity:new CompanionMatchIdentity());
        var nav=new NativeSurfaceNavigation(game,source,requireExplicitSelection:true);
        var engage=new NativeSurfaceEngagement(game,source);
        var controls=new NativePlatformControls(game,source);
        Check(nav.TrySelectOwnedPlatform(source.Capture().Observation!,(_,_)=>true),"speed limit profile armed");
        var broker=new SurfaceCommandBroker(nav,engage,controls:controls);long wall=1000;
        ObservationEnvelope Capture()
        {
            var row=source.Capture(wall).Observation!;controls.ProjectCapabilities(row);nav.ProjectCapabilities(row);engage.ProjectCapabilities(row);
            broker.Retain(row,wall);wall+=10;return row;
        }
        var submergedObs=Capture();
        Check(submergedObs.OwnUnits[0].MaximumSpeedKnots==41 && submergedObs.OwnUnits[1].MaximumSpeedKnots==130,
            "submerged submarine reports submerged max speed and helicopter reports _maxSpeedSeaLevel instead of 0");

        var flankCmd=SurfaceCommandBrokerChecks.Command(submergedObs,"sub-flank");
        flankCmd.ActorId=submergedObs.OwnUnits[0].ActorId;flankCmd.Kind=CommandKind.SetSpeed;flankCmd.Waypoints=null;
        flankCmd.NavigationPolicy=NavigationPolicy.Unspecified;flankCmd.SpeedKnots=40;
        Check(broker.Submit(ContractJson.Encode(flankCmd),wall-9).Stage==FeedbackStage.Queued && broker.ApplyNext(wall-8) &&
            sub._telegraph==5 && sub.Speed.CommandSpeedInKnots==40f,
            "submerged submarine accepts 40 kt speed command and selects Flank telegraph");

        sub.IsSubmerged.Value=false;
        var surfacedObs=Capture();
        Check(surfacedObs.OwnUnits[0].MaximumSpeedKnots==14,"surfaced submarine reports surfaced max speed");
        var surfFlank=SurfaceCommandBrokerChecks.Command(surfacedObs,"sub-surface-flank");
        surfFlank.ActorId=surfacedObs.OwnUnits[0].ActorId;surfFlank.Kind=CommandKind.SetSpeed;surfFlank.Waypoints=null;
        surfFlank.NavigationPolicy=NavigationPolicy.Unspecified;surfFlank.SpeedKnots=14;
        Check(broker.Submit(ContractJson.Encode(surfFlank),wall-9).Stage==FeedbackStage.Queued && broker.ApplyNext(wall-8) &&
            sub._telegraph==5 && sub.Speed.CommandSpeedInKnots==14f,
            "surfaced submarine scales telegraph table by _surfaceCoefficient so 14 kt selects Flank telegraph");

        var heloCmd=SurfaceCommandBrokerChecks.Command(surfacedObs,"helo-cruise");
        heloCmd.ActorId=surfacedObs.OwnUnits[1].ActorId;heloCmd.Kind=CommandKind.SetSpeed;heloCmd.Waypoints=null;
        heloCmd.NavigationPolicy=NavigationPolicy.Unspecified;heloCmd.SpeedKnots=110;
        Check(broker.Submit(ContractJson.Encode(heloCmd),wall-9).Stage==FeedbackStage.Queued && broker.ApplyNext(wall-8) &&
            helo.Speed.CommandSpeedInKnots==110f,
            "helicopter accepts speed command up to _maxSpeedSeaLevel");
    }

    private static void FittedControlsAcrossDomains()
    {
        var side=PlayerObservationChecks.World();side._taskforceUnits.Clear();
        var sub=new SeaPower.Submarine();var mobile=new SeaPower.LandUnit {_isMobileAndCanMove=true};var fixedSite=new SeaPower.LandUnit();
        side._taskforceUnits.Add(sub);side._taskforceUnits.Add(mobile);side._taskforceUnits.Add(fixedSite);
        var tow=new SeaPower.SensorSystemSonar {_parentTowedSystem=new SeaPower.TowedSystem(),IsActiveSensor=true};
        sub._obp._sensorSystems.Add(tow);sub._obp._towedSonarSystems.Add(tow);
        var hull=new SeaPower.SensorSystemSonar {IsActiveSensor=true};hull.IsOn.Value=true;
        sub._obp._sensorSystems.Add(hull);
        var ecmA=new SeaPower.SensorSystemECM();var ecmB=new SeaPower.SensorSystemECM();ecmA.IsOn.Value=true;
        fixedSite._obp._sensorSystems.AddRange(new[]{ecmA,ecmB});
        foreach (var actor in new SeaPower.ObjectBase[]{sub,fixedSite})
        {
            actor.AmmunitionNameToAmmunitionDictionary.Add("fitted",new SeaPower.Ammunition {_ap=new SeaPower.AmmunitionParameters {
                _type=actor==sub ? SeaPower.Ammunition.Type.Torpedo : SeaPower.Ammunition.Type.Missile}});
            actor.AmmunitionAmountDictionary.Add("fitted",2);
        }
        var game=Assembly.GetExecutingAssembly();
        var source=new NativePlayerObservationSource(game,"fitted-domains",allowSurfaceCommands:true,surfaceEngagementMode:NativeSurfaceEngagement.PlatformMode);
        var nav=new NativeSurfaceNavigation(game,source,true);var controls=new NativePlatformControls(game,source);var engagement=new NativeSurfaceEngagement(game,source);
        Check(nav.TrySelectOwnedPlatform(source.Capture().Observation!,(_,_)=>true),"owned platform profile works without any surface ships");
        var broker=new SurfaceCommandBroker(nav,engagement,controls:controls);long wall=1000;
        ObservationEnvelope Capture()
        {
            var row=source.Capture(wall).Observation!;controls.ProjectCapabilities(row);nav.ProjectCapabilities(row);engagement.ProjectCapabilities(row);
            broker.Retain(row,wall);wall+=10;return row;
        }
        CommandFeedback Apply(CommandEnvelope cmd)
        {
            Check(broker.Submit(ContractJson.Encode(cmd),wall-9).Stage==FeedbackStage.Queued && broker.ApplyNext(wall-8) &&
                broker.TryTakeFeedback(out _),"generic command reaches the native platform path");
            return broker.Submit(ContractJson.Encode(cmd),wall-7);
        }
        var snapshot=Capture();var unit=snapshot.OwnUnits[0];
        var sensor=Array.Find(unit.PlatformControls!.Settings,s=>s.Powered.HasValue)!;
        Check(unit.Kind==UnitKind.Submarine && !sensor.CoveredBySensorGroup && sensor.Value=="stowed" && sensor.Powered==false &&
            sensor.MinimumDeployKnots==5 && sensor.MaximumDeployKnots==25,"one fitted tow, distinct native state, power and limits");
        Check(Array.Find(unit.PlatformControls.Settings,s=>s.SettingId=="sensor-group-active-sonar")!.Value=="off" &&
            Array.Find(unit.PlatformControls.Settings,s=>s.SettingId=="sensor-1")!.CoveredBySensorGroup &&
            Array.Find(snapshot.OwnUnits[2].PlatformControls!.Settings,s=>s.SettingId=="sensor-group-ecm")!.Value=="mixed",
            "fitted hull modes and fixed-site ECM group by equipment, with raw device rows retained");
        Check(snapshot.OwnUnits[1].Navigation.Availability==Availability.Eligible && snapshot.OwnUnits[2].Navigation.Availability!=Availability.Eligible,
            "native mobility, not land kind, determines movement");
        var deploy=SurfaceCommandBrokerChecks.Command(snapshot,"deploy-one");deploy.Kind=CommandKind.SetPlatformSetting;
        deploy.NavigationPolicy=NavigationPolicy.Unspecified;deploy.Waypoints=null;deploy.SettingId=sensor.SettingId;deploy.SettingValue="deploy";
        Check(Apply(deploy).Stage==FeedbackStage.Completed,"fitted tow requested through the device setting");
        snapshot=Capture();sensor=Array.Find(snapshot.OwnUnits[0].PlatformControls!.Settings,s=>s.SettingId==deploy.SettingId)!;
        Check(sensor.Powered==true && sensor.Value=="deploying","power and actual deployment state stay separate after acknowledgement");
        var groupMode=SurfaceCommandBrokerChecks.Command(snapshot,"hull-active-group");groupMode.Kind=CommandKind.SetPlatformSetting;
        groupMode.NavigationPolicy=NavigationPolicy.Unspecified;groupMode.Waypoints=null;groupMode.SettingId="sensor-group-active-sonar";groupMode.SettingValue="on";
        Check(Apply(groupMode).Stage==FeedbackStage.Completed && hull._sonar.IsActive.Value && !tow._sonar.IsActive.Value,
            "active-sonar group uses the native mode on powered hull sonar, leaving the tow alone");
        groupMode.CommandId="ecm-power-group";groupMode.ActorId=snapshot.OwnUnits[2].ActorId;groupMode.SettingId="sensor-group-ecm";
        Check(Apply(groupMode).Stage==FeedbackStage.Completed && ecmA.IsOn.Value && ecmB.IsOn.Value,
            "ordinary sensor groups use the same owned settings path beyond surface radar and sonar");
        var tune=SurfaceCommandBrokerChecks.Command(snapshot,"active-mode");tune.Kind=CommandKind.SetPlatformSetting;
        tune.NavigationPolicy=NavigationPolicy.Unspecified;tune.Waypoints=null;tune.SettingId="mode-"+sensor.SettingId;tune.SettingValue="active";
        Check(Apply(tune).Stage==FeedbackStage.Completed && tow._sonar.IsActive.Value && tow._parentTowedSystem!.TowedSystemState==SeaPower.TowedSystem.SystemState.Deploying,
            "mode changes the selected sonar without changing deployment state");
        for (int i=0;i<snapshot.OwnUnits.Length;i+=2)
        {
            var actor=snapshot.OwnUnits[i];var fire=SurfaceCommandBrokerChecks.Command(snapshot,"fitted-shot-"+i);
            fire.ActorId=actor.ActorId;fire.Kind=CommandKind.EngageContact;fire.NavigationPolicy=NavigationPolicy.Unspecified;
            fire.WeaponId=actor.SurfaceWeapons!.Entries[0].WeaponId;fire.Rounds=1;
            Check(Apply(fire).Stage==FeedbackStage.TaskAdmitted,"compatible inventory on a submarine or fixed site reaches the shared native queue");
        }
        Check(sub._currentEngageTasks.Count==1 && fixedSite._currentEngageTasks.Count==1 && broker.TryStop(out _),
            "separate native request ownership across domains");
    }

    private static void RadarRolesAndRelativeWaypoint()
    {
        var side=PlayerObservationChecks.World();side._taskforceUnits.Clear();
        var screen=new SeaPower.Vessel();var anchor=new SeaPower.Vessel();side._taskforceUnits.Add(screen);side._taskforceUnits.Add(anchor);
        var a=new SeaPower.SensorSystemRadar();var b=new SeaPower.SensorSystemRadar();var s=new SeaPower.SensorSystemRadar();
        a.IsOn.Value=true;
        screen._obp._airSearchRadars.Add(a);screen._obp._airSearchRadars.Add(b);screen._obp._surfaceSearchRadars.Add(s);
        screen._obp._sensorSystems.AddRange(new[]{a,b,s});
        var prior=new SeaPower.GoToRelativePoint {_baseObject=screen};screen._userRoot.AddTaskNow(prior);
        var priorLink=screen._userRoot.outConnections[0];
        var game=Assembly.GetExecutingAssembly();
        var source=new NativePlayerObservationSource(game,"screen-orders",allowSurfaceCommands:true,surfaceEngagementMode:NativeSurfaceEngagement.PlatformMode);
        var nav=new NativeSurfaceNavigation(game,source,true);var controls=new NativePlatformControls(game,source);
        Check(nav.TrySelectOwnedPlatform(source.Capture().Observation!,(_,_)=>true),"owned screen profile selected");
        var snapshot=source.Capture(1000).Observation!;controls.ProjectCapabilities(snapshot);nav.ProjectCapabilities(snapshot);
        var settings=snapshot.OwnUnits[0].PlatformControls!.Settings;
        Check(Array.Find(settings,x=>x.SettingId=="radar-air-search")!.Value=="mixed" &&
            Array.Find(settings,x=>x.SettingId=="sensor-0") is { Choices.Length:0,CoveredBySensorGroup:true } &&
            !Array.Exists(settings,x=>x.SettingId=="sensor-group-other-radar"),"role summary and read-only individual states without redundant group rows");
        var enable=SurfaceCommandBrokerChecks.Command(snapshot,"radar-role");enable.Kind=CommandKind.SetPlatformSetting;
        enable.Waypoints=null;enable.NavigationPolicy=NavigationPolicy.Unspecified;enable.SettingId="radar-air-search";enable.SettingValue="on";
        Check(controls.TryApply(enable,out _) && a.IsOn.Value && b.IsOn.Value && !s.IsOn.Value,"bulk role changes only the addressed stock radar list");
        enable.SettingId="sensor-2";Check(!controls.TryApply(enable,out _) && !s.IsOn.Value,"individual radar authoring is refused by the executor too");

        var broker=new SurfaceCommandBroker(nav,controls:controls);broker.Retain(snapshot,1000);
        var move=SurfaceCommandBrokerChecks.Command(snapshot,"relative");move.Waypoints=null;
        move.RelativeWaypoint=new RelativeWaypoint {ReferenceActorId=snapshot.OwnUnits[1].ActorId,BearingDegrees=90,DistanceNauticalMiles=2,
            RotateWithReference=true,HoldStation=true};
        Check(broker.Submit(ContractJson.Encode(move),1001).Stage==FeedbackStage.Queued && broker.ApplyNext(1002) &&
            broker.TryTakeFeedback(out var staged) && staged!.Stage==FeedbackStage.TaskAdmitted,"relative reference crosses the real native broker boundary");
        var task=(SeaPower.GoToRelativePoint)((NodeCanvas.BehaviourTrees.ActionNode)screen._userRoot.outConnections[0].targetNode).task;
        Check(ReferenceEquals(task.target.value,anchor) && Math.Abs(task.relativePosition.value.x-55.118992f)<.001f &&
            Math.Abs(task.relativePosition.value.z)<.001f && task.rotatesWithTarget.value && !task._isReachable && !task.setHeight.value &&
            task._timeToFollow.value==float.MaxValue && ReferenceEquals(screen._userRoot.outConnections[1],priorLink),"native rotation/hold, units and exact route preservation");
        task.status=NodeCanvas.Framework.Status.Running;task.targetPosition.value=new SeaPower.GeoPosition(31,42);screen.CommandPosition=task.targetPosition.value;
        Check(broker.PollNative() && broker.TryTakeFeedback(out var running) && running!.Stage==FeedbackStage.NativeTaskRunning &&
            nav.Inspect(move.ActorId).ActiveRelativeTarget!.LongitudeDegrees==42,"report native last commanded target, not a host calculation");
        anchor.Owned=false;
        Check(broker.PollNative() && broker.TryTakeFeedback(out var lost) && lost!.InterruptionCheck=="relative_anchor_unavailable" &&
            lost.ReasonCode=="native_interruption_exact_task_released" && screen._userRoot.outConnections.Count==1 &&
            ReferenceEquals(screen._userRoot.outConnections[0],priorLink),"loss of anchor releases only the exact relative task");
        anchor.Owned=true;
        move.RelativeWaypoint.BearingDegrees=0;move.RelativeWaypoint.DistanceNauticalMiles=6;
        move.RelativeWaypoint.RotateWithReference=false;move.RelativeWaypoint.HoldStation=false;
        Check(nav.TryStart(snapshot.SceneGeneration,move.ActorId,null,out _,out _,relative:move.RelativeWaypoint),"stock-chart true bearing waypoint admitted");
        var fixedOffset=(SeaPower.GoToRelativePoint)((NodeCanvas.BehaviourTrees.ActionNode)screen._userRoot.outConnections[0].targetNode).task;
        // The authored chart's x axis is latitude. A six-mile northward instrument point is +0.1 in that chart.
        Check(!fixedOffset.rotatesWithTarget.value && fixedOffset._isReachable && Math.Abs(fixedOffset.relativePosition.value.x-.1f)<.00001f &&
            fixedOffset.relativePosition.value.z==0,"true frame is projected once through native chart conversion, not the heading-frame vector");
        Check(nav.TryStopOwned(move.ActorId,out _),"fixed relative waypoint is exactly cancellable");

        // Tool parity: fixed land installations never advertise visual_identify; visual_identify calls Order.setOrder;
        // jam-track sets _associatedTarget; snorkel enforces depth/speed limits and exposes bounds.
        {
            var pSide=PlayerObservationChecks.World();pSide._taskforceUnits.Clear();
            var ship=new SeaPower.Vessel();ship._obp._visualSensors.Add(new SeaPower.SensorSystem());
            var ecm=new SeaPower.SensorSystemECM();ecm.IsOn.Value=true;ship._obp._ecmSystems.Add(ecm);
            var sam=new SeaPower.LandUnit();sam._obp._visualSensors.Add(new SeaPower.SensorSystem());
            var sub=new SeaPower.Submarine();sub.SP._snorkelMast=new SeaPower.SnorkelMastSystem {MaxForwardVelocity=10f};sub.IsSubmerged.Value=true;
            pSide._taskforceUnits.Add(ship);pSide._taskforceUnits.Add(sam);pSide._taskforceUnits.Add(sub);
            var track=(SeaPower.Vehicle)pSide.PlottingTable.Vehicles[0]!;var enemy=new SeaPower.Vessel {Owned=false,PublishedVehicle=track};
            track.AllowExecutionTargetRead=true;track.ExecutionTarget=enemy;track.ReportingSide=pSide;
            var pSource=new NativePlayerObservationSource(game,"parity-controls",allowSurfaceCommands:true,surfaceEngagementMode:NativeSurfaceEngagement.PlatformMode);
            var pNav=new NativeSurfaceNavigation(game,pSource,true);var pCtrl=new NativePlatformControls(game,pSource);var pEng=new NativeSurfaceEngagement(game,pSource);
            Check(pNav.TrySelectOwnedPlatform(pSource.Capture().Observation!,(_,_)=>true),"parity profile selected");
            var pRow=pSource.Capture(2000).Observation!;pCtrl.ProjectCapabilities(pRow);pNav.ProjectCapabilities(pRow);pEng.ProjectCapabilities(pRow);
            Check(pRow.OwnUnits[0].PlatformControls!.CanVisualIdentify && !pRow.OwnUnits[1].PlatformControls!.CanVisualIdentify,
                "mobile ship can visually identify; fixed land installation cannot");
            var snorkelRow=Array.Find(pRow.OwnUnits[2].PlatformControls!.Settings,x=>x.SettingId=="snorkel")!;
            Check(snorkelRow.MaximumDepthFeet==45 && snorkelRow.MaximumDeployKnots==10,"snorkel setting reports periscope depth and max speed");
            var pBroker=new SurfaceCommandBroker(pNav,pEng,controls:pCtrl);pBroker.Retain(pRow,2000);
            // visual-identify uses Order.setOrder
            var vid=SurfaceCommandBrokerChecks.Command(pRow,"vid-1");vid.Kind=CommandKind.SetPlatformSetting;vid.Waypoints=null;vid.NavigationPolicy=NavigationPolicy.Unspecified;
            vid.SettingId="visual-identify";vid.SettingValue="start";vid.TrackId="track-7001";
            Check(pBroker.Submit(ContractJson.Encode(vid),2001).Stage==FeedbackStage.Queued && pBroker.ApplyNext(2002) && pBroker.TryTakeFeedback(out var vidFb) && vidFb!.Stage==FeedbackStage.Completed &&
                ship.CurrentOrder.Value!.SetOrderCalls==1 && ReferenceEquals(ship.CurrentOrder.Value.Target,enemy),"visual-identify invokes Order.setOrder with target");
            // jam-track sets _associatedTarget and re-targeting the same contact stays idempotent instead of toggling jamming off.
            var jTrack=SurfaceCommandBrokerChecks.Command(pRow,"jam-t1");jTrack.Kind=CommandKind.SetPlatformSetting;jTrack.Waypoints=null;jTrack.NavigationPolicy=NavigationPolicy.Unspecified;
            jTrack.SettingId="jam-track";jTrack.SettingValue="start";jTrack.TrackId="track-7001";
            Check(pBroker.Submit(ContractJson.Encode(jTrack),2003).Stage==FeedbackStage.Queued && pBroker.ApplyNext(2004) && pBroker.TryTakeFeedback(out var jtFb) && jtFb!.Stage==FeedbackStage.Completed &&
                ReferenceEquals(ecm._associatedTarget,enemy) && !ecm._geoPositionTargeted,"jam-track targets contact handle via JamTask");
            Check(pCtrl.TryApply(jTrack,out _) && ReferenceEquals(ecm._associatedTarget,enemy),"re-issuing jam-track on the same contact does not toggle jamming off");
            // Active jamming & visual-identify state are projected cleanly on PlatformControls using only admitted plot tracks.
            var pRowActive=pSource.Capture(2005).Observation!;pCtrl.ProjectCapabilities(pRowActive);
            var activeControls=pRowActive.OwnUnits[0].PlatformControls!;
            Check(activeControls.JammingActive && activeControls.JammingTrackIds is ["track-7001"] && !activeControls.JammingPoint &&
                activeControls.VisualIdentifyActive && activeControls.VisualIdentifyTrackId=="track-7001" &&
                ContractValidation.Observation(pRowActive,true)==null,
                "active jam-track and visual-identify expose admitted track_ids on PlatformControls");
            var jPoint=SurfaceCommandBrokerChecks.Command(pRowActive,"jam-p1");jPoint.Kind=CommandKind.SetPlatformSetting;jPoint.NavigationPolicy=NavigationPolicy.Unspecified;
            jPoint.SettingId="jam-point";jPoint.SettingValue="start";jPoint.Waypoints=new[]{new GeoPoint {LatitudeDegrees=32,LongitudeDegrees=18}};
            Check(pCtrl.TryApply(jPoint,out _),"jam-point succeeds");
            var pRowPoint=pSource.Capture(2006).Observation!;pCtrl.ProjectCapabilities(pRowPoint);
            Check(pRowPoint.OwnUnits[0].PlatformControls!.JammingActive && pRowPoint.OwnUnits[0].PlatformControls!.JammingPoint &&
                pRowPoint.OwnUnits[0].PlatformControls!.JammingTrackIds==null && ContractValidation.Observation(pRowPoint,true)==null,
                "active jam-point sets jamming_point without stale track IDs");
            ecm._ecm.ceaseOffensiveJam();
            // visual-identify rejects when native Order.setOrder reverts to None.
            ship.CurrentOrder.Value=new SeaPower.Order {RejectIdentify=true};
            Check(!pCtrl.TryApply(vid,out string vidReject) && vidReject=="native_visual_identification_unavailable","visual-identify verifies OrderType stayed Identify");
            ship.CurrentOrder.Value=new SeaPower.Order();
            // Towed-array deploy preflights Sea Power's speed/depth/surfaced gates instead of returning silent stage=8.
            var towSensor=new SeaPower.SensorSystemSonar {_parentTowedSystem=new SeaPower.TowedSystem(),TowedSpeedOk=false};
            ship._obp._towedSonarSystems.Add(towSensor);
            var pRow2=pSource.Capture(2005).Observation!;pCtrl.ProjectCapabilities(pRow2);
            var towId=Array.Find(pRow2.OwnUnits[0].PlatformControls!.Settings,x=>x.SettingId.StartsWith("sensor-tow-",StringComparison.Ordinal))!.SettingId;
            var towCmd=SurfaceCommandBrokerChecks.Command(pRow2,"tow-fast");towCmd.Kind=CommandKind.SetPlatformSetting;towCmd.Waypoints=null;towCmd.NavigationPolicy=NavigationPolicy.Unspecified;
            towCmd.SettingId=towId;towCmd.SettingValue="deploy";
            Check(!pCtrl.TryApply(towCmd,out string towSpeedReason) && towSpeedReason=="towed_speed_out_of_range" && !towSensor.IsOn.Value,"towed array deploy rejects outside speed bounds");
            towSensor.TowedSpeedOk=true;towSensor.TooShallow=true;
            Check(!pCtrl.TryApply(towCmd,out string towShallowReason) && towShallowReason=="water_too_shallow" && !towSensor.IsOn.Value,"towed array deploy rejects in shallow water");
            towSensor.TooShallow=false;
            Check(pCtrl.TryApply(towCmd,out _) && towSensor.IsOn.Value,"towed array deploy succeeds when deploy conditions are satisfied");
            // Towed sonar search depth projects as depth-<id>, toggles above_layer/below_layer, and supports atomic deploy_below_layer.
            var depthSetting=Array.Find(pRow2.OwnUnits[0].PlatformControls!.Settings,x=>x.SettingId=="depth-"+towId);
            Check(depthSetting!=null && depthSetting.Value=="above_layer" && depthSetting.Choices is ["above_layer","below_layer"],
                "towed sonar projects depth-<id> search depth setting");
            var depthCmd=SurfaceCommandBrokerChecks.Command(pRow2,"tow-depth");depthCmd.Kind=CommandKind.SetPlatformSetting;depthCmd.Waypoints=null;depthCmd.NavigationPolicy=NavigationPolicy.Unspecified;
            depthCmd.SettingId="depth-"+towId;depthCmd.SettingValue="below_layer";
            Check(pCtrl.TryApply(depthCmd,out _) && towSensor.SearchBelowLayer.Value,"depth-<id> sets SearchBelowLayer below_layer");
            depthCmd.SettingValue="above_layer";
            Check(pCtrl.TryApply(depthCmd,out _) && !towSensor.SearchBelowLayer.Value,"depth-<id> sets SearchBelowLayer above_layer");
            towSensor.Disable(false);
            towCmd.SettingValue="deploy_below_layer";
            Check(pCtrl.TryApply(towCmd,out _) && towSensor.IsOn.Value && towSensor.SearchBelowLayer.Value,"deploy_below_layer atomically sets SearchBelowLayer and deploys");
            // Wire-guided torpedo control (control-wire-torpedo) enforces launcher ownership, on-wire state, depth/speed/cut_wire.
            var wireTorp=new SeaPower.Torpedo {_isLaunched=true,_onWire=true,_launchPlatform=sub,WireDepthAllowed=true,InstanceIdValue=777};
            wireTorp._ap._torpedoSpeedSettings.Add(new UnityEngine.Vector2 {x=28f,y=200f});
            wireTorp._ap._torpedoSpeedSettings.Add(new UnityEngine.Vector2 {x=40f,y=140f});
            wireTorp._ap._torpedoSpeedSettings.Add(new UnityEngine.Vector2 {x=55f,y=90f});
            wireTorp._ap._maxSpeedOnWireInKnots=40f;wireTorp._ap._maxDepthUnity=5.0f;
            pSide._taskforceWeapons.Add(wireTorp);
            var wireCmd=SurfaceCommandBrokerChecks.Command(pRow2,"wire-1");wireCmd.ActorId=pRow2.OwnUnits[2].ActorId;wireCmd.Kind=CommandKind.SetPlatformSetting;wireCmd.Waypoints=null;wireCmd.NavigationPolicy=NavigationPolicy.Unspecified;
            wireCmd.SettingId="control-wire-torpedo";wireCmd.SettingValue="start";wireCmd.ShotId="shot-777";wireCmd.WireDepthFeet=350;wireCmd.WireSpeedIndex=1;
            Check(pCtrl.TryApply(wireCmd,out string wireReason) && wireReason=="native_wire_torpedo_ordered_check_observation" &&
                wireTorp.OrderedWireDepthFeet.Value==350f && wireTorp.SpeedSetting.Value==1 && wireTorp._onWire,
                "control-wire-torpedo applies depth and speed on launcher-owned on-wire torpedo");
            var wrongOwnerWire=SurfaceCommandBrokerChecks.Command(pRow2,"wire-wrong");wrongOwnerWire.ActorId=pRow2.OwnUnits[0].ActorId;wrongOwnerWire.Kind=CommandKind.SetPlatformSetting;wrongOwnerWire.Waypoints=null;wrongOwnerWire.NavigationPolicy=NavigationPolicy.Unspecified;
            wrongOwnerWire.SettingId="control-wire-torpedo";wrongOwnerWire.SettingValue="start";wrongOwnerWire.ShotId="shot-777";wrongOwnerWire.CutWire=true;
            Check(!pCtrl.TryApply(wrongOwnerWire,out string wrongOwnerReason) && wrongOwnerReason=="wire_torpedo_not_found" && wireTorp._onWire,
                "another unit cannot control or cut another submarine's wire torpedo");
            wireCmd.WireDepthFeet=null;wireCmd.WireSpeedIndex=null;wireCmd.CutWire=true;
            Check(pCtrl.TryApply(wireCmd,out _) && !wireTorp._onWire,"cut_wire invokes CommandCutWire on the owned torpedo");
            Check(!pCtrl.TryApply(wireCmd,out string offWireReason) && offWireReason=="torpedo_not_on_wire","off-wire torpedo rejects further wire orders");
            // Towed decoy (_towedSystems with _isDecoySystem=true, DecoySystem.IsTowedSensor==false) projects as decoy-tow-0,
            // preflights speed/depth gates, deploys/retracts via Enable/Disable, and respects inoperable state.
            var decoyTow=new SeaPower.TowedSystem {_isDecoySystem=true};
            decoyTow.DisplayName.Value="AN/SLQ-25 Nixie";
            var decoy=new SeaPower.DecoySystem {_parentTowedSystem=decoyTow,TowedSpeedOk=false};
            decoy.DisplayName.Value="";
            decoyTow._towedDecoy=decoy;
            ship._obp._towedSystems.Add(decoyTow);
            var pRowDecoy=pSource.Capture(2006).Observation!;pCtrl.ProjectCapabilities(pRowDecoy);
            var decoySetting=Array.Find(pRowDecoy.OwnUnits[0].PlatformControls!.Settings,x=>x.SettingId=="decoy-tow-0");
            Check(decoySetting!=null && decoySetting.Label=="AN/SLQ-25 Nixie" && !decoySetting.CoveredBySensorGroup && decoySetting.Value=="stowed" &&
                decoySetting.Powered==false && decoySetting.MinimumDeployKnots==5 && decoySetting.MaximumDeployKnots==25 &&
                decoySetting.Choices is ["deploy","retract"] && ContractValidation.Observation(pRowDecoy,true)==null,
                "towed decoy projects on PlatformControls with fallback TowedSystem label and deploy bounds");
            var decoyCmd=SurfaceCommandBrokerChecks.Command(pRowDecoy,"decoy-deploy");decoyCmd.Kind=CommandKind.SetPlatformSetting;decoyCmd.Waypoints=null;decoyCmd.NavigationPolicy=NavigationPolicy.Unspecified;
            decoyCmd.SettingId="decoy-tow-0";decoyCmd.SettingValue="deploy";
            Check(!pCtrl.TryApply(decoyCmd,out string decoySpeedReason) && decoySpeedReason=="towed_speed_out_of_range" && !decoy.IsOn.Value,"towed decoy deploy rejects outside speed bounds");
            decoy.TowedSpeedOk=true;decoy.TooShallow=true;
            Check(!pCtrl.TryApply(decoyCmd,out string decoyShallowReason) && decoyShallowReason=="water_too_shallow" && !decoy.IsOn.Value,"towed decoy deploy rejects in shallow water");
            decoy.TooShallow=false;
            Check(pCtrl.TryApply(decoyCmd,out _) && decoy.IsOn.Value && decoyTow.TowedSystemState==SeaPower.TowedSystem.SystemState.Deploying,"towed decoy deploy invokes Enable and starts deploying");
            decoyCmd.SettingValue="retract";
            Check(pCtrl.TryApply(decoyCmd,out _) && !decoy.IsOn.Value && decoyTow.TowedSystemState==SeaPower.TowedSystem.SystemState.Retracting,"towed decoy retract invokes Disable and starts retracting");
            decoy.Inoperable.Value=true;
            Check(!pCtrl.TryApply(decoyCmd,out string decoyInop) && decoyInop=="fitted_system_inoperable","inoperable towed decoy rejects commands");
            decoy.Inoperable.Value=false;
            // Submarine mast radar refuses below periscope depth and succeeds at periscope depth.
            var subMastRadar=new SeaPower.SensorSystemRadar {_isSubmarineMast=true};
            sub._obp._surfaceSearchRadars.Add(subMastRadar);sub._obp._sensorSystems.Add(subMastRadar);
            sub.BelowPeriscopeDepth=true;
            var mastCmd=SurfaceCommandBrokerChecks.Command(pRow2,"sub-mast");mastCmd.ActorId=pRow2.OwnUnits[2].ActorId;mastCmd.Kind=CommandKind.SetPlatformSetting;mastCmd.Waypoints=null;mastCmd.NavigationPolicy=NavigationPolicy.Unspecified;
            mastCmd.SettingId="radar-surface-search";mastCmd.SettingValue="on";
            Check(!pCtrl.TryApply(mastCmd,out string mastDeepReason) && mastDeepReason=="submarine_below_periscope_depth" && !subMastRadar.IsOn.Value,"submerged submarine radar mast refuses below periscope depth");
            sub.BelowPeriscopeDepth=false;
            Check(pCtrl.TryApply(mastCmd,out _) && subMastRadar.IsOn.Value,"submarine radar mast raises at periscope depth");
            // Submarine SetSpeed syncs _telegraph and _previousTelegraphSetting so alignment exit preserves speed.
            var subSpd=SurfaceCommandBrokerChecks.Command(pRow2,"sub-spd");subSpd.ActorId=pRow2.OwnUnits[2].ActorId;subSpd.Kind=CommandKind.SetSpeed;subSpd.Waypoints=null;subSpd.NavigationPolicy=NavigationPolicy.Unspecified;subSpd.SpeedKnots=19;
            Check(pCtrl.TryApply(subSpd,out _) && sub._telegraph==3 && sub._previousTelegraphSetting==3 && sub.Speed.CommandSpeedInKnots==19,"submarine SetSpeed syncs telegraph alongside Knots");
            // Snorkel refuses when below periscope depth or too fast, then succeeds when within limits.
            var sn=SurfaceCommandBrokerChecks.Command(pRow,"sn-deep");sn.ActorId=pRow.OwnUnits[2].ActorId;sn.Kind=CommandKind.SetPlatformSetting;sn.Waypoints=null;sn.NavigationPolicy=NavigationPolicy.Unspecified;
            sn.SettingId="snorkel";sn.SettingValue="raise";
            sub.BelowPeriscopeDepth=true;
            Check(!pCtrl.TryApply(sn,out string deepReason) && deepReason=="submarine_below_periscope_depth" && !sub.SP._snorkelMast.Raised,"snorkel refuses below periscope depth");
            sub.BelowPeriscopeDepth=false;sub._velocityInKnots=15f;
            Check(!pCtrl.TryApply(sn,out string fastReason) && fastReason=="submarine_speed_exceeds_snorkel_limit" && !sub.SP._snorkelMast.Raised,"snorkel refuses above max speed");
            sub._velocityInKnots=8f;
            Check(pCtrl.TryApply(sn,out _) && sub.SP._snorkelMast.Raised,"snorkel raises within depth and speed bounds");

            // Native standing orders via set-doctrine (surface ship, player fighter, submarine refusal, opponent player-only refusal).
            var companionOrders=new NativeCompanionOrders(typeof(SeaPower.ObjectBase).Assembly,pSource);
            pCtrl.Companion=companionOrders;
            var fighter=new SeaPower.Aircraft();fighter._obp._unitRoles.Add(SeaPower.DeckRole.Fighter);
            fighter.FighterDoNotEngageAntiShipMissilesDoctrine.Value=true;
            pSide._taskforceUnits.Add(fighter);
            var dRow=pSource.Capture().Observation!;
            CommandEnvelope DocCmd(ObservationEnvelope obs,string id,string actorId,string settingValue)
            {
                var c=SurfaceCommandBrokerChecks.Command(obs,id);
                c.ActorId=actorId;c.Kind=CommandKind.SetPlatformSetting;c.Waypoints=null;c.NavigationPolicy=NavigationPolicy.Unspecified;
                c.SettingId="set-doctrine";c.SettingValue=settingValue;return c;
            }
            var shipDoc=DocCmd(dRow,"doc-ship",dRow.OwnUnits[0].ActorId,"tight");
            shipDoc.SprintAndDrift=true;shipDoc.AllowAlignment=false;shipDoc.AaSalvoSize="two";
            Check(pCtrl.TryApply(shipDoc,out _) && ship._weaponStatus==SeaPower.ObjectBase.WeaponStatus.Tight &&
                ship.SprintAndDriftDoctrine.Value && ship.TacticalDoctrine.AllowAlignment.IsSet && !ship.TacticalDoctrine.AllowAlignment.Value &&
                ship.TacticalDoctrine.AASalvoSize.IsSet && ship.TacticalDoctrine.AASalvoSize.Value==SeaPower.TacticalDoctrine.PlayerAASalvoSize.Two,
                "combined set-doctrine applies posture, sprint_and_drift, allow_alignment, and aa_salvo_size atomically on player ship");
            var shipPartialFail=DocCmd(dRow,"doc-ship-fail",dRow.OwnUnits[0].ActorId,"hold");
            shipPartialFail.SprintAndDrift=false;shipPartialFail.FightersEngageAshm=true;
            Check(!pCtrl.TryApply(shipPartialFail,out _) && ship._weaponStatus==SeaPower.ObjectBase.WeaponStatus.Tight && ship.SprintAndDriftDoctrine.Value,
                "rejected combined set-doctrine mutates no native setting");
            var subDoc=DocCmd(dRow,"doc-sub",dRow.OwnUnits[2].ActorId,"update");subDoc.SprintAndDrift=true;
            Check(!pCtrl.TryApply(subDoc,out _) && !sub.SprintAndDriftDoctrine.Value,"submarines reject sprint_and_drift");
            var ftrDoc=DocCmd(dRow,"doc-ftr",dRow.OwnUnits[3].ActorId,"update");ftrDoc.FightersEngageAshm=true;
            Check(pCtrl.TryApply(ftrDoc,out _) && fighter.TacticalDoctrine.FightersDoNotEngageAntiShipMissiles.IsSet &&
                !fighter.TacticalDoctrine.FightersDoNotEngageAntiShipMissiles.Value && !fighter.FighterDoNotEngageAntiShipMissilesDoctrine.Value,
                "fighters_engage_ashm=true clears both TacticalDoctrine and legacy FighterDoNotEngageAntiShipMissilesDoctrine");

            var oppSide=new SeaPower.Taskforce {Side=3};oppSide.PlottingTable.ReportingSide=oppSide;
            var oppShip=new SeaPower.Vessel {Owned=false,AllowNonPlayerRead=true,_taskforce=oppSide};
            var oppFighter=new SeaPower.Aircraft {Owned=false,AllowNonPlayerRead=true,_taskforce=oppSide};oppFighter._obp._unitRoles.Add(SeaPower.DeckRole.Fighter);
            oppSide._taskforceUnits.Add(oppShip);oppSide._taskforceUnits.Add(oppFighter);
            SeaPower.Globals._enemyTaskforce=oppSide;
            var oppSrc=new NativePlayerObservationSource(game,"opp-doctrine-ctrl",allowSurfaceCommands:true,surfaceEngagementMode:NativeSurfaceEngagement.PlatformMode,opposing:true);
            var oppCtrl=new NativePlatformControls(game,oppSrc) {Companion=new NativeCompanionOrders(game,oppSrc)};
            var oppRow=oppSrc.Capture().Observation!;
            var oppShipOk=DocCmd(oppRow,"doc-opp-ok",oppRow.OwnUnits[0].ActorId,"update");oppShipOk.SprintAndDrift=true;oppShipOk.AllowAlignment=false;
            Check(oppCtrl.TryApply(oppShipOk,out _) && oppShip.SprintAndDriftDoctrine.Value && !oppShip.TacticalDoctrine.AllowAlignment.Value,
                "opponent ships accept shared sprint_and_drift and allow_alignment");
            var oppShipSalvo=DocCmd(oppRow,"doc-opp-salvo",oppRow.OwnUnits[0].ActorId,"update");oppShipSalvo.AaSalvoSize="one";
            Check(!oppCtrl.TryApply(oppShipSalvo,out _),"opponent ships reject player-only aa_salvo_size");
            var oppFtrDoc=DocCmd(oppRow,"doc-opp-ftr",oppRow.OwnUnits[1].ActorId,"update");oppFtrDoc.FightersEngageAshm=true;
            Check(!oppCtrl.TryApply(oppFtrDoc,out _),"opponent fighters reject player-only fighters_engage_ashm");

            // ContractValidation rejects empty update, invalid aa_salvo_size, and stray doctrine fields.
            var ctx=new AdmissionContext {
                SessionId=dRow.SessionId,SceneGeneration=dRow.SceneGeneration,ObjectiveGeneration=dRow.ObjectiveGeneration,
                ExecutionProfileId=dRow.ExecutionProfileId,ActorId=dRow.OwnUnits[0].ActorId,SourceSnapshotSequence=dRow.SnapshotSequence,SourceSnapshotKnown=true,
                ControlledActorIds=new System.Collections.Generic.HashSet<string>{dRow.OwnUnits[0].ActorId},PlatformCommand=true,
                CurrentSimulationSeconds=dRow.SimulationSeconds,SourceSnapshotWallAgeMs=0,FormationControl=FormationControl.Independent};
            var emptyUpdate=DocCmd(dRow,"doc-empty",dRow.OwnUnits[0].ActorId,"update");
            Check(ContractValidation.Command(emptyUpdate,ctx)=="invalid_platform_setting","update without fields fails validation");
            var badSalvo=DocCmd(dRow,"doc-bad-salvo",dRow.OwnUnits[0].ActorId,"update");badSalvo.AaSalvoSize="four";
            Check(ContractValidation.Command(badSalvo,ctx)=="invalid_platform_setting","invalid aa_salvo_size fails validation");
            var stray=SurfaceCommandBrokerChecks.Command(dRow,"doc-stray");stray.ActorId=dRow.OwnUnits[0].ActorId;stray.Kind=CommandKind.SetPlatformSetting;
            stray.Waypoints=null;stray.NavigationPolicy=NavigationPolicy.Unspecified;stray.SettingId="emcon";stray.SettingValue="on";stray.SprintAndDrift=true;
            Check(ContractValidation.Command(stray,ctx)=="unexpected_body","doctrine fields on non-set-doctrine command fail validation");
        }
    }
}
