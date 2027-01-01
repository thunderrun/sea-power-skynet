import type {FilmBeat} from '../shared/cinematic.ts';
import type {Row} from '../shared/replay.ts';
import {reportedContactPoint} from './contacts.ts';

// Counts of shells, missiles or duplicate reports aren't votes.
export const importance:Record<FilmBeat,number>={opening:12,reframe:12,roster:10,focus:14,arrival:22,station:28,deck:31,ingress:36,identification:42,reveal:45,mast:44,surface:48,refuel:51,buoy:30,approach:54,takeoff:56,'run-in':55,jettison:50,'weapon-follow':64,'weapon-lock':66,'weapon-terminal':104,'weapon-outcome':94,'bomb-drop':96,warning:65,'under-fire':76,gunfire:70,launch:74,intercept:82,impact:79,reaction:75,damage:86,loss:90,sinking:89};
export const combat=(r:FilmBeat)=>['run-in','launch','bomb-drop','weapon-follow','weapon-lock','weapon-terminal','weapon-outcome','jettison','warning','under-fire','gunfire','intercept','impact','reaction','damage','loss','sinking'].includes(r);
export const lifetime=(r:FilmBeat)=>r==='damage'?12:r==='warning'||r==='ingress'?8:r==='loss'?3:r==='reframe'||r==='focus'?2:combat(r)?3:5;
export function metres(a?:Row,b?:Row){if(!a||!b)return Infinity;const lat=(a.latitude_deg+b.latitude_deg)*Math.PI/360;
  return 111195*Math.hypot(a.latitude_deg-b.latitude_deg,((a.longitude_deg-b.longitude_deg+540)%360-180)*Math.cos(lat));}
export function reportedWeaponGap(weapon:Row,contact?:Row){
  if(contact?.details?.track_state!==1||!Number.isFinite(weapon.height_m))return Infinity;
  const horizontal=metres(weapon.position,reportedContactPoint(contact)),feet=contact.details.reported_height_ft;
  if(Number.isFinite(feet))return Math.hypot(horizontal,weapon.height_m-feet*.3048);
  if(contact.details.reported_type==='surface')return Math.hypot(horizontal,weapon.height_m);
  // Land plots can give horizontal closure without reporting the terrain altitude.
  return contact.details.reported_type==='land'?horizontal:Infinity;
}
type Context={actor:string;group?:string;point?:Row;air:boolean};
type Story={id:string;family:string;at:number;actors:Set<string>;groups:Set<string>;point?:Row};
export class StoryDesk{
  private stories:Story[]=[];private seq=0;
  get(id?:string){return this.stories.find(s=>s.id===id);}
  private member(s:Story,id:string){s.actors.delete(id);s.actors.add(id);if(s.actors.size>96)s.actors.delete(s.actors.values().next().value!);}
  linkShot(shot:string,track:string){const s=this.stories.findLast(s=>s.actors.has(shot));if(s)this.member(s,track);}
  associate(r:FilmBeat,ctx:Context,now:number,other?:string){
    this.stories=this.stories.filter(s=>now-s.at<80);const family=combat(r)?'Engagement':r==='refuel'?'Refueling':r==='buoy'||r==='mast'||r==='surface'?'ASW':r==='deck'||r==='approach'||r==='takeoff'?'Deck operations':ctx.air?'Flight':'Passage';
    const ambient=['arrival','station','ingress','identification','reveal','reframe','roster','focus'].includes(r);
    let best:Story|undefined,high=0;
    for(const s of this.stories){const age=now-s.at;if(age>45)continue;
      const exact=s.actors.has(ctx.actor)||!!other&&s.actors.has(other),group=!!ctx.group&&s.groups.has(ctx.group);
      if(s.family!==family&&!ambient)continue;
      const near=metres(ctx.point,s.point),affinity=exact?4:group&&(near<30_000||!s.point||!ctx.point)?3:s.family==='Engagement'&&family==='Engagement'&&age<14&&near<12_000?1:0;
      const value=affinity-age/80;if(affinity&&value>high){high=value;best=s;}}
    if(!best){best={id:`${family} ${++this.seq}`,family,at:now,actors:new Set(),groups:new Set(),point:ctx.point};this.stories.push(best);if(this.stories.length>32)this.stories.shift();}
    if(best.family===family&&!['reframe','roster','focus'].includes(r)){best.at=now;best.point=ctx.point??best.point;}
    this.member(best,ctx.actor);if(other)this.member(best,other);if(ctx.group)best.groups.add(ctx.group);return best.id;
  }
}
