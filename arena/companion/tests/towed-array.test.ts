import assert from 'node:assert/strict';import test from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {createModels} from '@earendil-works/pi-ai/models';import {fauxProvider,fauxAssistantMessage,fauxToolCall} from '@earendil-works/pi-ai/providers/faux';
import {LiveSession,trimSnapshotForDisk} from '../host/live.ts';import {openTheater,type ChatLine} from '../host/theater.ts';
import {defaults} from './fixture-settings.ts';import type {Row} from '../shared/replay.ts';import {fixtureBridge} from './fixture-bridge.ts';

test('assigned array dispatches only a current choice; deploy and retract receipts precede physical completion',{timeout:10000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-array-')),live=new LiveSession(dir,dir);
  const bridge=await fixtureBridge(live,dir);let theater:Awaited<ReturnType<typeof openTheater>>|undefined;
  try{
    const actor='survey-unit',peer='peer',link='array-link',id='sensor-2',second='sensor-tow-0',both=['deploy','retract'];
    const physical=['stowed','stowed','stowed','deploying','deployed','retracting','stowed'];
    const tow=(setting_id:string,value:string,powered:boolean,choices=both)=>({setting_id,label:'Array',value,powered,choices,minimum_deploy_knots:5,maximum_deploy_knots:25});
    const unit=(actor_id:string,settings:Row[])=>({actor_id,kind:2,platform_controls:{settings}});
    const frame=(seq:number)=>({schema_version:1,session_id:link,scene_generation:1,objective_generation:1,execution_profile_id:'fixture-profile',
      simulation_s:seq,snapshot_sequence:seq,simulation_rate:1,contacts:[],own_units:[unit(actor,[
        tow(id,physical[seq-1],seq===4||seq===5,seq===2?['retract']:both),tow(second,'unknown',false),
        {setting_id:'sensor-1',label:'Sensor',value:'on',choices:['on','off']}]),unit(peer,[tow(id,'stowed',false)])]});
    await bridge.observation(frame(1));live.playEnabled=true;
    const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(s=>({id:s.model,reasoning:true}))});models.setProvider(fake.provider);
    const call=(name:string,args:Row={})=>fauxAssistantMessage(fauxToolCall(name,args),{stopReason:'toolUse'});
    const set=(state:string,system_id=id,actor_id=actor)=>call('act',{actor_id,action:{op:'set_towed_array',system_id,state}});
    let parents=0,child=0;const refused:string[]=[];
    fake.setResponses(Array.from({length:20},()=>async(context,_,__,model)=>{
      if(model.id===defaults.theater.model)return parents++===0?call('assign_task_group',{name:'Survey',actors:[actor],order:'Check the array controls.'}):fauxAssistantMessage('Delegated');
      const last=context.messages.at(-1);if(last?.role==='toolResult'&&last.isError)refused.push(JSON.stringify(last.content));
      switch(child++){
        case 0:return call('read_report');
        case 1:return set('deploy',id,peer);
        case 2:return set('deploy','sensor-1');
        case 3:await bridge.observation(frame(2));return set('deploy'); // Other array still offers deploy.
        case 4:await bridge.observation(frame(3));return set('deploy');
        case 5:return call('read_changes'); // Same snapshot as the deploy receipt.
        case 6:await bridge.observation(frame(4));return call('read_changes',{since:3});
        case 7:await bridge.observation(frame(5));return call('read_changes',{since:4});
        case 8:return set('retract');
        case 9:return call('read_report'); // Same snapshot as the retract receipt.
        case 10:await bridge.observation(frame(6));return call('read_changes',{since:5});
        case 11:await bridge.observation(frame(7));return call('read_changes',{since:6});
        default:return fauxAssistantMessage('Array observations checked.');
      }
    }));
    const done=new Promise<void>(ok=>{function finished(l:ChatLine){if(l.thread==='Survey'&&l.event==='agent_reply'){live.off('chat',finished);ok();}}live.on('chat',finished);});
    theater=await openTheater(live,dir,models,defaults,live.state.session!);await theater.send('Delegate the array check.','towed-array-fixture');
    const reason='native_setting_order_returned_check_observation';
    for(const [seq,state] of [[3,'deploy'],[5,'retract']] as const){
      const cmd=await bridge.command();assert.deepEqual([cmd.kind,cmd.setting_id,cmd.setting_value,cmd.actor_id,cmd.source_snapshot_sequence],[7,id,state,actor,seq]);
      await bridge.receipt({session_id:link,scene_generation:1,actor_id:actor,command_id:cmd.command_id,simulation_s:seq,stage:8,reason_code:reason});
    }
    await done;assert.equal(refused.length,3);assert.match(refused[0],/different commander/);for(const r of refused.slice(1))assert.match(r,/Towed array choice unavailable/);
    const logs=live.chat.filter(l=>l.thread==='Survey');assert.deepEqual(logs.filter(l=>l.text==='set_towed_array').map(l=>[l.data?.requested.state,l.data?.native_receipt.reason_code]),both.map(v=>[v,reason]));
    const [opening,afterRetract]=logs.filter(l=>l.text==='read_report').map(l=>l.data!.result.own_units[0]);
    assert.deepEqual(Object.keys(opening.towed_arrays),[id,second]);assert.deepEqual(Object.keys(opening.sensor_power),['sensor-1']);
    assert.deepEqual(opening.towed_arrays[id],{label:'Array',observed_deployment:'stowed',powered:false,minimum_deploy_knots:5,maximum_deploy_knots:25,choices:both});
    assert.equal(afterRetract.towed_arrays[id].observed_deployment,'deployed');
    const [afterDeploy,...updates]=logs.filter(l=>l.text==='read_changes').map(l=>l.data!.result);
    assert.equal(afterDeploy.battlefield_baseline.state.units[actor].towed_arrays[id].observed_deployment,'stowed');
    assert.deepEqual(updates.map(p=>p.battlefield_delta.state_changes.patch.units.patch[actor].patch.towed_arrays.patch[id].set),[
      {observed_deployment:'deploying',powered:true},{observed_deployment:'deployed'},{observed_deployment:'retracting',powered:false},{observed_deployment:'stowed'}]);
    live.close();await bridge.assertNoMoreCommandsAfterClose();
    t.diagnostic('Withdrawn deploy: 0 commands. Deploy receipt at 3 (stowed), deploying at 4, deployed at 5. Retract receipt at 5 (deployed), retracting at 6, stowed at 7.');
  }finally{await theater?.close();live.close();bridge.socket.destroy();await rm(dir,{recursive:true,force:true});}
});

