using System;
using System.Runtime.Serialization;

namespace SeaPowerAi.Contracts;

public enum PlayerObjectiveState {Unknown=0,Active=1,Completed=2,Failed=3,Cancelled=4}

[DataContract]
public sealed class PlayerObjective : StrictMessage
{
    [DataMember(Name="objective_id",IsRequired=true)] public string ObjectiveId {get;set;}="";
    // Chunks concatenate exactly; not native asset/trigger IDs or a truncated caption.
    [DataMember(Name="text_chunks",IsRequired=true)] public string[] TextChunks {get;set;}=Array.Empty<string>();
    [DataMember(Name="state",IsRequired=true)] public PlayerObjectiveState State {get;set;}
}

[DataContract]
public sealed class PlayerObjectives : StrictMessage
{
    [DataMember(Name="known",IsRequired=true)] public bool Known {get;set;}
    [DataMember(Name="reason_code",IsRequired=true)] public string ReasonCode {get;set;}="not_captured";
    [DataMember(Name="entries",IsRequired=true)] public PlayerObjective[] Entries {get;set;}=Array.Empty<PlayerObjective>();
}
