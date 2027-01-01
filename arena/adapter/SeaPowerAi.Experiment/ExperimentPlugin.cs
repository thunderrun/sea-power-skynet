using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using BepInEx;
using UnityEngine;

namespace SeaPowerAi.Experiment;

/// <summary>Explicitly armed, bounded diagnostic. No transport, inference, enemy observations or automatic install.</summary>
[BepInPlugin("studio.heyu.seapower.ai.experiment", "Sea Power AI execution experiment", "0.1.1")]
public sealed class ExperimentPlugin : BaseUnityPlugin
{
    private const string SupportedHash = "eeced41ce3be33f63d640990dafe8f9206c2826529cd1a35375ea54366439468";
    private const BindingFlags All = BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance | BindingFlags.Static | BindingFlags.FlattenHierarchy;
    private readonly Queue<Sample> queue = new Queue<Sample>();
    private readonly AutoResetEvent wake = new AutoResetEvent(false);
    private readonly Dictionary<string, MemberInfo> members = new Dictionary<string, MemberInfo>();
    private readonly long[] frameBins = new long[1001];
    private volatile bool healthy;
    private volatile bool stopping;
    private Thread? writer;
    private Assembly? game;
    private Type? globals, clock, saves, dm;
    private FlagLease? lease;
    private string mode = "disabled", output = "", actorKind = "Vessel";
    private string missionPath = "", missionHash = "";
    private bool exitWhenDone;
    private double nextSample, started, duration, firstMissionTime = -1, firstRunningWall = -1;
    private double lastSimulation;
    private long frames, mainTicks, maxMainTicks;
    private object? mission, actor, ownedTask, ownedRoot;
    private MemberInfo? taskStatus;
    private bool issued, cancelled, finished;
    private int dropped;

    private sealed class Unit
    {
        public string Id = "", Kind = "", State = "", Order = "", Weapons = "", Emcon = "";
        public float X, Y, Z, Speed, Heading;
        public bool Torpedo, Missile;
    }
    private sealed class Sample
    {
        public string Event = "sample", Detail = "", Mode = "", OwnedTaskStatus = "none";
        public double Wall, Simulation, Compression, P95FrameMs, MaxMainMs;
        public long Frames, MainTicks, Heap;
        public int Gc0, Gc1, Gc2, Dropped, OwnCount, ScreenWidth, ScreenHeight;
        public bool NativeFlag, Lease;
        public Unit[] Units = Array.Empty<Unit>();
        public long[] FrameBins = Array.Empty<long>();
    }

    private void Awake()
    {
        mode = Environment.GetEnvironmentVariable("SPAI_NATIVE_EXPERIMENT") ?? "disabled";
        output = Environment.GetEnvironmentVariable("SPAI_EXPERIMENT_OUTPUT") ?? "";
        if (mode == "disabled") { enabled = false; return; }
        if ((mode != "observe" && mode != "native" && mode != "driver" && mode != "sequence") || output.Length == 0)
        { enabled = false; return; }
        if (mode != "observe" && Environment.GetEnvironmentVariable("SPAI_SIDE_WIDE_CONSENT") != "yes")
        { enabled = false; return; }
        actorKind = Environment.GetEnvironmentVariable("SPAI_ACTOR_KIND") ?? "Vessel";
        missionPath = Environment.GetEnvironmentVariable("SPAI_EXPERIMENT_MISSION") ?? "";
        missionHash = Environment.GetEnvironmentVariable("SPAI_MISSION_SHA256") ?? "";
        exitWhenDone = Environment.GetEnvironmentVariable("SPAI_EXIT_WHEN_DONE") == "yes";
        if (actorKind != "Vessel" && actorKind != "Submarine") { enabled = false; return; }
        double requested;
        duration = double.TryParse(Environment.GetEnvironmentVariable("SPAI_EXPERIMENT_SECONDS"), NumberStyles.Float,
            CultureInfo.InvariantCulture, out requested) ? Math.Max(10, Math.Min(600, requested)) : 120;
        foreach (var assembly in AppDomain.CurrentDomain.GetAssemblies())
            if (assembly.GetName().Name == "Seapower-Scripts") game = assembly;
        if (game == null) { enabled = false; return; }
        globals = game.GetType("SeaPower.Globals", true); clock = game.GetType("SeaPower.GameTime", true);
        saves = game.GetType("SeaPower.SaveLoadManager", true); dm = game.GetType("SeaPower.DM", true);
        var flag = dm!.GetField("_subAIAppliesToPlayer", All)!;
        lease = new FlagLease(() => (bool)flag.GetValue(null), value => flag.SetValue(null, value));
        started = Time.realtimeSinceStartupAsDouble;
        writer = new Thread(WriteLoop) { IsBackground = true, Name = "SeaPowerAi.Experiment.Writer" };
        writer.Start();
        Enqueue(new Sample { Event = "boot", Mode = mode, Detail = "native-ai-execution-v0; whole player side; no wire/planner patches; hash validation pending" });
    }