test('assigned towed decoy stays separate from towed_arrays and sensor_power, dispatches deploy/retract, and persists in disk snapshots',{timeout:10000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-decoy-')),live=new LiveSession(dir,dir);
  const bridge=await fixtureBridge(live,dir);let theater:Awaited<ReturnType<typeof openTheater>>|undefined;
  try{
    const actor='ff-1',peer='ff-2',link='decoy-link',id='decoy-tow-0',both=['deploy','retract'];
    const physical=['systemretracted','systemretracted','systemretracted','deploying','deployed','retracting','systemretracted'];
    const decoy=(value:string,powered:boolean,choices=both)=>({setting_id:id,label:'AN/SLQ-25 Nixie',value,powered,choices,minimum_deploy_knots:5,maximum_deploy_knots:25});
    const unit=(actor_id:string,settings:Row[])=>({actor_id,kind:1,platform_controls:{settings}});
    const frame=(seq:number)=>({schema_version:1,session_id:link,scene_generation:1,objective_generation:1,execution_profile_id:'fixture-profile',
      simulation_s:seq,snapshot_sequence:seq,simulation_rate:1,contacts:[],own_units:[
        unit(actor,[decoy(physical[seq-1],seq===4||seq===5,seq===2?['retract']:both),{setting_id:'sensor-tow-0',label:'SQR-18',value:'stowed',powered:false,choices:both}]),
        unit(peer,[{setting_id:'sensor-1',label:'Sonar',value:'on',choices:['on','off']}]),
      ]});
    // Disk snapshot trimming keeps decoy-tow-0 for replay inspection while dropping non-towed sensor-1.
    const trimmed=trimSnapshotForDisk(frame(4),[],false);
    assert.deepEqual(trimmed.own_units[0].platform_controls.settings.map((s:Row)=>s.setting_id),[id,'sensor-tow-0']);
    assert.equal(trimmed.own_units[1].platform_controls?.settings,undefined);

    await bridge.observation(frame(1));live.playEnabled=true;
    const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(s=>({id:s.model,reasoning:true}))});models.setProvider(fake.provider);
    const call=(name:string,args:Row={})=>fauxAssistantMessage(fauxToolCall(name,args),{stopReason:'toolUse'});
    const set=(state:string,system_id=id,actor_id=actor)=>call('act',{actor_id,action:{op:'set_towed_decoy',system_id,state}});
    let parents=0,child=0;const refused:string[]=[];
    fake.setResponses(Array.from({length:16},()=>async(context,_,__,model)=>{
      if(model.id===defaults.theater.model)return parents++===0?call('assign_task_group',{name:'SAG',actors:[actor],order:'Check the towed decoy.'}):fauxAssistantMessage('Delegated');
      const last=context.messages.at(-1);if(last?.role==='toolResult'&&last.isError)refused.push(JSON.stringify(last.content));
      switch(child++){
        case 0:return call('read_report');
        case 1:return set('deploy','sensor-tow-0'); // Towed sonar is not a towed decoy ID.
        case 2:await bridge.observation(frame(2));return set('deploy'); // Deploy choice withdrawn.
        case 3:await bridge.observation(frame(3));return set('deploy');
        case 4:await bridge.observation(frame(4));return call('read_changes',{since:1});
        case 5:await bridge.observation(frame(5));return set('retract');
        case 6:await bridge.observation(frame(6));return call('read_changes',{since:4});
        default:return fauxAssistantMessage('Towed decoy checked.');
      }
    }));
    const done=new Promise<void>(ok=>{function finished(l:ChatLine){if(l.thread==='SAG'&&l.event==='agent_reply'){live.off('chat',finished);ok();}}live.on('chat',finished);});
    theater=await openTheater(live,dir,models,defaults,live.state.session!);await theater.send('Delegate decoy check.','towed-decoy-fixture');
    const reason='native_setting_order_returned_check_observation';
    for(const [seq,state] of [[3,'deploy'],[5,'retract']] as const){
      const cmd=await bridge.command();assert.deepEqual([cmd.kind,cmd.setting_id,cmd.setting_value,cmd.actor_id,cmd.source_snapshot_sequence],[7,id,state,actor,seq]);
      await bridge.receipt({session_id:link,scene_generation:1,actor_id:actor,command_id:cmd.command_id,simulation_s:seq,stage:8,reason_code:reason});
    }
    await done;
    assert.equal(refused.length,2);
    assert.match(refused[0],/Not a towed decoy device ID/);
    assert.match(refused[1],/Towed decoy choice unavailable/);
    const logs=live.chat.filter(l=>l.thread==='SAG');
    const opening=logs.find(l=>l.text==='read_report')!.data!.result.own_units;
    assert.deepEqual(Object.keys(opening[0].towed_decoys),[id]);
    assert.deepEqual(Object.keys(opening[0].towed_arrays),['sensor-tow-0']);
    assert.ok(opening[0].available_actions.includes('set_towed_decoy'));
    assert.equal(opening[1].towed_decoys,undefined,'units without towed decoys omit towed_decoys');
    assert.ok(!opening[1].available_actions.includes('set_towed_decoy'));
    const updates=logs.filter(l=>l.text==='read_changes').map(l=>l.data!.result.battlefield_delta.state_changes.patch.units.patch[actor].patch.towed_decoys.patch[id].set);
    assert.deepEqual(updates,[{observed_deployment:'deploying',powered:true},{observed_deployment:'retracting',powered:false}]);
    live.close();await bridge.assertNoMoreCommandsAfterClose();
  }finally{await theater?.close();live.close();bridge.socket.destroy();await rm(dir,{recursive:true,force:true});}
});

