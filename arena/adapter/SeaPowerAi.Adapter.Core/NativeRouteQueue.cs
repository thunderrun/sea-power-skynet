using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.Runtime.CompilerServices;
using SeaPowerAi.Contracts;

namespace SeaPowerAi.Adapter.Core;

public sealed partial class NativeSurfaceNavigation
{
    private readonly NativeRouteBinding? routeBinding;
    private readonly NativeRouteTerrain? routeTerrain;
    public Func<object,bool> IsScenarioWaypoint {private get;set;}=_=>false;
    private readonly ConditionalWeakTable<object,string> waypointIds=new ConditionalWeakTable<object,string>();
    private long nextWaypoint;
    private string LegId(object task)=>waypointIds.GetValue(task,_=>"leg-"+(++nextWaypoint).ToString(CultureInfo.InvariantCulture));
    // The stock RemoveWaypoints operation clears the unit's user root. DeleteTask accepts
    // VisualActionTasks, including orders we do not project as individual waypoint legs.
    private bool CanReplaceUserTask(object task,object actor)=>baseObject.DeclaringType!.IsInstanceOfType(task) &&
        ReferenceEquals(baseObject.GetValue(task),actor);
    private bool IsWaypointOf(object task,object actor)=>(task.GetType()==waypointType || platformMovement!.IsRelative(task) || routeBinding!.IsAttack(task)) &&
        ReferenceEquals(baseObject.GetValue(task),actor);
    private QueuedWaypoint[]? WaypointQueue(object actor)
    {
        return WaypointQueueFromTasks(actor,ReadRootTasks(actor,root.Read(actor)));
    }
    private QueuedWaypoint[]? WaypointQueueFromTasks(object actor,object?[]? tasks)
    {
        if(tasks==null)return null;
        if(tasks.Length==0)return Array.Empty<QueuedWaypoint>();
        var queue=new QueuedWaypoint[tasks.Length];
        bool isSub=submarine.IsInstanceOfType(actor),isAir=source.IsAircraft(actor);
        for(int i=0;i<tasks.Length;i++){
            var task=tasks[i];if(task==null||!IsWaypointOf(task,actor))return null;
            bool relative=platformMovement!.IsRelative(task),attack=routeBinding!.IsAttack(task);
            bool ours=plannedTasks.TryGetValue(task,out var work);
            object? rawPoint=!relative?point.Read(task):null;
            var entry=new QueuedWaypoint {LegId=LegId(task),Source=ours?"commander":IsScenarioWaypoint(task)?"scenario":"native",
                Kind=relative?"relative":attack?"attack":"navigate",Started=Status(task)=="Running"||ours&&work.Leg.Started,
                Point=rawPoint!=null?source.Point(rawPoint):null};
            if(!ours) routeBinding.ReadInheritedOrders(task,isSub,isAir,relative,attack,height.Read(task),
                Equals(setSpeed.Read(task),true),Equals(setEmcon.GetValue(task),true),Equals(returnToFormation.GetValue(task),true),
                completionOrder.GetValue(task),rawPoint,entry);
            queue[i]=entry;
        }
        return queue;
    }
    internal QueuedWaypoint[]? CurrentWaypointQueue(long scene,string actorId)=>source.ResolveControlledActor(scene,actorId) is object actor?WaypointQueue(actor):null;
    private readonly Dictionary<string,QueuedRoute> nativeRoutes=new Dictionary<string,QueuedRoute>(StringComparer.Ordinal);
    private readonly Dictionary<object,(QueuedRoute Route,QueuedLeg Leg)> plannedTasks=new Dictionary<object,(QueuedRoute,QueuedLeg)>(NativePlayerObservationSource.IdentityComparer.Instance);
    private sealed class QueuedRoute
    {
        public NativePlayerObservationSource.ActorCleanupAuthority Authority=null!;
        public object Root=null!;
        public string Id="",ActorId="";
        public long Scene;
        public object? Formation;
        public HashSet<object>? Roster;
        public bool FormationScope,Interrupted;
        public NativeRouteLeg[]? Loop;
        public readonly List<QueuedLeg> Legs=new List<QueuedLeg>();
    }
    private sealed class QueuedLeg
    {
        public object Task=null!;
        public NativeRouteLeg Order=null!;
        public NativePlayerObservationSource.ActorCleanupAuthority? Anchor;
        public object? Target;
        public object? LastRelativeCommand;
        public bool RefuelRequested;
        public bool Started,Finished,OutcomeSeen;
    }

    private bool BindFormationRoster(QueuedRoute route,string[]? roster,bool requireLeader=true)
    {
        if (roster==null) return route.Formation==null;
        if (route.Formation==null) return false;
        if (requireLeader && MovementRole(route.Authority.Actor,route.Formation,route.Scene).Role!=FormationControl.Leader) return false;
        var ids=new HashSet<string>(roster,StringComparer.Ordinal);var members=new HashSet<object>(NativePlayerObservationSource.IdentityComparer.Instance);
        foreach (var station in routeBinding!.Stations(route.Formation!))
        {
            object? member=routeBinding.StationUnit(station);if (member==null || !platformMovement!.IsAlive(member)) continue;
            if (source.OwnActorId(member) is not string id || !ids.Remove(id) ||
                !ReferenceEquals(source.ResolveControlledActor(route.Scene,id),member)) return false;
            members.Add(member);
        }
        if(ids.Count!=0)return false;
        route.Roster=members;return true;
    }

