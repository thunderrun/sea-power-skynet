import assert from 'node:assert/strict';import test from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {createModels} from '@earendil-works/pi-ai/models';import {fauxProvider,fauxAssistantMessage,fauxToolCall} from '@earendil-works/pi-ai/providers/faux';
import {LiveSession} from '../host/live.ts';import {openTheater,type ChatLine} from '../host/theater.ts';
import {defaults} from './fixture-settings.ts';import type {Row} from '../shared/replay.ts';import {fixtureBridge} from './fixture-bridge.ts';

test('assigned contact mark rejects a vanished track and keeps the receipt separate from plot affiliation',{timeout:10000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-mark-')),live=new LiveSession(dir,dir);
  const bridge=await fixtureBridge(live,dir);let theater:Awaited<ReturnType<typeof openTheater>>|undefined;
  try{
    const actor='survey-unit',peer='peer',link='mark-link',gone='track-1',current='track-2';
    const unit=(actor_id:string,eligible:boolean)=>({actor_id,kind:1,...(eligible?{platform_controls:{settings:[]}}:{})});
    const frame=(seq:number)=>({schema_version:1,session_id:link,scene_generation:1,objective_generation:1,execution_profile_id:'fixture-profile',
      simulation_s:seq,snapshot_sequence:seq,simulation_rate:1,own_units:[unit(actor,seq!==3),unit(peer,true)],
      contacts:[{track_id:current,affiliation:seq>=6?2:0,affiliation_basis:seq>=6?4:0,location_kind:2,bearing_from_actor_id:actor,bearing_deg:90},
        {track_id:seq===1?gone:'track-3',affiliation:0,location_kind:0}]});
    await bridge.observation(frame(1));live.playEnabled=true;
    const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(s=>({id:s.model,reasoning:true}))});models.setProvider(fake.provider);
    const call=(name:string,args:Row={})=>fauxAssistantMessage(fauxToolCall(name,args),{stopReason:'toolUse'});
    const mark=(track_id:string)=>call('mark_contact',{track_id,affiliation:'neutral'});
    const inspect=()=>call('contact_info',{track_id:current});
    let parents=0,child=0;const refused:string[]=[],received:Row[]=[];
    fake.setResponses(Array.from({length:16},()=>async(context,_,__,model)=>{
      if(model.id===defaults.theater.model)return parents++===0?call('assign_task_group',{name:'Survey',actors:[actor],order:'Check the player plot mark.'}):fauxAssistantMessage('Delegated');
      const last=context.messages.at(-1),text=last?.role==='toolResult'&&last.content.find(b=>b.type==='text');
      if(text){if(last.isError)refused.push(text.text);else received.push(JSON.parse(text.text));}
      switch(child++){
        case 0:return call('read_report');
        case 1:await bridge.observation(frame(2));return mark(gone);
        case 2:await bridge.observation(frame(3));return mark(current);
        case 3:await bridge.observation(frame(4));return mark(current);
        case 4:return inspect(); // Acknowledged, same observation.
        case 5:await bridge.observation(frame(5));return inspect();
        case 6:await bridge.observation(frame(6));return call('read_changes',{since:1});
        case 7:return inspect();
        default:return fauxAssistantMessage('Plot checked.');
      }
    }));
    const done=new Promise<void>(ok=>{function finished(l:ChatLine){if(l.thread==='Survey'&&l.event==='agent_reply'){live.off('chat',finished);ok();}}live.on('chat',finished);});
    theater=await openTheater(live,dir,models,defaults,live.state.session!);await theater.send('Delegate the contact mark check.','mark-fixture');
    const cmd=await bridge.command();assert.deepEqual([cmd.kind,cmd.setting_id,cmd.setting_value,cmd.actor_id,cmd.track_id,cmd.source_snapshot_sequence],[7,'mark-contact','neutral',actor,current,4]);
    const receipt={session_id:link,scene_generation:1,actor_id:actor,command_id:cmd.command_id,simulation_s:4,stage:8,reason_code:'native_setting_order_returned_check_observation'};
    await bridge.receipt(receipt);await done;
    assert.equal(refused.length,2);assert.match(refused[0],/current player-side track/);assert.match(refused[1],/unavailable/);
    const [opening,result,atReceipt,unchanged,updated,identified]=received;assert.ok(opening.contacts[gone]);assert.equal('can_mark_contact' in opening.own_units[0],false);
    const stamp={status:'acknowledged',command_id:receipt.command_id,simulation_s:receipt.simulation_s};
    assert.deepEqual(result,{requested:{track_id:current,affiliation:'neutral'},native_receipt:{...stamp,event:'Setting sent'}});
    const before=atReceipt.contact;assert.equal(before.affiliation,'unknown');assert.deepEqual(before.history.recent_contact_receipts,[]);
    assert.equal(unchanged.contact.affiliation,'unknown');
    assert.deepEqual(unchanged.contact.history.recent_contact_receipts,[{kind:'designation_receipt',requested_affiliation:'neutral',simulation_s:4,actor_id:actor,source_snapshot_sequence:4}]);
    const observed=updated.battlefield_delta.state_changes.patch.contacts.patch[current];
    assert.deepEqual(observed.set,{affiliation:'neutral',affiliation_basis:'controlled_side_plot'});
    assert.deepEqual(identified.contact.history.recent_changes[0].changes.affiliation,{previous:'unknown',current:'neutral'});
    live.close();await bridge.assertNoMoreCommandsAfterClose();
    t.diagnostic('Vanished track: 0 commands. Current bearing-only track: 1 neutral mark, acknowledged at 4. Plot still unknown at 5; observed neutral at 6.');
  }finally{await theater?.close();live.close();bridge.socket.destroy();await rm(dir,{recursive:true,force:true});}
});

