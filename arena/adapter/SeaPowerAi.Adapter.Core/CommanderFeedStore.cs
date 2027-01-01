using System;
using System.Collections.Generic;
using System.Collections.ObjectModel;
using System.Text;
using SeaPowerAi.Contracts;

namespace SeaPowerAi.Adapter.Core;

public interface ICommanderFeedRow<TEntry>
{
    string Name {get;}
    ObservableCollection<TEntry> Entries {get;}
    void SetLatest(string time,string latest);
    void SetColor(int color);
}

/// <summary>Maintains the All commanders, Theater, and per-task-commander feeds and their Latest previews.</summary>
public sealed class CommanderFeedStore<TRow,TEntry>
    where TRow : class,ICommanderFeedRow<TEntry>
    where TEntry : class
{
    public const int HistoryLimit=64;
    public const int MaximumCommanderCount=64;
    public const int MaximumPreviewLength=240;
    public const string AllCommandersName="All commanders";
    public const string TheaterName="Theater";
    public const string EmptyFeedText="No transmissions received.";
    public const string EmptyLatestText="Latest: "+EmptyFeedText;
    public const int AllCommandersColor=0xe2e3e5;
    public const int TheaterColor=0xe2e3e5;
    public const int PlayerColor=0x94c6e8;

    private readonly Func<string,int,TEntry,TRow> createRow;
    private readonly TEntry emptyEntry;
    private readonly Dictionary<string,TRow> byName=new Dictionary<string,TRow>(StringComparer.Ordinal);
    private readonly HashSet<string> hasColor=new HashSet<string>(StringComparer.Ordinal);

    public ObservableCollection<TRow> Roster {get;}
    public TRow AllCommanders {get;}
    public TRow Theater {get;}

    public CommanderFeedStore(Func<string,int,TEntry,TRow> createRow,TEntry emptyEntry)
    {
        this.createRow=createRow;
        this.emptyEntry=emptyEntry;
        AllCommanders=createRow(AllCommandersName,AllCommandersColor,emptyEntry);
        Theater=createRow(TheaterName,TheaterColor,emptyEntry);
        Roster=new ObservableCollection<TRow>{AllCommanders,Theater};
        byName[TheaterName]=Theater;
        hasColor.Add(TheaterName);
    }

    public void AddReport(CommanderReport report,TEntry entry)=>
        AddTransmission(report.Time??"",report.Sender??"",report.SenderColor,report.Recipient??"",report.RecipientColor,report.Text??"",entry);

    public void AddPlayerPrompt(string time,string text,TEntry entry)=>
        AddTransmission(time,"Player",PlayerColor,TheaterName,TheaterColor,text,entry);

    public void AddTheaterNotice(string text,TEntry entry)
    {
        string latest=FormatLatest(null,"","",text);
        Push(AllCommanders,entry,"",latest);
        Push(Theater,entry,"",latest);
    }

    public void AddTransmission(string time,string sender,int senderColor,string recipient,int? recipientColor,string text,TEntry entry)
    {
        string cleanTime=time.Trim();
        string cleanSender=sender.Trim();
        string cleanRecipient=recipient.Trim();
        Push(AllCommanders,entry,cleanTime,FormatLatest(null,cleanSender,cleanRecipient,text));
        if(IsCommander(cleanSender)&&GetOrAddCommander(cleanSender,senderColor,knownColor:true) is {} senderRow)
            Push(senderRow,entry,cleanTime,FormatLatest(cleanSender,cleanSender,cleanRecipient,text));
        if(IsCommander(cleanRecipient)&&!string.Equals(cleanRecipient,cleanSender,StringComparison.Ordinal)&&
            GetOrAddCommander(cleanRecipient,recipientColor??TheaterColor,knownColor:recipientColor.HasValue) is {} recipientRow)
            Push(recipientRow,entry,cleanTime,FormatLatest(cleanRecipient,cleanSender,cleanRecipient,text));
    }

    public void Reset()
    {
        while(Roster.Count>2)Roster.RemoveAt(Roster.Count-1);
        byName.Clear();
        byName[TheaterName]=Theater;
        hasColor.Clear();
        hasColor.Add(TheaterName);
        ResetRow(AllCommanders);
        ResetRow(Theater);
    }

    public static bool IsCommander(string? name)
    {
        if(string.IsNullOrWhiteSpace(name))return false;
        string trimmed=name!.Trim();
        return !string.Equals(trimmed,"Player",StringComparison.OrdinalIgnoreCase)&&
            !string.Equals(trimmed,"Operator",StringComparison.OrdinalIgnoreCase)&&
            !string.Equals(trimmed,AllCommandersName,StringComparison.OrdinalIgnoreCase);
    }

    public static string FormatLatest(string? feedCommander,string? sender,string? recipient,string? text)
    {
        string body=CollapseWhitespace(text,MaximumPreviewLength);
        if(body.Length==0)return EmptyLatestText;
        string s=(sender??"").Trim();
        string r=(recipient??"").Trim();
        string prefix;
        if(s.Length==0)prefix="";
        else if(feedCommander==null)prefix=r.Length>0?s+" → "+r+": ":s+": ";
        else if(string.Equals(s,feedCommander,StringComparison.Ordinal))prefix=r.Length>0?"→ "+r+": ":"";
        else if(string.Equals(r,feedCommander,StringComparison.Ordinal))prefix=s+": ";
        else prefix=r.Length>0?s+" → "+r+": ":s+": ";
        return "Latest: "+prefix+body;
    }

    private TRow? GetOrAddCommander(string name,int color,bool knownColor)
    {
        if(byName.TryGetValue(name,out var existing)){
            if(knownColor&&hasColor.Add(name))existing.SetColor(color);
            return existing;
        }
        if(byName.Count>=MaximumCommanderCount)return null;
        var row=createRow(name,color,emptyEntry);
        byName[name]=row;
        if(knownColor)hasColor.Add(name);
        Roster.Add(row);
        return row;
    }

    private void Push(TRow row,TEntry entry,string time,string latest)
    {
        var entries=row.Entries;
        if(entries.Count==1&&ReferenceEquals(entries[0],emptyEntry))entries.RemoveAt(0);
        else if(entries.Count>=HistoryLimit)entries.RemoveAt(entries.Count-1);
        entries.Insert(0,entry);
        row.SetLatest(time,latest);
    }

    private void ResetRow(TRow row)
    {
        var entries=row.Entries;
        if(entries.Count!=1||!ReferenceEquals(entries[0],emptyEntry)){
            entries.Clear();
            entries.Add(emptyEntry);
        }
        row.SetLatest("",EmptyLatestText);
    }

    private static string CollapseWhitespace(string? text,int maxLength)
    {
        if(string.IsNullOrEmpty(text))return "";
        var sb=new StringBuilder(Math.Min(text!.Length,maxLength+1));
        bool pendingSpace=false;
        for(int i=0;i<text.Length;i++){
            char c=text[i];
            if(char.IsWhiteSpace(c)){
                if(sb.Length>0)pendingSpace=true;
                continue;
            }
            if(pendingSpace){
                if(sb.Length>=maxLength){sb.Append('…');return sb.ToString();}
                sb.Append(' ');
                pendingSpace=false;
            }
            if(sb.Length>=maxLength){
                if(sb.Length>0&&char.IsHighSurrogate(sb[sb.Length-1]))sb.Length--;
                if(sb.Length>0&&sb[sb.Length-1]==' ')sb.Length--;
                sb.Append('…');
                return sb.ToString();
            }
            sb.Append(c);
        }
        return sb.ToString();
    }
}
