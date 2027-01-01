using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Reflection;
using SeaPowerAi.Contracts;
using Member = SeaPowerAi.Adapter.Core.NativePlayerObservationSource.Member;

namespace SeaPowerAi.Adapter.Core;

internal sealed class NativeRouteTerrain
{
    private const double UnityPerNmi=27.559496;
    private const double Step = 0.2 * UnityPerNmi;
    private const double LookaheadNmi=10;
    private const int MaxIntervals = 64;
    private readonly NativePlayerObservationSource source;
    private readonly Member position, velocity, x, z;
    private readonly ConstructorInfo vector, fromUnity, geographic;
    private readonly MethodInfo toUnity, getHeight, terrainExists;
    private readonly Dictionary<string,(long Wall,double Simulation,CourseTerrain Report)> courseReports=new Dictionary<string,(long,double,CourseTerrain)>();
    private int nextShip;

    public NativeRouteTerrain(Assembly game, Type actor, Type geo, NativePlayerObservationSource source)
    {
        this.source=source;
        position=NativePlayerObservationSource.Bind(actor,"_geoPosition");
        velocity=NativePlayerObservationSource.Bind(actor,"_velocityVecInUnity");
        toUnity=geo.GetMethod("ToUnity",Type.EmptyTypes) ?? throw new MissingMethodException("native_route_terrain_to_unity");
        var vectorType=toUnity.ReturnType;
        x=NativePlayerObservationSource.Bind(vectorType,"x");z=NativePlayerObservationSource.Bind(vectorType,"z");
        vector=vectorType.GetConstructor(new[]{typeof(float),typeof(float),typeof(float)}) ?? throw new MissingMethodException("native_route_terrain_vector");
        fromUnity=geo.GetConstructor(new[]{vectorType}) ?? throw new MissingMethodException("native_route_terrain_from_unity");
        geographic=geo.GetConstructor(new[]{typeof(double),typeof(double),typeof(double)}) ?? throw new MissingMethodException("native_route_terrain_geographic");
        getHeight=game.GetType("SeaPower.TerrainUtils",true)!.GetMethod("GetHeightAt",new[]{geo,typeof(bool),typeof(bool),typeof(bool)})
            ?? throw new MissingMethodException("native_route_terrain_height");
        terrainExists=game.GetType("SeaPower.TerrainManager",true)!.GetMethod("InstanceExists",BindingFlags.Public|BindingFlags.Static|BindingFlags.FlattenHierarchy,
            null,new[]{typeof(bool)},null) ?? throw new MissingMethodException("native_route_terrain_instance_exists");
    }

    // Do not let GetHeightAt's Singleton.Instance create a terrain manager for a query.
    public bool Available()
    {
        try {return (bool)terrainExists.Invoke(null,new object[]{false})!;}
        catch(TargetInvocationException ex) when(ex.InnerException is not OutOfMemoryException){return false;}
    }
    public object? Position(object actor)=>position.Read(actor);
    private object FromUnity(double east,double north)=>fromUnity.Invoke(new[]{vector.Invoke(new object[]{(float)east,0f,(float)north})});

    public void ProjectCourses(ObservationEnvelope observation,long wallMilliseconds,ISet<string>? coastalShips)
    {
        if(coastalShips==null || coastalShips.Count==0){courseReports.Clear();nextShip=0;return;}
        var moving=new List<OwnUnitObservation>();
        var ids=new HashSet<string>(StringComparer.Ordinal);
        foreach (var unit in observation.OwnUnits)
            if (coastalShips.Contains(unit.ActorId) && unit.Kind==UnitKind.Surface && unit.SpeedKnots is double speed && speed>=.5 && unit.TacticalState?.DamageState!="destroyed")
            {moving.Add(unit);ids.Add(unit.ActorId);}
        foreach (var old in new List<string>(courseReports.Keys)) if(!ids.Contains(old))courseReports.Remove(old);
        if (moving.Count==0)return;
        if(Available())
        {
            var budget=Stopwatch.StartNew();
            // Fair under large rosters, and at most one full scan beyond the soft budget.
            for(int i=0;i<Math.Min(8,moving.Count)&&(i==0||budget.Elapsed.TotalMilliseconds<1);i++)
            {
                nextShip%=moving.Count;var unit=moving[nextShip++];
                var actor=source.ResolveControlledActor(observation.SceneGeneration,unit.ActorId);
                var report=actor==null?new CourseTerrain():Course(actor,observation.SimulationSeconds);
                courseReports[unit.ActorId]=(wallMilliseconds,observation.SimulationSeconds,report);
            }
        }
        else courseReports.Clear();
        foreach(var unit in moving)
        {
            bool fresh=courseReports.TryGetValue(unit.ActorId,out var last)&&wallMilliseconds-last.Wall<=2500&&
                Math.Abs(observation.SimulationSeconds-last.Simulation)*unit.SpeedKnots!.Value/3600<=.25;
            (unit.TacticalState??=new UnitTacticalState()).CourseTerrain=fresh?last.Report:new CourseTerrain();
        }
    }

