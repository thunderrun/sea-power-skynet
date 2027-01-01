import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {EventEmitter,once} from 'node:events';
import {createServer} from 'node:http';
import {mkdir,mkdtemp,readFile,rm,symlink,writeFile} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {tmpdir} from 'node:os';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {createModels} from '@earendil-works/pi-ai/models';
import {fauxAssistantMessage,fauxProvider} from '@earendil-works/pi-ai/providers/faux';
import {
  buildBriefWriterInput,
  generateOpposingBrief,
  parseEnemyTriggerSummary,
  parsePositionNm,
  readEnemyTriggerSummary,
} from '../host/opposing-brief-writer.ts';
import {LiveSession} from '../host/live.ts';
import {claimBriefWriter} from '../host/match-files.ts';
import {indexTrace,type Row} from '../shared/replay.ts';
import {defaults} from './fixture-settings.ts';
import {connectFixtureOffer,fixtureReady,fixtureRendezvous} from './fixture-bridge.ts';

test('parsePositionNm converts both geo and arc-minute NM offsets accurately',()=>{
  assert.equal(parsePositionNm('geo,-54.620000,-63.550000,0'),'54.6200° S, 63.5500° W');
  assert.equal(parsePositionNm('49.47814,0,155.51',{lat:37.44,lon:25.38}),'40.0318° N, 26.2046° E');
  assert.equal(parsePositionNm('-38.7735,0,-29.50576',{lat:68.23,lon:-22.5}),'67.7382° N, 23.1462° W');
  assert.equal(parsePositionNm('68.7,0,-31.5',{lat:68.31,lon:14.25}),'67.7850° N, 15.3950° E');
  assert.equal(parsePositionNm('10,0,10',undefined),undefined);
});

test('parseEnemyTriggerSummary preserves complete trigger scripts with inline coordinates, unit lookup, and labels',()=>{
  const ini=`[Language_en]
Name=Strait Passage
Description=Escort the convoy through the strait.
Taskforce1Vessel1NameOverride=USS Yorktown
Taskforce2Vessel3NameOverride=Kiev
EscapeLabel=Bosporus exit
PlayerSafeLabel=Player Harbor

[Environment]
MapCenterLatitude=37.44
MapCenterLongitude=25.38

[Mission]
PlayerTaskforce=Taskforce1
EnemyTaskforce=Taskforce2

[Taskforce1Vessel1]
Type=usn_cg_ticonderoga
Waypoints=geo,38.0,25.0,0

[Taskforce1Vessel2]
Type=usn_ffg_perry

[Taskforce2Vessel3]
Type=wp_cvhg_kiev

[Trigger1]
Name=Kiev reaches exit
Condition_Condition1_Type=UnitsInTheArea
Condition_Condition1_PositionNM=49.47814,0,155.51
Condition_Condition1_AreaRadiusNM=4
Condition_Condition1_AreaLabel=EscapeLabel
Condition_Condition1_Units=Taskforce2Vessel3
Condition_Condition1_MinimumUnits=1
Action_Victory=Taskforce2

[Trigger2]
Name=Kiev sunk - start countdown
Condition_Condition1_Type=UnitDestroyed
Condition_Condition1_Units=Taskforce2Vessel3
Condition_Condition2_Type=UnitDestroyed
Condition_Condition2_Units=Taskforce1Vessel1
ConditionsCompleted=<Condition1> AND NOT <Condition2>
Action_EnableTriggers=Trigger3

[Trigger3]
Name=Survived thirty minutes after Kiev loss
Disabled=True
Condition_Condition1_Type=Time
Condition_Condition1_Time=1800
Condition_Condition2_Type=UnitDestroyed
Condition_Condition2_Units=Taskforce1Vessel1
ConditionsCompleted=<Condition1> AND NOT <Condition2>
Action_Victory=Taskforce1

[Trigger4]
Condition_Condition1_Type=UnitsInTheArea
Condition_Condition1_PositionNM=geo,39.0000,24.0000,0
Condition_Condition1_AreaRadiusNM=5
Condition_Condition1_AreaLabel=PlayerSafeLabel
Condition_Condition1_Units=Taskforce1Vessel1
Action_Victory=Taskforce1
`;
  const summary=parseEnemyTriggerSummary(ini);
  assert.ok(summary);
  assert.equal(summary.hasNativeOpposingOpening,false);
  assert.equal(summary.playerTaskforce,'Taskforce1');
  assert.equal(summary.enemyTaskforce,'Taskforce2');
  assert.ok(summary.triggerScript?.includes('Disabled=True'));
  assert.ok(summary.triggerScript?.includes('Action_EnableTriggers=Trigger3'));
  assert.ok(summary.triggerScript?.includes('ConditionsCompleted=<Condition1> AND NOT <Condition2>'));
  assert.ok(summary.triggerScript?.includes('Condition_Condition1_PositionNM=49.47814,0,155.51 ; 40.0318° N, 26.2046° E'));
  assert.ok(summary.triggerScript?.includes('Condition_Condition1_PositionNM=geo,39.0000,24.0000,0 ; 39.0000° N, 24.0000° E'));
  assert.deepEqual(summary.unitIndex,{
    Taskforce2Vessel3:'Kiev (wp_cvhg_kiev)',
    Taskforce1Vessel1:'USS Yorktown (usn_cg_ticonderoga)',
  });
  assert.deepEqual(summary.triggerLabels,{
    EscapeLabel:'Bosporus exit',
    PlayerSafeLabel:'Player Harbor',
  });
  const withNextSection=parseEnemyTriggerSummary(ini+'\n[Environment] ; not a trigger\nOtherSetting=OutsideTrigger\n');
  assert.equal(withNextSection?.triggerScript,summary.triggerScript);
  assert.equal(parseEnemyTriggerSummary(ini.replace('EnemyTaskforce=Taskforce2','EnemyTaskforce=Taskforce1')),undefined);
});

