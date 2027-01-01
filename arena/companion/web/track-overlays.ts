import type * as GeoJSON from 'geojson';
import type {Plot,PlotWaypoint,Coord,MapAnnotation} from '../shared/replay.ts';
import {ntdsGlyph} from '../shared/ntds.ts';
import {destinationCoord} from '../shared/ground-motion.ts';

const rad=Math.PI/180;
export const engagementColor='#f0b857';
export const terrainHazardColor='#f08050';
export const missionAreaColor='#9ad6e8';
export const missionAreaCompletedColor='#7a8ea3';
export const patrolZoneColor='#7fd1b9';
export type OverlayLineKind='route'|'rtb'|'bearing'|'uncertainty'|'engage-current'|'engage-planned'|'attack-area'|'terrain-hazard';

const namedAnnotationColors:Record<string,string>={
  blue:'#7cb8f7',
  red:'#eb8883',
  green:'#7fd1b9',
  yellow:'#e9cd71',
  orange:'#f0a060',
  cyan:'#9ad6e8',
  white:'#d8e6f0',
};

export function annotationColor(a:MapAnnotation){
  if(a.kind==='mission_area')return a.completed?missionAreaCompletedColor:missionAreaColor;
  if(a.kind==='patrol_zone')return patrolZoneColor;
  if(a.color&&namedAnnotationColors[a.color])return namedAnnotationColors[a.color];
  return '#a8cde0';
}

export function circleRing(center:Coord,radiusNmi:number,steps=48):Coord[]{
  return Array.from({length:steps+1},(_,i)=>destinationCoord(center,(360*i)/steps,radiusNmi));
}

function rotatedShapeRing(center:Coord,semiX:number,semiZ:number,bearingDeg:number,kind:'oval'|'rectangle'):Coord[]{
  const angle=(bearingDeg||0)*rad;
  const local=(east:number,north:number):Coord=>{
    // Bearing rotates clockwise from north.
    const re=east*Math.cos(angle)+north*Math.sin(angle);
    const rn=-east*Math.sin(angle)+north*Math.cos(angle);
    const dist=Math.hypot(re,rn);
    if(dist<1e-6)return center;
    const az=(Math.atan2(re,rn)/rad+360)%360;
    return destinationCoord(center,az,dist);
  };
  if(kind==='rectangle'){
    const c=[local(-semiX,semiZ),local(semiX,semiZ),local(semiX,-semiZ),local(-semiX,-semiZ)];
    return [...c,c[0]];
  }
  const steps=48;
  return Array.from({length:steps+1},(_,i)=>{
    const t=(2*Math.PI*i)/steps;
    return local(semiX*Math.cos(t),semiZ*Math.sin(t));
  });
}

function sameCoord(a?:Coord,b?:Coord){
  return a===b||(!!a&&!!b&&a[0]===b[0]&&a[1]===b[1]);
}

function sameAnnotation(a:MapAnnotation,b:MapAnnotation){
  if(a===b)return true;
  if(a.id!==b.id||a.kind!==b.kind||a.source!==b.source||a.rawId!==b.rawId||a.label!==b.label||a.hasLabel!==b.hasLabel||
    a.color!==b.color||a.zoneType!==b.zoneType||a.radiusNmi!==b.radiusNmi||a.radiusXNmi!==b.radiusXNmi||
    a.radiusZNmi!==b.radiusZNmi||a.widthNmi!==b.widthNmi||a.heightNmi!==b.heightNmi||a.bearingDeg!==b.bearingDeg||
    a.altitudeFt!==b.altitudeFt||a.moving!==b.moving||a.completed!==b.completed||!sameCoord(a.center,b.center))return false;
  if(a.points===b.points)return true;
  if(!a.points||!b.points||a.points.length!==b.points.length)return false;
  for(let i=0;i<a.points.length;i++)if(!sameCoord(a.points[i],b.points[i]))return false;
  return true;
}

export function sameAnnotations(a:readonly MapAnnotation[],b:readonly MapAnnotation[]){
  if(a===b)return true;
  if(a.length!==b.length)return false;
  for(let i=0;i<a.length;i++)if(!sameAnnotation(a[i],b[i]))return false;
  return true;
}

type AnnotationGeometry={polygons:Coord[][];lines:Coord[][]};
const annotationGeometryCache=new WeakMap<MapAnnotation,AnnotationGeometry>();

export function annotationGeometry(a:MapAnnotation):AnnotationGeometry{
  const cached=annotationGeometryCache.get(a);
  if(cached)return cached;
  const built=buildAnnotationGeometry(a);
  annotationGeometryCache.set(a,built);
  return built;
}

