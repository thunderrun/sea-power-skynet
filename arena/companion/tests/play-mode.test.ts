import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { createServer } from 'node:http';
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { bridgeMarker } from '../host/desktop-launch.ts';
import { endpointProviders, endpointTotalSlots } from '../host/endpoint-providers.ts';
import { companionModels, companionProviders, providerCatalog } from '../host/providers.ts';
import { encodePrivate } from '../host/private-config.ts';
import type { Row } from '../shared/replay.ts';
import { connectFixtureOffer, fixtureReady, fixtureRendezvous } from './fixture-bridge.ts';
import { nativeTacviewFixture } from './fixture-tacview.ts';

async function withHost(dir:string,check:(origin:string)=>Promise<void>,staged?:string,nativeSettingsKey?:string,env:NodeJS.ProcessEnv={}){
    const args=staged?[staged,'--workshop']:['--experimental-strip-types',fileURLToPath(new URL('../host/server.ts',import.meta.url))];
    const child=spawn(process.env.COMPANION_SMOKE_NODE??process.execPath,args,{
      env:{...process.env,COPILOT_GITHUB_TOKEN:undefined,SPAI_NATIVE_SETTINGS_KEY:nativeSettingsKey,AZURE_OPENAI_API_KEY:undefined,AZURE_OPENAI_BASE_URL:undefined,AZURE_OPENAI_RESOURCE_NAME:undefined,
        COMPANION_DATA_DIR:dir,COMPANION_CONFIG_DIR:join(dir,'config'),SEA_POWER_GAME_DIR:join(dir,'game'),XDG_CONFIG_HOME:dir,COMPANION_PORT:'0',...env},
      cwd:dir,stdio:['pipe','pipe','inherit'],
    });
    const exit=once(child,'exit'),log=createInterface({input:child.stdout});
    try{
      const [line]=await Promise.race([once(log,'line'),exit.then(()=>{throw Error('Host did not start');})]);
      let origin:string;
      if(staged){const state=JSON.parse(line);assert.equal(typeof state.port,'number');origin=`http://127.0.0.1:${state.port}`;}
      else{const match=/^Sea Power Commander: (http:\/\/127\.0\.0\.1:\d+)\/$/.exec(line);assert.ok(match);origin=match[1];}
      await check(origin);
    }finally{log.close();if(staged)child.stdin.end();else child.kill();await exit;}
}
const putMode=(origin:string,enabled:boolean)=>fetch(origin+'/api/play',{method:'PUT',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({enabled})});
const putSnapshots=(origin:string,enabled:boolean)=>fetch(origin+'/api/save-snapshots',{method:'PUT',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({enabled})});
const post=(origin:string,path:string,input:object)=>fetch(origin+path,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(input)});

test('the external native menu uses authenticated receipts and can switch capture off without losing the launcher preview',{timeout:10000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'commander-native-settings-')),key=crypto.randomUUID().replaceAll('-','').repeat(2);
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'play-mode.json'),JSON.stringify({master:false}));
  const discovery=fixtureRendezvous(join(dir,'game')),ticket='3'.repeat(32);
  await mkdir(discovery,{recursive:true});await fixtureReady(discovery,ticket);
  await writeFile(join(discovery,'preview'),'briefing-ready\nFixture\n\n');
  await withHost(dir,async origin=>{
    const url=origin+'/api/native-settings',headers={Authorization:'Bearer '+key,'Content-Type':'application/json'};
    const settings=async(input?:object)=>{
      const r=await fetch(url,input?{method:'POST',headers,body:JSON.stringify(input)}:{headers});
      assert.equal(r.status,200);return r.json();
    };
    assert.equal((await fetch(url)).status,403);
    assert.equal((await fetch(url,{headers:{...headers,Origin:origin}})).status,403);
    assert.equal((await settings()).master,false);
    for(let i=0;i<30;i++){
      const state=await (await fetch(origin+'/api/status')).json();
      if(state.title==='Fixture')break;
      assert.ok(i<29,'preview was not observed with capture off');await delay(60);
    }
    const offer=join(discovery,'request-'+ticket);
    await assert.rejects(readFile(offer),{code:'ENOENT'});
    assert.equal((await settings({action:'master',enabled:true})).master,true);
    for(let i=0;i<30;i++){
      const request=await readFile(offer,'utf8').catch(()=>undefined);
      if(request){assert.match(request,/companion-\d+\n$/);break;}
      assert.ok(i<29,'enabled menu did not allow the offer');await delay(60);
    }
    assert.equal((await settings({action:'master',enabled:false})).master,false);
    await assert.rejects(readFile(offer),{code:'ENOENT'});
  },undefined,key);
});

test('provider setup persists Pi credentials privately and advertises the actual catalog without invoking a model',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'commander-providers-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const fixture='auth-fixture-only';
  await withHost(dir,async origin=>{
    const path='/api/providers',input={action:'login',provider:'anthropic',method:'api_key'};
    const denied=await fetch(origin+path,{method:'POST',headers:{Origin:'http://example.invalid','Content-Type':'application/json'},body:JSON.stringify(input)});assert.equal(denied.status,403);
    const start=await post(origin,path,input);assert.equal(start.status,200);const login=await start.json();assert.equal(login.prompt.input.type,'secret');
    const wrong=await post(origin,path,{action:'answer',id:login.id,step:login.prompt.step+1,answer:fixture});assert.equal(wrong.status,409);
    const empty=await post(origin,path,{action:'answer',id:login.id,step:login.prompt.step,answer:' '});assert.equal(empty.status,409);
    const reply=await post(origin,path,{action:'answer',id:login.id,step:login.prompt.step,answer:fixture});assert.equal(reply.status,200);assert.ok(!(await reply.text()).includes(fixture));
    // The setup view can close after submitting its final answer. Read-only clients must
    // see the default without a final login status request (or a game restart).
    let profiles:Row[]=[];
    for(let i=0;i<80&&!profiles.length;i++){
      profiles=(await (await fetch(origin+'/api/commanders')).json()).library.profiles;
      if(!profiles.length)await delay(25);
    }
    assert.equal(profiles[0]?.settings.theater.provider,'anthropic');
    let state='working';while(state==='working'){state=(await (await post(origin,path,{action:'status',id:login.id})).json()).state;}assert.equal(state,'done');
  });
  await withHost(dir,async origin=>{
    const response=await (await fetch(origin+'/api/providers')).text();assert.ok(!response.includes(fixture));
    const catalog=JSON.parse(response) as {id:string;configured:boolean;models:{id:string}[]}[];
    assert.equal(catalog.find(p=>p.id==='anthropic')?.configured,true);
    for(const provider of ['azure','github-copilot'])assert.ok(catalog.find(p=>p.id===provider)?.models.some(m=>m.id==='gpt-6.1-terra'));
    assert.ok(!(await (await fetch(origin+'/api/commanders')).text()).includes(fixture));
  });
});

