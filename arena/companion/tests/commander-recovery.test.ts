import assert from 'node:assert/strict';
import test from 'node:test';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createModels} from '@earendil-works/pi-ai/models';
import {fauxProvider,fauxAssistantMessage,fauxToolCall} from '@earendil-works/pi-ai/providers/faux';
import {githubCopilotProvider} from '@earendil-works/pi-ai/providers/github-copilot';
import {streamSimple} from '@earendil-works/pi-ai/api/openai-responses';
import {normalizeContext} from '@earendil-works/pi-ai/utils/transcript';
import {LiveSession} from '../host/live.ts';
import {openTheater,type ChatLine} from '../host/theater.ts';
import {withModelDeadline,streamAwareDeadline,deadlineForTotalBudget,deadlineError,deadlineSdkBufferMs,parseRetryAfterMs} from '../host/model-deadline.ts';
import {defaults} from './fixture-settings.ts';
import type {Row} from '../shared/replay.ts';

test('one inference deadline covers missing headers and a silent SSE body on the Responses transport',{timeout:10_000},async()=>{
  let requests=0,sendHeaders=false;
  const server=createServer((req,res)=>{requests++;req.resume();if(sendHeaders){res.writeHead(200,{'content-type':'text/event-stream'});res.flushHeaders();}});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  try{
    const addr=server.address();assert.ok(addr&&typeof addr!=='string');const models=createModels();models.setProvider(githubCopilotProvider());
    const model={...models.getModels('github-copilot').find(m=>m.api==='openai-responses')!,api:'openai-responses' as const,baseUrl:`http://127.0.0.1:${addr.port}`};
    models.streamSimple=(_,context,options)=>streamSimple(model,normalizeContext(context),{...options,apiKey:'loopback-fixture'});
    const limited=withModelDeadline(models,500);
    for(sendHeaders of [false,true]){
      const m=await limited.streamSimple(model,{messages:[{role:'user',content:'Fixture',timestamp:0}]}).result();
      assert.equal(m.stopReason,'error');assert.equal(m.errorMessage,deadlineError);
    }
    assert.equal(requests,2,'each attempt actually reached the local HTTP server exactly once');
  }finally{server.closeAllConnections();server.close();}
});

