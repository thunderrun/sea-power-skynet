using System;
using System.Reflection;
using SeaPowerAi.Adapter.Core;
using SeaPowerAi.Contracts;

namespace SeaPowerAi.Experiment.Tests
{
    public static class SurfaceEngagementChecks
    {
        private static void Check(bool value,string name) {if (!value) throw new Exception("Surface engagement invariant: "+name);}
        private static (SeaPower.Vessel,SeaPower.Vehicle,NativePlayerObservationSource,NativeSurfaceEngagement,long,string,NativeSurfaceNavigation) World(string? mode=NativeSurfaceEngagement.HostileMode)
        {
            var side=PlayerObservationChecks.World();side._taskforceUnits.Clear();var ship=new SeaPower.Vessel();side._taskforceUnits.Add(ship);
            ship.AmmunitionNameToAmmunitionDictionary.Add("authored-point-missile",new SeaPower.Ammunition());ship.AmmunitionAmountDictionary.Add("authored-point-missile",2);
            ship.AmmunitionNameToAmmunitionDictionary.Add("authored-target-required",new SeaPower.Ammunition { _ap=new SeaPower.AmmunitionParameters {_targetRequired=true}});
            ship.AmmunitionNameToAmmunitionDictionary.Add("authored-sarh",new SeaPower.Ammunition { _ap=new SeaPower.AmmunitionParameters {_targetRequired=false,GuidanceRequiresTarget=true,NativeLabel="Authored SARH"}});
            ship.AmmunitionAmountDictionary.Add("authored-sarh",2);
            var contact=(SeaPower.Vehicle)side.PlottingTable.Vehicles[0]!;contact.ReportedRelation=SeaPower.RelationsState.Hostile;
            var source=new NativePlayerObservationSource(Assembly.GetExecutingAssembly(),"authored-engagement",allowSurfaceCommands:true,surfaceEngagementMode:mode);
            var first=source.Capture();string actor=first.Observation!.OwnUnits[0].ActorId;
            var nav=new NativeSurfaceNavigation(Assembly.GetExecutingAssembly(),source,requireExplicitSelection:true);
            Check(nav.TrySelectActor(first.SceneGeneration,actor,out _),"one independent actor selected without engagement execution");source.Capture();
            return (ship,contact,source,new NativeSurfaceEngagement(Assembly.GetExecutingAssembly(),source),first.SceneGeneration,actor,nav);
        }
        public static void Run()
        {
            var (ship,contact,source,native,scene,actor,_)=World();var weapons=native.CaptureWeapons(scene,actor);
            Check(weapons.Known && weapons.Entries.Length==1 && weapons.Entries[0].AvailableRounds==2,"native target-requirement predicate excludes guided missiles even when their raw targetRequired flag is false");
            string weapon=weapons.Entries[0].WeaponId;
            Check(native.TryStart(scene,actor,"track-7001",weapon,out string task,out _) && ship._currentEngageTasks.Count==1,"finite native point request admitted");
            var created=ship._currentEngageTasks[0];
            Check(created._shotsToFire==1 && !created.Auto && !created.Formation && created.Target.x==45 && created.Target.z==55,"one explicit round at the admitted estimate, with no underlying target lookup");
            Check(!native.Inspect().SalvoProcessed && native.Inspect().RequestPresent,"admission is not launch or satisfaction");
            var foreign=new SeaPower.EngageTask("foreign",new UnityEngine.Vector3(),ship,1,1,false,false);ship._currentEngageTasks.Add(foreign);
            Check(native.TryRelease(task,out _) && ship._currentEngageTasks.Count==1 && ReferenceEquals(ship._currentEngageTasks[0],foreign),"exact queue removal preserves unrelated native work");
            Check(!native.TryStart(scene,actor,"track-7001",weapon,out _,out string reason) && reason=="engagement_request_budget_exhausted","request budget cannot be renewed by another program");
            Check(SeaPower.Vehicle.ForbiddenReads==0,"no Vehicle.Object, true pose/class or selected-object path");

            (ship,contact,source,native,scene,actor,_)=World();weapon=native.CaptureWeapons(scene,actor).Entries[0].WeaponId;contact.ReportedRelation=SeaPower.RelationsState.Unknown;
            Check(!native.TryStart(scene,actor,"track-7001",weapon,out _,out reason) && reason=="reported_hostile_contact_required" && ship.EngagementAddCalls==0,"unknown-contact authority is not silently widened");
            (ship,contact,source,native,scene,actor,_)=World(NativeSurfaceEngagement.KnownMode);weapon=native.CaptureWeapons(scene,actor).Entries[0].WeaponId;
            contact.ReportedRelation=SeaPower.RelationsState.Unknown;contact.BearingFan=new SeaPower.FanDisplay();
            Check(!native.TryStart(scene,actor,"track-7001",weapon,out _,out _) && ship.EngagementAddCalls==0,"bearing-only data cannot invent a point even with known-contact permission");
            contact.BearingFan=null;contact.Id++;
            Check(!native.TryStart(scene,actor,"track-7001",weapon,out _,out _),"reused native plot object cannot revive an old track handle");
            (ship,contact,source,native,scene,actor,_)=World(NativeSurfaceEngagement.KnownMode);weapon=native.CaptureWeapons(scene,actor).Entries[0].WeaponId;
            contact.ReportedRelation=SeaPower.RelationsState.Neutral;
            Check(!native.TryStart(scene,actor,"track-7001",weapon,out _,out _) && ship.EngagementAddCalls==0,"known-unidentified permission does not include reported friendly/neutral contacts");
            contact.ReportedRelation=SeaPower.RelationsState.Unknown;
            Check(native.TryStart(scene,actor,"track-7001",weapon,out task,out _) && native.TryRelease(task,out _),"unknown known-position permission requires its explicit profile");

            (ship,contact,source,native,scene,actor,_)=World();weapon=native.CaptureWeapons(scene,actor).Entries[0].WeaponId;ship.ThrowAfterEngagementAdd=true;
            Check(!native.TryStart(scene,actor,"track-7001",weapon,out task,out _) && task.Length>0 && native.Inspect().RequestPresent,"partial native admission retains exact cleanup authority");
            source.Invalidate();Check(native.TryRelease(task,out _) && ship._currentEngageTasks.Count==0,"pre-retained exact cleanup survives observation invalidation");
            (ship,contact,source,native,scene,actor,_)=World();weapon=native.CaptureWeapons(scene,actor).Entries[0].WeaponId;native.TryStart(scene,actor,"track-7001",weapon,out task,out _);
            ship.EngagementRemoveNoop=true;
            Check(!native.TryRelease(task,out _) && !native.TryRelease(task,out _) && ship.EngagementRemoveCalls==1,"no-op cleanup is not success or a per-tick native deletion retry");
            (ship,contact,source,native,scene,actor,_)=World();weapon=native.CaptureWeapons(scene,actor).Entries[0].WeaponId;native.TryStart(scene,actor,"track-7001",weapon,out task,out _);
            ship.Owned=false;source.Invalidate();
            Check(!native.TryRelease(task,out _) && ship.EngagementRemoveCalls==0,"retained cleanup never mutates an actor that left controlled-side ownership");
            (ship,contact,source,native,scene,actor,_)=World(null);
            Check(!native.CaptureWeapons(scene,actor).Known && !native.TryStart(scene,actor,"track-7001","weapon-1",out _,out _) && ship.EngagementAddCalls==0,"ordinary surface/read-only modes cannot execute engagement");
            Broker();
            Handoff();
            Guided();
            SurfaceSalvos();
            MainGunAndNavigation();
            PlatformContinuousGunEngagement();
            NativeEngagementTelemetry();
            UnitLosses();
            LostObserverReferences(opposing:false);
            LostObserverReferences(opposing:true);
            HoverRange();
            Console.WriteLine("Surface engagement checks passed (authored native doubles; no game, firing or model claim).");
        }
        private static void UnitLosses()
        {
            var (own,contact,source,_,scene,actor,_)=World(NativeSurfaceEngagement.PlatformMode);
            var side=SeaPower.Globals._playerTaskforce!;
            var enemy=new SeaPower.Vessel {Owned=false,PublishedVehicle=contact};
            contact.AllowExecutionTargetRead=true;contact.ExecutionTarget=enemy;
            var missile=new SeaPower.Missile {Owned=false};
            var missileTrack=new SeaPower.Vehicle {Id=7002,Table=side.PlottingTable,ReportingSide=side,ExecutionTarget=missile,AllowExecutionTargetRead=true};
            missile.PublishedVehicle=missileTrack;side.PlottingTable.Vehicles.Add(missileTrack);
            var lost=new SeaPower.Vessel {Owned=false,IsDestroyed=true};
            var events=new System.Collections.Generic.List<BattlefieldEvent>();var losses=source.TrackUnitLosses(Assembly.GetExecutingAssembly(),events.Add);
            Check(source.Capture().State==CaptureState.Snapshot,"seed the active roster and plot before the native loss callback");
            own.IsDestroyed=enemy.IsDestroyed=missile.IsDestroyed=true;
            losses.Observe(own);losses.Observe(enemy);losses.Observe(missile);losses.Observe(lost);
            Check(events.Count==2&&events[0].ActorId==actor&&events[0].Label==own.IdentityName.Value&&events[1].TrackId=="track-7001"&&source.CinemaTrackId(contact)==null,
                "the flag change reports an own loss and admitted contact before retirement, without a prior hit or weapon loss");
            contact.ThrowOnEstimate=true;
            var after=source.Capture().Observation!;
            Check(events.Count==2&&after.OwnUnits.Length==0&&after.Contacts.Length==1&&after.Contacts[0].TrackId=="track-7002",
                "retained wrecks do not enter the next live roster or repeat terminal events");
            var newlySeen=new SeaPower.Vehicle {Id=7003,Table=side.PlottingTable,ReportingSide=side,Shown=false,ExecutionTarget=lost,ThrowOnEstimate=true};
            side.PlottingTable.Vehicles.Add(newlySeen);
            Check(source.Capture().State==CaptureState.Snapshot&&events.Count==2,"do not inspect or report a wreck outside the admitted plot");
            newlySeen.Shown=newlySeen.AllowExecutionTargetRead=true;
            after=source.Capture().Observation!;
            Check(events.Count==3&&events[2].TrackId=="track-7003"&&after.Contacts.Length==1,"only report a previously unseen wreck once it appears on the side plot");
        }

