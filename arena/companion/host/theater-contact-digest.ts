import type {Row} from '../shared/replay.ts';
import type {Ownership} from '../shared/ownership.ts';
import {isReturningToBase} from '../shared/aircraft-recovery.ts';
import type {MissionEvent} from './mission-events.ts';
import {reportedContactPoint} from './contacts.ts';
import {distanceNmi,type Point} from './point-ref.ts';

type Notice={
  nearestId:string;ownedByTheater:boolean;type:string;affiliation:number;identification:number;label:string|null;band:string|null;fastAir:boolean;
  tight:boolean;timed:boolean;error:number;point:Point;distance:number;minAnyDistance:number;direction:number;count:number;
};
type Heard=Notice & {turn:number;at:number;established?:boolean};

const trackedTypes=new Set(['aircraft','helicopter','surface','missile','land']);
const retentionSimS=300;
const farRetentionSimS=900;
const reopenSimS=180;
const farReopenSimS=600;
const closeDistanceNmi=20;
const fastAirKnots=500;
const fastSurfaceKnots=12;
const taskAnchorMaxNmi=60;
const farDistanceNmi=100;
const freshAge=(v:unknown):boolean=>typeof v==='number'&&Number.isFinite(v)&&v>=0&&v<=10;
const unidentifiedAir=(n:Pick<Notice,'type'|'affiliation'|'identification'>)=>
  (n.type==='aircraft'||n.type==='helicopter')&&n.affiliation===0&&n.identification<=1;
const singleUnknownAir=(n:Notice)=>unidentifiedAir(n)&&n.count<2&&!n.fastAir;
const slowUnknownSurface=(type:string,affiliation:number,identification:number,speed:unknown)=>
  type==='surface'&&affiliation===0&&identification<=1&&!(typeof speed==='number'&&Number.isFinite(speed)&&speed>=fastSurfaceKnots);
const noticeRetention=(n:Pick<Notice,'minAnyDistance'|'type'>)=>n.minAnyDistance>farDistanceNmi||n.type==='land'?farRetentionSimS:retentionSimS;

/** An undated retained ellipse can match an earlier notice, but cannot establish fresh evidence. */
function digestFix(c:Row){
  const state=c.details?.track_state;
  if(c.bearing_sector||state===3)return;
  const point=reportedContactPoint(c);
  if(!point)return;
  const freshPosition=state===1&&freshAge(c.age_sim_s);
  const timed=freshPosition||c.details?.detections_known===true&&Array.isArray(c.details.detections)&&
    c.details.detections.some((d:Row)=>d.source==='local'&&freshAge(d.age_sim_s));
  const extent=c.uncertainty_ellipse?.semi_major_nmi;
  if(timed||(c.age_sim_s==null||freshAge(c.age_sim_s))&&(state===0||state===2)&&Number.isFinite(extent)&&extent>0)return {point,timed,freshPosition};
}

function sameSector(a:Notice,b:Notice){
  if(a.nearestId!==b.nearestId||a.type!==b.type)return false;
  if(Math.abs((a.direction-b.direction+540)%360-180)>45)return false;
  const radius=a.tight&&b.tight&&!(unidentifiedAir(a)&&unidentifiedAir(b))?15:Math.min(60,Math.max(30,a.error,b.error));
  return distanceNmi(a.point,b.point)<=radius;
}

/** True when a previously delivered notice already conveyed at least as much plot information. */
function coversInfo(heard:Notice,next:Notice){
  if(!sameSector(heard,next))return false;
  if(!unidentifiedAir(next)&&next.band!==null&&heard.band!==next.band)return false;
  if(next.fastAir&&!heard.fastAir)return false;
  if(next.affiliation===3&&heard.affiliation!==3)return false;
  if(heard.identification<next.identification)return false;
  if(next.identification>=2&&next.label&&heard.label!==next.label)return false;
  if(next.tight&&!heard.tight)return false;
  return true;
}

/** Global plot notifications only. Remember pictures actually delivered on distinct Theater turns. */
export class TheaterContactDigest {
  private facts=new WeakMap<MissionEvent,Notice>();
  private history:Heard[]=[];
  private turn=0;
  clear(){this.history=[];this.facts=new WeakMap();}

