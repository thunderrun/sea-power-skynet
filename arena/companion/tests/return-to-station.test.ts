import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {createModels} from '@earendil-works/pi-ai/models';
import {fauxProvider,fauxAssistantMessage,fauxToolCall} from '@earendil-works/pi-ai/providers/faux';
import {LiveSession} from '../host/live.ts';import {openTheater,playerReport,type ChatLine} from '../host/theater.ts';
import type {Row} from '../shared/replay.ts';import {defaults} from './fixture-settings.ts';import {fixtureBridge} from './fixture-bridge.ts';

test('delegated station return addresses only an eligible follower and observes arrival on a later frame',{timeout:10000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-station-')),live=new LiveSession(dir,dir);
  const bridge=await fixtureBridge(live,dir);let theater:Awaited<ReturnType<typeof openTheater>>|undefined;
  try{
    const link='station-link',leader='leader',wing='follower',peer='sibling',taskId='owned-survey-leg';
    const pt=(x:number)=>({latitude_deg:50,longitude_deg:x});
    const routes:Record<string,ReturnType<typeof pt>[]>={[leader]:[pt(1)],[wing]:[pt(2),pt(3)],[peer]:[pt(4)]};
    const snapshot=(seq:number,advertised:boolean,following=false,onStation=false,owned=false)=>({schema_version:1,session_id:link,scene_generation:1,objective_generation:1,
      execution_profile_id:'fixture-profile',snapshot_sequence:seq,simulation_s:seq,simulation_rate:1,contacts:[],own_units:[leader,wing,peer].map(id=>({
        actor_id:id,formation_control:id===leader?2:3,navigation:{availability:2},maximum_waypoints:1,position:pt(0),owned_tasks_known:true,
        owned_tasks:owned&&id===wing?[{kind:1,task_id:taskId,state:2}]:[],cancel_own_task:{availability:2},
         platform_controls:{waypoints:routes[id]},tactical_state:{formation_leader_id:id===peer?'other-leader':leader,following_formation:id===wing?following:undefined,
          on_station:id===wing?onStation:undefined,native_actions:id===wing&&!advertised?[]:['return_to_station']}}))});
    await bridge.observation(snapshot(1,true));live.playEnabled=true;
    const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(s=>({id:s.model,reasoning:true}))});models.setProvider(fake.provider);
    let markAdmitted!:()=>void;const admitted=new Promise<void>(resolve=>{markAdmitted=resolve;});const rejected:string[]=[];let root=0,child=0;
    const call=(name:string,args:Row)=>fauxAssistantMessage(fauxToolCall(name,args),{stopReason:'toolUse'});
    const station=(id:string)=>call('act',{actor_id:id,action:{op:'return_to_station'}});
    const plan={actor_id:wing,legs:[{point:pt(6)}]};
    fake.setResponses(Array.from({length:16},()=>async(request,_,__,model)=>{
      if(model.id===defaults.theater.model)return root++===0?call('assign_task_group',{name:'Survey',actors:[leader,wing],order:'Return the eligible follower to station.'}):fauxAssistantMessage('Delegated');
      const last=request.messages.filter(m=>m.role==='toolResult').at(-1);
      if(last?.isError)rejected.push(JSON.stringify(last.content));
      switch(child++){
        case 0:return call('read_report',{});
        case 1:return station(leader); // Assigned, but not a follower, even with an inconsistent advertised flag.
        case 2:return station(peer);   // Eligible follower, but outside this assignment.
        case 3:await bridge.observation(snapshot(2,false));return station(wing); // Capability withdrawn since the group read it.
        case 4:await bridge.observation(snapshot(3,true));return call('plan',plan);
        case 5:await admitted;return station(wing);
        default:return fauxAssistantMessage('Station order acknowledged.');
      }
    }));
    const done=new Promise<void>(ok=>{function completed(l:ChatLine){if(l.thread==='Survey'&&l.event==='agent_reply'){live.off('chat',completed);ok();}}live.on('chat',completed);});
    theater=await openTheater(live,dir,models,defaults,live.state.session!);await theater.send('Delegate the formation check.','station-fixture');
    const nav=await bridge.command();assert.equal(nav.kind,1);assert.equal(nav.actor_id,wing);
    assert.equal(rejected.length,3);assert.match(rejected[0],/current follower/);assert.match(rejected[1],/different commander/);assert.match(rejected[2],/current follower/);
    routes[wing].unshift(nav.route_legs[0].point);
    const feedback=(cmd:Row,stage:number,reason_code:string)=>({session_id:link,scene_generation:1,actor_id:cmd.actor_id,command_id:cmd.command_id,
      simulation_s:live.snapshot!.simulation_s,stage,reason_code,task_id:taskId});
    await bridge.receipt(feedback(nav,3,'native_waypoint_task_admitted'));await bridge.observation(snapshot(4,true,false,false,true));markAdmitted();
    const cmd=await bridge.command();assert.equal(cmd.actor_id,wing);assert.equal(cmd.kind,7);assert.equal(cmd.setting_id,'return-to-station');assert.equal(cmd.setting_value,'start');
    assert.equal(cmd.source_snapshot_sequence,4);assert.equal(cmd.movement_scope,undefined);assert.equal(cmd.waypoints,undefined);assert.equal(cmd.target_task_id,undefined);
    // The authored game replaces the addressed queue with its station approach. Receipts do not update side observations.
    routes[cmd.actor_id]=[pt(9)];await bridge.receipt(feedback(cmd,8,'native_station_ordered_waypoint_released'));await done;
    const stationReport=()=>playerReport(live.snapshot!).own_units.find((u:Row)=>u.id===wing)!;
    const log=live.chat.filter(l=>l.thread==='Survey'&&l.text==='act'&&l.data?.requested.op==='return_to_station');assert.equal(log.length,1);assert.equal(log[0].data?.native_receipt.stage,8);
    assert.deepEqual(stationReport().queued_waypoints,[pt(6),pt(2),pt(3)]);assert.equal(stationReport().formation.on_station,false);
    await bridge.observation(snapshot(5,true,true,false));assert.equal(stationReport().formation.following_formation,true);assert.equal(stationReport().formation.on_station,false);
    const roster=playerReport(live.snapshot!).own_units;assert.deepEqual(roster.map((u:Row)=>u.queued_waypoints),[[pt(1)],[pt(9)],[pt(4)]]);
    await bridge.observation(snapshot(6,true,true,true));assert.equal(stationReport().formation.on_station,true);
    t.diagnostic('3 local refusals; 1 station command for follower. Leader and sibling queues preserved. Receipt at snapshot 4; following/off station at 5; on station at 6.');
  }finally{await theater?.close();live.close();bridge.socket.destroy();await rm(dir,{recursive:true,force:true});}
});
