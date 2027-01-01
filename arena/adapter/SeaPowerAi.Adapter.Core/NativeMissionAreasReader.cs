using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.Reflection;
using SeaPowerAi.Contracts;
using Member = SeaPowerAi.Adapter.Core.NativePlayerObservationSource.Member;

namespace SeaPowerAi.Adapter.Core;

/// <summary>Native side-area cache, not rendered UI. The observation source owns threading/lifetime.</summary>
public sealed class NativeMissionAreasReader
{
    // The scenario loader multiplies both Condition and Action AreaRadiusNM by this factor.
    private const float WorldUnitsPerNauticalMile=27.559496f;
    private static readonly object[] FalseArg={false};
    private readonly bool opposing;
    private readonly MethodInfo exists;
    private readonly MethodInfo? sceneExists;
    private readonly Member instance,areas,sideKnown,enabled,label,position,latitude,longitude,anchor,completed;
    private readonly Member? radius,areaKey,parentTrigger,triggerConditions,nestedConditions,conditionKey,conditionDisplaySide,
        conditionPosition,conditionPositionHasValue,conditionPositionGeo,conditionAnchor,conditionRadius,conditionLabel,sceneInstance,enemySideName;
    private Dictionary<object,string> ids=new Dictionary<object,string>();
    private readonly List<object> conditionScratch=new List<object>();
    private MissionAreas? previous;
    private long nextId;
    public long Revision {get;private set;}
    public NativeMissionAreasReader(Assembly game,bool includeRadius=true,bool opposing=false,bool strictBindings=false)
    {
        this.opposing=opposing;
        Type manager=game.GetType("SeaPower.MissionManager",true)!,area=game.GetType("SeapowerUI.OnMapAreaViewModel",true)!;
        Type singleton=game.GetType("SeaPower.Singleton`1",true)!.MakeGenericType(manager);
        exists=singleton.GetMethod("InstanceExists",BindingFlags.Static|BindingFlags.Public|BindingFlags.NonPublic,null,new[] {typeof(bool)},null)
            ?? throw new MissingMethodException("native_mission_area_cache");
        instance=Bind(singleton,"Instance");areas=Bind(manager,"OnMapAreas");
        sideKnown=Bind(area,"VisibleForCurrentSide");enabled=Bind(area,"IsEnabled");label=Bind(area,"Label");
        position=Bind(area,"Position");anchor=Bind(area,"PositionAnchor");completed=Bind(area,"Completed");
        if (includeRadius) radius=Bind(area,"Radius");
        latitude=Bind(position.ValueType,"Latitude");longitude=Bind(position.ValueType,"Longitude");
        if (opposing)
        {
            areaKey=OptionalBind(area,"_key");
            parentTrigger=OptionalBind(area,"ParentTrigger");
            if (game.GetType("SeaPower.Trigger",false) is Type trigger)
                triggerConditions=OptionalBind(trigger,"Conditions");
            if (game.GetType("SeaPower.Condition",false) is Type condition)
            {
                nestedConditions=OptionalBind(condition,"Conditions");
                conditionKey=OptionalBind(condition,"_key");
                conditionDisplaySide=OptionalBind(condition,"_conditionAreaDisplaySide");
                conditionPosition=OptionalBind(condition,"_conditionPosition");
                if (conditionPosition!=null)
                {
                    conditionPositionHasValue=OptionalBind(conditionPosition.ValueType,"Item1");
                    conditionPositionGeo=OptionalBind(conditionPosition.ValueType,"Item2");
                }
                conditionAnchor=OptionalBind(condition,"_conditionPositionAnchorObject");
                conditionRadius=OptionalBind(condition,"_conditionAreaRadius");
                conditionLabel=OptionalBind(condition,"_conditionAreaLabel");
            }
            if (game.GetType("SeaPower.SceneCreator",false) is Type creator)
            {
                Type creatorSingleton=game.GetType("SeaPower.Singleton`1",true)!.MakeGenericType(creator);
                sceneExists=creatorSingleton.GetMethod("InstanceExists",BindingFlags.Static|BindingFlags.Public|BindingFlags.NonPublic,null,new[]{typeof(bool)},null);
                sceneInstance=OptionalBind(creatorSingleton,"Instance");
                enemySideName=OptionalBind(creator,"EnemySideName");
            }
            if (strictBindings && (areaKey==null || parentTrigger==null || triggerConditions==null || nestedConditions==null || conditionKey==null ||
                conditionDisplaySide==null || conditionPosition==null || conditionPositionHasValue==null || conditionPositionGeo==null ||
                conditionAnchor==null || conditionRadius==null || conditionLabel==null || sceneExists==null || sceneInstance==null || enemySideName==null))
                throw new MissingMemberException("opposing_mission_areas_bindings");
        }
    }
    private static Member Bind(Type type,string name)=>NativePlayerObservationSource.Bind(type,name);
    private static Member? OptionalBind(Type type,string name)
    {
        try{return NativePlayerObservationSource.Bind(type,name);}
        catch(MissingMemberException){return null;}
    }
    public void Reset() {ids.Clear();previous=null;Revision=0;}
    private bool CollectConditions(IList source,List<object> output,int depth)
    {
        if (depth>8) return false;
        for (int i=0;i<source.Count;i++)
        {
            object? cond=source[i];
            if (cond==null) continue;
            if (output.Count>=128) return false;
            output.Add(cond);
            if (nestedConditions?.Read(cond) is IList children && children.Count>0 && !CollectConditions(children,output,depth+1))
                return false;
        }
        return true;
    }
    private bool MatchesUnkeyedCondition(object row,object cond)
    {
        if (conditionPosition==null || conditionPositionHasValue==null || conditionPositionGeo==null ||
            conditionAnchor==null || conditionLabel==null || (radius!=null && conditionRadius==null))
            return false;
        if (!string.IsNullOrWhiteSpace(conditionKey?.Read(cond) as string)) return false;
        object? posTuple=conditionPosition.Read(cond);
        if (posTuple==null || conditionPositionHasValue.Read(posTuple) is not true) return false;
        object? rowAnchor=anchor.Read(row);
        if (!ReferenceEquals(conditionAnchor.Read(cond),rowAnchor)) return false;
        string rowText=label.Read(row) as string ?? "";
        string condText=conditionLabel.Read(cond) as string ?? "";
        if (!string.Equals(rowText,condText,StringComparison.Ordinal)) return false;
        if (radius!=null && radius.Read(row) is float rowRad && conditionRadius!.Read(cond) is float condRad &&
            Math.Abs(rowRad-condRad)>1e-3f)
            return false;
        // Anchored areas follow a moving object after load, so only compare coordinates for static areas.
        if (rowAnchor==null)
        {
            object? rowPos=position.Read(row);
            object? condPos=conditionPositionGeo.Read(posTuple);
            if (rowPos==null || condPos==null) return false;
            double rowLat=Convert.ToDouble(latitude.Read(rowPos),CultureInfo.InvariantCulture);
            double rowLon=Convert.ToDouble(longitude.Read(rowPos),CultureInfo.InvariantCulture);
            double condLat=Convert.ToDouble(latitude.Read(condPos),CultureInfo.InvariantCulture);
            double condLon=Convert.ToDouble(longitude.Read(condPos),CultureInfo.InvariantCulture);
            if (Math.Abs(rowLat-condLat)>1e-5 || Math.Abs(rowLon-condLon)>1e-5) return false;
        }
        return true;
    }
    private bool VisibleForOpposing(object row,string? controlledSide)
    {
        if (string.IsNullOrWhiteSpace(controlledSide) || areaKey==null || parentTrigger==null || triggerConditions==null || conditionKey==null || conditionDisplaySide==null) return false;
        object? trigger=parentTrigger.Read(row);
        if (trigger==null || triggerConditions.Read(trigger) is not IList rootConditions) return false;
        conditionScratch.Clear();
        if (!CollectConditions(rootConditions,conditionScratch,0)) return false;
        string? key=areaKey.Read(row) as string;
        if (!string.IsNullOrWhiteSpace(key))
        {
            for (int i=0;i<conditionScratch.Count;i++)
            {
                object cond=conditionScratch[i];
                if (!string.Equals(conditionKey.Read(cond) as string,key,StringComparison.Ordinal)) continue;
                string? displaySide=conditionDisplaySide.Read(cond) as string;
                if (string.IsNullOrWhiteSpace(displaySide)) return false;
                return NativeMapAnnotationsReader.SideMatches(displaySide,controlledSide!);
            }
            return false;
        }
        // Sea Power's runtime SceneCreator.ReadCondition does not populate Condition._key (only MissionEditor does).
        // Fall back to matching the condition by its copied area properties, failing closed on zero or conflicting matches.
        bool matched=false;
        for (int i=0;i<conditionScratch.Count;i++)
        {
            object cond=conditionScratch[i];
            if (!MatchesUnkeyedCondition(row,cond)) continue;
            string? displaySide=conditionDisplaySide.Read(cond) as string;
            if (string.IsNullOrWhiteSpace(displaySide) || !NativeMapAnnotationsReader.SideMatches(displaySide,controlledSide!))
                return false;
            matched=true;
        }
        return matched;
    }
    private static bool Same(MissionAreas a,MissionAreas b)
    {
        if (a.Known!=b.Known || a.ReasonCode!=b.ReasonCode || a.Entries.Length!=b.Entries.Length) return false;
        for (int i=0;i<a.Entries.Length;i++)
        {
            var x=a.Entries[i];var y=b.Entries[i];
            if (x.AreaId!=y.AreaId || x.Label!=y.Label || x.RadiusNauticalMiles!=y.RadiusNauticalMiles || x.Moving!=y.Moving || x.Completed!=y.Completed ||
                (!x.Moving && (x.Center.LatitudeDegrees!=y.Center.LatitudeDegrees || x.Center.LongitudeDegrees!=y.Center.LongitudeDegrees))) return false;
        }
        return true;
    }
    private MissionAreas Commit(MissionAreas result)
    {if (previous==null || !Same(previous,result)) Revision++;previous=result;return result;}
    public MissionAreas Capture()
    {
        if (!(bool)exists.Invoke(null,FalseArg)!) return Commit(new MissionAreas {ReasonCode="mission_areas_unavailable"});
        var rows=(IList)areas.Read(instance.Read())!;
        if (rows.Count>64) return Commit(new MissionAreas {ReasonCode="mission_area_limit"});
        string? opposingSide=opposing && sceneExists!=null && sceneInstance!=null && enemySideName!=null && (bool)sceneExists.Invoke(null,FalseArg)!
            ? enemySideName.Read(sceneInstance.Read()) as string : null;
        var entries=new List<MissionArea>();var retained=new Dictionary<object,string>();
        foreach (object row in rows)
        {
            // These are mission-side publication/activation states, not whether the human
            // has a map window open. For player, never follow ParentTrigger or an anchor's true object.
            if (!(bool)enabled.Read(row)!) continue;
            if (opposing ? !VisibleForOpposing(row,opposingSide) : !(bool)sideKnown.Read(row)!) continue;
            if (entries.Count==16) return Commit(new MissionAreas {ReasonCode="mission_area_limit"});
            object center=position.Read(row)!;
            if (!ids.TryGetValue(row,out string id)) id="area-"+(++nextId).ToString(CultureInfo.InvariantCulture);
            string? name=label.Read(row) as string;
            float radiusNmi=radius?.Read(row) is float raw ? raw/WorldUnitsPerNauticalMile : float.NaN;
            retained.Add(row,id);entries.Add(new MissionArea {AreaId=id,Label=string.IsNullOrWhiteSpace(name) ? null : name,
                 Center=new GeoPoint {LatitudeDegrees=Convert.ToDouble(latitude.Read(center),CultureInfo.InvariantCulture),LongitudeDegrees=Convert.ToDouble(longitude.Read(center),CultureInfo.InvariantCulture)},
                 RadiusNauticalMiles=radiusNmi>=0 && !float.IsInfinity(radiusNmi) ? Math.Round(radiusNmi,4) : (double?)null,
                Moving=anchor.Read(row)!=null,Completed=(bool)completed.Read(row)!});
        }
        ids=retained;
        return Commit(new MissionAreas {Known=true,ReasonCode="native_side_area_centers",Entries=entries.ToArray()});
    }
}
