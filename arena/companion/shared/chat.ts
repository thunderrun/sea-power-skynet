import type {Row} from './replay.ts';
import type {TaskRole} from './settings.ts';
import {stripRichText} from './mission-briefing.ts';

export type MessageMode='queue'|'steer';
export type PromptPlacement='queued'|'placed'|'not placed'|'superseded';
export type MissionBulletinEvent='mission_report'|'mission_briefing_update'|'objective_changed';
export type ChatLine={event:'agent_prompt'|'agent_prompt_status'|'agent_tool'|'agent_tool_refused'|'agent_partial'|'agent_reply'|'agent_failure'|'agent_status'|MissionBulletinEvent;thread:string;session:string;simulation_s:number;text:string;data?:Row;feed_id?:string};
export type FeedTaskRole={name:string;role:TaskRole};
export const missionFeedThread='Mission';
export const isMissionBulletin=(event:string):event is MissionBulletinEvent=>
  event==='mission_report'||event==='mission_briefing_update'||event==='objective_changed';

export type MissionBulletin={
  kind:'intel'|'briefing'|'message'|'objective';
  title:string;
  badge?:string;
  reportTime?:string;
  text:string;
  truncated?:boolean;
  objectiveState?:string;
};

const objectiveLabels:Record<string,string>={active:'New objective',completed:'Completed',failed:'Failed',cancelled:'Cancelled'};
export function missionBulletin(row:Row):MissionBulletin|undefined{
  if(row.event==='mission_report'||row.kind==='mission_report'){
    const rawKind=row.data?.report_kind??row.report_kind;
    const kind=rawKind==='intel'?'intel':rawKind==='briefing'?'briefing':'message';
    const title=kind==='intel'?'Intel report':kind==='briefing'?'Briefing update':'Mission message';
    const reportTime=typeof (row.data?.time??row.time)==='string'&&String(row.data?.time??row.time).trim()?String(row.data?.time??row.time).trim():undefined;
    const text=typeof row.text==='string'?stripRichText(row.text):'';
    if(!text)return;
    return {kind,title,reportTime,text,truncated:(row.data?.truncated??row.truncated)===true||undefined};
  }
  if(row.event==='mission_briefing_update'||row.kind==='mission_briefing_update'){
    const text=typeof row.text==='string'?stripRichText(row.text):'';
    if(!text)return;
    return {kind:'briefing',title:'Briefing update',text};
  }
  if(row.event==='objective_changed'||row.kind==='objective_changed'){
    const state=String(row.data?.state??row.state??'unknown').toLowerCase();
    const text=typeof row.text==='string'&&row.text.trim()?stripRichText(row.text):typeof row.name==='string'?stripRichText(row.name):'';
    if(!text)return;
    return {kind:'objective',title:'Objective',badge:objectiveLabels[state]??state,text,objectiveState:state};
  }
}

/** Use the recorded assignment or prompt metadata; names are only labels. */
export function feedTaskRole(row:Row):FeedTaskRole|undefined{
  const role=row.data?.role;
  if(role!=='fleet'&&role!=='strike'&&role!=='submarine')return;
  const name=row.event==='agent_prompt'?row.thread:
    row.event==='agent_tool'&&row.text==='assign_task_group'&&row.data.active===true?row.data.name:undefined;
  if(typeof name==='string'&&name.trim()&&name!=='Theater')return {name,role};
}
const chatActorLabel=(name:string)=>name==='Operator'?'Player':name;
export type ChatAddress={sender:string;recipient:string};
export const addressTitle=({sender,recipient}:ChatAddress)=>`${sender} → ${recipient}`;

export function promptAddress(thread:string,sender:unknown):ChatAddress{
  return {sender:typeof sender==='string'&&sender.trim()?chatActorLabel(sender):'Unknown sender',recipient:thread};
}

export function messageStatus(data:Row|undefined,status?:string,supersededBy?:number){
  if(!data?.mode||!status||status==='not yet submitted')return status;
  const state=status==='superseded'?`superseded before delivery${supersededBy?` by #${supersededBy}`:''}`:status;
  return `${data.mode==='steer'?'Steer':'Queue'} #${data.submission} · ${state}${data.replaces_submission?` · replaces #${data.replaces_submission}`:''}`;
}

