using System.Runtime.Serialization;

namespace SeaPowerAi.Contracts;

/// <summary>Player-side presentation only, stamped with the active observation's link and scene.</summary>
[DataContract]
public sealed class CommanderReport : StrictMessage
{
    public const int MaximumTextLength=1200;
    [DataMember(Name="session_id",IsRequired=true)] public string? SessionId {get;set;}
    [DataMember(Name="scene_generation",IsRequired=true)] public long SceneGeneration {get;set;}
    [DataMember(Name="time",IsRequired=true)] public string? Time {get;set;}
    [DataMember(Name="sender",IsRequired=true)] public string? Sender {get;set;}
    [DataMember(Name="sender_color",IsRequired=true)] public int SenderColor {get;set;}
    [DataMember(Name="recipient",EmitDefaultValue=false)] public string? Recipient {get;set;}
    [DataMember(Name="recipient_color",EmitDefaultValue=false)] public int? RecipientColor {get;set;}
    [DataMember(Name="text",IsRequired=true)] public string? Text {get;set;}
}
