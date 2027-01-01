using System;
using System.Collections.Generic;
using System.Reflection;
using SeaPowerAi.Adapter.Core;
using SeaPowerAi.Contracts;

namespace SeaPowerAi.Experiment.Tests
{
    public static class SurfaceNavigationChecks
    {
        private static int assertions;
        private static void Check(bool value,string name) {assertions++;if (!value) throw new Exception("Surface navigation invariant: "+name);}
        private static (SeaPower.Taskforce,SeaPower.Vessel,NativePlayerObservationSource,NativeSurfaceNavigation,ObservationEnvelope) World()
        {
            var side=PlayerObservationChecks.World();side._taskforceUnits.Clear();var ship=new SeaPower.Vessel();side._taskforceUnits.Add(ship);
            var source=new NativePlayerObservationSource(Assembly.GetExecutingAssembly(),"authored-navigation");
            var capture=source.Capture();var native=new NativeSurfaceNavigation(Assembly.GetExecutingAssembly(),source);
            return (side,ship,source,native,capture.Observation!);
        }
        private static GeoPoint Point()=>new GeoPoint {LatitudeDegrees=30.01,LongitudeDegrees=40.02};
        public static void Run()
        {
            var (side,ship,source,native,observation)=World();string actor=observation.OwnUnits[0].ActorId;
            Check(native.TryStart(observation.SceneGeneration,actor,Point(),out string task,out string reason) && reason=="native_task_admitted_not_applied",
                "explicit independent owned surface task admission is not applied/effect success");
            var status=native.Inspect();Check(status.NativeTaskPresent && status.State==OwnedTaskState.Admitted && !status.CommandPositionMatches,
                "factory/admission does not fabricate native task execution");
            var created=(SeaPower.GoToWaypointTask)((NodeCanvas.BehaviourTrees.ActionNode)ship._userRoot.outConnections[0].targetNode).task;
            Check(ReferenceEquals(created._baseObject,ship) && created._heightState.value==SeaPower.WaypointData.WaypointHeightState.NoChange &&
                !created._setSpeed.value && !created._allowFormationManeuver.value && !created._setEmcon && !created._returnToFormation && !created._setWeaponStatus.Item1,
                "task explicitly preserves height/speed/posture/formation rather than relying on factory defaults");
            Check(created._completionOrder==SeapowerUI.ViewModels.WaypointCompletionOrder.None && created._completionTargetKey=="" &&
                created._presetAttackData==null && created._objectsToVIDList.Count==0 && created._waypointsData.Count==0,
                "waypoint completion cannot incidentally engage, identify, refuel or return to base");
            Check(!native.TryStart(observation.SceneGeneration,actor,Point(),out _,out reason) && reason=="owned_navigation_already_present",
                "one owned route at a time; no repeated order insertion");
            created.status=NodeCanvas.Framework.Status.Running;
            status=native.Inspect();Check(status.State==OwnedTaskState.NativeRunning && !status.CommandPositionMatches,
                "Running task is not command-position or actuator ownership proof");
            ship.CommandPosition=new SeaPower.GeoPosition(30.01,40.02);
            Check(native.Inspect().CommandPositionMatches,"fresh own command position matches exact authored target");
            ship.CommandPosition=new SeaPower.GeoPosition(31,41);
            Check(!native.TryCancel(task,out reason) && ship._userRoot.DeleteCalls==0 && ship.CommandPosition.Value.Latitude==31,
                "foreign/newer command position prevents native OnStop from clearing it");
            ship.CommandPosition=new SeaPower.GeoPosition(30.01,40.02);
            Check(!native.TryCancel("foreign-task",out _) && ship._userRoot.DeleteCalls==0,"only opaque owned task ID can cancel");
            Check(native.TryCancel(task,out _) && ship._userRoot.DeleteCalls==1 && ship._userRoot.outConnections.Count==0 && ship.CommandPosition==null,
                "exact native deletion is followed by fresh absence verification");
            Check(!native.TryCancel(task,out _),"terminal exact cancellation is not a new native delete");

            foreach (Action<SeaPower.Taskforce,SeaPower.Vessel> change in new Action<SeaPower.Taskforce,SeaPower.Vessel>[] {
                (_,s)=>s.Owned=false,(_,s)=>s.IsControllable=false,(_,s)=>s.HasControl=false,(_,s)=>s.Formation=new SeaPower.UnitFormation(),
                (_,s)=>s._playerCommandOverride=true,(_,s)=>s.StateMachine.CurrentState=new object(),(_,s)=>s.CourseCommand.Value=new object(),
                (_,s)=>s._userRoot.IsGraphDestroyed=true,(_,s)=>s._userRoot.TargetObject=new SeaPower.Vessel(),(_,s)=>s.CommandPosition=new SeaPower.GeoPosition(32,42),
                (_,s)=>s._userRoot.outConnections.Add(new NodeCanvas.Framework.Connection {targetNode=new object()}),
                (f,s)=>f._taskforceUnits.Remove(s),(_,s)=>SeaPower.Globals._playerTaskforce=new SeaPower.Taskforce(),
                (_,s)=>SeaPower.GameTime.missionElapsedTime=0})
            {
                (side,ship,source,native,observation)=World();change(side,ship);
                Check(!native.TryStart(observation.SceneGeneration,observation.OwnUnits[0].ActorId,Point(),out _,out _) && ship._userRoot.AddCalls==0,
                    "fresh native authority/readiness/formation/controller/existing-work failure prevents mutation");
            }
            (side,ship,source,native,observation)=World();
            source.Invalidate();Check(!native.TryStart(observation.SceneGeneration,observation.OwnUnits[0].ActorId,Point(),out _,out _),"scene invalidation revokes actor handle authority");
            (side,ship,source,native,observation)=World();
            Check(!native.TryStart(observation.SceneGeneration,"foreign-actor",Point(),out _,out _) && ship._userRoot.AddCalls==0,"caller cannot invent actor authority");
            foreach (var bad in new[] {new GeoPoint {LatitudeDegrees=91},new GeoPoint {LongitudeDegrees=181},new GeoPoint {LatitudeDegrees=double.NaN}})
                Check(!native.TryStart(observation.SceneGeneration,observation.OwnUnits[0].ActorId,bad,out _,out _) && ship._userRoot.AddCalls==0,"invalid geographic parameters cause no mutation");
            (side,ship,source,native,observation)=World();ship._userRoot.ThrowAfterAdd=true;
            Check(!native.TryStart(observation.SceneGeneration,observation.OwnUnits[0].ActorId,Point(),out task,out reason) && task.Length>0 &&
                reason=="native_admission_fault_cleanup_required" && native.Inspect().NativeTaskPresent,"partial native admission retains exact cleanup resource");
            Check(native.TryCancel(task,out _) && ship._userRoot.outConnections.Count==0,"partial admitted task can be exactly cleaned up");
            (side,ship,source,native,observation)=World();native.TryStart(observation.SceneGeneration,observation.OwnUnits[0].ActorId,Point(),out task,out _);
            ship._userRoot.DeleteNoop=true;
            Check(!native.TryCancel(task,out _) && native.Inspect().NativeTaskPresent,"void/no-match native delete is not successful cancellation");
            Check(!native.TryCancel(task,out _) && ship._userRoot.DeleteCalls==1,"failed cleanup is not blindly retried each tick");
            (side,ship,source,native,observation)=World();native.TryStart(observation.SceneGeneration,observation.OwnUnits[0].ActorId,Point(),out task,out _);
            ship._userRoot.IsGraphDestroyed=true;
            Check(!native.TryCancel(task,out _) && ship._userRoot.DeleteCalls==0,"destroyed root cannot be mutated during cleanup");
            (side,ship,source,native,observation)=World();
            Check(native.TryStart(observation.SceneGeneration,observation.OwnUnits[0].ActorId,new GeoPoint {LatitudeDegrees=30,LongitudeDegrees=180},out task,out _),"date-line waypoint admits bounded geographic input");
            created=(SeaPower.GoToWaypointTask)((NodeCanvas.BehaviourTrees.ActionNode)ship._userRoot.outConnections[0].targetNode).task;
            ship.CommandPosition=created._waypointGeoPos.value;
            Check(native.TryCancel(task,out _),"native canonical longitude, not raw caller longitude, owns exact cleanup");
            (side,ship,source,native,observation)=World();native.TryStart(observation.SceneGeneration,observation.OwnUnits[0].ActorId,Point(),out task,out _);
            source.Invalidate();
            Check(!native.TryCancel(task,out _) && native.TryStopOwned(out _) && ship._userRoot.outConnections.Count==0,
                "trusted exact cleanup survives observation invalidation without reviving stale client authority");
            (side,ship,source,native,observation)=World();native.TryStart(observation.SceneGeneration,observation.OwnUnits[0].ActorId,Point(),out task,out _);
            ship.Owned=false;source.Invalidate();
            Check(!native.TryStopOwned(out _) && ship._userRoot.DeleteCalls==0,"retained cleanup resource never grants authority over a now-foreign actor");
            side=PlayerObservationChecks.World();side._taskforceUnits.Clear();ship=new SeaPower.Vessel();side._taskforceUnits.Add(ship);
            source=new NativePlayerObservationSource(Assembly.GetExecutingAssembly(),"explicit-surface-mode",allowSurfaceCommands:true);
            observation=source.Capture().Observation!;
            native=new NativeSurfaceNavigation(Assembly.GetExecutingAssembly(),source,requireExplicitSelection:true);
            Check(!native.TryStart(observation.SceneGeneration,observation.OwnUnits[0].ActorId,Point(),out _,out _),"separately armed path requires an explicitly frozen actor");
            string priorProfile=observation.ExecutionProfileId;
            Check(native.TrySelectActor(observation.SceneGeneration,observation.OwnUnits[0].ActorId,out _),"one current independent surface actor selected without native mutation");
            var modeCapture=source.Capture(1234);observation=modeCapture.Observation!;native.ProjectCapabilities(observation);
            var settings=modeCapture.Profile!.NativeSettings;
            Check(observation.ExecutionProfileId!=priorProfile && modeCapture.CapturedWallMilliseconds==1234 &&
                Array.Exists(settings,s=>s.Code=="command_backend" && s.Known && s.Value==NativeSurfaceNavigation.BackendCode) &&
                Array.Exists(settings,s=>s.Code=="command_actor_id" && s.Known && s.Value==observation.OwnUnits[0].ActorId),
                "new immutable profile explicitly records command mode/actor and retains main-thread monotonic capture time");
            Check(observation.OwnUnits[0].Navigation.Availability==Availability.Eligible && observation.OwnUnits[0].MaximumWaypoints==1 &&
                observation.OwnUnits[0].MovementOwner==MovementOwner.NativeRoute && ContractValidation.Observation(observation,true)==null,
                "command-only projection exposes supported current surface authority without changing read-only defaults");
            Check(!native.TrySelectActor(observation.SceneGeneration,observation.OwnUnits[0].ActorId,out _),"selected actor/profile cannot silently switch within a run");
            Check(native.TryStart(observation.SceneGeneration,observation.OwnUnits[0].ActorId,Point(),out task,out _),"selected profile admits its one actor");
            observation=source.Capture().Observation!;native.ProjectCapabilities(observation);
            Check(observation.OwnUnits[0].Navigation.Availability==Availability.Unavailable && observation.OwnUnits[0].CancelOwnTask.Availability==Availability.Eligible &&
                observation.OwnUnits[0].OwnedTasks.Length==1,"active task projection gives cancellation authority, not another navigation lease");
            created=(SeaPower.GoToWaypointTask)((NodeCanvas.BehaviourTrees.ActionNode)ship._userRoot.outConnections[0].targetNode).task;
            ship._userRoot.outConnections[0].targetNode=new NodeCanvas.BehaviourTrees.ActionNode {task=new NodeCanvas.Framework.ActionList {actions={created}}};
            Check(!native.Inspect().NativeTaskPresenceKnown && !native.TryRetireAbsent(out _) && !native.TryStopOwned(out _) && ship._userRoot.DeleteCalls==0,
                "unsupported nested graph is not proof of task absence or safe cancellation");
            (side,ship,source,native,observation)=World();
            var original=new SeaPower.GoToWaypointTask {_baseObject=ship,status=NodeCanvas.Framework.Status.Running};
            original._setCourse.value=false;original._setTurn.value=false;original._toCurrentPosition.value=false;
            original._waypointGeoPos.value=new SeaPower.GeoPosition(31,41);
            var originalConnection=new NodeCanvas.Framework.Connection {targetNode=new NodeCanvas.BehaviourTrees.ActionNode {task=original}};
            ship._userRoot.outConnections.Add(originalConnection);ship.CommandPosition=original._waypointGeoPos.value;
            Check(native.TryStart(observation.SceneGeneration,observation.OwnUnits[0].ActorId,Point(),out task,out _) &&
                ship._userRoot.outConnections.Count==2 && ReferenceEquals(ship._userRoot.outConnections[1],originalConnection),
                "ordinary immediate insertion preserves the original unfinished native waypoint node");
            Check(native.TryCancel(task,out _) && ship._userRoot.outConnections.Count==1 && ReferenceEquals(ship._userRoot.outConnections[0],originalConnection) &&
                ship.CommandPosition!.Value.Latitude==31 && original.status==NodeCanvas.Framework.Status.Running,
                "deleting our unstarted Resting node leaves the original running task and command position untouched");
            Check(native.TryStart(observation.SceneGeneration,observation.OwnUnits[0].ActorId,Point(),out task,out _),"preserved native route can be temporarily preempted again explicitly");
            created=(SeaPower.GoToWaypointTask)((NodeCanvas.BehaviourTrees.ActionNode)ship._userRoot.outConnections[0].targetNode).task;
            created.status=NodeCanvas.Framework.Status.Running;ship.CommandPosition=created._waypointGeoPos.value;
            Check(native.TryCancel(task,out _) && ship._userRoot.outConnections.Count==1 && ReferenceEquals(ship._userRoot.outConnections[0],originalConnection) &&
                original._setSpeed.value && original._completionOrder==SeapowerUI.ViewModels.WaypointCompletionOrder.ReturnToBase,
                "exact cancellation preserves original route identity/status/settings; no broad RemoveWaypoints or parameter rewrite");
            Check(!SeaPower.DM._subAIAppliesToPlayer && SeaPower.Vehicle.ForbiddenReads==0,"no native gate/debug/enemy/hidden-contact reads");
            side=PlayerObservationChecks.World();side._taskforceUnits.Clear();var firstShip=new SeaPower.Vessel();var requestedShip=new SeaPower.Vessel();
            firstShip.IdentityName.Value="Own Alpha";requestedShip.IdentityName.Value="Own Bravo";side._taskforceUnits.Add(firstShip);side._taskforceUnits.Add(requestedShip);
            source=new NativePlayerObservationSource(Assembly.GetExecutingAssembly(),"explicit-name-bootstrap",allowSurfaceCommands:true);observation=source.Capture().Observation!;
            native=new NativeSurfaceNavigation(Assembly.GetExecutingAssembly(),source,requireExplicitSelection:true);
            Check(!native.TrySelectFromObservation(observation,1,"Missing",out _),"requested actor cannot fall back to the first eligible ship");
            Check(native.TrySelectFromObservation(observation,1,"Own Bravo",out _),"bootstrap selects the named current owned actor without a selected UI object");
            observation=source.Capture().Observation!;native.ProjectCapabilities(observation);
            Check(observation.OwnUnits[0].Navigation.Availability==Availability.Unavailable && observation.OwnUnits[1].Navigation.Availability==Availability.Eligible &&
                firstShip._userRoot.AddCalls==0 && requestedShip._userRoot.AddCalls==0,"name selection grants only the resolved opaque handle, never issues an order");
            Console.WriteLine("Surface-navigation invariants passed: "+assertions+" (authored native doubles; no game/model/transport arming).");
        }
    }
}

