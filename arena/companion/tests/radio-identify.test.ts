import assert from 'node:assert/strict';import test from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {createModels} from '@earendil-works/pi-ai/models';import {fauxProvider,fauxAssistantMessage,fauxToolCall} from '@earendil-works/pi-ai/providers/faux';
import {LiveSession} from '../host/live.ts';import {openTheater,type ChatLine} from '../host/theater.ts';
import {radioResult} from '../host/radio.ts';
import {defaults} from './fixture-settings.ts';import type {Row} from '../shared/replay.ts';import {fixtureBridge} from './fixture-bridge.ts';

test('assigned radio caller refuses a vanished track and returns the bridge outcome for a current plot',{timeout:10000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-radio-')),live=new LiveSession(dir,dir);
  const bridge=await fixtureBridge(live,dir);let theater:Awaited<ReturnType<typeof openTheater>>|undefined;
  try{
    const actor='survey-unit',peer='other-unit',link='radio-link',gone='track-1',current='track-2';
    const caller=(actor_id:string,eligible:boolean)=>({actor_id,kind:1,radio_identify:{availability:eligible?2:1,reason:eligible?1:0}});
    const frame=(seq:number)=>({schema_version:1,session_id:link,scene_generation:1,objective_generation:1,execution_profile_id:'fixture-profile',
      simulation_s:seq,snapshot_sequence:seq,simulation_rate:1,own_units:[caller(actor,seq!==3),caller(peer,true)],
      contacts:[{track_id:current,affiliation:0,location_kind:2,bearing_from_actor_id:actor,bearing_deg:90,
        details:{identification:1,...(seq>=5?{hail_attempted:true}:{})}},...(seq===1?[{track_id:gone,location_kind:0,affiliation:0}]:[])]});
    await bridge.observation(frame(1));live.playEnabled=true;
    const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(s=>({id:s.model,reasoning:true}))});models.setProvider(fake.provider);
    const call=(name:string,args:Row={})=>fauxAssistantMessage(fauxToolCall(name,args),{stopReason:'toolUse'});
    const hail=(track_ids:string[],actor_id=actor)=>call('act',{actor_id,action:{op:'radio_identify',track_ids}});
    let parents=0,child=0;const refused:string[]=[],received:Row[]=[];
    fake.setResponses(Array.from({length:16},()=>async(context,_,__,model)=>{
      if(model.id===defaults.theater.model)return parents++===0?call('assign_task_group',{name:'Survey',actors:[actor],order:'Check the current radio contact.'}):fauxAssistantMessage('Delegated');
      const last=context.messages.at(-1),text=last?.role==='toolResult'&&last.content.find(b=>b.type==='text');
      if(text){if(last.isError)refused.push(text.text);else received.push(JSON.parse(text.text));}
      switch(child++){
        case 0:return call('read_report');
        case 1:return hail([current],peer);
        case 2:await bridge.observation(frame(2));return hail([gone]);
        case 3:return hail([current,gone]); // No partial dispatch of the valid member.
        case 4:await bridge.observation(frame(3));return hail([current]);
        case 5:await bridge.observation(frame(4));return hail([current]);
        case 6:return call('contact_info',{track_id:current});
        case 7:await bridge.observation(frame(5));return call('contact_info',{track_id:current});
        default:return fauxAssistantMessage('Radio outcome received.');
      }
    }));
    const done=new Promise<void>(ok=>{function finished(l:ChatLine){if(l.thread==='Survey'&&l.event==='agent_reply'){live.off('chat',finished);ok();}}live.on('chat',finished);});
    theater=await openTheater(live,dir,models,defaults,live.state.session!);await theater.send('Delegate the radio check.','radio-fixture');
    const cmd=await bridge.command();assert.deepEqual([cmd.kind,cmd.actor_id,cmd.track_ids,cmd.source_snapshot_sequence],[6,actor,[current],4]);assert.equal(cmd.track_id,undefined);
    const batch=[{track_id:current,outcome:5}];await bridge.receipt({session_id:link,scene_generation:1,actor_id:actor,command_id:cmd.command_id,
      simulation_s:4,stage:8,reason_code:'radio_batch_processed',radio_identifications:batch});await done;
    assert.equal(refused.length,4);assert.match(refused[0],/different commander/);for(const r of refused.slice(1,3))assert.match(r,/current player-side tracks/);assert.match(refused[3],/unavailable for this caller/);
    const [opening,result,atReceipt,later]=received;assert.equal(opening.own_units[0].can_radio_identify,true);assert.ok(opening.contacts[gone]);
    assert.equal(result.native_receipt.status,'acknowledged');assert.equal(result.native_receipt.radio_identifications,undefined);
    assert.deepEqual(result.radio_results,[{track_id:current,outcome:'reply_received'}]);
    assert.equal(atReceipt.contact.identification,'detected');assert.equal(atReceipt.contact.location_kind,'bearing_only');
    assert.equal(atReceipt.contact.hail_attempted,undefined);assert.equal(later.contact.hail_attempted,true);
    assert.deepEqual(later.contact.history.recent_contact_receipts,[{kind:'hail_receipt',outcome:'reply_received',simulation_s:4,actor_id:actor,source_snapshot_sequence:4}]);
    assert.equal(later.contact.identification,'detected');
    live.close();await bridge.assertNoMoreCommandsAfterClose();
    t.diagnostic('Vanished track: 0 commands. Current bearing-only track: 1 hail; bridge outcome 5 returned as reply_received. Player plot still reported detected.');
  }finally{await theater?.close();live.close();bridge.socket.destroy();await rm(dir,{recursive:true,force:true});}
});

test('radioResult includes immediate player-plot identification fields on reply_received',()=>{
  const formatted=radioResult({radio_identifications:[
    {track_id:'track-1',outcome:5,affiliation:2,identification:3,classification:{label:'Merchant',detail_label:'Container Ship',basis:1}},
    {track_id:'track-2',outcome:3},
  ]});
  assert.deepEqual(formatted,{radio_results:[
    {track_id:'track-1',outcome:'reply_received',affiliation:'neutral',identification:'identified',classification:{label:'Merchant',detail_label:'Container Ship',basis:'controlled_side_plot'}},
    {track_id:'track-2',outcome:'no_response'},
  ]});
});
