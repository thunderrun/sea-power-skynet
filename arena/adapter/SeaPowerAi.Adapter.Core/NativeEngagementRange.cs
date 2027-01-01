using System;
using System.Collections.Generic;
using System.Reflection;
using SeaPowerAi.Contracts;
using Member = SeaPowerAi.Adapter.Core.NativePlayerObservationSource.Member;

namespace SeaPowerAi.Adapter.Core;

/// <summary>Stock AttackingState contact-hover range, without selecting a unit or opening the UI.</summary>
public sealed class NativeEngagementRange
{
    private const double UnityPerNmi=27.559496;
    private readonly NativePlayerObservationSource source;
    private readonly NativeSurfaceEngagement weapons;
    private readonly Member plotActor,identified,identifiedValue,destroyed,geoPosition,transform,position,x,y,z,
        parameters,ammoType,guidanceType,launchRanges,minimum,kinematic,sensor,terrain,unscreened;
    private readonly MethodInfo getAmmo,compatible,getRanges,slantToHorizontal;
    private readonly bool getRangesHasRangeOnly;

    public NativeEngagementRange(Assembly game,NativePlayerObservationSource source,NativeSurfaceEngagement weapons)
    {
        this.source=source;this.weapons=weapons;
        var actor=game.GetType("SeaPower.ObjectBase",true)!;var vehicle=game.GetType("SeaPower.Vehicle",true)!;
        plotActor=Bind(vehicle,"BaseObject");identified=Bind(vehicle,"Identified");identifiedValue=Bind(identified.ValueType,"Value");
        destroyed=Bind(actor,"IsDestroyed");geoPosition=Bind(actor,"_geoPosition");
        transform=Bind(actor,"transform");position=Bind(transform.ValueType,"position");
        var vector=position.ValueType;x=Bind(vector,"x");y=Bind(vector,"y");z=Bind(vector,"z");
        getAmmo=Method(actor,"getAmmunitionByName",typeof(string));
        compatible=Method(actor,"DoesAmmoMatchTarget",typeof(string),actor,typeof(bool));
        parameters=Bind(getAmmo.ReturnType,"_ap");ammoType=Bind(parameters.ValueType,"_type");guidanceType=Bind(parameters.ValueType,"_guidanceType");
        launchRanges=Bind(parameters.ValueType,"_launchRangesInUnity");minimum=Bind(launchRanges.ValueType,"x");
        var nullableVector=typeof(Nullable<>).MakeGenericType(vector);
        if (TryMethod(actor,"GetMaxEngagementRanges",actor,getAmmo.ReturnType,typeof(bool),typeof(bool),typeof(bool),nullableVector,typeof(bool)) is MethodInfo betaRanges)
        {
            getRanges=betaRanges;getRangesHasRangeOnly=true;
        }
        else
        {
            getRanges=Method(actor,"GetMaxEngagementRanges",actor,getAmmo.ReturnType,typeof(bool),typeof(bool),typeof(bool),nullableVector);
        }
        kinematic=Bind(getRanges.ReturnType,"KinematicRange");sensor=Bind(getRanges.ReturnType,"SensorRange");
        terrain=Bind(getRanges.ReturnType,"TerrainRange");unscreened=Bind(getRanges.ReturnType,"UnscreenedSensorRange");
        slantToHorizontal=Method(game.GetType("SeaPower.Utils",true)!,"SlantToHorizontalRange",typeof(float),typeof(float));
    }

    private static Member Bind(Type type,string name)=>NativePlayerObservationSource.Bind(type,name);
    private static MethodInfo? TryMethod(Type type,string name,params Type[] args)=>type.GetMethod(name,BindingFlags.Public|BindingFlags.NonPublic|BindingFlags.Instance|BindingFlags.Static,null,args,null);
    private static MethodInfo Method(Type type,string name,params Type[] args)=>TryMethod(type,name,args)
        ??throw new MissingMethodException(type.FullName,name);
    private static float Read(Member member,object instance)=>(float)member.Read(instance)!;

