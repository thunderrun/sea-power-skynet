import type {Row} from '../shared/replay.ts';
import type {Ownership} from '../shared/ownership.ts';
import {contactFacts,contactGeometry,reportedContactPoint} from './contacts.ts';
import {distanceNmi,validPoint} from './point-ref.ts';
import type {MissionEvent} from './mission-events.ts';

const factor=1.2, exitFactor=factor*1.1;
const proximityExitFactor=1.25;
const closingMinDropNmi=0.05;
const closingRollDropNmi=0.1;
const closingWindowMaxSimS=45;
const closingReverseTolNmi=0.01;
const unitRoles:Record<number,string>={1:'ASuW',2:'ASW',3:'AAW',4:'AAW',5:'Land'};
const missileRole='intercept_missile';
const plotRoles:Record<string,string>={surface:'ASuW',submarine:'ASW',aircraft:'AAW',helicopter:'AAW',missile:missileRole,land:'Land'};
const supportedStores=new Set(['Missile','Torpedo','Projectile','ASROC','Bomb','AerialRocket','RBU','AirDepthCharge','Cluster','MLRS']);
const positive=(v:unknown):v is number=>typeof v==='number'&&Number.isFinite(v)&&v>0;
const freshAge=(v:unknown):boolean=>typeof v==='number'&&v>=0&&v<=10;
const isGroundedAir=(u:Row)=>(u.kind===3||u.kind===4)&&(u.tactical_state?.in_flight===false||(u.platform_controls?.activity??u.tactical_state?.activity)==='NoMotionController');
export const theaterBubbleKey='\0theater';

// Tiered closing-proximity rings (nmi): outer = standoff/early warning, inner = urgent immediate action.
const vulnerableAirVsAircraftOuterNmi=60;
const vulnerableAirVsAircraftMaxOuterNmi=85;
const vulnerableAirVsAircraftLeadMin=4;
const vulnerableAirVsAircraftInnerNmi=35;
const shipVsAircraftOuterNmi=45;
const shipVsAircraftInnerNmi=20;
const armedAirVsAircraftOuterNmi=40;
const helicopterOuterNmi=25;
const helicopterInnerNmi=12;
const surfaceSubOuterNmi=30;
const surfaceSubInnerNmi=15;
const torpedoOuterNmi=8;
const torpedoInnerNmi=3;
const salvoCooldownSimS=30;
const outerRaidCooldownSimS=120;
const innerRaidCooldownSimS=60;

export function freshFix(c:Row){return c.details?.track_state===1 && freshAge(c.age_sim_s) && !c.bearing_sector ? reportedContactPoint(c) : undefined;}
export type ReadContactSpeed=(s:Row,c:Row)=>number|undefined;
function contactSpeed(s:Row,c:Row,readSpeed?:ReadContactSpeed):number|undefined{
  const reported=c.reported_motion?.speed_knots;
  if(typeof reported==='number'&&Number.isFinite(reported))return reported;
  const est=readSpeed?.(s,c);
  return typeof est==='number'&&Number.isFinite(est)?est:undefined;
}
export function plotEvent(kind:string,s:Row,c:Row,readSpeed?:ReadContactSpeed):MissionEvent{
  const {hail_attempted:_,...facts}=contactFacts(c);
  const reported=c.reported_motion?.speed_knots;
  const estimated=!(typeof reported==='number'&&Number.isFinite(reported))?readSpeed?.(s,c):undefined;
  return {kind,simulation_s:s.simulation_s,snapshot_sequence:s.snapshot_sequence,track_id:c.track_id,...facts,...contactGeometry(c,true),
    age_sim_s:c.age_sim_s??null,reported_height_ft:c.details?.reported_height_ft,reported_speed_knots:reported,
    ...(typeof estimated==='number'&&Number.isFinite(estimated)?{estimated_speed_knots:estimated}:{})};
}

