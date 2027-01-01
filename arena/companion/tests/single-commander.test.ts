import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import test from 'node:test';
import {createModels} from '@earendil-works/pi-ai/models';
import {fauxAssistantMessage,fauxProvider,fauxToolCall} from '@earendil-works/pi-ai/providers/faux';
import {LiveSession} from '../host/live.ts';
import {openTheater} from '../host/theater.ts';
import {checkTeam} from '../host/providers.ts';
import {singleCommanderPolicy} from '../host/commander-prompts.ts';
import {MissionEvents} from '../host/mission-events.ts';
import {sameSettings,sameStoredSettings} from '../shared/settings.ts';
import {defaults} from './fixture-settings.ts';
import {fixtureBridge} from './fixture-bridge.ts';
import type {Row} from '../shared/replay.ts';

for(const side of ['player','opponent'] as const)test(`Single Commander (${side}) validates Theater only, registers full unit/sub/terrain tools without task delegation, and attaches briefing images`,{timeout:10_000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'single-commander-'));await mkdir(join(dir,'matches'));
  const opposing=side==='opponent',live=new LiveSession(dir,dir,opposing?()=>dir:undefined);
  live.state={phase:'live',title:'Fixture',session:side,description:'Survey area.',briefing:opposing?'Opposing survey orders.':'Player briefing.'};
  live.playEnabled=true;
  live.profile={native_settings:[{code:'engagement_range',known:true,value:'native-hover-v1'}]};
  if(!opposing)live.briefingImages=[{key:'chart',mimeType:'image/png',data:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNoaGgAAAMEAYFL09IQAAAAAElFTkSuQmCC'}];
  const frame=(seq:number,reports:Row[])=>{
    live.snapshot={session_id:'wire',scene_generation:1,snapshot_sequence:seq,simulation_s:30+seq,simulation_rate:1,contacts:[],own_units:[{actor_id:'A',kind:1},{actor_id:'B',kind:2,tactical_state:{native_actions:['evade']}}],
      mission_briefing:{initial_orders_chunks:['Survey at noon.'],text_chunks:['Dockside briefing.']},mission_reports:reports};
    live.emit('snapshot',live.snapshot);
  };frame(1,[]);
  const settings={...defaults,singleCommander:true,theater:{...defaults.theater,instructions:'Keep emissions disciplined.'},fleet:{...defaults.fleet,provider:'not-configured'}};
  const models=createModels(),fake=fauxProvider({models:[{id:settings.theater.model,reasoning:true,input:['text','image']}]});models.setProvider(fake.provider);
  await checkTeam(models,settings,side,new AbortController().signal);
  const requests:{system:string;tools:string[];act:string;input:string;hasImage:boolean}[]=[];
  fake.setResponses(Array.from({length:3},()=>async ctx=>{
    const system=ctx.messages.filter(m=>m.role==='system'),tools=system.flatMap(m=>m.toolsAdded??[]);
    const instructions=system.flatMap(m=>[typeof m.content==='string'?m.content:m.content.map(b=>b.text).join('\n'),...Object.values(m.sections??{})]).join('\n');
    const firstUser=ctx.messages.find(m=>m.role==='user');
    const hasImage=Array.isArray(firstUser?.content)&&firstUser.content.some(b=>b.type==='image');
    const lastUser=ctx.messages.findLast(m=>m.role==='user');
    const input=typeof lastUser?.content==='string'?lastUser.content:(lastUser?.content??[]).filter(b=>b.type==='text').map(b=>b.text).join('\n');
    requests.push({system:instructions,tools:tools.map(t=>t.name),act:JSON.stringify(tools.find(t=>t.name==='act')),input,hasImage});
    return fauxAssistantMessage('Review complete.');
  }));
  let wall=0;
  const theater=await openTheater(live,dir,models,settings,side,()=>wall);
  t.after(async()=>{await theater.close();await live.close();await rm(dir,{recursive:true,force:true});});
  const waitReply=async(n:number)=>{while(live.chat.filter(l=>l.event==='agent_reply').length<n)await once(live,'chat');};
  let seq=1;
  frame(++seq,[]);
  if(opposing){
    await new Promise<void>(ok=>setImmediate(ok));
    assert.equal(requests.length,0,'opponent phase applies before its first routine turn');
    wall=10;frame(++seq,[]);
  }
  await waitReply(1);
  assert.deepEqual(requests[0].tools.sort(),[
    'act','contact_info','control_wire_torpedo','evade','flight_deck','formation',
    'lookup_reference','mark_contact','plan','preview_engagement_range',
    'read_changes','read_fuel_range','read_report','sample_terrain',
  ]);
  for(const text of ['Survey area.','Survey at noon.','Keep emissions disciplined.',singleCommanderPolicy(opposing)]){
    assert.ok(requests[0].system.includes(text));
  }
  assert.doesNotMatch(requests[0].system,/assign_task_group|send_message|release_units|delegate_analysis/);
  assert.match(requests[0].system,/contact_destroyed.*weapon_hit/);
  assert.match(requests[0].system,/sprint_and_drift.*set_doctrine/);
  assert.match(requests[0].system,/fighters_engage_ashm: true.*set_doctrine/);
  assert.match(requests[0].system,/MOSS decoy.*control_wire_torpedo/);
  assert.match(requests[0].system,/own_unit_torpedo_inbound.*use evade/);
  assert.match(requests[0].system,/Use sample_terrain for coastal detours/);
  assert.match(requests[0].act,/visual_identify/);
  if(opposing){
    assert.doesNotMatch(requests[0].system,/commander: "Player"|existing assignments|\bhails?\b|radio_identify/i);
    assert.doesNotMatch(requests[0].act+requests[0].input,/radio_identify|radio_results|\bhails?\b/i);
    assert.equal(requests[0].hasImage,false);
  }else{
    assert.match(requests[0].system,/commander: "Player"/);
    assert.match(requests[0].system,/radio_identify hails/);
    assert.match(requests[0].act,/radio_identify/);
    assert.equal(requests[0].hasImage,true);
  }
  assert.ok(singleCommanderPolicy(opposing).indexOf('bearing_only')<singleCommanderPolicy(opposing).indexOf('For submarines:'));
  const opening=JSON.parse(requests[0].input.split('\n').at(-1)!);
  assert.ok(opening.battlefield_baseline.state.units.B.available_actions.includes('evade'));
  assert.ok(!opening.battlefield_baseline.state.units.A.available_actions.includes('evade'));
  assert.equal(opening.battlefield_baseline.assignments,undefined,'Single Commander omits empty task assignments');
});

