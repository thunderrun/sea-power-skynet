using System.Runtime.Serialization;
using System;

namespace SeaPowerAi.Contracts;

[DataContract]
public sealed class NativeEngagementObservation : StrictMessage
{
    public const int MaximumPerUnit=32;
    [DataMember(Name="track_id",IsRequired=true)] public string TrackId {get;set;}="";
    [DataMember(Name="phase",IsRequired=true)] public string Phase {get;set;}="";
}

[DataContract]
public sealed class NativeAutoEngagementDoctrine : StrictMessage
{
    [DataMember(Name="weapons_tight_hostile_aircraft",EmitDefaultValue=false)] public bool? WeaponsTightHostileAircraft {get;set;}
    [DataMember(Name="auto_attack_surface",EmitDefaultValue=false)] public bool? AutoAttackSurface {get;set;}
    [DataMember(Name="auto_use_sams_against_surface",EmitDefaultValue=false)] public bool? AutoUseSamsAgainstSurface {get;set;}
    [DataMember(Name="auto_use_anti_ship_missiles_against_surface",EmitDefaultValue=false)] public bool? AutoUseAntiShipMissilesAgainstSurface {get;set;}
    [DataMember(Name="aa_salvo_size",EmitDefaultValue=false)] public string? AaSalvoSize {get;set;}
    [DataMember(Name="fighters_engage_ashm",EmitDefaultValue=false)] public bool? FightersEngageAshm {get;set;}
    [DataMember(Name="allow_alignment",EmitDefaultValue=false)] public bool? AllowAlignment {get;set;}
    [DataMember(Name="sprint_and_drift",EmitDefaultValue=false)] public bool? SprintAndDrift {get;set;}
}

[DataContract]
public sealed class UnitTacticalState : StrictMessage
{
    [DataMember(Name="damage_state",EmitDefaultValue=false)] public string? DamageState {get;set;}
    [DataMember(Name="critical_effects",EmitDefaultValue=false)] public string[]? CriticalEffects {get;set;}
    [DataMember(Name="height_m",EmitDefaultValue=false)] public double? HeightMetres {get;set;}
    [DataMember(Name="heading_deg",EmitDefaultValue=false)] public double? HeadingDegrees {get;set;}
    [DataMember(Name="course_terrain",EmitDefaultValue=false)] public CourseTerrain? CourseTerrain {get;set;}
    [DataMember(Name="formation_leader_id",EmitDefaultValue=false)] public string? FormationLeaderId {get;set;}
    [DataMember(Name="formation_id",EmitDefaultValue=false)] public string? FormationId {get;set;}
    [DataMember(Name="formation_mode",EmitDefaultValue=false)] public string? FormationMode {get;set;}
    [DataMember(Name="can_tanker",EmitDefaultValue=false)] public bool CanTanker {get;set;}
    [DataMember(Name="can_receive_fuel",EmitDefaultValue=false)] public bool CanReceiveFuel {get;set;}
    [DataMember(Name="refuel",EmitDefaultValue=false)] public AerialRefuelStatus? Refuel {get;set;}
    [DataMember(Name="tanker",EmitDefaultValue=false)] public TankerRefuelStatus? Tanker {get;set;}
    [DataMember(Name="in_flight",EmitDefaultValue=false)] public bool? InFlight {get;set;}
    [DataMember(Name="fuel_remaining_pct",EmitDefaultValue=false)] public double? FuelRemainingPercent {get;set;}
    [DataMember(Name="fuel_range",EmitDefaultValue=false)] public AircraftFuelRange? FuelRange {get;set;}
    [DataMember(Name="is_leader",EmitDefaultValue=false)] public bool? IsLeader {get;set;}
    [DataMember(Name="on_station",EmitDefaultValue=false)] public bool? OnStation {get;set;}
    [DataMember(Name="following_formation",EmitDefaultValue=false)] public bool? FollowingFormation {get;set;}
    [DataMember(Name="activity_target_track_id",EmitDefaultValue=false)] public string? ActivityTargetTrackId {get;set;}
    [DataMember(Name="activity_reason",EmitDefaultValue=false)] public string? ActivityReason {get;set;}
    [DataMember(Name="home_base_actor_id",EmitDefaultValue=false)] public string? HomeBaseActorId {get;set;}
    [DataMember(Name="native_actions",EmitDefaultValue=false)] public string[]? NativeActions {get;set;}
    [DataMember(Name="aircraft",EmitDefaultValue=false)] public AircraftInventory[]? Aircraft {get;set;}
    [DataMember(Name="aircraft_unchanged",EmitDefaultValue=false)] public bool AircraftUnchanged {get;set;}
    [DataMember(Name="silent_running",EmitDefaultValue=false)] public bool? SilentRunning {get;set;}
    [DataMember(Name="sonobuoy_mode",EmitDefaultValue=false)] public string? SonobuoyMode {get;set;}
    [DataMember(Name="doctrine",EmitDefaultValue=false)] public string? Doctrine {get;set;}
    [DataMember(Name="activity",EmitDefaultValue=false)] public string? Activity {get;set;}
    [DataMember(Name="waypoints",EmitDefaultValue=false)] public GeoPoint[]? Waypoints {get;set;}
    [DataMember(Name="vertical_presets",EmitDefaultValue=false)] public VerticalPreset[]? VerticalPresets {get;set;}
    [DataMember(Name="vertical_presets_unchanged",EmitDefaultValue=false)] public bool VerticalPresetsUnchanged {get;set;}
    [DataMember(Name="flight_deck",EmitDefaultValue=false)] public FlightDeckStatus? FlightDeck {get;set;}
    public UnitTacticalState ShallowCopy()=>(UnitTacticalState)MemberwiseClone();
}