test('parseEnemyTriggerSummary detects native opposing opening orders and ignores end-of-mission messages',()=>{
  const withOpener=`[Language_en]
OpposingOrders=Northlight|Head to the center gate.|Continue
[Mission]
PlayerTaskforce=Taskforce1
EnemyTaskforce=Taskforce2
[Trigger1]
Condition_Condition1_Type=Time
Condition_Condition1_Time=5
Action_Taskforce2_Message=OpposingOrders
`;
  assert.equal(parseEnemyTriggerSummary(withOpener)?.hasNativeOpposingOpening,true);
  assert.equal(parseEnemyTriggerSummary(withOpener+'Disabled=True\n')?.hasNativeOpposingOpening,false,'a delayed message is not an opening');
  assert.equal(parseEnemyTriggerSummary(withOpener+'Condition_Condition2_Type=UnitDestroyed\n')?.hasNativeOpposingOpening,false);
  const many=Array.from({length:16},(_,i)=>`[Trigger${i+2}]\nCondition_Type=Time\nCondition_Time=600\nAction_Victory=Taskforce2\n`).join('');
  assert.equal(parseEnemyTriggerSummary(withOpener.replace('[Trigger1]',many+'[Trigger1]'))?.hasNativeOpposingOpening,true);

  const endOnly=`[Language_en]
RedWin=Victory|You won.|Exit
[Mission]
PlayerTaskforce=Taskforce1
EnemyTaskforce=Taskforce2
[Trigger1]
Condition_Condition1_Type=UnitDestroyed
Condition_Condition1_Units=Taskforce1Vessel1
Action_Victory=Taskforce2
Action_Taskforce2_Message=RedWin
`;
  assert.equal(parseEnemyTriggerSummary(endOnly)?.hasNativeOpposingOpening,false);
});