        private static void LostObserverReferences(bool opposing)
        {
            var side=PlayerObservationChecks.World();
            if(opposing){SeaPower.Globals._playerTaskforce=new SeaPower.Taskforce();SeaPower.Globals._enemyTaskforce=side;}
            side._taskforceUnits.Clear();
            var observer=new SeaPower.Aircraft {_taskforce=side,Owned=!opposing,AllowNonPlayerRead=opposing,Entity=new Unity.Entities.Entity(20)};
            observer.IdentityName.Value="Authored observer";
            var wing=new SeaPower.Aircraft {_taskforce=side,Owned=!opposing,AllowNonPlayerRead=opposing,Entity=new Unity.Entities.Entity(21)};
            side._taskforceUnits.Add(observer);side._taskforceUnits.Add(wing);
            var track=(SeaPower.Vehicle)side.PlottingTable.Vehicles[0]!;
            track.AllowExecutionTargetRead=true;
            side.PlottingTable.Vehicles.Add(new SeaPower.Vehicle {Id=7002,Table=side.PlottingTable,ReportingSide=side,AllowExecutionTargetRead=true,
                BearingFan=new SeaPower.FanDisplay {Heading=80,Width=12},ThrowOnEstimate=true});
            var manager=PlayerReportedMotionChecks.Configure(side,track);
            manager.Buffers[(typeof(SeaPower.TrackBufferElement),track.Entity.Id)]=new Unity.Entities.DynamicBuffer<SeaPower.TrackBufferElement>(
                new SeaPower.TrackBufferElement {Track=new Unity.Entities.Entity(22)},new SeaPower.TrackBufferElement {Track=new Unity.Entities.Entity(23)});
            manager.Components[(typeof(SeaPower.TrackComponent),22)]=new SeaPower.TrackComponent {Source=observer.Entity,SensorType="SearchRadar",Epoch=new SeaPower.Epoch {Value=28},MaxAge=10};
            manager.Components[(typeof(SeaPower.TrackComponent),23)]=new SeaPower.TrackComponent {Source=wing.Entity,SensorType="Visual",Epoch=new SeaPower.Epoch {Value=29},MaxAge=10};
            manager.Components[(typeof(SeaPower.SPObject),20)]=new SeaPower.SPObject {Object=observer};
            var source=new NativePlayerObservationSource(Assembly.GetExecutingAssembly(),"authored-observer-loss",opposing:opposing);
            var events=new System.Collections.Generic.List<BattlefieldEvent>();source.TrackUnitLosses(Assembly.GetExecutingAssembly(),events.Add);
            var before=source.Capture().Observation!;
            string actor=before.OwnUnits[0].ActorId,survivor=before.OwnUnits[1].ActorId;
            Check(Array.Exists(before.Contacts[0].Details!.Detections,d=>d.ObserverActorId==actor),"native sensor report has a live observer before the loss");

            observer.IsDestroyed=true; // Keep the wreck and its fresh sensor report in the native picture.
            var row=ContractJson.Decode<ObservationEnvelope>(ContractJson.Encode(source.Capture().Observation!));
            Check(ContractValidation.Observation(row,true)==null && row.OwnUnits.Length==1 && row.OwnUnits[0].ActorId==survivor,
                "retiring an observer cannot invalidate the publishable side picture");
            var reports=row.Contacts[0].Details!.Detections;
            Check(row.Contacts[0].PositionEstimate!=null && reports.Length==2 &&
                Array.Exists(reports,d=>d.ObserverActorId==null&&d.ObserverLabel=="Authored observer"&&d.SensorLabel=="SearchRadar"&&d.AgeSimulationSeconds==2&&d.Source=="local") &&
                Array.Exists(reports,d=>d.ObserverActorId==survivor&&d.SensorLabel=="Visual"),"preserve fixes, historical provenance and surviving observer handles");
            Check(row.Contacts[1].PositionEstimate==null&&row.Contacts[1].BearingSector?.BearingTrueDegrees==80 &&
                events.Count==1&&events[0].Kind=="own_unit_destroyed"&&events[0].ActorId==actor&&events[0].Label=="Authored observer",
                "the native sector keeps its independent origin and the loss event keeps the former actor ID");
        }