    internal bool TryFormationOrder(CommandEnvelope command,out string reason)
    {
        AssertThread();reason="native_formation_unavailable";
        if(routeBinding==null || !source.CommandsOwnedPlatform(command.SceneGeneration)) return false;
        var authority=source.RetainCleanupAuthority(command.SceneGeneration,command.ActorId);
        if(authority==null || (bool)manual.Read(authority.Actor)!) return false;
        if(command.SettingId is "join-formation" or "merge-formation")return CombineFormations(command,authority,out reason);
        if(formation.Read(authority.Actor) is not object group) return false;
        var route=new QueuedRoute {Authority=authority,Formation=group,Scene=command.SceneGeneration};
        if(!BindFormationRoster(route,command.FormationRoster,command.SettingId is not ("detach-formation" or "formation-station"))) {reason="formation_changed";return false;}
        if(command.SettingId=="formation-station")
        {
            var binding=MovementRole(authority.Actor,group,command.SceneGeneration);
            reason="native_formation_station_unavailable";
            if(binding.Role!=FormationControl.Follower || !source.IsSurfaceShip(authority.Actor) || !FormationGeometryReady(authority.Actor) ||
               command.FormationStation is not { } offset)return false;
            if(routeBinding.StationFrame(group,binding.Station!)!=offset.BearingFrame){reason="formation_station_frame_changed";return false;}
            if(!routeBinding.ChangeStation(group,binding.Station!,offset)){reason="native_formation_edit_unconfirmed";return false;}
            reason="native_setting_order_returned_check_observation";return true;
        }
        if(command.SettingId=="formation-reform")
        {
            reason="native_formation_reform_unavailable";
            if(!CanReformFlight(authority.Actor,group) ||
               !ContractValidation.FlightFormationPattern(command.FormationPattern??routeBinding.Pattern(group)))return false;
            if(!routeBinding.ReformFlight(group,command.FormationPattern,command.FormationSpacing)){reason="native_formation_edit_unconfirmed";return false;}
            reason="native_setting_order_returned_check_observation";return true;
        }
        if(command.SettingId=="formation-mode")
        {
            routeBinding.SetMode(group,command.SettingValue!);
            if(routeBinding.Mode(group)!=command.SettingValue) return false;
            reason="native_setting_order_returned_check_observation";return true;
        }
        bool leader=ReferenceEquals(routeBinding.Leader(group),authority.Actor);
        if((leader||command.SettingId=="disband-formation")&&!StopFormationRoutes(route.Roster!,out reason))return false;
        if(command.SettingId=="detach-formation") routeBinding.Detach(group,authority.Actor);else routeBinding.Disband(group);
        if(ReferenceEquals(formation.Read(authority.Actor),group)) {reason="native_formation_change_unconfirmed";return false;}
        reason="native_setting_order_returned_check_observation";return true;
    }

    public string? FormationMode(object? group)=>routeBinding?.Mode(group);

    private bool FormationGeometryReady(object actor)=>CeaseFireReady(actor) && RouteController(actor,true,MovementState(actor)) &&
        courseValue.Read(course.Read(actor))==null;

    private bool CanReformFlight(object leader,object group)
    {
        if(routeBinding==null || !source.IsAircraft(leader) || !FormationGeometryReady(leader) ||
           !ReferenceEquals(leader,routeBinding.Leader(group)))return false;
        var frame=routeBinding.GroupFrame(group);
        foreach(var station in routeBinding.Stations(group))
        {
            if(routeBinding.StationUnit(station) is not object member || ReferenceEquals(member,leader))continue;
            // Stock Reform touches every occupied follower, including ones acting independently.
            if(!source.IsAircraft(member) || source.OwnActorId(member)==null ||
               !ReferenceEquals(formation.Read(member),group) || !FormationGeometryReady(member) ||
               routeBinding.StationFrame(group,station)!=frame)return false;
        }
        return true;
    }

    private FormationDetails? DescribeFormation(object actor,object? group,
        (FormationControl Role,object? Station,object? Leader) binding)
    {
        if(routeBinding==null || group==null)return null;
        if(binding.Role==FormationControl.Leader)return new FormationDetails {
            Pattern=routeBinding.Pattern(group),SpacingNauticalMiles=routeBinding.Spacing(group),CanReform=CanReformFlight(actor,group)};
        return binding.Role==FormationControl.Follower?routeBinding.DescribeStation(group,binding.Station!,
            source.IsSurfaceShip(actor)&&FormationGeometryReady(actor)):null;
    }

    private bool CeaseFireReady(object actor)=>platformMovement!.Ready(actor) && (bool)controllable.Read(actor)! && (bool)hasControl.Read(actor)! &&
        !(bool)manual.Read(actor)! && !routeBinding!.Refueling(actor) &&
        !(stateMachine.Read(actor) is object machine && currentState.Read(machine)?.GetType().FullName=="AircraftStates.AdvancedMissileEvasion");

    private bool CanOrderCeaseFire(long scene,object actor)=>source.CommandsOwnedPlatform(scene)&&routeBinding!=null&&CeaseFireReady(actor);

    private bool CanOrderFormationCeaseFire(long scene,object actor)=>
        formation.Read(actor) is object group&&CeaseFireFormationRoster(scene,actor,group)!=null;

    private List<object>? CeaseFireFormationRoster(long scene,object leader,object group)
    {
        if(routeBinding==null || !ReferenceEquals(routeBinding.Leader(group),leader))return null;
        var members=new List<object>();
        foreach(var station in routeBinding.Stations(group))
        {
            if(routeBinding.StationUnit(station) is not object member)continue;
            // Stock can recurse from an air leader to station members. Don't admit mixed or inconsistent membership.
            if(source.OwnActorId(member) is not string id || !ReferenceEquals(source.ResolveControlledActor(scene,id),member) ||
                !ReferenceEquals(formation.Read(member),group))return null;
            if(!platformMovement!.IsAlive(member))continue;
            if(!CeaseFireReady(member))return null;
            members.Add(member);
        }
        return members.Exists(m=>ReferenceEquals(m,leader))?members:null;
    }

    internal bool TryCeaseFire(CommandEnvelope command,out string reason)
    {
        AssertThread();reason="native_cease_fire_unavailable";
        long scene=command.SceneGeneration;
        if(!source.CommandsOwnedPlatform(scene)||source.ResolveControlledActor(scene,command.ActorId) is not object actor)return false;
        bool formationScope=command.SettingId=="formation-cease-fire";
        object? group=null;List<object> members;
        if(formationScope)
        {
            group=formation.Read(actor);
            if(group==null||CeaseFireFormationRoster(scene,actor,group) is not { } roster)return false;
            var cited=new HashSet<string>(command.FormationRoster!,StringComparer.Ordinal);
            if(!roster.TrueForAll(member=>cited.Remove(source.OwnActorId(member)!))||cited.Count!=0){reason="formation_changed";return false;}
            // A nested stock aircraft call reads Shift to recall members even in the no-recall path.
            if(source.IsAircraft(actor)&&routeBinding!.ShiftHeld()){reason="native_cease_fire_shift_modifier_active";return false;}
            members=roster;
        }
        else
        {
            if(!CanOrderCeaseFire(scene,actor))return false;
            members=new List<object>{actor};
        }
        var attackLegs=new List<(QueuedRoute Route,QueuedLeg Leg)>();
        foreach(var member in members)
            if(source.OwnActorId(member) is string id&&nativeRoutes.TryGetValue(id,out var route))
                foreach(var leg in PresentLegs(route))if(routeBinding!.IsAttack(leg.Task))attackLegs.Add((route,leg));
        try
        {
            if(formationScope)routeBinding!.CeaseFormationFire(group!);else routeBinding!.CeaseUnitFire(actor);
        }
        finally
        {
            // Native Cease Fire can delete attack legs. Forget just those observed removed so a
            // retained navigation leg is not treated as an interrupted route and cleaned up too.
            foreach(var (route,leg) in attackLegs)
                if(SameRoot(route)&&IndexOf(RootConnections(route.Root),leg.Task)<0)
                {route.Legs.Remove(leg);plannedTasks.Remove(leg.Task);}
        }
        reason="native_cease_fire_order_returned_check_observation";return true;
    }

