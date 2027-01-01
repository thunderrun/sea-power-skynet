import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {createModels} from '@earendil-works/pi-ai/models';
import {fauxAssistantMessage,fauxProvider,fauxToolCall} from '@earendil-works/pi-ai/providers/faux';
import {LiveSession} from '../host/live.ts';
import {openTheater,type ChatLine} from '../host/theater.ts';
import type {Row} from '../shared/replay.ts';
import {defaults} from './fixture-settings.ts';
import {fixtureBridge} from './fixture-bridge.ts';

test('a resolved encyclopedia lookup crosses its own wire path and leaves commander delta cursors alone',{timeout:10000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-reference-tool-')),live=new LiveSession(dir,dir);
  const bridge=await fixtureBridge(live,dir,{native_settings:[{code:'reference_lookup',known:true,value:'resolved-v1'}]});
  let theater:Awaited<ReturnType<typeof openTheater>>|undefined;
  try{
    await bridge.observation({execution_profile_id:'fixture-profile',session_id:'link',scene_generation:1,simulation_s:12,simulation_rate:1,snapshot_sequence:12,own_units:[{actor_id:'A'}],contacts:[]});live.playEnabled=true;
    const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(s=>({id:s.model,reasoning:true}))});models.setProvider(fake.provider);
    const call=(name:string,args:Row)=>fauxAssistantMessage(fauxToolCall(name,args),{stopReason:'toolUse'});
    let parent=0,child=0;
    fake.setResponses(Array.from({length:10},()=>async(_,__,___,model)=>{
      if(model.id===defaults.theater.model)switch(parent++){
        case 0:return call('lookup_reference',{query:'Reference fixture'});
        case 1:return call('assign_task_group',{name:'Survey',actors:['A'],order:'Inspect the database card.'});
        default:return fauxAssistantMessage('Done');
      }
      switch(child++){
        case 0:return call('lookup_reference',{query:'vessels:fixture',section:'sensors_ew'});
        case 1:return call('read_changes',{since:12});
        default:return fauxAssistantMessage('Done');
      }
    }));
    theater=await openTheater(live,dir,models,defaults,live.state.session!);
    const done=new Promise<void>(ok=>{function reply(row:ChatLine){if(row.thread==='Survey'&&row.event==='agent_reply'){live.off('chat',reply);ok();}}live.on('chat',reply);});
    await theater.send('Check the database.','check-ref');
    const first=await bridge.referenceRequest();assert.equal(first.name,'Reference fixture');assert.equal(first.section,undefined);
    const card={status:'found',source:'sea_power_resolved_encyclopedia',reference:{reference_id:'vessels:fixture',sections:{overview:{display_name:'Reference fixture'},sensors_ew:{systems:[]}}}};
    bridge.referenceAnswer({request_id:'stale-request',status:'not_found'});
    bridge.referenceAnswer({request_id:first.request_id,...card});
    const second=await bridge.referenceRequest();assert.equal(second.reference_id,'vessels:fixture');assert.equal(second.section,'sensors_ew');
    bridge.referenceAnswer({request_id:second.request_id,status:'reference_unavailable'});
    await done;
    const lookups=live.chat.filter(l=>l.event==='agent_tool'&&l.text==='lookup_reference');
    assert.deepEqual(lookups.map(l=>l.thread),['Theater','Survey']);
    assert.deepEqual(lookups[0].data?.result,card);
    assert.deepEqual(lookups[1].data?.result,{status:'reference_unavailable'});
    assert.equal(live.chat.find(l=>l.text==='read_changes')?.data?.result.battlefield_delta.base_snapshot_sequence,12);
  }finally{await theater?.close();live.close();bridge.socket.destroy();await rm(dir,{recursive:true,force:true});}
});

test('commander can read contact, fuel and stock hover details and finish with text',{timeout:10000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-engagement-range-')),live=new LiveSession(dir,dir);
  const bridge=await fixtureBridge(live,dir,{native_settings:[{code:'engagement_range',known:true,value:'native-hover-v1'}]});
  let theater:Awaited<ReturnType<typeof openTheater>>|undefined;
  try{
    const snapshot={execution_profile_id:'fixture-profile',session_id:'link',scene_generation:1,simulation_s:12,simulation_rate:1,snapshot_sequence:12,
      own_units:[{actor_id:'A',kind:3,tactical_state:{fuel_range:{basis:'recovery_margin',estimate_nmi:25}}}],contacts:[{track_id:'track-7001'}]};
    await bridge.observation(snapshot);live.playEnabled=true;
    const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(s=>({id:s.model,reasoning:true}))});models.setProvider(fake.provider);
    const args={actor_id:'A',weapon_id:'weapon-2',track_id:'track-7001'};
    fake.setResponses([fauxAssistantMessage([
      fauxToolCall('contact_info',{track_id:'track-7001'}),
      fauxToolCall('read_fuel_range',{actor_ids:['A']}),
      fauxToolCall('preview_engagement_range',args),
    ],{stopReason:'toolUse'}),fauxAssistantMessage('Review complete.')]);
    theater=await openTheater(live,dir,models,defaults,live.state.session!);
    const done=new Promise<void>(ok=>{function reply(row:ChatLine){if(row.event==='agent_reply'){live.off('chat',reply);ok();}}live.on('chat',reply);});
    await theater.send('Check the three detail reports.','check-range');
    const {request_id,...request}=await bridge.referenceRequest();
    assert.deepEqual(request,{range_actor_id:'A',range_weapon_id:'weapon-2',range_track_id:'track-7001',scene_generation:1});
    const card={status:'ok',scene_generation:1,observed_simulation_s:12.3,estimated_contact_distance_nmi:8,max_range_nmi:9,min_range_nmi:1,limiting_factor:'terrain'};
    bridge.referenceAnswer({request_id,...card});await done;
    const contact=live.chat.find(l=>l.text==='contact_info')?.data?.result;
    assert.equal(contact?.status,'ok');assert.equal(contact?.track_id,'track-7001');
    assert.equal(live.chat.find(l=>l.text==='read_fuel_range')?.data?.result.results[0].estimate_nmi,25);
    assert.deepEqual(live.chat.find(l=>l.text==='preview_engagement_range')?.data,{args,result:card});
    assert.equal(live.chat.find(l=>l.event==='agent_reply')?.text,'Review complete.');
  }finally{await theater?.close();live.close();bridge.socket.destroy();await rm(dir,{recursive:true,force:true});}
});

