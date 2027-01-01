import assert from 'node:assert/strict';import test from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {createModels} from '@earendil-works/pi-ai/models';import {fauxProvider,fauxAssistantMessage,fauxToolCall} from '@earendil-works/pi-ai/providers/faux';
import {LiveSession} from '../host/live.ts';import {openTheater,type ChatLine} from '../host/theater.ts';
import {defaults} from './fixture-settings.ts';import type {Row} from '../shared/replay.ts';import {fixtureBridge} from './fixture-bridge.ts';

test('commander receives same-count track updates and never retains a position for a bearing-only plot',{timeout:10000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-contacts-')),live=new LiveSession(dir,dir);
  const bridge=await fixtureBridge(live,dir);let theater:Awaited<ReturnType<typeof openTheater>>|undefined;
  try{
    const observer='unit-a',origin={latitude_deg:50,longitude_deg:2},estimate={latitude_deg:50.1,longitude_deg:2.1};
    const common={affiliation:0,affiliation_basis:0,age_sim_s:null};
    const plot={...common,track_id:'track-1',location_kind:1,position_estimate:estimate,age_sim_s:1,
      uncertainty_radius_nmi:.01,details:{track_state:1,radar_echo_size:'small',esm_signal_watts:2,
        detected_signatures:[],detections_known:true,detections_truncated:true,detections:[{observer_actor_id:observer,source:'local',sensor_label:'ESM',age_sim_s:1}]}};
    const bearing={...common,track_id:'track-2',location_kind:2,bearing_from_actor_id:observer,bearing_deg:0};
    const fan={origin_estimate:origin,bearing_true_deg:40,half_width_deg:6,display_range_nmi:12};
    const weather={key:'Radar_Weather_Radar',category:'ESM',label:'Airliner Weather Radar'};
    const ownEw={jammed:true,jam_bearings_true_deg:[40],jam_bearings_observed_sim_s:11};
    const jammer={jamming_observed_sim_s:12};
    const updated={...common,track_id:'track-1',affiliation:2,affiliation_basis:4,location_kind:0,bearing_sector:fan,
      electronic_warfare:jammer,
      details:{...plot.details,detected_signatures:[{...weather,private_target:'never export'}]}};
    const frame=(seq:number,contacts:Row[])=>({session_id:'plot-link',scene_generation:1,execution_profile_id:'fixture-profile',
      simulation_s:seq,snapshot_sequence:seq,simulation_rate:1,contacts,own_units:[{actor_id:observer,position:origin,
        electronic_warfare:seq===11?ownEw:seq>11?{jammed:false}:undefined}]});
    await bridge.observation(frame(1,[plot,bearing]));
    await bridge.observation(frame(11,[{...plot,position_estimate:{...estimate,longitude_deg:2.102}},{...bearing,age_sim_s:4}]));live.playEnabled=true;

    const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(s=>({id:s.model,reasoning:true}))});models.setProvider(fake.provider);
    const call=(name:string,args:Row={})=>fauxAssistantMessage(fauxToolCall(name,args),{stopReason:'toolUse'});
    let parents=0,child=0;const received:Row[]=[];let rootView:Row={};
    fake.setResponses(Array.from({length:15},()=>async(context,_,__,model)=>{
      const last=context.messages.at(-1),text=last?.role==='toolResult'&&last.content.find(b=>b.type==='text');
      if(model.id===defaults.theater.model){switch(parents++){
        case 0:return call('read_report');
        case 1:if(text)rootView=JSON.parse(text.text);return call('assign_task_group',{name:'Survey',actors:[observer],order:'Read the player-side plots.'});
        default:return fauxAssistantMessage('Delegated');
      }}
      if(text)received.push(JSON.parse(text.text));
      switch(child++){
        case 0:return call('read_changes');
        case 1:await bridge.observation(frame(12,[{...bearing,age_sim_s:5},updated]));return call('contact_info',{track_id:'track-1'});
        case 2:return call('read_changes',{since:11});
        case 3:return call('read_report');
        case 4:await bridge.observation(frame(13,[{...updated,electronic_warfare:undefined},{...bearing,track_id:'track-3',age_sim_s:6}]));return call('read_changes',{since:12});
        case 5:return call('contact_info',{track_id:'track-2'});
        default:return fauxAssistantMessage('Read the updated plots.');
      }
    }));
    const done=new Promise<void>(ok=>{function finished(l:ChatLine){if(l.thread==='Survey'&&l.event==='agent_reply'){live.off('chat',finished);ok();}}live.on('chat',finished);});
    theater=await openTheater(live,dir,models,defaults,live.state.session!);await theater.send('Check the player-side contacts.','contact-fixture');await done;

    const [baseline,card,update,full,replacement,gone]=received;
    assert.equal(rootView.reported_contacts,2);assert.deepEqual(rootView.contacts,baseline.battlefield_baseline.state.contacts);
    assert.deepEqual(rootView.own_units[0].electronic_warfare,{...ownEw,jam_bearing_basis:'own_sensors'});
    assert.deepEqual(rootView.contacts['track-1'].position_estimate,{...estimate,longitude_deg:2.102});
    assert.equal(rootView.contacts['track-1'].detected_signature_count,0);
    assert.equal(rootView.contacts['track-1'].last_detection_sim_s,10);
    for(const field of ['age_sim_s','history','detections','detected_signatures','radar_echo_size','esm_signal_watts','uncertainty_radius_nmi'])assert.ok(!(field in rootView.contacts['track-1']));
    assert.ok(rootView.contacts['track-1'].apparent_motion.speed_knots>20);
    assert.deepEqual([card.status,card.track_id,card.snapshot_sequence,card.simulation_s],['ok','track-1',12,12]);
    assert.deepEqual(card.contact.detected_signatures,[weather]);assert.deepEqual(card.contact.detections,plot.details.detections);
    assert.equal(card.contact.esm_signal_watts,2);assert.equal(card.contact.radar_echo_size,'small');assert.equal(card.contact.detections_truncated,true);
    assert.deepEqual(card.contact.electronic_warfare,{...jammer,jamming:true});
    assert.equal(card.contact.history.last_positioned_observation.simulation_s,11);assert.ok(!('position_estimate' in card.contact));
    assert.deepEqual(JSON.parse(JSON.stringify(live.chat.find(l=>l.thread==='Survey'&&l.text==='contact_info')?.data?.result)),card);
    const line=rootView.contacts['track-2'];assert.equal(line.location_kind,'bearing_only');assert.equal(line.bearing_deg,0);assert.equal(line.bearing_from_actor_id,observer);assert.ok(!('position_estimate' in line));
    assert.equal(update.battlefield_delta.base_snapshot_sequence,11);
    const diff=update.battlefield_delta.state_changes.patch.contacts;
    assert.deepEqual(Object.keys(diff.patch),['track-1']);const change=diff.patch['track-1'];
    assert.equal(change.set.affiliation,'neutral');assert.equal(change.set.location_kind,'bearing_only');assert.deepEqual(change.set.bearing_sector,fan);
    assert.deepEqual(change.remove.sort(),['apparent_motion','last_detection_sim_s','position_estimate']);
    assert.equal(change.set.detected_signature_count,1);
    assert.deepEqual(change.set.electronic_warfare,{...jammer,jamming:true});
    const unitChange=update.battlefield_delta.state_changes.patch.units.patch[observer].patch.electronic_warfare;
    assert.deepEqual(unitChange.set,{jammed:false});assert.ok(unitChange.remove.includes('jam_bearings_true_deg'));
    assert.equal(full.reported_contacts,2);assert.deepEqual(full.contacts['track-1'].bearing_sector,fan);assert.ok(!('position_estimate' in full.contacts['track-1']));
    const swapped=replacement.battlefield_delta.state_changes.patch.contacts;
    assert.deepEqual(swapped.remove,['track-2']);assert.deepEqual(Object.keys(swapped.set),['track-3']);
    assert.deepEqual(swapped.patch['track-1'].remove,['electronic_warfare']);
    assert.deepEqual(swapped.set['track-3'],line);
    assert.deepEqual(gone,{status:'track_unavailable',track_id:'track-2',simulation_s:13,snapshot_sequence:13});
    t.diagnostic('2 plots throughout: track-1 updated in place and lost its prior fix; the bearing fan had an origin but no contact position. Next delta removed track-2 and added track-3.');
  }finally{await theater?.close();live.close();bridge.socket.destroy();await rm(dir,{recursive:true,force:true});}
});
