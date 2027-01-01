import type {Row} from '../shared/replay.ts';

export const arrayActions=['deploy','retract'] as const;
export type ArrayAction=typeof arrayActions[number];
export const towedSearchDepths=['above_layer','below_layer'] as const;
export type TowedSearchDepth=typeof towedSearchDepths[number];
export type TowedArrayValue=ArrayAction|`deploy_${TowedSearchDepth}`;
export type DeviceId=`sensor-${number}`|`sensor-tow-${number}`;
export type TowedDepthId=`depth-${DeviceId}`;
export type DecoyDeviceId=`decoy-tow-${number}`;

export function isDeviceId(id:string):id is DeviceId{return /^sensor-(?:tow-)?\d+$/.test(id);}
export function isTowedDepthId(id:string):id is TowedDepthId{return /^depth-sensor-(?:tow-)?\d+$/.test(id);}
export function isDecoyDeviceId(id:string):id is DecoyDeviceId{return /^decoy-tow-\d+$/.test(id);}

// Native deployable rows carry physical state in value and device power in powered.
export function isTowedArray(s:Row){
  return isDeviceId(s.setting_id)&&(s.powered!=null||arrayActions.some(v=>s.choices.includes(v)));
}
export function isTowedDecoy(s:Row){
  return isDecoyDeviceId(s.setting_id)&&(s.powered!=null||arrayActions.some(v=>s.choices.includes(v)));
}
function projectTowedEntry(s:Row,depthRow?:Row){
  return {label:s.label,observed_deployment:s.value,powered:s.powered??null,minimum_deploy_knots:s.minimum_deploy_knots??null,
    maximum_deploy_knots:s.maximum_deploy_knots??null,choices:arrayActions.filter(v=>s.choices.includes(v)),
    ...(depthRow?{observed_search_depth:depthRow.value,search_depth_choices:towedSearchDepths.filter(v=>depthRow.choices.includes(v))}:{})};
}
export function towedArrayReport(unit:Row){
  const rows:Row[]|undefined=unit.platform_controls?.settings;
  const depthBySensor=rows?new Map(rows.filter(s=>isTowedDepthId(s.setting_id)).map(s=>[s.setting_id.slice(6),s] as const)):undefined;
  return {towed_arrays:rows?Object.fromEntries(rows.filter(s=>!s.covered_by_sensor_group&&isTowedArray(s)).map(s=>[s.setting_id,projectTowedEntry(s,depthBySensor?.get(s.setting_id))])):null};
}
export function towedDecoyReport(unit:Row){
  const rows:Row[]|undefined=unit.platform_controls?.settings;
  const entries=rows?.filter(s=>!s.covered_by_sensor_group&&isTowedDecoy(s));
  return entries?.length?{towed_decoys:Object.fromEntries(entries.map(s=>[s.setting_id,projectTowedEntry(s)]))}:{};
}