function buildAnnotationGeometry(a:MapAnnotation):AnnotationGeometry{
  if(a.kind==='mission_area'||a.kind==='circle'){
    if(a.center&&a.radiusNmi&&a.radiusNmi>0)return {polygons:[circleRing(a.center,a.radiusNmi)],lines:[]};
    return {polygons:[],lines:[]};
  }
  if(a.kind==='oval'&&a.center&&a.radiusXNmi&&a.radiusZNmi){
    return {polygons:[rotatedShapeRing(a.center,a.radiusXNmi,a.radiusZNmi,a.bearingDeg??0,'oval')],lines:[]};
  }
  if(a.kind==='rectangle'&&a.center&&a.widthNmi&&a.heightNmi){
    return {polygons:[rotatedShapeRing(a.center,a.widthNmi/2,a.heightNmi/2,a.bearingDeg??0,'rectangle')],lines:[]};
  }
  if((a.kind==='polygon'||a.kind==='patrol_zone')&&a.points&&a.points.length>=3){
    const ring=a.points.slice();
    const first=ring[0],last=ring[ring.length-1];
    if(first[0]!==last[0]||first[1]!==last[1])ring.push(first);
    return {polygons:[ring],lines:[]};
  }
  if((a.kind==='line'||a.kind==='polygon'||a.kind==='patrol_zone')&&a.points&&a.points.length>=2){
    return {polygons:[],lines:[a.points]};
  }
  return {polygons:[],lines:[]};
}

export function annotationAnchor(a:MapAnnotation):Coord|undefined{
  if((a.kind==='mission_area'||a.kind==='circle')&&a.center){
    return a.radiusNmi&&a.radiusNmi>0?destinationCoord(a.center,0,a.radiusNmi):a.center;
  }
  if(a.kind==='oval'&&a.center&&a.radiusZNmi){
    return destinationCoord(a.center,a.bearingDeg??0,a.radiusZNmi);
  }
  if(a.kind==='rectangle'&&a.center&&a.heightNmi){
    return destinationCoord(a.center,a.bearingDeg??0,a.heightNmi/2);
  }
  if((a.kind==='polygon'||a.kind==='patrol_zone')&&a.points?.length){
    let best=a.points[0];
    for(const pt of a.points)if(pt[1]>best[1])best=pt;
    return best;
  }
  if(a.kind==='line'&&a.points?.length){
    return a.points[Math.floor(a.points.length/2)];
  }
  return a.center??a.points?.[0];
}

export function annotationDescription(a:MapAnnotation){
  const parts=[a.label];
  if(a.kind==='mission_area'){
    parts.push(a.completed?'Completed mission area':'Mission area');
    if(a.radiusNmi&&a.radiusNmi>0)parts.push(`${a.radiusNmi>=10?a.radiusNmi.toFixed(1):a.radiusNmi.toFixed(2)} nmi radius`);
    if(a.moving)parts.push('Moving');
  }else if(a.kind==='patrol_zone'){
    parts.push(a.zoneType?`${a.zoneType} patrol zone`:'Patrol zone');
    if(a.altitudeFt!=null)parts.push(`${Math.round(a.altitudeFt).toLocaleString()} ft`);
    if(a.moving)parts.push('Moving');
  }else if(a.source==='authored_zone'){
    parts.push(a.zoneType?`${a.zoneType} zone`:'Map zone');
  }else if(a.source==='map_point'){
    parts.push('Reference point');
  }else{
    parts.push('Map annotation');
  }
  return parts.join(' · ');
}

export function annotationOverlays<M extends {remove():void}>(
  place:(a:MapAnnotation,pos:Coord,selected:boolean,existing?:M)=>M,
){
  const markers=new Map<string,M>();
  return (items:MapAnnotation[],includeInFit?:(p:Coord)=>void,selected=''):GeoJSON.FeatureCollection=>{
    const seen=new Set<string>(),features:GeoJSON.Feature[]=[];
    for(const a of items){
      const isSelected=selected===a.id;
      const color=annotationColor(a);
      const completed=a.completed===true;
      const {polygons,lines}=annotationGeometry(a);
      for(const ring of polygons){
        features.push({
          type:'Feature',
          properties:{color,kind:'annotation-fill',fillOpacity:isSelected?.14:completed?.03:.07,selected:isSelected?1:0},
          geometry:{type:'Polygon',coordinates:[ring]},
        });
        features.push({
          type:'Feature',
          properties:{color,kind:'annotation-outline',opacity:isSelected?.95:completed?.38:.78,width:isSelected?2:1.2,dashed:a.kind==='patrol_zone'?0:1,selected:isSelected?1:0},
          geometry:{type:'LineString',coordinates:ring},
        });
      }
      for(const coords of lines){
        features.push({
          type:'Feature',
          properties:{color,kind:'annotation-line',opacity:isSelected?.95:.75,width:isSelected?2:1.2,selected:isSelected?1:0},
          geometry:{type:'LineString',coordinates:coords},
        });
      }
      const pos=annotationAnchor(a);
      if(pos&&a.hasLabel!==false){
        seen.add(a.id);
        markers.set(a.id,place(a,pos,isSelected,markers.get(a.id)));
      }
      if(a.kind==='mission_area'&&!completed&&a.center)includeInFit?.(a.center);
    }
    for(const [id,m] of markers)if(!seen.has(id)){m.remove();markers.delete(id);}
    return {type:'FeatureCollection',features};
  };
}

