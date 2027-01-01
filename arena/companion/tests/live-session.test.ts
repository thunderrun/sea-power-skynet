import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {betaStockHash,LiveSession,missionStarted} from '../host/live.ts';
import {connectFixtureOffer,fixtureBridge,fixtureReady,fixtureRendezvous} from './fixture-bridge.ts';
import {compactRecording} from '../host/replay-files.ts';
import {indexTrace,snapshotPlot} from '../shared/replay.ts';
import {unitInventory} from '../shared/unit-inventory.ts';
import {trackInspection} from '../shared/track-inspection.ts';

test('a populated native observation at the stock briefing is not permission to start the commander',()=>{
  const preview={session_id:'match-a',scene_generation:4,simulation_s:0,simulation_rate:0,own_units:[{actor_id:'A'}]};
  assert.equal(missionStarted(preview,undefined),false);
  assert.equal(missionStarted(preview,{...preview,scene_generation:3}),false);
  const firstLive={...preview,simulation_s:.63,simulation_rate:1};
  assert.equal(missionStarted(firstLive,undefined),true);
  assert.equal(missionStarted({...firstLive,simulation_rate:0},firstLive),true);
});

test('only the current bridge revision gets an offer, before either side attaches',{timeout:5000},async t=>{
  const game=await mkdtemp(join(tmpdir(),'sp-bridge-revision-')),parent=fixtureRendezvous(game),opponent=join(parent,'opponent');
  const player=new LiveSession(game,game),opposing=new LiveSession(game,game,()=>player.presentationDirectory);
  t.after(async()=>{await Promise.all([player.close(),opposing.close()]);await rm(game,{recursive:true,force:true});});
  await mkdir(opponent,{recursive:true});await writeFile(join(parent,'preview'),'briefing\nFixture\n\n');
  const ticket='b'.repeat(32);
  assert.ok(opposing.configureOpponent(true,'Opposing orders.'));
  for(const [live,dir,ready] of [[player,parent,ticket],[opposing,opponent,`${ticket}\ncompanion-2`]] as const){
    await writeFile(join(dir,'ready'),ready);
    assert.equal(await live.scan(),false);
    assert.equal(live.state.error,'bridge_revision_mismatch');assert.equal(live.state.session,undefined);assert.equal(live.snapshot,undefined);
    await assert.rejects(readFile(join(dir,'request-'+ticket)),{code:'ENOENT'});
    assert.equal(await live.reconnect(),false);
  }
});

test('discovery recovers from a bad preview and cannot mark an authenticated picture unavailable',{timeout:6000},async t=>{
  const game=await mkdtemp(join(tmpdir(),'sp-preview-')),dir=fixtureRendezvous(game),file=join(dir,'preview');
  const live=new LiveSession(game,game);t.after(async()=>{await live.close();await rm(game,{recursive:true,force:true});});
  await mkdir(dir,{recursive:true});await writeFile(file,'menu\nFixture\n\n');await live.scan();
  await writeFile(file,'menu\n%\n\n');await live.scan();assert.equal(live.state.error,'Companion discovery unavailable');
  await writeFile(file,'menu\nFixture\n\n');await live.scan();assert.equal(live.state.error,undefined,'identical last-good preview also resolves the warning');
  const bridge=await fixtureBridge(live,game);t.after(()=>bridge.socket.destroy());
  const row={session_id:'preview-wire',scene_generation:1,execution_profile_id:'fixture-profile',snapshot_sequence:1,simulation_s:1,simulation_rate:1,contacts:[],own_units:[]};
  await bridge.observation(row);await writeFile(file,'menu\n%\n\n');await live.scan();
  assert.equal(live.state.phase,'live');assert.equal(live.state.error,undefined);
  const other=join(dir,'..','c'.repeat(32));await mkdir(other);await writeFile(join(other,'preview'),'menu\nOther\n\n');
  await live.scan();assert.equal(live.presentationDirectory,dir);
  await bridge.observation({...row,snapshot_sequence:2});assert.equal(live.snapshot?.snapshot_sequence,2);
  await bridge.invalidate({reason_code:'scene_changed'});await live.scan();assert.equal(live.state.error,'scene_changed');
});

