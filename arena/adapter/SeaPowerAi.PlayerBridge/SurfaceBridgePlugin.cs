using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using BepInEx;
using BepInEx.Configuration;
using Newtonsoft.Json;
using UnityEngine.SceneManagement;
using SeaPowerAi.Adapter.Core;
using SeaPowerAi.Contracts;
using Globals = SeaPower.Globals;
using Taskforce = SeaPower.Taskforce;

namespace SeaPowerAi.PlayerBridge;

/// <summary>Player and opposing-side bridge, with opt-in companion controls.</summary>
[BepInPlugin("studio.heyu.seapower.ai.surface-bridge","Sea Power AI surface bridge",CommanderRelease.Version)]
public sealed class SurfaceBridgePlugin : BaseUnityPlugin
{
    // Keep in sync with companion/host/live.ts when changing the live bridge contract.
    private const string CompanionBridgeRevision="companion-54";
    private readonly Stopwatch lifetime=new Stopwatch();
    private readonly ManualResetEvent gameClosing=new ManualResetEvent(false);
    private readonly ManualResetEvent captureRequested=new ManualResetEvent(false);
    private readonly object linkActivation=new object();
    private int commandActors=1;
    private int maximumSimulationRate=1;
    private const int CommandTickMilliseconds=250;
    private string stopFile="";
    private string? linkDirectory;
    private string? engagementMode;
    private string? actorName;
    private bool radioEnabled,ownedPlatform;
    private string? companionRoot;
    private bool externalDevelopment;
    private volatile CompanionPreview? preview;
    private volatile CompanionScenario? scenario;
    private WorkshopHost? workshopHost;
    private Newtonsoft.Json.Linq.JObject? lastStartAllUnitsState;
    private volatile WorkshopMenu? workshopMenu;
    private volatile int captureGeneration;
    private volatile bool inEncyclopedia;
    private bool watchingScenes;
    private volatile NativeTacviewReplay? tacviewReplay;
    private bool CaptureEnabled=>!inEncyclopedia&&(workshopMenu?.Enabled??true);
    private NativeAirOperations? airOperations;
    private CommanderTraffic? commanderTraffic;
    private PlayerUnitControlMenu? playerControlMenu;
    private readonly Channel player=new Channel(),opponent=new Channel(true);
    private ConfigEntry<bool>? mainMenuPanelOpen;
    private enum Attach { Stop, Automatic, ManualRead, ManualEncoding, NextMission }
    private volatile int missionUnloads;
    private sealed class Channel
    {
        public readonly bool Opposing;
        public readonly CompanionMatchIdentity Identity=new CompanionMatchIdentity();
        public readonly CaptureReattachBudget Reattach=new CaptureReattachBudget();
        public readonly PlayerUnitControl? PlayerControl;
        public volatile Link? Active;
        public int PreviousMissionUnloads;
        public Channel(bool opposing=false){Opposing=opposing;if(!opposing)PlayerControl=new PlayerUnitControl();}
    }

    // One authenticated link and broker per taskforce. Unity owns native state.
    private sealed class Link : IDisposable
    {
        public readonly LatestPlayerCapture Mailbox=new LatestPlayerCapture();
        public readonly ManualResetEvent MainDrained=new ManualResetEvent(false);
        public NativePlayerObservationSource Source=null!;
        public NativeSurfaceNavigation Navigation=null!;
        public NativeSurfaceEngagement? Engagement;
        public NativeRadioIdentification? Radio;
        public NativePlatformControls? Controls;
        public NativeBattlefieldTelemetry? Telemetry;
        public NativeBattlefieldHooks? Hooks;
        public PlayerUnitControl? PlayerControl;
        public Action<string,string>? RecordDeckLaunchAircraft;
        public NativeJammingObservation? Jamming;
        public OpponentAssignmentLease? OpponentLease;
        public CinemaCamera? Cinema;
        public NativeReferenceBook? Reference;
        public bool RangeProjectionFailed;
        public NativeEngagementRange? EngagementRange;
        public NativeTerrainMap? TerrainMap;
        public readonly ConcurrentQueue<ReferenceRequest> FastReferencePending=new ConcurrentQueue<ReferenceRequest>();
        public readonly ConcurrentQueue<ReferenceRequest> TerrainReferencePending=new ConcurrentQueue<ReferenceRequest>();
        public readonly ConcurrentQueue<Dictionary<string,object?>> ReferenceAnswers=new ConcurrentQueue<Dictionary<string,object?>>();
        public SurfaceCommandBroker Broker=null!;
        public string StopFile="";
        public double Deadline,NextTick,NextCommandTick,NextDrain;
        public volatile bool StopRequested;
        public volatile bool PlayerMode;
        public volatile bool AutoExitOnCompletion;
        // Tri-state: -1 unset, 0 false, 1 true; written by transport worker, applied on Unity main thread.
        public volatile int StartAllUnits=-1;
        public bool ResetPlayerControlSequence;
        public volatile NativeTacviewReplay.MissionRecording? ReplayMission;
        public ConcurrentQueue<CommanderReport>? CommanderReports;
        public volatile CommanderPromptStatus? PromptScope;
        public CommanderPrompt? PromptToSend;
        public ConcurrentQueue<CommanderPromptStatus>? PromptReplies;
        public bool PublishedPause;
        // The worker replaces the whole side-local set; the game thread only reads it.
        public volatile HashSet<string>? CoastalShips;
        public HashSet<string>? LastProjectedCoastalShips;
        public volatile string? WorkerStopReason;
        public bool Selected,Drained,CleanupConfirmed;
        public int Generation;
        public long SelectedScene;
        public volatile string? StopReason;
        public string? StopDetail,CleanupException;
        public PlayerCapture? StopCapture;
        public CaptureFaultDiagnostic? CaptureFault;
        public bool CanReattach=>CleanupConfirmed && StopReason is ("operator_stop" or "transport_disconnected" or "watchdog_expired");
        public void Dispose() {Mailbox.Dispose();MainDrained.Dispose();}
    }

    // Only the desktop installer writes this pointer. Labs keep their own state
    // and never open the desktop client's preferences, queue or log.
    private string McpAssets(bool desktop)
    {
        if (desktop)
        {
            var pathFile=Path.Combine(Path.GetDirectoryName(typeof(SurfaceBridgePlugin).Assembly.Location),"SkynetMcp.path");
            if (File.Exists(pathFile))
            {
                var path=File.ReadAllText(pathFile,Encoding.UTF8).Trim();
                if (Path.IsPathRooted(path) && Directory.Exists(path)) return path;
                Logger.LogWarning("Missing Skynet MCP directory. Run Install.bat to repair the client.");
            }
        }
        return Directory.CreateDirectory(Path.Combine(Paths.ConfigPath,"SkynetMcp")).FullName;
    }

