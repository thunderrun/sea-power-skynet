import type {Row} from '../shared/replay.ts';
import {activeSonarGroup} from './sonar-mode.ts';
import {isTowedArray} from './towed-array.ts';

export const powerStates=['on','off'] as const;
export type PowerState=typeof powerStates[number];
export const radarRoles=['radar-air-search','radar-surface-search'] as const;
export type RadarRole=typeof radarRoles[number];
export const isRadarRole=(id:string):id is RadarRole=>radarRoles.some(role=>role===id);

export function isSensorPowerId(id:string):id is `sensor-${string}`{
  // The active-sonar group uses on/off for mode, not power.
  return id!==activeSonarGroup&&/^sensor-(?:group-[\w-]+|(?:tow-)?\d+)$/.test(id);
}

function powerSettings(unit:Row,accepts:(s:Row)=>boolean):Record<string,{label:string;observed_power:string;choices:PowerState[]}>|null{
  const rows:Row[]|undefined=unit.platform_controls?.settings;
  return rows?Object.fromEntries(rows.filter(s=>!s.covered_by_sensor_group&&accepts(s)).map(s=>[s.setting_id,{
    label:s.label,observed_power:s.value,choices:powerStates.filter(v=>s.choices.includes(v))}])):null;
}
export function sensorPowerReport(unit:Row){
  // Deployable devices publish their power separately from their physical state/choices.
  return {sensor_power:powerSettings(unit,s=>isSensorPowerId(s.setting_id)&&!isTowedArray(s))};
}
export function radarRoleReport(unit:Row){
  return {radar_roles:powerSettings(unit,s=>isRadarRole(s.setting_id))};
}
