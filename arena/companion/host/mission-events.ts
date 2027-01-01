import type {Row} from '../shared/replay.ts';
import {reportedAffiliation,reportedAffiliationBasis,reportedIdentification,reportedContactPoint} from './contacts.ts';
import type {Ownership} from '../shared/ownership.ts';
import {ContactBubbles,retainContactEvidence,type ReadContactSpeed} from './contact-wakes.ts';
import {TheaterContactDigest} from './theater-contact-digest.ts';
import {reportedReceipt} from '../shared/feed-display.ts';
import {isReturningToBase} from '../shared/aircraft-recovery.ts';
import {filmStore} from '../shared/cinematic.ts';
import {distanceNmi,validPoint,type Point} from './point-ref.ts';
import {briefingTextBody,snapshotBriefing,stripRichText} from '../shared/mission-briefing.ts';

export type MissionEvent=Row & {kind:string;simulation_s:number};
const objectiveStates=['active','completed','failed','cancelled'] as const;
export const reportedObjectiveState=(code:number):typeof objectiveStates[number]|'unknown'=>objectiveStates[code-1]??'unknown';
type Routing={actors?:string[];theater?:boolean;theaterOnly?:boolean;taskOnly?:boolean;plotWake?:'watched'|'task-watch';owner?:string;landedOwner?:string;fallbackOwners?:string[];skipOwner?:string;skipTheater?:boolean;plannedActors?:string[];loopStep?:boolean;wakeRequested?:boolean;salvoRepeat?:boolean};
type Alert=Routing & {event:MissionEvent};
type Warning={key:string;deferredFor?:string|null};
type LandWarningState={active:boolean;lastAt:number;lastDist:number};
type WaypointWakeLeg={point:Point;wake:boolean};
export type WaypointWakeSnapshot={taskId?:string;legs:WaypointWakeLeg[]}|undefined;
type ActiveSalvo={owner?:string;weapon_name:string;shots:Set<string>;shotLaunchers:Map<string,string>;activeShots:Set<string>;hitShots:Set<string>;interceptedShots:Set<string>;destroyedTracks:Set<string>;launcher_ids:string[];track_ids:string[];last_s:number;earlyInterceptFlushed:boolean;emptySinceSeq?:number;emptySinceAt?:number};
const localEvents=new Set(['own_unit_hit','own_unit_destroyed','own_aircraft_took_off','own_aircraft_landed','final_waypoint_reached','waypoint_finished_unconfirmed']);
const routeEvents=new Set(['waypoint_arrived','final_waypoint_reached','waypoint_finished_unconfirmed','attack_waypoint_triggered']);
const strategicEvents=new Set(['own_unit_destroyed','own_aircraft_landed']);
const bufferSize=128;
const markWindowSimS=30;
const warningCooldownSimS=45;
const gunfireWarningCooldownsSimS=[120,240] as const;
const ongoingAlertResetSimS=300;
const hitCooldownSimS=30;
const repeatHitCooldownsSimS=[hitCooldownSimS,120,240] as const;
const interceptBundleMaxSimS=30;
const interceptCooldownSimS=45;
const salvoCooldownSimS=45;
const bingoCooldownSimS=60;
const fastUnknownAirKnots=500;
const waypointWakeMatchNmi=0.1;
const targetFixSameKindCooldownSimS=60;
const targetFixFlipCooldownSimS=30;
const landWakeMaxNmi=5;
const landUrgentNmi=2;
const landCooldownSimS=60;
const landWaypointMarginNmi=0.5;
const reportKey=(r:Row)=>JSON.stringify([r.kind,r.time,r.text_chunks]);
const usableFix=(c:Row)=>!!reportedContactPoint(c)&&c.details?.track_state!==2&&c.details?.track_state!==3;
export const isThreatWarning=(e:MissionEvent)=>e.kind==='own_unit_missile_inbound'||e.kind==='own_unit_sam_inbound'||
  e.kind==='own_unit_torpedo_inbound'||e.kind==='own_unit_under_fire';
export const isTargetFixEvent=(e:MissionEvent)=>e.kind==='target_fix_lost'||e.kind==='target_fix_regained';
export const isGroundedAircraft=(u:Row)=>(u.kind===3||u.kind===4)&&(u.tactical_state?.in_flight===false||(u.platform_controls?.activity??u.tactical_state?.activity)==='NoMotionController');
const isBingoFuel=(u:Row)=>/^bingofuel$/i.test(String(u.platform_controls?.activity??u.tactical_state?.activity??'').replace(/[\s_-]+/g,''));

function isOffensiveSalvoWeapon(w:Row,targetType?:string){
  if(targetType==='missile'||targetType==='torpedo'||targetType==='aircraft'||targetType==='helicopter')return false;
  const label=typeof w.weapon_type==='string'?w.weapon_type:'';
  if(/\b(?:projectile|shell|gun|ciws|cannon|autocannon|rocket|sonobuoy|chaff|flare|noisemaker|moss|decoy|fuel\s*tank|paratrooper)\b/i.test(label))return false;
  const kind=filmStore(w.weapon_domain,w.weapon_type);
  if(kind==='rocket')return false;
  const offensiveLabel=/\b(?:bomb|lgb|cluster|depth\s*charge|rbu|asroc|mortar|missile|torpedo|asm|ashm|agm|ssm|slcm|alcm|tlam|arm)\b/i.test(label);
  if(!kind&&!offensiveLabel&&(w.weapon_domain!==undefined||typeof w.weapon_type==='string'))return false;
  if(targetType!=='surface'&&targetType!=='land'&&/\b(?:sam|aam|anti[- ]?air)\b/i.test(label))return false;
  return true;
}

function waypointStopsBeforeLand(unit:Row,landDistanceNmi:number){
  if(landDistanceNmi<=landUrgentNmi||!validPoint(unit.position))return false;
  const first=unit.waypoint_queue?.[0];
  if(!first||first.kind!=='navigate'||!validPoint(first.point))return false;
  return distanceNmi(unit.position,first.point)+landWaypointMarginNmi<=landDistanceNmi;
}

function activeTargetTracks(unit:Row):string[]{
  return [unit.tactical_state?.activity_target_track_id,
    ...(unit.native_route??[]).flatMap((l:Row)=>[l.attack?.track_id,l.visual_track_id]),
    ...(unit.native_engagements??[]).map((e:Row)=>e.track_id)].filter(id=>typeof id==='string');
}

function deferredWaypoint({event,loopStep,wakeRequested}:Alert){
  const actions=event.waypoint_actions;
  if(event.kind==='attack_waypoint_triggered')return actions?.length===1&&actions[0]==='sonobuoy_drop';
  if(wakeRequested)return false;
  return loopStep||event.kind==='waypoint_arrived'&&!(Array.isArray(actions)&&actions.length);
}

function loopArrival(event:MissionEvent,current:Row,previous:Row|undefined){
  if(event.kind!=='waypoint_arrived'&&event.kind!=='final_waypoint_reached')return false;
  const owner=(frame?:Row)=>frame?.own_units?.find((u:Row)=>u.actor_id===event.actor_id&&
    u.owned_tasks?.some((task:Row)=>task.kind===1&&task.task_id===event.task_id));
  const now=owner(current),before=owner(previous);
  // Routes can keep their ID across revisions. Wake if the snapshots disagree about looping.
  return !!(now||before)&&(!now||now.native_route_loop===true)&&(!before||before.native_route_loop===true);
}

