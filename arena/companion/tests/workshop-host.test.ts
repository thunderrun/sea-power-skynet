import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {EventEmitter,once} from 'node:events';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {setTimeout as delay} from 'node:timers/promises';
import {createServer} from 'node:http';
import {mkdtemp,readFile,readdir,rm,writeFile,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {createInterface} from 'node:readline';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {Worker} from 'node:worker_threads';
import {encodePrivate,readPrivate} from '../host/private-config.ts';
import {bridgeRevision} from '../host/live.ts';
import {recordedTacview} from '../host/tacview-replay.ts';
import {replayMetadataFrame} from '../host/wire.ts';
import {defaults} from '../shared/settings.ts';
import {connectFixtureOffer,fixtureReady,wireFrame} from './fixture-bridge.ts';
import {nativeTacviewFixture} from './fixture-tacview.ts';

function startWorkshop(dir:string){
  const script=process.env.COMPANION_SMOKE_ENTRY??fileURLToPath(new URL('../host/server.ts',import.meta.url));
  return spawn(process.env.COMPANION_SMOKE_NODE??process.execPath,[script,'--workshop'],{
    env:{...process.env,COMPANION_PORT:'0',COMPANION_DATA_DIR:dir,COMPANION_CONFIG_DIR:join(dir,'config'),
      COMPANION_DISCOVERY_ROOT:join(dir,'discovery'),SEA_POWER_GAME_DIR:join(dir,'Game')},
    cwd:dir,stdio:['pipe','pipe','inherit'],
  });
}
function workshopStates(child:ReturnType<typeof startWorkshop>){
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  return async()=>{for(;;){const {done,value}=await lines.next();if(done)throw Error('Host closed before acknowledging settings');if(value.startsWith('{'))return JSON.parse(value);}};
}

test('Workshop: replay-only startup, native and browser controls, private origin, parent exit', {timeout:20_000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'Commander Workshop '));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const root=join(dir,'discovery'),offer=join(root,'1'.repeat(32));
  const ticket='a'.repeat(32);
  await mkdir(offer,{recursive:true});await writeFile(join(offer,'ready'),ticket+'\n'+bridgeRevision);
  await writeFile(join(offer,'preview'),'menu\n\n\n');
  const child=startWorkshop(dir),exited=once(child,'exit');t.after(async()=>{if(child.exitCode===null&&child.signalCode===null)child.kill();await exited;});
  const next=workshopStates(child);
  const send=(request:object)=>child.stdin.write(JSON.stringify(request)+'\n');
  let state=await next();assert.equal(state.master,false);assert.equal(state.player,false);assert.equal(state.opponent,false);
  const origin=`http://127.0.0.1:${state.port}`;
  const put=(path:string,body:object)=>fetch(origin+path,{method:'PUT',headers:{origin,'content-type':'application/json'},body:JSON.stringify(body)});
  assert.deepEqual(await (await fetch(origin+'/api/matches')).json(),[]);
  assert.equal((await put('/api/play',{enabled:true})).status,409);
  await assert.rejects(readFile(join(offer,'request-'+ticket)),{code:'ENOENT'});
  send({action:'master',enabled:true});assert.equal((await next()).master,true);
  const workshopSettings=await (await fetch(origin+'/api/settings')).json();
  assert.equal(workshopSettings.canLaunchGame,false);
  assert.equal(workshopSettings.exclusiveFullscreen,undefined);
  assert.equal((await put('/api/exclusive-fullscreen',{enabled:true})).status,409);
  assert.equal((await fetch(origin+'/api/game/launch',{method:'POST',headers:{origin}})).status,409);
  // Use only a local model-list fixture. No external credential or inference.
  const endpoint=createServer((req,res)=>{assert.equal(req.url,'/v1/models');res.end(JSON.stringify({data:[{id:'fixture'}]}));});
  endpoint.listen(0,'127.0.0.1');await once(endpoint,'listening');t.after(()=>{endpoint.closeAllConnections();endpoint.close();});
  const addr=endpoint.address();assert.ok(addr&&typeof addr!=='string');
  const post=async(path:string,body:object)=>{const res=await fetch(origin+path,{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify(body)});assert.equal(res.status,200);return res.json();};
  // This prompt is local and precedes any contact with GitHub. Reaching it
  // requires the packaged provider's lazy OAuth import to have succeeded.
  let login=await post('/api/providers',{action:'login',provider:'github-copilot',method:'oauth'});
  while(login.state==='working'&&!login.prompt){await delay(10);login=await post('/api/providers',{action:'status',id:login.id});}
  assert.match(login.prompt?.input.message??'',/GitHub Enterprise/);
  await post('/api/providers',{action:'cancel',id:login.id});
  const {provider}=await post('/api/providers',{action:'save_endpoint',url:`http://127.0.0.1:${addr.port}`,contextWindow:32000,reasoning:'server'});
  do{state=await next();}while(!state.profiles.length);
  assert.equal(state.profiles.length,3);assert.deepEqual(state.profiles.map((p:{name:string})=>p.name),['Aggressive','Balanced','Cautious']);
  const balanced=state.profiles.find((p:{name:string})=>p.name==='Balanced');assert.ok(balanced);
  assert.equal(state.assigned.player,balanced.id);assert.equal(state.assigned.opponent,balanced.id);
  assert.equal(state.startAllUnits,true);
  assert.equal(state.readiness.player,'ready');assert.equal(state.player,false);assert.equal(state.opponent,false);
  const role={...defaults.theater,provider,model:'fixture',effort:'default'};
  const profile={id:crypto.randomUUID(),name:'Fixture',settings:{theater:role,fleet:{...role,model:'unavailable-in-single'},strike:{inheritFleet:true as const,instructions:''},submarine:{inheritFleet:true as const,instructions:''},singleCommander:true as const}};
  await post('/api/commanders',{revision:state.revision,profile,side:'opponent'});
  do{state=await next();}while(state.assigned.opponent!==profile.id);
  assert.equal(state.readiness.opponent,'ready');
  send({action:'opponent',enabled:true});assert.equal((await next()).opponent,true);
  assert.equal((await put('/api/cinematic',{scope:'invalid'})).status,400);
  assert.equal((await put('/api/cinematic',{enabled:true})).status,200);state=await next();assert.equal(state.cinematic,true);assert.equal(state.cinematicScope,'player');
  send({action:'cinematicScope',scope:'both'});state=await next();assert.equal(state.cinematicScope,'both');assert.equal(state.cinematic,true);
  assert.equal((await put('/api/cinematic',{scope:'player'})).status,200);state=await next();assert.equal(state.cinematicScope,'player');assert.equal(state.cinematic,true);
  assert.equal((await put('/api/cinematic',{scope:'both'})).status,200);state=await next();assert.equal(state.cinematicScope,'both');assert.equal(state.cinematic,true);
  send({action:'snapshots',enabled:true});assert.equal((await next()).snapshots,true);
  send({action:'startAllUnits',enabled:false});assert.equal((await next()).startAllUnits,false);
  send({action:'profile',revision:state.revision,side:'player',id:profile.id});state=await next();assert.equal(state.assigned.player,profile.id);
  const singleStatus=await (await fetch(origin+'/api/status')).json();
  assert.deepEqual(Object.keys(singleStatus.commanderModels),['theater'],'Workshop exposes per-profile single-commander mode');
  send({action:'master',enabled:false});do{state=await next();}while(state.master);
  assert.equal((await put('/api/save-snapshots',{enabled:false})).status,409);
  send({action:'master',enabled:true}); // Exit right after a change, before reading its receipt.
  child.stdin.end();assert.deepEqual(await exited,[0,null]);
  const again=startWorkshop(dir),closed=once(again,'exit');
  try{
    for await(const line of createInterface({input:again.stdout})){
      if(!line.startsWith('{'))continue;
      const restored=JSON.parse(line);assert.equal(restored.master,true);assert.equal(restored.player,false);
      assert.equal(restored.opponent,true);assert.equal(restored.cinematic,true);assert.equal(restored.cinematicScope,'both');assert.equal(restored.snapshots,true);
      assert.equal(restored.startAllUnits,false);
      assert.equal(restored.assigned.player,profile.id);assert.equal(restored.profiles.length,4);break;
    }
  }finally{again.stdin.end();assert.deepEqual(await closed,[0,null]);}
});

