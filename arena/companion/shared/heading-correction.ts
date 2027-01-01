import {coordDisplacement} from './ground-motion.ts';

export type HeadingCorrection={originLon:number;offsetDeg:number;slopePerLonDeg:number};

const rad=Math.PI/180;
const wrap180=(deg:number)=>((deg+180)%360+360)%360-180;
const wrap360=(deg:number)=>(deg%360+360)%360;

function quantile(sorted:readonly number[],q:number){
  const idx=(sorted.length-1)*q,lo=Math.floor(idx),hi=Math.min(sorted.length-1,lo+1);
  return sorted[lo]+(sorted[hi]-sorted[lo])*(idx-lo);
}

/** Whether a companion session's recorded native_settings already emit true geographic headings. */
export function hasTrueHeadingFrame(nativeSettings:unknown):boolean{
  return Array.isArray(nativeSettings)&&nativeSettings.some(
    (s:Record<string,unknown>|null|undefined)=>s?.code==='heading_frame'&&s.known===true&&s.value==='true-v1',
  );
}

/** Apply a calibrated LCC grid-convergence correction to a legacy Unity-yaw heading. */
export function correctLegacyHeading(heading:number|undefined,pos:[number,number]|undefined,correction?:HeadingCorrection):number|undefined{
  if(!Number.isFinite(heading))return undefined;
  if(!correction)return heading;
  const dLon=pos?wrap180(pos[0]-correction.originLon):0;
  return wrap360(heading!+correction.offsetDeg+correction.slopePerLonDeg*dLon);
}

type TrackBaseline={time:number;lon:number;lat:number;heading:number};

/**
 * Estimate legacy Unity-yaw-to-true-heading convergence from steady moving tracks in one scene or recording.
 * Bounded to at most 32 samples per 1° longitude bucket and 512 samples total.
 */
export class HeadingCalibrator{
  private readonly prev=new Map<string,TrackBaseline>();
  private readonly buckets=new Map<number,number>();
  private readonly samples:{lon:number;delta:number}[]=[];

  get full(){return this.samples.length>=512;}
  resetContinuity(){this.prev.clear();}
  drop(id:string){this.prev.delete(id);}

  observe(id:string,time:number,lon:number,lat:number,heading:number,speedKnots?:number){
    if(this.samples.length>=512)return;
    if(!Number.isFinite(time)||!Number.isFinite(lon)||!Number.isFinite(lat)||!Number.isFinite(heading))return;
    if(speedKnots!==undefined&&(!Number.isFinite(speedKnots)||speedKnots<3)){this.prev.delete(id);return;}
    const h=wrap360(heading);
    const prior=this.prev.get(id);
    if(!prior){this.prev.set(id,{time,lon,lat,heading:h});return;}
    const dt=time-prior.time;
    if(dt<0||dt>15||Math.abs(wrap180(h-prior.heading))>=1){
      this.prev.set(id,{time,lon,lat,heading:h});
      return;
    }
    if(dt<0.5)return;
    const {distance,course}=coordDisplacement([prior.lon,prior.lat],[lon,lat]);
    if(distance<0.02)return;
    const bucket=Math.round(lon);
    const count=this.buckets.get(bucket)??0;
    if(count<32&&this.samples.length<512){
      this.buckets.set(bucket,count+1);
      this.samples.push({lon,delta:wrap180(course-h)});
    }
    this.prev.set(id,{time,lon,lat,heading:h});
  }

  fit():HeadingCorrection|undefined{
    if(this.samples.length<5)return undefined;
    let sinD=0,cosD=0,sinL=0,cosL=0;
    for(const s of this.samples){
      sinD+=Math.sin(s.delta*rad);cosD+=Math.cos(s.delta*rad);
      sinL+=Math.sin(s.lon*rad);cosL+=Math.cos(s.lon*rad);
    }
    const meanD=Math.atan2(sinD,cosD)/rad;
    const originLon=Math.atan2(sinL,cosL)/rad;
    const pts=this.samples.map(s=>({x:wrap180(s.lon-originLon),y:wrap180(s.delta-meanD)}));
    const sortedRel=pts.map(p=>p.y).sort((a,b)=>a-b);
    const medRel=quantile(sortedRel,0.5);
    let iqr=quantile(sortedRel,0.75)-quantile(sortedRel,0.25);

    let minX=Infinity,maxX=-Infinity;
    for(const p of pts){if(p.x<minX)minX=p.x;if(p.x>maxX)maxX=p.x;}
    const lonSpan=maxX-minX;

    let offsetDeg=wrap180(meanD+medRel);
    let slopePerLonDeg=0;

    if(lonSpan>=1.5){
      const inliers=pts.filter(p=>Math.abs(p.y-medRel)<=15);
      if(inliers.length>=5){
        let mx=0,my=0;
        for(const p of inliers){mx+=p.x;my+=p.y;}
        mx/=inliers.length;my/=inliers.length;
        let sxx=0,sxy=0;
        for(const p of inliers){const dx=p.x-mx;sxx+=dx*dx;sxy+=dx*(p.y-my);}
        if(sxx>0.25){
          const b=sxy/sxx,a=my-b*mx;
          if(Math.abs(b)<=1.05){
            const residuals=pts.map(p=>p.y-(a+b*p.x)).sort((u,v)=>u-v);
            const linIqr=quantile(residuals,0.75)-quantile(residuals,0.25);
            if(linIqr<6&&linIqr<iqr*0.85){
              offsetDeg=wrap180(meanD+a);
              slopePerLonDeg=b;
              iqr=linIqr;
            }
          }
        }
      }
    }

    if(iqr>=8)return undefined;
    if(Math.abs(offsetDeg)<2&&Math.abs(slopePerLonDeg*lonSpan)<2)return undefined;
    return {originLon,offsetDeg,slopePerLonDeg};
  }
}
