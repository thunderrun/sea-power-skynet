import assert from 'node:assert/strict';import test from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {createModels} from '@earendil-works/pi-ai/models';import {fauxProvider,fauxAssistantMessage,fauxToolCall} from '@earendil-works/pi-ai/providers/faux';
import {LiveSession} from '../host/live.ts';import {openTheater,type ChatLine} from '../host/theater.ts';
import {nativeWaypointOptions,routeCommand} from '../host/native-route.ts';import {defaults} from './fixture-settings.ts';
import type {Row} from '../shared/replay.ts';import {fixtureBridge} from './fixture-bridge.ts';

const actor='helo',link='link',weapon_id='fitted-buoy';
const p=(longitude_deg:number)=>({latitude_deg:0,longitude_deg});
const line={sonobuoy_line:{start:p(0),end:p(.05),weapon_id,spacing_nmi:2 as const}};
const unit=(kind=4,rounds=2,mode='above_layer')=>({actor_id:actor,kind,formation_control:1,navigation:{availability:2},maximum_waypoints:1,
  tactical_state:{native_actions:['set_sonobuoy_mode'],sonobuoy_mode:mode},
  surface_weapons:{known:true,entries:[{weapon_id,weapon_type:'Sonobuoy',available_rounds:rounds,accepts_point:true}]}});

test('sonobuoy line uses the stock endpoint rule and is bounded as one waypoint plan',()=>{
  const command=(u=unit(),leg=line)=>routeCommand({own_units:[u],contacts:[]},{actor_id:actor,legs:[leg]});
  const legs=command().route_legs;
  assert.deepEqual(legs.map(l=>'point' in l&&l.attack?'drop':'move'),['move','drop','drop']);
  assert.deepEqual(legs.at(-1),{point:p(.05),attack:{point:p(.05),weapon_id,rounds:1}});
  const cross={sonobuoy_line:{...line.sonobuoy_line,start:p(179.98),end:p(-179.97)}};
  const [approach,first]=command(unit(),cross).route_legs;
  assert.ok('point' in approach&&'point' in first&&approach.point.longitude_deg===179.98&&first.point.longitude_deg<-179.98);
  assert.throws(()=>command(unit(4,1)),/only has 1 round remaining \(queued 2\)/);
  assert.throws(()=>command(unit(1)),/eligible unit-scope aircraft/);
  assert.throws(()=>command(unit(4,20),{sonobuoy_line:{...line.sonobuoy_line,end:p(.5)}}),/exceeds the eight-leg/);
});

test('the commander observes deployment mode separately from planning individual native drops',{timeout:10000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-buoy-line-')),live=new LiveSession(dir,dir);
  const bridge=await fixtureBridge(live,dir);
  const frame=(n:number,mode:string)=>({schema_version:1,session_id:link,scene_generation:1,objective_generation:1,execution_profile_id:'fixture-profile',
    simulation_s:n,snapshot_sequence:n,simulation_rate:1,contacts:[],own_units:[unit(4,2,mode)]});
  let theater:Awaited<ReturnType<typeof openTheater>>|undefined;
  try{
    await bridge.observation(frame(1,'above_layer'));live.playEnabled=true;
    const models=createModels(),fake=fauxProvider({models:[{id:defaults.theater.model,reasoning:true}]});models.setProvider(fake.provider);
    const call=(name:string,args:Row)=>fauxAssistantMessage(fauxToolCall(name,args),{stopReason:'toolUse'});
    let turns=0;
    fake.setResponses(Array.from({length:6},()=>async()=>{
      switch(turns++){
      case 0:case 2:return call('read_report',{});
      case 1:return call('act',{actor_id:actor,action:{op:'set_sonobuoy_mode',mode:'intermittent'}});
      case 3:await bridge.observation(frame(2,'intermittent'));return call('read_report',{});
      case 4:return call('plan',{actor_id:actor,legs:[line]});
      default:return fauxAssistantMessage('Plan queued.');
      }
    }));
    const done=new Promise<void>(ok=>live.on('chat',(l:ChatLine)=>{if(l.event==='agent_reply')ok();}));
    theater=await openTheater(live,dir,models,defaults,live.state.session!);await theater.send('Check the sonobuoy plan.','buoy-plan');
    const mode=await bridge.command();assert.deepEqual([mode.actor_id,mode.setting_id,mode.setting_value],[actor,'sonobuoy-mode','intermittent']);
    const ack=(cmd:Row,stage:number,reason_code:string)=>bridge.receipt({session_id:link,scene_generation:1,actor_id:actor,
      command_id:cmd.command_id,simulation_s:cmd.source_snapshot_sequence,stage,reason_code,...(stage===10?{task_id:'route-1'}:{})});
    await ack(mode,8,'native_setting_order_returned_check_observation');
    const route=await bridge.command();assert.equal(route.source_snapshot_sequence,2);
    assert.deepEqual(route.route_legs,routeCommand(frame(2,'intermittent'),{actor_id:actor,legs:[line]}).route_legs);
    await ack(route,10,'native_route_queued');await done;
    const reports=live.chat.filter(l=>l.text==='read_report').map(l=>l.data!.result.own_units[0]);
    assert.deepEqual(reports.map(r=>r.observed_sonobuoy_mode),['above_layer','above_layer','intermittent']);
    assert.ok(reports[0].native_waypoint_options.sonobuoy_line&&reports[0].available_actions.includes('set_sonobuoy_mode'));
    live.close();await bridge.assertNoMoreCommandsAfterClose();
  }finally{await theater?.close();live.close();bridge.socket.destroy();await rm(dir,{recursive:true,force:true});}
});

