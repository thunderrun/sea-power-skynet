import assert from 'node:assert/strict';import test from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {createModels} from '@earendil-works/pi-ai/models';import {fauxProvider,fauxAssistantMessage,fauxToolCall} from '@earendil-works/pi-ai/providers/faux';
import {LiveSession} from '../host/live.ts';import {openTheater,type ChatLine} from '../host/theater.ts';
import {defaults} from './fixture-settings.ts';import type {Row} from '../shared/replay.ts';import {fixtureBridge} from './fixture-bridge.ts';

test('assigned sensor power uses the exact group or device choice and observes changes after acknowledgement',{timeout:10000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-sensor-power-')),live=new LiveSession(dir,dir);
  const bridge=await fixtureBridge(live,dir);let theater:Awaited<ReturnType<typeof openTheater>>|undefined;
  try{
    const actor='survey-unit',other='peer',link='sensor-link',group='sensor-group-optics',device='sensor-2',both=['on','off'];
    const row=(setting_id:string,label:string,value:string,choices=both)=>({setting_id,label,value,choices});
    const frame=(seq:number)=>({schema_version:1,session_id:link,scene_generation:1,objective_generation:1,execution_profile_id:'fixture-profile',
      simulation_s:seq,snapshot_sequence:seq,simulation_rate:1,contacts:[],own_units:[{actor_id:actor,kind:1,platform_controls:{settings:[
        row(group,'Optics',seq>=5?'on':'mixed',seq===2?['off']:both),row(device,'Survey sensor',seq>=6?'off':'on'),
        {...row('sensor-0','Group member','off'),covered_by_sensor_group:true},row('sensor-group-active-sonar','Sonar mode','off'),
        {...row('sensor-3','Towed system','stowed',['deploy','retract']),powered:false},row('radar-air-search','Radar role','on'),row('emcon','Emission control','off')]}},
        {actor_id:other,kind:5,platform_controls:{settings:[row(group,'Optics','off'),row('sensor-9','Peer device','off')]}}]});
    await bridge.observation(frame(1));live.playEnabled=true;
    const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(s=>({id:s.model,reasoning:true}))});models.setProvider(fake.provider);
    const call=(name:string,args:Row={})=>fauxAssistantMessage(fauxToolCall(name,args),{stopReason:'toolUse'});
    const set=(setting_id:string,state:string,actor_id=actor)=>call('act',{actor_id,action:{op:'set_sensor_power',setting_id,state}});
    let parents=0,child=0;const refused:string[]=[];
    fake.setResponses(Array.from({length:20},()=>async(context,_,__,model)=>{
      if(model.id===defaults.theater.model)return parents++===0?call('assign_task_group',{name:'Survey',actors:[actor],order:'Check the sensor power controls.'}):fauxAssistantMessage('Delegated');
      const last=context.messages.at(-1);if(last?.role==='toolResult'&&last.isError)refused.push(JSON.stringify(last.content));
      switch(child++){
        case 0:return call('read_report');
        case 1:return set(group,'on',other);
        case 2:return set('sensor-9','on'); // Only offered by the other unit.
        case 3:return set('sensor-0','on'); // Covered by the group, though the raw row lists on/off.
        case 4:return set('sensor-group-active-sonar','on'); // A mode switch, not a power group.
        case 5:await bridge.observation(frame(2));return set(group,'on'); // Withdrawn since last read.
        case 6:await bridge.observation(frame(3));return set(group,'on');
        case 7:return call('read_report'); // Already acknowledged, same observation.
        case 8:await bridge.observation(frame(4));return call('read_changes');
        case 9:await bridge.observation(frame(5));return call('read_changes',{since:4});
        case 10:return set(device,'off');
        case 11:return call('read_report');
        case 12:await bridge.observation(frame(6));return call('read_changes',{since:5});
        default:return fauxAssistantMessage('Power observations checked.');
      }
    }));
    const done=new Promise<void>(ok=>{function finished(l:ChatLine){if(l.thread==='Survey'&&l.event==='agent_reply'){live.off('chat',finished);ok();}}live.on('chat',finished);});
    theater=await openTheater(live,dir,models,defaults,live.state.session!);await theater.send('Delegate the sensor power check.','sensor-power-fixture');
    const reason='native_setting_order_returned_check_observation';
    for(const [seq,id,value] of [[3,group,'on'],[5,device,'off']] as const){
      const cmd=await bridge.command();assert.deepEqual([cmd.kind,cmd.setting_id,cmd.setting_value,cmd.actor_id,cmd.source_snapshot_sequence],[7,id,value,actor,seq]);
      await bridge.receipt({session_id:link,scene_generation:1,actor_id:actor,command_id:cmd.command_id,simulation_s:seq,stage:8,reason_code:reason});
    }
    await done;assert.equal(refused.length,5);assert.match(refused[0],/different commander/);assert.match(refused[4],/choice unavailable/);
    const logs=live.chat.filter(l=>l.thread==='Survey');assert.deepEqual(logs.filter(l=>l.text==='set_sensor_power').map(l=>[l.data?.requested.setting_id,l.data?.native_receipt.reason_code]),[[group,reason],[device,reason]]);
    const [opening,groupReceipt,deviceReceipt]=logs.filter(l=>l.text==='read_report').map(l=>l.data!.result.own_units[0].sensor_power);
    assert.deepEqual(opening,{[group]:'mixed',[device]:{label:'Survey sensor',observed_power:'on'}});
    assert.equal(groupReceipt[group],'mixed');assert.equal(deviceReceipt[device].observed_power,'on');
    const [base,groupChange,deviceChange]=logs.filter(l=>l.text==='read_changes').map(l=>l.data!.result);
    assert.equal(base.battlefield_baseline.state.units[actor].sensor_power[group],'mixed');
    assert.deepEqual(groupChange.battlefield_delta.state_changes,{patch:{units:{patch:{[actor]:{patch:{sensor_power:{set:{[group]:'on'}}}}}}}});
    assert.deepEqual(deviceChange.battlefield_delta.state_changes,{patch:{units:{patch:{[actor]:{patch:{sensor_power:{patch:{[device]:{set:{observed_power:'off'}}}}}}}}}});
    live.close();await bridge.assertNoMoreCommandsAfterClose();
    t.diagnostic('Withdrawn group choice: 0 commands. Group on acknowledged at 3; still mixed at 4, observed on at 5. Device off acknowledged at 5 and observed at 6.');
  }finally{await theater?.close();live.close();bridge.socket.destroy();await rm(dir,{recursive:true,force:true});}
});
