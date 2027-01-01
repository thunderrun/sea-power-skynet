import {arr,bool,lit,num,obj,oneOf,opt,union,type Static,type StaticObject} from '@earendil-works/pi-schema';
import {isTrackTarget,missingPointReason,pointRef,resolvePoint,targetRef,type Point} from './point-ref.ts';
import {missingTrackPointReason,reportedContactPoint} from './contacts.ts';
import {movementScope,wireMovementScope} from './formation.ts';
import {sonobuoyDropPoints} from './sonobuoy.ts';
import {reportedId,unitArgs} from './tool-inputs.ts';
import type {Row} from '../shared/replay.ts';

const tankerId=reportedId('Actor id of a compatible owned airborne tanker with can_tanker.');
const baseActorId=reportedId('Optional alternate operational friendly carrier or airfield actor_id. Defaults to home base.');
const weaponId=reportedId('Fitted weapon_id from this unit’s weapons.');
const subDepthBands=['surface','periscope','shallow','above_layer','below_layer','deep','very_deep'] as const;
const salvo={weapon_id:weaponId,rounds:opt(num({minimum:1,maximum:32,multipleOf:1,description:'Defaults to 1.'})),
  salvo:opt(oneOf(['per_launcher','total'],{description:'Defaults to per_launcher (each aircraft in a formation fires rounds). Use total to cap rounds across the formation.'}))};
const attack=obj({target:targetRef,...salvo},
  {description:'On arrival at leg.point (the launch position), fire weapon_id at required attack.target. Prefer {"track_id":"..."} for any positioned track; use coordinates, contact_estimate, or area_center only for area/point drops with an accepts_point: true weapon (separate from leg.point). Formation attacks require a non-local control mode.'});
const returnToBase=lit('return_to_base',{description:'Start stock recovery (defaults to home base, or pass base_actor_id for an alternate friendly deck/airfield). Stock RTB clears waypoints, sets Weapons Hold (player) / Tight (opponent), and keeps current speed and altitude (including combat afterburner); pass speed: "cruise" to reset fixed-wing throttle to cruise, or use plan with speed/altitude and finish: "return_to_base". New routes are blocked during recovery.'});
const rtbSpeed=oneOf(['cruise'] as const,{description:'Optional: reset fixed-wing throttle to cruise on RTB instead of keeping current speed.'});
const returnToStation=lit('return_to_station',{description:'Return an eligible formation follower to its assigned station.'});
const refuel=lit('refuel',{description:'Provide tanker_id before BingoFuel.'});
const waypoint=obj({
  point:pointRef,
  speed:opt(oneOf(['stop','slow','half','standard','full','flank','reverse'],{description:'Applied at leg start while transiting to point.'})),
  altitude_ft:opt(num({minimum:0,maximum:100000,description:'Aircraft altitude in feet, applied at leg start.'})),
  vertical:opt(oneOf(subDepthBands,{description:'Submarine depth band only, applied at leg start; use altitude_ft for aircraft.'})),
  emcon:opt(bool({description:'On arrival at point: true silences sensors (and retracts towed/dipping sonar); false does nothing.'})),
  air_radar:opt(bool({description:'Applied on arrival at point.'})),
  surface_radar:opt(bool({description:'Applied on arrival at point.'})),
  active_sonar:opt(bool({description:'Applied on arrival at point.'})),
  towed_sonar:opt(bool({description:'Deploy (true) or retract (false) fitted towed/dipping sonar on arrival at point.'})),
  towed_duration_s:opt(num({exclusiveMinimum:0,maximum:86400,description:'Optional duration in seconds when towed_sonar is true.'})),
  posture:opt(oneOf(['hold','tight','free'],{description:'On arrival at point: stock posture only; preserves the unit’s surface auto-attack override.'})),
  attack:opt(attack),
  finish:opt(oneOf(['return_to_base','refuel'],{description:'Final-leg arrival order: return_to_base starts recovery (blocks new routes); refuel requires tanker_id before BingoFuel.'})),
  tanker_id:opt(tankerId),
  wake_on_arrival:opt(bool({description:'Wake you on arrival at this intermediate waypoint (final legs and waypoints with arrival actions already wake).'})),
},{description:'Navigation leg: fly to point (for an attack leg, place leg.point at the launch position, not the target—put the target in attack.target).'});
const line=obj({sonobuoy_line:obj({start:pointRef,end:pointRef,weapon_id:weaponId,spacing_nmi:oneOf([1,2,4,5,8,10])},
  {description:'Unit-scope aircraft with sonobuoy_line option; approach and each drop count toward the 8-leg limit.'})});
