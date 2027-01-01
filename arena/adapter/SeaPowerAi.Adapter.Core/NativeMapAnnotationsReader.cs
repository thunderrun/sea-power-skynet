using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.Linq.Expressions;
using System.Reflection;
using System.Text;
using SeaPowerAi.Contracts;
using Member = SeaPowerAi.Adapter.Core.NativePlayerObservationSource.Member;

namespace SeaPowerAi.Adapter.Core;

/// <summary>
/// Reads controlled-side native map annotations (authored in-mission INI symbols/zones,
/// runtime OnMapPoints, and controlled-side Taskforce patrol zones) without UI objects
/// or cross-side leakage. The observation source owns threading and scene lifetime.
/// </summary>
public sealed class NativeMapAnnotationsReader
{
    private static readonly char[] VisibilitySeparators={',',';','|',' '};
    private static readonly string[] EnglishOnly={"en"};
    private readonly bool opposing;
    private readonly Func<bool,bool> managerExists,sceneExists,languageExists;
    private readonly MethodInfo readText;
    private readonly Func<object,object?>? getPatrolPoints;
    private readonly Member managerInstance,sceneInstance,missionIni,playerSideName,languageInstance,language,latitude,longitude;
    private readonly Member? enemySideName,mapPoints,pointPosition,pointLabel,pointVisible;
    private readonly Member? taskforcePatrolZones,zoneId,zoneName,zoneType,zoneCenter,zoneAltitude,zoneAttached;
    private readonly Member? sceneMapContent,mcContent,mcLegacySections,mcSymbols,mcZones,
        mcSymId,mcSymKind,mcSymLabelKey,mcSymSide,mcSymViews,mcSymGeometry,mcSymStyle,
        mcZoneId,mcZoneType,mcZoneSide,mcZoneLabelKey,mcZoneNameKey,mcZoneViews,mcZoneGeometry,mcZoneStyle,
        mcGeoShape,mcGeoCentre,mcGeoRadius,mcGeoRadiusX,mcGeoRadiusY,mcGeoWidth,mcGeoHeight,mcGeoBearing,mcGeoPoints,mcGeoCurvePoints,
        mcPointLat,mcPointLon,mcStyleColor;
    private readonly MethodInfo? mcText;
    private object? cachedIni,cachedMapContent;
    private string? cachedLanguage,cachedSide;
    private MapAnnotation[] cachedAuthored=Array.Empty<MapAnnotation>();
    private MapAnnotations? cachedStaticResult;

