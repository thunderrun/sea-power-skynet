import {lit,num,obj,oneOf,opt,union,type Static} from '@earendil-works/pi-schema';
import type {Row} from '../shared/replay.ts';
import {actorId,reportedId} from './tool-inputs.ts';

export const movementScopes=['unit','formation'] as const;
export type MovementScope=typeof movementScopes[number];

const flightPatterns=['circle','vic','echelon','line_abreast','line_astern','box'] as const;
const flightSpacings=['parade','tight','spread','loose'] as const;
const stationOffset=obj({bearing_deg:num({minimum:0,exclusiveMaximum:360}),distance_nmi:num({exclusiveMinimum:0,maximum:100}),
  bearing_frame:oneOf(['heading','chart'])});
export type FormationStationOffset=Static<typeof stationOffset>;
export type FlightPattern=typeof flightPatterns[number];
export type FlightSpacing=typeof flightSpacings[number];
export const formationToolArgs=obj({actor_id:actorId,action:union([
  obj({op:lit('inspect')}),
  obj({op:lit('change_station'),station:stationOffset}),
  obj({op:lit('reform',{description:'Address the flight leader. Supply pattern, spacing, or both from inspect; omitted field stays unchanged. Replaces follower routes.'}),pattern:opt(oneOf(flightPatterns)),spacing:opt(oneOf(flightSpacings))}),
  obj({op:lit('set_control_mode',{description:'Address the leader. local keeps orders unit-local and blocks formation weapon waypoints; follow_leader/synchronized enable formation participation.'}),mode:oneOf(['local','follow_leader','synchronized'])}),
  obj({op:oneOf(['detach','disband'],{description:'detach addresses the member leaving its formation; disband addresses the leader to dissolve it.'})}),
  obj({op:oneOf(['join','merge'],{description:'join addresses an independent unit; merge addresses the source leader to merge its whole formation into leader_id.'}),leader_id:reportedId('Actor id of the destination formation leader.')}),
])});
export function validateFormationInput(a:Static<typeof formationToolArgs>){
  if(a.action.op==='reform'&&a.action.pattern===undefined&&a.action.spacing===undefined)
    throw Error('Provide pattern or spacing (or both) for reform');
}

/** Native leaders command the formation; no unit order is ever silently widened. */
export function movementScope(unit:Row):MovementScope|null {
  switch(unit.formation_control){
    case 2:return 'formation';
    case 1:case 3:case undefined:return 'unit';
    default:return null;
  }
}
export function requireMovementScope(unit:Row,scope:MovementScope='unit'){
  const allowed=movementScope(unit);
  if(allowed===scope)return;
  if(allowed==='formation')throw Error('Native formation leader requires movement_scope: formation');
  if(scope==='formation')throw Error('Formation movement requires a current native formation leader');
  throw Error('Native movement scope unavailable for this unit');
}
export const wireMovementScope=(scope:MovementScope|undefined)=>scope==='formation'?{movement_scope:1 as const}:{};

// FormationControl is the native role, independent of Pi group membership.
export function canReturnToStation(unit:Row):boolean {
  return unit.formation_control===3 && unit.tactical_state?.native_actions?.includes('return_to_station')===true;
}

export function formationReport(unit:Row){
  const state=unit.tactical_state;
  const canReturn=canReturnToStation(unit);
  return {role:(['unknown','independent','leader','follower'] as const)[unit.formation_control]??'unknown',
    ...(state?.formation_id!=null?{id:state.formation_id}:{}),
    ...(state?.formation_mode!=null?{mode:state.formation_mode}:{}),
    ...(state?.formation_leader_id!=null?{leader_id:state.formation_leader_id}:{}),
    ...(state?.following_formation!=null?{following_formation:state.following_formation}:{}),
    ...(state?.on_station!=null?{on_station:state.on_station}:{}),
    ...(canReturn?{can_return_to_station:true}:{})};
}

// Station membership, not currently following, is the indivisible ownership unit.
export const formationKey=(u:Row):string|undefined=>u.tactical_state?.formation_id??u.tactical_state?.formation_leader_id;
export function formationMembers(s:Row,actor:string):string[]|undefined{
  const unit=s.own_units.find((u:Row)=>u.actor_id===actor),id=unit&&formationKey(unit);
  return id?s.own_units.filter((u:Row)=>formationKey(u)===id).map((u:Row)=>u.actor_id):undefined;
}

export function inspectFormation(snapshot:Row,actor:string){
  const {snapshot_sequence,simulation_s}=snapshot;
  const unit=snapshot.own_units.find((u:Row)=>u.actor_id===actor);
  if(!unit)throw Error('Use an actor from your current side report');
  const observed=formationReport(unit);
  const stamp={snapshot_sequence,simulation_s};
  if(!observed.id)return {...stamp,status:observed.role==='independent'?'not_in_formation':'formation_unavailable',actor_id:actor};
  const member=(u:Row)=>{
    const form=formationReport(u),detail=u.formation_details;
    return {actor_id:u.actor_id,name:u.identity?.display_name,role:form.role,station:detail?.station??null,
      station_height_offset_ft:detail?.station_height_offset_ft??null,following_formation:form.following_formation,
      on_station:form.on_station,can_change_station:detail?.can_change_station===true};
  };
  const header={...stamp,status:'ok',formation_id:observed.id,leader_id:observed.leader_id,control_mode:observed.mode};
  if(observed.role!=='leader')return {...header,member:member(unit)};
  const detail=unit.formation_details;
  return {...header,pattern:detail?.pattern??null,spacing_nmi:detail?.spacing_nmi??null,
    reform_choices:detail?.can_reform?{patterns:flightPatterns,spacing:flightSpacings}:null,
    members:snapshot.own_units.filter((u:Row)=>formationKey(u)===formationKey(unit)).map(member)};
}
type Roster={actors:string[];id:number};
const playerOwner=-2;
export const ownerOf=(groups:readonly Roster[],actor:string)=>groups.find(g=>g.actors.includes(actor))?.id;
export function requireWholeFormations(s:Row,groups:readonly Roster[]){
  const owners=new Map<string,number|undefined>();
  for(const unit of s.own_units){
    if(unit.tactical_state?.damage_state==='destroyed')continue;
    const key=formationKey(unit);if(!key)continue;
    const owner=unit.player_controlled===true?playerOwner:ownerOf(groups,unit.actor_id);
    if(owners.has(key)&&owners.get(key)!==owner)throw Error(`Assign or release the entire native formation (${key})`);
    owners.set(key,owner);
  }
}
export function formationConflicts(s:Row,groups:readonly Roster[]){
  const seen=new Set<string>(),split:{members:string[];owner:number|undefined}[]=[];
  for(const unit of s.own_units){
    const key=formationKey(unit);if(!key||seen.has(key))continue;seen.add(key);
    const members=formationMembers(s,unit.actor_id)!;
    if(members.some(id=>s.own_units.some((u:Row)=>u.actor_id===id&&u.player_controlled===true)))continue;
    const owners=new Set(members.map(id=>ownerOf(groups,id)));
    if(owners.size<2)continue;
    const leader=unit.tactical_state?.formation_leader_id??members.find(id=>s.own_units.some((u:Row)=>u.actor_id===id&&u.formation_control===2));
    split.push({members,owner:leader?ownerOf(groups,leader):undefined});
  }
  return split;
}
