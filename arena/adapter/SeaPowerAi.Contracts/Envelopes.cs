using System;
using System.Runtime.Serialization;

namespace SeaPowerAi.Contracts;

public enum CommandKind { Unknown = 0, Navigate = 1, SetSpeed = 2, CancelOwnTask = 3, EngageEstimate = 4, EngageContact = 5, RadioIdentify = 6, SetPlatformSetting = 7 }
public enum RadioIdentificationOutcome {Unknown=0,Unavailable=1,CommunicationFailed=2,NoResponse=3,Refused=4,ReplyReceived=5,EffectsUnconfirmed=6,AlreadyAttempted=7}
public enum NavigationPolicy { Unspecified = 0, AllowNativeTacticalDeviations = 1, ExclusiveAssignedRoute = 2 }
public enum MovementScope { Unit = 0, Formation = 1 }
public enum MovementOwner { Unknown = 0, NativeRoute = 1, NativeProsecution = 2, NativeEmergency = 3, NativeGuidance = 4, HumanOverride = 5 }
public enum NavigationAdmission { Reject = 0, Apply = 1, Defer = 2, RequiresExplicitHandoff = 3 }
public enum ObservationLane { Unknown = 0, ControlledSideKnowledge = 1, Diagnostic = 2, Referee = 3 }
public enum ContactAffiliation { Unknown = 0, Friendly = 1, Neutral = 2, Hostile = 3 }
public enum AffiliationBasis { Unknown = 0, SensorAssessment = 1, ReleasedIntelligence = 2, OperatorDesignation = 3, ControlledSidePlot = 4 }
public enum ContactLocationKind { Unknown = 0, PositionEstimate = 1, BearingOnly = 2 }
public enum ClassificationBasis { Unknown = 0, ControlledSidePlot = 1, ReleasedIntelligence = 2, OperatorDesignation = 3 }
public enum ContactTrackState {Unknown=0,Tracking=1,Dormant=2,Lost=3}
public enum ContactIdentification {Unknown=0,Detected=1,Classified=2,Identified=3}
public enum UnitKind { Unknown = 0, Surface = 1, Submarine = 2, Aircraft = 3, Helicopter = 4, Land = 5 }
public enum ControlRole { Unknown = 0, PlayerBenchmark = 1, Adversary = 2 }
public enum ExecutionScope { Unknown = 0, ControlledUnits = 1, WholeControlledSideExperiment = 2 }
public enum Availability { Unknown = 0, Unavailable = 1, Eligible = 2 }
public enum CapabilityReason
{
    Unverified = 0, Supported = 1, BackendNotImplemented = 2, PlatformUnsupported = 3,
    RoleUnsupported = 4, TaskUnsupported = 5, SettingDisabled = 6, SettingUnknown = 7, ActorUnavailable = 8
}
public enum BehaviorSource { Unknown = 0, Native = 1, Harness = 2 }
public enum OwnedTaskState { Unknown = 0, Admitted = 1, NativeRunning = 2, Interrupted = 3, Completed = 4, Cancelled = 5 }
public enum FormationControl { Unknown = 0, Independent = 1, Leader = 2, Follower = 3 }
public enum FeedbackStage
{
    Unknown = 0, Received = 1, Queued = 2, TaskAdmitted = 3, NativeTaskRunning = 4,
    ActuationApplied = 5, ObservedEffect = 6, Interrupted = 7, Completed = 8,
    Cancelled = 9, Rejected = 10, Expired = 11
}

/// <summary>Unknown JSON members are retained by DataContract serializers so validation can reject them.</summary>
[DataContract]
public abstract class StrictMessage : IExtensibleDataObject
{
    public ExtensionDataObject? ExtensionData { get; set; }
}

[DataContract]
public abstract class StampedMessage : StrictMessage
{
    [DataMember(Name = "schema_version", IsRequired = true)] public int SchemaVersion { get; set; }
    [DataMember(Name = "session_id", IsRequired = true)] public string SessionId { get; set; } = "";
    [DataMember(Name = "scene_generation", IsRequired = true)] public long SceneGeneration { get; set; }
    [DataMember(Name = "objective_generation", IsRequired = true)] public long ObjectiveGeneration { get; set; }
    [DataMember(Name = "execution_profile_id", IsRequired = true)] public string ExecutionProfileId { get; set; } = "";
}

[DataContract]
public sealed class GeoPoint : StrictMessage
{
    [DataMember(Name = "latitude_deg", IsRequired = true)] public double LatitudeDegrees { get; set; }
    [DataMember(Name = "longitude_deg", IsRequired = true)] public double LongitudeDegrees { get; set; }
}

