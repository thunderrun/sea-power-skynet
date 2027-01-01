import assert from 'node:assert/strict';import test from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {createModels} from '@earendil-works/pi-ai/models';import {fauxProvider,fauxAssistantMessage,fauxToolCall} from '@earendil-works/pi-ai/providers/faux';
import {LiveSession} from '../host/live.ts';import {openTheater,type ChatLine} from '../host/theater.ts';import {defaults} from './fixture-settings.ts';
import type {Row} from '../shared/replay.ts';import {fixtureBridge} from './fixture-bridge.ts';

test('delegated actions carry native orders, receipts and shared observations',{timeout:10000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-native-orders-')),live=new LiveSession(dir,dir),bridge=await fixtureBridge(live,dir);
  let theater:Awaited<ReturnType<typeof openTheater>>|undefined;
  try{
    const actor='fixture-aircraft',peer='other-unit',link='platform-link',track='track-9',point={latitude_deg:50,longitude_deg:3};
    const fixtureStore='fixture-store',buoy='fixture-buoy',inventory={known:true,remaining_request_budget:8,entries:[
      {weapon_id:fixtureStore,label:'Test store',available_rounds:4,accepts_point:true},{weapon_id:buoy,label:'Test float',weapon_type:'Sonobuoy',available_rounds:2,accepts_point:true}]};
    const eligible={availability:2};let owned:Row[]=[];
    const frame=(seq:number)=>({schema_version:1,session_id:link,scene_generation:1,objective_generation:1,execution_profile_id:'fixture-profile',simulation_s:seq,snapshot_sequence:seq,simulation_rate:1,
      own_units:[{actor_id:actor,kind:3,formation_control:1,navigation:eligible,maximum_waypoints:1,engage_contact:eligible,surface_weapons:inventory,
        owned_tasks_known:true,owned_tasks:owned,cancel_own_task:eligible},{actor_id:peer,kind:1,owned_tasks_known:true,owned_tasks:[{kind:5,task_id:'peer-task'}]}],
      contacts:[{track_id:track,location_kind:seq===2?0:1,position_estimate:seq===2?undefined:point,affiliation:0}],
      battlefield_events:[{kind:'sonobuoy_deployed',actor_id:peer}],own_weapons_in_flight:[]});
    await bridge.observation(frame(1));live.playEnabled=true;
    // Independent stock request shapes in one wire session. Only the game peer assigns handles.
    const cases:{order:Row;body:Row;handle?:string}[]=[
      {order:{op:'attack_track',track_id:track},body:{kind:5,track_id:track,rounds:1},handle:'admitted-1'},
      {order:{op:'release_engagement',task_id:'admitted-1'},body:{kind:3,target_task_id:'admitted-1'}},
      {order:{op:'engage',target:{track_id:track},weapon_id:fixtureStore,rounds:2},body:{kind:5,track_id:track,weapon_id:fixtureStore,rounds:2},handle:'admitted-2'},
      {order:{op:'engage',target:{kind:'contact_estimate',track_id:track},weapon_id:fixtureStore,rounds:1},body:{kind:5,weapon_id:fixtureStore,rounds:1,waypoints:[point]},handle:'admitted-3'},
      {order:{op:'deploy_store',weapon_id:buoy},body:{kind:5,weapon_id:buoy,rounds:1},handle:'admitted-4'},
    ];
    const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(s=>({id:s.model,reasoning:true}))});models.setProvider(fake.provider);
    const call=(name:string,args:Row)=>fauxAssistantMessage(fauxToolCall(name,args),{stopReason:'toolUse'});
    const order=(action:Row,actor_id=actor)=>call('act',{actor_id,action});
    let parents=0,child=0;const refused:string[]=[];
    fake.setResponses(Array.from({length:24},()=>async(context,_,__,model)=>{
      if(model.id===defaults.theater.model)return parents++===0?call('assign_task_group',{name:'Survey',actors:[actor],order:'Check the available stock order forms.'}):fauxAssistantMessage('Delegated');
      const last=context.messages.at(-1);if(last?.role==='toolResult'&&last.isError)refused.push(JSON.stringify(last.content));
      const n=child++;
      if(n===0)return call('read_report',{});
      if(n===1)return order(cases[0].order,peer);
      if(n===2){await bridge.observation(frame(2));return order(cases[0].order);}
      if(n===3)return order({op:'release_engagement',task_id:'peer-task'});
       if(n===4)return order({op:'deploy_store',weapon_id:'not-fitted'});
      const c=cases[n-5];if(!c)return fauxAssistantMessage('Receipts received.');
      // Previous standalone requests may have handed off before the next observation.
      if(c.body.kind!==3)owned=[];await bridge.observation(frame(n));return order(c.order);
    }));
    const done=new Promise<void>(ok=>{function finished(l:ChatLine){if(l.thread==='Survey'&&l.event==='agent_reply'){live.off('chat',finished);ok();}}live.on('chat',finished);});
    theater=await openTheater(live,dir,models,defaults,live.state.session!);await theater.send('Delegate the bulk check.','native-orders-fixture');
    for(const [i,c] of cases.entries()){
      const cmd=await bridge.command();const {command_id,actor_id,source_snapshot_sequence,max_snapshot_wall_age_ms,valid_until_sim_s,schema_version,session_id,scene_generation,objective_generation,execution_profile_id,...body}=cmd;
      assert.equal(actor_id,actor);assert.equal(source_snapshot_sequence,i+5);assert.deepEqual(body,c.body);
      owned=c.handle?[{kind:cmd.kind,task_id:c.handle,state:2}]:[];
      await bridge.receipt({session_id:link,scene_generation:1,actor_id:actor,command_id,simulation_s:i+5,stage:c.handle?3:9,
        task_id:c.handle??cmd.target_task_id,reason_code:c.handle?'fixture_task_admitted':'exact_release_confirmed'});
    }
    await done;assert.equal(refused.length,4);assert.match(refused[0],/different commander/);assert.match(refused[1],/position estimate/);assert.match(refused[2],/exact owned engagement ID/);assert.match(refused[3],/not in this unit’s fitted weapons/);
    const reports=live.chat.filter(l=>l.thread==='Survey'),initial=reports.find(l=>l.text==='read_report')!.data!.result;
    assert.deepEqual(initial.own_units.map((u:Row)=>u.id),[actor,peer]);
    assert.deepEqual(initial.own_units[0].weapons,Object.fromEntries(inventory.entries.map(({weapon_id,...rest})=>[weapon_id,rest])));
    assert.deepEqual(initial.recent_store_events,[{kind:'sonobuoy_deployed',actor_id:peer}]);
    assert.deepEqual(initial.own_units[0].engage_contact,eligible);
    const weaponOps=['attack_track','engage','deploy_store'];
    assert.ok(weaponOps.every(op=>initial.own_units[0].available_actions.includes(op)));
    assert.deepEqual(reports.filter(l=>[...weaponOps,'act'].includes(l.text)).map(l=>l.data?.native_receipt.task_id),cases.map(c=>c.handle??c.body.target_task_id));
    live.close();await bridge.assertNoMoreCommandsAfterClose();
  }finally{await theater?.close();live.close();bridge.socket.destroy();await rm(dir,{recursive:true,force:true});}
});
