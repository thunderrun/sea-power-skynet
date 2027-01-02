using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using BepInEx;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using SeaPower;
using SeapowerUI;
using SeapowerUI.ViewModels;
using UnityEngine;
using UnityEngine.SceneManagement;

namespace SeaPowerHeadless;

[BepInPlugin("seapower.headless.runner", "Sea Power Headless Runner", "1.1.0")]
public sealed class ScenarioController : BaseUnityPlugin
{
    private const string Profile = "seapower-headless-v1";
    private const string Product = "SeaPwrLab";
    private string runId, mission, inbox, outbox;
    private string phase = "menu";
    private string loadError;
    private double deadline, pollAt;
    private double pollInterval = 0.1;
    private string stepId;
    private double stepTarget, restoreSpeedAt;
    private int stepSpeed, speedRestores;
    private int? seed;
    private bool bridgeEnabled;
    private bool campaignMode;
    private bool spectator, startNoticeDismissed;
    private double? spectatorEnd;
    private bool spectatorFinished;
    private readonly HashSet<Guid> handled = new HashSet<Guid>();

    private void Awake()
    {
        try
        {
            spectator = System.Environment.GetEnvironmentVariable("SEAPOWER_LAB_SPECTATOR") == "1" &&
                System.Environment.GetEnvironmentVariable("SKYNET_ARENA") == "1";
            if (Application.isBatchMode == spectator || Application.productName != Product ||
                Path.GetFileName(Application.persistentDataPath) != Product)
                throw new InvalidOperationException("Unexpected private lab profile or display mode.");

            bridgeEnabled = System.Environment.GetEnvironmentVariable("SEAPOWER_LAB_BRIDGE") == "1";
            campaignMode = bridgeEnabled && System.Environment.GetEnvironmentVariable("SEAPOWER_LAB_REVEAL") == "1";
            if (bridgeEnabled && System.Environment.GetEnvironmentVariable("SKYNET_ARENA") == "1")
                throw new InvalidOperationException("MCP is unavailable during a duel.");
            runId = System.Environment.GetEnvironmentVariable("SEAPOWER_LAB_RUN_ID");
            if (!Guid.TryParseExact(runId, "N", out _))
                throw new InvalidDataException("Expected a unique run ID.");
            mission = Path.GetFullPath(RequiredEnvironment("SEAPOWER_LAB_MISSION"));
            string root = Path.GetFullPath(Application.streamingAssetsPath) + Path.DirectorySeparatorChar;
            if (!mission.StartsWith(root, StringComparison.OrdinalIgnoreCase) ||
                !string.Equals(Path.GetExtension(mission), ".ini", StringComparison.OrdinalIgnoreCase) ||
                !File.Exists(mission))
                throw new FileNotFoundException("A scenario INI in the clone's StreamingAssets is required.");
            string mailbox = RequiredEnvironment("SEAPOWER_LAB_MAILBOX");
            if (bridgeEnabled) pollInterval = 0.02;
            inbox = Directory.CreateDirectory(Path.Combine(mailbox, "in")).FullName;
            outbox = Directory.CreateDirectory(Path.Combine(mailbox, "out")).FullName;
            if (spectator) Application.runInBackground = true;
            Write(Path.Combine(mailbox, "hello.json"), new {
                profile = Profile, run_id = runId, pid = Process.GetCurrentProcess().Id,
                product = Product, graphics = SystemInfo.graphicsDeviceType.ToString(),
                batch_mode = Application.isBatchMode, spectator
            });
            Application.logMessageReceived += OnGameLog;
        }
        catch (Exception error)
        {
            Logger.LogError(error.Message);
            enabled = false;
        }
    }

    private static string RequiredEnvironment(string name) =>
        System.Environment.GetEnvironmentVariable(name) ?? throw new InvalidOperationException("Missing " + name + ".");

    private void OnDestroy() => Application.logMessageReceived -= OnGameLog;