test('a mission unload seen before socket EOF finalizes the recording once the writer closes',{timeout:5000},async t=>{
  const game=await mkdtemp(join(tmpdir(),'sp-preview-end-')),live=new LiveSession(game,game);
  t.after(async()=>{await live.close();await rm(game,{recursive:true,force:true});});
  const bridge=await fixtureBridge(live,game);t.after(()=>bridge.socket.destroy());
  await bridge.observation({session_id:'preview-end-wire',scene_generation:1,execution_profile_id:'fixture-profile',snapshot_sequence:1,
    simulation_s:1,simulation_rate:1,contacts:[],own_units:[]});
  const id=live.state.session,ending=once(live,'recording_ended');
  await writeFile(join(fixtureRendezvous(game),'preview'),'mission-ended\n\n\n');await live.scan();
  assert.equal(live.state.session,id);
  bridge.socket.destroy();
  const [ended,flushed]=await ending;
  assert.equal(ended,id);assert.equal(await flushed,true);assert.equal(live.isRecording(id!),false);
});

test('turning off snapshots keeps the final clock through compaction',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-replay-clock-')),live=new LiveSession(dir,dir);
  t.after(async()=>{await live.close();await rm(dir,{recursive:true,force:true});});
  const bridge=await fixtureBridge(live,dir);t.after(()=>bridge.socket.destroy());
  const observe=(time:number)=>bridge.observation({session_id:'clock',execution_profile_id:'fixture-profile',scene_generation:1,
    snapshot_sequence:time,simulation_s:time,simulation_rate:1,contacts:[],own_units:[]});
  await observe(10);live.saveSnapshots=()=>false;await observe(20);await observe(100);
  const session=live.state.session!,file=join(dir,'matches',session+'.jsonl');
  await live.stopCapture();assert.ok(live.isRecording(session),'capture can resume in the same mission');
  const ending=once(live,'recording_ended');live.missionUnloaded();
  const [,flushed,needsCompaction]=await ending;
  assert.equal(await flushed,true);assert.equal(needsCompaction,true);
  await compactRecording(file,()=>false);
  const replay=await indexTrace(new Blob([await readFile(file,'utf8')]));
  assert.equal(replay.end,100);assert.equal(replay.snapshots.length,0);
});

test('a prepared opponent only takes a bridge offer from its own scenario ticket',{timeout:8000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-opponent-ticket-')),parent=fixtureRendezvous(dir),rendezvous=join(parent,'opponent');
  const live=new LiveSession(dir,dir,()=>parent),ticket='c'.repeat(32),launch='d'.repeat(32);let bridge:Awaited<ReturnType<typeof connectFixtureOffer>>|undefined;
  t.after(async()=>{await live.close();bridge?.socket.destroy();await rm(dir,{recursive:true,force:true});});
  const preview=(phase:string,token:string)=>writeFile(join(parent,'preview'),[phase,'Fixture','Player-only opening','missions/Fixture.ini',token].join('\n'));
  await mkdir(rendezvous,{recursive:true});await fixtureReady(rendezvous,ticket);
  assert.ok(live.armOpponentLaunch(launch,'Opposing orders.'));
  live.restoreOpponentPreference(false);
  assert.equal(live.playEnabled,true,'refreshing native settings must not disarm the browser launch');
  await preview('loading','e'.repeat(32));assert.equal(await live.scan(),false);
  await preview('launch-failed',launch);assert.equal(await live.scan(),false);
  await preview('loading',launch);assert.equal(await live.scan(),true,'the native menu can attach before opening orders fire');
  bridge=await connectFixtureOffer(live,rendezvous,ticket,{role:2,controlled_side_id:'opponent',profile_id:'opponent-profile'});
  live.cancelOpponentLaunch('e'.repeat(32));assert.equal(live.playEnabled,true);
  await bridge.observation({session_id:'red-wire',execution_profile_id:'opponent-profile',scene_generation:1,snapshot_sequence:1,
    simulation_s:1,simulation_rate:1,contacts:[],own_units:[{actor_id:'A'}]});
  assert.equal(live.state.briefing,'Opposing orders.');
  live.cancelOpponentLaunch(launch);assert.equal(live.playEnabled,false);assert.equal(live.snapshot,undefined);
});