[DataContract]
public sealed class RelativeWaypoint : StrictMessage
{
    [DataMember(Name="reference_actor_id",IsRequired=true)] public string ReferenceActorId {get;set;}="";
    [DataMember(Name="bearing_deg",IsRequired=true)] public double BearingDegrees {get;set;}
    [DataMember(Name="distance_nmi",IsRequired=true)] public double DistanceNauticalMiles {get;set;}
    [DataMember(Name="rotate_with_reference",IsRequired=true)] public bool RotateWithReference {get;set;}
    [DataMember(Name="hold_station",IsRequired=true)] public bool HoldStation {get;set;}
}

[DataContract]
public sealed class NativeRouteLeg : StrictMessage
{
    [DataMember(Name="point",EmitDefaultValue=false)] public GeoPoint? Point {get;set;}
    [DataMember(Name="relative",EmitDefaultValue=false)] public RelativeWaypoint? Relative {get;set;}
    [DataMember(Name="speed",EmitDefaultValue=false)] public string? Speed {get;set;}
    [DataMember(Name="vertical",EmitDefaultValue=false)] public string? Vertical {get;set;}
    [DataMember(Name="altitude_ft",EmitDefaultValue=false)] public double? AltitudeFeet {get;set;}
    [DataMember(Name="depth_ft",EmitDefaultValue=false)] public double? DepthFeet {get;set;}
    [DataMember(Name="emcon",EmitDefaultValue=false)] public bool? Emcon {get;set;}
    [DataMember(Name="air_radar",EmitDefaultValue=false)] public bool? AirRadar {get;set;}
    [DataMember(Name="surface_radar",EmitDefaultValue=false)] public bool? SurfaceRadar {get;set;}
    [DataMember(Name="active_sonar",EmitDefaultValue=false)] public bool? ActiveSonar {get;set;}
    [DataMember(Name="towed_sonar",EmitDefaultValue=false)] public bool? TowedSonar {get;set;}
    [DataMember(Name="towed_duration_s",EmitDefaultValue=false)] public double? TowedDuration {get;set;}
    [DataMember(Name="posture",EmitDefaultValue=false)] public string? Posture {get;set;}
    [DataMember(Name="visual_track_id",EmitDefaultValue=false)] public string? VisualTrackId {get;set;}
    [DataMember(Name="finish",EmitDefaultValue=false)] public string? Finish {get;set;}
    [DataMember(Name="tanker_id",EmitDefaultValue=false)] public string? TankerId {get;set;}
    [DataMember(Name="attack",EmitDefaultValue=false)] public NativeWaypointAttack? Attack {get;set;}
    [DataMember(Name="started",EmitDefaultValue=false)] public bool Started {get;set;}
    // Nested refs are fixed after command admission. Detach the only changing field for the worker.
    public NativeRouteLeg Project(bool started)
    {var copy=(NativeRouteLeg)MemberwiseClone();copy.Started=started;return copy;}
}

[DataContract]
public sealed class NativeWaypointAttack : StrictMessage
{
    [DataMember(Name="weapon_id",EmitDefaultValue=false)] public string? WeaponId {get;set;}
    [DataMember(Name="track_id",EmitDefaultValue=false)] public string? TrackId {get;set;}
    [DataMember(Name="point",EmitDefaultValue=false)] public GeoPoint? Point {get;set;}
    [DataMember(Name="radius_nmi",EmitDefaultValue=false)] public double? Radius {get;set;}
    [DataMember(Name="rounds",EmitDefaultValue=false)] public int? Rounds {get;set;}
    [DataMember(Name="salvo",EmitDefaultValue=false)] public string? Salvo {get;set;}
}

[DataContract]
public sealed class QueuedWaypoint : StrictMessage
{
    [DataMember(Name="leg_id",IsRequired=true)] public string LegId {get;set;}="";
    [DataMember(Name="source",IsRequired=true)] public string Source {get;set;}="";
    [DataMember(Name="started",EmitDefaultValue=false)] public bool Started {get;set;}
    [DataMember(Name="point",EmitDefaultValue=false)] public GeoPoint? Point {get;set;}
    [DataMember(Name="kind",IsRequired=true)] public string Kind {get;set;}="";
    [DataMember(Name="speed",EmitDefaultValue=false)] public string? Speed {get;set;}
    [DataMember(Name="vertical",EmitDefaultValue=false)] public string? Vertical {get;set;}
    [DataMember(Name="altitude_ft",EmitDefaultValue=false)] public double? AltitudeFeet {get;set;}
    [DataMember(Name="depth_ft",EmitDefaultValue=false)] public double? DepthFeet {get;set;}
    [DataMember(Name="emcon",EmitDefaultValue=false)] public bool? Emcon {get;set;}
    [DataMember(Name="air_radar",EmitDefaultValue=false)] public bool? AirRadar {get;set;}
    [DataMember(Name="surface_radar",EmitDefaultValue=false)] public bool? SurfaceRadar {get;set;}
    [DataMember(Name="active_sonar",EmitDefaultValue=false)] public bool? ActiveSonar {get;set;}
    [DataMember(Name="towed_sonar",EmitDefaultValue=false)] public bool? TowedSonar {get;set;}
    [DataMember(Name="posture",EmitDefaultValue=false)] public string? Posture {get;set;}
    [DataMember(Name="finish",EmitDefaultValue=false)] public string? Finish {get;set;}
    [DataMember(Name="attack_weapon",EmitDefaultValue=false)] public string? AttackWeapon {get;set;}
    [DataMember(Name="attack_rounds",EmitDefaultValue=false)] public int? AttackRounds {get;set;}
}

