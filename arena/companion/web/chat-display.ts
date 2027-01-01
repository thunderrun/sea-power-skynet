import type {ChatLine} from '../shared/chat.ts';
import type {Row} from '../shared/replay.ts';
import {receiptLabel,reviewActivity,toolTitle,type ActivityCount} from '../shared/feed-display.ts';

function fact(...values:unknown[]){return values.find(v=>typeof v==='string'&&v.trim()) as string|undefined;}
function words(key:string){return key.replaceAll('_',' ');}

export function activity(line:ChatLine,actorName?:string):{title?:string;context?:string;events?:Row[]}|undefined{
  if(line.event==='agent_tool'){
    return {title:toolTitle(line,actorName),context:line.data?.native_receipt&&receiptLabel(line.data.native_receipt)};
  }
  if(line.event==='agent_tool_refused'){
    const reason=typeof line.data?.error==='string'&&line.data.error.trim()?line.data.error.trim():line.text?.trim();
    return {title:toolTitle(line,actorName),context:reason?`Refused · ${reason}`:'Refused'};
  }
  return reviewActivity(line);
}

export type ChatItem<T>={first:T;group?:{records:T[];names:Set<string>;counts:Map<string,number>}};
export function collapseActivity<T extends {thread:string}>(records:readonly T[],counts:(record:T)=>ActivityCount[]|undefined,scene?:(record:T)=>number){
  const items:ChatItem<T>[]=[];
  const countedOrders=new Set<string>();
  for(const record of records){
    const labels=counts(record);
    if(!labels?.length){items.push({first:record});continue;}
    let tail=items.at(-1);
    if(!tail?.group||scene?.(tail.first)!==scene?.(record)){
      tail={first:record,group:{records:[],names:new Set(),counts:new Map()}};items.push(tail);
      countedOrders.clear();
    }
    const group=tail.group!;
    group.records.push(record);group.names.add(record.thread);
    for(const {label,count,orderKey} of labels){
      if(orderKey!==undefined){
        if(countedOrders.has(orderKey))continue;
        countedOrders.add(orderKey);
      }
      group.counts.set(label,(group.counts.get(label)??0)+count);
    }
  }
  return items;
}

export function reviewText(text:string){
  // Review messages are a heading plus a JSON packet. Only parse known automatic inputs,
  // and keep the exact text available even if a future packet uses a different format.
  const split=text.indexOf('\n');
  if(split>=0){try{const packet=JSON.parse(text.slice(split+1));if(packet&&typeof packet==='object'&&!Array.isArray(packet))return {heading:text.slice(0,split),packet:packet as Row};}catch{/* Display original as text. */}}
  return {heading:text};
}

export function messagePreview(text:string){
  const excerpt=text.slice(0,480).split('\n',7).slice(0,6).join('\n');
  if(excerpt.length===text.length)return {text,truncated:false};
  // Avoid cutting through ordinary words, but still cap long unbroken strings.
  const cut=excerpt.length===480&&/\S/.test(text[480])?excerpt.search(/\s+\S*$/):-1;
  return {text:(cut>=416?excerpt.slice(0,cut):excerpt).trimEnd()+'…',truncated:true};
}

export function eventFact(event:Row){
  const title=words(fact(event.kind)??'event');
  const damage=event.kind==='own_unit_damage_changed';
  return {
    title:title[0].toUpperCase()+title.slice(1),
    subject:fact(event.name,event.label,event.track_id,event.actor_id,event.objective_id,event.report_kind),
    change:damage?fact(event.damage_state):fact(event.state,event.affiliation),
    at:Number.isFinite(event.simulation_s)?event.simulation_s as number:undefined,
    body:damage&&event.new_critical_effects?.length?event.new_critical_effects.map(words).join(', '):fact(event.text,event.headline),
  };
}