    // Member discovery is cached; Unity/game access occurs only on the main thread at the 1 Hz capture boundary.
    private object? Read(object? instance, Type type, string name)
    {
        string key = type.FullName + ":" + name;
        MemberInfo member;
        if (!members.TryGetValue(key, out member))
        {
            member = (MemberInfo?)type.GetProperty(name, All) ?? FindField(type, name);
            members.Add(key, member);
        }
        return member is PropertyInfo property ? property.GetValue(instance, null) : ((FieldInfo)member).GetValue(instance);
    }
    private object? Read(object instance, string name) => Read(instance, instance.GetType(), name);
    private static FieldInfo FindField(Type type, string name)
    {
        for (Type? current = type; current != null; current = current.BaseType)
        {
            FieldInfo? field = current.GetField(name, All | BindingFlags.DeclaredOnly);
            if (field != null) return field;
        }
        throw new MissingFieldException(type.Name, name);
    }
    private object? Value(object? reactive) => reactive == null ? null : Read(reactive, "Value");
    private double Number(object? value) => value == null ? 0 : Convert.ToDouble(value, CultureInfo.InvariantCulture);

    private void Update()
    {
        if (finished)
        {
            if (exitWhenDone && writer != null && !writer.IsAlive) { exitWhenDone = false; Application.Quit(); }
            return;
        }
        long workStart = Stopwatch.GetTimestamp();
        frames++;
        int bin = Math.Max(0, Math.Min(1000, (int)Math.Ceiling(Time.unscaledDeltaTime * 1000)));
        frameBins[bin]++;
        double now = Time.realtimeSinceStartupAsDouble;
        if (now >= nextSample)
        {
            nextSample = now + 1;
            try
            {
                if (now - started > 600) Finish("session-hard-limit");
                else if (firstRunningWall >= 0 && now - firstRunningWall > duration) Finish("running-trial-duration-complete");
                else if (writer != null && !writer.IsAlive) Finish("writer-stopped");
                else if (healthy) Capture(now);
            }
            catch (Exception exception)
            {
                Exception cause = exception;
                for (int i = 0; i < 8 && cause.InnerException != null; i++) cause = cause.InnerException;
                Finish("main-error:" + cause.GetType().Name + ":" + cause.Message);
            }
        }
        long cost = Stopwatch.GetTimestamp() - workStart;
        mainTicks += cost; maxMainTicks = Math.Max(maxMainTicks, cost);
    }