    private bool StopFormationRoutes(IEnumerable<object> members,out string reason)
    {
        foreach(var member in members)
            if(source.OwnActorId(member) is string id&&nativeRoutes.TryGetValue(id,out var route)&&!StopRoute(route,out reason))return false;
        reason="exact_native_route_absence_confirmed";return true;
    }

    private bool CombineFormations(CommandEnvelope command,NativePlayerObservationSource.ActorCleanupAuthority actor,out string reason)
    {
        reason="native_formation_join_unavailable";
        var target=source.RetainCleanupAuthority(command.SceneGeneration,command.TargetActorId!);
        if(target==null || formation.Read(target.Actor) is not object group || !platformMovement!.Ready(target.Actor) ||
            (bool)manual.Read(target.Actor)!)return false;
        var destination=new QueuedRoute{Authority=target,Formation=group,Scene=command.SceneGeneration};
        var origin=new QueuedRoute{Authority=actor,Formation=formation.Read(actor.Actor),Scene=command.SceneGeneration};
        bool merge=command.SettingId=="merge-formation";
        if(ReferenceEquals(origin.Formation,group)||!BindFormationRoster(destination,command.TargetFormationRoster)||
           (merge ? !BindFormationRoster(origin,command.FormationRoster) : origin.Formation!=null))return false;
        var moving=new List<object>{actor.Actor};
        if(merge)foreach(var member in origin.Roster!)if(!ReferenceEquals(member,actor.Actor))moving.Add(member);
        foreach(var member in moving)
            if(!platformMovement.Ready(member)||(bool)manual.Read(member)!||!routeBinding!.CanJoin(member,target.Actor))return false;
        if(!StopFormationRoutes(moving,out reason))return false; // Stock merge disbands the source and may copy its legacy waypoints.
        foreach(var member in moving)
        {
            routeBinding!.Join(group,member);
            if(!ReferenceEquals(formation.Read(member),group)){reason="native_formation_join_unconfirmed";return false;}
        }
        reason="native_setting_order_returned_check_observation";return true;
    }

    internal bool TryRefuel(long scene,string receiverId,string tankerId,out string reason)
    {
        reason="native_refuel_unavailable";
        if(routeBinding==null||!source.CommandsOwnedPlatform(scene)||receiverId==tankerId ||
            source.ResolveControlledActor(scene,receiverId) is not object receiver || source.ResolveControlledActor(scene,tankerId) is not object tanker)return false;
        if(RefuelReceiverBlock(receiver) is string blocked){reason=blocked;return false;}
        if(!platformMovement!.Ready(tanker)||!routeBinding.IsTanker(tanker)||!routeBinding.Compatible(tanker,receiver))return false;
        if(!routeBinding.TankerHasFuel(tanker)){reason="tanker_out_of_fuel";return false;}
        routeBinding.Refuel(receiver,tanker);
        if(!routeBinding.Refueling(receiver)){reason="native_refuel_order_unconfirmed";return false;}
        reason="native_setting_order_returned_check_observation";return true;
    }

    public bool CanTanker(object actor)=>routeBinding?.IsTanker(actor)==true;
    public bool CanReceiveFuel(object actor)=>routeBinding?.CanReceive(actor)==true;
    public bool IsRefueling(object actor)=>routeBinding?.Refueling(actor)==true;
    public AerialRefuelStatus? ReceiverRefuelStatus(object actor)=>routeBinding?.ReadReceiverStatus(actor,source.OwnActorId);
    public TankerRefuelStatus? TankerStatus(object actor)=>CanTanker(actor)?routeBinding?.ReadTankerStatus(actor,source.OwnActorId):null;
    internal bool CanOrderRefuel(long scene,object actor)=>source.CommandsOwnedPlatform(scene)&&RefuelReceiverBlock(actor)==null;

    private string? RefuelReceiverBlock(object receiver)
    {
        if(routeBinding?.CanReceive(receiver)!=true)return "native_refuel_unavailable";
        if(!platformMovement!.Ready(receiver)||!(bool)controllable.Read(receiver)!||!(bool)hasControl.Read(receiver)!||(bool)manual.Read(receiver)!)
            return stateMachine.Read(receiver) is object machine && currentState.Read(machine)?.GetType().FullName=="AircraftStates.BingoFuel"
                ? "receiver_in_bingo_recovery" : "native_refuel_unavailable";
        return routeBinding.Refueling(receiver) ? "native_refuel_already_ordered" : null;
    }

    private object? RouteTarget(long scene,string id,out GeoPoint? destination)
    {
        destination=null;
        return source.TryResolveReportedContact(scene,id,out var vehicle,out destination,out _) ? routeBinding!.Target(vehicle!) : null;
    }

    private static bool SubDepth(string vertical)=>vertical is "surface" or "periscope" or "shallow" or "above_layer" or "below_layer" or "deep" or "very_deep";

