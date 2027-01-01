using System;
using System.Collections;
using System.Collections.Generic;
using System.Reflection;
using System.Runtime.CompilerServices;
using SeaPowerAi.Contracts;
using Member = SeaPowerAi.Adapter.Core.NativePlayerObservationSource.Member;

namespace SeaPowerAi.Adapter.Core;

/// <summary>Stock orders for owned bases, aircraft and submarines. The game owns their execution.</summary>
public sealed class NativeCompanionOrders
{
    private readonly NativePlayerObservationSource source;
    private readonly NativeTacticalDoctrine doctrineAdapter;
    private readonly Type airplane,helicopter,submarine;
    private readonly Member controllable,hasControl,destroyed,airborne,helicopterAirborne,parameters,deck,unitRoles,
        cavitationForbidden,cavitationValue,weaponStatus,airParams,helicopterParams,airHeights,helicopterHeights,
        initialLoadout,hasSonobuoys,sonobuoyState,sonobuoyValue;
    private readonly object airfieldRole,carrierRole,cvsRole,cvlRole;
    private readonly MethodInfo setDepth,airHeight,helicopterHeight,setPosture,toFeet;
    private readonly Member stateMachine,currentState,statePriority,subDefault,torpedoEvasion,threateningTorpedo,unitDefense,manual,despawned;
    private readonly MethodInfo setState;
    private readonly NativeAircraftRecovery recovery;
    private readonly NativeFlightDeckQueue deckQueue;
    private static readonly string[] DepthIds={"surface","periscope","shallow","above-layer","below-layer","deep","very-deep"};
    private static readonly VerticalPreset[] DepthPresets=Array.ConvertAll(DepthIds,id=>new VerticalPreset {PresetId=id});
    private readonly ConditionalWeakTable<float[],VerticalPreset[]> heightPresetsCache=new();

