import type {Row} from '../shared/replay.ts';
import type {Point} from './point-ref.ts';

export const sonobuoyModes=['above_layer','below_layer','intermittent'] as const;
export type SonobuoyMode=typeof sonobuoyModes[number];

export function sonobuoyModeReport(unit:Row):{observed_sonobuoy_mode:SonobuoyMode|null;sonobuoy_mode_choices:readonly SonobuoyMode[]}{
  const state=unit.tactical_state;
  return {observed_sonobuoy_mode:state?.sonobuoy_mode??null,
    sonobuoy_mode_choices:state?.native_actions?.includes('set_sonobuoy_mode')?sonobuoyModes:[]};
}

const radians=Math.PI/180,earthNmi=3440.065;

/** Sea Power's line spacing and endpoint rule, over a short geographic segment. */
export function sonobuoyDropPoints(start:Point,end:Point,spacing:number,limit:number,label='Sonobuoy line'):Point[]{
  const vector=(p:Point)=>{const a=p.latitude_deg*radians,b=p.longitude_deg*radians;
    return [Math.cos(a)*Math.cos(b),Math.cos(a)*Math.sin(b),Math.sin(a)] as const;};
  const a=vector(start),b=vector(end),angle=2*Math.asin(Math.min(1,Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2])/2));
  if(angle<1e-10)throw Error(`${label} needs distinct start and end points`);
  const distance=angle*earthNmi,regular=Math.floor(distance/spacing);
  const endpoint=regular===0||distance-regular*spacing>spacing/2;
  if(regular+Number(endpoint)>limit)throw Error(`${label} exceeds the eight-leg waypoint plan (including its approach)`);
  const drops:Point[]=[];
  for(let i=1;i<=regular;i++){
    const along=i*spacing/earthNmi,first=Math.sin(angle-along),second=Math.sin(along);
    const [x,y,z]=a.map((v,j)=>v*first+b[j]*second);
    drops.push({latitude_deg:Math.atan2(z,Math.hypot(x,y))/radians,longitude_deg:Math.atan2(y,x)/radians});
  }
  if(endpoint)drops.push(end);
  return drops;
}