test('stream-aware model deadline allows steady streaming past TTFT, aborts on mid-stream stall, distinguishes timeout phases, and supports total budget overrides',{timeout:10_000},async()=>{
  const models=createModels();
  const fake=fauxProvider({models:[{id:'m1'}]});models.setProvider(fake.provider);
  const cloudModel=models.getModel(fake.provider.id,'m1')!;
  const endpointModel={...cloudModel,provider:'endpoint-0123456789abcdef01234567'};
  assert.deepEqual(streamAwareDeadline(120_000)(cloudModel),{ttftMs:120_000,stallMs:60_000,totalMs:240_000});
  assert.deepEqual(streamAwareDeadline(120_000)(endpointModel),{ttftMs:180_000,stallMs:60_000,totalMs:300_000});
  assert.deepEqual(deadlineForTotalBudget(300_000),{ttftMs:180_000,stallMs:60_000,totalMs:300_000});
  assert.deepEqual(deadlineForTotalBudget(600_000),{ttftMs:360_000,stallMs:120_000,totalMs:600_000});
  assert.deepEqual(deadlineForTotalBudget(1_800_000),{ttftMs:1_080_000,stallMs:300_000,totalMs:1_800_000});
  assert.deepEqual(deadlineForTotalBudget(60_000),{ttftMs:36_000,stallMs:30_000,totalMs:60_000});
  assert.deepEqual(streamAwareDeadline(120_000,900_000)(cloudModel),{ttftMs:540_000,stallMs:180_000,totalMs:900_000});

  const {AssistantMessageEventStream}=await import('@earendil-works/pi-ai/utils/event-stream');
  const makeMsg=(text:string)=>({role:'assistant' as const,content:[{type:'text' as const,text}],provider:cloudModel.provider,model:cloudModel.id,api:cloudModel.api,timestamp:0,
    stopReason:'stop' as const,usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}});
  let mode:'steady'|'stall'|'silent'|'total'='steady';
  const seenTimeouts:Array<number|undefined>=[];
  const baseModels={...models,streamSimple:(m:typeof cloudModel,_c:unknown,opts?:{signal?:AbortSignal;timeoutMs?:number})=>{
    seenTimeouts.push(opts?.timeoutMs);
    const s=new AssistantMessageEventStream();
    const timers:ReturnType<typeof setTimeout>[]=[];
    opts?.signal?.addEventListener('abort',()=>{for(const t of timers)clearTimeout(t);s.end();},{once:true});
    if(mode==='steady'){
      // 4 chunks spaced 80ms apart = 320ms total (> ttftMs=150ms and > stallMs=140ms, < totalMs=600ms) -> must succeed.
      for(let i=0;i<4;i++){
        timers.push(setTimeout(()=>{
          if(opts?.signal?.aborted)return;
          const partial=makeMsg('a'.repeat(i+1));
          s.push({type:'text_delta',contentIndex:0,delta:'a',partial});
          if(i===3){s.push({type:'done',reason:'stop',message:partial});s.end(partial);}
        },(i+1)*80));
      }
    }else if(mode==='stall'){
      // First token arrives quickly at 40ms, then hangs forever -> must abort at stallMs (140ms).
      timers.push(setTimeout(()=>{if(!opts?.signal?.aborted)s.push({type:'text_delta',contentIndex:0,delta:'a',partial:makeMsg('a')});},40));
    }else if(mode==='total'){
      // Keeps streaming every 60ms forever -> must abort at totalMs (220ms).
      for(let i=0;i<8;i++){
        timers.push(setTimeout(()=>{if(!opts?.signal?.aborted)s.push({type:'text_delta',contentIndex:0,delta:'a',partial:makeMsg('a'.repeat(i+1))});},(i+1)*60));
      }
    }
    // 'silent': sends nothing -> must abort at ttftMs (150ms).
    return s;
  }} as unknown as ReturnType<typeof createModels>;

  const guarded=withModelDeadline(baseModels,()=>({ttftMs:150,stallMs:140,totalMs:600}));
  mode='steady';
  const ok=await guarded.streamSimple(cloudModel,{messages:[{role:'user',content:'hi',timestamp:0}]}).result();
  assert.equal(ok.stopReason,'stop');
  mode='stall';
  const stalled=await guarded.streamSimple(cloudModel,{messages:[{role:'user',content:'hi',timestamp:0}]}).result();
  assert.equal(stalled.stopReason,'error');assert.equal(stalled.errorMessage,`${deadlineError} (stream stalled for 140 ms)`);
  mode='silent';
  const silent=await guarded.streamSimple(cloudModel,{messages:[{role:'user',content:'hi',timestamp:0}]}).result();
  assert.equal(silent.stopReason,'error');assert.equal(silent.errorMessage,`${deadlineError} (no response after 150 ms)`);
  const shortTotal=withModelDeadline(baseModels,()=>({ttftMs:150,stallMs:140,totalMs:220}));
  mode='total';
  const overTotal=await shortTotal.streamSimple(cloudModel,{messages:[{role:'user',content:'hi',timestamp:0}]}).result();
  assert.equal(overTotal.stopReason,'error');assert.equal(overTotal.errorMessage,`${deadlineError} (exceeded 220 ms total limit)`);
  assert.deepEqual(seenTimeouts,[600+deadlineSdkBufferMs,600+deadlineSdkBufferMs,600+deadlineSdkBufferMs,220+deadlineSdkBufferMs],'forwards policy.totalMs + SDK buffer as timeoutMs so our deadline fires first');
});

