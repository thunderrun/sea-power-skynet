using System;
using System.Runtime.Serialization;

namespace SeaPowerAi.Contracts;

/// <summary>Controlled-side mission text and optional stock-relative published text pane references.</summary>
[DataContract]
public sealed class MissionBriefing : StrictMessage
{
    [DataMember(Name="known",IsRequired=true)] public bool Known {get;set;}
    [DataMember(Name="source",IsRequired=true)] public string Source {get;set;}="native_side_cache";
    [DataMember(Name="reason_code",IsRequired=true)] public string ReasonCode {get;set;}="not_captured";
    [DataMember(Name="text_chunks",IsRequired=true)] public string[] TextChunks {get;set;}=Array.Empty<string>();
    [DataMember(Name="scenario_description_chunks",EmitDefaultValue=false)] public string[]? ScenarioDescriptionChunks {get;set;}
    [DataMember(Name="initial_orders_chunks",EmitDefaultValue=false)] public string[]? InitialOrdersChunks {get;set;}
    [DataMember(Name="briefing_text_panes",EmitDefaultValue=false)] public string[]? BriefingTextPanes {get;set;}
}