    internal bool TryQueueRoute(CommandEnvelope command,NativeSurfaceEngagement? stores,out string taskId,out string reason,out RouteLandIntersection? land,out RouteAdmissionFailure? admissionFailure)
    {
        AssertThread();taskId="";reason="native_route_unavailable";land=null;admissionFailure=null;
        if (routeBinding==null || !source.CommandsOwnedPlatform(command.SceneGeneration) || selectedScene!=command.SceneGeneration || owned.ContainsKey(command.ActorId)) return false;
        var authority=source.RetainCleanupAuthority(command.SceneGeneration,command.ActorId);if (authority==null) return false;
        object actor=authority.Actor;object? group=formation.Read(actor);
        var binding=MovementRole(actor,group,command.SceneGeneration);
        var legs=command.RouteLegs!;
        nativeRoutes.TryGetValue(command.ActorId,out var previous);
        if (previous?.Id!=command.TargetTaskId) {reason="native_route_identity_changed";return false;}
        bool fullReplace=command.AnchorLegId==null && command.ReplaceActiveLeg && legs.Length>0;
        if (previous!=null && (!CanEditRoute(previous)||previous.Interrupted&&!fullReplace&&legs.Length>0)) {reason="native_route_not_editable";return false;}
        var item=new QueuedRoute {ActorId=command.ActorId,Scene=command.SceneGeneration,Authority=authority,Formation=group,FormationScope=command.MovementScope==MovementScope.Formation};
        item.Loop=command.RouteLoop?legs:null;
        if (legs.Length>0 && (!MoveScopeAllowed(binding.Role,command.MovementScope) || !BindFormationRoster(item,command.FormationRoster,item.FormationScope)))
        {reason="formation_changed";return false;}
        if(legs.Length==0&&previous!=null) {item.Formation=previous.Formation;item.Roster=previous.Roster;item.FormationScope=previous.FormationScope;}
        object? nativeRoot;
        if (previous==null)
        {
            if (Preflight(actor,out nativeRoot,true) is string blocked) {reason=blocked;return false;}
            if (!ReadPreservableRoute(actor,nativeRoot!,out _,out _,true)) {reason="unsupported_existing_native_work";return false;}
        }
        else nativeRoot=previous.Root;
        item.Root=nativeRoot!;
        var links=RootConnections(item.Root);
        var pending=previous==null ? new List<QueuedLeg>() : PresentLegs(previous);
        bool edit=command.AnchorLegId!=null;
        bool replaceAll=!edit&&legs.Length>0&&(previous==null||command.ReplaceActiveLeg);
        var remove=new List<object>();int insertion=0;
        if(edit){
            if(previous?.Loop!=null){reason="revise_loop_as_route";return false;}
            if(previous!=null && ((bool)manual.Read(actor)! || !(bool)controllable.Read(actor)! || !(bool)hasControl.Read(actor)! || !platformMovement!.Ready(actor)))
            {reason="native_route_not_editable";return false;}
            int anchor=-1;
            for(int i=0;i<links.Count;i++)if(TaskAt(links,i) is object task && waypointIds.TryGetValue(task,out var id)&&id==command.AnchorLegId){anchor=i;break;}
            if(anchor<0||!IsWaypointOf(TaskAt(links,anchor)!,actor)){reason="waypoint_anchor_changed";return false;}
            var selected=TaskAt(links,anchor)!;insertion=anchor+(command.Placement=="after"?1:0);
            if(insertion==0 && Preflight(actor,out _,true)!=null){reason="native_active_leg_not_editable";return false;}
            if(command.Placement=="replace"){
                if(routeBinding.IsAttack(selected)&&routeBinding.Triggered(selected)){reason="waypoint_already_triggered";return false;}
                remove.Add(selected);
            }
        }else if(replaceAll){
            if(previous!=null && Preflight(actor,out _,true)!=null){reason="native_active_leg_not_editable";return false;}
            for(int i=0;i<links.Count;i++){
                var task=TaskAt(links,i);
                if(task==null||!CanReplaceUserTask(task,actor)){reason="unsupported_existing_native_work";return false;}
                if(routeBinding.IsAttack(task)&&routeBinding.Triggered(task)){reason="waypoint_already_triggered";return false;}
                remove.Add(task);
            }
            // Stage after the old route; delete its exact tasks only once every new leg exists.
            insertion=links.Count;
        }else{
            foreach(var leg in pending){
                if(!leg.Started&&Status(leg.Task)=="Resting")remove.Add(leg.Task);
                else insertion=IndexOf(links,leg.Task)+1;
            }
        }
        foreach(var leg in pending)if(!remove.Contains(leg.Task))item.Legs.Add(leg);
        int split=item.Legs.FindIndex(l=>IndexOf(links,l.Task)>=insertion);if(split<0)split=item.Legs.Count;
        var suffix=item.Legs.GetRange(split,item.Legs.Count-split);item.Legs.RemoveRange(split,suffix.Count);
        bool keepHold=item.Legs.Exists(x=>!x.Finished&&(x.Order.Relative?.HoldStation==true || x.Order.Finish!=null));
        if (legs.Length+item.Legs.Count+suffix.Count>ContractValidation.MaximumWaypoints || links.Count+legs.Length>MaximumRootConnections ||
            (keepHold&&legs.Length>0) || (suffix.Count>0&&(legs[legs.Length-1].Finish!=null||legs[legs.Length-1].Relative?.HoldStation==true))) {reason="native_route_capacity_or_terminal_leg";return false;}
        if (previous!=null && legs.Length>0 && (item.Legs.Count>0||suffix.Count>0) &&
            (!ReferenceEquals(previous.Formation,item.Formation) || previous.FormationScope!=item.FormationScope ||
             !(previous.Roster==null ? item.Roster==null : item.Roster!=null && item.Roster.IsSubsetOf(previous.Roster))))
        {reason="native_running_leg_scope_changed";return false;} // Losing a follower does not widen the kept running leg's participant set.

        var prepared=new List<(NativeRouteLeg Leg,object? Absolute,NativePlayerObservationSource.ActorCleanupAuthority? Anchor,object? Target,object? TargetPoint,object? Visual,string? Ammo)>();
        Dictionary<string,int>? buoyRemaining=null;
        foreach (var leg in legs)
        {
            if ((leg.Vertical!=null && (leg.Relative!=null || (SubDepth(leg.Vertical) ? !submarine.IsInstanceOfType(actor) : !source.IsAircraft(actor)))) ||
                leg.AltitudeFeet!=null&&!source.IsAircraft(actor) || leg.DepthFeet!=null&&!submarine.IsInstanceOfType(actor) ||
                (leg.Finish=="return_to_base" && !source.IsAircraft(actor)) || (leg.Finish=="return_to_station" && binding.Role!=FormationControl.Follower) ||
                !routeBinding.Fits(actor,leg)) {reason="native_route_setting_not_fitted";return false;}
            if(leg.TankerId is string tankerId)
            {
                if(!routeBinding.CanReceive(actor)||source.ResolveControlledActor(command.SceneGeneration,tankerId) is not object tanker||
                    !routeBinding.IsTanker(tanker)||!routeBinding.Compatible(tanker,actor))
                {reason="native_refuel_unavailable";return false;}
                if(!routeBinding.TankerHasFuel(tanker)){reason="tanker_out_of_fuel";return false;}
            }
            object? absolute=leg.Point==null?null:MakePoint(leg.Point,leg.AltitudeFeet??-leg.DepthFeet??0d);
            var anchor=leg.Relative==null?null:source.RetainCleanupAuthority(command.SceneGeneration,leg.Relative.ReferenceActorId);
            if (leg.Relative!=null && (anchor==null || !platformMovement!.IsAlive(anchor.Actor))) {reason="relative_anchor_unavailable";return false;}
            object? target=null,targetPoint=absolute,visual=null;string? ammo=null;
            if (leg.VisualTrackId is string visualId && (visual=RouteTarget(command.SceneGeneration,visualId,out _))==null)
            {reason="route_visual_track_unavailable";return false;}
            if (leg.Attack is NativeWaypointAttack attack)
            {
                if (command.MovementScope==MovementScope.Formation && attack.WeaponId!=null && routeBinding.IsLocal(group!))
                {reason="native_formation_attack_requires_nonlocal_mode";return false;}
                if (attack.TrackId is string track)
                {
                    target=RouteTarget(command.SceneGeneration,track,out var estimate);
                    if (target==null || estimate==null) {reason="route_attack_track_unavailable";return false;}
                    targetPoint=MakePoint(estimate);
                }
                else if (attack.Point!=null) targetPoint=MakePoint(attack.Point);
                if (attack.WeaponId is string weapon)
                {
                    if (stores==null || !stores.TryResolveWaypointWeapon(command.SceneGeneration,command.ActorId,weapon,attack.Rounds!.Value,target!=null,out ammo,out var stock))
                    {reason="route_weapon_unavailable";return false;}
                    if (stock is int onBoard)
                    {
                        buoyRemaining??=new Dictionary<string,int>(StringComparer.Ordinal);
                        if (!buoyRemaining.TryGetValue(ammo!,out int remaining))
                        {
                            remaining=onBoard;
                            for (int j=0;j<links.Count;j++)
                                if (TaskAt(links,j) is object existing && !remove.Contains(existing))
                                    remaining-=routeBinding.PendingDrops(existing,ammo!);
                        }
                        remaining-=attack.Rounds.Value;
                        if (remaining<0) {reason="route_sonobuoy_stock_exceeded";return false;}
                        buoyRemaining[ammo!]=remaining;
                    }
                }
                else ammo="Auto";
            }
            prepared.Add((leg,absolute,anchor,target,targetPoint,visual,ammo));
        }

        if (prepared.Count>0 && (source.Kind(actor) is UnitKind.Surface or UnitKind.Submarine) && routeTerrain!.Available())
        {
            object? FixedDestination(object? task)=>task!=null && (task.GetType()==waypointType || routeBinding.IsAttack(task))
                ? routeBinding.WaypointPosition(task) : null;
            object? origin=insertion>0&&!replaceAll?FixedDestination(TaskAt(links,insertion-1)):routeTerrain.Position(actor);
            for (int i=0;i<prepared.Count;i++)
            {
                var destination=prepared[i].Absolute;
                if (destination!=null && routeTerrain.FirstLand(origin,destination) is GeoPoint hit)
                {land=new RouteLandIntersection {LegNumber=i+1,Point=hit};reason="native_route_crosses_land";return false;}
                origin=destination; // A moving leg gives the next leg no fixed origin.
            }
            if (command.RouteLoop && routeTerrain.FirstLand(origin,prepared[0].Absolute!) is GeoPoint closure)
            {land=new RouteLandIntersection {LegNumber=1,Point=closure};reason="native_route_crosses_land";return false;}
            if(edit){
                int next=insertion+(command.Placement=="replace"?1:0);
                if(next<links.Count && FixedDestination(TaskAt(links,next)) is object end && routeTerrain.FirstLand(origin,end)!=null)
                {reason="waypoint_edit_exit_crosses_land";return false;}
            }
        }

        item.Id=previous?.Id??"route-"+(++nextTask).ToString(CultureInfo.InvariantCulture);
        object? after=insertion==0?null:TaskAt(links,insertion-1);
        var staged=new List<QueuedLeg>();
        for (int legIndex=0;legIndex<prepared.Count;legIndex++)
        {
            var p=prepared[legIndex];
            object? task=null;int index=after==null?0:IndexOf(links,after)+1,countBefore=links.Count;
            try
            {
                if (p.Leg.Attack!=null)
                {
                    task=routeBinding.Attack(actor,item.Root,graph.Read(item.Root)!,after,p.Absolute!,p.TargetPoint!,p.Target,p.Ammo!,p.Leg.Attack,item.FormationScope);
                    if (task==null) throw new InvalidOperationException("native_attack_waypoint_refused");
                    if(after==null&&countBefore>0){
                        if(IndexOf(links,task)!=countBefore)throw new InvalidOperationException("native_attack_waypoint_position");
                        delete.Invoke(item.Root,new[]{task});if(IndexOf(links,task)>=0)throw new InvalidOperationException("native_attack_waypoint_move");
                        add.Invoke(item.Root,new[]{task});
                    }
                }
                else
                {
                    task=p.Anchor==null?create.Invoke(null,new[]{graph.Read(item.Root)})!:platformMovement!.CreateRelative(graph.Read(item.Root)!,p.Anchor.Actor,p.Leg.Relative!);
                    if (p.Anchor==null) {point.Set(task,p.Absolute!);name.Set(task,"Commander waypoint");}
                    InitializeLeg(task,actor,p.Leg,p.Visual);
                    if (after==null) add.Invoke(item.Root,new[]{task});else {index=IndexOf(links,after)+1;routeBinding.Append(item.Root,task,after);}
                }
                if (p.Leg.Attack!=null)
                {
                    if(p.Leg.AltitudeFeet!=null||p.Leg.DepthFeet!=null)
                    {
                        // The stock factory inherits height from design-time selection; only replace
                        // height, not its chosen horizontal release/approach point.
                        var where=source.Point(point.Read(task));point.Set(task,MakePoint(where,p.Leg.AltitudeFeet??-p.Leg.DepthFeet??0d));
                    }
                    InitializeLeg(task,actor,p.Leg,p.Visual);
                }
                if (!ReferenceEquals(TaskAt(links,index),task)) throw new InvalidOperationException("native_route_insertion_unconfirmed");
                staged.Add(new QueuedLeg {Task=task,Order=p.Leg,Anchor=p.Anchor,Target=p.Target});after=task;
            }
            catch (Exception ex) when (!(ex is OutOfMemoryException))
            {
                // Stock insertion may succeed before a view-model notification throws.
                if(task==null&&p.Leg.Attack!=null&&links.Count==countBefore+1){
                    var candidate=TaskAt(links,after==null?countBefore:index);
                    var owner=candidate!=null?baseObject.GetValue(candidate):null;
                    if(candidate!=null&&routeBinding.IsAttack(candidate)&&(owner==null||ReferenceEquals(owner,actor)))task=candidate;
                }
                if(task!=null&&IndexOf(links,task)>=0)staged.Add(new QueuedLeg{Task=task,Order=p.Leg});
                admissionFailure=new RouteAdmissionFailure {LegNumber=legIndex+1,Detail=AdmissionFailureDetail(ex)};
                reason="native_route_partial_admission";RollbackStaged(item,previous,staged,ref taskId);
                return false;
            }
        }
        var retiring=remove.ConvertAll(t=>pending.Find(l=>ReferenceEquals(l.Task,t))??new QueuedLeg {Task=t});
        if(!RemoveLegs(item,retiring,out _)){
            bool changed=remove.Exists(t=>IndexOf(links,t)<0);
            RollbackStaged(item,previous,staged,ref taskId);
            reason=changed?"native_route_partially_replaced":"native_route_edit_failed";
            if(changed&&previous!=null){previous.Interrupted=true;taskId=previous.Id;}
            return false;
        }
        if(previous!=null)ForgetRoute(previous);
        item.Legs.AddRange(staged);item.Legs.AddRange(suffix);taskId=item.Id;
        if(item.Legs.Count==0){reason="native_route_future_cleared";return true;}
        nativeRoutes[item.ActorId]=item;foreach(var leg in item.Legs)plannedTasks[leg.Task]=(item,leg);
        try
        {
            // Stock move-to publishes CommandPosition after inserting the first leg. The
            // aircraft's exact Loitering -> Default predicate needs it to leave orbit.
            if((previous==null||edit||replaceAll) && AircraftOrbiting(actor) && commandPosition.Read(actor)==null &&
                item.Legs.Count>0 && ReferenceEquals(TaskAt(links,0),item.Legs[0].Task) &&
                routeBinding.WaypointPosition(item.Legs[0].Task) is object destination)
                commandPosition.Write(actor,destination);
            if (previous==null && binding.Role==FormationControl.Follower && platformMovement!.Following(binding.Station!))
            {
                platformMovement.Maneuver(group!,actor);
                if (platformMovement.Following(binding.Station!)) throw new InvalidOperationException("native_independent_maneuver_unconfirmed");
            }
        }
        catch (Exception ex) when (!(ex is OutOfMemoryException))
        {item.Interrupted=true;reason="native_independent_maneuver_unconfirmed";if (StopRoute(item,out _)) taskId="";return false;}
        reason=edit?"native_waypoint_edited":previous==null?"native_route_queued":replaceAll?"native_route_replaced":"native_route_future_revised";return true;
    }