    public NativeMapAnnotationsReader(Assembly game,bool opposing=false,bool strictBindings=false)
    {
        this.opposing=opposing;
        Type manager=game.GetType("SeaPower.MissionManager",true)!;
        (managerExists,managerInstance)=Singleton(game,manager);
        Type creator=game.GetType("SeaPower.SceneCreator",true)!,languages=game.GetType("SeaPower.LanguageResourceHandler",true)!;
        (sceneExists,sceneInstance)=Singleton(game,creator);
        (languageExists,languageInstance)=Singleton(game,languages);
        missionIni=Bind(creator,"MissionIni");
        playerSideName=Bind(creator,"PlayerSideName");
        enemySideName=OptionalBind(creator,"EnemySideName");
        language=Bind(languages,"Language");
        readText=missionIni.ValueType.GetMethod("readValue",new[]{typeof(string),typeof(string),typeof(string),typeof(bool)})
            ?? throw new MissingMethodException("native_map_annotation_ini_accessor");
        Type geo=game.GetType("SeaPower.GeoPosition",true)!;
        latitude=Bind(geo,"Latitude");
        longitude=Bind(geo,"Longitude");

        mapPoints=OptionalBind(manager,"OnMapPoints");
        if(mapPoints!=null && game.GetType("SeapowerUI.OnMapPointViewModel",false) is Type pointVm)
        {
            pointPosition=OptionalBind(pointVm,"Position");
            pointLabel=OptionalBind(pointVm,"Label");
            pointVisible=OptionalBind(pointVm,"Visible");
        }

        if(game.GetType("SeaPower.Taskforce",false) is Type taskforce)
            taskforcePatrolZones=OptionalBind(taskforce,"_patrolZones");
        if(taskforcePatrolZones!=null && game.GetType("SeaPower.PatrolZone",false) is Type patrol)
        {
            zoneId=OptionalBind(patrol,"_zoneID");
            zoneName=OptionalBind(patrol,"_zoneName");
            zoneType=OptionalBind(patrol,"_zoneType");
            zoneCenter=OptionalBind(patrol,"CenterPosition");
            zoneAltitude=OptionalBind(patrol,"_patrolAltitudeFeet");
            zoneAttached=OptionalBind(patrol,"IsAttachedToUnit");
            var getPatrolMethod=patrol.GetMethod("GetAbsoluteAreaPoints",BindingFlags.Public|BindingFlags.NonPublic|BindingFlags.Instance,null,Type.EmptyTypes,null);
            if(getPatrolMethod!=null)
            {
                var p=Expression.Parameter(typeof(object),"z");
                getPatrolPoints=Expression.Lambda<Func<object,object?>>(
                    Expression.Convert(Expression.Call(Expression.Convert(p,patrol),getPatrolMethod),typeof(object)),p).Compile();
            }
        }

        sceneMapContent=OptionalBind(creator,"MapContent");
        if(sceneMapContent!=null)
        {
            Type mcResultType=sceneMapContent.ValueType;
            mcContent=OptionalBind(mcResultType,"MapContent");
            mcLegacySections=OptionalBind(mcResultType,"LegacySections");
            mcText=mcResultType.GetMethod("Text",BindingFlags.Public|BindingFlags.NonPublic|BindingFlags.Instance,null,new[]{missionIni.ValueType,typeof(string),typeof(string)},null);
            if(mcContent!=null)
            {
                mcSymbols=OptionalBind(mcContent.ValueType,"Symbols");
                mcZones=OptionalBind(mcContent.ValueType,"Zones");
            }
            if(game.GetType("Seapower.MapContent.MapSymbol",false) is Type symType)
            {
                mcSymId=OptionalBind(symType,"Id");mcSymKind=OptionalBind(symType,"Kind");
                mcSymLabelKey=OptionalBind(symType,"LabelKey");mcSymSide=OptionalBind(symType,"UnitSide");
                mcSymViews=OptionalBind(symType,"Views");mcSymGeometry=OptionalBind(symType,"Geometry");mcSymStyle=OptionalBind(symType,"Style");
            }
            if(game.GetType("Seapower.MapContent.MapZone",false) is Type znType)
            {
                mcZoneId=OptionalBind(znType,"Id");mcZoneType=OptionalBind(znType,"Type");mcZoneSide=OptionalBind(znType,"Side");
                mcZoneLabelKey=OptionalBind(znType,"LabelKey");mcZoneNameKey=OptionalBind(znType,"NameKey");
                mcZoneViews=OptionalBind(znType,"Views");mcZoneGeometry=OptionalBind(znType,"Geometry");mcZoneStyle=OptionalBind(znType,"Style");
            }
            if(game.GetType("Seapower.MapContent.MapGeometry",false) is Type geoType)
            {
                mcGeoShape=OptionalBind(geoType,"Shape");mcGeoCentre=OptionalBind(geoType,"Centre");
                mcGeoRadius=OptionalBind(geoType,"RadiusNm");mcGeoRadiusX=OptionalBind(geoType,"RadiusXNm");mcGeoRadiusY=OptionalBind(geoType,"RadiusYNm");
                mcGeoWidth=OptionalBind(geoType,"WidthNm");mcGeoHeight=OptionalBind(geoType,"HeightNm");mcGeoBearing=OptionalBind(geoType,"BearingDeg");
                mcGeoPoints=OptionalBind(geoType,"Points");mcGeoCurvePoints=OptionalBind(geoType,"CurvePoints");
            }
            if(game.GetType("Seapower.MapContent.MapGeoPoint",false) is Type ptType)
            {
                mcPointLat=OptionalBind(ptType,"Latitude");mcPointLon=OptionalBind(ptType,"Longitude");
            }
            if(game.GetType("Seapower.MapContent.MapStyle",false) is Type styleType)
                mcStyleColor=OptionalBind(styleType,"Color");
        }

        if(strictBindings && (enemySideName==null || mapPoints==null || pointPosition==null || pointLabel==null || pointVisible==null ||
            taskforcePatrolZones==null || zoneId==null || zoneName==null || zoneType==null || zoneCenter==null ||
            zoneAltitude==null || zoneAttached==null || getPatrolPoints==null ||
            (sceneMapContent!=null && (mcContent==null || mcLegacySections==null || mcText==null || mcSymbols==null || mcZones==null ||
                mcSymId==null || mcSymKind==null || mcSymLabelKey==null || mcSymSide==null || mcSymViews==null || mcSymGeometry==null || mcSymStyle==null ||
                mcZoneId==null || mcZoneType==null || mcZoneSide==null || mcZoneLabelKey==null || mcZoneNameKey==null || mcZoneViews==null || mcZoneGeometry==null || mcZoneStyle==null ||
                mcGeoShape==null || mcGeoCentre==null || mcGeoRadius==null || mcGeoRadiusX==null || mcGeoRadiusY==null || mcGeoWidth==null || mcGeoHeight==null || mcGeoBearing==null || mcGeoPoints==null || mcGeoCurvePoints==null ||
                mcPointLat==null || mcPointLon==null || mcStyleColor==null))))
            throw new MissingMemberException("native_map_annotations_bindings");
    }