        private static void HoverRange()
        {
            var (ship,contact,source,native,scene,actor,_)=World(NativeSurfaceEngagement.PlatformMode);
            var target=new SeaPower.Vessel {Owned=false};target.transform.position=new UnityEngine.Vector3 {x=500};
            contact.AllowExecutionTargetRead=true;contact.ExecutionTarget=target;
            contact.CachedPosition=(new SeaPower.GeoPosition(30,40.5),0,0);
            const float units=27.559496f;
            ship.HoverRange=new SeaPower.ObjectBase.EngagementRange {KinematicRange=30*units,SensorRange=12*units,TerrainRange=20*units,UnscreenedSensorRange=15*units};
            var preview=new NativeEngagementRange(Assembly.GetExecutingAssembly(),source,native);
            foreach(var type in new[]{SeaPower.Ammunition.Type.Missile,SeaPower.Ammunition.Type.Projectile,SeaPower.Ammunition.Type.Torpedo,SeaPower.Ammunition.Type.Bomb})
            {
                bool bomb=type==SeaPower.Ammunition.Type.Bomb;target.transform.position=new UnityEngine.Vector3 {x=500,y=bomb?3*units:0};
                var store="hover-"+type;ship.AmmunitionNameToAmmunitionDictionary[store]=new SeaPower.Ammunition {_ap=new SeaPower.AmmunitionParameters {
                    _type=type,NativeLabel=store,_launchRangesInUnity=new UnityEngine.Vector2{x=units}}};
                var fitted=Array.Find(native.CaptureWeapons(scene,actor).Entries,e=>e.Label==store)!.WeaponId;
                var request=ContractJson.Decode<ReferenceRequest>(ContractJson.Encode(new ReferenceRequest {RequestId="range",SceneGeneration=scene,RangeActorId=actor,RangeWeaponId=fitted,RangeTrackId="track-7001"}));
                var read=preview.Preview(request);
                Check((string?)read["status"]=="ok"&&(double)read["min_range_nmi"]! ==1&&(double)read["max_range_nmi"]! ==(bomb?14.70:15)&&
                    (double)read["estimated_contact_distance_nmi"]!>25,"each fitted attack type uses the same native range and a distance to the reported point");
                contact.Identified.Value=true;read=preview.Preview(request);
                Check((double)read["max_range_nmi"]! ==(bomb?11.62:12)&&(string?)read["limiting_factor"]=="sensor_or_guidance",
                    "an identified track uses the stock screened range, including the bomb horizontal conversion");
                contact.Identified.Value=false;
                target.RangeCompatible=false;
                Check((string?)preview.Preview(request)["status"]=="incompatible_target","native compatibility rejects the pairing without a ring");
                target.RangeCompatible=true;contact.HasLiveTrack=false;
                Check((string?)preview.Preview(request)["status"]=="ok","positioned non-dormant track with unknown track_state still previews range");
                contact.HasLiveTrack=true;contact.IsDormant.Value=true;
                Check((string?)preview.Preview(request)["status"]=="track_unavailable","do not query a dormant track's true range");
                contact.IsDormant.Value=false;
                request.RangeWeaponId="foreign-weapon";
                Check((string?)preview.Preview(request)["status"]=="weapon_unavailable","a weapon handle has to belong to the requested actor");
            }
            Check(ship.EngagementAddCalls==0&&SeaPower.ObjectBase.ForeignPositionReads==0,"hover is not a weapon order or a foreign position read");
        }
        private static void NativeEngagementTelemetry()
        {
            var (ship,contact,source,_,scene,actor,_)=World(NativeSurfaceEngagement.PlatformMode);
            var native=new NativeSurfaceEngagement(Assembly.GetExecutingAssembly(),source,observeNativeEngagements:true);
            var side=SeaPower.Globals._playerTaskforce!;
            var incoming=new SeaPower.Missile {Owned=false};
            contact.AllowExecutionTargetRead=true;
            var plane=new SeaPower.Aircraft {Owned=false,PublishedVehicle=contact};
            contact.ReportedRelation=SeaPower.RelationsState.Hostile;
            contact.ExecutionTarget=plane;
            var ammo=new SeaPower.Ammunition {_ap=new SeaPower.AmmunitionParameters {_targetType=SeaPower.Ammunition.Target.AAW}};
            ship.AmmunitionNameToAmmunitionDictionary.Add("authored-air",ammo);ship.AmmunitionAmountDictionary.Add("authored-air",8);
            string weapon=Array.Find(native.CaptureWeapons(scene,actor).Entries,w=>w.AlsoAirDefense)!.WeaponId;
            var queued=new SeaPower.EngageTask("authored-air",incoming,ship,2,1,true,false);
            ship._currentEngageTasks.Add(queued);
            OwnUnitObservation Report()
            {
                var row=source.Capture().Observation!;native.ProjectCapabilities(row);
                return ContractJson.Decode<ObservationEnvelope>(ContractJson.Encode(row)).OwnUnits[0];
            }
            void CanRequest(string context)
            {
                Check(native.TryStart(scene,actor,"track-7001",weapon,2,out var requested,out _) && native.TryRelease(requested,out _),context);
            }
            ship._weaponStatus=SeaPower.ObjectBase.WeaponStatus.Tight;
            Check(Report().AirDefenseBusy==true && Report().ResolvedAutoEngagement?.WeaponsTightHostileAircraft==false,"busy and resolved doctrine are independent");
            CanRequest("queued native missile work does not veto an aircraft request");
            Check(ReferenceEquals(ship._currentEngageTasks[0],queued),"appending and releasing an explicit request preserves the existing native request");
            ship.TacticalDoctrine.ShipsOnWeaponsTightEngageHostileAircraft.ResolvedValue=true;
            Check(Report().ResolvedAutoEngagement?.WeaponsTightHostileAircraft==true,"use the resolved Tight-aircraft toggle");
            CanRequest("the Tight-aircraft toggle remains advisory");
            ship.TacticalDoctrine.ShipsOnWeaponsTightEngageHostileAircraft.ResolvedValue=false;ship._weaponStatus=SeaPower.ObjectBase.WeaponStatus.Free;
            CanRequest("Weapons Free does not veto an explicit aircraft request");
            ship._weaponStatus=SeaPower.ObjectBase.WeaponStatus.Tight;
            ship._currentEngageTasks.Clear();
            var mount=new SeaPower.WeaponSystem {_takenEngageTask=queued};ship._obp._weaponSystems.Add(mount);
            CanRequest("active mount work is advisory at admission");
            Check(ReferenceEquals(mount._takenEngageTask,queued),"the bridge does not replace native mount work at admission");
            ship._obp._weaponSystems.Clear();
            var shot=new SeaPower.Missile {_isLaunched=true,_launchPlatform=ship,_currentIntendedTargetObject=incoming,_ap=ammo._ap};
            side._taskforceWeapons.Add(shot);
            Check(native.TryStart(scene,actor,"track-7001",weapon,2,out var duringFlight,out _) && native.TryRelease(duringFlight,out _),"a different interceptor in flight is not a blanket hold");
            shot._currentIntendedTargetObject=plane;
            var observed=Report();Check(observed.AirDefenseBusy==true && observed.NativeEngagements?.Length==1 &&
                observed.NativeEngagements[0].TrackId=="track-7001" && observed.NativeEngagements[0].Phase=="in_flight","in-flight work is attributed only to its admitted target");
            CanRequest("in-flight work on the same admitted track is advisory, not a duplicate guard");
            contact.ExecutionTarget=new SeaPower.Vessel {Owned=false};
            Check(native.TryStart(scene,actor,"track-7001",weapon,1,out var surface,out _) && native.TryRelease(surface,out _),"air defense does not block a surface request using the same store");
            contact.ExecutionTarget=plane;
            shot._launchPlatform=new SeaPower.Vessel();
            Check(native.TryStart(scene,actor,"track-7001",weapon,2,out var air,out _) && native.TryRelease(air,out _),"another platform's interceptor does not block this platform");
            var ownAircraft=new SeaPower.Aircraft();
            ownAircraft.TacticalDoctrine.AutoAttackSurface.ResolvedValue=true;
            var ownFighter=new SeaPower.Aircraft();
            ownFighter._obp._unitRoles.Add(SeaPower.DeckRole.Fighter);
            ownFighter.TacticalDoctrine.FightersDoNotEngageAntiShipMissiles.ResolvedValue=false;
            ownFighter.FighterDoNotEngageAntiShipMissilesDoctrine.Value=true;
            side._taskforceUnits.Add(ownAircraft);side._taskforceUnits.Add(ownFighter);
            var withAircraft=source.Capture().Observation!;native.ProjectCapabilities(withAircraft);
            var playerShipDoctrine=withAircraft.OwnUnits[0].ResolvedAutoEngagement;
            Check(playerShipDoctrine?.AllowAlignment==true && playerShipDoctrine.SprintAndDrift==false && playerShipDoctrine.AaSalvoSize=="saturation",
                "player surface ship reports alignment, sprint-and-drift, and AA salvo size");
            var airDoctrine=withAircraft.OwnUnits[1].ResolvedAutoEngagement;
            Check(airDoctrine?.AutoAttackSurface==true && airDoctrine.AutoUseSamsAgainstSurface==null && airDoctrine.FightersEngageAshm==null,
                "an owned non-fighter aircraft reports its resolved surface override without ship-only or fighter-only settings");
            var fighterDoctrine=withAircraft.OwnUnits[2].ResolvedAutoEngagement;
            Check(fighterDoctrine?.FightersEngageAshm==false,"legacy FighterDoNotEngageAntiShipMissilesDoctrine ORs with TacticalDoctrine");
            ownFighter.FighterDoNotEngageAntiShipMissilesDoctrine.Value=false;
            var fighterUnblocked=source.Capture().Observation!;native.ProjectCapabilities(fighterUnblocked);
            Check(fighterUnblocked.OwnUnits[2].ResolvedAutoEngagement?.FightersEngageAshm==true,"clearing both flags enables fighters_engage_ashm");

            // Opponent-side cleanup: Sea Power gates ship Tight-air/SAM-surface/ASM-surface/AASalvoSize and fighter AShM block on IsPlayerObject.
            var enemySide=new SeaPower.Taskforce {Side=3};enemySide.PlottingTable.ReportingSide=enemySide;
            var opposingShip=new SeaPower.Vessel {Owned=false,AllowNonPlayerRead=true,_taskforce=enemySide};
            opposingShip.SprintAndDriftDoctrine.Value=true;
            opposingShip.TacticalDoctrine.AllowAlignment.ResolvedValue=false;
            opposingShip.TacticalDoctrine.ShipsOnWeaponsTightEngageHostileAircraft.ResolvedValue=true;
            var opposingFighter=new SeaPower.Aircraft {Owned=false,AllowNonPlayerRead=true,_taskforce=enemySide};
            opposingFighter._obp._unitRoles.Add(SeaPower.DeckRole.Fighter);
            enemySide._taskforceUnits.Add(opposingShip);enemySide._taskforceUnits.Add(opposingFighter);
            SeaPower.Globals._enemyTaskforce=enemySide;
            var oppSource=new NativePlayerObservationSource(Assembly.GetExecutingAssembly(),"opp-doctrine-telemetry",allowSurfaceCommands:true,
                surfaceEngagementMode:NativeSurfaceEngagement.PlatformMode,opposing:true);
            var oppNav=new NativeSurfaceNavigation(Assembly.GetExecutingAssembly(),oppSource,true);
            var oppNative=new NativeSurfaceEngagement(Assembly.GetExecutingAssembly(),oppSource,observeNativeEngagements:true);
            var oppRow=oppSource.Capture().Observation!;
            Check(oppNav.TrySelectOwnedPlatform(oppRow,(_,_)=>true),"select opponent platform profile");
            oppNative.ProjectCapabilities(oppRow);
            var oppShipDoctrine=oppRow.OwnUnits[0].ResolvedAutoEngagement;
            Check(oppShipDoctrine?.AllowAlignment==false && oppShipDoctrine.SprintAndDrift==true &&
                oppShipDoctrine.WeaponsTightHostileAircraft==null && oppShipDoctrine.AutoUseSamsAgainstSurface==null &&
                oppShipDoctrine.AutoUseAntiShipMissilesAgainstSurface==null && oppShipDoctrine.AaSalvoSize==null,
                "opponent surface ships report effective alignment/sprint-and-drift and omit player-only surface doctrines");
            var oppFighterDoctrine=oppRow.OwnUnits[1].ResolvedAutoEngagement;
            Check(oppFighterDoctrine?.FightersEngageAshm==null,"opponent fighters omit player-only fighters_engage_ashm");
        }
        private static void MainGunAndNavigation()
        {
            foreach (string finish in new[] {"expiry","route-cancel","shutdown"})
            {
                var (ship,contact,source,native,scene,actor,nav)=World(NativeSurfaceEngagement.SalvoMode);
                var shell=new SeaPower.Ammunition {_ap=new SeaPower.AmmunitionParameters {
                    _type=SeaPower.Ammunition.Type.Projectile,NativeLabel="Authored 127 mm"}};
                ship.AmmunitionNameToAmmunitionDictionary.Add("usn_cal_127mm",shell);
                ship.AmmunitionNameToAmmunitionDictionary.Add("other-projectile",shell);
                ship.AmmunitionAmountDictionary.Add("usn_cal_127mm",12);
                contact.AllowExecutionTargetRead=true;contact.ExecutionTarget=new SeaPower.Vessel {Owned=false};
                var broker=new SurfaceCommandBroker(nav,native);
                ObservationEnvelope Capture(long wall)
                {
                    var row=source.Capture(wall).Observation!;
                    nav.ProjectCapabilities(row);native.ProjectCapabilities(row);broker.Retain(row,wall);return row;
                }
                var first=Capture(1000);
                var route=SurfaceCommandBrokerChecks.Command(first,"route");
                Check(broker.Submit(ContractJson.Encode(route),1001).Stage==FeedbackStage.Queued && broker.ApplyNext(1002),"waypoint is admitted before the gun command");
                Check(broker.TryTakeFeedback(out var navigation) && navigation!.Stage==FeedbackStage.TaskAdmitted,"waypoint has a separate owned task ID");
                var rootItem=ship._userRoot.outConnections[0];
                var waypoint=(SeaPower.GoToWaypointTask)((NodeCanvas.BehaviourTrees.ActionNode)rootItem.targetNode).task;
                waypoint.status=NodeCanvas.Framework.Status.Running;ship.CommandPosition=waypoint._waypointGeoPos.value;
                Check(broker.PollNative() && broker.TryTakeFeedback(out _),"waypoint is already running");
                var second=Capture(1003);
                var unit=second.OwnUnits[0];
                var gun=Array.Find(unit.SurfaceWeapons!.Entries,w=>w.GunWindowSeconds>0)!;
                Check(gun.Label=="Authored 127 mm" && gun.AvailableRounds==12 && unit.SurfaceWeapons.Entries.Length==4 &&
                    unit.EngageContact!.Availability==Availability.Eligible,"only the supported gun is offered and the waypoint does not block it");
                var fire=SurfaceCommandBrokerChecks.Command(second,"gun");fire.Kind=CommandKind.EngageContact;
                fire.Waypoints=null;fire.NavigationPolicy=NavigationPolicy.Unspecified;fire.TrackId="track-7001";fire.WeaponId=gun.WeaponId;fire.Rounds=1;
                Check(broker.Submit(ContractJson.Encode(fire),1004).Stage==FeedbackStage.Queued && broker.ApplyNext(1005),"gun request goes through the broker alongside navigation");
                Check(broker.TryTakeFeedback(out var armed) && armed!.Stage==FeedbackStage.TaskAdmitted,"gun admission does not claim firing");
                var request=ship._currentEngageTasks[0];
                ship._currentEngageTasks.Remove(request); // Native hands off the queue request to a mount.
                var main=new SeaPower.WeaponSystemGun {_executingEngageTask=true,_alignmentUID=request._uid};
                var defense=new SeaPower.WeaponSystemGun {_executingEngageTask=true,_alignmentUID=request._uid+1};
                ship._obp._gunWeapons.Add(main);ship._obp._gunWeapons.Add(defense);
                Check(broker.PollNative() && broker.TryTakeFeedback(out var active) && active!.Stage==FeedbackStage.NativeTaskRunning,
                    "mount handoff retains gun ownership even after the queue entry disappears");
                var concurrentSnapshot=Capture(1006);var concurrent=concurrentSnapshot.OwnUnits[0];
                Check(concurrent.OwnedTasks.Length==2 && concurrent.CancelOwnTask.Availability==Availability.Eligible &&
                    concurrent.Navigation.Availability==Availability.Unavailable && concurrent.EngageContact!.Availability==Availability.Unavailable,
                    "both resources are visible, cancellable, and still occupy only their own slots");
                if (finish=="expiry")
                {
                    SeaPower.GameTime.missionElapsedTime+=gun.GunWindowSeconds-1;
                    Check(!broker.PollNative() && main._executingEngageTask,"mount remains owned before the deadline");
                    SeaPower.GameTime.missionElapsedTime++;
                    Check(broker.PollNative() && broker.TryTakeFeedback(out var ended) && ended!.ReasonCode=="exact_native_gun_request_ended",
                        "window expiry ends the request without claiming an effect");
                    Check(ship._userRoot.outConnections.Count==1 && ReferenceEquals(ship._userRoot.outConnections[0],rootItem),
                        "ending gun work preserves the exact waypoint");
                }
                else if (finish=="route-cancel")
                {
                    var cancel=SurfaceCommandBrokerChecks.Command(concurrentSnapshot,"cancel-route");
                    cancel.Kind=CommandKind.CancelOwnTask;cancel.TargetTaskId=navigation!.TaskId;
                    cancel.Waypoints=null;cancel.NavigationPolicy=NavigationPolicy.Unspecified;
                    Check(broker.Submit(ContractJson.Encode(cancel),1007).Stage==FeedbackStage.Queued && broker.ApplyNext(1008) &&
                        broker.TryTakeFeedback(out var cancelled) && cancelled!.Stage==FeedbackStage.Cancelled &&
                        ship._userRoot.outConnections.Count==0 && main._executingEngageTask,
                        "exact waypoint cancellation leaves the running gun request intact");
                }
                Check(broker.TryStop(out _),"stop releases the remaining exact tasks");
                int outcomes=0;while (broker.TryTakeFeedback(out _)) outcomes++;
                Check(outcomes==(finish=="shutdown" ? 2 : 1),"shutdown reports both same-actor tasks when both are owned");
                Check(main.EndCalls==1 && defense.EndCalls==0 && defense._executingEngageTask,"cleanup stops only the exact owned gun mount task");
            }
        }
        private static void PlatformContinuousGunEngagement()
        {
            foreach (string finish in new[] {"natural","shutdown"})
            {
                var (ship,contact,source,native,_,_,nav)=World(NativeSurfaceEngagement.PlatformMode);
                var shell=new SeaPower.Ammunition {_ap=new SeaPower.AmmunitionParameters {
                    _type=SeaPower.Ammunition.Type.Projectile,NativeLabel="Authored 152 mm"}};
                ship.AmmunitionNameToAmmunitionDictionary.Add("usn_cal_152mm",shell);
                ship.AmmunitionAmountDictionary.Add("usn_cal_152mm",450);
                contact.AllowExecutionTargetRead=true;contact.ExecutionTarget=new SeaPower.Vessel {Owned=false};
                var broker=new SurfaceCommandBroker(nav,native);
                ObservationEnvelope Capture(long wall)
                {
                    var row=source.Capture(wall).Observation!;
                    nav.ProjectCapabilities(row);native.ProjectCapabilities(row);broker.Retain(row,wall);return row;
                }
                var first=Capture(1000);
                var gun=Array.Find(first.OwnUnits[0].SurfaceWeapons!.Entries,w=>w.WeaponType=="Projectile")!;
                Check(gun.GunWindowSeconds==0,"platform mode naval guns advertise continuous fire with no 30s cutoff");
                var fire=SurfaceCommandBrokerChecks.Command(first,"platform-gun");fire.Kind=CommandKind.EngageContact;
                fire.Waypoints=null;fire.NavigationPolicy=NavigationPolicy.Unspecified;fire.TrackId="track-7001";fire.WeaponId=gun.WeaponId;fire.Rounds=3;
                Check(broker.Submit(ContractJson.Encode(fire),1001).Stage==FeedbackStage.Queued && broker.ApplyNext(1002),"platform gun accepts non-1 rounds without refusal");
                Check(broker.TryTakeFeedback(out var armed) && armed!.Stage==FeedbackStage.TaskAdmitted,"platform gun admitted");
                var request=ship._currentEngageTasks[0];
                Check(request._shotsToFire==1,"platform gun normalizes native EngageTask shots to 1");
                ship._currentEngageTasks.Remove(request);
                var main=new SeaPower.WeaponSystemGun {_executingEngageTask=true,_alignmentUID=request._uid};
                var defense=new SeaPower.WeaponSystemGun {_executingEngageTask=true,_alignmentUID=request._uid+1};
                ship._obp._gunWeapons.Add(main);ship._obp._gunWeapons.Add(defense);
                Check(broker.PollNative() && broker.TryTakeFeedback(out var active) && active!.Stage==FeedbackStage.NativeTaskRunning &&
                    active.ReasonCode=="native_gun_mount_active_not_effect_proof","mount handoff tracks active gun execution");
                SeaPower.GameTime.missionElapsedTime+=ContractValidation.SurfaceGunWindowSeconds*3;
                Check(!broker.PollNative() && main._executingEngageTask && main.EndCalls==0,
                    "platform gun continues firing past 30s so spotting fire and sustained bombardment complete");
                if (finish=="natural")
                {
                    main._executingEngageTask=false;
                    Check(broker.PollNative() && broker.TryTakeFeedback(out var ended) && ended!.Stage==FeedbackStage.Completed &&
                        ended.ReasonCode=="exact_native_gun_request_ended" && main.EndCalls==0,
                        "platform gun retires cleanly once Sea Power finishes the mount");
                    Check(broker.TryStop(out _) && defense.EndCalls==0 && defense._executingEngageTask,"stop leaves unrelated mount intact");
                }
                else
                {
                    Check(broker.TryStop(out _) && broker.TryTakeFeedback(out var stopped) && stopped!.Stage==FeedbackStage.Cancelled &&
                        main.EndCalls==1 && !main._executingEngageTask && defense.EndCalls==0 && defense._executingEngageTask,
                        "shutdown still stops only the exact owned platform gun mount");
                }
            }
        }
        private static void SurfaceSalvos()
        {
            var (ship,contact,source,native,scene,actor,nav)=World(NativeSurfaceEngagement.SalvoMode);
            var missile=new SeaPower.Ammunition {_ap=new SeaPower.AmmunitionParameters {NativeLabel="Authored dual-role missile",
                _targetType=SeaPower.Ammunition.Target.AAW,_secondaryTargetType=SeaPower.Ammunition.Target.ASuW,_hasSecondaryTargetType=true}};
            ship.AmmunitionNameToAmmunitionDictionary.Add("dual-role",missile);ship.AmmunitionAmountDictionary.Add("dual-role",4);
            ship.AmmunitionNameToAmmunitionDictionary.Add("air-only",new SeaPower.Ammunition {_ap=new SeaPower.AmmunitionParameters {
                _targetType=SeaPower.Ammunition.Target.AAW,_secondaryTargetType=SeaPower.Ammunition.Target.ASuW}});
            contact.AllowExecutionTargetRead=true;contact.ExecutionTarget=new SeaPower.Vessel {Owned=false};
            var capture=source.Capture(1000);var row=capture.Observation!;
            nav.ProjectCapabilities(row);native.ProjectCapabilities(row);
            var inventory=row.OwnUnits[0].SurfaceWeapons!;
            var weapon=Array.Find(inventory.Entries,w=>w.AlsoAirDefense);
            Check(inventory.Known && inventory.Entries.Length==4 && weapon?.AvailableRounds==4 && inventory.RemainingRequestBudget==8,
                "new profile exposes declared dual-role inventory, not an inactive secondary role");
            Check(SeaPower.Vehicle.ExecutionTargetReads==0,"inventory does not inspect a native target");
            contact.ReportedRelation=SeaPower.RelationsState.Unknown;
            Check(!native.TryStart(scene,actor,"track-7001",weapon!.WeaponId,3,out _,out var unreported) &&
                unreported=="reported_hostile_contact_required" && SeaPower.Vehicle.ExecutionTargetReads==0,"salvos do not widen plot permission");
            contact.ReportedRelation=SeaPower.RelationsState.Hostile;contact.ExecutionTarget=new SeaPower.Submarine {Owned=false};
            Check(!native.TryStart(scene,actor,"track-7001",weapon.WeaponId,3,out _,out var unsupported) &&
                unsupported=="reported_contact_execution_target_unavailable" && ship.EngagementAddCalls==0,"salvo mode does not take over submarine or air defense engagements");
            contact.ExecutionTarget=new SeaPower.Vessel {Owned=false};
            var broker=new SurfaceCommandBroker(nav,native);broker.Retain(row,1000);
            var command=SurfaceCommandBrokerChecks.Command(row,"salvo-too-large");command.Kind=CommandKind.EngageContact;
            command.Waypoints=null;command.NavigationPolicy=NavigationPolicy.Unspecified;command.TrackId="track-7001";command.WeaponId=weapon!.WeaponId;
            command.Rounds=9;
            Check(broker.Submit(ContractJson.Encode(command),1001).ReasonCode=="finite_round_limit","worker rejects an oversized salvo");
            command.CommandId="salvo-stock-race";command.Rounds=3;
            Check(broker.Submit(ContractJson.Encode(command),1001).Stage==FeedbackStage.Queued,"salvo queued against the cited inventory");
            ship.AmmunitionAmountDictionary["dual-role"]=2;
            Check(broker.ApplyNext(1002) && broker.TryTakeFeedback(out var low) && low!.ReasonCode=="owned_weapon_unavailable" && native.RequestsIssued==0,
                "fresh native inventory wins over the citation before spending a request");
            ship.AmmunitionAmountDictionary["dual-role"]=4;
            var defense=new SeaPower.EngageTask("native-defense",new UnityEngine.Vector3(),ship,1,1,true,false);
            ship._currentEngageTasks.Add(defense);
            Check(!native.TryStart(scene,actor,"track-7001",weapon.WeaponId,3,out _,out var blocked) &&
                blocked=="existing_native_engagement_work" && ReferenceEquals(ship._currentEngageTasks[0],defense),"native defense takes precedence and is not removed");
            ship._currentEngageTasks.Clear();
            command.CommandId="salvo-1";
            Check(broker.Submit(ContractJson.Encode(command),1003).Stage==FeedbackStage.Queued && broker.ApplyNext(1004) &&
                broker.TryTakeFeedback(out var admitted) && admitted!.Stage==FeedbackStage.TaskAdmitted && ship._currentEngageTasks[0]._shotsToFire==3,
                "broker leaves the selected size intact through to the authored game API");
            Check(native.Inspect().RoundsRemaining==3 && !native.Inspect().SalvoProcessed,"nonzero count is not scheduling completion");
            ship._currentEngageTasks[0]._shotsToFire=0;
            Check(broker.PollNative() && broker.TryTakeFeedback(out var processed) && processed!.Stage==FeedbackStage.Completed &&
                processed.ReasonCode=="native_salvo_processed_request_released_not_launch_proof","processed salvo is not impact evidence");
            for (int i=1;i<8;i++)
            {
                Check(native.TryStart(scene,actor,"track-7001",weapon.WeaponId,1,out string task,out _) && native.TryRelease(task,out _),"later requests are sequential and exact");
            }
            Check(!native.CanStart(scene,actor,out _) && native.CaptureWeapons(scene,actor).RemainingRequestBudget==0,"episode budget is finite and does not renew");
        }
        private static void Guided()
        {
            var (ship,contact,source,native,scene,actor,nav)=World(NativeSurfaceEngagement.GuidedMode);
            var target=new SeaPower.Vessel {Owned=false};target.IdentityName.Value="private enemy name";
            contact.AllowExecutionTargetRead=true;contact.ExecutionTarget=target;
            var capture=source.Capture(1000);nav.ProjectCapabilities(capture.Observation!);native.ProjectCapabilities(capture.Observation!);
            Check(SeaPower.Vehicle.ExecutionTargetReads==0,"capture/projection never reads a hidden target handle");
            SurfaceWeapon? sarh=null;foreach (var entry in capture.Observation!.OwnUnits[0].SurfaceWeapons!.Entries) if (entry.Label=="Authored SARH") sarh=entry;
            Check(sarh!=null && capture.Observation.OwnUnits[0].EngageContact!.Availability==Availability.Eligible && capture.Observation.OwnUnits[0].EngageEstimate==null,"guided profile exposes SARH and only its actual operation");
            var broker=new SurfaceCommandBroker(nav,native);broker.Retain(capture.Observation,1000);
            var cmd=SurfaceCommandBrokerChecks.Command(capture.Observation,"guided-request");cmd.Kind=CommandKind.EngageContact;cmd.Waypoints=null;cmd.NavigationPolicy=NavigationPolicy.Unspecified;
            cmd.TrackId="track-7001";cmd.WeaponId=sarh!.WeaponId;cmd.Rounds=1;
            Check(broker.Submit(ContractJson.Encode(cmd),1001).Stage==FeedbackStage.Queued && broker.ApplyNext(1002) && broker.TryTakeFeedback(out var result) && result!.Stage==FeedbackStage.TaskAdmitted,"guided request goes through the same admission owner");
            Check(SeaPower.Vehicle.ExecutionTargetReads==1 && ReferenceEquals(ship._currentEngageTasks[0].NativeTarget,target) && ship._currentEngageTasks[0]._shotsToFire==1,"native guided constructor receives only the current admitted plot's target, not a model/world ID");
            Check(SeaPower.ObjectBase.ForeignPositionReads==0 && SeaPower.ObjectBase.ForeignIdentityReads==0,"host does not read/export target truth");
            var encoded=System.Text.Encoding.UTF8.GetString(ContractJson.Encode(capture.Observation));
            Check(!encoded.Contains("private enemy name",StringComparison.Ordinal),"private target labels cannot enter observation serialization");
            Check(broker.TryStop(out _) && ship._currentEngageTasks.Count==0,"guided scheduling cleanup remains exact and does not undo guidance");
        }
        private static void Broker()
        {
            var (ship,contact,source,point,scene,actor,nav)=World();var capture=source.Capture(1000);var row=capture.Observation!;
            nav.ProjectCapabilities(row);point.ProjectCapabilities(row);
            Check(ContractValidation.Observation(row,true)==null && row.OwnUnits[0].EngageEstimate!.Availability==Availability.Eligible,"armed detached inventory/capability validates");
            var broker=new SurfaceCommandBroker(nav,point);broker.Retain(row,1000);
            var command=SurfaceCommandBrokerChecks.Command(row,"point-request");command.Kind=CommandKind.EngageEstimate;command.Waypoints=null;command.NavigationPolicy=NavigationPolicy.Unspecified;
            command.TrackId="track-7001";command.WeaponId=row.OwnUnits[0].SurfaceWeapons!.Entries[0].WeaponId;command.Rounds=1;
            Check(broker.Submit(ContractJson.Encode(command),1001).Stage==FeedbackStage.Queued && ship.EngagementAddCalls==0,"worker admission cannot execute native engagement");
            Check(broker.ApplyNext(1002) && broker.TryTakeFeedback(out var admitted) && admitted!.Stage==FeedbackStage.TaskAdmitted,"main-thread native request admitted");
            Check(broker.Submit(ContractJson.Encode(command),1003).Stage==FeedbackStage.TaskAdmitted && !broker.ApplyNext(1003) && ship.EngagementAddCalls==1,"duplicate request cannot spend another round/request");
            Check(broker.PollNative() && broker.TryTakeFeedback(out var running) && running!.Stage==FeedbackStage.NativeTaskRunning,"native queue state is not launch evidence");
            ship._currentEngageTasks[0]._shotsToFire=0;
            Check(broker.PollNative() && broker.TryTakeFeedback(out var processed) && processed!.Stage==FeedbackStage.Completed &&
                processed.ReasonCode=="native_salvo_processed_request_released_not_launch_proof" && ship._currentEngageTasks.Count==0,"processed scheduling resource is exactly retired, without hit/launch claim");
            command.CommandId="second-point-request";
            Check(broker.Submit(ContractJson.Encode(command),1004).Stage==FeedbackStage.Queued && broker.ApplyNext(1005) && broker.TryTakeFeedback(out var spent) &&
                spent!.Stage==FeedbackStage.Rejected && spent.ReasonCode=="engagement_request_budget_exhausted" && ship.EngagementAddCalls==1,"native budget holds even against an older eligible DTO");
            Check(broker.TryStop(out _),"completed point request leaves no owned scheduling work");
        }
        private static void Handoff()
        {
            // A native system accepts the final round and removes the scheduler entry,
            // leaving its original counter at one. This is handoff, never launch evidence.
            foreach (bool exact in new[] {true,false})
            {
                var (ship,_,source,native,scene,actor,nav)=World();var capture=source.Capture(1000);
                nav.ProjectCapabilities(capture.Observation!);native.ProjectCapabilities(capture.Observation!);
                var broker=new SurfaceCommandBroker(nav,native);broker.Retain(capture.Observation!,1000);
                var command=SurfaceCommandBrokerChecks.Command(capture.Observation!,"handoff-request");command.Kind=CommandKind.EngageEstimate;
                command.Waypoints=null;command.NavigationPolicy=NavigationPolicy.Unspecified;command.TrackId="track-7001";
                command.WeaponId=capture.Observation!.OwnUnits[0].SurfaceWeapons!.Entries[0].WeaponId;command.Rounds=1;
                broker.Submit(ContractJson.Encode(command),1001);broker.ApplyNext(1002);broker.TryTakeFeedback(out _);
                var request=ship._currentEngageTasks[0];ship.ExecutingEngagementUid=exact ? request._uid : request._uid+1;
                ship._currentEngageTasks.Remove(request);
                Check(native.Inspect().NativeExecutionAccepted==exact && !native.Inspect().SalvoProcessed,"only an executing system with the retained native request UID confirms handoff");
                Check(broker.PollNative() && broker.TryTakeFeedback(out var result) && result!.Stage==(exact ? FeedbackStage.Completed : FeedbackStage.Interrupted) &&
                    result.ReasonCode==(exact ? "native_request_handed_off_not_launch_proof" : "native_point_request_absent_not_launch_proof"),"unrelated execution/queue absence is not completed work");
                Check(request._shotsToFire==1 && ship.EngagementRemoveCalls==0 && ship.ExecutingEngagementUid!=null && broker.TryStop(out _),"retire an absent scheduler without cancelling native accepted execution or claiming expenditure");
            }
            // Platform mode supports multiple concurrent engagements per unit and reports chaff mount readiness.
            {
                var side=PlayerObservationChecks.World();side._taskforceUnits.Clear();
                var ship=new SeaPower.Vessel();side._taskforceUnits.Add(ship);
                var missile=new SeaPower.Ammunition();missile._ap._type=SeaPower.Ammunition.Type.Missile;missile._ap._targetType=SeaPower.Ammunition.Target.ASuW;
                var chaff=new SeaPower.Ammunition();chaff._ap._type=SeaPower.Ammunition.Type.Chaff;
                ship.AmmunitionNameToAmmunitionDictionary.Add("asm",missile);ship.AmmunitionAmountDictionary.Add("asm",8);
                ship.AmmunitionNameToAmmunitionDictionary.Add("chaff",chaff);ship.AmmunitionAmountDictionary.Add("chaff",4);
                var chaffMount=new SeaPower.WeaponSystemChaff {_ammoInUse=chaff};ship._obp._chaffWeapons.Add(chaffMount);
                var v1=(SeaPower.Vehicle)side.PlottingTable.Vehicles[0]!;v1.AllowExecutionTargetRead=true;v1.ExecutionTarget=new SeaPower.Vessel {Owned=false};
                var v2=new SeaPower.Vehicle {Id=7002,Table=side.PlottingTable,ReportingSide=side,AllowExecutionTargetRead=true,ExecutionTarget=new SeaPower.Vessel {Owned=false}};
                side.PlottingTable.Vehicles.Add(v2);
                var source=new NativePlayerObservationSource(Assembly.GetExecutingAssembly(),"multi-engage",allowSurfaceCommands:true,surfaceEngagementMode:NativeSurfaceEngagement.PlatformMode);
                var nav=new NativeSurfaceNavigation(Assembly.GetExecutingAssembly(),source,requireExplicitSelection:true);
                var eng=new NativeSurfaceEngagement(Assembly.GetExecutingAssembly(),source);
                Check(nav.TrySelectOwnedPlatform(source.Capture().Observation!,(_,_)=>true),"platform armed");
                var broker=new SurfaceCommandBroker(nav,eng);
                ObservationEnvelope Snap(long wall) {var r=source.Capture(wall).Observation!;nav.ProjectCapabilities(r);eng.ProjectCapabilities(r);broker.Retain(r,wall);return r;}
                var row=Snap(1000);
                var asmId=Array.Find(row.OwnUnits[0].SurfaceWeapons!.Entries,w=>w.WeaponType=="Missile")!.WeaponId;
                var chaffEntry=Array.Find(row.OwnUnits[0].SurfaceWeapons!.Entries,w=>w.WeaponType=="Chaff")!;
                Check(chaffEntry.ReadyToLaunch==true,"ready chaff mount reports ready_to_launch true");
                chaffMount.Launches=1;
                row=Snap(1005);
                Check(Array.Find(row.OwnUnits[0].SurfaceWeapons!.Entries,w=>w.WeaponType=="Chaff")!.ReadyToLaunch==false,"reloading chaff mount reports ready_to_launch false");
                // Queue two simultaneous engagements on the same ship against two targets.
                var c1=SurfaceCommandBrokerChecks.Command(row,"salvo-1");c1.Kind=CommandKind.EngageContact;c1.Waypoints=null;c1.NavigationPolicy=NavigationPolicy.Unspecified;c1.TrackId="track-7001";c1.WeaponId=asmId;c1.Rounds=2;
                var c2=SurfaceCommandBrokerChecks.Command(row,"salvo-2");c2.Kind=CommandKind.EngageContact;c2.Waypoints=null;c2.NavigationPolicy=NavigationPolicy.Unspecified;c2.TrackId="track-7002";c2.WeaponId=asmId;c2.Rounds=2;
                Check(broker.Submit(ContractJson.Encode(c1),1006).Stage==FeedbackStage.Queued && broker.Submit(ContractJson.Encode(c2),1007).Stage==FeedbackStage.Queued,"broker admits concurrent engagements on one unit");
                CommandFeedback? f1=null,f2=null;
                Check(broker.ApplyNext(1008) && broker.TryTakeFeedback(out f1) && f1!.Stage==FeedbackStage.TaskAdmitted,"first engagement admitted");
                Check(broker.ApplyNext(1009) && broker.TryTakeFeedback(out f2) && f2!.Stage==FeedbackStage.TaskAdmitted && f2.TaskId!=f1!.TaskId,"second concurrent engagement admitted");
                row=Snap(1010);
                Check(row.OwnUnits[0].OwnedTasks.Length==2 && row.OwnUnits[0].EngageContact?.Availability==Availability.Eligible,"both engagements projected while unit remains eligible for more");
                // Release only the first engagement; the second stays active.
                var rel=SurfaceCommandBrokerChecks.Command(row,"release-1");rel.Kind=CommandKind.CancelOwnTask;rel.Waypoints=null;rel.NavigationPolicy=NavigationPolicy.Unspecified;rel.TargetTaskId=f1!.TaskId;
                Check(broker.Submit(ContractJson.Encode(rel),1011).Stage==FeedbackStage.Queued && broker.ApplyNext(1012) && broker.TryTakeFeedback(out var r1) && r1!.Stage==FeedbackStage.Cancelled,"exact release cancels only target engagement");
                row=Snap(1015);
                Check(row.OwnUnits[0].OwnedTasks.Length==1 && row.OwnUnits[0].OwnedTasks[0].TaskId==f2!.TaskId && ship._currentEngageTasks.Count==1,"second engagement remains intact after releasing first");
                // Inoperable / offline weapon mounts report ready_to_launch=false and reject engage_track / attack waypoints cleanly.
                var m1=new SeaPower.WeaponSystem();var m2=new SeaPower.WeaponSystem();
                ship._ammunitionToWeaponSystemsDictionary["asm"]=new System.Collections.Generic.List<SeaPower.WeaponSystem>{m1,m2};
                m1.Inoperable.Value=true;
                row=Snap(1018);
                Check(Array.Find(row.OwnUnits[0].SurfaceWeapons!.Entries,w=>w.WeaponType=="Missile")!.ReadyToLaunch==null,"one operable mount keeps weapon available");
                m2._isOffline=true;
                row=Snap(1020);
                Check(Array.Find(row.OwnUnits[0].SurfaceWeapons!.Entries,w=>w.WeaponType=="Missile")!.ReadyToLaunch==false,"all mounts inoperable/offline reports ready_to_launch false");
                Check(!eng.TryStart(row.SceneGeneration,row.OwnUnits[0].ActorId,"track-7001",asmId,1,out _,out var mountReason) && mountReason=="no_operable_weapon_mount","inoperable mounts reject engage_track with no_operable_weapon_mount");
                m2._isOffline=false;
                // Incompatible weapon/target (e.g. HARM against silent radar) rejects engage_track with weapon_incompatible_with_target.
                ((SeaPower.Vessel)v2.ExecutionTarget!).RangeCompatible=false;
                Check(!eng.TryStart(row.SceneGeneration,row.OwnUnits[0].ActorId,"track-7002",asmId,1,out _,out var compatReason) && compatReason=="weapon_incompatible_with_target","incompatible target rejects engage_track with weapon_incompatible_with_target");
                ((SeaPower.Vessel)v2.ExecutionTarget!).RangeCompatible=true;
                // Native engagement cancellation (ReportCancelledEngagement) surfaces specific reason instead of generic absence.
                var cancelledTask=ship._currentEngageTasks[0];
                eng.RecordNativeCancellation(cancelledTask,"Weapon_TargetIsNotInFiringArcs");
                ship._currentEngageTasks.Remove(cancelledTask);
                Check(broker.PollNative() && broker.TryTakeFeedback(out var cancelFb) && cancelFb!.Stage==FeedbackStage.Interrupted &&
                    cancelFb.ReasonCode=="native_engagement_cancelled_not_in_firing_arc","recorded native cancellation surfaces exact reason on broker retirement");
                Check(broker.TryStop(out _) && ship._currentEngageTasks.Count==0,"stop cleans up remaining concurrent engagement");
            }
            // Destroyed and despawned actors retire active engagements cleanly so PollNative emits actor_destroyed
            // and TryStop confirms cleanup, while a live actor removed from the side registry still fails closed.
            {
                var side=PlayerObservationChecks.World();side._taskforceUnits.Clear();
                var alive=new SeaPower.Vessel();var doomed=new SeaPower.Aircraft {_isInFlight=true};var rogue=new SeaPower.Vessel();
                side._taskforceUnits.Add(alive);side._taskforceUnits.Add(doomed);side._taskforceUnits.Add(rogue);
                var ammo=new SeaPower.Ammunition();ammo._ap._type=SeaPower.Ammunition.Type.Missile;ammo._ap._targetType=SeaPower.Ammunition.Target.AAW;
                alive.AmmunitionNameToAmmunitionDictionary.Add("aam",ammo);alive.AmmunitionAmountDictionary.Add("aam",4);
                doomed.AmmunitionNameToAmmunitionDictionary.Add("aam",ammo);doomed.AmmunitionAmountDictionary.Add("aam",4);
                rogue.AmmunitionNameToAmmunitionDictionary.Add("aam",ammo);rogue.AmmunitionAmountDictionary.Add("aam",4);
                var v1=(SeaPower.Vehicle)side.PlottingTable.Vehicles[0]!;v1.AllowExecutionTargetRead=true;v1.ExecutionTarget=new SeaPower.Vessel {Owned=false};
                var source=new NativePlayerObservationSource(Assembly.GetExecutingAssembly(),"destroyed-engage",allowSurfaceCommands:true,surfaceEngagementMode:NativeSurfaceEngagement.PlatformMode);
                var nav=new NativeSurfaceNavigation(Assembly.GetExecutingAssembly(),source,requireExplicitSelection:true);
                var eng=new NativeSurfaceEngagement(Assembly.GetExecutingAssembly(),source);
                Check(nav.TrySelectOwnedPlatform(source.Capture().Observation!,(_,_)=>true),"destroyed-engage platform armed");
                var broker=new SurfaceCommandBroker(nav,eng);
                ObservationEnvelope Snap(long wall) {var r=source.Capture(wall).Observation!;nav.ProjectCapabilities(r);eng.ProjectCapabilities(r);broker.Retain(r,wall);return r;}
                var row=Snap(2000);
                var doomedObs=row.OwnUnits[1];var rogueObs=row.OwnUnits[2];
                var cDoomed=SurfaceCommandBrokerChecks.Command(row,"doomed-eng");cDoomed.ActorId=doomedObs.ActorId;cDoomed.Kind=CommandKind.EngageContact;cDoomed.Waypoints=null;cDoomed.NavigationPolicy=NavigationPolicy.Unspecified;cDoomed.TrackId="track-7001";cDoomed.WeaponId=doomedObs.SurfaceWeapons!.Entries[0].WeaponId;cDoomed.Rounds=1;
                Check(broker.Submit(ContractJson.Encode(cDoomed),2001).Stage==FeedbackStage.Queued && broker.ApplyNext(2002) && broker.TryTakeFeedback(out var adm) && adm!.Stage==FeedbackStage.TaskAdmitted,"doomed aircraft engagement admitted");
                // Destroy and despawn aircraft (removed from _taskforceUnits as Sea Power does for shot-down aircraft).
                doomed.IsDestroyed=true;side._taskforceUnits.Remove(doomed);
                Check(broker.PollNative() && broker.TryTakeFeedback(out var deadFb) && deadFb!.Stage==FeedbackStage.Interrupted && deadFb.ReasonCode=="actor_destroyed",
                    "destroyed and despawned aircraft retires engagement with actor_destroyed");
                Check(broker.TryStop(out _),"stop confirms cleanup after destroyed aircraft retirement");

                // Now verify a second destroyed+despawned aircraft directly at TryStop (before PollNative ran).
                var doomed2=new SeaPower.Aircraft {_isInFlight=true};doomed2.AmmunitionNameToAmmunitionDictionary.Add("aam",ammo);doomed2.AmmunitionAmountDictionary.Add("aam",4);side._taskforceUnits.Add(doomed2);
                var source2=new NativePlayerObservationSource(Assembly.GetExecutingAssembly(),"destroyed-stop",allowSurfaceCommands:true,surfaceEngagementMode:NativeSurfaceEngagement.PlatformMode);
                var nav2=new NativeSurfaceNavigation(Assembly.GetExecutingAssembly(),source2,requireExplicitSelection:true);
                var eng2=new NativeSurfaceEngagement(Assembly.GetExecutingAssembly(),source2);
                Check(nav2.TrySelectOwnedPlatform(source2.Capture().Observation!,(_,_)=>true),"destroyed-stop platform armed");
                var broker2=new SurfaceCommandBroker(nav2,eng2);
                var row2=source2.Capture(3000).Observation!;nav2.ProjectCapabilities(row2);eng2.ProjectCapabilities(row2);broker2.Retain(row2,3000);
                var doomed2Obs=row2.OwnUnits[2];
                var cDoomed2=SurfaceCommandBrokerChecks.Command(row2,"doomed2-eng");cDoomed2.ActorId=doomed2Obs.ActorId;cDoomed2.Kind=CommandKind.EngageContact;cDoomed2.Waypoints=null;cDoomed2.NavigationPolicy=NavigationPolicy.Unspecified;cDoomed2.TrackId="track-7001";cDoomed2.WeaponId=doomed2Obs.SurfaceWeapons!.Entries[0].WeaponId;cDoomed2.Rounds=1;
                Check(broker2.Submit(ContractJson.Encode(cDoomed2),3001).Stage==FeedbackStage.Queued && broker2.ApplyNext(3002) && broker2.TryTakeFeedback(out _),"doomed2 admitted");
                doomed2.IsDestroyed=true;side._taskforceUnits.Remove(doomed2);
                Check(broker2.TryStop(out _),"TryStop confirms cleanup for destroyed+despawned actor even before PollNative");

                // Conversely, a live actor removed from _taskforceUnits must still fail closed on TryStop.
                var source3=new NativePlayerObservationSource(Assembly.GetExecutingAssembly(),"live-foreign-stop",allowSurfaceCommands:true,surfaceEngagementMode:NativeSurfaceEngagement.PlatformMode);
                var nav3=new NativeSurfaceNavigation(Assembly.GetExecutingAssembly(),source3,requireExplicitSelection:true);
                var eng3=new NativeSurfaceEngagement(Assembly.GetExecutingAssembly(),source3);
                Check(nav3.TrySelectOwnedPlatform(source3.Capture().Observation!,(_,_)=>true),"live-foreign platform armed");
                var broker3=new SurfaceCommandBroker(nav3,eng3);
                var row3=source3.Capture(4000).Observation!;nav3.ProjectCapabilities(row3);eng3.ProjectCapabilities(row3);broker3.Retain(row3,4000);
                var cRogue=SurfaceCommandBrokerChecks.Command(row3,"rogue-eng");cRogue.ActorId=row3.OwnUnits[1].ActorId;cRogue.Kind=CommandKind.EngageContact;cRogue.Waypoints=null;cRogue.NavigationPolicy=NavigationPolicy.Unspecified;cRogue.TrackId="track-7001";cRogue.WeaponId=row3.OwnUnits[1].SurfaceWeapons!.Entries[0].WeaponId;cRogue.Rounds=1;
                Check(broker3.Submit(ContractJson.Encode(cRogue),4001).Stage==FeedbackStage.Queued && broker3.ApplyNext(4002) && broker3.TryTakeFeedback(out _),"rogue admitted");
                side._taskforceUnits.Remove(rogue); // Alive actor removed from controlled side!
                Check(!broker3.TryStop(out var foreignReason) && foreignReason=="actor_or_authority_changed","live actor leaving side registry still fails closed on TryStop");
            }
            // Post-salvo handoff latching and empty-launcher cancellation handling:
            // (1) multi-round salvo whose mount finishes firing between polls stays Completed (handed off),
            // (2) Weapon_NoLauncherAvailable when launchers hit 0 rounds after observed execution stays Completed,
            // (3) Weapon_NoLauncherAvailable when launchers hit 0 rounds with zero execution maps to launchers_empty,
            // (4) genuine mid-salvo cancellation while ammo remains stays Interrupted with exact reason.
            {
                var side=PlayerObservationChecks.World();side._taskforceUnits.Clear();
                var ship=new SeaPower.Vessel();side._taskforceUnits.Add(ship);
                var asm=new SeaPower.Ammunition();asm._ap._type=SeaPower.Ammunition.Type.Missile;asm._ap._targetType=SeaPower.Ammunition.Target.ASuW;
                ship.AmmunitionNameToAmmunitionDictionary.Add("ssn9",asm);ship.AmmunitionAmountDictionary.Add("ssn9",6);
                var v1=(SeaPower.Vehicle)side.PlottingTable.Vehicles[0]!;v1.AllowExecutionTargetRead=true;v1.ExecutionTarget=new SeaPower.Vessel {Owned=false};
                var source=new NativePlayerObservationSource(Assembly.GetExecutingAssembly(),"salvo-handoff",allowSurfaceCommands:true,surfaceEngagementMode:NativeSurfaceEngagement.PlatformMode);
                var nav=new NativeSurfaceNavigation(Assembly.GetExecutingAssembly(),source,requireExplicitSelection:true);
                var eng=new NativeSurfaceEngagement(Assembly.GetExecutingAssembly(),source);
                Check(nav.TrySelectOwnedPlatform(source.Capture().Observation!,(_,_)=>true),"salvo-handoff platform armed");
                var broker=new SurfaceCommandBroker(nav,eng);
                ObservationEnvelope Snap(long wall) {var r=source.Capture(wall).Observation!;nav.ProjectCapabilities(r);eng.ProjectCapabilities(r);broker.Retain(r,wall);return r;}

                // Case 1: mount executes and finishes before the final poll (no cancellation).
                var row=Snap(5000);
                var weaponId=row.OwnUnits[0].SurfaceWeapons!.Entries[0].WeaponId;
                var c1=SurfaceCommandBrokerChecks.Command(row,"salvo-between-polls");c1.Kind=CommandKind.EngageContact;c1.Waypoints=null;c1.NavigationPolicy=NavigationPolicy.Unspecified;c1.TrackId="track-7001";c1.WeaponId=weaponId;c1.Rounds=6;
                Check(broker.Submit(ContractJson.Encode(c1),5001).Stage==FeedbackStage.Queued && broker.ApplyNext(5002) && broker.TryTakeFeedback(out _),"salvo-between-polls admitted");
                var t1=ship._currentEngageTasks[0];
                ship.ExecutingEngagementUid=t1._uid;t1._shotsToFire=2;
                Check(broker.PollNative() && broker.TryTakeFeedback(out var run1) && run1!.Stage==FeedbackStage.NativeTaskRunning,"mid-salvo poll latches execution");
                ship.ExecutingEngagementUid=null;ship._currentEngageTasks.Remove(t1);t1._shotsToFire=1;
                Check(broker.PollNative() && broker.TryTakeFeedback(out var done1) && done1!.Stage==FeedbackStage.Completed && done1.ReasonCode=="native_request_handed_off_not_launch_proof",
                    "salvo retiring after mount finishes between polls reports Completed handoff");

                // Case 2: Weapon_NoLauncherAvailable when launchers hit 0 rounds after observed execution.
                ship.AmmunitionAmountDictionary["ssn9"]=6;
                row=Snap(5100);
                var c2=SurfaceCommandBrokerChecks.Command(row,"salvo-empty-after-fire");c2.Kind=CommandKind.EngageContact;c2.Waypoints=null;c2.NavigationPolicy=NavigationPolicy.Unspecified;c2.TrackId="track-7001";c2.WeaponId=weaponId;c2.Rounds=6;
                Check(broker.Submit(ContractJson.Encode(c2),5101).Stage==FeedbackStage.Queued && broker.ApplyNext(5102) && broker.TryTakeFeedback(out _),"salvo-empty-after-fire admitted");
                var t2=ship._currentEngageTasks[0];
                ship.ExecutingEngagementUid=t2._uid;t2._shotsToFire=1;
                Check(broker.PollNative() && broker.TryTakeFeedback(out _),"case 2 running");
                ship.ExecutingEngagementUid=null;ship.AmmunitionAmountDictionary["ssn9"]=0;
                eng.RecordNativeCancellation(t2,"Weapon_NoLauncherAvailable");
                ship._currentEngageTasks.Remove(t2);
                Check(broker.PollNative() && broker.TryTakeFeedback(out var done2) && done2!.Stage==FeedbackStage.Completed && done2.ReasonCode=="native_request_handed_off_not_launch_proof",
                    "post-salvo Weapon_NoLauncherAvailable with empty tubes after observed execution reports Completed handoff");

                // Case 3: Weapon_NoLauncherAvailable when launchers hit 0 rounds with zero execution maps to launchers_empty.
                ship.AmmunitionAmountDictionary["ssn9"]=6;
                row=Snap(5200);
                var c3=SurfaceCommandBrokerChecks.Command(row,"salvo-empty-no-fire");c3.Kind=CommandKind.EngageContact;c3.Waypoints=null;c3.NavigationPolicy=NavigationPolicy.Unspecified;c3.TrackId="track-7001";c3.WeaponId=weaponId;c3.Rounds=6;
                Check(broker.Submit(ContractJson.Encode(c3),5201).Stage==FeedbackStage.Queued && broker.ApplyNext(5202) && broker.TryTakeFeedback(out _),"salvo-empty-no-fire admitted");
                var t3=ship._currentEngageTasks[0];
                ship.AmmunitionAmountDictionary["ssn9"]=0;
                eng.RecordNativeCancellation(t3,"Weapon_NoLauncherAvailable");
                ship._currentEngageTasks.Remove(t3);
                Check(broker.PollNative() && broker.TryTakeFeedback(out var fail3) && fail3!.Stage==FeedbackStage.Interrupted && fail3.ReasonCode=="native_engagement_cancelled_launchers_empty",
                    "Weapon_NoLauncherAvailable with 0 ammo and zero execution reports launchers_empty interruption");

                // Case 4: Mid-salvo cancellation while ammo remains stays Interrupted with exact reason.
                ship.AmmunitionAmountDictionary["ssn9"]=6;
                row=Snap(5300);
                var c4=SurfaceCommandBrokerChecks.Command(row,"salvo-mid-arc-cancel");c4.Kind=CommandKind.EngageContact;c4.Waypoints=null;c4.NavigationPolicy=NavigationPolicy.Unspecified;c4.TrackId="track-7001";c4.WeaponId=weaponId;c4.Rounds=6;
                Check(broker.Submit(ContractJson.Encode(c4),5301).Stage==FeedbackStage.Queued && broker.ApplyNext(5302) && broker.TryTakeFeedback(out _),"salvo-mid-arc-cancel admitted");
                var t4=ship._currentEngageTasks[0];
                ship.ExecutingEngagementUid=t4._uid;t4._shotsToFire=4;ship.AmmunitionAmountDictionary["ssn9"]=4;
                Check(broker.PollNative() && broker.TryTakeFeedback(out _),"case 4 running");
                ship.ExecutingEngagementUid=null;
                eng.RecordNativeCancellation(t4,"Weapon_TargetIsNotInFiringArcs");
                ship._currentEngageTasks.Remove(t4);
                Check(broker.PollNative() && broker.TryTakeFeedback(out var fail4) && fail4!.Stage==FeedbackStage.Interrupted && fail4.ReasonCode=="native_engagement_cancelled_not_in_firing_arc",
                    "mid-salvo firing-arc cancellation with remaining ammo stays Interrupted with exact cancellation reason");
                Check(broker.TryStop(out _),"salvo-handoff cleanup confirmed");
            }
        }
    }
}