test('Azure adds an endpoint to an existing key and clears saved setup without changing profiles',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'commander-azure-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const config=join(dir,'config'),key='saved-azure-fixture',path='/api/providers';
  await mkdir(config);await writeFile(join(config,'provider-azure.json'),await encodePrivate({type:'api_key',key}));
  const url='https://example.openai.azure.com',modelId='gpt-6.1-terra',deployment='my-terra';
  const azureConfig=(origin:string)=>post(origin,path,{action:'azure_config'});
  const clear=(origin:string)=>post(origin,path,{action:'clear_provider',provider:'azure'});
  const azureRow=async(origin:string)=>(await (await fetch(origin+path)).json()).find((p:Row)=>p.id==='azure');
  const input={action:'save_azure',url,apiKey:'',apiVersion:'v1',deploymentMap:`${modelId}=${deployment}`};
  await withHost(dir,async origin=>{
    const row=await azureRow(origin);assert.equal(row.configured,false);assert.equal(row.saved,true);
    const settings=await (await azureConfig(origin)).json();assert.deepEqual(settings,{url:'',deploymentMap:'',apiVersion:'',hasKey:true,hasEnvironmentEndpoint:false});
    assert.equal((await post(origin,path,{...input,url:`${url}/?api-key=unexpected`})).status,409);
    assert.equal((await post(origin,path,{...input,deploymentMap:'no-model'})).status,409);
    const saved=await post(origin,path,input);assert.equal(saved.status,200,await saved.clone().text());assert.deepEqual(await saved.json(),{provider:'azure'});
    assert.equal((await azureRow(origin)).configured,true);
  });

  const models=companionModels(config),model=models.getModel('azure',modelId);assert.ok(model);
  const requests:{url:URL;key:string|null;model:string;redirect:RequestRedirect}[]=[];
  await models.streamSimple(model,{messages:[]},{maxRetries:0,fetch:async(input,init)=>{
    const request=new Request(input,init),body=await request.json();
    requests.push({url:new URL(request.url),key:request.headers.get('api-key'),model:body.model,redirect:request.redirect});
    return Response.json({error:{message:'fixture'}},{status:400});
  }}).result();
  assert.deepEqual(requests,[{url:new URL(`${url}/openai/v1/responses?api-version=v1`),key,model:deployment,redirect:'error'}]);

  await withHost(dir,async origin=>{
    assert.equal((await azureRow(origin)).configured,true);
    const settings=await (await azureConfig(origin)).text();assert.ok(!settings.includes(key));assert.equal(JSON.parse(settings).deploymentMap,input.deploymentMap);
    const profiles=await (await fetch(origin+'/api/commanders')).json();
    const removed=await clear(origin);assert.equal(removed.status,200);assert.deepEqual(await removed.json(),{configured:true});
    assert.equal((await azureRow(origin)).saved,false);
    assert.equal((await clear(origin)).status,409);
    assert.deepEqual(await (await fetch(origin+'/api/commanders')).json(),profiles);
  },undefined,undefined,{AZURE_OPENAI_API_KEY:'host-fixture',AZURE_OPENAI_BASE_URL:url});
  await withHost(dir,async origin=>assert.equal((await azureRow(origin)).configured,false));

  const ambientKey=process.env.AZURE_OPENAI_API_KEY;
  try{
    process.env.AZURE_OPENAI_API_KEY='host-fixture';
    const ambient=companionProviders(config);
    await ambient.azure.save(input);
    const auth=await ambient.models.getAuth('azure');
    assert.equal(auth?.auth.apiKey,'host-fixture');assert.equal(auth.env?.AZURE_OPENAI_BASE_URL,url);
    assert.ok(!(await readFile(join(config,'provider-azure.json'),'utf8')).includes('host-fixture'));
  }finally{
    if(ambientKey===undefined)delete process.env.AZURE_OPENAI_API_KEY;
    else process.env.AZURE_OPENAI_API_KEY=ambientKey;
  }
});

test('Radius restores a saved account catalog offline and resets it when its credentials are cleared',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'commander-radius-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'provider-radius.json'),await encodePrivate({type:'api_key',key:'radius-fixture'}));
  const fixture={id:'account-chat',name:'Account chat',reasoning:false,input:['text'],cost:{input:0,output:0,cacheRead:0,cacheWrite:0},contextWindow:8192,maxTokens:1024};
  const refresh=t.mock.method(globalThis,'fetch',async(input:URL,init:RequestInit)=>{
    assert.equal(input.href,'https://radius.pi.dev/v1/config');assert.equal(new Headers(init.headers).get('authorization'),'Bearer radius-fixture');
    return Response.json({baseUrl:'https://fixture.invalid/v1',models:[fixture]});
  });
  const first=companionProviders(dir);
  const result=await first.models.refresh({providers:['radius']});assert.equal(result.errors.size,0);
  assert.deepEqual((await first.models.getAvailable('radius')).map(m=>m.id),[fixture.id]);
  const restored=companionProviders(dir);
  await restored.models.refresh({allowNetwork:false});
  assert.deepEqual((await restored.models.getAvailable('radius')).map(m=>m.id),[fixture.id]);
  await writeFile(join(dir,'provider-radius.json'),await encodePrivate({type:'api_key',key:'other-account-fixture'}));
  const changed=companionProviders(dir);
  await changed.models.refresh({allowNetwork:false});
  assert.equal(changed.models.getModel('radius',fixture.id),undefined);
  await restored.resetCatalog('radius');await restored.models.logout('radius');
  assert.equal(restored.models.getModel('radius',fixture.id),undefined);assert.equal(refresh.mock.callCount(),1);
  await assert.rejects(readFile(join(dir,'catalog-radius.json')),{code:'ENOENT'});
});