[DataContract]
public sealed class CommandEnvelope : StampedMessage
{
    [DataMember(Name = "command_id", IsRequired = true)] public string CommandId { get; set; } = "";
    [DataMember(Name = "source_snapshot_sequence", IsRequired = true)] public long SourceSnapshotSequence { get; set; }
    [DataMember(Name = "actor_id", IsRequired = true)] public string ActorId { get; set; } = "";
    [DataMember(Name = "kind", IsRequired = true)] public CommandKind Kind { get; set; }
    [DataMember(Name = "max_snapshot_wall_age_ms", IsRequired = true)] public int MaxSnapshotWallAgeMs { get; set; }
    [DataMember(Name = "valid_until_sim_s", IsRequired = true)] public double ValidUntilSimulationSeconds { get; set; }
    [DataMember(Name = "navigation_policy", EmitDefaultValue = false)] public NavigationPolicy NavigationPolicy { get; set; }
    [DataMember(Name = "movement_scope", EmitDefaultValue = false)] public MovementScope MovementScope { get; set; }
    // Decode the retired fan-out field so stale clients get a rejection, not a broken link.
    [DataMember(Name = "formation_member_ids", EmitDefaultValue = false)] public string[]? FormationMemberIds { get; set; }
    [DataMember(Name = "waypoints", EmitDefaultValue = false)] public GeoPoint[]? Waypoints { get; set; }
    [DataMember(Name="route_legs",EmitDefaultValue=false)] public NativeRouteLeg[]? RouteLegs {get;set;}
    [DataMember(Name="route_loop",EmitDefaultValue=false)] public bool RouteLoop {get;set;}
    [DataMember(Name="replace_active_leg",EmitDefaultValue=false)] public bool ReplaceActiveLeg {get;set;}
    [DataMember(Name="anchor_leg_id",EmitDefaultValue=false)] public string? AnchorLegId {get;set;}
    [DataMember(Name="placement",EmitDefaultValue=false)] public string? Placement {get;set;}
    [DataMember(Name="formation_roster",EmitDefaultValue=false)] public string[]? FormationRoster {get;set;}
    [DataMember(Name="target_formation_roster",EmitDefaultValue=false)] public string[]? TargetFormationRoster {get;set;}
    [DataMember(Name="formation_station",EmitDefaultValue=false)] public FormationStationOffset? FormationStation {get;set;}
    [DataMember(Name="formation_pattern",EmitDefaultValue=false)] public string? FormationPattern {get;set;}
    [DataMember(Name="formation_spacing",EmitDefaultValue=false)] public string? FormationSpacing {get;set;}
    [DataMember(Name="target_actor_id",EmitDefaultValue=false)] public string? TargetActorId {get;set;}
    [DataMember(Name="relative_waypoint",EmitDefaultValue=false)] public RelativeWaypoint? RelativeWaypoint {get;set;}
    [DataMember(Name="sonobuoy_weapon_id",EmitDefaultValue=false)] public string? SonobuoyWeaponId {get;set;}
    [DataMember(Name = "speed_knots", EmitDefaultValue = false)] public double? SpeedKnots { get; set; }
    [DataMember(Name = "target_task_id", EmitDefaultValue = false)] public string? TargetTaskId { get; set; }
    [DataMember(Name="track_id",EmitDefaultValue=false)] public string? TrackId {get;set;}
    [DataMember(Name="track_ids",EmitDefaultValue=false)] public string[]? TrackIds {get;set;}
    [DataMember(Name="weapon_id",EmitDefaultValue=false)] public string? WeaponId {get;set;}
    [DataMember(Name="rounds",EmitDefaultValue=false)] public int? Rounds {get;set;}
    [DataMember(Name="setting_id",EmitDefaultValue=false)] public string? SettingId {get;set;}
    [DataMember(Name="setting_value",EmitDefaultValue=false)] public string? SettingValue {get;set;}
    [DataMember(Name="aircraft_id",EmitDefaultValue=false)] public string? AircraftId {get;set;}
    [DataMember(Name="loadout_id",EmitDefaultValue=false)] public string? LoadoutId {get;set;}
    [DataMember(Name="aircraft_count",EmitDefaultValue=false)] public int? AircraftCount {get;set;}
    [DataMember(Name="shot_id",EmitDefaultValue=false)] public string? ShotId {get;set;}
    [DataMember(Name="wire_depth_ft",EmitDefaultValue=false)] public double? WireDepthFeet {get;set;}
    [DataMember(Name="wire_speed_index",EmitDefaultValue=false)] public int? WireSpeedIndex {get;set;}
    [DataMember(Name="cut_wire",EmitDefaultValue=false)] public bool? CutWire {get;set;}
    [DataMember(Name="sprint_and_drift",EmitDefaultValue=false)] public bool? SprintAndDrift {get;set;}
    [DataMember(Name="allow_alignment",EmitDefaultValue=false)] public bool? AllowAlignment {get;set;}
    [DataMember(Name="aa_salvo_size",EmitDefaultValue=false)] public string? AaSalvoSize {get;set;}
    [DataMember(Name="fighters_engage_ashm",EmitDefaultValue=false)] public bool? FightersEngageAshm {get;set;}
}

