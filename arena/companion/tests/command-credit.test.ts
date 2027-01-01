import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createModels} from '@earendil-works/pi-ai/models';
import {fauxAssistantMessage,fauxProvider,fauxToolCall} from '@earendil-works/pi-ai/providers/faux';
import {LiveSession} from '../host/live.ts';
import {openTheater,type ChatLine} from '../host/theater.ts';
import {defaults} from './fixture-settings.ts';
import {fixtureBridge} from './fixture-bridge.ts';

test('an application receipt wakes an unsent command waiting for a native slot',{timeout:8000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-credit-')),live=new LiveSession(dir,dir);
  const bridge=await fixtureBridge(live,dir);
  try{
    await bridge.observation({session_id:'link',execution_profile_id:'fixture-profile',snapshot_sequence:1,simulation_s:2,simulation_rate:1,
      contacts:[],own_units:[{actor_id:'A',tactical_state:{native_actions:['set_doctrine']}}]});
    live.playEnabled=true;
    const sent=Array.from({length:4},()=>live.setDoctrine(live.state.session!,'A','tight','Theater','link'));
    const wire=[];for(let i=0;i<4;i++)wire.push(await bridge.command());
    assert.equal(live.movementCredit(),false);
    const waiting=live.waitForCommandCredit(2000);
    await bridge.receipt({...wire[0],stage:8,reason_code:'native_setting_order_returned_check_observation'});
    await waiting;assert.equal(live.movementCredit(),true);
    for(const command of wire.slice(1))await bridge.receipt({...command,stage:8,reason_code:'native_setting_order_returned_check_observation'});
    await Promise.all(sent);
  }finally{live.close();bridge.socket.destroy();await rm(dir,{recursive:true,force:true});}
});

test('command credit wakes exactly one FIFO waiter per freed slot even on back-to-back receipts and honors AbortSignal',{timeout:8000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-credit-fifo-')),live=new LiveSession(dir,dir);
  const bridge=await fixtureBridge(live,dir);
  try{
    await bridge.observation({session_id:'link',execution_profile_id:'fixture-profile',snapshot_sequence:1,simulation_s:2,simulation_rate:1,
      contacts:[],own_units:[{actor_id:'A',tactical_state:{native_actions:['set_doctrine']}}]});
    live.playEnabled=true;
    const sent=Array.from({length:4},()=>live.setDoctrine(live.state.session!,'A','tight','Theater','link'));
    const wire=[];for(let i=0;i<4;i++)wire.push(await bridge.command());
    const woke:number[]=[];
    const releases:(()=>void)[]=[];
    const abortCtrl=new AbortController();
    const w1=live.waitForCommandCredit(2000).then(r=>{woke.push(1);releases.push(r);});
    const w2=live.waitForCommandCredit(2000).then(r=>{woke.push(2);releases.push(r);});
    const w3=live.waitForCommandCredit(2000).then(r=>{woke.push(3);releases.push(r);});
    const w4=live.waitForCommandCredit(2000).then(r=>{woke.push(4);releases.push(r);});
    const wAbort=live.waitForCommandCredit(2000,abortCtrl.signal);
    const w5=live.waitForCommandCredit(2000).then(r=>{woke.push(5);releases.push(r);});
    const w6=live.waitForCommandCredit(2000).then(r=>{woke.push(6);releases.push(r);});
    // Aborting a parked waiter rejects immediately without consuming a permit.
    abortCtrl.abort();
    await assert.rejects(wAbort,/AI Commander is off/);
    // All 4 receipts arrive back-to-back before any woken waiter refills outstanding: ONLY W1..W4 wake, not W5..W6.
    await Promise.all(wire.map(command=>bridge.receipt({...command,stage:8,reason_code:'native_setting_order_returned_check_observation'})));
    await Promise.all([w1,w2,w3,w4]);
    await new Promise(r=>setTimeout(r,25));
    assert.deepEqual(woke,[1,2,3,4],'back-to-back receipts wake exactly 4 permits, never over-waking W5..W6');
    // Releasing W1's unused permit wakes ONLY W5; releasing W2 wakes W6.
    releases[0]!();
    await w5;
    await new Promise(r=>setTimeout(r,25));
    assert.deepEqual(woke,[1,2,3,4,5]);
    releases[1]!();
    await w6;
    assert.deepEqual(woke,[1,2,3,4,5,6]);
    for(const r of releases)r();
    await Promise.all(sent);
  }finally{live.close();bridge.socket.destroy();await rm(dir,{recursive:true,force:true});}
});