function unitActiveTargets(u:Row):Set<string>{
  const targets=new Set<string>();
  const add=(id:unknown)=>{if(typeof id==='string'&&id)targets.add(id);};
  add(u.tactical_state?.activity_target_track_id);
  for(const l of u.native_route??[]){add(l.attack?.track_id);add(l.visual_track_id);}
  for(const e of u.native_engagements??[])add(e.track_id);
  return targets;
}

// Select the longest documented, stocked game store for each role on each actor once per snapshot.
function member(u:Row){
  const reach=new Map<string,{nmi:number;weapon_id:string}>();
  const unknown=new Set<string>();
  const air=u.kind===3||u.kind===4;
  const inventory=u.surface_weapons;
  if(inventory?.known)for(const w of inventory.entries){
    if(w.available_rounds===0||w.ready_to_launch===false||!supportedStores.has(w.weapon_type))continue;
    for(const role of (w.target_roles??'').split(',')){
      const nmi=role==='AAW'&&w.weapon_type==='Projectile'?(w.reference_aa_range_nmi??w.reference_range_nmi):w.reference_range_nmi;
      if(!positive(nmi)||!positive(w.available_rounds)){unknown.add(w.weapon_id);continue;}
      const store={nmi,weapon_id:w.weapon_id};
      if(nmi>(reach.get(role)?.nmi??0))reach.set(role,store);
      // Pick the best eligible store independently of the aircraft's longest-range gun.
      if(role==='AAW'&&!(air&&w.weapon_type==='Projectile')&&nmi>(reach.get(missileRole)?.nmi??0))reach.set(missileRole,store);
    }
  }
  const doctrine=typeof u.tactical_state?.doctrine==='string'?u.tactical_state.doctrine:undefined;
  return {id:u.actor_id as string,kind:u.kind as number|undefined,air,doctrine,position:u.position,role:unitRoles[u.kind],reach,unknown,inventoryKnown:inventory?.known===true,activeTargets:unitActiveTargets(u)};
}

type Member=ReturnType<typeof member>;
type Tier=0|1|2;
type RangeRef={anchor:number;anchorAt:number;latest:number;latestAt:number};
type TierRecord={tier:1|2;vulnerable:boolean};
type Entry={
  targets:Map<string,string>;
  threats:Set<string>;
  visualAt:Map<string,number>;
  proximityTier:Map<string,TierRecord>;
  rangeRef:Map<string,RangeRef>;
  maxArmedTier:Tier;
  maxVulnerableTier:Tier;
  last:number;
};
type ProximityHit={actor_id:string;vulnerable:boolean;tier:1|2;distance:number;closing:boolean;escalated:boolean;position:Row};
type Evidence={own_weapons:{actor_id:string;weapon_id:string}[];exposed:Map<string,string[]>;visual:string[];proximity:ProximityHit[]};

function bearingOctant(from:Row,to:Row){
  const rad=Math.PI/180,lon=((to.longitude_deg-from.longitude_deg+540)%360)-180;
  const deg=(Math.atan2(lon*Math.cos((to.latitude_deg+from.latitude_deg)*rad/2),to.latitude_deg-from.latitude_deg)/rad+360)%360;
  return Math.floor(((deg+22.5)%360)/45);
}

function proximityRings(u:Member,reportedType:string|undefined,vulnerable:boolean,speedKnots:unknown):{outer:number;inner:number}|undefined{
  if(!u.kind||u.kind===5)return;
  if(reportedType==='aircraft'){
    if(u.kind===2)return; // Submerged submarines are not threatened by generic overhead aircraft.
    if(u.air&&vulnerable){
      const lead=positive(speedKnots)?(speedKnots*vulnerableAirVsAircraftLeadMin)/60:0;
      const outer=Math.min(vulnerableAirVsAircraftMaxOuterNmi,Math.max(vulnerableAirVsAircraftOuterNmi,lead));
      return {outer,inner:vulnerableAirVsAircraftInnerNmi};
    }
    if(u.air)return {outer:armedAirVsAircraftOuterNmi,inner:0};
    return {outer:shipVsAircraftOuterNmi,inner:shipVsAircraftInnerNmi};
  }
  if(reportedType==='helicopter'){
    return {outer:helicopterOuterNmi,inner:helicopterInnerNmi};
  }
  if(reportedType==='surface'||reportedType==='submarine'){
    if(u.air)return; // Airborne aircraft are covered by identified ship SAM ranges (potential_threat), not generic surface proximity.
    return {outer:surfaceSubOuterNmi,inner:surfaceSubInnerNmi};
  }
  if(reportedType==='torpedo'){
    if(u.air)return;
    return {outer:torpedoOuterNmi,inner:torpedoInnerNmi};
  }
}

