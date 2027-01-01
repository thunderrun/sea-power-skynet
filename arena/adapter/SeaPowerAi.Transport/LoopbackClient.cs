using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Threading;

namespace SeaPowerAi.Transport;

public enum WireKind : byte { Profile=1, Observation=2, Command=3, Feedback=4, Invalidate=5, ReferenceRequest=6, ReferenceResult=7, PlayerMode=8, CoastalShips=9, CompressedObservation=10, CommanderReport=11, ReplayMetadata=12, CommanderPrompt=13, CommanderPromptStatus=14 }

/// <summary>Immutable opaque bytes. This is NOT contract decoding, information filtering or command admission.</summary>
public sealed class WireMessage
{
    public WireKind Kind {get;}
    internal ArraySegment<byte> Data {get;}
    public int Length=>Data.Count;
    internal bool IsObservation=>Kind is WireKind.Observation or WireKind.CompressedObservation;
    public WireMessage(WireKind kind,byte[] payload)
    {
        if (payload==null) throw new ArgumentNullException(nameof(payload));
        Validate(kind,payload.Length);
        Kind=kind;Data=new ArraySegment<byte>((byte[])payload.Clone());
    }
    private WireMessage(WireKind kind,ArraySegment<byte> payload)
    {Validate(kind,payload.Count);Kind=kind;Data=payload;}
    private static void Validate(WireKind kind,int length)
    {
        if (!Enum.IsDefined(typeof(WireKind),kind)) throw new ArgumentException("unknown_message_kind");
        // The signed length includes the kind byte. Player mode is a single ASCII digit.
        if (length==0 || length==int.MaxValue || kind==WireKind.PlayerMode && length!=1)
            throw new ArgumentException("invalid_frame_length");
        if (kind==WireKind.CommanderReport && length>8192)throw new ArgumentException("commander_report_too_large");
        if (kind==WireKind.ReplayMetadata && length>1024)throw new ArgumentException("replay_metadata_too_large");
        if (kind==WireKind.CommanderPrompt && length>8192)throw new ArgumentException("commander_prompt_too_large");
        if (kind==WireKind.CommanderPromptStatus && length>1024)throw new ArgumentException("commander_prompt_status_too_large");
    }
    /// <summary>Serialize directly into the frame's owned buffer. The writer borrows the stream for this call.</summary>
    public static WireMessage FromWriter(WireKind kind,Action<Stream> write,int initialCapacity=0)
    {
        using (var buffer=initialCapacity>0?new MemoryStream(initialCapacity):new MemoryStream())
        {
            write(buffer);
            return FromBuffer(kind,buffer);
        }
    }
    internal static WireMessage FromBuffer(WireKind kind,MemoryStream buffer)
    {
        if (!buffer.TryGetBuffer(out var payload)) throw new ArgumentException("invalid_frame_buffer");
        return new WireMessage(kind,payload);
    }
    public byte[] CopyPayload()
    {
        var copy=new byte[Length];
        Buffer.BlockCopy(Data.Array!,Data.Offset,copy,0,copy.Length);
        return copy;
    }
}

/// <summary>
/// Portable worker-owned TCP client. Public enqueue/take/RequestStop only move detached bytes/signals.
/// All socket/RNG/authentication work belongs to its two background workers, never Unity's main thread.
/// No reconnect, game launch, process launch, JSON activation, native objects or command execution.
/// </summary>
public sealed class LoopbackClient : IDisposable
{
    public const int QueueLimit=64;
    private const int IoBlockBytes=64*1024, ProgressTimeoutMs=5000;
    private static readonly byte[] Magic={83,80,65,73,0,1};
    private readonly int port;
    private readonly byte[] key;
    private readonly Action? onIncoming;
    private readonly object gate=new object();
    private readonly Queue<WireMessage> outgoing=new Queue<WireMessage>(QueueLimit),incoming=new Queue<WireMessage>(QueueLimit);
    private readonly AutoResetEvent outgoingChanged=new AutoResetEvent(false),incomingSpace=new AutoResetEvent(false),incomingChanged=new AutoResetEvent(false);
    private readonly ManualResetEvent stopping=new ManualResetEvent(false),completed=new ManualResetEvent(false);
    private readonly ManualResetEvent drained=new ManualResetEvent(true);
    private WireMessage? latest;
    private long latestTag,dequeuedObservationTag;
    private bool started,closed,disposed,receiverStarted,senderExited,receiverExited,writing;
    private volatile bool connected;
    private Thread? sender,receiver;
    private string? failure;
    public bool Connected=>connected;
    public string? FailureReason {get {lock (gate) return failure;}}
    public long DequeuedObservationTag {get {lock (gate) return dequeuedObservationTag;}}