test('Workshop: provider repair restores the saved teams before a mission, never during it', {timeout:20_000},async t=>{
  const endpoint=createServer((req,res)=>{assert.equal(req.url,'/v1/models');res.end(JSON.stringify({data:[{id:'fixture'}]}));});
  endpoint.listen(0,'127.0.0.1');await once(endpoint,'listening');t.after(()=>{endpoint.closeAllConnections();endpoint.close();});
  const addr=endpoint.address();assert.ok(addr&&typeof addr!=='string');
  const url=`http://127.0.0.1:${addr.port}/v1`,provider='endpoint-'+createHash('sha256').update(url).digest('hex').slice(0,24);
  const role={...defaults.theater,provider,model:'fixture',effort:'default'},id=crypto.randomUUID();
  for(const loaded of [false,true])await t.test(loaded?'mission already loaded':'before mission load',async t=>{
    const dir=await mkdtemp(join(tmpdir(),'sp-repair-'));
    await writeFile(join(dir,'play-mode.json'),JSON.stringify({master:true,enabled:true,opponent:true,singleCommander:true}));
    await writeFile(join(dir,'profiles.json'),JSON.stringify({version:2,revision:0,profiles:[{id,name:'Fixture',settings:{theater:role,subagents:role}}],assigned:{player:id,opponent:id}}));
    const child=startWorkshop(dir),exited=once(child,'exit'),next=workshopStates(child);
    t.after(async()=>{if(child.exitCode===null&&child.signalCode===null)child.kill();await exited;await rm(dir,{recursive:true,force:true});});
    const send=(request:object)=>child.stdin.write(JSON.stringify(request)+'\n');
    let state=await next();assert.equal(state.player,false);assert.equal(state.opponent,false);
    assert.deepEqual(state.readiness,{player:'provider',opponent:'provider'});
    if(loaded){
      send({action:'mission',path:join(dir,'Game','missions','fixture.ini')});
      send({action:'cinematic',enabled:true});assert.equal((await next()).cinematic,true);
    }
    const origin=`http://127.0.0.1:${state.port}`;
    assert.equal((await (await fetch(origin+'/api/settings')).json()).singleCommander,undefined);
    const status=await (await fetch(origin+'/api/status')).json();
    assert.deepEqual(Object.keys(status.commanderModels).sort(),['fleet','strike','submarine','theater']);
    const repair=await fetch(origin+'/api/providers',{method:'POST',headers:{origin,'content-type':'application/json'},
      body:JSON.stringify({action:'save_endpoint',url,contextWindow:32000,reasoning:'server'})});
    assert.equal(repair.status,200);await repair.text();
    send({action:'snapshots',enabled:true});do{state=await next();}while(!state.snapshots);
    assert.deepEqual(state.readiness,{player:'ready',opponent:'ready'});
    assert.equal(state.player,!loaded);assert.equal(state.opponent,!loaded);
    if(loaded){send({action:'unload'});do{state=await next();}while(!state.player||!state.opponent);}
    child.stdin.end();assert.deepEqual(await exited,[0,null]);
  });
});