/** Drop evidence for a departed unit without disturbing the rest of the notice. */
export function retainContactEvidence(event:MissionEvent,owns:(actor:string)=>boolean){
  const reasons:Row[]=[];
  for(const reason of event.reasons){
    if(reason.kind==='potential_target'){
      const own_weapons=reason.own_weapons.filter((pair:Row)=>owns(pair.actor_id));
      if(own_weapons.length)reasons.push({...reason,own_weapons});
    }else if(reason.kind==='potential_threat'){
      const exposed_actor_ids=reason.exposed_actor_ids.filter(owns);
      if(exposed_actor_ids.length)reasons.push({...reason,exposed_actor_ids});
    }else if(reason.kind==='closing_threat'){
      const exposed_actor_ids=reason.exposed_actor_ids.filter(owns);
      if(exposed_actor_ids.length){
        const vulnerable_actor_ids=Array.isArray(reason.vulnerable_actor_ids)?reason.vulnerable_actor_ids.filter(owns):[];
        const {vulnerable_actor_ids:_,...rest}=reason;
        reasons.push({...rest,exposed_actor_ids,...(vulnerable_actor_ids.length?{vulnerable_actor_ids}:{})});
      }
    }else if(reason.kind==='visual_detection'){
      const observer_actor_ids=reason.observer_actor_ids.filter(owns);
      if(observer_actor_ids.length)reasons.push({...reason,observer_actor_ids});
    }
  }
  if(!reasons.length)return;
  const {range_factor,...plot}=event;
  return {...plot,reasons,...(reasons.some(r=>r.kind==='potential_target'||r.kind==='potential_threat')?{range_factor}:{})};
}

function recomputeTierMax(entry:Entry){
  let armed:Tier=0,vulnerable:Tier=0;
  for(const rec of entry.proximityTier.values()){
    if(rec.vulnerable){if(rec.tier>vulnerable)vulnerable=rec.tier;}
    else{if(rec.tier>armed)armed=rec.tier;}
  }
  entry.maxArmedTier=armed;
  entry.maxVulnerableTier=vulnerable;
}

function retainMembers(entry:Entry,owns:(actor:string)=>boolean){
  for(const holders of [entry.targets,entry.threats,entry.visualAt,entry.proximityTier,entry.rangeRef])
    for(const actor of holders.keys())if(!owns(actor))holders.delete(actor);
  recomputeTierMax(entry);
}

function makeEntry(at:number):Entry{
  return {targets:new Map(),threats:new Set(),visualAt:new Map(),proximityTier:new Map(),rangeRef:new Map(),maxArmedTier:0,maxVulnerableTier:0,last:at};
}

function entryHasState(entry:Entry){
  return entry.targets.size>0||entry.threats.size>0||entry.visualAt.size>0||entry.proximityTier.size>0||entry.rangeRef.size>0;
}

/** Rolling range-closure detector that handles 5 kt subs as well as 1200 kt jets while rejecting jitter and reversal. */
function observeClosing(entry:Entry,actorId:string,distance:number,at:number,freshHostile:boolean){
  const ref=entry.rangeRef.get(actorId);
  if(!ref){
    entry.rangeRef.set(actorId,{anchor:distance,anchorAt:at,latest:distance,latestAt:at});
    return freshHostile;
  }
  const closing=freshHostile||(distance<ref.anchor-closingMinDropNmi&&distance<=ref.latest+closingReverseTolNmi);
  if(distance>ref.anchor){
    // Moving away or jittering outward: reset anchor to the new high-water mark.
    ref.anchor=distance;ref.anchorAt=at;
  }else if(at-ref.anchorAt>=closingWindowMaxSimS||ref.anchor-distance>=closingRollDropNmi){
    // Roll anchor forward once sustained closure or time window elapses so reversals are detected promptly.
    ref.anchor=ref.latest;ref.anchorAt=ref.latestAt;
  }
  ref.latest=distance;ref.latestAt=at;
  return closing;
}

