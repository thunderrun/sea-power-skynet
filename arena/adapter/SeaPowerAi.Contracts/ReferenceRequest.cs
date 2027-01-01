using System.Runtime.Serialization;

namespace SeaPowerAi.Contracts;

[DataContract]
public sealed class ReferenceRequest : StrictMessage
{
    [DataMember(Name="request_id",IsRequired=true)] public string RequestId {get;set;}="";
    [DataMember(Name="reference_id",EmitDefaultValue=false)] public string? ReferenceId {get;set;}
    [DataMember(Name="name",EmitDefaultValue=false)] public string? Name {get;set;}
    [DataMember(Name="kind",EmitDefaultValue=false)] public string? Kind {get;set;}
    [DataMember(Name="section",EmitDefaultValue=false)] public string? Section {get;set;}
    [DataMember(Name="terrain_center",EmitDefaultValue=false)] public GeoPoint? TerrainCenter {get;set;}
    [DataMember(Name="terrain_spacing_nmi",EmitDefaultValue=false)] public double? TerrainSpacingNmi {get;set;}
    [DataMember(Name="scene_generation",EmitDefaultValue=false)] public long? SceneGeneration {get;set;}
    [DataMember(Name="range_actor_id",EmitDefaultValue=false)] public string? RangeActorId {get;set;}
    [DataMember(Name="range_weapon_id",EmitDefaultValue=false)] public string? RangeWeaponId {get;set;}
    [DataMember(Name="range_track_id",EmitDefaultValue=false)] public string? RangeTrackId {get;set;}
}
