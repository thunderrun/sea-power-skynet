using System;
using SeaPowerAi.Experiment;

if (args.Length!=0)
{
    if (args.Length==1 && args[0]=="--loopback-probe")
    {Environment.ExitCode=SeaPowerAi.Experiment.Tests.LoopbackTransportChecks.Probe();return;}
    if (args.Length==1 && args[0]=="--readonly-bridge-probe")
    {Environment.ExitCode=SeaPowerAi.Experiment.Tests.LoopbackTransportChecks.ReadOnlyProbe();return;}
    if (args.Length==1 && args[0]=="--surface-bridge-probe")
    {Environment.ExitCode=SeaPowerAi.Experiment.Tests.SurfaceBridgeProbe.Run();return;}
    if (args.Length==1 && args[0]=="--surface-objectives-probe")
    {Environment.ExitCode=SeaPowerAi.Experiment.Tests.SurfaceBridgeProbe.Run(objectives:true);return;}
    if (args.Length==1 && args[0]=="--surface-mission-intent-probe")
    {Environment.ExitCode=SeaPowerAi.Experiment.Tests.SurfaceBridgeProbe.Run(objectives:true,briefing:true);return;}
    if (args.Length==1 && args[0]=="--surface-group-probe")
    {Environment.ExitCode=SeaPowerAi.Experiment.Tests.SurfaceBridgeProbe.Run(objectives:true,briefing:true,group:true);return;}
    if (args.Length==1 && args[0]=="--surface-point-engagement-probe")
    {Environment.ExitCode=SeaPowerAi.Experiment.Tests.SurfaceBridgeProbe.Run(objectives:true,briefing:true,point:true);return;}
    if (args.Length==1 && args[0]=="--surface-contact-engagement-probe")
    {Environment.ExitCode=SeaPowerAi.Experiment.Tests.SurfaceBridgeProbe.Run(objectives:true,briefing:true,contact:true);return;}
    if (args.Length==1 && args[0]=="--surface-radio-identification-probe")
    {Environment.ExitCode=SeaPowerAi.Experiment.Tests.SurfaceBridgeProbe.Run(objectives:true,briefing:true,radio:true);return;}
    if (args.Length==1 && args[0]=="--platform-control-probe")
    {Environment.ExitCode=SeaPowerAi.Experiment.Tests.SurfaceBridgeProbe.Run(platform:true);return;}
    if (args.Length==2 && args[0]=="--verify-native-bindings")
    {Environment.ExitCode=SeaPowerAi.Experiment.Tests.NativeBindingProbe.Run(args[1]);return;}
    if (args.Length==2 && args[0]=="--write-authored-reference-export")
    {SeaPowerAi.Experiment.Tests.NativeReferenceChecks.Run(args[1]);return;}
    if (args.Length!=2 || args[0]!="--write-authored-observer-export") throw new ArgumentException("Unknown offline test-runner arguments");
    SeaPowerAi.Experiment.Tests.PlayerObservationChecks.ExportAuthored(args[1]);return;
}

static void Require(bool condition, string message)
{
    if (!condition) throw new Exception(message);
}

int writes = 0;
bool flag = false;
var lease = new FlagLease(() => flag, value => { flag = value; writes++; });
Require(lease.Release() && writes == 0, "Inactive release must be a no-op");
lease.Acquire();
Require(flag && lease.Active && !lease.Original && writes == 1, "Acquire captures false and enables once");
lease.Acquire();
Require(writes == 1, "Acquire must be idempotent");
Require(lease.Release() && !flag && !lease.Active, "Release restores false");
lease.Release();
Require(writes == 2, "Repeated release must not write");
flag = true;
lease.Acquire();
Require(lease.Original && lease.Release() && flag, "Existing true value must remain true");
flag = false;
lease.Acquire();
flag = false; // Another controller/user changed the leased value.
int before = writes;
Require(!lease.Release() && !flag && writes == before, "External changes must not be overwritten");
var broken = new FlagLease(() => false, _ => throw new InvalidOperationException("synthetic setter failure"));
try { broken.Acquire(); throw new Exception("Expected synthetic setter failure"); }
catch (InvalidOperationException) { Require(!broken.Active, "Failed acquire cannot claim ownership"); }
Console.WriteLine("FlagLease offline invariants passed (no game or proprietary references).");
SeaPowerAi.Experiment.Tests.ContractChecks.Run();
SeaPowerAi.Experiment.Tests.CapabilityChecks.Run();
SeaPowerAi.Experiment.Tests.PlayerObservationChecks.Run();
SeaPowerAi.Experiment.Tests.LandingObservationChecks.Run();
SeaPowerAi.Experiment.Tests.TakeoffObservationChecks.Run();
SeaPowerAi.Experiment.Tests.PlayerReportedMotionChecks.Run();
SeaPowerAi.Experiment.Tests.PlayerClassificationChecks.Run();
SeaPowerAi.Experiment.Tests.NativeAlignmentActivityChecks.Run();
SeaPowerAi.Experiment.Tests.NativeOwnDamageChecks.Run();
SeaPowerAi.Experiment.Tests.NativeOwnAircraftFuelChecks.Run();
SeaPowerAi.Experiment.Tests.PlayerObjectiveChecks.Run();
SeaPowerAi.Experiment.Tests.NativeMissionBriefingChecks.Run();
SeaPowerAi.Experiment.Tests.SurfaceNavigationChecks.Run();
SeaPowerAi.Experiment.Tests.SurfaceCommandBrokerChecks.Run();
SeaPowerAi.Experiment.Tests.SurfaceGroupChecks.Run();
SeaPowerAi.Experiment.Tests.SurfaceEngagementChecks.Run();
SeaPowerAi.Experiment.Tests.PlatformControlChecks.Run();
SeaPowerAi.Experiment.Tests.RadioIdentificationChecks.Run();
SeaPowerAi.Experiment.Tests.LoopbackTransportChecks.Run();
SeaPowerAi.Experiment.Tests.NativeReferenceChecks.Run();
SeaPowerAi.Experiment.Tests.CinemaFramingChecks.Run();
SeaPowerAi.Experiment.Tests.OpponentNativeAiBoundaryChecks.Run();
SeaPowerAi.Experiment.Tests.PlayerUnitControlChecks.Run();
SeaPowerAi.Experiment.Tests.CommanderFeedChecks.Run();
SeaPowerAi.Experiment.Tests.DualBuildCompatibilityChecks.Run();