    private static (Func<bool,bool>,Member) Singleton(Assembly game,Type type)
    {
        Type singleton=game.GetType("SeaPower.Singleton`1",true)!.MakeGenericType(type);
        var existsMethod=singleton.GetMethod("InstanceExists",BindingFlags.Static|BindingFlags.Public|BindingFlags.NonPublic,null,new[]{typeof(bool)},null)
            ?? throw new MissingMethodException("native_map_annotation_singleton_guard");
        var flag=Expression.Parameter(typeof(bool),"flag");
        var compiled=Expression.Lambda<Func<bool,bool>>(Expression.Call(existsMethod,flag),flag).Compile();
        return (compiled,Bind(singleton,"Instance"));
    }

    private static Member Bind(Type type,string name)=>NativePlayerObservationSource.Bind(type,name);
    private static Member? OptionalBind(Type type,string name)
    {
        try{return NativePlayerObservationSource.Bind(type,name);}
        catch(MissingMemberException){return null;}
    }

    public void Reset()
    {
        cachedIni=null;cachedMapContent=null;cachedLanguage=null;cachedSide=null;
        cachedAuthored=Array.Empty<MapAnnotation>();
        cachedStaticResult=null;
    }

    public MapAnnotations Capture(object? currentTaskforce)
    {
        try
        {
            var authored=CaptureAuthored();
            var dynamic=CaptureDynamic(currentTaskforce,authored.Length);
            if(dynamic==null || dynamic.Count==0)
            {
                cachedStaticResult??=new MapAnnotations {Known=true,ReasonCode="native_side_map_annotations",Entries=authored};
                return cachedStaticResult;
            }
            var combined=new List<MapAnnotation>(Math.Min(MapAnnotation.MaximumEntries,authored.Length+dynamic.Count));
            var usedIds=new HashSet<string>(StringComparer.Ordinal);
            foreach(var item in authored)
            {
                if(combined.Count>=MapAnnotation.MaximumEntries) break;
                if(usedIds.Add(item.AnnotationId)) combined.Add(item);
            }
            foreach(var item in dynamic)
            {
                if(combined.Count>=MapAnnotation.MaximumEntries) break;
                if(usedIds.Add(item.AnnotationId)) combined.Add(item);
            }
            return new MapAnnotations {Known=true,ReasonCode="native_side_map_annotations",Entries=combined.ToArray()};
        }
        catch(Exception ex) when (ex is not OutOfMemoryException)
        {
            return new MapAnnotations {Known=false,ReasonCode="map_annotations_unavailable"};
        }
    }

    private MapAnnotation[] CaptureAuthored()
    {
        if(!sceneExists(false)) return Array.Empty<MapAnnotation>();
        object? creator=sceneInstance.Read();
        object? ini=creator==null ? null : missionIni.Read(creator);
        if(ini==null) return Array.Empty<MapAnnotation>();
        if(opposing && enemySideName==null) return Array.Empty<MapAnnotation>();
        string? side=(opposing ? enemySideName!.Read(creator) : playerSideName.Read(creator)) as string;
        if(string.IsNullOrWhiteSpace(side)) return Array.Empty<MapAnnotation>();
        string selectedLang=languageExists(false) ? language.Read(languageInstance.Read()) as string ?? "en" : "en";
        object? mcResult=sceneMapContent?.Read(creator);
        if(ReferenceEquals(ini,cachedIni) && ReferenceEquals(mcResult,cachedMapContent) && selectedLang==cachedLanguage && side==cachedSide) return cachedAuthored;

        cachedIni=ini;cachedMapContent=mcResult;cachedLanguage=selectedLang;cachedSide=side;cachedStaticResult=null;
        var entries=new List<MapAnnotation>();
        var usedIds=new HashSet<string>(StringComparer.Ordinal);
        // On 261216+, LegacyMapContent.Migrate populates SceneCreator.MapContent for legacy missions too,
        // but drops per-symbol Side= visibility on non-UnitIcon symbols. Use the legacy INI reader directly
        // whenever LegacySections is populated (or MapContent is absent), and read v2 MapContent exclusively
        // without falling back to legacy INI when MapContent is authoritative.
        bool hasLegacyMigration=mcResult!=null && HasLegacySections(mcResult);
        if(mcResult!=null && !hasLegacyMigration && mcContent!=null && mcContent.Read(mcResult) is object content)
        {
            ReadMapContent(mcResult,content,ini,selectedLang,side!,entries,usedIds);
        }
        else
        {
            ReadAuthoredCollection(ini,selectedLang,side!,"MapSymbols","NumberOfSymbols","Symbol",isZone:false,entries,usedIds);
            ReadAuthoredCollection(ini,selectedLang,side!,"Zones","NumberOfZones","Zone",isZone:true,entries,usedIds);
        }
        cachedAuthored=entries.ToArray();
        return cachedAuthored;
    }