test('Single Commander receives combat contact bubbles (potential_target, visual_detection) and watched target fix changes',()=>{
  const events=new MissionEvents(undefined,true);
  const shooter={
    actor_id:'DDG-1',kind:1,position:{latitude_deg:35,longitude_deg:15},
    surface_weapons:{known:true,remaining_request_budget:1,entries:[{weapon_id:'harpoon',weapon_type:'Missile',target_roles:'ASuW',reference_range_nmi:60,available_rounds:8,ready_to_launch:true}]},
    native_route:[{point:{latitude_deg:35.2,longitude_deg:15},attack:{track_id:'T-1'}}],
  };
  const base=(seq:number,sim:number,contacts:Row[]):Row=>({
    session_id:'wire',scene_generation:1,snapshot_sequence:seq,simulation_s:sim,simulation_rate:1,
    own_units:[shooter],contacts,battlefield_events:[],
  });
  events.observe(base(1,10,[{
    track_id:'T-1',affiliation:3,age_sim_s:0,location_kind:1,position_estimate:{latitude_deg:36.8,longitude_deg:15},
    details:{reported_type:'surface',identification:2,track_state:1,detections_known:true,detections:[]},
  }]),true);
  const startCursor=events.cursor;
  // Move hostile into weapon range (60 nmi * 1.2 = 72 nmi; 0.8 deg lat = 48 nmi) with a visual sighting.
  events.observe(base(2,20,[{
    track_id:'T-1',affiliation:3,age_sim_s:0,location_kind:1,position_estimate:{latitude_deg:35.8,longitude_deg:15},
    details:{reported_type:'surface',identification:2,track_state:1,detections_known:true,
      detections:[{source:'local',sensor_label:'Visual',age_sim_s:0,observer_actor_id:'DDG-1'}]},
  }]),true);
  const watch=new Set(['T-1']);
  const first=events.pending(startCursor,()=>true,true,watch);
  const relevant=first.immediate.find(e=>e.kind==='contact_became_relevant');
  assert.ok(relevant,'Single Commander Theater wakes on combat bubble entry');
  assert.ok(relevant.reasons.some((r:Row)=>r.kind==='potential_target'&&r.own_weapons[0].actor_id==='DDG-1'));
  assert.ok(relevant.reasons.some((r:Row)=>r.kind==='visual_detection'&&r.observer_actor_ids.includes('DDG-1')));
  // Losing the fix on the planned attack target should also wake Single Commander.
  const midCursor=events.cursor;
  events.observe(base(3,30,[{
    track_id:'T-1',affiliation:3,age_sim_s:40,location_kind:1,position_estimate:{latitude_deg:35.8,longitude_deg:15},
    details:{reported_type:'surface',identification:2,track_state:2},
  }]),true);
  const second=events.pending(midCursor,()=>true,true,watch);
  assert.ok(second.immediate.some(e=>e.kind==='target_fix_lost'&&e.track_id==='T-1'),'Single Commander wakes on target_fix_lost for watched route targets');
  // Self-marking a route-watched contact must not self-wake Single Commander on the next snapshot.
  events.recordContactMark('T-1','neutral',35,undefined);
  const markCursor=events.cursor;
  events.observe(base(4,40,[{
    track_id:'T-1',affiliation:2,age_sim_s:40,location_kind:1,position_estimate:{latitude_deg:35.8,longitude_deg:15},
    details:{reported_type:'surface',identification:2,track_state:2},
  }]),true);
  const afterMark=events.pending(markCursor,()=>true,true,watch);
  assert.equal(afterMark.immediate.some(e=>e.kind==='contact_changed'&&e.track_id==='T-1'),false,'Single Commander does not self-wake on its own mark_contact');
});

