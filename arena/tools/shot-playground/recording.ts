import {FilmEditor} from '../../companion/host/cinematic-editor.ts';
import {metres,reportedWeaponGap} from '../../companion/host/cinematic-desk.ts';
import {at,snapshotPlot,type Row} from '../../companion/shared/replay.ts';
import {ContactMotionHistory,estimatedContactMotions} from '../../companion/shared/contact-motion.ts';
import {filmStore,holdThroughCrossing,type CinemaShot,type Standby} from '../../companion/shared/cinematic.ts';
import type {Domain} from '../../companion/shared/ntds.ts';

export type Actor={id:string;label:string;domain:Domain|'bomb';estimated:boolean;lat:number;lon:number;height?:number;heading?:number;knots?:number;climb?:number;carrier?:boolean};
export type Frame={time:number;sim:number;rate:number;actors:Actor[]};
type Impact={at:number;fromTime:number;from:Actor;point:Actor;target:Actor};
type DropStart={from:Actor;first:Actor;at:number};
export type Cut=CinemaShot&{time:number;lastFix?:Actor;plantedAt?:number;settledAt?:number;impact?:Impact;dropStart?:DropStart};
export type Mark={time:number;sim:number;kind:string;subject?:string};
export type Desk={time:number;decision:string;standby:Standby[]};
export type Scene={label:string;frames:Frame[];cuts:Cut[];events:Mark[];desk:Desk[]};
export type Reel={scenes:Scene[];samples:number;skipped:number;limited:boolean;title?:string};
const finite=(x:unknown):number|undefined=>typeof x==='number'&&Number.isFinite(x)?x:undefined;
export const wrap=(angle:number)=>((angle+180)%360+360)%360-180;

// Reconstruct only the missing fraction of an observed crossing. The hit supplies the
// time and identity, never an exact strike position. Stay within observed weapon travel.
function hitPreview(cut:Cut,hit:Row,previous:Frame,at:number):Impact|undefined{
  const span=at-previous.time;if(!(span>0&&span<=1.5))return;
  const from=previous.actors.find(a=>a.id===cut.subject),target=previous.actors.find(a=>a.id===hit.track_id);
  if(!from||!target||!from.knots||!previous.rate)return;
  const horizontal=metres({latitude_deg:from.lat,longitude_deg:from.lon},{latitude_deg:target.lat,longitude_deg:target.lon});
  const height=target.domain==='surface'?(from.domain==='bomb'?0:from.height):target.height??from.height;
  const range=Math.hypot(horizontal,(height??0)-(from.height??0));
  const travel=from.knots*.514444*previous.rate*span;
  if(!(travel>0)||range>travel*1.35)return;
  const point=interpolate(from,{...target,height},Math.min(1,travel/Math.max(range,.01)));
  return {at,fromTime:previous.time,from,point,target};
}

/** Stream the file once; retain geometry and preview cuts only. Reattachments, clock resets
 * and gaps start new segments. A clip limit is in inferred spectator seconds, not sim seconds. */