    private static string AdmissionFailureDetail(Exception ex)
    {
        var inner=ex is System.Reflection.TargetInvocationException tie && tie.InnerException!=null ? tie.InnerException : ex;
        if (inner is InvalidOperationException && inner.Message is "native_attack_waypoint_refused" or "weapon_incompatible_with_target" or "native_attack_waypoint_position" or "native_attack_waypoint_move" or "native_route_insertion_unconfirmed")
            return inner.Message;
        var name=inner.GetType().Name;
        var chars=new char[Math.Min(48,name.Length)];
        int length=0;
        foreach (char ch in name)
        {
            if (length==chars.Length) break;
            chars[length++]=(ch is (>= 'a' and <= 'z') or (>= 'A' and <= 'Z') or (>= '0' and <= '9')) ? char.ToLowerInvariant(ch) : '_';
        }
        return length>0 ? "native_leg_exception_"+new string(chars,0,length) : "native_leg_exception";
    }

    private void RollbackStaged(QueuedRoute item,QueuedRoute? previous,List<QueuedLeg> staged,ref string taskId)
    {
        // Keep the original registry until all insertions succeed. A native notification can throw after insertion.
        if(RemoveLegs(item,staged,out _))return;
        var retained=previous??item;retained.Interrupted=true;
        foreach(var leg in staged)if(IndexOf(RootConnections(item.Root),leg.Task)>=0)TrackLeg(retained,leg);
        nativeRoutes[item.ActorId]=retained;taskId=retained.Id;
    }

