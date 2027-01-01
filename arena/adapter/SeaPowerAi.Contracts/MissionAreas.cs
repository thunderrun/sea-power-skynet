using System;
using System.Runtime.Serialization;

namespace SeaPowerAi.Contracts;

[DataContract]
public sealed class MissionArea : StrictMessage
{
    [DataMember(Name="area_id",IsRequired=true)] public string AreaId {get;set;}="";
    [DataMember(Name="label",EmitDefaultValue=false)] public string? Label {get;set;}
    // Published map geometry, not an objective entry or completion test.
    [DataMember(Name="center",IsRequired=true)] public GeoPoint Center {get;set;}=new GeoPoint();
    [DataMember(Name="radius_nmi",EmitDefaultValue=false)] public double? RadiusNauticalMiles {get;set;}
    [DataMember(Name="moving",IsRequired=true)] public bool Moving {get;set;}
    [DataMember(Name="completed",IsRequired=true)] public bool Completed {get;set;}
}

[DataContract]
public sealed class MissionAreas : StrictMessage
{
    [DataMember(Name="known",IsRequired=true)] public bool Known {get;set;}
    [DataMember(Name="reason_code",IsRequired=true)] public string ReasonCode {get;set;}="not_captured";
    [DataMember(Name="entries",IsRequired=true)] public MissionArea[] Entries {get;set;}=Array.Empty<MissionArea>();
}