test('an unfamiliar endpoint automatically assigns a chat model to both sides and keeps profile edits',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'commander-choose-model-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const endpoint=createServer((_req,res)=>res.end(JSON.stringify({data:[{id:'local-embed'},{id:'local-base'},{id:'local-instruct'}]})));
  endpoint.listen(0,'127.0.0.1');await once(endpoint,'listening');t.after(()=>{endpoint.closeAllConnections();endpoint.close();});
  const addr=endpoint.address();assert.ok(addr&&typeof addr!=='string');
  let removedProvider='';
  await withHost(dir,async origin=>{
    const saved=await post(origin,'/api/providers',{action:'save_endpoint',url:`http://127.0.0.1:${addr.port}`,contextWindow:32000,reasoning:'server'});
    assert.equal(saved.status,200);const {provider}=await saved.json();
    const created=(await (await fetch(origin+'/api/commanders')).json()).library;
    assert.equal(created.profiles.length,3);
    assert.deepEqual(created.profiles.map((p:Row)=>p.name),['Aggressive','Balanced','Cautious']);
    const profile=created.profiles.find((p:Row)=>p.name==='Balanced')!;
    assert.ok(created.profiles[0].settings.theater.instructions.length>50);
    assert.equal(profile.settings.theater.instructions,'');
    assert.ok(created.profiles[2].settings.theater.instructions.length>50);
    for(const role of ['theater','fleet']){
      assert.equal(profile.settings[role].provider,provider);assert.equal(profile.settings[role].model,'local-instruct');
      assert.equal(profile.settings[role].effort,'default');
    }
    assert.deepEqual(profile.settings.strike,{inheritFleet:true,instructions:''});
    assert.deepEqual(profile.settings.submarine,{inheritFleet:true,instructions:''});
    assert.deepEqual(created.assigned,{player:profile.id,opponent:profile.id});
    assert.equal((await post(origin,'/api/commanders',{revision:created.revision,profile:{...profile,name:'My team'}})).status,409);
    assert.equal((await post(origin,'/api/commanders',{revision:created.revision,deleteId:profile.id})).status,409);
    const edit={...profile,settings:structuredClone(profile.settings)};
    for(const role of Object.values(edit.settings) as Row[])role.instructions='界'.repeat(4000);
    // Clients may serialize non-ASCII instructions as six-byte JSON escapes.
    const body=JSON.stringify({revision:created.revision,profile:edit}).replaceAll('界','\\u754c');
    assert.ok(Buffer.byteLength(body)>65536);
    const save=await fetch(origin+'/api/commanders',{method:'POST',headers:{origin,'Content-Type':'application/json'},body});
    assert.equal(save.status,200);
    const savedLib=await save.json();
    const custom={id:crypto.randomUUID(),name:'My team',settings:structuredClone(profile.settings)};
    const createdCustom=await post(origin,'/api/commanders',{revision:savedLib.revision,profile:custom,side:'player'});
    assert.equal(createdCustom.status,200);
    const reloaded=await post(origin,'/api/providers',{action:'save_endpoint',provider,url:`http://127.0.0.1:${addr.port}`,contextWindow:32000,reasoning:'server'});
    assert.equal(reloaded.status,200);
    const afterReload=(await (await fetch(origin+'/api/commanders')).json()).library.profiles;
    assert.equal(afterReload.length,4);
    assert.deepEqual(afterReload.find((p:Row)=>p.id===edit.id),edit);
    assert.deepEqual(afterReload.find((p:Row)=>p.id===custom.id),custom);
    const removed=await post(origin,'/api/providers',{action:'clear_provider',provider});assert.equal(removed.status,200);assert.deepEqual(await removed.json(),{configured:false});
    removedProvider=provider;
  });
  await withHost(dir,async origin=>{
    assert.ok(!(await (await fetch(origin+'/api/providers')).json()).some((p:Row)=>p.id===removedProvider));
    const library=(await (await fetch(origin+'/api/commanders')).json()).library;
    const edited=library.profiles.find((p:Row)=>p.id===library.assigned.player);
    assert.equal(edited?.name,'My team');assert.equal(edited?.settings.theater.provider,removedProvider);
  });
});

test('existing installation with only Default keeps it assigned and adopts the new task interval',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'commander-upgrade-builtins-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const config=join(dir,'config');await mkdir(config,{recursive:true});
  await writeFile(join(config,'provider-anthropic.json'),await encodePrivate({type:'api_key',key:'fixture-key'}));
  const defaultId=crypto.randomUUID();
  const role={provider:'anthropic',model:'claude-sonnet-4-6',effort:'medium',reviewIntervalSeconds:240,instructions:''};
  await writeFile(join(dir,'profiles.json'),JSON.stringify({
    version:3,revision:2,
    profiles:[{id:defaultId,name:'Default',settings:{theater:{...role,instructions:'Keep existing instructions.'},fleet:{...role,reviewIntervalSeconds:120},strike:{inheritFleet:true,instructions:''},submarine:{inheritFleet:true,instructions:''}}}],
    assigned:{player:defaultId,opponent:defaultId},
  }));
  await withHost(dir,async origin=>{
    const {library}=await (await fetch(origin+'/api/commanders')).json();
    assert.deepEqual(library.profiles.map((p:Row)=>p.name),['Default','Aggressive','Balanced','Cautious']);
    assert.deepEqual(library.assigned,{player:defaultId,opponent:defaultId});
    const aggressive=library.profiles.find((p:Row)=>p.name==='Aggressive');
    assert.equal(aggressive.settings.theater.provider,'anthropic');
    assert.equal(aggressive.settings.theater.reviewIntervalSeconds,240);
    assert.ok(aggressive.settings.theater.instructions.includes('attack-effectively-first'));
    const savedDefault=library.profiles.find((p:Row)=>p.id===defaultId);
    assert.equal(savedDefault.settings.theater.instructions,'Keep existing instructions.');
    assert.equal(savedDefault.settings.theater.reviewIntervalSeconds,240);
    assert.ok(library.profiles.every((p:Row)=>p.settings.fleet.reviewIntervalSeconds===600));
  });
});

test('Play with AI defaults on and a saved off choice survives a host restart', {timeout:10000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'companion-play-mode-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const get=async(origin:string)=>(await (await fetch(origin+'/api/settings')).json()).playEnabled;
  await withHost(dir,async origin=>{
    assert.equal(await get(origin),true);
    const r=await putMode(origin,false);
    assert.equal(r.status,200);assert.equal((await r.json()).enabled,false);
  });
  await withHost(dir,async origin=>assert.equal(await get(origin),false));
});

test('endpoint context windows preserve old overrides, detect per-model limits, and fall back after restart',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'commander-window-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const data=[{id:'large',context_length:128000,top_provider:{context_length:64000}},
    {id:'local',loaded_context_length:8192,max_context_length:65536},{id:'local',max_model_len:4096},
    {id:'unknown',context_window:-1}];
  const endpoint=createServer((_req,res)=>res.end(JSON.stringify({data})));
  endpoint.listen(0,'127.0.0.1');await once(endpoint,'listening');t.after(()=>{endpoint.closeAllConnections();endpoint.close();});
  const addr=endpoint.address();assert.ok(addr&&typeof addr!=='string');const input={url:`http://127.0.0.1:${addr.port}/v1`,reasoning:'server' as const};
  await writeFile(join(dir,'endpoints.json'),await encodePrivate([{...input,contextWindow:16384,modelIds:['large']}]));
  let models=companionModels(dir),store=await endpointProviders(models,dir);
  const id=models.getProviders().find(p=>p.name===input.url)!.id;
  const limits=()=>models.getModels(id).map(m=>m.contextWindow);
  const outputLimits=()=>models.getModels(id).map(m=>m.maxTokens);
  assert.deepEqual(limits(),[16384]);assert.deepEqual(outputLimits(),[16384]);assert.equal(store.config(id)?.contextWindow,16384);
  await store.save({...input,provider:id});assert.deepEqual(limits(),[64000,4096,32768]);assert.deepEqual(outputLimits(),[32768,4096,32768]);
  models=companionModels(dir);store=await endpointProviders(models,dir);
  assert.equal(store.config(id)?.contextWindow,undefined);assert.deepEqual(limits(),[64000,4096,32768]);assert.deepEqual(outputLimits(),[32768,4096,32768]);
  await store.save({...input,provider:id,contextWindow:65536});assert.deepEqual(limits(),[65536,65536,65536]);assert.deepEqual(outputLimits(),[32768,32768,32768]);
  await assert.rejects(store.save({...input,provider:id,contextWindow:0}),/at least 2/);
});