/** Compare consecutive player-side observations, not agent reads. Retain short-lived facts while a turn is busy. */
export class MissionEvents {
  readonly theaterDigest=new TheaterContactDigest();
  private readonly readSpeed?:ReadContactSpeed;
  private readonly singleCommander:boolean;
  private bubbles:ContactBubbles;
  constructor(readSpeed?:ReadContactSpeed,singleCommander=false){
    this.readSpeed=readSpeed;
    this.singleCommander=singleCommander;
    this.bubbles=new ContactBubbles(singleCommander);
  }
  private owners:Ownership={};
  setOwners(next:Ownership){
    const changed=new Set<string>();
    for(const id of new Set([...Object.keys(next),...Object.keys(this.owners)]))if(this.owners[id]!==next[id]){
      this.lastWarningAt.delete(this.owners[id]);this.lastWarningAt.delete(next[id]);
      this.lastHitAt.delete(this.owners[id]);this.lastHitAt.delete(next[id]);
      this.lastFixChange.delete(this.owners[id]);this.lastFixChange.delete(next[id]);
      this.lastBingoAt.delete(this.owners[id]);this.lastBingoAt.delete(next[id]);
      this.landWarnings.delete(id);
      if(this.owners[id])changed.add(this.owners[id]);if(next[id])changed.add(next[id]);
    }
    if(changed.size){this.bubbles.retainOwners(next,changed);
      const active=new Set(Object.values(next));
      for(const key of this.lastSalvoAt.keys()){
        const prefix=key.slice(0,key.indexOf(':'));
        if(prefix&&changed.has(prefix))this.lastSalvoAt.delete(key);
      }
      this.alerts=this.alerts.flatMap(a=>{
        const warning=this.warnings.get(a.event),actor=a.event.actor_id;
        if(warning&&next[actor]!==this.owners[actor]){
          // Retire historical throttled warnings on handoff instead of replaying stale alerts.
          if(warning.deferredFor!==undefined&&this.previous&&this.previous.simulation_s-a.event.simulation_s>=warningCooldownSimS)
            this.heardWarnings.add(a.event);
          else warning.deferredFor=undefined;
        }
        let cleaned=a.landedOwner&&!active.has(a.landedOwner)?{...a,landedOwner:undefined}:a;
        if(cleaned.fallbackOwners?.length){
          const kept=cleaned.fallbackOwners.filter(o=>active.has(o));
          cleaned={...cleaned,fallbackOwners:kept.length?kept:undefined};
        }
        if(cleaned.theaterOnly&&cleaned.event.kind==='contact_became_relevant'){
          const event=retainContactEvidence(cleaned.event,id=>next[id]===undefined);
          return event?[{...cleaned,event}]:[];
        }
        if(!cleaned.owner||!changed.has(cleaned.owner))return [cleaned];
        if(cleaned.event.kind==='contact_became_relevant'){
          const event=retainContactEvidence(cleaned.event,id=>next[id]===cleaned.owner);
          return event?[{...cleaned,event}]:[];
        }
        if(cleaned.actors&&!cleaned.fallbackOwners?.includes(cleaned.owner))
          return cleaned.actors.some(id=>next[id]===cleaned.owner)?[cleaned]:[];
        return active.has(cleaned.owner)?[cleaned]:[];
      });
      for(const owner of this.taskEvictions.keys())if(!active.has(owner))this.taskEvictions.delete(owner);
    }
    this.owners=next;
  }
  private previous?:Row;
  private objectives=new Map<string,number>();
  private objectivesKnown=false;
  private reports=new Set<string>();
  private lastReports:Row[]=[];
  private lastBriefingBody?:string;
  private landWarnings=new Map<string,LandWarningState>();
  private destroyedActors=new Set<string>();
  private landedActors=new Set<string>();
  private lastAffiliation=new Map<string,ReturnType<typeof reportedAffiliation>>();
  private nativeSequence=0;
  private alerts:(Alert & {id:number})[]=[];
  private heardWarnings=new WeakSet<MissionEvent>();
  private warnings=new WeakMap<MissionEvent,Warning>();
  private lastWarningAt=new Map<string|undefined,Map<string,{at:number;streak:number}>>();
  private lastHitAt=new Map<string|undefined,Map<string,{at:number;streak:number}>>();
  private lastFixChange=new Map<string|undefined,Map<string,{kind:string;at:number}>>();
  private pendingMarks=new Map<string,{affiliation:string;at:number;owner?:string}>();
  private shotInfo=new Map<string,{weapon_name?:string;target_track_id?:string;target_is_missile:boolean}>();
  private pendingIntercepts=new Map<string,{owner?:string;weapon_name:string;count:number;launcher_ids:string[];track_ids:string[];first_s:number;last_s:number}>();
  private lastInterceptAt=new Map<string,number>();
  private readyDeckGroups=new Set<string>();
  private waypointWakes=new Map<string,{taskId?:string;legs:WaypointWakeLeg[]}>();
  private lastBingoAt=new Map<string|undefined,Map<string,number>>();
  private activeSalvos=new Map<string,ActiveSalvo>();
  private shotSalvo=new Map<string,string>();
  private lastSalvoAt=new Map<string,number>();
  private fastUnknownNotified=new Set<string>();
  seedGroupBubbles(owner:string,s:Row){this.bubbles.seedOwner(s,owner,this.owners,this.readSpeed);}
  snapshotWaypointWakes(actorId:string):WaypointWakeSnapshot{
    const entry=this.waypointWakes.get(actorId);
    return entry?{taskId:entry.taskId,legs:entry.legs.map(l=>({point:l.point,wake:l.wake}))}:undefined;
  }
  restoreWaypointWakes(actorId:string,saved:WaypointWakeSnapshot){
    if(saved)this.waypointWakes.set(actorId,{taskId:saved.taskId,legs:saved.legs.map(l=>({point:l.point,wake:l.wake}))});
    else this.waypointWakes.delete(actorId);
  }
  confirmWaypointWakes(actorId:string,taskId?:string){
    const entry=this.waypointWakes.get(actorId);
    if(entry&&taskId)entry.taskId=taskId;
  }
  setWaypointWakes(actorId:string,legs:WaypointWakeLeg[],keepActiveLeg=false,taskId?:string){
    const prev=this.waypointWakes.get(actorId);
    const kept=keepActiveLeg&&prev?.legs.length?[prev.legs[0]]:[];
    const next=[...kept,...legs];
    if(next.some(l=>l.wake))this.waypointWakes.set(actorId,{taskId:taskId??(keepActiveLeg?prev?.taskId:undefined),legs:next});
    else this.waypointWakes.delete(actorId);
  }
  clearWaypointWakes(actorId:string){this.waypointWakes.delete(actorId);}
  recordContactMark(trackId:string,affiliation:string,at:number,owner?:string){this.pendingMarks.set(trackId,{affiliation,at,owner});}
  clearContactMark(trackId:string,affiliation:string){
    const entry=this.pendingMarks.get(trackId);
    if(entry&&entry.affiliation===affiliation)this.pendingMarks.delete(trackId);
  }
  private consumeContactMark(trackId:string,affiliation:string,at:number){
    const entry=this.pendingMarks.get(trackId);
    if(!entry)return;
    if(at<entry.at||at-entry.at>markWindowSimS){this.pendingMarks.delete(trackId);return;}
    if(entry.affiliation!==affiliation)return;
    this.pendingMarks.delete(trackId);return entry;
  }
  private warningCooldown(event:MissionEvent,streak:number){
    if(event.kind!=='own_unit_under_fire')return warningCooldownSimS;
    return gunfireWarningCooldownsSimS[Math.min(Math.max(0,streak-1),gunfireWarningCooldownsSimS.length-1)];
  }
  private warningThrottled(event:MissionEvent,owner?:string){
    const warning=this.warnings.get(event);if(!warning)return false;
    if(warning.deferredFor===(owner??null))return true;
    const prev=this.lastWarningAt.get(owner)?.get(warning.key);
    if(!prev||event.simulation_s<prev.at||event.simulation_s-prev.at>=this.warningCooldown(event,prev.streak))return false;
    warning.deferredFor=owner??null;
    return true;
  }
  // Unheard threats follow a live handoff. Pruning a casualty must never reissue them to Theater.
  retiredWarning(e:MissionEvent){return this.heardWarnings.has(e)||this.destroyedActors.has(e.actor_id);}
  isDestroyed(actorId:string){return this.destroyedActors.has(actorId);}
  isLanded(actorId:string){return this.landedActors.has(actorId);}
  shouldSteerWarning(event:MissionEvent,owner?:string){
    if(!isThreatWarning(event)||this.retiredWarning(event))return false;
    if(event.kind!=='own_unit_under_fire')return true;
    const warning=this.warnings.get(event);if(!warning)return true;
    const prev=this.lastWarningAt.get(owner)?.get(warning.key);
    return !prev||event.simulation_s<prev.at||event.simulation_s-prev.at>=ongoingAlertResetSimS;
  }
  private hitThrottled(event:MissionEvent,owner?:string,batchHits?:Map<string,number>){
    if(event.kind!=='own_unit_hit'||typeof event.actor_id!=='string'||!event.actor_id)return false;
    const batchAt=batchHits?.get(event.actor_id);
    if(batchAt!==undefined&&event.simulation_s>=batchAt&&event.simulation_s-batchAt<hitCooldownSimS)return true;
    const prev=this.lastHitAt.get(owner)?.get(event.actor_id);
    if(!prev||event.simulation_s<prev.at)return false;
    const cooldown=repeatHitCooldownsSimS[Math.min(Math.max(0,prev.streak-1),repeatHitCooldownsSimS.length-1)];
    return event.simulation_s-prev.at<cooldown;
  }
  private targetFixThrottled(event:MissionEvent,owner?:string,now?:number){
    if(!isTargetFixEvent(event)||typeof event.track_id!=='string'||!event.track_id)return false;
    const prev=this.lastFixChange.get(owner)?.get(event.track_id);
    const at=now!==undefined&&now>event.simulation_s?now:event.simulation_s;
    if(!prev||at<prev.at)return false;
    const cooldown=prev.kind===event.kind?targetFixSameKindCooldownSimS:targetFixFlipCooldownSimS;
    return at-prev.at<cooldown;
  }
  warningOwnedBy(e:MissionEvent,owner?:string){return this.owners[e.actor_id]===owner&&!this.retiredWarning(e);}
  acknowledgeWarnings(events:MissionEvent[],owner?:string){
    for(const e of events)if(this.warningOwnedBy(e,owner)){
      this.heardWarnings.add(e);
      const warning=this.warnings.get(e);
      if(warning){
        let last=this.lastWarningAt.get(owner);
        if(!last){last=new Map();this.lastWarningAt.set(owner,last);}
        const prev=last.get(warning.key);
        if(!prev||e.simulation_s>prev.at){
          const streak=prev&&e.simulation_s-prev.at<ongoingAlertResetSimS?prev.streak+1:1;
          last.set(warning.key,{at:e.simulation_s,streak});
        }
      }
    }
  }
  acknowledgeHits(events:MissionEvent[],owner?:string){
    for(const e of events)if(e.kind==='own_unit_hit'&&typeof e.actor_id==='string'&&e.actor_id&&(this.owners[e.actor_id]===owner||(typeof e.launcher_id==='string'&&this.owners[e.launcher_id]===owner))){
      let last=this.lastHitAt.get(owner);
      if(!last){last=new Map();this.lastHitAt.set(owner,last);}
      const prev=last.get(e.actor_id);
      if(!prev||e.simulation_s>prev.at){
        const streak=prev&&e.simulation_s-prev.at<ongoingAlertResetSimS?prev.streak+1:1;
        last.set(e.actor_id,{at:e.simulation_s,streak});
      }
    }
  }
  acknowledgeTargetFixChanges(events:MissionEvent[],owner?:string){
    for(const e of events)if(isTargetFixEvent(e)&&typeof e.track_id==='string'&&e.track_id){
      let last=this.lastFixChange.get(owner);
      if(!last){last=new Map();this.lastFixChange.set(owner,last);}
      const prev=last.get(e.track_id);
      if(!prev||e.simulation_s>=prev.at)last.set(e.track_id,{kind:e.kind,at:e.simulation_s});
    }
  }
  private losses:MissionEvent[]=[];
  private theaterEviction=0;
  private allTasksEviction=0;
  private taskEvictions=new Map<string,number>();
  recoveryFacts(cursor:number,owner?:string){return {alert_history_incomplete:this.hasGap(cursor,owner),recent_confirmed_losses:[...this.losses]};}
  hasGap(cursor:number,owner?:string){
    return cursor<(owner===undefined?this.theaterEviction:Math.max(this.allTasksEviction,this.taskEvictions.get(owner)??0));
  }
  private trim(){
    if(this.alerts.length<=bufferSize)return;
    // Recovery is itself a wake. Count lost alerts for their recipients, not
    // every commander sharing the ring (and not rows invalidated by a handoff).
    for(const a of this.alerts.splice(0,this.alerts.length-bufferSize)){
      if(isThreatWarning(a.event)&&this.retiredWarning(a.event))continue;
      if(a.salvoRepeat||deferredWaypoint(a)||this.warningThrottled(a.event,this.owners[a.event.actor_id])||this.hitThrottled(a.event,this.owners[a.event.actor_id]))continue;
      const singleWatch=this.singleCommander&&!a.skipTheater&&a.plotWake==='task-watch'&&a.plannedActors?.some(id=>!this.owners[id])===true&&!(isTargetFixEvent(a.event)&&this.targetFixThrottled(a.event,undefined));
      if(!a.taskOnly&&!a.skipTheater&&(a.plotWake!=='task-watch'||singleWatch)&&(!a.actors||a.theater||a.event.kind==='contact_destroyed'||a.actors.some(id=>!this.owners[id])))this.theaterEviction=a.id;
      if(a.theaterOnly)continue;
      if(a.owner)this.taskEvictions.set(a.owner,a.id);
      else if(a.plotWake){for(const actor of a.plannedActors??[]){const owner=this.owners[actor];if(owner&&!(isTargetFixEvent(a.event)&&this.targetFixThrottled(a.event,owner)))this.taskEvictions.set(owner,a.id);}}
      else if(a.actors||a.fallbackOwners){
        for(const id of a.actors??[]){const owner=this.owners[id];if(owner)this.taskEvictions.set(owner,a.id);}
        const active=new Set(Object.values(this.owners));
        if(a.landedOwner&&a.landedOwner!=='Player'&&active.has(a.landedOwner))this.taskEvictions.set(a.landedOwner,a.id);
        for(const owner of a.fallbackOwners??[])if(owner!=='Player'&&active.has(owner))this.taskEvictions.set(owner,a.id);
      }
      else this.allTasksEviction=a.id;
    }
  }
  private serial=0;
  get cursor(){return this.serial;}

