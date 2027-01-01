using System;
using System.Buffers.Binary;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Threading;
using SeaPowerAi.Transport;
using SeaPowerAi.Adapter.Core;
using SeaPowerAi.Contracts;
using System.Reflection;

namespace SeaPowerAi.Experiment.Tests;

public static class LoopbackTransportChecks
{
    private static int assertions;
    private static void Check(bool value,string name) {assertions++;if (!value) throw new Exception("Transport invariant: "+name);}
    public static void Run()
    {
        foreach (WireKind kind in Enum.GetValues(typeof(WireKind)))
        {
            var input=new byte[] {1};var message=new WireMessage(kind,input);input[0]=255;
            Check(message.CopyPayload()[0]==1,"immutable caller buffer "+kind);
            var copy=message.CopyPayload();copy[0]=99;Check(message.CopyPayload()[0]==1,"immutable returned buffer "+kind);
            try {new WireMessage(kind,Array.Empty<byte>());throw new Exception("Expected empty frame refusal");}
            catch (ArgumentException) {Check(true,"empty frame rejected "+kind);}
        }
        try {new WireMessage(WireKind.PlayerMode,new byte[2]);throw new Exception("Expected player mode shape refusal");}
        catch (ArgumentException) {Check(true,"player mode is one byte by definition");}
        try {new WireMessage(WireKind.CommanderReport,new byte[8193]);throw new Exception("Expected commander report size refusal");}
        catch (ArgumentException) {Check(true,"commander reports have a separate frame bound");}
        try {new WireMessage(WireKind.CommanderPrompt,new byte[8193]);throw new Exception("Expected commander prompt size refusal");}
        catch (ArgumentException) {Check(true,"commander prompts have a separate frame bound");}
        try {new WireMessage((WireKind)99,new byte[] {1});throw new Exception("Expected kind refusal");}
        catch (ArgumentException) {Check(true,"unknown kind rejected");}
        // Synthetic non-secret structural key only. Real interop keys arrive through stdin,
        // generated in the parent process; never argv, stdout, exceptions or run artifacts.
        using (var client=new LoopbackClient(1,new byte[32]))
        {
            Check(client.WaitForDrain(0),"empty unsent queue is drained");
            for (int i=0;i<64;i++) Check(client.TryPublish(new WireMessage(WireKind.Feedback,new byte[] {1})),"bounded reliable enqueue");
            Check(!client.TryPublish(new WireMessage(WireKind.Feedback,new byte[] {1})),"queue backpressure without eviction");
            Check(!client.WaitForDrain(0),"pending reliable bytes are not drained before a worker sends them");
            for (int i=0;i<100;i++) Check(client.TryPublish(new WireMessage(WireKind.Observation,new byte[] {1})),"latest observation replacement");
            Check(!client.TryTakeCommand(out var absent) && absent==null,"cheap empty main-thread take");
            try {client.TryPublish(new WireMessage(WireKind.Command,new byte[] {1}));throw new Exception("Expected direction refusal");}
            catch (ArgumentException) {Check(true,"adapter cannot send caller commands as observations");}
            client.RequestStop();Check(client.WaitForStop(0),"stop before Start closes without I/O");
            Check(!client.WaitForDrain(0),"shutdown wakes drain wait but never claims discarded bytes were sent");
            Check(!client.TryPublish(new WireMessage(WireKind.Observation,new byte[] {1})),"terminal client cannot reopen");
            try {client.Start();throw new Exception("Expected restart refusal");}
            catch (InvalidOperationException) {Check(true,"no automatic reconnect");}
        }
        LargeFrames();
        CompressedWireDelta();
        Console.WriteLine("Managed transport invariants passed: "+assertions+" (no game/model/external network).");
    }