test('dip_sonar_line expands with sensible defaults (4 nmi, 120s) and advertises only on dipping-sonar helicopters',()=>{
  const dipHelo={actor_id:actor,kind:4,formation_control:1,navigation:{availability:2},maximum_waypoints:1,
    native_waypoint_sensors:['towed_sonar'],
    platform_controls:{settings:[{setting_id:'sensor-tow-0',label:'AQS-13',value:'stowed',powered:false,choices:['deploy','retract']}]}};
  const dipReport={navigation_scope:'unit',towed_arrays:{'sensor-tow-0':{choices:['deploy','retract']}}};
  assert.equal(nativeWaypointOptions(dipHelo,dipReport).dip_sonar_line,true,'unit-scope dipping helo advertises dip_sonar_line');
  assert.equal(nativeWaypointOptions({...dipHelo,kind:1},dipReport).dip_sonar_line,undefined,'surface ship does not advertise dip_sonar_line');
  assert.equal(nativeWaypointOptions(dipHelo,{navigation_scope:'unit',towed_arrays:{}}).dip_sonar_line,undefined,'helo without deployable dipping sonar does not advertise dip_sonar_line');

  const defaultLegs=routeCommand({own_units:[dipHelo],contacts:[]},{actor_id:actor,legs:[{dip_sonar_line:{start:p(0),end:p(0.1)}}]}).route_legs;
  // 0.1 deg = 6 nmi; with default 4 nmi spacing -> start (0), 4 nmi, end (6 nmi) = 3 dip legs, each 120s.
  assert.equal(defaultLegs.length,3);
  for(const l of defaultLegs){assert.equal(l.towed_sonar,true);assert.equal(l.towed_duration_s,120);}
  assert.deepEqual(defaultLegs[0].point,p(0));
  assert.deepEqual(defaultLegs[2].point,p(0.1));

  const customLegs=routeCommand({own_units:[dipHelo],contacts:[]},{actor_id:actor,legs:[{dip_sonar_line:{start:p(0),end:p(0.05),spacing_nmi:2,duration_s:180}}]}).route_legs;
  assert.equal(customLegs.length,3);
  assert.ok(customLegs.every(l=>l.towed_sonar===true&&l.towed_duration_s===180));

  assert.throws(()=>routeCommand({own_units:[unit(4)],contacts:[]},{actor_id:actor,legs:[{dip_sonar_line:{start:p(0),end:p(0.05)}}]}),/dipping-sonar helicopter/);
  assert.throws(()=>routeCommand({own_units:[dipHelo],contacts:[]},{actor_id:actor,legs:[{dip_sonar_line:{start:p(0),end:p(0.5),spacing_nmi:2}}]}),/Dipping sonar line exceeds the eight-leg/);
});