    private void OnGameLog(string condition, string stack, LogType type)
    {
        if (phase == "loading" && type == LogType.Exception && stack != null &&
            (stack.Contains("SeaPower.SceneCreator") || stack.Contains("SeaPower.LoadScreen")))
            FailLoad(condition);
    }

    private void Update()
    {
        double now = Time.realtimeSinceStartupAsDouble;
        if (phase == "waiting_for_menu" || phase == "loading") AdvanceLoad(now);
        if (spectatorEnd.HasValue && !spectatorFinished) ObserveSpectator();
        if (stepId != null) AdvanceStep(now);
        if (now < pollAt) return;
        pollAt = now + pollInterval;
        foreach (string path in Directory.EnumerateFiles(inbox, "*.json"))
        {
            string id = Path.GetFileNameWithoutExtension(path);
            // Claim before dispatch. A missing or unpublishable reply never permits replay.
            if (!Guid.TryParseExact(id, "N", out Guid requestId) || !handled.Add(requestId)) continue;
            if (File.Exists(ReplyPath(id))) continue;
            try
            {
                string text = null;
                RetryMailboxIO(() => text = File.ReadAllText(path));
                JObject request = JObject.Parse(text);
                if ((string)request["run_id"] != runId) throw new InvalidDataException("Run ID mismatch.");
                Dispatch(id, request);
            }
            catch (Exception error)
            {
                Reply(id, null, error.Message);
            }
            break;
        }
    }

    private void Dispatch(string id, JObject request)
    {
        switch ((string)request["op"])
        {
            case "bridge":
                if (!bridgeEnabled || stepId != null || (campaignMode ? phase != "menu" : phase != "mission" || !WorldReady()))
                    throw new InvalidOperationException("Commander needs an idle mission or a campaign session.");
                Reply(id, LabBridge.Route(request));
                break;
            case "status":
                Reply(id, Status());
                break;
            case "load":
                if (campaignMode) throw new InvalidOperationException("Use a separate session for campaign mode.");
                if (phase != "menu") throw new InvalidOperationException("Start a fresh process for each scenario.");
                if (request["seed"] != null && request["seed"].Type != JTokenType.Integer)
                    throw new InvalidDataException("Expected an integer seed.");
                seed = (int?)request["seed"];
                deadline = Time.realtimeSinceStartupAsDouble + 150;
                phase = "waiting_for_menu";
                Reply(id, Status());
                break;
            case "spectate":
                if (!spectator || spectatorEnd.HasValue || phase != "mission" || !WorldReady())
                    throw new InvalidOperationException("Expected a fresh spectator mission.");
                if (request["seconds"]?.Type != JTokenType.Integer ||
                    (int)request["seconds"] < 1 || (int)request["seconds"] > 43200)
                    throw new InvalidDataException("Invalid spectator time limit.");
                spectatorEnd = GameTime.missionElapsedTime + (int)request["seconds"];
                if (ResultReason() == null)
                {
                    PlayBriefing();
                    if (!MessagePaused()) GameTime.SetTimeCompression(1);
                }
                Reply(id, Status());
                break;
            case "step":
                if (spectator || phase != "mission" || !WorldReady() || stepId != null)
                    throw new InvalidOperationException("A loaded, idle mission is required.");
                StartStep(id, request);
                break;
            case "ack":
                if (phase != "mission" || !WorldReady() || stepId != null)
                    throw new InvalidOperationException("A loaded, idle mission is required.");
                Reply(id, AcknowledgeMessage());
                break;
            default:
                throw new InvalidDataException("Unknown operation.");
        }
    }

    private static bool MenuReady()
    {
        // The Unity menu can exist before the game's unit catalogue is populated.
        return SceneManager.GetSceneByBuildIndex(1).isLoaded &&
            Singleton<MenuSystemViewModel>.InstanceExists(false) &&
            Singleton<Session>.InstanceExists(false) && Singleton<Session>.Instance.SessionMode == SessionMode.Game &&
            Singleton<UnitMetadataProvider>.InstanceExists(false) &&
            Singleton<UnitMetadataProvider>.Instance.UnitData != null &&
            Utils.GetSOP("vessels", "rn_ddg_county_batch2") != null;
    }

