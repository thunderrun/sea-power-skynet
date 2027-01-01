using System;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using System.Text;
using System.Threading;
using HarmonyLib;
using SeaPowerAi.Adapter.Core;

namespace SeaPowerAi.PlayerBridge;

// Optional companion discovery. Only the game's own selected/loaded mission is read;
// no window is opened. Hooks copy strings; only the transport worker touches disk.
internal sealed class CompanionPreview
{
    private const int MissionFileLimit=4*1024*1024, BriefingFileLimit=128*1024;
    private sealed class PreviewState
    {
        public string Packet="menu\n\n\n", MissionPath="", Language="en";
        public bool EnrichFromIni;
        public long Generation;
    }
    private readonly Harmony harmony=new Harmony("studio.heyu.seapower.companion.preview");
    private readonly Harmony missionHooks=new Harmony("studio.heyu.seapower.companion.mission");
    private readonly Type mission;
    private readonly PropertyInfo title,description,file;
    private readonly MethodInfo selection,load,exit,unload,unloaded;
    private readonly Action beforeUnload,afterUnload;
    private readonly Func<string,bool> beforeLoad;
    internal Action<string>? SelectedFile;
    private readonly string directory;
    private static CompanionPreview? current;
    private bool started,working;
    private volatile PreviewState pending=new PreviewState();
    private long nextGeneration,stagedGeneration=-1,writtenGeneration=-1;
    private string? selectedFile,stagedMissionPath,stagedLanguage,stagedTitle,stagedDescription,written;
    private long nextHeartbeat;
    internal readonly CompanionBriefings Briefings;
    internal readonly CompanionAutoExit AutoExit;
    internal readonly WorkshopOpeningReports? Openings;

