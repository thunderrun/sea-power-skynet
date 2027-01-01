import type {Row} from '../shared/replay.ts';

export type VerticalAction='set_height'|'set_depth';
export const verticalSetting={set_height:'height-preset',set_depth:'depth-preset'} as const;

/** Use this snapshot's unit-specific native action and choices, never a global preset menu. */
export function presetsFor(unit:Row,action:VerticalAction):{preset_id:string;feet?:number}[]{
  const state=unit.tactical_state;
  if(!state?.native_actions?.includes(action))return [];
  return (state.vertical_presets??[]).filter((p:Row)=>typeof p.preset_id==='string' &&
    p.preset_id.startsWith('height-')===(action==='set_height')).map((p:Row)=>
    Number.isFinite(p.feet)?{preset_id:p.preset_id,feet:Math.round(p.feet)}:{preset_id:p.preset_id});
}

function presetMap(entries:{preset_id:string;feet?:number}[]){
  return Object.fromEntries(entries.map(p=>[p.preset_id,p.feet??null]));
}

export function verticalReport(unit:Row){
  const height=presetsFor(unit,'set_height'),depth=presetsFor(unit,'set_depth');
  const metres=unit.tactical_state?.height_m;
  const measured=Number.isFinite(metres)?Math.round(metres*3.28084*10)/10:null;
  return {
    ...(unit.kind===2?{observed_depth_ft:measured===null?null:Math.max(0,-measured)}:
        unit.kind===3||unit.kind===4?{observed_altitude_ft:measured}:{}),
    ...(height.length||depth.length?{vertical_presets:{...(height.length?{set_height:presetMap(height)}:{}),...(depth.length?{set_depth:presetMap(depth)}:{})}}:{})
  };
}