test('Workshop: parent EOF drains native replay metadata, invalidation and final receipts before archiving', {timeout:12_000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-quit-')),offer=join(dir,'discovery','1'.repeat(32)),ticket='a'.repeat(32);
  await mkdir(offer,{recursive:true});await fixtureReady(offer,ticket);await writeFile(join(offer,'preview'),'briefing\nFixture\n\n');
  const game=join(dir,'Game'),matches=join(dir,'matches'),native=await nativeTacviewFixture(game);
  const child=startWorkshop(dir),exited=once(child,'exit'),next=workshopStates(child);
  t.after(async()=>{if(child.exitCode===null&&child.signalCode===null)child.kill();await exited;await rm(dir,{recursive:true,force:true});});
  const origin=`http://127.0.0.1:${(await next()).port}`;
  child.stdin.write(JSON.stringify({action:'master',enabled:true,path:join(dir,'Game','missions','fixture.ini')})+'\n');
  assert.equal((await next()).master,true);
  const offerFile=join(offer,'request-'+ticket);
  for(let i=0;i<150&&!await readFile(offerFile).then(()=>true,()=>false);i++)await delay(20);
  const bridge=await connectFixtureOffer(new EventEmitter(),offer,ticket);
  try{
    bridge.publish({session_id:'fixture-wire',scene_generation:1,execution_profile_id:'fixture-profile',snapshot_sequence:1,
      simulation_s:45,simulation_rate:0,contacts:[],own_units:[]});
    let status;
    do{status=await (await fetch(origin+'/api/status')).json();if(!status.session)await delay(10);}while(!status.session);
    child.stdin.end();
    // Wait until the host has handled stdin EOF while the authenticated wire stays open.
    let code;
    do{const reply=await fetch(origin+'/api/status');code=reply.status;await reply.text();}while(code===200);
    assert.equal(code,503);
    bridge.socket.end(Buffer.concat([wireFrame(replayMetadataFrame,{profile_id:'fixture-profile',mission_id:crypto.randomUUID(),recording:native.file}),
      wireFrame(5,{reason_code:'game_destroyed'}),wireFrame(4,{command_id:'fixture-final',stage:9})]));
    assert.deepEqual(await exited,[0,null]);
    const trace=await readFile(join(matches,status.session+'.jsonl'),'utf8');
    assert.match(trace,/"event":"replay_archive"/);
    assert.doesNotMatch(trace,/"snapshot_sequence"|"cinematic_director"/);
    assert.match(trace,/"reason_code":"game_destroyed"\}\n\{"command_id":"fixture-final","stage":9\}/);
    const source=await recordedTacview(game,matches,status.session);assert.ok(source);
    try{assert.equal(source.size,Buffer.byteLength(native.acmi));}finally{await source.handle.close();}
  }finally{bridge.socket.destroy();}
});