    private void Capture(double now)
    {
        object? taskforce = Read(null, globals!, "_playerTaskforce");
        string currentMission = Convert.ToString(Read(null, globals!, "currentMissionFilePath")) ?? "";
        bool expected = missionPath.Length == 0 || string.Equals(Path.GetFileName(currentMission), Path.GetFileName(missionPath), StringComparison.OrdinalIgnoreCase);
        bool ready = taskforce != null && expected && (bool)Read(null, saves!, "IsSavingAllowed")!;
        if (!ready)
        {
            if (mission != null) { Finish("mission-ended"); return; }
            Emit("waiting", "", now, 0, Array.Empty<Unit>(), 0); return;
        }
        if (Number(Read(null, saves!, "AutoSaveRate")) != 0) { Finish("autosave-enabled-refusing-native-trial"); return; }
        double sim = Number(Read(null, clock!, "missionElapsedTime"));
        lastSimulation = sim;
        if (mission == null)
        {
            mission = taskforce; firstMissionTime = sim;
            Array.Clear(frameBins, 0, frameBins.Length); frames = 0; mainTicks = 0; maxMainTicks = 0;
        }
        else if (!ReferenceEquals(mission, taskforce) || sim < firstMissionTime) { Finish("mission-generation-changed"); return; }
        var units = (IList)Read(taskforce!, "_taskforceUnits")!;
        if (units.Count > 64) { Finish("own-force-over-64-limit"); return; }
        if (firstRunningWall < 0 && sim > firstMissionTime + 0.1)
        {
            firstRunningWall = now;
            Array.Clear(frameBins, 0, frameBins.Length); frames = 0; mainTicks = 0; maxMainTicks = 0;
            Emit("simulation-started", "native UI acknowledged; performance window reset after actual simulation advancement", now, sim, Array.Empty<Unit>(), units.Count);
        }
        if (lease!.Active && !(bool)dm!.GetField("_subAIAppliesToPlayer", All)!.GetValue(null)) { Finish("external-native-flag-change"); return; }
        bool nativeEnabled = mode == "native" || mode == "driver" || (mode == "sequence" && sim - firstMissionTime >= 25);
        if (nativeEnabled && !lease.Active) { lease.Acquire(); Emit("profile-acquired", "global player-side gate enabled; original=" + lease.Original, now, sim, Array.Empty<Unit>(), units.Count); }
        var captured = new List<Unit>(Math.Min(16, units.Count));
        foreach (object unit in units)
        {
            if (unit == null || !(bool)Read(unit, "IsPlayerObject")!) continue;
            if ((mode == "driver" || mode == "sequence") && actor == null && unit.GetType().Name == actorKind && !(bool)Read(unit, "FollowingFormation")!) actor = unit;
            if (captured.Count >= 16) continue;
            var component = unit as Component;
            if (component == null) continue;
            Vector3 position = component.transform.position;
            object? state = Read(unit, "StateMachine");
            captured.Add(new Unit {
                Id = Convert.ToString(Read(unit, "UniqueID"), CultureInfo.InvariantCulture) ?? "",
                Kind = unit.GetType().Name, State = state == null ? "none" : Convert.ToString(Read(state, "CurrentStateName")) ?? "",
                Order = Convert.ToString(Value(Read(unit, "CurrentOrderText"))) ?? "",
                Weapons = Convert.ToString(Read(unit, "_weaponStatus"), CultureInfo.InvariantCulture) ?? "unknown",
                Emcon = Convert.ToString(Read(unit, "Emcon"), CultureInfo.InvariantCulture) ?? "unknown",
                X = position.x, Y = position.y, Z = position.z,
                Speed = Convert.ToSingle(Read(unit, "_velocityInKnots")), Heading = component.transform.eulerAngles.y,
                Torpedo = Read(unit, "ThreatingTorpedo") is UnityEngine.Object torpedo && torpedo != null,
                Missile = Read(unit, "ThreateningMissile") is UnityEngine.Object missile && missile != null });
        }
        double commandAt = mode == "sequence" ? 55 : 10;
        double cancelAt = mode == "sequence" ? 85 : 40;
        if ((mode == "driver" || mode == "sequence") && actor != null && !issued && sim - firstMissionTime >= commandAt)
            IssueWaypoint(now, sim);
        if ((mode == "driver" || mode == "sequence") && ownedTask != null && !cancelled && sim - firstMissionTime >= cancelAt)
        {
            cancelled = true;
            ownedRoot!.GetType().GetMethod("DeleteTask", All)!.Invoke(ownedRoot, new[] { ownedTask });
            ownedTask = null;
            Emit("owned-task-cancelled", "deleted only the recorded experiment task", now, sim, Array.Empty<Unit>(), units.Count);
        }
        Emit("sample", "", now, sim, captured.ToArray(), units.Count);
    }