// Small authored native API doubles, not extracted implementation or a weapon simulator.
namespace UnityEngine
{
    public struct Vector2 {public float x,y;}
    public struct Vector3 {public float x,y,z;public Vector3(float x,float y,float z) {this.x=x;this.y=y;this.z=z;}
        public static float Distance(Vector3 a,Vector3 b)=>SeaPower.RadioFixture.Distance;}
}
namespace SeaPower
{
    public sealed class ObjectBaseParameters
    {
        public float _maxRangeInKm;
        public DeckQueueFixture? _flightDeck;
        public readonly System.Collections.Generic.List<DeckRole> _unitRoles=new System.Collections.Generic.List<DeckRole>();
        public AerialRefuelingEquipment? _aerialRefuelingEquipment;
        public readonly System.Collections.Generic.List<SupplySystem> _supplySystems=new System.Collections.Generic.List<SupplySystem>();
        public readonly System.Collections.Generic.List<WeaponSystem> _weaponSystems=new System.Collections.Generic.List<WeaponSystem>();
        public readonly System.Collections.Generic.List<WeaponSystemGun> _gunWeapons=new System.Collections.Generic.List<WeaponSystemGun>();
        public readonly System.Collections.Generic.List<WeaponSystemChaff> _chaffWeapons=new System.Collections.Generic.List<WeaponSystemChaff>();
        public readonly System.Collections.Generic.List<SensorSystem> _visualSensors=new System.Collections.Generic.List<SensorSystem>();
        public readonly System.Collections.Generic.List<SensorSystemECM> _ecmSystems=new System.Collections.Generic.List<SensorSystemECM>();
        public readonly System.Collections.Generic.List<SensorSystem> _sensorSystems=new System.Collections.Generic.List<SensorSystem>();
        public readonly System.Collections.Generic.List<SensorSystemRadar> _airSearchRadars=new System.Collections.Generic.List<SensorSystemRadar>();
        public readonly System.Collections.Generic.List<SensorSystemRadar> _surfaceSearchRadars=new System.Collections.Generic.List<SensorSystemRadar>();
        public readonly System.Collections.Generic.List<SensorSystem> _towedSonarSystems=new System.Collections.Generic.List<SensorSystem>();
        public readonly System.Collections.Generic.List<TowedSystem> _towedSystems=new System.Collections.Generic.List<TowedSystem>();
        public readonly float[] _telegraphVelocities={-6,0,6.4f,12.8f,19.2f,25.6f,32};
    }
    public struct SpeedRequest {public float Value;public static SpeedRequest Knots(float v)=>new SpeedRequest {Value=v};}
    public sealed class SpeedState {public float CommandSpeedInKnots {get;set;}=12;}
    public class BaseSystem
    {
        public sealed class TowedDeployConditions {public float _minTowedSystemDeploySpeed=.038277045f,_maxTowedSystemDeploySpeed=.191385225f;}
        public TowedDeployConditions getTowedSystemDeployConditions()=>new TowedDeployConditions();
        public BoolValue IsOn {get;}=new BoolValue();
        public BoolValue Inoperable {get;}=new BoolValue();
        public StringValue DisplayName {get;}=new StringValue {Value="Authored sensor"};
        public bool _isSubmarineMast;
        public bool TowedSpeedOk=true,TowedAltitudeOk=true,TooShallow,SurfacedSub,SubNearBottom;
        public bool isTowedSystemSpeedWithinDeployConditions(ObjectBase actor)=>TowedSpeedOk;
        public bool isTowedSystemAltitudeWithinDeployConditions(ObjectBase actor)=>TowedAltitudeOk;
        public bool itIsTooShallow(ObjectBase actor)=>TooShallow;
        public bool isSurfacedSubmarine(ObjectBase actor)=>SurfacedSub;
        public bool isSubmarineNearBottom(ObjectBase actor)=>SubNearBottom;
    }
    public class SensorSystem : BaseSystem
    {
        public readonly System.Collections.Generic.List<ObjectBase> _associatedTargets=new System.Collections.Generic.List<ObjectBase>();
        public TowedSystem? _parentTowedSystem;
        public BoolValue SearchBelowLayer {get;}=new BoolValue();
        public virtual bool IsTowedSensor=>_parentTowedSystem!=null;
        public bool IsActiveSensor {get;set;}
        public void Enable(bool ui,bool group)
        {if (ui || group) throw new Exception("UI or group input");IsOn.Value=true;if (_parentTowedSystem!=null) _parentTowedSystem.TowedSystemState=TowedSystem.SystemState.Deploying;}
        public void Disable(bool group)
        {if (group) throw new Exception("group input");IsOn.Value=false;if (_parentTowedSystem!=null) _parentTowedSystem.TowedSystemState=TowedSystem.SystemState.Retracting;}
    }
    public sealed class DecoySystem : SensorSystem
    {
        public override bool IsTowedSensor=>false;
    }
    public sealed class SensorSystemSonar : SensorSystem {public Sonar _sonar=new Sonar();}
    public sealed class SensorSystemRadar : SensorSystem {}
    public sealed class Sonar
    {
        public SonarParameters _sp=new SonarParameters();
        public BoolValue IsActive {get;}=new BoolValue();
    }
    public sealed class SonarParameters {public bool _isActiveOnly;}
    public sealed class TowedSystem : BaseSystem
    {
        public enum SystemState {Stowed,Deploying,Deployed,Retracting}
        public SystemState TowedSystemState {get;set;}
        public bool _isDecoySystem;
        public DecoySystem? _towedDecoy;
    }
    public sealed class SensorSystemECM : SensorSystem
    {
        public readonly ECM _ecm;public bool _geoPositionTargeted;public GeoPosition _associatedTargetPosition;public ObjectBase? _associatedTarget;
        public SensorSystemECM(){_ecm=new ECM(this);}
    }
    public sealed class ECM
    {
        private readonly SensorSystemECM device;public ECM(SensorSystemECM device){this.device=device;}
        public ECMParameters _ep=new ECMParameters();
        public void ceaseOffensiveJam(){device._geoPositionTargeted=false;device._associatedTarget=null;}
    }
    public sealed class ECMParameters {public int _type=1;}
    public class WeaponSystem
    {
        public BoolValue Inoperable {get;}=new BoolValue();
        public bool _isOffline;
        public bool _executingEngageTask;public int _alignmentUID,EndCalls;
        public bool _isAutoEngaging;
        public ObjectBase? _targetObject;
        public EngageTask? _takenEngageTask;
        public void EndEngageTask(bool endAlignment) {EndCalls++;_executingEngageTask=false;}
    }
    public sealed class WeaponSystemGun : WeaponSystem {}
    public sealed class WeaponSystemChaff : WeaponSystem
    {
        public Ammunition? _ammoInUse;
        public int Launches;
        public bool readyToLaunch()=>_ammoInUse!=null && Launches==0;
        public void launchChaff()=>Launches++;
    }
    public sealed class Order
    {
        public enum Type {None,Identify,Attack,ReturnToBase,Refuel} public Type OrderType {get;set;}
        public ObjectBase? Target;
        public ObjectBase? TargetUnit=>Target;
        public int SetOrderCalls;
        public bool RejectIdentify;
        public void SetOrderValue(Type order,ObjectBase target,GeoPosition position) {OrderType=order;Target=target;}
        public void setOrder(Type order,ObjectBase? target,GeoPosition position,bool display)
        {
            SetOrderCalls++;
            if (RejectIdentify && order==Type.Identify) {OrderType=Type.None;Target=null;return;}
            OrderType=order;Target=target;
        }
    }
    public enum AerialRefuelingSystemType {Boom}
    public sealed class AerialRefuelingEquipment
    {
        public bool CanTanker {get;set;}
        public bool CanReceive {get;set;}
        public static bool TryGetCompatibleSystem(ObjectBase tanker,ObjectBase receiver,out AerialRefuelingSystemType system)
        {system=AerialRefuelingSystemType.Boom;return tanker._obp._aerialRefuelingEquipment?.CanTanker==true&&receiver._obp._aerialRefuelingEquipment?.CanReceive==true;}
    }
    public sealed class SupplySystem : BaseSystem
    {
        public bool IsAerialRefuelSystem {get;set;}
        public float FuelCargoCurrent {get;set;}
        public float FuelCargoCapacity {get;set;}
        public bool CanRefuel=>IsAerialRefuelSystem && FuelCargoCurrent>0.0001f;
        public Aircraft? _activeAerialRefuelReceiver;
        public readonly System.Collections.Generic.List<Aircraft> _aerialRefuelReceivers=new System.Collections.Generic.List<Aircraft>();
    }
    public sealed class JamTask
    {
        public JamTask(ObjectBase actor,ObjectBase? target,GeoPosition point,bool display,bool execute)
        {
            if (display || !execute) throw new Exception("wrong jam request");
            foreach(var device in actor._obp._ecmSystems)if(device.IsOn.Value && !device.Inoperable.Value && device._ecm._ep._type is 1 or 2)
            {
                // Mirror stock JamTask toggle-off when an active emitter already targets the same contact.
                if (target!=null && (ReferenceEquals(device._associatedTarget,target) || device._associatedTargets.Contains(target)))
                {device._associatedTarget=null;device._associatedTargets.Remove(target);continue;}
                if (target!=null) {device._geoPositionTargeted=false;device._associatedTarget=target;device._associatedTargets.Add(target);}
                else {device._geoPositionTargeted=true;device._associatedTarget=null;device._associatedTargets.Clear();device._associatedTargetPosition=point;}
            }
        }
    }
    public sealed class Ammunition
    {
        public enum Type {Unknown,Projectile,Missile,Torpedo,Chaff,Noisemaker,Sonobuoy,Bomb} public enum Target {UNKNOWN,AAW,ASuW,ASW,Land}
        public AmmunitionParameters _ap=new AmmunitionParameters();
    }
    public sealed class AmmunitionParameters
    {
        public enum GuidanceType {None,AntiRadiationHoming}
        public GuidanceType _guidanceType;
        public UnityEngine.Vector2 _launchRangesInUnity;
        public Ammunition.Type _type=Ammunition.Type.Missile;
        public Ammunition.Type _subType;
        public Ammunition.Target _targetType=Ammunition.Target.ASuW;
        public Ammunition.Target _secondaryTargetType;
        public bool _hasSecondaryTargetType;
        public bool _targetRequired;
        public bool GuidanceRequiresTarget;
        public string NativeLabel="Authored point missile";
        public string _displayedName=>NativeLabel;
        public string _displayedType="Torpedo";
        public readonly System.Collections.Generic.List<UnityEngine.Vector2> _torpedoSpeedSettings=new System.Collections.Generic.List<UnityEngine.Vector2>();
        public float _maxSpeedOnWireInKnots;
        public float _maxDepthUnity;
    }
    public static class Utils
    {
        public static float SlantToHorizontalRange(float range,float height)=>MathF.Sqrt(MathF.Max(0,range*range-height*height));
        public static float heightInFeetToUnity(float feet)=>feet*0.01f;
        public static Func<float,GeoPosition,float>? HeadingConverter;
        public static float UnityYawToTrueHeading(float unityYaw,GeoPosition at)=>HeadingConverter!=null ? HeadingConverter(unityYaw,at) : unityYaw;
        public static float unityHeightToFeet(float value)=>value*100f;
        public static float unityHeightToNauticalMiles(float value)=>value/27.559496f;
        public static UnityEngine.Vector3 longLatToLocalV3(GeoPosition point,UnityEngine.Vector2 center)=>new UnityEngine.Vector3((float)point.Latitude,0,(float)point.Longitude);
        public static float TerrainAltForHorizon(ObjectBase a,ObjectBase b)=>0;
        public static void RevealContactToObject(ObjectBase receiver,ObjectBase subject,string source,int detail)
        {
            if (source!="Comms" || detail!=3) throw new Exception("unexpected reveal operation");
            RadioFixture.Reveals.Add((receiver,subject));RadioFixture.OnReveal?.Invoke(receiver,subject);if (RadioFixture.ThrowAfterReveal) throw new Exception("authored partial comms effect");
        }
    }
    public sealed class EngageTask
    {
        public enum SalvoType {PerLauncher,PerTarget,InTotal}
        private static int nextUid;
        public readonly int _uid=++nextUid;
        public int _shotsToFire;public readonly bool Auto,Formation;public readonly UnityEngine.Vector3 Target;
        public readonly ObjectBase? NativeTarget;
        public ObjectBase? _targetObject=>NativeTarget;
        public EngageTask(string ammunition,UnityEngine.Vector3 target,ObjectBase actor,int shots,int priority,bool auto,bool formation)
        {_shotsToFire=shots;Target=target;Auto=auto;Formation=formation;}
        public EngageTask(string ammunition,ObjectBase target,ObjectBase actor,int shots,int priority,bool auto,bool formation)
        {_shotsToFire=shots;NativeTarget=target;Auto=auto;Formation=formation;}
    }
    public class WeaponBase : ObjectBase
    {
        public bool _isLaunched;
        public bool _onWire;
        public bool CanCutWire=>!IsDestroyed && _onWire;
        public void CommandCutWire(){if (CanCutWire) _onWire=false;}
        public ObjectBase? _launchPlatform,_currentIntendedTargetObject;
        public ObjectBase? get_CurrentIntendedTargetObject()=>_currentIntendedTargetObject;
        public AmmunitionParameters _ap=new AmmunitionParameters();
        public int InstanceIdValue=1001;
        public int GetInstanceID()=>InstanceIdValue;
    }
    public sealed class WireIntValue {public int Value {get;set;}}
    public sealed class Torpedo : WeaponBase
    {
        public bool WireDepthAllowed;
        public bool CanControlDepthOverWire=>_onWire && WireDepthAllowed;
        public bool HasWireSpeedControl=>_ap._torpedoSpeedSettings.Count>0;
        public FloatValue OrderedWireDepthFeet {get;}=new FloatValue();
        public WireIntValue SpeedSetting {get;}=new WireIntValue();
        public void OrderWireDepth(float depthInFeet){if (CanControlDepthOverWire) OrderedWireDepthFeet.Value=depthInFeet;}
        public void SetWireSpeedSetting(int index){if (_onWire && index>=0 && index<_ap._torpedoSpeedSettings.Count) SpeedSetting.Value=index;}
    }
    public sealed class Missile : WeaponBase {}
}