    public NativeCompanionOrders(Assembly game,NativePlayerObservationSource source)
    {
        this.source=source;
        Type actor=game.GetType("SeaPower.ObjectBase",true)!,fit=game.GetType("SeaPower.Loadout",true)!,
            onBoard=game.GetType("SeaPower.VehicleTypeOnBoard",true)!,squadron=game.GetType("SeaPower.Squadron",true)!;
        airplane=game.GetType("SeaPower.Aircraft",true)!;helicopter=game.GetType("SeaPower.Helicopter",true)!;submarine=game.GetType("SeaPower.Submarine",true)!;
        Type launchParameters=game.GetType("SeaPower.LaunchTaskParameters",true)!;
        controllable=Bind(actor,"IsControllable");hasControl=Bind(actor,"HasControl");destroyed=Bind(actor,"IsDestroyed");
        airborne=Bind(airplane,"_isInFlight");helicopterAirborne=Bind(helicopter,"_isInFlight");
        parameters=Bind(actor,"_obp");deck=Bind(parameters.ValueType,"_flightDeck");
        unitRoles=Bind(parameters.ValueType,"_unitRoles");
        var roleType=unitRoles.ValueType.GetGenericArguments()[0];
        airfieldRole=Enum.Parse(roleType,"Airfield");carrierRole=Enum.Parse(roleType,"Carrier");
        cvsRole=Enum.Parse(roleType,"CVS");cvlRole=Enum.Parse(roleType,"CVL");
        deckQueue=new NativeFlightDeckQueue(game,deck.ValueType,onBoard,fit,squadron,launchParameters);
        airParams=Bind(airplane,"Ap");helicopterParams=Bind(helicopter,"_hp");airHeights=Bind(airParams.ValueType,"_presetAltitudes");helicopterHeights=Bind(helicopterParams.ValueType,"_presetAltitudes");
        airHeight=Method(airplane,"setPresetHeight",typeof(int),typeof(bool));helicopterHeight=Method(helicopter,"setPresetHeight",typeof(int),typeof(bool));
        setDepth=Method(submarine,"setPresetDepth",typeof(int),typeof(bool));
        var state=game.GetType("IState",true)!;
        stateMachine=Bind(actor,"StateMachine");currentState=Bind(stateMachine.ValueType,"CurrentState");
        statePriority=Bind(state,"Priority");setState=Method(stateMachine.ValueType,"setState",state);
        subDefault=Bind(submarine,"state_default");torpedoEvasion=Bind(submarine,"_state_torpedoEvasion");
        threateningTorpedo=Bind(actor,"ThreatingTorpedo");unitDefense=Bind(game.GetType("SeaPower.Globals",true)!,"_testIsUnitDefenseActive");
        manual=Bind(actor,"_playerCommandOverride");despawned=Bind(actor,"IsDespawned");
        toFeet=game.GetType("SeaPower.Utils",true)!.GetMethod("unityHeightToFeet",new[]{typeof(float)}) ?? throw new MissingMethodException("native_height_conversion");
        cavitationForbidden=Bind(actor,"CavitationForbidden");cavitationValue=Bind(cavitationForbidden.ValueType,"Value");
        weaponStatus=Bind(actor,"_weaponStatus");setPosture=Method(actor,"SetWeaponStatus",weaponStatus.ValueType,typeof(bool));
        doctrineAdapter=new NativeTacticalDoctrine(game);
        initialLoadout=Bind(actor,"_initialLoadoutCapabilities");hasSonobuoys=Bind(initialLoadout.ValueType,"_hasSonobuoys");
        sonobuoyState=Bind(actor,"SonoDeployState");sonobuoyValue=Bind(sonobuoyState.ValueType,"Value");
        recovery=new NativeAircraftRecovery(actor);
    }
    private static Member Bind(Type type,string field)=>NativePlayerObservationSource.Bind(type,field);
    private static MethodInfo Method(Type type,string name,params Type[] args)=>type.GetMethod(name,BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic,null,args,null)
        ?? throw new MissingMethodException(type.FullName,name);
    private bool Ready(object actor)=>!(bool)destroyed.Read(actor)! && (bool)controllable.Read(actor)! && (bool)hasControl.Read(actor)!;
    private bool InFlight(object actor)=>airplane.IsInstanceOfType(actor) ? (bool)airborne.Read(actor)! : helicopter.IsInstanceOfType(actor) && (bool)helicopterAirborne.Read(actor)!;
    private string? GroundedAircraftId(object actor)=>!InFlight(actor)?source.CurrentOwnActorId(actor):null;
    private bool FittedSonobuoys(object actor)=>(bool)hasSonobuoys.Read(initialLoadout.Read(actor))!;
    private object? Deck(object actor)=>parameters.Read(actor) is object p ? deck.Read(p) : null;
    private string? DeckKind(object parametersValue)
    {
        if (unitRoles.Read(parametersValue) is not IList roles) return null;
        if (roles.Contains(airfieldRole)) return "airfield";
        return roles.Contains(carrierRole)||roles.Contains(cvsRole)||roles.Contains(cvlRole) ? "carrier" : null;
    }
    public bool CanBootstrap(long scene,string id)=>source.ResolveControlledActor(scene,id) is object actor && !(bool)destroyed.Read(actor)! &&
        (Deck(actor)!=null || (Ready(actor) && source.Kind(actor)!=UnitKind.Unknown && (!source.IsAircraft(actor) || InFlight(actor))));

