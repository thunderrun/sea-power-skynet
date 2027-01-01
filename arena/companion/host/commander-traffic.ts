import {formatMissionTime,readMissionClock} from '../shared/mission-clock.ts';

export type CommanderReport={session_id:string;scene_generation:number;time:string;sender:string;sender_color:number;recipient?:string;recipient_color?:number;text:string};
export type CommanderPromptScope={session_id:string;scene_generation:number;play_epoch:number};
export type CommanderPromptRejection={reason:string;new_request?:true};
export type CommanderPromptStatus=CommanderPromptScope & ({request_id?:undefined}|{request_id:string;time:string}|({request_id:string}&CommanderPromptRejection));
export const commanderPromptTextLimit=1200;
export const promptRequestId=/^([\da-f]{8}-)([\da-f]{4}-){3}[\da-f]{12}$/i;

/** Render model prose as plain text. Drop code blocks and structured payloads. */
export function commanderReportText(input:string){
  const text=input.slice(0,4096).replace(/\r\n?/g,'\n').replace(/[\p{Cc}\p{Cf}]/gu,c=>c==='\n'?'\n':c==='\t'?' ':'');
  let fence='';
  const lines:string[]=[];
  for(const raw of text.split('\n')){
    const marker=/^\s*(`{3,}|~{3,})/.exec(raw)?.[1];
    if(marker){
      if(!fence)fence=marker;
      else if(marker[0]===fence[0]&&marker.length>=fence.length&&raw.trim()===marker)fence='';
      continue;
    }
    if(fence)continue;
    const line=raw.trim().replace(/^(?:#{1,6}|>)\s+/,'').replace(/^[-*+]\s+/,'• ')
      .replace(/!?\[([^\]\n]+)\]\([^)\n]*\)/g,'$1').replace(/(\*\*|__|~~|`)(.+?)\1/g,'$2');
    if(/^(?:\{|\[|```|\(No text output\)$)|\{\s*"|<[!?/\p{L}][^>]*>/iu.test(line))return;
    lines.push(line);
  }
  const plain=lines.join('\n').replace(/\n{3,}/g,'\n\n').trim();
  if(!/\p{L}/u.test(plain))return;
  return plain.length>1200?plain.slice(0,1199).replace(/[\uD800-\uDBFF]$/,'').trimEnd()+'…':plain;
}

export function commanderReportTime(simulationSeconds:number,rawClock:unknown){
  const clock=readMissionClock(rawClock);
  return formatMissionTime(simulationSeconds,clock?'zulu':'elapsed',clock);
}