    private object MakePoint(GeoPoint p,double feet=0)=>makePoint.Invoke(new object[]{p.LatitudeDegrees,p.LongitudeDegrees,feet==0?0d:routeBinding!.Height(feet)});

    // Keep one circuit in the native queue at a time. Re-enqueue only after verified
    // completion, never after disappearance or an interrupted leg.
    internal bool TryContinueRouteLoop(string actorId)
    {
        if(!nativeRoutes.TryGetValue(actorId,out var r)||r.Loop==null||!FormationMatchesAtTrigger(r)||
            !platformMovement!.Ready(r.Authority.Actor)||(bool)manual.Read(r.Authority.Actor)!||
            RouteAdmissionBlock(r.Authority.Actor,true)!=null)return false;
        var old=new List<QueuedLeg>(r.Legs);r.Legs.Clear();foreach(var leg in old)plannedTasks.Remove(leg.Task);
        try
        {
            var links=RootConnections(r.Root);if(links.Count+r.Loop.Length>MaximumRootConnections){r.Interrupted=true;return false;}
            object? after=null;
            foreach(var order in r.Loop)
            {
                var task=create.Invoke(null,new[]{graph.Read(r.Root)})!;
                point.Set(task,MakePoint(order.Point!,order.AltitudeFeet??-order.DepthFeet??0d));name.Set(task,"Commander patrol waypoint");
                InitializeLeg(task,r.Authority.Actor,order,null);TrackLeg(r,new QueuedLeg{Task=task,Order=order});
                if(after==null)add.Invoke(r.Root,new[]{task});else routeBinding!.Append(r.Root,task,after);
                int index=after==null?0:IndexOf(links,after)+1;
                if(!ReferenceEquals(TaskAt(links,index),task))throw new InvalidOperationException("native_loop_insertion_unconfirmed");
                after=task;
            }
            if(AircraftOrbiting(r.Authority.Actor)&&commandPosition.Read(r.Authority.Actor)==null&&routeBinding!.WaypointPosition(r.Legs[0].Task) is object next)
                commandPosition.Write(r.Authority.Actor,next);
            return true;
        }
        catch(Exception ex) when(!(ex is OutOfMemoryException)){r.Interrupted=true;return false;}
    }
    private void InitializeLeg(object task,object actor,NativeRouteLeg leg,object? visual)
    {
        baseObject.SetValue(task,actor);reachable.SetValue(task,leg.Relative?.HoldStation!=true);
        if (leg.Relative==null)
        {
            setCourse.Set(task,false);setTurn.Set(task,false);toCurrent.Set(task,false);formationManeuver.Set(task,false);presetAttack.SetValue(task,null);
        }
        string? heightState=leg.Vertical switch {"shallow" or "very_low"=>"VeryLow","above_layer"=>"Low","below_layer"=>"Medium",
            "deep"=>"High","very_deep" or "very_high"=>"VeryHigh",_=>leg.Vertical};
        if(leg.AltitudeFeet!=null||leg.DepthFeet!=null)heightState="Number";
        height.Set(task,heightState==null?noHeightChange:Enum.Parse(height.ValueType,heightState,true));
        setSpeed.Set(task,leg.Speed!=null);
        setEmcon.SetValue(task,leg.Emcon==true);returnToFormation.SetValue(task,leg.Finish=="return_to_station");
        completionOrder.SetValue(task,Enum.Parse(completionOrder.FieldType,leg.Finish=="return_to_base"?"ReturnToBase":"None"));
        completionTarget.SetValue(task,"");
        foreach (var field in listEffects) ((IList)field.GetValue(task)!).Clear();
        if (visual!=null) ((IList)listEffects[0].GetValue(task)!).Add(visual);
        foreach (var field in tupleEffects) field.SetValue(task,Activator.CreateInstance(field.FieldType));
        if (leg.Emcon==true && leg.Relative==null)
        {
            // Stock absolute waypoint EMCON is encoded as explicit sensor-off tuples.
            foreach (var field in tupleEffects) if (field!=tupleEffects[0]) field.SetValue(task,(true,false));
        }
        routeBinding!.Configure(task,actor,leg);
    }