export function sentMessageAddress(row:Row):ChatAddress|undefined{
  if(row.event==='agent_tool'&&row.text==='send_message'&&typeof row.thread==='string'&&typeof row.data?.to==='string')
    return {sender:row.thread,recipient:row.data.to};
}

export function sentMessageTitle(row:Row){
  const address=sentMessageAddress(row);return address&&addressTitle(address);
}

export function promptKey(row:Row){
  const id=row.data?.submission;
  if(typeof row.session==='string'&&typeof row.thread==='string'&&(typeof id==='string'||Number.isSafeInteger(id)))return JSON.stringify([row.session,row.thread,id]);
}

export function replyAddress(thread:string,sender?:string):ChatAddress|undefined{
  // Review clocks and game events are inputs, not conversation participants.
  if(sender&&!['Mission clock','Review clock','Game events','Recovery'].includes(sender))return {sender:thread,recipient:chatActorLabel(sender)};
}

/** Older sender receipts only carry a submission ID. Match the exact recipient prompt. */
export function peerMessageKey(row:Row){
  const submission=row.data?.submission;
  if(typeof row.session!=='string'||(typeof submission!=='string'&&!Number.isSafeInteger(submission)))return;
  const outgoing=row.event==='agent_tool'&&row.text==='send_message';
  if(!outgoing&&row.event!=='agent_prompt')return;
  const from=outgoing?row.thread:row.data?.sender,to=outgoing?row.data?.to:row.thread;
  if(typeof from==='string'&&typeof to==='string'&&(outgoing||typeof row.text==='string'&&row.text.startsWith(`From ${from}: `)))
    return JSON.stringify([row.session,from,to,submission]);
}

export function receivedPeerText(row:Row){return row.text.slice(`From ${row.data?.sender}: `.length) as string;}

/** In the combined feed, the recipient record carries the message and its delivery status. */
export function withoutPeerEchoes<T>(records:readonly T[],kind:(record:T)=>string,keyFor:(record:T)=>string|undefined):T[]{
  const received=new Set<string>();
  for(const record of records)if(kind(record)==='agent_prompt'){
    const key=keyFor(record);
    if(key!==undefined)received.add(key);
  }
  return records.filter(record=>kind(record)!=='agent_tool'||!received.has(keyFor(record)??''));
}

type StructuredPrompt={kind:'assignment';order?:string;actors?:string[];reportedNames?:Map<string,string>}|{kind:'analysis';question:string;result:string};

/** Recognize host-authored packets, not arbitrary JSON written by a player or commander. */
export function structuredPrompt(row:Row):StructuredPrompt|undefined{
  const sender=row.data?.sender;
  if(row.event!=='agent_prompt'||(sender!=='Theater'&&sender!=='Analysis worker')||typeof row.text!=='string'||!row.text.trimStart().startsWith('{'))return;
  let packet:Row;try{packet=JSON.parse(row.text);}catch{return;}
  if(sender==='Theater'&&packet.from==='Theater'){
    const assignment=packet.assignment;
    if(typeof assignment?.name!=='string')return;
    const order=typeof assignment.order==='string'?assignment.order:undefined;
    const actors=Array.isArray(assignment.actors)&&assignment.actors.every((actor:unknown)=>typeof actor==='string')?assignment.actors:undefined;
    if(order!==undefined||actors!==undefined){
      const reportedNames=new Map<string,string>();
      for(const id of actors??[]){
        const name=packet.battlefield_baseline?.state?.units?.[id]?.name;
        if(typeof name==='string'&&name.trim())reportedNames.set(id,name);
      }
      return {kind:'assignment',order,actors,...(reportedNames.size?{reportedNames}:{})};
    }
  }
  if(sender==='Analysis worker'&&(typeof packet.job_id==='string'||Number.isSafeInteger(packet.job_id))&&typeof packet.question==='string'&&typeof packet.result==='string')
    return {kind:'analysis',question:packet.question,result:packet.result};
}

export type ChatMessage={text?:string;packet?:StructuredPrompt;assignmentUnits?:string[];modelStatus?:string};
export function chatMessage(row:Row,actorNames?:ReadonlyMap<string,string>,packet=structuredPrompt(row)):ChatMessage{
  if(packet)return {packet,assignmentUnits:packet.kind==='assignment'?packet.actors?.map(id=>packet.reportedNames?.get(id)??actorNames?.get(id)??id):undefined};
  const text=row.event==='agent_prompt'&&peerMessageKey(row)?receivedPeerText(row):row.text;
  const timingStatus=row.event==='agent_status'&&row.data&&Number.isFinite(row.data.attempt)&&Number.isFinite(row.data.wall_elapsed_ms)&&Number.isFinite(row.data.source_simulation_s)
    ?`Attempt ${row.data.attempt} · ${Math.round(row.data.wall_elapsed_ms/1000)} s elapsed · simulation ${Number(row.data.source_simulation_s).toFixed(1)} s at request`:undefined;
  return {text:typeof text==='string'?text:undefined,modelStatus:timingStatus};
}