    private void IssueWaypoint(double now, double sim)
    {
        issued = true; // No blind retry/reassertion after interruption or an exception.
        if (!(bool)Read(actor!, "IsPlayerObject")!) throw new InvalidOperationException("actor-ownership");
        object root = Read(actor!, "_userRoot")!;
        if (!(bool)Read(actor!, "HasControl")! || !(bool)Read(actor!, "IsControllable")!)
        { Emit("command-rejected", "actor has no simulation authority/controllability", now, sim, Array.Empty<Unit>(), 0); return; }
        object geo = Read(actor!, "_geoPosition")!;
        var offset = geo.GetType().GetMethod("GeoOffsetByDistanceOnHeading", All)!;
        var parameters = offset.GetParameters();
        var trueHeading = game!.GetType("SeaPower.Utils", true)!.GetMethod("UnityYawToTrueHeading", All)!;
        double heading = Number(trueHeading.Invoke(null, new object[] { ((Component)actor!).transform.eulerAngles.y, geo })) + 25;
        object destination = offset.Invoke(geo, new[] { Convert.ChangeType(0.5, parameters[0].ParameterType), Convert.ChangeType(heading, parameters[1].ParameterType) })!;
        // Explicit native Task.Create + AddTaskNow, not setWaypointTask's UI-selected
        // insertion point or append-behind-authored-route semantics. Preserve every existing task.
        Type waypoint = game.GetType("SeaPower.GoToWaypointTask", true)!;
        Type? taskBase = waypoint;
        while (taskBase != null && taskBase.FullName != "NodeCanvas.Framework.Task") taskBase = taskBase.BaseType;
        object graph = Read(root, "graph")!;
        MethodInfo? create = null;
        foreach (var candidate in taskBase!.GetMethods(All))
            if (candidate.Name == "Create" && candidate.IsGenericMethodDefinition && candidate.GetGenericArguments().Length == 1 &&
                candidate.GetParameters().Length == 1 && candidate.GetParameters()[0].ParameterType.IsInstanceOfType(graph)) create = candidate;
        if (create == null) throw new MissingMethodException("compatible native Task.Create<T>(owner)");
        object task = create.MakeGenericMethod(waypoint).Invoke(null, new[] { graph })!;
        FindField(waypoint, "_baseObject").SetValue(task, actor);
        FindField(waypoint, "_isReachable").SetValue(task, true);
        void SetParameter(string fieldName, object value)
        {
            FieldInfo field = FindField(waypoint, fieldName);
            object parameter = field.GetValue(task) ?? Activator.CreateInstance(field.FieldType)!;
            PropertyInfo? typedValue = field.FieldType.GetProperty("value", All, null, field.FieldType.GetGenericArguments()[0], Type.EmptyTypes, null);
            typedValue!.SetValue(parameter, value, null);
            field.SetValue(task, parameter);
        }
        SetParameter("_waypointGeoPos", destination);
        SetParameter("wpName", "SPAI bounded diagnostic waypoint");
        Type heightType = FindField(waypoint, "_heightState").FieldType.GetGenericArguments()[0];
        SetParameter("_heightState", Enum.Parse(heightType, "NoChange"));
        MethodInfo? add = null;
        foreach (var candidate in root.GetType().GetMethods(All))
            if (candidate.Name == "AddTaskNow" && !candidate.IsGenericMethodDefinition && candidate.GetParameters().Length == 1) add = candidate;
        ownedTask = task;
        ownedRoot = root;
        taskStatus = (MemberInfo?)task.GetType().GetProperty("status", All) ?? FindField(task.GetType(), "status");
        add!.Invoke(root, new[] { task });
        Emit("command-admitted", "one 0.5-nmi relative waypoint; existing speed/depth/posture unchanged; effect not yet proven", now, sim, Array.Empty<Unit>(), 0);
    }

