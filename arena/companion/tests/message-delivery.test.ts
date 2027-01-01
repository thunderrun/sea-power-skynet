import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {createModels} from '@earendil-works/pi-ai/models';
import {fauxAssistantMessage,fauxProvider,fauxToolCall} from '@earendil-works/pi-ai/providers/faux';
import {LiveSession} from '../host/live.ts';
import {openTheater,type ChatLine} from '../host/theater.ts';
import {defaults} from './fixture-settings.ts';
import {indexTrace,promptPlacementAt,type Row} from '../shared/replay.ts';

const call=(name:string,args:Row)=>fauxAssistantMessage(fauxToolCall(name,args),{stopReason:'toolUse'});
function latch(){let resolve!:()=>void;const promise=new Promise<void>(ok=>resolve=ok);return {resolve,promise};}

test('busy inbox: replace only the chosen message, steer ahead of follow-ups, and retain replay history',{timeout:10000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-message-'));await mkdir(join(dir,'matches'));
  const live=new LiveSession(dir,dir),session='message-test';
  live.state={phase:'live',title:'Fixture',briefing:'',description:'',session};live.playEnabled=true;
  live.snapshot={session_id:'link',scene_generation:1,snapshot_sequence:12,simulation_s:12,simulation_rate:1,contacts:[],own_units:[]};
  const models=createModels(),fake=fauxProvider({models:[{id:defaults.theater.model}]});models.setProvider(fake.provider);
  const started=latch(),hold=latch(),turns:string[][]=[],lines:ChatLine[]=[];live.on('chat',line=>lines.push(line));
  fake.setResponses(Array.from({length:8},()=>async request=>{
    turns.push(request.messages.filter(m=>m.role==='user').map(m=>String(m.content)));
    if(turns.length===1){started.resolve();await hold.promise;return call('read_report',{});}
    return fauxAssistantMessage('Done.');
  }));
  const theater=await openTheater(live,dir,models,defaults,session);
  try{
    const first=await theater.send('Begin.','begin');await started.promise;
    assert.equal(first.placement,'placed');
    const old=await theater.send('Use Scout.','old',{mode:'queue'});assert.equal(old.mode,'queue');assert.equal(old.placement,'queued');
    const unrelated=await theater.send('Review recovery.','unrelated',{mode:'queue'});
    live.snapshot.simulation_s=13;
    const updated=await theater.send('Release Scout.','replace',{mode:'queue',replaces_submission:old.submission});
    assert.equal(updated.placement,'queued');
    assert.deepEqual(await theater.send('Release Scout.','replace',{mode:'queue',replaces_submission:old.submission}),updated);
    await assert.rejects(theater.send('Different text.','replace',{mode:'queue',replaces_submission:old.submission}),/request ID already belongs/);
    await assert.rejects(theater.send('Release Scout.','replace',{mode:'steer',replaces_submission:old.submission}),/request ID already belongs/);
    await assert.rejects(theater.send('Release Scout.','replace',{mode:'queue',replaces_submission:unrelated.submission}),/request ID already belongs/);
    assert.equal(lines.filter(l=>l.event==='agent_prompt'&&l.data?.submission===updated.submission).length,1);
    await assert.rejects(theater.send('Lost race.','replace-again',{replaces_submission:old.submission}),/no longer pending/);
    const steer=await theater.send('Change priority.','steer');assert.equal(steer.mode,'steer');
    assert.equal(steer.placement,'queued');hold.resolve();
    while(!lines.some(l=>l.event==='agent_reply'&&l.data?.submission===unrelated.submission))await once(live,'chat');
    assert.deepEqual(turns.map(t=>t.at(-1)),['Begin.','Change priority.','Release Scout.','Review recovery.']);
    assert.ok(!turns.flat().includes('Use Scout.'));
    const retry=await theater.send('Release Scout.','replace',{mode:'queue',replaces_submission:old.submission});
    assert.equal(retry.submission,updated.submission);assert.equal(retry.placement,'placed');
    await assert.rejects(theater.send('A changed retry.','replace'),/request ID already belongs/);
    await assert.rejects(theater.send('Too late.','late',{replaces_submission:updated.submission}),/Already placed/);
    assert.equal(lines.filter(l=>l.event==='agent_failure').length,0);
    const trace=await indexTrace(new Blob([lines.map(l=>JSON.stringify(l)).join('\n')]));
    const mark=trace.marks.find(m=>m.message?.text==='Use Scout.')!;
    assert.equal(promptPlacementAt(mark,12),'queued');assert.equal(promptPlacementAt(mark,13),'superseded');
    assert.equal(mark.placements?.at(-1)?.superseded_by,updated.submission);
    assert.equal(trace.marks.find(m=>m.message?.text==='Release Scout.')?.delivery?.replaces_submission,old.submission);
  }finally{hold.resolve();await theater.close();await live.close();await rm(dir,{recursive:true,force:true});}
});

