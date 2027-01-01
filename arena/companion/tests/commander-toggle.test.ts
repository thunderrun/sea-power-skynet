import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,utimes} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setImmediate as turn} from 'node:timers/promises';
import test from 'node:test';
import {createModels} from '@earendil-works/pi-ai/models';
import {fauxAssistantMessage,fauxProvider,fauxToolCall} from '@earendil-works/pi-ai/providers/faux';
import {LiveSession} from '../host/live.ts';
import {openTheater,type ChatLine} from '../host/theater.ts';
import {defaults} from './fixture-settings.ts';
import type {Row} from '../shared/replay.ts';
import {fixtureBridge,fixtureRendezvous} from './fixture-bridge.ts';

function latch(){let resolve!:()=>void;const promise=new Promise<void>(ok=>{resolve=ok;});return {promise,resolve};}

test('late enable and mid-turn disable keep the wire; Theater and Survey catch up from their own reports',{timeout:10000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-toggle-')),live=new LiveSession(dir,dir);
  const bridge=await fixtureBridge(live,dir);
  const frame=(seq:number,simulation_s:number,speed_knots:number,simulation_rate=1)=>bridge.observation({
    session_id:'fixture-link',scene_generation:1,execution_profile_id:'fixture-profile',snapshot_sequence:seq,simulation_s,simulation_rate,
    contacts:[],own_units:[{actor_id:'A',kind:1,speed_knots,tactical_state:{native_actions:['set_doctrine']}}],
  });
  const lines:ChatLine[]=[];live.on('chat',line=>lines.push(line));
  function seen(predicate:(line:ChatLine)=>boolean){const line=lines.find(predicate);if(line)return Promise.resolve(line);
    return new Promise<ChatLine>(ok=>{function listen(next:ChatLine){if(predicate(next)){live.off('chat',listen);ok(next);}}live.on('chat',listen);});}
  const reply=(thread:string,text:string)=>seen(line=>line.event==='agent_reply'&&line.thread===thread&&line.text===text);
  const reviews=()=>lines.filter(l=>l.event==='agent_prompt'&&l.data?.review_interval_wall_s!==undefined);
  const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(s=>({id:s.model,reasoning:true}))});models.setProvider(fake.provider);
  const calls=(name:string,args:Row)=>fauxAssistantMessage(fauxToolCall(name,args),{stopReason:'toolUse'});
  const hold=latch();
  const turns=Object.fromEntries(['Theater','Survey','Worker'].map(name=>[name,{started:latch(),aborted:latch()}]));
  let assigned=false,catchUp=false;
  fake.setResponses(Array.from({length:24},()=>async(context,options,_,model)=>{
    const last=context.messages.at(-1),input=context.messages.findLast(m=>m.role==='user')?.content;
    const text=typeof input==='string'?input:'';
    const root=model.id===defaults.theater.model;
    if(root&&!assigned&&text.startsWith('Scheduled review')){assigned=true;return calls('assign_task_group',{name:'Survey',actors:['A'],order:'Inspect the live survey.'});}
    if(text==='Start analysis')return last?.role!=='toolResult'?calls('delegate_analysis',{question:'Read the survey.'}):fauxAssistantMessage('Analysis started.');
    if(text==='Queue a note')return last?.role!=='toolResult'?calls('send_message',{to:'Survey',text:'Note for later.'}):fauxAssistantMessage('Note sent.');
    const held=text==='Read the survey.'?'Worker':text==='Hold Theater'?'Theater':!root&&!catchUp&&text.startsWith('Scheduled review')?'Survey':undefined;
    if(held){
      const {started,aborted}=turns[held];const signal=options!.signal!;
      signal.addEventListener('abort',()=>aborted.resolve(),{once:true});started.resolve();await hold.promise;
      return held==='Worker'?fauxAssistantMessage('Late analysis.'):calls('send_message',root?{to:'Survey',text:'Late peer message.'}:{text:'Late peer message.'});
    }
    return fauxAssistantMessage(catchUp?'Caught up.':'Ready.');
  }));
  let theater:Awaited<ReturnType<typeof openTheater>>|undefined;
  try{
    await frame(1,1,1);const session=live.state.session!;
    const stale=new Date(Date.now()-24*60*60*1000),preview=join(fixtureRendezvous(dir),'preview');
    await utimes(preview,stale,stale);await live.scan();
    await frame(2,14400,7);
    assert.equal(live.state.session,session);assert.equal(fake.state.callCount,0);
    live.playEnabled=true;
    let wall=0;const profiles=structuredClone(defaults);profiles.theater.reviewIntervalSeconds=60;profiles.fleet.reviewIntervalSeconds=20;
    theater=await openTheater(live,dir,models,profiles,session,()=>wall);
    await frame(3,14401,8);await Promise.all([reply('Theater','Ready.'),reply('Survey','Ready.')]);
    const initial=JSON.parse(reviews()[0].text.split('\n')[1]).battlefield_baseline;
    assert.equal(initial.snapshot_sequence,3);assert.equal(initial.state.units.A.speed_knots,8);
    await theater.send('Start analysis','analysis');await Promise.all([reply('Theater','Analysis started.'),turns.Worker.started.promise]);
    wall=20;await frame(4,14415,9);await turns.Survey.started.promise;
    await theater.send('Queue a note','peer');await reply('Theater','Note sent.');
    const peer=await seen(l=>l.event==='agent_prompt'&&l.thread==='Survey'&&l.data?.sender==='Theater'&&l.text.includes('Note for later.'));
    assert.equal(peer.data?.placement,'queued');
    await theater.send('Hold Theater','hold');await turns.Theater.started.promise;
    const {submission:operator}=await theater.send('Queued operator input','queued');
    const admission=live.setDoctrine(session,'A','tight','Theater','fixture-link'),order=await bridge.command();
    live.playEnabled=false;
    const count=fake.state.callCount,promptCount=lines.filter(l=>l.event==='agent_prompt').length;
    await assert.rejects(theater.send('Prompt while off','disabled'),/off/);
    await assert.rejects(live.setDoctrine(session,'A','tight','Theater','fixture-link'),/not ready/);
    await bridge.receipt({...order,stage:8,reason_code:'native_setting_order_returned_check_observation'});assert.equal((await admission).command_id,order.command_id);
    wall=6000;await frame(5,16000,14);
    await Promise.all(Object.values(turns).map(p=>p.aborted.promise));hold.resolve();
    await Promise.all([operator,peer.data?.submission].map(id=>seen(l=>l.event==='agent_prompt_status'&&l.data?.submission===id&&l.data?.placement==='not placed')));
    await frame(6,16200,18);await turn();
    assert.equal(fake.state.callCount,count);assert.equal(lines.filter(l=>l.event==='agent_prompt').length,promptCount);
    assert.deepEqual(live.owners,{A:'Survey'});assert.equal(live.state.session,session);
    // A rapid off/on while the previous toggle is settling can't restore the old follow-ups.
    catchUp=true;live.playEnabled=true;live.playEnabled=false;live.playEnabled=true;
    await frame(7,16200,18,0);await turn();assert.equal(fake.state.callCount,count);
    await frame(8,16201,19);
    await reply('Theater','Caught up.');
    wall=6010;await frame(9,16202,19);
    await reply('Survey','Caught up.');
    await frame(10,16203,19);await turn();
    const resumed=reviews().slice(2);assert.equal(resumed.length,2);
    for(const l of resumed){const {battlefield_delta:delta}=JSON.parse(l.text.split('\n')[1]);
      assert.equal(delta.base_snapshot_sequence,l.thread==='Theater'?3:4);assert.equal(delta.state_changes.patch.units.patch.A.set.speed_knots,19);}
    assert.deepEqual(resumed.map(l=>l.thread),['Theater','Survey']);
    assert.equal(lines.filter(l=>l.event==='agent_prompt').length,promptCount+2);
    await live.close();await bridge.assertNoMoreCommandsAfterClose();
    const trace=(await readFile(join(dir,'matches',session+'.jsonl'),'utf8')).trim().split('\n').map(l=>JSON.parse(l));
    assert.ok(trace.some(r=>r.snapshot_sequence===6));assert.ok(trace.some(r=>r.command_id===order.command_id&&r.stage===8));
    assert.equal(trace.filter(r=>r.event==='companion_session'||r.event==='companion_reattach').length,1);
    t.diagnostic('One wire and trace across both off periods; a late first baseline, then separate Theater and Survey deltas.');
  }finally{hold.resolve();await theater?.close();await live.close();bridge.socket.destroy();await rm(dir,{recursive:true,force:true});}
});