test('unloading after an opponent disconnect retires its orders before the next mission', {timeout:5000}, async t=>{
  const game=await mkdtemp(join(tmpdir(),'sp-opponent-unload-')),parent=fixtureRendezvous(game),dir=join(parent,'opponent');
  const side=new LiveSession(game,game,()=>parent);
  t.after(async()=>{await side.close();await rm(game,{recursive:true,force:true});});
  await mkdir(dir,{recursive:true});await writeFile(join(parent,'preview'),'briefing\nFirst\n\n');
  const ticket='a'.repeat(32);await fixtureReady(dir,ticket);
  assert.ok(side.configureOpponent(true,'First mission only'));assert.ok(await side.scan());
  const peer=await connectFixtureOffer(side,dir,ticket,{role:2});
  await peer.observation({session_id:'red',scene_generation:1,execution_profile_id:'fixture-profile',snapshot_sequence:1,
    simulation_s:1,simulation_rate:1,contacts:[],own_units:[]});
  const disconnected=once(side,'state');peer.socket.destroy();await disconnected;
  assert.equal(side.state.briefing,'First mission only','a transport break is not a mission end');
  await writeFile(join(parent,'preview'),'mission-ended\n\n\n');await side.scan();
  assert.equal(side.playEnabled,false);assert.equal(side.state.briefing,'');
  side.setPreparedOpening('Next mission only');assert.equal(side.state.briefing,'Next mission only');
});

test('the player bridge receives independent commander, auto-exit, and start-all-units settings at attach and while paused',{timeout:5000},async t=>{
  const game=await mkdtemp(join(tmpdir(),'sp-briefing-mode-')),live=new LiveSession(game,game);
  t.after(async()=>{await live.close();await rm(game,{recursive:true,force:true});});
  live.playEnabled=true;live.autoExitOnCompletion=true;
  const bridge=await fixtureBridge(live,game);t.after(()=>bridge.socket.destroy());
  assert.equal(await bridge.playerMode(),7);assert.equal(live.state.session,undefined);
  await bridge.observation({session_id:'a',execution_profile_id:'fixture-profile',snapshot_sequence:1,scene_generation:1,simulation_s:100,simulation_rate:0,own_units:[],contacts:[]});
  live.playEnabled=false;assert.equal(await bridge.playerMode(),6);assert.equal(live.state.phase,'paused');
  const epoch=live.playEpoch;live.autoExitOnCompletion=false;assert.equal(await bridge.playerMode(),4);assert.equal(live.playEpoch,epoch);
  live.startAllUnits=false;assert.equal(await bridge.playerMode(),0);assert.equal(live.playEpoch,epoch);
  live.playEnabled=true;assert.equal(await bridge.playerMode(),1);
  live.startAllUnits=true;assert.equal(await bridge.playerMode(),5);
});