  observe(s:Row,enabled:boolean,openingWarningsAfter?:number){
    const before=this.previous;this.previous=s;
    const same=!!before&&before.session_id===s.session_id&&before.scene_generation===s.scene_generation;
    if(!same){this.objectives.clear();this.objectivesKnown=false;this.reports.clear();this.lastReports=[];this.lastBriefingBody=undefined;this.lastAffiliation.clear();this.nativeSequence=0;this.alerts=[];this.losses=[];this.landWarnings.clear();this.destroyedActors.clear();this.landedActors.clear();this.shotInfo.clear();this.pendingIntercepts.clear();this.lastInterceptAt.clear();this.readyDeckGroups.clear();this.waypointWakes.clear();this.lastBingoAt.clear();this.activeSalvos.clear();this.shotSalvo.clear();this.lastSalvoAt.clear();this.fastUnknownNotified.clear();}
    const rewind=same&&(s.simulation_s<before.simulation_s||s.snapshot_sequence<before.snapshot_sequence);
    const discontinuity=!same||!enabled||rewind||s.snapshot_sequence>before.snapshot_sequence+1;
    if(discontinuity){
      this.bubbles.clear();this.theaterDigest.clear();
    }
    if(!same||!enabled){this.taskEvictions.clear();this.theaterEviction=this.allTasksEviction=this.serial;}
    if(!same||!enabled||rewind){this.lastWarningAt.clear();this.lastHitAt.clear();this.lastFixChange.clear();this.landWarnings.clear();this.pendingMarks.clear();this.pendingIntercepts.clear();this.lastInterceptAt.clear();this.readyDeckGroups.clear();this.waypointWakes.clear();this.lastBingoAt.clear();this.activeSalvos.clear();this.shotSalvo.clear();this.lastSalvoAt.clear();this.fastUnknownNotified.clear();}
    if(!enabled){this.alerts=[];this.landWarnings.clear();this.shotInfo.clear();}
    const add=(event:MissionEvent,routing:Routing={},openingWarning=false)=>{
      if(enabled&&(same||openingWarning))this.alerts.push({id:++this.serial,event,...routing});
    };
    const at=s.simulation_s;
    if(s.player_objectives?.known===true){
      for(const o of s.player_objectives.entries??[]){
        const old=this.objectives.get(o.objective_id),state=reportedObjectiveState(o.state);
        if(state==='unknown')continue;
        if(old!==o.state&&(this.objectivesKnown||state!=='active'))add({kind:'objective_changed',simulation_s:at,objective_id:o.objective_id,
          name:o.text_chunks?.join(''),previous_state:old===undefined?null:reportedObjectiveState(old),state});
        this.objectives.set(o.objective_id,o.state);
      }
      this.objectivesKnown=true;
    }
    const briefBody=briefingTextBody(snapshotBriefing(s));
    if(briefBody){
      if(this.lastBriefingBody!==undefined&&briefBody!==this.lastBriefingBody){
        const key=JSON.stringify(['briefing_update',briefBody]);
        if(!this.reports.has(key)){
          this.reports.add(key);
          add({kind:'mission_report',simulation_s:at,report_kind:'briefing',time:null,text:briefBody,truncated:false});
        }
      }
      this.lastBriefingBody=briefBody;
    }
    const reportList:Row[]=s.mission_reports??[];
    const sameReports=reportList.length===this.lastReports.length&&reportList.every((r,i)=>{
      const prev=this.lastReports[i];
      return r.kind===prev.kind&&r.time===prev.time&&r.text_chunks.length===prev.text_chunks.length&&
        r.text_chunks.every((chunk:string,j:number)=>chunk===prev.text_chunks[j]);
    });
    if(!sameReports){
      this.lastReports=reportList;
      for(const r of reportList){
        const key=reportKey(r);if(this.reports.has(key))continue;this.reports.add(key);
        add({kind:'mission_report',simulation_s:at,report_kind:r.kind,time:r.time??null,text:stripRichText(r.text_chunks.join('')),truncated:r.truncated??false});
      }
    }
    if(same&&enabled){
      const tracks=new Map<string,Row>(before.contacts.map((c:Row)=>[c.track_id,c] as const));
      const affiliationChanges=new Map<string,string>();
      const selfMarkedBy=new Map<string,string|undefined>();
      // Remember the plan at the event time as well as at delivery. Native work
      // can finish in the very snapshot in which its contact changes or disappears.
      const planned=new Map<string,string[]>();
      for(const frame of discontinuity?[s]:[before,s])for(const u of frame.own_units){
        for(const leg of u.native_route??[])for(const id of [leg.attack?.track_id,leg.visual_track_id])if(id){
          const actors=planned.get(id)??[];if(!actors.includes(u.actor_id))actors.push(u.actor_id);planned.set(id,actors);
        }
      }
      const destroyed=new Set(s.battlefield_events?.filter((e:Row)=>e.kind==='contact_destroyed').map((e:Row)=>e.track_id));
      const digestCandidates:{event:MissionEvent;contact:Row}[]=[];
      for(const [trackId,entry] of this.pendingMarks)if(at<entry.at||at-entry.at>markWindowSimS)this.pendingMarks.delete(trackId);
      for(const c of s.contacts){
        const id=c.track_id,old=tracks.get(id),affiliation=reportedAffiliation(c),identification=reportedIdentification(c);
        const last=this.lastAffiliation.get(id);this.lastAffiliation.set(id,affiliation);
        if(affiliation==='hostile'&&last!=='hostile')affiliationChanges.set(id,last===undefined?'first_reported_hostile':'became_hostile');
        const isNew=last===undefined&&(affiliation==='hostile'||affiliation==='unknown'&&identification!=='identified');
        const markedSelf=!isNew&&!!old&&old.affiliation!==c.affiliation?this.consumeContactMark(id,affiliation,at):undefined;
        if(markedSelf&&affiliation==='hostile')selfMarkedBy.set(id,markedSelf.owner);
        const changed=affiliation==='hostile'&&(!old||reportedAffiliation(old)!=='hostile')&&!markedSelf||
          identification==='identified'&&(!old||reportedIdentification(old)!=='identified')&&affiliation!=='friendly'&&affiliation!=='neutral';
        const material=old&&(old.affiliation!==c.affiliation||old.details?.identification!==c.details?.identification||old.details?.reported_type!==c.details?.reported_type||
          old.classification?.label!==c.classification?.label||old.classification?.detail_label!==c.classification?.detail_label);
        const newlyFastUnknown=affiliation==='unknown'&&identification!=='identified'&&c.details?.reported_type==='aircraft'&&!this.fastUnknownNotified.has(id);
        const speed=newlyFastUnknown?(typeof c.reported_motion?.speed_knots==='number'&&Number.isFinite(c.reported_motion.speed_knots)
          ?c.reported_motion.speed_knots:this.readSpeed?.(s,c)):undefined;
        const fastUnknown=newlyFastUnknown&&typeof speed==='number'&&Number.isFinite(speed)&&speed>=fastUnknownAirKnots;
        if(fastUnknown)this.fastUnknownNotified.add(id);
        if(isNew||changed||material||fastUnknown){
          const event={kind:isNew?'contact_new':'contact_changed',simulation_s:at,track_id:id,affiliation,affiliation_basis:reportedAffiliationBasis(c),
            identification,label:c.classification?.label??c.details?.reported_type,reported_type:c.details?.reported_type,
            ...(fastUnknown&&!(typeof c.reported_motion?.speed_knots==='number'&&Number.isFinite(c.reported_motion.speed_knots))?{estimated_speed_knots:speed}:{})};
          const wake=isNew||changed||fastUnknown;
          add(event,{plotWake:wake?'watched':'task-watch',...(markedSelf&&!changed?(markedSelf.owner?{skipOwner:markedSelf.owner}:{skipTheater:true}):{}),plannedActors:planned.get(id)});
          if(wake)digestCandidates.push({event,contact:c});
        }
        // A first fix on a brand-new hostile track is already covered by its contact notice.
        if(!(isNew&&changed)&&usableFix(c)!==(old?usableFix(old):false))
          add({kind:usableFix(c)?'target_fix_regained':'target_fix_lost',simulation_s:at,track_id:c.track_id},{plotWake:'task-watch',plannedActors:planned.get(id)});
      }
      const actors=new Map<string,Row>(before.own_units.map((u:Row)=>[u.actor_id,u]));
      this.bubbles.observe(s,discontinuity?new Map():tracks,actors,this.owners,affiliationChanges,(event,owner,salvoRepeat,contact)=>{
        if(owner===undefined){
          add(event,{theater:true,theaterOnly:true,...(salvoRepeat?{salvoRepeat:true}:{})});
          if(contact)digestCandidates.push({event,contact});
        }else{
          add(event,{owner,taskOnly:true,...(salvoRepeat?{salvoRepeat:true}:{})});
        }
      },selfMarkedBy,this.readSpeed);
      for(const {event,contact} of digestCandidates)this.theaterDigest.capture(event,contact,s,this.owners,this.bubbles.ownersOf(contact.track_id),this.readSpeed?.(s,contact));
      for(const c of s.contacts)tracks.delete(c.track_id);
      for(const [id,c] of tracks)if(usableFix(c)&&!destroyed.has(id))add({kind:'target_fix_lost',simulation_s:at,track_id:id},{plotWake:'task-watch',plannedActors:planned.get(id)});
      for(const u of s.own_units){
        const id=u.actor_id,name=u.identity?.display_name,prior=actors.get(id);
        const terrain=u.tactical_state?.course_terrain;
        const dist=typeof terrain?.distance_to_land_on_course_nmi==='number'?terrain.distance_to_land_on_course_nmi:Infinity;
        const prevLand=this.landWarnings.get(id);
        if(terrain?.status==='land_ahead'&&dist<=landWakeMaxNmi&&!waypointStopsBeforeLand(u,dist)){
          const observedAt=terrain.observed_simulation_s??at;
          const shouldWake=!prevLand
            ||!prevLand.active&&(observedAt-prevLand.lastAt>=landCooldownSimS||prevLand.lastDist>landUrgentNmi&&dist<=landUrgentNmi||dist<=prevLand.lastDist-2)
            ||prevLand.active&&prevLand.lastDist>landUrgentNmi&&dist<=landUrgentNmi;
          if(shouldWake){
            this.landWarnings.set(id,{active:true,lastAt:observedAt,lastDist:dist});
            add({kind:'own_unit_land_ahead',simulation_s:observedAt,actor_id:id,name,course_terrain:terrain},{actors:[id]});
          }else if(!prevLand.active){
            prevLand.active=true;
          }
        }else if(prevLand&&(!terrain||terrain.status==='clear'||dist>landWakeMaxNmi||waypointStopsBeforeLand(u,dist))){
          prevLand.active=false;
        }
        if(!prior){
          // Aircraft/helicopters spotting or taxiing on deck emit own_aircraft_took_off once airborne.
          if(isGroundedAircraft(u))continue;
          if(u.player_controlled===true)continue;
          add({kind:'owned_unit_added',simulation_s:at,actor_id:id,name},{actors:[id],theater:true});continue;
        }
        if((u.kind===3||u.kind===4)&&u.player_controlled!==true&&u.tactical_state?.damage_state!=='destroyed'&&!isGroundedAircraft(u)&&
          isBingoFuel(u)&&!isBingoFuel(prior)&&!isReturningToBase(prior)){
          const owner=this.owners[id];
          const fid=prior.tactical_state?.formation_id??u.tactical_state?.formation_id;
          const following=prior.tactical_state?.following_formation??u.tactical_state?.following_formation;
          const bucket=fid&&following!==false?`formation:${fid}`:`actor:${id}`;
          let byOwner=this.lastBingoAt.get(owner);
          const prevAt=byOwner?.get(bucket);
          const repeat=prevAt!==undefined&&at>=prevAt&&at-prevAt<bingoCooldownSimS;
          if(!repeat){
            if(!byOwner){byOwner=new Map();this.lastBingoAt.set(owner,byOwner);}
            byOwner.set(bucket,at);
          }
          const pct=u.tactical_state?.fuel_remaining_pct;
          add({kind:'own_aircraft_bingo_fuel',simulation_s:at,actor_id:id,name,
            ...(typeof pct==='number'&&Number.isFinite(pct)?{fuel_remaining_pct:pct}:{})},
            {actors:[id],...(owner&&owner!=='Player'?{owner,taskOnly:true}:{theaterOnly:true}),...(repeat?{salvoRepeat:true}:{})});
        }
        const state=u.tactical_state,old=prior.tactical_state;
        const band=state?.damage_state,oldBand=old?.damage_state,effects=state?.critical_effects as string[]|undefined;
        const added=effects?.filter(e=>!old?.critical_effects?.includes(e))??[];
        const removed=(old?.critical_effects as string[]|undefined)?.filter(e=>!effects?.includes(e))??[];
        const deckRestored=band!=='destroyed'&&removed.includes('flight_deck_inoperable');
        const changed=band!==undefined&&band!=='unknown'&&band!==oldBand&&
          (band!=='undamaged'||oldBand!==undefined&&oldBand!=='unknown');
        if(!changed&&!added.length&&!deckRestored)continue;
        const leadership=state?.is_leader===true||u.formation_control===2||old?.is_leader===true||prior.formation_control===2;
        const needsTheater=(leadership&&added.some(e=>e==='immobile'||e==='sinking'))||added.includes('flight_deck_inoperable')||deckRestored;
        for(const byActor of this.lastHitAt.values()){const prev=byActor.get(id);if(prev)prev.streak=1;}
        add({kind:'own_unit_damage_changed',simulation_s:at,actor_id:id,name,damage_state:band??'unknown',
          previous_damage_state:oldBand??'unknown',critical_effects:effects??null,new_critical_effects:added,
          ...(removed.length?{cleared_critical_effects:removed}:{})},{actors:[id],theater:needsTheater});
      }
      if(this.landWarnings.size){
        const present=new Set(s.own_units.map((u:Row)=>u.actor_id));
        for(const id of this.landWarnings.keys())if(!present.has(id))this.landWarnings.delete(id);
      }
    }else{
      for(const c of s.contacts){
        const affiliation=reportedAffiliation(c),identification=reportedIdentification(c);
        this.lastAffiliation.set(c.track_id,affiliation);
        if(affiliation==='unknown'&&identification!=='identified'&&c.details?.reported_type==='aircraft'){
          const speed=typeof c.reported_motion?.speed_knots==='number'&&Number.isFinite(c.reported_motion.speed_knots)
            ?c.reported_motion.speed_knots:this.readSpeed?.(s,c);
          if(typeof speed==='number'&&Number.isFinite(speed)&&speed>=fastUnknownAirKnots)this.fastUnknownNotified.add(c.track_id);
        }
      }
      this.bubbles.seedOwner(s,undefined,this.owners,this.readSpeed);
      for(const owner of new Set(Object.values(this.owners)))if(owner&&owner!=='Player')this.bubbles.seedOwner(s,owner,this.owners,this.readSpeed);
    }
    const presentPending=new Set<string>();
    for(const u of s.own_units??[]){
      if(u.player_controlled===true||u.tactical_state?.damage_state==='destroyed')continue;
      const fd=u.tactical_state?.flight_deck;
      if(!fd||!Array.isArray(fd.pending_groups))continue;
      const launchable=fd.inoperable!==true&&fd.disabled_by_mission!==true&&fd.launches_disabled!==true;
      for(const g of fd.pending_groups){
        if(g?.launch_allowed!==false||typeof g.launch_id!=='string'||!g.launch_id)continue;
        const key=`${u.actor_id}:${g.launch_id}`;
        presentPending.add(key);
        if(launchable&&g.phase==='ready'&&!this.readyDeckGroups.has(key)){
          this.readyDeckGroups.add(key);
          if(same&&enabled&&!rewind){
            add({kind:'deck_group_ready',simulation_s:at,deck_actor_id:u.actor_id,name:u.identity?.display_name,
              launch_id:g.launch_id,aircraft_name:g.name,loadout_name:g.loadout_name,count:g.count},
              {theater:true,theaterOnly:true});
          }
        }
      }
    }
    for(const key of this.readyDeckGroups)if(!presentPending.has(key))this.readyDeckGroups.delete(key);
    const contactTypes=new Map<string,string|undefined>();
    for(const c of s.contacts??[])contactTypes.set(c.track_id,c.details?.reported_type);
    const playerControlled=new Set<string>();
    for(const u of s.own_units??[])if(u.player_controlled===true)playerControlled.add(u.actor_id);
    const rememberShot=(shotId:unknown,weaponName:unknown,targetTrack:unknown)=>{
      if(typeof shotId!=='string'||!shotId)return;
      const tid=typeof targetTrack==='string'&&targetTrack?targetTrack:undefined;
      const prev=this.shotInfo.get(shotId);
      const targetIsMissile=tid?contactTypes.get(tid)==='missile'||(prev?.target_is_missile===true):prev?.target_is_missile===true;
      this.shotInfo.set(shotId,{weapon_name:typeof weaponName==='string'&&weaponName?weaponName:prev?.weapon_name,
        target_track_id:tid??prev?.target_track_id,target_is_missile:targetIsMissile});
      if(this.shotInfo.size>512){const oldest=this.shotInfo.keys().next().value;if(oldest!==undefined)this.shotInfo.delete(oldest);}
    };
    const hasInFlight=Array.isArray(s.own_weapons_in_flight);
    const currentShots=new Set<string>();
    if(same&&enabled&&!rewind&&playerControlled.size&&this.activeSalvos.size){
      for(const [key,salvo] of [...this.activeSalvos]){
        for(const [sid,lid] of [...salvo.shotLaunchers]){
          if(!playerControlled.has(lid))continue;
          salvo.shotLaunchers.delete(sid);
          salvo.shots.delete(sid);
          salvo.activeShots.delete(sid);
          salvo.hitShots.delete(sid);
          salvo.interceptedShots.delete(sid);
          this.shotSalvo.delete(sid);
        }
        salvo.launcher_ids=salvo.launcher_ids.filter(lid=>!playerControlled.has(lid));
        if(salvo.shots.size===0||salvo.launcher_ids.length===0){
          for(const sid of salvo.shots)this.shotSalvo.delete(sid);
          this.activeSalvos.delete(key);
        }
      }
    }
    for(const w of s.own_weapons_in_flight??[]){
      rememberShot(w.shot_id,w.name,w.target_track_id);
      if(!same||!enabled||rewind||typeof w.shot_id!=='string'||!w.shot_id||typeof w.launcher_id!=='string'||!w.launcher_id||playerControlled.has(w.launcher_id))continue;
      currentShots.add(w.shot_id);
      const tid=typeof w.target_track_id==='string'&&w.target_track_id?w.target_track_id:undefined;
      const existingKey=this.shotSalvo.get(w.shot_id);
      if(existingKey!==undefined){
        const salvo=this.activeSalvos.get(existingKey);
        if(salvo){
          salvo.activeShots.add(w.shot_id);
          salvo.emptySinceSeq=undefined;
          salvo.emptySinceAt=undefined;
          salvo.last_s=at;
          if(tid&&!salvo.track_ids.includes(tid))salvo.track_ids.push(tid);
        }
        continue;
      }
      const targetType=tid?contactTypes.get(tid):undefined;
      if(!isOffensiveSalvoWeapon(w,targetType))continue;
      const owner=this.owners[w.launcher_id];
      const weaponName=typeof w.name==='string'&&w.name?w.name:(typeof w.weapon_type==='string'&&w.weapon_type?w.weapon_type:'weapon');
      const key=`${owner??''}:${weaponName}`;
      let salvo=this.activeSalvos.get(key);
      if(!salvo){
        salvo={owner,weapon_name:weaponName,shots:new Set(),shotLaunchers:new Map(),activeShots:new Set(),hitShots:new Set(),interceptedShots:new Set(),destroyedTracks:new Set(),launcher_ids:[],track_ids:[],last_s:at,earlyInterceptFlushed:false};
        this.activeSalvos.set(key,salvo);
      }
      salvo.shots.add(w.shot_id);
      salvo.shotLaunchers.set(w.shot_id,w.launcher_id);
      salvo.activeShots.add(w.shot_id);
      salvo.emptySinceSeq=undefined;
      salvo.emptySinceAt=undefined;
      if(!salvo.launcher_ids.includes(w.launcher_id))salvo.launcher_ids.push(w.launcher_id);
      if(tid&&!salvo.track_ids.includes(tid))salvo.track_ids.push(tid);
      salvo.last_s=at;
      this.shotSalvo.set(w.shot_id,key);
    }
    if(same&&enabled&&!rewind&&hasInFlight){
      for(const salvo of this.activeSalvos.values()){
        for(const sid of salvo.activeShots)if(!currentShots.has(sid))salvo.activeShots.delete(sid);
      }
    }
    const last=this.nativeSequence;
    const snapshotDestroyed=new Set<string>();
    for(const event of s.battlefield_events??[]){
      if(event.sequence>last&&Number.isSafeInteger(event.sequence)&&event.kind==='contact_destroyed'&&typeof event.track_id==='string'&&event.track_id)
        snapshotDestroyed.add(event.track_id);
    }
    const livePresentActors=new Set<string>((s.own_units??[]).filter((u:Row)=>u.tactical_state?.damage_state!=='destroyed').map((u:Row)=>u.actor_id));
    const presentActors=new Set<string>((s.own_units??[]).map((u:Row)=>u.actor_id));
    const activeOwnerSet=new Set(Object.values(this.owners));
    for(const event of s.battlefield_events??[]){
      if(event.sequence<=last||!Number.isSafeInteger(event.sequence))continue;
      this.nativeSequence=Math.max(this.nativeSequence,event.sequence);
      if(event.kind==='weapon_launched')rememberShot(event.shot_id,event.weapon_name,event.track_id);
      if(event.kind==='contact_destroyed'||event.kind==='own_unit_destroyed'){
        this.losses.push(event);if(this.losses.length>bufferSize)this.losses.shift();
        if(event.kind==='own_unit_destroyed'&&typeof event.actor_id==='string'&&event.actor_id)this.destroyedActors.add(event.actor_id);
      }
      if(event.kind==='contact_destroyed'&&event.track_id){
        // The tracker/engagement can vanish in the same snapshot as the kill.
        // Retain only exact actor/track associations, not class or position guesses.
        const relevant=new Set<string>();
        const fallbackOwners=new Set<string>();
        for(const frame of [before,s])for(const unit of frame?.own_units??[])
          if(activeTargetTracks(unit).includes(event.track_id))relevant.add(unit.actor_id);
        for(const salvo of this.activeSalvos.values()){
          if(!salvo.track_ids.includes(event.track_id))continue;
          salvo.destroyedTracks.add(event.track_id);
          let hasLive=false;
          for(const lid of salvo.launcher_ids){
            if(presentActors.has(lid)||this.owners[lid]){relevant.add(lid);hasLive=true;}
          }
          if(!hasLive&&salvo.owner&&salvo.owner!=='Player'&&activeOwnerSet.has(salvo.owner))fallbackOwners.add(salvo.owner);
        }
        add(event,{actors:[...relevant],...(fallbackOwners.size?{fallbackOwners:[...fallbackOwners]}:{})});
      }
      else if(event.kind==='weapon_hit'&&typeof event.shot_id==='string'&&event.shot_id){
        const key=this.shotSalvo.get(event.shot_id);
        const salvo=key!==undefined?this.activeSalvos.get(key):undefined;
        if(salvo){
          salvo.hitShots.add(event.shot_id);
          if(typeof event.track_id==='string'&&event.track_id){
            if(!salvo.track_ids.includes(event.track_id))salvo.track_ids.push(event.track_id);
            if(snapshotDestroyed.has(event.track_id))salvo.destroyedTracks.add(event.track_id);
          }
        }
      }
      else if(event.kind==='own_weapon_intercepted'&&typeof event.launcher_id==='string'&&event.launcher_id){
        const info=typeof event.shot_id==='string'?this.shotInfo.get(event.shot_id):undefined;
        if(typeof event.shot_id==='string'){
          const key=this.shotSalvo.get(event.shot_id);
          const salvo=key!==undefined?this.activeSalvos.get(key):undefined;
          if(salvo)salvo.interceptedShots.add(event.shot_id);
          this.shotInfo.delete(event.shot_id);
        }
        if(same&&enabled&&!info?.target_is_missile){
          const owner=this.owners[event.launcher_id];
          const weapon=typeof event.weapon_name==='string'&&event.weapon_name?event.weapon_name:(info?.weapon_name??'weapon');
          const key=`${owner??''}:${weapon}`;
          const entry=this.pendingIntercepts.get(key)??{owner,weapon_name:weapon,count:0,launcher_ids:[] as string[],track_ids:[] as string[],first_s:event.simulation_s,last_s:event.simulation_s};
          entry.count++;
          if(!entry.launcher_ids.includes(event.launcher_id))entry.launcher_ids.push(event.launcher_id);
          const tid=typeof event.track_id==='string'&&event.track_id?event.track_id:info?.target_track_id;
          if(tid&&!entry.track_ids.includes(tid))entry.track_ids.push(tid);
          if(event.simulation_s>entry.last_s)entry.last_s=event.simulation_s;
          this.pendingIntercepts.set(key,entry);
        }
      }
      else if(isThreatWarning(event)){
        if(typeof event.actor_id==='string'&&event.actor_id&&!this.destroyedActors.has(event.actor_id)){
          const unit=s.own_units?.find((u:Row)=>u.actor_id===event.actor_id)??before?.own_units?.find((u:Row)=>u.actor_id===event.actor_id);
          const state=unit?.tactical_state;
          const subject=state?.formation_id&&state.following_formation!==false?`formation:${state.formation_id}`:`actor:${event.actor_id}`;
          this.warnings.set(event,{key:`${event.kind}:${subject}`});
          this.warningThrottled(event,this.owners[event.actor_id]);
          // Keep fresh warnings from the link's bounded history during commander startup.
          // Existing contacts and ordinary events still seed the opening picture silently.
          const opening=!before&&openingWarningsAfter!==undefined&&event.sequence>openingWarningsAfter&&
            livePresentActors.has(event.actor_id)&&unit?.player_controlled!==true&&event.simulation_s<=at&&at-event.simulation_s<warningCooldownSimS;
          add(event,{actors:[event.actor_id]},opening);
        }
      }
      else if(event.kind==='own_unit_hit'&&typeof event.actor_id==='string'&&this.destroyedActors.has(event.actor_id))continue;
      else if(event.kind==='own_unit_hit'&&event.actor_id&&event.launcher_id)add(event,{actors:[event.actor_id,event.launcher_id]});
      else if(event.task_id?.startsWith('route-')&&event.actor_id&&routeEvents.has(event.kind)){
        let wakeRequested=false;
        if(event.kind==='final_waypoint_reached'){
          this.waypointWakes.delete(event.actor_id);
        }else if(validPoint(event.waypoint)){
          const entry=this.waypointWakes.get(event.actor_id);
          if(entry&&(!entry.taskId||entry.taskId===event.task_id)){
            const idx=entry.legs.findIndex(l=>distanceNmi(l.point,event.waypoint)<=waypointWakeMatchNmi);
            if(idx>=0){
              const matched=entry.legs[idx];
              entry.legs.splice(0,idx+1);
              if(!entry.legs.some(l=>l.wake))this.waypointWakes.delete(event.actor_id);
              if(event.kind==='waypoint_arrived'&&matched.wake)wakeRequested=true;
            }
          }
        }
        add(wakeRequested?{...event,wake_on_arrival:true}:event,{actors:[event.actor_id],loopStep:loopArrival(event,s,same?before:undefined),...(wakeRequested?{wakeRequested:true}:{})});
      }
      else if(localEvents.has(event.kind)){
        // Theater's event-only notice may arrive after recovery removes the aircraft.
        const landed=event.kind==='own_aircraft_landed';
        if(landed&&typeof event.actor_id==='string'&&event.actor_id)this.landedActors.add(event.actor_id);
        const name=landed?(s.own_units.find((u:Row)=>u.actor_id===event.actor_id)?.identity?.display_name??
          before?.own_units.find((u:Row)=>u.actor_id===event.actor_id)?.identity?.display_name):undefined;
        const rawOwner=landed&&typeof event.actor_id==='string'?this.owners[event.actor_id]:undefined;
        const landedOwner=rawOwner&&rawOwner!=='Player'?rawOwner:undefined;
        add(name?{...event,name}:event,{actors:[event.actor_id].filter(Boolean),theater:strategicEvents.has(event.kind),...(landedOwner?{landedOwner}:{})});
      }
    }
    // Process the native hit/loss sequence first, then cover an observed loss without a native notice.
    if(livePresentActors.size<presentActors.size)for(const id of presentActors)if(!livePresentActors.has(id))this.destroyedActors.add(id);
    const wokeInterceptKeys=new Set<string>();
    if(same&&enabled&&this.pendingIntercepts.size){
      const inFlightKeys=new Set<string>();
      for(const w of s.own_weapons_in_flight??[]){
        if(typeof w.launcher_id==='string'&&typeof w.name==='string')inFlightKeys.add(`${this.owners[w.launcher_id]??''}:${w.name}`);
      }
      for(const [key,entry] of [...this.pendingIntercepts]){
        if(inFlightKeys.has(key)&&at-entry.first_s<interceptBundleMaxSimS)continue;
        this.pendingIntercepts.delete(key);
        const lastAt=this.lastInterceptAt.get(key);
        const repeat=lastAt!==undefined&&entry.last_s>=lastAt&&entry.last_s-lastAt<interceptCooldownSimS;
        if(!repeat){this.lastInterceptAt.set(key,entry.last_s);wokeInterceptKeys.add(key);}
        const activeSalvo=this.activeSalvos.get(key);
        if(activeSalvo&&activeSalvo.activeShots.size>0)activeSalvo.earlyInterceptFlushed=true;
        const bundled:MissionEvent={kind:'own_weapon_intercepted',simulation_s:entry.last_s,weapon_name:entry.weapon_name,
          count:entry.count,launcher_id:entry.launcher_ids[0],
          ...(entry.launcher_ids.length>1?{launcher_ids:entry.launcher_ids}:{}),
          ...(entry.track_ids.length?{track_id:entry.track_ids[0],...(entry.track_ids.length>1?{track_ids:entry.track_ids}:{})}:{})};
        add(bundled,{actors:entry.launcher_ids,...(repeat?{salvoRepeat:true}:{})});
      }
    }
    if(same&&enabled&&!rewind&&hasInFlight&&this.activeSalvos.size){
      for(const [key,salvo] of [...this.activeSalvos]){
        if(salvo.activeShots.size>0)continue;
        const launched=salvo.shots.size;
        const hits=salvo.hitShots.size;
        const intercepted=salvo.interceptedShots.size;
        const unresolved=Math.max(0,launched-hits-intercepted);
        // Hold 1 snapshot when rounds disappear without hit/intercept events in case Blastzone/intercept hooks land on the next tick.
        if(unresolved>0&&salvo.emptySinceSeq===undefined){
          salvo.emptySinceSeq=s.snapshot_sequence;
          salvo.emptySinceAt=at;
          continue;
        }
        this.activeSalvos.delete(key);
        for(const sid of salvo.shots)this.shotSalvo.delete(sid);
        // Pure interception already wakes via own_weapon_intercepted unless an earlier mid-salvo flush throttled the final batch.
        if(intercepted>=launched&&!(salvo.earlyInterceptFlushed&&!wokeInterceptKeys.has(key)))continue;
        if(salvo.track_ids.length>0&&salvo.track_ids.every(tid=>salvo.destroyedTracks.has(tid)||snapshotDestroyed.has(tid)))continue;
        const resolvedAt=salvo.emptySinceAt??at;
        const lastAt=this.lastSalvoAt.get(key);
        const repeat=lastAt!==undefined&&resolvedAt>=lastAt&&resolvedAt-lastAt<salvoCooldownSimS;
        if(!repeat)this.lastSalvoAt.set(key,resolvedAt);
        const resolved:MissionEvent={
          kind:'salvo_resolved',simulation_s:resolvedAt,weapon_name:salvo.weapon_name,
          count:launched,hits,
          ...(intercepted>0?{intercepted}:{}),
          ...(unresolved>0?{unresolved}:{}),
          launcher_id:salvo.launcher_ids[0],
          ...(salvo.launcher_ids.length>1?{launcher_ids:salvo.launcher_ids}:{}),
          ...(salvo.track_ids.length?{track_id:salvo.track_ids[0],...(salvo.track_ids.length>1?{track_ids:salvo.track_ids}:{})}:{}),
        };
        const liveTaskOwner=salvo.launcher_ids.filter(lid=>livePresentActors.has(lid)).map(lid=>this.owners[lid]).find(o=>o&&o!=='Player');
        const hasLiveLauncher=salvo.launcher_ids.some(lid=>livePresentActors.has(lid));
        if(liveTaskOwner){
          add(resolved,{actors:salvo.launcher_ids,owner:liveTaskOwner,taskOnly:true,...(repeat?{salvoRepeat:true}:{})});
        }else if(salvo.owner&&salvo.owner!=='Player'&&activeOwnerSet.has(salvo.owner)){
          add(resolved,{owner:salvo.owner,taskOnly:true,fallbackOwners:[salvo.owner],...(repeat?{salvoRepeat:true}:{})});
        }else{
          add(resolved,{actors:salvo.launcher_ids,theaterOnly:true,...(!hasLiveLauncher?{theater:true}:{}),...(repeat?{salvoRepeat:true}:{})});
        }
      }
    }
    this.trim();
  }