test('endpoint discovery reads llama.cpp meta.n_ctx and /props capabilities and preserves reasoning_content across pi-durable turns',{timeout:15000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'commander-llama-props-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const calls:Row[]=[];
  const endpoint=createServer(async(req,res)=>{
    if(req.url==='/v1/models'){
      res.setHeader('content-type','application/json');
      res.end(JSON.stringify({data:[{id:'Qwen4-35B-A3B',owned_by:'llamacpp',meta:{n_ctx:131072}}]}));
      return;
    }
    if(req.url==='/props'){
      res.setHeader('content-type','application/json');
      res.end(JSON.stringify({
        total_slots:2,
        default_generation_settings:{n_ctx:65536},
        chat_template_caps:{reasoning_effort_levels:['low','high','xhigh'],reasoning_effort_rejected:['minimal','medium','max']},
      }));
      return;
    }
    if(req.url==='/v1/chat/completions'){
      let text='';for await(const chunk of req)text+=chunk;const body=JSON.parse(text);calls.push(body);
      const turn=calls.length;
      const delta=turn===1
        ?{reasoning_content:'Initial tactical thought.',tool_calls:[{index:0,id:'call_1',type:'function',function:{name:'inspect_counter',arguments:'{}'}}]}
        :turn===2
          ?{reasoning_content:'Turn 1 wrap-up.',content:'Reply 1'}
          :{reasoning_content:'Turn 2 synthesis.',content:'Reply 2'};
      res.writeHead(200,{'content-type':'text/event-stream'});
      res.end(`data: ${JSON.stringify({id:`turn-${turn}`,object:'chat.completion.chunk',model:'Qwen4-35B-A3B',choices:[{index:0,delta,finish_reason:turn===1?'tool_calls':'stop'}]})}\n\ndata: [DONE]\n\n`);
      return;
    }
    res.writeHead(404).end();
  });
  endpoint.listen(0,'127.0.0.1');await once(endpoint,'listening');t.after(()=>{endpoint.closeAllConnections();endpoint.close();});
  const addr=endpoint.address();assert.ok(addr&&typeof addr!=='string');const url=`http://127.0.0.1:${addr.port}/v1`;
  let models=companionModels(dir),store=await endpointProviders(models,dir);
  const {provider}=await store.save({url,reasoning:'openai'});
  // Single-model /props default_generation_settings.n_ctx (65536) caps larger /v1/models meta.n_ctx (131072).
  assert.equal(models.getModel(provider,'Qwen4-35B-A3B')?.contextWindow,65536);
  assert.equal(endpointTotalSlots(models,provider),2);
  // Reload from persisted endpoints.json and verify /props metadata + efforts survive restart without leaking across Models instances.
  const otherModels=companionModels(dir);
  assert.equal(endpointTotalSlots(otherModels,provider),undefined);
  models=companionModels(dir);store=await endpointProviders(models,dir);
  assert.equal(endpointTotalSlots(models,provider),2);
  const catalog=await providerCatalog(models,async()=>false);
  const local=catalog.find(p=>p.id===provider)!;
  assert.deepEqual(local.models[0].efforts,['default','off','low','high','xhigh']);
  // Model default (effort: 'default') never sends reasoning_effort or chat_template_kwargs even when /props advertises effort levels.
  const {applyModelCompatibility}=await import('../host/model-compatibility.ts');
  const qwenModel=models.getModel(provider,'Qwen4-35B-A3B')!;
  const compatOut=applyModelCompatibility(qwenModel,{model:qwenModel.id,reasoning_effort:'none',chat_template_kwargs:{enable_thinking:false}},{provider,model:qwenModel.id,effort:'default',reviewIntervalSeconds:60,instructions:''});
  assert.equal((compatOut?.payload as Row)?.reasoning_effort,undefined);
  assert.equal((compatOut?.payload as Row)?.chat_template_kwargs,undefined);
  // Verify chat_template_kwargs effort control (Pi 1.10 #12994) and reasoning_content replay across turns.
  const {Harness,createRegistry,defineExtension,defineTool}=await import('@earendil-works/pi-durable');
  const {openNodeSqliteStorage}=await import('@earendil-works/pi-durable/storage/sqlite/node');
  const {BACKGROUND_CONTEXT}=await import('@earendil-works/chord/context');
  const {obj}=await import('@earendil-works/pi-schema');
  const {withModelDeadline,streamAwareDeadline}=await import('../host/model-deadline.ts');
  const registry=createRegistry();
  const counterExt=defineExtension({name:'counter',tools:[defineTool({name:'inspect_counter',description:'Read counter',parameters:obj({}),replay:'safe',execute:async()=>({output:[{type:'text',text:'7'}]})})]});
  registry.install(counterExt);
  const harness=await Harness.open(await openNodeSqliteStorage(join(dir,'replay.sqlite')),{models:withModelDeadline(models,streamAwareDeadline()),registry,settings:{retry:{enabled:false},stream:{maxRetries:0}}},BACKGROUND_CONTEXT);
  try{
    const conv=await harness.createConversation({ownership:{kind:'ownerless'},agent:{extensions:[counterExt],model:{provider,modelId:'Qwen4-35B-A3B'},thinkingLevel:'low'}},BACKGROUND_CONTEXT);
    const sub1=await conv.submit({type:'input',requestId:'t1',content:'Turn 1'},BACKGROUND_CONTEXT);
    assert.equal((await sub1.wait(BACKGROUND_CONTEXT)).status,'done');
    const sub2=await conv.submit({type:'input',requestId:'t2',content:'Turn 2'},BACKGROUND_CONTEXT);
    assert.equal((await sub2.wait(BACKGROUND_CONTEXT)).status,'done');
    const offConv=await harness.createConversation({ownership:{kind:'ownerless'},agent:{extensions:[counterExt],model:{provider,modelId:'Qwen4-35B-A3B'},thinkingLevel:'off'}},BACKGROUND_CONTEXT);
    const subOff=await offConv.submit({type:'input',requestId:'t-off',content:'Turn off'},BACKGROUND_CONTEXT);
    assert.equal((await subOff.wait(BACKGROUND_CONTEXT)).status,'done');
    assert.equal(calls.length,4);
    assert.equal(calls[0].reasoning_effort,undefined);
    assert.deepEqual(calls[0].chat_template_kwargs,{enable_thinking:true,reasoning_effort:'low'});
    assert.equal(calls[3].reasoning_effort,undefined);
    assert.deepEqual(calls[3].chat_template_kwargs,{enable_thinking:false});
    const turn2Assistants=calls[2].messages.filter((m:Row)=>m.role==='assistant');
    assert.deepEqual(turn2Assistants.map((m:Row)=>m.reasoning_content),['Initial tactical thought.','Turn 1 wrap-up.']);
  }finally{await harness.close(BACKGROUND_CONTEXT);}
});