    private bool HasLegacySections(object mcResult)
    {
        if(mcLegacySections?.Read(mcResult) is not IEnumerable sections) return false;
        foreach(object? _ in sections) return true;
        return false;
    }

    private void ReadMapContent(object mcResult,object content,object ini,string lang,string controlledSide,
        List<MapAnnotation> entries,HashSet<string> usedIds)
    {
        if(mcSymbols?.Read(content) is IList symbols)
        {
            for(int i=0;i<symbols.Count && entries.Count<MapAnnotation.MaximumEntries;i++)
            {
                if(symbols[i] is not object sym) continue;
                var item=ReadMapContentItem(mcResult,ini,lang,controlledSide,sym,isZone:false,entries.Count+1);
                if(item!=null && usedIds.Add(item.AnnotationId)) entries.Add(item);
            }
        }
        if(mcZones?.Read(content) is IList zones)
        {
            for(int i=0;i<zones.Count && entries.Count<MapAnnotation.MaximumEntries;i++)
            {
                if(zones[i] is not object zn) continue;
                var item=ReadMapContentItem(mcResult,ini,lang,controlledSide,zn,isZone:true,entries.Count+1);
                if(item!=null && usedIds.Add(item.AnnotationId)) entries.Add(item);
            }
        }
    }

    private MapAnnotation? ReadMapContentItem(object mcResult,object ini,string lang,string controlledSide,object item,bool isZone,int index)
    {
        object? viewsVal=(isZone ? mcZoneViews : mcSymViews)?.Read(item);
        if(viewsVal==null || (Convert.ToInt32(viewsVal,CultureInfo.InvariantCulture)&1)==0) return null;
        string? rawSide=(isZone ? mcZoneSide : mcSymSide)?.Read(item) as string;
        if(!VisibleForControlledSide(rawSide,controlledSide,isZone,opposing)) return null;

        object? geometry=(isZone ? mcZoneGeometry : mcSymGeometry)?.Read(item);
        if(geometry==null) return null;
        string rawKind=(isZone ? mcGeoShape?.Read(geometry) : mcSymKind?.Read(item))?.ToString() ?? "";
        string? kind=MapKind(rawKind);
        if(kind==null) return null;

        GeoPoint? center=ReadMapGeoPoint(mcGeoCentre?.Read(geometry));
        GeoPoint[]? points=ReadMapGeoPoints(mcGeoPoints?.Read(geometry)) ?? ReadMapGeoPoints(mcGeoCurvePoints?.Read(geometry));
        if(center==null && (points==null || points.Length==0)) return null;

        string? labelKey=(isZone ? mcZoneLabelKey : mcSymLabelKey)?.Read(item) as string;
        string? nameKey=isZone ? mcZoneNameKey?.Read(item) as string : null;
        string? label=ResolveMapContentText(mcResult,ini,lang,labelKey) ?? ResolveMapContentText(mcResult,ini,lang,nameKey);
        object? style=(isZone ? mcZoneStyle : mcSymStyle)?.Read(item);
        string? color=style!=null ? CleanColor(mcStyleColor?.Read(style)?.ToString()) : null;
        string? zt=isZone ? CleanText(mcZoneType?.Read(item)?.ToString()) : null;
        string rawId=(isZone ? mcZoneId : mcSymId)?.Read(item) as string ?? index.ToString(CultureInfo.InvariantCulture);

        return new MapAnnotation
        {
            AnnotationId=CleanId((isZone ? "zone-" : "sym-")+rawId,index),
            Kind=kind,
            Source=isZone ? "authored_zone" : "authored_symbol",
            Label=label,
            Color=color,
            ZoneType=zt,
            Center=center,
            RadiusNauticalMiles=PositiveNumber(mcGeoRadius?.Read(geometry)),
            RadiusXNauticalMiles=PositiveNumber(mcGeoRadiusX?.Read(geometry)),
            RadiusZNauticalMiles=PositiveNumber(mcGeoRadiusY?.Read(geometry)),
            WidthNauticalMiles=PositiveNumber(mcGeoWidth?.Read(geometry)),
            HeightNauticalMiles=PositiveNumber(mcGeoHeight?.Read(geometry)),
            BearingDegrees=FiniteNumber(mcGeoBearing?.Read(geometry)),
            Points=points,
        };
    }