    private static void LargeFrames()
    {
        using var listener=new TcpListener(IPAddress.Loopback,0);listener.Start();
        var key=RandomNumberGenerator.GetBytes(32);
        using var incomingWoke=new ManualResetEventSlim(false);
        using var client=new LoopbackClient(((IPEndPoint)listener.LocalEndpoint).Port,key,()=>incomingWoke.Set());
        using var deadline=new CancellationTokenSource(5000);
        client.Start();
        using var peer=listener.AcceptTcpClientAsync(deadline.Token).AsTask().GetAwaiter().GetResult();
        peer.ReceiveTimeout=5000;peer.SendTimeout=5000;
        using var stream=peer.GetStream();
        byte[] Read(int count){var bytes=new byte[count];stream.ReadExactly(bytes);return bytes;}
        byte[] magic={83,80,65,73,0,1};var server=RandomNumberGenerator.GetBytes(32);
        stream.Write(magic);stream.Write(server);
        var proof=Read(64);
        byte[] Mac(string role)
        {
            using var mac=IncrementalHash.CreateHMAC(HashAlgorithmName.SHA256,key);
            mac.AppendData(magic);mac.AppendData(Encoding.ASCII.GetBytes(role));mac.AppendData(server);mac.AppendData(proof.AsSpan(0,32));
            return mac.GetHashAndReset();
        }
        Check(proof.AsSpan(32).SequenceEqual(Mac("adapter")),"managed client authenticates before moving large frames");
        stream.Write(Mac("service"));
        var command=Encoding.UTF8.GetBytes(new string('a',32000));
        foreach(var kind in new[]{WireKind.Command,WireKind.CoastalShips})
        {
            incomingWoke.Reset();
            var header=new byte[5];BinaryPrimitives.WriteInt32BigEndian(header,command.Length+1);header[4]=(byte)kind;
            stream.Write(header);stream.Write(command);
            Check(incomingWoke.Wait(5000) && client.WaitForCommand(5000) && client.TryTakeCommand(out var received) && received!.Kind==kind &&
                received.CopyPayload().AsSpan().SequenceEqual(command),"managed receiver delivers the complete large "+kind);
        }
        const string closing="\nClear";
        var radio=new CommanderReport{SessionId="wire",SceneGeneration=1,Time="08:15:00 Z",Sender="Theater",SenderColor=0xe2e3e5,
            Recipient="Røvær",RecipientColor=0x96bcff,Text=new string('é',CommanderReport.MaximumTextLength-closing.Length)+closing};
        var payload=ContractJson.Encode(radio);var reportHeader=new byte[5];
        BinaryPrimitives.WriteInt32BigEndian(reportHeader,payload.Length+1);reportHeader[4]=(byte)WireKind.CommanderReport;
        stream.Write(reportHeader);stream.Write(payload);
        Check(client.WaitForCommand(5000)&&client.TryTakeCommand(out var transmission)&&transmission!.Kind==WireKind.CommanderReport&&
            ContractJson.Decode<CommanderReport>(transmission.CopyPayload()) is {} receivedRadio&&receivedRadio.Text==radio.Text&&
            receivedRadio.Recipient==radio.Recipient&&receivedRadio.RecipientColor==radio.RecipientColor,"bounded addressed radio prose crosses the authenticated wire intact");
        var prompt=new CommanderPrompt{SessionId="wire",SceneGeneration=1,PlayEpoch=2,RequestId=Guid.NewGuid().ToString("D"),
            Text=new string('ø',CommanderPrompt.MaximumTextLength-2)+"🚢"};
        Check(client.TryPublish(new WireMessage(WireKind.CommanderPrompt,ContractJson.Encode(prompt))),"managed sender accepts a bounded commander prompt");
        var promptHeader=Read(5);
        var receivedPrompt=ContractJson.Decode<CommanderPrompt>(Read(BinaryPrimitives.ReadInt32BigEndian(promptHeader)-1));
        Check(promptHeader[4]==(byte)WireKind.CommanderPrompt&&receivedPrompt.Text==prompt.Text&&receivedPrompt.RequestId==prompt.RequestId,
            "commander prompt preserves Unicode text and the request ID");
        var status=new CommanderPromptStatus{SessionId=prompt.SessionId,SceneGeneration=1,PlayEpoch=2,RequestId=prompt.RequestId,Time="08:15:00 Z"};
        var statusBytes=ContractJson.Encode(status);
        BinaryPrimitives.WriteInt32BigEndian(reportHeader,statusBytes.Length+1);reportHeader[4]=(byte)WireKind.CommanderPromptStatus;
        stream.Write(reportHeader);stream.Write(statusBytes);
        Check(client.WaitForCommand(5000)&&client.TryTakeCommand(out var acknowledgment)&&acknowledgment!.Kind==WireKind.CommanderPromptStatus&&
            ContractJson.Decode<CommanderPromptStatus>(acknowledgment.CopyPayload()) is {} receivedStatus&&receivedStatus.Matches(prompt)&&
            receivedStatus.RequestId==prompt.RequestId&&receivedStatus.Time==status.Time,"prompt outcome crosses the authenticated wire with its original scope");
        var observation=new byte[1100000];Array.Fill(observation,(byte)'a');
        var compressed=WireMessage.FromWriter(WireKind.CompressedObservation,buffer=>{
            using var zip=new GZipStream(buffer,CompressionLevel.Fastest,true);zip.Write(observation);
        });
        Check(client.TryPublish(compressed),"managed client accepts compressed picture");
        var head=Read(5);var body=Read(BinaryPrimitives.ReadInt32BigEndian(head)-1);
        using var gzip=new GZipStream(new MemoryStream(body),CompressionMode.Decompress);
        using var expanded=new MemoryStream();gzip.CopyTo(expanded);
        Check(head[4]==(byte)WireKind.CompressedObservation && expanded.ToArray().AsSpan().SequenceEqual(observation),
            "compressed transport preserves a picture above the former snapshot limit");
        Check(client.TryPublish(new WireMessage(WireKind.Feedback,command)),"managed client accepts large receipt");
        head=Read(5);
        Check(head[4]==(byte)WireKind.Feedback && Read(BinaryPrimitives.ReadInt32BigEndian(head)-1).AsSpan().SequenceEqual(command),
            "managed sender preserves large receipt bytes");
        client.RequestStop();Check(client.WaitForStop(5000) && client.FailureReason==null,"large-frame loopback drains and stops");
    }

