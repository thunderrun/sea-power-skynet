using System.Runtime.Serialization;

namespace SeaPowerAi.Contracts;

[DataContract]
public sealed class CommanderPrompt : StrictMessage
{
    public const int MaximumTextLength=1200;
    [DataMember(Name="session_id",IsRequired=true)] public string? SessionId {get;set;}
    [DataMember(Name="scene_generation",IsRequired=true)] public long SceneGeneration {get;set;}
    [DataMember(Name="play_epoch",IsRequired=true)] public long PlayEpoch {get;set;}
    [DataMember(Name="request_id",IsRequired=true)] public string? RequestId {get;set;}
    [DataMember(Name="text",IsRequired=true)] public string? Text {get;set;}
}

/// <summary>Composer readiness, or the admission outcome for a single request.</summary>
[DataContract]
public sealed class CommanderPromptStatus : StrictMessage
{
    [DataMember(Name="session_id",IsRequired=true)] public string? SessionId {get;set;}
    [DataMember(Name="scene_generation",IsRequired=true)] public long SceneGeneration {get;set;}
    [DataMember(Name="play_epoch",IsRequired=true)] public long PlayEpoch {get;set;}
    [DataMember(Name="request_id",EmitDefaultValue=false)] public string? RequestId {get;set;}
    [DataMember(Name="time",EmitDefaultValue=false)] public string? Time {get;set;}
    [DataMember(Name="reason",EmitDefaultValue=false)] public string? Reason {get;set;}
    [DataMember(Name="new_request",EmitDefaultValue=false)] public bool NewRequest {get;set;}

    public bool Matches(CommanderPrompt prompt)=>SessionId==prompt.SessionId&&SceneGeneration==prompt.SceneGeneration&&PlayEpoch==prompt.PlayEpoch;
}
