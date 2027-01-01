using System;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Threading;
using System.Text;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace SeaPowerAi.PlayerBridge;

// Packaged controls use a private child pipe. The isolated development game
// uses the source host that launched it. The same menu reads both receipts.
internal sealed class WorkshopHost : IDisposable
{
    private readonly string package,game,data,discovery;
    private readonly string? externalKey;
    private readonly Uri? externalSettings;
    private string? lastState;
    private readonly BlockingCollection<string> requests=new BlockingCollection<string>(64);
    private int running,closed;
    internal volatile JObject? State;
    internal volatile string? Error;
    internal WorkshopHost(string package,string game,string data,string discovery,string? externalKey=null,int externalPort=0)
    {
        this.package=package;this.game=game;this.data=data;this.discovery=discovery;this.externalKey=externalKey;
        if(externalKey!=null)externalSettings=new Uri($"http://127.0.0.1:{externalPort}/api/native-settings");
    }

    internal void Send(object message)
    {
        if(Volatile.Read(ref closed)!=0)return;
        if(Interlocked.CompareExchange(ref running,1,0)==0){
            Error=null;new Thread(Run){Name="Commander Workshop host",IsBackground=true}.Start();
        }
        if(!requests.TryAdd(JsonConvert.SerializeObject(message)))Error="Companion is busy; try again.";
    }
    private void Run()
    {
        try{
            if(externalSettings!=null)RunExternal();else RunPackaged();
        }catch(Exception e) when(!(e is OutOfMemoryException)){Error??="Could not start the companion: "+e.GetType().Name;}
        finally{State=null;lastState=null;while(requests.TryTake(out _)){}Interlocked.Exchange(ref running,0);}
    }
    private void AcceptState(string text)
    {
        if(State is {} previous&&lastState==text){Error=(string?)previous["error"];return;}
        var state=JObject.Parse(text);
        if((int?)state["port"] is not (>0 and <=65535))throw new InvalidDataException("Invalid companion settings reply.");
        lastState=text;State=state;Error=(string?)state["error"];
    }
    private void RunPackaged()
    {
        var start=new ProcessStartInfo(Path.Combine(package,"runtime","node.exe"),"companion/host/server.js --workshop"){
            WorkingDirectory=Path.Combine(package,"app"),UseShellExecute=false,CreateNoWindow=true,
            RedirectStandardInput=true,RedirectStandardOutput=true,RedirectStandardError=true,StandardOutputEncoding=Encoding.UTF8};
        start.EnvironmentVariables.Remove("NODE_OPTIONS");
        start.EnvironmentVariables.Remove("NODE_PATH");
        start.EnvironmentVariables["SEA_POWER_GAME_DIR"]=game;
        start.EnvironmentVariables["COMPANION_DATA_DIR"]=data;
        start.EnvironmentVariables["COMPANION_CONFIG_DIR"]=Path.Combine(data,"config");
        start.EnvironmentVariables["COMPANION_DISCOVERY_ROOT"]=discovery;
        using var child=new Process{StartInfo=start};
        child.OutputDataReceived+=(_,e)=>{
            if(e.Data==null||!e.Data.StartsWith("{",StringComparison.Ordinal))return;
            try{AcceptState(e.Data);}
            catch(Exception error) when(error is JsonException or InvalidDataException){Error="Invalid companion settings reply.";}
        };
        child.ErrorDataReceived+=(_,e)=>{if(e.Data?.Contains("already in use")==true)Error="Companion port is in use. Close the other host and retry.";};
        child.Start();child.BeginOutputReadLine();child.BeginErrorReadLine();
        while(!requests.IsCompleted&&!child.HasExited){
            if(requests.TryTake(out string message,250))child.StandardInput.WriteLine(message);
        }
        if(!child.HasExited)child.StandardInput.Close(); // EOF: flush recordings and exit.
        child.WaitForExit();
        if(Volatile.Read(ref closed)==0)Error??="Companion stopped. Open Commander to restart it.";
    }
    private void RunExternal()
    {
        var chars=new char[1024];
        while(!requests.IsCompleted){
            requests.TryTake(out string message,1000);
            if(Volatile.Read(ref closed)!=0)return;
            try{
                var request=(HttpWebRequest)WebRequest.Create(externalSettings!);
                request.Proxy=null;request.AllowAutoRedirect=false;request.Timeout=message==null?1500:12000;request.ReadWriteTimeout=1500;
                request.Headers[HttpRequestHeader.Authorization]="Bearer "+externalKey;
                if(message!=null){
                    var body=Encoding.UTF8.GetBytes(message);
                    request.Method="POST";request.ContentType="application/json";request.ContentLength=body.Length;
                    using var output=request.GetRequestStream();output.Write(body,0,body.Length);
                }
                using var response=(HttpWebResponse)request.GetResponse();
                if(response.StatusCode!=HttpStatusCode.OK)throw new IOException("Native settings unavailable.");
                using var input=new StreamReader(response.GetResponseStream(),Encoding.UTF8);
                var state=new StringBuilder();
                for(int count;(count=input.Read(chars,0,chars.Length))>0;){
                    if(state.Length+count>65536)throw new InvalidDataException("Companion settings reply too large.");
                    state.Append(chars,0,count);
                }
                AcceptState(state.ToString());
            }catch(WebException e){e.Response?.Dispose();State=null;Error="Development companion unavailable.";}
            catch(Exception e) when(e is IOException or JsonException){State=null;Error="Invalid companion settings reply.";}
        }
    }
    internal void OpenBrowser(string section)
    {
        if(State?["port"]?.Value<int>() is not int port)return;
        if(section!="live"&&section!="providers"&&section!="profiles"&&section!="replays"&&section!="commanders")return;
        var uri=$"http://127.0.0.1:{port}/#{section}";
        new Thread(()=>{try{Process.Start(new ProcessStartInfo(uri){UseShellExecute=true})?.Dispose();}
            catch(Exception e) when(!(e is OutOfMemoryException)){Error="Open "+uri+" in your browser.";}}){IsBackground=true}.Start();
    }
    public void Dispose(){if(Interlocked.Exchange(ref closed,1)==0)requests.CompleteAdding();}
}
