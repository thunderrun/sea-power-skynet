import {arr,num,obj,oneOf,opt,type Static} from '@earendil-works/pi-schema';
import {actorId,reportedId} from './tool-inputs.ts';
import type {Row} from '../shared/replay.ts';

// Below Pi's 50 KiB tool result boundary, including the JSON envelope and UTF-8 escaping.
const byteLimit=48*1024;
export const reportSections=['summary','movement','formation','deck'] as const;
export const reportToolArgs=obj({actor_ids:opt(arr(actorId,{minItems:1,maxItems:16,uniqueItems:true})),
  section:opt(oneOf(reportSections,{description:'summary (status/fuel), movement (position/route), formation, or deck (flight decks only). Omit with actor_ids for full unit details including weapons.'})),
  page_token:opt(reportedId('next_page from the preceding report_page. Pass it by itself.',64))});
export function validateReportInput(a:Static<typeof reportToolArgs>){
  if(a.page_token!==undefined&&(a.actor_ids!==undefined||a.section!==undefined))throw Error('Use page_token alone without actor_ids or section');
}
// Integer schemas coerce fractional input by truncation. A cursor must match exactly.
export const reportChangesArgs=obj({since:opt(num({minimum:1,maximum:Number.MAX_SAFE_INTEGER,multipleOf:1,
  description:'Positive integer snapshot_sequence from the last complete battlefield report.'}))});
const fields={summary:'class damage_state observed_activity fuel_remaining_pct fuel_unlimited electronic_warfare',movement:'position observed_heading_deg speed_knots command_speed_knots observed_altitude_ft observed_depth_ft observed_activity observed_activity_reason navigation_scope active_tasks native_route waypoint_queue queued_waypoints',formation:'formation speed_scope navigation_scope',deck:'flight_deck'};
const optionalSectionFields:Partial<Record<typeof reportSections[number],string[]>>={summary:['refuel','tanker'],movement:['can_cancel_rtb','refuel','tanker']};
export function scopedReport(report:Row,ids?:string[],section?:typeof reportSections[number]){
  const units:Row[]=report.own_units.filter((u:Row)=>ids?ids.includes(u.id):section!=='deck'||u.flight_deck!=null);
  const keys=section?['id','name','commander',...fields[section].split(' ')]:undefined;
  const optional=section?optionalSectionFields[section]:undefined;
  return {snapshot_sequence:report.snapshot_sequence,simulation_s:report.simulation_s,simulation_rate:report.simulation_rate,own_units:keys?units.map(u=>({
    ...Object.fromEntries(keys.map(k=>[k,u[k]??null])),
    ...(optional?Object.fromEntries(optional.filter(k=>u[k]!=null).map(k=>[k,u[k]])):{}),
  })):units,
    ...(ids?{unavailable_actor_ids:ids.filter(id=>!units.some(u=>u.id===id))}:{})};
}
type Entry={path:(string|number)[];value:unknown;append_text?:true};
type SizedEntry={entry:Entry;bytes:number};
const entryBudget=byteLimit-1024; // Leave room for the snapshot stamp and continuation token.
function sized(entry:Entry):SizedEntry{
  return {entry,bytes:Buffer.byteLength(JSON.stringify(entry))+1}; // Includes the separator.
}
/** Prefer whole sections, units and tracks. Split a large value only where it cannot fit by itself. */
function* reportEntries(value:unknown,path:Entry['path']=[]):Generator<SizedEntry>{
  const whole=sized({path,value});
  if(whole.bytes<=entryBudget){yield whole;return;}
  if(typeof value==='string'){
    const chunkSize=Math.floor((entryBudget-sized({path,value:'',append_text:true}).bytes)/6);
    if(chunkSize<2)throw Error('Report field path exceeds the page limit');
    for(let start=0,end=0;start<value.length;start=end){
      end=Math.min(start+chunkSize,value.length);
      // The escaped byte bound is six bytes per UTF-16 code unit. Preserve surrogate pairs.
      if(end<value.length&&/[\uD800-\uDBFF]/.test(value[end-1]))end--;
      yield sized({path,value:value.slice(start,end),...(start?{append_text:true}:{})});
    }
    return;
  }
  if(Array.isArray(value)){
    for(const [index,item] of value.entries())yield* reportEntries(item,[...path,index]);
  }else if(value&&typeof value==='object'){
    for(const [key,item] of Object.entries(value))yield* reportEntries(item,[...path,key]);
  }else throw Error('Report field exceeds the page limit');
}
type Page={entries:Iterator<SizedEntry>;pending:IteratorResult<SizedEntry>;token:string;sequence:number;time:number;base?:number;scope:string;placed?:()=>void};
/** One pinned read per conversation. Tokens are sequential and never cross a side or projection scope. */
export class ReportReads<K>{
  private pages=new Map<K,Page>();
  private nextToken=0;
  private mintToken(){return `page-${++this.nextToken}`;}
  forget(id:K){this.pages.delete(id);}
  clear(){this.pages.clear();}
  start(id:K,scope:string,s:Row,value:Row,placed?:()=>void){
    const text=JSON.stringify(value);this.forget(id);
    if(Buffer.byteLength(text)<=byteLimit){placed?.();return value;}
    const entries=reportEntries(JSON.parse(text));
    const page={entries,pending:entries.next(),token:this.mintToken(),sequence:s.snapshot_sequence,time:typeof s.simulation_s==='number'&&Number.isFinite(s.simulation_s)?Math.round(s.simulation_s*10)/10:s.simulation_s,
      base:value.battlefield_delta?.base_snapshot_sequence,scope,placed};
    this.pages.set(id,page);return this.next(id,scope,page.token);
  }
  next(id:K,scope:string,token:string):Row{
    const p=this.pages.get(id);if(!p||p.token!==token||p.scope!==scope)return {status:'page_unavailable'};
    const entries:Entry[]=[];let bytes=0;
    while(!p.pending.done&&bytes+p.pending.value.bytes<=entryBudget){
      const {entry,bytes:entryBytes}=p.pending.value;entries.push(entry);bytes+=entryBytes;
      p.pending=p.entries.next();
    }
    const done=p.pending.done===true;p.token=this.mintToken();
    if(done){this.forget(id);p.placed?.();}
    return {status:'report_page',snapshot_sequence:p.sequence,simulation_s:p.time,base_snapshot_sequence:p.base,entries,next_page:done?null:p.token};
  }
}
