import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {createModels} from '@earendil-works/pi-ai/models';
import type {Message} from '@earendil-works/pi-ai';
import {fauxProvider,fauxAssistantMessage,fauxToolCall} from '@earendil-works/pi-ai/providers/faux';
import {LiveSession} from '../host/live.ts';import {openTheater,playerReport,type ChatLine} from '../host/theater.ts';
import {scopedReport} from '../host/report-reads.ts';
import {MissionEvents} from '../host/mission-events.ts';
import {defaults} from './fixture-settings.ts';import type {Row} from '../shared/replay.ts';import {fixtureBridge} from './fixture-bridge.ts';

test('a confirmed landing wakes Theater and the aircraft owner even after the aircraft leaves the live picture',()=>{
  const events=new MissionEvents(),owns=(id:string)=>id==='plane';
  events.setOwners({plane:'Survey'});
  const frame={session_id:'link',scene_generation:1,simulation_s:1,snapshot_sequence:1,contacts:[],
    own_units:[{actor_id:'plane',identity:{display_name:'Survey 1'}}]};
  events.observe(frame,true);
  const landing={kind:'own_aircraft_landed',actor_id:'plane',sequence:1,simulation_s:2};
  const confirmed={...frame,own_units:[],battlefield_events:[landing],simulation_s:2,snapshot_sequence:2};
  events.observe(confirmed,true);
  const notice={...landing,name:'Survey 1'};
  const theater=events.since(0,id=>!owns(id),true);
  assert.deepEqual(theater,[notice]);assert.equal(events.theaterDigest.shouldWake(theater),true);
  assert.deepEqual(events.since(0,owns,false),[notice]);
  assert.deepEqual(events.since(0,()=>false,false),[]);
  const cursor=events.cursor;
  events.observe({...confirmed,simulation_s:3,snapshot_sequence:3},true);
  assert.deepEqual(events.since(cursor,id=>!owns(id),true),[]);
});