    private string? ResolveMapContentText(object mcResult,object ini,string lang,string? key)
    {
        if(string.IsNullOrWhiteSpace(key)) return null;
        string? resolved=mcText?.Invoke(mcResult,new[]{ini,key!,lang}) as string;
        if(!string.IsNullOrWhiteSpace(resolved)) return CleanText(resolved);
        string? localized=ReadLocalizedKey(ini,lang,key!);
        return string.IsNullOrWhiteSpace(localized) ? null : CleanText(localized);
    }

    private GeoPoint? ReadMapGeoPoint(object? value)
    {
        if(value==null || mcPointLat==null || mcPointLon==null) return null;
        double lat=Convert.ToDouble(mcPointLat.Read(value),CultureInfo.InvariantCulture);
        double lon=Convert.ToDouble(mcPointLon.Read(value),CultureInfo.InvariantCulture);
        if(double.IsNaN(lat) || double.IsInfinity(lat) || double.IsNaN(lon) || double.IsInfinity(lon) || lat<-90 || lat>90 || lon<-180 || lon>180) return null;
        return new GeoPoint {LatitudeDegrees=Math.Round(lat,5),LongitudeDegrees=Math.Round(lon,5)};
    }

    private GeoPoint[]? ReadMapGeoPoints(object? value)
    {
        if(value is not IList list || list.Count==0) return null;
        var pts=new List<GeoPoint>(Math.Min(list.Count,MapAnnotation.MaximumPoints));
        for(int i=0;i<list.Count && pts.Count<MapAnnotation.MaximumPoints;i++)
            if(ReadMapGeoPoint(list[i]) is GeoPoint pt) pts.Add(pt);
        return pts.Count>0 ? pts.ToArray() : null;
    }

    private static double? FiniteNumber(object? value)=>
        NativePlayerObservationSource.FiniteNumber(value) is double v ? Math.Round(v,4) : (double?)null;

    private static double? PositiveNumber(object? value)=>
        FiniteNumber(value) is double v && v>=0 ? v : (double?)null;

    private void ReadAuthoredCollection(object ini,string lang,string controlledSide,string indexSection,string countKey,string itemPrefix,bool isZone,
        List<MapAnnotation> entries,HashSet<string> usedIds)
    {
        string? rawCount=Read(ini,indexSection,countKey);
        if(!int.TryParse(rawCount,NumberStyles.Integer,CultureInfo.InvariantCulture,out int count) || count<=0) return;
        int limit=Math.Min(count,MapAnnotation.MaximumEntries);
        for(int i=1;i<=limit && entries.Count<MapAnnotation.MaximumEntries;i++)
        {
            string? section=Read(ini,indexSection,itemPrefix+i.ToString(CultureInfo.InvariantCulture));
            if(string.IsNullOrWhiteSpace(section)) continue;
            var item=ReadAuthoredSection(ini,lang,controlledSide,section!.Trim(),isZone,entries.Count+1);
            if(item!=null && usedIds.Add(item.AnnotationId)) entries.Add(item);
        }
    }