export async function loadReel(lines:AsyncIterable<string>,limit=Infinity):Promise<Reel>{
  const reel:Reel={scenes:[],samples:0,skipped:0,limited:false};let key='',scene:Scene|undefined,editor=new FilmEditor(),points=0,total=0,sequence=0,lastSeq=-1;
  let clock=-Infinity,switchAt=Infinity,deskKey='';
  const motionHistory=new ContactMotionHistory();
  let witness:{cut:Cut;due:number;bestGap:number}|undefined;
  let approach:{cut:Cut;target?:string;bestGap:number;gap:number}|undefined;
  function record(c:CinemaShot|undefined,time:number){if(!scene)return;clock=time;
    const desk={decision:editor.decision,standby:editor.preview};const signature=JSON.stringify(desk);
    if(signature!==deskKey){deskKey=signature;scene.desk.push({...desk,time});}
    if(c){const cut:Cut={...c,time};scene.cuts.push(cut);editor.applied(c.id,time);witness=undefined;approach=undefined;
      if(holdThroughCrossing(c.reason)||c.reason==='weapon-outcome')cut.lastFix=scene.frames.at(-1)?.actors.find(a=>a.id===c.subject);
      if(holdThroughCrossing(c.reason))approach={cut,bestGap:Infinity,gap:Infinity};
      if(c.reason==='weapon-outcome'){witness={cut,due:time+2.8,bestGap:Infinity};editor.witness(c.id,c.subject,time,false);}}}
  function advance(time:number){for(;;){const due=Math.min(...[editor.pendingDeadline,editor.sceneDeadline,switchAt,witness?.due].filter((d):d is number=>d!==undefined&&d>clock));
    if(due>=time||!Number.isFinite(due))return;if(due===switchAt)switchAt=Infinity;
    if(witness&&due===witness.due){const {cut}=witness;witness=undefined;record(editor.witness(cut.id,cut.subject,due,true),due);}else record(editor.expire(due),due);}}
  for await(const line of lines){
    if(!line.includes('"own_units"')&&!line.includes('"cinematic_director"')&&!line.includes('"recording_gap"')&&!line.includes('"companion_reattach"')&&!line.includes('"companion_session"'))continue;
    let s:Row;try{s=JSON.parse(line);}catch{reel.skipped++;scene=undefined;continue;}
    if(s?.event==='recording_gap'||s?.event==='companion_reattach'){scene=undefined;continue;}
    if(s?.event==='companion_session'){reel.title=s.title;continue;}
    if(s?.event==='cinematic_director'){
      const f=scene?.frames.at(-1);if(!scene||!f||!f.rate||s.snapshot_sequence!==lastSeq)continue;
      if(!['cue','beat','lock_state'].includes(s.stage))continue;
      const sim=finite(s.native_simulation_s)??f.sim,now=Math.max(clock,f.time+Math.max(0,sim-f.sim)/f.rate);advance(now);clock=now;switchAt=Math.min(switchAt,now+.035);
      if((s.stage==='cue'||s.stage==='beat')&&typeof s.subject==='string'){
        scene.events.push({time:now,sim,kind:s.reason,subject:s.subject});
        if(s.stage==='cue'&&s.reason==='bomb-release')record(editor.detail(s.subject,s.reason,s.other??'',now),now);
        else editor.collect(()=>s.stage==='cue'?editor.detail(s.subject,s.reason,s.other??'',now):editor.native(s.subject,s.reason,now,s.sequence,s.other));}
      if(s.stage==='lock_state'&&Array.isArray(s.locks)){
        const locks=s.locks.filter((l:Row)=>l&&typeof l.shot==='string'&&typeof l.launcher==='string').slice(0,64);
        editor.collect(()=>editor.weaponLocks(locks,now));}
      continue;
    }
    if(!s||!Number.isSafeInteger(s.snapshot_sequence)||!Array.isArray(s.own_units)||!Array.isArray(s.contacts)||finite(s.simulation_s)===undefined)continue;
    const nextKey=`${s.session_id}:${s.scene_generation}`,previous=scene?.frames.at(-1),rate=finite(s.simulation_rate)??1;
    const dt=previous?(s.simulation_s-previous.sim)/Math.max(1,previous.rate||rate):0;
    if(!scene||nextKey!==key||dt<0||dt>5){key=nextKey;editor=new FilmEditor();motionHistory.clear();sequence=0;clock=-Infinity;switchAt=Infinity;witness=undefined;approach=undefined;deskKey='';scene={label:`Segment ${reel.scenes.length+1} · scene ${s.scene_generation}`,frames:[],cuts:[],events:[],desk:[]};reel.scenes.push(scene);}
    const delta=scene.frames.length?dt:0,time=(scene.frames.at(-1)?.time??0)+delta;
    if(total+delta>limit||points>750_000){reel.limited=true;break;}total+=delta;
    if(previous?.rate)advance(time);
    const eligible=new Set(s.contacts.filter((c:Row)=>c.affiliation===3&&c.details?.identification===3&&c.details?.track_state===1).map((c:Row)=>c.track_id));
    const destroyed=new Set(s.own_units.filter((u:Row)=>u.tactical_state?.damage_state==='destroyed').map((u:Row)=>u.actor_id));
    const carriers=new Set(s.own_units.filter((u:Row)=>u.kind===1&&u.tactical_state?.flight_deck?.deck_kind==='carrier').map((u:Row)=>u.actor_id));
    const actors:Actor[]=[];const bombs=new Set((s.own_weapons_in_flight??[]).filter((w:Row)=>filmStore(w.weapon_domain,w.weapon_type)==='bomb').map((w:Row)=>w.shot_id));
    motionHistory.observe(s);const motions=estimatedContactMotions(motionHistory,s);
    for(const p of snapshotPlot(s,motions)){
      if(!p.position||Math.abs(p.position[0])>180||Math.abs(p.position[1])>90||destroyed.has(p.id)||p.kind==='Contact'&&!eligible.has(p.id))continue;
      const h=finite(p.details?.heightFt);actors.push({id:p.id,label:p.label,domain:bombs.has(p.id)?'bomb':p.domain,estimated:p.kind==='Contact',lat:p.position[1],lon:p.position[0],...(carriers.has(p.id)?{carrier:true}:{}),
        height:h===undefined?undefined:h*.3048,heading:finite(p.heading)??finite(p.details?.courseDeg),knots:finite(p.details?.speedKnots)});
    }
    const frame={actors,time,sim:s.simulation_s,rate};if(scene.frames.at(-1)?.time===time)scene.frames.pop();scene.frames.push(frame);
    lastSeq=s.snapshot_sequence;
    const crossing=(witness??approach)?.cut;
    const waitingForDrop=crossing?.reason==='bomb-drop'&&!crossing.lastFix&&!actors.some(a=>a.id===crossing.subject);
    if(waitingForDrop){
      // Release cues can lead the first positioned snapshot. No picture yet does
      // not mean the bomb has ended, and no position means there is no hold to show.
      if(time-crossing.time>1.5){approach=undefined;record(editor.lostWeapon(crossing.id,crossing.subject,Math.max(time,clock)),Math.max(time,clock));}
    }else if(crossing&&crossing.settledAt===undefined){const cut=crossing,a=actors.find(a=>a.id===cut.subject);
      const targetAnchored=cut.reason==='weapon-terminal'&&!!cut.secondary&&!cut.subject.startsWith('shot-')&&(cut.secondary.startsWith('shot-')||cut.move==='air-impact-target'||cut.move==='air-impact-flyby'||cut.move==='air-mount-aft'||cut.move==='air-mount-tail-fwd');
      const weaponId=targetAnchored?cut.secondary!:cut.subject;
      const wa=actors.find(x=>x.id===weaponId);
      const w=(s.own_weapons_in_flight??[]).find((w:Row)=>w.shot_id===weaponId);
      if(cut.reason==='bomb-drop'&&a&&!cut.lastFix){
        if(actors.some(a=>a.id===w?.target_track_id))cut.secondary=w.target_track_id;
        if(cut.other&&time>cut.time&&time-cut.time<=1.5){
          const plane=sampleActor(scene,cut.time,cut.other);
          if(plane)cut.dropStart={at:time,from:{...a,lat:plane.lat,lon:plane.lon,height:plane.height??a.height,heading:plane.heading??a.heading},first:a};}}
      if(a)cut.lastFix=a;
      const contact=w?.target_track_id&&s.contacts.find((c:Row)=>c.track_id===w.target_track_id&&c.details?.track_state===1);
      const gap=w?reportedWeaponGap(w,contact||undefined):Infinity;let passed=false,near=false;
      if(approach&&approach.target!==w?.target_track_id){approach.target=w?.target_track_id;approach.bestGap=approach.gap=Infinity;}
      const sample=witness??approach;
      if(sample&&Number.isFinite(gap)){
        passed=gap>sample.bestGap+Math.max(8,sample.bestGap*.16);
        sample.bestGap=Math.min(sample.bestGap,gap);
        if(approach){const closing=delta>0?(approach.gap-gap)/delta:0;
          const rideAllWay=targetAnchored||cut.move==='weapon-ride';
          const airTarget=contact?.details?.reported_type==='aircraft'||contact?.details?.reported_type==='helicopter';
          const window=rideAllWay?0:cut.reason==='bomb-drop'?.35*closing:cut.move==='torpedo-chase'?.8*closing:airTarget?Math.min(260,Math.max(90,.22*closing)):Math.min(2500,Math.max(100,.8*closing));
          near=!rideAllWay&&Number.isFinite(closing)&&closing>0&&gap<=window;approach.gap=gap;}}
      const ended=(s.battlefield_events??[]).find((e:Row)=>e.sequence>sequence&&e.shot_id===cut.action&&['weapon_hit','own_weapon_intercepted'].includes(e.kind));
      const endingSim=finite(ended?.simulation_s);
      const endingTime=endingSim===undefined?time:Math.max(cut.time,time-Math.max(0,s.simulation_s-endingSim)/Math.max(1,previous?.rate||rate));
      const settled=!a||(targetAnchored&&!wa)||passed&&cut.reason!=='bomb-drop'||!!ended;
      if(approach&&(near||settled)){
        cut.plantedAt=endingTime;
        witness={cut,due:time+2.8,bestGap:approach.bestGap};approach=undefined;editor.witness(cut.id,cut.subject,Math.max(time,clock),false);}
      if(witness&&settled){
        if(!targetAnchored&&ended?.kind==='weapon_hit'&&previous)cut.impact=hitPreview(cut,ended,previous,endingTime);
        cut.settledAt=Math.max(cut.plantedAt??cut.time,endingTime);witness.due=Math.max(cut.settledAt+3.2,Math.max(time,clock)+.001);}}
    for(const e of s.battlefield_events??[]){if(!Number.isSafeInteger(e.sequence)||e.sequence<=sequence)continue;sequence=e.sequence;
      if(typeof e.kind!=='string'||(e.simulation_s??s.simulation_s)<scene.frames[0].sim)continue;
      scene.events.push({time,sim:e.simulation_s??s.simulation_s,kind:e.kind,subject:[e.actor_id,e.launcher_id,e.track_id,e.deck_actor_id].find(id=>actors.some(a=>a.id===id))});}
    switchAt=Infinity;const now=Math.max(time,clock);record(editor.observe(s,now,c=>motions[c.track_id]?.courseDeg),now);
    points+=actors.length;reel.samples++;
  }
  if(!reel.scenes.some(s=>s.frames.some(f=>f.actors.length)))throw Error('No positioned subjects in companion snapshots. Choose a match .jsonl file.');
  return reel;
}