[DataContract]
public sealed class ActionCapability : StrictMessage
{
    [DataMember(Name = "availability", IsRequired = true)] public Availability Availability { get; set; }
    [DataMember(Name = "reason", IsRequired = true)] public CapabilityReason Reason { get; set; }
}

/// <summary>Broker-owned work only, never a native/user task handle or proof of actuator ownership.</summary>
[DataContract]
public sealed class OwnedTaskObservation : StrictMessage
{
    [DataMember(Name = "task_id", IsRequired = true)] public string TaskId { get; set; } = "";
    [DataMember(Name = "kind", IsRequired = true)] public CommandKind Kind { get; set; }
    [DataMember(Name = "state", IsRequired = true)] public OwnedTaskState State { get; set; }
    [DataMember(Name = "last_update_sim_s", IsRequired = true)] public double? LastUpdateSimulationSeconds { get; set; }
    [DataMember(Name = "reason_code", IsRequired = true)] public string ReasonCode { get; set; } = "unverified";
}

[DataContract]
public sealed class OwnUnitObservation : StrictMessage
{
    [DataMember(Name = "actor_id", IsRequired = true)] public string ActorId { get; set; } = "";
    [DataMember(Name = "kind", IsRequired = true)] public UnitKind Kind { get; set; }
    [DataMember(Name = "identity", EmitDefaultValue = false)] public OwnUnitIdentity? Identity {get;set;}
    [DataMember(Name="surface_weapons",EmitDefaultValue=false)] public SurfaceWeapons? SurfaceWeapons {get;set;}
    [DataMember(Name="engage_estimate",EmitDefaultValue=false)] public ActionCapability? EngageEstimate {get;set;}
    [DataMember(Name="engage_contact",EmitDefaultValue=false)] public ActionCapability? EngageContact {get;set;}
    [DataMember(Name="air_defense_busy",EmitDefaultValue=false)] public bool? AirDefenseBusy {get;set;}
    [DataMember(Name="resolved_auto_engagement",EmitDefaultValue=false)] public NativeAutoEngagementDoctrine? ResolvedAutoEngagement {get;set;}
    [DataMember(Name="native_engagements",EmitDefaultValue=false)] public NativeEngagementObservation[]? NativeEngagements {get;set;}
    [DataMember(Name="native_engagements_truncated",EmitDefaultValue=false)] public bool NativeEngagementsTruncated {get;set;}
    [DataMember(Name="radio_identify",EmitDefaultValue=false)] public ActionCapability? RadioIdentify {get;set;}
    [DataMember(Name="platform_controls",EmitDefaultValue=false)] public PlatformControls? PlatformControls {get;set;}
    [DataMember(Name="tactical_state",EmitDefaultValue=false)] public UnitTacticalState? TacticalState {get;set;}
    [DataMember(Name="electronic_warfare",EmitDefaultValue=false)] public ElectronicWarfareObservation? ElectronicWarfare {get;set;}
    [DataMember(Name="native_route",EmitDefaultValue=false)] public NativeRouteLeg[]? NativeRoute {get;set;}
    [DataMember(Name="native_route_loop",EmitDefaultValue=false)] public bool NativeRouteLoop {get;set;}
    [DataMember(Name="waypoint_queue",EmitDefaultValue=false)] public QueuedWaypoint[]? WaypointQueue {get;set;}
    [DataMember(Name="native_waypoint_sensors",EmitDefaultValue=false)] public string[]? NativeWaypointSensors {get;set;}
    [DataMember(Name="player_controlled",EmitDefaultValue=false)] public bool PlayerControlled {get;set;}
    [DataMember(Name="formation_details",EmitDefaultValue=false)] public FormationDetails? FormationDetails {get;set;}
    [DataMember(Name = "position", EmitDefaultValue = false)] public GeoPoint? Position { get; set; }
    // Magnitude of the signed native unit velocity; absent if unavailable.
    [DataMember(Name = "speed_knots", EmitDefaultValue = false)] public double? SpeedKnots { get; set; }
    [DataMember(Name = "movement_owner", IsRequired = true)] public MovementOwner MovementOwner { get; set; }
    [DataMember(Name = "formation_control", IsRequired = true)] public FormationControl FormationControl { get; set; }
    [DataMember(Name = "movement_owner_reason_code", IsRequired = true)] public string MovementOwnerReasonCode { get; set; } = "unverified";
    [DataMember(Name = "navigation", IsRequired = true)] public ActionCapability Navigation { get; set; } = new ActionCapability();
    [DataMember(Name = "maximum_waypoints", IsRequired = true)] public int MaximumWaypoints { get; set; }
    [DataMember(Name = "speed", IsRequired = true)] public ActionCapability Speed { get; set; } = new ActionCapability();
    [DataMember(Name = "maximum_speed_knots", IsRequired = true)] public double? MaximumSpeedKnots { get; set; }
    [DataMember(Name = "exclusive_navigation_handoff", IsRequired = true)] public ActionCapability ExclusiveNavigationHandoff { get; set; } = new ActionCapability();
    [DataMember(Name = "cancel_own_task", IsRequired = true)] public ActionCapability CancelOwnTask { get; set; } = new ActionCapability();
    [DataMember(Name = "owned_tasks_known", IsRequired = true)] public bool OwnedTasksKnown { get; set; }
    [DataMember(Name = "owned_tasks", IsRequired = true)] public OwnedTaskObservation[] OwnedTasks { get; set; } = Array.Empty<OwnedTaskObservation>();
    public OwnUnitObservation ShallowCopy()=>(OwnUnitObservation)MemberwiseClone();
}