    private static bool WorldReady() => SceneManager.GetActiveScene().name == "mission" &&
        Singleton<GameMain>.InstanceExists(false) && Singleton<GameMain>.Instance._initialized &&
        !Singleton<GameMain>.Instance._closing && Singleton<MissionManager>.InstanceExists(false) &&
        Globals._playerTaskforce != null;

    private static void SetSpectatorDisplay()
    {
        var desktop = UnityEngine.Display.main;
        if (desktop.systemWidth <= 0 || desktop.systemHeight <= 0) return;
        if (UnityEngine.Screen.fullScreenMode != UnityEngine.FullScreenMode.FullScreenWindow ||
            UnityEngine.Screen.width != desktop.systemWidth || UnityEngine.Screen.height != desktop.systemHeight)
            UnityEngine.Screen.SetResolution(desktop.systemWidth, desktop.systemHeight,
                UnityEngine.FullScreenMode.FullScreenWindow);
    }

    private void AdvanceLoad(double now)
    {
        try
        {
            if (now >= deadline)
            {
                FailLoad("Timed out during " + phase + ".");
                return;
            }
            if (phase == "waiting_for_menu")
            {
                if (!MenuReady()) return;
                if (spectator)
                {
                    Application.runInBackground = true;
                    SetSpectatorDisplay();
                    if (OptionsManager.InstanceExists(false)) OptionsManager.Instance.HideUnidentifiedIn3D = false;
                }
                if (seed.HasValue)
                {
                    UnityEngine.Random.InitState(seed.Value);
                    Globals._rnd = new System.Random(seed.Value);
                }
                phase = "loading";
                Globals.OpenMission(mission);
                MissionManager.DoLoad();
                return;
            }
            if (WorldReady() && SaveLoadManager.IsSavingAllowed)
            {
                if (spectator) SetSpectatorDisplay();
                if (!GameTime.IsPaused()) GameTime.Pause(muteSounds: false);
                phase = "mission";
            }
        }
        catch (Exception error) { FailLoad(error.Message); }
    }

    private void FailLoad(string message)
    {
        loadError = message;
        phase = "load_failed";
    }

    private static void PlayBriefing()
    {
        if (Singleton<MenuSystemViewModel>.InstanceExists(false) &&
            Singleton<MenuSystemViewModel>.Instance.CurrentWindow is MissionBriefView view &&
            view.DataContext is MissionBriefViewModel briefing && briefing.PlayCommand?.CanExecute(null) == true)
            briefing.PlayCommand.Execute(null);
    }

    // One start, then the stock UI owns the clock until the result or time limit.
    // In particular, a sampling interval must never pause, resume or reset the rate.
    private void ObserveSpectator()
    {
        if (!WorldReady())
        {
            phase = "world_closed";
            spectatorFinished = true;
            return;
        }
        if (ResultReason() != null || GameTime.missionElapsedTime >= spectatorEnd.Value)
        {
            spectatorFinished = true;
            if (!GameTime.IsPaused()) GameTime.Pause(muteSounds: false);
            return;
        }
        if (!startNoticeDismissed && GameTime.missionElapsedTime < 90 && !MessagePaused()
            && Singleton<WindowHostManager>.InstanceExists(false)
            && Singleton<WindowHostManager>.Instance.CurrentHost?.Windows?.OfType<Modal>().LastOrDefault()
                is RichMissionMessageModal intro && !intro.HasSecondaryAction &&
            string.Equals(intro.ActionMessage?.ToString()?.Trim(), "Start mission", StringComparison.OrdinalIgnoreCase) &&
            intro.ActionCommand?.CanExecute(null) == true)
        {
            startNoticeDismissed = true;
            intro.ActionCommand.Execute(null);
        }
    }