test('a saved LAN-compatible endpoint lists models and completes a streamed tool round trip after restart', {timeout:15000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'commander-endpoint-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const key='private-fixture-key',calls:Row[]=[];
  let redirectChat=false,redirectedRequests=0;
  const endpoint=createServer(async(req,res)=>{
    if(req.headers.authorization!==`Bearer ${key}`){res.writeHead(401).end();return;}
    if(req.url==='/v1/models'){res.setHeader('content-type','application/json');res.end(JSON.stringify({data:[{id:'survey-model'}]}));return;}
    if(req.url==='/redirected'){redirectedRequests++;res.writeHead(404).end();return;}
    if(req.url!=='/v1/chat/completions'){res.writeHead(404).end();return;}
    if(redirectChat){res.writeHead(307,{Location:'/redirected'}).end();return;}
    let text='';for await(const chunk of req)text+=chunk;const body=JSON.parse(text);calls.push(body);
    const done=body.messages.some((m:Row)=>m.role==='tool');
    const delta=done?{content:'7'}:{reasoning_content:'Read the fixture.',tool_calls:[{index:0,id:'call_1',type:'function',function:{name:'inspect_counter',arguments:'{}'}}]};
    res.writeHead(200,{'content-type':'text/event-stream'});
    res.end(`data: ${JSON.stringify({id:'fixture',object:'chat.completion.chunk',model:'survey-model',choices:[{index:0,delta,finish_reason:done?'stop':'tool_calls'}]})}\n\ndata: [DONE]\n\n`);
  });endpoint.listen(0,'127.0.0.1');await once(endpoint,'listening');t.after(()=>{endpoint.closeAllConnections();endpoint.close();});
  const addr=endpoint.address();assert.ok(addr&&typeof addr!=='string');const url=`http://127.0.0.1:${addr.port}`;
  let provider='';
  await withHost(dir,async origin=>{
    const input={action:'save_endpoint',url,contextWindow:32768,reasoning:'qwen'};
    assert.equal((await post(origin,'/api/providers',{...input,url:`${url}/?key=hidden`})).status,409);
    assert.equal((await post(origin,'/api/providers',input)).status,409);
    const saved=await post(origin,'/api/providers',{...input,apiKey:key});assert.equal(saved.status,200);provider=(await saved.json()).provider;
    assert.equal((await post(origin,'/api/providers',{...input,url:url+'/v1/'})).status,409);
    assert.equal((await post(origin,'/api/providers',{...input,provider,url:url+'/other'})).status,409);
    assert.equal((await post(origin,'/api/providers',{...input,provider,contextWindow:16384})).status,200);
    assert.equal(calls.length,0);
  },process.env.COMPANION_SMOKE_ENTRY);
  if(process.platform==='win32'){
    const saved=await readFile(join(dir,'config/endpoints.json'),'utf8');
    assert.ok(!saved.includes(key),'The host wrote the endpoint key in plaintext');
    assert.deepEqual(Object.keys(JSON.parse(saved)),['dpapi']);
  }
  await withHost(dir,async origin=>{
    const catalog=await (await fetch(origin+'/api/providers')).text();assert.ok(!catalog.includes(key));
    const local=JSON.parse(catalog).find((p:Row)=>p.id===provider);assert.equal(local.configured,true);assert.equal(local.endpoint.url,url+'/v1');
    assert.equal(local.endpoint.contextWindow,16384);
    assert.deepEqual(local.models[0].efforts,['default','off','low']);
    const checked=await post(origin,'/api/providers',{action:'test',provider,model:'survey-model'});assert.equal(checked.status,200,await checked.text());
    assert.equal(calls.length,2);assert.equal(calls[0].tools[0].function.name,'inspect_counter');assert.equal(typeof calls[0].chat_template_kwargs.enable_thinking,'boolean');
    assert.ok(calls[1].messages.some((m:Row)=>m.role==='tool'&&m.tool_call_id==='call_1'));
    redirectChat=true;
    assert.equal((await post(origin,'/api/providers',{action:'test',provider,model:'survey-model'})).status,409);
    assert.equal(redirectedRequests,0);
  },process.env.COMPANION_SMOKE_ENTRY);
});

async function liveEvents(origin:string,path='/api/events'){
  const response=await fetch(origin+path);assert.equal(response.status,200);
  const body=response.body!.getReader(),decoder=new TextDecoder();let buffer='';
  return {close:()=>body.cancel(),async take(event:string){
    for(;;){
      const end=buffer.indexOf('\n\n');
      if(end<0){const {value,done}=await body.read();assert.ok(!done,`Stream closed waiting for ${event}`);buffer+=decoder.decode(value,{stream:true});continue;}
      const [name,data]=buffer.slice(0,end).split('\n');buffer=buffer.slice(end+2);
      if(name===`event: ${event}`)return JSON.parse(data.slice(6)) as Row;
    }
  }};
}

