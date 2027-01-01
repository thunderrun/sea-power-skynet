using System;
using System.Collections.Generic;
using System.Linq.Expressions;
using System.Reflection;
using SeaPowerAi.Contracts;
using Member = SeaPowerAi.Adapter.Core.NativePlayerObservationSource.Member;

namespace SeaPowerAi.Adapter.Core;

/// <summary>Reads report provenance from an already admitted receiver plot. Never reads a track's target object or true position.</summary>
internal sealed class PlayerPlotDetectionReader
{
    private const int ReportLimit=8,LocalScanLimit=50,SharedScanLimit=32;
    private readonly MethodInfo hasBuffer,getBuffer,hasFix,getFix,hasObserver,getObserver,hasDelete;
    private readonly Func<object,int,object> trackAt,sharedAt;
    private readonly Func<object,object,bool> hasLocal,hasShared;
    private readonly Func<object,object,object> getLocal,getShared;
    private readonly Member entity,observerObject,observerName,bufferLength,trackBack;
    private readonly Member fixPresent,fixReport,selfReport,sharedSource,observations,sharedLength;
    private readonly Func<object,object> localSource,localSensor,localEpoch,sharedSensor,sharedEpoch;
    private readonly Func<object,float> localMaxAge,sharedMaxAge,epochValue;
    private readonly Func<object,float,float> ageFrom;
    private readonly Dictionary<object,string> sensorLabels=new Dictionary<object,string>();
    private readonly object? nullEntity;
    private readonly Dictionary<object,string?> observerLabels=new Dictionary<object,string?>();

    public PlayerPlotDetectionReader(Assembly game,Type manager,Type entityType)
    {
        Type Game(string name)=>game.GetType("SeaPower."+name,true)!;
        MethodInfo BindMethod(Type owner,string name,Type type,params Type[] args)
        {
            foreach(var method in owner.GetMethods(BindingFlags.Public|BindingFlags.Instance|BindingFlags.Static))
            {
                if(method.Name!=name||!method.IsGenericMethodDefinition||method.GetGenericArguments().Length!=1)continue;
                var p=method.GetParameters();if(p.Length!=args.Length)continue;
                bool matches=true;for(int i=0;i<args.Length;i++)if(p[i].ParameterType!=args[i])matches=false;
                if(matches)return method.MakeGenericMethod(type);
            }
            throw new MissingMethodException(owner.FullName,name);
        }
        MethodInfo Has(Type type)=>BindMethod(manager,"HasComponent",type,entityType);
        MethodInfo Get(Type type)=>BindMethod(manager,"GetComponentData",type,entityType);
        var buffer=Game("TrackBufferElement");var local=Game("TrackComponent");var fix=Game("SharedSensorFix");
        var report=Game("SharedSensorReport");var shared=Game("SharedSensorObservation");var observer=Game("SPObject");
        hasBuffer=BindMethod(manager,"HasBuffer",buffer,entityType);getBuffer=BindMethod(manager,"GetBuffer",buffer,entityType,typeof(bool));
        bufferLength=B(getBuffer.ReturnType,"Length");
        trackAt=BindRead<int,object>(getBuffer.ReturnType.GetMethod("get_Item",new[]{typeof(int)})!,"Track");
        trackBack=B(Game("VehicleComponent"),"TrackBack");
        hasLocal=BindRead<object,bool>(Has(local));getLocal=BindRead<object,object>(Get(local));
        localSource=BindField<object>(local,"Source");localSensor=BindField<object>(local,"SensorType");
        localEpoch=BindField<object>(local,"Epoch");localMaxAge=BindField<float>(local,"MaxAge");
        hasShared=BindRead<object,bool>(Has(report));getShared=BindRead<object,object>(Get(report));
        hasFix=Has(fix);getFix=Get(fix);fixPresent=B(fix,"HasReport");fixReport=B(fix,"Report");
        selfReport=B(report,"IsSelfReport");sharedSource=B(report,"SourceObserver");observations=B(report,"Observations");
        sharedLength=B(observations.ValueType,"Length");
        sharedAt=BindRead<int,object>(observations.ValueType.GetMethod("get_Item",new[]{typeof(int)})!);
        sharedSensor=BindField<object>(shared,"SensorType");sharedEpoch=BindField<object>(shared,"Epoch");sharedMaxAge=BindField<float>(shared,"MaxAge");
        Type epoch=B(local,"Epoch").ValueType;
        epochValue=BindField<float>(epoch,"Value");ageFrom=BindRead<float,float>(epoch.GetMethod("AgeFrom",new[]{typeof(float)})!);
        Type sensor=B(local,"SensorType").ValueType;
        if(sensor.IsEnum)foreach(object value in Enum.GetValues(sensor))sensorLabels[value]=value.ToString()!;
        hasDelete=Has(Game("DeleteVehicle"));hasObserver=Has(observer);
        getObserver=BindMethod(manager.Assembly.GetType("Unity.Entities.EntityManagerManagedComponentExtensions",true)!,"GetComponentData",observer,manager,entityType);
        entity=B(Game("ObjectBase"),"Entity");observerObject=B(observer,"Object");observerName=B(observerObject.ValueType,"DisplayNameShort");
        nullEntity=Activator.CreateInstance(entityType);
    }
    private static Member B(Type type,string field)=>NativePlayerObservationSource.Bind(type,field);
    private static bool Has(object manager,MethodInfo operation,object? record)=>(bool)operation.Invoke(manager,new[]{record})!;
    private static object Read(object manager,MethodInfo get,object? record)=>get.Invoke(manager,new[]{record})!;

