import type {Row} from './replay.ts';

export type DeckGroup={name:string;loadout:string;count:number;phase:string;launchAllowed?:boolean;groundCrew?:number;prepSeconds?:number};
export type UnitInventory={
  weapons?:{label:string;rounds?:number;rangeNmi?:number}[];
  aircraft?:{name:string;count:number;loadouts:string[]}[];
  deck?:{pending:number;launchTasks:number;recovering:boolean;inoperable?:boolean;groups:DeckGroup[]};
};

/** Project only the selected player's unit, not entire inventories on every map marker. */
export function unitInventory(snapshot:Row,id:string):UnitInventory|undefined{
  const u=snapshot.own_units?.find((unit:Row)=>unit.actor_id===id);if(!u)return;
  const w=u.surface_weapons,t=u.tactical_state,d=t?.flight_deck;
  const weapons=w?.known===true&&Array.isArray(w.entries)?w.entries.map((entry:Row)=>({label:entry.label||entry.weapon_type||'Unnamed weapon',rounds:entry.available_rounds,
    ...(Number.isFinite(entry.reference_range_nmi)?{rangeNmi:entry.reference_range_nmi}:{})})) : undefined;
  const aircraft=Array.isArray(t?.aircraft)?t.aircraft.map((a:Row)=>({name:a.name,count:a.count,
    loadouts:(a.loadouts??[]).filter((l:Row)=>l.available!==false).map((l:Row)=>l.name).filter(Boolean)})):undefined;
  const deck=d&&{pending:d.pending_count,launchTasks:d.launch_task_count,recovering:d.landing_in_progress,
    ...(d.inoperable===true?{inoperable:true}:{}),
    groups:(d.pending_groups??[]).map((g:Row)=>({name:g.name,loadout:g.loadout_name,count:g.count,phase:g.phase,
      ...(typeof g.launch_allowed==='boolean'?{launchAllowed:g.launch_allowed}:{}),
      ...(Number.isFinite(g.ground_crew)?{groundCrew:g.ground_crew}:{}),
      ...(Number.isFinite(g.eta_s)?{prepSeconds:g.eta_s}:{})}))};
  if(weapons||aircraft||deck)return {weapons,aircraft,deck};
}
