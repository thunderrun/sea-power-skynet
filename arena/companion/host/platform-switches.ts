import type {Row} from '../shared/replay.ts';

export const canJam=(unit:Row)=>unit.platform_controls?.can_jam===true;
export function activeJammingReport(unit:Row){
  const pc=unit.platform_controls;
  if(pc?.jamming_active===true){
    return {active_jamming:{active:true as const,
      ...(Array.isArray(pc.jamming_track_ids)&&pc.jamming_track_ids.length?{track_ids:pc.jamming_track_ids}:{}),
      ...(pc.jamming_point===true?{point:true as const}:{})}};
  }
  return canJam(unit)?{active_jamming:null}:{};
}

export const emconStates=['on','off'] as const;
export type EmconState=typeof emconStates[number];
export const snorkelActions=['raise','lower'] as const;
export type SnorkelAction=typeof snorkelActions[number];

function fittedSwitch<T extends string>(unit:Row,id:string,actions:readonly T[]){
  const row=unit.platform_controls?.settings?.find((s:Row)=>s.setting_id===id);
  return {choices:actions.filter(v=>!row?.covered_by_sensor_group&&row?.choices?.includes(v)),observed:row?.value??null};
}
export function emconReport(unit:Row){
  const {choices,observed}=fittedSwitch(unit,'emcon',emconStates);
  return {can_set_emcon:choices.length>0,emcon_choices:choices,observed_emcon:observed};
}
export function snorkelReport(unit:Row):{snorkel_choices?:SnorkelAction[];observed_snorkel?:string|null;snorkel_max_depth_ft?:number;snorkel_max_speed_knots?:number}{
  const row=unit.platform_controls?.settings?.find((s:Row)=>s.setting_id==='snorkel');
  if(unit.kind!==2&&!row)return {};
  const {choices,observed}=fittedSwitch(unit,'snorkel',snorkelActions);
  return {snorkel_choices:choices,observed_snorkel:observed,
    ...(row?.maximum_depth_ft!=null?{snorkel_max_depth_ft:row.maximum_depth_ft}:{}),
    ...(row?.maximum_deploy_knots!=null?{snorkel_max_speed_knots:row.maximum_deploy_knots}:{})};
}