[DataContract]
public sealed class NativeSetting : StrictMessage
{
    [DataMember(Name = "code", IsRequired = true)] public string Code { get; set; } = "";
    [DataMember(Name = "known", IsRequired = true)] public bool Known { get; set; }
    [DataMember(Name = "value", EmitDefaultValue = false)] public string? Value { get; set; }
}

[DataContract]
public sealed class AutomaticBehavior : StrictMessage
{
    [DataMember(Name = "code", IsRequired = true)] public string Code { get; set; } = "";
    [DataMember(Name = "kind", IsRequired = true)] public UnitKind Kind { get; set; }
    [DataMember(Name = "availability", IsRequired = true)] public Availability Availability { get; set; }
    [DataMember(Name = "reason", IsRequired = true)] public CapabilityReason Reason { get; set; }
    [DataMember(Name = "source", IsRequired = true)] public BehaviorSource Source { get; set; }
    [DataMember(Name = "observed", IsRequired = true)] public bool Observed { get; set; }
}

/// <summary>Trusted immutable handshake/cached declaration, not a model-controllable setting request.</summary>
[DataContract]
public sealed class ExecutionProfileDeclaration : StrictMessage
{
    [DataMember(Name = "schema_version", IsRequired = true)] public int SchemaVersion { get; set; }
    [DataMember(Name = "profile_id", IsRequired = true)] public string ProfileId { get; set; } = "";
    [DataMember(Name = "game_assembly_sha256", IsRequired = true)] public string GameAssemblySha256 { get; set; } = "";
    [DataMember(Name = "controlled_side_id", IsRequired = true)] public string ControlledSideId { get; set; } = "";
    [DataMember(Name = "role", IsRequired = true)] public ControlRole Role { get; set; }
    [DataMember(Name = "scope", IsRequired = true)] public ExecutionScope Scope { get; set; }
    [DataMember(Name = "native_settings", IsRequired = true)] public NativeSetting[] NativeSettings { get; set; } = Array.Empty<NativeSetting>();
    [DataMember(Name = "automatic_behaviors", IsRequired = true)] public AutomaticBehavior[] AutomaticBehaviors { get; set; } = Array.Empty<AutomaticBehavior>();
}

[DataContract]
public sealed class ContactClassification : StrictMessage
{
    // Display-level assessment, NOT a native asset/class ID, true type, species or allegiance.
    [DataMember(Name = "label", IsRequired = true)] public string Label { get; set; } = "";
    [DataMember(Name = "basis", IsRequired = true)] public ClassificationBasis Basis { get; set; }
    [DataMember(Name = "detail_label", EmitDefaultValue = false)] public string? DetailLabel {get;set;}
    // Internal join from the released plot class's unique public Default definition.
    // Not serialized, and never obtained from the underlying contact object or actual fit.
    [IgnoreDataMember] public string? CatalogKey {get;set;}
    [DataMember(Name="possible_weapon_ranges",EmitDefaultValue=false)] public ReferenceReach[]? PossibleWeaponRanges {get;set;}
}

[DataContract]
public sealed class ReferenceReach : StrictMessage
{
    [DataMember(Name="weapon_name",IsRequired=true)] public string WeaponName {get;set;}="";
    [DataMember(Name="target_role",IsRequired=true)] public string TargetRole {get;set;}="";
    [DataMember(Name="range_nmi",IsRequired=true)] public double RangeNmi {get;set;}
}