test('towed sonar search_depth projects on towed_arrays and supports depth-only and atomic deploy+depth orders',{timeout:10000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-tow-depth-')),live=new LiveSession(dir,dir);
  const bridge=await fixtureBridge(live,dir);let theater:Awaited<ReturnType<typeof openTheater>>|undefined;
  try{
    const actor='ff-1',link='depth-link',id='sensor-tow-0';
    const frame=(seq:number,deployed:boolean,depth:string)=>({schema_version:1,session_id:link,scene_generation:1,objective_generation:1,execution_profile_id:'fixture-profile',
      simulation_s:seq,snapshot_sequence:seq,simulation_rate:1,contacts:[],own_units:[{actor_id:actor,kind:1,platform_controls:{settings:[
        {setting_id:id,label:'SQR-18',value:deployed?'deployed':'stowed',powered:deployed,choices:['deploy','retract'],minimum_deploy_knots:5,maximum_deploy_knots:25},
        {setting_id:`depth-${id}`,label:'SQR-18 search depth',value:depth,choices:['above_layer','below_layer']},
      ]}}]});
    await bridge.observation(frame(1,false,'above_layer'));live.playEnabled=true;
    const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(s=>({id:s.model,reasoning:true}))});models.setProvider(fake.provider);
    const call=(name:string,args:Row={})=>fauxAssistantMessage(fauxToolCall(name,args),{stopReason:'toolUse'});
    let parents=0,child=0;const refused:string[]=[];
    fake.setResponses(Array.from({length:12},()=>async(context,_,__,model)=>{
      if(model.id===defaults.theater.model)return parents++===0?call('assign_task_group',{name:'SAG',actors:[actor],order:'Check towed search depth.'}):fauxAssistantMessage('Delegated');
      const last=context.messages.at(-1);if(last?.role==='toolResult'&&last.isError)refused.push(JSON.stringify(last.content));
      switch(child++){
        case 0:return call('read_report');
        case 1:return call('act',{actor_id:actor,action:{op:'set_towed_array',system_id:id,state:'retract',search_depth:'below_layer'}});
        case 2:return call('act',{actor_id:actor,action:{op:'set_towed_array',system_id:id,state:'deploy',search_depth:'below_layer'}});
        case 3:await bridge.observation(frame(2,true,'below_layer'));return call('read_changes',{since:1});
        case 4:return call('act',{actor_id:actor,action:{op:'set_towed_array',system_id:id,search_depth:'above_layer'}});
        case 5:await bridge.observation(frame(3,true,'above_layer'));return call('read_changes',{since:2});
        default:return fauxAssistantMessage('Search depth verified.');
      }
    }));
    const done=new Promise<void>(ok=>{function finished(l:ChatLine){if(l.thread==='SAG'&&l.event==='agent_reply'){live.off('chat',finished);ok();}}live.on('chat',finished);});
    theater=await openTheater(live,dir,models,defaults,live.state.session!);await theater.send('Delegate depth check.','depth-fixture');
    const c1=await bridge.command();
    assert.deepEqual([c1.kind,c1.setting_id,c1.setting_value,c1.actor_id],[7,id,'deploy_below_layer',actor]);
    await bridge.receipt({session_id:link,scene_generation:1,actor_id:actor,command_id:c1.command_id,simulation_s:1,stage:8,reason_code:'native_setting_order_returned_check_observation'});
    const c2=await bridge.command();
    assert.deepEqual([c2.kind,c2.setting_id,c2.setting_value,c2.actor_id],[7,`depth-${id}`,'above_layer',actor]);
    await bridge.receipt({session_id:link,scene_generation:1,actor_id:actor,command_id:c2.command_id,simulation_s:2,stage:8,reason_code:'native_setting_order_returned_check_observation'});
    await done;
    assert.equal(refused.length,1);assert.match(refused[0],/Cannot combine state:.*retract.*with search_depth/);
    const logs=live.chat.filter(l=>l.thread==='SAG');
    const opening=logs.find(l=>l.text==='read_report')!.data!.result.own_units[0].towed_arrays[id];
    assert.equal(opening.observed_search_depth,'above_layer');
    assert.deepEqual(opening.search_depth_choices,['above_layer','below_layer']);
    const updates=logs.filter(l=>l.text==='read_changes').map(l=>l.data!.result.battlefield_delta.state_changes.patch.units.patch[actor].patch.towed_arrays.patch[id].set);
    assert.deepEqual(updates,[{observed_deployment:'deployed',powered:true,observed_search_depth:'below_layer'},{observed_search_depth:'above_layer'}]);
    live.close();await bridge.assertNoMoreCommandsAfterClose();
  }finally{await theater?.close();live.close();bridge.socket.destroy();await rm(dir,{recursive:true,force:true});}
});