/** A partial is the latest public text for a submission, not another transcript entry. */
export function updateChat(lines:ChatLine[],line:ChatLine,limit=100):ChatLine[]{
  if(line.event==='agent_prompt_status'){
    const submission=line.data?.submission,index=lines.findLastIndex(x=>x.event==='agent_prompt'&&x.session===line.session&&x.thread===line.thread&&submission!=null&&x.data?.submission===submission);
    if(index<0)return lines; // The prompt may already be outside the live history window.
    const next=lines.slice(),prompt=lines[index];next[index]={...prompt,data:{...prompt.data,...line.data}};return next;
  }
  if(line.data?.submission!=null&&(line.event==='agent_partial'||line.event==='agent_reply'||line.event==='agent_failure')){
    const index=lines.findLastIndex(x=>x.event==='agent_partial'&&x.session===line.session&&x.thread===line.thread&&x.data?.submission===line.data!.submission);
    if(index>=0){const next=lines.slice();if(line.event==='agent_partial'&&!line.text)next.splice(index,1);else next[index]=line;return next;}
    if(line.event==='agent_partial'&&!line.text)return lines;
  }
  return [...(lines.length<limit?lines:lines.slice(lines.length-limit+1)),line];
}

/** The file may overlap SSE catch-up. Keep recorded rows once, and the current draft
 * and placement from live delivery. Historical tool rows need not claim a submission. */
export function mergeChatHistory(history:ChatLine[],live:ChatLine[]){
  const key=(line:ChatLine)=>line.feed_id??JSON.stringify([line.session,line.thread,line.event,line.simulation_s,line.data?.submission,line.data?.report_kind,line.data?.objective_id,line.data?.state,line.text]);
  const bulletinSig=(line:ChatLine)=>{
    if(line.event==='mission_report')return JSON.stringify(['r',line.session,line.data?.scene_generation??null,line.data?.report_kind??null,line.data?.time??null,line.text]);
    if(line.event==='objective_changed')return JSON.stringify(['o',line.session,line.data?.scene_generation??null,line.data?.objective_id??line.text,line.data?.state??null]);
    if(line.event==='mission_briefing_update')return JSON.stringify(['b',line.session,line.data?.scene_generation??null,line.text]);
  };
  const seenBulletins=new Set<string>();
  const dedupedHistory:ChatLine[]=[];
  for(const line of history){
    const bsig=bulletinSig(line);
    if(bsig!==undefined){if(seenBulletins.has(bsig))continue;seenBulletins.add(bsig);}
    dedupedHistory.push(line);
  }
  const recordedKeys=new Set(dedupedHistory.map(key)),liveIndices=new Map(live.map((line,i)=>[key(line),i]));
  const result:ChatLine[]=[];let cursor=0;
  // Keep rows the recorder missed before their next shared feed entry.
  function addLiveOnly(until:number){
    while(cursor<until){
      const line=live[cursor++];
      if(recordedKeys.has(key(line)))continue;
      const bsig=bulletinSig(line);
      if(bsig!==undefined){if(seenBulletins.has(bsig))continue;seenBulletins.add(bsig);}
      result.push(line);
    }
  }
  for(const recorded of dedupedHistory){
    const index=liveIndices.get(key(recorded));
    if(index===undefined){result.push(recorded);continue;}
    addLiveOnly(index);
    const current=live[index];
    result.push(current.event==='agent_prompt'&&current.data?.placement!=='queued'?current:recorded);
  }
  addLiveOnly(live.length);
  const submission=(l:ChatLine)=>JSON.stringify([l.session,l.thread,l.data?.submission]);
  const replies=new Set(result.filter(l=>l.data?.submission!=null&&(l.event==='agent_reply'||l.event==='agent_failure')).map(submission));
  return result.filter(l=>l.event!=='agent_partial'||!replies.has(submission(l)));
}