test('one game keeps player and opposing channels, briefs, orders and suspension independent',{timeout:8000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-sides-')),blue=new LiveSession(dir,dir),red=new LiveSession(dir,dir,()=>blue.presentationDirectory);
  const player=await fixtureBridge(blue,dir);
  const parent=fixtureRendezvous(dir),rendezvous=join(parent,'opponent'),ticket='c'.repeat(32);
  await writeFile(join(parent,'preview'),'briefing\nFixture\nPlayer orders only\n');
  await mkdir(rendezvous);await fixtureReady(rendezvous,ticket);
  assert.equal(await red.scan(),false,'the default makes no offer for the opposing side');
  assert.equal(red.configureOpponent(true,' '),true,'no custom briefing is required');
  assert.equal(red.configureOpponent(true,'Opposing orders only'),true);
  assert.equal(red.configureOpponent(false,''),true);
  assert.equal(await red.scan(),false,'disarming before attachment does not claim the opposing side');
  assert.equal(red.configureOpponent(true,'Opposing orders only'),true);
  assert.equal(await red.scan(),true);
  const opponent=await connectFixtureOffer(red,rendezvous,ticket,{role:2,controlled_side_id:'opponent',profile_id:'opponent-profile'});
  try{
    const snapshot=(wire:string,profile:string,lat:number,seq=1)=>({session_id:wire,execution_profile_id:profile,scene_generation:1,snapshot_sequence:seq,
      simulation_s:seq*20,simulation_rate:1,contacts:[{track_id:'track-7009',position_estimate:{latitude_deg:lat,longitude_deg:2}}],
      own_units:[{actor_id:'A',tactical_state:{native_actions:['set_doctrine']}}]});
    const blueRow=snapshot('blue-wire','fixture-profile',1),redRow=snapshot('red-wire','opponent-profile',3);
    await Promise.all([player.observation(blueRow),opponent.observation(redRow)]);
    assert.equal(red.state.briefing,'Opposing orders only');assert.equal(red.state.description,'');
    assert.notEqual(red.state.session,blue.state.session);
    assert.equal(red.snapshot?.contacts[0].position_estimate.latitude_deg,3);assert.equal(blue.snapshot?.contacts[0].position_estimate.latitude_deg,1);
    assert.equal(red.configureOpponent(true,'Overwrite the opening'),false);
    blue.playEnabled=true;
    await assert.rejects(blue.setDoctrine(red.state.session!,'A','tight','Theater','red-wire'),/session is not ready/);
    await assert.rejects(red.setDoctrine(red.state.session!,'A','tight','Theater','blue-wire'),/session is not ready/);
    const dispatch=async(live:LiveSession,bridge:typeof player,link:string,profile:string)=>{
      const sent=live.setDoctrine(live.state.session!,'A','tight','Theater',link),command=await bridge.command();
      assert.equal(command.session_id,link);assert.equal(command.execution_profile_id,profile);
      await bridge.receipt({...command,stage:8,reason_code:'native_setting_order_returned_check_observation'});await sent;
    };
    await Promise.all([dispatch(blue,player,'blue-wire','fixture-profile'),dispatch(red,opponent,'red-wire','opponent-profile')]);
    red.configureOpponent(false,'');assert.equal(red.playEnabled,false);assert.equal(blue.playEnabled,true);
    await assert.rejects(red.setDoctrine(red.state.session!,'A','tight','Theater','red-wire'),/session is not ready/);
    await dispatch(blue,player,'blue-wire','fixture-profile');
    await opponent.invalidate({reason_code:'scene_changed'});
    assert.equal(red.state.briefing,'');assert.equal(red.playEnabled,false);assert.ok(blue.snapshot);
  }finally{await Promise.all([blue.close(),red.close()]);player.socket.destroy();opponent.socket.destroy();await rm(dir,{recursive:true,force:true});}
});

test('the companion admits the highest stock speed and stays attached above a declared command limit',{timeout:8000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-compression-')),live=new LiveSession(dir,dir);
  const bridge=await fixtureBridge(live,dir,{native_settings:[{code:'command_max_simulation_rate',known:true,value:'5000'}]});
  try{
    const snapshot=(seq:number,rate:number)=>bridge.observation({session_id:'link',execution_profile_id:'fixture-profile',snapshot_sequence:seq,
      simulation_s:seq*20,simulation_rate:rate,contacts:[],own_units:[{actor_id:'A',tactical_state:{native_actions:['set_doctrine']}}]});
    await snapshot(1,5000);live.playEnabled=true;
    const session=live.state.session!;
    assert.equal(live.state.commandRateLimit,5000);
    async function send(expectedSequence:number){
      const sent=live.setDoctrine(session,'A','tight','Theater','link'),wire=await bridge.command();
      assert.equal(wire.source_snapshot_sequence,expectedSequence);assert.equal(wire.valid_until_sim_s,expectedSequence*20+30);
      await bridge.receipt({...wire,stage:8,reason_code:'native_setting_order_returned_check_observation'});await sent;
    }
    await send(1);
    await snapshot(2,5001);
    assert.equal(live.state.phase,'live');assert.equal(live.state.session,session);assert.equal(live.snapshot?.simulation_rate,5001);
    await assert.rejects(live.setDoctrine(session,'A','tight','Theater','link'),/held above 5000×/);
    await snapshot(3,10);await send(3);
    live.close();await bridge.assertNoMoreCommandsAfterClose();
  }finally{live.close();bridge.socket.destroy();await rm(dir,{recursive:true,force:true});}
});