    private int IndexOf(IList links,object task)
    {for(int i=0;i<links.Count;i++) if(ReferenceEquals(TaskAt(links,i),task))return i;return -1;}
    private string Status(object task)=>Convert.ToString(status.Read(task),CultureInfo.InvariantCulture)??"";
    private List<QueuedLeg> PresentLegs(QueuedRoute r)
    {
        var result=new List<QueuedLeg>();
        if(!SameRoot(r))return result;
        var links=RootConnections(r.Root);
        for(int i=0;i<r.Legs.Count;i++)
        {
            var leg=r.Legs[i];
            if(IndexOf(links,leg.Task)>=0)result.Add(leg);
        }
        return result;
    }
    private NativeRouteLeg[] PendingLegs(QueuedRoute r)
    {
        var present=PresentLegs(r);
        if(present.Count==0)return Array.Empty<NativeRouteLeg>();
        var result=new NativeRouteLeg[present.Count];
        for(int i=0;i<present.Count;i++)
        {
            var l=present[i];
            result[i]=l.Order.Project(l.Started||Status(l.Task)=="Running");
        }
        return result;
    }
    private void TrackLeg(QueuedRoute r,QueuedLeg l) {r.Legs.Add(l);plannedTasks[l.Task]=(r,l);}
    private void ForgetRoute(QueuedRoute r) {foreach(var leg in r.Legs) plannedTasks.Remove(leg.Task);nativeRoutes.Remove(r.ActorId);}
    private bool SameRoot(QueuedRoute r)=>ReferenceEquals(root.Read(r.Authority.Actor),r.Root) &&
        !(bool)graphDestroyed.Read(r.Root)! && ReferenceEquals(rootActor.Read(r.Root),r.Authority.Actor);
    private bool CanEditRoute(QueuedRoute r)=>SameRoot(r) && source.CanCleanUpOwnedActor(r.Authority);
    private bool MatchesCommandPosition(object actor,object task)
    {
        if (Status(task)!="Running") return true;
        object? current=commandPosition.Read(actor);
        if (current==null) return true;
        if (!platformMovement!.IsRelative(task)) return PointMatches(current,point.Read(task));
        // A reactive target can keep moving after this task stops writing steering.
        return PointMatches(current,plannedTasks.TryGetValue(task,out var work)?work.Leg.LastRelativeCommand:platformMovement.LastRelativePosition.Read(task));
    }
    private bool RemoveLegs(QueuedRoute r,List<QueuedLeg> legs,out string reason,bool preserveOtherSteering=false)
    {
        reason="unsafe_or_unconfirmed_exact_cleanup";
        if (!CanEditRoute(r)) return false;
        try
        {
            for(int i=legs.Count-1;i>=0;i--)
            {
                var task=legs[i].Task;if (IndexOf(RootConnections(r.Root),task)<0)continue;
                // Native OnStop clears CommandPosition when it deletes a running leg. Passive cleanup
                // must not clear a newer steering destination just because the old leg is still running.
                var actor=r.Authority.Actor;
                var other=preserveOtherSteering&&!MatchesCommandPosition(actor,task)?commandPosition.Read(actor):null;
                try {delete.Invoke(r.Root,new[]{task});}
                finally {if(other!=null&&commandPosition.Read(actor)==null&&CanEditRoute(r))commandPosition.Write(actor,other);}
                if (IndexOf(RootConnections(r.Root),task)>=0) return false;
            }
        }
        catch (Exception ex) when (!(ex is OutOfMemoryException)) {return false;}
        reason="exact_native_route_absence_confirmed";return true;
    }
    private bool StopRoute(QueuedRoute r,out string reason,bool preserveOtherSteering=false)
    {
        var state=source.InspectCleanupAuthority(r.Authority);
        if (state==NativePlayerObservationSource.CleanupAuthorityState.Invalid) {reason="unsafe_or_unconfirmed_exact_cleanup";return false;}
        if (platformMovement!=null && !platformMovement.IsAlive(r.Authority.Actor))
        {
            if (state==NativePlayerObservationSource.CleanupAuthorityState.OwnedInRegistry && SameRoot(r))
            {
                try
                {
                    var wreckLegs=PresentLegs(r);
                    r.Interrupted=true;
                    var wreckFuture=wreckLegs.FindAll(l=>Status(l.Task)!="Running");
                    if (wreckFuture.Count>0) RemoveLegs(r,wreckFuture,out _);
                    RemoveLegs(r,wreckLegs.FindAll(l=>!wreckFuture.Contains(l)),out _,preserveOtherSteering);
                }
                catch (Exception ex) when (!(ex is OutOfMemoryException)) {}
            }
            ForgetRoute(r);reason="actor_destroyed";return true;
        }
        if (state!=NativePlayerObservationSource.CleanupAuthorityState.OwnedInRegistry || !SameRoot(r)) {reason="unsafe_or_unconfirmed_exact_cleanup";return false;}
        var present=PresentLegs(r);
        r.Interrupted=true;
        var future=present.FindAll(l=>Status(l.Task)!="Running");
        if(future.Count>0&&!RemoveLegs(r,future,out reason))return false;
        if (!RemoveLegs(r,present.FindAll(l=>!future.Contains(l)),out reason,preserveOtherSteering)) return false;
        ForgetRoute(r);return true;
    }
    private SurfaceNavigationStatus InspectRoute(QueuedRoute r)
    {
        var s=new SurfaceNavigationStatus {ActorId=r.ActorId,TaskId=r.Id,SceneGeneration=r.Scene,State=OwnedTaskState.Interrupted,ReasonCode="native_route_unavailable"};
        var authorityState=source.InspectCleanupAuthority(r.Authority);
        if (authorityState==NativePlayerObservationSource.CleanupAuthorityState.Invalid) return s;
        if (platformMovement!=null && !platformMovement.IsAlive(r.Authority.Actor))
        {
            s.NativeTaskPresenceKnown=true;s.NativeTaskPresent=false;s.ReasonCode="actor_destroyed";
            return s;
        }
        if (!SameRoot(r) || authorityState!=NativePlayerObservationSource.CleanupAuthorityState.OwnedInRegistry) return s;
        var present=PresentLegs(r);s.NativeTaskPresenceKnown=true;s.NativeTaskPresent=present.Count>0;
        s.RetainedRouteIntact=FormationMatchesAtTrigger(r);s.NativeRouteFinished=!s.NativeTaskPresent&&!r.Interrupted&&r.Legs.Count>0&&r.Legs.TrueForAll(l=>l.Finished);
        s.CanCancelSafely=present.Count>0;
        if (!s.NativeTaskPresent || r.Interrupted || !s.RetainedRouteIntact || r.Legs.Exists(l=>!present.Contains(l)&&!l.OutcomeSeen)) return s;
        var state=MovementState(r.Authority.Actor);
        s.MovementOwner=(bool)manual.Read(r.Authority.Actor)!?MovementOwner.HumanOverride:state==submarineEvasion?MovementOwner.NativeEmergency:
            state==vesselAirOps?MovementOwner.Unknown:MovementOwner.NativeRoute;
        var first=present[0];
        s.State=Status(first.Task)=="Running"?OwnedTaskState.NativeRunning:OwnedTaskState.Admitted;
        s.CommandPositionMatches=s.State!=OwnedTaskState.NativeRunning || MatchesCommandPosition(r.Authority.Actor,first.Task);
        s.RelativeAnchorUnavailable=present.Exists(l=>l.Anchor!=null && (!source.CanCleanUpOwnedActor(l.Anchor) || !platformMovement!.IsAlive(l.Anchor.Actor)));
        s.ReasonCode=state==vesselAirOps?"native_air_operations_steering":state==submarineEvasion?"native_torpedo_evasion_steering":"native_route_pending";return s;
    }