test('Theater can mark contacts using a delegated AI unit without self-waking on contact_changed, skipping player-controlled units',{timeout:10000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-theater-mark-')),live=new LiveSession(dir,dir);
  const bridge=await fixtureBridge(live,dir);let theater:Awaited<ReturnType<typeof openTheater>>|undefined;
  try{
    const delegated='ship-1',playerShip='ship-2',link='mark-theater-link',track='track-7001';
    const point=(longitude_deg:number)=>({latitude_deg:12.9,longitude_deg});
    const makeFrame=(seq:number,sim:number,affiliation:number,identification=1)=>({
      schema_version:1,session_id:link,scene_generation:1,objective_generation:1,execution_profile_id:'fixture-profile',
      simulation_s:sim,snapshot_sequence:seq,simulation_rate:1,
      own_units:[
        {actor_id:playerShip,kind:1,identity:{display_name:'Manual Ship'},player_controlled:true,position:point(43.0),platform_controls:{settings:[]}},
        {actor_id:delegated,kind:1,identity:{display_name:'Yorktown CG-48'},position:point(43.1),platform_controls:{settings:[]},
          surface_weapons:{known:true,entries:[{weapon_id:'weapon-9',weapon_type:'Missile',target_roles:'ASuW',available_rounds:8,reference_range_nmi:80}]}},
      ],
      contacts:[{track_id:track,affiliation,affiliation_basis:affiliation===3?4:0,location_kind:1,position_estimate:point(43.2),age_sim_s:1,
        details:{reported_type:'surface',identification,track_state:1},...(identification===3?{classification:{label:'P6'}}:{})}],
    });
    await bridge.observation(makeFrame(1,1,0));live.playEnabled=true;
    const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(s=>({id:s.model,reasoning:true}))});models.setProvider(fake.provider);
    const call=(name:string,args:Row)=>fauxAssistantMessage(fauxToolCall(name,args),{stopReason:'toolUse'});
    const theaterErrors:string[]=[];let step=0;
    fake.setResponses(Array.from({length:12},()=>async(context,_,__,model)=>{
      if(model.id!==defaults.theater.model)return fauxAssistantMessage('Task ready.');
      const last=context.messages.at(-1),text=last?.role==='toolResult'&&last.content.find(b=>b.type==='text');
      if(text&&last.isError)theaterErrors.push(text.text);
      switch(step++){
        case 0:return call('assign_task_group',{name:'Strait',actors:[delegated],order:'Hold the strait.'});
        case 1:return call('mark_contact',{track_id:track,affiliation:'hostile'});
        default:return fauxAssistantMessage('Marked.');
      }
    }));
    const nextReply=(thread:string)=>new Promise<void>((ok,fail)=>{
      const timer=setTimeout(()=>{live.off('chat',listen);fail(Error(`No reply from ${thread}`));},3000);
      function listen(l:ChatLine){if(l.thread===thread&&l.event==='agent_reply'){clearTimeout(timer);live.off('chat',listen);ok();}}live.on('chat',listen);
    });
    theater=await openTheater(live,dir,models,defaults,live.state.session!);
    const openingDone=Promise.all([nextReply('Theater'),nextReply('Strait')]);
    await bridge.observation(makeFrame(2,31,0));
    const cmd=await bridge.command();
    assert.deepEqual([cmd.kind,cmd.setting_id,cmd.setting_value,cmd.actor_id,cmd.track_id],[7,'mark-contact','hostile',delegated,track]);
    await bridge.receipt({session_id:link,scene_generation:1,actor_id:delegated,command_id:cmd.command_id,simulation_s:31.5,stage:8,reason_code:'native_setting_order_returned_check_observation'});
    await openingDone;
    assert.equal(theaterErrors.length,0);

    // Plot affiliation flips to hostile: task group wakes via contact_became_relevant, but Theater does NOT self-wake on contact_changed.
    const theaterPromptsBefore=live.chat.filter(l=>l.thread==='Theater'&&l.event==='agent_prompt').length;
    const taskWake=nextReply('Strait');
    await bridge.observation(makeFrame(3,32,3,1));
    await taskWake;
    await bridge.observation(makeFrame(4,50,3,1));
    await new Promise(r=>setTimeout(r,80));
    assert.equal(live.chat.filter(l=>l.thread==='Theater'&&l.event==='agent_prompt').length,theaterPromptsBefore,
      'Theater does not wake on contact_changed caused by its own mark_contact');
    const taskPrompt=live.chat.filter(l=>l.thread==='Strait'&&l.event==='agent_prompt').at(-1)!;
    assert.equal(JSON.parse(taskPrompt.text.split('\n')[1]).triggering_events[0].kind,'contact_became_relevant');

    // A later genuine sensor identification (detected -> identified) still wakes Theater after settle window.
    const theaterIdWake=nextReply('Theater');
    await bridge.observation(makeFrame(5,52,3,3));
    await bridge.observation(makeFrame(6,68,3,3));
    await theaterIdWake;
    const theaterIdPrompt=live.chat.filter(l=>l.thread==='Theater'&&l.event==='agent_prompt').at(-1)!;
    assert.equal(JSON.parse(theaterIdPrompt.text.split('\n')[1]).triggering_events[0].kind,'contact_changed');
  }finally{await theater?.close();live.close();bridge.socket.destroy();await rm(dir,{recursive:true,force:true});}
});
