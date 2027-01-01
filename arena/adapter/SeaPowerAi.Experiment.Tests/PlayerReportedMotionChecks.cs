using System;
using System.Reflection;
using SeaPowerAi.Adapter.Core;
using SeaPowerAi.Contracts;

namespace SeaPowerAi.Experiment.Tests;

public static class PlayerReportedMotionChecks
{
    private static void Check(bool value,string label) {if (!value) throw new Exception("Reported motion: "+label);}
    internal static Unity.Entities.EntityManager Configure(SeaPower.Taskforce side,SeaPower.Vehicle contact,int state=3)
    {
        var manager=Unity.Entities.World.DefaultGameObjectInjectionWorld!.EntityManager;
        manager.Components[(typeof(SeaPower.VehicleComponent),contact.Entity.Id)]=new SeaPower.VehicleComponent {Table=side.PlottingTable.Entity,ReportingSide=side.Entity,Id=contact.Id,CurrentState=new Unity.Entities.Entity(state)};
        manager.Components[(typeof(SeaPower.DetectedVelocity),state)]=new SeaPower.DetectedVelocity {VelocityVecInUnity=new UnityEngine.Vector2 {x=25*.0076554087f,y=0},Covariance=new UnityEngine.Vector3(4,-1,9)};
        manager.Components[(typeof(SeaPower.DetectedPosition),state)]=new SeaPower.DetectedPosition {Epoch=new SeaPower.Epoch {Value=25},MaxAge=10,Track=new Unity.Entities.Entity(2)};
        return manager;
    }
    public static void Run()
    {
        var side=PlayerObservationChecks.World();var contact=(SeaPower.Vehicle)side.PlottingTable.Vehicles[0]!;var manager=Configure(side,contact);
        SeaPower.Epoch.LiveOffset=1000;SeaPower.GameTime.missionSessionTime=1030;SeaPower.VehicleAgeOut.Dilation=2;
        var source=new NativePlayerObservationSource(Assembly.GetExecutingAssembly(),"authored-motion");var row=source.Capture().Observation!;
        var motion=row.Contacts[0].ReportedMotion!;
        Check(motion!=null && Math.Abs(motion.SpeedKnots-25)<.00001 && motion.StateAgeSimulationSeconds==5 && motion.StateMaximumAgeSimulationSeconds==20,"explicit detected velocity with native unit conversion and session/epoch/dilation clock, not elapsed mission time");
        Check(motion!.CovarianceNative[0]==4 && motion.CovarianceNative[1]==-1 && motion.CovarianceNative[2]==9 && motion.StateEpochSource=="detected_position","native uncertainty packing preserved, not reinterpreted as confidence");
        var roundtrip=ContractJson.Decode<ObservationEnvelope>(ContractJson.Encode(row));Check(ContractValidation.Observation(roundtrip,true)==null && roundtrip.Contacts[0].ReportedMotion!.CovarianceNative[1]==-1,"strict detached motion DTO roundtrip");
        manager.Components.Remove((typeof(SeaPower.DetectedVelocity),3));
        Check(source.Capture().Observation!.Contacts[0].ReportedMotion==null && motion.SpeedKnots>24,"missing component never reuses old motion or falls back to true velocity");
        manager.Components[(typeof(SeaPower.DetectedVelocity),3)]=new SeaPower.DetectedVelocity();
        Check(source.Capture().Observation!.Contacts[0].ReportedMotion!.SpeedKnots==0,"an explicitly reported zero vector differs from absent motion; zero native covariance is not invented confidence");
        Check(SeaPower.Vehicle.ForbiddenReads==0 && SeaPower.Vehicle.ExecutionTargetReads==0 && SeaPower.ObjectBase.ForeignPositionReads==0,"no native target/cache/true-pose reads");

        var fix=ConfigureShared(manager,contact);
        manager.Components[(typeof(SeaPower.SharedSensorReport),2)]=fix.Report;
        int reads=manager.MotionReads;
        row=ContractJson.Decode<ObservationEnvelope>(ContractJson.Encode(source.Capture().Observation!));
        var shared=row.Contacts[0].SharedPositionReport!;
        Check(ContractValidation.Observation(row,true)==null && shared.PositionEstimate.LatitudeDegrees==12 && shared.AgeSimulationSeconds==4 &&
            shared.PositionStdDevNative![0]==.4 && shared.PositionStdDevNative[1]==.1 && row.Contacts[0].ReportedMotion==null && manager.MotionReads==reads,
            "admitted receiver report preserves position/clock/error, without reading even a present velocity component");
        SeaPower.GameTime.missionSessionTime=1037;
        Check(source.Capture().Observation!.Contacts[0].SharedPositionReport==null,"shared report expires on its own clock");
        SeaPower.GameTime.missionSessionTime=1030;fix.Report.IsSelfReport=1;manager.Components[(typeof(SeaPower.SharedSensorFix),contact.Entity.Id)]=fix;
        Check(source.Capture().Observation!.Contacts[0].SharedPositionReport==null,"shared self-report is not a contact motion sample");
        fix.Report.IsSelfReport=0;manager.Components[(typeof(SeaPower.SharedSensorFix),contact.Entity.Id)]=fix;
        var foreign=(SeaPower.VehicleComponent)manager.Components[(typeof(SeaPower.VehicleComponent),1)];
        foreign.ReportingSide=new Unity.Entities.Entity(99);manager.Components[(typeof(SeaPower.VehicleComponent),1)]=foreign;
        Check(source.Capture().Observation!.Contacts[0].SharedPositionReport==null && manager.MotionReads==reads,"foreign receiver ECS record cannot supply a shared sample");

        foreach (string change in new[] {"side","table","id","self_state","shared_state","shared_track","dormant","hidden"})
        {
            side=PlayerObservationChecks.World();contact=(SeaPower.Vehicle)side.PlottingTable.Vehicles[0]!;manager=Configure(side,contact);source=new NativePlayerObservationSource(Assembly.GetExecutingAssembly(),"motion-scope");
            var component=(SeaPower.VehicleComponent)manager.Components[(typeof(SeaPower.VehicleComponent),1)];
            if (change=="side") component.ReportingSide=new Unity.Entities.Entity(99);
            if (change=="table") component.Table=new Unity.Entities.Entity(99);
            if (change=="id") component.Id++;
            manager.Components[(typeof(SeaPower.VehicleComponent),1)]=component;
            if (change=="self_state") manager.Components[(typeof(SeaPower.SelfTrack),3)]=new SeaPower.SelfTrack();
            if (change=="shared_state") manager.Components[(typeof(SeaPower.SharedSensorFix),3)]=new SeaPower.SharedSensorFix();
            if (change=="shared_track") manager.Components[(typeof(SeaPower.SharedSensorReport),2)]=new SeaPower.SharedSensorReport();
            if (change=="dormant") contact.IsDormant.Value=true;
            if (change=="hidden") contact.Shown=false;
            row=source.Capture().Observation!;
            Check(row!=null && (row.Contacts.Length==0 || row.Contacts[0].ReportedMotion==null) && manager.MotionReads==0,"admission/provenance before velocity access: "+change);
        }
        foreach (string change in new[] {"stale","future","sentinel","bad_covariance","bad_vector","no_clock","no_world"})
        {
            side=PlayerObservationChecks.World();contact=(SeaPower.Vehicle)side.PlottingTable.Vehicles[0]!;manager=Configure(side,contact);source=new NativePlayerObservationSource(Assembly.GetExecutingAssembly(),"motion-invalid");
            var point=(SeaPower.DetectedPosition)manager.Components[(typeof(SeaPower.DetectedPosition),3)];
            if (change=="stale") point.Epoch.Value=0;
            if (change=="future") point.Epoch.Value=31;
            if (change=="sentinel") point.Epoch.Value=-1;
            manager.Components[(typeof(SeaPower.DetectedPosition),3)]=point;
            var estimate=(SeaPower.DetectedVelocity)manager.Components[(typeof(SeaPower.DetectedVelocity),3)];
            if (change=="bad_covariance") estimate.Covariance.y=float.NaN;
            if (change=="bad_vector") estimate.VelocityVecInUnity.x=float.PositiveInfinity;
            manager.Components[(typeof(SeaPower.DetectedVelocity),3)]=estimate;
            if (change=="no_clock") manager.Components.Remove((typeof(SeaPower.DetectedPosition),3));
            if (change=="no_world") Unity.Entities.World.DefaultGameObjectInjectionWorld=null;
            Check(source.Capture().Observation!.Contacts[0].ReportedMotion==null,"unusable optional estimate remains unknown: "+change);
        }
        side=PlayerObservationChecks.World();contact=(SeaPower.Vehicle)side.PlottingTable.Vehicles[0]!;manager=Configure(side,contact);
        manager.Components[(typeof(SeaPower.DetectedPosition),3)]=new SeaPower.DetectedPosition {Epoch=new SeaPower.Epoch {Value=0},MaxAge=10,Track=new Unity.Entities.Entity(2)};
        manager.Components[(typeof(SeaPower.EstimatedPosition),3)]=new SeaPower.EstimatedPosition {Epoch=new SeaPower.Epoch {Value=27},MaxAge=5,Track=new Unity.Entities.Entity(2)};
        source=new NativePlayerObservationSource(Assembly.GetExecutingAssembly(),"estimated-clock");motion=source.Capture().Observation!.Contacts[0].ReportedMotion!;
        Check(motion.StateEpochSource=="estimated_position" && motion.StateAgeSimulationSeconds==3,"fresh estimated-position state clock may accompany explicit local velocity, not a velocity fallback");

        side=PlayerObservationChecks.World();side.PlottingTable.Vehicles.Clear();
        for (int i=0;i<384;i++)
        {
            contact=new SeaPower.Vehicle {Table=side.PlottingTable,ReportingSide=side,Id=7001+i,Entity=new Unity.Entities.Entity(1000+i)};
            side.PlottingTable.Vehicles.Add(contact);Configure(side,contact,2000+i);
        }
        row=new NativePlayerObservationSource(Assembly.GetExecutingAssembly(),"bounded-motion").Capture().Observation!;
        Check(row.Contacts.Length==384 && ContractValidation.Observation(ContractJson.Decode<ObservationEnvelope>(ContractJson.Encode(row)),true)==null,"full bounded contact payload with motion codec/validation");
        Console.WriteLine("Reported-motion checks passed (authored sensor components; no game/model/true-velocity fallback).");
    }
    internal static SeaPower.SharedSensorFix ConfigureShared(Unity.Entities.EntityManager manager,SeaPower.Vehicle contact)
    {
        var fix=new SeaPower.SharedSensorFix {HasReport=1,Report=new SeaPower.SharedSensorReport {Epoch=new SeaPower.Epoch {Value=26},MaxAge=5,
            Position=new SeaPower.GeoPosition(12,34),Error=new SeaPower.PositionEigpairs {MajorStdDev=.4,MinorStdDev=.1}}};
        manager.Components[(typeof(SeaPower.SharedSensorFix),contact.Entity.Id)]=fix;
        return fix;
    }
}
