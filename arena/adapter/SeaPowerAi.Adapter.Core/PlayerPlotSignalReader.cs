using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq.Expressions;
using System.Reflection;
using SeaPowerAi.Contracts;
using Member = SeaPowerAi.Adapter.Core.NativePlayerObservationSource.Member;

namespace SeaPowerAi.Adapter.Core;

/// <summary>
/// Fixed UI-led signal projection. The passive-sonar-only profile does not call the
/// display formatter. The battlefield profile may expose the stock radar size cue.
/// Bind on a worker; BeginCapture/Read only on the capture thread.
/// </summary>
internal sealed class PlayerPlotSignalReader
{
    private static readonly string[] RadarSizeLabels={"very small","very large","meager","small","medium","large","huge"};
    private readonly Member world,created,entityManager,entity,bestTrack,hasSignal,signal,signalData,sensorType,signalValue;
    private readonly MethodInfo sharedReport;
    private readonly Func<object,object,bool> hasData;
    private readonly Func<object,object,object> getData;
    private readonly MethodInfo? displaySignal;
    private readonly Dictionary<object,object?> capturedSignals=new Dictionary<object,object?>(NativePlayerObservationSource.IdentityComparer.Instance);
    private object? manager;

    public PlayerPlotSignalReader(Assembly game,bool displayCues=false)
    {
        Type vehicle=game.GetType("SeaPower.Vehicle",true)!;
        if (displayCues) displaySignal=vehicle.GetMethod("IncomingSignalInfo",BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic,null,Type.EmptyTypes,null)
            ?? throw new MissingMethodException("player_plot_radar_display");
        entity=NativePlayerObservationSource.Bind(vehicle,"Entity");bestTrack=NativePlayerObservationSource.Bind(vehicle,"_bestTrack");
        Type entities=entity.ValueType.Assembly.GetType("Unity.Entities.World",true)!;
        world=NativePlayerObservationSource.Bind(entities,"DefaultGameObjectInjectionWorld");
        created=NativePlayerObservationSource.Bind(entities,"IsCreated");entityManager=NativePlayerObservationSource.Bind(entities,"EntityManager");
        Type report=game.GetType("SeaPower.SharedSensorReport",true)!,data=game.GetType("SeaPower.IncomingSignalData",true)!;
        hasSignal=NativePlayerObservationSource.Bind(report,"HasSignal");signal=NativePlayerObservationSource.Bind(report,"Signal");
        signalData=NativePlayerObservationSource.Bind(signal.ValueType,"Data");sensorType=NativePlayerObservationSource.Bind(data,"_sensorType");
        signalValue=NativePlayerObservationSource.Bind(data,"_incomingSignalValue");
        sharedReport=game.GetType("SeaPower.SharedSensorPicture",true)!.GetMethod("TryGetSignalReport",BindingFlags.Public|BindingFlags.NonPublic|BindingFlags.Static,
            null,new[] {entityManager.ValueType,entity.ValueType,bestTrack.ValueType,report.MakeByRefType()},null)
            ?? throw new MissingMethodException("player_shared_signal_report");
        if (sharedReport.ReturnType!=typeof(bool) || signalData.ValueType!=data || signalValue.ValueType!=typeof(double))
            throw new InvalidOperationException("unsupported_player_signal_shape");
        hasData=BindRead<bool>(ComponentMethod("HasComponent",data));
        getData=BindRead<object>(ComponentMethod("GetComponentData",data));
    }

    private static Func<object,object,TResult> BindRead<TResult>(MethodInfo getter)
    {
        var target=Expression.Parameter(typeof(object),"target");
        var arg=Expression.Parameter(typeof(object),"arg");
        Expression value=Expression.Call(Expression.Convert(target,getter.DeclaringType!),getter,
            Expression.Convert(arg,getter.GetParameters()[0].ParameterType));
        return Expression.Lambda<Func<object,object,TResult>>(Expression.Convert(value,typeof(TResult)),target,arg).Compile();
    }

    private MethodInfo ComponentMethod(string name,Type component)
    {
        foreach (var method in entityManager.ValueType.GetMethods(BindingFlags.Instance|BindingFlags.Public))
        {
            var parameters=method.GetParameters();
            if (method.Name==name && method.IsGenericMethodDefinition && method.GetGenericArguments().Length==1 &&
                parameters.Length==1 && parameters[0].ParameterType==entity.ValueType)
                return method.MakeGenericMethod(component);
        }
        throw new MissingMethodException("player_signal_component_accessor");
    }

    public void BeginCapture()
    {
        manager=null;
        capturedSignals.Clear();
        object? current=world.Read();
        if (current!=null && (bool)created.Read(current)!) manager=entityManager.Read(current);
    }

    internal bool TryGetCaptured(object vehicle,out object? data)=>capturedSignals.TryGetValue(vehicle,out data);

    private object? Signal(object vehicle)
    {
        if (manager==null) return null;
        object? best=bestTrack.Read(vehicle);
        object?[] arguments={manager,entity.Read(vehicle),best,null};
        object? data;
        // Exactly the UI's shared-report priority, including known report without a signal.
        // The helper only reads admitted report/fix components; no actual-target fallback.
        if ((bool)sharedReport.Invoke(null,arguments)!)
        {
            object report=arguments[3]!;
            if ((byte)hasSignal.Read(report)! == 0) return null;
            data=signalData.Read(signal.Read(report));
        }
        else
        {
            if (best==null || !hasData(manager,best)) return null;
            data=getData(manager,best);
        }
        return data;
    }

    public void Read(object vehicle,ContactDetails details)
    {
        object? data=Signal(vehicle);
        capturedSignals[vehicle]=data;
        if (data==null) return;
        // Native formatter emits dB only for PassiveSonar=8; ESM=10 is watts, other
        // sensors use non-dB descriptions. Preserve displayed one-decimal precision.
        int type=Convert.ToInt32(sensorType.Read(data),CultureInfo.InvariantCulture);
        double value=(double)signalValue.Read(data)!;
        if (double.IsNaN(value) || double.IsInfinity(value)) return;
        if (type==8) details.SignalStrengthDecibels=Math.Round(value,1,MidpointRounding.AwayFromZero);
        else if (type==10 && value>=0) details.EsmSignalWatts=value;
    }

    public string? RadarEcho(object vehicle,NativePlayerObservationSource? capturedSource=null)
    {
        object? data;
        if (capturedSource==null || !capturedSource.TryGetCapturedSignal(vehicle,out data))
            data=Signal(vehicle);
        if (data==null) return null;
        int sensor=Convert.ToInt32(sensorType.Read(data),CultureInfo.InvariantCulture);
        // Reuse the stock display cue only for an actually admitted radar report. This
        // grants the same coarse size as the player's contact panel, not true hull class.
        if (sensor<4 || sensor>6 || !(displaySignal?.Invoke(vehicle,null) is string formatted)) return null;
        foreach (string size in RadarSizeLabels)
            if (formatted.IndexOf(size,StringComparison.OrdinalIgnoreCase)>=0) return size;
        return formatted.Length<=128 && SeaPowerAi.Contracts.ContractValidation.DisplayText(formatted) ? formatted : null;
    }
}
