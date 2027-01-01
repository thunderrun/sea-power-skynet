using System;
using System.Collections;
using System.Collections.Generic;
using System.Reflection;
using SeaPowerAi.Contracts;
using Member = SeaPowerAi.Adapter.Core.NativePlayerObservationSource.Member;

namespace SeaPowerAi.Adapter.Core;

/// <summary>
/// Reads native current-side briefing/initial orders from already-loaded mission state. No UI,
/// file parsing, singleton creation or future-intelligence enumeration. The observation source
/// owns threading and scene/side lifetime; this reader needs no additional locks or thread guards.
/// </summary>
public sealed class NativeMissionBriefingReader
{
    public const string CapabilityCode="native-side-intent-v1";
    public const int MaximumTextUnits=8192;
    private readonly MethodInfo exists,sceneExists,languageExists,readText;
    private readonly Member instance,briefing,value,scene,missionIni,sideName,languageInstance,language,intelligence,intelText,intelTime,missionPath;
    private string? lastText,lastReason,lastSource,lastDescription,lastOrders;
    private object? paneIni;
    private string? paneMission,paneLanguage;
    private string[]? panes;
    private MissionBriefing cached=new MissionBriefing();
    public long Revision {get;private set;}

    public NativeMissionBriefingReader(Assembly game)
    {
        Type log=game.GetType("SeaPower.EventLog",true)!;
        (exists,instance)=Singleton(game,log);
        briefing=NativePlayerObservationSource.Bind(log,"MissionBriefing");
        value=NativePlayerObservationSource.Bind(briefing.ValueType,"Value");
        intelligence=NativePlayerObservationSource.Bind(log,"Intelligence");
        Type intel=intelligence.ValueType.GetGenericArguments()[0];
        intelText=NativePlayerObservationSource.Bind(intel,"IntelligenceText");intelTime=NativePlayerObservationSource.Bind(intel,"Time");
        Type creator=game.GetType("SeaPower.SceneCreator",true)!,languages=game.GetType("SeaPower.LanguageResourceHandler",true)!;
        (sceneExists,scene)=Singleton(game,creator);(languageExists,languageInstance)=Singleton(game,languages);
        missionIni=NativePlayerObservationSource.Bind(creator,"MissionIni");sideName=NativePlayerObservationSource.Bind(creator,"PlayerSideName");
        language=NativePlayerObservationSource.Bind(languages,"Language");
        missionPath=NativePlayerObservationSource.Bind(game.GetType("SeaPower.Globals",true)!,"currentMissionFilePath");
        readText=missionIni.ValueType.GetMethod("readValue",new[] {typeof(string),typeof(string),typeof(string),typeof(bool)})
            ?? throw new MissingMethodException("native_mission_text_accessor");
    }
    private static (MethodInfo,Member) Singleton(Assembly game,Type type)
    {
        Type singleton=game.GetType("SeaPower.Singleton`1",true)!.MakeGenericType(type);
        return (singleton.GetMethod("InstanceExists",BindingFlags.Static|BindingFlags.Public|BindingFlags.NonPublic,null,new[] {typeof(bool)},null)
            ?? throw new MissingMethodException("native_briefing_cache_guard"),NativePlayerObservationSource.Bind(singleton,"Instance"));
    }
    public void Reset()
    {
        lastText=lastReason=lastSource=lastDescription=lastOrders=paneMission=paneLanguage=null;
        paneIni=null;panes=null;cached=new MissionBriefing();Revision=0;
    }
    public MissionBriefing Capture()
    {
        string? text=null,description=null,orders=null;string source="native_side_cache";
        string[]? textPanes=null;
        // Instance would auto-create a Unity singleton if absent. Do not initialize game
        // systems just to observe them; source capture can try again after native startup.
        if ((bool)exists.Invoke(null,new object[] {false})!) text=value.Read(briefing.Read(instance.Read())) as string;
        if ((bool)sceneExists.Invoke(null,new object[] {false})!)
        {
            // Read only named, published opening fields from already-loaded mission memory.
            object? creator=scene.Read(),ini=missionIni.Read(creator);
            string? side=sideName.Read(creator) as string;
            string selectedLanguage=(bool)languageExists.Invoke(null,new object[] {false})! ? language.Read(languageInstance.Read()) as string ?? "en" : "en";
            if (ini!=null)
            {
                description=ReadLocalized(ini,selectedLanguage,"Description")?.Replace("\\n","\n");
                if (!string.IsNullOrWhiteSpace(side)) orders=ReadLocalized(ini,selectedLanguage,side+"StartMessage")?.Replace("\\n","\n");
                textPanes=TextPanes(ini,selectedLanguage);
                // Preserve the legacy primary field, including changes to the native cache.
                if (string.IsNullOrWhiteSpace(text))
                {
                    text=orders;source="native_start_orders";
                    if (string.IsNullOrWhiteSpace(text)) {text=description;source="published_scenario_description";}
                }
            }
        }
        bool known=!string.IsNullOrWhiteSpace(text) && text!.Length<=MaximumTextUnits;
        string reason=string.IsNullOrWhiteSpace(text) ? "native_briefing_unavailable" : !known ? "briefing_text_limit" : source;
        if (!known) text=null;
        if (text==lastText && reason==lastReason && source==lastSource && description==lastDescription && orders==lastOrders &&
            ReferenceEquals(textPanes,cached.BriefingTextPanes)) return cached;
        var result=new MissionBriefing {Known=text!=null,Source=source,ReasonCode=reason,BriefingTextPanes=textPanes,
            ScenarioDescriptionChunks=source=="published_scenario_description" && description==text ? null : AdditionalText(description),
            InitialOrdersChunks=source=="native_start_orders" && orders==text ? null : AdditionalText(orders)};
        if (text!=null)
        {
            result.TextChunks=Chunks(text,64);
            if (result.TextChunks.Length==0) {result.Known=false;result.ReasonCode="briefing_text_limit";}
        }
        lastText=text;lastReason=reason;lastSource=source;lastDescription=description;lastOrders=orders;cached=result;Revision++;
        return result;
    }

