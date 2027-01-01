using System;
using System.Reflection;
using SeaPowerAi.Adapter.Core;
using SeaPowerAi.Contracts;

namespace SeaPowerAi.Experiment.Tests
{
    public static class NativeAlignmentActivityChecks
    {
        private static void Check(bool valid,string reason){if(!valid)throw new Exception("Alignment activity: "+reason);}

        public static void Run()
        {
            var reader=new NativeAlignmentActivity(Assembly.GetExecutingAssembly());
            var ship=new SeaPower.Vessel();var oldTarget=new SeaPower.Vessel();var newTarget=new SeaPower.Vessel();
            var last=new SeaPower.AlignUnitToTarget{_targetObject=newTarget,_uid=2,_weaponSystem=new SeaPower.WeaponSystem()};
            ship._alignmentTasks.Add(new SeaPower.AlignUnitToTarget{_targetObject=oldTarget,_uid=1});ship._alignmentTasks.Add(last);
            var aligning=new VesselStates.Aligning{_alignmentUId=2,_wsEngageState=SeaPower.AlignmentStatusFixture.TargetTooFar};
            ship.StateMachine.CurrentState=aligning;
            string? Track(object actor)=>ReferenceEquals(actor,newTarget)?"track-2":"track-1";
            var report=new UnitTacticalState();
            Check(reader.TryRead(ship,Track,report)&&report.ActivityTargetTrackId=="track-2"&&report.ActivityReason=="target_too_far","last task and native reason agree");
            report=new UnitTacticalState();
            Check(reader.TryRead(ship,_=>null,report)&&report.ActivityTargetTrackId==null&&report.ActivityReason==null,"unadmitted target doesn't expose a reason");
            aligning._alignmentUId=1;report=new UnitTacticalState();
            Check(reader.TryRead(ship,Track,report)&&report.ActivityTargetTrackId=="track-2"&&report.ActivityReason==null,"reason from a replaced alignment is not reused");
            ship.StateMachine.CurrentState=new HelicopterStates.Aligning{_alignmentUId=2,_wsEngageState=SeaPower.AlignmentStatusFixture.TargetTooClose};
            report=new UnitTacticalState();
            Check(reader.TryRead(ship,Track,report)&&report.ActivityReason=="target_too_close","helicopter display uses the other audited status");
            ship.StateMachine.CurrentState=new VesselStates.Default();
            Check(!reader.TryRead(ship,Track,new UnitTacticalState()),"controller change falls back to normal activity");
            Console.WriteLine("Native alignment activity passed: latest task and matching cached too-far/too-close status (authored).");
        }
    }
}

namespace SeaPower
{
    public enum AlignmentStatusFixture {Idle,TargetTooFar,TargetTooClose}
    public sealed class AlignUnitToTarget
    {
        public ObjectBase? _targetObject;
        public int _uid;
        public WeaponSystem? _weaponSystem;
    }
}
namespace VesselStates
{
    public sealed class Aligning {public int _alignmentUId;public SeaPower.AlignmentStatusFixture _wsEngageState;}
}
namespace HelicopterStates
{
    public sealed class Aligning {public int _alignmentUId;public SeaPower.AlignmentStatusFixture _wsEngageState;}
}
