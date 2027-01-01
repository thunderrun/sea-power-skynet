import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test,{type TestContext} from 'node:test';
import {setImmediate as turn} from 'node:timers/promises';
import {createModels} from '@earendil-works/pi-ai/models';
import {fauxAssistantMessage,fauxProvider,fauxToolCall} from '@earendil-works/pi-ai/providers/faux';
import {LiveSession} from '../host/live.ts';
import {openTheater,type ChatLine} from '../host/theater.ts';
import type {Row} from '../shared/replay.ts';
import {defaults} from './fixture-settings.ts';

const tool=(name:string,args:Row)=>fauxAssistantMessage(fauxToolCall(name,args),{stopReason:'toolUse'});

async function fixture(t:TestContext,idle=defaults.fleet.reviewIntervalSeconds){
  const dir=await mkdtemp(join(tmpdir(),'sp-check-')),session='task-check';await mkdir(join(dir,'matches'));
  const live=new LiveSession(dir,dir);live.state={phase:'live',session,title:'Check',briefing:'',description:''};live.playEnabled=true;
  const lines:ChatLine[]=[];live.on('chat',line=>lines.push(line));
  let wall=0,seq=0,assigned=false;
  const step=(time:number,sim:number,events:Row[]=[],rate=1)=>{
    wall=time;live.snapshot={session_id:'fixture',scene_generation:1,snapshot_sequence:++seq,simulation_s:sim,simulation_rate:rate,
      own_units:[{actor_id:'A',kind:2,speed_knots:seq,speed:{availability:2},maximum_speed_knots:25},{actor_id:'B',kind:1,speed_knots:seq}],
      contacts:[],battlefield_events:events};live.emit('snapshot',live.snapshot);
  };
  step(0,1);
  const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(m=>({id:m.model,reasoning:true}))});models.setProvider(fake.provider);
  const contexts:string[][]=[];
  fake.setResponses(Array.from({length:16},()=> (ctx,_,__,model)=>{
    const last=ctx.messages.at(-1);
    if(model.id===defaults.theater.model){
      if(!assigned){assigned=true;return tool('assign_task_group',{name:'Scout',actors:['A'],order:'Observe the sector.'});}
      if(last?.role==='user'&&last.content==='Direct')return tool('send_message',{to:'Scout',text:'Reassess the contact.'});
    }else contexts.push(ctx.messages.filter(m=>m.role==='user').map(m=>String(m.content)));
    return fauxAssistantMessage('Holding.');
  }));
  const settings={...defaults,theater:{...defaults.theater,reviewIntervalSeconds:10000},fleet:{...defaults.fleet,reviewIntervalSeconds:idle}};
  const app=await openTheater(live,dir,models,settings,session,()=>wall);
  t.after(async()=>{await app.close();await live.close();await rm(dir,{recursive:true,force:true});});
  const replies=(thread='Scout')=>lines.filter(l=>l.thread===thread&&l.event==='agent_reply');
  const prompts=()=>lines.filter(l=>l.thread==='Scout'&&l.event==='agent_prompt');
  const wait=async(n:number,thread='Scout')=>{while(replies(thread).length<n)await once(live,'chat',{signal:t.signal});};
  const advance=async(...args:Parameters<typeof step>)=>{
    const n=replies().length;step(...args);await wait(n+1);return JSON.parse(prompts().at(-1)!.text.split('\n').at(-1)!);
  };
  const begin=async()=>{step(0,30);await Promise.all([wait(1),wait(1,'Theater')]);};
  return {lines,contexts,prompts,step,advance,begin,wait,
    message:async(text:string)=>{const n=replies('Theater').length;await app.send(text,crypto.randomUUID());await wait(n+1,'Theater');}};
}

test('a directive reaching an idle task advances its picture and restarts the idle interval',{timeout:10000},async t=>{
  const x=await fixture(t,120);await x.begin();
  x.step(90,91);await turn();
  await x.message('Direct');await x.wait(2);
  const report=JSON.parse(x.contexts.at(-1)!.at(-2)!.split('\n')[1]);
  assert.equal(report.battlefield_delta.base_snapshot_sequence,2);
  assert.equal(report.battlefield_delta.snapshot_sequence,3);
  x.step(145,145);await turn();assert.equal(x.prompts().length,2);
  const idle=await x.advance(210,216);
  assert.equal(idle.battlefield_delta.base_snapshot_sequence,3);
  assert.equal(x.lines.some(l=>l.event==='agent_failure'),false);
});

test('stale picture alone stays asleep, an urgent warning stays scoped, next ordinary event refreshes once',{timeout:10000},async t=>{
  const x=await fixture(t);await x.begin();
  x.step(75,350);await turn();assert.equal(x.prompts().length,1);
  const urgent=await x.advance(77,352,[{kind:'own_unit_torpedo_inbound',actor_id:'A',sequence:1,simulation_s:352}]);
  assert.deepEqual(Object.keys(urgent.event_context.units),['A']);assert.equal(urgent.battlefield_delta,undefined);
  const fresh=await x.advance(78,357,[{kind:'own_unit_hit',actor_id:'A',sequence:2,simulation_s:357}]);
  assert.equal(fresh.scheduled_review_due,false);assert.equal(fresh.battlefield_delta.base_snapshot_sequence,2);
  const scoped=await x.advance(120,412,[{kind:'own_unit_hit',actor_id:'A',sequence:3,simulation_s:412}]);
  assert.equal(scoped.event_context.simulation_s,412);assert.equal(scoped.battlefield_delta,undefined);
  x.step(719,1000);await turn();assert.equal(x.prompts().length,4);
  const idle=await x.advance(720,1120);
  assert.equal(idle.battlefield_delta.base_snapshot_sequence,5);assert.equal(x.prompts().at(-1)?.data?.review_kind,'idle');
  assert.equal(x.prompts().at(-1)?.data?.review_interval_wall_s,600);
  await x.advance(1320,1720);
  x.step(2519,2919);await turn();assert.equal(x.prompts().length,6);
  await x.advance(2520,2920);
  assert.equal(x.prompts().at(-1)?.data?.review_interval_wall_s,1200);
});