[DataContract]
public sealed class ContactDetection : StrictMessage
{
    [DataMember(Name="observer_actor_id",EmitDefaultValue=false)] public string? ObserverActorId {get;set;}
    [DataMember(Name="observer_label",EmitDefaultValue=false)] public string? ObserverLabel {get;set;}
    [DataMember(Name="sensor_label",IsRequired=true)] public string SensorLabel {get;set;}="";
    [DataMember(Name="age_sim_s",IsRequired=true)] public double? AgeSimulationSeconds {get;set;}
    [DataMember(Name="source",EmitDefaultValue=false)] public string? Source {get;set;}
}

[DataContract]
public sealed class ContactSignature : StrictMessage
{
    [DataMember(Name="key",IsRequired=true)] public string Key {get;set;}="";
    [DataMember(Name="category",IsRequired=true)] public string Category {get;set;}="";
    [DataMember(Name="label",EmitDefaultValue=false)] public string? Label {get;set;}
}

[DataContract]
public sealed class ContactDetails : StrictMessage
{
    [DataMember(Name="track_state",IsRequired=true)] public ContactTrackState TrackState {get;set;}
    [DataMember(Name="identification",IsRequired=true)] public ContactIdentification Identification {get;set;}
    [DataMember(Name="signal_strength_db",EmitDefaultValue=false)] public double? SignalStrengthDecibels {get;set;}
    [DataMember(Name="esm_signal_watts",EmitDefaultValue=false)] public double? EsmSignalWatts {get;set;}
    [DataMember(Name="detections",IsRequired=true)] public ContactDetection[] Detections {get;set;}=Array.Empty<ContactDetection>();
    [DataMember(Name="detections_known",IsRequired=true)] public bool DetectionsKnown {get;set;}
    [DataMember(Name="detections_truncated",EmitDefaultValue=false)] public bool DetectionsTruncated {get;set;}
    [DataMember(Name="detections_scan_limited",EmitDefaultValue=false)] public bool DetectionsScanLimited {get;set;}
    [DataMember(Name="detected_signatures",EmitDefaultValue=false)] public ContactSignature[]? DetectedSignatures {get;set;}
    [DataMember(Name="detected_signatures_truncated",EmitDefaultValue=false)] public bool DetectedSignaturesTruncated {get;set;}
    [DataMember(Name="reported_type",EmitDefaultValue=false)] public string? ReportedType {get;set;}
    [DataMember(Name="radar_echo_size",EmitDefaultValue=false)] public string? RadarEchoSize {get;set;}
    [DataMember(Name="reported_height_ft",EmitDefaultValue=false)] public double? ReportedHeightFeet {get;set;}
    [DataMember(Name="hail_attempted",EmitDefaultValue=false)] public bool HailAttempted {get;set;}
}

[DataContract]
public sealed class ContactUncertaintyEllipse : StrictMessage
{
    [DataMember(Name="semi_major_nmi",IsRequired=true)] public double SemiMajorNauticalMiles {get;set;}
    [DataMember(Name="semi_minor_nmi",IsRequired=true)] public double SemiMinorNauticalMiles {get;set;}
    [DataMember(Name="major_axis_true_deg",IsRequired=true)] public double MajorAxisTrueDegrees {get;set;}
    [DataMember(Name="confidence_probability",IsRequired=true)] public double? ConfidenceProbability {get;set;}
}

[DataContract]
public sealed class ContactBearingSector : StrictMessage
{
    [DataMember(Name="origin_estimate",IsRequired=true)] public GeoPoint OriginEstimate {get;set;}=new GeoPoint();
    [DataMember(Name="bearing_true_deg",IsRequired=true)] public double BearingTrueDegrees {get;set;}
    [DataMember(Name="half_width_deg",IsRequired=true)] public double HalfWidthDegrees {get;set;}
    // Display extent is not an observed range to the target.
    [DataMember(Name="display_range_nmi",IsRequired=true)] public double? DisplayRangeNauticalMiles {get;set;}
}

[DataContract]
public sealed class ContactReportedMotion : StrictMessage
{
    [DataMember(Name="source",IsRequired=true)] public string Source {get;set;}="local_detected_velocity";
    // Native horizontal X/Z units per simulated second, NOT true east/north under every map projection.
    [DataMember(Name="velocity_native_xz",IsRequired=true)] public double[] VelocityNativeXZ {get;set;}=Array.Empty<double>();
    // Preserve native Vector3 packing/units; do not manufacture a speed/course confidence interval.
    [DataMember(Name="covariance_native",IsRequired=true)] public double[] CovarianceNative {get;set;}=Array.Empty<double>();
    [DataMember(Name="speed_knots",IsRequired=true)] public double SpeedKnots {get;set;}
    [DataMember(Name="state_epoch_source",IsRequired=true)] public string StateEpochSource {get;set;}="";
    [DataMember(Name="state_age_sim_s",IsRequired=true)] public double StateAgeSimulationSeconds {get;set;}
    [DataMember(Name="state_max_age_sim_s",IsRequired=true)] public double StateMaximumAgeSimulationSeconds {get;set;}
}