for(const outcome of ['victory','defeat'] as const)test(`bridge keeps the match through ${outcome}, Continue and a new order until exit`,{timeout:5000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-continue-')),live=new LiveSession(dir,dir);
  const bridge=await fixtureBridge(live,dir);live.playEnabled=true;
  const snapshot=(seq:number,rate:number,state:number)=>bridge.observation({session_id:'wire',execution_profile_id:'fixture-profile',scene_generation:1,
    snapshot_sequence:seq,simulation_s:seq===2?1:seq,simulation_rate:rate,contacts:[],own_units:[{actor_id:'A',tactical_state:{native_actions:['set_doctrine']}}],
    player_objectives:{known:true,entries:[{objective_id:'objective-1',state,text_chunks:['Survey complete.']}]}});
  try{
    await snapshot(1,1,1);const match=live.state.session!;const result=outcome==='victory'?2:3;
    await snapshot(2,0,result);assert.equal(live.state.session,match);assert.equal(live.state.phase,'paused');
    await snapshot(3,1,result);assert.equal(live.state.session,match);assert.equal(live.state.phase,'live');
    const sent=live.setDoctrine(match,'A','tight','Theater','wire'),order=await bridge.command();assert.equal(order.source_snapshot_sequence,3);
    await bridge.receipt({...order,stage:8,reason_code:'native_setting_order_returned_check_observation'});await sent;
    await bridge.invalidate({reason_code:'scene_changed'});assert.equal(live.state.session,undefined);assert.equal(live.snapshot,undefined);
  }finally{await live.close();bridge.socket.destroy();await rm(dir,{recursive:true,force:true});}
});

test('campaign missions sync staged title, description and XML briefing before recording the session',{timeout:5000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-campaign-brief-')),live=new LiveSession(dir,dir);
  const bridge=await fixtureBridge(live,dir);
  try{
    const offerDir=dirname(live.stagedMissionPath!);
    const tempIni='C:\\users\\steamuser\\AppData\\Local\\Temp\\Triassic Games\\Sea Power\\linear_campaign\\task_force_mode_mission_3.ini';
    await writeFile(join(offerDir,'briefing.xml'),'<Border><StackPanel><TextBlock Text="OPERATION ORDER 2/82"/><TextBlock>Approach from northeast toward Cumberland Bay.<LineBreak/>Conserve ordnance.</TextBlock></StackPanel></Border>');
    await writeFile(join(offerDir,'mission.ini'),'[Language_en]\nName=UK01 - Operation Paraquet\n');
    await writeFile(join(offerDir,'preview'),['loading','UK01 - Operation Paraquet','Retake South Georgia.',tempIni].map(encodeURIComponent).join('\n'));
    // Deliver the first live snapshot immediately without waiting for the 750 ms preview scan.
    await bridge.observation({session_id:'wire',execution_profile_id:'fixture-profile',scene_generation:1,
      snapshot_sequence:1,simulation_s:0.4,simulation_rate:1,contacts:[],own_units:[{actor_id:'A'}]});
    assert.equal(live.state.title,'UK01 - Operation Paraquet');
    assert.equal(live.state.description,'Retake South Georgia.');
    assert.match(live.state.briefing,/OPERATION ORDER 2\/82/);
    assert.match(live.state.briefing,/Cumberland Bay/);
    const session=live.state.session!;
    await live.close();
    const lines=(await readFile(join(dir,'matches',session+'.jsonl'),'utf8')).trim().split('\n').map(l=>JSON.parse(l));
    const header=lines.find(l=>l.event==='companion_session');
    assert.equal(header?.title,'UK01 - Operation Paraquet');
    assert.equal(header?.description,'Retake South Georgia.');
    assert.match(header?.briefing??'',/OPERATION ORDER 2\/82/);
  }finally{await live.close();bridge.socket.destroy();await rm(dir,{recursive:true,force:true});}
});