function interval(scene:Scene,t:number,outgoing=false){
  const frames=scene.frames;let lo=0,hi=frames.length;while(lo<hi){const m=(lo+hi)>>>1,at=frames[m].time;if(at<t||at===t&&!outgoing)lo=m+1;else hi=m;}
  const i=Math.max(0,lo-1),a=frames[i],b=frames[i+1];const f=b?Math.max(0,Math.min(1,(t-a.time)/(b.time-a.time))):0;
  return {i,a,b,f};
}
function interpolate(x:Actor,y:Actor|undefined,f:number){if(!y)return x;
    const dlon=wrap(y.lon-x.lon),dlat=y.lat-x.lat;
    const heading=x.heading??(Math.abs(dlat)+Math.abs(dlon)>1e-8?Math.atan2(dlon*Math.cos(x.lat*Math.PI/180),dlat)*180/Math.PI:undefined);
    const horizontal=111195*Math.hypot(dlat,dlon*Math.cos(x.lat*Math.PI/180));
    return {...x,lat:x.lat+f*dlat,lon:wrap(x.lon+f*dlon),height:x.height!=null&&y.height!=null?x.height+f*(y.height-x.height):x.height,
      climb:(x.domain==='missile'||x.domain==='torpedo'||x.domain==='bomb')&&x.height!=null&&y.height!=null?Math.atan2(y.height-x.height,horizontal)*180/Math.PI:undefined,
      heading:heading!=null&&y.heading!=null?heading+f*wrap(y.heading-heading):heading};
}
export function sampleActor(scene:Scene,t:number,id:string,outgoing=false){const {a,b,f}=interval(scene,t,outgoing),x=a.actors.find(v=>v.id===id);
  const cut=at(scene.cuts,t),hit=cut?.impact;
  if(hit?.from.id===id&&(t>hit.fromTime||t===hit.fromTime&&!outgoing)&&t<=hit.at)return interpolate(hit.from,hit.point,(t-hit.fromTime)/(hit.at-hit.fromTime));
  if(cut?.subject===id&&cut.dropStart&&t<=cut.dropStart.at)return interpolate(cut.dropStart.from,cut.dropStart.first,(t-cut.time)/(cut.dropStart.at-cut.time));
  return x&&interpolate(x,b?.actors.find(v=>v.id===id),f);}
export function sample(scene:Scene,t:number){const {i,a,b,f}=interval(scene,t);
  const next=new Map(b?.actors.map(x=>[x.id,x]));const actors=a.actors.map(x=>interpolate(x,next.get(x.id),f));
  const cut=at(scene.cuts,t),hit=cut?.impact;
  if(cut?.dropStart&&t<cut.dropStart.at&&!actors.some(actor=>actor.id===cut.subject)){
    actors.push(interpolate(cut.dropStart.from,cut.dropStart.first,(t-cut.time)/(cut.dropStart.at-cut.time)));}
  if(hit&&t>=hit.fromTime){
    const index=actors.findIndex(actor=>actor.id===hit.from.id);
    if(index>=0){if(t>=hit.at)actors.splice(index,1);else actors[index]=interpolate(hit.from,hit.point,(t-hit.fromTime)/(hit.at-hit.fromTime));}
    if(!actors.some(actor=>actor.id===hit.target.id))actors.push({...hit.target,estimated:true});
  }
  return {actors,index:i,time:t,sim:a.sim+(b?f*(b.sim-a.sim):0),rate:a.rate,cut};
}