[DataContract]
public sealed class CoastalShipSelection : StrictMessage
{
    [DataMember(Name="session_id",IsRequired=true)] public string SessionId {get;set;}="";
    [DataMember(Name="scene_generation",IsRequired=true)] public long SceneGeneration {get;set;}
    [DataMember(Name="actor_ids",IsRequired=true)] public string[] ActorIds {get;set;}=Array.Empty<string>();
}

[DataContract]
public sealed class CourseTerrain : StrictMessage
{
    [DataMember(Name="status",IsRequired=true)] public string Status {get;set;}="unknown";
    [DataMember(Name="distance_to_land_on_course_nmi",EmitDefaultValue=false)] public double? DistanceNauticalMiles {get;set;}
    [DataMember(Name="intersection",EmitDefaultValue=false)] public GeoPoint? Intersection {get;set;}
    [DataMember(Name="observed_simulation_s",EmitDefaultValue=false)] public double? ObservedSimulationSeconds {get;set;}
}

[DataContract]
public sealed class AerialRefuelStatus : StrictMessage
{
    [DataMember(Name="tanker_id",IsRequired=true)] public string TankerId {get;set;}="";
    [DataMember(Name="phase",IsRequired=true)] public string Phase {get;set;}="";
    [DataMember(Name="queue_position",EmitDefaultValue=false)] public int? QueuePosition {get;set;}
    [DataMember(Name="active_receiver_id",EmitDefaultValue=false)] public string? ActiveReceiverId {get;set;}
}

[DataContract]
public sealed class TankerRefuelStatus : StrictMessage
{
    public const int MaximumQueue=32;
    [DataMember(Name="can_refuel",IsRequired=true)] public bool CanRefuel {get;set;}
    [DataMember(Name="fuel_cargo_pct",EmitDefaultValue=false)] public double? FuelCargoPercent {get;set;}
    [DataMember(Name="active_receiver_id",EmitDefaultValue=false)] public string? ActiveReceiverId {get;set;}
    [DataMember(Name="queue_actor_ids",EmitDefaultValue=false)] public string[]? QueueActorIds {get;set;}
}

[DataContract]
public sealed class AircraftFuelRange : StrictMessage
{
    [DataMember(Name="basis",IsRequired=true)] public string Basis {get;set;}="";
    [DataMember(Name="estimate_nmi",EmitDefaultValue=false)] public double? EstimateNauticalMiles {get;set;}
    [DataMember(Name="command_mach",EmitDefaultValue=false)] public double? CommandMach {get;set;}
}