test('a replaced follow-up survives host restart and its recovered placement reaches the feed',{timeout:10000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-message-resume-'));await mkdir(join(dir,'matches'));
  const live=new LiveSession(dir,dir),session='resume-message';
  live.state={phase:'live',title:'Fixture',briefing:'',description:'',session};live.playEnabled=true;
  live.snapshot={session_id:'link',scene_generation:1,snapshot_sequence:12,simulation_s:12,simulation_rate:1,contacts:[],own_units:[]};
  const models=createModels(),fake=fauxProvider({models:[{id:defaults.theater.model}]});models.setProvider(fake.provider);
  const started=latch(),hold=latch(),inputs:string[]=[],lines:ChatLine[]=[];live.on('chat',line=>lines.push(line));
  fake.setResponses(Array.from({length:6},(_,i)=>async(request,options)=>{
    if(i===0){started.resolve();options?.signal?.addEventListener('abort',hold.resolve,{once:true});await hold.promise;return fauxAssistantMessage('Interrupted.');}
    inputs.push(String(request.messages.findLast(m=>m.role==='user')?.content));return fauxAssistantMessage('Done.');
  }));
  let theater=await openTheater(live,dir,models,defaults,session);
  try{
    await theater.send('Start.','start');await started.promise;
    const old=await theater.send('Original.','old',{mode:'queue'});await theater.send('Independent.','other',{mode:'queue'});
    const updated=await theater.send('Revised.','new',{mode:'queue',replaces_submission:old.submission});
    await theater.close();theater=await openTheater(live,dir,models,defaults,session);
    while(!inputs.includes('Independent.'))await once(live,'chat');
    assert.deepEqual(inputs.filter(s=>s!=='Start.'),['Revised.','Independent.']);
    assert.ok(lines.some(l=>l.event==='agent_prompt_status'&&l.data?.submission===updated.submission&&l.data.placement==='placed'));
  }finally{hold.resolve();await theater.close();await live.close();await rm(dir,{recursive:true,force:true});}
});

test('Theater sees its pending steer, replaces it at the task boundary, and receives a queued task response',{timeout:10000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-task-message-'));await mkdir(join(dir,'matches'));
  const live=new LiveSession(dir,dir),session='task-message-test';
  live.state={phase:'live',title:'Fixture',briefing:'',description:'',session};live.playEnabled=true;
  live.snapshot={session_id:'link',scene_generation:1,snapshot_sequence:12,simulation_s:12,simulation_rate:1,contacts:[],own_units:[{actor_id:'A'}]};
  const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(s=>({id:s.model}))});models.setProvider(fake.provider);
  const started=latch(),hold=latch(),lines:ChatLine[]=[],contexts:string[][]=[];live.on('chat',line=>lines.push(line));
  const radio:string[][]=[];
  live.reportCommanderTraffic=(_session,sender,text,to)=>{if(to)radio.push([sender,to,text]);};
  let replacement:number|undefined;
  fake.setResponses(Array.from({length:20},()=>async(request,_,__,model)=>{
    const last=request.messages.at(-1),inputs=request.messages.filter(m=>m.role==='user').map(m=>String(m.content)),text=inputs.at(-1);
    if(model.id===defaults.theater.model){
      if(last?.role==='user'&&text==='Delegate.')return call('assign_task_group',{name:'Survey',actors:['A'],order:'Inspect the harbor.'});
      if(last?.role==='user'&&text==='Send.')return call('send_message',{to:'Survey',text:'Inspect the north pier.'});
      if(last?.role==='user'&&text==='Second.')return call('send_message',{to:'Survey',text:'Finish before dusk.'});
      if(last?.role==='user'&&text==='Revise.'){
        const status=inputs.find(s=>s.startsWith('Your pending outbound messages\n'))!;
        const [item]=JSON.parse(status.split('\n')[1]);replacement=item.submission;
        assert.equal(item.to,'Survey');assert.equal(item.mode,'steer');assert.equal(item.preview,'Inspect the north pier.');
        return call('send_message',{to:'Survey',text:'Inspect the south pier.',replaces_submission:item.submission});
      }
    }else{
      contexts.push(inputs);
      if(contexts.length===1){started.resolve();await hold.promise;return call('read_report',{actor_ids:['A']});}
      if(text==='From Theater: Finish before dusk.'&&last?.role==='user')return call('send_message',{text:'Request a survey boat.'});
    }
    return fauxAssistantMessage('Done.');
  }));
  const theater=await openTheater(live,dir,models,defaults,session);
  async function until(predicate:(l:ChatLine)=>boolean){while(!lines.some(predicate))await once(live,'chat');}
  async function send(text:string){const {submission}=await theater.send(text,text);await until(l=>l.event==='agent_reply'&&l.thread==='Theater'&&l.data?.submission===submission);}
  try{
    await send('Delegate.');await started.promise;await send('Send.');await send('Revise.');await send('Second.');
    assert.ok(replacement);
    assert.deepEqual(radio,[['Theater','Survey','Order: Inspect the harbor.']]);
    await assert.rejects(theater.send('Impersonate.','bad',{replaces_submission:replacement}),/own pending message/);
    live.snapshot={...live.snapshot!,simulation_s:21,snapshot_sequence:21,own_units:[{actor_id:'A',speed_knots:19}]};
    hold.resolve();await until(l=>l.event==='agent_tool'&&l.thread==='Survey'&&l.text==='send_message');
    assert.deepEqual(contexts[1].slice(-2),['From Theater: Inspect the south pier.','From Theater: Finish before dusk.']);
    assert.ok(!contexts.flat().includes('From Theater: Inspect the north pier.'));
    const reports=contexts[1].filter(s=>s.startsWith('Task update\n'));
    assert.equal(reports.length,1,'coalesced steers share one report');
    const delta=JSON.parse(reports[0].split('\n')[1]).battlefield_delta;
    assert.equal(delta.base_snapshot_sequence,12);assert.equal(delta.snapshot_sequence,21);
    assert.equal(delta.state_changes.patch.units.patch.A.set.speed_knots,19);
    const receipts=lines.filter(l=>l.text==='send_message');assert.deepEqual(receipts.map(l=>l.data?.mode),['steer','steer','steer','queue']);
    await until(l=>l.thread==='Theater'&&l.data?.submission===receipts[3].data!.submission&&l.data?.placement==='placed');
    await until(l=>l.event==='agent_reply'&&l.thread==='Survey');
    assert.deepEqual(contexts[2].filter(s=>s.startsWith('Task update\n')),reports,'the update stays in context through the next tool round');
    assert.equal(lines.filter(l=>l.event==='agent_prompt_status'&&l.data?.battlefield_delta).length,1);
    assert.deepEqual(radio,[['Theater','Survey','Order: Inspect the harbor.'],['Theater','Survey','Inspect the south pier.'],['Theater','Survey','Finish before dusk.'],['Survey','Theater','Request a survey boat.']]);
    await assert.rejects(theater.send('Rewrite the task request.','wrong-sender',{replaces_submission:receipts[3].data!.submission}),/own pending message/);
  }finally{hold.resolve();await theater.close();await live.close();await rm(dir,{recursive:true,force:true});}
});

