import type {Row} from '../shared/replay.ts';

export function canSetSilentRunning(unit:Row):boolean{
  return unit.kind===2&&unit.tactical_state?.native_actions?.includes('silent_running')===true;
}

export function silentRunningReport(unit:Row){
  return unit.kind===2?{can_set_silent_running:canSetSilentRunning(unit),observed_silent_running:unit.tactical_state?.silent_running??null}:{};
}
