import type {Row} from './replay.ts';
import {groundDisplacement} from './ground-motion.ts';

const sampleInterval=10, window=60, maxAge=10, maxGap=20;
const radians=Math.PI/180;
type Sample={at:number;age:number;lat:number;lon:number;error?:number};
type SharedSample=Sample & {stdDev?:number[]};
type Samples={plot:Sample[];shared:SharedSample[]};

export function reportedContactPoint(c:Row|undefined){
  const p=c?.location_kind===1?c.position_estimate:undefined;
  if(p&&Number.isFinite(p.latitude_deg)&&Math.abs(p.latitude_deg)<=90&&Number.isFinite(p.longitude_deg)&&Math.abs(p.longitude_deg)<=180)
    return {latitude_deg:p.latitude_deg,longitude_deg:p.longitude_deg};
}

function sample(c:Row,at:number):Sample|undefined{
  const p=reportedContactPoint(c),age=c.age_sim_s;
  if(!p||c.bearing_sector||c.details?.track_state!==1||!Number.isFinite(age)||age<0||age>maxAge)return;
  const error=c.uncertainty_ellipse?.semi_major_nmi??c.uncertainty_radius_nmi;
  return {at,age,lat:p.latitude_deg*radians,lon:p.longitude_deg*radians,...(Number.isFinite(error)&&error>=0?{error}:{})};
}

function sharedSample(c:Row,at:number):SharedSample|undefined{
  const r=c.shared_position_report;
  if(!r||!reportedContactPoint(c)||c.bearing_sector||c.details?.track_state!==1||!Number.isFinite(r.age_sim_s)||r.age_sim_s<0||r.age_sim_s>maxAge)return;
  const p=r.position_estimate;
  return {at:at-r.age_sim_s,age:r.age_sim_s,lat:p.latitude_deg*radians,lon:p.longitude_deg*radians,stdDev:r.position_std_dev_native?.slice()};
}

function estimate(a:Sample,b:Sample){
  const {distance,course}=groundDisplacement(a,b);
  if(distance<=Math.max(1e-6,(a.error??0)+(b.error??0)))return;
  const speed=Math.round(distance/(b.at-a.at)*36000)/10;
  if(speed===0)return;
  return {source:'player_plot_displacement',speed_knots:speed,
    course_over_ground_deg:course,sample_start_sim_s:a.at,sample_end_sim_s:b.at,
    start_plot_age_sim_s:a.age,end_plot_age_sim_s:b.age,start_plot_error_nmi:a.error??null,end_plot_error_nmi:b.error??null};
}

function keep<T extends Sample>(samples:T[],current:T|undefined){
  if(!current){samples.length=0;return;}
  // The repeated cached shared report is not another fix. Allow subsecond wire-clock rounding.
  if(samples.length&&current.at<samples.at(-1)!.at-.25)samples.length=0;
  while(samples.length&&current.at-samples[0]!.at>window)samples.shift();
  if(!samples.length||current.at-samples.at(-1)!.at>=sampleInterval)samples.push(current);
}

function motion<T extends Sample>(samples:T[],current:T|undefined){
  const first=current&&samples.find(p=>current.at-p.at>=sampleInterval&&current.at-p.at<=window);
  const value=first&&current&&estimate(first,current);
  return value&&{first,value};
}

export function breaksContactContinuity(old:Row|undefined,s:Row){
  return !!old&&(s.session_id!==old.session_id||s.scene_generation!==old.scene_generation||s.execution_profile_id!==old.execution_profile_id||
    s.simulation_s<old.simulation_s||s.simulation_s-old.simulation_s>maxGap||s.snapshot_sequence<old.snapshot_sequence);
}

/** Same reported-fix estimator for the live host and replay indexing. No future fixes. */
export class ContactMotionHistory {
  private last?:Row;
  private readonly tracks=new Map<string,Samples>();
  clear(){this.last=undefined;this.tracks.clear();}
  observe(s:Row){
    if(breaksContactContinuity(this.last,s))this.clear();
    this.last=s;
    const retained=new Set<string>();
    for(const c of s.contacts??[]){
      retained.add(c.track_id);
      let t=this.tracks.get(c.track_id);
      if(!t){t={plot:[],shared:[]};this.tracks.set(c.track_id,t);}
      keep(t.plot,sample(c,s.simulation_s));keep(t.shared,sharedSample(c,s.simulation_s));
    }
    for(const id of this.tracks.keys())if(!retained.has(id))this.tracks.delete(id);
  }
  read(s:Row,c:Row){
    const t=s===this.last?this.tracks.get(c.track_id):undefined;if(!t)return;
    const plot=motion(t.plot,sample(c,s.simulation_s));
    const shared=sharedSample(c,s.simulation_s),derived=motion(t.shared,shared);
    return {apparent_motion:plot?.value,shared_report_motion:derived&&shared&&{
      source:'received_position_displacement',speed_knots:derived.value.speed_knots,course_over_ground_deg:derived.value.course_over_ground_deg,
      start_report_sim_s:derived.first.at,end_report_sim_s:shared.at,
      start_position_std_dev_native:derived.first.stdDev??null,end_position_std_dev_native:shared.stdDev??null}};
  }
}

export type DisplayMotion={speedKnots?:number;speedSource?:'Reported'|'Estimated';estimatedSpeedKnots?:number;courseDeg?:number;courseSource?:'Plot fixes'|'Received reports'};
export function displayContactMotion(c:Row,recent?:ReturnType<ContactMotionHistory['read']>):DisplayMotion{
  const estimate=recent?.apparent_motion??recent?.shared_report_motion;
  const reported=c.reported_motion?.speed_knots;
  return {speedKnots:Number.isFinite(reported)?reported:estimate?.speed_knots,
    speedSource:Number.isFinite(reported)?'Reported':estimate?'Estimated':undefined,
    estimatedSpeedKnots:estimate?.speed_knots,courseDeg:estimate?.course_over_ground_deg,
    courseSource:estimate?(recent?.apparent_motion?'Plot fixes':'Received reports'):undefined};
}

export function estimatedContactMotions(history:ContactMotionHistory,s:Row){
  const result:Record<string,DisplayMotion>=Object.create(null);
  for(const c of s.contacts??[]){
    const recent=history.read(s,c);
    if(recent?.apparent_motion||recent?.shared_report_motion)result[c.track_id]=displayContactMotion(c,recent);
  }
  return result;
}