test('a timeout places one fresh review with a queued directive; other roles and issued work keep running',{timeout:10_000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-recovery-'));await mkdir(join(dir,'matches'));
  const live=new LiveSession(dir,dir);live.state={phase:'live',title:'Fixture',briefing:'',description:'',session:'fixture'};live.playEnabled=true;
  const frame=(seq:number,rate=1,events:Row[]=[])=>{live.snapshot={session_id:'link',scene_generation:1,snapshot_sequence:seq,simulation_s:seq,simulation_rate:rate,contacts:[],
    own_units:[{actor_id:'A',speed:{availability:2},owned_tasks:[{task_id:'existing',kind:1}]},...(seq===1?[{actor_id:'B'}]:[])],battlefield_events:events};live.emit('snapshot',live.snapshot);};frame(1);
  const sends:string[]=[];live.setUnitSpeed=async(_,id)=>{sends.push(id);return {stage:8};};live.unconfirmedOrders=()=>[{command_id:'already-sent',outcome:'unknown'}];
  const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(s=>({id:s.model}))});models.setProvider(fake.provider);
  let release!:()=>void,begin!:()=>void;const hold=new Promise<void>(r=>release=r),started=new Promise<void>(r=>begin=r);
  let step=0,taskCalls=0;const recoveries:Row[]=[],instructions:string[]=[];
  fake.setResponses(Array.from({length:16},()=>async(context,_,__,model)=>{
    if(model.id===defaults.fleet.model){taskCalls++;return fauxAssistantMessage('Survey current.');}
    switch(step++){
      case 0:return fauxAssistantMessage(fauxToolCall('assign_task_group',{name:'Survey',actors:['B'],order:'Record water level.'}),{stopReason:'toolUse'});
      case 1:return fauxAssistantMessage(fauxToolCall('act',{actor_id:'A',action:{op:'set_unit_speed',speed_knots:8}}),{stopReason:'toolUse'});
      case 2:begin();await hold;return fauxAssistantMessage('',{stopReason:'error',errorMessage:'HTTP response headers timed out'});
      default:{const users=context.messages.filter(m=>m.role==='user').map(m=>String(m.content));instructions.push(...users.filter(t=>t==='Keep the original route.'));recoveries.push(...users.filter(t=>t.startsWith('Recovery review\n')).map(t=>JSON.parse(t.split('\n')[1])));return fauxAssistantMessage('Reconciled.');}
    }
  }));
  const lines:ChatLine[]=[];live.on('chat',l=>lines.push(l));
  const seen=async(match:(l:ChatLine)=>boolean)=>{while(!lines.some(match))await once(live,'chat');};
  const theater=await openTheater(live,dir,models,defaults,'fixture',()=>0,{deadlineMs:4000,delayedMs:10,backoffMs:10});
  try{
    await theater.send('Survey and adjust speed.','begin');await started;await seen(l=>l.thread==='Survey'&&l.event==='agent_reply');
    await theater.send('Keep the original route.','queued',{mode:'queue'});
    frame(20,1,[{kind:'own_unit_destroyed',actor_id:'B',sequence:1,simulation_s:18},...Array.from({length:135},(_,i)=>({sequence:i+2,simulation_s:19,kind:'own_unit_hit',actor_id:'A'}))]);
    await seen(l=>l.thread==='Survey'&&l.event==='agent_reply'&&l.simulation_s===20);
    frame(21,0);release();await seen(l=>l.data?.state==='timed_out');
    assert.ok(taskCalls>=2);assert.equal(step,3);
    frame(22);await seen(l=>l.text==='Reconciled.');
    assert.equal(recoveries.length,1);const packet=recoveries[0];assert.equal(packet.alert_history_incomplete,true);assert.equal(packet.recent_confirmed_losses[0].actor_id,'B');
    assert.ok(packet.triggering_events.some((e:Row)=>e.kind==='own_unit_hit'&&e.simulation_s===19));
    const update=packet.battlefield_baseline;assert.equal(update.snapshot_sequence,22);assert.deepEqual(Object.keys(update.state.units),['A']);
    assert.ok(update.state.units.A.active_tasks.existing);assert.equal(update.state.unconfirmed_orders[0].command_id,'already-sent');
    assert.deepEqual(instructions,['Keep the original route.']);assert.deepEqual(sends,['A']);assert.equal(step,4);assert.equal(lines.filter(l=>l.data?.state==='recovered').length,1);
  }finally{release();await theater.close();live.close();await rm(dir,{recursive:true,force:true});}
});