    private void StartStep(string id, JObject request)
    {
        if (request["seconds"] == null || (request["seconds"].Type != JTokenType.Integer &&
            request["seconds"].Type != JTokenType.Float)) throw new InvalidDataException("Expected numeric seconds.");
        double seconds = (double)request["seconds"];
        if (!(seconds >= 0.05 && seconds <= 3600)) throw new InvalidDataException("Seconds must be in [0.05, 3600].");
        if (request["speed"]?.Type != JTokenType.Integer) throw new InvalidDataException("Expected an integer speed.");
        int speed = (int)request["speed"];
        if (Array.IndexOf(new[] { 1, 2, 3, 5, 10, 20, 30, 50, 100 }, speed) < 0)
            throw new InvalidDataException("Unsupported clock speed.");

        string result = ResultReason();
        if (result != null)
        {
            Reply(id, new { reason = result, status = Status() });
            return;
        }
        PlayBriefing();

        if (MessagePaused())
        {
            Reply(id, new { reason = "message_pause", status = Status() });
            return;
        }
        stepTarget = GameTime.missionElapsedTime + seconds;
        double now = Time.realtimeSinceStartupAsDouble;
        deadline = now + Math.Max(30, seconds * 1.5);
        stepSpeed = speed;
        speedRestores = 0;
        restoreSpeedAt = now + 0.5;
        GameTime.SetTimeCompression(speed);
        stepId = id;
    }

    // A scenario can report an outcome while still allowing optional objectives.
    // Stop the smoke test here and keep the native MissionEnded flag separate.
    private static string ResultReason()
    {
        var manager = Singleton<MissionManager>.Instance;
        if (manager.MissionEnded) return "mission_ended";
        return manager._missionStatus == MissionManager.MissionStatus.Victory ||
            manager._missionStatus == MissionManager.MissionStatus.Defeat ? "mission_result" : null;
    }

    private static bool MessagePaused() => Singleton<InputHandler>.InstanceExists(false) &&
        Singleton<InputHandler>.Instance.IsInMessagePauseMode;

    private object AcknowledgeMessage()
    {
        string result = ResultReason();
        if (result != null)
            return new { acknowledged = false, reason = result, status = Status() };
        if (!MessagePaused())
            return new { acknowledged = false, reason = "no_message", status = Status() };

        Modal modal = null;
        if (Singleton<WindowHostManager>.InstanceExists(false))
            modal = Singleton<WindowHostManager>.Instance.CurrentHost?.Windows?.OfType<Modal>().LastOrDefault();
        if (modal is RichMissionMessageModal rich && rich.HasSecondaryAction)
            return new { acknowledged = false, reason = "choice_required", status = Status() };

        string mode;
        if (modal?.ActionCommand?.CanExecute(null) == true)
        {
            modal.ActionCommand.Execute(null);
            mode = "native_message";
        }
        else
        {
            // Some scripted notices set the input flags without a callable button in batch mode.
            var input = Singleton<InputHandler>.Instance;
            input.IsInMessagePauseMode = false;
            input.IsInPauseMode.Value = false;
            mode = "message_flags";
        }
        if (spectator)
        {
            // Some notifications clear the message flag but leave the clock stopped.
            // Resume the stored native rate only after the last such notice closes.
            var input = Singleton<InputHandler>.Instance;
            if (!spectatorFinished && ResultReason() == null && GameTime.IsPaused() &&
                !input.IsInMessagePauseMode && !input.IsInPauseMode.Value && !input.menuOpen &&
                Singleton<WindowHostManager>.InstanceExists(false) &&
                Singleton<WindowHostManager>.Instance.CurrentHost?.Windows?.OfType<Modal>().Any() == false)
                GameTime.UnPause();
        }
        else if (!GameTime.IsPaused()) GameTime.Pause(muteSounds: false);
        return new { acknowledged = true, reason = mode, status = Status() };
    }