function groupEvidence(units:Member[],s:Row,c:Row,observers:Set<string>,entry:Entry,role:string,fix:ReturnType<typeof freshFix>,at:number,skipCombatChecks:boolean,freshHostile:boolean,seeding:boolean,speedKnots:number|undefined){
  const evidence:Evidence={own_weapons:[],exposed:new Map(),visual:[],proximity:[]};
  const reportedType=c.details?.reported_type;
  const missile=reportedType==='missile',land=reportedType==='land';
  const plottedLand=land&&!!reportedContactPoint(c);
  const possible:Row[]=c.details?.identification===3?c.classification?.possible_weapon_ranges??[]:[];
  for(const u of units){
    // Missiles alert threatened units via own_unit_missile_inbound; visual sightings of SAMs
    // or already-plotted stationary land installations are not scout discoveries.
    if(!skipCombatChecks&&!missile&&!plottedLand&&observers.has(u.id))evidence.visual.push(u.id);
    if(!fix||!validPoint(u.position))continue;
    const own=u.reach.get(role);
    const vulnerable=!own;
    const other=possible.find(w=>w.target_role===u.role&&positive(w.range_nmi));
    const rings=proximityRings(u,reportedType,vulnerable,speedKnots);
    if(!own&&!other&&!rings)continue;
    const maxNmi=Math.max(own?own.nmi*exitFactor:0,other?other.range_nmi*exitFactor:0,rings?rings.outer*proximityExitFactor:0)+25;
    const latGapNmi=Math.abs(u.position.latitude_deg-fix.latitude_deg)*60;
    if(latGapNmi>maxNmi&&!entry.targets.has(u.id)&&!entry.threats.has(u.id)&&!entry.proximityTier.has(u.id)){
      entry.rangeRef.delete(u.id);
      continue;
    }
    const distance=distanceNmi(u.position,fix);
    if(distance>maxNmi&&!entry.targets.has(u.id)&&!entry.threats.has(u.id)&&!entry.proximityTier.has(u.id)){
      entry.rangeRef.delete(u.id);
      continue;
    }
    const closing=observeClosing(entry,u.id,distance,at,freshHostile);

    if(!skipCombatChecks){
      const ownRatio=own?distance/own.nmi:Infinity;
      // Missing data on the store that caused the notice is not an exit. A missing
      // reference for a different store should not mask a documented re-entry.
      const previous=entry.targets.get(u.id);
      if(own&&ownRatio<=factor){
        entry.targets.set(u.id,own.weapon_id);
        evidence.own_weapons.push({actor_id:u.id,weapon_id:own.weapon_id});
      }else if(previous&&ownRatio>exitFactor&&u.inventoryKnown&&!u.unknown.has(previous))entry.targets.delete(u.id);
    }

    const otherRatio=other?distance/other.range_nmi:Infinity;
    if(other&&otherRatio>exitFactor)entry.threats.delete(u.id);
    if(other&&otherRatio<=factor){
      entry.threats.add(u.id);
      const actors=evidence.exposed.get(other.weapon_name)??[];
      actors.push(u.id);evidence.exposed.set(other.weapon_name,actors);
    }

    if(rings){
      // Evaluate armed suppression BEFORE updating proximityTier so suppressed units never raise maxArmedTier.
      const autoEngagingAir=u.air&&!vulnerable&&(reportedType==='aircraft'||reportedType==='helicopter')&&(u.doctrine==='free'||u.doctrine==='free_air'||u.doctrine==='free_air_surface');
      const suppressArmed=!vulnerable&&(u.activeTargets.has(c.track_id)||autoEngagingAir);
      if(suppressArmed){
        entry.proximityTier.delete(u.id);
        continue;
      }
      const prevRec=entry.proximityTier.get(u.id);
      const prevTier:Tier=prevRec?.tier??0;
      let geomTier:Tier=prevTier;
      if(rings.inner>0&&distance<=rings.inner){
        geomTier=2;
      }else if(distance<=rings.outer){
        if(rings.inner>0&&prevTier===2&&distance<=rings.inner*proximityExitFactor)geomTier=2;
        else geomTier=1;
      }else{
        if(rings.inner>0&&prevTier===2&&distance<=rings.inner*proximityExitFactor)geomTier=2;
        else if(prevTier>=1&&distance<=rings.outer*proximityExitFactor)geomTier=1;
        else geomTier=0;
      }
      // Only latch upward transitions when actually closing (or explicitly seeding a baseline / self-mark).
      // Downgrades via exit hysteresis always apply.
      const nextTier:Tier=geomTier>prevTier&&!closing&&!seeding?prevTier:geomTier;
      if(nextTier>0)entry.proximityTier.set(u.id,{tier:nextTier as 1|2,vulnerable});
      else entry.proximityTier.delete(u.id);
      if(nextTier>0){
        evidence.proximity.push({actor_id:u.id,vulnerable,tier:nextTier as 1|2,distance,closing,escalated:nextTier>prevTier,position:u.position});
      }
    }
  }
  recomputeTierMax(entry);
  return evidence;
}

