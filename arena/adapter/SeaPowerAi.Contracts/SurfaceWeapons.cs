using System;
using System.Runtime.Serialization;

namespace SeaPowerAi.Contracts;

[DataContract]
public sealed class SurfaceWeapon : StrictMessage
{
    [IgnoreDataMember] public string? AmmunitionCode {get;set;}
    [DataMember(Name="weapon_id",IsRequired=true)] public string WeaponId {get;set;}="";
    [DataMember(Name="label",IsRequired=true)] public string? Label {get;set;}
    [DataMember(Name="available_rounds",IsRequired=true)] public int? AvailableRounds {get;set;}
    [DataMember(Name="also_air_defense",EmitDefaultValue=false)] public bool AlsoAirDefense {get;set;}
    [DataMember(Name="gun_window_sim_s",EmitDefaultValue=false)] public int GunWindowSeconds {get;set;}
    [DataMember(Name="weapon_type",EmitDefaultValue=false)] public string? WeaponType {get;set;}
    [DataMember(Name="target_roles",EmitDefaultValue=false)] public string? TargetRoles {get;set;}
    [DataMember(Name="accepts_point",EmitDefaultValue=false)] public bool AcceptsPoint {get;set;}
    [DataMember(Name="ready_to_launch",EmitDefaultValue=false)] public bool? ReadyToLaunch {get;set;}
    [DataMember(Name="reference_range_nmi",EmitDefaultValue=false)] public double? ReferenceRangeNmi {get;set;}
    [DataMember(Name="reference_aa_range_nmi",EmitDefaultValue=false)] public double? ReferenceAaRangeNmi {get;set;}
}

/// <summary>Supported owned surface engagement entries only, not a complete loadout.</summary>
[DataContract]
public sealed class SurfaceWeapons : StrictMessage
{
    [DataMember(Name="known",IsRequired=true)] public bool Known {get;set;}
    [DataMember(Name="reason_code",IsRequired=true)] public string ReasonCode {get;set;}="not_captured";
    [DataMember(Name="remaining_request_budget",IsRequired=true)] public int RemainingRequestBudget {get;set;}
    [DataMember(Name="entries",IsRequired=true)] public SurfaceWeapon[] Entries {get;set;}=Array.Empty<SurfaceWeapon>();
}

[DataContract]
public sealed class PlatformSetting : StrictMessage
{
    [DataMember(Name="setting_id",IsRequired=true)] public string SettingId {get;set;}="";
    [DataMember(Name="label",IsRequired=true)] public string Label {get;set;}="";
    [DataMember(Name="value",IsRequired=true)] public string Value {get;set;}="";
    [DataMember(Name="choices",IsRequired=true)] public string[] Choices {get;set;}=Array.Empty<string>();
    [DataMember(Name="powered",EmitDefaultValue=false)] public bool? Powered {get;set;}
    [DataMember(Name="minimum_deploy_knots",EmitDefaultValue=false)] public double? MinimumDeployKnots {get;set;}
    [DataMember(Name="maximum_deploy_knots",EmitDefaultValue=false)] public double? MaximumDeployKnots {get;set;}
    [DataMember(Name="maximum_depth_ft",EmitDefaultValue=false)] public double? MaximumDepthFeet {get;set;}
    [DataMember(Name="covered_by_sensor_group",EmitDefaultValue=false)] public bool CoveredBySensorGroup {get;set;}
}

[DataContract]
public sealed class PlatformControls : StrictMessage
{
    [DataMember(Name="command_speed_knots",IsRequired=true)] public double? CommandSpeedKnots {get;set;}
    [DataMember(Name="settings",IsRequired=true)] public PlatformSetting[] Settings {get;set;}=Array.Empty<PlatformSetting>();
    [DataMember(Name="activity",EmitDefaultValue=false)] public string? Activity {get;set;}
    [DataMember(Name="waypoints",EmitDefaultValue=false)] public GeoPoint[]? Waypoints {get;set;}
    [DataMember(Name="route_from_queue",EmitDefaultValue=false)] public bool RouteFromQueue {get;set;}
    [DataMember(Name="active_waypoint",EmitDefaultValue=false)] public GeoPoint? ActiveWaypoint {get;set;}
    [DataMember(Name="can_visual_identify",EmitDefaultValue=false)] public bool CanVisualIdentify {get;set;}
    [DataMember(Name="can_jam",EmitDefaultValue=false)] public bool CanJam {get;set;}
    [DataMember(Name="can_cancel_action",EmitDefaultValue=false)] public bool CanCancelAction {get;set;}
    [DataMember(Name="jamming_active",EmitDefaultValue=false)] public bool JammingActive {get;set;}
    [DataMember(Name="jamming_track_ids",EmitDefaultValue=false)] public string[]? JammingTrackIds {get;set;}
    [DataMember(Name="jamming_point",EmitDefaultValue=false)] public bool JammingPoint {get;set;}
    [DataMember(Name="visual_identify_active",EmitDefaultValue=false)] public bool VisualIdentifyActive {get;set;}
    [DataMember(Name="visual_identify_track_id",EmitDefaultValue=false)] public string? VisualIdentifyTrackId {get;set;}
}