[DataContract]
public sealed class SharedPositionReport : StrictMessage
{
    [DataMember(Name="position_estimate",IsRequired=true)] public GeoPoint PositionEstimate {get;set;}=new GeoPoint();
    [DataMember(Name="age_sim_s",IsRequired=true)] public double AgeSimulationSeconds {get;set;}
    [DataMember(Name="position_std_dev_native",EmitDefaultValue=false)] public double[]? PositionStdDevNative {get;set;}
}

[DataContract]
public sealed class ContactObservation : StrictMessage
{
    // This is a controlled-side plot handle, never an underlying true-object ID.
    [DataMember(Name = "track_id", IsRequired = true)] public string TrackId { get; set; } = "";
    [DataMember(Name = "age_sim_s", IsRequired = true)] public double? AgeSimulationSeconds { get; set; }
    [DataMember(Name = "affiliation", IsRequired = true)] public ContactAffiliation Affiliation { get; set; }
    [DataMember(Name = "affiliation_basis", IsRequired = true)] public AffiliationBasis AffiliationBasis { get; set; }
    [DataMember(Name = "location_kind", IsRequired = true)] public ContactLocationKind LocationKind { get; set; }
    [DataMember(Name = "position_estimate", EmitDefaultValue = false)] public GeoPoint? PositionEstimate { get; set; }
    [DataMember(Name = "uncertainty_radius_nmi", EmitDefaultValue = false)] public double? UncertaintyRadiusNauticalMiles { get; set; }
    [DataMember(Name = "bearing_deg", EmitDefaultValue = false)] public double? BearingDegrees { get; set; }
    [DataMember(Name = "bearing_from_actor_id", EmitDefaultValue = false)] public string? BearingFromActorId { get; set; }
    [DataMember(Name = "classification", EmitDefaultValue = false)] public ContactClassification? Classification { get; set; }
    [DataMember(Name="details",EmitDefaultValue=false)] public ContactDetails? Details {get;set;}
    [DataMember(Name="electronic_warfare",EmitDefaultValue=false)] public ElectronicWarfareObservation? ElectronicWarfare {get;set;}
    [DataMember(Name="uncertainty_ellipse",EmitDefaultValue=false)] public ContactUncertaintyEllipse? UncertaintyEllipse {get;set;}
    [DataMember(Name="bearing_sector",EmitDefaultValue=false)] public ContactBearingSector? BearingSector {get;set;}
    [DataMember(Name="reported_motion",EmitDefaultValue=false)] public ContactReportedMotion? ReportedMotion {get;set;}
    [DataMember(Name="shared_position_report",EmitDefaultValue=false)] public SharedPositionReport? SharedPositionReport {get;set;}
}

[DataContract]
public sealed class ElectronicWarfareObservation : StrictMessage
{
    public const int MaximumBearings = 8;
    [DataMember(Name="jammed",EmitDefaultValue=false)] public bool? Jammed {get;set;}
    [DataMember(Name="jam_bearings_true_deg",EmitDefaultValue=false)] public double[]? JamBearingsTrueDegrees {get;set;}
    [DataMember(Name="jam_bearings_observed_sim_s",EmitDefaultValue=false)] public double? JamBearingsObservedSimulationSeconds {get;set;}
    [DataMember(Name="jamming_observed_sim_s",EmitDefaultValue=false)] public double? JammingObservedSimulationSeconds {get;set;}
}

[DataContract]
public sealed class MissionClock : StrictMessage
{
    [DataMember(Name="zulu_at_zero_s",IsRequired=true)] public long ZuluAtZeroSeconds {get;set;}
    [DataMember(Name="local_offset_hours",EmitDefaultValue=false)] public int? LocalOffsetHours {get;set;}
}

