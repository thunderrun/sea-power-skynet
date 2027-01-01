using System.Runtime.Serialization;

namespace SeaPowerAi.Contracts;

/// <summary>Current owned-unit labels, not command handles or contact identification evidence.</summary>
[DataContract]
public sealed class OwnUnitIdentity : StrictMessage
{
    [DataMember(Name="display_name",IsRequired=true)] public string? DisplayName {get;set;}
    [DataMember(Name="class_label",IsRequired=true)] public string? ClassLabel {get;set;}
}