    private static string[]? AdditionalText(string? text)
    {
        if (string.IsNullOrWhiteSpace(text) || text!.Length>MaximumTextUnits) return null;
        var chunks=Chunks(text,64);
        return chunks.Length==0 ? null : chunks;
    }

    private string[]? TextPanes(object ini,string selected)
    {
        string? path=missionPath.Read() as string;
        if (ReferenceEquals(ini,paneIni) && path==paneMission && selected==paneLanguage) return panes;
        paneIni=ini;paneMission=path;paneLanguage=selected;panes=null;
        // Only installed stock assets. Do not send absolute install paths over the bridge.
        string normalized=path?.Replace('\\','/') ?? "";
        const string root="/StreamingAssets/original/";
        int start=normalized.LastIndexOf(root,StringComparison.OrdinalIgnoreCase);
        if (start<0 || !normalized.EndsWith(".ini",StringComparison.OrdinalIgnoreCase)) return null;
        string mission=normalized.Substring(start+root.Length);
        if (!mission.StartsWith("missions/",StringComparison.OrdinalIgnoreCase) && !mission.StartsWith("campaigns/",StringComparison.OrdinalIgnoreCase)) return null;
        string folder=mission.Substring(0,mission.Length-4)+"_briefing";
        const string alias="missions/_briefing";
        const string assetsKey="MissionBriefingAssetsDirectory";
        string assets=Read(ini,selected,assetsKey,alias)?.Trim() ?? alias;
        if (assets.Length==0) assets=Read(ini,"en",assetsKey,alias)?.Trim() ?? alias;
        var paths=new List<string>(2);
        foreach (string lang in selected=="en" ? new[] {"en"} : new[] {selected,"en"})
        {
            string file=Read(ini,lang,"MissionBriefingLeftPane",assets+"/BriefingText_"+lang+".xml")?.Trim().Replace('\\','/') ?? "";
            if (file.StartsWith(alias+"/",StringComparison.OrdinalIgnoreCase)) file=folder+file.Substring(alias.Length);
            if (ContractValidation.BriefingPanePath(file) && !paths.Contains(file)) paths.Add(file);
        }
        if (paths.Count>0) panes=paths.ToArray();
        return panes;
    }

    private string? Read(object ini,string selected,string key,string fallback="")=>readText.Invoke(ini,new object[] {"Language_"+selected,key,fallback,false}) as string;

    private string? ReadLocalized(object ini,string selected,string key)
    {
        string? text=Read(ini,selected,key);
        if (string.IsNullOrWhiteSpace(text) && selected!="en") text=Read(ini,"en",key);
        return string.IsNullOrWhiteSpace(text) ? null : text;
    }

    public MissionReport[] ReleasedIntelligence()
    {
        // Intelligence is the published collection. AllIntelligence also holds future reports.
        if (!(bool)exists.Invoke(null,new object[] {false})! || !(intelligence.Read(instance.Read()) is IList reports)) return Array.Empty<MissionReport>();
        var result=new List<MissionReport>();
        for (int i=Math.Max(0,reports.Count-8);i<reports.Count;i++)
        {
            object? item=reports[i];if (item==null || !(intelText.Read(item) is string text) || string.IsNullOrWhiteSpace(text)) continue;
            var report=MissionReport.Create("intel",text,(intelTime.Read(item) as DateTime?)?.ToString("s"));
            if (report!=null) result.Add(report);
        }
        return result.ToArray();
    }

    internal static string[] Chunks(string text,int limit)
    {
        var chunks=new List<string>();
        for (int start=0;start<text.Length;)
        {
            int count=Math.Min(128,text.Length-start);
            if (char.IsHighSurrogate(text[start+count-1])) count--;
            if (count==0 || chunks.Count==limit) return Array.Empty<string>();
            chunks.Add(text.Substring(start,count));start+=count;
        }
        return chunks.ToArray();
    }
}