const dipLine=obj({dip_sonar_line:obj({start:pointRef,end:pointRef,
  spacing_nmi:opt(oneOf([1,2,4,5,8,10],{description:'Spacing between dip stations in nmi. Defaults to 4.'})),
  duration_s:opt(num({exclusiveMinimum:0,maximum:3600,description:'Listening time per dip station in seconds. Defaults to 120.'}))},
  {description:'Unit-scope dipping-sonar helicopter with dip_sonar_line option; start and each spaced dip station count toward the 8-leg limit.'})});
const leg=union([waypoint,line,dipLine]);
export const waypointToolArgs=obj({...unitArgs,
  keep_active_leg:opt(bool({description:'Revise only the unstarted legs of an existing commander route. Keep its active leg, or pass legs: [] to clear just its unstarted legs.'})),
  legs:arr(leg,{maxItems:8,description:'Replaces the unit’s user-order queue unless keep_active_leg: true. During ship flight operations, waypoints queue while the deck retains steering.'}),
  loop:opt(bool({description:'Repeat 2–8 navigation legs (no attack, finish, sonobuoy_line, or dip_sonar_line).'}))});
export const movementActions=[
  obj({op:returnToBase,base_actor_id:opt(baseActorId),speed:opt(rtbSpeed)}),
  obj({op:returnToStation}),
  obj({op:lit('cancel_rtb',{description:'Clear en-route recovery before rerouting or engaging. Reported via can_cancel_rtb only while recovering (false means BingoFuel/final cannot cancel); if not recovering (e.g., Loitering after home-base loss), route directly with plan. The home-bound waypoint and RTB weapons posture remain active until replaced with plan and set_doctrine.'})}),
  obj({op:refuel,tanker_id:tankerId}),
  obj({op:lit('release_route',{description:'Cancel the unit’s current owned commander route.'})}),
];
type WaypointToolInput=Static<typeof waypointToolArgs>;
type WireTarget={track_id:string;point?:never}|{point:Point;track_id?:never};
type WaypointLeg=Static<typeof waypoint>;
type RoutePlan=WaypointToolInput;
type WireAttack=StaticObject<typeof salvo>&WireTarget;
type ResolvedLeg=Omit<WaypointLeg,'point'|'attack'|'wake_on_arrival'>&{point:Point;attack?:WireAttack};
export type NativeRouteBody={kind:1;navigation_policy:1;route_legs:ResolvedLeg[];route_loop?:true;replace_active_leg?:true;movement_scope?:1;formation_roster?:string[];target_task_id?:string};

export function validatePlanInput(a:WaypointToolInput):asserts a is RoutePlan{
  if(!a.keep_active_leg&&a.legs.length===0)throw Error('Provide at least one leg, or supply keep_active_leg: true with legs: [] to clear unstarted legs');
  if(a.loop&&a.legs.length<2)throw Error('loop: true requires at least two navigation legs');
  for(const [i,entry] of a.legs.entries()){
    const n=i+1;
    if('sonobuoy_line' in entry||'dip_sonar_line' in entry){
      if(a.loop)throw Error(`Leg ${n}: loop: true only allows navigation legs (no sonobuoy_line or dip_sonar_line)`);
      continue;
    }
    if(entry.attack&&!entry.attack.target)
      throw Error(`Leg ${n}: attack.target is required inside attack (leg.point is only the launch position). Example: attack: {"target":{"track_id":"track-1"},"weapon_id":"..."}`);
    if(entry.vertical!==undefined&&entry.altitude_ft!==undefined)
      throw Error(`Leg ${n}: specify at most one of altitude_ft (aircraft) or vertical (submarine depth band)`);
    if(entry.towed_duration_s!==undefined&&entry.towed_sonar!==true)
      throw Error(`Leg ${n}: towed_duration_s requires towed_sonar: true`);
    if(entry.finish==='refuel'&&!entry.tanker_id)throw Error(`Leg ${n}: finish: refuel requires tanker_id`);
    if(entry.finish!=='refuel'&&entry.tanker_id!==undefined)throw Error(`Leg ${n}: tanker_id is only allowed when finish is refuel`);
    if(a.loop&&(entry.attack!==undefined||entry.finish!==undefined||entry.wake_on_arrival===true))
      throw Error(`Leg ${n}: loop: true only allows navigation legs (no attack, finish, or wake_on_arrival)`);
  }
}

