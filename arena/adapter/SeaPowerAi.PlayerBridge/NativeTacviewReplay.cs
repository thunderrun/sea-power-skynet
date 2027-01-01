using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Reflection.Emit;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using BepInEx.Logging;
using HarmonyLib;
using Microsoft.Win32.SafeHandles;
using SeaPower;
using UnityEngine.SceneManagement;

namespace SeaPowerAi.PlayerBridge;

// Hooks are installed once for the verified game build, independently of capture.
internal sealed class NativeTacviewReplay
{
    private static readonly Regex FileName=new Regex(@"\A[0-9]{4}-[0-9]{2}-[0-9]{2}_tacview_[0-9]{1,10}\.acmi\z",RegexOptions.CultureInvariant);
    private static volatile NativeTacviewReplay? current;
    private readonly Harmony harmony=new Harmony("studio.heyu.seapower.replay-tacview");
    private readonly ManualLogSource log;
    private readonly string logs;
    private readonly object markerGate=new object(); // only native writer threads take this lock
    private volatile Candidate? latest;

    internal sealed class MissionRecording
    {
        internal readonly string Id=Guid.NewGuid().ToString("D");
        internal readonly int Scene;
        internal volatile object? File;
        internal MissionRecording(int scene){Scene=scene;}
    }
    private sealed class Candidate
    {
        internal readonly WeakReference<TacviewWriter> Writer;
        internal readonly MissionRecording? Mission;
        internal readonly string Path,Name,Generation=Guid.NewGuid().ToString("D");
        internal Candidate(TacviewWriter writer,MissionRecording? mission,string path,string name)
        {Writer=new WeakReference<TacviewWriter>(writer);Mission=mission;Path=path;Name=name;}
    }

    internal MissionRecording? Mission {get;private set;}
    internal NativeTacviewReplay(string gameDir,ManualLogSource log)
    {logs=Path.GetFullPath(Path.Combine(gameDir,"Sea Power_Data","Logs"));this.log=log;}

    internal void Start()
    {
        try{
            harmony.Patch(AccessTools.Constructor(typeof(TacviewWriter),new[]{typeof(System.Collections.Concurrent.ConcurrentQueue<string>),typeof(string)}),
                postfix:new HarmonyMethod(typeof(NativeTacviewReplay),nameof(Constructed)));
            harmony.Patch(AccessTools.DeclaredMethod(typeof(TacviewWriter),nameof(TacviewWriter.WriteLoop)),
                transpiler:new HarmonyMethod(typeof(NativeTacviewReplay),nameof(ObserveOpen)));
            current=this;
        }catch(Exception e) when(e is not OutOfMemoryException){harmony.UnpatchSelf();log.LogWarning("tacview_replay_binding_unavailable");}
    }
    internal void Stop(){current=null;harmony.UnpatchSelf();}
    internal void Enter(Scene scene){if(Mission?.Scene!=scene.handle)Mission=new MissionRecording(scene.handle);}
    internal void Exit(Scene scene){if(Mission?.Scene==scene.handle)Mission=null;}

    private static void Constructed(TacviewWriter __instance,string __1)
    {
        if(current is not {} observer)return;
        observer.latest=null;
        try{
            string path=Path.GetFullPath(__1),name=Path.GetFileName(path);
            if(string.Equals(Path.GetDirectoryName(path),observer.logs,StringComparison.OrdinalIgnoreCase)&&FileName.IsMatch(name))
                observer.latest=new Candidate(__instance,observer.Mission,path,name);
        }catch(Exception e) when(e is not OutOfMemoryException){observer.log.LogWarning("tacview_replay_path_unavailable");}
    }