    private (QueuedRoute Route,QueuedLeg Leg)? FindLeg(object task)=>plannedTasks.TryGetValue(task,out var work)?work:((QueuedRoute,QueuedLeg)?)null;
    public bool IsPlannedWaypoint(object task)=>plannedTasks.ContainsKey(task);
    public bool AllowPlannedWaypointUpdate(object task,bool starting=false)
    {
        if (FindLeg(task) is not { } work) return true; // Never gate stock or human work.
        if (work.Route.Interrupted) return false;
        // Native effects can run between observations. Recheck the exact formation and
        // explicit target at this boundary, not only when the model submitted the route.
        var actor=work.Route.Authority.Actor;
        if (!ReferenceEquals(source.ControlledSide,work.Route.Authority.Side) || !platformMovement!.Ready(actor) ||
            !(bool)hasControl.Read(actor)! || (bool)manual.Read(actor)! || !FormationMatchesAtTrigger(work.Route) ||
            work.Leg.Order.Attack?.WeaponId!=null && work.Route.FormationScope && routeBinding!.IsLocal(work.Route.Formation!) ||
            work.Leg.Anchor is { } anchor && !platformMovement.IsAlive(anchor.Actor))
        {work.Route.Interrupted=true;return false;}
        if(starting)work.Leg.Started=true;
        return true;
    }
    public void ObserveRelativeWaypointCommand(object task,bool starting)
    {
        if (FindLeg(task) is not { } work || work.Leg.Order.Relative==null || work.Route.Interrupted) return;
        var target=starting?routeBinding!.WaypointPosition(task):platformMovement!.LastRelativePosition.Read(task);
        var current=commandPosition.Read(work.Route.Authority.Actor);
        if (PointMatches(current,target)) work.Leg.LastRelativeCommand=current;
    }
    private bool FormationMatchesAtTrigger(QueuedRoute route)
    {
        if (!ReferenceEquals(formation.Read(route.Authority.Actor),route.Formation)) return false;
        if (route.Roster==null) return true;
        if (route.FormationScope&&platformMovement!.Read(route.Authority.Actor,route.Formation).Role!=FormationControl.Leader) return false;
        foreach(var station in routeBinding!.Stations(route.Formation!))
        {
            var member=routeBinding.StationUnit(station);if(member==null || !platformMovement!.IsAlive(member))continue;
            if(!route.Roster.Contains(member))return false;
        }
        return true; // Losing a follower does not widen the authorized participant set.
    }
    public bool AllowPlannedWaypointAttack(object task)
    {
        if (!AllowPlannedWaypointUpdate(task)) return false;
        if (FindLeg(task) is not { } work || work.Leg.Order.Attack?.TrackId is not string track || routeBinding!.Triggered(task)) return true;
        // Use the last captured, side-admitted handle here. Do not enumerate the plot on
        // every native waypoint update; full target validation already ran on admission.
        if (source.AdmittedVehicle(track) is object vehicle && ReferenceEquals(routeBinding!.Target(vehicle),work.Leg.Target)) return true;
        work.Route.Interrupted=true;return false;
    }
    public bool PlannedAttackTriggered(object task)=>routeBinding?.IsAttack(task)==true&&routeBinding.Triggered(task);
    public bool IsPlannedAttack(object task)=>routeBinding?.IsAttack(task)==true;
    public string? ObservePlannedWaypointFinish(object task,bool arrived)
    {
        if (FindLeg(task) is not { } work) return null;
        work.Leg.OutcomeSeen=true;
        work.Leg.Finished=IsPlannedAttack(task)?PlannedAttackTriggered(task)&&!work.Route.Interrupted:arrived;
        return work.Route.Id;
    }

    public string[]? PlannedCompletionActions(object task,bool refuelOrdered,bool attackTriggered=false)
    {
        if(FindLeg(task) is not { } work)return null;
        // These settings are invoked by the native completion callback, not at leg start.
        var order=work.Leg.Order;var actions=new List<string>();
        if(attackTriggered&&sonobuoyWaypoint?.IsDrop(task)==true)actions.Add("sonobuoy_drop");
        if(order.Emcon==true)actions.Add("emcon");
        if(order.AirRadar!=null)actions.Add("air_radar");
        if(order.SurfaceRadar!=null)actions.Add("surface_radar");
        if(order.ActiveSonar!=null)actions.Add("active_sonar");
        if(order.TowedSonar!=null)actions.Add("towed_sonar");
        if(order.Posture!=null)actions.Add("posture");
        if(order.VisualTrackId!=null)actions.Add("visual_identify");
        if(order.Finish is "return_to_base" or "return_to_station")actions.Add(order.Finish);
        if(refuelOrdered)actions.Add("refuel");
        return actions.Count==0?null:actions.ToArray();
    }

    public bool FinishPlannedRefuel(object task)
    {
        if(FindLeg(task) is not { } work||!work.Leg.Finished||work.Leg.RefuelRequested||work.Leg.Order.TankerId is not string tanker)return false;
        work.Leg.RefuelRequested=true;
        if(TryRefuel(work.Route.Scene,work.Route.ActorId,tanker,out _))
        {
            // Stock Order.setOrder(Refuel) calls UserRootNode.AddTaskNow<RefuelTask>() while the
            // finishing waypoint is still executing, causing UserRootNode.OnExecute to restart at
            // index 0 without calling RemoveFinishedConnections on the completed leg. Delete the
            // exact finished terminal leg now (preserving any new steering) so the route retires cleanly.
            if(SameRoot(work.Route)&&IndexOf(RootConnections(work.Route.Root),task)>=0)
                RemoveLegs(work.Route,new List<QueuedLeg>{work.Leg},out _,preserveOtherSteering:true);
            return true;
        }
        work.Route.Interrupted=true;return false;
    }
}