export const canOrderRefuel=(unit:Row)=>unit.tactical_state?.native_actions?.includes('refuel')===true;
export const canEvade=(unit:Row)=>unit.kind===2&&unit.tactical_state?.native_actions?.includes('evade')===true;

export function nativeWaypointOptions(unit:Row,report:Row){
  const air=unit.kind===3||unit.kind===4,sub=unit.kind===2;
  const sensors=Array.isArray(unit.native_waypoint_sensors)&&unit.native_waypoint_sensors.length?unit.native_waypoint_sensors:null;
  const weapons=report.weapons?Object.values(report.weapons as Record<string,Row>):[];
  const hasDipSonar=unit.kind===4&&report.navigation_scope==='unit'&&Array.isArray(sensors)&&sensors.includes('towed_sonar')&&
    Object.values((report.towed_arrays??{}) as Record<string,Row>).some(t=>t.choices?.includes('deploy'));
  return {speed:true,
    ...(sub?{vertical:[...subDepthBands]}:{}),
    ...(air?{altitude_ft:true}:{}),
    ...(sensors?{sensors}:{}),
    ...(report.can_set_doctrine?{posture:true}:{}),
    ...(weapons.length>0?{explicit_weapon:true}:{}),
    ...(air&&report.navigation_scope==='unit'&&weapons.some(w=>w.weapon_type==='Sonobuoy'&&w.available_rounds>0)?{sonobuoy_line:true}:{}),
    ...(hasDipSonar?{dip_sonar_line:true}:{}),
    ...(report.can_return_to_base?{return_to_base:true}:{})};
}

