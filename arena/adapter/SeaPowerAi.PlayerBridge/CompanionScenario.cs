using System;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;
using SeaPower;
using SeapowerUI;
using SeapowerUI.ViewModels;

namespace SeaPowerAi.PlayerBridge;

/// <summary>One launch requested from the companion. Disk reads happen before publishing this to Unity.</summary>
internal sealed class CompanionScenario
{
    private const string Arg="--spai-scenario=";
    internal readonly string Token,Path,Title,Description;
    private readonly long expiry;
    private readonly bool needsOpponent;
    private string? opened;
    private bool announced,started,finished,briefingReady;
    private CompanionScenario(string token,string path,string title,string description,long expiry,bool needsOpponent)
    {Token=token;Path=path;Title=title;Description=description;this.expiry=expiry;this.needsOpponent=needsOpponent;}

    internal static CompanionScenario? Read(string config,string game)
    {
        string[] args=System.Environment.GetCommandLineArgs().Where(a=>a.StartsWith(Arg,StringComparison.Ordinal)).ToArray();
        if(args.Length!=1)return null;string token=args[0].Substring(Arg.Length);
        if(!Regex.IsMatch(token,"\\A[a-f0-9]{32}\\z"))return null;
        string file=System.IO.Path.Combine(config,"scenario-"+token);var info=new FileInfo(file);
        if(!info.Exists||info.Length>28000||(info.Attributes&FileAttributes.ReparsePoint)!=0)return null;
        string[] rows=File.ReadAllLines(file);File.Delete(file);
        bool needsOpponent=rows.Length==5&&rows[4]=="opponent";
        if((rows.Length!=4&&!needsOpponent)||!long.TryParse(Uri.UnescapeDataString(rows[0]),NumberStyles.None,CultureInfo.InvariantCulture,out long expiry))return null;
        long now=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();if(expiry<now||expiry>now+120000)return null;
        string rel=Uri.UnescapeDataString(rows[1]);string[] parts=rel.Split('/');
        bool user=parts.Length>=3&&parts.Length<=7&&parts[0]=="user"&&parts[1]=="missions";
        bool stock=parts.Length>=2&&parts.Length<=6&&parts[0]=="missions";
        if((!stock&&!user)||!rel.EndsWith(".ini",StringComparison.OrdinalIgnoreCase)||
            parts.Any(s=>s.Length==0||s[0]=='.'||s[0]=='_'||s.Contains("\\")||s.Contains(":")||s.Any(char.IsControl)))return null;
        string path=System.IO.Path.Combine(game,"Sea Power_Data","StreamingAssets",user?"user":"original");
        if(!Directory.Exists(path)||(File.GetAttributes(path)&FileAttributes.ReparsePoint)!=0)return null;
        foreach(string part in user?parts.Skip(1):parts){path=System.IO.Path.Combine(path,part);if((File.GetAttributes(path)&FileAttributes.ReparsePoint)!=0)return null;}
        if(!File.Exists(path))return null;
        return new CompanionScenario(token,path,Uri.UnescapeDataString(rows[2]),Uri.UnescapeDataString(rows[3]),expiry,needsOpponent);
    }

    internal void Tick(CompanionPreview preview,bool opponentAttached)
    {
        if(finished){if(started&&MenuSystemViewModel.InstanceExists(false)&&MenuSystemViewModel.Instance.CurrentWindow is MainMenuView){started=false;preview.ClearLaunch(this);}return;}
        try{
            if(!briefingReady&&DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()>expiry){Fail(preview);return;}
            if(!MenuSystemViewModel.InstanceExists(false))return;var menu=MenuSystemViewModel.Instance;
            if(opened==null){
                if(menu.CurrentWindow is not MainMenuView)return;
                if(!announced){announced=true;preview.LaunchState("loading",this);}
                // Publish this ticket from the menu so the side can attach before any mission trigger runs.
                if(needsOpponent&&!opponentAttached)return;
                opened=Globals.OpenMission(Path);MissionManager.DoLoad(null);return;
            }
            if(!string.Equals(opened,Globals.currentMissionFilePath,StringComparison.OrdinalIgnoreCase)){Fail(preview);return;}
            if(GameTime.missionElapsedTime>0){started=finished=true;preview.LaunchState("started",this);return;}
            if(!SaveLoadManager.IsSavingAllowed||!SceneCreator.InstanceExists(false)||!SceneCreator.Instance.IsLoadingDone)return;
            if(menu.CurrentWindow is MissionBriefView view&&view.DataContext is MissionBriefViewModel briefing&&briefing.PlayCommand.CanExecute(null)){
                if(!briefingReady){briefingReady=true;preview.LaunchState("briefing-ready",this);}
            }
        }catch(Exception e) when(!(e is OutOfMemoryException)){Fail(preview);}
    }
    private void Fail(CompanionPreview preview){finished=true;preview.LaunchState("launch-failed",this);}
}
