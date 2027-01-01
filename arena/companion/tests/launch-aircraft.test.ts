import assert from 'node:assert/strict';import test from 'node:test';
import {randomUUID} from 'node:crypto';import {mkdtemp,rm} from 'node:fs/promises';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {createModels} from '@earendil-works/pi-ai/models';import {fauxProvider,fauxAssistantMessage,fauxToolCall} from '@earendil-works/pi-ai/providers/faux';
import {LiveSession} from '../host/live.ts';import {openTheater,type ChatLine} from '../host/theater.ts';
import {defaults} from './fixture-settings.ts';import type {Row} from '../shared/replay.ts';import {fixtureBridge} from './fixture-bridge.ts';

test('Theater creates a standby request from stock and cancels its observed ID',{timeout:10000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-standby-')),live=new LiveSession(dir,dir);
  const bridge=await fixtureBridge(live,dir);let theater:Awaited<ReturnType<typeof openTheater>>|undefined;
  try{
    const deck='deck-a',other='deck-b',link='standby-link',aircraft='survey',fit='loadout-0';
    const stock=(available:boolean,count:number)=>({aircraft_id:aircraft,name:'Survey plane',count,max_launch_count:Math.min(count,4),loadouts:[
      {loadout_id:fit,name:'Survey',available},{loadout_id:'loadout-1',name:'Transport',available:true}]});
    const stores=[{reference_id:'ammunition:survey-buoy',rounds_per_aircraft:4}];
    const surveyStock=(available:boolean,count:number)=>{
      const aircraft=stock(available,count),[survey,transport]=aircraft.loadouts;
      return {...aircraft,loadouts:[{...survey,stores},transport]};
    };
    const group=(id:string)=>({launch_id:id,aircraft_id:aircraft,name:'Survey plane',loadout_id:fit,loadout_name:'Survey',count:2,phase:'ready',launch_allowed:false});
    const scenario:Row={...group('scenario-group'),info:'<b>Ready</b>'},queue=[scenario],owned=new Map<string,Row>();
    function frame(n:number){return {schema_version:1,session_id:link,scene_generation:1,objective_generation:1,execution_profile_id:'fixture-profile',
      simulation_s:n,snapshot_sequence:n,simulation_rate:1,contacts:[],own_units:[{actor_id:deck,kind:5,tactical_state:{
        native_actions:['launch_aircraft','launch_prepared_aircraft',...(owned.size?['cancel_launch']:[])],
        aircraft:[surveyStock(n!==2,6-2*owned.size),{...stock(true,1),aircraft_id:'utility'},{...stock(true,0),aircraft_id:'empty'}],
        flight_deck:{launch_task_count:0,pending_groups:queue.map(g=>({...g,stores})),owned_pending:[...owned.values()]}}},
        {actor_id:other,kind:1,tactical_state:{native_actions:['launch_aircraft'],aircraft:[stock(true,6)],flight_deck:{pending_groups:[],owned_pending:[]}}}]};}
    await bridge.observation(frame(1));live.playEnabled=true;
    const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(s=>({id:s.model,reasoning:true}))});models.setProvider(fake.provider);
    const call=(name:string,args:Row)=>fauxAssistantMessage(fauxToolCall(name,args),{stopReason:'toolUse'}),read=()=>call('read_report',{});
    const launch=(count:number,actor_id=deck)=>call('flight_deck',{actor_id,action:{op:'launch',aircraft_id:aircraft,loadout_id:fit,count}});
    let step=0;const refused:string[]=[];
    fake.setResponses(Array.from({length:18},()=>async context=>{
      const last=context.messages.filter(m=>m.role==='toolResult').at(-1);if(last?.isError)refused.push(JSON.stringify(last.content));
      switch(step++){
        case 0:return read();
        case 1:return launch(2,'not-owned');
        case 2:await bridge.observation(frame(2));return launch(2); // Fit withdrawn for this type only; still available on the other deck.
        case 3:await bridge.observation(frame(3));return launch(5); // Six in stock, but at most four from one squadron.
        case 4:return launch(2);
        case 5:return read(); // Receipt arrived, but the latest snapshot still has no owned request.
        case 6:await bridge.observation(frame(4));return read();
        case 7:{const text=last?.content.find(b=>b.type==='text');assert.ok(text);
          const [request]=JSON.parse(text.text).own_units[0].flight_deck.owned_pending;
           return call('flight_deck',{actor_id:deck,action:{op:'cancel_launch',launch_id:request.launch_id}});}
        case 8:await bridge.observation(frame(5));return read();
        case 9:return call('read_report',{actor_ids:[deck],section:'deck'});
        default:return fauxAssistantMessage('Queue checked.');
      }
    }));
    const done=new Promise<void>(ok=>{function finished(l:ChatLine){if(l.thread==='Theater'&&l.event==='agent_reply'){live.off('chat',finished);ok();}}live.on('chat',finished);});
    theater=await openTheater(live,dir,models,defaults,live.state.session!);await theater.send('Check standby launch and cancellation.','standby-fixture');
    const ack=(cmd:Row,reason_code:string)=>bridge.receipt({session_id:link,scene_generation:1,actor_id:cmd.actor_id,command_id:cmd.command_id,simulation_s:cmd.source_snapshot_sequence,stage:8,reason_code});
    const cmd=await bridge.command();assert.deepEqual([cmd.kind,cmd.setting_id,cmd.setting_value,cmd.actor_id,cmd.aircraft_id,cmd.loadout_id,cmd.aircraft_count,cmd.source_snapshot_sequence],[7,'launch-aircraft','start',deck,aircraft,fit,2,3]);
    assert.equal(cmd.launch_id,undefined);assert.equal(owned.size,0);assert.deepEqual(queue,[scenario]);
    // The wire peer creates the native task only in response to that launch, with a fresh ID unknown to the caller.
    const id='deck-launch-'+randomUUID();owned.set(id,{launch_id:id,aircraft_id:cmd.aircraft_id,loadout_id:cmd.loadout_id,count:cmd.aircraft_count,cancel_requested:false});
    queue.push({...group(id),phase:'preparing',launch_allowed:true,ground_crew:2,eta_s:1560});await ack(cmd,'native_aircraft_launch_queued_not_airborne');
    const cancel=await bridge.command();assert.deepEqual([cancel.kind,cancel.setting_id,cancel.setting_value,cancel.actor_id,cancel.source_snapshot_sequence],[7,'cancel-launch',id,deck,4]);
    assert.equal(owned.delete(cancel.setting_value),true);queue.splice(queue.findIndex(g=>g.launch_id===cancel.setting_value),1);
    await ack(cancel,'native_setting_order_returned_check_observation');await done;
    assert.equal(refused.length,3);assert.match(refused[0],/not on the current plot/);assert.match(refused[1],/unavailable/);assert.match(refused[2],/group limits/);
    const receipt=live.chat.find(l=>l.thread==='Theater'&&l.text==='flight_deck'&&l.data?.requested.op==='launch')?.data?.native_receipt;
    assert.equal(receipt?.reason_code,'native_aircraft_launch_queued_not_airborne');assert.equal(receipt.launch_id,undefined);
    const reports=live.chat.filter(l=>l.thread==='Theater'&&l.text==='read_report').map(l=>l.data!.result);
    const detail=reports.pop();assert.ok(detail);assert.equal(detail.snapshot_sequence,5);assert.equal(detail.own_units.length,1);
    const detailDeck=detail.own_units[0].flight_deck;
    assert.deepEqual(detailDeck.standby_aircraft[0].loadouts.map((l:Row)=>l.stores),[stores,null]);
    assert.deepEqual(detailDeck.pending_groups[0].stores,stores);
    assert.equal(detailDeck.pending_groups[0].info,'Ready');
    const decks=reports.map(r=>r.own_units[0].flight_deck);assert.deepEqual(reports.map(r=>r.snapshot_sequence),[1,3,4,5]);
    assert.deepEqual(decks[0].standby_aircraft,[{aircraft_id:aircraft,name:'Survey plane',count:6,max_launch_count:4},{aircraft_id:'utility',name:'Survey plane',count:1,max_launch_count:1}]);
    assert.deepEqual(decks.map(d=>(d.owned_pending??[]).map((p:Row)=>p.launch_id)),[[],[],[id],[]]);
    assert.equal(decks[0].pending_groups[0].info,undefined,'localized status stays in scoped reads');
    assert.deepEqual(decks[2].pending_groups[1],{launch_id:id,name:'Survey plane',count:2,loadout_name:'Survey',phase:'preparing',
      launch_allowed:true,ground_crew:2,eta_s:1560},'preparation progress survives compact reports even with no spawned aircraft');
    assert.deepEqual(decks.at(-1).pending_groups,decks[0].pending_groups);assert.deepEqual(queue,[scenario]);
    assert.equal(decks[0].pending_groups[0].stores,undefined);
    live.close();await bridge.assertNoMoreCommandsAfterClose();
    t.diagnostic('Unavailable selection: 0 commands. Valid selection: 1 launch order, acknowledged at snapshot 3. Snapshot 4 reported 1 new owned ID. Exactly 1 cancel; only the original group remains at 5.');
  }finally{await theater?.close();live.close();bridge.socket.destroy();await rm(dir,{recursive:true,force:true});}
});