export function jammingBadge(p:Plot){
  const ew=p.electronicWarfare;
  if(ew?.jammed&&ew.jamming)return 'Jammed and Jamming';
  if(ew?.jammed)return 'Jammed';
  if(ew?.jamming)return 'Jamming';
}

export function trackMarker(p:Plot,mapBearing=0){
  if(p.marker==='dot')return {glyph:'',label:'',motionLabel:undefined};
  const course=p.kind==='Contact'&&p.position?p.details?.courseDeg:undefined;
  const recorded=p.id.startsWith('acmi:');
  const direction=course??p.heading??(recorded?p.details?.courseDeg:undefined);
  const speed=p.details?.estimatedSpeedKnots;
  const recordedMotion=recorded?[Number.isFinite(p.details?.speedKnots)?`${Math.round(p.details!.speedKnots!)} kt`:undefined,
    Number.isFinite(p.details?.courseDeg)?`${String(p.details!.courseDeg).padStart(3,'0')}° over ground`:undefined].filter(Boolean).join(' · '):undefined;
  return {glyph:ntdsGlyph(p.domain,p.affiliation,direction===undefined?undefined:direction-mapBearing,p.commandShip),
    label:p.kind==='Contact'?p.label.replace(/^track-(\d+)$/,'$1'):p.label,
    motionLabel:recordedMotion||(Number.isFinite(course)&&Number.isFinite(speed)?`Est. ${speed} kt · ${String(course).padStart(3,'0')}° over ground`:undefined)};
}

export function waypointBadge(wp:PlotWaypoint){
  return wp.kind==='rtb'?'RTB':String(wp.index+1);
}

export function waypointDescription(p:Plot,wp:PlotWaypoint){
  const total=p.waypoints?.length??1;
  if(wp.kind==='rtb')return `${p.label} · ${wp.rtbReason??'Return to base'}${wp.baseLabel?` → ${wp.baseLabel}`:''}${wp.baseEstimated?' (estimated)':''}`;
  const parts=[p.label,`Waypoint ${wp.index+1}/${total}`];
  if(wp.attack){
    const target=wp.attack.targetLabel??'point';
    const weapon=wp.attack.weaponLabel?` (${wp.attack.weaponLabel}${wp.attack.rounds?` ×${wp.attack.rounds}`:''})`:'';
    parts.push(`Attack ${target}${weapon}`);
  }else if(wp.relative){
    parts.push(`Relative to ${wp.relative.referenceLabel??wp.relative.referenceActorId}`);
  }
  if(wp.finish==='return_to_base')parts.push('Then RTB');
  else if(wp.finish==='return_to_station')parts.push('Then return to station');
  else if(wp.finish==='refuel')parts.push(`Then refuel${wp.tankerLabel?` (${wp.tankerLabel})`:''}`);
  return parts.join(' · ');
}

function offset(p:Coord,east:number,north:number):Coord {
  return [p[0]+east/(60*Math.max(.015,Math.cos(p[1]*rad))), Math.max(-89.9,Math.min(89.9,p[1]+north/60))];
}

// Radii are chart extents, never contact ranges. Use the same display default as a lone bearing ray.
function bearingOutline({origin,degrees,halfWidthDeg,displayRangeNmi=20}:NonNullable<Plot['bearing']>):Coord[]{
  const lat=origin[1]*rad,arc=(displayRangeNmi/60)*rad;
  function edge(angle:number):Coord{
    const heading=angle*rad,sinLat=Math.sin(lat)*Math.cos(arc)+Math.cos(lat)*Math.sin(arc)*Math.cos(heading);
    const dest=Math.asin(Math.max(-1,Math.min(1,sinLat)));
    return [origin[0]+Math.atan2(Math.sin(heading)*Math.sin(arc)*Math.cos(lat),Math.cos(arc)-Math.sin(lat)*Math.sin(dest))/rad,dest/rad];
  }
  if(halfWidthDeg===undefined)return [origin,edge(degrees)];
  const steps=2*Math.ceil(halfWidthDeg/10);
  return [origin,...Array.from({length:steps+1},(_,i)=>edge(degrees-halfWidthDeg+2*halfWidthDeg*i/steps)),origin];
}