    private void Awake()
    {
        // One BepInEx entry point. A private duel never starts an HTTP listener.
        bool desktop=!UnityEngine.Application.isBatchMode && Environment.GetEnvironmentVariable("SKYNET_ARENA")!="1";
        Skynet.Core.Assets=McpAssets(desktop);
        Skynet.CommanderMcp.PluginLog=Logger;
        if (desktop)
        {
            Skynet.CommanderMcp.PlayerAiActive=()=>player.Active is {PlayerMode:true,Drained:false};
            gameObject.AddComponent<Skynet.McpHost>();
            Logger.LogInfo("Skynet MCP hosted by Commander / SurfaceCommandBroker");
            Logger.LogInfo("Skynet MCP client directory: "+Skynet.Core.Assets);
        }
        // A private lab can also run solo clock or campaign trials. Never attach
        // a second commander to those runs or load desktop provider preferences.
        if (UnityEngine.Application.isBatchMode && !string.IsNullOrEmpty(Environment.GetEnvironmentVariable("SEAPOWER_LAB_RUN_ID"))
            && Environment.GetEnvironmentVariable("SKYNET_ARENA")!="1") { enabled=false; return; }
        string backend=Environment.GetEnvironmentVariable("SPAI_SURFACE_COMMANDS") ?? "";
        // A normally launched game can opt in once via the private setup directory.
        // The worker verifies its marker before loading any bindings or offering a link.
        if(backend.Length==0 && Environment.GetEnvironmentVariable("SPAI_PLAYER_OBSERVER")!="yes")
        {
            companionRoot=Path.Combine(Paths.ConfigPath,"SeaPowerCompanion");
            mainMenuPanelOpen=Config.Bind("UI","Main menu panel open",true,"Remember whether the Commander panel is open on the main menu.");
            ownedPlatform=true;maximumSimulationRate=SurfaceCommandBroker.MaximumCompanionSimulationRate;engagementMode=NativeSurfaceEngagement.PlatformMode;radioEnabled=true;
            StartWorker();return;
        }
        ownedPlatform=backend==NativeSurfaceNavigation.OwnedPlatformBackendCode;
        if ((!ownedPlatform && backend!=NativeSurfaceNavigation.BackendCode && backend!=NativeSurfaceNavigation.GroupBackendCode) ||
            Environment.GetEnvironmentVariable("SPAI_SURFACE_COMMAND_CONSENT")!="yes" || Environment.GetEnvironmentVariable("SPAI_PLAYER_OBSERVER")=="yes")
        {enabled=false;return;}
        commandActors=backend==NativeSurfaceNavigation.GroupBackendCode ? 2 : 1;
        actorName=Environment.GetEnvironmentVariable("SPAI_SURFACE_ACTOR_NAME");
        if (actorName!=null && (ownedPlatform || commandActors!=1 || !ContractValidation.DisplayText(actorName))) {enabled=false;return;}
        string radioMode=Environment.GetEnvironmentVariable("SPAI_SURFACE_RADIO_IDENTIFICATION") ?? "";
        if (radioMode.Length>0)
        {
            if (commandActors!=1 || radioMode!=NativeRadioIdentification.Mode || Environment.GetEnvironmentVariable("SPAI_SURFACE_RADIO_CONSENT")!="yes") {enabled=false;return;}
            radioEnabled=true;
        }
        string pointMode=Environment.GetEnvironmentVariable("SPAI_SURFACE_ENGAGEMENTS") ?? "";
        if (pointMode.Length>0)
        {
            if ((ownedPlatform!=(pointMode==NativeSurfaceEngagement.PlatformMode)) || commandActors!=1 || Environment.GetEnvironmentVariable("SPAI_SURFACE_ENGAGEMENT_CONSENT")!="yes" ||
                !NativeSurfaceEngagement.SupportsMode(pointMode)) {enabled=false;return;}
            engagementMode=pointMode;
        }
        if (ownedPlatform && engagementMode==null) {enabled=false;return;}
        string? configuredRate=Environment.GetEnvironmentVariable("SPAI_SURFACE_MAX_SIMULATION_RATE");
        if (configuredRate!=null && (!int.TryParse(configuredRate,NumberStyles.None,CultureInfo.InvariantCulture,out maximumSimulationRate) ||
            (maximumSimulationRate!=1 && maximumSimulationRate!=2 && maximumSimulationRate!=5 && maximumSimulationRate!=10))) {enabled=false;return;}
        stopFile=Environment.GetEnvironmentVariable("SPAI_SURFACE_STOP_FILE") ?? "";
        if (!Path.IsPathRooted(stopFile)) {enabled=false;return;}
        linkDirectory=Environment.GetEnvironmentVariable("SPAI_SURFACE_LINK_DIRECTORY");
        if (linkDirectory!=null && (!ownedPlatform || !Path.IsPathRooted(linkDirectory))) {enabled=false;return;}
        StartWorker();
    }
    private void StartWorker()
    {
        Assembly? game=null;
        foreach (var assembly in AppDomain.CurrentDomain.GetAssemblies()) if (assembly.GetName().Name=="Seapower-Scripts") game=assembly;
        if (game==null) {enabled=false;return;}
        lifetime.Start();Assembly found=game;
        new Thread(()=>Run(found)) {IsBackground=true,Name="SeaPowerAi.SurfaceBridge.Worker"}.Start();
    }
    private static Dictionary<string,object?> Unavailable(ReferenceRequest request,string source)=>
        new Dictionary<string,object?>{{"request_id",request.RequestId},{"status",source+"_unavailable"}};
    private static bool IsRangeRequest(ReferenceRequest request)=>
        request.RangeActorId!=null || request.RangeWeaponId!=null || request.RangeTrackId!=null;
    private static bool IsTerrainRequest(ReferenceRequest request)=>
        !IsRangeRequest(request) && (request.TerrainCenter!=null || request.TerrainSpacingNmi!=null || request.SceneGeneration!=null);
    private static void EnqueueReferenceAnswer(Link link,Dictionary<string,object?> answer)
    {
        if(link.ReferenceAnswers.Count>=64)link.ReferenceAnswers.TryDequeue(out _);
        link.ReferenceAnswers.Enqueue(answer);
        link.Mailbox.Signal();
    }
    private static void EnqueueReference(Link link,ReferenceRequest request)
    {
        if(IsTerrainRequest(request))
        {
            if(link.TerrainReferencePending.Count>=8)
            {
                EnqueueReferenceAnswer(link,new Dictionary<string,object?>{{"request_id",request.RequestId},{"status","terrain_busy"}});
                return;
            }
            link.TerrainReferencePending.Enqueue(request);
            return;
        }
        if(link.FastReferencePending.Count>=32)
        {
            EnqueueReferenceAnswer(link,new Dictionary<string,object?>{{"request_id",request.RequestId},{"status","reference_busy"}});
            return;
        }
        link.FastReferencePending.Enqueue(request);
    }
    private void Update()
    {
        var menu=preview;var opposingLink=opponent.Active;
        // Also cover a bridge that becomes ready after DoLoad, including a direct development link.
        if(!watchingScenes&&(tacviewReplay!=null||menu!=null||player.Active!=null||opposingLink!=null)){
            watchingScenes=true;
            tacviewReplay?.Start();
            SceneManager.sceneLoaded+=MissionSceneLoaded;SceneManager.sceneUnloaded+=MissionSceneUnloaded;
            var mission=SceneManager.GetSceneByName("mission");
            if(mission.IsValid()&&mission.isLoaded)MissionSceneLoaded(mission,LoadSceneMode.Additive);
        }
        menu?.Start();
        workshopMenu?.Tick(lifetime.Elapsed.TotalSeconds,inEncyclopedia);
        if(!inEncyclopedia&&player.Active==null){
            var hostState=workshopHost?.State;
            if(!ReferenceEquals(hostState,lastStartAllUnitsState)){
                lastStartAllUnitsState=hostState;
                if(hostState?["startAllUnits"]?.Type==Newtonsoft.Json.Linq.JTokenType.Boolean)
                    player.PlayerControl?.SetDefaultToAi((bool)hostState["startAllUnits"]!);
            }
        }
        menu?.SetWorking(CaptureEnabled);
        if(menu!=null){
            commanderTraffic??=new CommanderTraffic(Logger,QueueCommanderPrompt);
            commanderTraffic.SetEnabled(CaptureEnabled);
            if(playerControlMenu==null){playerControlMenu=new PlayerUnitControlMenu(ActivePlayerUnitControl,Logger);playerControlMenu.Start();}
        }
        if(menu!=null && CaptureEnabled && airOperations==null){airOperations=new NativeAirOperations();airOperations.Start(ControlsAirOperations);}
        var playerLink=player.Active;
        // A player can still edit orders on the paused plot. Coalesce input edges into the next observation.
        if((playerLink?.PublishedPause==true || opposingLink?.PublishedPause==true) &&
            (UnityEngine.Input.anyKeyDown || UnityEngine.Input.GetMouseButtonUp(0) || UnityEngine.Input.GetMouseButtonUp(1))){
            if(playerLink!=null)playerLink.PublishedPause=false;if(opposingLink!=null)opposingLink.PublishedPause=false;}
        TickLink(playerLink);
        if(commanderTraffic is {} traffic&&CaptureEnabled){
            var livePlayer=TrafficLink(playerLink);
            if(livePlayer?.PromptReplies is {} replies&&!replies.IsEmpty){
                for(int i=0;i<4&&replies.TryDequeue(out var receipt);i++)traffic.ReceivePromptStatus(receipt);
            }
            if(livePlayer?.CommanderReports is {} reports&&!reports.IsEmpty){
                for(int i=0;i<4&&reports.TryDequeue(out var line);i++)traffic.Receive(line);
            }
            bool playerAi=livePlayer?.PlayerMode??((bool?)workshopHost?.State?["player"]==true);
            traffic.UpdatePrompt(playerAi,livePlayer?.PromptScope);
        }
        TickLink(opposingLink);
        if(menu!=null&&CaptureEnabled){
            double now=lifetime.Elapsed.TotalSeconds;
            menu.AutoExit.Tick(now);menu.Briefings.Tick(now);
        }
        // A stock scenario can launch with capture switched off. Opposing AI still waits for its own link.
        if(menu!=null&&(CaptureEnabled||externalDevelopment&&workshopHost?.State!=null))
            scenario?.Tick(menu,opposingLink is {Drained:false,StopReason:null,WorkerStopReason:null,NextTick:>0});
    }
    private static Link? TrafficLink(Link? link)=>link is {Drained:false,StopRequested:false,StopReason:null,WorkerStopReason:null}?link:null;
    private PlayerUnitControlMenu.ActiveState? ActivePlayerUnitControl()
    {
        if (!CaptureEnabled || TrafficLink(player.Active) is not {Selected:true,PlayerMode:true,PlayerControl:{} control} link) return null;
        return new PlayerUnitControlMenu.ActiveState(link.Source,control,()=>{link.PublishedPause=false;link.NextTick=0;});
    }
    private bool QueueCommanderPrompt(CommanderPrompt prompt)=>CaptureEnabled&&
        TrafficLink(player.Active) is {PlayerMode:true,PromptScope:{} scope} link&&scope.Matches(prompt)&&
        Interlocked.CompareExchange(ref link.PromptToSend,prompt,null)==null;

