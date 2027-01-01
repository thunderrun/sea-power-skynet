import {readFile} from 'node:fs/promises';
import {distanceNmi,validPoint,type Point} from './point-ref.ts';
import type {Row} from '../shared/replay.ts';

const coastBandNmi=20;
// Beyond 40 nmi the exact distance is immaterial to the forecast selector.
const searchDegrees=40/60;
type Edge={ax:number;ay:number;bx:number;by:number;polygon:number};
type DistanceToLand=(p:Point)=>number;

/** Index only the bundled land polygons. The chart is split at the antimeridian. */
export function landDistance(polygons:number[][][][]):DistanceToLand {
  const bands=Array.from({length:180},()=>[] as Edge[]);
  const band=(lat:number)=>Math.max(0,Math.min(179,Math.floor(lat+90)));
  polygons.forEach((rings,polygon)=>{
    if(!rings.length)throw Error('Missing land polygon');
    for(const ring of rings){
      if(ring.length<4||ring.some(([lon,lat])=>!Number.isFinite(lon)||Math.abs(lon)>180||!Number.isFinite(lat)||Math.abs(lat)>90))throw Error('Invalid land ring');
      const lastPoint=ring[ring.length-1];
      if(ring[0][0]!==lastPoint[0]||ring[0][1]!==lastPoint[1])throw Error('Unclosed land ring');
      for(let i=1;i<ring.length;i++){
        const [ax,ay]=ring[i-1],[bx,by]=ring[i];
        const edge={ax,ay,bx,by,polygon};
        const last=band(Math.max(ay,by)+searchDegrees);
        for(let j=band(Math.min(ay,by)-searchDegrees);j<=last;j++)bands[j].push(edge);
      }
    }
  });
  return ({latitude_deg:lat,longitude_deg:lon})=>{
    const scale=Math.cos(lat*Math.PI/180),lonSpan=searchDegrees/scale,inside=new Set<number>();let best=searchDegrees**2;
    for(const {ax,ay,bx,by,polygon} of bands[band(lat)]){
      // Ray crossing per polygon includes land interiors and excludes lake holes.
      if((ay>lat)!==(by>lat) && lon<ax+(lat-ay)*(bx-ax)/(by-ay)){
        if(inside.has(polygon))inside.delete(polygon);else inside.add(polygon);
      }
      // Distance to the chart segment in local nautical miles, including a coast across ±180°.
      const x=lon+360*Math.round(((ax+bx)/2-lon)/360);
      if(x<Math.min(ax,bx)-lonSpan||x>Math.max(ax,bx)+lonSpan)continue;
      const east=(ax-x)*scale,north=ay-lat,dx=(bx-ax)*scale,dy=by-ay;
      const length2=dx*dx+dy*dy;
      const t=length2?Math.max(0,Math.min(1,-(east*dx+north*dy)/length2)):0;
      best=Math.min(best,(east+t*dx)**2+(north+t*dy)**2);
    }
    return inside.size?0:60*Math.sqrt(best);
  };
}

let chart:Promise<DistanceToLand>|undefined;
export function bundledLandDistance(){return chart??=loadLandDistance();}

async function loadLandDistance():Promise<DistanceToLand> {
  try{
    const built=new URL('../../dist/companion/charts/world.geojson',import.meta.url);
    const text=await readFile(built,'utf8').catch(error=>{
      if(error.code!=='ENOENT')throw error;
      return readFile(new URL('../web/public/charts/world.geojson',import.meta.url),'utf8');
    });
    const chart=JSON.parse(text);
    const land=chart.features.filter((f:Row)=>f.properties?.band==='land');
    if(!land.length||land.some((f:Row)=>f.geometry?.type!=='Polygon'))throw Error('Missing land polygons');
    return landDistance(land.map((f:Row)=>f.geometry.coordinates));
  }catch{
    console.warn('Coast chart unavailable; moving ships will use native course sampling.');
    return ()=>0;
  }
}

/** Per side/link. Cache the chart decision only while movement stays within its margin to the band. */
export class CoastalShips {
  private fixes=new Map<string,{point:Point;near:boolean;reuseNmi:number}>();
  private lastSelection?:{session_id:string;scene_generation:number;actor_ids:string[]};
  private distance:DistanceToLand;
  constructor(distance:DistanceToLand){this.distance=distance;}
  reset(){this.fixes.clear();this.lastSelection=undefined;}
  update(row:Row){
    const moving=new Set<string>(),ids:string[]=[];
    for(const u of row.own_units){
      if(u.kind!==1||!(u.speed_knots>=0.5)||u.tactical_state?.damage_state==='destroyed')continue;
      const id=u.actor_id,point=u.position;
      moving.add(id);
      if(!validPoint(point)){this.fixes.delete(id);ids.push(id);continue;}
      let fix=this.fixes.get(id);
      if(!fix||distanceNmi(fix.point,point)>fix.reuseNmi){
        const distance=this.distance(point);
        fix={point,near:distance<=coastBandNmi,reuseNmi:Math.max(0.25,Math.min(5,Math.abs(distance-coastBandNmi)/2))};
        this.fixes.set(id,fix);
      }
      if(fix.near)ids.push(id);
    }
    for(const id of this.fixes.keys())if(!moving.has(id))this.fixes.delete(id);
    ids.sort();
    const previous=this.lastSelection;
    if(previous&&previous.session_id===row.session_id&&previous.scene_generation===row.scene_generation&&
      previous.actor_ids.length===ids.length&&ids.every((id,i)=>id===previous.actor_ids[i]))return;
    return this.lastSelection={session_id:row.session_id,scene_generation:row.scene_generation,actor_ids:ids};
  }
}
