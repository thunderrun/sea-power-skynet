using System;
using System.Reflection;
using SeaPowerAi.Contracts;
using Member = SeaPowerAi.Adapter.Core.NativePlayerObservationSource.Member;

namespace SeaPowerAi.Adapter.Core;

/// <summary>Fitted operating modes that aren't the sensor's power or deployment switch.</summary>
internal sealed class NativeSensorModes
{
    private const double UnityHeightToFeet=220.47266;
    private readonly Type sonarSystem,submarine;
    private readonly Member sonar,sonarParameters,active,activeValue,activeOnly,capable,subParameters,snorkel;
    private readonly Member? periscopeDepth,velocityKnots,snorkelMaxSpeed,isSubmerged,isSubmergedValue;
    private readonly MethodInfo snorkelOut,raiseSnorkel,lowerSnorkel;
    private readonly MethodInfo? belowPeriscopeDepth;

    public NativeSensorModes(Assembly game)
    {
        Type actor=game.GetType("SeaPower.ObjectBase",true)!;
        sonarSystem=game.GetType("SeaPower.SensorSystemSonar",true)!;submarine=game.GetType("SeaPower.Submarine",true)!;
        sonar=Bind(sonarSystem,"_sonar");sonarParameters=Bind(sonar.ValueType,"_sp");capable=Bind(sonarSystem,"IsActiveSensor");
        activeOnly=Bind(sonarParameters.ValueType,"_isActiveOnly");active=Bind(sonar.ValueType,"IsActive");activeValue=Bind(active.ValueType,"Value");
        subParameters=Bind(submarine,"SP");snorkel=Bind(subParameters.ValueType,"_snorkelMast");
        snorkelOut=Method(submarine,"isSnorkelMastOut");raiseSnorkel=Method(snorkel.ValueType,"Enable",typeof(bool));
        lowerSnorkel=Method(snorkel.ValueType,"disable",typeof(bool));
        periscopeDepth=TryBind(subParameters.ValueType,"_periscopeDepth");
        velocityKnots=TryBind(actor,"_velocityInKnots");
        snorkelMaxSpeed=TryBind(snorkel.ValueType,"MaxForwardVelocity");
        isSubmerged=TryBind(submarine,"IsSubmerged");
        isSubmergedValue=isSubmerged!=null ? TryBind(isSubmerged.ValueType,"Value") : null;
        belowPeriscopeDepth=submarine.GetMethod("isBelowPeriscopeDepth",BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic,null,Type.EmptyTypes,null);
    }

    private static Member Bind(Type type,string name)=>NativePlayerObservationSource.Bind(type,name);
    private static Member? TryBind(Type type,string name)
    {
        try {return NativePlayerObservationSource.Bind(type,name);}
        catch {return null;}
    }
    private static MethodInfo Method(Type type,string name,params Type[] args)=>type.GetMethod(name,BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic,null,args,null)
        ?? throw new MissingMethodException(type.FullName,name);
    private object? Mode(object device)=>sonarSystem.IsInstanceOfType(device) && (bool)capable.Read(device)! && sonar.Read(device) is object head &&
        sonarParameters.Read(head) is object fit && !(bool)activeOnly.Read(fit)! ? active.Read(head) : null;
    private object? Snorkel(object actor)=>submarine.IsInstanceOfType(actor) && subParameters.Read(actor) is object fit ? snorkel.Read(fit) : null;

    public bool? ActiveSonar(object device)=>sonarSystem.IsInstanceOfType(device) && (bool)capable.Read(device)! &&
        sonar.Read(device) is object head && active.Read(head) is object state ? (bool)activeValue.Read(state)! : (bool?)null;

    public PlatformSetting? SonarMode(PlatformSetting sensor,object device,bool powered)
    {
        if (Mode(device) is not object mode) return null;
        return new PlatformSetting {SettingId="mode-"+sensor.SettingId,Label=sensor.Label.Length<=122 ? "Mode: "+sensor.Label : sensor.Label,
            Value=(bool)activeValue.Read(mode)! ? "active" : "passive",
            Choices=powered && sensor.Choices.Length>0 ? new[]{"active","passive"} : Array.Empty<string>()};
    }

    public bool TrySetSonarMode(object device,bool powered,string? value)
    {
        if (!powered || (value!="active" && value!="passive") || Mode(device) is not object mode) return false;
        // Stock sonar-mode helpers set this reactive native property. Use the exact fitted device, not a bulk group toggle.
        activeValue.Write(mode,value=="active");return true;
    }

    public PlatformSetting? SnorkelSetting(object actor)
    {
        if (Snorkel(actor) is not object mast) return null;
        var setting=new PlatformSetting {SettingId="snorkel",Label="Snorkel mast",
            Value=(bool)snorkelOut.Invoke(actor,null)! ? "raised" : "lowered",Choices=new[]{"raise","lower"}};
        if (snorkelMaxSpeed!=null && NativePlayerObservationSource.FiniteNumber(snorkelMaxSpeed.Read(mast)) is double maxSpeed && maxSpeed>=0)
            setting.MaximumDeployKnots=Math.Round(maxSpeed,1);
        if (periscopeDepth!=null && subParameters.Read(actor) is object fit && NativePlayerObservationSource.FiniteNumber(periscopeDepth.Read(fit)) is double depth && depth>=0)
            setting.MaximumDepthFeet=Math.Round(depth*UnityHeightToFeet);
        return setting;
    }

    public bool TrySetSnorkel(object actor,string? value,out string reason)
    {
        reason="native_snorkel_setting_unavailable";
        if ((value!="raise" && value!="lower") || Snorkel(actor) is not object mast) return false;
        if (value=="raise")
        {
            bool submerged=isSubmerged!=null && isSubmergedValue!=null && isSubmerged.Read(actor) is object state && (bool)isSubmergedValue.Read(state)!;
            if (submerged)
            {
                if (belowPeriscopeDepth!=null && (bool)belowPeriscopeDepth.Invoke(actor,null)!)
                {reason="submarine_below_periscope_depth";return false;}
                if (velocityKnots!=null && snorkelMaxSpeed!=null &&
                    NativePlayerObservationSource.FiniteNumber(velocityKnots.Read(actor)) is double speed &&
                    NativePlayerObservationSource.FiniteNumber(snorkelMaxSpeed.Read(mast)) is double limit &&
                    Math.Abs(speed)>limit+0.1)
                {reason="submarine_speed_exceeds_snorkel_limit";return false;}
            }
            raiseSnorkel.Invoke(mast,new object[]{false});
            return true;
        }
        lowerSnorkel.Invoke(mast,new object[]{false});
        return true;
    }
}