    private MapAnnotation? ReadAuthoredSection(object ini,string lang,string controlledSide,string section,bool isZone,int index)
    {
        string? visibleIn=Read(ini,section,"VisibleIn");
        if(!HasMissionVisibility(visibleIn)) return null;
        string? side=Read(ini,section,"Side");
        if(!VisibleForControlledSide(side,controlledSide,isZone,opposing)) return null;

        string rawKind=(isZone ? Read(ini,section,"Shape") : Read(ini,section,"Kind"))?.Trim() ?? "";
        string? kind=MapKind(rawKind);
        if(kind==null) return null;

        GeoPoint? center=ParseGeoPoint(Read(ini,section,"GeoPoint"));
        GeoPoint[]? points=ParseGeoPoints(ini,section);
        if(center==null && (points==null || points.Length==0)) return null;

        double? radius=ParsePositive(Read(ini,section,"RadiusNm"));
        double? radiusX=ParsePositive(Read(ini,section,"RadiusXNm"));
        double? radiusZ=ParsePositive(Read(ini,section,"RadiusZNm"));
        double? width=ParsePositive(Read(ini,section,"WidthNm"));
        double? height=ParsePositive(Read(ini,section,"HeightNm"));
        double? bearing=ParseFinite(Read(ini,section,"Bearing"));
        string? label=ResolveLabel(ini,lang,section);
        string? color=CleanColor(Read(ini,section,"BorderColor") ?? Read(ini,section,"Color"));
        string? zoneType=isZone ? CleanText(Read(ini,section,"Type")) : null;

        string id=CleanId((isZone ? "zone-" : "sym-")+section,index);
        return new MapAnnotation
        {
            AnnotationId=id,
            Kind=kind,
            Source=isZone ? "authored_zone" : "authored_symbol",
            Label=label,
            Color=color,
            ZoneType=zoneType,
            Center=center,
            RadiusNauticalMiles=radius,
            RadiusXNauticalMiles=radiusX,
            RadiusZNauticalMiles=radiusZ,
            WidthNauticalMiles=width,
            HeightNauticalMiles=height,
            BearingDegrees=bearing,
            Points=points,
        };
    }

    private List<MapAnnotation>? CaptureDynamic(object? currentTaskforce,int authoredCount)
    {
        List<MapAnnotation>? list=null;
        int budget=MapAnnotation.MaximumEntries-authoredCount;
        if(budget<=0) return null;

        if(!opposing && mapPoints!=null && pointPosition!=null && pointVisible!=null && managerExists(false))
        {
            if(mapPoints.Read(managerInstance.Read()) is IList rows && rows.Count>0)
            {
                int index=0;
                foreach(object? row in rows)
                {
                    if(list!=null && list.Count>=budget) break;
                    if(row==null) continue;
                    try
                    {
                        if(!(bool)pointVisible.Read(row)!) continue;
                        var pos=ReadGeo(pointPosition.Read(row));
                        if(pos==null) continue;
                        string? lbl=pointLabel!=null ? CleanText(pointLabel.Read(row) as string) : null;
                        list??=new List<MapAnnotation>();
                        list.Add(new MapAnnotation
                        {
                            AnnotationId="pt-"+(++index).ToString(CultureInfo.InvariantCulture),
                            Kind="point",
                            Source="map_point",
                            Label=lbl,
                            Center=pos,
                        });
                    }
                    catch(Exception ex) when (ex is not OutOfMemoryException) { }
                }
            }
        }

        if(currentTaskforce!=null && taskforcePatrolZones!=null && zoneCenter!=null)
        {
            if(taskforcePatrolZones.Read(currentTaskforce) is IList zones && zones.Count>0)
            {
                int index=0;
                foreach(object? z in zones)
                {
                    if(list!=null && list.Count>=budget) break;
                    if(z==null) continue;
                    try
                    {
                        var center=ReadGeo(zoneCenter.Read(z));
                        GeoPoint[]? poly=ReadPatrolPolygon(z);
                        if(center==null && (poly==null || poly.Length==0)) continue;
                        int num=++index;
                        string? rawId=zoneId?.Read(z) as string;
                        string? lbl=CleanText(zoneName?.Read(z) as string);
                        string? zt=CleanText(zoneType?.Read(z)?.ToString());
                        double? alt=zoneAltitude?.Read(z) is float f && !float.IsNaN(f) && !float.IsInfinity(f) && f>=0 ? Math.Round((double)f,1) : (double?)null;
                        bool moving=zoneAttached?.Read(z) is bool b && b;
                        list??=new List<MapAnnotation>();
                        list.Add(new MapAnnotation
                        {
                            AnnotationId=CleanId(string.IsNullOrWhiteSpace(rawId) ? "pz-"+num.ToString(CultureInfo.InvariantCulture) : "pz-"+rawId!,num),
                            Kind="patrol_zone",
                            Source="patrol_zone",
                            Label=lbl,
                            ZoneType=zt,
                            Center=center,
                            Points=poly,
                            AltitudeFeet=alt,
                            Moving=moving,
                        });
                    }
                    catch(Exception ex) when (ex is not OutOfMemoryException) { }
                }
            }
        }

        return list;
    }