test('successive failures back off, late tool calls are dropped, and suspension cancels further recovery',{timeout:5000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-retry-limit-'));await mkdir(join(dir,'matches'));const live=new LiveSession(dir,dir);
  live.state={phase:'live',title:'Fixture',briefing:'',description:'',session:'retry'};live.playEnabled=true;
  live.snapshot={session_id:'link',scene_generation:1,snapshot_sequence:1,simulation_s:1,simulation_rate:1,contacts:[],own_units:[{actor_id:'A',speed:{availability:2}}]};
  const sends:string[]=[];live.setUnitSpeed=async(_,id)=>{sends.push(id);return {stage:8};};
  const models=createModels(),fake=fauxProvider({models:[{id:defaults.theater.model}]});models.setProvider(fake.provider);
  let release!:()=>void,third!:()=>void,aborted!:()=>void;
  const hold=new Promise<void>(r=>release=r),last=new Promise<void>(r=>third=r),cancelled=new Promise<void>(r=>aborted=r);
  const times:number[]=[];
  fake.setResponses([async()=>{times.push(performance.now());await hold;
    return fauxAssistantMessage(fauxToolCall('act',{actor_id:'A',action:{op:'set_unit_speed',speed_knots:8}}),{stopReason:'toolUse'});},
    ()=>{times.push(performance.now());release();return fauxAssistantMessage('',{stopReason:'error',errorMessage:'Service unavailable'});},
    async(_,options)=>{times.push(performance.now());third();await once(options!.signal!,'abort');aborted();return fauxAssistantMessage('Late');}]);
  const theater=await openTheater(live,dir,models,defaults,'retry',()=>0,{deadlineMs:200,delayedMs:30,backoffMs:40});
  try{
    await theater.send('Review','open');await last;live.playEnabled=false;await cancelled;
    assert.ok(times[1]-times[0]>=220);assert.ok(times[2]-times[1]>=75);
    assert.deepEqual(sends,[]);assert.equal(fake.state.callCount,3);
    assert.deepEqual(live.chat.filter(l=>l.event==='agent_status').map(l=>l.data?.state),['delayed','timed_out']);
    assert.equal(live.chat.filter(l=>l.data?.sender==='Recovery').length,2);
  }finally{release();await theater.close();live.close();await rm(dir,{recursive:true,force:true});}
});

test('parseRetryAfterMs parses retry-after-ms, seconds, and HTTP dates',()=>{
  const now=Date.UTC(2026,11,6,12,0,0);
  assert.equal(parseRetryAfterMs({'Retry-After-Ms':'250','Retry-After':'5'},now),250);
  assert.equal(parseRetryAfterMs({'retry-after':'1.5'},now),1500);
  assert.equal(parseRetryAfterMs({'retry-after':'Sun, 06 Dec 2026 12:00:07 GMT'},now),7000);
  assert.equal(parseRetryAfterMs({'retry-after':'Sun, 06 Dec 2026 11:59:55 GMT'},now),0);
  assert.equal(parseRetryAfterMs({'retry-after':'nonsense'},now),undefined);
  assert.equal(parseRetryAfterMs({},now),undefined);
});