function crossedRange(reasons:Row[],prior:Row|undefined,previousUnits:Map<string,Row>,s:Row,c:Row,readSpeed?:ReadContactSpeed){
  if(!prior||prior.affiliation!==3||prior.details?.reported_type!==c.details?.reported_type)return false;
  const p=freshFix(prior);if(!p)return false;
  const role=plotRoles[c.details.reported_type];
  const fallbackSpeed=contactSpeed(s,c,readSpeed);
  for(const reason of reasons){
    for(const pair of reason.own_weapons??[]){
      const u=previousUnits.get(pair.actor_id);if(!u)continue;
      const old=member(u).reach.get(role);
      if(old&&old.weapon_id===pair.weapon_id&&validPoint(u.position)&&distanceNmi(u.position,p)>factor*old.nmi)return true;
    }
    for(const id of reason.exposed_actor_ids??[]){
      const u=previousUnits.get(id);if(!u||!validPoint(u.position))continue;
      if(reason.kind==='closing_threat'){
        const prevM=member(u);
        const prevSpeed=typeof prior.reported_motion?.speed_knots==='number'&&Number.isFinite(prior.reported_motion.speed_knots)?prior.reported_motion.speed_knots:fallbackSpeed;
        const prevRings=proximityRings(prevM,prior.details?.reported_type,!prevM.reach.get(role),prevSpeed);
        const threshold=reason.tier==='inner'?prevRings?.inner:prevRings?.outer;
        if(positive(threshold)&&distanceNmi(u.position,p)>threshold)return true;
        continue;
      }
      const old=prior.classification?.possible_weapon_ranges?.find((w:Row)=>w.target_role===unitRoles[u.kind]&&w.weapon_name===reason.possible_weapon_name);
      if(positive(old?.range_nmi)&&distanceNmi(u.position,p)>factor*old.range_nmi)return true;
    }
  }
  return false;
}

export class ContactBubbles {
  private readonly theaterCombat:boolean;
  constructor(theaterCombat=false){this.theaterCombat=theaterCombat;}
  private groups=new Map<string,Map<string,Entry>>();
  private missileSalvos=new Map<string,Map<string,number>>();
  private raidCooldowns=new Map<string,Map<string,number>>();
  private lastPresent=new Set<string>();
  clear(){this.groups.clear();this.missileSalvos.clear();this.raidCooldowns.clear();this.lastPresent.clear();}

