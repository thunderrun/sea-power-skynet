import {EventEmitter} from 'node:events';import {randomUUID} from 'node:crypto';import {mkdir,readFile,rename,writeFile} from 'node:fs/promises';import {join} from 'node:path';
import {cameraMoves,holdThroughCrossing,type CinemaLock,type CinemaPreferences,type CinemaDisplay,type CinemaScope,type CinemaShot} from '../shared/cinematic.ts';import type {Row} from '../shared/replay.ts';import type {LiveSession} from './live.ts';
import {FilmEditor} from './cinematic-editor.ts';import {cameraLink} from './cinematic-link.ts';
import {displayContactMotion} from '../shared/contact-motion.ts';

const validScope=(v:unknown):v is CinemaScope=>v==='player'||v==='both';
export type CinemaPatch=Partial<CinemaPreferences>;
export function validCinema(p:unknown):p is CinemaPatch{
  if(!p||typeof p!=='object')return false;
  const r=p as Row;
  if(r.enabled!==undefined&&typeof r.enabled!=='boolean')return false;
  if(r.scope!==undefined&&!validScope(r.scope))return false;
  return r.enabled!==undefined||r.scope!==undefined;
}
export class Cinematic extends EventEmitter{
  prefs:CinemaPreferences={enabled:false,scope:'player'};private live:LiveSession;private opposing?:LiveSession;private data:string;private editor=new FilmEditor();private link?:Awaited<ReturnType<typeof cameraLink>>;
  private session='';private match='';private epoch=0;private online=false;private hideUnidentified3D=false;private closed=false;private subject='';private saveTail=Promise.resolve();private nextFrame?:NodeJS.Immediate;
  private expiry?:NodeJS.Timeout;private due?:number;
  private switcher?:NodeJS.Timeout;private pausedAt?:number;private pausedTotal=0;
  private now(){return (this.pausedAt??performance.now()/1000)-this.pausedTotal;}
  private clock(running:boolean){const t=performance.now()/1000;if(!running)this.pausedAt??=t;else if(this.pausedAt!==undefined){this.pausedTotal+=t-this.pausedAt;this.pausedAt=undefined;}}
  private get effectiveScope():CinemaScope{return this.prefs.scope==='both'&&!this.hideUnidentified3D?'both':'player';}
  get isBroadcast(){return this.prefs.enabled&&this.effectiveScope==='both';}
  constructor(live:LiveSession,data:string,opposing?:LiveSession){super();this.live=live;this.opposing=opposing;this.data=data;}
  async start(){try{const p=JSON.parse(await readFile(join(this.data,'cinematic.json'),'utf8'));if(p&&typeof p==='object'){
    if(typeof p.enabled==='boolean')this.prefs.enabled=p.enabled;
    if(validScope(p.scope))this.prefs.scope=p.scope;
  }}catch{/* first launch */}
    this.live.on('snapshot',this.onFrame);this.live.on('state',this.state);
    this.opposing?.on('snapshot',this.onOpponentFrame);this.opposing?.on('state',this.onOpponentFrame);}
  display():CinemaDisplay{return {...this.prefs,connected:this.online,subject:this.subject};}
  private notify(){this.emit('display',this.display());}
  async set(p:CinemaPatch){const next:CinemaPreferences={enabled:p.enabled??this.prefs.enabled,scope:p.scope??this.prefs.scope};
    const changed=this.prefs.enabled!==next.enabled||this.prefs.scope!==next.scope;this.prefs=next;
    if(changed){this.reset();this.epoch++;}
    if(this.isBroadcast)void this.opposing?.scan();
    const shot=changed&&next.enabled&&this.live.snapshot?this.reviewPicture(this.live.snapshot):undefined;
    if(shot)this.issue(shot,'enable');else this.send();this.notify();this.log('settings',{...this.prefs});
    const text=JSON.stringify(this.prefs);const save=this.saveTail.then(async()=>{await mkdir(this.data,{recursive:true,mode:0o700});const name=join(this.data,'cinematic.json'),tmp=name+'.'+randomUUID();await writeFile(tmp,text,{mode:0o600});await rename(tmp,name);});this.saveTail=save.catch(()=>{});await save;
  }
  private send(){this.link?.send({on:this.prefs.enabled,broadcast:this.prefs.scope==='both',epoch:this.epoch,shot:this.prefs.enabled?this.editor.shot:null});}
  private log(stage:string,details:Row={}){this.live.recordDirector?.({stage,epoch:this.epoch,...details});}
  private issue(shot:CinemaShot|undefined,source:string,at?:number){
    if(!shot)return;
    this.clearExpiry();
    if(this.live.recordDirectorEnabled)this.log('proposed',{...shot,decision:this.editor.decision,standby:this.editor.preview,source,native_simulation_s:at});
    this.send();
  }
  private cue(work:()=>void){this.editor.collect(work);this.switcher??=setTimeout(()=>{this.switcher=undefined;if(!this.prefs.enabled||!this.live.snapshot?.simulation_rate)return;
    this.issue(this.editor.expire(this.now()),'switcher');this.armExpiry();},35);}
  private clearExpiry(){clearTimeout(this.expiry);this.expiry=undefined;this.due=undefined;}
  private armExpiry(){
    const now=this.now(),deadline=Math.min(...[this.editor.sceneDeadline,this.editor.pendingDeadline].filter((d):d is number=>d!==undefined&&d>now));
    if(deadline===this.due)return;this.clearExpiry();if(!Number.isFinite(deadline))return;this.due=deadline;
    this.expiry=setTimeout(()=>{this.expiry=undefined;this.due=undefined;if(!this.prefs.enabled||!this.live.snapshot?.simulation_rate)return;
      const now=this.now();if(now<deadline){this.armExpiry();return;}
      this.issue(this.editor.expire(now),'editor_deadline');this.armExpiry();
    },Math.ceil((deadline-now)*1000));this.expiry.unref();
  }
  private reset(){this.clearExpiry();clearTimeout(this.switcher);this.switcher=undefined;this.pausedTotal=0;this.pausedAt=undefined;this.editor=new FilmEditor();this.subject='';}
  private drop(){this.link?.close();this.link=undefined;this.online=false;this.hideUnidentified3D=false;this.session='';this.epoch++;this.reset();this.notify();}
  private state=()=>{if(this.session&&(!this.live.state.session||this.live.state.session!==this.match))this.drop();};
  private reviewPicture(s:Row){
    const opponent=this.effectiveScope==='both'?this.opposing?.snapshot:undefined;
    return this.editor.observe(s,this.now(),c=>displayContactMotion(c,this.live.contactHistory.motion.read(s,c)).courseDeg,opponent);
  }
  private onFrame=()=>{this.nextFrame??=setImmediate(()=>{this.nextFrame=undefined;try{this.observe();}catch{this.subject='Shot unavailable';this.notify();}});};
  private onOpponentFrame=()=>{if(this.isBroadcast)this.onFrame();};
  private observe=()=>{const s=this.live.snapshot;if(!s||this.closed)return;
    if(s.session_id!==this.session){this.drop();this.session=s.session_id;this.match=this.live.state.session??'';const id=this.session;
      void cameraLink(this.live.presentationDirectory,id,online=>{if(this.session!==id)return;this.online=online;if(!online){this.hideUnidentified3D=false;this.epoch++;this.reset();}this.send();this.notify();},r=>{if(this.session===id)this.nativeEvent(r);}).then(link=>{if(this.session!==id||this.closed)link.close();else{this.link=link;this.send();}}).catch(()=>{});}
    if(this.prefs.enabled){this.clock(!!s.simulation_rate);this.issue(this.reviewPicture(s),'snapshot');if(s.simulation_rate)this.armExpiry();else this.clearExpiry();}
  };
  private nativeEvent(r:Row){if(r.kind==='toggle'){void this.set({enabled:!this.prefs.enabled}).catch(()=>{});return;}
    if(r.kind==='visibility'&&(r.reason==='hidden'||r.reason==='visible')){
      const next=r.reason==='hidden';
      if(next!==this.hideUnidentified3D){
        this.hideUnidentified3D=next;
        this.log('visibility',{hide_unidentified_3d:next});
        if(this.prefs.enabled&&this.prefs.scope==='both'){
          this.reset();this.epoch++;
          if(!next)void this.opposing?.scan();
          const shot=this.live.snapshot?this.reviewPicture(this.live.snapshot):undefined;
          if(shot)this.issue(shot,'visibility');else this.send();
          if(this.live.snapshot?.simulation_rate)this.armExpiry();else this.clearExpiry();
        }
      }
      return;
    }
    if(!this.prefs.enabled)return;
    const now=this.now(),at=Number.isFinite(r.at)?r.at:undefined;
    const actorPattern=this.effectiveScope==='both'?/^(?:opp:)?actor-\d+$/:/^actor-\d+$/;
    if(r.kind==='select'&&typeof r.subject==='string'&&r.subject.length>0&&r.subject.length<=128){
      this.log('player_select',{subject:r.subject,reason:r.reason||null,native_simulation_s:at});
      const unpaused=!!this.live.snapshot?.simulation_rate;
      const shot=this.editor.focus(r.subject,now,r.reason==='formation',unpaused);
      if(unpaused){this.issue(shot,'player_select',at);this.armExpiry();}
      return;}
    if(r.kind==='locks'&&Array.isArray(r.locks)&&r.locks.every((l:Row)=>l&&typeof l.shot==='string'&&typeof l.launcher==='string'&&/^shot--?\d+$/.test(l.shot)&&actorPattern.test(l.launcher))){
      const locks:CinemaLock[]=r.locks.map((l:Row)=>({shot:l.shot,launcher:l.launcher,kind:l.kind==='missile'||l.kind==='torpedo'?l.kind:undefined}));this.log('lock_state',{locks});this.cue(()=>this.editor.weaponLocks(locks,now));return;}
    if(r.kind==='beat'&&this.live.snapshot?.simulation_rate){this.log('beat',{subject:r.subject,reason:r.reason,sequence:r.sequence,other:r.other,native_simulation_s:at});this.cue(()=>this.editor.native(r.subject,r.reason,now,r.sequence,r.other));return;}
    if(r.kind==='detail'&&this.live.snapshot?.simulation_rate&&typeof r.subject==='string'&&typeof r.other==='string'){
      this.log('cue',{subject:r.subject,reason:r.reason,other:r.other,native_simulation_s:at});
      if(r.reason==='bomb-release'){
        this.issue(this.editor.detail(r.subject,r.reason,r.other,now),'release',at);this.armExpiry();}
      else this.cue(()=>this.editor.detail(r.subject,r.reason,r.other,now));return;}
    if(r.kind==='shot'){const actual=cameraMoves.find(m=>m===r.move);this.log('camera',{id:r.id??null,subject:r.subject??null,result:r.reason||'status',move:actual,description:String(r.text??'').slice(0,120),native_simulation_s:at});
      if(r.id&&r.id!==this.editor.shot?.id)return;
      if(r.reason==='witness'||r.reason==='witness-end'){
        // The native latest-receipt slot may coalesce applied + planted in one Unity tick.
        this.editor.applied(r.id,now,actual);this.issue(this.editor.witness(r.id,r.subject,now,r.reason==='witness-end'),'crossing',at);this.armExpiry();}
      if(r.reason==='reframed'&&actual)this.editor.reframed(r.id,actual);
      if((r.reason==='applied'||r.reason==='last_position')&&this.editor.applied(r.id,now,r.reason==='last_position'?'aftermath':actual))this.armExpiry();
      const reason=this.editor.shot?.reason;
      if(r.reason==='subject_lost'&&(reason==='weapon-lock'||holdThroughCrossing(reason)))this.issue(this.editor.lostWeapon(r.id,r.subject,now),'weapon_gone',at);
      else if(r.reason==='subject_lost'||r.reason==='unavailable'||r.reason==='expired')this.cue(()=>this.editor.unavailable(r.id,r.subject,now,r.reason==='unavailable'));
      this.subject=String(r.text??'').slice(0,120);this.notify();}
  }
  close(){this.closed=true;clearImmediate(this.nextFrame);this.live.off('snapshot',this.onFrame);this.live.off('state',this.state);this.opposing?.off('snapshot',this.onOpponentFrame);this.opposing?.off('state',this.onOpponentFrame);this.drop();return this.saveTail;}
}
