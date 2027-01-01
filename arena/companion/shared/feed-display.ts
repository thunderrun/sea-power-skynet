import type {Row} from './replay.ts';
import {sentMessageTitle} from './chat.ts';

const actions:Record<string,string>={
  plan:'Plan waypoints',act:'Issue action',plan_waypoints:'Plan waypoints',take_action:'Issue action',
  read_player_report:'Read player report',read_player_changes:'Read player changes',contact_info:'Inspect contact',
  read_report:'Read report',read_changes:'Read changes',read_fuel_range:'Read fuel range',preview_engagement_range:'Preview engagement range',sample_terrain:'Sample terrain',
  assign_group:'Assign units',release_units:'Return units to Theater',engage_contact:'Engage contact',engage_estimate:'Engage estimated position',
  assign_task_group:'Assign task group',attack_track:'Attack track',engage:'Engage',engage_track:'Engage track',engage_point:'Engage point',
  radio_identify:'Hail contact',visual_identify:'Request visual identification',mark_contact:'Mark contact',set_unit_speed:'Set speed',
  set_speed:'Set speed',set_height:'Set altitude',set_height_preset:'Set altitude',height_preset:'Set altitude',set_depth:'Set depth',depth_preset:'Set depth',
  emcon:'Set emissions control',set_emcon:'Set emissions control',release_route:'Release route',release_owned_task:'Release task',
  jam:'Jam',jam_point:'Jam area',jam_track:'Jam contact',launch_prepared_aircraft:'Authorize prepared launch',set_doctrine:'Set doctrine',
  launch:'Launch standby aircraft',authorize_launch:'Authorize prepared launch',cancel_launch:'Cancel pending launch',
  force_recover:'Force Recover aircraft',force_recover_launch:'Force Recover aircraft',
  inspect_formation:'Inspect formation',change_station:'Change station',formation_station:'Change station',reform:'Reform flight',formation_reform:'Reform flight',
  join:'Join formation',detach:'Detach from formation',merge:'Merge formations',disband:'Disband formation',set_control_mode:'Set formation control mode',
   cease_fire:'Cease Fire',formation_cease_fire:'Formation Cease Fire',cancel_rtb:'Cancel RTB',
   control_wire_torpedo:'Control wire torpedo',
};
export function actionLabel(id:string){const key=id.replaceAll('-','_');return actions[key]??key.replaceAll('_',' ').replace(/^./,letter=>letter.toUpperCase());}

const prepareAndHold='Prepare and hold aircraft';
function toolAction(row:Row){
  const op=row.data?.requested?.op,tool=row.event==='agent_tool_refused'?row.data?.tool:row.text;
  if(tool==='evade')return evasionLabel(row.data?.requested?.state);
  if(tool==='flight_deck'&&op==='launch'&&row.data?.requested?.hold===true)return prepareAndHold;
  if(tool==='flight_deck'&&op==='cancel_launch'&&typeof row.data?.requested?.aircraft_actor_id==='string')return actionLabel('force_recover_launch');
  if(tool==='engage'||op==='engage'){
    const t=row.data?.requested?.target;
    if(t&&typeof t==='object')return actionLabel(typeof t.track_id==='string'&&!('kind' in t)?'engage_track':'engage_point');
  }
  const action=tool==='formation'&&op==='inspect'?'inspect_formation':typeof op==='string'?op:tool;
  return typeof action==='string'&&action.trim()?actionLabel(action):'Unrecorded action';
}

export function toolTitle(row:Row,actorName?:string){
  if(row.event!=='agent_tool'&&row.event!=='agent_tool_refused')return;
  const who=actorName??row.actor_name??row.data?.actor_name??(row.data?.requested?.actor_id?'Unnamed unit':row.thread);
  return sentMessageTitle(row)??`${who||'Unknown commander'} · ${toolAction(row)}`;
}

export function reviewActivity(row:Row):{title:string;context?:string;events?:Row[]}|undefined{
  if(row.event!=='agent_prompt')return;
  const sender=row.data?.sender;
  if(sender==='Recovery')return {title:'Recovery review'};
  const events=Array.isArray(row.data?.triggering_events)?row.data.triggering_events as Row[]:[];
  if(row.data?.review_kind==='idle')return {title:'Idle review',events};
  const scheduled=row.data?.review_interval_wall_s!=null||row.data?.review_interval_sim_s!=null||['Mission clock','Review clock'].includes(sender);
  if(!events.length&&!scheduled&&sender!=='Game events')return;
  return {title:scheduled?'Scheduled review':'Game events',context:events.length?`${events.length} ${events.length===1?'event':'events'}`:undefined,events};
}

export type ActivityCount={label:string;count:number;orderKey?:string};
export function activityCounts(row:Row):ActivityCount[]|undefined{
  if(row.event==='agent_tool'&&row.text!=='send_message')return [{label:toolAction(row),count:1}];
  if(row.event==='agent_tool_refused')return [{label:`${toolAction(row)} (refused)`,count:1}];
  const review=reviewActivity(row);
  if(!review)return;
  const events=review.events?.length??0;
  if(review.title==='Game events')return [{label:review.title,count:events||1}];
  return [{label:review.title,count:1},...(events?[{label:'Game events',count:events}]:[])];
}

function evasionLabel(state:unknown){return state==='stop'?'Stop torpedo evasion':'Evade torpedo';}
export function orderAction(c:Row){
  const setting=typeof c.setting_id==='string'?c.setting_id:undefined;
  if(setting==='launch-aircraft'&&c.setting_value==='hold')return prepareAndHold;
  if(setting==='evade')return evasionLabel(c.setting_value);
  return c.kind===1?(c.route_loop?'Loop waypoints':Array.isArray(c.route_legs)?'Plan waypoints':c.relative_waypoint?'Set relative waypoint':'Set waypoint'):
    c.kind===2?'Set speed':c.kind===3?'Release task':c.kind===4?c.track_id?'Engage estimated position':'Engage point':
      c.kind===5?contactOrderLabel(c):c.kind===6?'Hail contact':setting?/^decoy-tow-\d+$/.test(setting)?'Set towed decoy':/^depth-sensor-(?:tow-)?\d+$/.test(setting)?'Set towed sonar depth':actionLabel(setting):'Native order';
}