[DataContract]
public sealed class FlightDeckStatus : StrictMessage
{
    [DataMember(Name="deck_kind",EmitDefaultValue=false)] public string? DeckKind {get;set;}
    [DataMember(Name="inoperable",EmitDefaultValue=false)] public bool Inoperable {get;set;}
    [DataMember(Name="disabled_by_mission",EmitDefaultValue=false)] public bool DisabledByMission {get;set;}
    [DataMember(Name="launches_disabled",EmitDefaultValue=false)] public bool LaunchesDisabled {get;set;}
    [DataMember(Name="pending_count",IsRequired=true)] public int PendingCount {get;set;}
    [DataMember(Name="launch_task_count",IsRequired=true)] public int LaunchTaskCount {get;set;}
    [DataMember(Name="landing_in_progress",IsRequired=true)] public bool LandingInProgress {get;set;}
    [DataMember(Name="owned_pending",IsRequired=true)] public PendingAircraftLaunch[] OwnedPending {get;set;}=Array.Empty<PendingAircraftLaunch>();
    [DataMember(Name="pending_groups",EmitDefaultValue=false)] public PendingAircraftGroup[]? PendingGroups {get;set;}
    [DataMember(Name="force_recoverable_aircraft",EmitDefaultValue=false)] public string[]? ForceRecoverableAircraft {get;set;}
}

[DataContract]
public sealed class PendingAircraftLaunch : StrictMessage
{
    [DataMember(Name="launch_id",IsRequired=true)] public string LaunchId {get;set;}="";
    [DataMember(Name="aircraft_id",EmitDefaultValue=false)] public string? AircraftId {get;set;}
    [DataMember(Name="loadout_id",EmitDefaultValue=false)] public string? LoadoutId {get;set;}
    [DataMember(Name="count",EmitDefaultValue=false)] public int? Count {get;set;}
    [DataMember(Name="cancel_requested",IsRequired=true)] public bool CancelRequested {get;set;}
}

[DataContract]
public sealed class PendingAircraftGroup : StrictMessage
{
    [DataMember(Name="launch_id",IsRequired=true)] public string LaunchId {get;set;}="";
    [DataMember(Name="aircraft_id",IsRequired=true)] public string AircraftId {get;set;}="";
    [DataMember(Name="name",IsRequired=true)] public string Name {get;set;}="";
    [DataMember(Name="loadout_id",IsRequired=true)] public string LoadoutId {get;set;}="";
    [DataMember(Name="loadout_name",IsRequired=true)] public string LoadoutName {get;set;}="";
    [DataMember(Name="count",IsRequired=true)] public int Count {get;set;}
    [DataMember(Name="phase",IsRequired=true)] public string Phase {get;set;}="";
    [DataMember(Name="launch_allowed",IsRequired=true)] public bool LaunchAllowed {get;set;}
    [DataMember(Name="ground_crew",EmitDefaultValue=false)] public int? GroundCrew {get;set;}
    [DataMember(Name="eta_s",EmitDefaultValue=false)] public int? PreparationEtaSeconds {get;set;}
    [DataMember(Name="info",EmitDefaultValue=false)] public string? Info {get;set;}
    [DataMember(Name="stores",EmitDefaultValue=false)] public AircraftLoadoutStore[]? Stores {get;set;}
}

[DataContract]
public sealed class VerticalPreset : StrictMessage
{
    [DataMember(Name="preset_id",IsRequired=true)] public string PresetId {get;set;}="";
    [DataMember(Name="feet",EmitDefaultValue=false)] public double? Feet {get;set;}
}

[DataContract]
public sealed class AircraftInventory : StrictMessage
{
    [DataMember(Name="aircraft_id",IsRequired=true)] public string AircraftId {get;set;}="";
    [DataMember(Name="name",IsRequired=true)] public string Name {get;set;}="";
    [DataMember(Name="count",IsRequired=true)] public int Count {get;set;}
    [DataMember(Name="loadouts",IsRequired=true)] public AircraftLoadout[] Loadouts {get;set;}=Array.Empty<AircraftLoadout>();
    [DataMember(Name="max_launch_count",EmitDefaultValue=false)] public int? MaxLaunchCount {get;set;}
}

[DataContract]
public sealed class AircraftLoadout : StrictMessage
{
    [DataMember(Name="loadout_id",IsRequired=true)] public string LoadoutId {get;set;}="";
    [DataMember(Name="name",IsRequired=true)] public string Name {get;set;}="";
    [DataMember(Name="available",EmitDefaultValue=false)] public bool? Available {get;set;}
    [DataMember(Name="max_launch_count",EmitDefaultValue=false)] public int? MaxLaunchCount {get;set;}
    [DataMember(Name="stores",EmitDefaultValue=false)] public AircraftLoadoutStore[]? Stores {get;set;}
}

