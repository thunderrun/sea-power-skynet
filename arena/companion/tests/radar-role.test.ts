import assert from 'node:assert/strict';import test from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {createModels} from '@earendil-works/pi-ai/models';import {fauxProvider,fauxAssistantMessage,fauxToolCall} from '@earendil-works/pi-ai/providers/faux';
import {LiveSession} from '../host/live.ts';import {openTheater,type ChatLine} from '../host/theater.ts';
import {defaults} from './fixture-settings.ts';import type {Row} from '../shared/replay.ts';import {fixtureBridge} from './fixture-bridge.ts';

test('assigned radar roles recheck the selected choice and observe role power separately from receipts',{timeout:10000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-radar-')),live=new LiveSession(dir,dir);
  const bridge=await fixtureBridge(live,dir);let theater:Awaited<ReturnType<typeof openTheater>>|undefined;
  try{
    const actor='survey-unit',other='peer',link='role-link',air='radar-air-search',surface='radar-surface-search',both=['on','off'];
    const row=(setting_id:string,value:string,choices=both)=>({setting_id,label:setting_id,value,choices});
    const frame=(seq:number)=>({schema_version:1,session_id:link,scene_generation:1,objective_generation:1,execution_profile_id:'fixture-profile',
      simulation_s:seq,snapshot_sequence:seq,simulation_rate:1,contacts:[],own_units:[{actor_id:actor,kind:1,platform_controls:{settings:[
        row(air,seq>=5?'on':'mixed',seq===2?['off']:both),row(surface,seq>=6?'off':'on'),row('sensor-group-optics','on')]}},
        {actor_id:other,kind:1,platform_controls:{settings:[row(air,'off')]}}]});
    await bridge.observation(frame(1));live.playEnabled=true;
    const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(s=>({id:s.model,reasoning:true}))});models.setProvider(fake.provider);
    const call=(name:string,args:Row={})=>fauxAssistantMessage(fauxToolCall(name,args),{stopReason:'toolUse'});
    const set=(role:string,state:string,actor_id=actor)=>call('act',{actor_id,action:{op:'set_radar_role',role,state}});
    let parents=0,child=0;const refused:string[]=[];
    fake.setResponses(Array.from({length:18},()=>async(context,_,__,model)=>{
      if(model.id===defaults.theater.model)return parents++===0?call('assign_task_group',{name:'Survey',actors:[actor],order:'Check the search radar roles.'}):fauxAssistantMessage('Delegated');
      const last=context.messages.at(-1);if(last?.role==='toolResult'&&last.isError)refused.push(JSON.stringify(last.content));
      switch(child++){
        case 0:return call('read_report');
        case 1:return set(air,'on',other);
        case 2:await bridge.observation(frame(2));return set(air,'on'); // Other role and other unit still offer on.
        case 3:await bridge.observation(frame(3));return set(air,'on');
        case 4:return call('read_changes'); // Baseline after the receipt, same native snapshot.
        case 5:await bridge.observation(frame(4));return call('read_changes',{since:3});
        case 6:await bridge.observation(frame(5));return call('read_changes',{since:4});
        case 7:return set(surface,'off');
        case 8:return call('read_report');
        case 9:await bridge.observation(frame(6));return call('read_changes',{since:5});
        default:return fauxAssistantMessage('Radar role reports checked.');
      }
    }));
    const done=new Promise<void>(ok=>{function finished(l:ChatLine){if(l.thread==='Survey'&&l.event==='agent_reply'){live.off('chat',finished);ok();}}live.on('chat',finished);});
    theater=await openTheater(live,dir,models,defaults,live.state.session!);await theater.send('Delegate the radar role check.','radar-role-fixture');
    const reason='native_setting_order_returned_check_observation';
    for(const [seq,role,state] of [[3,air,'on'],[5,surface,'off']] as const){
      const cmd=await bridge.command();assert.deepEqual([cmd.kind,cmd.setting_id,cmd.setting_value,cmd.actor_id,cmd.source_snapshot_sequence],[7,role,state,actor,seq]);
      await bridge.receipt({session_id:link,scene_generation:1,actor_id:actor,command_id:cmd.command_id,simulation_s:seq,stage:8,reason_code:reason});
    }
    await done;assert.equal(refused.length,2);assert.match(refused[0],/different commander/);assert.match(refused[1],/Radar role choice unavailable/);
    const logs=live.chat.filter(l=>l.thread==='Survey');assert.deepEqual(logs.filter(l=>l.text==='set_radar_role').map(l=>[l.data?.requested.role,l.data?.native_receipt.reason_code]),[[air,reason],[surface,reason]]);
    const [opening,afterSurfaceReceipt]=logs.filter(l=>l.text==='read_report').map(l=>l.data!.result.own_units[0].radar_roles);
    assert.deepEqual(opening,{[air]:'mixed',[surface]:'on'});assert.equal(afterSurfaceReceipt[surface],'on');
    const [base,unchanged,airChanged,surfaceChanged]=logs.filter(l=>l.text==='read_changes').map(l=>l.data!.result);
    assert.equal(base.battlefield_baseline.state.units[actor].radar_roles[air],'mixed');assert.deepEqual(unchanged.battlefield_delta.state_changes,{});
    const change=(role:string,value:string)=>({patch:{units:{patch:{[actor]:{patch:{radar_roles:{set:{[role]:value}}}}}}}});
    assert.deepEqual(airChanged.battlefield_delta.state_changes,change(air,'on'));assert.deepEqual(surfaceChanged.battlefield_delta.state_changes,change(surface,'off'));
    live.close();await bridge.assertNoMoreCommandsAfterClose();
    t.diagnostic('Withdrawn air-search on: 0 commands. Air-search on acknowledged at 3; still mixed at 4, observed on at 5. Surface-search off acknowledged at 5 and observed at 6.');
  }finally{await theater?.close();live.close();bridge.socket.destroy();await rm(dir,{recursive:true,force:true});}
});