    public Dictionary<string,object?> Preview(ReferenceRequest request)
    {
        var answer=new Dictionary<string,object?>{{"request_id",request.RequestId},{"status","engagement_range_unavailable"}};
        if(request.SceneGeneration is not long scene||request.RangeActorId is not string actorId||request.RangeWeaponId is not string weaponId||request.RangeTrackId is not string track)return answer;
        if(source.ResolveControlledActor(scene,actorId) is not object actor||(bool)destroyed.Read(actor)!)return answer;
        if(weapons.PreviewWeaponCode(scene,actor,weaponId) is not string code||getAmmo.Invoke(actor,new[]{code}) is not object ammo||parameters.Read(ammo) is not object data)
        {answer["status"]="weapon_unavailable";return answer;}
        if(!source.TryResolveReportedContact(scene,track,out var vehicle,out var estimate,out _)||!source.IsLivePlotRecord(track,vehicle!)||plotActor.Read(vehicle) is not object target||(bool)destroyed.Read(target)!)
        {answer["status"]="track_unavailable";return answer;}
        bool homeOnEmitter=guidanceType.Read(data)?.ToString()=="AntiRadiationHoming";
        if(!(bool)compatible.Invoke(actor,new[]{code,target,(object)homeOnEmitter})!)
        {answer["status"]="incompatible_target";return answer;}

        // Same engine query and limits as UpdateDisplayedRange, including its unidentified-track
        // masking and the bomb slant-to-horizontal conversion. Never export the true target pose.
        var result=getRanges.Invoke(actor,getRangesHasRangeOnly
            ? new object?[]{target,ammo,false,false,true,null,false}
            : new object?[]{target,ammo,false,false,true,null})!;
        float travel=Read(kinematic,result),guidance=Read(sensor,result),sight=Read(terrain,result),withoutScreen=Read(unscreened,result);
        var origin=position.Read(transform.Read(actor))!;var destination=position.Read(transform.Read(target))!;
        float dy=Read(y,origin)-Read(y,destination);
        if(withoutScreen>guidance&&!(bool)identifiedValue.Read(identified.Read(vehicle))!)
        {
            float dx=Read(x,origin)-Read(x,destination),dz=Read(z,origin)-Read(z,destination);
            if(Math.Sqrt(dx*dx+dy*dy+dz*dz)>withoutScreen)guidance=withoutScreen;
        }
        if(ammoType.Read(data)?.ToString()=="Bomb")guidance=(float)slantToHorizontal.Invoke(null,new object[]{guidance,dy})!;
        float far=Math.Min(travel,Math.Min(guidance,sight)),near=Read(minimum,launchRanges.Read(data)!);
        if(float.IsNaN(far)||float.IsInfinity(far)||far==float.MaxValue||float.IsNaN(near)||float.IsInfinity(near))return answer;
        answer["status"]="ok";answer["scene_generation"]=scene;answer["observed_simulation_s"]=source.CurrentSimulationSeconds;
        answer["min_range_nmi"]=Nmi(near);answer["max_range_nmi"]=Nmi(far);
        answer["limiting_factor"]=far==travel?"weapon_travel":far==guidance?"sensor_or_guidance":"terrain";
        answer["estimated_contact_distance_nmi"]=Math.Round(Distance(source.Point(geoPosition.Read(actor)),estimate!),2);
        return answer;
    }

    private static double Nmi(float unity)=>Math.Round(Math.Max(0,unity)/UnityPerNmi,2);
    private static double Distance(GeoPoint a,GeoPoint b)
    {
        const double rad=Math.PI/180;
        double p=Math.Sin((b.LatitudeDegrees-a.LatitudeDegrees)*rad/2),q=Math.Sin((b.LongitudeDegrees-a.LongitudeDegrees)*rad/2);
        return 2*3440.065*Math.Asin(Math.Sqrt(Math.Min(1,p*p+Math.Cos(a.LatitudeDegrees*rad)*Math.Cos(b.LatitudeDegrees*rad)*q*q)));
    }
}
