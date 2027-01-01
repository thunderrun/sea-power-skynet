using System;
using System.Runtime.Serialization;

namespace SeaPowerAi.Contracts;

[DataContract]
public sealed class MapAnnotation : StrictMessage
{
    public const int MaximumEntries=64;
    public const int MaximumPoints=64;
    [DataMember(Name="annotation_id",IsRequired=true)] public string AnnotationId {get;set;}="";
    // label | circle | oval | rectangle | polygon | line | point | patrol_zone
    [DataMember(Name="kind",IsRequired=true)] public string Kind {get;set;}="";
    // authored_symbol | authored_zone | map_point | patrol_zone
    [DataMember(Name="source",IsRequired=true)] public string Source {get;set;}="";
    [DataMember(Name="label",EmitDefaultValue=false)] public string? Label {get;set;}
    [DataMember(Name="color",EmitDefaultValue=false)] public string? Color {get;set;}
    [DataMember(Name="zone_type",EmitDefaultValue=false)] public string? ZoneType {get;set;}
    [DataMember(Name="center",EmitDefaultValue=false)] public GeoPoint? Center {get;set;}
    [DataMember(Name="radius_nmi",EmitDefaultValue=false)] public double? RadiusNauticalMiles {get;set;}
    [DataMember(Name="radius_x_nmi",EmitDefaultValue=false)] public double? RadiusXNauticalMiles {get;set;}
    [DataMember(Name="radius_z_nmi",EmitDefaultValue=false)] public double? RadiusZNauticalMiles {get;set;}
    [DataMember(Name="width_nmi",EmitDefaultValue=false)] public double? WidthNauticalMiles {get;set;}
    [DataMember(Name="height_nmi",EmitDefaultValue=false)] public double? HeightNauticalMiles {get;set;}
    [DataMember(Name="bearing_deg",EmitDefaultValue=false)] public double? BearingDegrees {get;set;}
    [DataMember(Name="points",EmitDefaultValue=false)] public GeoPoint[]? Points {get;set;}
    [DataMember(Name="altitude_ft",EmitDefaultValue=false)] public double? AltitudeFeet {get;set;}
    [DataMember(Name="moving",EmitDefaultValue=false)] public bool Moving {get;set;}
}

[DataContract]
public sealed class MapAnnotations : StrictMessage
{
    [DataMember(Name="known",IsRequired=true)] public bool Known {get;set;}
    [DataMember(Name="reason_code",IsRequired=true)] public string ReasonCode {get;set;}="not_captured";
    [DataMember(Name="entries",IsRequired=true)] public MapAnnotation[] Entries {get;set;}=Array.Empty<MapAnnotation>();
}