test('a browser joins a large two-side match and continues receiving updates after bootstrap',{timeout:12000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-two-side-events-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const game=join(dir,'game'),parent=fixtureRendezvous(game),red=join(parent,'opponent');
  await mkdir(red,{recursive:true});await writeFile(join(parent,'preview'),'briefing\nFixture\n\n');
  const native=await nativeTacviewFixture(game);
  const replay={profile_id:'fixture-profile',mission_id:crypto.randomUUID()};
  await writeFile(join(dir,'play-mode.json'),'{"enabled":false}');
  await writeFile(join(dir,'cinematic.json'),'{"enabled":true}');
  await withHost(dir,async origin=>{
    const r=await fetch(origin+'/api/play?side=opponent',{method:'PUT',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({enabled:true,brief:'Fixture only.'})});assert.equal(r.status,200);await r.text();
    const bridgeEvents=new EventEmitter();
    const attach=async(path:string,role:number)=>{
      const ticket=(role===1?'b':'c').repeat(32);await fixtureReady(path,ticket);
      for(let i=0;i<180;i++){if(await readFile(join(path,'request-'+ticket)).then(()=>true,()=>false))break;await delay(20);}
      return connectFixtureOffer(bridgeEvents,path,ticket,{role});
    };
    const blue=await attach(parent,1),opponent=await attach(red,2);
    const row=(seq:number)=>({session_id:'fixture-wire',scene_generation:1,execution_profile_id:'fixture-profile',snapshot_sequence:seq,simulation_s:seq*20,simulation_rate:20,mission_clock:{zulu_at_zero_s:20},contacts:[],own_units:[],padding:'x'.repeat(650000)});
    const first=await liveEvents(origin);
    try{
      await first.take('scenario_launch');
      blue.replayMetadata(replay);blue.publish(row(1));await first.take('snapshot');await first.take('recordings');
      opponent.publish(row(1));await first.take('opponent_snapshot');opponent.replayMetadata({...replay,recording:native.file});await first.take('recordings');
      const joined=await liveEvents(origin);
      try{
        assert.equal((await joined.take('opponent_play_mode')).enabled,true);
        assert.equal((await joined.take('opponent_state')).briefing,'Fixture only.');
        assert.deepEqual(await joined.take('cinematic'),{enabled:true,scope:'player',connected:false,subject:''});
        assert.deepEqual(await joined.take('auto_exit'),{enabled:false});
        assert.deepEqual(await joined.take('save_snapshots'),{enabled:false});
        assert.equal((await joined.take('snapshot')).snapshot.snapshot_sequence,1);
        assert.equal((await joined.take('opponent_snapshot')).snapshot.snapshot_sequence,1);
        assert.deepEqual(await joined.take('chat_history'),[]);await joined.take('opponent_chat_history');
        blue.publish(row(2));assert.equal((await joined.take('snapshot')).snapshot.snapshot_sequence,2);
        opponent.publish(row(2));assert.equal((await joined.take('opponent_snapshot')).snapshot.snapshot_sequence,2);
      }finally{await joined.close();}
      const ending=[blue.invalidate({reason_code:'scene_changed'}),opponent.invalidate({reason_code:'scene_changed'})];
      await first.take('recordings');await first.take('recordings');bridgeEvents.emit('state');await Promise.all(ending);
      const [saved]=await (await fetch(origin+'/api/matches')).json();
      assert.ok(saved.player&&saved.opponent&&saved.ended>=saved.created);
       for(const id of [saved.player,saved.opponent]){
         const trace=await (await fetch(`${origin}/api/matches/${id}`)).text();
         assert.match(trace,/"event":"replay_archive"/);assert.doesNotMatch(trace,/snapshot_sequence|padding|tacview|header_sha256|mission_id/);
         const acmi=await fetch(`${origin}/api/matches/${id}/tacview`);assert.equal(acmi.status,200);assert.equal(await acmi.text(),native.acmi);
       }
       await writeFile(native.marker,crypto.randomUUID());
       const missing=await fetch(`${origin}/api/matches/${saved.player}/tacview`);assert.equal(missing.status,404);
    }finally{await first.close();blue.socket.destroy();opponent.socket.destroy();}
  });
});

test('live chat catch-up resumes at a complete record across concurrent appends',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-live-chat-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const session='1ee7cafe-0000-0000-0000-000000000001',path=join(dir,'matches',session+'.jsonl');
  await mkdir(join(dir,'matches'));
  const first=JSON.stringify({event:'agent_reply',session,text:'Røvær'})+'\n';
  const gap=JSON.stringify({snapshot_sequence:1,padding:'x'.repeat(24000)})+'\n';
  const second=JSON.stringify({event:'agent_reply',session,text:'Received'})+'\n';
  await writeFile(path,first+gap+second.slice(0,-2));
  await withHost(dir,async origin=>{
    const url=`${origin}/api/matches/${session}/chat`;
    async function read(after:number,text:string,end:number,start=after){
      const r=await fetch(`${url}?after=${after}`);assert.equal(r.status,200);
      assert.equal(r.headers.get('X-Chat-Start'),String(start));assert.equal(r.headers.get('X-Chat-End'),String(end));
      assert.equal(await r.text(),text);
    }
    const cursor=Buffer.byteLength(first+gap),end=cursor+Buffer.byteLength(second);
    await read(0,first,cursor);await read(cursor,'',cursor);
    await appendFile(path,second.slice(-2));await read(cursor,second,end);await read(end,'',end);
    await writeFile(path,first);await read(end,first,Buffer.byteLength(first),0);
    const invalid=await fetch(url+'?after=-1');assert.equal(invalid.status,400);
    assert.equal(await (await fetch(url)).text(),first);
  });
});

test('exclusive fullscreen launch override is opt-in, shared across tabs, and persists across restarts', {timeout:15000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'companion-exclusive-fs-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'play-mode.json'),'{"enabled":false}');
  const putFs=(origin:string,enabled:unknown,from=origin,query='')=>fetch(origin+'/api/exclusive-fullscreen'+query,{method:'PUT',headers:{Origin:from,'Content-Type':'application/json'},body:JSON.stringify({enabled})});
  await withHost(dir,async origin=>{
    const tabs=await Promise.all([liveEvents(origin),liveEvents(origin,'/api/events?view=library')]);
    try{
      for(const tab of tabs)assert.deepEqual(await tab.take('exclusive_fullscreen'),{enabled:false});
      assert.equal((await putFs(origin,true,'https://unrelated.invalid')).status,403);
      assert.equal((await putFs(origin,'true')).status,400);
      assert.equal((await putFs(origin,true,origin,'?side=opponent')).status,400);
      assert.ok((await putFs(origin,true)).ok);
      for(const tab of tabs)assert.deepEqual(await tab.take('exclusive_fullscreen'),{enabled:true});
    }finally{await Promise.all(tabs.map(tab=>tab.close()));}
  });
  await withHost(dir,async origin=>{
    const settings=async()=>(await (await fetch(origin+'/api/settings')).json());
    const before=await settings();assert.equal(before.exclusiveFullscreen,true);
    assert.ok((await putFs(origin,false)).ok);assert.deepEqual(await settings(),{...before,exclusiveFullscreen:false});
  });
});

test('auto-exit is opt-in, shared across tabs, and persists independently of the player commander', {timeout:15000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'companion-auto-exit-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'play-mode.json'),'{"enabled":false}'); // Existing installation.
  const putExit=(origin:string,enabled:unknown,from=origin)=>fetch(origin+'/api/auto-exit',{method:'PUT',headers:{Origin:from,'Content-Type':'application/json'},body:JSON.stringify({enabled})});
  await withHost(dir,async origin=>{
    const tabs=await Promise.all([liveEvents(origin),liveEvents(origin)]);
    try{
      for(const tab of tabs)assert.deepEqual(await tab.take('auto_exit'),{enabled:false});
      assert.equal((await putExit(origin,true,'https://unrelated.invalid')).status,403);
      assert.equal((await putExit(origin,'false')).status,400);
      const saved=await Promise.all([putExit(origin,true),putMode(origin,true)]);
      assert.ok(saved.every(r=>r.ok));
      for(const tab of tabs)assert.deepEqual(await tab.take('auto_exit'),{enabled:true});
    }finally{await Promise.all(tabs.map(tab=>tab.close()));}
  });
  await withHost(dir,async origin=>{
    const settings=async()=>(await (await fetch(origin+'/api/settings')).json());
    const before=await settings();assert.equal(before.autoExitOnCompletion,true);assert.equal(before.playEnabled,true);
    assert.ok((await putExit(origin,false)).ok);assert.deepEqual(await settings(),{...before,autoExitOnCompletion:false});
  });
});

