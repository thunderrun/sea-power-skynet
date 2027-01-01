import {bool,lit,num,obj,opt,union,type Static} from '@earendil-works/pi-schema';
import {stripRichText} from '../shared/mission-briefing.ts';
import type {Row} from '../shared/replay.ts';
import {reportedId,unitArgs} from './tool-inputs.ts';

export const wireLaunchLimit=16;
export const flightDeckToolArgs=obj({...unitArgs,action:union([
  obj({op:lit('launch'),aircraft_id:reportedId('Aircraft ID from flight_deck.standby_aircraft.'),
    loadout_id:reportedId('Available loadout ID for the selected standby aircraft (call read_report with section: "deck" and the deck actor_id for loadout_ids and stores).'),
    count:num({minimum:1,maximum:wireLaunchLimit,multipleOf:1,description:'Launch count within the aircraft and selected loadout max_launch_count.'}),
    hold:opt(bool({description:'Prepare now and hold for authorize_launch when ready. Defaults to false (launch when ready).'}))}),
  obj({op:lit('authorize_launch'),launch_id:reportedId('Exact ready launch_id from flight_deck.pending_groups.')}),
  obj({op:lit('cancel_launch',{description:'Cancel aircraft still waiting to spawn using an exact launch_id from flight_deck.owned_pending.'}),
    launch_id:reportedId('Exact cancellable launch_id from flight_deck.owned_pending.')}),
  obj({op:lit('force_recover',{description:'Abort and Force Recover a grounded launch aircraft back into standby. Use only when a grounded aircraft stays stuck and blocks the deck across checks, not during normal taxi.'}),
    aircraft_actor_id:reportedId('Grounded aircraft ID from flight_deck.force_recoverable_aircraft (Sea Power lists every taxiing launch aircraft as eligible until takeoff roll).')}),
])});
export function validateFlightDeckInput(_a:Static<typeof flightDeckToolArgs>){}
export function checkStandbySelection(unit:Row,aircraftId:string,loadoutId:string,count:number){
  const state=unit.tactical_state;
  if(state?.flight_deck?.inoperable===true)throw Error('Flight deck is inoperable');
  if(state?.flight_deck?.disabled_by_mission===true)throw Error('Flight deck is disabled by mission');
  if(!state?.native_actions?.includes('launch_aircraft'))throw Error('Standby launch is not currently available on this deck');
  const stock=state.aircraft?.find((a:Row)=>a.aircraft_id===aircraftId&&a.count>0);
  const fit=stock?.loadouts?.find((l:Row)=>l.loadout_id===loadoutId&&l.available===true);
  if(!fit)throw Error('Aircraft or loadout unavailable in this deck’s standby inventory');
  if(!Number.isInteger(count)||count<1||count>wireLaunchLimit||!(count<=stock.count&&count<=stock.max_launch_count))
    throw Error('Count exceeds available stock or launch group limits, or is not a positive integer');
  if(typeof fit.max_launch_count==='number'&&count>fit.max_launch_count)
    throw Error(`Count exceeds available stores for ${fit.name??loadoutId} (max ${fit.max_launch_count})`);
}