test('Single Commander event_context includes attacking units and in-flight weapons on track-only wakes',{timeout:10_000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'single-commander-evctx-'));await mkdir(join(dir,'matches'));
  const live=new LiveSession(dir,dir);
  live.state={phase:'live',title:'Fixture',session:'evctx',description:'',briefing:''};
  live.playEnabled=true;live.profile={native_settings:[]};
  const attacker:Row={
    actor_id:'DDG-1',kind:1,identity:{display_name:'USS Spruance'},position:{latitude_deg:35,longitude_deg:15},
    native_route:[{point:{latitude_deg:35.2,longitude_deg:15},attack:{track_id:'T-1'}}],
  };
  const shot:Row={shot_id:'shot-9',launcher_id:'DDG-1',name:'RGM-84',target_track_id:'T-1'};
  const frame=(seq:number,sim:number,trackState:number)=>{
    live.snapshot={
      session_id:'wire',scene_generation:1,snapshot_sequence:seq,simulation_s:sim,simulation_rate:1,
      own_units:[attacker],own_weapons_in_flight:[shot],
      contacts:[{track_id:'T-1',affiliation:3,age_sim_s:trackState===1?0:45,location_kind:1,position_estimate:{latitude_deg:36.2,longitude_deg:15},
        details:{reported_type:'surface',identification:2,track_state:trackState}}],
      battlefield_events:[],
    };
    live.emit('snapshot',live.snapshot);
  };
  frame(1,30,1);
  const settings={...defaults,singleCommander:true};
  const models=createModels(),fake=fauxProvider({models:[{id:settings.theater.model,reasoning:true}]});models.setProvider(fake.provider);
  const inputs:string[]=[];
  fake.setResponses(Array.from({length:3},()=>async ctx=>{
    const last=ctx.messages.findLast(m=>m.role==='user');
    inputs.push(typeof last?.content==='string'?last.content:(last?.content??[]).filter(b=>b.type==='text').map(b=>b.text).join('\n'));
    return fauxAssistantMessage('Acknowledged.');
  }));
  const theater=await openTheater(live,dir,models,settings,'evctx',()=>0);
  t.after(async()=>{await theater.close();await live.close();await rm(dir,{recursive:true,force:true});});
  const waitReply=async(n:number)=>{while(live.chat.filter(l=>l.event==='agent_reply').length<n)await once(live,'chat');};
  frame(2,31,1);await waitReply(1);
  frame(3,32,2);await waitReply(2);
  const wake=JSON.parse(inputs[1].split('\n').at(-1)!);
  assert.ok(wake.triggering_events.some((e:Row)=>e.kind==='target_fix_lost'&&e.track_id==='T-1'));
  assert.ok(wake.event_context.units['DDG-1'],'event_context includes the unit targeting T-1');
  assert.ok(wake.event_context.own_weapons_in_flight['shot-9'],'event_context includes in-flight weapons targeting T-1');
  // sameSettings compares only active roles in Single Commander mode; sameStoredSettings compares all stored roles for profile dirty tracking.
  assert.equal(sameSettings({...defaults,singleCommander:true},{...defaults,singleCommander:true,fleet:{...defaults.fleet,model:'other'}}),true);
  assert.equal(sameStoredSettings({...defaults,singleCommander:true},{...defaults,singleCommander:true,fleet:{...defaults.fleet,model:'other'}}),false);
  assert.equal(sameSettings({...defaults,singleCommander:true},defaults),false);
  assert.equal(sameSettings({...defaults,singleCommander:true,singleCommanderSlots:'single'},{...defaults,singleCommander:true,singleCommanderSlots:'multi'}),false);
  assert.equal(sameSettings({...defaults,singleCommander:true,singleCommanderTimeoutSeconds:600},{...defaults,singleCommander:true,singleCommanderTimeoutSeconds:900}),false);
});