test('Workshop: default recording skips raw snapshots live, supports Range reads, and omits director telemetry', {timeout:12_000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-workshop-lean-')),offer=join(dir,'discovery','1'.repeat(32)),ticket='b'.repeat(32);
  await mkdir(offer,{recursive:true});await fixtureReady(offer,ticket);await writeFile(join(offer,'preview'),'briefing\nLean\n\n');
  const child=startWorkshop(dir),exited=once(child,'exit');
  t.after(async()=>{if(child.exitCode===null&&child.signalCode===null)child.kill();await exited;await rm(dir,{recursive:true,force:true});});
  const stdoutLines:string[]=[];
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  const next=async()=>{const {done,value}=await lines.next();if(done)throw Error('Closed');stdoutLines.push(value);return JSON.parse(value);};
  const first=await next();
  assert.ok(stdoutLines.every(l=>l.startsWith('{')),'Workshop stdout carries JSON control frames only');
  const origin=`http://127.0.0.1:${first.port}`;
  child.stdin.write(JSON.stringify({action:'master',enabled:true})+'\n');assert.equal((await next()).master,true);
  child.stdin.write(JSON.stringify({action:'cinematic',enabled:true})+'\n');assert.equal((await next()).cinematic,true);
  const offerFile=join(offer,'request-'+ticket);
  for(let i=0;i<150&&!await readFile(offerFile).then(()=>true,()=>false);i++)await delay(20);
  const bridge=await connectFixtureOffer(new EventEmitter(),offer,ticket);
  try{
    bridge.publish({session_id:'lean-wire',scene_generation:1,execution_profile_id:'fixture-profile',snapshot_sequence:1,
      simulation_s:10,simulation_rate:1,contacts:[],own_units:[{actor_id:'actor-1',kind:1,identity:{display_name:'USS Lean'},position:{latitude_deg:32,longitude_deg:18}}]});
    let status;
    do{status=await (await fetch(origin+'/api/status')).json();if(!status.session)await delay(10);}while(!status.session);
    bridge.publish({session_id:'lean-wire',scene_generation:1,execution_profile_id:'fixture-profile',snapshot_sequence:2,
      simulation_s:25,simulation_rate:1,contacts:[],own_units:[{actor_id:'actor-1',kind:1,identity:{display_name:'USS Lean'},position:{latitude_deg:32.1,longitude_deg:18.1}}]});
    await delay(80);
    // Pin the live download in the worker; only finalized bytes support later range reads.
    const liveRes=await fetch(`${origin}/api/matches/${status.session}`);
    assert.equal(liveRes.status,200);
    assert.equal(liveRes.headers.get('accept-ranges'),null);
    const liveText=await liveRes.text();
    assert.match(liveText,/"event":"replay_archive"/);
    assert.match(liveText,/"event":"replay_context"/);
    assert.doesNotMatch(liveText,/"snapshot_sequence"|"latitude_deg"|"cinematic_director"/);
    const entries=await readdir(join(dir,'matches'));
    assert.ok(!entries.includes(status.session+'.pending'),'no empty .pending dir created when AI is off');
    // Seed transient runtime sidecars and verify mission unload removes them while keeping the transcript.
    await writeFile(join(dir,'matches',status.session+'.sqlite'),'db');
    await writeFile(join(dir,'matches',status.session+'.sqlite-wal'),'wal');
    await mkdir(join(dir,'matches',status.session+'.pending'),{recursive:true});
    bridge.socket.write(wireFrame(5,{reason_code:'scene_changed'}));
    for(let i=0;i<100;i++){
      const after=await readdir(join(dir,'matches'));
      if(!after.includes(status.session+'.sqlite')&&!after.includes(status.session+'.sqlite-wal')&&!after.includes(status.session+'.pending'))break;
      await delay(20);
    }
    const afterUnload=await readdir(join(dir,'matches'));
    assert.ok(afterUnload.includes(status.session+'.jsonl'));
    assert.ok(!afterUnload.includes(status.session+'.sqlite'));
    assert.ok(!afterUnload.includes(status.session+'.sqlite-wal'));
    assert.ok(!afterUnload.includes(status.session+'.pending'));
    const url=`${origin}/api/matches/${status.session}`;
    const final=await fetch(url);assert.equal(final.headers.get('accept-ranges'),'bytes');await final.text();
    const partial=await fetch(url,{headers:{Range:'bytes=0-19','If-Match':final.headers.get('ETag')!}});
    assert.equal(partial.status,206);assert.equal(await partial.text(),liveText.slice(0,20));
    assert.equal((await fetch(url,{headers:{Range:'bytes=0-19','If-Match':'"previous-file"'}})).status,412);
  }finally{bridge.socket.destroy();child.stdin.end();assert.deepEqual(await exited,[0,null]);}
});