test('a trigger chain that exceeds the byte limit is omitted together with its lookups, without hiding a native opener',()=>{
  const header='[Mission]\nPlayerTaskforce=Taskforce1\nEnemyTaskforce=Taskforce2\n[Language_en]\nZone=Starting area\nWelcome=Opening message\n';
  const start='[Trigger1]\nCondition_Type=Time\nCondition_Time=120\nCondition_AreaLabel=Zone\nAction_EnableTriggers=Trigger2\n';
  const delayed=`[Trigger2]\nDisabled=True\nName=${'海'.repeat(11000)}\nAction_EnableTriggers=Trigger3\n`;
  const opening='[Trigger3]\nCondition_Type=Time\nCondition_Time=5\nAction_Taskforce2_Message=Welcome\n';
  const summary=parseEnemyTriggerSummary(header+start+delayed+opening);
  assert.ok(summary?.hasNativeOpposingOpening);
  const input=buildBriefWriterInput({triggers:summary,opponentSnapshot:{own_units:[{actor_id:'A',kind:1}]}});
  assert.ok(input?.own_force);
  assert.equal(input.trigger_scripts,undefined);
  assert.equal(input.trigger_labels,undefined);
  assert.equal(input.trigger_units,undefined);
});

test('readEnemyTriggerSummary reads stock campaign INIs safely and rejects path traversal',async t=>{
  const game=await mkdtemp(join(tmpdir(),'sp-brief-ini-'));t.after(()=>rm(game,{recursive:true,force:true}));
  const target=join(game,'Sea Power_Data/StreamingAssets/original/campaigns/test-camp/missions/M01.ini');
  await mkdir(dirname(target),{recursive:true});
  await writeFile(target,`[Language_en]\nName=Campaign Test\n[Environment]\nMapCenterLatitude=10\nMapCenterLongitude=20\n[Mission]\nPlayerTaskforce=Taskforce1\nEnemyTaskforce=Taskforce2\n[Taskforce2Vessel1]\nType=wp_ddg_kashin\n[Trigger1]\nCondition_Type=UnitsInTheArea\nCondition_PositionNM=60,0,60\nCondition_AreaRadiusNM=5\nCondition_Units=Taskforce2Vessel1\nAction_Victory=Taskforce2\n`);
  await writeFile(join(game,'outside.ini'),'[Mission]\nPlayerTaskforce=Taskforce1\nEnemyTaskforce=Taskforce2\n');

  const fromRelative=await readEnemyTriggerSummary(game,'campaigns/test-camp/missions/M01.ini');
  assert.equal(fromRelative?.name,'Campaign Test');
  assert.ok(fromRelative?.triggerScript?.includes('11.0000° N, 21.0000° E'));

  const fromProton=await readEnemyTriggerSummary(game,'Z:\\any\\Sea Power_Data\\StreamingAssets\\original\\campaigns\\test-camp\\missions\\M01.ini');
  assert.equal(fromProton?.name,'Campaign Test');

  assert.equal(await readEnemyTriggerSummary(game,'campaigns/../../outside.ini'),undefined);
  assert.equal(await readEnemyTriggerSummary(game,join(game,'outside.ini')),undefined);
  assert.equal(await readEnemyTriggerSummary(game,'missions/../campaigns/test-camp/missions/M01.ini'),undefined);
  assert.equal(await readEnemyTriggerSummary(game,'/etc/passwd'),undefined);
  for(const path of [join(game,'Sea Power_Data/StreamingAssets/user/missions/User.ini'),join(game,'steamapps/workshop/content/1286220/123/missions/Subscribed.ini')]){
    await mkdir(dirname(path),{recursive:true});await writeFile(path,await readFile(target));
    assert.equal((await readEnemyTriggerSummary(game,path))?.name,'Campaign Test');
    if(path.includes('/StreamingAssets/user/'))assert.equal((await readEnemyTriggerSummary(game,'user/missions/User.ini'))?.name,'Campaign Test');
    if(process.platform!=='win32'){
      await rm(path);await symlink(join(game,'outside.ini'),path);
      assert.equal(await readEnemyTriggerSummary(game,path),undefined);
    }
  }

  // Generated linear-campaign / Task Force Mode Temp paths resolve via the bridge-staged mission.ini.
  const staged=join(game,'discovery','mission.ini');
  await mkdir(dirname(staged),{recursive:true});await writeFile(staged,await readFile(target));
  const tempPath='C:\\users\\steamuser\\AppData\\Local\\Temp\\Triassic Games\\Sea Power\\linear_campaign\\task_force_mode_mission_3.ini';
  assert.equal((await readEnemyTriggerSummary(game,tempPath,staged))?.name,'Campaign Test');
  assert.equal(await readEnemyTriggerSummary(game,'campaigns/../../outside.ini',staged),undefined);
  assert.equal(await readEnemyTriggerSummary(game,tempPath,join(game,'outside.ini')),undefined);
});