    private static void CompressedWireDelta()
    {
        var side=PlayerObservationChecks.World();side._taskforceUnits.Clear();
        var carrier=new SeaPower.Vessel();
        var jet=new SeaPower.Aircraft {_isInFlight=true};
        jet.Ap._presetAltitudes=new[]{300f,3000f};
        side._taskforceUnits.Add(carrier);side._taskforceUnits.Add(jet);
        var nativeDeck=new SeaPower.DeckQueueFixture();
        var f14=new SeaPower.VehicleTypeOnBoard("usn_f-14a","F-14A",4);
        nativeDeck._vehiclesOnBoard.Add(f14);
        carrier._obp._flightDeck=nativeDeck;carrier._obp._unitRoles.Add(SeaPower.DeckRole.Carrier);
        var game=Assembly.GetExecutingAssembly();
        var source=new NativePlayerObservationSource(game,"wire-delta",allowSurfaceCommands:true,surfaceEngagementMode:NativeSurfaceEngagement.PlatformMode);
        var nav=new NativeSurfaceNavigation(game,source,requireExplicitSelection:true);
        var orders=new NativeCompanionOrders(game,source);
        Check(nav.TrySelectOwnedPlatform(source.Capture().Observation!,orders.CanBootstrap),"arm compressed wire-delta fixture");
        var broker=new SurfaceCommandBroker(nav);
        using var listener=new TcpListener(IPAddress.Loopback,0);listener.Start();
        var key=RandomNumberGenerator.GetBytes(32);
        using var publisher=new SurfaceBridgePublisher(((IPEndPoint)listener.LocalEndpoint).Port,key,broker,()=>100,compressObservations:true);
        using var deadline=new CancellationTokenSource(5000);
        using var peer=listener.AcceptTcpClientAsync(deadline.Token).AsTask().GetAwaiter().GetResult();
        peer.ReceiveTimeout=5000;peer.SendTimeout=5000;
        using var stream=peer.GetStream();
        byte[] Read(int count){var bytes=new byte[count];stream.ReadExactly(bytes);return bytes;}
        byte[] magic={83,80,65,73,0,1};var server=RandomNumberGenerator.GetBytes(32);
        stream.Write(magic);stream.Write(server);
        var proof=Read(64);
        byte[] Mac(string role)
        {
            using var mac=IncrementalHash.CreateHMAC(HashAlgorithmName.SHA256,key);
            mac.AppendData(magic);mac.AppendData(Encoding.ASCII.GetBytes(role));mac.AppendData(server);mac.AppendData(proof.AsSpan(0,32));
            return mac.GetHashAndReset();
        }
        Check(proof.AsSpan(32).SequenceEqual(Mac("adapter")),"compressed wire publisher authenticates");
        stream.Write(Mac("service"));
        var ev1=new BattlefieldEvent {Sequence=1,Kind="weapon_launched",SimulationSeconds=31,LauncherId="actor-1",WeaponName="RIM-7M"};
        var ev2=new BattlefieldEvent {Sequence=2,Kind="own_unit_hit",SimulationSeconds=32,ActorId="actor-1"};
        var ann1=new MapAnnotations {Known=true,ReasonCode="native_side_map_annotations",Entries=new[]{
            new MapAnnotation {AnnotationId="sym-1",Kind="circle",Source="authored_symbol",Label="Zone A",Center=new GeoPoint {LatitudeDegrees=35,LongitudeDegrees=15},RadiusNauticalMiles=10},
        }};
        var ann2=new MapAnnotations {Known=true,ReasonCode="native_side_map_annotations",Entries=new[]{
            new MapAnnotation {AnnotationId="sym-1",Kind="circle",Source="authored_symbol",Label="Zone A",Center=new GeoPoint {LatitudeDegrees=35.5,LongitudeDegrees=15},RadiusNauticalMiles=10},
        }};
        PlayerCapture Capture(long wall,double sim,BattlefieldEvent[] events,MapAnnotations? annotations=null)
        {
            SeaPower.GameTime.missionElapsedTime=sim;
            var cap=source.Capture(wall);
            orders.Project(cap.Observation!,nav);
            cap.Observation!.BattlefieldEvents=events;
            cap.Observation!.MapAnnotations=annotations;
            return cap;
        }
        ObservationEnvelope ReadObs()
        {
            while (true)
            {
                var head=Read(5);var body=Read(BinaryPrimitives.ReadInt32BigEndian(head)-1);
                if (head[4]==(byte)WireKind.Profile) continue;
                Check(head[4]==(byte)WireKind.CompressedObservation,"expected compressed observation frame");
                using var gzip=new GZipStream(new MemoryStream(body),CompressionMode.Decompress);
                using var expanded=new MemoryStream();gzip.CopyTo(expanded);
                return ContractJson.Decode<ObservationEnvelope>(expanded.ToArray());
            }
        }
        var c1=Capture(100,31,new[]{ev1},ann1);
        publisher.Publish(c1);
        var r1=ReadObs();
        Check(r1.OwnUnits[0].TacticalState!.Aircraft is {Length:1} && !r1.OwnUnits[0].TacticalState!.AircraftUnchanged &&
            r1.OwnUnits[1].TacticalState!.VerticalPresets is {Length:>0} && r1.BattlefieldEvents is {Length:1} &&
            r1.MapAnnotations is {Entries:[{AnnotationId:"sym-1"}]} && !r1.MapAnnotationsUnchanged,
            "frame 1 sends full aircraft, presets, map annotations, and events");

        var c2=Capture(200,32,new[]{ev1,ev2},ann1);
        publisher.Publish(c2);
        var r2=ReadObs();
        Check(r2.OwnUnits[0].TacticalState!.Aircraft==null && r2.OwnUnits[0].TacticalState!.AircraftUnchanged &&
            r2.OwnUnits[1].TacticalState!.VerticalPresets==null && r2.OwnUnits[1].TacticalState!.VerticalPresetsUnchanged &&
            r2.MapAnnotations==null && r2.MapAnnotationsUnchanged &&
            r2.BattlefieldEvents is [{Sequence:2}],"frame 2 elides unchanged aircraft/presets/map_annotations and sends only new battlefield event");
        Check(c2.Observation!.OwnUnits[0].TacticalState!.Aircraft!=null && c2.Observation.MapAnnotations!=null && c2.Observation.BattlefieldEvents!.Length==2,"original observation retained by broker is not mutated");

        f14.Numbers=2;f14.Squadrons[0].Numbers=2;
        var c3=Capture(300,33,new[]{ev1,ev2},ann2);
        publisher.Publish(c3);
        var r3=ReadObs();
        Check(r3.OwnUnits[0].TacticalState!.Aircraft is [{Count:2}] && !r3.OwnUnits[0].TacticalState!.AircraftUnchanged &&
            r3.OwnUnits[1].TacticalState!.VerticalPresets==null && r3.OwnUnits[1].TacticalState!.VerticalPresetsUnchanged &&
            r3.MapAnnotations is {Entries:[{Center.LatitudeDegrees:35.5}]} && !r3.MapAnnotationsUnchanged &&
            r3.BattlefieldEvents is {Length:0},"frame 3 re-emits changed aircraft stock and map_annotations and emits zero duplicate events");

        // Verify latest-slot overwrite before authentication never loses delta events or initial aircraft/presets/annotations.
        publisher.Complete();

        using var listener2=new TcpListener(IPAddress.Loopback,0);listener2.Start();
        var key2=RandomNumberGenerator.GetBytes(32);
        using var pub2=new SurfaceBridgePublisher(((IPEndPoint)listener2.LocalEndpoint).Port,key2,broker,()=>400,compressObservations:true);
        // Publish two observations BEFORE the peer accepts/authenticates, forcing the second to overwrite the first in LoopbackClient's latest slot.
        var ev3=new BattlefieldEvent {Sequence=3,Kind="own_unit_destroyed",SimulationSeconds=34,ActorId="actor-2"};
        pub2.Publish(Capture(400,34,new[]{ev1,ev2},ann1));
        pub2.Publish(Capture(500,35,new[]{ev1,ev2,ev3},ann2));
        using var peer2=listener2.AcceptTcpClientAsync(deadline.Token).AsTask().GetAwaiter().GetResult();
        peer2.ReceiveTimeout=5000;peer2.SendTimeout=5000;
        using var stream2=peer2.GetStream();
        byte[] Read2(int count){var bytes=new byte[count];stream2.ReadExactly(bytes);return bytes;}
        var server2=RandomNumberGenerator.GetBytes(32);
        stream2.Write(magic);stream2.Write(server2);
        var proof2=Read2(64);
        byte[] Mac2(string role)
        {
            using var mac=IncrementalHash.CreateHMAC(HashAlgorithmName.SHA256,key2);
            mac.AppendData(magic);mac.AppendData(Encoding.ASCII.GetBytes(role));mac.AppendData(server2);mac.AppendData(proof2.AsSpan(0,32));
            return mac.GetHashAndReset();
        }
        Check(proof2.AsSpan(32).SequenceEqual(Mac2("adapter")),"overwrite-test publisher authenticates");
        stream2.Write(Mac2("service"));
        ObservationEnvelope? coalesced=null;
        while (coalesced==null)
        {
            var head=Read2(5);var body=Read2(BinaryPrimitives.ReadInt32BigEndian(head)-1);
            if (head[4]==(byte)WireKind.Profile) continue;
            using var gzip=new GZipStream(new MemoryStream(body),CompressionMode.Decompress);
            using var expanded=new MemoryStream();gzip.CopyTo(expanded);
            coalesced=ContractJson.Decode<ObservationEnvelope>(expanded.ToArray());
        }
        Check(coalesced.OwnUnits[0].TacticalState!.Aircraft is [{Count:2}] && !coalesced.OwnUnits[0].TacticalState!.AircraftUnchanged &&
            coalesced.OwnUnits[1].TacticalState!.VerticalPresets is {Length:>0} && !coalesced.OwnUnits[1].TacticalState!.VerticalPresetsUnchanged &&
            coalesced.BattlefieldEvents is [{Sequence:1},{Sequence:2},{Sequence:3}],
            "overwriting an unsent latest observation preserves full aircraft/presets and all prior battlefield events");
        pub2.Complete();
    }