test('wire delta rehydration restores unchanged aircraft/presets in memory and trims duplicate events/static bloat on disk',{timeout:5000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-wire-trim-')),live=new LiveSession(dir,dir);
  const bridge=await fixtureBridge(live,dir);
  try{
    const stock=[{aircraft_id:'usn_f-14a',name:'F-14A',count:4,max_launch_count:4,loadouts:[
      {loadout_id:'loadout-0',name:'CAP',available:true,max_launch_count:4,stores:[{reference_id:'ammunition:usn_aim-54a',rounds_per_aircraft:4}]},
    ]}];
    const presets=[{preset_id:'height-0',feet:1000},{preset_id:'height-1',feet:30000}];
    const carrierBase=(unchanged:boolean)=>({
      actor_id:'actor-1',kind:1,identity:{display_name:'Nimitz CVN-68',class_label:'Nimitz'},
      position:{latitude_deg:40,longitude_deg:170},speed_knots:20,maximum_speed_knots:32,
      navigation:{availability:2},maximum_waypoints:8,speed:{availability:2},
      surface_weapons:{known:true,reason_code:'ok',remaining_request_budget:7,entries:[
        {weapon_id:'w-1',label:'RIM-7M',available_rounds:24,weapon_type:'Missile',target_roles:'AAW',accepts_point:false,reference_range_nmi:10},
      ]},
      platform_controls:{command_speed_knots:20,activity:'Navigate',settings:[
        {setting_id:'emcon',label:'EMCON',value:'on',choices:['on','off']},
        {setting_id:'radar-air-search',label:'Air',value:'off',choices:['on','off']},
        {setting_id:'sensor-1',label:'SPS-48',value:'off',choices:['on','off'],covered_by_sensor_group:true},
      ]},
      tactical_state:{damage_state:'undamaged',critical_effects:[],doctrine:'tight',heading_deg:128,
        native_actions:['launch_aircraft','set_doctrine'],
        ...(unchanged?{aircraft_unchanged:true}:{aircraft:stock}),
        flight_deck:{deck_kind:'carrier',pending_count:1,launch_task_count:0,landing_in_progress:false,owned_pending:[],pending_groups:[
          {name:'F-14A',loadout_name:'CAP',count:2,phase:'preparing',launch_allowed:false,ground_crew:1,eta_s:780,info:'Preparing'}]}},
    });
    const jetBase=(unchanged:boolean)=>({
      actor_id:'actor-2',kind:3,identity:{display_name:'Fast Eagle 1',class_label:'F-14A'},
      position:{latitude_deg:40.2,longitude_deg:170.1},speed_knots:450,maximum_speed_knots:920,
      tactical_state:{damage_state:'undamaged',critical_effects:[],height_m:9144,fuel_remaining_pct:80,
        native_actions:['set_height','cancel_rtb'],
        ...(unchanged?{vertical_presets_unchanged:true}:{vertical_presets:presets})},
    });
    const ev0={sequence:1,kind:'own_aircraft_took_off',actor_id:'actor-2',deck_actor_id:'actor-1',simulation_s:0};
    const ev1={sequence:2,kind:'weapon_launched',launcher_id:'actor-1',weapon_name:'RIM-7M',simulation_s:1};
    const ev2={sequence:3,kind:'own_unit_hit',actor_id:'actor-1',simulation_s:2};
    const annotations={known:true,reason_code:'native_side_map_annotations',entries:[{annotation_id:'sym-1',kind:'circle',source:'authored_symbol',label:'Zone A',center:{latitude_deg:40,longitude_deg:170},radius_nmi:10}]};
    // Pre-start briefing snapshot at sim_s=0 with an early event and unknown briefing must not swallow ev0 or lock out a later populated briefing.
    bridge.publish({session_id:'wire-trim',execution_profile_id:'fixture-profile',scene_generation:1,objective_generation:1,
      snapshot_sequence:1,simulation_s:0,simulation_rate:0,contacts:[],mission_briefing:{known:false},map_annotations:annotations,
      own_units:[carrierBase(false),jetBase(false)],battlefield_events:[ev0]});
    await bridge.observation({session_id:'wire-trim',execution_profile_id:'fixture-profile',scene_generation:1,objective_generation:1,
      snapshot_sequence:2,simulation_s:1,simulation_rate:1,contacts:[],mission_briefing:{known:false},map_annotations:annotations,
      own_units:[carrierBase(false),jetBase(false)],battlefield_events:[ev1]});
    // Second live frame sends delta events only + unchanged flags + newly populated briefing.
    await bridge.observation({session_id:'wire-trim',execution_profile_id:'fixture-profile',scene_generation:1,objective_generation:1,
      snapshot_sequence:3,simulation_s:2,simulation_rate:1,contacts:[],mission_briefing:{known:true,text_chunks:['Opening brief.']},map_annotations_unchanged:true,
      own_units:[carrierBase(true),jetBase(true)],battlefield_events:[ev2]});
    // Third live frame repeats the briefing and has no new events.
    await bridge.observation({session_id:'wire-trim',execution_profile_id:'fixture-profile',scene_generation:1,objective_generation:1,
      snapshot_sequence:4,simulation_s:3,simulation_rate:1,contacts:[],mission_briefing:{known:true,text_chunks:['Opening brief.']},map_annotations_unchanged:true,
      own_units:[carrierBase(true),jetBase(true)],battlefield_events:[]});
    // Live in-memory snapshot is fully rehydrated with rolling event window and full stock/presets/annotations!
    assert.deepEqual(live.snapshot?.own_units[0].tactical_state.aircraft,stock);
    assert.equal(live.snapshot?.own_units[0].tactical_state.aircraft_unchanged,undefined);
    assert.deepEqual(live.snapshot?.own_units[1].tactical_state.vertical_presets,presets);
    assert.deepEqual(live.snapshot?.map_annotations,annotations);
    assert.equal(live.snapshot?.map_annotations_unchanged,undefined);
    assert.deepEqual(live.snapshot?.battlefield_events,[ev0,ev1,ev2]);

    const session=live.state.session!;
    await live.close();
    const raw=await readFile(join(dir,'matches',session+'.jsonl'),'utf8');
    const snaps=raw.trim().split('\n').map(l=>JSON.parse(l)).filter(r=>Number.isFinite(r.snapshot_sequence));
    assert.equal(snaps.length,3);
    // Disk snapshots preserve pre-start ev0 on first live frame, record only delta events thereafter, and lock briefing only once populated.
    assert.deepEqual(snaps[0].battlefield_events,[ev0,ev1],'first recorded live snapshot includes pre-start ev0 and ev1');
    assert.deepEqual(snaps[1].battlefield_events,[ev2],'second disk snapshot records only new battlefield_events');
    assert.deepEqual(snaps[2].battlefield_events,[],'third disk snapshot emits empty delta events');
    assert.equal(snaps[0].mission_briefing,undefined,'unknown briefing is omitted and does not lock out later populated briefing');
    assert.ok(snaps[1].mission_briefing,'populated mission_briefing is recorded on first appearance');
    assert.equal(snaps[2].mission_briefing,undefined,'subsequent snapshots omit repeated populated mission_briefing');
    assert.equal(snaps[1].own_units[0].navigation,undefined,'disk snapshot omits AI-only navigation envelope');
    assert.equal(snaps[1].own_units[0].tactical_state.aircraft[0].loadouts[0].stores,undefined,'disk snapshot strips loadout stores[]');
    assert.equal(snaps[1].own_units[1].tactical_state.vertical_presets,undefined,'disk snapshot omits vertical_presets');

    // Replay readers (indexTrace, snapshotPlot, unitInventory, trackInspection) work seamlessly on the trimmed disk snapshot!
    const trace=await indexTrace(new Blob([raw]));
    assert.equal(trace.snapshots.length,3);
    const plots=snapshotPlot(snaps[1]);
    assert.equal(plots.find(p=>p.id==='actor-1')?.label,'Nimitz CVN-68');
    const inv=unitInventory(snaps[1],'actor-1');
    assert.deepEqual(inv?.aircraft,[{name:'F-14A',count:4,loadouts:['CAP']}]);
    assert.deepEqual(inv?.deck?.groups,[{name:'F-14A',loadout:'CAP',count:2,phase:'preparing',launchAllowed:false,groundCrew:1,prepSeconds:780}]);
    assert.equal(snaps[1].own_units[0].tactical_state.flight_deck.pending_groups[0].info,undefined);
    assert.deepEqual(inv?.weapons,[{label:'RIM-7M',rounds:24,rangeNmi:10}]);
    const insp1=trackInspection(snaps[1],'actor-1');
    assert.equal(insp1?.kind==='unit'?insp1.emcon:undefined,'on');
    assert.equal(insp1?.kind==='unit'?insp1.radars:undefined,'Air off');
    const insp2=trackInspection(snaps[1],'actor-2');
    assert.equal(insp2?.kind==='unit'?insp2.canCancelRtb:undefined,true);
  }finally{await live.close();bridge.socket.destroy();await rm(dir,{recursive:true,force:true});}
});

test('live session accepts both 0.9.3/261116 and 0.9.3/261216 beta assembly hashes',{timeout:5000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-beta-hash-')),live=new LiveSession(dir,dir);
  t.after(async()=>{await live.close();await rm(dir,{recursive:true,force:true});});
  const bridge=await fixtureBridge(live,dir,{game_assembly_sha256:betaStockHash});t.after(()=>bridge.socket.destroy());
  await bridge.observation({session_id:'beta-wire',scene_generation:1,execution_profile_id:'fixture-profile',snapshot_sequence:1,
    simulation_s:1,simulation_rate:1,contacts:[],own_units:[]});
  assert.equal(live.state.phase,'live');assert.equal(live.state.error,undefined);
});