  /** Latch contacts already present in a group's (or Theater's) opening baseline without emitting wakes. */
  seedOwner(s:Row,owner:string|undefined,owners:Ownership,readSpeed?:ReadContactSpeed){
    const key=owner??theaterBubbleKey;
    const isTheater=owner===undefined;
    const units:Member[]=[];
    for(const u of s.own_units??[]){
      if(u.player_controlled===true||u.tactical_state?.damage_state==='destroyed'||isGroundedAir(u))continue;
      const who=owners[u.actor_id];
      if(isTheater?(who!==undefined):who!==owner)continue;
      units.push(member(u));
    }
    if(!units.length)return;
    const at=s.simulation_s;
    let tracks=this.groups.get(key);if(!tracks){tracks=new Map();this.groups.set(key,tracks);}
    for(const c of s.contacts??[]){
      if(c.affiliation!==3)continue;
      const fix=freshFix(c),role=plotRoles[c.details?.reported_type];
      const observers=new Set<string>();
      if(c.details?.detections_known)for(const d of c.details.detections??[])
        if(d.source==='local'&&d.sensor_label==='Visual'&&freshAge(d.age_sim_s)&&d.observer_actor_id)observers.add(d.observer_actor_id);
      if(!fix&&!observers.size)continue;
      const entry=tracks.get(c.track_id)??makeEntry(at);
      const speedKnots=c.details?.reported_type==='aircraft'?contactSpeed(s,c,readSpeed):undefined;
      const evidence=groupEvidence(units,s,c,observers,entry,role,fix,at,isTheater&&!this.theaterCombat,false,true,speedKnots);
      for(const actor of evidence.visual)entry.visualAt.set(actor,at);
      entry.last=at;
      if(entryHasState(entry))tracks.set(c.track_id,entry);
    }
  }

  ownersOf(trackId:string):string[]{
    const owners:string[]=[];
    for(const [who,tracks] of this.groups){
      if(who===theaterBubbleKey)continue;
      const entry=tracks.get(trackId);
      if(entry&&(entry.targets.size||entry.threats.size||entry.visualAt.size||entry.proximityTier.size))owners.push(who);
    }
    return owners;
  }

  retainOwners(owners:Ownership,changed:ReadonlySet<string>){
    const active=new Set(Object.values(owners));
    for(const who of changed){
      this.missileSalvos.delete(who);
      this.raidCooldowns.delete(who);
      if(!active.has(who)){this.groups.delete(who);continue;}
      const tracks=this.groups.get(who);
      if(tracks)for(const [id,entry] of [...tracks]){
        retainMembers(entry,actor=>owners[actor]===who);
        if(!entryHasState(entry))tracks.delete(id);
      }
    }
    // Retain Theater-held unit entries when units are assigned away from Theater.
    const theaterTracks=this.groups.get(theaterBubbleKey);
    if(theaterTracks){
      this.missileSalvos.delete(theaterBubbleKey);
      this.raidCooldowns.delete(theaterBubbleKey);
      for(const [id,entry] of [...theaterTracks]){
        retainMembers(entry,actor=>owners[actor]===undefined);
        if(!entryHasState(entry))theaterTracks.delete(id);
      }
    }
  }