test('delegated aircraft requests stock recovery once and observes its own landing separately',{timeout:10000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-recovery-')),live=new LiveSession(dir,dir);
  const bridge=await fixtureBridge(live,dir);let theater:Awaited<ReturnType<typeof openTheater>>|undefined;
  try{
    const link='recovery-link',plane='survey-plane',sibling='other-aircraft';
    const frame=(seq:number,eligible:boolean,present=true,events:Row[]=[])=>({schema_version:1,session_id:link,scene_generation:1,objective_generation:1,execution_profile_id:'fixture-profile',
      simulation_s:seq,snapshot_sequence:seq,simulation_rate:1,contacts:[],battlefield_events:events,own_units:[
        ...(present?[{actor_id:plane,kind:3,tactical_state:{native_actions:eligible?['return_to_base']:[]}}]:[]),
        {actor_id:sibling,kind:4,tactical_state:{native_actions:['return_to_base']}},
        {actor_id:'base',kind:5,tactical_state:{flight_deck:{landing_in_progress:true}}}]});
    await bridge.observation(frame(1,true));live.playEnabled=true;
    const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(s=>({id:s.model,reasoning:true}))});models.setProvider(fake.provider);
    let parents=0,child=0;const refused:string[]=[];
    const call=(name:string,args:Row)=>fauxAssistantMessage(fauxToolCall(name,args),{stopReason:'toolUse'});
    const recover=(id:string)=>call('act',{actor_id:id,action:{op:'return_to_base'}});const read=()=>call('read_report',{});
    const landed=(id:string,seq:number)=>({kind:'own_aircraft_landed',actor_id:id,simulation_s:seq,sequence:seq});
    fake.setResponses(Array.from({length:18},()=>async(request,_,__,model)=>{
      if(model.id===defaults.theater.model)return parents++===0?call('assign_task_group',{name:'Survey',actors:[plane],order:'Recover the survey aircraft.'}):fauxAssistantMessage('Delegated');
      const last=request.messages.filter(m=>m.role==='toolResult').at(-1);if(last?.isError)refused.push(JSON.stringify(last.content));
      switch(child++){
        case 0:return read();
        case 1:return recover(sibling); // Another eligible aircraft is outside this assignment.
        case 2:await bridge.observation(frame(2,false));return recover(plane); // Destination withdrawn after the report.
        case 3:await bridge.observation(frame(3,true));return recover(plane);
        case 4:return read(); // Same snapshot: acknowledgement does not change observation.
        case 5:await bridge.observation(frame(4,false,false,[landed(sibling,4)]));return read(); // Disappearance and another landing.
        case 6:await bridge.observation(frame(5,false,false,[landed(sibling,4),landed(plane,5)]));return read();
        default:return fauxAssistantMessage('Landing reported');
      }
    }));
    const done=new Promise<void>(ok=>{function finished(l:ChatLine){if(l.thread==='Survey'&&l.event==='agent_reply'){live.off('chat',finished);ok();}}live.on('chat',finished);});
    theater=await openTheater(live,dir,models,defaults,live.state.session!);await theater.send('Delegate the recovery check.','rtb-fixture');
    const cmd=await bridge.command();assert.equal(refused.length,2);assert.match(refused[0],/different commander/);assert.match(refused[1],/destination unavailable/);
    assert.equal(cmd.source_snapshot_sequence,3);assert.equal(cmd.actor_id,plane);assert.equal(cmd.kind,7);assert.equal(cmd.setting_id,'return-to-base');assert.equal(cmd.setting_value,'start');
    await bridge.receipt({session_id:link,scene_generation:1,actor_id:plane,command_id:cmd.command_id,simulation_s:3,stage:8,reason_code:'native_recovery_ordered_not_landed'});await done;
    const logs=live.chat.filter(l=>l.thread==='Survey');const receipts=logs.filter(l=>l.text==='act'&&l.data?.requested.op==='return_to_base');assert.equal(receipts.length,1);assert.equal(receipts[0].data?.native_receipt.reason_code,'native_recovery_ordered_not_landed');
    const reports=logs.filter(l=>l.text==='read_report').map(l=>l.data!.result);assert.equal(reports[0].own_units[0].can_return_to_base,true);
    assert.deepEqual(reports.map(r=>[r.snapshot_sequence,r.recent_observed_landings.map((e:Row)=>e.actor_id)]),[[1,[]],[3,[]],[4,[sibling]],[5,[sibling,plane]]]);
    t.diagnostic('Unavailable destination: 0 commands. Eligible aircraft: 1 RTB receipt at snapshot 3. Absent aircraft at 4: no landing. Actor-specific landing observed at 5.');
  }finally{await theater?.close();live.close();bridge.socket.destroy();await rm(dir,{recursive:true,force:true});}
});

