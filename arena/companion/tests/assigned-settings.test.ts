import assert from 'node:assert/strict';import test from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {createModels} from '@earendil-works/pi-ai/models';import {fauxProvider,fauxAssistantMessage,fauxToolCall} from '@earendil-works/pi-ai/providers/faux';
import {LiveSession} from '../host/live.ts';import {openTheater,validateActInput,type ChatLine} from '../host/theater.ts';
import {validateDoctrineUpdate} from '../host/doctrine.ts';
import {defaults} from './fixture-settings.ts';import type {Row} from '../shared/replay.ts';import {fixtureBridge} from './fixture-bridge.ts';

for(const spec of [
  {tool:'silent_running',wire:'silent-running',arg:'state',field:'silent_running',kind:2,initial:false,requests:['on','off'],observations:[true,false]},
  {tool:'set_doctrine',wire:'set-doctrine',arg:'value',field:'doctrine',kind:3,initial:'tight',requests:['free_air','free_air_surface'],observations:['free','free']},
] as const){
test(`assigned ${spec.tool}: capability rechecked, receipt and observed setting reported separately`,{timeout:10000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-setting-')),live=new LiveSession(dir,dir);
  const bridge=await fixtureBridge(live,dir);
  let theater:Awaited<ReturnType<typeof openTheater>>|undefined;
  try{
    const actor='survey-unit',other='other-unit',link='setting-link',canSet=`can_set_${spec.field}`,observed=`observed_${spec.field}`;
    const surfaceDoctrine=(seq:number)=>spec.tool==='set_doctrine'?{resolved_auto_engagement:{auto_attack_surface:seq!==5}}:{};
    const frame=(seq:number)=>({schema_version:1,session_id:link,scene_generation:1,objective_generation:1,execution_profile_id:'fixture-profile',
      simulation_s:seq,snapshot_sequence:seq,simulation_rate:1,contacts:[],own_units:[
        {actor_id:actor,kind:spec.kind,...surfaceDoctrine(seq),tactical_state:seq===2?{native_actions:[]}:{native_actions:[spec.tool],[spec.field]:seq===6?spec.observations[1]:seq===5?spec.observations[0]:spec.initial}},
        {actor_id:other,kind:spec.tool==='set_doctrine'?5:spec.kind,...surfaceDoctrine(1),tactical_state:{native_actions:[spec.tool],[spec.field]:spec.initial}}]});
    await bridge.observation(frame(1));live.playEnabled=true;
    const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(s=>({id:s.model,reasoning:true}))});models.setProvider(fake.provider);
    const call=(name:string,args:Row={})=>fauxAssistantMessage(fauxToolCall(name,args),{stopReason:'toolUse'});
    const select=(value:string,actor_id=actor)=>call('act',{actor_id,action:{op:spec.tool,[spec.arg]:value}});
    const refusals:string[]=[];let parent=0,child=0;
    fake.setResponses(Array.from({length:18},()=>async(context,_,__,model)=>{
      if(model.id===defaults.theater.model)return parent++===0?call('assign_task_group',{name:'Survey',actors:[actor],order:'Check the setting.'}):fauxAssistantMessage('Delegated');
      const last=context.messages.at(-1);if(last?.role==='toolResult'&&last.isError)refusals.push(JSON.stringify(last.content));
      switch(child++){
        case 0:return call('read_report');
        case 1:return select(spec.requests[0],other);
        case 2:await bridge.observation(frame(2));return select(spec.requests[0]); // Withdrawn since last read.
        case 3:return call('read_report');
        case 4:await bridge.observation(frame(3));return select(spec.requests[0]);
        case 5:return call('read_report'); // Same snapshot as the receipt.
        case 6:await bridge.observation(frame(4));return call('read_changes');
        case 7:await bridge.observation(frame(5));return call('read_changes',{since:4});
        case 8:return select(spec.requests[1]);
        case 9:await bridge.observation(frame(6));return call('read_report');
        default:return fauxAssistantMessage('Switch checked.');
      }
    }));
    const done=new Promise<void>(ok=>{function finished(l:ChatLine){if(l.thread==='Survey'&&l.event==='agent_reply'){live.off('chat',finished);ok();}}live.on('chat',finished);});
    theater=await openTheater(live,dir,models,defaults,live.state.session!);await theater.send('Delegate the setting check.','setting-fixture');
    const reason='native_setting_order_returned_check_observation';
    for(const [seq,value] of [[3,spec.requests[0]],[5,spec.requests[1]]] as const){
      const cmd=await bridge.command();assert.deepEqual([cmd.kind,cmd.setting_id,cmd.setting_value,cmd.actor_id,cmd.source_snapshot_sequence],[7,spec.wire,value,actor,seq]);
      await bridge.receipt({session_id:link,scene_generation:1,actor_id:actor,command_id:cmd.command_id,simulation_s:seq,stage:8,reason_code:reason});
    }
    await done;assert.equal(refusals.length,2);assert.match(refusals[0],/different commander/);assert.match(refusals[1],/unavailable/);
    const logs=live.chat.filter(l=>l.thread==='Survey');assert.deepEqual(logs.filter(l=>l.text===spec.tool).map(l=>[l.data?.requested[spec.arg],l.data?.native_receipt.reason_code]),spec.requests.map(v=>[v,reason]));
    const reports=logs.filter(l=>l.text==='read_report').map(l=>l.data!.result);
    assert.deepEqual(reports.map(r=>[r.snapshot_sequence,r.own_units[0][canSet],r.own_units[0][observed]]),[[1,true,spec.initial],[2,false,null],[3,true,spec.initial],[6,true,spec.observations[1]]]);
    const [base,delta]=logs.filter(l=>l.text==='read_changes').map(l=>l.data!.result);
    assert.equal(base.battlefield_baseline.state.units[actor][observed],spec.initial);
    const observedChanges={set:{[observed]:spec.observations[0]}};
    assert.deepEqual(delta.battlefield_delta.state_changes,{patch:{units:{patch:{[actor]:{
      ...observedChanges,...(spec.tool==='set_doctrine'?{patch:{resolved_auto_engagement:{set:{auto_attack_surface:false}}}}:{})}}}}});
    if(spec.tool==='set_doctrine'){
      assert.deepEqual(reports[0].own_units[0].doctrine_choices,['hold','tight','free_air','free_air_surface']);
      assert.deepEqual(reports[0].own_units[1].doctrine_choices,['hold','tight','free_air_surface']);
      assert.deepEqual(reports[1].own_units[0].doctrine_choices,[]);
      assert.equal(reports.at(-1)?.own_units[0].resolved_auto_engagement.auto_attack_surface,true);
    }
    live.close();await bridge.assertNoMoreCommandsAfterClose();
    t.diagnostic(`Unassigned and withdrawn requests sent 0 commands. ${spec.requests[0]} acknowledged at snapshot 3; observed ${spec.initial} at 4, ${spec.observations[0]} at 5. ${spec.requests[1]} acknowledged at 5 and observed at 6.`);
  }finally{await theater?.close();live.close();bridge.socket.destroy();await rm(dir,{recursive:true,force:true});}
});
}

