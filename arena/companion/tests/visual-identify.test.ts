import assert from 'node:assert/strict';import test from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {createModels} from '@earendil-works/pi-ai/models';import {fauxProvider,fauxAssistantMessage,fauxToolCall} from '@earendil-works/pi-ai/providers/faux';
import {LiveSession} from '../host/live.ts';import {openTheater,type ChatLine} from '../host/theater.ts';
import {defaults} from './fixture-settings.ts';import type {Row} from '../shared/replay.ts';import {fixtureBridge} from './fixture-bridge.ts';

test('assigned visual identification rechecks the plot fix, observes identification and cancels the owned action',{timeout:10000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-visual-')),live=new LiveSession(dir,dir);
  const bridge=await fixtureBridge(live,dir);let theater:Awaited<ReturnType<typeof openTheater>>|undefined;
  try{
    const actor='survey-unit',peer='peer',link='visual-link',gone='track-1',current='track-2',point={latitude_deg:50,longitude_deg:3};
    const queue=[point,{latitude_deg:51,longitude_deg:4}];
    const controls=(eligible:boolean,cancellable:boolean)=>({settings:[],...(eligible?{can_visual_identify:true}:{}),...(cancellable?{can_cancel_action:true}:{})});
    const frame=(seq:number)=>({schema_version:1,session_id:link,scene_generation:1,objective_generation:1,execution_profile_id:'fixture-profile',
      simulation_s:seq,snapshot_sequence:seq,simulation_rate:1,own_units:[{actor_id:actor,kind:1,
        platform_controls:{...controls(seq!==3&&(seq<5||seq>=7),seq===5||seq===6),waypoints:queue,...(seq===8?{activity:'Heading to waypoint'}:{})},
        tactical_state:seq>=4?{activity:'Aligning'}:{}},{actor_id:peer,kind:1,platform_controls:controls(true,true)}],
      contacts:[{track_id:current,affiliation:0,details:{identification:seq>=6?3:1},...(seq===2?
        {location_kind:0,bearing_sector:{origin_estimate:point,bearing_true_deg:40,half_width_deg:6,display_range_nmi:12}}:
        {location_kind:1,position_estimate:point})},{track_id:seq===1?gone:'track-3',affiliation:0,location_kind:1,position_estimate:point}]});
    await bridge.observation(frame(1));live.playEnabled=true;
    const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(s=>({id:s.model,reasoning:true}))});models.setProvider(fake.provider);
    const call=(name:string,args:Row={})=>fauxAssistantMessage(fauxToolCall(name,args),{stopReason:'toolUse'});
    const identify=(track_id:string,actor_id=actor)=>call('act',{actor_id,action:{op:'visual_identify',track_id}});
    const cancel=(actor_id=actor)=>call('act',{actor_id,action:{op:'cancel_action',action:'visual_identify'}});
    let parents=0,child=0;const refused:string[]=[],received:Row[]=[];
    fake.setResponses(Array.from({length:22},()=>async(context,_,__,model)=>{
      if(model.id===defaults.theater.model)return parents++===0?call('assign_task_group',{name:'Survey',actors:[actor],order:'Check the visual order.'}):fauxAssistantMessage('Delegated');
      const last=context.messages.at(-1),text=last?.role==='toolResult'&&last.content.find(b=>b.type==='text');
      if(text){if(last.isError)refused.push(text.text);else received.push(JSON.parse(text.text));}
      switch(child++){
        case 0:return call('read_report');
        case 1:return identify(current,peer);
        case 2:await bridge.observation(frame(2));return identify(gone);
        case 3:return identify(current); // Only a reported bearing fan remains.
        case 4:await bridge.observation(frame(3));return identify(current); // Fix restored, capability withdrawn.
        case 5:await bridge.observation(frame(4));return identify(current);
        case 6:return call('read_changes');
        case 7:await bridge.observation(frame(5));return call('read_report');
        case 8:await bridge.observation(frame(6));return call('read_changes',{since:5});
        case 9:return cancel(peer); // Cancellable but not assigned to this conversation.
        case 10:return cancel();
        case 11:await bridge.observation(frame(7));return cancel(); // No current cancellable action.
        case 12:return call('read_changes',{since:6});
        case 13:await bridge.observation(frame(8));return call('read_changes',{since:7});
        case 14:return call('read_report');
        case 15:return call('contact_info',{track_id:current});
        default:return fauxAssistantMessage('Observations checked.');
      }
    }));
    const done=new Promise<void>(ok=>{function finished(l:ChatLine){if(l.thread==='Survey'&&l.event==='agent_reply'){live.off('chat',finished);ok();}}live.on('chat',finished);});
    theater=await openTheater(live,dir,models,defaults,live.state.session!);await theater.send('Delegate the visual check.','visual-fixture');
    const cmd=await bridge.command();assert.deepEqual([cmd.kind,cmd.setting_id,cmd.setting_value,cmd.actor_id,cmd.track_id,cmd.source_snapshot_sequence],[7,'visual-identify','start',actor,current,4]);assert.equal(cmd.waypoints,undefined);
    const receipt={session_id:link,scene_generation:1,actor_id:actor,command_id:cmd.command_id,simulation_s:4,stage:8,reason_code:'native_setting_order_returned_check_observation'};
    await bridge.receipt(receipt);
    const stop=await bridge.command();assert.deepEqual([stop.kind,stop.actor_id,stop.setting_id,stop.setting_value,stop.source_snapshot_sequence],[7,actor,'cancel-action','visual_identify',6]);
    for(const k of ['track_id','target_task_id','waypoints'])assert.equal(stop[k],undefined);
    const stopped={...receipt,command_id:stop.command_id,simulation_s:6};await bridge.receipt(stopped);await done;
    assert.equal(refused.length,6);assert.match(refused[0],/different commander/);assert.match(refused[1],/no longer on the current plot \(destroyed or lost\)/);assert.match(refused[2],/bearing-only with no current position estimate/);assert.match(refused[3],/unavailable/);
    assert.match(refused[4],/different commander/);assert.match(refused[5],/No cancellable platform action/);
    const [opening,result,atReceipt,next,changed,stopResult,,activityChange,latest,card]=received;assert.equal(opening.own_units[0].can_visual_identify,true);assert.ok(opening.contacts[gone].position_estimate);
    const stamp={status:'acknowledged',command_id:receipt.command_id,simulation_s:receipt.simulation_s};
    assert.deepEqual(result,{requested:{actor_id:actor,track_id:current},native_receipt:{...stamp,event:'Setting sent'}});
    assert.equal(atReceipt.battlefield_baseline.state.contacts[current].identification,'detected');assert.equal(next.contacts[current].identification,'detected');
    assert.equal(next.own_units[0].can_visual_identify,false);
    const contactChange=changed.battlefield_delta.state_changes.patch.contacts.patch[current];
    assert.deepEqual(contactChange.set,{identification:'identified'});
    assert.deepEqual(card.contact.history.recent_changes.at(-1),{snapshot_sequence:6,simulation_s:6,
      changes:{identification:{previous:'detected',current:'identified'}}});
    assert.equal(next.own_units[0].can_cancel_action,true);assert.deepEqual(stopResult,{requested:{actor_id:actor,action:'visual_identify'},native_receipt:{...stamp,command_id:stopped.command_id,simulation_s:stopped.simulation_s,event:'Setting sent'}});
    for(const [report,activity] of [[opening,null],[next,'Aligning'],[latest,'Heading to waypoint']] as const){
      assert.equal(report.own_units[0].observed_activity,activity);assert.deepEqual(report.own_units[0].queued_waypoints,queue);
    }
    assert.deepEqual(activityChange.battlefield_delta,{base_snapshot_sequence:7,snapshot_sequence:8,simulation_s:8,state_changes:{patch:{units:{patch:{[actor]:{set:{observed_activity:'Heading to waypoint'}}}}}}});
    live.close();await bridge.assertNoMoreCommandsAfterClose();
    t.diagnostic('Vanished and bearing-only tracks: 0 commands. Positioned track: 1 visual order acknowledged at snapshot 4; still detected at 5, first observed identified at 6.');
    t.diagnostic('Survey: 1 cancel-action=visual_identify for its own unit; 0 cancels for its peer or after the cancellation flag cleared.');
    t.diagnostic('Survey report: Aligning → Heading to waypoint. Snapshot 8 delta contained only observed_activity; both queued waypoints were preserved.');
  }finally{await theater?.close();live.close();bridge.socket.destroy();await rm(dir,{recursive:true,force:true});}
});