    // Bind the hot ring/index and component reads once, before capture. The game and
    // fixture supply the concrete ECS types; neither needs a reflective Invoke per slot.
    private static Func<object,TArg,TResult> BindRead<TArg,TResult>(MethodInfo getter,string? field=null)
    {
        var target=Expression.Parameter(typeof(object),"target");
        var arg=Expression.Parameter(typeof(TArg),"arg");
        Expression value=Expression.Call(Expression.Convert(target,getter.DeclaringType!),getter,
            Expression.Convert(arg,getter.GetParameters()[0].ParameterType));
        if(field!=null)value=Expression.MakeMemberAccess(value,B(value.Type,field).ReflectedMember);
        return Expression.Lambda<Func<object,TArg,TResult>>(Expression.Convert(value,typeof(TResult)),target,arg).Compile();
    }

    private static Func<object,TResult> BindField<TResult>(Type type,string name)
    {
        var target=Expression.Parameter(typeof(object),"target");
        var field=Expression.MakeMemberAccess(Expression.Convert(target,type),B(type,name).ReflectedMember);
        return Expression.Lambda<Func<object,TResult>>(Expression.Convert(field,typeof(TResult)),target).Compile();
    }

    public void BeginCapture()=>observerLabels.Clear();

    private string? ObserverLabel(object manager,object source)
    {
        if(observerLabels.TryGetValue(source,out var label))return label;
        if(Has(manager,hasObserver,source) && getObserver.Invoke(null,new[]{manager,source}) is object wrapper && observerObject.Read(wrapper) is object observer &&
            observerName.Read(observer) is string name && ContractValidation.DisplayText(name))label=name;
        observerLabels.Add(source,label);
        return label;
    }

    public void AddOwnObserver(Dictionary<object,string> observers,object actor,string id)
    {
        if(entity.Read(actor) is object handle&&!Equals(handle,nullEntity))observers[handle]=id;
    }