[DataContract]
public sealed class AircraftLoadoutStore : StrictMessage
{
    [DataMember(Name="reference_id",IsRequired=true)] public string ReferenceId {get;set;}="";
    [DataMember(Name="rounds_per_aircraft",IsRequired=true)] public int RoundsPerAircraft {get;set;}
}

[DataContract]
public sealed class OwnWeaponInFlight : StrictMessage
{
    [DataMember(Name="shot_id",IsRequired=true)] public string ShotId {get;set;}="";
    [DataMember(Name="launcher_id",IsRequired=true)] public string LauncherId {get;set;}="";
    [DataMember(Name="name",IsRequired=true)] public string Name {get;set;}="";
    [DataMember(Name="weapon_type",IsRequired=true)] public string WeaponType {get;set;}="";
    // Chart symbol domain, independent of the localized weapon_type label.
    [DataMember(Name="weapon_domain",EmitDefaultValue=false)] public string? WeaponDomain {get;set;}
    [DataMember(Name="target_track_id",EmitDefaultValue=false)] public string? TargetTrackId {get;set;}
    [DataMember(Name="position",EmitDefaultValue=false)] public GeoPoint? Position {get;set;}
    [DataMember(Name="speed_knots",EmitDefaultValue=false)] public double? SpeedKnots {get;set;}
    [DataMember(Name="heading_deg",EmitDefaultValue=false)] public double? HeadingDegrees {get;set;}
    [DataMember(Name="height_m",EmitDefaultValue=false)] public double? HeightMetres {get;set;}
    [DataMember(Name="on_wire",EmitDefaultValue=false)] public bool? OnWire {get;set;}
    [DataMember(Name="can_cut_wire",EmitDefaultValue=false)] public bool? CanCutWire {get;set;}
    [DataMember(Name="can_control_wire_depth",EmitDefaultValue=false)] public bool? CanControlWireDepth {get;set;}
    [DataMember(Name="wire_depth_ft",EmitDefaultValue=false)] public double? WireDepthFeet {get;set;}
    [DataMember(Name="wire_max_depth_ft",EmitDefaultValue=false)] public double? WireMaxDepthFeet {get;set;}
    [DataMember(Name="wire_speed_index",EmitDefaultValue=false)] public int? WireSpeedIndex {get;set;}
    [DataMember(Name="wire_speed_options_knots",EmitDefaultValue=false)] public double[]? WireSpeedOptionsKnots {get;set;}
    [DataMember(Name="wire_max_speed_knots",EmitDefaultValue=false)] public double? WireMaxSpeedKnots {get;set;}
}

[DataContract]
public sealed class BattlefieldEvent : StrictMessage
{
    [DataMember(Name="deck_actor_id",EmitDefaultValue=false)] public string? DeckActorId {get;set;}
    [DataMember(Name="sequence",IsRequired=true)] public long Sequence {get;set;}
    [DataMember(Name="simulation_s",IsRequired=true)] public double SimulationSeconds {get;set;}
    [DataMember(Name="kind",IsRequired=true)] public string Kind {get;set;}="";
    [DataMember(Name="shot_id",EmitDefaultValue=false)] public string? ShotId {get;set;}
    [DataMember(Name="weapon_name",EmitDefaultValue=false)] public string? WeaponName {get;set;}
    [DataMember(Name="launcher_id",EmitDefaultValue=false)] public string? LauncherId {get;set;}
    [DataMember(Name="actor_id",EmitDefaultValue=false)] public string? ActorId {get;set;}
    [DataMember(Name="track_id",EmitDefaultValue=false)] public string? TrackId {get;set;}
    [DataMember(Name="label",EmitDefaultValue=false)] public string? Label {get;set;}
    [DataMember(Name="task_id",EmitDefaultValue=false)] public string? TaskId {get;set;}
    [DataMember(Name="waypoint",EmitDefaultValue=false)] public GeoPoint? Waypoint {get;set;}
    // Completion orders that were reached, not proof of their effects.
    [DataMember(Name="waypoint_actions",EmitDefaultValue=false)] public string[]? WaypointActions {get;set;}
}
