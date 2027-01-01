using System;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Threading;
using Newtonsoft.Json;

namespace SeaPowerAi.PlayerBridge;

// A presentation failure cannot invalidate the command transport. Only detached values cross threads.
internal sealed class CinemaLink
{
    internal sealed class Fix { public double Lat {get;set;} public double Lon {get;set;} public double HeightM {get;set;} public string Label {get;set;}=""; }
    internal sealed class Keys {public int Path {get;set;} public float Pace {get;set;}=1;public float Left {get;set;}=1;public float Right {get;set;}=1;public float Headroom {get;set;}=1;public float Cant {get;set;}=1;public float Lift {get;set;} public float Range {get;set;}=1;
        public bool Valid=>Path>=0&&Path<4&&Pace>=.85f&&Pace<=1.15f&&Left>=.77f&&Left<=1.13f&&Right>=.77f&&Right<=1.13f&&Headroom>=.79f&&Headroom<=1.13f&&Cant>=.71f&&Cant<=1.13f&&Math.Abs(Lift)<=.29f&&Range>=.97f&&Range<=1.03f;}
    internal sealed class Shot { public int Id {get;set;} public string Subject {get;set;}="";public string? Other {get;set;} public string? Secondary {get;set;} public string[]? Formation {get;set;} public string Move {get;set;}="";public int Direction {get;set;} public string Reason {get;set;}="";public bool Focus {get;set;} public Fix? LossFix {get;set;}public Keys? Motion {get;set;} }
    internal sealed class State {public bool On {get;set;} public bool Broadcast {get;set;} public int Epoch {get;set;} public Shot? Shot {get;set;} }
    internal sealed class Lock {public string shot="",launcher="",kind="";}
    private sealed class LockSet {public string kind="locks";public int epoch;public Lock[] locks=Array.Empty<Lock>();}
    private LockSet? lockState;
    public void Locks(int epoch,Lock[] locks)=>Interlocked.Exchange(ref lockState,new LockSet{epoch=epoch,locks=locks});
    private sealed class Feedback {public int epoch,id;public long sequence;public double? at;public string kind="",text="",subject="",reason="";public string other="";public string? move;}
    private readonly string ticket;private volatile bool closed;private volatile State? state;
    private Feedback? control,visibility,select,shot,beat;
    private readonly ConcurrentQueue<Feedback> details=new ConcurrentQueue<Feedback>();
    private int detailCount;
    public State? Latest=>state;
    public CinemaLink(string directory,string session){ticket=Path.Combine(directory,"cinema-"+session);new Thread(Run){IsBackground=true,Name="SeaPower.Cinematic"}.Start();}
    public void Close(){closed=true;state=null;}
    public void Report(string kind,int epoch,string text="",string subject="",string reason="",int id=0,long sequence=0,double? at=null,string other="",string? actualMove=null){var f=new Feedback{kind=kind,epoch=epoch,text=text,subject=subject,reason=reason,id=id,sequence=sequence,at=at,other=other,move=actualMove};
        if(kind=="shot")Interlocked.Exchange(ref shot,f);else if(kind=="beat")Interlocked.Exchange(ref beat,f);else if(kind=="select")Interlocked.Exchange(ref select,f);else if(kind=="visibility")Interlocked.Exchange(ref visibility,f);else if(kind=="detail"){
            if(Interlocked.Increment(ref detailCount)<=32)details.Enqueue(f);else Interlocked.Decrement(ref detailCount);
        }else Interlocked.Exchange(ref control,f);}
    private void Run(){while(!closed){try{if(File.Exists(ticket)&&new FileInfo(ticket).Length<=128){var t=File.ReadAllLines(ticket);if(t.Length==2&&int.TryParse(t[0],out int port)&&port>0&&port<=65535&&t[1].Length==64)Connect(port,t[1]);}}
        catch(Exception e) when(!(e is OutOfMemoryException)){/* An independent host or ticket can disappear at any time. */}
        finally{state=null;}if(!closed)Thread.Sleep(500);}}
    private void Connect(int port,string key){using(var tcp=new TcpClient()){tcp.NoDelay=true;tcp.SendTimeout=1500;tcp.Connect(IPAddress.Loopback,port);
        using(var stream=tcp.GetStream())using(var writer=new StreamWriter(stream,new UTF8Encoding(false),1024,true){AutoFlush=true,NewLine="\n"}){
            writer.WriteLine(key);var lease=Stopwatch.StartNew();var buf=new byte[4096];int used=0;
            while(!closed&&lease.ElapsedMilliseconds<3500){if(tcp.Client.Poll(0,SelectMode.SelectRead)){
                int n=stream.Read(buf,used,buf.Length-used);if(n<=0)return;used+=n;int start=0;
                for(int i=0;i<used;i++)if(buf[i]==10){var next=JsonConvert.DeserializeObject<State>(Encoding.UTF8.GetString(buf,start,i-start));if(next==null||next.Shot?.Subject.Length>128)return;state=next;start=i+1;lease.Restart();}
                if(start>0){Buffer.BlockCopy(buf,start,buf,0,used-start);used-=start;}if(used==buf.Length)return;
            }
            Send(writer,Interlocked.Exchange(ref control,null));Send(writer,Interlocked.Exchange(ref visibility,null));Send(writer,Interlocked.Exchange(ref select,null));for(int i=0;i<8&&details.TryDequeue(out var detail);i++){Interlocked.Decrement(ref detailCount);Send(writer,detail);}
            var locks=Interlocked.Exchange(ref lockState,null);if(locks!=null)writer.WriteLine(JsonConvert.SerializeObject(locks));
            Send(writer,Interlocked.Exchange(ref beat,null));Send(writer,Interlocked.Exchange(ref shot,null));Thread.Sleep(state?.On==true?25:150);
        }}}}
    private static void Send(StreamWriter w,Feedback? f){if(f!=null)w.WriteLine(JsonConvert.SerializeObject(f));}
}
