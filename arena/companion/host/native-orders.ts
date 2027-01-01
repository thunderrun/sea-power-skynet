import {lit,num,obj,opt,type Static} from '@earendil-works/pi-schema';
import {missingTrackPointReason,reportedContactPoint} from './contacts.ts';
import {isTrackTarget,missingPointReason,resolvePoint,targetRef,type Point} from './point-ref.ts';
import {reportedId} from './tool-inputs.ts';
import type {Row} from '../shared/replay.ts';

const track=reportedId('Track ID with a current position_estimate. Check native_engagements before adding an engagement.');
const weapon=reportedId('Fitted weapon_id from this unit’s weapons.');
const rounds=opt(num({minimum:1,maximum:32,multipleOf:1,description:'Defaults to 1. Ignored for continuous gun engagements (use cease_fire or a new target to stop guns).'}));
export const weaponActions=[
  obj({op:lit('attack_track',{description:'Let Sea Power choose the weapon (single default shot; use engage or plan attack with explicit rounds for multi-missile salvos).'}),track_id:track}),
  obj({op:lit('engage',{description:'Engage target with the selected weapon. Prefer target: {"track_id":"..."} for any positioned track; use coordinates, contact_estimate, or area_center only for area/point attacks with an accepts_point: true weapon (avoid area_center when a specific track fix exists).'}),target:targetRef,weapon_id:weapon,rounds}),
  obj({op:lit('deploy_store',{description:'Release one fitted Chaff, Noisemaker, or airborne Sonobuoy.'}),weapon_id:weapon}),
] as const;
export type NativeOrder=Static<typeof weaponActions[number]>&{actor_id:string};
export type StoreBody={kind:5;rounds:number;weapon_id?:string;track_id?:string;waypoints?:[Point]};

export function storeReport(unit:Row){
  const inv=unit.surface_weapons;
  if(!inv&&!unit.engage_contact)return {};
  const weapons=inv?.known?Object.fromEntries(inv.entries.map((w:Row)=>{
    const {weapon_id,...rest}=w;
    return [weapon_id,{...rest,
      ...(rest.reference_range_nmi!==undefined?{reference_range_nmi:round1(rest.reference_range_nmi)}:{}),
      ...(rest.reference_aa_range_nmi!==undefined?{reference_aa_range_nmi:round1(rest.reference_aa_range_nmi)}:{})}];
  })):null;
  return {engage_contact:unit.engage_contact??null,
    weapons,remaining_request_budget:inv?.remaining_request_budget??null};
}
const round1=(v?:number)=>typeof v==='number'&&Number.isFinite(v)?Math.round(v*10)/10:v;
const round4=(v?:number)=>typeof v==='number'&&Number.isFinite(v)?Math.round(v*1e4)/1e4:v;
const roundInt=(v?:number)=>typeof v==='number'&&Number.isFinite(v)?Math.round(v):v;
function projectWeaponInFlight(w:Row,i:number){
  const {shot_id,...rest}=w;
  return [typeof shot_id==='string'&&shot_id?shot_id:String(i),{...rest,
    ...(rest.position?{position:{latitude_deg:round4(rest.position.latitude_deg),longitude_deg:round4(rest.position.longitude_deg)}}:{}),
    ...(rest.heading_deg!==undefined?{heading_deg:roundInt(rest.heading_deg)}:{}),
    ...(rest.height_m!==undefined?{height_m:round1(rest.height_m)}:{})}];
}
export function storeObservations(s:Row,actors?:readonly string[],maxEvents?:number){
  const list=s.own_weapons_in_flight?.filter((e:Row)=>!actors||actors.includes(e.launcher_id));
  const inFlight=list?Object.fromEntries(list.map(projectWeaponInFlight)):null;
  const rawEvents=s.battlefield_events?.filter((e:Row)=>(e.shot_id||e.kind==='sonobuoy_deployed')&&(!actors||actors.includes(e.launcher_id)||actors.includes(e.actor_id)));
  const sliced=rawEvents&&maxEvents!==undefined?rawEvents.slice(-maxEvents):rawEvents;
  const recentStoreEvents=sliced?sliced.map((e:Row)=>e.simulation_s!==undefined?{...e,simulation_s:round1(e.simulation_s)}:e):null;
  return {own_weapons_in_flight:inFlight,recent_store_events:recentStoreEvents};
}

export function storeCommand(s:Row,o:NativeOrder):StoreBody{
  const unit=s.own_units.find((u:Row)=>u.actor_id===o.actor_id);if(!unit)throw Error('Unit not currently owned');
  const inv=unit.surface_weapons;
  if(unit.engage_contact?.availability!==2||!inv?.known||inv.remaining_request_budget<=0)throw Error('Native request unavailable for this unit');
  if(o.op==='attack_track'){
    if(!reportedContactPoint(s.contacts.find((c:Row)=>c.track_id===o.track_id)))throw Error(missingTrackPointReason(s,o.track_id,'attack_track'));
    return {kind:5,track_id:o.track_id,rounds:1};
  }
  const item=inv.entries.find((w:Row)=>w.weapon_id===o.weapon_id),count='rounds' in o&&o.rounds!==undefined?o.rounds:1,air=unit.kind===3||unit.kind===4;
  if(!item)throw Error(`Weapon ${o.weapon_id} is not in this unit’s fitted weapons.`);
  const label=item.label?`${item.label} (${o.weapon_id})`:o.weapon_id;
  if(item.gun_window_sim_s&&count!==1)throw Error(`${label} is a continuous gun mount; omit rounds or pass rounds: 1.`);
  const needed=item.weapon_type==='Projectile'&&!item.gun_window_sim_s?1:count;
  const remaining=typeof item.available_rounds==='number'&&Number.isFinite(item.available_rounds)?item.available_rounds:undefined;
  if(o.op==='deploy_store'){
    if(!(item.weapon_type==='Chaff'||item.weapon_type==='Noisemaker'||(air&&item.weapon_type==='Sonobuoy')))throw Error('No untargeted release for this store');
    if(!(remaining!==undefined&&remaining>0))throw Error(`${label} has 0 rounds remaining.`);
    if(item.weapon_type==='Chaff'&&item.ready_to_launch===false)throw Error(`${label} mount is currently reloading.`);
    return {kind:5,weapon_id:o.weapon_id,rounds:1};
  }
  if(remaining!==undefined&&remaining<=0)throw Error(`${label} has 0 rounds remaining; choose another fitted weapon with available_rounds > 0.`);
  if(air&&!(remaining!==undefined&&remaining>=needed))
    throw Error(`${label} only has ${remaining??0} round${remaining===1?'':'s'} remaining (requested ${needed}).`);
  if(item.ready_to_launch===false)throw Error(`${label} mount is inoperable or offline.`);
  const target=o.target;
  if(isTrackTarget(target)){
    if(!reportedContactPoint(s.contacts.find((c:Row)=>c.track_id===target.track_id)))throw Error(missingTrackPointReason(s,target.track_id,'engage'));
    return {kind:5,weapon_id:o.weapon_id,rounds:count,track_id:target.track_id};
  }
  if(!item.accepts_point)throw Error(`${item.label??o.weapon_id} (${o.weapon_id}) does not accept a point target (accepts_point: false); use target: {"track_id":"..."} against a positioned track, or choose a weapon with accepts_point: true.`);
  const p=resolvePoint(s,target);if(!p)throw Error(missingPointReason(s,target,'engage'));
  return {kind:5,weapon_id:o.weapon_id,rounds:count,waypoints:[p]};
}