test('requestHealth honors HTTP 429 Retry-After headers before dispatching recovery review',{timeout:10_000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-retry-after-'));await mkdir(join(dir,'matches'));
  const live=new LiveSession(dir,dir);
  live.state={phase:'live',title:'Fixture',briefing:'',description:'',session:'retry-after'};live.playEnabled=true;
  live.snapshot={session_id:'link',scene_generation:1,snapshot_sequence:1,simulation_s:1,simulation_rate:1,contacts:[],own_units:[{actor_id:'A'}]};
  const requestTimes:number[]=[];
  const sse=(event:string,data:object)=>`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  const server=createServer((req,res)=>{
    requestTimes.push(performance.now());
    req.resume();
    if(requestTimes.length===1){
      res.writeHead(429,{'content-type':'application/json','retry-after-ms':'180'});
      res.end(JSON.stringify({error:{message:'Rate limit reached'}}));
      return;
    }
    const item={id:'msg-1',type:'message',status:'completed',role:'assistant',content:[{type:'output_text',text:'Recovered after throttle.',annotations:[]}]};
    res.writeHead(200,{'content-type':'text/event-stream'});
    res.end([
      sse('response.output_item.added',{type:'response.output_item.added',output_index:0,item:{...item,status:'in_progress',content:[]}}),
      sse('response.output_text.delta',{type:'response.output_text.delta',item_id:'msg-1',output_index:0,content_index:0,delta:'Recovered after throttle.'}),
      sse('response.output_item.done',{type:'response.output_item.done',output_index:0,item}),
      sse('response.completed',{type:'response.completed',response:{id:'resp-ok',status:'completed',output:[item],usage:{input_tokens:10,output_tokens:5,total_tokens:15}}}),
    ].join(''));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const addr=server.address();assert.ok(addr&&typeof addr!=='string');
  const models=createModels();models.setProvider(githubCopilotProvider());
  const base=models.getModels('github-copilot').find(m=>m.api==='openai-responses')!;
  const model={...base,id:defaults.theater.model,api:'openai-responses' as const,baseUrl:`http://127.0.0.1:${addr.port}`};
  const origGetModel=models.getModel.bind(models);
  models.getModel=(p,id)=>id===defaults.theater.model?model:origGetModel(p,id);
  models.streamSimple=(_,context,options)=>streamSimple(model,normalizeContext(context),{...options,apiKey:'loopback-fixture'});
  const lines:ChatLine[]=[];live.on('chat',l=>lines.push(l));
  const theater=await openTheater(live,dir,models,defaults,'retry-after',()=>0,{deadlineMs:4000,delayedMs:2000,backoffMs:20});
  t.after(async()=>{await theater.close();await live.close();await rm(dir,{recursive:true,force:true});});
  await theater.send('Check status.','begin');
  while(!lines.some(l=>l.event==='agent_reply'&&l.text==='Recovered after throttle.'))await once(live,'chat',{signal:t.signal});
  assert.equal(requestTimes.length,2);
  assert.ok(requestTimes[1]-requestTimes[0]>=160,`expected Retry-After delay (>=160ms), got ${Math.round(requestTimes[1]-requestTimes[0])}ms`);
  assert.equal(lines.filter(l=>l.data?.state==='recovered').length,1);
});

