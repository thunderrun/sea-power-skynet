using System;
using System.Collections.Generic;
using System.Runtime.Serialization;

namespace SeaPowerAi.Contracts;

[DataContract]
public sealed class MissionReport : StrictMessage
{
    [DataMember(Name="kind",IsRequired=true)] public string Kind {get;set;}="";
    [DataMember(Name="time",EmitDefaultValue=false)] public string? Time {get;set;}
    [DataMember(Name="text_chunks",IsRequired=true)] public string[] TextChunks {get;set;}=Array.Empty<string>();
    [DataMember(Name="truncated",EmitDefaultValue=false)] public bool Truncated {get;set;}

    public static MissionReport? Create(string kind,string text,string? time=null)
    {
        var chunks=new List<string>();int start=0;
        while (start<text.Length && chunks.Count<32)
        {
            int count=Math.Min(128,text.Length-start);
            if (char.IsHighSurrogate(text[start+count-1])) count--;
            if (count==0) break;
            chunks.Add(text.Substring(start,count));start+=count;
        }
        return chunks.Count==0 ? null : new MissionReport {Kind=kind,Time=time,TextChunks=chunks.ToArray(),Truncated=start<text.Length};
    }
}