export function pendingGroupOnDeck(unit:Row,launchId:string):Row|undefined {
  return unit.tactical_state?.flight_deck?.pending_groups?.find((g:Row)=>g.launch_id===launchId);
}
export function ownedPendingOnDeck(unit:Row,launchId:string):Row|undefined {
  return unit.tactical_state?.flight_deck?.owned_pending?.find((request:Row)=>request.launch_id===launchId);
}
export function readyOnDeck(unit:Row,launchId:string):boolean {
  const group=pendingGroupOnDeck(unit,launchId);
  return unit.tactical_state?.native_actions?.includes('launch_prepared_aircraft')===true &&
    group?.phase==='ready'&&group.launch_allowed===false;
}
export function cancellableOnDeck(unit:Row,launchId:string):boolean {
  const request=ownedPendingOnDeck(unit,launchId);
  return unit.tactical_state?.native_actions?.includes('cancel_launch')===true &&
    request?.cancel_requested===false;
}
export function forceRecoverableOnDeck(unit:Row,aircraftId:string):boolean {
  const aircraft=unit.tactical_state?.flight_deck?.force_recoverable_aircraft;
  return Array.isArray(aircraft)&&aircraft.includes(aircraftId);
}
export type DeckReportMode='full'|'compact'|'summary';
export function deckReport(unit:Row,includeStores=false,mode:DeckReportMode|boolean='full'):{flight_deck?:Row}{
  const deckMode:DeckReportMode=mode===true?'summary':mode===false?'full':mode;
  const deck=unit.tactical_state?.flight_deck;if(!deck)return {};
  const flags={...(deck.inoperable===true?{inoperable:true}:{}),...(deck.disabled_by_mission===true?{disabled_by_mission:true}:{}),...(deck.launches_disabled===true?{launches_disabled:true}:{})};
  if(deckMode==='summary'){
    const stock=unit.tactical_state.aircraft?.filter((a:Row)=>a.count>0);
    const standby_counts=stock?Object.fromEntries(stock.reduce((m:Map<string,number>,a:Row)=>{
      const label=String(a.name??a.aircraft_id);m.set(label,(m.get(label)??0)+a.count);return m;
    },new Map<string,number>())):null;
    return {flight_deck:{deck_kind:deck.deck_kind??null,...flags,launch_task_count:deck.launch_task_count??null,
      landing_in_progress:deck.landing_in_progress??null,pending_group_count:deck.pending_groups?.length??0,standby_counts}};
  }
  const activeStock=unit.tactical_state.aircraft?.filter((a:Row)=>a.count>0);
  const ownedPending=deck.owned_pending?.map((p:Row)=>({launch_id:p.launch_id,aircraft_id:p.aircraft_id,loadout_id:p.loadout_id,count:p.count,cancel_requested:p.cancel_requested}))??null;
  const pendingGroups=deck.pending_groups?.map((g:Row)=>({launch_id:g.launch_id,name:g.name,count:g.count,loadout_name:g.loadout_name,phase:g.phase,launch_allowed:g.launch_allowed,
    ...(g.ground_crew!=null?{ground_crew:g.ground_crew}:{}),...(g.eta_s!=null?{eta_s:g.eta_s}:{}),
    ...(deckMode==='full'&&g.info?{info:stripRichText(g.info)}:{}),
    ...(includeStores?{stores:g.stores??null}:{})}))??null;
  if(deckMode==='compact'){
    const compactStandby=activeStock?.length?activeStock.map((a:Row)=>({aircraft_id:a.aircraft_id,name:a.name,count:a.count,
      ...(a.max_launch_count!=null?{max_launch_count:a.max_launch_count}:{})})):undefined;
    return {flight_deck:{...(deck.deck_kind!=null?{deck_kind:deck.deck_kind}:{}),...flags,
      ...(deck.launch_task_count?{launch_task_count:deck.launch_task_count}:{}),
      ...(deck.landing_in_progress===true?{landing_in_progress:true}:{}),
      ...(unit.tactical_state.native_actions?.includes('launch_prepared_aircraft')===true?{can_authorize_prepared:true}:{}),
      ...(unit.tactical_state.native_actions?.includes('launch_aircraft')===true?{can_launch_standby:true}:{}),
      ...(compactStandby?{standby_aircraft:compactStandby}:{}),
      ...(unit.tactical_state.native_actions?.includes('cancel_launch')===true?{can_cancel_pending:true}:{}),
      ...(deck.force_recoverable_aircraft?.length?{force_recoverable_aircraft:deck.force_recoverable_aircraft}:{}),
      ...(ownedPending?.length?{owned_pending:ownedPending}:{}),
      ...(pendingGroups?.length?{pending_groups:pendingGroups}:{})}};
  }
  return {flight_deck:{deck_kind:deck.deck_kind??null,...flags,launch_task_count:deck.launch_task_count??null,landing_in_progress:deck.landing_in_progress??null,
     can_authorize_prepared:unit.tactical_state.native_actions?.includes('launch_prepared_aircraft')===true,
    can_launch_standby:unit.tactical_state.native_actions?.includes('launch_aircraft')===true,
    standby_aircraft:activeStock?.map((a:Row)=>({aircraft_id:a.aircraft_id,name:a.name,count:a.count,max_launch_count:a.max_launch_count??null,
       loadouts:a.loadouts.map((fit:Row)=>({loadout_id:fit.loadout_id,name:fit.name,available:fit.available??null,
         ...(fit.max_launch_count!=null?{max_launch_count:fit.max_launch_count}:{}),
         ...(includeStores?{stores:fit.stores??null}:{})}))}))??null,
     can_cancel_pending:unit.tactical_state.native_actions?.includes('cancel_launch')===true,
     force_recoverable_aircraft:deck.force_recoverable_aircraft??null,
    owned_pending:ownedPending,
     pending_groups:pendingGroups}};
}
// Deck and aircraft identity are observed together at takeoff. There is no native pending-group ID in this event.
export function takeoffReports(snapshot:Row,actors?:readonly string[]){
  return (snapshot.battlefield_events??[]).filter((e:Row)=>e.kind==='own_aircraft_took_off'&&typeof e.actor_id==='string'&&typeof e.deck_actor_id==='string'&&
    (!actors||actors.includes(e.deck_actor_id)||actors.includes(e.actor_id)))
    .map((e:Row)=>({deck_actor_id:e.deck_actor_id,actor_id:e.actor_id,simulation_s:typeof e.simulation_s==='number'?Math.round(e.simulation_s*10)/10:e.simulation_s,sequence:e.sequence}));
}