test('per-profile single-commander mode persists independently per side, updates status, and freezes per match',{timeout:15000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'companion-single-commander-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const game=join(dir,'game'),rendezvous=fixtureRendezvous(game),ticket='c'.repeat(32);
  const match='00000000-0000-0000-0000-000000000009';
  await mkdir(rendezvous,{recursive:true});await fixtureReady(rendezvous,ticket);
  await writeFile(join(rendezvous,'preview'),'briefing\nFixture\n\n');
  await writeFile(join(dir,'play-mode.json'),'{"enabled":false}');
  await writeFile(join(dir,'profiles.json'),JSON.stringify({version:1,revision:0,assigned:{player:'balanced',opponent:'economy'},profiles:[]}));
  await withHost(dir,async origin=>{
    const beforeStatus=await (await fetch(origin+'/api/status')).json();
    assert.deepEqual(Object.keys(beforeStatus.commanderModels).sort(),['fleet','strike','submarine','theater']);
    const initial=await (await fetch(origin+'/api/commanders')).json();
    const playerProfile=initial.library.profiles.find((p:Row)=>p.id===initial.library.assigned.player);
    assert.ok(playerProfile);
    const updated={...playerProfile,settings:{...playerProfile.settings,singleCommander:true}};
    const save=await post(origin,'/api/commanders',{revision:initial.library.revision,profile:updated});
    assert.equal(save.status,200);
    const singleStatus=await (await fetch(origin+'/api/status')).json();
    assert.deepEqual(Object.keys(singleStatus.commanderModels),['theater']);
  });
  // Discard the previous process's offer before the second host binds a new port.
  await rm(join(rendezvous,'request-'+ticket),{force:true});
  await withHost(dir,async origin=>{
    const restored=await (await fetch(origin+'/api/commanders')).json();
    const playerProfile=restored.library.profiles.find((p:Row)=>p.id===restored.library.assigned.player);
    const oppProfile=restored.library.profiles.find((p:Row)=>p.id===restored.library.assigned.opponent);
    assert.equal(playerProfile.settings.singleCommander,true);
    assert.equal(oppProfile.settings.singleCommander,undefined);
    const offer=join(rendezvous,'request-'+ticket);
    for(let i=0;i<100;i++){if(await readFile(offer,'utf8').catch(()=>undefined))break;await delay(20);}
    const bridgeEvents=new EventEmitter(),bridge=await connectFixtureOffer(bridgeEvents,rendezvous,ticket,{native_settings:[{code:'companion_match_id',known:true,value:match}]});
    const events=await liveEvents(origin);
    try{
      bridge.publish({session_id:'fixture-link',scene_generation:1,execution_profile_id:'fixture-profile',snapshot_sequence:1,simulation_s:1,simulation_rate:1,contacts:[],own_units:[]});
      await events.take('snapshot');
      const team=await (await fetch(origin+'/api/commanders')).json();
      assert.equal(team.current.player.singleCommander,true);
      const turnedOff={...playerProfile,settings:{...playerProfile.settings,singleCommander:false}};
      assert.equal((await post(origin,'/api/commanders',{revision:team.library.revision,profile:turnedOff})).status,200);
      const afterEdit=await (await fetch(origin+'/api/commanders')).json();
      assert.equal(afterEdit.current.player.singleCommander,true,'current match keeps its frozen single-commander setting');
    }finally{await events.close();bridge.socket.destroy();}
  });
});

test('a saved-off host offers an indefinite bridge, records a running match, and publishes live toggles', {timeout:10000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'companion-play-live-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const game=join(dir,'game'),rendezvous=fixtureRendezvous(game),ticket='b'.repeat(32),offer=join(rendezvous,'request-'+ticket);
  const match='00000000-0000-0000-0000-000000000001';
  await writeFile(join(dir,'profiles.json'),JSON.stringify({version:1,revision:0,assigned:{player:'balanced',opponent:'economy'},profiles:[]}));
  await mkdir(rendezvous,{recursive:true});await writeFile(join(game,bridgeMarker),'');await writeFile(join(dir,'play-mode.json'),'{"enabled":false}');
  await writeFile(join(rendezvous,'preview'),'briefing\nFixture\n\n');await fixtureReady(rendezvous,ticket);
  await withHost(dir,async origin=>{
    assert.deepEqual(await (await fetch(origin+'/api/health')).json(),{app:'sea-power-companion',bridgeInstalled:true});
    async function readOffer(){for(let i=0;i<100;i++){
      const text=await readFile(offer,'utf8').catch(()=>undefined);if(text)return text;await delay(20);
    }throw Error('No bridge offer');}
    assert.equal((await readOffer()).split('\n')[2],'off'); // No native session watchdog, whatever the AI preference.
    const bridgeEvents=new EventEmitter(),bridge=await connectFixtureOffer(bridgeEvents,rendezvous,ticket,{native_settings:[{code:'companion_match_id',known:true,value:match}]});
    const events=await liveEvents(origin),otherTab=await liveEvents(origin);
    const prompt=()=>fetch(origin+'/api/theater/prompt',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({session:match,text:'Inspect the live picture.'})});
    async function frame(seq:number,simulation_s:number){
      bridge.publish({session_id:'fixture-link',scene_generation:1,execution_profile_id:'fixture-profile',snapshot_sequence:seq,simulation_s,simulation_rate:1,contacts:[],own_units:[]});
      const {state,snapshot}=await events.take('snapshot');assert.equal(state.session,match);assert.equal(snapshot.snapshot_sequence,seq);assert.equal(snapshot.session_id,'fixture-link');
    }
    try{
      assert.equal((await events.take('play_mode')).enabled,false);assert.equal((await otherTab.take('play_mode')).enabled,false);
      assert.deepEqual(await events.take('save_snapshots'),{enabled:false});
      assert.deepEqual(await (await putSnapshots(origin,true)).json(),{enabled:true});
      assert.deepEqual(await events.take('save_snapshots'),{enabled:true});
      await frame(1,1);await frame(2,14400);
      const team=await (await fetch(origin+'/api/commanders')).json();assert.equal(team.current.player.theater.model,'gpt-6.2-sol');
      const assigned=await post(origin,'/api/commanders',{revision:team.library.revision,side:'player',id:'imported-economy'});assert.equal(assigned.status,200);
      const after=await (await fetch(origin+'/api/commanders')).json();assert.equal(after.library.assigned.player,'imported-economy');assert.deepEqual(after.current,team.current);
      const off=await prompt();assert.equal(off.status,409);assert.match(await off.text(),/is off/);
      const on=await putMode(origin,true);assert.equal(on.status,200);assert.equal((await on.json()).enabled,true);
      assert.equal((await events.take('play_mode')).enabled,true);assert.equal((await otherTab.take('play_mode')).enabled,true);
      await frame(3,14401);
      const failure=await events.take('chat');assert.equal(failure.event,'agent_failure');assert.equal(failure.simulation_s,14401); // Auth was not attempted while off.
      const disabled=await putMode(origin,false);assert.equal(disabled.status,200);await disabled.json();
      assert.equal((await events.take('play_mode')).enabled,false);assert.equal((await otherTab.take('play_mode')).enabled,false);
      await frame(4,14402);
      const ending=bridge.invalidate({reason_code:'scene_changed'});
      await events.take('recordings');bridgeEvents.emit('state');await ending;
    }finally{await Promise.all([events.close(),otherTab.close()]);bridge.socket.destroy();}
  });
  const rows=(await readFile(join(dir,'matches',match+'.jsonl'),'utf8')).trim().split('\n').map(l=>JSON.parse(l));
  assert.deepEqual(rows.flatMap(r=>r.snapshot_sequence??[]),[1,2,3,4]);
  assert.equal(rows.filter(r=>r.event==='companion_session'||r.event==='companion_reattach').length,1);
  await withHost(dir,async origin=>assert.equal((await (await fetch(origin+'/api/settings')).json()).saveSnapshots,true));
});