    private GeoPoint[]? ReadPatrolPolygon(object zone)
    {
        if(getPatrolPoints==null) return null;
        if(getPatrolPoints(zone) is not IList pts || pts.Count==0) return null;
        var result=new List<GeoPoint>(Math.Min(pts.Count,MapAnnotation.MaximumPoints));
        foreach(object? item in pts)
        {
            if(result.Count>=MapAnnotation.MaximumPoints) break;
            var p=ReadGeo(item);
            if(p!=null) result.Add(p);
        }
        return result.Count>0 ? result.ToArray() : null;
    }

    private GeoPoint? ReadGeo(object? value)
    {
        if(value==null) return null;
        double lat=Convert.ToDouble(latitude.Read(value),CultureInfo.InvariantCulture);
        double lon=Convert.ToDouble(longitude.Read(value),CultureInfo.InvariantCulture);
        if(double.IsNaN(lat) || double.IsInfinity(lat) || double.IsNaN(lon) || double.IsInfinity(lon) || lat<-90 || lat>90 || lon<-180 || lon>180) return null;
        return new GeoPoint {LatitudeDegrees=Math.Round(lat,5),LongitudeDegrees=Math.Round(lon,5)};
    }

    private string? Read(object ini,string section,string key)
    {
        string? raw=readText.Invoke(ini,new object[]{section,key,"",false}) as string;
        return string.IsNullOrWhiteSpace(raw) ? null : raw!.Trim();
    }

    private string? ResolveLabel(object ini,string lang,string section)
    {
        string? key=Read(ini,section,"LabelKey") ?? Read(ini,section,"NameKey");
        if(!string.IsNullOrWhiteSpace(key))
        {
            string? value=ReadLocalizedKey(ini,lang,key!);
            if(value!=null) return CleanText(value);
        }
        return CleanText(Read(ini,section,"Label") ?? Read(ini,section,"Name"));
    }

    private string? ReadLocalizedKey(object ini,string lang,string key)
    {
        foreach(string l in lang=="en" ? EnglishOnly : new[]{lang,"en"})
        {
            string? direct=Read(ini,"Language_"+l,key);
            if(direct!=null) return direct;
            string? suffixed=Read(ini,"Language_"+l,key+"_"+l);
            if(suffixed!=null) return suffixed;
        }
        return null;
    }

    private GeoPoint[]? ParseGeoPoints(object ini,string section)
    {
        string? rawCount=Read(ini,section,"NumberOfGeoPoints");
        if(!int.TryParse(rawCount,NumberStyles.Integer,CultureInfo.InvariantCulture,out int count) || count<=0) return null;
        int limit=Math.Min(count,MapAnnotation.MaximumPoints);
        var pts=new List<GeoPoint>(limit);
        for(int i=1;i<=limit;i++)
        {
            var pt=ParseGeoPoint(Read(ini,section,"GeoPoint"+i.ToString(CultureInfo.InvariantCulture)));
            if(pt!=null) pts.Add(pt);
        }
        return pts.Count>0 ? pts.ToArray() : null;
    }

    private static bool HasMissionVisibility(string? value)
    {
        if(string.IsNullOrWhiteSpace(value)) return false;
        foreach(string part in value!.Split(VisibilitySeparators,StringSplitOptions.RemoveEmptyEntries))
            if(string.Equals(part.Trim(),"Mission",StringComparison.OrdinalIgnoreCase)) return true;
        return false;
    }

    internal static bool SideMatches(string? rawSide,string controlledSide)
    {
        if(string.IsNullOrWhiteSpace(rawSide)) return false;
        string s=rawSide!.Trim();
        if(string.Equals(s,"Both",StringComparison.OrdinalIgnoreCase) || string.Equals(s,"All",StringComparison.OrdinalIgnoreCase)) return true;
        if(string.Equals(s,"None",StringComparison.OrdinalIgnoreCase)) return false;
        if(string.Equals(s,controlledSide,StringComparison.OrdinalIgnoreCase)) return true;
        if(string.Equals(controlledSide,"Taskforce1",StringComparison.OrdinalIgnoreCase) && string.Equals(s,"Blue",StringComparison.OrdinalIgnoreCase)) return true;
        if(string.Equals(controlledSide,"Taskforce2",StringComparison.OrdinalIgnoreCase) && string.Equals(s,"Red",StringComparison.OrdinalIgnoreCase)) return true;
        return false;
    }

