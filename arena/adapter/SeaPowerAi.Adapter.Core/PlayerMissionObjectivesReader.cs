using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Threading;
using SeaPowerAi.Contracts;
using Member = SeaPowerAi.Adapter.Core.NativePlayerObservationSource.Member;

namespace SeaPowerAi.Adapter.Core;

public sealed class PlayerObjectiveCapture
{
    public long Generation {get;}
    public PlayerObjectives Objectives {get;}
    internal PlayerObjectiveCapture(long generation,PlayerObjectives objectives) {Generation=generation;Objectives=objectives;}
}

/// <summary>
/// UI-led visible objective projection. Fixed metadata bind on a worker; Capture/Reset on the
/// controlled player's main-thread boundary only. No trigger/score/default/outcome-referee reads.
/// The UI's GetVisibleMissionObjectives gate is mirrored with collection/text limits before work.
/// </summary>
public sealed class PlayerMissionObjectivesReader
{
    public const int MaximumNativeRecords=128;
    public const string CapabilityCode="ui-visible-v0";
    private readonly MethodInfo exists;
    private readonly Member instance,objectives,hidden,text,status;
    private readonly Dictionary<object,string> ids=new Dictionary<object,string>(Identity.Instance);
    private PlayerObjectives? previous;
    private object? priorManager;
    private long generation,nextId;
    private int thread;
    private sealed class Identity : IEqualityComparer<object>
    {
        internal static readonly Identity Instance=new Identity();
        public new bool Equals(object? left,object? right)=>ReferenceEquals(left,right);
        public int GetHashCode(object value)=>RuntimeHelpers.GetHashCode(value);
    }
    public PlayerMissionObjectivesReader(Assembly game)
    {
        Type manager=game.GetType("SeaPower.MissionManager",true)!,row=game.GetType("SeaPower.MissionManager+MissionObjective",true)!;
        Type singleton=game.GetType("SeaPower.Singleton`1",true)!.MakeGenericType(manager);
        exists=singleton.GetMethod("InstanceExists",BindingFlags.Public|BindingFlags.NonPublic|BindingFlags.Static,null,new[] {typeof(bool)},null)
            ?? throw new MissingMethodException("player_objective_singleton_guard");
        if (exists.ReturnType!=typeof(bool)) throw new InvalidOperationException("unsupported_objective_guard_shape");
        instance=Bind(singleton,"Instance");objectives=Bind(manager,"Objectives");hidden=Bind(row,"IsHidden");text=Bind(row,"Text");status=Bind(row,"Status");
        if (hidden.ValueType!=typeof(bool) || text.ValueType!=typeof(string) || status.ValueType!=typeof(int)) throw new InvalidOperationException("unsupported_objective_shape");
    }
    private static Member Bind(Type type,string name)=>NativePlayerObservationSource.Bind(type,name);
    private void AssertThread()
    {
        int current=Thread.CurrentThread.ManagedThreadId;Interlocked.CompareExchange(ref thread,current,0);
        if (thread!=current) throw new InvalidOperationException("objective_capture_thread_changed");
    }
    public void Reset() {AssertThread();ids.Clear();previous=null;priorManager=null;generation=0;}
    private static bool Same(PlayerObjectives left,PlayerObjectives right)
    {
        if (left.Known!=right.Known || left.ReasonCode!=right.ReasonCode || left.Entries.Length!=right.Entries.Length) return false;
        for (int i=0;i<left.Entries.Length;i++)
        {
            var a=left.Entries[i];var b=right.Entries[i];
            if (a.ObjectiveId!=b.ObjectiveId || a.State!=b.State || a.TextChunks.Length!=b.TextChunks.Length) return false;
            for (int j=0;j<a.TextChunks.Length;j++) if (a.TextChunks[j]!=b.TextChunks[j]) return false;
        }
        return true;
    }
    private PlayerObjectiveCapture Commit(PlayerObjectives result)
    {
        if (previous==null || !Same(previous,result)) {generation=checked(generation+1);previous=result;}
        return new PlayerObjectiveCapture(generation,previous);
    }
    private PlayerObjectiveCapture Unknown(string reason)
    {ids.Clear();return Commit(new PlayerObjectives {Known=false,ReasonCode=reason});}
    private static string[]? Chunks(string value)
    {
        if (value.Length>ContractValidation.MaximumObjectiveTextUnits) return null;
        var result=new List<string>();int start=0;
        while (start<value.Length)
        {
            int count=Math.Min(128,value.Length-start);
            if (char.IsHighSurrogate(value[start+count-1])) count--;
            if (count==0) return null;
            result.Add(value.Substring(start,count));start+=count;
        }
        return result.Count>ContractValidation.MaximumObjectiveTextChunks ? null : result.ToArray();
    }
    public PlayerObjectiveCapture Capture()
    {
        AssertThread();
        try {return Read();}
        catch (Exception exception) when (!(exception is OutOfMemoryException)) {return Unknown("objective_projection_failed");}
    }
    private PlayerObjectiveCapture Read()
    {
        if (!(bool)exists.Invoke(null,new object[] {false})!) {priorManager=null;return Unknown("objective_manager_unavailable");}
        object manager=instance.Read() ?? throw new InvalidOperationException("missing_guarded_objective_manager");
        if (!ReferenceEquals(manager,priorManager)) {ids.Clear();priorManager=manager;}
        var rows=objectives.Read(manager) as IList ?? throw new InvalidOperationException("unsupported_objective_collection");
        if (rows.Count>MaximumNativeRecords) return Unknown("objective_record_limit");
        var entries=new List<PlayerObjective>();var retained=new Dictionary<object,string>(Identity.Instance);int total=0;
        foreach (object? row in rows)
        {
            if (row==null || (bool)hidden.Read(row)!) continue; // Gate BEFORE text/status/identity; never bind native IDs or default flags.
            string? shown=text.Read(row) as string;
            if (string.IsNullOrWhiteSpace(shown)) continue;
            if (entries.Count>=ContractValidation.MaximumPlayerObjectives || (total+=shown!.Length)>ContractValidation.MaximumTotalObjectiveTextUnits) return Unknown("objective_text_or_count_limit");
            string[]? chunks=Chunks(shown);if (chunks==null) return Unknown("objective_text_limit");
            int state=(int)status.Read(row)!;
            PlayerObjectiveState released=state==0 ? PlayerObjectiveState.Active : state==1 ? PlayerObjectiveState.Completed : state==-1 ? PlayerObjectiveState.Failed :
                state==2 ? PlayerObjectiveState.Cancelled : PlayerObjectiveState.Unknown;
            if (released==PlayerObjectiveState.Unknown) return Unknown("objective_status_unmapped");
            if (!ids.TryGetValue(row,out string id)) id="objective-"+(nextId=checked(nextId+1)).ToString(CultureInfo.InvariantCulture);
            retained.Add(row,id);entries.Add(new PlayerObjective {ObjectiveId=id,State=released,TextChunks=chunks});
        }
        var result=new PlayerObjectives {Known=true,ReasonCode="ui_visible_objectives",Entries=entries.ToArray()};
        if (ContractValidation.Objectives(result)!=null) return Unknown("objective_text_invalid");
        ids.Clear();foreach (var entry in retained) ids.Add(entry.Key,entry.Value);
        return Commit(result);
    }
}