    public void Read(object manager,object record,object component,object? state,double now,Dictionary<object,string> own,ContactDetails details)
    {
        if(Has(manager,hasDelete,record)){details.TrackState=ContactTrackState.Lost;return;}
        List<ContactDetection>? rows=null;
        bool truncated=false,scanLimited=false;int sharedBudget=SharedScanLimit;
        void Add(object? source,object? sensor,object? epoch,float maximum,string lane)
        {
            // Self is the contact's own state path, not an observation of it. In
            // particular, don't resolve its source entity to a display label.
            string? sensorLabel=sensor!=null && sensorLabels.TryGetValue(sensor,out var name)?name:sensor?.ToString();
            if(sensorLabel==null||sensorLabel=="Self"||!ContractValidation.DisplayText(sensorLabel))return;
            if(epoch==null||!(maximum>0)||float.IsInfinity(maximum)||!(epochValue(epoch)>=0))return;
            float age=ageFrom(epoch,(float)now);
            if(!(age>=0&&age<=maximum))return;
            string? actor=null,label=null;
            if(source!=null&&!Equals(source,nullEntity))
            {
                own.TryGetValue(source,out actor);
                label=ObserverLabel(manager,source);
            }
            rows??=new List<ContactDetection>();
            // A shared observation may deliberately omit the observer's name. Do not invent an actor.
            foreach(var found in rows)
            {
                if(found.Source!=lane||found.ObserverActorId!=actor||found.ObserverLabel!=label||found.SensorLabel!=sensorLabel)continue;
                if(age<found.AgeSimulationSeconds!.Value)found.AgeSimulationSeconds=age;
                return;
            }
            int replace=-1;
            if(rows.Count>=ReportLimit)
            {
                truncated=true;int oldest=0;
                for(int i=1;i<rows.Count;i++)if(rows[i].AgeSimulationSeconds>rows[oldest].AgeSimulationSeconds)oldest=i;
                if(age>=rows[oldest].AgeSimulationSeconds)return;
                replace=oldest;
            }
            var detection=new ContactDetection{ObserverActorId=actor,ObserverLabel=label,SensorLabel=sensorLabel,AgeSimulationSeconds=age,Source=lane};
            if(replace>=0)rows[replace]=detection;else rows.Add(detection);
        }
        void Shared(object report)
        {
            if((byte)selfReport.Read(report)! != 0)return;
            object list=observations.Read(report)!;int count=(int)sharedLength.Read(list)!;
            details.DetectionsKnown=true;
            int scan=Math.Min(count,sharedBudget);sharedBudget-=scan;
            for(int i=0;i<scan;i++)
            {
                object observation=sharedAt(list,i);
                Add(sharedSource.Read(report),sharedSensor(observation),sharedEpoch(observation),sharedMaxAge(observation),"shared");
            }
            scanLimited|=count>scan;
        }
        if(Has(manager,hasBuffer,record))
        {
            details.DetectionsKnown=true;
            object buffer=getBuffer.Invoke(manager,new object[]{record,true})!;int count=(int)bufferLength.Read(buffer)!;
            // Native initializes all 50 slots to Entity.Null, then advances the next-write index.
            // Start immediately before it, wrap, and skip holes; padding is not a detection.
            int cursor=(int)trackBack.Read(component)!;
            int index=cursor>=0&&cursor<count?cursor:0;
            for(int i=0;i<Math.Min(count,LocalScanLimit);i++)
            {
                index=index==0?count-1:index-1;
                object? track=trackAt(buffer,index);
                if(track==null||Equals(track,nullEntity))continue;
                if(hasShared(manager,track))Shared(getShared(manager,track));
                else if(hasLocal(manager,track))
                {
                    object local=getLocal(manager,track);
                    Add(localSource(local),localSensor(local),localEpoch(local),localMaxAge(local),"local");
                }
            }
            scanLimited|=count>LocalScanLimit;
        }
        void Fix(object? id)
        {
            if(!Has(manager,hasFix,id))return;
            object fix=Read(manager,getFix,id);if((byte)fixPresent.Read(fix)! == 1)Shared(fixReport.Read(fix)!);
        }
        Fix(record);if(!Equals(record,state))Fix(state);
        if(rows!=null)details.Detections=rows.ToArray();
        details.DetectionsTruncated=truncated;
        details.DetectionsScanLimited=scanLimited;
    }
}
