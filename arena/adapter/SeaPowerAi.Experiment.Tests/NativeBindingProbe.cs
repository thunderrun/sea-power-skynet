using System;
using System.IO;
using System.Reflection;
using System.Runtime.Loader;
using System.Security.Cryptography;
using SeaPowerAi.Adapter.Core;

namespace SeaPowerAi.Experiment.Tests;

/// <summary>Explicit local metadata-constructor audit. No Capture, task creation/application or Unity method invocation.</summary>
public static class NativeBindingProbe
{
    public static int Run(string managedDirectory)
    {
        string directory=Path.GetFullPath(managedDirectory),phase="assembly_metadata";
        Assembly? Resolve(AssemblyLoadContext context,AssemblyName name)
        {
            string path=Path.Combine(directory,name.Name+".dll");
            return File.Exists(path) ? context.LoadFromAssemblyPath(path) : null;
        }
        AssemblyLoadContext.Default.Resolving+=Resolve;
        try
        {
            string path=Path.Combine(directory,"Seapower-Scripts.dll");
            string hash;
            using (var stream=File.OpenRead(path))
                hash=Convert.ToHexString(SHA256.HashData(stream)).ToLowerInvariant();
            var game=AssemblyLoadContext.Default.LoadFromAssemblyPath(path);
            string mvid=game.ManifestModule.ModuleVersionId.ToString("D");
            if (!NativePlayerObservationSource.IsSupportedAssembly(hash,mvid))
                throw new InvalidDataException("unsupported_metadata_fingerprint");
            phase="source_constructor";
            var source=new NativePlayerObservationSource(game,"local-metadata-audit",allowSurfaceCommands:true);
            phase="objective_constructor";_=new PlayerMissionObjectivesReader(game);
            phase="mission_briefing_constructor";_=new NativeMissionBriefingReader(game);
            phase="mission_popup_constructor";_=new NativeMissionPopup(game);
            phase="briefing_pause_hooks";
            foreach(var (type,method) in new[]{("SeaPower.RichMissionMessages+<>c","<CreateMissionPopupModal>b__3_0"),("SeaPower.GameTime","Pause"),
                ("SeapowerUI.WindowHost","OpenNewWindow"),("SeapowerUI.WindowHost","CloseWindow"),("SeaPower.MissionManager","BeginAcceptedExit"),
                ("SeaPower.MissionManager","DoUnload"),("SeaPower.MissionManager","SceneManager_missionUnloaded"),("SeaPower.SceneCreator","AddWaypoints")})
                _=game.GetType(type,true)!.GetMethod(method,BindingFlags.DeclaredOnly|BindingFlags.Static|BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic)
                    ?? throw new MissingMethodException(type,method);
            phase="mission_area_constructor";_=new NativeMissionAreasReader(game);_=new NativeMissionAreasReader(game,includeRadius:true,opposing:true,strictBindings:true);
            phase="map_annotations_constructor";_=new NativeMapAnnotationsReader(game,opposing:false,strictBindings:true);_=new NativeMapAnnotationsReader(game,opposing:true,strictBindings:true);
            phase="surface_constructor";_=new NativeSurfaceNavigation(game,source,requireExplicitSelection:true);
            phase="point_engagement_constructor";_=new NativeSurfaceEngagement(game,source);
            phase="contact_engagement_constructor";_=new NativeSurfaceEngagement(game,new NativePlayerObservationSource(game,"guided-metadata-audit",allowSurfaceCommands:true,surfaceEngagementMode:NativeSurfaceEngagement.GuidedMode));
            phase="surface_salvo_constructor";_=new NativeSurfaceEngagement(game,new NativePlayerObservationSource(game,"salvo-metadata-audit",allowSurfaceCommands:true,surfaceEngagementMode:NativeSurfaceEngagement.SalvoMode));
            phase="platform_constructor";var platform=new NativePlayerObservationSource(game,"platform-metadata-audit",allowSurfaceCommands:true,surfaceEngagementMode:NativeSurfaceEngagement.PlatformMode,companionIdentity:new CompanionMatchIdentity());var engagement=new NativeSurfaceEngagement(game,platform,observeNativeEngagements:true);_=new NativePlatformControls(game,platform);
            var tacticalDoctrine=new NativeTacticalDoctrine(game);
            if (!tacticalDoctrine.HasAutoEngageCleanupBindings) throw new MissingMemberException("SeaPower.ObjectBase","auto_engage_cleanup_bindings");
            phase="engagement_range_metadata";_=new NativeEngagementRange(game,platform,engagement);
            phase="platform_movement_constructor";_=new NativeSurfaceNavigation(game,platform,requireExplicitSelection:true);
            phase="battlefield_metadata";_=new NativeBattlefieldTelemetry(game,platform);_=new NativeCompanionOrders(game,platform);
            if(game.GetType("SeaPower.ObjectBase",true)!.GetProperty("IsDestroyed")?.GetSetMethod(true)==null)throw new MissingMethodException("native_destroyed_flag_setter");
            phase="threat_alert_metadata";
            const BindingFlags declaredInstance=BindingFlags.DeclaredOnly|BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic;
            var actor=game.GetType("SeaPower.ObjectBase",true)!;
            var torpedo=game.GetType("SeaPower.Torpedo",true)!;
            if(actor.GetMethod("set_ThreatingTorpedo",declaredInstance,null,new[]{torpedo},null)==null ||
                actor.GetProperty("ThreatingTorpedo",declaredInstance)?.PropertyType!=torpedo)
                throw new MissingMemberException("ObjectBase","ThreatingTorpedo");
            if(game.GetType("SeaPower.Submarine",true)!.GetField("_state_torpedoEvasion",declaredInstance)?.FieldType!=game.GetType("SubmarineStates.TorpedoEvasion",true))
                throw new MissingFieldException("Submarine","_state_torpedoEvasion");
            var missile=game.GetType("SeaPower.Missile",true)!;
            if(actor.GetMethod("set_ThreateningMissile",declaredInstance,null,new[]{missile},null)==null ||
                missile.GetProperty("CurrentTarget")?.PropertyType!=actor)
                throw new MissingMethodException("opponent_missile_warning");
            foreach(var (type,method) in new[]{("WeaponSystemGun","fire"),("WeaponSystemCIWS","StartFire"),("ObjectBase","isUnit"),
                ("ObjectBase","get_IsAirUnit"),("ObjectBase","get_IsPlayerObject")})
                _=game.GetType("SeaPower."+type,true)!.GetMethod(method,declaredInstance,null,Type.EmptyTypes,null)
                    ?? throw new MissingMethodException(type,method);
            if(actor.GetMethod("ReportUnderFireFrom",declaredInstance,null,new[]{actor},null)==null)
                throw new MissingMethodException("ObjectBase","ReportUnderFireFrom");
            if(game.GetType("SeapowerUI.ViewModels.MainGameViewModel",true)!.GetMethod("RaiseAlert",declaredInstance,null,new[]{actor,typeof(string)},null)==null)
                throw new MissingMethodException("MainGameViewModel","RaiseAlert(ObjectBase,string)");
            phase="aircraft_landing_metadata";_=new NativeLandingObservation(game,platform);
            phase="aircraft_takeoff_metadata";_=new NativeTakeoffObservation(game,platform);
            phase="air_operations_metadata";
            var approach=game.GetType("SeaPower.Approach",true)!;
            if(approach.GetMethod("onEnter",BindingFlags.DeclaredOnly|BindingFlags.Instance|BindingFlags.Public)==null)
                throw new MissingMethodException("Approach","onEnter");
            if(approach.GetField("_flightDeckTask",BindingFlags.DeclaredOnly|BindingFlags.Instance|BindingFlags.NonPublic)?.FieldType!=game.GetType("SeaPower.FlightDeckTask",true))
                throw new MissingFieldException("Approach","_flightDeckTask");
            foreach(var (type,method) in new[]{("GroundTaxiPhysics","OnFixedUpdate"),("EmbarkElevator","MoveToRidePosition")})
                _=game.GetType("SeaPower."+type,true)!.GetMethod(method,BindingFlags.DeclaredOnly|BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic, null,Type.EmptyTypes,null)
                    ?? throw new MissingMethodException(type,method);
            phase="opponent_metadata";
            var opposing=new NativePlayerObservationSource(game,"opponent-metadata-audit",allowSurfaceCommands:true,
                surfaceEngagementMode:NativeSurfaceEngagement.PlatformMode,companionIdentity:new CompanionMatchIdentity(),opposing:true);
            _=new NativeSurfaceNavigation(game,opposing,requireExplicitSelection:true);
            foreach(var (type,method) in new[]{("Trigger","TryActionTrigger"),("RichMissionMessages","FormatPopupMessageText"),
                 ("Taskforce","CheckAI"),("Taskforce","CheckAlertState"),("Taskforce","RaiseAlert"),("Taskforce","CancelAlert"),
                 ("UnitFormation","CheckAI"),("UnitFormation","CheckForRadarScan"),("UnitFormation","RaiseAlert"),
                 ("AI","HandleCarrierFunctions"),("AI","UpdateJammerPositioning"),("AI","CheckRetreatAfterWeaponsExpended"),
                 ("AI","KeepTowedArrayStreamed"),("AI","CheckForRaiseAlert"),("AI","CancelAlert"),
                 ("AI","UpdateAutoCruiseMissileTargets"),("AI","UpdateDefensiveMissileTargets"),("AI","UpdateTaskforceCuedMissileTargets"),
                 ("AI","FireSubmarineMissileVolley"),("AI","FireTaskforceCuedMissiles"),
                 ("Submarine","HoldCuedFiringConnection"),("Submarine","OnFixedUpdate"),("Vessel","OnFixedUpdate"),
                 ("StateMachine","getTransition"),("TorpedoWireController","get_CanControl"),
                 ("SensorUtils","CheckForLikelyHostile"),("Aircraft","get_CanUseAIStates"),("ObjectBase","get_AllowCombatSpeedControl")})
                _=game.GetType("SeaPower."+type,true)!.GetMethod(method,BindingFlags.DeclaredOnly|BindingFlags.Static|BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic)
                    ?? throw new MissingMethodException(type,method);
            foreach(var (type,field) in new[]{
                 ("AI","_baseObject"),("AI","_onAlert"),("AI","_turnOffAirSearchRadarsTime"),("AI","_turnOffSurfaceSearchRadarsTime"),
                 ("AI","_objectToAttack"),("AI","_objectToClassify"),("AI","_objectToIdentify"),("AI","_objectToReacquire"),
                 ("AI","_autoSelectedMissileTargets"),("AI","_defensiveMissileTargets"),("AI","_taskforceCuedMissileTargets"),
                 ("TorpedoWireController","_submarine"),("ObjectBase","_speedSetByPlayer"),("ObjectBase","_ai"),("BaseSystem","_baseObject"),
                 ("StateMachine","_anyTransitions"),("StateMachine","_currentTransitions"),
                 ("Submarine","state_default"),("Submarine","_clearDatumUntil"),("Submarine","_pendingClearDatum"),
                 ("Vessel","state_default"),("Taskforce","_isOnAlert"),("Taskforce","_taskforceUnits"),("Taskforce","Formations"),
                 ("UnitFormation","_taskforce"),("UnitFormation","_isOnAlert")})
                _=game.GetType("SeaPower."+type,true)!.GetField(field,BindingFlags.DeclaredOnly|BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic)
                    ?? throw new MissingFieldException(type,field);
            var smType=game.GetType("SeaPower.StateMachine",true)!;
            if(smType.GetProperty("CurrentState",BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic)==null)
                throw new MissingMemberException("StateMachine","CurrentState");
            if(Array.Find(smType.GetMethods(BindingFlags.DeclaredOnly|BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic),
                m=>m.Name=="setState" && m.GetParameters().Length==1)==null)
                throw new MissingMethodException("StateMachine","setState(IState)");
            var courseProp=game.GetType("SeaPower.ObjectBase",true)!.GetProperty("CourseCommand",BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic)
                ?? throw new MissingMemberException("ObjectBase","CourseCommand");
            if(courseProp.PropertyType.GetProperty("Value",BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic)?.CanWrite!=true)
                throw new MissingMemberException("ObjectBase.CourseCommand","Value");
            var flightDeckType=game.GetType("SeaPower.FlightDeck",true)!;
            if(flightDeckType.GetField("_currentAmmo",BindingFlags.DeclaredOnly|BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic)?.FieldType!=typeof(float))
                throw new MissingFieldException("FlightDeck","_currentAmmo");
            if(flightDeckType.GetField("_accountableAmmunition",BindingFlags.DeclaredOnly|BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic)?.FieldType!=typeof(System.Collections.Generic.Dictionary<string,int>))
                throw new MissingFieldException("FlightDeck","_accountableAmmunition");
            var slotType=game.GetType("SeaPower.FlightDeckParking+Slot",false);
            var launchPointType=game.GetType("SeaPower.LaunchPoint",false);
            var launch=slotType!=null && launchPointType!=null
                ? flightDeckType.GetMethod("launchVehicle",BindingFlags.DeclaredOnly|BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic,
                    null,new[]{game.GetType("SeaPower.Elevator",true)!,typeof(int),typeof(int),typeof(int),typeof(int),
                        game.GetType("SeaPower.UnitFormation",true)!.MakeByRefType(),typeof(bool),game.GetType("SeaPower.LaunchTaskParameters",true)!,slotType,launchPointType},null)
                : null;
            launch??=flightDeckType.GetMethod("launchVehicle",BindingFlags.DeclaredOnly|BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic,
                null,new[]{game.GetType("SeaPower.Elevator",true)!,typeof(int),typeof(int),typeof(int),typeof(int),
                    game.GetType("SeaPower.UnitFormation",true)!.MakeByRefType(),typeof(bool),game.GetType("SeaPower.LaunchTaskParameters",true)!},null);
            if(launch?.ReturnType!=game.GetType("SeaPower.ObjectBase",true))throw new MissingMethodException("FlightDeck","launchVehicle");
            phase="tactical_doctrine_metadata";
            var ltpType=game.GetType("SeaPower.LaunchTaskParameters",true)!;
            foreach (var fieldName in new[]{"_missionType","_fromScript","_fromSave"})
                if (ltpType.GetField(fieldName,BindingFlags.DeclaredOnly|BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic)==null)
                    throw new MissingFieldException("LaunchTaskParameters",fieldName);
            if (tacticalDoctrine.UsesRuleSet)
            {
                var chaffType=game.GetType("SeaPower.WeaponSystemChaff",true)!;
                if (chaffType.GetField("_rounds",BindingFlags.DeclaredOnly|BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic)==null)
                    throw new MissingFieldException("WeaponSystemChaff","_rounds");
                var madType=game.GetType("SeaPower.SensorSystemMAD",true)!;
                foreach (var fieldName in new[]{"_towedMadMinDeploySpeed","_towedMadMaxDeploySpeed"})
                    if (madType.GetField(fieldName,BindingFlags.DeclaredOnly|BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic)==null)
                        throw new MissingFieldException("SensorSystemMAD",fieldName);
                foreach (var propName in new[]{"IsTowedMAD","CanDeployTowedMAD","IsAtDeploymentAltitude"})
                    if (madType.GetProperty(propName,BindingFlags.DeclaredOnly|BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic)==null)
                        throw new MissingMemberException("SensorSystemMAD",propName);
                if (madType.GetMethod("RetractTowedMAD",BindingFlags.DeclaredOnly|BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic,null,Type.EmptyTypes,null)==null)
                    throw new MissingMethodException("SensorSystemMAD","RetractTowedMAD");
            }
            phase="cinema_selection_hooks";
            var mainGameInner=game.GetType("SeapowerUI.ViewModels.MainGameViewModel+<>c",true)!;
            if((mainGameInner.GetMethod("<OnStart>b__246_1",BindingFlags.DeclaredOnly|BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic,null,new[]{typeof(object)},null)
                ?? mainGameInner.GetMethod("<OnStart>b__247_1",BindingFlags.DeclaredOnly|BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic,null,new[]{typeof(object)},null))==null)
                throw new MissingMethodException("MainGameViewModel+<>c","<OnStart>b__246_1|<OnStart>b__247_1");
            if(game.GetType("SeapowerUI.ViewModels.MissionEditorGameplayAnchorItem",true)!.GetMethod("<get_ReturnSelectedAircraftCommand>b__46_0",
                BindingFlags.DeclaredOnly|BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic)==null)
                throw new MissingMethodException("MissionEditorGameplayAnchorItem","<get_ReturnSelectedAircraftCommand>b__46_0");
            foreach(var typeName in new[]{"SeapowerUI.MapUnitViewModel","SeapowerUI.MapFormationViewModel"})
            {
                var prop=game.GetType(typeName,true)!.GetProperty("Selected",BindingFlags.DeclaredOnly|BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic);
                if(prop==null || prop.PropertyType!=typeof(bool) || prop.GetSetMethod(true)==null)
                    throw new MissingMemberException(typeName,"Selected(bool)");
            }
            var inputHandler=game.GetType("SeaPower.InputHandler",true)!;
            foreach(var fieldName in new[]{"menuOpen","consoleOpen","typingActive"})
                if(inputHandler.GetField(fieldName,BindingFlags.DeclaredOnly|BindingFlags.Instance|BindingFlags.Public)?.FieldType!=typeof(bool))
                    throw new MissingFieldException("InputHandler",fieldName);
            if(inputHandler.GetField("typingElement",BindingFlags.DeclaredOnly|BindingFlags.Instance|BindingFlags.Public)?.FieldType.FullName!="Noesis.UIElement")
                throw new MissingFieldException("InputHandler","typingElement");
            if(inputHandler.GetProperty("RebindMode",BindingFlags.DeclaredOnly|BindingFlags.Instance|BindingFlags.Public)?.PropertyType.GetProperty("Value")?.PropertyType!=typeof(bool))
                throw new MissingMemberException("InputHandler","RebindMode.Value");
            var optionsManager=game.GetType("SeaPower.OptionsManager",true)!;
            if(optionsManager.GetProperty("HideUnidentifiedIn3D",BindingFlags.DeclaredOnly|BindingFlags.Instance|BindingFlags.Public)?.GetGetMethod()==null)
                throw new MissingMemberException("OptionsManager","get_HideUnidentifiedIn3D");
            var ammoParams=game.GetType("SeaPower.AmmunitionParameters",true)!;
            if(ammoParams.GetField("_dropDuration",BindingFlags.DeclaredOnly|BindingFlags.Instance|BindingFlags.Public)?.FieldType!=typeof(float))
                throw new MissingFieldException("AmmunitionParameters","_dropDuration");
            phase="player_unit_control_menu_hooks";
            var objVm=game.GetType("SeapowerUI.ViewModels.ObjectBaseViewModel",true)!;
            if(objVm.GetMethod("GetContextMenuItems",BindingFlags.DeclaredOnly|BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic)==null)
                throw new MissingMethodException("ObjectBaseViewModel","GetContextMenuItems");
            if(objVm.GetField("_objectBase",BindingFlags.DeclaredOnly|BindingFlags.Instance|BindingFlags.Public)?.FieldType!=game.GetType("SeaPower.ObjectBase",true))
                throw new MissingFieldException("ObjectBaseViewModel","_objectBase");
            var formType=game.GetType("SeaPower.UnitFormation",true)!;
            if(formType.GetMethod("GetContextMenuItems",BindingFlags.DeclaredOnly|BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic)==null)
                throw new MissingMethodException("UnitFormation","GetContextMenuItems");
            if(formType.GetProperty("Stations",BindingFlags.DeclaredOnly|BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic)==null)
                throw new MissingMemberException("UnitFormation","Stations");
            if(game.GetType("SeaPower.Station",true)!.GetProperty("UnitObject",BindingFlags.DeclaredOnly|BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic)?.PropertyType!=game.GetType("SeaPower.ObjectBase",true))
                throw new MissingMemberException("Station","UnitObject");
            var menuItem=game.GetType("SeapowerUI.ViewModels.ContextMenuItem",true)!;
            if(menuItem.GetProperty("IsCheckable",BindingFlags.DeclaredOnly|BindingFlags.Instance|BindingFlags.Public)?.GetSetMethod(false)==null)
                throw new MissingMemberException("ContextMenuItem","IsCheckable");
            phase="resolved_reference_metadata";_=new NativeReferenceBook(game);
            phase="radio_identification_constructor";_=new NativeRadioIdentification(game,source);
            phase="tool_parity_metadata";
            var objType=game.GetType("SeaPower.ObjectBase",true)!;
            var geoType=game.GetType("SeaPower.GeoPosition",true)!;
            var orderType=game.GetType("SeaPower.Order",true)!;
            var orderEnum=game.GetType("SeaPower.Order+Type",true)!;
            var subType=game.GetType("SeaPower.Submarine",true)!;
            var subParamsType=game.GetType("SeaPower.SubmarineParameters",true)!;
            var snorkelType=game.GetType("SeaPower.SnorkelMastSystem",true)!;
            var attackType=game.GetType("SeaPower.AttackAtWaypoint",true)!;
            var ammoParamsType=game.GetType("SeaPower.AmmunitionParameters",true)!;
            const BindingFlags any=BindingFlags.Instance|BindingFlags.Static|BindingFlags.Public|BindingFlags.NonPublic;
            if (objType.GetMethod("CanAcceptAircraft",any,null,new[]{objType,typeof(bool),typeof(bool),typeof(bool)},null)==null) throw new MissingMethodException("ObjectBase","CanAcceptAircraft");
            if (objType.GetMethod("Rebase",any,null,new[]{objType},null)==null) throw new MissingMethodException("ObjectBase","Rebase");
            if (objType.GetMethod("EngageAtWaypointPosition",any,null,new[]{objType,ammoParamsType},null)==null) throw new MissingMethodException("ObjectBase","EngageAtWaypointPosition");
            if (objType.GetField("_velocityInKnots",any)==null) throw new MissingFieldException("ObjectBase","_velocityInKnots");
            if (objType.GetProperty("MaxForwardSpeedSubmergedInKnots",any)==null) throw new MissingMemberException("ObjectBase","MaxForwardSpeedSubmergedInKnots");
            if (orderType.GetMethod("setOrder",any,null,new[]{orderEnum,objType,geoType,typeof(bool)},null)==null) throw new MissingMethodException("Order","setOrder");
            if (subType.GetMethod("isBelowPeriscopeDepth",any,null,Type.EmptyTypes,null)==null) throw new MissingMethodException("Submarine","isBelowPeriscopeDepth");
            if (subType.GetProperty("IsSubmerged",any)==null) throw new MissingMemberException("Submarine","IsSubmerged");
            if (subParamsType.GetField("_periscopeDepth",any)==null) throw new MissingFieldException("SubmarineParameters","_periscopeDepth");
            if (subParamsType.GetField("_surfaceCoefficient",any)==null) throw new MissingFieldException("SubmarineParameters","_surfaceCoefficient");
            if (game.GetType("SeaPower.Helicopter",true)!.GetField("_maxSpeedSeaLevel",any)==null) throw new MissingFieldException("Helicopter","_maxSpeedSeaLevel");
            if (snorkelType.GetProperty("MaxForwardVelocity",any)==null) throw new MissingMemberException("SnorkelMastSystem","MaxForwardVelocity");
            if (game.GetType("SeaPower.Globals",true)!.GetField("_weaponLaunchAltitudeOffset",any)==null) throw new MissingFieldException("Globals","_weaponLaunchAltitudeOffset");
            if (game.GetType("SeaPower.TerrainUtils",true)!.GetMethod("GetHeightAt",any,null,new[]{geoType,typeof(bool),typeof(bool),typeof(bool)},null)==null) throw new MissingMethodException("TerrainUtils","GetHeightAt");
            foreach (string f in new[]{"_ammo","_altOffset","_minAltitude","_maxAltitude","_targetObject","_hasTargetObject","_engageAtWaypointPosition","_triggerRange","_targetAltitude","_salvoType","_areaRadius","_formationAttack","_attackOnlyDetected","_attackTargetRoles","_attackTargetFilters","_engageTaskCanAttackUndetectedTargets"})
                if (attackType.GetField(f,any)==null) throw new MissingFieldException("AttackAtWaypoint",f);
            if (objType.GetMethod("GetWeaponSystemsForAmmunition",any,null,new[]{typeof(string),typeof(bool)},null)==null) throw new MissingMethodException("ObjectBase","GetWeaponSystemsForAmmunition");
            if (objType.GetMethod("DoesAmmoMatchTarget",any,null,new[]{typeof(string),objType,typeof(bool)},null)==null) throw new MissingMethodException("ObjectBase","DoesAmmoMatchTarget");
            if (objType.GetMethod("setTelegraph",any,null,new[]{typeof(int)},null)==null) throw new MissingMethodException("ObjectBase","setTelegraph");
            var weaponSysType=game.GetType("SeaPower.WeaponSystem",true)!;
            if (weaponSysType.GetField("_isOffline",any)==null) throw new MissingFieldException("WeaponSystem","_isOffline");
            var baseSysType=game.GetType("SeaPower.BaseSystem",true)!;
            if (baseSysType.GetProperty("Inoperable",any)==null) throw new MissingMemberException("BaseSystem","Inoperable");
            foreach (string m in new[]{"isTowedSystemSpeedWithinDeployConditions","isTowedSystemAltitudeWithinDeployConditions","itIsTooShallow","isSurfacedSubmarine","isSubmarineNearBottom"})
                if (baseSysType.GetMethod(m,any,null,new[]{objType},null)==null) throw new MissingMethodException("BaseSystem",m);
            if (baseSysType.GetField("_isSubmarineMast",any)==null) throw new MissingFieldException("BaseSystem","_isSubmarineMast");
            var towedSysType=game.GetType("SeaPower.TowedSystem",true)!;
            if (game.GetType("SeaPower.ObjectBaseParameters",true)!.GetField("_towedSystems",any)==null) throw new MissingFieldException("ObjectBaseParameters","_towedSystems");
            if (towedSysType.GetField("_isDecoySystem",any)==null) throw new MissingFieldException("TowedSystem","_isDecoySystem");
            if (towedSysType.GetField("_towedDecoy",any)==null) throw new MissingFieldException("TowedSystem","_towedDecoy");
            _ = game.GetType("SeaPower.DecoySystem",true)!;
            var sensorSysType=game.GetType("SeaPower.SensorSystem",true)!;
            if (sensorSysType.GetField("_associatedTargets",any)==null) throw new MissingFieldException("SensorSystem","_associatedTargets");
            if (sensorSysType.GetProperty("SearchBelowLayer",any)==null) throw new MissingFieldException("SensorSystem","SearchBelowLayer");
            var weaponBaseType=game.GetType("SeaPower.WeaponBase",true)!;
            if (weaponBaseType.GetField("_onWire",any)==null) throw new MissingFieldException("WeaponBase","_onWire");
            if (weaponBaseType.GetProperty("CanCutWire",any)==null) throw new MissingFieldException("WeaponBase","CanCutWire");
            if (weaponBaseType.GetMethod("CommandCutWire",any,null,Type.EmptyTypes,null)==null) throw new MissingMethodException("WeaponBase","CommandCutWire");
            var torpedoSysType=game.GetType("SeaPower.Torpedo",true)!;
            if (torpedoSysType.GetProperty("CanControlDepthOverWire",any)==null) throw new MissingFieldException("Torpedo","CanControlDepthOverWire");
            if (torpedoSysType.GetProperty("OrderedWireDepthFeet",any)==null) throw new MissingFieldException("Torpedo","OrderedWireDepthFeet");
            if (torpedoSysType.GetProperty("HasWireSpeedControl",any)==null) throw new MissingFieldException("Torpedo","HasWireSpeedControl");
            if (torpedoSysType.GetProperty("SpeedSetting",any)==null) throw new MissingFieldException("Torpedo","SpeedSetting");
            if (torpedoSysType.GetMethod("OrderWireDepth",any,null,new[]{typeof(float)},null)==null) throw new MissingMethodException("Torpedo","OrderWireDepth");
            if (torpedoSysType.GetMethod("SetWireSpeedSetting",any,null,new[]{typeof(int)},null)==null) throw new MissingMethodException("Torpedo","SetWireSpeedSetting");
            if (ammoParamsType.GetField("_torpedoSpeedSettings",any)==null) throw new MissingFieldException("AmmunitionParameters","_torpedoSpeedSettings");
            if (ammoParamsType.GetField("_maxSpeedOnWireInKnots",any)==null) throw new MissingFieldException("AmmunitionParameters","_maxSpeedOnWireInKnots");
            if (ammoParamsType.GetField("_maxDepthUnity",any)==null) throw new MissingFieldException("AmmunitionParameters","_maxDepthUnity");
            if (game.GetType("SeaPower.Environment",true)!.GetProperty("SeaState",any)==null) throw new MissingMemberException("Environment","SeaState");
            if (subParamsType.GetField("_telegraphVelocities",any)==null) throw new MissingFieldException("SubmarineParameters","_telegraphVelocities");
            if (objType.GetMethod("ReportCancelledEngagement",any,null,new[]{game.GetType("SeaPower.EngageTask",true)!,typeof(string),typeof(string),typeof(string),typeof(bool)},null)==null)
                throw new MissingMethodException("ObjectBase","ReportCancelledEngagement(EngageTask,...)");
            Console.WriteLine("native_metadata_bindings_ok; no_capture_tasks_or_unity_methods_invoked");return 0;
        }
        catch (Exception error)
        {Console.WriteLine("native_metadata_bindings_failed_phase="+phase+"; exception="+error.GetType().Name+"; not_a_native_runtime_result");
            if (error is MissingMemberException) Console.WriteLine(error.Message);
            return 1;}
        finally {AssemblyLoadContext.Default.Resolving-=Resolve;}
    }
}