test('control_wire_torpedo is exposed only to submarine commanders, defaults shot_id when unique, maps speed_knots, and supports cut_wire',{timeout:10000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-wire-torp-')),live=new LiveSession(dir,dir);
  const bridge=await fixtureBridge(live,dir);let theater:Awaited<ReturnType<typeof openTheater>>|undefined;
  try{
    const sub='sub-1',ship='ddg-1',link='wire-link';
    const torp=(shot_id:string,extra:Row={})=>({shot_id,launcher_id:sub,name:'Mk-48',weapon_type:'Torpedo',weapon_domain:'torpedo',
      on_wire:true,can_cut_wire:true,can_control_wire_depth:true,wire_depth_ft:150,wire_max_depth_ft:1200,
      wire_speed_index:0,wire_speed_options_knots:[28,40,55],wire_max_speed_knots:40,...extra});
    const frame=(seq:number,weapons:Row[])=>({schema_version:1,session_id:link,scene_generation:1,objective_generation:1,execution_profile_id:'fixture-profile',
      simulation_s:seq,snapshot_sequence:seq,simulation_rate:1,contacts:[],own_weapons_in_flight:weapons,
      own_units:[{actor_id:sub,kind:2,tactical_state:{native_actions:['evade']},engage_contact:{availability:2,reason:0},surface_weapons:{known:true,remaining_request_budget:1,entries:[
        {weapon_id:'weapon-moss',label:'MOSS',available_rounds:2,weapon_type:'MOSS',target_roles:'ASW',accepts_point:true},
      ]}},{actor_id:ship,kind:1}]});
    await bridge.observation(frame(1,[torp('shot-1')]));live.playEnabled=true;
    const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(s=>({id:s.model,reasoning:true}))});models.setProvider(fake.provider);
    const call=(name:string,args:Row={})=>fauxAssistantMessage(fauxToolCall(name,args),{stopReason:'toolUse'});
    const seenTools=new Map<string,string[]>();
    let parents=0,subStep=0;const refused:string[]=[];
    fake.setResponses(Array.from({length:16},()=>async(context,_,__,model)=>{
      const sysMsgs=context.messages.filter(m=>m.role==='system');
      const names=sysMsgs.flatMap(m=>m.toolsAdded??[]).map(t=>t.name);
      const sys=sysMsgs.map(m=>m.sections?.instructions??'').join('\n');
      const who=sys.includes('You are Theater.')?'Theater':sys.includes('"Sub"')?'Sub':'SAG';
      if(names.length||!seenTools.has(who))seenTools.set(who,names);
      if(who==='Theater'){
        if(parents++===0)return fauxAssistantMessage([
          fauxToolCall('assign_task_group',{name:'Sub',actors:[sub],order:'Engage with wire torpedo.'}),
          fauxToolCall('assign_task_group',{name:'SAG',actors:[ship],order:'Screen.'}),
        ],{stopReason:'toolUse'});
        return fauxAssistantMessage('Delegated.');
      }
      if(who==='SAG')return fauxAssistantMessage('Screening.');
      const last=context.messages.at(-1);if(last?.role==='toolResult'&&last.isError)refused.push(JSON.stringify(last.content));
      switch(subStep++){
        case 0:return call('read_report');
        case 1:return call('control_wire_torpedo',{actor_id:sub,depth_ft:400,speed_knots:40}); // shot_id omitted -> auto-resolves shot-1
        case 2:return call('control_wire_torpedo',{actor_id:sub,speed_knots:99}); // invalid speed
        case 3:await bridge.observation(frame(2,[torp('shot-1'),torp('shot-2',{name:'MOSS',weapon_type:'MOSS',weapon_domain:'unknown',wire_speed_options_knots:[24,36],wire_max_speed_knots:36})]));return call('control_wire_torpedo',{actor_id:sub,cut_wire:true}); // ambiguous without shot_id
        case 4:return call('control_wire_torpedo',{actor_id:sub,shot_id:'shot-2',cut_wire:true});
        default:return fauxAssistantMessage('Wire orders complete.');
      }
    }));
    const done=Promise.all(['Sub','SAG'].map(th=>new Promise<void>(ok=>{function f(l:ChatLine){if(l.thread===th&&l.event==='agent_reply'){live.off('chat',f);ok();}}live.on('chat',f);})));
    theater=await openTheater(live,dir,models,defaults,live.state.session!);await theater.send('Assign groups.','wire-fixture');
    const c1=await bridge.command();
    assert.deepEqual([c1.kind,c1.setting_id,c1.setting_value,c1.actor_id,c1.shot_id,c1.wire_depth_ft,c1.wire_speed_index,c1.cut_wire],
      [7,'control-wire-torpedo','start',sub,'shot-1',400,1,undefined]);
    await bridge.receipt({session_id:link,scene_generation:1,actor_id:sub,command_id:c1.command_id,simulation_s:1,stage:8,reason_code:'native_wire_torpedo_ordered_check_observation'});
    const c2=await bridge.command();
    assert.deepEqual([c2.kind,c2.setting_id,c2.setting_value,c2.actor_id,c2.shot_id,c2.cut_wire],
      [7,'control-wire-torpedo','start',sub,'shot-2',true]);
    await bridge.receipt({session_id:link,scene_generation:1,actor_id:sub,command_id:c2.command_id,simulation_s:2,stage:8,reason_code:'native_wire_torpedo_ordered_check_observation'});
    await done;
    for(const name of ['control_wire_torpedo','evade']){
      assert.ok(seenTools.get('Sub')?.includes(name),`submarine commander receives ${name}`);
      assert.ok(!seenTools.get('SAG')?.includes(name),`fleet commander omits ${name}`);
      assert.ok(!seenTools.get('Theater')?.includes(name),`Theater omits ${name}`);
    }
    const subActions=live.chat.find(l=>l.thread==='Sub'&&l.text==='read_report')!.data!.result.own_units.find((u:Row)=>u.id===sub).available_actions;
    assert.ok(subActions.includes('evade'),'submarine commander sees evasion in the boat report');
    assert.ok(subActions.includes('engage'),'MOSS-only sub advertises engage');
    assert.ok(!subActions.includes('attack_track'),'MOSS-only sub does not advertise attack_track');
    assert.equal(refused.length,2);
    assert.match(refused[0],/Unsupported wire speed 99 kt/);
    assert.match(refused[1],/Multiple on-wire torpedoes active/);
    live.close();await bridge.assertNoMoreCommandsAfterClose();
  }finally{await theater?.close();live.close();bridge.socket.destroy();await rm(dir,{recursive:true,force:true});}
});