  capture(e:MissionEvent,c:Row,s:Row,owners:Ownership,bubbleOwners?:readonly string[],estimatedSpeedKnots?:number){
    const type=c.details?.reported_type;
    if(!trackedTypes.has(type))return;
    const fix=digestFix(c);
    if(!fix)return;
    const {point,timed}=fix;
    const rawError=c.uncertainty_ellipse?.semi_major_nmi??c.uncertainty_radius_nmi;
    const tight=fix.freshPosition&&Number.isFinite(rawError)&&rawError>=0&&rawError<=10;
    const error=Number.isFinite(rawError)&&rawError>=0?rawError:30;
    let nearestTheater:Row|undefined,theaterDist=Infinity,theaterTier=Infinity,minTheaterDistance=Infinity,minTheaterSurfaceDistance=Infinity;
    let nearestTask:Row|undefined,taskDist=Infinity,nearestBubble:Row|undefined,bubbleDist=Infinity,nearestBubbleOwner='',minAnyDistance=Infinity;
    // Prefer an active Theater-held unit as the distant anchor so returning aircraft
    // flying past a known sector do not flip the reference ID. Keep close-range
    // checks across all live Theater-held units, including recovering aircraft.
    for(const u of s.own_units){
      if(u.tactical_state?.damage_state==='destroyed')continue;
      if((u.kind===3||u.kind===4)&&(u.tactical_state?.in_flight===false||(u.platform_controls?.activity??u.tactical_state?.activity)==='NoMotionController'))continue;
      const gap=distanceNmi(u.position,point);if(!Number.isFinite(gap))continue;
      if(gap<minAnyDistance)minAnyDistance=gap;
      const owner=owners[u.actor_id];
      if(!owner){
        minTheaterDistance=Math.min(minTheaterDistance,gap);
        if(u.kind!==3&&u.kind!==4)minTheaterSurfaceDistance=Math.min(minTheaterSurfaceDistance,gap);
        const tier=isReturningToBase(u)?1:0;
        if(tier<theaterTier||tier===theaterTier&&gap<theaterDist){nearestTheater=u;theaterDist=gap;theaterTier=tier;}
      }else{
        if(gap<taskDist){nearestTask=u;taskDist=gap;}
        if(bubbleOwners?.includes(owner)&&gap<bubbleDist){nearestBubble=u;bubbleDist=gap;nearestBubbleOwner=owner;}
      }
    }
    const speed=typeof c.reported_motion?.speed_knots==='number'&&Number.isFinite(c.reported_motion.speed_knots)
      ?c.reported_motion.speed_knots
      :(typeof estimatedSpeedKnots==='number'&&Number.isFinite(estimatedSpeedKnots)?estimatedSpeedKnots:undefined);
    const affiliation=c.affiliation??0,identification=c.details?.identification??0;
    const closeBypass=type!=='land'&&(!slowUnknownSurface(type,affiliation,identification,speed)
      ?minTheaterDistance<=closeDistanceNmi:minTheaterSurfaceDistance<=closeDistanceNmi);
    if(closeBypass)return;
    let nearest:Row|undefined,distance=Infinity,anchor='',ownedByTheater=true;
    if(nearestBubble){
      nearest=nearestBubble;distance=bubbleDist;anchor=`group:${nearestBubbleOwner}`;ownedByTheater=false;
    }else if(!nearestTheater){
      if(!nearestTask)return;
      nearest=nearestTask;distance=taskDist;anchor=`group:${owners[nearestTask.actor_id]}`;ownedByTheater=false;
    }else if(nearestTask&&taskDist<=taskAnchorMaxNmi&&taskDist<theaterDist){
      nearest=nearestTask;distance=taskDist;anchor=`group:${owners[nearestTask.actor_id]}`;ownedByTheater=false;
    }else{
      nearest=nearestTheater;distance=theaterDist;anchor=nearestTheater.actor_id;ownedByTheater=true;
    }
    const height=c.details?.reported_height_ft;
    const band=(type==='aircraft'||type==='helicopter')&&Number.isFinite(height)?(height<1000?'low':height<10000?'middle':'high'):null;
    const radius=tight&&!unidentifiedAir({type,affiliation,identification})?15:Math.min(60,Math.max(30,error));
    let count=0;
    for(const other of s.contacts){
      if(other.affiliation===1||other.affiliation===2||other.details?.reported_type!==type||other.details?.track_state===2)continue;
      const otherFix=digestFix(other);
      if(otherFix?.timed&&distanceNmi(point,otherFix.point)<=radius)count++;
    }
    const origin=nearest.position,rad=Math.PI/180,lon=((point.longitude_deg-origin.longitude_deg+540)%360)-180;
    const direction=Math.atan2(lon*Math.cos((point.latitude_deg+origin.latitude_deg)*rad/2),point.latitude_deg-origin.latitude_deg)/rad;
    const label=identification>=2&&typeof c.classification?.label==='string'?c.classification.label:null;
    const fastAir=type==='aircraft'&&typeof speed==='number'&&Number.isFinite(speed)&&speed>=fastAirKnots;
    this.facts.set(e,{nearestId:anchor,ownedByTheater,type,affiliation,identification,label,band,fastAir,tight,timed,error,point,distance,minAnyDistance,direction,count});
  }
  private matchHistory(f:Notice,at:number){
    const far=f.minAnyDistance>farDistanceNmi;
    const retention=noticeRetention(f);
    const requiredTurns=f.type==='missile'||!f.ownedByTheater||far?1:2;
    const turns=new Set<number>();
    let maxCount=0,minDistance=Infinity,seenEstablished=false;
    for(let i=this.history.length-1;i>=0;i--){
      const h=this.history[i];
      if(h.at>at||at-h.at>=retention)continue;
      if(!coversInfo(h,f))continue;
      turns.add(h.turn);
      if(h.established)seenEstablished=true;
      if(h.count>maxCount)maxCount=h.count;
      if(h.distance<minDistance)minDistance=h.distance;
    }
    return {established:seenEstablished||turns.size>=requiredTurns,establishedOnDelivery:seenEstablished||turns.size+1>=requiredTurns,maxCount,minDistance};
  }
  private repeat(f:Notice,at:number){
    const {established,maxCount,minDistance}=this.matchHistory(f,at);
    if(!established)return false;
    const closeStep=f.tight?10:Math.max(10,f.error*0.5);
    return f.count<Math.max(maxCount+2,maxCount*2)&&f.distance>=minDistance-closeStep;
  }
  shouldWake(events:MissionEvent[]){
    if(!events.length)return false;
    let nearFirst=Infinity,nearLast=-Infinity,farFirst=Infinity,farLast=-Infinity;
    for(const e of events){
      if(e.kind==='contact_became_relevant')return true;
      const f=this.facts.get(e);
      if(!f)return true;
      if(singleUnknownAir(f))continue;
      if(!this.repeat(f,e.simulation_s))return true;
      if(f.minAnyDistance>farDistanceNmi){farFirst=Math.min(farFirst,e.simulation_s);farLast=Math.max(farLast,e.simulation_s);}
      else{nearFirst=Math.min(nearFirst,e.simulation_s);nearLast=Math.max(nearLast,e.simulation_s);}
    }
    // Continued activity can open a turn. A clock tick alone never releases a digest.
    return nearLast-nearFirst>=reopenSimS||farLast-farFirst>=farReopenSimS;
  }
  /** Earliest waking contact timestamp when every trigger is a non-urgent contact update eligible to coalesce. */
  settleSince(events:MissionEvent[]):number|undefined{
    let earliest=Infinity;
    for(const e of events){
      if(e.kind!=='contact_new'&&e.kind!=='contact_changed')return undefined;
      const f=this.facts.get(e);
      if(!f)return undefined;
      if(!singleUnknownAir(f)&&!this.repeat(f,e.simulation_s)){
        if(f.type==='missile'&&f.ownedByTheater)return undefined;
        earliest=Math.min(earliest,e.simulation_s);
      }
    }
    return Number.isFinite(earliest)?earliest:undefined;
  }
  delivered(events:MissionEvent[],at:number){
    this.history=this.history.filter(h=>at-h.at<noticeRetention(h));this.turn++;
    const additions:Heard[]=[];
    for(const e of events){
      const f=this.facts.get(e);
      if(!f?.timed||at-e.simulation_s>=noticeRetention(f))continue;
      const prior=this.matchHistory(f,e.simulation_s);
      additions.push({...f,count:Math.max(f.count,prior.maxCount),at:e.simulation_s,turn:this.turn,
        established:prior.establishedOnDelivery});
    }
    this.history.push(...additions);
    if(this.history.length>256)this.history.splice(0,this.history.length-256);
  }
}