    private static IEnumerable<CodeInstruction> ObserveOpen(IEnumerable<CodeInstruction> instructions)
    {
        var target=AccessTools.Constructor(typeof(StreamWriter),new[]{typeof(string),typeof(bool)});
        int matches=0;
        foreach(var instruction in instructions){
            yield return instruction;
            if(instruction.opcode!=OpCodes.Newobj||!Equals(instruction.operand,target))continue;
            matches++;
            // Leave the original StreamWriter on the stack; the callback does not own it.
            yield return new CodeInstruction(OpCodes.Dup);
            yield return new CodeInstruction(OpCodes.Ldarg_0);
            yield return new CodeInstruction(OpCodes.Call,AccessTools.DeclaredMethod(typeof(NativeTacviewReplay),nameof(Opened)));
        }
        if(matches!=1)throw new InvalidOperationException("unexpected_tacview_writer_open");
    }

    private static void Opened(StreamWriter writer,TacviewWriter nativeWriter)
    {
        if(current is not {} observer||observer.latest is not {} open||!open.Writer.TryGetTarget(out var expected)||!ReferenceEquals(expected,nativeWriter))return;
        try{observer.Confirm(writer,open);}
        catch(Exception e) when(e is not OutOfMemoryException){observer.log.LogWarning("tacview_replay_identity_unavailable");}
    }

    private void Confirm(StreamWriter writer,Candidate open)
    {
        // Native WriteHeader has completed. Publish the generation before the append loop
        // can write frame data, even when no Commander link is running.
        lock(markerGate){
            if(!ReferenceEquals(latest,open))return;
            if(Redirected(logs)||Redirected(open.Path))return;
            string directory=Path.Combine(logs,".commander-tacview");
            Directory.CreateDirectory(directory);
            if(Redirected(directory))return;
            string marker=Path.Combine(directory,open.Name+".generation");
            ReplaceMarker(marker,open.Generation);
            if(open.Mission is not {} mission||mission.File!=null||writer.BaseStream is not FileStream append||!TryIdentify(append,out var native))return;
            using var input=new FileStream(open.Path,FileMode.Open,FileAccess.Read,FileShare.ReadWrite|FileShare.Delete);
            if(!TryIdentify(input,out var read)||read.Volume!=native.Volume||read.Index!=native.Index)return;
            var bytes=new byte[1024];int length=input.Read(bytes,0,bytes.Length),lines=0;
            for(int i=0;i<length;i++){
                if(bytes[i]!='\n'||++lines!=5)continue;
                using var sha=SHA256.Create();
                string digest=BitConverter.ToString(sha.ComputeHash(bytes,0,i+1)).Replace("-","").ToLowerInvariant();
                mission.File=new {name=open.Name,generation=open.Generation,header_sha256=digest,
                    file_index=native.Index.ToString("x16",CultureInfo.InvariantCulture),volume=native.Volume.ToString("x8",CultureInfo.InvariantCulture)};
                return;
            }
        }
    }

    private static bool Redirected(string path)=>(File.GetAttributes(path)&FileAttributes.ReparsePoint)!=0;
    private static void ReplaceMarker(string marker,string generation)
    {
        string temp=marker+"."+generation+".tmp";
        try{
            File.WriteAllText(temp,generation,new UTF8Encoding(false));
            if(File.Exists(marker))File.Replace(temp,marker,null);else File.Move(temp,marker);
        }catch{
            // A failed update must not leave the previous generation looking current.
            File.Delete(marker);throw;
        }finally{File.Delete(temp);}
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct FileInformation
    {
        internal uint Attributes,CreationLow,CreationHigh,AccessLow,AccessHigh,WriteLow,WriteHigh,Volume,SizeHigh,SizeLow,Links,IndexHigh,IndexLow;
        internal ulong Index=>((ulong)IndexHigh<<32)|IndexLow;
    }
    [DllImport("kernel32.dll",SetLastError=true)]
    private static extern bool GetFileInformationByHandle(SafeFileHandle file,out FileInformation info);
    private static bool TryIdentify(FileStream file,out FileInformation info)=>GetFileInformationByHandle(file.SafeFileHandle,out info)&&info.Index!=0;
}