test('buildBriefWriterInput combines live player context, opponent force/routes and triggers, and skips empty fixtures',()=>{
  assert.equal(buildBriefWriterInput({playerState:{title:'Opposing side',description:'',briefing:''}}),undefined);
  const input=buildBriefWriterInput({
    playerState:{title:'Lombok Strait',description:'Escort the transports.',briefing:'Keep transports alive.'},
    playerSnapshot:{
      player_objectives:{entries:[{text_chunks:['Deliver transports safely']}]},
      mission_briefing:{initial_orders_chunks:['Proceed north.']},
    },
    opponentSnapshot:{
      own_units:[{
        actor_id:'actor-1',kind:1,identity:{display_name:'Kirov',class_label:'Kirov'},
        position:{latitude_deg:12.5,longitude_deg:120.25},
        waypoint_queue:[{point:{latitude_deg:13.0,longitude_deg:121.0}},{point:{latitude_deg:14.0,longitude_deg:122.0}}],
      }],
    },
  });
  assert.ok(input);
  assert.equal(input.title,'Lombok Strait');
  assert.deepEqual(input.player_objectives,['Deliver transports safely']);
  assert.equal(input.own_force?.[0]?.name,'Kirov');
  assert.deepEqual(input.own_force?.[0]?.authored_route,{count:2,endpoints:['13.0000° N, 121.0000° E','14.0000° N, 122.0000° E']});
});

test('generateOpposingBrief runs a sandboxed tool-free completion on Opponent Theater model and handles fallback/abort',async()=>{
  const settings={...defaults,theater:{...defaults.theater,provider:'faux',model:'theater-model',effort:'default' as const}};
  const models=createModels(),fake=fauxProvider({models:[{id:'theater-model',reasoning:false}]});
  models.setProvider(fake.provider);

  const seen:{tools:number;system:string;user:string}[]=[];
  fake.setResponses([
    ctx=>{
      const sys=ctx.messages.filter(m=>m.role==='system');
      seen.push({
        tools:sys.flatMap(m=>m.toolsAdded??[]).length,
        system:sys.map(m=>typeof m.content==='string'?m.content:'').join('\n'),
        user:String(ctx.messages.findLast(m=>m.role==='user')?.content??''),
      });
      return fauxAssistantMessage('```\nProtect Kiev and escort it through 40.0318° N, 26.2046° E. Avoid neutral traffic.\n```');
    },
    ()=>fauxAssistantMessage('   '),
  ]);

  const input=buildBriefWriterInput({playerState:{title:'Test',description:'Stop Kiev.',briefing:''}})||{title:'Test'};
  const brief=await generateOpposingBrief({models,settings,input});
  assert.equal(brief,'Protect Kiev and escort it through 40.0318° N, 26.2046° E. Avoid neutral traffic.');
  assert.equal(seen.length,1);
  assert.equal(seen[0].tools,0,'writer has no tools');
  assert.match(seen[0].system,/fog of war/i);
  assert.match(seen[0].user,/Stop Kiev/);

  const empty=await generateOpposingBrief({models,settings,input});
  assert.equal(empty,undefined);

  const aborted=new AbortController();aborted.abort();
  await assert.rejects(()=>generateOpposingBrief({models,settings,input,signal:aborted.signal}),{name:'AbortError'});
});