    internal CompanionPreview(Assembly game,string directory,Action beforeUnload,Action afterUnload,Func<bool> playerAi,Func<bool> autoExit,Func<string,bool> beforeLoad,bool packaged)
    {
        this.directory=directory;this.beforeUnload=beforeUnload;this.afterUnload=afterUnload;this.beforeLoad=beforeLoad;
        AutoExit=new CompanionAutoExit(autoExit);
        Briefings=new CompanionBriefings(playerAi,AutoExit);
        if(packaged)Openings=new WorkshopOpeningReports(game);
        mission=game.GetType("SeapowerUI.ViewModels.Mission",true)!;
        title=AccessTools.Property(mission,"Name");description=AccessTools.Property(mission,"Description");file=AccessTools.Property(mission,"FileName");
        var menu=game.GetType("SeapowerUI.ViewModels.ScenarioMenuViewModel",true)!;
        selection=AccessTools.PropertySetter(menu,"SelectedMission");load=AccessTools.Method(menu,"TryLoadBriefing",new[]{mission});
        var manager=game.GetType("SeaPower.MissionManager",true)!;
        exit=AccessTools.Method(manager,"BeginAcceptedExit");unload=AccessTools.Method(manager,"DoUnload");unloaded=AccessTools.Method(manager,"SceneManager_missionUnloaded");
    }
    internal void Start()
    {
        if(started)return;started=true;current=this;
        harmony.Patch(selection,postfix:new HarmonyMethod(typeof(CompanionPreview),nameof(Selection)));
        harmony.Patch(load,postfix:new HarmonyMethod(typeof(CompanionPreview),nameof(Briefing)));
        harmony.Patch(exit,prefix:new HarmonyMethod(typeof(CompanionPreview),nameof(BeforeUnload)));
        harmony.Patch(unload,prefix:new HarmonyMethod(typeof(CompanionPreview),nameof(BeforeUnload)));
        harmony.Patch(unloaded,postfix:new HarmonyMethod(typeof(CompanionPreview),nameof(AfterUnload)));
        harmony.Patch(AccessTools.DeclaredMethod(typeof(SeaPower.MissionManager),"DoLoad"),prefix:new HarmonyMethod(typeof(CompanionPreview),nameof(Loading)));
        if(Openings!=null){
            harmony.Patch(AccessTools.DeclaredMethod(typeof(SeapowerUI.LinearCampaignView),"InitializeComponent"),postfix:new HarmonyMethod(typeof(WorkshopMenu),nameof(WorkshopMenu.CreatedCampaign)));
        }
    }
    internal void SetWorking(bool value){
        if(working==value)return;working=value;
        if(value){Openings?.Start(missionHooks);Briefings.Start(missionHooks);AutoExit.Start(missionHooks);ScenarioWaypoints.Start(missionHooks);}
        else{Openings?.Stop();Briefings.Stop();AutoExit.Stop();missionHooks.UnpatchSelf();}
    }
    private static string CurrentLanguage()=>SeaPower.LanguageResourceHandler.InstanceExists(false)&&
        !string.IsNullOrWhiteSpace(SeaPower.LanguageResourceHandler.Instance.Language)?SeaPower.LanguageResourceHandler.Instance.Language.Trim():"en";
    private void SetState(string packet,string missionPath="",bool enrich=false)=>pending=new PreviewState {
        Packet=packet,MissionPath=missionPath,Language=CurrentLanguage(),EnrichFromIni=enrich,Generation=Interlocked.Increment(ref nextGeneration)};
    private static void Loading(){
        if(current is not {} p)return;
        var path=SeaPower.Globals.currentMissionFilePath??"";
        p.Openings?.Clear();
        if(!p.beforeLoad(path)){p.selectedFile=null;p.SetState("menu\n\n\n");return;}
        // Campaigns (including Task Force Mode temp missions) load directly without
        // a scenario-picker selection. Stage the loaded .ini and briefing XML on the worker.
        if(!string.Equals(p.selectedFile,path,StringComparison.OrdinalIgnoreCase))
            p.SetState("loading\n"+Text(Path.GetFileNameWithoutExtension(path))+"\n\n"+Text(path),path,enrich:true);
        else p.SetState(p.pending.Packet,path);
    }
    internal void Stop(){if(started){SetWorking(false);current=null;harmony.UnpatchSelf();}}
    private static void Selection(object? __0)=>current?.Read(__0,"selected");
    private static void Briefing(object? __0)=>current?.Read(__0,"briefing");
    private static void BeforeUnload(){if(current is {} p){p.AutoExit.Clear();p.Briefings.Clear();p.beforeUnload();}}
    private static void AfterUnload(){if(current is {} p){p.Openings?.Clear();p.Briefings.Clear();p.selectedFile=null;p.SetState("mission-ended\n\n\n");p.afterUnload();}}
    private static string Text(object? s)=>Uri.EscapeDataString(s is string text && text.Length<=8192 ? text : "");
    internal void LaunchState(string stage,CompanionScenario scenario)=>SetState(stage+"\n"+Text(scenario.Title)+"\n"+Text(scenario.Description)+"\n"+Text(scenario.Path)+"\n"+scenario.Token,scenario.Path);
    internal void ClearLaunch(CompanionScenario scenario){if(pending.Packet.EndsWith("\n"+scenario.Token,StringComparison.Ordinal))SetState("menu\n\n\n");}
    private void Read(object? item,string state)
    {
        try
        {
            selectedFile=null;
            if(item==null || !mission.IsInstanceOfType(item)){SetState("menu\n\n\n");SelectedFile?.Invoke("");return;}
            var raw=file.GetValue(item,null) as string??"";SelectedFile?.Invoke(raw);
            var name=Text(title.GetValue(item,null));var desc=Text(description.GetValue(item,null));var path=Text(raw);
            selectedFile=raw;SetState(state+"\n"+name+"\n"+desc+"\n"+path,raw);
        }
        catch(Exception ex) when(!(ex is OutOfMemoryException)){SetState("menu\n\n\n");}
    }
    internal void Publish(long ms)
    {
        var state=pending;
        if(state.Generation!=stagedGeneration)
        {
            if(string.IsNullOrEmpty(state.MissionPath))
            {
                if(stagedMissionPath!=null)ClearStaged();
                stagedMissionPath=null;stagedLanguage=null;stagedTitle=null;stagedDescription=null;
            }
            else if(!string.Equals(state.MissionPath,stagedMissionPath,StringComparison.OrdinalIgnoreCase)||
                    !string.Equals(state.Language,stagedLanguage,StringComparison.Ordinal))
            {
                stagedTitle=null;stagedDescription=null;
                StageMission(state.MissionPath,state.Language,out stagedTitle,out stagedDescription);
                stagedMissionPath=state.MissionPath;stagedLanguage=state.Language;
            }
            stagedGeneration=state.Generation;
        }
        string value=state.EnrichFromIni&&!string.IsNullOrEmpty(stagedTitle)
            ? "loading\n"+Text(stagedTitle)+"\n"+Text(stagedDescription??"")+"\n"+Text(state.MissionPath)
            : state.Packet;
        if(value==written && state.Generation==writtenGeneration && ms<nextHeartbeat)return;
        WriteAtomic(Path.Combine(directory,"preview"),value);
        written=value;writtenGeneration=state.Generation;nextHeartbeat=ms+3000;
    }
    private void ClearStaged()
    {
        DeleteIfPresent(Path.Combine(directory,"mission.ini"));
        DeleteIfPresent(Path.Combine(directory,"briefing.xml"));
        BriefingInlineImages.Clear(directory);
    }
    private void StageMission(string missionPath,string lang,out string? name,out string? desc)
    {
        name=null;desc=null;
        try
        {
            if(!missionPath.EndsWith(".ini",StringComparison.OrdinalIgnoreCase) || ReadBoundedText(missionPath,MissionFileLimit) is not string iniText)
            {ClearStaged();return;}
            WriteAtomic(Path.Combine(directory,"mission.ini"),iniText);
            var sections=ParseLanguageSections(iniText);
            name=ReadLocalized(sections,lang,"name")?.Replace("\\n"," ").Trim();
            desc=ReadLocalized(sections,lang,"description")?.Replace("\\n","\n").Trim();
            string? xml=FindBriefingXml(missionPath,sections,lang,out var assetDirs);
            if(xml!=null)
            {
                WriteAtomic(Path.Combine(directory,"briefing.xml"),xml);
                BriefingInlineImages.Stage(directory,xml,assetDirs);
            }
            else
            {
                DeleteIfPresent(Path.Combine(directory,"briefing.xml"));
                BriefingInlineImages.Clear(directory);
            }
        }
        catch(Exception ex) when(!(ex is OutOfMemoryException)){ClearStaged();}
    }
    private static Dictionary<string,Dictionary<string,string>> ParseLanguageSections(string text)
    {
        var result=new Dictionary<string,Dictionary<string,string>>(StringComparer.OrdinalIgnoreCase);
        Dictionary<string,string>? section=null;
        using var reader=new StringReader(text);
        for(string? raw;(raw=reader.ReadLine())!=null;)
        {
            string line=raw.Trim().TrimStart('\uFEFF');
            if(line.Length==0||line[0]==';')continue;
            if(line[0]=='[')
            {
                int end=line.IndexOf(']');
                string header=end>1?line.Substring(1,end-1).Trim():"";
                if(header.StartsWith("Language_",StringComparison.OrdinalIgnoreCase))
                {
                    if(!result.TryGetValue(header,out section)) result[header]=section=new Dictionary<string,string>(StringComparer.OrdinalIgnoreCase);
                }
                else section=null;
                continue;
            }
            if(section==null)continue;
            int eq=line.IndexOf('=');
            if(eq<=0)continue;
            string key=line.Substring(0,eq).Trim();
            if(!section.ContainsKey(key))section[key]=line.Substring(eq+1).Trim();
        }
        return result;
    }
    private static string? ReadLocalized(Dictionary<string,Dictionary<string,string>> sections,string lang,string key)
    {
        if(sections.TryGetValue("Language_"+lang,out var loc)&&loc.TryGetValue(key,out var val)&&!string.IsNullOrWhiteSpace(val))return val;
        if(!string.Equals(lang,"en",StringComparison.OrdinalIgnoreCase)&&sections.TryGetValue("Language_en",out var en)&&en.TryGetValue(key,out var fallback)&&!string.IsNullOrWhiteSpace(fallback))return fallback;
        return null;
    }
    private static string? FindBriefingXml(string missionPath,Dictionary<string,Dictionary<string,string>> sections,string lang,out List<string> assetDirs)
    {
        string folder=missionPath.Substring(0,missionPath.Length-4)+"_briefing";
        string missionDir=Path.GetDirectoryName(missionPath)??"";
        string? stockRoot=null;
        string normalizedMission=missionPath.Replace('\\','/');
        const string marker="/StreamingAssets/original/";
        int idx=normalizedMission.LastIndexOf(marker,StringComparison.OrdinalIgnoreCase);
        if(idx>=0)stockRoot=missionPath.Substring(0,idx+marker.Length);
        var candidates=new List<string>();
        assetDirs=new List<string>();
        void AddResolved(List<string> list,string? raw)
        {
            if(string.IsNullOrWhiteSpace(raw))return;
            string cleaned=raw!.Trim().Replace('\\','/').TrimEnd('/');
            const string alias="missions/_briefing";
            if(string.Equals(cleaned,alias,StringComparison.OrdinalIgnoreCase))
                cleaned=folder;
            else if(cleaned.StartsWith(alias+"/",StringComparison.OrdinalIgnoreCase))
                cleaned=Path.Combine(folder,cleaned.Substring(alias.Length+1));
            if(Path.IsPathRooted(cleaned))list.Add(cleaned);
            else
            {
                if(missionDir.Length>0)list.Add(Path.Combine(missionDir,cleaned));
                if(stockRoot!=null)list.Add(Path.Combine(stockRoot,cleaned));
            }
        }
        foreach(string code in string.Equals(lang,"en",StringComparison.OrdinalIgnoreCase)?new[]{"en"}:new[]{lang,"en"})
        {
            if(sections.TryGetValue("Language_"+code,out var sec))
            {
                if(sec.TryGetValue("MissionBriefingLeftPane",out var pane))AddResolved(candidates,pane);
                if(sec.TryGetValue("MissionBriefingAssetsDirectory",out var dir)&&!string.IsNullOrWhiteSpace(dir))
                {
                    AddResolved(assetDirs,dir);
                    AddResolved(candidates,dir.Trim().TrimEnd('/','\\')+"/BriefingText_"+code+".xml");
                }
            }
            candidates.Add(Path.Combine(folder,"BriefingText_"+code+".xml"));
        }
        assetDirs.Add(folder);
        foreach(string candidate in candidates)
        {
            if(!candidate.EndsWith(".xml",StringComparison.OrdinalIgnoreCase)&&!candidate.EndsWith(".xaml",StringComparison.OrdinalIgnoreCase))continue;
            if(ReadBoundedText(candidate,BriefingFileLimit) is string xml&&xml.Length>0)
            {
                string? xmlDir=Path.GetDirectoryName(candidate);
                if(!string.IsNullOrEmpty(xmlDir))assetDirs.Insert(0,xmlDir!);
                return xml;
            }
        }
        return null;
    }
    private static string? ReadBoundedText(string path,int limit)
    {
        try
        {
            if(!File.Exists(path)||(File.GetAttributes(path)&FileAttributes.ReparsePoint)!=0)return null;
            using var stream=new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.ReadWrite|FileShare.Delete);
            if(stream.Length>limit)return null;
            using var reader=new StreamReader(stream,Encoding.UTF8,detectEncodingFromByteOrderMarks:true);
            return reader.ReadToEnd();
        }
        catch(Exception ex) when(!(ex is OutOfMemoryException)){return null;}
    }
    private static void WriteAtomic(string path,string content)
    {
        var temp=path+".tmp";
        File.WriteAllText(temp,content,new UTF8Encoding(false));
        if(File.Exists(path))File.Replace(temp,path,null);else File.Move(temp,path);
    }
    private static void DeleteIfPresent(string path)
    {
        try{if(File.Exists(path))File.Delete(path);}
        catch(Exception ex) when(!(ex is OutOfMemoryException)){}
    }
}
