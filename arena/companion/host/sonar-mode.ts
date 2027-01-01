import type {Row} from '../shared/replay.ts';

export const activeSonarGroup='sensor-group-active-sonar';
const groupModes=['on','off'] as const,deviceModes=['active','passive'] as const;
export const sonarModes=[...groupModes,...deviceModes] as const;
export type SonarMode=typeof sonarModes[number];
export type SonarModeId=typeof activeSonarGroup|`mode-sensor-${string}`;

export function isSonarModeId(id:string):id is SonarModeId{
  return id===activeSonarGroup||/^mode-sensor-(?:tow-)?\d+$/.test(id);
}

export function sonarModeReport(unit:Row):{sonar_modes:Record<string,{label:string;observed_mode:string;choices:SonarMode[]}>|null}{
  const rows:Row[]|undefined=unit.platform_controls?.settings;
  return {sonar_modes:rows?Object.fromEntries(rows.filter(s=>!s.covered_by_sensor_group&&isSonarModeId(s.setting_id)).map(s=>{
    const modes=s.setting_id===activeSonarGroup?groupModes:deviceModes;
    return [s.setting_id,{label:s.label,observed_mode:s.value,choices:modes.filter(v=>s.choices.includes(v))}] as const;
  })):null};
}
