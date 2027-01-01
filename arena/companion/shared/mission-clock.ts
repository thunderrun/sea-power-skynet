export type ClockMode='elapsed'|'zulu'|'local';
export type MissionClock={zulu_at_zero_s:number;local_offset_hours?:number};
export type ClockChange={time:number;clock:MissionClock};
export type TimeLabel=(time:number)=>string;
export const clockName:Record<ClockMode,string>={elapsed:'Elapsed time',zulu:'Zulu time',local:'Local scenario time'};

export function readMissionClock(raw:unknown):MissionClock|undefined {
  const c=raw as MissionClock|undefined;
  if(!c||!Number.isSafeInteger(c.zulu_at_zero_s)||Math.abs(c.zulu_at_zero_s)>253402300800)return;
  const offset=c.local_offset_hours;
  return {zulu_at_zero_s:c.zulu_at_zero_s,...(Number.isInteger(offset)&&Math.abs(offset!)<=12?{local_offset_hours:offset}:{})};
}
export const sameMissionClock=(a?:MissionClock,b?:MissionClock)=>a?.zulu_at_zero_s===b?.zulu_at_zero_s&&a?.local_offset_hours===b?.local_offset_hours;

export function clockModes(clock?:MissionClock):readonly ClockMode[]{
  return clock?.local_offset_hours!==undefined?['elapsed','zulu','local']:clock?['elapsed','zulu']:['elapsed'];
}

const two=(n:number)=>String(n).padStart(2,'0');
export function simClock(t:number){
  const s=Math.floor(Math.abs(t)),h=Math.floor(s/3600),m=Math.floor(s/60)%60;
  return `${t<0?'−':''}${h?`${h}:${two(m)}`:m}:${two(s%60)}`;
}
export function formatMissionTime(t:number,mode:ClockMode,clock?:MissionClock){
  if(!Number.isFinite(t))return '—';
  if(!clock||mode==='elapsed'||mode==='local'&&clock.local_offset_hours===undefined)return simClock(t);
  const absolute=clock.zulu_at_zero_s+Math.floor(t)+(mode==='local'?clock.local_offset_hours!*3600:0);
  const s=(absolute%86400+86400)%86400;
  return `${two(Math.floor(s/3600))}:${two(Math.floor(s/60)%60)}:${two(s%60)} ${mode==='zulu'?'Z':'L'}`;
}