test('applyGeneratedOpening updates opposing state and persists companion_briefing for replay inspection',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-gen-brief-')),parent=fixtureRendezvous(dir),red=join(parent,'opponent');
  const side=new LiveSession(dir,dir,()=>parent);
  t.after(async()=>{await side.close();await rm(dir,{recursive:true,force:true});});
  await mkdir(red,{recursive:true});await writeFile(join(parent,'preview'),'briefing\nCampaign\n\n');
  const ticket='d'.repeat(32);await fixtureReady(red,ticket);
  assert.ok(side.configureOpponent(true,''));
  assert.ok(await side.scan());
  const peer=await connectFixtureOffer(side,red,ticket,{role:2});
  t.after(()=>peer.socket.destroy());
  await peer.observation({session_id:'red',scene_generation:3,execution_profile_id:'fixture-profile',snapshot_sequence:1,
    simulation_s:2,simulation_rate:1,contacts:[],own_units:[{actor_id:'A'}]});
  const session=side.state.session!;
  assert.equal(side.state.briefing,'');
  const matches=join(dir,'matches');
  assert.equal(claimBriefWriter(matches,session),true);
  assert.equal(claimBriefWriter(matches,session),false,'a restart before Theater creates its database cannot repeat the call');
  await peer.observation({...side.snapshot!,snapshot_sequence:2,mission_reports:[{kind:'message',text_chunks:['Use the new timetable.']}]});
  assert.equal(side.applyGeneratedOpening(session,'Stale draft.'),false,'a native message arrived during generation');
  await peer.observation({...side.snapshot!,snapshot_sequence:3,mission_reports:[]});
  assert.equal(side.applyGeneratedOpening(session,'Defend the convoy and keep transports afloat.'),true);
  assert.equal(side.state.briefing,'Defend the convoy and keep transports afloat.');
  assert.equal(side.applyGeneratedOpening(session,'Cannot overwrite existing orders.'),false);
  await side.close();

  const raw=await readFile(join(dir,'matches',session+'.jsonl'),'utf8');
  const indexed=await indexTrace(new Blob([raw]));
  assert.equal(indexed.missions[3]?.briefing,'Defend the convoy and keep transports afloat.');
  assert.ok(!indexed.marks.some(m=>m.kind==='companion_briefing'),'companion_briefing stays metadata, not a feed entry');

  const resumed=new LiveSession(dir,dir,()=>parent),ticket2='e'.repeat(32);
  t.after(()=>resumed.close());
  resumed.configureOpponent(true,'');await fixtureReady(red,ticket2);await resumed.scan();
  const fresh=await connectFixtureOffer(resumed,red,ticket2,{role:2,native_settings:[{code:'companion_match_id',known:true,value:session}]});
  t.after(()=>fresh.socket.destroy());
  await fresh.observation({session_id:'new-link',scene_generation:3,execution_profile_id:'fixture-profile',snapshot_sequence:1,
    simulation_s:40,simulation_rate:1,contacts:[],own_units:[]});
  assert.equal(resumed.state.briefing,indexed.missions[3]?.briefing,'a new live host restores exactly the recorded opening');
});

