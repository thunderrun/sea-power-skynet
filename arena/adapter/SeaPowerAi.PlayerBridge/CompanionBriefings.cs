using System;
using System.Collections.Generic;
using HarmonyLib;
using SeaPower;
using SeaPowerAi.Adapter.Core;
using SeapowerUI;
using SeapowerUI.ViewModels;

namespace SeaPowerAi.PlayerBridge;

// One owner for the player's UI, independent of commander snapshots and the camera.
internal sealed class CompanionBriefings
{
    private readonly Func<bool> playerAi;
    private readonly CompanionAutoExit autoExit;
    private readonly MissionBriefingPolicy timer=new MissionBriefingPolicy();
    private static CompanionBriefings? current;
    private sealed class Message
    {
        public readonly Modal Modal;
        public readonly bool Resumes,Outro;
        public WindowHost? Host;
        public Message(Modal modal,bool resumes,bool outro){Modal=modal;Resumes=resumes;Outro=outro;}
    }
    private Message? created;
    private readonly List<Message> open=new List<Message>();
    [ThreadStatic] private static bool loadingMessage;
    private double nextCheck;
    public CompanionBriefings(Func<bool> playerAi,CompanionAutoExit autoExit){this.playerAi=playerAi;this.autoExit=autoExit;}
    public void Start(Harmony harmony)
    {
        current=this;
        void After(Type type,string name,string callback)=>harmony.Patch(AccessTools.DeclaredMethod(type,name),postfix:new HarmonyMethod(typeof(CompanionBriefings),callback));
        After(typeof(RichMissionMessages),"CreateMissionPopupModal",nameof(Created));
        After(typeof(WindowHost),"OpenNewWindow",nameof(Opened));
        After(typeof(WindowHost),"CloseWindow",nameof(Closed));
        harmony.Patch(AccessTools.DeclaredMethod(typeof(GameTime),nameof(GameTime.Pause)),prefix:new HarmonyMethod(typeof(CompanionBriefings),nameof(Pausing)));
        // This delegate is attached to Loaded by the fingerprinted popup factory, including for plain (non-rich) modals.
        var loaded=AccessTools.DeclaredMethod(AccessTools.Inner(typeof(RichMissionMessages),"<>c"),"<CreateMissionPopupModal>b__3_0");
        harmony.Patch(loaded,prefix:new HarmonyMethod(typeof(CompanionBriefings),nameof(BeforeMessageLoad)),
            finalizer:new HarmonyMethod(typeof(CompanionBriefings),nameof(AfterMessageLoad)));
    }
    public void Clear(){created=null;open.Clear();timer.Clear();}
    public void Stop(){Clear();current=null;}
    private static void BeforeMessageLoad(out bool __state){__state=loadingMessage;loadingMessage=true;}
    private static void AfterMessageLoad(bool __state)=>loadingMessage=__state;
    private static void Pausing()=>current?.timer.Pausing(loadingMessage,GameTime.IsPaused(),InputHandler.InstanceExists(false)&&InputHandler.Instance.IsInMessagePauseMode);
    // The trigger opens this very instance; an editor preview and a later click in the alert history are not new messages.
    private static void Created(MissionPopupData __0,Noesis.UIElement __1,bool __2,bool __3,Modal __result)
    {
        if(current is not {} c)return;
        c.created=null;
        if(!__2 || __1 is not MainGameView || __1!=MainGameView.Instance)return;
        // Never take over an already paused player. Stacked original messages share their own pause.
        if(GameTime.IsPaused() && !(c.open.Count!=0 && c.timer.OwnsPause && InputHandler.InstanceExists(false) && InputHandler.Instance.IsInMessagePauseMode))return;
        // The trigger assigns victory/defeat after opening its popup. Decide whether to continue on Tick.
        c.created=new Message(__result,__3,__0.MessageRole==MissionMessageRole.Outro || __0.PopupStyle==MissionPopupStyle.Outro);
    }
    private static void Opened(WindowHost __instance,ExecutedCustomCommandArgs __1)
    {
        if(current is not {} c || c.created is not {} m || !ReferenceEquals(__1.Parameter,m.Modal))return;
        c.created=null;
        if(c.open.Count>=32 || !__instance.Windows.Contains(m.Modal))return;
        m.Host=__instance;c.open.Add(m);
    }
    internal static bool GameHud()=>MenuSystemViewModel.InstanceExists(false) && MenuSystemViewModel.Instance.CurrentWindow is BlankMenuView &&
        InputHandler.InstanceExists(false) && !InputHandler.Instance.menuOpen && Globals._mainGameViewModel is {RollingReplayActive:false} &&
        MissionManager.InstanceExists(false) && !MissionManager.Instance.MissionEnded;
    private static void Closed(WindowHost __instance,ExecutedCustomCommandArgs __1)
    {
        if(current is not {} c || __1.Parameter is not Modal modal)return;
        for(int i=c.open.Count-1;i>=0;i--){var m=c.open[i];
            if(!ReferenceEquals(m.Modal,modal)||m.Host!=__instance||__instance.Windows.Contains(modal))continue;
            c.open.RemoveAt(i);
            // Opening deck-preparation notices clear message-pause on acknowledgement but leave the clock stopped.
            // Only finish that exact close, including an early manual acknowledgement. Never run a delayed generic unpause.
            if(!m.Resumes && c.timer.OwnsPause && c.open.Count==0 && MissionBriefingPolicy.CanAcknowledge(c.playerAi(),m.Outro,c.autoExit.Continuing) &&
                GameHud() && GameTime.IsPaused() && !InputHandler.Instance.IsInMessagePauseMode && !InputHandler.Instance.IsInPauseMode.Value &&
                !HasDialog(__instance))GameTime.StopTimeCompression();
            break;
        }
    }
    private static bool HasDialog(WindowHost host){foreach(var window in host.Windows)if(window is Modal or FreeContent)return true;return false;}
    private bool OtherDialogOwnsInput(WindowHost host,bool ai,bool continuing)
    {
        foreach(var window in host.Windows){
            if(window is FreeContent)return true;
            if(window is not Modal modal)continue;
            bool ours=false;
            foreach(var m in open)if(ReferenceEquals(m.Modal,modal)){ours=MissionBriefingPolicy.CanAcknowledge(ai,m.Outro,continuing);break;}
            if(!ours)return true;
        }
        return false;
    }
    public void Tick(double now)
    {
        if(now<nextCheck)return;nextCheck=now+.25;
        bool ai=playerAi(),continuing=autoExit.Continuing;
        if((ai || continuing) && open.Count!=0 && GameHud()){
            var m=open[open.Count-1];var windows=m.Host!.Windows;
            if(windows.Count!=0 && ReferenceEquals(windows[windows.Count-1],m.Modal) && !OtherDialogOwnsInput(m.Host,ai,continuing) && m.Modal.IsLoaded && m.Modal.IsVisible &&
                (!GameTime.IsPaused() || timer.OwnsPause && InputHandler.Instance.IsInMessagePauseMode) && m.Modal.ActionCommand.CanExecute(null)){
                // The stock outro's primary command is Continue playing. Its secondary command opens the exit flow.
                if(timer.Elapsed(m.Modal,now,immediate:continuing))m.Modal.ActionCommand.Execute(null);
                return;
            }
        }
        timer.Reset();
    }
}