test('native prompts reach only the current player Theater and retry through the same inbox', {timeout:15000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'commander-native-prompt-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const rendezvous=fixtureRendezvous(join(dir,'game')),ticket='a'.repeat(32),match=crypto.randomUUID();
  const nativeKey=crypto.randomUUID().replaceAll('-','').repeat(2);
  await mkdir(rendezvous,{recursive:true});await fixtureReady(rendezvous,ticket);
  await writeFile(join(rendezvous,'preview'),'briefing\nFixture\n\n');
  await writeFile(join(dir,'play-mode.json'),'{"enabled":false}');
  const calls:Row[]=[];
  const endpoint=createServer(async(req,res)=>{
    if(req.url==='/v1/models'){res.end(JSON.stringify({data:[{id:'survey-model'}]}));return;}
    if(req.url!=='/v1/chat/completions'){res.writeHead(404).end();return;}
    const chunks:Buffer[]=[];for await(const chunk of req)chunks.push(chunk);calls.push(JSON.parse(Buffer.concat(chunks).toString()));
    const chunk={id:'fixture',object:'chat.completion.chunk',model:'survey-model',choices:[{index:0,delta:{content:'Received your survey message.'},finish_reason:'stop'}]};
    res.writeHead(200,{'content-type':'text/event-stream'}).end(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`);
  });
  endpoint.listen(0,'127.0.0.1');await once(endpoint,'listening');t.after(()=>{endpoint.closeAllConnections();endpoint.close();});
  const addr=endpoint.address();assert.ok(addr&&typeof addr!=='string');
  await withHost(dir,async origin=>{
    const saved=await post(origin,'/api/providers',{action:'save_endpoint',url:`http://127.0.0.1:${addr.port}`,contextWindow:32000,reasoning:'server'});
    assert.equal(saved.status,200,await saved.text());
    const offer=join(rendezvous,'request-'+ticket);
    for(let i=0;i<100&&!await readFile(offer).then(()=>true,()=>false);i++)await delay(20);
    const bridge=await connectFixtureOffer(new EventEmitter(),rendezvous,ticket,{native_settings:[
      {code:'companion_match_id',known:true,value:match},{code:'commander_prompt',known:true,value:'theater-v1'},
      {code:'commander_reports',known:true,value:'plain-text-v2'}]});
    try{
      assert.equal(await bridge.playerMode(),4);
      bridge.publish({session_id:'fixture-link',scene_generation:7,execution_profile_id:'fixture-profile',snapshot_sequence:1,
        simulation_s:8,simulation_rate:0,contacts:[],own_units:[]});
      assert.equal((await putMode(origin,true)).status,200);
      assert.equal(await bridge.playerMode(),5);
      const scope=await bridge.commanderPromptStatus();
      assert.deepEqual(scope,{session_id:'fixture-link',scene_generation:7,play_epoch:1});
      const prompt={...scope,request_id:crypto.randomUUID(),text:'Inspect the Røvær harbor.'};
      // An old link or scene cannot reach the inbox, even with a current epoch.
      bridge.commanderPrompt({...prompt,session_id:'previous-link',request_id:crypto.randomUUID()});
      bridge.commanderPrompt({...prompt,scene_generation:6,request_id:crypto.randomUUID()});
      const send=async(row=prompt)=>{bridge.commanderPrompt(row);return bridge.commanderPromptStatus();};
      const receipt=await send();
      assert.equal(receipt.request_id,prompt.request_id);assert.equal(typeof receipt.time,'string');
      const reply=await bridge.commanderReport();
      assert.equal(reply.sender,'Theater');assert.equal(reply.text,'Received your survey message.');
      assert.deepEqual(await send(),receipt);
      const browserRetry=await post(origin,'/api/theater/prompt',{session:match,text:prompt.text,request_id:prompt.request_id});
      assert.equal(browserRetry.status,202,await browserRetry.text());
      assert.equal(calls.length,1);
      assert.ok(calls[0].messages.some((message:Row)=>message.role==='user'&&JSON.stringify(message.content).includes(prompt.text)));

      assert.equal((await putMode(origin,false)).status,200);assert.equal(await bridge.playerMode(),4);
      assert.match((await send()).reason,/changed/);
      assert.equal((await putMode(origin,true)).status,200);assert.equal(await bridge.playerMode(),5);
      const resumed=await bridge.commanderPromptStatus();assert.equal(resumed.play_epoch,3);
      assert.match((await send()).reason,/changed/);
      assert.match((await send({...resumed,request_id:crypto.randomUUID(),text:'  '})).reason,/Enter a message/);

      // The control channel can report unload before the old wire flushes its final frames.
      const unloaded=await fetch(origin+'/api/native-settings',{method:'POST',headers:{Authorization:'Bearer '+nativeKey,'Content-Type':'application/json'},
        body:JSON.stringify({action:'unload'})});
      assert.equal(unloaded.status,200);assert.equal((await unloaded.json()).player,true);
      assert.match((await send({...resumed,request_id:crypto.randomUUID(),text:'Do not deliver after unload.'})).reason,/changed/);
      assert.equal(calls.length,1);
    }finally{bridge.socket.destroy();}
  },undefined,nativeKey);
  const trace=(await readFile(join(dir,'matches',match+'.jsonl'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  const messages=trace.filter(row=>row.event==='agent_prompt'&&row.data?.player_message);
  assert.deepEqual(messages.map(row=>[row.thread,row.text]),[['Theater','Inspect the Røvær harbor.']]);
});
