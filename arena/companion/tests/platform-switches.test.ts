import assert from 'node:assert/strict';import test from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {createModels} from '@earendil-works/pi-ai/models';import {fauxProvider,fauxAssistantMessage,fauxToolCall} from '@earendil-works/pi-ai/providers/faux';
import {LiveSession} from '../host/live.ts';import {openTheater,type ChatLine} from '../host/theater.ts';
import {defaults} from './fixture-settings.ts';import type {Row} from '../shared/replay.ts';import {fixtureBridge} from './fixture-bridge.ts';

for(const spec of [
  {tool:'set_emcon',id:'emcon',label:'Emission control',kind:1,choices:['on','off'],before:'off',after:'on'},
  {tool:'set_submarine_mast',id:'snorkel',label:'Snorkel mast',kind:2,choices:['raise','lower'],before:'lowered',after:'raised'},
] as const){
test(`assigned ${spec.id} rechecks the fitted choice and observes both changes after receipt`,{timeout:10000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-switch-')),live=new LiveSession(dir,dir);
  const bridge=await fixtureBridge(live,dir);let theater:Awaited<ReturnType<typeof openTheater>>|undefined;
  try{
    const actor='survey-unit',other='other-unit',link='switch-link',[first,second]=spec.choices;
    const setting=(value:string,choices:readonly string[])=>({setting_id:spec.id,label:spec.label,value,choices});
    const unit=(actor_id:string,settings:Row[])=>({actor_id,kind:spec.kind,platform_controls:{settings}});
    const frame=(seq:number)=>({schema_version:1,session_id:link,scene_generation:1,objective_generation:1,execution_profile_id:'fixture-profile',
      simulation_s:seq,snapshot_sequence:seq,simulation_rate:1,contacts:[],own_units:[
        unit(actor,[{setting_id:'sensor-0',label:'Sensor',value:'on',choices:['on','off']},...(seq===2?[]:[setting(seq===6?spec.after:spec.before,seq===3?[second]:spec.choices)])]),
        unit(other,[setting(spec.before,spec.choices)])]});
    await bridge.observation(frame(1));live.playEnabled=true;
    const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(s=>({id:s.model,reasoning:true}))});models.setProvider(fake.provider);
    const call=(name:string,args:Row={})=>fauxAssistantMessage(fauxToolCall(name,args),{stopReason:'toolUse'});
    const set=(state:string,actor_id=actor)=>call('act',{actor_id,action:{op:spec.tool,...(spec.id==='snorkel'?{action:state}:{state})}});
    let parents=0,child=0;const refused:string[]=[];
    fake.setResponses(Array.from({length:20},()=>async(context,_,__,model)=>{
      if(model.id===defaults.theater.model)return parents++===0?call('assign_task_group',{name:'Survey',actors:[actor],order:`Check the ${spec.label} setting.`}):fauxAssistantMessage('Delegated');
      const last=context.messages.at(-1);if(last?.role==='toolResult'&&last.isError)refused.push(JSON.stringify(last.content));
      switch(child++){
        case 0:return call('read_report');
        case 1:return set(first,other);
        case 2:await bridge.observation(frame(2));return set(first); // Setting absent on the assigned unit.
        case 3:return call('read_report');
        case 4:await bridge.observation(frame(3));return set(first); // Setting restored, but the first choice is withdrawn.
        case 5:return call('read_report');
        case 6:await bridge.observation(frame(4));return set(first);
        case 7:return call('read_report'); // Receipt does not update the snapshot.
        case 8:await bridge.observation(frame(5));return call('read_changes');
        case 9:await bridge.observation(frame(6));return call('read_changes',{since:5});
        case 10:return set(second);
        case 11:return call('read_report'); // Second receipt, still the previous observation.
        case 12:await bridge.observation(frame(7));return call('read_report');
        default:return fauxAssistantMessage('Setting checked.');
      }
    }));
    const done=new Promise<void>(ok=>{function finished(l:ChatLine){if(l.thread==='Survey'&&l.event==='agent_reply'){live.off('chat',finished);ok();}}live.on('chat',finished);});
    theater=await openTheater(live,dir,models,defaults,live.state.session!);await theater.send('Delegate the setting check.','switch-fixture');
    const reason='native_setting_order_returned_check_observation';
    for(const [seq,value] of [[4,first],[6,second]] as const){
      const cmd=await bridge.command();assert.deepEqual([cmd.kind,cmd.setting_id,cmd.setting_value,cmd.actor_id,cmd.source_snapshot_sequence],[7,spec.id,value,actor,seq]);
      await bridge.receipt({session_id:link,scene_generation:1,actor_id:actor,command_id:cmd.command_id,simulation_s:seq,stage:8,reason_code:reason});
    }
    await done;assert.equal(refused.length,3);assert.match(refused[0],/different commander/);for(const r of refused.slice(1))assert.match(r,new RegExp(spec.id+' choice unavailable','i'));
    const logs=live.chat.filter(l=>l.thread==='Survey');assert.deepEqual(logs.filter(l=>l.text===spec.tool).map(l=>[l.data?.requested[spec.id==='snorkel'?'action':'state'],l.data?.native_receipt.reason_code]),[[first,reason],[second,reason]]);
    const reports=logs.filter(l=>l.text==='read_report').map(l=>l.data!.result);
    const observed=`observed_${spec.id}`;
    assert.deepEqual(reports.map(r=>[r.snapshot_sequence,r.own_units[0][spec.id+'_choices'],r.own_units[0][observed]]),[[1,spec.choices,spec.before],[2,[],null],[3,[second],spec.before],[4,spec.choices,spec.before],[6,spec.choices,spec.after],[7,spec.choices,spec.before]]);
    const [base,delta]=logs.filter(l=>l.text==='read_changes').map(l=>l.data!.result);assert.equal(base.battlefield_baseline.state.units[actor][observed],spec.before);
    assert.deepEqual(delta.battlefield_delta.state_changes,{patch:{units:{patch:{[actor]:{set:{[observed]:spec.after}}}}}});
    live.close();await bridge.assertNoMoreCommandsAfterClose();
    t.diagnostic(`Unassigned unit, missing ${spec.id}, and withdrawn ${first}: 0 commands. ${first} acknowledged at 4; observed ${spec.before} at 5, ${spec.after} at 6. ${second} acknowledged at 6; observed ${spec.before} at 7.`);
  }finally{await theater?.close();live.close();bridge.socket.destroy();await rm(dir,{recursive:true,force:true});}
});
}