test('set_doctrine standing orders: partial update, combined call, and capability gating',{timeout:10000},async()=>{
  assert.throws(()=>validateActInput({actor_id:'ship-1',action:{op:'set_doctrine'}}),/at least one standing order/);
  const playerShip:Row={actor_id:'ship-1',kind:1,tactical_state:{native_actions:['set_doctrine'],doctrine:'tight'},
    resolved_auto_engagement:{auto_attack_surface:false,allow_alignment:true,sprint_and_drift:false,aa_salvo_size:'saturation'}};
  const opponentShip:Row={actor_id:'opp-1',kind:1,tactical_state:{native_actions:['set_doctrine'],doctrine:'tight'},
    resolved_auto_engagement:{auto_attack_surface:false,allow_alignment:true,sprint_and_drift:false}};
  const playerFighter:Row={actor_id:'ftr-1',kind:3,tactical_state:{native_actions:['set_doctrine'],doctrine:'tight'},
    resolved_auto_engagement:{auto_attack_surface:false,fighters_engage_ashm:false}};
  const sub:Row={actor_id:'sub-1',kind:2,tactical_state:{native_actions:['set_doctrine'],doctrine:'tight'},
    resolved_auto_engagement:{auto_attack_surface:false}};

  validateDoctrineUpdate(playerShip,{sprint_and_drift:true,allow_alignment:false,aa_salvo_size:'two'});
  validateDoctrineUpdate(playerShip,{value:'free_air',aa_salvo_size:'one'});
  validateDoctrineUpdate(opponentShip,{sprint_and_drift:true,allow_alignment:false});
  validateDoctrineUpdate(playerFighter,{fighters_engage_ashm:true});
  assert.throws(()=>validateDoctrineUpdate(opponentShip,{aa_salvo_size:'one'}),/aa_salvo_size unavailable/);
  assert.throws(()=>validateDoctrineUpdate(playerShip,{fighters_engage_ashm:true}),/fighters_engage_ashm unavailable/);
  assert.throws(()=>validateDoctrineUpdate(sub,{sprint_and_drift:true}),/sprint_and_drift unavailable/);
  assert.throws(()=>validateDoctrineUpdate(sub,{allow_alignment:false}),/allow_alignment unavailable/);

  const dir=await mkdtemp(join(tmpdir(),'sp-doctrine-orders-')),live=new LiveSession(dir,dir);
  const bridge=await fixtureBridge(live,dir);
  let theater:Awaited<ReturnType<typeof openTheater>>|undefined;
  try{
    const link='doctrine-orders-link';
    await bridge.observation({schema_version:1,session_id:link,scene_generation:1,objective_generation:1,execution_profile_id:'fixture-profile',
      simulation_s:10,snapshot_sequence:1,simulation_rate:1,contacts:[],own_units:[playerShip,playerFighter]});
    live.playEnabled=true;
    const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(s=>({id:s.model,reasoning:true}))});models.setProvider(fake.provider);
    const call=(name:string,args:Row={})=>fauxAssistantMessage(fauxToolCall(name,args),{stopReason:'toolUse'});
    let parent=0,child=0;
    fake.setResponses(Array.from({length:8},()=>async(_ctx,_a,_b,model)=>{
      if(model.id===defaults.theater.model)return parent++===0?call('assign_task_group',{name:'Screen',actors:['ship-1','ftr-1'],order:'Configure standing orders.'}):fauxAssistantMessage('Done');
      switch(child++){
        case 0:return call('act',{actor_id:'ship-1',action:{op:'set_doctrine',sprint_and_drift:true,allow_alignment:false,aa_salvo_size:'two'}});
        case 1:return call('act',{actor_id:'ftr-1',action:{op:'set_doctrine',value:'free_air',fighters_engage_ashm:true}});
        default:return fauxAssistantMessage('Standing orders applied.');
      }
    }));
    const done=new Promise<void>(ok=>{function finished(l:ChatLine){if(l.thread==='Screen'&&l.event==='agent_reply'){live.off('chat',finished);ok();}}live.on('chat',finished);});
    theater=await openTheater(live,dir,models,defaults,live.state.session!);await theater.send('Delegate screen.','doctrine-fixture');

    const cmd1=await bridge.command();
    assert.deepEqual([cmd1.kind,cmd1.actor_id,cmd1.setting_id,cmd1.setting_value,cmd1.sprint_and_drift,cmd1.allow_alignment,cmd1.aa_salvo_size],
      [7,'ship-1','set-doctrine','update',true,false,'two']);
    await bridge.receipt({session_id:link,scene_generation:1,actor_id:'ship-1',command_id:cmd1.command_id,simulation_s:10,stage:8,reason_code:'native_setting_order_returned_check_observation'});

    const cmd2=await bridge.command();
    assert.deepEqual([cmd2.kind,cmd2.actor_id,cmd2.setting_id,cmd2.setting_value,cmd2.fighters_engage_ashm],
      [7,'ftr-1','set-doctrine','free_air',true]);
    await bridge.receipt({session_id:link,scene_generation:1,actor_id:'ftr-1',command_id:cmd2.command_id,simulation_s:10,stage:8,reason_code:'native_setting_order_returned_check_observation'});

    await done;
    live.close();await bridge.assertNoMoreCommandsAfterClose();
  }finally{await theater?.close();live.close();bridge.socket.destroy();await rm(dir,{recursive:true,force:true});}
});