test('a 9-call parallel burst drains through the 4-slot queue even when a queued waiter rejects before dispatch',{timeout:10000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-credit-burst-')),live=new LiveSession(dir,dir);
  const bridge=await fixtureBridge(live,dir);let theater:Awaited<ReturnType<typeof openTheater>>|undefined;
  try{
    await mkdir(join(dir,'matches'),{recursive:true});
    const units=[
      ...['A','B','C','D'].map(actor_id=>({actor_id,resolved_auto_engagement:{auto_attack_surface:false},tactical_state:{native_actions:['set_doctrine']}})),
      {actor_id:'E',tactical_state:{native_actions:['set_doctrine']}},
    ];
    await bridge.observation({session_id:'link',execution_profile_id:'fixture-profile',snapshot_sequence:1,simulation_s:5,simulation_rate:1,
      contacts:[],own_units:units});
    live.playEnabled=true;
    const models=createModels(),fake=fauxProvider({models:[{id:defaults.theater.model,reasoning:true}]});models.setProvider(fake.provider);
    let calls=0;
    fake.setResponses([
      ()=>{
        calls++;
        return fauxAssistantMessage([
          // 4 commands fill all slots; 5th (E: free_air) waits in FIFO queue, wakes on slot 1, rejects in issueMovement,
          // and must immediately wake the 6th waiter so all 8 valid commands drain without stalling or refusing busy.
          fauxToolCall('act',{actor_id:'A',action:{op:'set_doctrine',value:'tight'}}),
          fauxToolCall('act',{actor_id:'B',action:{op:'set_doctrine',value:'tight'}}),
          fauxToolCall('act',{actor_id:'C',action:{op:'set_doctrine',value:'tight'}}),
          fauxToolCall('act',{actor_id:'D',action:{op:'set_doctrine',value:'tight'}}),
          fauxToolCall('act',{actor_id:'E',action:{op:'set_doctrine',value:'free_air'}}),
          fauxToolCall('act',{actor_id:'A',action:{op:'set_doctrine',value:'free_air'}}),
          fauxToolCall('act',{actor_id:'B',action:{op:'set_doctrine',value:'free_air'}}),
          fauxToolCall('act',{actor_id:'C',action:{op:'set_doctrine',value:'free_air'}}),
          fauxToolCall('act',{actor_id:'D',action:{op:'set_doctrine',value:'free_air'}}),
        ],{stopReason:'toolUse'});
      },
      ()=>fauxAssistantMessage('Burst applied.'),
    ]);
    const done=new Promise<void>((ok,fail)=>{
      const timer=setTimeout(()=>fail(Error('Missing reply after burst')),6000);
      function onChat(l:ChatLine){if(l.event==='agent_reply'&&l.thread==='Theater'){clearTimeout(timer);live.off('chat',onChat);ok();}}
      live.on('chat',onChat);
    });
    theater=await openTheater(live,dir,models,defaults,live.state.session!,()=>0);
    await theater.send('Apply burst doctrine updates.','burst-1');
    // Acknowledge all 8 valid commands with staggered delays.
    for(let i=0;i<8;i++){
      const cmd=await bridge.command();
      await new Promise(r=>setTimeout(r,20));
      await bridge.receipt({...cmd,stage:8,reason_code:'native_setting_order_returned_check_observation'});
    }
    await done;
    assert.equal(calls,1);
    const refused=live.chat.filter(l=>l.event==='agent_tool_refused').map(l=>l.text);
    assert.deepEqual(refused,['Doctrine choice unavailable for this unit'],'only E failed validation; zero Native command queue busy refusals');
    const succeeded=live.chat.filter(l=>l.event==='agent_tool'&&l.text==='set_doctrine');
    assert.equal(succeeded.length,8);
  }finally{await theater?.close();live.close();bridge.socket.destroy();await rm(dir,{recursive:true,force:true});}
});
