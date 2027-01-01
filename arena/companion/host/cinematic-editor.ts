import {filmStore,holdThroughCrossing,isAirMount,isFormationShot,isShipGroup,isWeaponChase,motionSalt,motionSeed,motionKeys,type CinemaLock,type CinemaShot,type FilmBeat,type Move,type Standby} from '../shared/cinematic.ts';
import {StoryDesk,combat,importance,lifetime,metres,reportedWeaponGap} from './cinematic-desk.ts';
import {airLaunches,arrivals,carrierAngle,departures,framing,type Profile} from './cinematic-framing.ts';
import type {Row} from '../shared/replay.ts';
import {reportedContactPoint} from './contacts.ts';

const isCountermeasure=(c:Row)=>{
  const text=[...(c.details?.detected_signatures??[]).map((s:Row)=>`${s?.key??''} ${s?.label??''}`),c.classification?.label??'',c.classification?.detail_label??''].join(' ');
  return /\b(?:noisemaker|decoy|chaff|flare|sonobuoy)\b/i.test(text);
};
const platform=(c:Row)=>c.affiliation===3&&c.details?.identification===3&&c.details?.track_state===1&&!!reportedContactPoint(c)&&['surface','submarine','aircraft','helicopter','land'].includes(c.details.reported_type)&&!isCountermeasure(c);
const lost=(u:Row)=>u.tactical_state?.damage_state==='destroyed';
const sinking=(u:Row)=>u.tactical_state?.critical_effects?.includes('sinking');
const sceneLimit=30;
const quietReview=20;
const focusDuration=30;
const focusReview=12;
const platformActionReview=7;
const warningReview=4.5,subWarningReview=7.5,warningRepeat=12;
const subSilhouetteCooldown=60,torpedoFollowCooldown=35,shipFollowCooldown=14,lookbackCooldown=18;
const terminalLead=7.5,terminalLimit=11,hullImpactHold=3.2,interceptorCooldown=14;
const bombReleaseWindow=1,bombWatchdog=45,standoffBombHold=12,buoyGlobalCooldown=120;
const formationReach=2900,lineReach=6200;
const terminalStore=(kind?:string)=>kind==='missile'||kind==='torpedo';
const dropMissileName=(label?:string)=>typeof label==='string'&&/\b(?:agm-?84[a-z]?|agm-?86[a-z]?|agm-?123[a-z]?|am-?39|as-?[246][a-z]?|as-?1[13][a-z]?|asm-?1|penguin|gabriel[- ]?3as|yj-?[168][a-z]?|hy-?3[a-z]?)\b/i.test(label);
type WeaponRole='surface'|'anti-missile'|'sam'|'air';
const interceptor=(role?:WeaponRole)=>role==='anti-missile'||role==='sam';
type Release={kind:string;launcher:string;track?:string;role?:WeaponRole;drop?:boolean;seenInFlight?:boolean;lockTarget?:string};
function classifyWeaponRole(kind:string,w:Row,target?:Row):{role?:WeaponRole;definite:boolean}{
  if(kind!=='missile')return {definite:false};
  const targetType=target?.details?.reported_type;
  if(targetType==='surface'||targetType==='land')return {role:'surface',definite:true};
  if(targetType==='missile')return {role:'anti-missile',definite:true};
  if(targetType==='aircraft'||targetType==='helicopter')return {role:'air',definite:true};
  const label=typeof w.weapon_type==='string'?w.weapon_type:'';
  // A dual-purpose SAM/ASuW label alone doesn't establish a surface attack.
  if(/\bsam\b/i.test(label))return {role:'sam',definite:false};
  if(/\b(?:asm|ashm|agm|ssm|slcm|alcm|tlam|arm|asuw|anti[- ]?(?:ship|surface|radiation)|land[- ]?attack|cruise)\b/i.test(label))return {role:'surface',definite:false};
  if(/\b(?:aam|anti[- ]?air)\b/i.test(label))return {role:'air',definite:false};
  return {definite:false};
}
const strafe=(reason:FilmBeat,kind?:string)=>reason==='gunfire'||reason==='launch'&&kind==='rocket';
const shortAir=(move?:Move|'aftermath',reason?:FilmBeat)=>isAirMount(move)||move==='air-release'||move==='air-drop-release'||move==='air-launch-wide'||move==='air-profile'&&(reason==='launch'||reason==='gunfire')||move==='air-landing'||move==='air-evasion'||move==='air-maneuver'||move==='firing-quarter';
type Beat=Pick<CinemaShot,'subject'|'reason'|'lossFix'|'other'>&{at:number;passage?:string;narrative:string;action:string;air:boolean;hull:boolean;cue?:'terminal-ready'|'outcome-ready'};
const beatKey=(reason:FilmBeat,subject:string,other?:string)=>reason==='refuel'?`${reason}:${subject}:${other}`:`${reason}:${subject}`;
const projectileBeat=(r:FilmBeat)=>holdThroughCrossing(r)||r==='weapon-lock'||r==='weapon-follow'||r==='weapon-outcome';
const quietBeat=(r:FilmBeat)=>!combat(r)&&r!=='approach'&&r!=='takeoff'&&r!=='refuel';
// Match released display classes across the two lists. A broad surface/air label is not a class.
const classKeyCache=new Map<string,string|undefined>();
function classKey(label:unknown){
  if(typeof label!=='string')return;
  if(classKeyCache.has(label))return classKeyCache.get(label);
  const key=label.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
  const out=key&&!/^(?:unknown|air|aircraft|surface|ship|submarine|helicopter|land|airbase|truck|radiostation|(?:small|medium|large) aaa)$/.test(key)?`class:${key.replace(/ /g,'')}`:undefined;
  if(classKeyCache.size>=512)classKeyCache.clear();
  classKeyCache.set(label,out);
  return out;
}
type Side='player'|'opponent';
const oppPrefix='opp:';
const isOpp=(id?:string)=>!!id&&id.startsWith(oppPrefix);
const pref=(side:Side,id:string)=>side==='opponent'?oppPrefix+id:id;
const unitSide=(id?:string):Side=>isOpp(id)?'opponent':'player';
const sideBundleTarget=3;
function normalizeUnit(side:Side,u:Row):Row{
  if(side==='player')return u;
  const actor_id=oppPrefix+u.actor_id,ts=u.tactical_state;
  const formation_id=typeof ts?.formation_id==='string'&&ts.formation_id?oppPrefix+ts.formation_id:ts?.formation_id;
  return formation_id!==ts?.formation_id?{...u,actor_id,tactical_state:{...ts,formation_id}}:{...u,actor_id};
}
function normalizeWeapon(side:Side,w:Row):Row{
  if(side==='player')return w;
  return {...w,launcher_id:oppPrefix+w.launcher_id,...(w.target_track_id?{target_track_id:oppPrefix+w.target_track_id}:{})};
}
type SideFeed={
  scene:string;cursor:number;direct:Set<number>;lastFrame:number;lastSimulation:number;
  units:Map<string,Row>;weapons:Map<string,Row>;rawWeaponIds:Set<string>;hasOwnWeaponsList:boolean;
  weaponContacts:Map<string,Row>;
  distances:Map<string,{target:string;gap:number;arrival?:number}>;
  inbound:Set<string>;priorInbound:Set<string>;inboundMissiles:Map<string,Row>;
  turning:Set<string>;
};
function emptySide():SideFeed{return {scene:'',cursor:0,direct:new Set(),lastFrame:-Infinity,lastSimulation:NaN,
  units:new Map(),weapons:new Map(),weaponContacts:new Map(),rawWeaponIds:new Set(),hasOwnWeaponsList:false,
  distances:new Map(),inbound:new Set(),priorInbound:new Set(),inboundMissiles:new Map(),turning:new Set()};}
const unitKey=(id:string,u:Row)=>{const cls=classKey(u.identity?.class_label);return cls?(isOpp(id)?oppPrefix+cls:cls):`unit:${id}`;};
const trackKey=(id:string,c:Row)=>classKey(c.classification?.label)??classKey(c.classification?.detail_label)??(c.details?.reported_type?`generic:${c.details.reported_type}`:`track:${id}`);
const ownProfile=(u:Row):Profile=>u.kind===1?'surface':u.kind===2?'sub':u.kind===3?'air':u.kind===4?'helo':'fixed';
const contactProfile=(c:Row):Profile=>c.details?.reported_type==='surface'?'surface':c.details?.reported_type==='submarine'?'sub':c.details?.reported_type==='land'?'fixed':c.details?.reported_type==='helicopter'?'helo':'air';
function solarElevationDeg(zuluS:number,latDeg:number,lonDeg:number){
  const d=new Date(zuluS*1000),doy=(zuluS*1000-Date.UTC(d.getUTCFullYear(),0,1))/86_400_000+1;
  const decl=23.44*Math.sin(2*Math.PI*(284+doy)/365)*Math.PI/180;
  const utcH=d.getUTCHours()+d.getUTCMinutes()/60+d.getUTCSeconds()/3600;
  const ha=(((utcH+lonDeg/15)%24+24)%24-12)*15*Math.PI/180,lat=latDeg*Math.PI/180;
  return Math.asin(Math.max(-1,Math.min(1,Math.sin(lat)*Math.sin(decl)+Math.cos(lat)*Math.cos(decl)*Math.cos(ha))))*180/Math.PI;
}

/** One contest per cut, on a spectator wall clock. Events during the hold compete; they aren't a playback queue. */
export class FilmEditor{
  shot?:CinemaShot;private cutAt=-Infinity;private confirmed=0;private seq=0;private scene='';
  private playerSide=emptySide();private opponentSide=emptySide();private hasOpponent=false;
  private lastPlayerRef?:Row;private lastOpponentRef?:Row;private sideRun?:{side:Side;shots:number};
  private sideFeed(side:Side){return side==='opponent'?this.opponentSide:this.playerSide;}
  private identified=new Set<string>();private units=new Map<string,Row>();private tracks=new Map<string,Row>();
  private candidates=new Map<string,Beat>();private recent=new Map<string,number>();private shownLoss=new Set<string>();
  private attribution=new Map<string,{actor:string;at:number;ambiguous:boolean}>();private stations=new Map<string,{at:number;formation:string}>();private weapons=new Map<string,Row>();
  private buoyLines=new Map<string,number>();
  private transfers=new Map<string,number>();private hulls=new Map<string,{plot:Row;seen:number}>();
  private casualties=new Map<string,Row>();
  private shownWarnings=new Map<string,{at:number;threat?:string}>();
  private lastFrame=-Infinity;
  private turning=new Set<string>();private lastManeuver=-Infinity;
  private carrierViews=new Map<string,Move[]>();
  private salt=0;private departureTake=0;private arrivalTake=0;private chaseTake=0;
  private locks=new Map<string,string>();private desk=new StoryDesk();private covered=new Set<string>();private terminalCovered=new Set<string>();private briefLoss=false;private liveNarrative?:string;
  private previewOptions:Array<()=>Standby>=[];private cachedPreview?:Standby[];
  get preview():Standby[]{return this.cachedPreview??=this.previewOptions.map(build=>build());}
  private clearPreview(){this.previewOptions=[];this.cachedPreview=[];}
  decision='Waiting for a picture';private nextReview?:number;private fastCuts:number[]=[];
  private collecting=false;
  private lastInsert=-Infinity;private lastLookback=-Infinity;private lastShipFollow=-Infinity;private lastFormation=-Infinity;private lastFlightQuarter=-Infinity;private lastMount=-Infinity;private lastCockpit=-Infinity;private lastBuoy=-Infinity;private lastSubSilhouette=-Infinity;private lastTorpedoFollow=-Infinity;private torpedoSeen=new Map<string,number>();private flybyAcquired=false;private releases=new Map<string,Release>();
  private distances=new Map<string,{target:string;gap:number;arrival?:number}>();private outcomes=new Set<string>();private lastOutcome=-Infinity;private witnessUntil=-Infinity;
  private lastSurfaceOutcome=-Infinity;private impactUntil=-Infinity;private lastInterceptor=-Infinity;
  private passRelease?:{id:string;at:number};
  collect(work:()=>void){this.collecting=true;try{work();}finally{this.collecting=false;}}
  private missing=false;private rejected=new Map<string,number>();
  private lastPictured=new Map<string,number>();
  private shownWreck=new Map<string,number>();
  private lastFormationOf=new Map<string,string>();
  private dark=false;
  private plotCourse?:(contact:Row)=>number|undefined;
  private airLaunchTake=0;private dropLaunchTake=0;private airImpactTake=0;private strafeTake=0;
  private shown:Array<{move:Move|'aftermath';shot:CinemaShot}>=[];private passages=new Map<string,number>();private proposedPassage?:string;private lastAirArrival=-Infinity;private rate=1;
  private focused?:{subject:string;until:number;formation:boolean;initial:boolean};

