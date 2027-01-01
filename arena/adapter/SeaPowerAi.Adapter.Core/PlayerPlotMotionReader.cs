using System;
using System.Collections.Generic;
using System.Linq.Expressions;
using System.Reflection;
using SeaPowerAi.Contracts;
using Member = SeaPowerAi.Adapter.Core.NativePlayerObservationSource.Member;

namespace SeaPowerAi.Adapter.Core;

/// <summary>
/// Local detected velocity and received shared position samples only.
/// No sender traversal, shared payload velocity, object cache or TrackComponent truth fallback.
/// Bind once on a worker; capture-thread reads only.
/// Current-state position epochs accompany the estimate; they are NOT a velocity sample clock.
/// </summary>
internal sealed class PlayerPlotMotionReader
{
    // Pinned native setVelocityInKnots conversion; no unit/object getter is invoked.
    private const double NativeUnitsPerKnot=0.0076554087f;
    private readonly Member world,created,entityManager,sideEntity,tableEntity,dilation;
    private readonly Func<object,object> entity,vehicleId,state,componentSide,componentTable,componentId;
    private readonly Func<object,object> velocity,covariance,fixReport,reportEpoch,reportPosition,reportError;
    private readonly Func<object,double> x,y,z,covarianceX,covarianceY,epochValue,reportMaxAge,latitude,longitude,major,minor;
    private readonly Func<object,byte> fixHasReport,reportSelf;
    private readonly Func<object,object>[] epochs,tracks;
    private readonly Func<object,double>[] maximumAges;
    private readonly Func<object,float,double> ageFrom;
    private readonly Func<object,object,bool> hasVehicle,hasVelocity,hasSelf,hasSharedFix,hasSharedReport;
    private readonly Func<object,object,object> getVehicle,getVelocity,getFix;
    private readonly Func<object,object,bool>[] hasPosition;
    private readonly Func<object,object,object>[] getPosition;
    private readonly PlayerPlotDetectionReader detections;
    private readonly PlayerPlotSignatureReader? signatures;
    private object? manager,currentSide,currentTable;
    private double ageDilation;
    public PlayerPlotMotionReader(Assembly game,bool includeSignatures)
    {
        Type vehicle=game.GetType("SeaPower.Vehicle",true)!,component=game.GetType("SeaPower.VehicleComponent",true)!,motion=game.GetType("SeaPower.DetectedVelocity",true)!;
        var entityMember=Bind(vehicle,"Entity");
        entity=BindObj(vehicle,"Entity");vehicleId=BindObj(vehicle,"Id");
        sideEntity=Bind(game.GetType("SeaPower.Taskforce",true)!,"Entity");tableEntity=Bind(game.GetType("SeaPower.PlottingTable",true)!,"Entity");
        Type entities=entityMember.ValueType.Assembly.GetType("Unity.Entities.World",true)!;
        world=Bind(entities,"DefaultGameObjectInjectionWorld");created=Bind(entities,"IsCreated");entityManager=Bind(entities,"EntityManager");
        state=BindObj(component,"CurrentState");componentSide=BindObj(component,"ReportingSide");componentTable=BindObj(component,"Table");componentId=BindObj(component,"Id");
        var velocityMember=Bind(motion,"VelocityVecInUnity");var covarianceMember=Bind(motion,"Covariance");
        velocity=BindObj(motion,"VelocityVecInUnity");covariance=BindObj(motion,"Covariance");
        x=BindDouble(velocityMember.ValueType,"x");y=BindDouble(velocityMember.ValueType,"y");z=BindDouble(covarianceMember.ValueType,"z");
        covarianceX=BindDouble(covarianceMember.ValueType,"x");covarianceY=BindDouble(covarianceMember.ValueType,"y");
        hasVehicle=BindRead<object,bool>(ComponentMethod("HasComponent",component,entityMember.ValueType));
        getVehicle=BindRead<object,object>(ComponentMethod("GetComponentData",component,entityMember.ValueType));
        hasVelocity=BindRead<object,bool>(ComponentMethod("HasComponent",motion,entityMember.ValueType));
        getVelocity=BindRead<object,object>(ComponentMethod("GetComponentData",motion,entityMember.ValueType));
        hasSelf=BindRead<object,bool>(ComponentMethod("HasComponent",game.GetType("SeaPower.SelfTrack",true)!,entityMember.ValueType));
        Type fix=game.GetType("SeaPower.SharedSensorFix",true)!,report=game.GetType("SeaPower.SharedSensorReport",true)!;
        hasSharedFix=BindRead<object,bool>(ComponentMethod("HasComponent",fix,entityMember.ValueType));
        getFix=BindRead<object,object>(ComponentMethod("GetComponentData",fix,entityMember.ValueType));
        hasSharedReport=BindRead<object,bool>(ComponentMethod("HasComponent",report,entityMember.ValueType));
        fixReport=BindObj(fix,"Report");fixHasReport=BindByte(fix,"HasReport");
        reportSelf=BindByte(report,"IsSelfReport");reportEpoch=BindObj(report,"Epoch");reportMaxAge=BindDouble(report,"MaxAge");
        var reportPositionMember=Bind(report,"Position");var reportErrorMember=Bind(report,"Error");
        reportPosition=BindObj(report,"Position");latitude=BindDouble(reportPositionMember.ValueType,"Latitude");longitude=BindDouble(reportPositionMember.ValueType,"Longitude");
        reportError=BindObj(report,"Error");major=BindDouble(reportErrorMember.ValueType,"MajorStdDev");minor=BindDouble(reportErrorMember.ValueType,"MinorStdDev");
        hasPosition=new Func<object,object,bool>[2];getPosition=new Func<object,object,object>[2];
        epochs=new Func<object,object>[2];maximumAges=new Func<object,double>[2];tracks=new Func<object,object>[2];
        Type? epochType=null;
        for (int i=0;i<2;i++)
        {
            Type point=game.GetType(i==0 ? "SeaPower.DetectedPosition" : "SeaPower.EstimatedPosition",true)!;
            hasPosition[i]=BindRead<object,bool>(ComponentMethod("HasComponent",point,entityMember.ValueType));
            getPosition[i]=BindRead<object,object>(ComponentMethod("GetComponentData",point,entityMember.ValueType));
            if (i==0) epochType=Bind(point,"Epoch").ValueType;
            epochs[i]=BindObj(point,"Epoch");maximumAges[i]=BindDouble(point,"MaxAge");tracks[i]=BindObj(point,"Track");
        }
        epochValue=BindDouble(epochType!,"Value");
        var ageMethod=epochType!.GetMethod("AgeFrom",new[] {typeof(float)}) ?? throw new MissingMethodException("reported_motion_epoch");
        ageFrom=BindRead<float,double>(ageMethod);
        dilation=Bind(game.GetType("SeaPower.VehicleAgeOut",true)!,"Dilation");
        detections=new PlayerPlotDetectionReader(game,entityManager.ValueType,entityMember.ValueType);
        if(includeSignatures)signatures=new PlayerPlotSignatureReader(game,entityManager.ValueType,entityMember.ValueType);
    }
    public void AddOwnObserver(Dictionary<object,string> observers,object actor,string id)=>detections.AddOwnObserver(observers,actor,id);
    private static Member Bind(Type type,string name)=>NativePlayerObservationSource.Bind(type,name);
    private static Func<object,TArg,TResult> BindRead<TArg,TResult>(MethodInfo getter)
    {
        var target=Expression.Parameter(typeof(object),"target");
        var arg=Expression.Parameter(typeof(TArg),"arg");
        Expression value=Expression.Call(Expression.Convert(target,getter.DeclaringType!),getter,
            Expression.Convert(arg,getter.GetParameters()[0].ParameterType));
        return Expression.Lambda<Func<object,TArg,TResult>>(Expression.Convert(value,typeof(TResult)),target,arg).Compile();
    }
    private static Func<object,object> BindObj(Type type,string name)=>BindField<object>(type,name);
    private static Func<object,double> BindDouble(Type type,string name)=>BindField<double>(type,name);
    private static Func<object,byte> BindByte(Type type,string name)=>BindField<byte>(type,name);
    private static Func<object,TResult> BindField<TResult>(Type type,string name)
    {
        var target=Expression.Parameter(typeof(object),"target");
        var field=Expression.MakeMemberAccess(Expression.Convert(target,type),Bind(type,name).ReflectedMember);
        return Expression.Lambda<Func<object,TResult>>(Expression.Convert(field,typeof(TResult)),target).Compile();
    }
    private MethodInfo ComponentMethod(string name,Type type,Type entityType)
    {
        foreach (var method in entityManager.ValueType.GetMethods(BindingFlags.Instance|BindingFlags.Public))
        {
            var args=method.GetParameters();
            if (method.Name==name && method.IsGenericMethodDefinition && method.GetGenericArguments().Length==1 && args.Length==1 && args[0].ParameterType==entityType)
                return method.MakeGenericMethod(type);
        }
        throw new MissingMethodException("reported_motion_component_accessor");
    }
    private bool Has(Func<object,object,bool> method,object? value)=>value!=null && method(manager!,value);
    private object Data(Func<object,object,object> method,object? value)=>method(manager!,value!);
    private static double Number(object? value)=>Convert.ToDouble(value,System.Globalization.CultureInfo.InvariantCulture);
    private static bool Finite(double value)=>!double.IsNaN(value) && !double.IsInfinity(value);
    public void BeginCapture(object side,object table)
    {
        detections.BeginCapture();
        manager=null;currentSide=null;currentTable=null;
        object? current=world.Read();if (current==null || !(bool)created.Read(current)!) return;
        manager=entityManager.Read(current);currentSide=sideEntity.Read(side);currentTable=tableEntity.Read(table);ageDilation=Number(dilation.Read());
        signatures?.BeginCapture();
    }
    public ContactReportedMotion? Read(object vehicle,double liveSeconds,ContactDetails details,Dictionary<object,string> observers,out SharedPositionReport? sharedPosition)
    {
        sharedPosition=null;
        if (manager==null) return null;
        object? record=entity(vehicle);if (!Has(hasVehicle,record)) return null;
        object component=Data(getVehicle,record);
        if (!Equals(componentSide(component),currentSide) || !Equals(componentTable(component),currentTable) || !Equals(componentId(component),vehicleId(vehicle))) return null;
        object? estimate=state(component);
        detections.Read(manager,record!,component,estimate,liveSeconds,observers,details);
        if(details.TrackState==ContactTrackState.Lost)return null;
        if (Has(hasSelf,estimate)) return null;
        signatures?.Read(manager,estimate,details);
        if(details.TrackState!=ContactTrackState.Tracking || !Finite(ageDilation) || ageDilation<=0)return null;
        // Receive attaches the selected report component to the plot record, not its
        // CurrentState entity. A local estimate can coexist with a delivered report.
        if (Has(hasSharedFix,record)) sharedPosition=ReadShared(record,liveSeconds);
        return ReadEstimate(estimate,liveSeconds);
    }
    private SharedPositionReport? ReadShared(object? record,double liveSeconds)
    {
        // The game selects this already-delivered report on the receiving side's plot record.
        // Read its position, never the mixed-provenance velocity or a pointer to the sender.
        object fix=Data(getFix,record);
        if (fixHasReport(fix) != 1) return null;
        object report=fixReport(fix);
        if (reportSelf(report) != 0) return null;
        object epoch=reportEpoch(report);double value=epochValue(epoch);
        double age=ageFrom(epoch,(float)liveSeconds),maximum=reportMaxAge(report)*ageDilation;
        if (!Finite(value) || value<0 || !Finite(age) || age<0 || !Finite(maximum) || maximum<=0 || age>maximum) return null;
        object position=reportPosition(report),error=reportError(report);
        double lat=latitude(position),lon=longitude(position),a=major(error),b=minor(error);
        if (!Finite(lat) || lat < -90 || lat > 90 || !Finite(lon) || lon < -180 || lon > 180) return null;
        return new SharedPositionReport {PositionEstimate=new GeoPoint {LatitudeDegrees=lat,LongitudeDegrees=lon},AgeSimulationSeconds=age,
            PositionStdDevNative=Finite(a) && Finite(b) && a>=0 && b>=0 ? new[] {a,b} : null};
    }
    private ContactReportedMotion? ReadEstimate(object? estimate,double liveSeconds)
    {
        if (Has(hasSharedFix,estimate) || Has(hasSharedReport,estimate) || !Has(hasVelocity,estimate)) return null;
        for (int i=0;i<2;i++)
        {
            if (!Has(hasPosition[i],estimate)) continue;
            object point=Data(getPosition[i],estimate),epoch=epochs[i](point);
            object? track=tracks[i](point);
            if (Has(hasSelf,track) || Has(hasSharedFix,track) || Has(hasSharedReport,track)) return null;
            double value=epochValue(epoch);if (!Finite(value) || value<0) continue;
            double age=ageFrom(epoch,(float)liveSeconds),maximum=maximumAges[i](point)*ageDilation;
            if (!Finite(age) || age<0 || !Finite(maximum) || maximum<=0 || age>maximum) continue;
            object motion=Data(getVelocity,estimate),vector=velocity(motion),error=covariance(motion);
            double vx=x(vector),vz=y(vector);
            var packed=new[] {covarianceX(error),covarianceY(error),z(error)};
            if (!Finite(vx) || !Finite(vz) || !Finite(packed[0]) || !Finite(packed[1]) || !Finite(packed[2])) return null;
            double speed=Math.Sqrt(vx*vx+vz*vz)/NativeUnitsPerKnot;if (!Finite(speed)) return null;
            return new ContactReportedMotion {VelocityNativeXZ=new[] {vx,vz},CovarianceNative=packed,SpeedKnots=speed,
                StateEpochSource=i==0 ? "detected_position" : "estimated_position",StateAgeSimulationSeconds=age,StateMaximumAgeSimulationSeconds=maximum};
        }
        return null;
    }
}