    private void SetCaptureEnabled(bool enabled){
        var ui=workshopMenu;if(ui==null||ui.Enabled==enabled)return;
        ui.Enabled=enabled;RefreshCapture();
    }
    private void RefreshCapture(){
        captureGeneration++;
        bool enabled=CaptureEnabled;
        if(enabled)captureRequested.Set();
        else{captureRequested.Reset();airOperations?.Stop();airOperations=null;}
        preview?.SetWorking(enabled);
    }
    private void SetEncyclopedia(bool value){
        if(inEncyclopedia==value)return;
        inEncyclopedia=value;
        if(value){BeforeMissionUnload();workshopMenu?.Detach();}
        RefreshCapture();
    }
    private void MissionSceneLoaded(Scene scene,LoadSceneMode mode){if(scene.name=="mission"){
        SetEncyclopedia(Globals._inMuseum);if(!inEncyclopedia)tacviewReplay?.Enter(scene);
    }}
    private void MissionSceneUnloaded(Scene scene){if(scene.name=="mission"){
        tacviewReplay?.Exit(scene);commanderTraffic?.Reset();SetEncyclopedia(false);
    }}
    private bool MissionLoading(string path){
        SetEncyclopedia(Globals._inMuseum);
        if(inEncyclopedia)return false;
        commanderTraffic?.Reset();
        var ui=workshopMenu;if(ui==null)return true;ui.InMission=true;ui.MissionPath=path;ui.Refresh();
        // A pre-mission master change can still be queued. The host checks it before consuming the mission path.
        if(ui.Enabled||workshopHost!.State!=null)workshopHost!.Send(new{action="mission",path});
        return true;
    }
    private bool ControlsAirOperations(Taskforce side)=>
        ReferenceEquals(side,Globals._playerTaskforce)&&player.Active is {PlayerMode:true,Drained:false,StopRequested:false,StopReason:null,WorkerStopReason:null} ||
        ReferenceEquals(side,Globals._enemyTaskforce)&&opponent.Active is {PlayerMode:true,Selected:true,Drained:false,StopRequested:false,StopReason:null,WorkerStopReason:null};
    private void TickLink(Link? link)
    {
        if (link==null || link.Drained) return;
        double now=lifetime.Elapsed.TotalSeconds;
        if(!CaptureEnabled||link.Generation!=captureGeneration)StopMain(link,"operator_stop");
        else if (link.WorkerStopReason is string workerReason) StopMain(link,workerReason);
        else if (link.StopRequested) StopMain(link,"operator_stop");
        else if (now>=link.Deadline) StopMain(link,"watchdog_expired");
        if (link.StopReason!=null) {DrainStopping(link);return;}
        if(link.Selected&&link.Cinema!=null)link.Cinema.Tick(link.SelectedScene,link.PlayerMode);
        if(link.Selected)
        {
            if(!link.FastReferencePending.IsEmpty)
            {
                long startTick=Stopwatch.GetTimestamp();
                double tickLimit=2.0*(Stopwatch.Frequency/1000.0);
                for(int processed=0;processed<8 && (processed==0 || (Stopwatch.GetTimestamp()-startTick)<tickLimit) && link.FastReferencePending.TryDequeue(out var request);processed++)
                {
                    Dictionary<string,object?> answer;
                    if(IsRangeRequest(request))
                    {
                        try {answer=link.EngagementRange?.Preview(request)??Unavailable(request,"engagement_range");}
                        catch(Exception e) when(!(e is OutOfMemoryException)){answer=Unavailable(request,"engagement_range");}
                    }
                    else
                    {
                        try {answer=link.Reference?.Lookup(request)??Unavailable(request,"reference");}
                        catch(Exception e) when (!(e is OutOfMemoryException)){answer=Unavailable(request,"reference");}
                    }
                    EnqueueReferenceAnswer(link,answer);
                }
            }
            if(link.TerrainMap==null && link.TerrainReferencePending.TryDequeue(out var terrainRequest))
            {
                link.TerrainMap=link.Navigation.ReadTerrainMap(terrainRequest);
                if(link.TerrainMap==null)EnqueueReferenceAnswer(link,Unavailable(terrainRequest,"terrain"));
            }
            if(link.TerrainMap is NativeTerrainMap map)
            {
                if(map.ReadStep(2.0) is { } mapped){link.TerrainMap=null;EnqueueReferenceAnswer(link,mapped);}
            }
        }
        if(link.Selected && link.OpponentLease is { } lease)
        {
            try {lease.Sync(link.PlayerMode);}
            catch (Exception exception) when (!(exception is OutOfMemoryException))
            {StopMain(link,"opponent_boundary_fault",exception.GetType().Name);DrainStopping(link);return;}
        }
        if(link.PlayerControl is { } unitControl)
        {
            if(link.ResetPlayerControlSequence){unitControl.ResetLinkSequence();link.ResetPlayerControlSequence=false;}
            int startAll=link.StartAllUnits;
            if(startAll>=0 && unitControl.SetDefaultToAi(startAll==1))
            {
                link.PublishedPause=false;
                link.NextTick=0;
            }
        }
        if (link.Selected && link.Broker.HasPendingRadio) link.Broker.PollPendingRadio(lifetime.ElapsedMilliseconds);
        bool captureDue=now>=link.NextTick,commandDue=link.Selected && now>=link.NextCommandTick;
        if (!captureDue && !commandDue) return;
        var reader=link.Source;var executor=link.Navigation;var commands=link.Broker;
        string phase="native_dispatch";
        try
        {
            if (commandDue)
            {
                double rate=reader.CurrentSimulationRate;
                link.NextCommandTick=now+(rate==0 ? 1 : CommandTickMilliseconds/1000.0);
                bool allowed=companionRoot!=null ? SurfaceCommandBroker.AllowsCompanionCommandRate(rate) : SurfaceCommandBroker.AllowsCommandRate(rate,maximumSimulationRate);
                // Refuse a command if compression rose after the host's last observation; don't apply it later.
                if ((allowed || companionRoot!=null) && commands.ApplyNext(lifetime.ElapsedMilliseconds,allowed))link.PublishedPause=false;
            }
            if (!captureDue) return;
            phase="native_capture";link.NextTick=now+1; // Full observations remain at 1 Hz.
            link.Hooks?.Start();
            link.Jamming?.Start();
            var coastalShips=link.CoastalShips;
            if(link.PublishedPause && ReferenceEquals(coastalShips,link.LastProjectedCoastalShips) && link.Hooks?.PictureChanged!=true && reader.SamePausedPicture())return;
            if (link.Selected) commands.PollNative();
            var capture=reader.Capture(lifetime.ElapsedMilliseconds);
            if (capture.State==CaptureState.Snapshot)
            {
                if (!link.Selected)
                {
                    // Platform mode admits current owned units by capability, not a frozen roster.
                    // Legacy navigation still requires the exact configured independent actor(s).
                    var companion=link.Controls?.Companion;
                    bool armed=ownedPlatform ? executor.TrySelectOwnedPlatform(capture.Observation!,companion!.CanBootstrap) :
                        executor.TrySelectFromObservation(capture.Observation!,commandActors,actorName,out _);
                    if (armed)
                    {link.Selected=true;link.SelectedScene=capture.SceneGeneration;}
                    link.Mailbox.Publish(PlayerCapture.AwaitingCommandActor(capture.SceneGeneration));
                    return; // Publish only the subsequently rebuilt immutable command profile.
                }
                if (capture.SceneGeneration!=link.SelectedScene) {StopMain(link,"scene_changed");DrainStopping(link);return;}
                phase="native_projection";
                using (reader.BeginProjection())
                {
                    link.Controls?.ProjectCapabilities(capture.Observation!);
                    executor.ProjectCapabilities(capture.Observation!);
                    link.Engagement?.ProjectCapabilities(capture.Observation!);
                    link.Radio?.ProjectCapabilities(capture.Observation!);
                    link.Hooks?.Capture(capture.Observation!);
                    link.Jamming?.Project(capture.Observation!);
                    executor.ProjectCourseTerrain(capture.Observation!,capture.CapturedWallMilliseconds,coastalShips);
                    link.LastProjectedCoastalShips=coastalShips;
                    link.Controls?.Companion?.Project(capture.Observation!,executor,link.RecordDeckLaunchAircraft);
                    link.PlayerControl?.Observe(capture.Observation!);
                    if(link.Reference!=null&&!link.RangeProjectionFailed){
                        try{link.Reference.ProjectRanges(capture.Observation!,reader.ReferenceRevision);}
                        catch(Exception e) when(!(e is OutOfMemoryException)){
                            link.RangeProjectionFailed=true;Logger.LogWarning("contact_reference_ranges_unavailable");
                        }
                    }
                    if(link.Cinema!=null)link.Cinema.Observe(capture.Observation!);
                    else if(ReferenceEquals(link,opponent.Active))player.Active?.Cinema?.ObserveOpponent(capture.Observation!);
                }
                link.ReplayMission??=tacviewReplay?.Mission;
                link.Mailbox.Publish(capture);
                link.PublishedPause=companionRoot!=null && capture.Observation!.SimulationRate==0;
            }
            else if (link.Selected || capture.State==CaptureState.Fault) {link.CaptureFault=capture.Fault;StopMain(link,capture.ReasonCode);DrainStopping(link);}
            else link.Mailbox.Publish(capture);
        }
        catch (Exception exception) when (!(exception is OutOfMemoryException))
        {StopMain(link,phase+"_fault",exception.GetType().Name);DrainStopping(link);}
    }
    private void StopMain(Link link,string reason,string? detail=null)
    {
        if (link.StopReason!=null) return;
        link.StopReason=reason;link.StopDetail=detail;
        link.PromptScope=null;Interlocked.Exchange(ref link.PromptToSend,null);
        link.Cinema?.Stop(reason!="scene_changed"&&reason!="game_destroyed");
        bool hooksStopped=true;
        try {link.CleanupConfirmed=link.Broker.TryStop(out _);}
        catch (Exception exception) when (!(exception is OutOfMemoryException))
        {link.CleanupException=exception.GetType().Name;}
        try {link.Hooks?.Stop();}
        catch (Exception exception) when (!(exception is OutOfMemoryException))
        {hooksStopped=false;link.CleanupException=exception.GetType().Name;}
        try {link.Jamming?.Stop();}
        catch (Exception exception) when (!(exception is OutOfMemoryException))
        {hooksStopped=false;link.CleanupException=exception.GetType().Name;}
        try {link.OpponentLease?.Stop();}
        catch (Exception exception) when (!(exception is OutOfMemoryException))
        {hooksStopped=false;link.CleanupException=exception.GetType().Name;}
        link.CleanupConfirmed=link.CleanupConfirmed&&hooksStopped;
        try {link.StopCapture=link.Source.Invalidate(reason);}
        catch (Exception exception) when (!(exception is OutOfMemoryException))
        {link.CleanupConfirmed=false;link.CleanupException??=exception.GetType().Name;}
    }
    private void BeforeMissionUnload(){commanderTraffic?.Reset();foreach(var channel in new[]{player,opponent})if(channel.Active is {Drained:false} link)StopMain(link,"scene_changed");}
    private void AfterMissionUnload(){
        player.Identity.Invalidate();opponent.Identity.Invalidate();player.PlayerControl?.Clear();missionUnloads++;
        if(workshopMenu is {} ui){
            ui.InMission=false;ui.MissionPath=null;ui.Refresh();
            if(ui.Enabled||workshopHost!.State!=null)workshopHost!.Send(new{action="unload"});
        }
    }
    private void DrainStopping(Link link,bool force=false)
    {
        if (link.Drained) return;
        if (!force && lifetime.Elapsed.TotalSeconds<link.NextDrain) return;
        link.NextDrain=lifetime.Elapsed.TotalSeconds+.25;
        try
        {
            var commands=link.Broker;
            if (link.WorkerStopReason!=null || force) commands.DiscardUnappliedAfterTransportFailure();
            else for (int i=0;i<8 && commands.ApplyNext(lifetime.ElapsedMilliseconds);i++) { }
            // Wake the worker to flush bounded outcomes while the main thread drains rejected
            // pending applications. No disk probe, network or joining happens here.
            if (link.StopCapture!=null) link.Mailbox.Publish(link.StopCapture);
            if (!commands.HasPendingApplications) FinishDrain(link);
        }
        catch (Exception exception) when (!(exception is OutOfMemoryException))
        {link.CleanupConfirmed=false;link.CleanupException??=exception.GetType().Name;FinishDrain(link);}
    }
    private static void FinishDrain(Link link)
    {link.Drained=true;link.Mailbox.CloseAfterPending();link.MainDrained.Set();}
    private void OnDestroy()
    {
        Skynet.CommanderMcp.Reset();
        Skynet.CommanderMcp.PlayerAiActive=null;
        Skynet.CommanderMcp.PluginLog=null;
        if(watchingScenes){SceneManager.sceneLoaded-=MissionSceneLoaded;SceneManager.sceneUnloaded-=MissionSceneUnloaded;}
        lock(linkActivation)gameClosing.Set();
        try{
            workshopMenu?.Detach();
            airOperations?.Stop();
            commanderTraffic?.Stop();
            preview?.Stop();
            tacviewReplay?.Stop();
        }finally{
            foreach(var channel in new[]{player,opponent})if(channel.Active is {Drained:false} link){StopMain(link,"game_destroyed");DrainStopping(link,force:true);}
            NativeBattlefieldHooks.UnpatchAll();
            NativeJammingObservation.UnpatchAll();
            CinemaCameraInput.UnpatchAll();
            CinemaNativeCues.UnpatchAll();
            PlayerUnitControlMenu.Stop();
            workshopHost?.Dispose();
            CleanupOwnDiscoveryDirectory();
        }
    }
    private string? ownedDiscoveryDirectory;
    private void CleanupOwnDiscoveryDirectory()
    {
        if (string.IsNullOrEmpty(ownedDiscoveryDirectory)) return;
        try { if (Directory.Exists(ownedDiscoveryDirectory)) Directory.Delete(ownedDiscoveryDirectory, true); }
        catch (Exception e) when (!(e is OutOfMemoryException)) { }
    }
    private static void PruneStaleDiscoveryDirectories(string parentDirectory)
    {
        try
        {
            if (!Directory.Exists(parentDirectory)) return;
            var cutoff = DateTime.UtcNow.AddHours(-24);
            foreach (var dir in Directory.GetDirectories(parentDirectory))
            {
                string name = Path.GetFileName(dir);
                if (name.Length != 32) continue;
                bool hex = true;
                for (int i = 0; i < 32; i++)
                {
                    char c = name[i];
                    if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) { hex = false; break; }
                }
                if (!hex) continue;
                string previewFile = Path.Combine(dir, "preview");
                DateTime lastWrite = File.Exists(previewFile) ? File.GetLastWriteTimeUtc(previewFile) : Directory.GetLastWriteTimeUtc(dir);
                if (lastWrite < cutoff)
                {
                    try { Directory.Delete(dir, true); }
                    catch (Exception e) when (!(e is OutOfMemoryException)) { }
                }
            }
        }
        catch (Exception e) when (!(e is OutOfMemoryException)) { }
    }
    private static double Duration(string? text)=>text=="off" ? double.PositiveInfinity :
        double.TryParse(text,NumberStyles.Float,CultureInfo.InvariantCulture,out double seconds) &&
        !double.IsNaN(seconds) && !double.IsInfinity(seconds) ? Math.Max(10,seconds) : 3600;

    private void Run(Assembly game)
    {
        string phase="private_bootstrap";
        try
        {
            string package=Path.GetDirectoryName(typeof(SurfaceBridgePlugin).Assembly.Location)!;
            bool packaged=companionRoot!=null&&File.Exists(Path.Combine(package,"runtime","node.exe"));
            // Play in the source host can launch the sandbox with a scenario ticket.
            // Only the locally staged dev item may delegate to that existing host.
            externalDevelopment=packaged&&Environment.GetEnvironmentVariable("SPAI_EXTERNAL_DEV_HOST")=="1"&&File.Exists(Path.Combine(package,".commander-development"));
            if(externalDevelopment)packaged=false;
            if(!packaged&&companionRoot!=null&&!File.Exists(Path.Combine(companionRoot,"enabled")))return;
            Logger.LogInfo("surface_bridge_worker_started"); // Bounded worker-only diagnostics; no secrets/payloads/native messages.
            string portText=Environment.GetEnvironmentVariable("SPAI_SURFACE_PORT") ?? "";
            string secret=Environment.GetEnvironmentVariable("SPAI_SURFACE_KEY") ?? "";
            Environment.SetEnvironmentVariable("SPAI_SURFACE_KEY",null);
            phase="assembly_fingerprint";
            string hash;
            using (var stream=File.OpenRead(game.Location)) using (var sha=SHA256.Create())
                hash=BitConverter.ToString(sha.ComputeHash(stream)).Replace("-","").ToLowerInvariant();
            if (!NativePlayerObservationSource.IsSupportedAssembly(hash,game.ManifestModule.ModuleVersionId.ToString("D"))){
                Logger.LogWarning("Unsupported Sea Power build. This Commander bridge supports 0.9.3/build 261116 and 0.9.3/build 261216. Update Commander and restart the game.");return;
            }
            if(packaged){
                string data=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"SeaPowerSkynet","Commander");
                if(Environment.GetEnvironmentVariable("SKYNET_ARENA")=="1" &&
                    Environment.GetEnvironmentVariable("SEAPOWER_LAB_MAILBOX") is string mailbox &&
                    File.Exists(Path.Combine(Paths.GameRootPath,"headless-lab.json")))
                    data=Path.Combine(Path.GetDirectoryName(mailbox)!,"commander");
                string discoveryParent=Path.Combine(data,"discovery");
                PruneStaleDiscoveryDirectories(discoveryParent);
                companionRoot=Path.Combine(discoveryParent,Guid.NewGuid().ToString("N"));
                ownedDiscoveryDirectory=companionRoot;
                workshopHost=new WorkshopHost(package,Paths.GameRootPath,data,companionRoot);
                // Restore before publishing the menu or starting the capture workers, even when the user
                // goes straight into a mission. Only the companion writes this preference.
                bool enabled=Environment.GetEnvironmentVariable("SKYNET_ARENA")=="1" && File.Exists(Path.Combine(Paths.GameRootPath,"headless-lab.json"));
                bool startAll=true;
                try{
                    var prefs=Newtonsoft.Json.Linq.JObject.Parse(File.ReadAllText(Path.Combine(data,"play-mode.json")));
                    var saved=prefs["master"];
                    enabled=saved?.Type==Newtonsoft.Json.Linq.JTokenType.Boolean&&(bool)saved;
                    var savedStart=prefs["startAllUnits"];
                    if(savedStart?.Type==Newtonsoft.Json.Linq.JTokenType.Boolean)startAll=(bool)savedStart;
                }
                catch(Exception e) when(e is IOException or UnauthorizedAccessException or JsonException or InvalidCastException){}
                player.PlayerControl?.SetDefaultToAi(startAll);
                workshopMenu=new WorkshopMenu(workshopHost,SetCaptureEnabled,()=>mainMenuPanelOpen?.Value??true,v=>{if(mainMenuPanelOpen!=null)mainMenuPanelOpen.Value=v;}){Enabled=enabled};
                if(enabled){captureRequested.Set();workshopHost.Send(new{action="status"});}
            }else if(externalDevelopment){
                string path=Path.Combine(companionRoot!,"native-settings.key");
                var info=new FileInfo(path);
                if(info.Length!=64||(info.Attributes&FileAttributes.ReparsePoint)!=0)throw new InvalidDataException("invalid_native_settings_key");
                string key=File.ReadAllText(path);
                if(!System.Text.RegularExpressions.Regex.IsMatch(key,"\\A[a-f0-9]{64}\\z")||
                    !int.TryParse(Environment.GetEnvironmentVariable("COMPANION_PORT"),out int uiPort)||uiPort<1||uiPort>65535)
                    throw new InvalidDataException("invalid_native_settings_bootstrap");
                workshopHost=new WorkshopHost(package,Paths.GameRootPath,"","",key,uiPort);
                workshopMenu=new WorkshopMenu(workshopHost,SetCaptureEnabled,()=>mainMenuPanelOpen?.Value??true,v=>{if(mainMenuPanelOpen!=null)mainMenuPanelOpen.Value=v;});
                workshopHost.Send(new{action="status"});
            }
            if(companionRoot!=null){
                if(!packaged)PruneStaleDiscoveryDirectories(companionRoot);
                linkDirectory=Path.Combine(companionRoot,Guid.NewGuid().ToString("N"));
                if(!packaged)ownedDiscoveryDirectory=linkDirectory;
                Directory.CreateDirectory(linkDirectory);
                tacviewReplay=new NativeTacviewReplay(Paths.GameRootPath,Logger);
                preview=new CompanionPreview(game,linkDirectory,BeforeMissionUnload,AfterMissionUnload,
                    ()=>player.Active is {PlayerMode:true,Drained:false,StopRequested:false,StopReason:null,WorkerStopReason:null},
                     ()=>player.Active is {AutoExitOnCompletion:true,Drained:false,StopRequested:false,StopReason:null,WorkerStopReason:null},MissionLoading,workshopMenu!=null);
                if(workshopMenu!=null)preview.SelectedFile=path=>{if(workshopMenu is {Enabled:true,InMission:false})workshopHost!.Send(new{action="selection",path});};
                string opponentDirectory=Path.Combine(linkDirectory,"opponent");Directory.CreateDirectory(opponentDirectory);
                new Thread(()=>RunOffers(game,opponent,opponentDirectory,Attach.Automatic)) {IsBackground=true,Name="SeaPowerAi.OpponentBridge.Worker"}.Start();
                try{scenario=CompanionScenario.Read(companionRoot,Paths.GameRootPath);}catch(Exception e) when(!(e is OutOfMemoryException)){Logger.LogWarning("companion_scenario_ticket_unavailable");}}
            phase="initial_ticket";
            var mode=Attach.Automatic;
            if (portText.Length!=0 || secret.Length!=0)
            {
                var (port,key)=DecodeTicket(portText,secret);secret="";
                mode=RunLink(game,player,port,key,stopFile,Duration(Environment.GetEnvironmentVariable("SPAI_SURFACE_SECONDS")),mode);
            }
            else if (linkDirectory==null) throw new InvalidDataException("missing_surface_bootstrap");
            phase="attach_rendezvous";
            if(linkDirectory!=null)RunOffers(game,player,linkDirectory,mode);
        }
        catch (Exception exception) when (!(exception is OutOfMemoryException))
        {
            Logger.LogWarning("surface_bridge_bootstrap_failed_phase="+phase+";exception="+exception.GetType().Name);
        }
    }

    private void RunOffers(Assembly game,Channel channel,string directory,Attach mode)
    {
        try{
            var wake=new WaitHandle[]{gameClosing,captureRequested};
            while(mode!=Attach.Stop&&!gameClosing.WaitOne(0)){
                while(!CaptureEnabled){
                    if(!externalDevelopment||channel.Opposing){if(WaitHandle.WaitAny(wake)==0)return;continue;}
                    if(WaitHandle.WaitAny(wake,CommandTickMilliseconds)==0)return;
                    preview?.Publish(lifetime.ElapsedMilliseconds);
                }
                int generation=captureGeneration;
                var ticket=WaitForOffer(channel,directory,mode,generation);
                if(ticket==null){if(gameClosing.WaitOne(0))return;mode=Attach.Automatic;continue;}
                var (port,key,stop,seconds)=ticket.Value;
                if(!CaptureEnabled||generation!=captureGeneration){Array.Clear(key,0,key.Length);continue;}
                mode=RunLink(game,channel,port,key,stop,seconds,mode,generation);
            }
        }catch(Exception e) when(!(e is OutOfMemoryException)){Logger.LogWarning("surface_bridge_offer_failed;opposing="+channel.Opposing+";exception="+e.GetType().Name);}
    }

    private static (int port,byte[] key) DecodeTicket(string portText,string secret)
    {
        if (!int.TryParse(portText,NumberStyles.None,CultureInfo.InvariantCulture,out int port) || port<1 || port>65535 || secret.Length!=44)
            throw new InvalidDataException("invalid_surface_attach_ticket");
        byte[] key=Convert.FromBase64String(secret);
        if (key.Length==32) return (port,key);
        Array.Clear(key,0,key.Length);throw new InvalidDataException("invalid_surface_attach_key");
    }

    private (int port,byte[] key,string stop,double seconds)? WaitForOffer(Channel channel,string directory,Attach mode,int generation)
    {
        // Don't reopen on the debriefing scene. The native unload callback retires the old mission's entire object universe.
        if(mode==Attach.NextMission)
            while(missionUnloads==channel.PreviousMissionUnloads){if(gameClosing.WaitOne(CommandTickMilliseconds)||generation!=captureGeneration)return null;if(!channel.Opposing)preview?.Publish(lifetime.ElapsedMilliseconds);}
        if(!channel.Opposing)preview?.Publish(lifetime.ElapsedMilliseconds);
        string nonce=Guid.NewGuid().ToString("N"),ready=Path.Combine(directory,"ready");
        string request=Path.Combine(directory,"request-"+nonce);
        string readyText=nonce+"\n"+CompanionBridgeRevision;
        if(mode==Attach.ManualRead)readyText+="\nnative_capture_failed";
        if(mode==Attach.ManualEncoding)readyText+="\nobservation_encoding_failed";
        File.WriteAllText(ready+".tmp",readyText);File.Move(ready+".tmp",ready);
        try
        {
            while (!gameClosing.WaitOne(CommandTickMilliseconds))
            {
                if(generation!=captureGeneration||!CaptureEnabled)return null;
                if(!channel.Opposing)preview?.Publish(lifetime.ElapsedMilliseconds);
                if (!File.Exists(request)) continue;
                string[] lines;
                try {lines=new FileInfo(request).Length<=128 ? File.ReadAllLines(request) : Array.Empty<string>();}
                catch (FileNotFoundException) {continue;} // Host cancelled before consumption.
                File.Delete(request); // Remove the one-time key before connecting.
                try
                {
                    if (lines.Length!=4 || lines[3]!=CompanionBridgeRevision) throw new InvalidDataException("invalid_surface_attach_ticket");
                    var (port,key)=DecodeTicket(lines[0],lines[1]);
                    return (port,key,Path.Combine(directory,"stop-"+nonce),Duration(lines[2]));
                }
                catch (Exception exception) when (exception is FormatException || exception is InvalidDataException)
                {Logger.LogWarning("surface_bridge_attach_ticket_invalid");}
            }
            return null;
        }
        finally {File.Delete(ready);File.Delete(request);}
    }

    private Attach RunLink(Assembly game,Channel channel,int port,byte[] key,string stop,double seconds,Attach mode,int generation=0)
    {
        int unloadsAtAttach=missionUnloads;
        var link=new Link {StopFile=stop,Deadline=lifetime.Elapsed.TotalSeconds+seconds,Generation=generation};
        SurfaceBridgePublisher? publisher=null;
        string phase="native_bindings";
        bool published=false;
        try
        {
            bool objectives=companionRoot!=null || Environment.GetEnvironmentVariable("SPAI_SURFACE_OBJECTIVES")==PlayerMissionObjectivesReader.CapabilityCode;
            bool briefing=companionRoot!=null || Environment.GetEnvironmentVariable("SPAI_SURFACE_MISSION_BRIEFING")==NativeMissionBriefingReader.CapabilityCode;
            string wireSession="link-"+Guid.NewGuid().ToString("N").Substring(0,8);
            link.Source=new NativePlayerObservationSource(game,wireSession,allowSurfaceCommands:true,capturePlayerObjectives:objectives,
                captureMissionBriefing:briefing,surfaceEngagementMode:engagementMode,enableRadioIdentification:radioEnabled,
                  companionIdentity:companionRoot!=null?channel.Identity:null,maximumCommandRate:maximumSimulationRate,opposing:channel.Opposing)
            {
                CollectClassificationDiagnostics=false,
            };
            if(companionRoot!=null)link.Jamming=new NativeJammingObservation(link.Source,Logger);
            link.Navigation=new NativeSurfaceNavigation(game,link.Source,requireExplicitSelection:true);
            link.Navigation.IsScenarioWaypoint=ScenarioWaypoints.Contains;
            link.Engagement=engagementMode==null ? null : new NativeSurfaceEngagement(game,link.Source,observeNativeEngagements:companionRoot!=null);
            link.Radio=radioEnabled&&!channel.Opposing ? new NativeRadioIdentification(game,link.Source) : null;
            link.Controls=ownedPlatform ? new NativePlatformControls(game,link.Source) : null;
            if (link.Controls!=null) link.Controls.Companion=new NativeCompanionOrders(game,link.Source);
            var battlefield=link.Controls==null ? null : new NativeBattlefieldTelemetry(game,link.Source);
            link.Telemetry=battlefield;
            if(!channel.Opposing&&companionRoot!=null&&linkDirectory!=null&&battlefield!=null){try{
                link.Cinema=new CinemaCamera(new CinemaLink(linkDirectory,wireSession),link.Source,battlefield,
                    ()=>opponent.Active is {Selected:true,Drained:false,StopReason:null,WorkerStopReason:null,Source:{} s,Telemetry:{} t} opp?(s,t,opp.SelectedScene):null);
                battlefield.PresentationCue=link.Cinema.Offer;
                battlefield.PresentationIntercept=(actor,track)=>link.Cinema.Detail("intercept",actor,track);
            }catch(Exception e) when(!(e is OutOfMemoryException)){Logger.LogWarning("cinematic_bindings_unavailable");}}
            else if(channel.Opposing&&companionRoot!=null&&battlefield!=null){
                battlefield.PresentationCue=e=>player.Active?.Cinema?.OfferOpponent(e);
                battlefield.PresentationIntercept=(actor,track)=>player.Active?.Cinema?.DetailOpponent("intercept",actor,track);
            }
            if (briefing || battlefield!=null) link.Hooks=new NativeBattlefieldHooks(game,battlefield,link.Navigation,
                 companionRoot==null&&Environment.GetEnvironmentVariable("SPAI_SURFACE_DISMISS_MISSION_POPUPS")=="yes",companionRoot!=null?new NativeLandingObservation(game,link.Source):null,
                  companionRoot!=null?new NativeTakeoffObservation(game,link.Source):null,opposing:channel.Opposing,openings:preview?.Openings,engagement:link.Engagement);
            if(channel.Opposing)link.OpponentLease=new OpponentAssignmentLease(new NativeTacticalDoctrine(game));
            if(!channel.Opposing&&companionRoot!=null&&channel.PlayerControl is {} control){
                link.PlayerControl=control;
                link.ResetPlayerControlSequence=true;
                link.RecordDeckLaunchAircraft=control.RecordDeckLaunchAircraft;
            }
            link.Broker=new SurfaceCommandBroker(link.Navigation,link.Engagement,link.Radio,link.Controls,link.PlayerControl) {DeferRadioPlotMs=2000};
            if(companionRoot!=null)
                try {link.Reference=new NativeReferenceBook(game);}
                catch(MissingMemberException) {Logger.LogWarning("resolved_reference_bindings_unavailable");}
            if(companionRoot!=null&&link.Engagement is {PlatformCommand:true} engagement)
                link.EngagementRange=new NativeEngagementRange(game,link.Source,engagement);
            phase="authenticated_transport_start";
            if(!channel.Opposing&&preview!=null){
                link.CommanderReports=new ConcurrentQueue<CommanderReport>();
                link.PromptReplies=new ConcurrentQueue<CommanderPromptStatus>();
            }
            try {publisher=new SurfaceBridgePublisher(port,key,link.Broker,()=>lifetime.ElapsedMilliseconds,
                 link.Reference==null&&link.EngagementRange==null&&!link.Navigation.HasTerrainMap?null:new Action<ReferenceRequest>(request=>EnqueueReference(link,request)),link.Navigation.HasTerrainMap,link.EngagementRange!=null,
                   companionRoot!=null?new Action<bool,bool,bool>((commander,autoExit,startAllUnits)=>{
                       if(!commander)link.PromptScope=null;
                       link.PlayerMode=commander;link.AutoExitOnCompletion=!channel.Opposing&&autoExit;
                       if(!channel.Opposing)link.StartAllUnits=startAllUnits?1:0;
                   }):null,
                     link.Navigation.HasTerrainMap?new Action<HashSet<string>>(ids=>link.CoastalShips=ids):null,compressObservations:companionRoot!=null,
                     onCommanderReport:link.CommanderReports is {} reports?report=>{
                         if(reports.Count>=16)reports.TryDequeue(out _);
                         reports.Enqueue(report);
                     }:null,
                     onCommanderPromptStatus:link.PromptReplies!=null?status=>{
                         if(status.RequestId!=null)QueuePromptReceipt(link,status);
                         else if(link.PlayerMode&&link.StopReason==null)link.PromptScope=status;
                     }:null,
                     onIncoming:()=>link.Mailbox.Signal());}
            finally {Array.Clear(key,0,key.Length);}
            lock(linkActivation){
                if (gameClosing.WaitOne(0)) return Attach.Stop;
                channel.Active=link;published=true;
            }
            phase="capture_transport";
            long nextStopCheck=0;
            string? replayProfile=null,sentReplayProfile=null;
            object? sentReplayFile=null;
            var workerJson=JsonSerializer.CreateDefault();
            void OfferReplayMetadata(){
                if(replayProfile is not {} profile||link.ReplayMission is not {} mission)return;
                var file=mission.File;
                if(profile==sentReplayProfile&&ReferenceEquals(file,sentReplayFile))return;
                if(publisher.TryPublishReplayMetadata(stream=>{
                    using var text=new StreamWriter(stream,new UTF8Encoding(false),1024,true);
                    workerJson.Serialize(text,new{profile_id=profile,mission_id=mission.Id,recording=file});
                })){sentReplayProfile=profile;sentReplayFile=file;}
            }
            while (link.Mailbox.Take(out var capture,CommandTickMilliseconds))
            {
                long ms=lifetime.ElapsedMilliseconds;
                if(ms>=nextStopCheck){nextStopCheck=ms+1000;if(File.Exists(link.StopFile))link.StopRequested=true;}
                if(!channel.Opposing)preview?.Publish(lifetime.ElapsedMilliseconds);
                while(link.ReferenceAnswers.TryDequeue(out var answer))
                {
                    publisher.PublishReference(stream=>{
                        using(var text=new StreamWriter(stream,new UTF8Encoding(false),4096,true)) workerJson.Serialize(text,answer);
                    });
                }
                if(capture==null){
                    // Destruction closes every published mailbox after queuing its final capture.
                    if(!gameClosing.WaitOne(0))publisher.Pump(64);
                    OfferReplayMetadata();
                }else if(capture.State==CaptureState.Snapshot){
                    publisher.Publish(capture);
                    if(!gameClosing.WaitOne(0))publisher.Pump(64);
                    replayProfile=capture.Profile!.ProfileId;
                    OfferReplayMetadata();
                }else{
                    // The writer may have opened since the last paused observation.
                    // Flush that association while the host still has the side profile.
                    OfferReplayMetadata();
                    publisher.Publish(capture);
                    replayProfile=null;
                }
                if(Interlocked.Exchange(ref link.PromptToSend,null) is {} prompt&&TrafficLink(link)!=null)
                    PublishCommanderPrompt(link,publisher,prompt);
            }
            phase="terminal_drain";publisher.Complete();
        }
        catch (Exception exception) when (!(exception is OutOfMemoryException))
        {
            // Keep native/serialization text local. A compact code helps distinguish a
            // failed snapshot encoding from an invalid incoming frame without logging data.
            var cause=exception is ObservationEncodingException ? exception.InnerException! : exception;
            string detail=cause is SurfaceBridgeContractException contract ? ";code="+contract.Code : cause is System.Runtime.Serialization.SerializationException &&
                System.Text.RegularExpressions.Regex.IsMatch(cause.Message,"^[a-z_]{1,64}$") ? ";code="+cause.Message : "";
            Logger.LogWarning("surface_bridge_worker_failed_phase="+phase+";opposing="+channel.Opposing+";exception="+exception.GetType().Name+detail);
            if (!published) return phase=="authenticated_transport_start" ? mode : Attach.Stop;
            link.WorkerStopReason=publisher?.LinkFailed==true ? "transport_disconnected" :
                exception is ObservationEncodingException ? "observation_encoding_failed" : "bridge_worker_fault";
        }
        finally
        {
            Array.Clear(key,0,key.Length);
            publisher?.Dispose();
            if (!published) {link.Cinema?.Stop(false);link.Dispose();}
        }
        // Retain main-thread state if Unity has not confirmed the drain.
        if (!link.MainDrained.WaitOne(5000)) {Logger.LogWarning("surface_bridge_main_drain_unconfirmed");return Attach.Stop;}
        Logger.LogInfo("surface_bridge_stop_reason="+link.StopReason+
            (link.StopDetail==null ? "" : ";exception="+link.StopDetail)+";cleanup_confirmed="+link.CleanupConfirmed+
            (link.CleanupException==null ? "" : ";cleanup_exception="+link.CleanupException));
        bool transportClosed=publisher?.TransportStopped==true&&!gameClosing.WaitOne(0);
        bool retryCapture=transportClosed&&companionRoot!=null&&link.StopReason=="native_capture_failed"&&
             channel.Reattach.TryConsume(link.CaptureFault,link.CleanupConfirmed,lifetime.ElapsedMilliseconds);
        if(link.CaptureFault is { } fault)
            Logger.LogWarning("surface_bridge_capture_fault;opposing="+channel.Opposing+";phase="+fault.Phase+";subject="+(fault.SubjectId??"none")+
                ";exception="+fault.ExceptionType+";invariant="+(fault.InvariantCode??"none")+
                ";last_snapshot="+fault.LastSnapshotSequence.ToString(CultureInfo.InvariantCulture)+
                ";last_read_sim_s="+fault.LastReadSimulationSeconds.ToString("F3",CultureInfo.InvariantCulture)+";reattach="+retryCapture+
                ";message="+fault.LocalExceptionMessage);
        Attach next=Attach.Stop;
        if(transportClosed)
        {
            if(companionRoot!=null&&link.StopReason is ("scene_changed" or "mission_unavailable")){channel.PreviousMissionUnloads=unloadsAtAttach;next=Attach.NextMission;}
            else if(link.CanReattach||retryCapture) next=Attach.Automatic;
            else if(companionRoot!=null&&CaptureReattachBudget.AllowsManual(link.StopReason,link.CaptureFault,link.CleanupConfirmed))
                next=link.StopReason=="observation_encoding_failed" ? Attach.ManualEncoding : Attach.ManualRead;
        }
        channel.Active=null;link.Dispose();return next;
    }

    private static void PublishCommanderPrompt(Link link,SurfaceBridgePublisher publisher,CommanderPrompt prompt)
    {
        string reason="Player AI or the live mission changed.";
        if(link.PlayerMode&&link.PromptScope?.Matches(prompt)==true){
            try{
                if(publisher.TryPublishCommanderPrompt(prompt))return;
                reason="Theater is not ready to receive messages. Try again.";
            }catch(System.Runtime.Serialization.SerializationException){reason="Could not send this text.";}
        }
        QueuePromptReceipt(link,new CommanderPromptStatus{SessionId=prompt.SessionId,SceneGeneration=prompt.SceneGeneration,
            PlayEpoch=prompt.PlayEpoch,RequestId=prompt.RequestId,Reason=reason});
    }

    private static void QueuePromptReceipt(Link link,CommanderPromptStatus receipt)
    {
        var replies=link.PromptReplies!;
        if(replies.Count>=4)replies.TryDequeue(out _);
        replies.Enqueue(receipt);
    }
}