    public void Project(ObservationEnvelope row,NativeSurfaceNavigation navigation,Action<string,string>? onLaunchingAircraft=null)
    {
        foreach (var unit in row.OwnUnits)
        {
            object? actor=source.ResolveControlledActor(row.SceneGeneration,unit.ActorId);if (actor==null) continue;
            var state=unit.TacticalState??(unit.TacticalState=new UnitTacticalState());var operations=new List<string>(state.NativeActions??Array.Empty<string>());
            if (navigation.CanOrderRefuel(row.SceneGeneration,actor)) operations.Add("refuel");
            if (parameters.Read(actor) is object p && deck.Read(p) is object flightDeck)
            {
                bool deckAlive=!(bool)destroyed.Read(actor)!;
                state.Aircraft=deckQueue.Standby(flightDeck);
                state.FlightDeck=deckQueue.Observe(flightDeck,row.SceneGeneration,unit.ActorId,deckAlive?GroundedAircraftId:null,deckAlive?onLaunchingAircraft:null);
                if (state.FlightDeck!=null)
                {
                    state.FlightDeck.DeckKind=DeckKind(p);
                    if (state.FlightDeck.Inoperable) AppendCriticalEffect(state,"flight_deck_inoperable");
                }
                if (deckAlive && state.FlightDeck!=null)
                {
                    if (deckQueue.LaunchEnabled(flightDeck))
                    {
                        if (Array.Exists(state.Aircraft,a=>Array.Exists(a.Loadouts,fit=>fit.Available==true))) operations.Add("launch_aircraft");
                        if (state.FlightDeck.PendingGroups is PendingAircraftGroup[] groups && Array.Exists(groups,g=>g.Phase=="ready" && !g.LaunchAllowed))
                            operations.Add("launch_prepared_aircraft");
                    }
                    if (Array.Exists(state.FlightDeck.OwnedPending,p=>!p.CancelRequested)) operations.Add("cancel_launch");
                    if (state.FlightDeck.ForceRecoverableAircraft is {Length:>0}) operations.Add("force_recover_launch");
                }
            }
            if (!(bool)destroyed.Read(actor)! && InFlight(actor) &&
                recovery.RecoveryBase(actor) is object recoveryBase && !(bool)destroyed.Read(recoveryBase)!)
                state.HomeBaseActorId=source.OwnActorId(recoveryBase);
            if (Ready(actor))
            {
                if (InFlight(actor))
                {
                    if (FittedSonobuoys(actor))
                    {
                        state.SonobuoyMode=sonobuoyValue.Read(sonobuoyState.Read(actor))?.ToString() switch
                        {"AboveLayer"=>"above_layer","BelowLayer"=>"below_layer","Intermittent"=>"intermittent",_=>null};
                        operations.Add("set_sonobuoy_mode");
                    }
                    if (TryRecoveryDestination(row.SceneGeneration,actor,out _)) operations.Add("return_to_base");
                    if (recovery.CanCancel(actor)) operations.Add("cancel_rtb");
                    float[]? heights=Heights(actor);
                    if (heights!=null && heights.Length>0)
                    {
                        operations.Add("set_height");
                        state.VerticalPresets=HeightPresets(heights);
                    }
                }
                if (submarine.IsInstanceOfType(actor))
                {
                    operations.Add("set_depth");operations.Add("silent_running");operations.Add("evade");
                    state.SilentRunning=(bool)cavitationValue.Read(cavitationForbidden.Read(actor))!;
                    state.VerticalPresets=DepthPresets;
                }
                operations.Add("set_doctrine");state.Doctrine=weaponStatus.Read(actor)?.ToString()?.ToLowerInvariant();
                if (unit.FormationControl==FormationControl.Follower && (!source.IsAircraft(actor) || InFlight(actor))) operations.Add("return_to_station");
            }
            if (operations.Count>0) state.NativeActions=operations.ToArray();
        }
    }
    public static bool Handles(string? id)=>id=="launch-aircraft" || id=="launch-prepared-aircraft" || id=="height-preset" || id=="depth-preset" || id=="silent-running" || id=="evade" ||
        id=="return-to-station" || id=="return-to-base" || id=="cancel-rtb" || id=="set-doctrine" || id=="cancel-launch" || id=="force-recover-launch" || id=="sonobuoy-mode";
    public bool Apply(CommandEnvelope command,out string reason)
    {
        reason="native_unit_order_unavailable";
        object? actor=source.ResolveControlledActor(command.SceneGeneration,command.ActorId);
        if (actor==null || (bool)destroyed.Read(actor)! || (command.SettingId is not ("launch-aircraft" or "launch-prepared-aircraft" or "cancel-launch" or "force-recover-launch") && !Ready(actor))) return false;
        switch (command.SettingId)
        {
            case "launch-aircraft":
                if (Deck(actor) is not object standbyDeck || !deckQueue.Launch(standbyDeck,command))
                {reason="native_launch_unavailable_for_type_loadout_or_count";return false;}
                reason=command.SettingValue=="hold"?"native_aircraft_preparation_queued_for_hold":"native_aircraft_launch_queued_not_airborne";return true;
            case "launch-prepared-aircraft":
                if (Deck(actor) is not object readyDeck || !deckQueue.LaunchPrepared(readyDeck,command.SettingValue!))
                {reason="native_prepared_launch_not_ready_or_unavailable";return false;}
                reason="native_prepared_launch_authorized_not_airborne";return true;
            case "cancel-launch":
                if (Deck(actor) is not object host || !deckQueue.Cancel(host,command))
                {reason="native_pending_launch_not_owned_or_unavailable";return false;}
                reason="native_setting_order_returned_check_observation";return true;
            case "force-recover-launch":
                reason="native_force_recover_launch_unavailable";
                if (command.SettingValue!="start" || command.TargetActorId is not string target || Deck(actor) is not object launchDeck ||
                    source.ResolveControlledActor(command.SceneGeneration,target) is not object aircraft || InFlight(aircraft) ||
                    !deckQueue.ForceRecoverLaunch(launchDeck,aircraft))return false;
                reason="native_force_recover_requested_check_observation";return true;
            case "height-preset":
                string heightId=command.SettingValue!;
                if (!InFlight(actor) || !heightId.StartsWith("height-",StringComparison.Ordinal) || !int.TryParse(heightId.Substring(7),out int preset) ||
                    Heights(actor) is not float[] heights || preset<0 || preset>=heights.Length) return false;
                (airplane.IsInstanceOfType(actor) ? airHeight : helicopterHeight).Invoke(actor,new object[]{preset,true});break;
            case "depth-preset":
                int depth=Array.IndexOf(DepthIds,command.SettingValue);
                if (!submarine.IsInstanceOfType(actor) || depth<0) return false;
                setDepth.Invoke(actor,new object[]{depth,true});break;
            case "silent-running":
                if (!submarine.IsInstanceOfType(actor) || (command.SettingValue!="on" && command.SettingValue!="off")) return false;
                cavitationValue.Write(cavitationForbidden.Read(actor),command.SettingValue=="on");
                break;
            case "evade":
                return TryEvade(actor,command.SettingValue,out reason);
            case "sonobuoy-mode":
                string? mode=command.SettingValue switch {"above_layer"=>"AboveLayer","below_layer"=>"BelowLayer","intermittent"=>"Intermittent",_=>null};
                if (mode==null || !InFlight(actor) || !FittedSonobuoys(actor)) return false;
                sonobuoyValue.Write(sonobuoyState.Read(actor),Enum.Parse(sonobuoyValue.ValueType,mode));
                break;
            case "set-doctrine":
                if (!TrySetDoctrine(actor,command)) {reason="native_doctrine_choice_unavailable";return false;}
                break;
            case "return-to-base":
                reason="native_recovery_unavailable";
                if (!InFlight(actor)) return false;
                object? destination;
                if (command.TargetActorId is string baseId)
                {
                    if (!recovery.CanStartRecovery(actor) || source.ResolveControlledActor(command.SceneGeneration,baseId) is not object chosen ||
                        !OwnedDeck(command.SceneGeneration,chosen) || !recovery.Accepts(chosen,actor)) return false;
                    destination=chosen;
                }
                else if (!TryRecoveryDestination(command.SceneGeneration,actor,out destination)) return false;
                if (!recovery.TryRequest(actor,destination,command.SettingValue=="cruise")) return false;
                reason="native_recovery_ordered_not_landed";return true;
            case "cancel-rtb":
                reason="native_rtb_cancel_unavailable";
                if (command.SettingValue!="start" || !InFlight(actor) || !recovery.TryCancel(actor)) return false;
                reason="native_rtb_cancel_requested_check_observation";return true;
            default:return false;
        }
        reason="native_setting_order_returned_check_observation";return true;
    }