test('host generates a sandboxed opposing brief once per match and keeps raw player text out of Opponent Theater',{timeout:15000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-host-brief-'));
  const game=join(dir,'game'),parent=fixtureRendezvous(game),red=join(parent,'opponent');
  const campIni=join(game,'Sea Power_Data/StreamingAssets/original/campaigns/test-camp/missions/M01.ini');
  await mkdir(dirname(campIni),{recursive:true});await mkdir(red,{recursive:true});
  await writeFile(campIni,`[Language_en]
Name=Strait Breakout
Description=Stop the opposing cruiser from reaching the exit.
Taskforce1Vessel1NameOverride=USS Classified Escort
Taskforce2Vessel1NameOverride=Kiev
ExitLabel=Northern Exit
[Environment]
MapCenterLatitude=37.44
MapCenterLongitude=25.38
[Mission]
PlayerTaskforce=Taskforce1
EnemyTaskforce=Taskforce2
[Taskforce1Vessel1]
Type=usn_ffg_classified
[Taskforce2Vessel1]
Type=wp_cvhg_kiev
[Trigger1]
Condition_Condition1_Type=UnitsInTheArea
Condition_Condition1_PositionNM=49.47814,0,155.51
Condition_Condition1_AreaRadiusNM=4
Condition_Condition1_AreaLabel=ExitLabel
Condition_Condition1_Units=Taskforce2Vessel1
Action_Victory=Taskforce2
`);
  await writeFile(join(parent,'preview'),['briefing','Strait Breakout','Stop the opposing cruiser from reaching the exit.','campaigns/test-camp/missions/M01.ini'].map(encodeURIComponent).join('\n'));
  await writeFile(join(dir,'play-mode.json'),JSON.stringify({enabled:false}));

  const key='brief-fixture-key',calls:Row[]=[];
  const generatedBrief='Bring Kiev safely to the northern exit at 40.0318° N, 26.2046° E (4 nmi radius). Protect the carrier from opposing forces.';
  const endpoint=createServer(async(req,res)=>{
    if(req.headers.authorization!==`Bearer ${key}`){res.writeHead(401).end();return;}
    if(req.url==='/v1/models'){res.setHeader('content-type','application/json');res.end(JSON.stringify({data:[{id:'writer-model'}]}));return;}
    if(req.url!=='/v1/chat/completions'){res.writeHead(404).end();return;}
    let text='';for await(const chunk of req)text+=chunk;const body=JSON.parse(text);calls.push(body);
    const content=calls.length===1?generatedBrief:'Holding course for the northern exit.';
    res.writeHead(200,{'content-type':'text/event-stream'});
    res.end(`data: ${JSON.stringify({id:'brief-'+calls.length,object:'chat.completion.chunk',model:'writer-model',choices:[{index:0,delta:{content},finish_reason:'stop'}]})}\n\ndata: [DONE]\n\n`);
  });
  endpoint.listen(0,'127.0.0.1');await once(endpoint,'listening');
  t.after(()=>{endpoint.closeAllConnections();endpoint.close();});
  const addr=endpoint.address();assert.ok(addr&&typeof addr!=='string');

  const child=spawn(process.execPath,['--experimental-strip-types',fileURLToPath(new URL('../host/server.ts',import.meta.url))],{
    env:{...process.env,COPILOT_GITHUB_TOKEN:undefined,AZURE_OPENAI_API_KEY:undefined,AZURE_OPENAI_BASE_URL:undefined,AZURE_OPENAI_RESOURCE_NAME:undefined,
      COMPANION_DATA_DIR:dir,COMPANION_CONFIG_DIR:join(dir,'config'),SEA_POWER_GAME_DIR:game,XDG_CONFIG_HOME:dir,COMPANION_PORT:'0'},
    cwd:dir,stdio:['pipe','pipe','inherit'],
  });
  const exit=once(child,'exit'),log=createInterface({input:child.stdout});
  t.after(async()=>{log.close();child.kill();await exit;await rm(dir,{recursive:true,force:true,maxRetries:4});});
  const [line]=await Promise.race([once(log,'line'),exit.then(()=>{throw Error('Host did not start');})]);
  const origin=/^Sea Power Commander: (http:\/\/127\.0\.0\.1:\d+)\/$/.exec(line)![1];

  const saved=await fetch(origin+'/api/providers',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},
    body:JSON.stringify({action:'save_endpoint',url:`http://127.0.0.1:${addr.port}`,apiKey:key,contextWindow:32768,reasoning:'server'})});
  assert.equal(saved.status,200,await saved.text());

  const enabled=await fetch(origin+'/api/play?side=opponent',{method:'PUT',headers:{Origin:origin,'Content-Type':'application/json'},
    body:JSON.stringify({enabled:true,brief:''})});
  assert.equal(enabled.status,200,await enabled.text());

  const bridgeEvents=new EventEmitter();
  const attach=async(path:string,role:number,ticket:string)=>{
    await fixtureReady(path,ticket);
    for(let i=0;i<180;i++){if(await readFile(join(path,'request-'+ticket)).then(()=>true,()=>false))break;await delay(20);}
    return connectFixtureOffer(bridgeEvents,path,ticket,{role,profile_id:role===1?'player-prof':'opp-prof',controlled_side_id:role===1?'side-1':'side-2'});
  };
  const blue=await attach(parent,1,'1'.repeat(32)),opp=await attach(red,2,'2'.repeat(32));
  t.after(()=>{blue.socket.destroy();opp.socket.destroy();});
  const mission_id=crypto.randomUUID();
  blue.replayMetadata({mission_id,profile_id:'player-prof'});
  opp.replayMetadata({mission_id,profile_id:'opp-prof'});

  blue.publish({session_id:'blue-wire',scene_generation:1,execution_profile_id:'player-prof',snapshot_sequence:1,simulation_s:31,simulation_rate:1,
    contacts:[],own_units:[],player_objectives:{known:true,entries:[{objective_id:'obj-1',state:0,text_chunks:['Intercept Kiev with secret player squadron Alpha']}]},
     mission_briefing:{known:true,text_chunks:['Player-only secret intel: ambush from the south.']}});
  blue.publish({session_id:'blue-wire',scene_generation:1,execution_profile_id:'player-prof',snapshot_sequence:2,simulation_s:32,simulation_rate:1,
    contacts:[],own_units:[],player_objectives:{known:true,entries:[{text_chunks:['Later objective update']}]},mission_reports:[{kind:'message',text_chunks:['Later intelligence update']}]});
  opp.publish({session_id:'opp-wire',scene_generation:1,execution_profile_id:'opp-prof',snapshot_sequence:1,simulation_s:31,simulation_rate:1,
    contacts:[],own_units:[{actor_id:'actor-1',kind:1,identity:{display_name:'Kiev',class_label:'Kiev'},position:{latitude_deg:38.1,longitude_deg:25.5}}]});

  for(let i=0;i<100&&calls.length<1;i++)await delay(50);
  assert.equal(calls.length,1,'sandboxed brief writer runs once at opponent startup');

  let oppStatus:Row={};
  for(let i=0;i<100;i++){
    oppStatus=await (await fetch(origin+'/api/status?side=opponent')).json();
    if(oppStatus.briefing===generatedBrief)break;
    await delay(50);
  }
  assert.equal(oppStatus.briefing,generatedBrief);

  // Trigger an immediate Opponent Theater turn to inspect its system prompt and tools
  const prompted=await fetch(origin+'/api/theater/prompt?side=opponent',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},
    body:JSON.stringify({session:oppStatus.session,text:'Confirm your current orders.'})});
  assert.equal(prompted.status,202,await prompted.text());
  for(let i=0;i<100&&calls.length<2;i++)await delay(50);
  assert.equal(calls.length,2,'Opponent Theater runs with the generated brief');

  // Call 1: sandboxed brief writer — no tools, receives intact INI trigger + opening player objectives only
  assert.equal(calls[0].tools,undefined,'brief writer sends zero tools');
  const writerPayload=JSON.stringify(calls[0].messages);
  assert.ok(writerPayload.includes('Action_Victory=Taskforce2'));
  assert.ok(writerPayload.includes('40.0318° N, 26.2046° E'));
  assert.ok(writerPayload.includes('Intercept Kiev with secret player squadron Alpha'));
  assert.ok(!writerPayload.includes('Later objective update')&&!writerPayload.includes('Later intelligence update'));

  // Call 2: Opponent Theater — receives ONLY the generated brief, never raw player objectives or player briefing
  assert.ok(Array.isArray(calls[1].tools)&&calls[1].tools.length>0,'Opponent Theater has commander tools');
  const theaterPayload=JSON.stringify(calls[1].messages);
  assert.ok(!theaterPayload.includes('Action_Victory=Taskforce2'),'raw trigger fields stay out of Opponent Theater');
  assert.ok(theaterPayload.includes(generatedBrief),'Opponent Theater receives the generated opposing brief');
  assert.ok(!theaterPayload.includes('Player-only secret intel'),'raw player briefing stays sandboxed out of Opponent Theater');
  assert.ok(!theaterPayload.includes('secret player squadron Alpha'),'raw player objectives stay sandboxed out of Opponent Theater');
  assert.ok(!theaterPayload.includes('USS Classified Escort'),'raw INI details stay sandboxed out of Opponent Theater');
});
