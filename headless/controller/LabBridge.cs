using System;
using System.IO;
using System.Reflection;
using System.Threading;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace SeaPowerHeadless;

// Optional in-process adapter. Never starts the bridge's HTTP listener.
internal static class LabBridge
{
    private static MethodInfo dispatch, tick;
    private static FieldInfo bodyField;

    private static void Bind()
    {
        if (System.Environment.GetEnvironmentVariable("SEAPOWER_LAB_BRIDGE") != "1")
            throw new InvalidOperationException("The full-information campaign bridge was not enabled at launch.");
        var dll = Path.Combine(Application.streamingAssetsPath, "dsh-spmcp", "SeaPowerAgentBridge.dll");
        var assembly = Assembly.LoadFrom(dll);
        var api = assembly.GetType("SeaPowerAgentBridge.Api", true);
        var core = assembly.GetType("SeaPowerAgentBridge.Core", true);
        core.GetField("MainThreadId").SetValue(null, Thread.CurrentThread.ManagedThreadId);
        tick = api.GetMethod("SessionTick", BindingFlags.Static | BindingFlags.Public | BindingFlags.NonPublic);
        var method = api.GetMethod("Dispatch", new[] { typeof(string), typeof(string), typeof(string) });
        bodyField = method.ReturnType.GetField("Body") ?? throw new InvalidDataException("Incompatible bridge response.");
        dispatch = method;
    }

    internal static JToken Route(JObject request)
    {
        if (dispatch == null) Bind();
        tick?.Invoke(null, null);
        if (request["calls"] == null) return Execute(request);
        if (!(request["calls"] is JArray calls) || calls.Count < 1 || calls.Count > 64)
            throw new InvalidDataException("Expected 1 to 64 bridge calls.");
        var results = new JArray();
        foreach (var call in calls) results.Add(Execute((JObject)call));
        return results;
    }

    private static JToken Execute(JObject call)
    {
        var path = (string)call["path"] ?? "";
        var method = (string)call["method"] ?? "GET";
        var head = path.Split('?', '/');
        if (head.Length < 2 || !path.StartsWith("/", StringComparison.Ordinal) ||
            (method != "GET" && method != "POST") || path.Contains("..") || path.Contains("\\"))
            throw new InvalidDataException("Expected a local bridge route.");
        switch (head[1])
        {
            case "mission": case "campaign": case "time": case "units": case "tracks":
            case "state": case "group": case "formations": case "taskforces": case "session":
                break;
            default: throw new InvalidDataException("Unsupported lab bridge route.");
        }
        string body = call["body"] is JObject payload ? payload.ToString(Formatting.None) : "";
        object response = dispatch.Invoke(null, new object[] { method, path, body });
        return JObject.Parse((string)bodyField.GetValue(response));
    }
}
