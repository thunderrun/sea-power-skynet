import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createModels} from '@earendil-works/pi-ai/models';
import {fauxAssistantMessage,fauxProvider,fauxToolCall} from '@earendil-works/pi-ai/providers/faux';
import {LiveSession} from '../host/live.ts';
import {openTheater,type ChatLine} from '../host/theater.ts';
import {defaults} from './fixture-settings.ts';
import type {Row} from '../shared/replay.ts';
import {fixtureBridge} from './fixture-bridge.ts';

test('both commanders can keep taking turns while read-only analysis runs past two minutes',{timeout:15000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-analysis-')),live=new LiveSession(dir,dir);
  const bridge=await fixtureBridge(live,dir,{native_settings:[{code:'reference_lookup',known:true,value:'resolved-v1'},{code:'terrain_map',known:true,value:'sampled-v1'}]});
  const center={latitude_deg:50,longitude_deg:5};
  let theater:Awaited<ReturnType<typeof openTheater>>|undefined;
  let release!:()=>void;const hold=new Promise<void>(resolve=>{release=resolve;});
  let busy!:()=>void,finishBusy!:()=>void;
  const busyStarted=new Promise<void>(resolve=>{busy=resolve;}),busyTurn=new Promise<void>(resolve=>{finishBusy=resolve;});
  const lines:ChatLine[]=[];live.on('chat',line=>lines.push(line));
  function waitFor(match:(line:ChatLine)=>boolean){
    const seen=lines.find(match);if(seen)return Promise.resolve(seen);
    return new Promise<ChatLine>(resolve=>{const check=(line:ChatLine)=>{if(match(line)){live.off('chat',check);resolve(line);}};live.on('chat',check);});
  }
  try{
    const frame=(seq:number)=>({schema_version:1,session_id:'analysis-link',scene_generation:1,objective_generation:1,execution_profile_id:'fixture-profile',
      simulation_s:seq,snapshot_sequence:seq,simulation_rate:1,own_units:[{actor_id:'survey-unit',kind:1,speed_knots:seq}],contacts:[]});
    await bridge.observation(frame(1));live.playEnabled=true;
    const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(s=>({id:s.model,reasoning:true}))});models.setProvider(fake.provider);
    const call=(name:string,args:Row={})=>fauxAssistantMessage(fauxToolCall(name,args),{stopReason:'toolUse'});
    const delegate=(question:string)=>fauxToolCall('delegate_analysis',{question});
    const workerEvidence:Record<string,string[]>={};
    const problems:unknown[]=[];
    fake.setResponses(Array.from({length:45},()=>async(context,_,__,model)=>{
      try{
        const user=context.messages.findLast(m=>m.role==='user');
        const text=typeof user?.content==='string'?user.content:user?.content.flatMap(b=>b.type==='text'?[b.text]:[]).join('')??'';
        const tools=context.messages.flatMap(m=>m.role==='system'?(m.toolsAdded??[]).map(t=>t.name):[]).sort();
        const last=context.messages.findLast(m=>m.role!=='system');
        const tool=last?.role==='toolResult'?last:undefined;
        const output=tool?.content.flatMap(b=>b.type==='text'?[b.text]:[]).join('')??'';
        if(text.startsWith('Worker question ')){
          assert.equal(model.id,defaults.theater.model);
           assert.deepEqual(tools,['codemode','contact_info','lookup_reference','read_changes','read_fuel_range','read_report','sample_terrain']);
          await hold;
          if(!tool)return call('codemode',{code:"const r = JSON.parse(await tools.read_report({})); return r.snapshot_sequence * 7;"});
          assert.equal(tool.isError,false,output);
          (workerEvidence[text]??=[]).push(output);
          if(text.endsWith('C')&&tool.toolName==='codemode')return call('lookup_reference',{query:'Survey craft'});
          if(text.endsWith('C')&&tool.toolName==='lookup_reference')return call('sample_terrain',{center});
          return fauxAssistantMessage(`${text} finished using snapshot 2.`);
        }
        if(text.includes('job_id')&&text.includes('result'))return fauxAssistantMessage('Analysis received.');
        if(text==='Begin analysis fixture'){
          if(!tool)return call('read_report');
          if(tool.toolName==='read_report')return call('assign_task_group',{name:'Survey',actors:['survey-unit'],order:'Check the survey data.'});
          if(tool.toolName==='assign_task_group')return fauxAssistantMessage([delegate('Worker question A'),delegate('Worker question B')],{stopReason:'toolUse'});
          return fauxAssistantMessage('Theater kept working.');
        }
        if(text==='New operator turn'){busy();await busyTurn;return fauxAssistantMessage('Operator turn complete.');}
        if(text==='Check cursor'){
          if(!tool)return call('read_changes',{since:1});
          assert.equal(JSON.parse(output).battlefield_delta.base_snapshot_sequence,1);
          return fauxAssistantMessage('Theater cursor intact.');
        }
        if(text.includes('Check the survey data.'))return tool?fauxAssistantMessage('Survey kept working.'):fauxAssistantMessage(delegate('Worker question C'),{stopReason:'toolUse'});
        return fauxAssistantMessage('No action.');
      }catch(e){problems.push(e);return fauxAssistantMessage('Fixture assertion failed.');}
    }));
    // Keep individual model requests alive while testing the former whole-job limit.
    t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.now()});
    theater=await openTheater(live,dir,models,defaults,live.state.session!,undefined,{deadlineMs:180_000,delayedMs:30_000,backoffMs:2000});
    await theater.send('Begin analysis fixture','analysis-test');
    await Promise.all(['Theater','Survey'].map(thread=>waitFor(l=>l.thread===thread&&l.event==='agent_reply'&&l.text===`${thread} kept working.`)));
    const starts=lines.filter(l=>l.event==='agent_tool'&&l.text==='delegate_analysis');
    assert.equal(new Set(starts.map(l=>l.data?.job_id)).size,3);
    assert.equal(lines.some(l=>l.data?.sender==='Analysis worker'),false);
    await theater.send('New operator turn','analysis-busy');await busyStarted;
    t.mock.timers.tick(121_000);
    await bridge.observation(frame(2));release();
    const first=await Promise.race([
      bridge.referenceRequest().then(request=>({request})),
      waitFor(l=>l.thread==='Survey'&&l.data?.sender==='Analysis worker').then(line=>({line})),
    ]);
    if('line' in first)assert.fail(`Analysis ended before the reference lookup: ${first.line.text}`);
    const req=first.request;assert.equal(req.name,'Survey craft');
    bridge.referenceAnswer({request_id:req.request_id,status:'found',reference_id:'survey'});
    const terrain=await bridge.referenceRequest();assert.deepEqual(terrain.terrain_center,center);assert.equal(terrain.terrain_spacing_nmi,1);assert.equal(terrain.scene_generation,1);
    const map={status:'ok',scene_generation:1,rows:Array(15).fill('.......#???????')};
    bridge.referenceAnswer({request_id:terrain.request_id,...map});
    const reports=await Promise.all(['A','B','C'].map(letter=>waitFor(l=>l.data?.sender==='Analysis worker'&&l.text.includes(`Worker question ${letter} finished`))));
    assert.deepEqual(reports.map(l=>l.thread),['Theater','Theater','Survey']);
    assert.deepEqual(reports.slice(0,2).map(l=>l.data?.placement),['queued','queued']);
    assert.equal(new Set(reports.map(l=>JSON.parse(l.text).job_id)).size,3);
    for(const evidence of Object.values(workerEvidence))assert.match(evidence[0],/14/);
    assert.equal(JSON.parse(workerEvidence['Worker question C'][1]).reference_id,'survey');
    assert.deepEqual(JSON.parse(workerEvidence['Worker question C'][2]),map);
    finishBusy();
    await theater.send('Check cursor','analysis-cursor');
    await waitFor(l=>l.event==='agent_reply'&&l.text==='Theater cursor intact.');
    assert.deepEqual(problems,[]);
    await theater.close();theater=undefined;
    live.close();await bridge.assertNoMoreCommandsAfterClose();
  }finally{release();finishBusy();await theater?.close();live.close();bridge.socket.destroy();await rm(dir,{recursive:true,force:true});}
});