export function routeCommand(s:Row,a:RoutePlan,roster?:string[]):NativeRouteBody{
  const unit=s.own_units.find((u:Row)=>u.actor_id===a.actor_id);if(!unit)throw Error('Unit not currently owned');
  const effectiveScope=movementScope(unit)??undefined;
  const existing=unit.owned_tasks?.find((t:Row)=>t.kind===1)?.task_id as string|undefined;
  let routeId:string|undefined,replaceActive=false;
  if(a.keep_active_leg){
    if(!existing)throw Error('Unit has no active commander route to keep');
    routeId=existing;
  }else{
    if(!a.legs.length)throw Error('Provide legs, or keep_active_leg: true with legs: [] to clear future legs');
    if(existing){routeId=existing;replaceActive=true;}
  }
  if(a.loop&&(a.legs.length<2||a.legs.some(l=>!('point' in l)||l.attack||l.finish||l.wake_on_arrival)))throw Error('A loop needs at least two navigation legs, with no attack, terminal order, or wake_on_arrival');
  const fix=(ref:Parameters<typeof resolvePoint>[1],context='Waypoint')=>{const p=resolvePoint(s,ref);if(!p)throw Error(missingPointReason(s,ref,context));return p;};
  const track=(id:string)=>{if(!reportedContactPoint(s.contacts.find((c:Row)=>c.track_id===id)))throw Error(missingTrackPointReason(s,id,'plan attack'));};
  const fitted=(id:string)=>unit.surface_weapons?.entries?.find((w:Row)=>w.weapon_id===id);
  const expanded:WaypointLeg[]=[];
  for(const entry of a.legs){
    if('sonobuoy_line' in entry){
      const {start,end,weapon_id,spacing_nmi}=entry.sonobuoy_line;
      if(![3,4].includes(unit.kind)||effectiveScope==='formation'||movementScope(unit)!=='unit'||fitted(weapon_id)?.weapon_type!=='Sonobuoy')
        throw Error('A sonobuoy line requires a fitted buoy on an eligible unit-scope aircraft');
      const from=fix(start),drops=sonobuoyDropPoints(from,fix(end),spacing_nmi,8-expanded.length-1);
      expanded.push({point:from},...drops.map(point=>({point,attack:{target:point,weapon_id,rounds:1}})));
    }else if('dip_sonar_line' in entry){
      const {start,end,spacing_nmi=4,duration_s=120}=entry.dip_sonar_line;
      if(unit.kind!==4||effectiveScope==='formation'||movementScope(unit)!=='unit'||!Array.isArray(unit.native_waypoint_sensors)||!unit.native_waypoint_sensors.includes('towed_sonar'))
        throw Error('A dipping sonar line requires a dipping-sonar helicopter at unit scope');
      const from=fix(start),rest=sonobuoyDropPoints(from,fix(end),spacing_nmi,8-expanded.length-1,'Dipping sonar line');
      expanded.push(...[from,...rest].map(point=>({point,towed_sonar:true,towed_duration_s:duration_s})));
    }else expanded.push(entry);
    if(expanded.length>8)throw Error('Expanded waypoint plan exceeds eight legs');
  }
  const buoys=new Map<string,number>();
  const legs=expanded.map((leg,i):ResolvedLeg=>{
    if(i<expanded.length-1&&leg.finish)throw Error('A finish order must be on the final leg');
    if(leg.finish==='refuel'&&!leg.tanker_id)throw Error('A planned refuel requires a tanker_id');
    if(leg.finish!=='refuel'&&leg.tanker_id!==undefined)throw Error('tanker_id is only allowed when finish is refuel');
    const {attack,wake_on_arrival:_,...rest}=leg;let payload:WireAttack|undefined;
    if(rest.altitude_ft!==undefined&&![3,4].includes(unit.kind))throw Error('altitude_ft applies only to aircraft');
    if(rest.vertical!==undefined&&unit.kind!==2)throw Error('vertical applies only to submarines; use altitude_ft for aircraft');
    if(attack){
      const item=fitted(attack.weapon_id),rounds=attack.rounds??1;
      if(!item)throw Error(`Leg ${i+1}: weapon ${attack.weapon_id} is not in this unit’s fitted weapons.`);
      const label=item.label?`${item.label} (${attack.weapon_id})`:attack.weapon_id;
      if(item.weapon_type==='Sonobuoy'){
        const count=(buoys.get(attack.weapon_id)??0)+rounds;
        const rem=Number.isFinite(item.available_rounds)?item.available_rounds:0;
        if(!(count<=rem))throw Error(`Leg ${i+1}: ${label} only has ${rem} round${rem===1?'':'s'} remaining (queued ${count}).`);
        buoys.set(attack.weapon_id,count);
      }
      const {target,...salvoFields}=attack;
      if(isTrackTarget(target)){track(target.track_id);payload={...salvoFields,rounds,track_id:target.track_id};}
      else {
        if(!item.accepts_point)throw Error(`Leg ${i+1}: ${item.label??attack.weapon_id} (${attack.weapon_id}) does not accept a point target (accepts_point: false); use attack.target: {"track_id":"..."} against a positioned track, or choose a weapon with accepts_point: true.`);
        payload={...salvoFields,rounds,point:fix(target,'plan attack')};
      }
    }
    return {...rest,point:fix(leg.point),...(payload?{attack:payload}:{})};
  });
  return {kind:1,navigation_policy:1,route_legs:legs,...(a.loop?{route_loop:true as const}:{}),...(replaceActive?{replace_active_leg:true as const}:{}),...wireMovementScope(effectiveScope),
    ...(roster?{formation_roster:roster}:{}),...(routeId?{target_task_id:routeId}:{})};
}

export function plannedRouteLegs(s:Row,a:RoutePlan):{point:Point;wake:boolean}[]{
  const legs:{point:Point;wake:boolean}[]=[];
  for(const entry of a.legs){
    if('sonobuoy_line' in entry){
      const from=resolvePoint(s,entry.sonobuoy_line.start),to=resolvePoint(s,entry.sonobuoy_line.end);
      if(!from||!to)continue;
      const drops=sonobuoyDropPoints(from,to,entry.sonobuoy_line.spacing_nmi,8-legs.length-1);
      legs.push({point:from,wake:false},...drops.map(point=>({point,wake:false})));
    }else if('dip_sonar_line' in entry){
      const from=resolvePoint(s,entry.dip_sonar_line.start),to=resolvePoint(s,entry.dip_sonar_line.end);
      if(!from||!to)continue;
      const rest=sonobuoyDropPoints(from,to,entry.dip_sonar_line.spacing_nmi??4,8-legs.length-1,'Dipping sonar line');
      legs.push(...[from,...rest].map(point=>({point,wake:false})));
    }else{
      const p=resolvePoint(s,entry.point);
      if(p)legs.push({point:p,wake:entry.wake_on_arrival===true&&!entry.attack});
    }
  }
  return legs;
}