test('cancel RTB requires an advertised recovery and waits for navigation to reopen',{timeout:10000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-cancel-rtb-')),live=new LiveSession(dir,dir);
  const bridge=await fixtureBridge(live,dir);let theater:Awaited<ReturnType<typeof openTheater>>|undefined;
  t.after(async()=>{await theater?.close();live.close();bridge.socket.destroy();await rm(dir,{recursive:true,force:true});});
  const actor_id='plane',link_id='recovery-link',point={latitude_deg:50,longitude_deg:3};
  const frame=(seq:number,activity:string,canCancel=false,canNavigate=false)=>({session_id:link_id,scene_generation:1,
    execution_profile_id:'fixture-profile',snapshot_sequence:seq,simulation_s:seq,simulation_rate:1,contacts:[],own_units:[
      {actor_id,kind:3,navigation:{availability:canNavigate?2:1},maximum_waypoints:canNavigate?1:0,
        tactical_state:{activity,native_actions:canCancel?['cancel_rtb']:[]}}]});
  await bridge.observation(frame(1,'BingoFuel'));live.playEnabled=true;
  const models=createModels(),fake=fauxProvider({models:[{id:defaults.theater.model,reasoning:true}]});models.setProvider(fake.provider);
  const call=(name:string,args:Row)=>fauxAssistantMessage(fauxToolCall(name,args),{stopReason:'toolUse'});
  const cancel=()=>call('act',{actor_id,action:{op:'cancel_rtb'}}),route=()=>call('plan',{actor_id,legs:[{point}]});
  const errors:unknown[]=[];
  const refused=(result:Message|undefined)=>{
    if(result?.role==='toolResult'&&result.isError)errors.push(result.content);
  };
  fake.setResponses([
    cancel,
    async context=>{refused(context.messages.at(-1));await bridge.observation(frame(2,'ReturnToBase',true));return call('read_report',{actor_ids:[actor_id],section:'movement'});},
    cancel,
    route, // The cancel receipt doesn't reopen navigation on the still-current observation.
    async context=>{refused(context.messages.at(-1));await bridge.observation(frame(3,'Default',false,true));return route();},
    fauxAssistantMessage('New route queued.'),
  ]);
  const done=new Promise<void>(ok=>{function finished(l:ChatLine){if(l.event==='agent_reply'){live.off('chat',finished);ok();}}live.on('chat',finished);});
  theater=await openTheater(live,dir,models,defaults,live.state.session!);await theater.send('Cancel recovery and resume navigation.','cancel-rtb-fixture');
  const cancelOrder=await bridge.command();assert.deepEqual([cancelOrder.setting_id,cancelOrder.setting_value,cancelOrder.source_snapshot_sequence],['cancel-rtb','start',2]);
  await bridge.receipt({...cancelOrder,stage:8,reason_code:'native_rtb_cancel_requested_check_observation'});
  const newRoute=await bridge.command();assert.deepEqual([newRoute.route_legs,newRoute.source_snapshot_sequence],[[{point}],3]);
  await bridge.receipt({...newRoute,stage:3,task_id:'route-1',reason_code:'native_route_queued'});await done;
  assert.equal(errors.length,2);assert.match(JSON.stringify(errors[0]),/cannot currently cancel RTB/);assert.match(JSON.stringify(errors[1]),/Waypoint unavailable/);
  const returning=live.chat.find(l=>l.text==='read_report')?.data?.result.own_units[0];
  assert.equal(returning?.can_cancel_rtb,true);assert.equal(returning?.navigation_scope,null);
});

test('can_cancel_rtb is reported only while recovering and omitted for non-RTB or post-carrier-loss loitering aircraft',()=>{
  const snap={session_id:'link',scene_generation:1,simulation_s:10,simulation_rate:1,snapshot_sequence:1,contacts:[],own_units:[
    {actor_id:'loiter',kind:3,tactical_state:{activity:'Loitering',native_actions:['set_doctrine']}},
    {actor_id:'bingo',kind:3,tactical_state:{activity:'BingoFuel',native_actions:['set_doctrine']}},
    {actor_id:'rtb',kind:3,tactical_state:{activity:'ReturnToBase',native_actions:['set_doctrine','cancel_rtb']}},
  ]};
  const full=playerReport(snap);
  const byId=Object.fromEntries(full.own_units.map((u:Row)=>[u.id,u]));
  assert.equal('can_cancel_rtb' in byId.loiter,false,'non-RTB loitering aircraft omits can_cancel_rtb');
  assert.equal(byId.loiter.can_return_to_base,false);
  assert.equal(byId.bingo.can_cancel_rtb,false,'BingoFuel aircraft explicitly reports can_cancel_rtb: false');
  assert.equal(byId.rtb.can_cancel_rtb,true,'cancellable RTB aircraft reports can_cancel_rtb: true');

  const move=scopedReport(full,['loiter','bingo','rtb'],'movement');
  const moveById=Object.fromEntries(move.own_units.map((u:Row)=>[u.id,u]));
  assert.equal('can_cancel_rtb' in moveById.loiter,false,'movement section omits can_cancel_rtb when not recovering');
  assert.equal(moveById.bingo.can_cancel_rtb,false,'movement section keeps can_cancel_rtb: false during BingoFuel');
  assert.equal(moveById.rtb.can_cancel_rtb,true,'movement section keeps can_cancel_rtb: true during cancellable RTB');
});