    public LoopbackClient(int port,byte[] runKey,Action? onIncoming=null)
    {
        if (port<1 || port>65535) throw new ArgumentOutOfRangeException(nameof(port));
        if (runKey==null || runKey.Length!=32) throw new ArgumentException("invalid_run_key");
        this.port=port;key=(byte[])runKey.Clone();this.onIncoming=onIncoming;
    }
    public void Start()
    {
        lock (gate)
        {
            if (started || closed || disposed) throw new InvalidOperationException("client_already_started_or_closed");
            started=true;sender=new Thread(SendWorker) {IsBackground=true,Name="SeaPowerAi.Transport.Send"};
            try {sender.Start();}
            catch (Exception exception) when (!(exception is OutOfMemoryException))
            {started=false;closed=true;failure="worker_start_failed";Array.Clear(key,0,key.Length);completed.Set();throw new InvalidOperationException("worker_start_failed");}
        }
    }
    public bool TryPublish(WireMessage message)=>TryPublish(message,0);
    public bool TryPublish(WireMessage message,long observationTag)
    {
        if (message==null) throw new ArgumentNullException(nameof(message));
        if (message.Kind is WireKind.Command or WireKind.ReferenceRequest or WireKind.PlayerMode or WireKind.CoastalShips or WireKind.CommanderReport or WireKind.CommanderPromptStatus) throw new ArgumentException("wrong_message_direction");
        lock (gate)
        {
            if (closed || disposed) return false;
            if (message.Kind==WireKind.Profile || message.Kind==WireKind.Invalidate) {latest=null;latestTag=0;}
            if (message.IsObservation) {latest=message;latestTag=observationTag;}
            else {if (outgoing.Count==QueueLimit) return false;outgoing.Enqueue(message);}
            drained.Reset();
            outgoingChanged.Set();return true;
        }
    }
    public bool TryTakeCommand(out WireMessage? command)
    {
        lock (gate)
        {
            command=null;
            if (closed || disposed || incoming.Count==0) return false;
            command=incoming.Dequeue();incomingSpace.Set();return true;
        }
    }
    // Blocking waits are for external/test/host workers only, not a Unity callback.
    public bool WaitForCommand(int milliseconds)=>incomingChanged.WaitOne(milliseconds);
    public bool WaitForStop(int milliseconds)=>completed.WaitOne(milliseconds);
    public bool WaitForDrain(int milliseconds)
    {if (!drained.WaitOne(milliseconds)) return false;lock (gate) return !closed && !writing && outgoing.Count==0 && latest==null;}
    public void RequestStop()
    {
        lock (gate)
        {
            if (closed || disposed) return;
            closed=true;latest=null;outgoing.Clear();incoming.Clear();
            stopping.Set();outgoingChanged.Set();incomingSpace.Set();incomingChanged.Set();drained.Set();
            if (!started) {Array.Clear(key,0,key.Length);completed.Set();}
        }
    }
    private void Fail(string reason) {lock (gate) {if (failure==null) failure=reason;}RequestStop();}
    private WireMessage? Next()
    {
        while (true)
        {
            lock (gate)
            {
                if (closed) return null;
                if (outgoing.Count!=0) {writing=true;return outgoing.Dequeue();}
                if (latest!=null) {var value=latest;long tag=latestTag;latest=null;latestTag=0;if (tag>dequeuedObservationTag) dequeuedObservationTag=tag;writing=true;return value;}
            }
            outgoingChanged.WaitOne();
        }
    }
    private sealed class Deadline
    {
        private readonly Stopwatch clock=Stopwatch.StartNew();
        private readonly int milliseconds;
        public Deadline(int milliseconds) {this.milliseconds=milliseconds;}
        public int Remaining
        {
            get {long left=milliseconds-clock.ElapsedMilliseconds;if (left<=0) throw new IOException("transport_deadline");return (int)left;}
        }
    }
    private static byte[] Read(TcpClient client,NetworkStream stream,int size,Deadline deadline)
    {
        var result=new byte[size];int offset=0;
        while (offset<size)
        {
            client.ReceiveTimeout=deadline.Remaining;
            int count=stream.Read(result,offset,size-offset);if (count==0) throw new EndOfStreamException();offset+=count;
        }
        return result;
    }
    private static void Write(TcpClient client,NetworkStream stream,byte[] data,Deadline deadline)
    {client.SendTimeout=deadline.Remaining;stream.Write(data,0,data.Length);}
    private static byte[] Mac(byte[] key,string role,byte[] server,byte[] client)
    {
        byte[] tag=System.Text.Encoding.ASCII.GetBytes(role),input=new byte[Magic.Length+tag.Length+64];
        Buffer.BlockCopy(Magic,0,input,0,Magic.Length);Buffer.BlockCopy(tag,0,input,Magic.Length,tag.Length);
        Buffer.BlockCopy(server,0,input,Magic.Length+tag.Length,32);Buffer.BlockCopy(client,0,input,Magic.Length+tag.Length+32,32);
        using (var hmac=new HMACSHA256(key)) return hmac.ComputeHash(input);
    }
    private static bool Equal(byte[] left,byte[] right)
    {if (left.Length!=right.Length) return false;int difference=0;for (int i=0;i<left.Length;i++) difference|=left[i]^right[i];return difference==0;}
    private void Authenticate(TcpClient client,NetworkStream stream)
    {
        var deadline=new Deadline(3000);byte[] hello=Read(client,stream,38,deadline),prefix=new byte[6],server=new byte[32],nonce=new byte[32];
        Buffer.BlockCopy(hello,0,prefix,0,6);if (!Equal(prefix,Magic)) throw new IOException("unsupported_transport");
        Buffer.BlockCopy(hello,6,server,0,32);using (var rng=RandomNumberGenerator.Create()) rng.GetBytes(nonce);
        Write(client,stream,nonce,deadline);Write(client,stream,Mac(key,"adapter",server,nonce),deadline);
        if (!Equal(Read(client,stream,32,deadline),Mac(key,"service",server,nonce))) throw new IOException("authentication_failed");
    }
    private void SendWorker()
    {
        TcpClient? client=null;
        try
        {
            client=new TcpClient(AddressFamily.InterNetwork) {NoDelay=true};
            IAsyncResult pending=client.BeginConnect(IPAddress.Loopback,port,null,null);
            // Do not dispose pending.AsyncWaitHandle: .NET's TaskToAsyncResult can return
            // a shared WaitHandle for synchronously completed tasks (e.g., loopback connect).
            if (!pending.IsCompleted)
            {
                if (WaitHandle.WaitAny(new[] {pending.AsyncWaitHandle,stopping},3000)!=0) throw new IOException("connection_deadline_or_stop");
            }
            else if (stopping.WaitOne(0))
            {
                throw new IOException("connection_deadline_or_stop");
            }
            client.EndConnect(pending);
            NetworkStream stream=client.GetStream();Authenticate(client,stream);connected=true;
            var socket=client;
            receiver=new Thread(()=>ReceiveWorker(socket,stream)) {IsBackground=true,Name="SeaPowerAi.Transport.Receive"};receiver.Start();receiverStarted=true;
            WireMessage? message;
            var header=new byte[5];
            while ((message=Next())!=null)
            {
                int length=message.Length+1;
                header[0]=(byte)(length>>24);header[1]=(byte)(length>>16);header[2]=(byte)(length>>8);header[3]=(byte)length;header[4]=(byte)message.Kind;
                client.SendTimeout=ProgressTimeoutMs;
                stream.Write(header,0,header.Length);
                var data=message.Data;
                int end=data.Offset+data.Count;
                for(int offset=data.Offset;offset<end;)
                {
                    int count=Math.Min(IoBlockBytes,end-offset);
                    stream.Write(data.Array!,offset,count);
                    offset+=count;
                }
                lock (gate) {writing=false;if (outgoing.Count==0 && latest==null) drained.Set();}
            }
        }
        catch (Exception exception) when (!(exception is OutOfMemoryException))
        {lock (gate) {if (!closed) failure="connection_authentication_or_send_failed";}}
        finally
        {
            RequestStop();connected=false;
            client?.Close(); // Worker-owned close wakes the idle receiver; no socket close on RequestStop's caller.
            if (receiverStarted && !receiver!.Join(6000))
                lock (gate) {failure="receiver_shutdown_timeout";}
            Array.Clear(key,0,key.Length);
            lock (gate) {senderExited=true;if (!receiverStarted || receiverExited) completed.Set();}
        }
    }
    private void ReceiveWorker(TcpClient client,NetworkStream stream)
    {
        var rate=Stopwatch.StartNew();int messages=0;
        var header=new byte[5];var block=new byte[IoBlockBytes];
        try
        {
            while (!stopping.WaitOne(0))
            {
                client.ReceiveTimeout=0;
                if(stream.Read(header,0,1)==0)throw new EndOfStreamException();
                client.ReceiveTimeout=ProgressTimeoutMs;
                for(int offset=1;offset<header.Length;)
                {
                    int count=stream.Read(header,offset,header.Length-offset);
                    if(count==0) throw new EndOfStreamException();
                    offset+=count;
                }
                int length=(header[0]<<24)|(header[1]<<16)|(header[2]<<8)|header[3];
                if (length<2) throw new IOException("invalid_frame_length");
                var kind=(WireKind)header[4];
                if (kind is not (WireKind.Command or WireKind.ReferenceRequest or WireKind.PlayerMode or WireKind.CoastalShips or WireKind.CommanderReport or WireKind.CommanderPromptStatus)) throw new IOException("wrong_message_direction");
                if (kind==WireKind.PlayerMode && length!=2) throw new IOException("invalid_player_mode_frame");
                if (kind==WireKind.CommanderReport && length>8193)throw new IOException("commander_report_too_large");
                if (kind==WireKind.CommanderPromptStatus && length>1025)throw new IOException("commander_prompt_status_too_large");
                WireMessage command;
                // Grow only for bytes the authenticated peer actually sends. A length
                // prefix alone cannot allocate a full message or enter the work queue.
                using (var buffer=new MemoryStream())
                {
                    for(int remaining=length-1;remaining>0;)
                    {
                        int count=stream.Read(block,0,Math.Min(remaining,block.Length));
                        if(count==0) throw new EndOfStreamException();
                        buffer.Write(block,0,count);
                        remaining-=count;
                    }
                    command=WireMessage.FromBuffer(kind,buffer);
                }
                if (rate.ElapsedMilliseconds>=1000) {rate.Restart();messages=0;}
                if (++messages>256) throw new IOException("message_rate_limit");
                while (true)
                {
                    lock (gate)
                    {
                        if (closed) return;
                        if (incoming.Count<QueueLimit) {incoming.Enqueue(command);incomingChanged.Set();break;}
                    }
                    if (WaitHandle.WaitAny(new WaitHandle[] {incomingSpace,stopping})!=0) return;
                }
                onIncoming?.Invoke();
            }
        }
        catch (Exception exception) when (!(exception is OutOfMemoryException))
        {if (!stopping.WaitOne(0)) Fail("peer_disconnected_or_invalid_command_frame");}
        finally {lock (gate) {receiverExited=true;if (senderExited) completed.Set();}}
    }
    public void Dispose()
    {
        RequestStop();
        // No joining or network work on this caller. The host can wait on a worker and
        // dispose again after completion; safe handles also retain normal GC cleanup.
        lock (gate)
        {
            if (disposed || !completed.WaitOne(0)) return;
            disposed=true;outgoingChanged.Dispose();incomingSpace.Dispose();incomingChanged.Dispose();stopping.Dispose();completed.Dispose();drained.Dispose();
        }
    }
}
