import type {Row} from './replay.ts';

const isRtbActivity=(activity:unknown)=>typeof activity==='string'&&/^(?:returntobase|returningtobase|bingofuel)$/i.test(activity.replace(/[\s_-]+/g,''));

export function isReturningToBase(unit:Row){
  return (unit.kind===3||unit.kind===4)&&(isRtbActivity(unit.platform_controls?.activity)||isRtbActivity(unit.tactical_state?.activity)||
    unit.tactical_state?.native_actions?.includes('cancel_rtb')===true);
}