export function orderTitle(c:Row,actorName?:string){return `${actorName??'Unnamed unit'} · ${orderAction(c)}`;}

function contactOrderLabel(c:Row){
  if(c.track_id)return actionLabel(c.weapon_id?'engage_track':'attack_track');
  if(c.waypoints?.length)return actionLabel('engage_point');
  return c.weapon_id?actionLabel('deploy_store'):'Engagement order';
}

export function orderSummary(c:Row,contactName?:(id:string)=>string|undefined){
  const target=typeof c.track_id==='string'?(contactName?.(c.track_id)??`Contact ${c.track_id.replace(/^track-/,'')}`):undefined;
  const count=Array.isArray(c.route_legs)?c.route_legs.length:Array.isArray(c.waypoints)?c.waypoints.length:0;
  return [target,Number.isFinite(c.speed_knots)?`${c.speed_knots} kt`:undefined,
    c.kind===1&&count?`${count} ${count===1?'waypoint':'waypoints'}`:undefined,c.movement_scope===1?'Formation':undefined].filter(Boolean).join(' · ');
}

const stages=['Status unknown','Received by bridge','Queued for game','Accepted by game','Native task running','Applied','Effect observed','Interrupted','Order completed','Cancelled','Rejected','Expired'];
const outcomes:Record<string,string>={
  native_setting_order_returned_check_observation:'Setting sent',native_speed_order_returned_not_motion_proof:'Speed ordered',
  native_wire_torpedo_ordered_check_observation:'Wire torpedo ordered',
  native_evasion_started:'Torpedo evasion started',native_evasion_stopped:'Torpedo evasion stopped',
  native_evasion_already_active:'Already evading a torpedo',native_evasion_inactive:'Torpedo evasion already inactive',
  native_no_threatening_torpedo:'No current torpedo threat',native_evasion_preempted:'Higher-priority maneuver in progress',
  native_unit_defense_disabled:'Unit defense disabled',native_evasion_unavailable:'Torpedo evasion unavailable',
  native_evasion_unconfirmed:'Evasion change unconfirmed',native_torpedo_evasion_steering:'Torpedo evasion controls steering',
  native_prepared_launch_authorized_not_airborne:'Launch authorized',native_aircraft_launch_queued_not_airborne:'Launch queued',
  native_aircraft_preparation_queued_for_hold:'Preparation queued; launch held',
  native_force_recover_requested_check_observation:'Force Recover requested',
   native_recovery_ordered_not_landed:'Recovery ordered',native_rtb_cancel_requested_check_observation:'RTB cancellation requested',native_station_ordered_not_on_station:'Return to station ordered',
  native_cease_fire_order_returned_check_observation:'Cease Fire ordered',native_chaff_order_returned_check_observation:'Chaff ordered',
  native_contact_request_admitted_not_launch:'Engagement accepted',native_contact_request_pending_not_launch:'Engagement pending',
  native_point_request_admitted_not_launch:'Engagement accepted',native_point_request_pending_not_launch:'Engagement pending',
  native_gun_request_pending_not_fire_proof:'Gun order pending',native_gun_mount_active_not_effect_proof:'Gun mount active',
  native_salvo_processed_not_launch_proof:'Salvo processed',native_salvo_processed_request_released_not_launch_proof:'Salvo processed',
  native_point_request_absent_not_launch_proof:'Engagement left queue',exact_point_request_absent_handoff_may_continue:'Engagement released',
  native_request_handed_off_not_launch_proof:'Handed off to game',native_route_absent_unconfirmed:'Route left queue',
  native_route_finished_not_effect_proof:'Route finished',exact_native_route_absence_confirmed:'Route cleared',native_sonobuoy_route_finished_not_deployment_proof:'Route finished',
  native_waypoint_edited:'Waypoint queue updated',native_route_replaced:'Route replaced',native_route_future_revised:'Future legs revised',native_route_queued:'Route queued',
  native_route_future_cleared:'Future legs cleared',native_running_not_actuator_proof:'Task running',owned_task_absent_not_completion_proof:'Task left queue',
  worker_checked_not_applied:'Queued for game',
  unsupported_time_compression:'Time compression exceeded bridge limit',
  player_controlled:'Player controlled',
};
export function receiptLabel(row:Row){return outcomes[row.reason_code]??stages[row.stage]??'Bridge update';}
// Keep native diagnostics in the recording. Present routine outcomes as events to commanders.
export function reportedReceipt(row:Row){
  if(!Object.hasOwn(outcomes,row.reason_code))return row;
  const {reason_code,...rest}=row;return {...rest,event:outcomes[reason_code]};
}

const receiptStatuses=['unconfirmed','received','queued','accepted','running','applied','observed','interrupted','acknowledged','cancelled','rejected','expired'];
export function commanderReceipt(row:Row){
  const {command_id,task_id,simulation_s,stage,reason_code,reason,route_land_intersection,route_admission_failure,waypoint_queue,formation_route_effects}=row;
  const status=receiptStatuses[stage]??'unconfirmed',event=outcomes[reason_code];
  return {status,command_id,task_id,simulation_s,event,
    reason:reason??(event===undefined?reason_code:undefined),route_land_intersection,route_admission_failure,waypoint_queue,formation_route_effects};
}