test('Single Commander can order evasion and wire control for the same boat in one round',{timeout:10_000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'single-commander-wire-'));
  const live=new LiveSession(dir,dir);
  const bridge=await fixtureBridge(live,dir);
  let theater:Awaited<ReturnType<typeof openTheater>>|undefined;
  t.after(async()=>{await theater?.close();live.close();bridge.socket.destroy();await rm(dir,{recursive:true,force:true});});
  const sub:Row={actor_id:'SSN-1',kind:2,identity:{display_name:'USS Los Angeles',class_label:'Los Angeles'},position:{latitude_deg:35,longitude_deg:15},tactical_state:{damage_state:'undamaged',native_actions:['evade']}};
  const torp:Row={shot_id:'shot-1',launcher_id:'SSN-1',name:'Mk 48',on_wire:true,can_control_wire_depth:true,wire_speed_options_knots:[28,40,55]};
  await bridge.observation({
    schema_version:1,session_id:'wire',scene_generation:1,objective_generation:1,execution_profile_id:'fixture-profile',
    snapshot_sequence:1,simulation_s:1,simulation_rate:1,own_units:[sub],contacts:[],own_weapons_in_flight:[torp],
  });
  live.playEnabled=true;
  const models=createModels(),fake=fauxProvider({models:[{id:defaults.theater.model,reasoning:true}]});models.setProvider(fake.provider);
  fake.setResponses([
    fauxAssistantMessage([fauxToolCall('control_wire_torpedo',{actor_id:'SSN-1',depth_ft:300,speed_knots:40}),
      fauxToolCall('evade',{actor_id:'SSN-1',state:'start'})],{stopReason:'toolUse'}),
    fauxAssistantMessage('Evasion started, wire retained.'),
  ]);
  theater=await openTheater(live,dir,models,{...defaults,singleCommander:true},live.state.session!);
  const done=new Promise<void>(ok=>{function reply(row:Row){if(row.event==='agent_reply'){live.off('chat',reply);ok();}}live.on('chat',reply);});
  await theater.send('Evade and set Mk 48 to 300 ft and 40 kt.','wire-cmd');
  const batch=[await bridge.command(),await bridge.command()];
  const cmd=batch.find(c=>c.setting_id==='control-wire-torpedo'),evade=batch.find(c=>c.setting_id==='evade');
  assert.ok(cmd&&evade,'the bridge receives both commands before either receipt');
  assert.equal(evade.actor_id,'SSN-1');assert.equal(evade.setting_value,'start');
  assert.equal(evade.cut_wire,undefined);assert.equal(evade.track_id,undefined);
  assert.equal(cmd.actor_id,'SSN-1');
  assert.equal(cmd.shot_id,'shot-1');
  assert.equal(cmd.wire_depth_ft,300);
  assert.equal(cmd.wire_speed_index,1);
  await bridge.receipt({command_id:cmd.command_id,session_id:'wire',scene_generation:1,actor_id:'SSN-1',stage:8,simulation_s:1,reason_code:'native_wire_torpedo_ordered_check_observation'});
  await bridge.receipt({command_id:evade.command_id,session_id:'wire',scene_generation:1,actor_id:'SSN-1',stage:8,simulation_s:1,reason_code:'native_evasion_started'});
  await done;
});
