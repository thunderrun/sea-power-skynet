import type {Row} from '../shared/replay.ts';

/** The native advertised action already checks airborne state and the assigned deck/virtual point. */
export function canReturnToBase(unit:Row){
  return (unit.kind===3||unit.kind===4)&&unit.tactical_state?.native_actions?.includes('return_to_base')===true;
}
export function canCancelRtb(unit:Row){
  return (unit.kind===3||unit.kind===4)&&unit.tactical_state?.native_actions?.includes('cancel_rtb')===true;
}
export function landingReports(snapshot:Row,actors?:readonly string[]){
  return (snapshot.battlefield_events??[]).filter((e:Row)=>e.kind==='own_aircraft_landed'&&typeof e.actor_id==='string'&&(!actors||actors.includes(e.actor_id)))
    .map((e:Row)=>({actor_id:e.actor_id,simulation_s:typeof e.simulation_s==='number'?Math.round(e.simulation_s*10)/10:e.simulation_s,sequence:e.sequence}));
}