test('Theater controls all decks, including a delegated escort without a deck kind',{timeout:10000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-deck-authority-')),live=new LiveSession(dir,dir);
  const bridge=await fixtureBridge(live,dir);
  let theater:Awaited<ReturnType<typeof openTheater>>|undefined;
  const link='flight-link',carrier='carrier',base='base',escort='escort',aircraft='aircraft';
  const deck=(actor_id:string,deck_kind?:string)=>({actor_id,kind:deck_kind==='airfield'?5:1,speed:{availability:2},tactical_state:{
    native_actions:['launch_aircraft','launch_prepared_aircraft','cancel_launch'],
    aircraft:[{aircraft_id:aircraft,count:1,max_launch_count:1,loadouts:[{loadout_id:'fit',available:true}]}],
    flight_deck:{deck_kind,pending_groups:[{launch_id:'ready',phase:'ready',launch_allowed:false}],owned_pending:[{launch_id:'pending',cancel_requested:false}]}}});
  const frame=(n:number)=>({schema_version:1,session_id:link,scene_generation:1,objective_generation:1,execution_profile_id:'fixture-profile',
    simulation_s:n,snapshot_sequence:n,simulation_rate:1,contacts:[],own_units:[deck(carrier,'carrier'),deck(base,'airfield'),deck(escort),
       ...(n>1?[{actor_id:aircraft,kind:4}]:[])],battlefield_events:n>1?[{kind:'own_aircraft_took_off',actor_id:aircraft,deck_actor_id:escort,simulation_s:n,sequence:n}]:[]});
  try{
    await bridge.observation(frame(1));live.playEnabled=true;
    const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(p=>({id:p.model,reasoning:true}))});models.setProvider(fake.provider);
    const call=(name:string,args:Row)=>fauxAssistantMessage(fauxToolCall(name,args),{stopReason:'toolUse'});
    const deckOrder=(op:string,actor_id:string,args:Row)=>call('flight_deck',{actor_id,action:{op,...args}});
    const standby=(id:string,hold=false)=>deckOrder('launch',id,{aircraft_id:aircraft,loadout_id:'fit',count:1,hold});
    const ready=(id=carrier)=>deckOrder('authorize_launch',id,{launch_id:'ready'}),cancel=()=>deckOrder('cancel_launch',escort,{launch_id:'pending'});
    const move=()=>call('act',{actor_id:carrier,action:{op:'set_unit_speed',speed_knots:12}});
    const orders={Theater:[()=>call('assign_task_group',{name:'Screen',actors:[carrier,base,escort],order:'Command the assigned platforms.'}),move,
      ()=>standby(escort),ready,()=>standby(base,true),cancel,async()=>{await bridge.observation(frame(2));return call('assign_task_group',{name:'Air',actors:[aircraft],order:'Check the newly airborne aircraft.'});}],
    Screen:[()=>call('read_report',{}),()=>ready(escort),()=>standby(base,true),cancel,move,()=>standby(escort)]};
    const cursors={Theater:0,Screen:0},errors={Theater:[] as string[],Screen:[] as string[]};
    const advertised=new Map<string,boolean>();
    fake.setResponses(Array.from({length:24},()=>async(context,_,__,model)=>{
      const last=context.messages.findLast(m=>m.role!=='system');
      if(last?.role==='user'&&typeof last.content==='string'&&last.content.includes('"name":"Air"'))return fauxAssistantMessage('Air assignment received.');
      const role=model.id===defaults.theater.model?'Theater':'Screen';
      if(!advertised.has(role))advertised.set(role,context.messages.some(m=>m.role==='system'&&m.toolsAdded?.some(t=>t.name==='flight_deck')));
      if(last?.role==='toolResult'&&last.isError)errors[role].push(JSON.stringify(last.content));
      return await orders[role][cursors[role]++]?.()??fauxAssistantMessage('Done.');
    }));
    const pending=new Set(['Theater','Screen','Air']);const done=new Promise<void>(ok=>live.on('chat',(l:ChatLine)=>{
      if(l.event==='agent_reply'&&pending.delete(l.thread)&&!pending.size)ok();}));
    theater=await openTheater(live,dir,models,defaults,live.state.session!);await theater.send('Check the split authority.','deck-authority');
    const observed:string[]=[];
    for(let i=0;i<5;i++){
      const cmd=await bridge.command();observed.push(`${cmd.actor_id}:${cmd.setting_id??'speed'}`);
      if(cmd.setting_id==='launch-aircraft')assert.equal(cmd.setting_value,cmd.actor_id===base?'hold':'start');
      await bridge.receipt({session_id:link,scene_generation:1,actor_id:cmd.actor_id,command_id:cmd.command_id,simulation_s:cmd.source_snapshot_sequence,
        stage:8,reason_code:'fixture_order_acknowledged'});
    }
    await done;
    assert.deepEqual(observed.sort(),['base:launch-aircraft','carrier:launch-prepared-aircraft','carrier:speed','escort:cancel-launch','escort:launch-aircraft']);
    assert.equal(errors.Theater.length,1);assert.match(errors.Theater[0],/different commander/);
    assert.equal(errors.Screen.length,4);assert.ok(errors.Screen.every(s=>s.includes('Tool flight_deck is not available')));
    assert.equal(advertised.get('Theater'),true);assert.equal(advertised.get('Screen'),false);
    const units=live.chat.find(l=>l.thread==='Screen'&&l.text==='read_report')?.data?.result.own_units;
    assert.deepEqual(units.map((u:Row)=>[u.id,u.commander,u.flight_deck.commander]),[[carrier,'Screen','Theater'],[base,'Screen','Theater'],[escort,'Screen','Theater']]);
    // Task commanders receive flight-deck summaries only (type counts, no loadout arrays).
    assert.equal(units[0].flight_deck.standby_aircraft,undefined);
    assert.equal(units[0].flight_deck.pending_group_count,1);
    assert.deepEqual(units[0].flight_deck.standby_counts,{aircraft:1});
    assert.ok(units.every((u:Row)=>u.available_actions.every((op:string)=>!op.includes('launch'))));
    const air=live.chat.find(l=>l.thread==='Air'&&l.event==='agent_prompt');
    assert.equal(JSON.parse(air!.text).battlefield_baseline.state.units[aircraft].commander,'Air');
    live.close();await bridge.assertNoMoreCommandsAfterClose();
  }finally{await theater?.close();live.close();bridge.socket.destroy();await rm(dir,{recursive:true,force:true});}
});