    private bool TryEvade(object actor,string? request,out string reason)
    {
        reason="native_evasion_unavailable";
        if(!submarine.IsInstanceOfType(actor) || request is not ("start" or "stop") || (bool)despawned.Read(actor)! ||
            stateMachine.Read(actor) is not object machine || currentState.Read(machine) is not object current ||
            torpedoEvasion.Read(actor) is not object evasion || subDefault.Read(actor) is not object normal)return false;
        if((bool)manual.Read(actor)!){reason="human_override";return false;}

        bool active=ReferenceEquals(current,evasion),start=request=="start";
        if(start==active){reason=active?"native_evasion_already_active":"native_evasion_inactive";return true;}
        if(start)
        {
            // Match the stock entry predicate except for its side gate. onEnter reads this
            // boat's selection again; the maneuver can outlast that selection, so stop never needs it.
            if(!(bool)unitDefense.Read()!){reason="native_unit_defense_disabled";return false;}
            if(threateningTorpedo.Read(actor) is not object threat || threat.Equals(null) ||
                (bool)destroyed.Read(threat)! || (bool)despawned.Read(threat)!)
            {reason="native_no_threatening_torpedo";return false;}
            if((int)statePriority.Read(current)!<=(int)statePriority.Read(evasion)!)
            {reason="native_evasion_preempted";return false;}
        }

        // Use the registered state and its native exit transition. Leave waypoints,
        // wire control and offensive engagements alone on both entry and release.
        var next=start?evasion:normal;
        setState.Invoke(machine,new[]{next});
        if(!ReferenceEquals(currentState.Read(machine),next)){reason="native_evasion_unconfirmed";return false;}
        reason=start?"native_evasion_started":"native_evasion_stopped";return true;
    }