test('staged host ships a compact payload and a working QuickJS worker', {skip:!process.env.COMPANION_SMOKE_ENTRY,timeout:10000},async t=>{
  const entry=process.env.COMPANION_SMOKE_ENTRY!,app=resolve(dirname(entry),'../..');
  const files=(await readdir(app,{recursive:true,withFileTypes:true})).filter(f=>f.isFile());
  assert.ok(files.length<200,`Expected bundled host and web UI; found ${files.length} files in app/`);
  const hostLicenses=await readFile(join(app,'HOST-LICENSES.txt'),'utf8');
  const typeboxNotice=await readFile(new URL('../THIRD_PARTY_NOTICES/typebox-LICENSE',import.meta.resolve('@earendil-works/pi-schema')),'utf8');
  assert.ok(hostLicenses.includes(typeboxNotice.trimEnd()),'Missing bundled TypeBox license');
  assert.ok(hostLicenses.includes('@earendil-works/pi-images@')&&hostLicenses.includes('THIRD-PARTY.md:'),'Missing bundled pi-images license notices');
  const wasmPath=createRequire(entry).resolve('quickjs-wasi/quickjs.wasm');
  assert.equal(wasmPath,join(app,'node_modules/quickjs-wasi/quickjs.wasm'),'Worker must use the staged WASM');
  const imagesWasmPath=createRequire(entry).resolve('@earendil-works/pi-images/pi-images.wasm');
  assert.equal(imagesWasmPath,join(app,'node_modules/@earendil-works/pi-images/pi-images.wasm'),'Image processor must use the staged WASM');
  const wasm=await WebAssembly.compile(await readFile(wasmPath));
  const worker=new Worker(join(dirname(entry),'worker.js'),{workerData:{code:'return 6 * 7',tools:[],globals:[],pendingNamespaces:[],store:{},interrupt:new SharedArrayBuffer(4),wasm}});
  t.after(()=>worker.terminate());
  const [result]=await once(worker,'message');
  assert.equal(result.type,'done',JSON.stringify(result));assert.equal(result.ok,true);assert.equal(JSON.parse(result.value),42);
});

test('Windows provider secrets round-trip through user-scoped DPAPI', {skip:process.platform!=='win32'},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'workshop-secret-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const payload={token:'fixture-value-only'};const text=await encodePrivate(payload);
  assert.ok(!text.includes(payload.token));const path=join(dir,'config.json');await writeFile(path,text);
  assert.deepEqual(await readPrivate(path),payload);
});