    private static bool VisibleForControlledSide(string? rawSide,string controlledSide,bool isZone,bool opposing)
    {
        if(string.IsNullOrWhiteSpace(rawSide)) return !isZone;
        string s=rawSide!.Trim();
        if(!isZone && string.Equals(s,"Neutral",StringComparison.OrdinalIgnoreCase)) return true;
        if(!isZone && !opposing && string.Equals(s,"Friendly",StringComparison.OrdinalIgnoreCase)) return true;
        return SideMatches(s,controlledSide);
    }

    private static string? MapKind(string raw)
    {
        if(string.Equals(raw,"Label",StringComparison.OrdinalIgnoreCase)) return "label";
        if(string.Equals(raw,"Circle",StringComparison.OrdinalIgnoreCase)) return "circle";
        if(string.Equals(raw,"Oval",StringComparison.OrdinalIgnoreCase)) return "oval";
        if(string.Equals(raw,"Rectangle",StringComparison.OrdinalIgnoreCase) || string.Equals(raw,"Square",StringComparison.OrdinalIgnoreCase)) return "rectangle";
        if(string.Equals(raw,"Polygon",StringComparison.OrdinalIgnoreCase)) return "polygon";
        if(string.Equals(raw,"Line",StringComparison.OrdinalIgnoreCase) || string.Equals(raw,"Polyline",StringComparison.OrdinalIgnoreCase)) return "line";
        return null;
    }

    private static GeoPoint? ParseGeoPoint(string? raw)
    {
        if(string.IsNullOrWhiteSpace(raw)) return null;
        string[] parts=raw!.Split(',');
        if(parts.Length<2) return null;
        if(!double.TryParse(parts[0].Trim(),NumberStyles.Float,CultureInfo.InvariantCulture,out double lat) ||
           !double.TryParse(parts[1].Trim(),NumberStyles.Float,CultureInfo.InvariantCulture,out double lon)) return null;
        if(double.IsNaN(lat) || double.IsInfinity(lat) || double.IsNaN(lon) || double.IsInfinity(lon) || lat<-90 || lat>90 || lon<-180 || lon>180) return null;
        return new GeoPoint {LatitudeDegrees=Math.Round(lat,5),LongitudeDegrees=Math.Round(lon,5)};
    }

    private static double? ParseFinite(string? raw)=>
        raw!=null && double.TryParse(raw,NumberStyles.Float,CultureInfo.InvariantCulture,out double v) && !double.IsNaN(v) && !double.IsInfinity(v)
            ? Math.Round(v,4) : (double?)null;

    private static double? ParsePositive(string? raw)=>
        ParseFinite(raw) is double v && v>=0 ? v : (double?)null;

    private static string? CleanColor(string? raw)
    {
        if(string.IsNullOrWhiteSpace(raw)) return null;
        var sb=new StringBuilder();
        foreach(char ch in raw!.Trim().ToLowerInvariant())
            if((ch>='a' && ch<='z') || (ch>='0' && ch<='9') || ch=='-' || ch=='_') sb.Append(ch);
        if(sb.Length==0 || sb.Length>32) return null;
        string token=sb.ToString();
        return token=="default" ? null : token;
    }

    private static string? CleanText(string? raw)
    {
        if(string.IsNullOrWhiteSpace(raw)) return null;
        string normalized=raw!.Replace("\\n"," ").Replace('\r',' ').Replace('\n',' ');
        var sb=new StringBuilder(Math.Min(normalized.Length,120));
        for(int i=0;i<normalized.Length;i++)
        {
            char ch=normalized[i];
            if(char.IsControl(ch)) continue;
            if(char.IsHighSurrogate(ch))
            {
                if(i+1>=normalized.Length || !char.IsLowSurrogate(normalized[i+1])) continue;
                if(sb.Length+2>120) break;
                sb.Append(ch);sb.Append(normalized[++i]);
                continue;
            }
            if(char.IsLowSurrogate(ch)) continue;
            if(sb.Length>=120) break;
            sb.Append(ch);
        }
        string text=sb.ToString().Trim();
        return text.Length==0 ? null : text;
    }

    private static string CleanId(string raw,int fallback)
    {
        var sb=new StringBuilder(Math.Min(raw.Length,64));
        foreach(char ch in raw)
        {
            if((ch>='a' && ch<='z') || (ch>='A' && ch<='Z') || (ch>='0' && ch<='9') || ch=='-' || ch=='_' || ch=='.') sb.Append(ch);
            else if(sb.Length>0 && sb[sb.Length-1]!='-') sb.Append('-');
            if(sb.Length>=64) break;
        }
        string token=sb.ToString().Trim('-');
        return token.Length>0 ? token : "ann-"+fallback.ToString(CultureInfo.InvariantCulture);
    }
}
