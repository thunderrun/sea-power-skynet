import assert from 'node:assert/strict';import test from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {createModels} from '@earendil-works/pi-ai/models';import {fauxProvider,fauxAssistantMessage,fauxToolCall} from '@earendil-works/pi-ai/providers/faux';
import {LiveSession} from '../host/live.ts';import {openTheater,type ChatLine} from '../host/theater.ts';
import {defaults} from './fixture-settings.ts';import type {Row} from '../shared/replay.ts';import {fixtureBridge} from './fixture-bridge.ts';

test('assigned sonar mode uses group and device choices and waits for observed mode after receipt',{timeout:10000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-sonar-mode-')),live=new LiveSession(dir,dir);
  const bridge=await fixtureBridge(live,dir);let theater:Awaited<ReturnType<typeof openTheater>>|undefined;
  try{
    const actor='survey-unit',peer='peer',link='sonar-link',group='sensor-group-active-sonar',device='mode-sensor-tow-0';
    const row=(setting_id:string,value:string,choices:string[])=>({setting_id,label:setting_id,value,choices});
    const unit=(actor_id:string,settings:Row[])=>({actor_id,kind:2,platform_controls:{settings}});
    const frame=(seq:number)=>({schema_version:1,session_id:link,scene_generation:1,objective_generation:1,execution_profile_id:'fixture-profile',
      simulation_s:seq,snapshot_sequence:seq,simulation_rate:1,contacts:[],own_units:[unit(actor,[
        row(group,seq>=5?'on':'mixed',['on','off']),row(device,seq>=6?'active':'passive',seq===2?[]:['active','passive']),
        {...row('mode-sensor-1','active',['active','passive']),covered_by_sensor_group:true},row('sensor-group-sonar','on',['on','off'])]),
        unit(peer,[row(device,'passive',['active','passive'])])]});
    await bridge.observation(frame(1));live.playEnabled=true;
    const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(s=>({id:s.model,reasoning:true}))});models.setProvider(fake.provider);
    const call=(name:string,args:Row={})=>fauxAssistantMessage(fauxToolCall(name,args),{stopReason:'toolUse'});
    const set=(setting_id:string,mode:string,actor_id=actor)=>call('act',{actor_id,action:{op:'set_sonar_mode',setting_id,mode}});
    let parents=0,child=0;const refused:string[]=[];
    fake.setResponses(Array.from({length:20},()=>async(context,_,__,model)=>{
      if(model.id===defaults.theater.model)return parents++===0?call('assign_task_group',{name:'Survey',actors:[actor],order:'Check the sonar mode controls.'}):fauxAssistantMessage('Delegated');
      const last=context.messages.at(-1);if(last?.role==='toolResult'&&last.isError)refused.push(JSON.stringify(last.content));
      switch(child++){
        case 0:return call('read_report');
        case 1:return set(device,'active',peer);
        case 2:return set(group,'active');
        case 3:return set(device,'on');
        case 4:return set('mode-sensor-1','passive');
        case 5:await bridge.observation(frame(2));return set(device,'active');
        case 6:await bridge.observation(frame(3));return set(group,'on');
        case 7:return call('read_changes'); // Group receipt received, snapshot still unchanged.
        case 8:await bridge.observation(frame(4));return call('read_changes',{since:3});
        case 9:await bridge.observation(frame(5));return call('read_changes',{since:4});
        case 10:return set(device,'active');
        case 11:return call('read_report');
        case 12:await bridge.observation(frame(6));return call('read_changes',{since:5});
        default:return fauxAssistantMessage('Mode observations checked.');
      }
    }));
    const done=new Promise<void>(ok=>{function finished(l:ChatLine){if(l.thread==='Survey'&&l.event==='agent_reply'){live.off('chat',finished);ok();}}live.on('chat',finished);});
    theater=await openTheater(live,dir,models,defaults,live.state.session!);await theater.send('Delegate the sonar check.','sonar-mode-fixture');
    const reason='native_setting_order_returned_check_observation';
    for(const [seq,id,mode] of [[3,group,'on'],[5,device,'active']] as const){
      const cmd=await bridge.command();assert.deepEqual([cmd.kind,cmd.setting_id,cmd.setting_value,cmd.actor_id,cmd.source_snapshot_sequence],[7,id,mode,actor,seq]);
      await bridge.receipt({session_id:link,scene_generation:1,actor_id:actor,command_id:cmd.command_id,simulation_s:seq,stage:8,reason_code:reason});
    }
    await done;assert.equal(refused.length,5);assert.match(refused[0],/different commander/);for(const r of refused.slice(1))assert.match(r,/Sonar mode choice unavailable/);
    const logs=live.chat.filter(l=>l.thread==='Survey');assert.deepEqual(logs.filter(l=>l.text==='set_sonar_mode').map(l=>[l.data?.requested.setting_id,l.data?.requested.mode,l.data?.native_receipt.reason_code]),[[group,'on',reason],[device,'active',reason]]);
    const [opening,afterDeviceReceipt]=logs.filter(l=>l.text==='read_report').map(l=>l.data!.result.own_units[0].sonar_modes);
    assert.deepEqual(opening,{[group]:'mixed',[device]:{label:device,observed_mode:'passive'}});
    assert.equal(afterDeviceReceipt[device].observed_mode,'passive');
    const [base,unchanged,groupChanged,deviceChanged]=logs.filter(l=>l.text==='read_changes').map(l=>l.data!.result);
    assert.equal(base.battlefield_baseline.state.units[actor].sonar_modes[group],'mixed');assert.deepEqual(unchanged.battlefield_delta.state_changes,{});
    assert.deepEqual(groupChanged.battlefield_delta.state_changes,{patch:{units:{patch:{[actor]:{patch:{sonar_modes:{set:{[group]:'on'}}}}}}}});
    assert.deepEqual(deviceChanged.battlefield_delta.state_changes,{patch:{units:{patch:{[actor]:{patch:{sonar_modes:{patch:{[device]:{set:{observed_mode:'active'}}}}}}}}}});
    live.close();await bridge.assertNoMoreCommandsAfterClose();
    t.diagnostic('Withdrawn device choice: 0 commands. Group on acknowledged at 3; still mixed at 4, observed on at 5. Device active acknowledged at 5; observed passive until snapshot 6.');
  }finally{await theater?.close();live.close();bridge.socket.destroy();await rm(dir,{recursive:true,force:true});}
});