test('reference lookups coalesce, cache static results, skip transient failures and never block behind terrain sampling',{timeout:10000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-reference-burst-')),live=new LiveSession(dir,dir);
  const bridge=await fixtureBridge(live,dir,{native_settings:[
    {code:'reference_lookup',known:true,value:'resolved-v1'},
    {code:'terrain_map',known:true,value:'sampled-v1'},
    {code:'engagement_range',known:true,value:'native-hover-v1'},
  ]});
  try{
    await bridge.observation({execution_profile_id:'fixture-profile',session_id:'link',scene_generation:1,simulation_s:12,simulation_rate:1,snapshot_sequence:12,own_units:[{actor_id:'A'}],contacts:[{track_id:'track-7001'}]});
    const session=live.state.session!;
    // Start a slow terrain map first and keep it unanswered while fast queries complete.
    const terrainPromise=live.terrainMap(session,{latitude_deg:37.5,longitude_deg:25.7},3);
    const terrainReq=await bridge.referenceRequest();
    assert.equal(terrainReq.terrain_spacing_nmi,3);

    // Two identical concurrent lookups (with case/whitespace differences) should cross the wire only once.
    const refA=live.referenceLookup(session,{kind:'platform',query:'SA-10 SAM Site',section:'armament'});
    const refB=live.referenceLookup(session,{kind:'platform',query:'  sa-10 sam site ',section:'armament'});
    const rangeP=live.engagementRange(session,'A','weapon-1','track-7001');
    const fast1=await bridge.referenceRequest();
    const fast2=await bridge.referenceRequest();
    const refReq=fast1.name?fast1:fast2;
    const rangeReq=fast1.range_actor_id?fast1:fast2;
    assert.equal(refReq.name,'SA-10 SAM Site');
    assert.equal(rangeReq.range_actor_id,'A');

    // Answer fast queries out of order while terrain is still pending.
    const rangeCard={status:'ok',scene_generation:1,observed_simulation_s:12,estimated_contact_distance_nmi:40,max_range_nmi:65,min_range_nmi:5,limiting_factor:'weapon_travel'};
    const refCard={status:'found',source:'sea_power_resolved_encyclopedia',reference:{reference_id:'land_units:wp_sam_site_sa-10',sections:{armament:{}}}};
    bridge.referenceAnswer({request_id:rangeReq.request_id,...rangeCard});
    bridge.referenceAnswer({request_id:refReq.request_id,...refCard});
    const [gotA,gotB,gotRange]=await Promise.all([refA,refB,rangeP]);
    assert.deepEqual(gotA,refCard);
    assert.deepEqual(gotB,refCard);
    assert.notEqual(gotA,gotB,'coalesced callers receive detached copies');
    assert.deepEqual(gotRange,rangeCard);

    // Cached static lookup resolves immediately without hitting the wire.
    const cached=await live.referenceLookup(session,{kind:'platform',query:'SA-10 SAM Site',section:'armament'});
    assert.deepEqual(cached,refCard);

    // Transient reference_unavailable must not be cached.
    const miss1=live.referenceLookup(session,{kind:'platform',query:'P-3C'});
    const missReq1=await bridge.referenceRequest();
    bridge.referenceAnswer({request_id:missReq1.request_id,status:'reference_unavailable'});
    assert.deepEqual(await miss1,{status:'reference_unavailable'});
    const miss2=live.referenceLookup(session,{kind:'platform',query:'P-3C'});
    const missReq2=await bridge.referenceRequest();
    const p3Card={status:'found',source:'sea_power_resolved_encyclopedia',reference:{reference_id:'aircraft:us_p-3c',sections:{}}};
    bridge.referenceAnswer({request_id:missReq2.request_id,...p3Card});
    assert.deepEqual(await miss2,p3Card);

    // Finally complete the slow terrain query.
    const terrainCard={status:'ok',scene_generation:1,spacing_nmi:3,rows:Array(15).fill('.'.repeat(15))};
    bridge.referenceAnswer({request_id:terrainReq.request_id,...terrainCard});
    assert.deepEqual(await terrainPromise,terrainCard);
  }finally{live.close();bridge.socket.destroy();await rm(dir,{recursive:true,force:true});}
});