// Small authored task doubles. Hostile factory defaults expose omitted policy resets.
public interface IState { int Priority {get;} }

namespace NodeCanvas.Framework
{
    public enum Status {Resting,Running,Success,Failure}
    public class Graph {}
    public class Task {public static T Create<T>(Graph graph) where T:Task,new()=>new T();}
    public class ActionTask : Task {public Status status=Status.Resting;}
    public sealed class ActionList : ActionTask {public List<ActionTask> actions=new List<ActionTask>();}
    public sealed class BBParameter<T> {public T value {get;set;}=default!;}
    public sealed class Connection {public object targetNode {get;set;}=null!;}
    public class Node {public Graph graph {get;}=new Graph();public List<Connection> outConnections {get;}=new List<Connection>();}
}
namespace NodeCanvas.BehaviourTrees
{
    public sealed class ActionNode {public NodeCanvas.Framework.Task task {get;set;}=null!;}
}
namespace SeaPower
{
    public sealed class ReferenceValue<T> {public T? Value {get;set;}}
    public sealed class StateMachine
    {
        public object CurrentState {get;set;}=new VesselStates.Default();
        public int StateRequests {get;private set;}
        public void setState(IState next){StateRequests++;CurrentState=next;}
    }
    public sealed class SetCourse {}
    public static class WaypointData {public enum WaypointHeightState {Number,Change,NoChange,VeryLow,Low}}
    public class VisualActionTask : NodeCanvas.Framework.ActionTask
    {
        public virtual GeoPosition WaypointPosition=>default;
        public ObjectBase _baseObject=null!;
        public bool _isReachable;
        public NodeCanvas.Framework.BBParameter<WaypointData.WaypointHeightState> _heightState=new NodeCanvas.Framework.BBParameter<WaypointData.WaypointHeightState>();
        public NodeCanvas.Framework.BBParameter<bool> _setSpeed=new NodeCanvas.Framework.BBParameter<bool> {value=true};
        public NodeCanvas.Framework.BBParameter<SeapowerUI.ViewModels.ObjectSpeed.SpeedSettings> _speedState=new();
        public bool _setEmcon=true,_returnToFormation=true;
        public (bool,ObjectBase.WeaponStatus) _setWeaponStatus=(true,ObjectBase.WeaponStatus.Tight);
        public (bool,bool) _setAirSearchRadars=(true,true),_setSurfaceSearchRadars=(true,true),_setActiveSonars=(true,true),_setTowedSonars=(true,true);
        public SeapowerUI.ViewModels.WaypointCompletionOrder _completionOrder=SeapowerUI.ViewModels.WaypointCompletionOrder.ReturnToBase;
        public string _completionTargetKey="authored poison";
        public float _towedSonarsEnabledTime;
        public List<object> _objectsToVIDList=new List<object> {new object()},_waypointsData=new List<object> {new object()};
    }
    public class GoToWaypointTask : VisualActionTask
    {
        public override GeoPosition WaypointPosition=>_waypointGeoPos.value;
        public object? _presetAttackData=new object();
        public NodeCanvas.Framework.BBParameter<GeoPosition> _waypointGeoPos=new NodeCanvas.Framework.BBParameter<GeoPosition>();
        public NodeCanvas.Framework.BBParameter<string> wpName=new NodeCanvas.Framework.BBParameter<string>();
        public NodeCanvas.Framework.BBParameter<bool> _setCourse=new NodeCanvas.Framework.BBParameter<bool> {value=true},
            _setTurn=new NodeCanvas.Framework.BBParameter<bool> {value=true},_toCurrentPosition=new NodeCanvas.Framework.BBParameter<bool> {value=true},
            _allowFormationManeuver=new NodeCanvas.Framework.BBParameter<bool> {value=true};
    }
    public sealed class AttackAtWaypoint : GoToWaypointTask
    {
        public bool _isCompleted,_isSonobouyDrop,_isEngageTriggered,FormationAttack,DetectedOnly;
        public bool _hasTargetObject,_formationAttack,_attackOnlyDetected;
        public float Radius,_areaRadius;
        public ObjectBase? Target,_targetObject;
        public Ammunition? _ammo;
        public EngageTask.SalvoType _salvoType;
        public string _ammunitionName="";
        public int _salvo;
    }
    public partial class ObjectBase
    {
        public bool RefuseAttackTask;
        public bool ActiveSonarFitted=true;
        public AttackAtWaypoint? SetAttackAtWaypointTask(string ammo,ObjectBase? target,GeoPosition drop,GeoPosition waypoint,
            int count,VisualActionTask? after,EngageTask.SalvoType salvo,float radius,bool formation,bool detectedOnly,string? roles,string? filters)
        {
            if (RefuseAttackTask) return null;
            bool buoy=ammo!="Auto"&&AmmunitionNameToAmmunitionDictionary[ammo]._ap._subType==Ammunition.Type.Sonobuoy;
            if (buoy && (target!=null || count!=1 || salvo!=EngageTask.SalvoType.PerLauncher || radius!=0 || formation || !detectedOnly ||
                roles!=null || filters!=null || drop.Latitude!=waypoint.Latitude || drop.Longitude!=waypoint.Longitude))
                throw new InvalidOperationException("unexpected drop task operands");
            var task=new AttackAtWaypoint {_baseObject=this,_ammunitionName=ammo,_salvo=count,_isSonobouyDrop=buoy,FormationAttack=formation,DetectedOnly=detectedOnly,Radius=radius,Target=target};
            task._waypointGeoPos.value=waypoint;task._setCourse.value=task._setTurn.value=task._toCurrentPosition.value=false;
            if(after==null)_userRoot.AddTask(task);else _userRoot.AddTask(task,after);
            return task;
        }
        public bool HasAirSearchRadar()=>true;
        public bool HasSurfaceSearchRadar()=>true;
        public bool HasActiveSonar()=>ActiveSonarFitted;
        public bool HasTowedSonar()=>true;
    }
    public sealed class GoToRelativePoint : VisualActionTask
    {
        public NodeCanvas.Framework.BBParameter<ObjectBase> target=new NodeCanvas.Framework.BBParameter<ObjectBase>();
        public NodeCanvas.Framework.BBParameter<UnityEngine.Vector3> relativePosition=new NodeCanvas.Framework.BBParameter<UnityEngine.Vector3>();
        public NodeCanvas.Framework.BBParameter<GeoPosition> targetPosition=new NodeCanvas.Framework.BBParameter<GeoPosition>();
        public NodeCanvas.Framework.BBParameter<bool> rotatesWithTarget=new NodeCanvas.Framework.BBParameter<bool>(),setHeight=new NodeCanvas.Framework.BBParameter<bool>();
        public NodeCanvas.Framework.BBParameter<string> wpName=new NodeCanvas.Framework.BBParameter<string>();
        public NodeCanvas.Framework.BBParameter<float> _timeToFollow=new NodeCanvas.Framework.BBParameter<float>();
    }
    public sealed class GoToRelativeToStationPoint : VisualActionTask {}
    public sealed class UserRootNode : NodeCanvas.Framework.Node
    {
        public ObjectBase _target=null!;
        public ObjectBase TargetObject {set {_target=value;}}
        public bool IsGraphDestroyed {get;set;}
        public bool ThrowAfterAdd,DeleteNoop;
        public VisualActionTask? ThrowAfterDeleting;
        public int AddCalls,DeleteCalls;
        public void AddTaskNow(NodeCanvas.Framework.ActionTask task)
        {
            AddCalls++;outConnections.Insert(0,new NodeCanvas.Framework.Connection {targetNode=new NodeCanvas.BehaviourTrees.ActionNode {task=task}});
            if (ThrowAfterAdd) throw new Exception("authored native partial admission");
        }
        public void AddTask(VisualActionTask task)=>Insert(task,outConnections.Count);
        public void AddTask(VisualActionTask task,VisualActionTask after)=>Insert(task,outConnections.FindIndex(c=>ReferenceEquals(((NodeCanvas.BehaviourTrees.ActionNode)c.targetNode).task,after))+1);
        private void Insert(VisualActionTask task,int index)
        {
            outConnections.Insert(index,new NodeCanvas.Framework.Connection {targetNode=new NodeCanvas.BehaviourTrees.ActionNode {task=task}});
            // Mirror stock UserRootNode.UpdateSimulation -> WaypointViewModel.SetSimulated dereferencing _baseObject._taskforce.
            if(task is AttackAtWaypoint atk && atk._targetObject!=null && atk._baseObject==null)
                throw new NullReferenceException("authored attack waypoint missing _baseObject");
            if(ThrowAfterAdd)throw new InvalidOperationException("authored native partial admission");
        }
        public void DeleteTask(VisualActionTask task)
        {
            DeleteCalls++;if (DeleteNoop) return;
            int index=outConnections.FindIndex(c=>c.targetNode is NodeCanvas.BehaviourTrees.ActionNode node && ReferenceEquals(node.task,task));
            if (index<0) return;
            if (task.status==NodeCanvas.Framework.Status.Running) task._baseObject.CommandPosition=null;
            outConnections.RemoveAt(index);
            if (ReferenceEquals(task,ThrowAfterDeleting)) throw new InvalidOperationException("authored native partial deletion");
        }
    }
}
namespace VesselStates {public sealed class Default {} public sealed class Loitering {} public sealed class PerformingAirOps {}}
namespace SubmarineStates {public sealed class Loitering {} public sealed class Sprint {} public sealed class Drift {}}
namespace AircraftStates {public sealed class Loitering {} public sealed class CAP {} public sealed class MPA {} public sealed class BingoFuel {} public sealed class AdvancedMissileEvasion {} public sealed class AirborneEarlyWarningOrbit {} public sealed class MoveToEngage {}}
namespace UnityEngine {public static class Input {public static bool Shift;public static bool GetKey(string key)=>Shift&&key=="left shift";}}
namespace SeapowerUI.ViewModels {public enum WaypointCompletionOrder {None,ReturnToBase,RefuelFrom}
    public static class ObjectSpeed {public enum SpeedSettings {AllStop,Ahead_1_3,Ahead_2_3,Ahead_Standard,Ahead_Full,Ahead_Flank}}}
