import type {Row} from './replay.ts';

export type MissionBriefing={description?:string;briefing?:string;orders?:string};
export type ObjectiveState='active'|'completed'|'failed'|'cancelled'|'unknown';
export type MissionObjectiveItem={id:string;name:string;state:ObjectiveState};
export type MissionReportKind='intel'|'briefing'|'message';
export type MissionReportItem={kind:MissionReportKind;time?:string;text:string;truncated?:boolean;simulation_s?:number};

const objectiveStates=['active','completed','failed','cancelled'] as const;
export function objectiveState(value:unknown):ObjectiveState{
  if(typeof value==='number')return objectiveStates[value-1]??'unknown';
  if(typeof value==='string'){
    const lower=value.trim().toLowerCase();
    if(lower==='active'||lower==='completed'||lower==='failed'||lower==='cancelled')return lower;
    if(lower==='complete')return 'completed';
    if(lower==='canceled')return 'cancelled';
  }
  return 'unknown';
}

const tmpTagNames='size|color|alpha|mark|b|i|u|s|align|font(?:-weight)?|cspace|mspace|line-height|line-indent|indent|margin|pos|voffset|sup|sub|uppercase|lowercase|smallcaps|allcaps|nobr|noparse|style|sprite|space|link|gradient|rotate|width|page';
const xamlInlineNames='span|run|bold|italic|underline|hyperlink';
const richTagPattern=new RegExp(
  `<(?:\\/(?:${tmpTagNames}|${xamlInlineNames})|(?:${tmpTagNames})(?:=[^<>\\r\\n]*|\\s+[^<>\\r\\n]*)?|(?:${xamlInlineNames})(?:\\s+[^<>\\r\\n]*)?|#[0-9a-f]{3,8})\\s*\\/?>`,
  'gi',
);

/** Strip Unity TMP and Noesis XAML inline markup from native mission text while preserving plain angle brackets. */
export function stripRichText(text:string):string{
  if(!text.includes('<'))return text.replace(/\r\n?/g,'\n').trim();
  return text
    .replace(/\r\n?/g,'\n')
    .replace(/<(?:LineBreak|br)\s*\/?>/gi,'\n')
    .replace(richTagPattern,'')
    .replace(/[ \t]+\n/g,'\n')
    .replace(/\n{3,}/g,'\n\n')
    .trim();
}

function joined(chunks:unknown){
  return Array.isArray(chunks)&&chunks.every(part=>typeof part==='string')?stripRichText(chunks.join(''))||undefined:undefined;
}

/** Use only the published opening briefing, not later mission reports or local asset paths. */
export function snapshotBriefing(snapshot?:Row):MissionBriefing{
  const data=snapshot?.mission_briefing;if(!data)return {};
  const text=data.known===false?undefined:joined(data.text_chunks);
  const description=joined(data.scenario_description_chunks)??(data.source==='published_scenario_description'?text:undefined);
  const orders=joined(data.initial_orders_chunks)??(data.source==='native_start_orders'?text:undefined);
  return {...(description?{description}:{}),...(text&&text!==description&&text!==orders?{briefing:text}:{}),...(orders?{orders}:{})};
}

export function briefingTextBody(briefing:MissionBriefing):string|undefined{
  const parts=[briefing.briefing,briefing.orders,briefing.description].filter((v):v is string=>!!v?.trim());
  const unique=[...new Set(parts)];
  return unique.length?unique.join('\n\n'):undefined;
}

export function snapshotObjectives(snapshot?:Row):MissionObjectiveItem[]{
  const data=snapshot?.player_objectives;
  if(!data||data.known===false||!Array.isArray(data.entries))return [];
  const items:MissionObjectiveItem[]=[];
  for(let i=0;i<data.entries.length;i++){
    const entry=data.entries[i];
    if(!entry||typeof entry!=='object')continue;
    const name=joined(entry.text_chunks)??(typeof entry.name==='string'?entry.name.trim():'');
    if(!name)continue;
    const id=typeof entry.objective_id==='string'&&entry.objective_id?entry.objective_id:`objective-${i+1}`;
    items.push({id,name,state:objectiveState(entry.state)});
  }
  return items;
}

export function reportKind(value:unknown):MissionReportKind{
  return value==='intel'||value==='briefing'?'intel'===value?'intel':'briefing':'message';
}

export function snapshotReports(snapshot?:Row):MissionReportItem[]{
  const list=snapshot?.mission_reports;
  if(!Array.isArray(list))return [];
  const items:MissionReportItem[]=[];
  for(const r of list){
    if(!r||typeof r!=='object')continue;
    const text=joined(r.text_chunks)??(typeof r.text==='string'?stripRichText(r.text):'');
    if(!text)continue;
    items.push({
      kind:reportKind(r.kind),
      ...(typeof r.time==='string'&&r.time.trim()?{time:r.time.trim()}:{}),
      text,
      ...(r.truncated===true?{truncated:true}:{}),
      ...(Number.isFinite(snapshot?.simulation_s)?{simulation_s:snapshot!.simulation_s as number}:{}),
    });
  }
  return items;
}
