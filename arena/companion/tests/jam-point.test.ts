import assert from 'node:assert/strict';import test from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {createModels} from '@earendil-works/pi-ai/models';import {fauxProvider,fauxAssistantMessage,fauxToolCall} from '@earendil-works/pi-ai/providers/faux';
import {LiveSession} from '../host/live.ts';import {openTheater,type ChatLine} from '../host/theater.ts';
import {defaults} from './fixture-settings.ts';import type {Row} from '../shared/replay.ts';import {fixtureBridge} from './fixture-bridge.ts';

test('assigned jam supports point and contact targets, rechecks can_jam and cancels the bridge-owned jam',{timeout:10000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-point-')),live=new LiveSession(dir,dir);
  const bridge=await fixtureBridge(live,dir);let theater:Awaited<ReturnType<typeof openTheater>>|undefined;
  try{
    const actor='survey-unit',peer='peer',link='point-link',area={kind:'area_center',area_id:'area-7'};
    const center=(longitude_deg:number)=>({latitude_deg:50,longitude_deg});
    const unit=(actor_id:string,available:boolean,cancellable:boolean)=>({actor_id,kind:1,platform_controls:{settings:[],...(available?{can_jam:true}:{}),...(cancellable?{can_cancel_action:true,jamming_active:true,jamming_track_ids:['track-2']}:{})}});
    const frame=(seq:number)=>({schema_version:1,session_id:link,scene_generation:1,objective_generation:1,execution_profile_id:'fixture-profile',
      simulation_s:seq,snapshot_sequence:seq,simulation_rate:1,own_units:[unit(actor,seq!==2,seq===4),unit(peer,true,true)],
      mission_areas:{known:true,reason_code:'native_side_area_centers',entries:[{area_id:area.area_id,label:'Survey',moving:true,completed:false,center:center(seq)}]},
      contacts:[{track_id:'track-1',location_kind:2,bearing_from_actor_id:actor,bearing_deg:90},
        {track_id:'track-2',location_kind:1,position_estimate:center(seq)}]});
    await bridge.observation(frame(1));live.playEnabled=true;
    const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(s=>({id:s.model,reasoning:true}))});models.setProvider(fake.provider);
    const call=(name:string,args:Row={})=>fauxAssistantMessage(fauxToolCall(name,args),{stopReason:'toolUse'});
    const request=(target:Row,actor_id=actor)=>call('act',{actor_id,action:{op:'jam',target}});
    const jamTrack=(track_id:string,actor_id=actor)=>call('act',{actor_id,action:{op:'jam',target:{track_id}}});
    const cancel=(actor_id=actor)=>call('act',{actor_id,action:{op:'cancel_action',action:'jam'}});
    let parents=0,child=0;const refused:string[]=[],received:Row[]=[];
    fake.setResponses(Array.from({length:20},()=>async(context,_,__,model)=>{
      if(model.id===defaults.theater.model)return parents++===0?call('assign_task_group',{name:'Survey',actors:[actor],order:'Check the point order.'}):fauxAssistantMessage('Delegated');
      const last=context.messages.at(-1),text=last?.role==='toolResult'&&last.content.find(b=>b.type==='text');
      if(text){if(last.isError)refused.push(text.text);else received.push(JSON.parse(text.text));}
      switch(child++){
        case 0:return call('read_report');
        case 1:return request(area,peer);
        case 2:await bridge.observation(frame(2));return request({kind:'coordinates',...center(1)}); // Capability withdrawn since the last read.
        case 3:return call('read_report');
        case 4:await bridge.observation(frame(3));return request({kind:'contact_estimate',track_id:'track-1'});
        case 5:return jamTrack('track-1'); // Bearing-only track rejected for contact jam.
        case 6:return request(area);
        case 7:return jamTrack('track-2'); // Positioned track dispatches jam-track.
        case 8:await bridge.observation(frame(4));return call('read_report');
        case 9:return cancel(peer);
        case 10:return cancel();
        case 11:await bridge.observation(frame(5));return cancel();
        default:return fauxAssistantMessage('Receipt checked.');
      }
    }));
    const done=new Promise<void>(ok=>{function finished(l:ChatLine){if(l.thread==='Survey'&&l.event==='agent_reply'){live.off('chat',finished);ok();}}live.on('chat',finished);});
    theater=await openTheater(live,dir,models,defaults,live.state.session!);await theater.send('Delegate the point order check.','jam-point-fixture');
    const cmd=await bridge.command();assert.deepEqual([cmd.kind,cmd.setting_id,cmd.setting_value,cmd.actor_id,cmd.waypoints,cmd.source_snapshot_sequence],[7,'jam-point','start',actor,[center(3)],3]);
    for(const k of ['track_id','navigation_policy','target_task_id'])assert.equal(cmd[k],undefined);
    const receipt={session_id:link,scene_generation:1,actor_id:actor,command_id:cmd.command_id,simulation_s:3,stage:8,reason_code:'native_setting_order_returned_check_observation'};
    await bridge.receipt(receipt);
    const trackCmd=await bridge.command();assert.deepEqual([trackCmd.kind,trackCmd.setting_id,trackCmd.setting_value,trackCmd.actor_id,trackCmd.track_id,trackCmd.source_snapshot_sequence],[7,'jam-track','start',actor,'track-2',3]);
    assert.equal(trackCmd.waypoints,undefined);
    const trackReceipt={...receipt,command_id:trackCmd.command_id};await bridge.receipt(trackReceipt);
    const stop=await bridge.command();
    assert.deepEqual([stop.kind,stop.setting_id,stop.setting_value,stop.actor_id,stop.source_snapshot_sequence],[7,'cancel-action','jam',actor,4]);
    for(const k of ['track_id','target_task_id','waypoints'])assert.equal(stop[k],undefined);
    const stopped={...receipt,command_id:stop.command_id,simulation_s:4};await bridge.receipt(stopped);await done;
    assert.equal(refused.length,6);assert.match(refused[0],/different commander/);assert.match(refused[1],/Point jamming unavailable/);assert.match(refused[2],/bearing-only with no current position estimate/);
    assert.match(refused[3],/bearing-only with no current position estimate/);assert.match(refused[4],/different commander/);assert.match(refused[5],/No cancellable platform action/);
    const [opening,withdrawn,result,trackResult,cancellable,cancelResult]=received;assert.equal(opening.own_units[0].can_jam,true);assert.equal(opening.own_units[0].active_jamming,null);assert.equal(withdrawn.own_units[0].can_jam,false);assert.equal(withdrawn.own_units[0].active_jamming,undefined);
    const stamp={status:'acknowledged',command_id:receipt.command_id,simulation_s:receipt.simulation_s};
    assert.deepEqual(result,{requested:{actor_id:actor,target:area},native_receipt:{...stamp,event:'Setting sent'}});
    assert.deepEqual(trackResult,{requested:{actor_id:actor,target:{track_id:'track-2'}},native_receipt:{...stamp,command_id:trackReceipt.command_id,event:'Setting sent'}});
    assert.equal(cancellable.own_units[0].can_cancel_action,true);assert.deepEqual(cancellable.own_units[0].active_jamming,{active:true,track_ids:['track-2']});assert.deepEqual(cancelResult,{requested:{actor_id:actor,action:'jam'},native_receipt:{...stamp,command_id:stopped.command_id,simulation_s:stopped.simulation_s,event:'Setting sent'}});
    live.close();await bridge.assertNoMoreCommandsAfterClose();
    t.diagnostic('Withdrawn can_jam: 0 commands. Restored at snapshot 3: 1 jam-point + 1 jam-track; exact native receipts delivered to Survey.');
    t.diagnostic('Survey: 1 cancel-action=jam for the assigned unit; 0 cancels for its peer or after the cancellation flag cleared.');
  }finally{await theater?.close();live.close();bridge.socket.destroy();await rm(dir,{recursive:true,force:true});}
});