[DataContract]
public sealed class ObservationEnvelope : StampedMessage
{
    [DataMember(Name = "snapshot_sequence", IsRequired = true)] public long SnapshotSequence { get; set; }
    [DataMember(Name = "simulation_s", IsRequired = true)] public double SimulationSeconds { get; set; }
    [DataMember(Name = "simulation_rate", IsRequired = true)] public double SimulationRate { get; set; }
    [DataMember(Name="mission_clock",EmitDefaultValue=false)] public MissionClock? MissionClock {get;set;}
    [DataMember(Name = "lane", IsRequired = true)] public ObservationLane Lane { get; set; }
    [DataMember(Name = "own_units", IsRequired = true)] public OwnUnitObservation[] OwnUnits { get; set; } = Array.Empty<OwnUnitObservation>();
    [DataMember(Name = "contacts", IsRequired = true)] public ContactObservation[] Contacts { get; set; } = Array.Empty<ContactObservation>();
    [DataMember(Name="player_objectives",EmitDefaultValue=false)] public PlayerObjectives? PlayerObjectives {get;set;}
    [DataMember(Name="mission_briefing",EmitDefaultValue=false)] public MissionBriefing? MissionBriefing {get;set;}
    [DataMember(Name="mission_areas",EmitDefaultValue=false)] public MissionAreas? MissionAreas {get;set;}
    [DataMember(Name="map_annotations",EmitDefaultValue=false)] public MapAnnotations? MapAnnotations {get;set;}
    [DataMember(Name="map_annotations_unchanged",EmitDefaultValue=false)] public bool MapAnnotationsUnchanged {get;set;}
    [DataMember(Name="mission_reports",EmitDefaultValue=false)] public MissionReport[]? MissionReports {get;set;}
    [DataMember(Name="own_weapons_in_flight",EmitDefaultValue=false)] public OwnWeaponInFlight[]? OwnWeaponsInFlight {get;set;}
    [DataMember(Name="battlefield_events",EmitDefaultValue=false)] public BattlefieldEvent[]? BattlefieldEvents {get;set;}
    [DataMember(Name="battlefield_events_degraded",EmitDefaultValue=false)] public bool BattlefieldEventsDegraded {get;set;}
    public ObservationEnvelope ShallowCopy()=>(ObservationEnvelope)MemberwiseClone();
}

[DataContract]
public sealed class ObservationInvalidation : StampedMessage
{
    [DataMember(Name = "last_snapshot_sequence", IsRequired = true)] public long LastSnapshotSequence {get;set;}
    [DataMember(Name = "reason_code", IsRequired = true)] public string ReasonCode {get;set;} = "";
}

[DataContract]
public sealed class RadioIdentificationResult : StrictMessage
{
    [DataMember(Name="track_id",IsRequired=true)] public string TrackId {get;set;}="";
    [DataMember(Name="outcome",IsRequired=true)] public RadioIdentificationOutcome Outcome {get;set;}
    [DataMember(Name="affiliation",EmitDefaultValue=false)] public ContactAffiliation? Affiliation {get;set;}
    [DataMember(Name="identification",EmitDefaultValue=false)] public ContactIdentification? Identification {get;set;}
    [DataMember(Name="classification",EmitDefaultValue=false)] public ContactClassification? Classification {get;set;}
}

[DataContract]
public sealed class RouteLandIntersection : StrictMessage
{
    [DataMember(Name="leg_number",IsRequired=true)] public int LegNumber {get;set;}
    [DataMember(Name="point",IsRequired=true)] public GeoPoint Point {get;set;}=new GeoPoint();
}

[DataContract]
public sealed class RouteAdmissionFailure : StrictMessage
{
    [DataMember(Name="leg_number",IsRequired=true)] public int LegNumber {get;set;}
    [DataMember(Name="detail",IsRequired=true)] public string Detail {get;set;}="";
}

[DataContract]
public sealed class CommandFeedback : StampedMessage
{
    [DataMember(Name = "command_id", IsRequired = true)] public string CommandId { get; set; } = "";
    [DataMember(Name = "actor_id", IsRequired = true)] public string ActorId { get; set; } = "";
    [DataMember(Name = "task_id", EmitDefaultValue = false)] public string? TaskId { get; set; }
    // The native call returned without a tracked task; its effects still come from observation.
    [DataMember(Name = "command_only_completion", EmitDefaultValue = false)] public bool CommandOnlyCompletion { get; set; }
    [DataMember(Name="radio_identification",EmitDefaultValue=false)] public RadioIdentificationResult? RadioIdentification {get;set;}
    [DataMember(Name="radio_identifications",EmitDefaultValue=false)] public RadioIdentificationResult[]? RadioIdentifications {get;set;}
    [DataMember(Name="route_land_intersection",EmitDefaultValue=false)] public RouteLandIntersection? RouteLandIntersection {get;set;}
    [DataMember(Name="route_admission_failure",EmitDefaultValue=false)] public RouteAdmissionFailure? RouteAdmissionFailure {get;set;}
    [DataMember(Name="waypoint_queue",EmitDefaultValue=false)] public QueuedWaypoint[]? WaypointQueue {get;set;}
    [DataMember(Name="formation_route_effects",EmitDefaultValue=false)] public FormationRouteEffect[]? FormationRouteEffects {get;set;}
    [DataMember(Name = "stage", IsRequired = true)] public FeedbackStage Stage { get; set; }
    [DataMember(Name = "movement_owner", IsRequired = true)] public MovementOwner MovementOwner { get; set; }
    [DataMember(Name = "simulation_s", IsRequired = true)] public double SimulationSeconds { get; set; }
    [DataMember(Name = "reason_code", IsRequired = true)] public string ReasonCode { get; set; } = "";
    [DataMember(Name = "interruption_check", EmitDefaultValue = false)] public string? InterruptionCheck { get; set; }
}
