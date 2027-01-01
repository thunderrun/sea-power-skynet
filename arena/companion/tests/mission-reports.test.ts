import assert from 'node:assert/strict';import test from 'node:test';
import {mkdtemp,readFile,rm} from 'node:fs/promises';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {createModels} from '@earendil-works/pi-ai/models';import {fauxProvider,fauxAssistantMessage,fauxToolCall} from '@earendil-works/pi-ai/providers/faux';
import {LiveSession} from '../host/live.ts';import {openTheater,type ChatLine} from '../host/theater.ts';
import {defaults} from './fixture-settings.ts';import type {Row} from '../shared/replay.ts';import {fixtureBridge} from './fixture-bridge.ts';

test('a later published order reaches the theater once per changed report list and leaves the opening intact',{timeout:10000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-mission-reports-')),live=new LiveSession(dir,dir);
  const bridge=await fixtureBridge(live,dir);let theater:Awaited<ReturnType<typeof openTheater>>|undefined;
  try{
    const pane='Harbor survey briefing.',initial='Remain in port.',later='Proceed to the survey area.';
    live.state={...live.state,briefing:pane};
    const released=[{kind:'intel',time:'1985-06-03T08:30:00',text_chunks:['Weather bulletin…'],truncated:true},
      {kind:'message',text_chunks:['Proceed to the ','survey area.']}];
    const frame=(seq:number)=>({session_id:'reports-link',scene_generation:1,execution_profile_id:'fixture-profile',simulation_s:seq,
      snapshot_sequence:seq,simulation_rate:1,contacts:[],own_units:[],mission_briefing:{initial_orders_chunks:[initial]},mission_reports:seq===1?[]:released});
    await bridge.observation(frame(1));live.playEnabled=true;
    const models=createModels(),fake=fauxProvider({models:[{id:defaults.theater.model,reasoning:true}]});models.setProvider(fake.provider);
    const call=(name:string,args:Row={})=>fauxAssistantMessage(fauxToolCall(name,args),{stopReason:'toolUse'});
    const packets:Row[]=[],instructions:string[]=[];let step=0;
    fake.setResponses(Array.from({length:5},()=>async(context)=>{
      instructions.push(JSON.stringify(context.messages.filter(m=>m.role==='system').map(m=>[m.content,m.sections])));
      const last=context.messages.at(-1),text=last?.role==='toolResult'&&last.content.find(b=>b.type==='text');
      if(text)packets.push(JSON.parse(text.text));
      switch(step++){
        case 0:return call('read_changes');
        case 1:await bridge.observation(frame(2));return call('read_changes',{since:1});
        case 2:return call('read_report');
        case 3:await bridge.observation(frame(3));return call('read_changes',{since:2});
        default:return fauxAssistantMessage('Review complete.');
      }
    }));
    const done=new Promise<void>(ok=>{function finished(l:ChatLine){if(l.thread==='Theater'&&l.event==='agent_reply'){live.off('chat',finished);ok();}}live.on('chat',finished);});
    theater=await openTheater(live,dir,models,defaults,live.state.session!);await theater.send('Read the mission updates.','mission-report-fixture');await done;
    const [baseline,update,full,unchanged]=packets;assert.deepEqual(baseline.battlefield_baseline.state.mission_reports,[]);
    const reports=[{kind:'intel',time:released[0].time,text:'Weather bulletin…',truncated:true},{kind:'message',time:null,text:later,truncated:false}];
    assert.deepEqual(update.battlefield_delta.state_changes.set.mission_reports,reports);assert.deepEqual(full.mission_reports,reports);
    assert.deepEqual(unchanged.battlefield_delta,{base_snapshot_sequence:2,snapshot_sequence:3,simulation_s:3,state_changes:{}});
    assert.ok(instructions[0].includes(pane)&&instructions[0].includes(initial));assert.ok(!instructions[0].includes(later));assert.equal(new Set(instructions).size,1);
    t.diagnostic('Snapshot 2: later order in the delta and full report. Snapshot 3: empty delta. The model received identical opening instructions on all five calls.');
  }finally{await theater?.close();live.close();bridge.socket.destroy();await rm(dir,{recursive:true,force:true});}
});

test('a popup is recorded while paused and its body reaches player Theater on the next eligible turn',{timeout:10000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-paused-popup-')),live=new LiveSession(dir,dir),bridge=await fixtureBridge(live,dir);
  t.after(async()=>{await live.close();bridge.socket.destroy();await rm(dir,{recursive:true,force:true});});
  const popup={kind:'message',text_chunks:['Harbor update\n\n','The east pier is closed.',' Use the west pier.']};
  const frame=(seq:number,sim:number,rate:number,reports:Row[])=>bridge.observation({session_id:'popup-link',scene_generation:1,execution_profile_id:'fixture-profile',
    snapshot_sequence:seq,simulation_s:sim,simulation_rate:rate,contacts:[],own_units:[],mission_reports:reports});
  await frame(1,0.5,1,[]);live.playEnabled=true;
  const session=live.state.session!,models=createModels(),fake=fauxProvider({models:[{id:defaults.theater.model,reasoning:true}]});models.setProvider(fake.provider);
  const received:string[]=[];
  fake.setResponses(Array.from({length:3},()=>async context=>{
    const last=context.messages.filter(m=>m.role==='user').at(-1)?.content;
    received.push(typeof last==='string'?last:(last??[]).flatMap(b=>b.type==='text'?[b.text]:[]).join(''));
    return fauxAssistantMessage('Read.');
  }));
  const theater=await openTheater(live,dir,models,defaults,session,()=>0);
  const nextReply=()=>new Promise<void>(ok=>{function finished(l:ChatLine){if(l.thread==='Theater'&&l.event==='agent_reply'){live.off('chat',finished);ok();}}live.on('chat',finished);});
  try{
    let reply=nextReply();await frame(2,31,1,[]);await reply;
    await frame(3,32,0,[popup]);await frame(4,32,0,[popup]);assert.equal(received.length,1);
    reply=nextReply();await frame(5,33,1,[popup]);await reply;
    const packet=JSON.parse(received[1].split('\n')[1]);
    assert.equal(packet.scheduled_review_due,false);assert.equal(packet.battlefield_delta,undefined);
    assert.deepEqual(packet.triggering_events,[{kind:'mission_report',simulation_s:32,report_kind:'message',time:null,text:popup.text_chunks.join(''),truncated:false}]);
    const newer={kind:'briefing',text_chunks:['Dock notice\n\n','Wait for daylight.']};
    reply=nextReply();await frame(6,34,1,[popup,newer]);await reply;
    assert.deepEqual(JSON.parse(received[2].split('\n')[1]).triggering_events.map((e:Row)=>e.text),[newer.text_chunks.join('')]);
  }finally{await theater.close();}
  await live.close();const recording=(await readFile(join(dir,'matches',session+'.jsonl'),'utf8')).trimEnd().split('\n').map(l=>JSON.parse(l));
  assert.deepEqual(recording.find(r=>r.snapshot_sequence===3&&r.simulation_rate===0)?.mission_reports,[popup]);
});