    public static int Probe()
    {
        // The entire bootstrap is private stdin; never echo it, even on failure.
        LoopbackClient? client=null;
        try
        {
            string input=Console.ReadLine() ?? throw new Exception("missing_private_bootstrap");
            if (input.Length>256) throw new Exception("bootstrap_limit");
            using (var bootstrap=JsonDocument.Parse(input))
            {
                int port=bootstrap.RootElement.GetProperty("port").GetInt32();
                byte[] key=bootstrap.RootElement.GetProperty("key").GetBytesFromBase64();
                client=new LoopbackClient(port,key);Array.Clear(key,0,key.Length);
            }
            client.TryPublish(new WireMessage(WireKind.Observation,Encoding.UTF8.GetBytes("obsolete")));
            client.TryPublish(new WireMessage(WireKind.Profile,Encoding.UTF8.GetBytes("probe-profile")));
            client.TryPublish(new WireMessage(WireKind.Observation,Encoding.UTF8.GetBytes("probe-snapshot")));
            client.Start();
            if (!client.WaitForCommand(5000) || !client.TryTakeCommand(out var command) || Encoding.UTF8.GetString(command!.CopyPayload())!="probe-command")
                throw new Exception("command_not_received");
            if (!client.TryPublish(new WireMessage(WireKind.Feedback,Encoding.UTF8.GetBytes("probe-feedback")))) throw new Exception("feedback_backpressure");
            if (!client.WaitForCommand(5000) || !client.TryTakeCommand(out command) || Encoding.UTF8.GetString(command!.CopyPayload())!="probe-stop")
                throw new Exception("stop_not_received");
            client.RequestStop();if (!client.WaitForStop(5000)) throw new Exception("shutdown_timeout");
            if (client.FailureReason!=null) throw new Exception("worker_failure");
            Console.WriteLine("probe_ok");return 0;
        }
        catch (Exception) {Console.WriteLine("probe_failed");return 1;}
        finally {client?.RequestStop();if (client!=null && client.WaitForStop(5000)) client.Dispose();}
    }