    private void AdvanceStep(double now)
    {
        bool ready = WorldReady();
        string reason = ready ? ResultReason() : "world_closed";
        if (reason == null)
        {
            if (MessagePaused()) reason = "message_pause";
            else if (GameTime.missionElapsedTime >= stepTarget) reason = "target_reached";
            else if (GameTime.IsPaused()) reason = "paused";
            else if (now >= deadline) reason = "wall_deadline";
            else
            {
                // Some events reduce compression. Leave radio sequences and pauses alone.
                if (now >= restoreSpeedAt && GameTime.TimeCompression < stepSpeed &&
                    !GameTime.RadioSequenceForcesNormalTime)
                {
                    GameTime.SetTimeCompression(stepSpeed);
                    speedRestores++;
                    restoreSpeedAt = now + 0.5;
                }
                return;
            }
        }
        float speed = ready ? GameTime.TimeCompression : 0;
        if (ready && !GameTime.IsPaused()) GameTime.Pause(muteSounds: false);
        string id = stepId;
        stepId = null;
        Reply(id, new {
            reason, target_elapsed_seconds = stepTarget, requested_speed = stepSpeed,
            speed_before_pause = speed, speed_restores = speedRestores, status = Status()
        });
    }

    private object Status()
    {
        string scene = SceneManager.GetActiveScene().name;
        bool ready = (campaignMode || phase == "mission") && WorldReady();
        bool campaignReady = campaignMode && scene == "background" && MenuReady();
        string reportedPhase = phase;
        string missionFile = mission;
        if (campaignMode)
        {
            // The campaign bridge drives its own scene changes outside AdvanceLoad.
            reportedPhase = ready ? "mission" : scene == "linear-campaign" ? "campaign" :
                campaignReady ? "menu" : "loading";
            missionFile = ready ? Globals.currentMissionFilePath : null;
        }
        return new {
            campaign_ready = campaignReady,
            spectator_finished = spectatorFinished,
            display_mode = spectator ? UnityEngine.Screen.fullScreenMode.ToString() : null,
            display_width = spectator ? UnityEngine.Screen.width : 0,
            display_height = spectator ? UnityEngine.Screen.height : 0,
            display_fullscreen = spectator && UnityEngine.Screen.fullScreen,
            phase = reportedPhase, load_error = loadError, scene,
            mission = Path.GetFileName(missionFile), seed_requested = seed,
            mission_status = ready ? Singleton<MissionManager>.Instance._missionStatus.ToString() : null,
            mission_ended = ready && Singleton<MissionManager>.Instance.MissionEnded,
            elapsed_seconds = ready ? GameTime.missionElapsedTime : 0,
            message_paused = ready && MessagePaused(),
            speed = ready ? GameTime.TimeCompression : 0, paused = ready && GameTime.IsPaused()
        };
    }

    private string ReplyPath(string id) => Path.Combine(outbox, id + ".json");

    private void Reply(string id, object data, string error = null)
    {
        try
        {
            Write(ReplyPath(id), new { profile = Profile, run_id = runId, id, ok = error == null, error, data });
        }
        catch (Exception failure)
        {
            // The operation may have succeeded. Do not issue a second error reply.
            Logger.LogError($"Could not publish mailbox reply {id}. Outcome unknown to client. {failure}");
        }
    }

    private static void RetryMailboxIO(Action operation)
    {
        // Windows can briefly lock files around publication. Retry only file I/O.
        for (int retry = 0; ; retry++)
        {
            try
            {
                operation();
                return;
            }
            catch (Exception error) when (retry < 7 && (error is IOException || error is UnauthorizedAccessException))
            {
                System.Threading.Thread.Sleep(15 * (retry + 1));
            }
        }
    }

    private static void Write(string path, object value)
    {
        string temp = path + ".tmp";
        string json = JsonConvert.SerializeObject(value);
        RetryMailboxIO(() => File.WriteAllText(temp, json));
        RetryMailboxIO(() => File.Move(temp, path));
    }
}