test('recovery reviews emit deltas once a baseline cursor exists and agent_failure surfaces failure details',{timeout:10_000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-recovery-delta-'));await mkdir(join(dir,'matches'));
  const live=new LiveSession(dir,dir);
  live.state={phase:'live',title:'Fixture',briefing:'',description:'',session:'recovery-delta'};live.playEnabled=true;
  const frame=(seq:number,speed=12)=>{
    live.snapshot={session_id:'link',scene_generation:1,snapshot_sequence:seq,simulation_s:30+seq,simulation_rate:1,contacts:[],
      own_units:[{actor_id:'A',speed_knots:speed,speed:{availability:2}}]};
    live.emit('snapshot',live.snapshot);
  };
  frame(1,12);
  const models=createModels(),fake=fauxProvider({models:[{id:defaults.theater.model,reasoning:true}]});models.setProvider(fake.provider);
  const recoveries:Row[]=[];
  let step=0;
  fake.setResponses(Array.from({length:6},()=>async context=>{
    const users=context.messages.filter(m=>m.role==='user').map(m=>String(m.content));
    const latest=users.at(-1)??'';
    if(latest.startsWith('Recovery review\n'))recoveries.push(JSON.parse(latest.split('\n')[1]));
    switch(step++){
      case 0:return fauxAssistantMessage('Opening complete.');
      case 1:return fauxAssistantMessage('',{stopReason:'error',errorMessage:'HTTP response headers timed out'});
      case 2:return fauxAssistantMessage('',{stopReason:'error',errorMessage:'Service temporarily unavailable'});
      default:return fauxAssistantMessage('Recovered cleanly.');
    }
  }));
  const lines:ChatLine[]=[];live.on('chat',l=>lines.push(l));
  const seen=async(match:(l:ChatLine)=>boolean)=>{while(!lines.some(match))await once(live,'chat',{signal:t.signal});};
  const theater=await openTheater(live,dir,models,{...defaults,singleCommander:true},'recovery-delta',()=>0,{deadlineMs:4000,delayedMs:2000,backoffMs:15});
  t.after(async()=>{await theater.close();live.close();await rm(dir,{recursive:true,force:true});});
  // Trigger opening Scheduled review (establishes the baseline cursor).
  frame(2,12);
  await seen(l=>l.event==='agent_reply'&&l.text==='Opening complete.');
  // Next turn fails twice with retryable errors before recovering.
  frame(3,15);
  await theater.send('Check course.','turn-2');
  await seen(l=>l.event==='agent_reply'&&l.text==='Recovered cleanly.');
  assert.equal(recoveries.length,2,'two recovery reviews were dispatched');
  for(const packet of recoveries){
    assert.equal(packet.battlefield_baseline,undefined,'recovery after an established cursor does not stack another full baseline');
    assert.ok(packet.battlefield_delta,'recovery sends a battlefield_delta instead');
  }
  assert.equal(recoveries[0].battlefield_delta.base_snapshot_sequence,2);
  assert.equal(recoveries[1].battlefield_delta.base_snapshot_sequence,3);
  const failures=lines.filter(l=>l.event==='agent_failure');
  assert.equal(failures.length,2);
  assert.equal(failures[0].text,'Turn ended: model_error — HTTP response headers timed out');
  assert.equal(failures[0].data?.reason,'model_error');
  assert.equal(failures[0].data?.detail,'HTTP response headers timed out');
  assert.equal(failures[1].text,'Turn ended: model_error — Service temporarily unavailable');
  assert.equal(failures[1].data?.detail,'Service temporarily unavailable');
});

test('openTheater applies singleCommanderTimeoutSeconds only when singleCommander is enabled',{timeout:10_000},async t=>{
  for(const enabled of [true,false]){
    const dir=await mkdtemp(join(tmpdir(),'sp-sc-timeout-'));await mkdir(join(dir,'matches'));
    const live=new LiveSession(dir,dir);
    live.state={phase:'live',title:'Fixture',briefing:'',description:'',session:`sc-${enabled}`};live.playEnabled=true;
    live.snapshot={session_id:'link',scene_generation:1,snapshot_sequence:1,simulation_s:1,simulation_rate:1,contacts:[],own_units:[{actor_id:'A'}]};
    const models=createModels(),fake=fauxProvider({models:[{id:defaults.theater.model,reasoning:true}]});models.setProvider(fake.provider);
    fake.setResponses([fauxAssistantMessage('Standing by.')]);
    const origStream=models.streamSimple.bind(models);
    const seenTimeouts:Array<number|undefined>=[];
    models.streamSimple=(model,context,options)=>{seenTimeouts.push(options?.timeoutMs);return origStream(model,context,options);};
    const settings={...defaults,singleCommander:enabled,singleCommanderTimeoutSeconds:720};
    const theater=await openTheater(live,dir,models,settings,`sc-${enabled}`,()=>0);
    t.after(async()=>{await theater.close();live.close();await rm(dir,{recursive:true,force:true});});
    const replied=new Promise<void>(ok=>{function onChat(l:ChatLine){if(l.event==='agent_reply'){live.off('chat',onChat);ok();}}live.on('chat',onChat);});
    await theater.send('Report.','check');
    await replied;
    assert.deepEqual(seenTimeouts,[(enabled?720_000:240_000)+deadlineSdkBufferMs]);
  }
});
