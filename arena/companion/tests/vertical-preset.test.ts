import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {createModels} from '@earendil-works/pi-ai/models';
import {fauxProvider,fauxAssistantMessage,fauxToolCall} from '@earendil-works/pi-ai/providers/faux';
import {LiveSession} from '../host/live.ts';import {openTheater,playerReport,type ChatLine} from '../host/theater.ts';
import {defaults} from './fixture-settings.ts';import type {Row} from '../shared/replay.ts';
import {fixtureBridge} from './fixture-bridge.ts';

for(const spec of [
  {action:'set_height',setting:'height-preset',kind:3,valid:{preset_id:'height-1',feet:2000},withdrawn:{preset_id:'height-0',feet:500},measurement:'observed_altitude_ft',before:304.8,after:365.76,feet:[1000,1200]},
  {action:'set_depth',setting:'depth-preset',kind:2,valid:{preset_id:'shallow'},withdrawn:{preset_id:'periscope'},measurement:'observed_depth_ft',before:-30.48,after:-45.72,feet:[100,150]},
] as const){
  test(`delegated ${spec.action}: withdrawn preset sends nothing; native receipt precedes measured change`,{timeout:10000},async t=>{
    const dir=await mkdtemp(join(tmpdir(),'sp-preset-')),live=new LiveSession(dir,dir);
    const bridge=await fixtureBridge(live,dir);let theater:Awaited<ReturnType<typeof openTheater>>|undefined;
    try{
      const link='authored-link',actor='survey-unit';
      function frame(seq:number,height:number){return {schema_version:1,session_id:link,scene_generation:1,objective_generation:1,execution_profile_id:'fixture-profile',
        simulation_s:seq,snapshot_sequence:seq,simulation_rate:1,contacts:[],own_units:[{actor_id:actor,kind:spec.kind,tactical_state:{height_m:height,native_actions:[spec.action],vertical_presets:seq===1?[spec.withdrawn,spec.valid]:[spec.valid]}},
          {actor_id:'other-unit',kind:spec.kind,tactical_state:{native_actions:[spec.action],vertical_presets:[spec.withdrawn]}}]};}
      await bridge.observation(frame(1,spec.before));live.playEnabled=true;
      const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(s=>({id:s.model,reasoning:true}))});models.setProvider(fake.provider);
      const call=(name:string,args:Row)=>fauxAssistantMessage(fauxToolCall(name,args),{stopReason:'toolUse'});
      const preset=(id:string)=>call('act',{actor_id:actor,action:{op:'set_vertical_preset',preset_id:id}});
      let child=0,root=0;let rejected=false;
      fake.setResponses(Array.from({length:12},()=>async(request,_,__,model)=>{
        if(model.id===defaults.theater.model)return root++===0?call('assign_task_group',{name:'Survey',actors:[actor],order:'Select a reported vertical preset.'}):fauxAssistantMessage('Delegated');
        switch(child++){
          case 0:return call('read_report',{});
          case 1:{const unit=live.chat.find(x=>x.thread==='Survey'&&x.text==='read_report')?.data?.result.own_units[0];
            assert.deepEqual(unit.vertical_presets[spec.action],{[spec.withdrawn.preset_id]:'feet' in spec.withdrawn?spec.withdrawn.feet:null,[spec.valid.preset_id]:'feet' in spec.valid?spec.valid.feet:null});assert.equal(unit[spec.measurement],spec.feet[0]);
            // Withdraw a choice after the group sees it. The other unit still offers it.
            await bridge.observation(frame(2,spec.before));return preset(spec.withdrawn.preset_id);}
          case 2:{const last=request.messages.filter(m=>m.role==='toolResult').at(-1);rejected=last?.isError===true;return preset(spec.valid.preset_id);}
          default:return fauxAssistantMessage('Receipt received. Await position observations.');
        }
      }));
      const done=new Promise<void>(ok=>{function finished(l:ChatLine){if(l.thread==='Survey'&&l.event==='agent_reply'){live.off('chat',finished);ok();}}live.on('chat',finished);});
      theater=await openTheater(live,dir,models,defaults,live.state.session!);await theater.send('Delegate the preset check.','preset-fixture');
      const cmd=await bridge.command();assert.equal(rejected,true);assert.equal(cmd.kind,7);assert.equal(cmd.actor_id,actor);assert.equal(cmd.source_snapshot_sequence,2);
      assert.equal(cmd.setting_id,spec.setting);assert.equal(cmd.setting_value,spec.valid.preset_id);
      await bridge.receipt({session_id:link,scene_generation:1,actor_id:actor,command_id:cmd.command_id,simulation_s:2,stage:8,reason_code:'native_setting_order_returned_check_observation'});await done;
      const tools=live.chat.filter(l=>l.thread==='Survey'&&l.text==='set_vertical_preset');assert.equal(tools.length,1);
      assert.equal(tools[0].data?.native_receipt.reason_code,'native_setting_order_returned_check_observation');assert.equal(tools[0].data?.requested.preset_id,spec.valid.preset_id);
      const measured=()=>playerReport(live.snapshot!).own_units[0][spec.measurement];assert.equal(measured(),spec.feet[0]);
      await bridge.observation(frame(3,spec.before));assert.equal(measured(),spec.feet[0]);await bridge.observation(frame(4,spec.after));assert.equal(measured(),spec.feet[1]);
      t.diagnostic(`Survey: withdrawn ${spec.withdrawn.preset_id} rejected before dispatch; ${spec.setting}=${cmd.setting_value} acknowledged at snapshot 2; observed ${spec.feet[0]} ft at snapshot 3 → ${spec.feet[1]} ft at snapshot 4.`);
    }finally{await theater?.close();live.close();bridge.socket.destroy();await rm(dir,{recursive:true,force:true});}
  });
}