  observe(s:Row,before:Map<string,Row>,previousUnits:Map<string,Row>,owners:Ownership,affiliationChanges:Map<string,string>,emit:(event:MissionEvent,owner:string|undefined,salvoRepeat?:boolean,contact?:Row)=>void,selfMarkedBy?:Map<string,string|undefined>,readSpeed?:ReadContactSpeed){
    const groups=new Map<string,Member[]>();
    const present=new Set<string>();
    for(const u of s.own_units){
      if(u.player_controlled===true||u.tactical_state?.damage_state==='destroyed'||isGroundedAir(u))continue;
      const who=owners[u.actor_id];
      if(who==='Player')continue;
      const key=who??theaterBubbleKey;
      present.add(u.actor_id);
      let units=groups.get(key);if(!units){units=[];groups.set(key,units);}units.push(member(u));
    }
    if(!groups.size){this.groups.clear();this.missileSalvos.clear();this.raidCooldowns.clear();this.lastPresent.clear();return;}
    let membersChanged=false;
    for(const id of this.lastPresent)if(!present.has(id)){membersChanged=true;break;}
    this.lastPresent=present;
    const at=s.simulation_s;
    for(const c of s.contacts){
      const id=c.track_id,prior=before.get(id);
      if(c.affiliation!==3){for(const tracks of this.groups.values())tracks.delete(id);continue;}
      const fix=freshFix(c),role=plotRoles[c.details?.reported_type];
      const hasAffChange=affiliationChanges.has(id);
      const reportedType=c.details?.reported_type;
      const speedKnots=reportedType==='aircraft'?contactSpeed(s,c,readSpeed):undefined;
      const observers=new Set<string>();
      if(c.details?.detections_known)for(const d of c.details.detections??[])
        if(d.source==='local'&&d.sensor_label==='Visual'&&freshAge(d.age_sim_s)&&d.observer_actor_id)observers.add(d.observer_actor_id);
      for(const [key,units] of groups){
        const isTheater=key===theaterBubbleKey;
        const owner=isTheater?undefined:key;
        const selfMarked=!!selfMarkedBy?.has(id)&&selfMarkedBy.get(id)===owner;
        const freshHostile=hasAffChange&&!selfMarked;
        let tracks=this.groups.get(key);if(!tracks){tracks=new Map();this.groups.set(key,tracks);}
        const old=tracks.get(id);
        if(old&&membersChanged)retainMembers(old,actor=>present.has(actor));
        if(!fix&&!observers.size){if(old)old.last=at;continue;}
        const entry=old??makeEntry(at);
        const wasTarget=entry.targets.size>0,wasWeaponThreat=entry.threats.size>0||entry.visualAt.size>0;
        const prevArmedTier=entry.maxArmedTier,prevVulnerableTier=entry.maxVulnerableTier;
        // When a commander marks a contact hostile itself, latch its current proximity tier silently so it does not self-wake 1s later.
        const evidence=groupEvidence(units,s,c,observers,entry,role,fix,at,isTheater&&!this.theaterCombat,freshHostile,selfMarked,speedKnots);
        const {own_weapons,exposed,visual,proximity}=evidence;
        for(const actor of visual)entry.visualAt.set(actor,at);
        entry.last=at;
        if(entryHasState(entry))tracks.set(id,entry);else tracks.delete(id);

        const reasons:Row[]=[];
        if(!wasTarget&&own_weapons.length)reasons.push({kind:'potential_target',basis:'stocked_reference_range',own_weapons});
        if(!wasWeaponThreat)for(const [possible_weapon_name,exposed_actor_ids] of exposed)
          reasons.push({kind:'potential_threat',basis:'identified_class_reference',possible_weapon_name,exposed_actor_ids});
        if(!wasWeaponThreat&&visual.length)reasons.push({kind:'visual_detection',observer_actor_ids:visual});

        // Tiered closing-proximity wake: fires on escalation into outer/inner rings while closing
        // (or fresh hostile inside ring), with separate tracking for vulnerable vs armed assets.
        const vulnerableEscalated=entry.maxVulnerableTier>prevVulnerableTier;
        const armedEscalated=entry.maxArmedTier>prevArmedTier;
        const alreadyWaking=reasons.length>0;
        let closingReason:Row|undefined;
        let closingTier:1|2|undefined;
        let closingVuln=false;
        let closingAnchor:Row|undefined;
        if(!selfMarked&&proximity.length&&(vulnerableEscalated||armedEscalated)){
          const qualifying=proximity.filter(h=>h.closing&&h.escalated&&
            (h.vulnerable?h.tier>prevVulnerableTier:(h.tier>prevArmedTier&&!alreadyWaking)));
          if(qualifying.length){
            const maxTier=(qualifying.some(h=>h.tier===2)?2:1) as 1|2;
            const atTier=proximity.filter(h=>h.tier>=maxTier||(h.vulnerable&&h.tier>prevVulnerableTier));
            const exposedIds=atTier.map(h=>h.actor_id);
            const vulnIds=atTier.filter(h=>h.vulnerable).map(h=>h.actor_id);
            let nearestQualifying=qualifying[0];
            for(const h of qualifying)if(h.distance<nearestQualifying.distance)nearestQualifying=h;
            const minDist=Math.round(Math.min(...atTier.map(h=>h.distance))*10)/10;
            closingTier=maxTier;
            closingVuln=qualifying.some(h=>h.vulnerable);
            closingAnchor=nearestQualifying.position;
            closingReason={
              kind:'closing_threat',
              tier:maxTier===2?'inner':'outer',
              exposed_actor_ids:exposedIds,
              ...(vulnIds.length?{vulnerable_actor_ids:vulnIds}:{}),
              min_distance_nmi:minDist,
            };
          }
        }
        let closingDeferred=false;
        if(closingReason&&fix&&closingTier!==undefined&&closingAnchor){
          // Always enforce octant+anchor raid cooldown on closing_threat, even when co-occurring with potential_target.
          const octant=bearingOctant(closingAnchor,fix);
          const cooldown=closingTier===2?innerRaidCooldownSimS:outerRaidCooldownSimS;
          const bucket=`${closingTier}:${closingVuln?'v':'a'}:${octant}:${Math.round(closingAnchor.latitude_deg)}:${Math.round(closingAnchor.longitude_deg)}`;
          let byBucket=this.raidCooldowns.get(key);if(!byBucket){byBucket=new Map();this.raidCooldowns.set(key,byBucket);}
          const last=byBucket.get(bucket);
          if(last!==undefined&&at>=last&&at-last<cooldown)closingDeferred=true;
          else byBucket.set(bucket,at);
        }
        const closingOnlyDeferred=Boolean(closingReason&&closingDeferred&&reasons.length===0);
        if(closingReason&&(!closingDeferred||reasons.length===0))reasons.push(closingReason);

        if(reasons.length){
          const change=affiliationChanges.get(id)??(crossedRange(reasons,prior,previousUnits,s,c,readSpeed)?'entered_range':'newly_relevant');
          const ranged=reasons.some(r=>r.kind==='potential_target'||r.kind==='potential_threat');
          let salvoRepeat=false;
          // Coalesce staggered missile-salvo potential_target wakes per task group and ~30 nmi cell.
          if(c.details?.reported_type==='missile'&&fix&&reasons.every(r=>r.kind==='potential_target')){
            const cell=`${Math.round(fix.latitude_deg*2)}:${Math.round(fix.longitude_deg*2)}`;
            let byCell=this.missileSalvos.get(key);if(!byCell){byCell=new Map();this.missileSalvos.set(key,byCell);}
            const last=byCell.get(cell);
            if(last!==undefined&&at>=last&&at-last<salvoCooldownSimS)salvoRepeat=true;
            else byCell.set(cell,at);
          }else if(closingOnlyDeferred){
            salvoRepeat=true;
          }
          emit({...plotEvent('contact_became_relevant',s,c,readSpeed),change,...(ranged?{range_factor:factor}:{}),reasons},owner,salvoRepeat,c);
        }
      }
    }
    // Keep an intermittent track's latch briefly. No extrapolation or cross-ID association.
    for(const tracks of this.groups.values())for(const [id,entry] of tracks)if(at-entry.last>60)tracks.delete(id);
    for(const [who,byCell] of this.missileSalvos){
      for(const [cell,last] of byCell)if(at-last>=salvoCooldownSimS)byCell.delete(cell);
      if(!byCell.size)this.missileSalvos.delete(who);
    }
    for(const [who,byBucket] of this.raidCooldowns){
      for(const [bucket,last] of byBucket){
        const cooldown=bucket.startsWith('2:')?innerRaidCooldownSimS:outerRaidCooldownSimS;
        if(at-last>=cooldown)byBucket.delete(bucket);
      }
      if(!byBucket.size)this.raidCooldowns.delete(who);
    }
  }
}