    private bool TrySetDoctrine(object actor,CommandEnvelope command)=>
        doctrineAdapter.TryApply(actor,source.Kind(actor),command,setPosture,weaponStatus.ValueType);
    private bool OwnedDeck(long scene,object candidate)=>source.OwnActorId(candidate) is string id &&
        ReferenceEquals(source.ResolveControlledActor(scene,id),candidate) && !(bool)destroyed.Read(candidate)! && Deck(candidate)!=null;

    private object? FindAlternateDeck(long scene,object actor)
    {
        foreach (string id in source.CurrentOwnActorIds(scene))
            if (source.ResolveControlledActor(scene,id) is object candidate && !ReferenceEquals(candidate,actor) &&
                OwnedDeck(scene,candidate) && recovery.Accepts(candidate,actor)) return candidate;
        return null;
    }

    private bool TryRecoveryDestination(long scene,object actor,out object? destination)=>recovery.TryDestination(actor,
        candidate=>OwnedDeck(scene,candidate),out destination,()=>FindAlternateDeck(scene,actor));
    private VerticalPreset[] HeightPresets(float[] heights)
    {
        if (heightPresetsCache.TryGetValue(heights,out var cached)) return cached;
        int n=Math.Min(64,heights.Length);
        var presets=new VerticalPreset[n];
        for (int i=0;i<n;i++) presets[i]=new VerticalPreset {PresetId="height-"+i,Feet=NativePlayerObservationSource.FiniteNumber(toFeet.Invoke(null,new object[]{heights[i]}))};
        heightPresetsCache.Add(heights,presets);
        return presets;
    }
    private static void AppendCriticalEffect(UnitTacticalState state,string effect)
    {
        if (state.CriticalEffects is string[] existing)
        {
            if (Array.IndexOf(existing,effect)>=0) return;
            var merged=new string[existing.Length+1];
            Array.Copy(existing,merged,existing.Length);
            merged[existing.Length]=effect;
            state.CriticalEffects=merged;
        }
        else state.CriticalEffects=new[]{effect};
    }
    private float[]? Heights(object actor)=>airplane.IsInstanceOfType(actor) ? airHeights.Read(airParams.Read(actor)) as float[] : helicopterHeights.Read(helicopterParams.Read(actor)) as float[];
}
