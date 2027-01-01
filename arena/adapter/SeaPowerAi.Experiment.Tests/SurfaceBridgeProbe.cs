using System;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.Reflection;
using System.Text.Json;
using System.Threading;
using SeaPowerAi.Adapter.Core;

namespace SeaPowerAi.Experiment.Tests;

public static class SurfaceBridgeProbe
{
    public static int Run(bool objectives=false,bool briefing=false,bool group=false,bool point=false,bool contact=false,bool radio=false,bool platform=false)
    {
        Thread? worker=null;bool failed=false;
        using var jobs=new BlockingCollection<Action<SurfaceBridgePublisher>>(1);
        using var ready=new ManualResetEvent(false);using var done=new AutoResetEvent(false);
        try
        {
            string input=Console.ReadLine() ?? throw new Exception("missing_private_bootstrap");
            if (input.Length>256) throw new Exception("bootstrap_limit");
            int port;byte[] key;
            using (var json=JsonDocument.Parse(input))
            {port=json.RootElement.GetProperty("port").GetInt32();key=json.RootElement.GetProperty("key").GetBytesFromBase64();}
            var clock=Stopwatch.StartNew();var world=PlayerObservationChecks.World();world._taskforceUnits.Clear();
            var ship=new SeaPower.Vessel();world._taskforceUnits.Add(ship);
            point=point || contact || platform;
            if (radio)
            {
                SeaPower.RadioFixture.Reset();var track=(SeaPower.Vehicle)world.PlottingTable.Vehicles[0]!;
                track.AllowExecutionTargetRead=true;track.ExecutionTarget=new SeaPower.Vessel {Owned=false};
            }
            if (point)
            {
                ship.AmmunitionNameToAmmunitionDictionary.Add("authored-point-missile",new SeaPower.Ammunition());ship.AmmunitionAmountDictionary.Add("authored-point-missile",2);
                ((SeaPower.Vehicle)world.PlottingTable.Vehicles[0]!).ReportedRelation=SeaPower.RelationsState.Hostile;
                if (contact)
                {
                    ship.AmmunitionNameToAmmunitionDictionary["authored-point-missile"]._ap.GuidanceRequiresTarget=true;
                    var track=(SeaPower.Vehicle)world.PlottingTable.Vehicles[0]!;track.AllowExecutionTargetRead=true;track.ExecutionTarget=new SeaPower.Vessel {Owned=false};
                }
            }
            if (platform)
            {
                ship._obp._sensorSystems.Add(new SeaPower.SensorSystem());
                var target=(SeaPower.Vehicle)world.PlottingTable.Vehicles[0]!;target.AllowExecutionTargetRead=true;
                target.ExecutionTarget=new SeaPower.Aircraft {Owned=false};target.ReportedRelation=SeaPower.RelationsState.Unknown;
            }
            var ships=group ? new[] {ship,new SeaPower.Vessel()} : new[] {ship};
            if (group) world._taskforceUnits.Add(ships[1]);
            for (int i=0;i<ships.Length;i++) ships[i].IdentityName.Value="Authored member "+(i+1);
            if (objectives)
            {
                SeaPower.Singleton<SeaPower.MissionManager>.Exists=true;SeaPower.MissionManager.Fixture=new SeaPower.MissionManager();
                SeaPower.MissionManager.Fixture.Objectives.Add(new SeaPower.MissionManager.MissionObjective {ShownText="Retain the released transit objective.",CompleteOnMissionEnd=true});
                SeaPower.MissionManager.Fixture.Objectives.Add(new SeaPower.MissionManager.MissionObjective {ShownText="private_hidden_future_goal",Hidden=true});
            }
            if (briefing)
            {
                SeaPower.Singleton<SeaPower.EventLog>.Exists=true;SeaPower.EventLog.Fixture=new SeaPower.EventLog();
                SeaPower.EventLog.Fixture.MissionBriefing.Value="Defend the assigned transit area.";
            }
            // Authored native doubles only; no game assembly/runtime is loaded by this probe.
            var source=new NativePlayerObservationSource(Assembly.GetExecutingAssembly(),"authored-surface-bridge",allowSurfaceCommands:true,capturePlayerObjectives:objectives,captureMissionBriefing:briefing,surfaceEngagementMode:platform ? NativeSurfaceEngagement.PlatformMode : contact ? NativeSurfaceEngagement.GuidedMode : point ? NativeSurfaceEngagement.HostileMode : null,enableRadioIdentification:radio);
            var navigation=new NativeSurfaceNavigation(Assembly.GetExecutingAssembly(),source,requireExplicitSelection:true);
            var pointExecutor=point ? new NativeSurfaceEngagement(Assembly.GetExecutingAssembly(),source) : null;
            var radioExecutor=radio ? new NativeRadioIdentification(Assembly.GetExecutingAssembly(),source) : null;
            var platformExecutor=platform ? new NativePlatformControls(Assembly.GetExecutingAssembly(),source) : null;
            var broker=new SurfaceCommandBroker(navigation,pointExecutor,radioExecutor,platformExecutor);
            var first=source.Capture(clock.ElapsedMilliseconds);
            var members=new string[ships.Length];for (int i=0;i<ships.Length;i++) members[i]=first.Observation!.OwnUnits[i].ActorId;
            if (!navigation.TrySelectActors(first.SceneGeneration,members,out _)) throw new Exception("fixture_actor_selection");
            first=source.Capture(clock.ElapsedMilliseconds);navigation.ProjectCapabilities(first.Observation!);pointExecutor?.ProjectCapabilities(first.Observation!);
            radioExecutor?.ProjectCapabilities(first.Observation!);
            platformExecutor?.ProjectCapabilities(first.Observation!);
            worker=new Thread(()=>
            {
                try
                {
                    using var publisher=new SurfaceBridgePublisher(port,key,broker,()=>clock.ElapsedMilliseconds);
                    ready.Set();
                    foreach (var job in jobs.GetConsumingEnumerable()) {job(publisher);done.Set();}
                }
                catch (Exception) {failed=true;ready.Set();done.Set();}
            }) {IsBackground=true,Name="SeaPowerAi.AuthoredSurfaceProbe.Worker"};
            worker.Start();
            if (!ready.WaitOne(5000) || failed) throw new Exception("probe_worker_start");
            Array.Clear(key,0,key.Length);
            void Work(Action<SurfaceBridgePublisher> job)
            {
                jobs.Add(job);
                if (!done.WaitOne(8000) || failed) throw new Exception("probe_worker_operation");
            }
            Work(p=>p.Publish(first));
            if (platform)
            {
                foreach (string step in new[]{"speed","setting","engage"})
                {
                    if (Console.ReadLine()!=step) throw new Exception("missing_platform_control");
                    Work(p=>{if (!p.WaitForCommand(5000)) throw new Exception("missing_platform_command");p.Pump();});
                    if (!broker.ApplyNext(clock.ElapsedMilliseconds)) throw new Exception("platform_not_applied");
                    Work(p=>p.Pump());
                    if (Console.ReadLine()!="capture") throw new Exception("missing_platform_capture_control");
                    var row=source.Capture(clock.ElapsedMilliseconds);navigation.ProjectCapabilities(row.Observation!);pointExecutor!.ProjectCapabilities(row.Observation!);platformExecutor!.ProjectCapabilities(row.Observation!);
                    Work(p=>p.Publish(row));
                }
                if (ship.Speed.CommandSpeedInKnots!=27 || ship._weaponStatus!=SeaPower.ObjectBase.WeaponStatus.Free || ship._currentEngageTasks.Count!=1)
                    throw new Exception("platform_effects_not_received");
                ship._currentEngageTasks[0]._shotsToFire=0;broker.PollNative();
                var rowEnd=source.Capture(clock.ElapsedMilliseconds);navigation.ProjectCapabilities(rowEnd.Observation!);pointExecutor!.ProjectCapabilities(rowEnd.Observation!);platformExecutor!.ProjectCapabilities(rowEnd.Observation!);
                Work(p=>p.Publish(rowEnd));
            }
            else if (radio)
            {
                if (Console.ReadLine()!="radio") throw new Exception("missing_radio_control");
                Work(p=>{if (!p.WaitForCommand(5000)) throw new Exception("missing_radio_command");p.Pump();});
                if (!broker.ApplyNext(clock.ElapsedMilliseconds) || SeaPower.RadioFixture.Reveals.Count!=2) throw new Exception("radio_not_applied");
                var response=source.Capture(clock.ElapsedMilliseconds);navigation.ProjectCapabilities(response.Observation!);radioExecutor!.ProjectCapabilities(response.Observation!);Work(p=>p.Publish(response));
            }
            else if (point)
            {
                if (Console.ReadLine()!="apply") throw new Exception("missing_point_apply_control");
                Work(p=>{if (!p.WaitForCommand(5000)) throw new Exception("missing_point_command");p.Pump();});
                if (!broker.ApplyNext(clock.ElapsedMilliseconds) || ship._currentEngageTasks.Count!=1) throw new Exception("point_not_admitted");
                broker.PollNative();var pending=source.Capture(clock.ElapsedMilliseconds);navigation.ProjectCapabilities(pending.Observation!);pointExecutor!.ProjectCapabilities(pending.Observation!);Work(p=>p.Publish(pending));
                if (Console.ReadLine()!="process") throw new Exception("missing_process_control");
                if (contact)
                {
                    var accepted=ship._currentEngageTasks[0];ship.ExecutingEngagementUid=accepted._uid;ship._currentEngageTasks.Remove(accepted);
                    if (accepted._shotsToFire!=1) throw new Exception("final_round_counter_changed");
                }
                else ship._currentEngageTasks[0]._shotsToFire=0;
                broker.PollNative();
                var processed=source.Capture(clock.ElapsedMilliseconds);navigation.ProjectCapabilities(processed.Observation!);pointExecutor.ProjectCapabilities(processed.Observation!);Work(p=>p.Publish(processed));
            }
            else
            {
            foreach (var member in ships)
            {
                if (Console.ReadLine()!="apply") throw new Exception("missing_apply_control");
                Work(p=>{if (!p.WaitForCommand(5000)) throw new Exception("missing_command");p.Pump();});
                if (!broker.ApplyNext(clock.ElapsedMilliseconds)) throw new Exception("not_queued");
                var nativeTask=(SeaPower.GoToWaypointTask)((NodeCanvas.BehaviourTrees.ActionNode)member._userRoot.outConnections[0].targetNode).task;
                nativeTask.status=NodeCanvas.Framework.Status.Running;member.CommandPosition=nativeTask._waypointGeoPos.value;
                broker.PollNative();
                var running=source.Capture(clock.ElapsedMilliseconds);navigation.ProjectCapabilities(running.Observation!);Work(p=>p.Publish(running));
            }
            foreach (var member in ships)
            {
                if (Console.ReadLine()!="cancel") throw new Exception("missing_cancel_control");
                Work(p=>{if (!p.WaitForCommand(5000)) throw new Exception("missing_cancel");p.Pump();});
                if (!broker.ApplyNext(clock.ElapsedMilliseconds) || member._userRoot.outConnections.Count!=0) throw new Exception("cancel_not_confirmed");
                var cancelled=source.Capture(clock.ElapsedMilliseconds);navigation.ProjectCapabilities(cancelled.Observation!);Work(p=>p.Publish(cancelled));
            }
            }
            if (Console.ReadLine()!="stop" || !broker.TryStop(out _)) throw new Exception("missing_safe_stop");
            var marker=source.Invalidate();Work(p=>{p.Publish(marker);p.Complete();});
            jobs.CompleteAdding();if (!worker.Join(5000) || failed) throw new Exception("probe_worker_shutdown");
            Console.WriteLine("surface_probe_ok");return 0;
        }
        catch (Exception) {Console.WriteLine("surface_probe_failed");return 1;}
        finally {jobs.CompleteAdding();worker?.Join(8000);}
    }
}