    private void Emit(string kind, string detail, double now, double sim, Unit[] units, int count)
    {
        long threshold = (long)Math.Ceiling(frames * 0.95), cumulative = 0;
        int p95 = 0;
        for (; p95 < 1000; p95++) { cumulative += frameBins[p95]; if (cumulative >= threshold) break; }
        Enqueue(new Sample { Event = kind, Detail = detail, Mode = mode, Wall = now - started, Simulation = sim,
            Compression = Number(Read(null, clock!, "TimeCompression")), Frames = frames, P95FrameMs = p95,
            MainTicks = mainTicks, MaxMainMs = maxMainTicks * 1000.0 / Stopwatch.Frequency,
            Heap = GC.GetTotalMemory(false), Gc0 = GC.CollectionCount(0), Gc1 = GC.CollectionCount(1), Gc2 = GC.CollectionCount(2),
            NativeFlag = (bool)dm!.GetField("_subAIAppliesToPlayer", All)!.GetValue(null), Lease = lease!.Active,
            OwnedTaskStatus = ownedTask == null ? "none" : taskStatus == null ? "unavailable" : Convert.ToString(taskStatus is PropertyInfo property ? property.GetValue(ownedTask, null) : ((FieldInfo)taskStatus).GetValue(ownedTask)) ?? "unknown",
            ScreenWidth = Screen.width, ScreenHeight = Screen.height,
            FrameBins = (long[])frameBins.Clone(),
            OwnCount = count, Units = units, Dropped = dropped });
    }
    private void Enqueue(Sample sample)
    {
        lock (queue) { if (queue.Count >= 64) { dropped++; return; } queue.Enqueue(sample); }
        wake.Set();
    }
    private void Finish(string reason)
    {
        if (finished) return;
        finished = true;
        try
        {
            if (ownedTask != null && ownedRoot != null) ownedRoot.GetType().GetMethod("DeleteTask", All)!.Invoke(ownedRoot, new[] { ownedTask });
            ownedTask = null;
        }
        catch (Exception exception) { reason += ";task-release:" + exception.GetType().Name; }
        try { reason += lease != null && lease.Release() ? ";flag-restored-or-unleased" : ";external-flag-change-preserved"; }
        catch (Exception exception) { reason += ";flag-release:" + exception.GetType().Name; }
        bool restoredFlag = dm != null && (bool)dm.GetField("_subAIAppliesToPlayer", All)!.GetValue(null);
        Enqueue(new Sample { Event = "stop", Mode = mode, Detail = reason, NativeFlag = restoredFlag,
            Wall = Time.realtimeSinceStartupAsDouble - started, Simulation = lastSimulation });
        stopping = true; wake.Set();
    }
    private void OnDestroy() { Finish("plugin-destroyed"); }
    private void OnDisable() { if (writer != null) Finish("plugin-disabled"); }