/** Reconcile the chart's position & waypoint markers and replace its line geometry on each draw (including backward seeks). */
export function trackOverlays<M extends {remove():void},W extends {remove():void}=M>(
  place:(p:Plot,pos:Coord,existing?:M)=>M,
  placeWaypoint?:(p:Plot,wp:PlotWaypoint,prevPos:Coord,activeRoute:boolean,existing?:W)=>W,
){
  const markers=new Map<string,M>();
  const waypointMarkers=new Map<string,W>();
  return (rows:Plot[],includeInFit?:(p:Coord)=>void,selected=''):GeoJSON.FeatureCollection<GeoJSON.LineString>=>{
    const seen=new Set<string>(),seenWaypoints=new Set<string>(),features:GeoJSON.Feature<GeoJSON.LineString>[]=[];
    const line=(coords:Coord[],color:string,opacity:number,kind:OverlayLineKind,isSelected=false)=>
      features.push({type:'Feature',properties:{color,opacity,kind,selected:isSelected?1:0},geometry:{type:'LineString',coordinates:coords}});
    for(const p of rows){
      const activeUnit=!!selected&&(selected===p.id||(p.waypoints?.some(w=>w.id===selected)??false));
      const routeDim=!!(p.dimmed||p.routeDimmed);
      if(!p.position&&p.bearing){
        const coords=bearingOutline(p.bearing);line(coords,p.color,p.dimmed?.25:1,'bearing',activeUnit);if(includeInFit)coords.forEach(includeInFit);
        if(jammingBadge(p)){seen.add(p.id);markers.set(p.id,place(p,p.bearing.origin,markers.get(p.id)));}
      }
      const pos=p.position;if(!pos)continue;
      seen.add(p.id);includeInFit?.(pos);markers.set(p.id,place(p,pos,markers.get(p.id)));
      if(activeUnit&&p.courseTerrain?.status==='land_ahead'&&p.courseTerrain.intersection){
        line([pos,p.courseTerrain.intersection],terrainHazardColor,.9,'terrain-hazard',true);
      }
      if(p.waypoints?.length){
        const mission=p.waypoints.filter(w=>w.kind!=='rtb');
        const rtb=p.waypoints.find(w=>w.kind==='rtb');
        if(mission.length){
          const coords:Coord[]=[pos,...mission.map(w=>w.position)];
          if(p.routeLoop&&mission.length>=2)coords.push(mission[0].position);
          line(coords,p.color,routeDim?.22:activeUnit?1:.85,'route',activeUnit);
        }
        if(rtb){
          const origin=rtb.started?pos:mission.at(-1)?.position??pos;
          line([origin,rtb.position],p.color,routeDim?.22:activeUnit?1:.88,'rtb',activeUnit);
        }
        if(placeWaypoint){
          for(let i=0;i<p.waypoints.length;i++){
            const wp=p.waypoints[i],prevPos=i===0||wp.kind==='rtb'&&wp.started?pos:p.waypoints[i-1].position;
            seenWaypoints.add(wp.id);
            waypointMarkers.set(wp.id,placeWaypoint(p,wp,prevPos,activeUnit,waypointMarkers.get(wp.id)));
          }
        }
        if(activeUnit){
          for(const wp of p.waypoints){
            if(wp.attack?.point&&wp.attack.radiusNmi&&wp.attack.radiusNmi>0&&(selected===wp.id||selected===p.id)){
              line(circleRing(wp.attack.point,wp.attack.radiusNmi),engagementColor,.75,'attack-area',true);
            }
          }
        }
      }else if(p.route?.length){
        line([pos,...p.route],p.color,routeDim?.25:activeUnit?1:.85,'route',activeUnit);
      }
      if(p.engagements?.length){
        for(const eng of p.engagements){
          if(p.kind==='Owned weapon'&&selected!==p.id)continue;
          const engSelected=activeUnit||(!!selected&&(eng.waypointId===selected||eng.trackId===selected));
          line([eng.from,eng.to],engagementColor,routeDim?.22:engSelected?1:.88,eng.kind==='current'?'engage-current':'engage-planned',engSelected);
        }
      }
      if(p.ellipse){
        const e=p.ellipse,a=e.angle*rad;
        line(Array.from({length:41},(_,i)=>{const u=e.major*Math.cos(i*Math.PI/20),v=e.minor*Math.sin(i*Math.PI/20);return offset(pos,u*Math.sin(a)+v*Math.cos(a),u*Math.cos(a)-v*Math.sin(a));}),
          p.color,p.dimmed?.25:1,'uncertainty',activeUnit);
      }
    }
    for(const [id,m] of markers)if(!seen.has(id)){m.remove();markers.delete(id);}
    for(const [id,m] of waypointMarkers)if(!seenWaypoints.has(id)){m.remove();waypointMarkers.delete(id);}
    return {type:'FeatureCollection',features};
  };
}