test('sleeping analysis task survives host restart via SubmissionSettled and aborts cleanly when commander turns off',{timeout:15000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-analysis-sleep-')),live=new LiveSession(dir,dir);
  const bridge=await fixtureBridge(live,dir);
  let theater:Awaited<ReturnType<typeof openTheater>>|undefined;
  let workerStarted!:()=>void,cancelStarted!:()=>void,releaseWorker!:()=>void;
  const started=new Promise<void>(r=>{workerStarted=r;}),cancelBegan=new Promise<void>(r=>{cancelStarted=r;}),hold=new Promise<void>(r=>{releaseWorker=r;});
  const lines:ChatLine[]=[];live.on('chat',line=>lines.push(line));
  function waitFor(match:(line:ChatLine)=>boolean){
    const seen=lines.find(match);if(seen)return Promise.resolve(seen);
    return new Promise<ChatLine>(resolve=>{const check=(line:ChatLine)=>{if(match(line)){live.off('chat',check);resolve(line);}};live.on('chat',check);});
  }
  try{
    const frame=(seq:number)=>({schema_version:1,session_id:'sleep-link',scene_generation:1,objective_generation:1,execution_profile_id:'fixture-profile',
      simulation_s:seq,snapshot_sequence:seq,simulation_rate:1,own_units:[{actor_id:'unit-1',kind:1,speed_knots:12}],contacts:[]});
    await bridge.observation(frame(1));live.playEnabled=true;
    const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(s=>({id:s.model,reasoning:true}))});models.setProvider(fake.provider);
    let workerAttempts=0;
    fake.setResponses(Array.from({length:12},()=>async(context,options)=>{
      const user=context.messages.findLast(m=>m.role==='user');
      const text=typeof user?.content==='string'?user.content:user?.content.flatMap(b=>b.type==='text'?[b.text]:[]).join('')??'';
      const last=context.messages.findLast(m=>m.role!=='system');
      if(text==='Start persistent analysis'){
        return last?.role==='toolResult'?fauxAssistantMessage('Delegated.'):fauxAssistantMessage(fauxToolCall('delegate_analysis',{question:'Compute closing time.'}),{stopReason:'toolUse'});
      }
      if(text==='Compute closing time.'){
        workerAttempts++;
        if(workerAttempts===1){
          workerStarted();
          await new Promise<void>(r=>{options?.signal?.addEventListener('abort',()=>r(),{once:true});});
          return fauxAssistantMessage('',{stopReason:'aborted',errorMessage:'aborted'});
        }
        return fauxAssistantMessage('Closing time is 14 minutes.');
      }
      if(text==='Start cancelled analysis'){
        return last?.role==='toolResult'?fauxAssistantMessage('Delegated cancel.'):fauxAssistantMessage(fauxToolCall('delegate_analysis',{question:'Hold until cancelled.'}),{stopReason:'toolUse'});
      }
      if(text==='Hold until cancelled.'){
        cancelStarted();
        await new Promise<void>(r=>{
          hold.then(()=>r());
          options?.signal?.addEventListener('abort',()=>r(),{once:true});
        });
        if(options?.signal?.aborted)return fauxAssistantMessage('',{stopReason:'aborted',errorMessage:'aborted'});
        return fauxAssistantMessage('Should not report.');
      }
      return fauxAssistantMessage('Acknowledged.');
    }));
    theater=await openTheater(live,dir,models,defaults,live.state.session!);
    await theater.send('Start persistent analysis','start-1');
    await started;
    // Close host while the analysis task is sleeping on SubmissionSettled and the worker is mid-turn.
    await theater.close();theater=undefined;
    // Reopen: the worker reruns and settles, waking the sleeping analysis task to deliver its report once.
    theater=await openTheater(live,dir,models,defaults,live.state.session!);
    const delivered=await waitFor(l=>l.data?.sender==='Analysis worker'&&l.text.includes('Closing time is 14 minutes.'));
    assert.equal(delivered.thread,'Theater');
    assert.equal(lines.filter(l=>l.data?.sender==='Analysis worker'&&l.text.includes('Closing time is 14 minutes.')).length,1);
    assert.equal(workerAttempts,2);
    // Turning AI Commander off while a second analysis task is sleeping aborts cleanly without reporting.
    await theater.send('Start cancelled analysis','start-2');
    await Promise.all([waitFor(l=>l.event==='agent_reply'&&l.text==='Delegated cancel.'),cancelBegan]);
    live.playEnabled=false;
    releaseWorker();
    await new Promise(r=>setTimeout(r,100));
    assert.equal(lines.some(l=>l.text.includes('Should not report.')),false);
    await theater.close();theater=undefined;
    live.close();await bridge.assertNoMoreCommandsAfterClose();
  }finally{releaseWorker();await theater?.close();live.close();bridge.socket.destroy();await rm(dir,{recursive:true,force:true});}
});