    private void WriteLoop()
    {
        try
        {
            string hash;
            using (var source = File.OpenRead(game!.Location))
            using (var sha = SHA256.Create()) hash = BitConverter.ToString(sha.ComputeHash(source)).Replace("-", "").ToLowerInvariant();
            if (hash != SupportedHash) return;
            if (missionPath.Length != 0)
            {
                string original = Path.GetFullPath(Path.Combine(Path.GetDirectoryName(game.Location)!, "..", "StreamingAssets", "original")) + Path.DirectorySeparatorChar;
                missionPath = Path.GetFullPath(missionPath);
                if (!missionPath.StartsWith(original, StringComparison.OrdinalIgnoreCase) || !missionPath.EndsWith(".ini", StringComparison.OrdinalIgnoreCase) || missionHash.Length != 64) return;
                string actual;
                using (var file = File.OpenRead(missionPath))
                using (var sha = SHA256.Create()) actual = BitConverter.ToString(sha.ComputeHash(file)).Replace("-", "").ToLowerInvariant();
                if (actual != missionHash) return;
            }
            Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(output))!);
            using (var stream = new FileStream(output, FileMode.CreateNew, FileAccess.Write, FileShare.Read))
            using (var text = new StreamWriter(stream, new UTF8Encoding(false)))
            {
                healthy = true;
                text.WriteLine("{\"event\":\"verified-loader\",\"profile\":\"native-ai-execution-v0\",\"assembly_sha256\":\"" + hash + "\",\"stopwatch_frequency\":" + Stopwatch.Frequency + "}");
                while (true)
                {
                    Sample? sample = null;
                    lock (queue) { if (queue.Count > 0) sample = queue.Dequeue(); }
                    if (sample != null) text.WriteLine(Encode(sample));
                    else { text.Flush(); if (stopping) break; wake.WaitOne(1000); }
                    if (stream.Position > 8 * 1024 * 1024) break;
                }
            }
        }
        catch { /* Main thread observes writer exit, restores its lease and stops. */ }
        finally { healthy = false; }
    }
    private static string Quote(string text)
    {
        var result = new StringBuilder("\"");
        int length = Math.Min(256, text.Length);
        for (int i = 0; i < length; i++)
        {
            char value = text[i];
            if (value == '"' || value == '\\') result.Append('\\').Append(value);
            else if (value < 32) result.Append("\\u").Append(((int)value).ToString("x4"));
            else result.Append(value);
        }
        return result.Append('"').ToString();
    }
    private static string Encode(Sample s)
    {
        var b = new StringBuilder();
        b.Append("{\"event\":").Append(Quote(s.Event)).Append(",\"mode\":").Append(Quote(s.Mode)).Append(",\"detail\":").Append(Quote(s.Detail));
        b.Append(",\"owned_task_status\":").Append(Quote(s.OwnedTaskStatus));
        void N(string key, double value) => b.Append(",\"").Append(key).Append("\":").Append(double.IsNaN(value) || double.IsInfinity(value) ? "null" : value.ToString("R", CultureInfo.InvariantCulture));
        N("wall_s", s.Wall); N("sim_s", s.Simulation); N("compression", s.Compression); N("frames", s.Frames); N("p95_frame_ms_bucket", s.P95FrameMs);
        N("main_ticks_total", s.MainTicks); N("main_max_ms", s.MaxMainMs); N("heap_bytes", s.Heap); N("gc0", s.Gc0); N("gc1", s.Gc1); N("gc2", s.Gc2); N("dropped", s.Dropped); N("own_count", s.OwnCount);
        N("screen_width", s.ScreenWidth); N("screen_height", s.ScreenHeight);
        b.Append(",\"frame_buckets_ms\":[");
        bool firstBucket = true;
        for (int i = 0; i < s.FrameBins.Length; i++)
        {
            if (s.FrameBins[i] == 0) continue;
            if (!firstBucket) b.Append(','); firstBucket = false;
            b.Append('[').Append(i).Append(',').Append(s.FrameBins[i]).Append(']');
        }
        b.Append("],\"native_flag\":").Append(s.NativeFlag ? "true" : "false").Append(",\"lease_active\":").Append(s.Lease ? "true" : "false").Append(",\"units\":[");
        for (int i = 0; i < s.Units.Length; i++)
        {
            Unit u = s.Units[i]; if (i > 0) b.Append(',');
            b.Append("{\"id\":").Append(Quote(u.Id)).Append(",\"kind\":").Append(Quote(u.Kind)).Append(",\"state\":").Append(Quote(u.State)).Append(",\"order\":").Append(Quote(u.Order));
            b.Append(",\"weapons\":").Append(Quote(u.Weapons)).Append(",\"emcon\":").Append(Quote(u.Emcon));
            N("x", u.X); N("y", u.Y); N("z", u.Z); N("speed_knots", u.Speed); N("unity_heading", u.Heading);
            b.Append(",\"torpedo_alert\":").Append(u.Torpedo ? "true" : "false").Append(",\"missile_alert\":").Append(u.Missile ? "true" : "false").Append('}');
        }
        return b.Append("]}").ToString();
    }
}