    public static int ReadOnlyProbe()
    {
        ReadOnlyBridgePublisher? publisher=null;
        try
        {
            string input=Console.ReadLine() ?? throw new Exception("missing_private_bootstrap");
            if (input.Length>256) throw new Exception("bootstrap_limit");
            using (var bootstrap=JsonDocument.Parse(input))
            {
                byte[] key=bootstrap.RootElement.GetProperty("key").GetBytesFromBase64();
                try {publisher=new ReadOnlyBridgePublisher(bootstrap.RootElement.GetProperty("port").GetInt32(),key);}
                finally {Array.Clear(key,0,key.Length);}
            }
            var world=PlayerObservationChecks.World();var track=(SeaPower.Vehicle)world.PlottingTable.Vehicles[0]!;
            track.Identified.Value=true;track.CachedClass=new SeaPower.SourcedProperty<string>("private_fixture_species");
            var metadata=new SeaPower.SimpleObjectParameters();metadata._variants["Default"]=new SeaPower.VariantInfo("Whale",detail:"Humpback whale");
            SeaPower.UnitMetadataProvider.Cache[("biologic","private_fixture_species")]=metadata;
            track.ReportedRelation=SeaPower.RelationsState.Neutral;track._detTrackHasComponent=true;track._detTrackEpochLive=28;
            track.ErrorEllipse=new SeaPower.EllipseDisplay {SemiMajorAxis=.2f,SemiMinorAxis=.025f,Heading=37};
            PlayerReportedMotionChecks.ConfigureShared(PlayerReportedMotionChecks.Configure(world,track),track);
            var source=new NativePlayerObservationSource(Assembly.GetExecutingAssembly(),"authored-bridge-session");
            publisher.Publish(source.Capture());
            if (Console.ReadLine()!="stop") throw new Exception("missing_host_stop");
            publisher.Publish(source.Invalidate());publisher.Complete();
            publisher.Complete(); // Idempotent normal completion; Dispose is also repeatable.
            Console.WriteLine("readonly_probe_ok");return 0;
        }
        catch (Exception) {Console.WriteLine("readonly_probe_failed");return 1;}
        finally {publisher?.Dispose();}
    }
}