  routeOutcome(f:Row,at:number){
    if(typeof f.actor_id==='string')this.waypointWakes.delete(f.actor_id);
    const kind=f.stage===8?'native_route_completed':'native_route_interrupted';
    this.alerts.push({id:++this.serial,event:{kind,simulation_s:at,actor_id:f.actor_id,task_id:f.task_id,reason:reportedReceipt(f).event??f.reason_code},actors:[f.actor_id]});
    this.trim();
  }

  pending(cursor:number,owns:(actor:string)=>boolean,theater:boolean,watch?:ReadonlySet<string>,owner?:string){
    const immediate:MissionEvent[]=[],deferred:MissionEvent[]=[];
    let batchHits:Map<string,number>|undefined;
    for(const a of this.alerts){
      // Warnings follow their actor until placed; repeat warnings for the same
      // formation/unit within the cooldown window stay deferred background facts.
      const warning=isThreatWarning(a.event);
      if(warning?this.retiredWarning(a.event):a.id<=cursor)continue;
      if(theater&&a.taskOnly||!theater&&a.theaterOnly||a.owner&&a.owner!==owner||a.skipOwner&&a.skipOwner===owner||theater&&a.skipTheater)continue;
      const e=a.event,owned=(!a.actors&&!a.fallbackOwners)||(theater&&a.theater)||(a.actors?.some(owns)===true)||(owner!==undefined&&(a.landedOwner===owner||a.fallbackOwners?.includes(owner)===true));
      if(e.kind==='contact_destroyed'){
        (owned||watch?.has(e.track_id)?immediate:deferred).push(e);
      }else if(owned){
        if(a.plotWake&&!(theater?(a.plotWake!=='task-watch'||(this.singleCommander&&(watch?.has(e.track_id)||a.plannedActors?.some(owns)))):watch?.has(e.track_id)||a.plannedActors?.some(owns)))continue;
        const throttled=warning&&this.warningThrottled(e,owner);
        if(throttled&&a.id<=cursor)continue;
        const repeatHit=e.kind==='own_unit_hit'&&this.hitThrottled(e,owner,batchHits);
        if(e.kind==='own_unit_hit'&&!repeatHit&&typeof e.actor_id==='string'&&e.actor_id){
          if(!batchHits)batchHits=new Map();
          batchHits.set(e.actor_id,e.simulation_s);
        }
        (throttled||repeatHit||a.salvoRepeat||deferredWaypoint(a)?deferred:immediate).push(e);
      }
    }
    // Collapse within-batch target_fix flicker and apply per-track cooldown.
    if(immediate.some(isTargetFixEvent)){
      const byTrack=new Map<string,MissionEvent[]>();
      for(const e of immediate)if(isTargetFixEvent(e)&&typeof e.track_id==='string'&&e.track_id){
        const list=byTrack.get(e.track_id)??[];list.push(e);byTrack.set(e.track_id,list);
      }
      const now=this.previous?.simulation_s;
      const keep=new Set<MissionEvent>(),demoted=new Set<MissionEvent>();
      for(const list of byTrack.values()){
        const first=list[0],last=list[list.length-1];
        // Even number of flips (lost->regained or regained->lost) returns to the prior state.
        if(first.kind!==last.kind||this.targetFixThrottled(last,owner,now)){
          for(const e of list)demoted.add(e);
        }else{
          keep.add(last);
          for(let i=0;i<list.length-1;i++)demoted.add(list[i]);
        }
      }
      if(demoted.size){
        const nextImmediate:MissionEvent[]=[];
        for(const e of immediate){
          if(demoted.has(e))deferred.push(e);
          else if(!isTargetFixEvent(e)||keep.has(e))nextImmediate.push(e);
        }
        immediate.length=0;immediate.push(...nextImmediate);
      }
    }
    // An entry already includes the same observation's identification and plot facts (and for Theater,
    // a raid-throttled closing_threat suppresses its paired contact_new/contact_changed on that tick).
    const relevantEntries=new Set<string>();
    for(const e of immediate)if(e.kind==='contact_became_relevant')relevantEntries.add(`${e.track_id}:${e.simulation_s}`);
    if(theater)for(const e of deferred)if(e.kind==='contact_became_relevant')relevantEntries.add(`${e.track_id}:${e.simulation_s}`);
    if(relevantEntries.size){
      return {immediate:immediate.filter(e=>!(e.kind==='contact_new'||e.kind==='contact_changed'||e.kind==='target_fix_regained')||!relevantEntries.has(`${e.track_id}:${e.simulation_s}`)),deferred};
    }
    return {immediate,deferred};
  }

  since(cursor:number,owns:(actor:string)=>boolean,theater:boolean,watch?:ReadonlySet<string>){
    return this.pending(cursor,owns,theater,watch).immediate;
  }
}