    private CourseTerrain Course(object actor,double at)
    {
        try
        {
            var start=Position(actor);var direction=velocity.Read(actor);
            if(start==null||direction==null)return new CourseTerrain();
            var dx=(float)x.Read(direction)!;var dz=(float)z.Read(direction)!;
            double length=Math.Sqrt((double)dx*dx+(double)dz*dz);
            if(length<=0||double.IsNaN(length)||double.IsInfinity(length))return new CourseTerrain();
            var a=toUnity.Invoke(start,null);double span=LookaheadNmi*UnityPerNmi/length;
            var end=FromUnity((float)x.Read(a)!+dx*span,(float)z.Read(a)!+dz*span);
            var hit=SampleLeg(start,end,out bool water,out double fraction);
            return hit==null?new CourseTerrain {Status=water?"clear":"unknown"}:
                new CourseTerrain {Status="land_ahead",Intersection=hit,DistanceNauticalMiles=Math.Round(fraction*LookaheadNmi,1),ObservedSimulationSeconds=at};
        }
        catch(Exception ex) when(ex is not OutOfMemoryException && ex.InnerException is not OutOfMemoryException){return new CourseTerrain();}
    }

    public NativeTerrainMap ReadMap(ReferenceRequest request)=>new NativeTerrainMap(request,
        ()=>request.SceneGeneration is long scene && source.IsCurrentTerrainScene(scene) && Available(),
        (lat,lon)=>{var h=Height(geographic.Invoke(new object[]{lat,lon,0d}));return Land(h)?'#':Water(h)?'.':'?';},
        ()=>source.CurrentSimulationSeconds);

    private float Height(object point)
    {
        try {return (float)getHeight.Invoke(null,new[]{point,(object)false,false,false})!;}
        catch (TargetInvocationException ex) when (ex.InnerException is not OutOfMemoryException) {return float.NaN;}
    }

    // Sample the straight chord in the same native projection used by ship steering.
    // This is a rejection heuristic, not a clearance check. Large legs use coarser sampling.
    public GeoPoint? FirstLand(object? start, object end)
    {
        try {return SampleLeg(start,end,out _,out _);}
        catch (TargetInvocationException ex) when (ex.InnerException is not OutOfMemoryException) {return null;}
    }

    private GeoPoint? SampleLeg(object? start, object end,out bool water,out double fraction)
    {
        water=false;fraction=0;
        if (start==null) return Land(Height(end)) ? source.Point(end) : null;
        var a=toUnity.Invoke(start,null);var b=toUnity.Invoke(end,null);
        float ax=(float)x.Read(a)!,az=(float)z.Read(a)!;
        double dx=(float)x.Read(b)!-(double)ax,dz=(float)z.Read(b)!-(double)az;
        double distance=Math.Sqrt(dx*dx+dz*dz);
        if (double.IsNaN(distance) || double.IsInfinity(distance) || distance==0)
            return Land(Height(end)) ? source.Point(end) : null;
        int intervals=(int)Math.Min(MaxIntervals,Math.Ceiling(distance/Step));
        var before=Height(start);water=Water(before);
        if (Land(before)) return source.Point(start);
        object At(double f)=>FromUnity(ax+dx*f,az+dz*f);
        for(int i=1;i<=intervals;i++)
        {
            double hi=(double)i/intervals;
            object hit=i==intervals ? end : At(hi);
            var sample=Height(hit);
            water&=Water(sample);
            if (Land(sample))
            {
                if (Water(before))
                {
                    double lo=(double)(i-1)/intervals;
                    for(int refine=0;refine<6;refine++)
                    {
                        double mid=(lo+hi)/2;object test=At(mid);var height=Height(test);
                        if (Land(height)) {hi=mid;hit=test;}
                        else if (Water(height)) lo=mid;
                        else break;
                    }
                }
                fraction=hi;return source.Point(hit);
            }
            before=sample;
        }
        return null;
    }

    private static bool Land(float height)=>height>0 && height<float.PositiveInfinity;
    // The native raw -10000 sentinel is not a confirmed water sample.
    private static bool Water(float height)=>height<0 && height>-10000f;
}