test('commander send_message with replaces_submission falls back to a new message when the prior message was already placed',{timeout:10000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-msg-fallback-'));await mkdir(join(dir,'matches'));
  const live=new LiveSession(dir,dir),session='msg-fallback';
  live.state={phase:'live',title:'Fixture',briefing:'',description:'',session};live.playEnabled=true;
  live.snapshot={session_id:'link',scene_generation:1,snapshot_sequence:12,simulation_s:12,simulation_rate:1,contacts:[],own_units:[{actor_id:'A'}]};
  const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(s=>({id:s.model}))});models.setProvider(fake.provider);
  const lines:ChatLine[]=[];live.on('chat',line=>lines.push(line));
  let firstSub:number|undefined,fallbackResult:Row|undefined;
  fake.setResponses(Array.from({length:16},()=>async(request,_,__,model)=>{
    const last=request.messages.at(-1),inputs=request.messages.filter(m=>m.role==='user').map(m=>String(m.content)),text=inputs.at(-1);
    if(model.id===defaults.theater.model){
      if(last?.role==='toolResult'&&text==='Revise placed.'){
        const txt=last.content.find(b=>b.type==='text');if(txt)fallbackResult=JSON.parse(txt.text);
        return fauxAssistantMessage('Done.');
      }
      if(last?.role==='toolResult'&&text==='Send first.'){
        const txt=last.content.find(b=>b.type==='text');if(txt)firstSub=JSON.parse(txt.text).submission;
        return fauxAssistantMessage('Sent.');
      }
      if(last?.role==='user'&&text==='Delegate.')return call('assign_task_group',{name:'Survey',actors:['A'],order:'Patrol.'});
      if(last?.role==='user'&&text==='Send first.')return call('send_message',{to:'Survey',text:'Initial directive.'});
      if(last?.role==='user'&&text==='Revise placed.')return call('send_message',{to:'Survey',text:'Corrected directive.',replaces_submission:firstSub});
    }
    return fauxAssistantMessage('Done.');
  }));
  const theater=await openTheater(live,dir,models,defaults,session);
  async function until(predicate:(l:ChatLine)=>boolean){while(!lines.some(predicate))await once(live,'chat');}
  async function send(text:string){const {submission}=await theater.send(text,text);await until(l=>l.event==='agent_reply'&&l.thread==='Theater'&&l.data?.submission===submission);}
  try{
    await send('Delegate.');
    await send('Send first.');
    await until(l=>l.event==='agent_reply'&&l.thread==='Survey'&&l.data?.submission===firstSub);
    await send('Revise placed.');
    await until(l=>l.event==='agent_reply'&&l.thread==='Survey'&&l.data?.submission===fallbackResult?.submission);
    assert.equal(fallbackResult?.replaced,false);
    assert.equal(fallbackResult?.replacement_status,'already_placed');
    assert.equal(lines.filter(l=>l.event==='agent_tool_refused').length,0,'already-placed replacement delivers as new without refusal');
    assert.ok(lines.some(l=>l.event==='agent_prompt'&&l.thread==='Survey'&&l.text==='From Theater: Corrected directive.'));
  }finally{await theater.close();await live.close();await rm(dir,{recursive:true,force:true});}
});
