using System.Runtime.Serialization;

namespace SeaPowerAi.Contracts;

[DataContract]
public sealed class FormationStationOffset : StrictMessage
{
    [DataMember(Name="bearing_deg",IsRequired=true)] public double BearingDegrees {get;set;}
    [DataMember(Name="distance_nmi",IsRequired=true)] public double DistanceNauticalMiles {get;set;}
    [DataMember(Name="bearing_frame",IsRequired=true)] public string BearingFrame {get;set;}="";
}

[DataContract]
public sealed class FormationDetails : StrictMessage
{
    [DataMember(Name="station",EmitDefaultValue=false)] public FormationStationOffset? Station {get;set;}
    [DataMember(Name="station_height_offset_ft",EmitDefaultValue=false)] public double? StationHeightOffsetFeet {get;set;}
    [DataMember(Name="pattern",EmitDefaultValue=false)] public string? Pattern {get;set;}
    [DataMember(Name="spacing_nmi",EmitDefaultValue=false)] public double? SpacingNauticalMiles {get;set;}
    [DataMember(Name="can_change_station",EmitDefaultValue=false)] public bool CanChangeStation {get;set;}
    [DataMember(Name="can_reform",EmitDefaultValue=false)] public bool CanReform {get;set;}
}

[DataContract]
public sealed class FormationRouteEffect : StrictMessage
{
    [DataMember(Name="actor_id",IsRequired=true)] public string ActorId {get;set;}="";
    [DataMember(Name="removed_waypoints",EmitDefaultValue=false)] public int? RemovedWaypoints {get;set;}
    [DataMember(Name="displaced_route_id",EmitDefaultValue=false)] public string? DisplacedRouteId {get;set;}
}