  private get onAirMove(){return this.shown[0]?.shot.id===this.shot?.id?this.shown[0]?.move:this.shot?.move;}
  private terminalWeaponId(shot:CinemaShot){
    return shot.reason==='weapon-terminal'&&shot.secondary&&shot.move!=='torpedo-chase'?shot.secondary:shot.subject;
  }
  private get shortPlatformAction(){
    const shot=this.shot;
    if(!shot||this.onAirMove==='wreck'||this.onAirMove==='aftermath')return false;
    const unit=this.units.get(shot.subject),track=this.tracks.get(shot.subject);
    const profile=unit?ownProfile(unit):track?contactProfile(track):undefined;
    return ['launch','gunfire','impact'].includes(shot.reason)&&(profile==='surface'||profile==='fixed'||profile==='sub')||
      profile==='sub'&&(shot.reason==='mast'||shot.reason==='surface');
  }
  private get standoffBomb(){
    if(this.shot?.reason!=='bomb-drop')return false;
    const d=this.distances.get(this.shot.subject);
    return d!==undefined&&(d.arrival!==undefined?d.arrival-this.lastFrame>30:d.gap>5500);
  }
  get sceneDeadline(){
    if(this.shot&&holdThroughCrossing(this.shot.reason))return Math.max(this.witnessUntil,this.cutAt+(this.shot.id!==this.confirmed?2:this.shot.reason==='bomb-drop'?(this.standoffBomb?standoffBombHold:bombWatchdog):terminalLimit));
    if(this.shot?.reason==='warning'&&this.shot.id===this.confirmed)return Math.max(this.witnessUntil,this.cutAt+(this.isSub(this.shot.subject)?subWarningReview:warningReview));
    if(this.shot?.id===this.confirmed&&(this.onAirMove==='fly-by'||this.flybyAcquired))return Math.max(this.witnessUntil,this.cutAt+7.5);
    if(this.shot?.id===this.confirmed&&this.shot.reason==='takeoff'&&this.onAirMove==='pass')return Math.max(this.witnessUntil,this.cutAt+12);
    if(this.shot?.id===this.confirmed&&shortAir(this.onAirMove,this.shot?.reason))return Math.max(this.witnessUntil,this.cutAt+(this.shot?.reason==='approach'?13:7));
    if(this.shot?.id===this.confirmed&&(this.shot.reason==='approach'||this.shot.reason==='takeoff'))return Math.max(this.witnessUntil,this.cutAt+13);
    if(this.shot?.id===this.confirmed&&this.onAirMove==='air-portrait')return Math.max(this.witnessUntil,this.cutAt+9);
    if(this.shot?.id===this.confirmed&&this.shortPlatformAction)return Math.max(this.witnessUntil,this.cutAt+platformActionReview);
    if(this.shot?.id===this.confirmed&&this.shot.reason==='focus')return Math.max(this.witnessUntil,this.cutAt+focusReview);
    return this.shot&&this.shot.id===this.confirmed?Math.max(this.witnessUntil,this.cutAt+(this.shot.reason==='weapon-outcome'?5:this.shot.move==='weapon-lookback'?5:this.shot.move==='weapon-profile'?7:this.shot.move==='torpedo-profile'?9:this.shot.move==='wreck'?12:this.shot.reason==='buoy'?12:this.shot.reason==='refuel'?16:this.shot.reason==='loss'?(this.briefLoss?2.5:8):projectileBeat(this.shot.reason)?12:quietBeat(this.shot.reason)?quietReview:sceneLimit)):undefined;
  }
  get pendingDeadline(){
    const deadlines=[this.nextReview,this.focused?.until].filter((d):d is number=>d!==undefined);
    return deadlines.length?Math.min(...deadlines):undefined;
  }
  focus(subject:string,now:number,formation=false,cut=true){
    if(!this.availableSubject(subject))return;
    this.rejected.delete(subject);
    const same=this.focused?.subject===subject;
    this.focused={subject,until:now+focusDuration,formation,initial:!same||(this.focused?.initial??false)};
    if(!cut)return;
    if(same&&this.shot?.subject===subject&&!this.missing)return;
    this.witnessUntil=-Infinity;
    return this.select(now,true,true);
  }
  private availableSubject(id:string){
    if(this.shownLoss.has(id))return false;
    const unit=this.units.get(id);
    if(unit)return !lost(unit);
    return this.tracks.has(id)||this.weapons.has(id);
  }
  applied(id:number,now:number,actual?:Move|'aftermath'){if(id===this.shot?.id&&this.confirmed!==id){
    this.shown.unshift({move:actual??this.shot.move,shot:this.shot});this.shown.length=Math.min(2,this.shown.length);
    const move=this.shown[0].move;if(this.shot.reason==='weapon-lock'&&isWeaponChase(move))this.chaseTake=move==='weapon-chase-tele'?1:0;
    if(this.shot.reason==='warning')for(const key of this.warningKeys(this.shot.subject,this.shot.narrative,this.shot.other)){
      this.shownWarnings.delete(key);this.shownWarnings.set(key,{at:now,threat:this.shot.other});
      if(this.shownWarnings.size>64)this.shownWarnings.delete(this.shownWarnings.keys().next().value!);
    }
    if(move==='launch-close'||move==='helo-lift')this.lastInsert=now;
    if(move==='weapon-lookback')this.lastLookback=now;
    if(this.shot.reason==='weapon-follow'&&this.isSurface(this.shot.other))this.lastShipFollow=now;
    if(isShipGroup(move))this.lastFormation=now;
    if(move!=='aftermath'&&this.carrierPortrait(this.shot)){
      const id=this.shot.subject,history=this.carrierViews.get(id)??[];
      history.unshift(move);if(history.length>4)history.pop();
      this.carrierViews.set(id,history);
      if(this.carrierViews.size>32)this.carrierViews.delete(this.carrierViews.keys().next().value!);
    }
    if(move==='flight-quarter')this.lastFlightQuarter=now;
    if(isAirMount(move))this.lastMount=now;
    if(move==='air-mount-cockpit')this.lastCockpit=now;
    if(move==='air-maneuver')this.lastManeuver=now;
    if(move==='sub-silhouette')this.lastSubSilhouette=now;
    if(move==='torpedo-profile')this.lastTorpedoFollow=now;
    if(this.shot.reason==='buoy')this.lastBuoy=now;
    this.flybyAcquired=move==='fly-by';
    const launchAngle=airLaunches[this.airLaunchTake];
    const strafing=strafe(this.shot.reason,this.releaseKind(this.shot.action??''));
    if(strafing&&(move==='air-maneuver'||move==='firing-quarter'||move==='air-profile'))this.strafeTake=(this.strafeTake+1)%3;
    if(!strafing&&this.shot.reason==='launch'&&(move===launchAngle||launchAngle==='air-maneuver'&&move==='air-release'))this.airLaunchTake=(this.airLaunchTake+1)%airLaunches.length;
    if(move==='air-drop-release')this.dropLaunchTake=(this.dropLaunchTake+1)%4;
    if(this.proposedPassage!==undefined){this.lastAirArrival=now;if(this.proposedPassage)this.passages.set(this.proposedPassage,now);}
    if(this.shot.reason==='takeoff'&&this.units.get(this.shot.subject)?.kind===3){
      const shownMove=actual??this.shot.move,i=departures.findIndex(m=>m===shownMove);
      this.departureTake=((i<0?this.departureTake:i)+1)%departures.length;
    }
    if(this.shot.reason==='approach'&&this.units.get(this.shot.subject)?.kind===3){
      const shownMove=actual??this.shot.move,i=arrivals.findIndex(m=>m===shownMove);
      if(i>=0||shownMove!=='air-mount-aft')this.arrivalTake=((i<0?this.arrivalTake:i)+1)%arrivals.length;
    }
    this.confirmed=id;this.cutAt=now;this.liveNarrative=this.shot.narrative;
    if(this.shot.reason==='weapon-outcome')this.noteOutcome(this.shot.subject,now);
    if(this.shot.reason==='loss')this.shownLoss.add(this.shot.subject);
    if(move==='wreck'||this.shot.reason==='impact'&&this.isSurface(this.shot.subject))this.impactUntil=now+hullImpactHold;
    if((this.shot.reason==='weapon-terminal'||this.shot.reason==='weapon-outcome')&&interceptor(this.weaponRole(this.shot.subject)))this.lastInterceptor=now;
    if(move==='wreck'){this.shownWreck.delete(this.shot.subject);this.shownWreck.set(this.shot.subject,now);
      if(this.shownWreck.size>64)this.shownWreck.delete(this.shownWreck.keys().next().value!);}
    if(projectileBeat(this.shot.reason)){const wid=this.terminalWeaponId(this.shot);this.covered.add(wid);if(this.covered.size>256)this.covered.delete(this.covered.values().next().value!);}
    if(this.shot.reason==='weapon-terminal'){const wid=this.terminalWeaponId(this.shot);this.terminalCovered.add(wid);if(this.terminalCovered.size>256)this.terminalCovered.delete(this.terminalCovered.values().next().value!);
      if(this.weaponRole(wid)==='air')this.airImpactTake=(this.airImpactTake+1)%5;}
    const shotSide:Side=this.shot.subject.startsWith('shot-')?unitSide(this.shot.other):this.shot.subject.startsWith('track-')?'opponent':unitSide(this.shot.subject);
    if(this.sideRun?.side===shotSide)this.sideRun.shots++;else this.sideRun={side:shotSide,shots:1};
    const key=this.pictureClass(this.shot.subject);
    this.lastPictured.delete(key);this.lastPictured.set(key,now);
    if(this.lastPictured.size>256)this.lastPictured.delete(this.lastPictured.keys().next().value!);
    return true;
  }return false;}
  reframed(id:number,actual:Move){if(this.shown[0]?.shot.id===id&&this.shot?.id===id)this.shown[0].move=actual;}
  private noteOutcome(id:string,shownAt?:number){
    if(shownAt!==undefined){
      this.lastOutcome=shownAt;
      if(this.weaponRole(id)==='surface')this.lastSurfaceOutcome=shownAt;
    }
    this.outcomes.add(id);if(this.outcomes.size>256)this.outcomes.delete(this.outcomes.values().next().value!);
  }
  witness(id:number,subject:string,now:number,finished:boolean){if(this.shot?.id!==id||this.shot.subject!==subject)return;
    if(finished){this.witnessUntil=-Infinity;this.missing=true;return this.expire(now);}
    this.noteOutcome(this.terminalWeaponId(this.shot),now);this.witnessUntil=now+7;}
  lostWeapon(id:number,subject:string,now:number){if(!this.shot||!projectileBeat(this.shot.reason)||this.shot.id!==id||this.shot.subject!==subject)return;
    this.unavailable(id,subject,now,false);return this.select(now,true);}
  unavailable(id:number,subject:string,now:number,rejected:boolean){
    if(this.shot?.id!==id||this.shot.subject!==subject)return;
    if(this.shot.reason==='weapon-lock')this.locks.delete(subject);
    if(rejected&&this.focused?.subject===subject)this.focused=undefined;
    this.missing=true;if(rejected)this.rejected.set(subject,now+45);
  }
  weaponLocks(rows:CinemaLock[],now:number){
    const previous=this.locks;
    this.locks=new Map(rows.filter(r=>/^shot--?\d+$/.test(r.shot)&&typeof r.launcher==='string').map(r=>[r.shot,r.launcher]));
    for(const {shot,launcher,kind} of rows){if(this.locks.get(shot)!==launcher||!this.units.has(launcher))continue;
      if(kind)this.rememberRelease(shot,launcher,kind);
      if(!previous.has(shot)&&!terminalStore(this.releaseKind(shot)))this.offer(shot,'weapon-lock',now,undefined,launcher);}
    for(const shot of previous.keys())if(!this.locks.has(shot)){
      this.candidates.delete(`weapon-lock:${shot}`);
      // A fresh closing sample can offer this round again. Leave the on-air shot alone.
      this.candidates.delete(`weapon-terminal:${shot}`);
      const release=this.releases.get(shot);if(release)release.lockTarget=undefined;
    }
    return this.select(now,true);
  }
  private nearestThreat(subject:string,survivors=this.units){
    const pos=(survivors.get(subject)??this.units.get(subject))?.position;if(!pos)return;
    const side=unitSide(subject),feed=this.sideFeed(side);
    let best:string|undefined,near=4500;
    for(const [id,pt] of feed.inboundMissiles){const d=metres(pos,pt);if(d<near){near=d;best=id;}}
    if(this.hasOpponent){
      const otherFeed=this.sideFeed(side==='player'?'opponent':'player');
      for(const [id,w] of otherFeed.weapons){
        if(this.releaseKind(id)!=='missile'||!w.position)continue;
        const d=metres(pos,w.position);if(d<near){near=d;best=id;}
      }
    }
    return best;
  }
  private offer(subject:string|undefined,reason:FilmBeat,now:number,plot?:Row,other?:string,passage?:string,survivors=this.units){
    if(!subject||this.shownLoss.has(subject)&&reason!=='sinking')return;
    if(reason==='warning'&&!other){const previous=this.candidates.get(`warning:${subject}`);if(previous&&now-previous.at<1.5)other=previous.other;other??=this.nearestThreat(subject,survivors);}
    if(reason==='launch')this.candidates.delete(`run-in:${subject}`);
    if(reason==='run-in'&&(this.candidates.has(`launch:${subject}`)||now-(this.recent.get(`launch:${subject}`)??-Infinity)<6))return;
    const weapon=projectileBeat(reason),anchor=weapon?other??subject:subject;
    const u=plot??this.units.get(anchor)??this.tracks.get(anchor),ctx={actor:anchor,group:u?.tactical_state?.formation_id,point:u?.position??(u&&reportedContactPoint(u)),air:[3,4].includes(u?.kind)||['aircraft','helicopter'].includes(u?.details?.reported_type)};
    const story=this.desk.associate(reason,ctx,now,weapon?subject:other);
    // Keep the acquired view through the first hit on this hull. A burst can't keep extending the take.
    if(reason==='impact'&&this.shot?.subject===subject&&this.shot.id===this.confirmed&&!this.missing&&
      (u?.kind===1||u?.details?.reported_type==='surface')){
      if(this.impactUntil===-Infinity)this.impactUntil=now+hullImpactHold;
      this.liveNarrative=story;return;
    }
    // An off-camera aircraft loss offers a reaction on a surviving flight mate. For a solo
    // own aircraft, fall through to a brief aftermath; drop solo enemy air tracks.
    let response:string|undefined;
    if(reason==='loss'&&ctx.air&&this.shot?.subject!==subject&&this.shot?.secondary!==subject){
      const peer=this.wing(subject,u,survivors);
      if(peer){response=`loss:${subject}`;subject=peer;reason='reaction';}
      else if(!u?.kind||!u.position)return;
    }
    // A deeply submerged submarine leaves nothing visible at the surface; drop empty-ocean last_position cuts.
    if(reason==='loss'&&!u?.kind&&u?.details?.reported_type==='submarine'&&Number.isFinite(u.details.reported_height_ft)&&u.details.reported_height_ft*.3048<-20)return;
    const gunfire=reason==='gunfire'||reason==='under-fire';
    if(gunfire&&this.shot?.subject===subject&&!this.missing&&this.shot.reason===reason)return;
    if(passage&&this.passages.has(passage)){this.passages.set(passage,now);return;}
    // Even unrelated aircraft can report a continuous stream of arrivals. Leave a scene
    // between these routine beats; a discharge, launch or loss can still cut normally.
    if(passage!==undefined&&now-this.lastAirArrival<sceneLimit)return;
    if(reason==='arrival'&&subject===this.shot?.subject)return;
    const key=beatKey(reason,subject,other);
    if(reason==='refuel'){const last=this.transfers.get(key);this.transfers.set(key,now);
      // Repeated positive transfers describe the same connection, including simultaneous receivers.
      if(last!==undefined&&now-last<22&&this.recent.has(key))return;}
    if(reason==='buoy'){
      const last=this.buoyLines.get(subject);this.buoyLines.set(subject,now);if(this.buoyLines.size>128)this.buoyLines.delete(this.buoyLines.keys().next().value!);
      // Repeated releases from the same aircraft or across ASW patrols stay sparse.
      if(last!==undefined&&now-last<75||now-this.lastBuoy<buoyGlobalCooldown)return;
    }
    if(reason!=='reframe'&&reason!=='focus'&&now-(this.recent.get(key)??-Infinity)<(reason==='impact'?20:combat(reason)?gunfire?9:7:45))return;
    const action=response??(weapon?this.weapons.get(subject)?.release_id??subject:reason==='launch'&&other?other:`${reason}:${subject}:${Math.floor(now*10)}`);
    const beat:Beat={subject,reason,at:now,other,passage,narrative:story,action,air:ctx.air,hull:u?.kind===1||u?.details?.reported_type==='surface'};
    if(reason==='loss'||reason==='sinking'){
      if(beat.hull&&u){this.casualties.set(subject,u);if(this.casualties.size>64)this.casualties.delete(this.casualties.keys().next().value!);}
      const p=ctx.point;
      if(p&&Number.isFinite(p.latitude_deg)&&Number.isFinite(p.longitude_deg))beat.lossFix={lat:p.latitude_deg,lon:p.longitude_deg,heightM:u?.tactical_state?.height_m??(u?.details?.reported_height_ft??0)*.3048,label:u?.identity?.display_name??u?.classification?.label??subject};
    }
    this.candidates.set(key,beat);
    if(this.candidates.size>64){const weakest=[...this.candidates].sort(([,a],[,b])=>importance[a.reason]-importance[b.reason]||a.at-b.at)[0];this.candidates.delete(weakest[0]);}
    return beat;
  }
  private releaseKind(subject:string){return this.releases.get(this.weapons.get(subject)?.release_id??subject)?.kind;}
  private weaponRole(subject:string){return this.releases.get(this.weapons.get(subject)?.release_id??subject)?.role;}
  private crossingLife(b:Beat){
    if(b.reason==='weapon-outcome'||b.cue==='outcome-ready')return 1.5;
    // A second strike can enter final approach while the first impact is still on screen.
    // Keep only the exact, still-locked missile for the native cue's full lead time.
    return b.cue==='terminal-ready'&&b.other&&this.locks.get(b.subject)===b.other&&this.weapons.has(b.subject)&&
      this.releaseKind(b.subject)==='missile'&&this.weaponRole(b.subject)==='surface'?terminalLead:2.5;
  }
  private hasClosingSurfaceMissile(now:number){
    for(const b of this.candidates.values()){
      if((b.reason==='weapon-terminal'||b.reason==='weapon-outcome')&&this.weaponRole(b.subject)==='surface'){
        const life=this.crossingLife(b);
        if(now-b.at<=life&&this.available(b,now)&&(this.rejected.get(b.subject)??0)<=now&&!(b.reason==='weapon-outcome'?this.outcomes.has(b.subject):this.terminalCovered.has(b.subject)||this.outcomes.has(b.subject)))return true;
      }
    }
    for(const [id,d] of this.distances){
      if(this.releaseKind(id)!=='missile'||this.weaponRole(id)!=='surface'||!this.weapons.has(id))continue;
      if(this.terminalCovered.has(id)||this.outcomes.has(id)||(this.rejected.get(id)??0)>now)continue;
      if(d.arrival!==undefined&&d.arrival-now<=22&&d.arrival-now>-2)return true;
    }
    return false;
  }
  private terminalSubject(subject:string,launcher:string|undefined,now:number,offeredAt=now){
    const weapon=this.weapons.get(subject),release=this.releases.get(weapon?.release_id??subject);
    if(!launcher||!release||release.launcher!==launcher||!terminalStore(release.kind)||this.outcomes.has(subject))return false;
    // A competing shot can hold the camera past this round's crossing.
    const arrival=this.distances.get(subject)?.arrival;
    if(arrival!==undefined&&arrival<=now)return false;
    if(weapon)return weapon.launcher_id===launcher;
    // A fast native cue can precede the first sample. A later complete list from
    // the launcher's side supersedes it without interrupting an on-air crossing.
    const feed=this.sideFeed(unitSide(launcher));
    return subject.startsWith('shot-')&&this.units.has(launcher)&&
      (!feed.hasOwnWeaponsList||!release.seenInFlight&&offeredAt>=feed.lastFrame);
  }
  private available(b:Beat,now:number){if(b.reason==='sinking')return b.hull;if(this.shownLoss.has(b.subject))return false;if(b.reason==='loss')return true;
    if(b.reason==='bomb-drop')return this.releases.get(b.subject)?.launcher===b.other;
    if(b.reason==='weapon-lock')return this.locks.get(b.subject)===b.other&&!terminalStore(this.releaseKind(b.subject));
    if(b.reason==='weapon-terminal')return this.terminalSubject(b.subject,b.other,now,b.at);
    if(b.reason==='weapon-follow'||b.reason==='weapon-outcome')return this.weapons.get(b.subject)?.launcher_id===b.other;
    if(b.reason==='refuel'&&(!b.other||!this.units.has(b.other)||lost(this.units.get(b.other)!)))return false;
    if(b.reason==='focus'&&this.weapons.has(b.subject))return true;
    const unit=this.units.get(b.subject);return unit?!lost(unit):this.tracks.has(b.subject);}
  private carrierPortrait(beat:Pick<CinemaShot,'subject'|'reason'>){
    const u=this.units.get(beat.subject);
    return u?.kind===1&&u.tactical_state?.flight_deck?.deck_kind==='carrier'&&
      ['opening','focus','deck','reframe','roster','station','arrival'].includes(beat.reason);
  }
  private angle(best:Beat,now:number){
    if(best.hull&&(best.reason==='loss'||best.reason==='sinking'))return 'wreck';
    if(best.reason==='focus'&&this.weapons.has(best.subject))return this.releaseKind(best.subject)==='torpedo'?'torpedo-chase':'weapon-profile';
    const u=this.units.get(best.subject),contact=this.tracks.get(best.subject);
    const profile=u?ownProfile(u):contact?contactProfile(contact):undefined;
    const kind=this.releases.get(best.action)?.kind;
    if(best.reason==='weapon-terminal'&&kind==='torpedo')return 'torpedo-chase';
    if(best.reason==='weapon-follow'&&kind==='torpedo')return 'torpedo-profile';
    if(best.reason==='weapon-terminal'&&this.locks.get(best.subject)===best.other){
      const remaining=(this.distances.get(best.subject)?.arrival??0)-now;
      if(now-this.lastFrame<=1.5&&remaining>3.2&&remaining<=8&&motionSeed(this.salt,best.action)%3===0)return 'weapon-chase-reveal';}
    if(best.reason==='weapon-follow'&&kind==='bomb')return 'bomb-glide';
    const mounted=profile==='air'&&!!u&&this.rate<=2&&now-this.lastMount>=35;
    const variation=motionSeed(this.salt,best.action);
    if(this.carrierPortrait(best))return carrierAngle(this.carrierViews.get(best.subject)??[],variation,best.reason==='deck',this.dark,
      Number.isFinite(u?.speed_knots)?Math.abs(u!.speed_knots)*this.rate:undefined);
    const insert=mounted&&variation%4===0;
    const airborne=profile==='air'&&!!u&&this.rate<=2&&now-this.lastFrame<=1.5&&u.tactical_state?.height_m>=60&&u.speed_knots>=150;
    const locked=airborne&&now-this.lastManeuver>=35;
    const turning=this.turning.has(best.subject);
    if((profile==='air'||profile==='helo')&&strafe(best.reason,kind)){
      if(this.strafeTake===2)return 'air-profile';
      const airborneHelo=profile==='helo'&&!!u&&this.rate<=2&&now-this.lastFrame<=1.5&&u.tactical_state?.height_m>=55;
      return this.strafeTake===0&&(airborne||airborneHelo)?'air-maneuver':'firing-quarter';}
    if(locked&&turning&&['warning','under-fire','reaction','run-in'].includes(best.reason))return 'air-maneuver';
    if(airborne&&mounted&&u?.tactical_state?.height_m>=250&&!u.tactical_state?.can_tanker&&variation%5===0&&now-this.lastCockpit>=120&&
      ['roster','station','reframe'].includes(best.reason)&&!this.refueling(best.subject,now))return 'air-mount-cockpit';
    if(profile==='air'&&best.reason==='warning'){
      const last=this.shown[0];
      // When several warnings arrive together, give a second jet a wider context frame.
      if(last?.shot.reason==='warning'&&last.move==='air-evasion')return 'air-wide';
      return insert?'air-mount-aft':'air-evasion';}
    if(profile==='air'&&best.reason==='approach'&&mounted&&now-this.lastMount>=120&&variation%7===0)return 'air-mount-aft';
    if(best.reason==='launch'&&(profile==='air'||profile==='helo')&&this.releases.get(best.action)?.drop)return 'air-drop-release';
    if(profile==='air'&&best.reason==='launch'&&insert&&kind)return 'air-mount-under';
    // One reproducible draw per action, not per frame or competing candidate. Leave room
    // between specialty shots even when several launchers fire in the same engagement.
    const exactLock=best.reason==='weapon-lock'&&this.shot?.reason==='launch'&&this.shot.other===best.subject;
    if((best.reason==='weapon-follow'||exactLock)&&kind!=='torpedo'&&now-this.lastLookback>=lookbackCooldown){
      const launcher=best.other&&(this.units.get(best.other)??this.tracks.get(best.other));
      const lookback=this.isSurface(best.other)&&!exactLock?motionSeed(this.salt,`weapon-lookback:${best.action}`)%5<3:
        motionSeed(this.salt,`weapon-follow:${best.action}`)%4===0;
      if(launcher&&!lost(launcher)&&lookback)return 'weapon-lookback';
    }
    if(now-this.lastInsert>=24&&['launch','takeoff'].includes(best.reason)&&motionSeed(this.salt,`${best.reason}:${best.action}`)%4===0){
       if(best.reason==='launch'&&profile==='surface'&&kind==='missile'&&this.shown[0]?.move!=='launch-close')return 'launch-close';
      const launcher=best.other&&(this.units.get(best.other)??this.tracks.get(best.other));
      if(best.reason==='takeoff'&&profile==='helo'&&launcher&&launcher.kind===1)return 'helo-lift';
    }
    const speed=u?.speed_knots??contact?.reported_motion?.speed_knots;
    const height=u?.tactical_state?.height_m??(Number.isFinite(contact?.details?.reported_height_ft)?contact!.details.reported_height_ft*.3048:undefined);
    const take=best.reason==='refuel'?motionKeys(this.salt,this.seq+1).path:best.reason==='weapon-lock'?this.chaseTake:best.reason==='takeoff'?this.departureTake:best.reason==='approach'?this.arrivalTake:
      best.reason==='launch'&&(profile==='air'||profile==='helo')?this.airLaunchTake:0;
    const partner=best.reason==='approach'&&profile==='air'?this.units.get(best.other??'')?.kind===1:best.reason==='launch'&&profile==='surface'?kind==='missile':!!best.other;
    const variationKey=quietBeat(best.reason)&&best.reason!=='opening'?motionSeed(this.salt,`angle:${this.shot?.id??0}:${best.subject}:${best.reason}`):undefined;
    const move=framing(best.reason,profile,Number.isFinite(speed)?Math.abs(speed)*this.rate:undefined,partner,take,this.shown.map(x=>x.move),height,variationKey,this.dark,now-this.lastSubSilhouette>=subSilhouetteCooldown);
    if(move==='air-maneuver'&&(!locked||kind!=='missile'))return 'air-release';
    return isAirMount(move)&&!mounted?(best.reason==='approach'?'air-landing':'departure-quarter'):move;
  }
  private airTerminalTarget(weaponId:string,now:number){
    const w=this.weapons.get(weaponId);
    if(!w?.target_track_id||this.focused)return;
    let id:string|undefined=w.target_track_id;
    if(this.hasOpponent){
      // A flight can share one fix. Only a live seeker cue can distinguish its members.
      const side=unitSide(w.launcher_id),contact=this.sideFeed(side).weaponContacts.get(w.target_track_id);
      if(contact?.details?.track_state!==1||!['aircraft','helicopter'].includes(contact.details.reported_type))return;
      const pt=reportedContactPoint(contact);if(!pt)return;
      const recipient=this.locks.get(weaponId)===w.launcher_id?this.releases.get(weaponId)?.lockTarget:undefined;
      id=undefined;
      for(const [uid,u] of this.sideFeed(side==='player'?'opponent':'player').units){
        if(recipient&&uid!==recipient)continue;
        if((u.kind!==3&&u.kind!==4)||lost(u)||!(metres(pt,u.position)<2000))continue;
        if(id)return; // Ambiguous: use a missile view instead.
        id=uid;
        if(recipient)break;
      }
    }
    if(!id||this.shownLoss.has(id)||(this.rejected.get(id)??0)>now)return;
    const u=this.units.get(id);
    if(u)return !lost(u)&&(u.kind===3||u.kind===4)?id:undefined;
    const c=this.tracks.get(id);
    return c&&['aircraft','helicopter'].includes(c.details?.reported_type)?id:undefined;
  }
  private airTerminalGopro(targetId:string,weaponId:string,now:number):'air-mount-aft'|'air-mount-tail-fwd'|undefined{
    const u=this.units.get(targetId),w=this.weapons.get(weaponId);
    if(!u||u.kind!==3||this.rate>2||now-this.lastMount<20||!(u.tactical_state?.height_m>=60)||!(u.speed_knots>=150))return;
    const tp=u.position,wp=w?.position,hdg=u.tactical_state?.heading_deg;
    if(!tp||!wp||!Number.isFinite(hdg))return;
    const dn=(wp.latitude_deg-tp.latitude_deg)*111195;
    const de=((wp.longitude_deg-tp.longitude_deg+540)%360-180)*111195*Math.cos(tp.latitude_deg*Math.PI/180);
    const norm=Math.hypot(dn,de);if(!(norm>1))return;
    const rad=hdg*Math.PI/180,dot=(dn*Math.cos(rad)+de*Math.sin(rad))/norm;
    if(dot<=-.42)return 'air-mount-aft';
    if(dot>=.42)return 'air-mount-tail-fwd';
  }
  private airTerminalChoice(b:Beat,now:number):{subject:string;move:Move;secondary?:string}|undefined{
    if(b.reason!=='weapon-terminal'||this.releaseKind(b.subject)!=='missile'||this.weaponRole(b.subject)!=='air')return;
    const targetId=this.airTerminalTarget(b.subject,now);
    const arrival=this.distances.get(b.subject)?.arrival;
    const remaining=arrival!==undefined?arrival-now:undefined;
    const reveal=this.locks.get(b.subject)===b.other&&now-this.lastFrame<=1.5&&remaining!==undefined&&remaining>3.2&&remaining<=8&&motionSeed(this.salt,b.action)%2===0;
    const gopro=targetId?this.airTerminalGopro(targetId,b.subject,now):undefined;
    const canFlyby=!!targetId&&this.rate<=2&&!this.turning.has(targetId)&&(remaining===undefined||remaining>=1.6&&remaining<=4.8)&&
      ((this.units.get(targetId)?.speed_knots??100)>=60);
    // If the threatened aircraft is already on screen, stay on it into impact instead of ripping away to a missile chase.
    if(targetId&&this.shot?.subject===targetId&&this.shot.reason==='warning')
      return {subject:targetId,move:gopro??'air-impact-target',secondary:b.subject};
    const slot=this.airImpactTake%5;
    if(slot===0)return {subject:b.subject,move:'weapon-ride'};
    if(slot===1)return targetId?{subject:targetId,move:'air-impact-target',secondary:b.subject}:{subject:b.subject,move:'weapon-ride'};
    if(slot===2)return {subject:b.subject,move:reveal?'weapon-chase-reveal':'weapon-chase'};
    if(slot===3)return gopro?{subject:targetId!,move:gopro,secondary:b.subject}:targetId?{subject:targetId,move:'air-impact-target',secondary:b.subject}:{subject:b.subject,move:'weapon-ride'};
    return canFlyby?{subject:targetId!,move:'air-impact-flyby',secondary:b.subject}:{subject:b.subject,move:'weapon-ride'};
  }
  private isSub(id?:string){if(!id)return false;const u=this.units.get(id);if(u)return ownProfile(u)==='sub';const c=this.tracks.get(id);return !!c&&contactProfile(c)==='sub';}
  private isSurface(id?:string){if(!id)return false;const u=this.units.get(id);if(u)return ownProfile(u)==='surface';const c=this.tracks.get(id);return !!c&&contactProfile(c)==='surface';}
  private closingSoon(id:string,now:number){const arrival=this.distances.get(id)?.arrival;return arrival!==undefined&&arrival-now<=12;}
  private refueling(subject:string,now:number){
    if(this.shot?.reason==='refuel'&&(this.shot.subject===subject||this.shot.other===subject))return true;
    for(const [pair,at] of this.transfers){
      if(now-at<22&&(pair.startsWith(`refuel:${subject}:`)||pair.endsWith(`:${subject}`)))return true;
    }
    return false;
  }
  private wing(id:string,u:Row|undefined,survivors:ReadonlyMap<string,Row>){const g=u?.tactical_state?.formation_id??this.lastFormationOf.get(id);if(!g||!u?.position)return;
    let best:string|undefined,d=10_000;for(const [peer,p] of survivors){if(peer===id||p.kind!==3||lost(p)||p.tactical_state?.formation_id!==g||!p.position)continue;
      const gap=metres(u.position,p.position),rise=Math.abs((p.tactical_state?.height_m??0)-(u.tactical_state?.height_m??0));
      if(gap>=15&&gap<d&&rise<Math.max(300,gap*.35)){best=peer;d=gap;}}return best;}
  private shipGroup(beat:Beat,now:number,allowFocusFormation=false):{move:Move;formation:string[]}|undefined{
    const focusGroup=allowFocusFormation&&beat.reason==='focus'&&beat.subject===this.focused?.subject;
    if(!['opening','roster','focus','reframe','arrival','station'].includes(beat.reason)||(!focusGroup&&now-this.lastFormation<55))return;
    if(!focusGroup&&this.carrierViews.get(beat.subject)?.slice(0,2).some(isShipGroup))return;
    const lead=this.units.get(beat.subject),state=lead?.tactical_state,group=state?.formation_id;
    const nearby:{id:string;pos:Row;distance:number}[]=[];
    let p:Row|undefined,leadHeading:number|undefined;
    if(lead?.kind===1&&state?.is_leader&&group&&lead.position){
      p=lead.position;leadHeading=state.heading_deg;
      for(const [id,unit] of this.units){
        if(id===beat.subject||unit.kind!==1||unit.tactical_state?.formation_id!==group||lost(unit)||sinking(unit)||!unit.position)continue;
        const distance=metres(p,unit.position);
        if(distance>=60&&distance<=lineReach)nearby.push({id,pos:unit.position,distance});}
    }else if(!lead){
      const track=this.tracks.get(beat.subject);
      if(!track||contactProfile(track)!=='surface')return;
      p=reportedContactPoint(track);if(!p)return;
      leadHeading=this.plotCourse?.(track);
      for(const [id,c] of this.tracks){
        if(id===beat.subject||contactProfile(c)!=='surface')continue;
        const q=reportedContactPoint(c);if(!q)continue;
        const distance=metres(p,q);if(distance<60||distance>lineReach)continue;
        const ch=this.plotCourse?.(c);
        if(leadHeading!==undefined&&ch!==undefined&&Math.abs(((ch-leadHeading+540)%360)-180)>25)continue;
        nearby.push({id,pos:q,distance});}
    }else return;
    nearby.sort((a,b)=>a.distance-b.distance||a.id.localeCompare(b.id));
    const nearest=nearby[0];if(!nearest||!p)return;
    // An aligned column or row can keep a readable second silhouette on a long lens.
    const q=nearest.pos,east=((q.longitude_deg-p.longitude_deg+540)%360-180)*Math.cos(p.latitude_deg*Math.PI/180);
    const bearing=Math.atan2(east,q.latitude_deg-p.latitude_deg)*180/Math.PI;
    const aligned=Number.isFinite(leadHeading)&&Math.abs(Math.sin((bearing-leadHeading!)*Math.PI/90))<.55;
    const draw=motionSeed(this.salt,beat.action);
    if(nearest.distance>900&&aligned&&(beat.reason==='opening'||draw%4===0))return {move:'ship-line',formation:[nearest.id]};
    const formation=nearby.filter(item=>item.distance<=formationReach).slice(0,2).map(item=>item.id);
    if(formation.length)return {move:'ship-formation',formation};
  }
  private airGroup(beat:Beat,now:number,allowFocusFormation=false):{move:Move;formation:string[]}|undefined{
    const action=['under-fire','run-in','ingress','reaction','jettison'].includes(beat.reason);
    const focusGroup=allowFocusFormation&&beat.reason==='focus'&&beat.subject===this.focused?.subject;
    if(!action&&!['opening','roster','focus','reframe','arrival','station'].includes(beat.reason)||(!focusGroup&&now-this.lastFlightQuarter<(action?22:65))||this.rate>3)return;
    const lead=this.units.get(beat.subject),s=lead?.tactical_state,group=s?.formation_id;
    if(lead?.kind!==3||!group||!lead.position||!(s?.height_m>=10)||!(lead.speed_knots>=110)||!Number.isFinite(s?.heading_deg))return;
    const peers:{id:string;distance:number}[]=[];
    for(const [id,p] of this.units){const state=p.tactical_state;
      if(id===beat.subject||p.kind!==3||state?.formation_id!==group||lost(p)||!p.position||!(state.height_m>=10)||!(p.speed_knots>=110))continue;
      const gap=metres(lead.position,p.position),rise=Math.abs(state.height_m-s.height_m),heading=Math.abs(((state.heading_deg-s.heading_deg+540)%360)-180);
      if(gap>=90&&gap<=1600&&rise<=gap*.30&&heading<=22&&Math.abs(p.speed_knots-lead.speed_knots)<=65)peers.push({id,distance:gap});}
    peers.sort((a,b)=>a.distance-b.distance||a.id.localeCompare(b.id));
    if(peers.length)return {move:'flight-quarter',formation:peers.slice(0,2).map(p=>p.id)};
  }
  private warningKeys(subject:string,narrative?:string,threat?:string){
    const group=this.units.get(subject)?.tactical_state?.formation_id;
    const keys=narrative?[`story:${narrative}`]:[];
    if(group)keys.push(`formation:${group}`);
    if(threat)keys.push(`missile:${threat}`);
    return keys;
  }
  private repeatWarning(beat:Beat,now:number){
    return this.warningKeys(beat.subject,beat.narrative,beat.other).some(key=>{
      const seen=this.shownWarnings.get(key);
      return seen&&now-seen.at<warningRepeat&&(!beat.other||!seen.threat||beat.other===seen.threat);
    });
  }
  private repeatedBurst(current:CinemaShot,b:Beat){
    // Cover a nearby formation's run-in or salvo once. A release after a run-in,
    // a distinct known attack, or an imminent crossing is still a new picture.
    if(current.id!==this.confirmed||b.at-this.cutAt>=5||current.subject===b.subject||current.reason!==b.reason||b.reason!=='launch'&&b.reason!=='run-in')return false;
    const first=this.units.get(current.subject),next=this.units.get(b.subject),group=first?.tactical_state?.formation_id;
    if(!first||!next||!group||group!==next.tactical_state?.formation_id||first.kind!==next.kind||first.kind!==1&&first.kind!==3)return false;
    if(!(metres(first.position,next.position)<=(first.kind===3?1600:lineReach)))return false;
    if(b.reason==='launch'){
      const firstKind=this.releaseKind(current.action??''),nextKind=this.releaseKind(b.action);
      const firstTarget=this.weapons.get(current.action??'')?.target_track_id,nextTarget=this.weapons.get(b.action)?.target_track_id;
      if(firstKind&&nextKind&&firstKind!==nextKind||firstTarget&&nextTarget&&firstTarget!==nextTarget)return false;}
    return true;
  }
  private select(now:number,allowRoster=false,immediateFocus=false){
    if(this.collecting)return;
    if(this.focused){
      if(now>=this.focused.until)this.focused=undefined;
      else if(!this.availableSubject(this.focused.subject)){
        const hasLoss=[...this.candidates.values()].some(b=>b.subject===this.focused!.subject&&(b.reason==='loss'||b.reason==='sinking'));
        const showingLoss=this.shot?.subject===this.focused.subject&&(this.shot.reason==='loss'||this.shot.reason==='sinking'||this.shot.move==='wreck')&&!this.missing&&now<(this.sceneDeadline??Infinity);
        if(!hasLoss&&!showingLoss)this.focused=undefined;
      }
    }
    const focus=this.focused;
    const forceFocus=!!focus&&(immediateFocus||this.shot?.subject!==focus.subject);
    const current=this.shot,age=now-this.cutAt,story=this.liveNarrative??current?.narrative,scene=this.desk.get(story);
    const currentRole=current&&projectileBeat(current.reason)?this.weaponRole(this.terminalWeaponId(current)):undefined;
    const canInterruptDefense=!focus&&(interceptor(currentRole)||currentRole==='air');
    const inWitness=now<this.witnessUntil;
    const inImpact=now<this.impactUntil&&!this.missing&&!forceFocus;
    if(inWitness&&!canInterruptDefense)return;
    const hot=scene?.family==='Engagement'&&now-scene.at<40,sustained=scene&&['ASW','Deck operations','Refueling'].includes(scene.family)&&now-scene.at<18;
    const deadline=this.sceneDeadline,review=deadline!==undefined&&now>=deadline;
    const holdingCrossing=!!current&&holdThroughCrossing(current.reason)&&!this.missing&&!review&&!forceFocus;
    // Let the bridge finish the exact round. The deadline only recovers a stalled acquisition or approach.
    if(holdingCrossing&&!canInterruptDefense){this.nextReview=undefined;this.decision=current.reason==='bomb-drop'?'Hold · bomb in flight':'Hold · final approach';this.clearPreview();return;}
    const closingSurface=this.hasClosingSurfaceMissile(now);
    const spentPlatformAction=review&&this.shortPlatformAction;
    const softExpiry=!!current&&!this.missing&&(this.shortPlatformAction||shortAir(this.onAirMove,current.reason))&&
      hot&&scene.at>this.cutAt+.5&&now-scene.at<5&&age<16;
    const resolving=this.missing||!softExpiry&&(spentPlatformAction||review&&!!current&&(age>=sceneLimit||['refuel','loss','sinking','warning','approach','takeoff','buoy','focus'].includes(current.reason)||projectileBeat(current.reason)||shortAir(this.onAirMove,current.reason)||this.onAirMove==='air-portrait'||this.onAirMove==='fly-by'||this.flybyAcquired));
    const quietReviewDue=allowRoster&&review&&!resolving&&!softExpiry&&!!current&&quietBeat(current.reason);
    let roster:string|undefined;
    if(focus){
      if((forceFocus||resolving||review)&&this.availableSubject(focus.subject))
        this.offer(focus.subject,'focus',now,undefined,this.weapons.get(focus.subject)?.launcher_id);
    }else{
      const readyRoster=allowRoster&&deadline!==undefined&&now>=deadline-4&&!hot&&!sustained;
      if(current&&(resolving||allowRoster&&review||readyRoster||softExpiry&&review)){
        const launcher=current.subject.startsWith('shot-')?current.other:undefined;
        let local=this.successor(now,current,scene,launcher);
        if(review&&current.reason==='refuel'&&current.other){const receiver=this.units.get(current.other);
          local=receiver&&!lost(receiver)&&!this.shownLoss.has(current.other)?current.other:undefined;}
        const continuation=(resolving||hot)?local:undefined;
        if(continuation)this.offer(continuation,'reframe',now);
        if(!softExpiry&&(quietReviewDue||!continuation&&(!hot&&!sustained||resolving))){
          roster=this.nextRoster(now,continuation);if(roster)this.offer(roster,'roster',now);
        }
      }
    }
    const options:Array<{key:string;b:Beat;score:number;wait:number;drop:boolean}>=[];this.nextReview=inImpact?this.impactUntil:undefined;
    if(softExpiry&&review&&scene)this.nextReview=Math.min(this.nextReview??Infinity,scene.at+5,this.cutAt+16);
    const recentFastCuts=this.fastCuts.filter(t=>now-t<10).length;
    for(const [key,b] of this.candidates){const r=b.reason,weapon=projectileBeat(r),terminal=r==='weapon-terminal',drop=r==='bomb-drop',outcome=r==='weapon-outcome',same=b.narrative===story;
      const freshWreck=b.hull&&(r==='loss'||r==='sinking');
      const life=drop?bombReleaseWindow:freshWreck?20:r==='weapon-lock'?8:outcome||terminal?this.crossingLife(b):lifetime(r);
      // A defensive crossing shouldn't spend the short window for catching a missed bomb drop.
      const bombReturn=outcome&&this.releaseKind(b.subject)==='bomb';
      const recentOutcome=outcome&&now-(bombReturn?this.lastSurfaceOutcome:this.lastOutcome)<6;
      const alreadyShown=outcome?this.outcomes.has(b.subject)||recentOutcome:
        terminal?this.terminalCovered.has(b.subject)||this.outcomes.has(b.subject):weapon&&this.covered.has(b.subject);
      if(now-b.at>life||!this.available(b,now)||!freshWreck&&(this.rejected.get(b.subject)??0)>now||alreadyShown){this.candidates.delete(key);continue;}
      if(freshWreck&&(this.shownWreck.get(b.subject)??-Infinity)>now-25){this.candidates.delete(key);continue;}
      // Reactions compete once per developing threat, not once per aircraft that reports it.
      if(r==='warning'&&this.repeatWarning(b,now)){this.candidates.delete(key);continue;}
      if(focus&&b.subject!==focus.subject)continue;
      if(r==='focus'&&(!focus||b.subject!==focus.subject||(!forceFocus&&!resolving&&!review)))continue;
      if(r==='roster'&&b.subject!==roster||r==='reframe'&&!resolving&&!review)continue;
      const sameActor=current?.subject===b.subject,exact=weapon&&current?.reason==='launch'&&current.other===b.action;
      const role=terminal||outcome||drop?this.weaponRole(b.subject):undefined;
      const strike=drop||bombReturn||terminal&&role==='surface';
      const surfacePreempt=canInterruptDefense&&strike;
      if((inWitness||holdingCrossing)&&!surfacePreempt)continue;
      if(inImpact&&!strike&&!(sameActor&&(r==='loss'||r==='sinking')))continue;
      if(interceptor(role)&&(closingSurface||now-this.lastInterceptor<interceptorCooldown))continue;
      // Avoid implying that a missile from a different launcher came from the release just shown.
      if(weapon&&current?.reason==='launch'&&current.other&&!exact&&!terminal&&!drop&&!bombReturn&&(!outcome||age<4))continue;
      // Don't splice one round's flight onto another round's ending. A side return can
      // still win from a platform view or after the pictured round has gone away.
      if(!drop&&weapon&&current&&projectileBeat(current.reason)&&!sameActor&&!surfacePreempt&&(!(outcome||terminal)||!resolving))continue;
      if(outcome&&holdThroughCrossing(current?.reason)&&sameActor)continue;
      if(!resolving&&!forceFocus&&!surfacePreempt&&current?.reason==='weapon-outcome'&&age<5)continue;
      if(!resolving&&!forceFocus&&current?.reason==='approach'&&age<8&&!combat(r))continue;
      if(!resolving&&!forceFocus&&current&&this.repeatedBurst(current,b)){this.candidates.delete(key);continue;}
      if(b.hull&&sameActor&&!resolving&&current?.reason==='launch'&&current.id===this.confirmed&&age<5&&(r==='gunfire'||r==='launch')&&
        ['launch-quarter','launch-close','launch-wide'].includes(this.shown[0]?.move)){this.candidates.delete(key);continue;}
      if(!resolving&&current?.reason==='run-in'&&sameActor&&r==='launch'&&b.other&&age<6&&
        (this.onAirMove==='fly-by'||this.onAirMove==='air-maneuver'&&['missile','rocket'].includes(this.releaseKind(b.action)??''))){
        // The release is already in frame. Retain its exact ID for later flight coverage.
        this.passRelease={id:b.other,at:now};this.candidates.delete(key);continue;}
      if(current?.move==='wreck'&&sameActor&&!this.missing&&(r==='sinking'||r==='loss')){this.candidates.delete(key);continue;}
      if(!resolving&&current&&sameActor&&strafe(r,this.releaseKind(b.action))){
        const showingStrafe=this.onAirMove==='firing-quarter'||age<6&&(this.onAirMove==='air-maneuver'||
          this.onAirMove==='air-profile'&&strafe(current.reason,this.releaseKind(current.action??'')));
        if(showingStrafe){this.candidates.delete(key);continue;}}
      const handover=r==='refuel'&&current?.reason==='refuel'&&b.other!==current.other;
      if(!resolving&&sameActor&&(['station','arrival','warning','impact','reaction','ingress','jettison','deck'].includes(r)||r===current?.reason&&r!=='launch'&&r!=='focus'&&!handover)){
        if(combat(r))this.liveNarrative=b.narrative;this.candidates.delete(key);continue;}
      let score=importance[r]+(same?12:0)+(exact?20:0)+(outcome&&this.covered.has(b.subject)?12:0)+(r==='loss'&&sameActor?14:0)-Math.min(10,now-b.at);
      if(role==='surface')score+=28;
      else if(interceptor(role))score-=32; // Leave hull impacts and the opening wreck view ahead of another defense.
      else if(role==='air')score-=10;
      if(quietReviewDue&&(r==='roster'||r==='reframe')){
        // A related follow-up has an edge, but a recent picture needn't beat a fresh subject.
        score=(r==='reframe'?16:10)+6*this.pictureScore(b.subject,this.pictureClass(b.subject),now);
      }else{
        if(!same&&!combat(r)&&r!=='focus'&&!(resolving&&r==='roster'))score-=hot?35:sustained?18:0;
        if(!same&&!combat(r)&&r!=='focus'&&r!=='roster'&&r!=='reframe'&&this.hasOpponent&&this.sideRun&&this.sideRun.shots<sideBundleTarget&&unitSide(b.subject)===this.sideRun.side)score+=4;
        if(r==='reframe'&&(resolving||hot&&review))score+=40;
      }
      const quickCut=outcome||b.hull&&(r==='loss'||r==='sinking')||r==='weapon-follow'&&exact&&this.isSub(b.other);
      const wait=forceFocus||drop||resolving||!current?0:surfacePreempt?1.25:terminal?(exact||current.reason!=='launch'?1.25:2.2):quickCut?1.25:
        r==='roster'||r==='reframe'||r==='focus'?(deadline===undefined?sceneLimit:deadline-this.cutAt):combat(r)?(recentFastCuts>=3?4:2.2):importance[r]>=40?5:same?5:7;
      // A firing mount or fragile contact can vanish immediately after acquisition. Keep its
      // final eye briefly; a filmed loss is continuation, not another unrelated location.
      const floor=!forceFocus&&!drop&&resolving&&current?.id===this.confirmed&&(r!=='loss'||!sameActor)&&!current.subject.startsWith('shot-')?1.25:0;
      const threatLaunch=r==='warning'&&current?.reason==='launch'&&current.id===this.confirmed?(this.onAirMove==='air-drop-release'?5.2:this.tracks.get(current.subject)?.details?.reported_type==='surface'?3.2:3.0):0;
      options.push({key,b,score:Math.round(score),wait:Math.max(floor,wait,threatLaunch),drop});
    }
    options.sort((a,b)=>b.score-a.score||b.b.at-a.b.at||a.key.localeCompare(b.key));
    const allowFocusFormation=!!focus?.formation&&focus.initial;
    const describe=(o:typeof options[number]):Standby=>{
      const {b,drop}=o,r=b.reason;
      const airTerm=this.airTerminalChoice(b,now);
      if(airTerm)return {subject:airTerm.subject,reason:r,move:airTerm.move,narrative:b.narrative,action:b.action,score:o.score,...(airTerm.secondary?{secondary:airTerm.secondary}:{})};
      const group=this.shipGroup(b,now,allowFocusFormation)??this.airGroup(b,now,allowFocusFormation),angle=group?.move??this.angle(b,now),target=angle==='torpedo-chase'||drop?this.weapons.get(b.subject)?.target_track_id:undefined;
      const p:Standby={subject:b.subject,reason:r,move:angle,narrative:b.narrative,action:b.action,score:o.score};
      if(typeof target==='string'&&this.tracks.has(target))p.secondary=target;
      if(r==='warning'&&b.other&&(angle==='air-evasion'||angle==='air-mount-aft'||angle==='air-maneuver'))p.secondary=b.other;
      if(group)p.formation=group.formation;
      return p;
    };
    this.previewOptions=options.slice(0,4).map(o=>()=>describe(o));
    this.cachedPreview=undefined;
    const onAir=forceFocus?0:current&&!resolving?(quietReviewDue?18:current.move==='wreck'&&age<8?87:hot?50:sustained?36:age<8?36:age<15?22:10)+(current.reason==='damage'&&age<6?30:0):0;
    this.decision='Hold · no stronger picture';let winner:typeof options[number]|undefined;
    for(const o of options){if(o.score<onAir)continue;if(age+.00001<o.wait){const due=this.cutAt+o.wait;this.nextReview=Math.min(this.nextReview??Infinity,due);this.decision='Ready · waiting for cut window';continue;}winner=o;break;}
    if(!winner)return;const best=winner.b,p=describe(winner),angle=p.move,last=this.shown[0];
    if(focus&&best.subject===focus.subject)focus.initial=false;
    this.decision=forceFocus?'Focus selected subject':resolving?'Replace spent picture':current?.narrative===p.narrative?'Continue narrative':'Take developing action';
    this.proposedPassage=best.passage;
    this.candidates.delete(winner.key);this.passRelease=undefined;
    this.fastCuts=this.fastCuts.filter(t=>now-t<10);if(age<4)this.fastCuts.push(now);
    this.briefLoss=best.reason==='loss'&&best.air;
    this.impactUntil=this.witnessUntil=-Infinity;
    this.missing=false;this.flybyAcquired=false;this.cutAt=now;this.nextReview=undefined;this.recent.set(winner.key,now);
    if(this.recent.size>256)this.recent.delete(this.recent.keys().next().value!);
    const related=last&&(last.shot.subject===best.subject||last.shot.other===best.subject||last.shot.subject===best.other);
    const direction=angle==='departure-right'||angle==='departure-quarter'||angle==='landing-deck'?-1:angle==='approach-left'?1:last?(related?last.shot.direction:-last.shot.direction):1;
    const id=++this.seq,motion=motionKeys(this.salt,id);
    if(angle==='air-drop-release')motion.path=this.dropLaunchTake;
    else if(angle==='air-portrait'){
      let high=-Infinity;
      for(let path=0;path<4;path++){
        const repetition=this.shown.reduce((n,view,i)=>n+(view.move===angle&&view.shot.motion?.path===path ? .45/(i+1) : 0),0);
        const score=motionSeed(motion.seed,path)/4294967296-repetition;
        if(score>high){high=score;motion.path=path;}
      }
    }
    const arrival=angle==='air-impact-flyby'?this.distances.get(best.subject)?.arrival:undefined;
    return this.shot={id,subject:p.subject,reason:best.reason,move:angle,direction,motion,narrative:p.narrative,action:p.action,secondary:p.secondary,
      ...(arrival!==undefined?{flybyLead:arrival-now}:{}),...(forceFocus?{focus:true}:{}),...(p.formation?{formation:p.formation}:{}),...(best.other?{other:best.other}:{}),...(best.lossFix?{lossFix:best.lossFix}:{})};
  }
  expire(now:number){return this.select(now,true);}
  private pictureClass(id:string){const u=this.units.get(id),c=this.tracks.get(id);return u?unitKey(id,u):c?trackKey(id,c):`unit:${id}`;}
  private pictureScore(id:string,key:string,now:number){
    const seen=this.lastPictured.get(key),shown=this.shown[0];
    const alreadyInFrame=shown&&isFormationShot(shown.move)&&shown.shot.formation?.includes(id);
    // Let recency outweigh a small tie-breaker drawn once per on-air shot, not per refresh.
    const freshness=seen===undefined?4:Math.min((now-seen)/100,1)*3;
    return freshness+motionSeed(this.salt,`picture:${this.shot?.id??0}:${id}`)/4294967296-(alreadyInFrame ? .55 : 0);
  }
  private nextRoster(now:number,continuation?:string){
    const visible=this.shot?.subject,visibleClass=visible?this.pictureClass(visible):undefined;
    const continuationClass=continuation?this.pictureClass(continuation):undefined;
    const bundleSide=this.hasOpponent?this.sideRun?.side:undefined;
    const bundleBias=(id:string)=>{
      if(!bundleSide)return 0;
      const same=unitSide(id)===bundleSide;
      // Bundle ~3 quiet shots per side before switching perspective for a coherent narrative.
      return (this.sideRun!.shots<sideBundleTarget?same:!same)?1.8:0;
    };
    let best:string|undefined,high=-Infinity;
    const consider=(id:string,key:string,bias=0)=>{
      if(id===visible||key===visibleClass||key===continuationClass||this.shownLoss.has(id)||(this.rejected.get(id)??0)>now)return;
      const score=this.pictureScore(id,key,now)+bias+bundleBias(id);
      if(score>high){high=score;best=id;}
    };
    for(const [id,u] of this.units)if(ownProfile(u)!=='fixed'&&!lost(u)&&!sinking(u))consider(id,unitKey(id,u),this.dark&&ownProfile(u)==='surface'?.4:0);
    for(const [id,c] of this.tracks){const p=contactProfile(c);if(p!=='fixed')consider(id,trackKey(id,c),this.dark?(p==='helo'?-1.2:p==='air'?-.4:p==='surface'?.4:0):0);}
    return best;
  }
  native(subject:string,reason:string,now:number,sequence:number,other?:string){
    const feed=this.sideFeed(unitSide(subject));
    if(!['launch','loss','takeoff','buoy','under-fire','warning','impact','jettison'].includes(reason)||!Number.isSafeInteger(sequence)||sequence<=feed.cursor||feed.direct.has(sequence))return;
    if(!this.units.has(subject)&&(reason==='under-fire'||!this.tracks.has(subject)))return; // A new actor may first resolve in the next plot.
    feed.direct.add(sequence);if(feed.direct.size>64)feed.direct.delete(feed.direct.values().next().value!);
    if(reason==='takeoff')this.takeoff(subject,other,now);else this.offer(subject,reason as FilmBeat,now,undefined,reason==='launch'&&other?.startsWith('shot-')?other:undefined);return this.select(now);
  }
  detail(subject:string,reason:string,other:string,now:number){
    // A fresh near pass can be the last chance to take a missed strike over a defensive
    // crossing. Use the bridge's interruptible terminal path for that exact round.
    if(reason==='terminal-ready'||reason==='outcome-ready'){
      const kind=this.releaseKind(subject);
      if(reason==='terminal-ready'||kind==='torpedo'||kind==='missile'&&this.weaponRole(subject)==='surface'&&!this.terminalCovered.has(subject)){
        if(this.terminalSubject(subject,other,now)){
          const beat=this.offer(subject,'weapon-terminal',now,undefined,other);
          if(beat&&kind==='missile')beat.cue=reason;
        }
      }else if(this.weapons.get(subject)?.launcher_id===other)this.offer(subject,'weapon-outcome',now,undefined,other);
      return this.select(now);
    }
    if(reason==='release-track'){const release=this.releases.get(subject);if(release&&/^track-\d+$/.test(other))release.track=other;return;}
    if(['missile-release','drop-missile-release','torpedo-release','bomb-release','rocket-release'].includes(reason)){
      if(!/^shot--?\d+$/.test(other)||!this.units.has(subject)&&!this.tracks.has(subject))return;
      const drop=reason==='drop-missile-release';
      const kind=drop?'missile':reason.slice(0,-8);
      this.rememberRelease(other,subject,kind,undefined,false,drop);
      if(reason==='bomb-release'&&this.units.has(subject))this.bombDrop(other,subject,now);
      else this.offer(subject,'launch',now,undefined,other);
      return this.select(now);
    }
    if(reason==='sinking'||reason==='hull-loss'){const plot=this.units.get(subject)??this.tracks.get(subject)??this.hulls.get(subject)?.plot??this.casualties.get(subject);
      if(plot?.kind===1||plot?.details?.reported_type==='surface'){this.offer(subject,reason==='sinking'?'sinking':'loss',now,plot);return this.select(now);}return;}
    if(reason==='pressure'||reason==='release'||reason==='gunfire'&&this.tracks.has(subject)){
      if(reason==='pressure'&&this.hasOpponent&&this.units.has(subject)){
        const release=this.releases.get(other);
        if(release?.kind==='missile'&&unitSide(release.launcher)!==unitSide(subject))release.lockTarget=subject;
      }
      if(this.units.has(subject)||this.tracks.has(subject)){this.offer(subject,reason==='pressure'?'warning':reason==='release'?'launch':'gunfire',now,undefined,
        reason==='pressure'&&/^(?:track-\d+|shot--?\d+)$/.test(other)||reason==='gunfire'&&(this.tracks.has(other)||this.units.has(other))?other:undefined);return this.select(now);}return;}
    if(!this.units.has(subject))return;
    if(reason==='identification'&&/^track-\d+$/.test(other)&&!this.identified.has(other)){
      const old=this.attribution.get(other);this.attribution.set(other,{actor:subject,at:now,ambiguous:!!old&&now-old.at<=3&&(old.ambiguous||old.actor!==subject)});
      if(this.attribution.size>128)this.attribution.delete(this.attribution.keys().next().value!);return;
    }
    if(reason==='gunfire'){this.offer(subject,'gunfire',now,undefined,this.tracks.has(other)||this.units.has(other)?other:undefined);return this.select(now);}
    if(reason==='roll'||reason==='helo-off-deck'){const helo=reason==='helo-off-deck';if(!this.units.has(other)||this.units.get(subject)?.kind!==(helo?4:3)||helo&&this.units.get(other)?.kind!==1)return;
      this.takeoff(subject,other,now);return this.select(now);}
    if(reason==='short-final'){
      const aircraft=this.units.get(other);if(other===subject||!aircraft||![3,4].includes(aircraft.kind))return;
      if(aircraft.kind===3)this.offer(other,'approach',now,undefined,subject);else this.offer(subject,'approach',now,undefined,other);return this.select(now);
    }
    if(!['intercept','refuel','surface','mast'].includes(reason))return;
    if(reason==='refuel'&&(!this.units.has(other)||other===subject))return;
    const feed=this.sideFeed(unitSide(subject));
    if(reason==='intercept'&&!feed.inbound.has(other)&&!feed.priorInbound.has(other))return;
    this.offer(subject,reason as FilmBeat,now,undefined,other||undefined);return this.select(now);
  }
  private takeoff(actor:string,deck:string|undefined,now:number,units?:ReadonlyMap<string,Row>){if(this.shot?.reason==='takeoff'&&this.shot.subject===actor)return;
    this.offer(actor,'takeoff',now,undefined,deck&&(units?.has(deck)||this.units.has(deck))?deck:undefined);}
  private rememberRelease(id:string,launcher:string,kind:string,role?:WeaponRole,definite=false,drop?:boolean):Release{
    // A native release can arrive before the first positioned weapon snapshot.
    if(kind==='bomb'||kind==='torpedo')role='surface';
    const existing=this.releases.get(id);
    if(existing?.launcher===launcher){if(role&&(definite||existing.role===undefined))existing.role=role;if(drop)existing.drop=true;return existing;}
    const release={kind,launcher,role,drop};
    this.releases.set(id,release);if(this.releases.size>128)this.releases.delete(this.releases.keys().next().value!);
    return release;
  }
  private bombDrop(id:string,launcher:string,now:number,units?:ReadonlyMap<string,Row>){
    if(!/^shot--?\d+$/.test(id)||![3,4].includes((units?.get(launcher)??this.units.get(launcher))?.kind))return;
    if(this.shot?.reason==='bomb-drop'&&!this.missing&&now<(this.sceneDeadline??0))return;
    // Take the first filmable release in a short burst, not each bomb in the stick.
    if([...this.candidates.values()].some(b=>b.reason==='bomb-drop'&&now-b.at<=bombReleaseWindow))return;
    this.offer(id,'bomb-drop',now,undefined,launcher);
  }
  private refreshSideWeapons(side:Side,s:Row,contacts:ReadonlyMap<string,Row>,now:number,sampleAge:number){
    const feed=this.sideFeed(side);
    feed.weapons.clear();feed.rawWeaponIds.clear();
    feed.hasOwnWeaponsList=Array.isArray(s.own_weapons_in_flight);
    const ranges=new Map<string,{target:string;gap:number;arrival?:number}>();
    const active:Array<{w:Row;kind:string}>=[];
    for(const raw of s.own_weapons_in_flight??[]){
      const w=normalizeWeapon(side,raw);
      feed.rawWeaponIds.add(w.shot_id);
      const known=this.releases.get(w.shot_id);
      const kind=known&&known.launcher===w.launcher_id?known.kind:filmStore(w.weapon_domain,w.weapon_type);if(!kind)continue;
      const role=classifyWeaponRole(kind,w,contacts.get(w.target_track_id));
      this.rememberRelease(w.shot_id,w.launcher_id,kind,role.role,role.definite).seenInFlight=true;
      if(kind==='rocket')continue;feed.weapons.set(w.shot_id,w);
      active.push({w,kind});
    }
    if(side==='player'&&!this.hasOpponent){
      for(const [releaseId,release] of this.releases){if(!release.track||!this.tracks.has(release.launcher)||release.kind==='rocket')continue;
        const c=contacts.get(release.track);
        if(c?.affiliation===3&&c.details?.identification===3&&c.details?.track_state===1&&(release.kind==='bomb'||c.details.reported_type===release.kind)&&reportedContactPoint(c))
          feed.weapons.set(c.track_id,{launcher_id:release.launcher,release_id:releaseId});}
    }
    this.syncCombined();
    for(const {w,kind} of active){
      const gap=reportedWeaponGap(w,contacts.get(w.target_track_id));
      if(!Number.isFinite(gap))continue;
      const range:{target:string;gap:number;arrival?:number}={target:w.target_track_id,gap};ranges.set(w.shot_id,range);
      const prior=feed.distances.get(w.shot_id);
      if(!s.simulation_rate||!prior||prior.target!==w.target_track_id||gap>=prior.gap||sampleAge<=0||sampleAge>4)continue;
      // Edit from measured changes in picture separation, never future hit labels.
      const closing=(prior.gap-gap)/Math.max(.15,sampleAge);
      const remaining=gap/closing;range.arrival=now+remaining;
      if(terminalStore(kind)){
        // Wait until an air-dropped torpedo enters the water before taking its terminal run.
        if(kind==='torpedo'&&w.height_m>=0)continue;
        if(remaining<=terminalLead)this.offer(w.shot_id,'weapon-terminal',now,undefined,w.launcher_id);
      }else if(gap<=Math.min(2500,Math.max(100,2.4*closing)))this.offer(w.shot_id,'weapon-outcome',now,undefined,w.launcher_id);
    }
    feed.distances=ranges;
    this.syncCombined();
  }
  private identification(id:string,c:Row,units:Map<string,Row>,now:number){
    const evidence=this.attribution.get(id);this.attribution.delete(id);
    if(evidence&&!evidence.ambiguous&&now-evidence.at<=3&&units.has(evidence.actor)&&!lost(units.get(evidence.actor)!)){this.offer(evidence.actor,'identification',now,undefined,id);return;}
    // A single recent local observer is a reasonable subject, but not proof it caused identification.
    const observers=new Set<string>((c.details?.detections??[]).filter((d:Row)=>d.source==='local'&&Number.isFinite(d.age_sim_s)&&d.age_sim_s>=0&&d.age_sim_s<=10&&units.has(d.observer_actor_id)&&!lost(units.get(d.observer_actor_id)!)).map((d:Row)=>d.observer_actor_id));
    if(observers.size===1&&!c.details?.detections_truncated&&!c.details?.detections_scan_limited)this.offer(observers.values().next().value,'identification',now,undefined,id);
    else this.offer(id,'identification',now,c);
  }
  private establish(now:number,skip?:string){
    let first:Row|undefined,ship:Row|undefined;
    for(const unit of this.units.values()){
      if(unit.actor_id===skip||lost(unit)||sinking(unit)||(this.rejected.get(unit.actor_id)??0)>now)continue;
      first??=unit;
      if(unit.kind!==1)continue;
      if(unit.tactical_state?.is_leader)return unit;
      ship??=unit;
    }
    return ship??first;
  }
  private successor(now:number,current:CinemaShot,s:ReturnType<StoryDesk['get']>,launcher?:string){
    const fixed=(id:string)=>{const u=this.units.get(id),c=this.tracks.get(id);return u?ownProfile(u)==='fixed':c?contactProfile(c)==='fixed':false;};
    const live=(id:string)=>id!==current.subject&&!this.shownLoss.has(id)&&(this.rejected.get(id)??0)<=now&&(!fixed(id)||s?.family==='Engagement')&&(this.units.has(id)?!lost(this.units.get(id)!):this.tracks.has(id));
    if(s&&now-s.at<45){let best:string|undefined,high=-Infinity;
      const currentGroup=this.units.get(current.subject)?.tactical_state?.formation_id??this.lastFormationOf.get(current.subject);
      const consider=(id:string,relation:number)=>{
        if(!live(id))return;
        const score=relation+this.pictureScore(id,this.pictureClass(id),now);
        if(score>high){high=score;best=id;}
      };
      for(const id of s.actors)consider(id,1);
      for(const [id,u] of this.units){const group=u.tactical_state?.formation_id;
        if(group&&group===currentGroup)consider(id,1.25);
        else if(s.groups.has(group)&&metres(s.point,u.position)<30_000)consider(id,.5);
      }
      if(best)return best;
    }
    if(launcher&&live(launcher))return launcher;
    if((this.missing||current.reason==='loss')&&s?.point){let distance=20_000,near:string|undefined;
      const consider=(id:string,p?:Row)=>{const d=metres(s.point,p);if(d<distance&&live(id)){distance=d;near=id;}};
      for(const [id,u] of this.units)consider(id,u.position);for(const [id,c] of this.tracks)consider(id,reportedContactPoint(c));if(near)return near;}
    const fallback=this.missing||current.reason==='loss'?this.establish(now,current.subject)?.actor_id:undefined;
    return fallback&&live(fallback)?fallback:undefined;
  }
  private beginScene(scene:string,sequence:number){
    this.scene=scene;this.salt=motionSalt(scene+':'+sequence);
    this.playerSide=emptySide();this.opponentSide=emptySide();this.hasOpponent=false;
    this.lastPlayerRef=undefined;this.lastOpponentRef=undefined;this.sideRun=undefined;
    this.cutAt=-Infinity;this.shot=undefined;this.shown=[];this.missing=false;
    this.identified.clear();this.recent.clear();this.shownLoss.clear();this.candidates.clear();
    this.attribution.clear();this.stations.clear();this.buoyLines.clear();this.rejected.clear();
    this.lastPictured.clear();this.shownWreck.clear();this.lastFormationOf.clear();this.dark=false;
    this.passages.clear();this.proposedPassage=undefined;this.lastAirArrival=this.lastManeuver=-Infinity;
    this.departureTake=this.arrivalTake=this.chaseTake=this.airLaunchTake=this.dropLaunchTake=this.airImpactTake=this.strafeTake=0;
    this.locks.clear();this.desk=new StoryDesk();this.liveNarrative=undefined;this.covered.clear();this.terminalCovered.clear();this.shownWarnings.clear();
    this.fastCuts=[];this.clearPreview();this.nextReview=undefined;this.focused=undefined;
    this.transfers.clear();this.hulls.clear();this.casualties.clear();
    this.lastCockpit=this.lastMount=this.lastBuoy=this.lastFlightQuarter=this.lastFormation=this.lastInsert=this.lastLookback=this.lastShipFollow=this.lastSubSilhouette=this.lastTorpedoFollow=this.witnessUntil=this.lastOutcome=-Infinity;this.flybyAcquired=false;
    this.impactUntil=this.lastSurfaceOutcome=this.lastInterceptor=-Infinity;this.torpedoSeen.clear();
    this.carrierViews.clear();
    this.releases.clear();this.outcomes.clear();this.distances.clear();this.passRelease=undefined;
  }
  private ingestSide(side:Side,s:Row,now:number,includeTracks:boolean){
    const feed=this.sideFeed(side);
    const scene=`${s.session_id}:${s.scene_generation}`,first=feed.scene!==scene;
    if(first){
      feed.scene=scene;feed.cursor=0;feed.direct.clear();feed.units.clear();feed.weapons.clear();feed.rawWeaponIds.clear();
      feed.distances.clear();feed.inbound.clear();feed.priorInbound.clear();feed.inboundMissiles.clear();feed.turning.clear();
      feed.lastFrame=-Infinity;feed.lastSimulation=NaN;
    }
    const units=new Map<string,Row>(),tracks=new Map<string,Row>();
    const weaponContacts=new Map<string,Row>(),inbound=new Set<string>(),inboundMissiles=new Map<string,Row>();
    // Weapon review looks up reported targets and plot-linked releases, including non-platform contacts.
    const weaponTrackIds=new Set<string>();
    for(const w of s.own_weapons_in_flight??[])if(w.target_track_id)weaponTrackIds.add(pref(side,w.target_track_id));
    if(side==='player'&&includeTracks)for(const release of this.releases.values())if(release.track)weaponTrackIds.add(release.track);
    for(const raw of s.own_units){const unit=normalizeUnit(side,raw);units.set(unit.actor_id,unit);}
    for(const c of s.contacts){
      const trackId=pref(side,c.track_id);
      if(weaponTrackIds.has(trackId))weaponContacts.set(trackId,c);
      if(includeTracks&&platform(c))tracks.set(trackId,c);
      if(c.affiliation===3&&c.details?.reported_type==='missile'&&c.details.track_state===1){
        inbound.add(trackId);
        if(c.details.identification===3){const pt=reportedContactPoint(c);if(pt)inboundMissiles.set(trackId,pt);}
      }
    }
    feed.priorInbound=feed.inbound;feed.inbound=inbound;feed.inboundMissiles=inboundMissiles;
    for(const [id,u] of units){
      if(u.kind===1&&!lost(u))this.hulls.set(id,{plot:u,seen:now});
      const fg=u.tactical_state?.formation_id;
      if(!fg&&!lost(u))this.lastFormationOf.delete(id);
      if(u.kind===3&&typeof fg==='string'&&fg){this.lastFormationOf.delete(id);this.lastFormationOf.set(id,fg);
        if(this.lastFormationOf.size>256)this.lastFormationOf.delete(this.lastFormationOf.keys().next().value!);}
    }
    if(includeTracks)for(const [id,c] of tracks)if(c.details.reported_type==='surface')this.hulls.set(id,{plot:c,seen:now});
    const lastSample=feed.lastFrame;
    const simStep=s.simulation_s-feed.lastSimulation;feed.lastSimulation=s.simulation_s;feed.turning.clear();
    if(now-feed.lastFrame>4)for(const id of [...this.stations.keys()])if(unitSide(id)===side)this.stations.delete(id);
    feed.lastFrame=now;
    const priorUnits=feed.units;
    const priorTracks=this.tracks;
    feed.units=units;
    if(side==='player')this.tracks=includeTracks?tracks:new Map();
    this.syncCombined();
    if(includeTracks)for(const [id,c] of tracks){if(!first&&!this.identified.has(id))this.identification(id,c,units,now);this.identified.add(id);}
    for(const id of [...this.stations.keys()])if(unitSide(id)===side&&units.get(id)?.tactical_state?.on_station!==true)this.stations.delete(id);
    if(!first)for(const [id,u] of units){const prior=priorUnits.get(id);if(!prior)continue;
      if(lost(u)&&!lost(prior))this.offer(id,'loss',now,u,undefined,undefined,units);
      else if(!lost(u)){
        const ts=u.tactical_state,old=prior.tactical_state;
        if(s.simulation_rate&&u.kind===3&&ts?.height_m>=60&&u.speed_knots>=150&&simStep>0&&simStep<=4&&Number.isFinite(ts.heading_deg)&&Number.isFinite(old?.heading_deg)&&
          Math.abs(((ts.heading_deg-old.heading_deg+540)%360)-180)>=5*simStep)feed.turning.add(id);
        if(u.kind===1&&sinking(u)&&!sinking(prior))this.offer(id,'sinking',now,u);
        else if(ts?.damage_state==='severe'&&old?.damage_state!=='severe'||ts?.critical_effects?.some((x:string)=>!old?.critical_effects?.includes(x)))this.offer(id,'damage',now,u);
        if(u.kind===1&&ts?.flight_deck?.launch_task_count>0&&old?.flight_deck?.launch_task_count===0)this.offer(id,'deck',now,u);
        if(u.kind===3&&ts?.height_m<350&&old?.height_m>=350&&u.speed_knots>150)this.offer(id,'ingress',now,u);
        const activity=u.platform_controls?.activity??ts?.activity,previous=prior.platform_controls?.activity??old?.activity;
        if(u.kind===3&&activity!==previous&&['EngageAirContact','EngageSurfaceContact'].includes(activity))this.offer(id,'run-in',now,u);
      }
      const f=u.tactical_state?.formation_id;
      if(s.simulation_rate&&f&&f===prior.tactical_state?.formation_id&&u.tactical_state?.on_station===true&&prior.tactical_state?.on_station===false)this.stations.set(id,{at:now,formation:f});
      const station=this.stations.get(id);if(station&&station.formation!==f)this.stations.delete(id);
      else if(station&&now-station.at>=3){this.stations.delete(id);if(s.simulation_rate)this.offer(id,'station',now);}}
    for(const e of s.battlefield_events??[]){if(!Number.isSafeInteger(e.sequence)||e.sequence<=feed.cursor)continue;feed.cursor=e.sequence;if(first)continue;
      if(e.shot_id&&(e.kind==='weapon_hit'||e.kind==='own_weapon_intercepted'||e.kind==='own_weapon_failed'))this.noteOutcome(e.shot_id);
      const release=e.kind==='weapon_launched',direct=feed.direct.delete(e.sequence);
      const releaseAge=s.simulation_s-e.simulation_s;
      const actorId=typeof e.actor_id==='string'&&e.actor_id?pref(side,e.actor_id):undefined;
      const launcherId=typeof e.launcher_id==='string'&&e.launcher_id?pref(side,e.launcher_id):undefined;
      const deckId=typeof e.deck_actor_id==='string'&&e.deck_actor_id?pref(side,e.deck_actor_id):undefined;
      const trackId=typeof e.track_id==='string'&&e.track_id?pref(side,e.track_id):undefined;
      if(release&&s.simulation_rate&&releaseAge>=0&&releaseAge<=1.5&&launcherId){
        const w=s.own_weapons_in_flight?.find((w:Row)=>w.shot_id===e.shot_id&&w.launcher_id===e.launcher_id);
        if(w&&filmStore(w.weapon_domain,w.weapon_type)==='bomb'){
          this.rememberRelease(w.shot_id,launcherId,'bomb');this.bombDrop(w.shot_id,launcherId,now,units);
          if(includeTracks&&trackId&&tracks.has(trackId))this.desk.linkShot(e.shot_id,trackId);continue;}}
      if(direct){if(release&&includeTracks&&trackId&&tracks.has(trackId))this.desk.linkShot(e.shot_id,trackId);continue;}
      const own=!!actorId&&(units.has(actorId)||priorUnits.has(actorId)),track=includeTracks&&!!trackId&&(tracks.has(trackId)||priorTracks.has(trackId));
      if(e.kind==='own_unit_destroyed'&&own)this.offer(actorId,'loss',now,units.get(actorId!)??priorUnits.get(actorId!),undefined,undefined,units);
      else if(e.kind==='contact_destroyed'&&includeTracks&&trackId&&(track||this.hulls.has(trackId)))this.offer(trackId,'loss',now,tracks.get(trackId)??priorTracks.get(trackId)??this.hulls.get(trackId)?.plot);
      else if(e.kind==='own_unit_hit'&&own)this.offer(actorId,'impact',now);
      else if(e.kind==='weapon_hit'&&track)this.offer(trackId,'impact',now,undefined,e.shot_id);
      else if(e.kind==='own_unit_under_fire'&&actorId&&units.has(actorId))this.offer(actorId,'under-fire',now);
      else if((e.kind==='own_unit_missile_inbound'||e.kind==='own_unit_sam_inbound')&&actorId&&units.has(actorId))this.offer(actorId,'warning',now,undefined,undefined,undefined,units);
      else if(release&&launcherId){
        if(e.shot_id&&dropMissileName(e.weapon_name))this.rememberRelease(e.shot_id,launcherId,'missile','surface',false,true);
        this.offer(launcherId,/drop\s*tank|fuel\s*tank|chaff|flare/i.test(e.weapon_name??'')?'jettison':'launch',now,undefined,e.shot_id);
        if(includeTracks&&trackId&&tracks.has(trackId))this.desk.linkShot(e.shot_id,trackId);
      }
      else if((e.kind==='fuel_tank_jettisoned'||e.kind==='countermeasure_released')&&launcherId)this.offer(launcherId,'jettison',now,undefined,e.shot_id);
      else if(e.kind==='sonobuoy_deployed'&&launcherId)this.offer(launcherId,'buoy',now);
      else if(e.kind==='own_aircraft_took_off'&&actorId&&units.has(actorId))this.takeoff(actorId,deckId,now,units);
      else if((e.kind==='waypoint_arrived'||e.kind==='final_waypoint_reached')&&actorId&&units.has(actorId)){
        const unit=units.get(actorId)!,group=unit.tactical_state?.formation_id;
        this.offer(actorId,'arrival',now,undefined,undefined,[3,4].includes(unit.kind)?(typeof group==='string'?group:''):undefined);
      }
    }
    feed.weaponContacts=weaponContacts;
    this.refreshSideWeapons(side,s,weaponContacts,now,now-lastSample);
  }
  private syncCombined(){
    if(!this.hasOpponent){
      this.units=this.playerSide.units;this.weapons=this.playerSide.weapons;
      this.distances=this.playerSide.distances;this.turning=this.playerSide.turning;
      return;
    }
    const units=new Map(this.playerSide.units);for(const [id,u] of this.opponentSide.units)units.set(id,u);
    const weapons=new Map(this.playerSide.weapons);for(const [id,w] of this.opponentSide.weapons)weapons.set(id,w);
    const distances=new Map(this.playerSide.distances);for(const [id,d] of this.opponentSide.distances)distances.set(id,d);
    const turning=new Set(this.playerSide.turning);for(const id of this.opponentSide.turning)turning.add(id);
    this.units=units;this.weapons=weapons;this.distances=distances;this.turning=turning;
  }
  observe(s:Row,now:number,plotCourse?:(contact:Row)=>number|undefined,opponent?:Row){
    this.plotCourse=plotCourse;
    const scene=`${s.session_id}:${s.scene_generation}`,first=this.scene!==scene;
    if(first)this.beginScene(scene,s.snapshot_sequence);
    const hadOpponent=this.hasOpponent;
    this.hasOpponent=!!opponent;
    if(hadOpponent&&!this.hasOpponent){this.opponentSide=emptySide();this.lastOpponentRef=undefined;}
    const ingestPlayer=!opponent||s!==this.lastPlayerRef||opponent===this.lastOpponentRef;
    const ingestOpponent=!!opponent&&(opponent!==this.lastOpponentRef||s===this.lastPlayerRef);
    for(const [id,h] of this.hulls)if(now-h.seen>300)this.hulls.delete(id);
    for(const [key,at] of this.transfers)if(now-at>45)this.transfers.delete(key);
    this.rate=s.simulation_rate;for(const [group,last] of this.passages)if(now-last>=75)this.passages.delete(group);
    if(ingestPlayer)this.ingestSide('player',s,now,!this.hasOpponent);
    else if(this.hasOpponent&&this.tracks.size)this.tracks=new Map();
    if(ingestOpponent)this.ingestSide('opponent',opponent!,now,false);
    this.lastPlayerRef=s;this.lastOpponentRef=opponent;
    this.syncCombined();
    const zulu0=s.mission_clock?.zulu_at_zero_s;
    if(Number.isFinite(zulu0)&&Number.isFinite(s.simulation_s)){
      let ref:Row|undefined;for(const u of this.units.values())if(u.position){ref=u.position;break;}
      if(!ref)for(const c of this.tracks.values()){const pt=reportedContactPoint(c);if(pt){ref=pt;break;}}
      if(ref&&Number.isFinite(ref.latitude_deg)&&Number.isFinite(ref.longitude_deg))
        this.dark=solarElevationDeg(zulu0+s.simulation_s,ref.latitude_deg,ref.longitude_deg)<-6;
    }
    this.lastFrame=now;
    if(!s.simulation_rate){for(const [key,b] of this.candidates)if(!b.hull||b.reason!=='loss'&&b.reason!=='sinking')this.candidates.delete(key);
      this.stations.clear();this.attribution.clear();return;}
    const current=this.shot,age=now-this.cutAt;
    for(const [id,until] of this.rejected)if(until<=now)this.rejected.delete(id);
    if(current&&!holdThroughCrossing(current.reason)&&current.move!=='wreck'&&!(current.reason==='loss'&&current.lossFix)){
      const u=this.units.get(current.subject);
      const feed=this.sideFeed(current.subject.startsWith('shot-')?unitSide(current.other):unitSide(current.subject));
      const incompleteOwnList=!feed.hasOwnWeaponsList;
      const focusWeapon=current.reason==='focus'&&!u&&!this.tracks.has(current.subject)&&(current.subject.startsWith('shot-')||this.weapons.has(current.subject));
      const gone=current.reason==='weapon-lock'?!this.locks.has(current.subject)&&!incompleteOwnList&&!feed.rawWeaponIds.has(current.subject):
        (projectileBeat(current.reason)||focusWeapon)?!this.weapons.has(current.subject)&&(current.subject.startsWith('track-')||!incompleteOwnList):u?lost(u):!this.tracks.has(current.subject);
      this.missing||=gone;
    }
    for(const id of [...this.torpedoSeen.keys()])if(!this.weapons.has(id))this.torpedoSeen.delete(id);
    for(const [id,w] of this.weapons)if(this.releaseKind(id)==='torpedo'&&Number.isFinite(w.height_m)&&w.height_m<0&&!this.torpedoSeen.has(id))this.torpedoSeen.set(id,now);
    const other=this.passRelease?.id??current?.other,elapsed=this.passRelease?now-this.passRelease.at:age;
    if(current&&other&&!this.missing&&elapsed<=8){
      if(elapsed>=2.2&&current.reason==='identification'&&this.tracks.has(other))this.offer(other,'reveal',now);
      const projectile=this.releases.get(other)?.track??other;
      const kind=this.releaseKind(projectile);
      const subMissile=kind==='missile'&&this.isSub(current.subject);
      const subTorpedo=kind==='torpedo'&&this.isSub(current.subject)&&elapsed>=5.5&&now-this.lastTorpedoFollow>=torpedoFollowCooldown&&
        Number.isFinite(this.weapons.get(projectile)?.height_m)&&this.weapons.get(projectile)!.height_m<0;
      const shipMissile=kind==='missile'&&current.id===this.confirmed&&this.units.has(current.subject)&&this.isSurface(current.subject)&&elapsed>=2.2&&now-this.lastShipFollow>=shipFollowCooldown&&
        !this.closingSoon(projectile,now)&&!(this.hasClosingSurfaceMissile(now)&&this.weaponRole(projectile)!=='surface')&&
        motionSeed(this.salt,`ship-follow:${other}`)%5<3;
      if((current.reason==='launch'||current.reason==='run-in')&&this.weapons.get(projectile)?.launcher_id===current.subject&&
        (subMissile&&elapsed>=0||subTorpedo||shipMissile||elapsed>=2.2&&!terminalStore(kind)&&(kind!=='bomb'||!projectile.startsWith('shot-'))))
        this.offer(projectile,'weapon-follow',now,undefined,current.subject);
    }
    if(now-this.lastTorpedoFollow>=torpedoFollowCooldown){
      for(const [id,w] of this.weapons){
        if(this.releaseKind(id)!=='torpedo'||!(Number.isFinite(w.height_m)&&w.height_m<0))continue;
        if(this.covered.has(id)||this.terminalCovered.has(id)||this.outcomes.has(id))continue;
        const seen=this.torpedoSeen.get(id);if(seen===undefined||now-seen<16)continue;
        const arrival=this.distances.get(id)?.arrival;if(arrival!==undefined&&arrival-now<=16)continue;
        this.offer(id,'weapon-follow',now,undefined,w.launcher_id);break;
      }
    }
    if(!current)this.offer(this.establish(now)?.actor_id,'opening',now);
    return this.expire(now);
  }
}