test('set_doctrine actor_ids batch updates multiple units in one call and reports per-unit refusals',{timeout:10000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-doctrine-batch-')),live=new LiveSession(dir,dir);
  const bridge=await fixtureBridge(live,dir);
  let theater:Awaited<ReturnType<typeof openTheater>>|undefined;
  try{
    const link='doctrine-batch-link';
    const mkJet=(actor_id:string,canDoctrine=true,ashm?:boolean):Row=>({
      actor_id,kind:3,identity:{display_name:actor_id},
      tactical_state:{native_actions:canDoctrine?['set_doctrine']:[],doctrine:'tight'},
      resolved_auto_engagement:{auto_attack_surface:false,...(ashm!==undefined?{fighters_engage_ashm:ashm}:{})},
    });
    await bridge.observation({schema_version:1,session_id:link,scene_generation:1,objective_generation:1,execution_profile_id:'fixture-profile',
      simulation_s:10,snapshot_sequence:1,simulation_rate:1,contacts:[],own_units:[
        mkJet('jet-1',true,false),mkJet('jet-2',true,false),mkJet('jet-3',false),mkJet('other-1',true,false),
      ]});
    live.playEnabled=true;
    const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(s=>({id:s.model,reasoning:true}))});models.setProvider(fake.provider);
    const call=(name:string,args:Row={})=>fauxAssistantMessage(fauxToolCall(name,args),{stopReason:'toolUse'});
    const refusals:string[]=[];let parent=0,child=0;
    fake.setResponses(Array.from({length:8},()=>async(context,_a,_b,model)=>{
      if(model.id===defaults.theater.model)return parent++===0?call('assign_task_group',{name:'Strike',actors:['jet-1','jet-2','jet-3'],order:'Set package doctrine.'}):fauxAssistantMessage('Done');
      const last=context.messages.at(-1);if(last?.role==='toolResult'&&last.isError)refusals.push(JSON.stringify(last.content));
      switch(child++){
        case 0:return call('act',{actor_ids:['jet-1','jet-3','jet-2','other-1'],action:{op:'set_doctrine',value:'hold'}});
        case 1:return call('act',{actor_ids:['jet-3','other-1'],action:{op:'set_doctrine',value:'hold'}});
        case 2:return call('act',{actor_ids:['jet-1','jet-2'],action:{op:'set_doctrine',value:'free_air'}});
        default:return fauxAssistantMessage('Batch complete.');
      }
    }));
    const done=new Promise<void>(ok=>{function finished(l:ChatLine){if(l.thread==='Strike'&&l.event==='agent_reply'){live.off('chat',finished);ok();}}live.on('chat',finished);});
    theater=await openTheater(live,dir,models,defaults,live.state.session!);await theater.send('Delegate strike.','doctrine-batch-fixture');

    const cmd1=await bridge.command();
    assert.deepEqual([cmd1.actor_id,cmd1.setting_id,cmd1.setting_value],['jet-1','set-doctrine','hold']);
    await bridge.receipt({session_id:link,scene_generation:1,actor_id:'jet-1',command_id:cmd1.command_id,simulation_s:10,stage:8,reason_code:'native_setting_order_returned_check_observation'});

    const cmd2=await bridge.command();
    assert.deepEqual([cmd2.actor_id,cmd2.setting_id,cmd2.setting_value],['jet-2','set-doctrine','hold']);
    await bridge.receipt({session_id:link,scene_generation:1,actor_id:'jet-2',command_id:cmd2.command_id,simulation_s:10,stage:8,reason_code:'native_setting_order_returned_check_observation'});

    // Mid-batch pause after jet-1 succeeds must still record and return jet-1's receipt alongside jet-2's pause refusal.
    const cmd3=await bridge.command();
    assert.deepEqual([cmd3.actor_id,cmd3.setting_id,cmd3.setting_value],['jet-1','set-doctrine','free_air']);
    await bridge.observation({schema_version:1,session_id:link,scene_generation:1,objective_generation:1,execution_profile_id:'fixture-profile',
      simulation_s:11,snapshot_sequence:2,simulation_rate:0,contacts:[],own_units:[
        mkJet('jet-1',true,false),mkJet('jet-2',true,false),mkJet('jet-3',false),mkJet('other-1',true,false),
      ]});
    await bridge.receipt({session_id:link,scene_generation:1,actor_id:'jet-1',command_id:cmd3.command_id,simulation_s:11,stage:8,reason_code:'native_setting_order_returned_check_observation'});

    await done;
    const logs=live.chat.filter(l=>l.thread==='Strike');
    const batchTools=logs.filter(l=>l.event==='agent_tool'&&l.text==='set_doctrine');
    assert.equal(batchTools.length,2,'recorded both partial-success batch set_doctrine tool events');
    assert.deepEqual(batchTools[0].data?.results.map((r:Row)=>[r.actor_id,r.status]),[['jet-1','ok'],['jet-3','refused'],['jet-2','ok'],['other-1','refused']]);
    assert.deepEqual(batchTools[1].data?.results.map((r:Row)=>[r.actor_id,r.status]),[['jet-1','ok'],['jet-2','refused']]);
    assert.match(batchTools[1].data?.results[1].error,/paused/i);
    assert.equal(refusals.length,1,'all-refused batch returns a tool error');
    assert.match(refusals[0],/jet-3.*unavailable.*other-1.*different commander/);
    assert.equal(logs.filter(l=>l.event==='agent_tool_refused').length,1);
    live.close();await bridge.assertNoMoreCommandsAfterClose();
  }finally{await theater?.close();live.close();bridge.socket.destroy();await rm(dir,{recursive:true,force:true});}
});
