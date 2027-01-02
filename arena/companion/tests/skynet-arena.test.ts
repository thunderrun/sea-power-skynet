import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import type {LiveSession} from '../host/live.ts';
import {applyOrder,arenaDirectory,picture,publish,retrySharing,validBatch} from '../host/skynet-arena.ts';

test('retry a short sharing violation but never an existing claim or permanent failure',async()=>{
  const errors=['EPERM','EBUSY','EACCES'];
  let calls=0;
  assert.equal(await retrySharing(async()=>{
    const code=errors[calls++];
    if(code)throw Object.assign(new Error('locked'),{code});
    return 'published';
  }),'published');
  assert.equal(calls,4);
  for(const code of ['EEXIST','ENOENT','ENOSPC']){
    let count=0;
    await assert.rejects(retrySharing(async()=>{
      count++;
      throw Object.assign(new Error(code),{code});
    }),new RegExp(code));
    assert.equal(count,1);
  }
});

test('observation replacement publishes complete snapshots and retires its temporary file',async t=>{
  const root=mkdtempSync(join(tmpdir(),'skynet-publish-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  for(let i=0;i<30;i++){
    const obs={index:i,report:{sightings:Array(i).fill('contact')}};
    await publish(root,'observation.json',obs);
    assert.deepEqual(JSON.parse(readFileSync(join(root,'observation.json'),'utf8')),obs);
  }
  assert.deepEqual(readdirSync(root),['observation.json']);
});

test('a duel refuses full information, wrong lab and stale session paths',t=>{
  const root=mkdtempSync(join(tmpdir(),'skynet-arena-')),game=join(root,'game'),id='a'.repeat(32);
  const dir=join(root,'runs',id,'mailbox'),data=join(root,'runs',id,'commander');
  const env={...process.env};
  t.after(()=>{process.env=env;rmSync(root,{recursive:true,force:true});});
  mkdirSync(game);writeFileSync(join(game,'headless-lab.json'),JSON.stringify({product:'SeaPwrLab'}));
  process.env={...env,SKYNET_ARENA:'1',SEAPOWER_LAB_MAILBOX:dir,SEAPOWER_LAB_RUN_ID:id,SEAPOWER_LAB_BRIDGE:'0'};
  assert.equal(arenaDirectory(game,data),join(dir,'arena'));
  assert.throws(()=>arenaDirectory(game,game),/dedicated/);
  process.env.SEAPOWER_LAB_BRIDGE='1';
  assert.throws(()=>arenaDirectory(game,data),/dedicated/);
  delete process.env.SKYNET_ARENA;
  assert.equal(arenaDirectory(game,data),undefined);
});

test('orders cannot cross links, sides or the bounded decision interval',()=>{
  const req={side:'opponent',session:'a',link:'b',simulation_s:12.6,orders:[{}]};
  const valid=(r:typeof req)=>validBatch(r,'opponent','a','b',12.56);
  assert.ok(valid(req),'allow at most the observation rounding error');
  for(const bad of [{side:'player'},{session:'x'},{link:'x'},{simulation_s:12.7},
      {simulation_s:-0.1},{simulation_s:NaN},{simulation_s:Infinity},{orders:Array(13).fill({})}])
    assert.equal(valid({...req,...bad}),false);
  assert.ok(validBatch(req,'opponent','a','b',132.6));
  assert.equal(validBatch(req,'opponent','a','b',132.7),false);
});

test('only the current side owns actor IDs and the clock stays at one',async()=>{
  const speed={tool:'act',actor_id:'actor-1',action:{op:'set_unit_speed',speed_knots:21}};
  const calls:unknown[][]=[];
  const live={playEnabled:true,state:{session:'s',capturedAt:Date.now()},
    snapshot:{session_id:'link',simulation_rate:1,own_units:[{actor_id:'actor-1'}]},
    setUnitSpeed:(...args:unknown[])=>calls.push(args)};
  const execute=(order:object)=>applyOrder(live as unknown as LiveSession,'s','link',order);
  await execute(speed);
  assert.deepEqual(calls,[['s','actor-1',21,'Theater','link']]);
  await assert.rejects(execute({...speed,actor_id:'actor-9'}),/own unit/);
  await assert.rejects(execute({...speed,action:{op:'pause'}}),/invalid/);
  await assert.rejects(execute({...speed,action:{op:'set_unit_speed',speed_knots:'21'}}),/invalid/);
  live.snapshot.simulation_rate=2;
  await assert.rejects(execute(speed),/1x/);
  live.snapshot.simulation_rate=1;
  live.state.capturedAt=Date.now()-12000;
  await assert.rejects(execute(speed),/1x/);
  assert.equal(calls.length,1);
});

test('spectator clock permits fractional and fast running rates only in the private arena',async()=>{
  const oldArena=process.env.SKYNET_ARENA,oldViewer=process.env.SEAPOWER_LAB_SPECTATOR;
  const live={playEnabled:true,state:{session:'s',capturedAt:Date.now()},snapshot:{
    session_id:'l',simulation_rate:0.5,simulation_s:15,own_units:[{actor_id:'actor-1'}]},
    setUnitSpeed:()=>true};
  const cmd={tool:'act',actor_id:'actor-1',action:{op:'set_unit_speed',speed_knots:18}};
  const send=()=>applyOrder(live as unknown as LiveSession,'s','l',cmd,10);
  try{
    process.env.SEAPOWER_LAB_SPECTATOR='1';
    delete process.env.SKYNET_ARENA;
    await assert.rejects(send(),/1x/);
    process.env.SKYNET_ARENA='1';
    for(const rate of [0.1,0.5,1,2,10,100]){
      live.snapshot.simulation_rate=rate;
      assert.equal(await send(),true);
    }
    for(const rate of [0,-1,Infinity,NaN]){
      live.snapshot.simulation_rate=rate;
      await assert.rejects(send(),/unpaused/);
    }
    live.snapshot.simulation_rate=10;
    live.snapshot.simulation_s=131;
    await assert.rejects(send(),/Expired/);
    live.snapshot.session_id='wrong';
    await assert.rejects(send(),/link/);
  }finally{
    if(oldArena===undefined)delete process.env.SKYNET_ARENA;else process.env.SKYNET_ARENA=oldArena;
    if(oldViewer===undefined)delete process.env.SEAPOWER_LAB_SPECTATOR;else process.env.SEAPOWER_LAB_SPECTATOR=oldViewer;
  }
});

test('latency inside an order batch cannot extend its expiry or cross an active link',async()=>{
  const calls:unknown[][]=[];
  const live={playEnabled:true,state:{session:'s',capturedAt:Date.now()},snapshot:{
    session_id:'l',simulation_rate:1,simulation_s:150,own_units:[{actor_id:'actor-1'}]},
    issueNativeOrder:(...args:unknown[])=>calls.push(args)};
  const action={op:'attack_track',track_id:'track-1'};
  const act=()=>applyOrder(live as unknown as LiveSession,'s','l',{tool:'act',actor_id:'actor-1',action},30);
  await act();
  assert.deepEqual(calls,[['s',{...action,actor_id:'actor-1'},'Theater','l']]);
  live.snapshot.simulation_s=151;
  await assert.rejects(act(),/Expired/);
  live.snapshot.session_id='reconnected';
  await assert.rejects(act(),/link/);
  assert.equal(calls.length,1);
});

test('duel deck, formation, and submarine controls use current own actors and reported options',async()=>{
  const calls:unknown[][]=[],capture=(...args:unknown[])=>calls.push(args);
  const live={playEnabled:true,opposing:true,state:{session:'s',capturedAt:Date.now()},
    snapshot:{session_id:'l',simulation_rate:1,simulation_s:2,own_units:[
      {actor_id:'actor-1',tactical_state:{formation_id:'group'}},
      {actor_id:'actor-2',tactical_state:{formation_id:'group'}},
      {actor_id:'actor-3',kind:2}],
      own_weapons_in_flight:[{shot_id:'shot-1',launcher_id:'actor-3',on_wire:true,wire_speed_options_knots:[20,35]}]},
    launchAircraft:capture,issueMovement:capture,setVerticalPreset:capture,controlWireTorpedo:capture};
  const dispatch=(tool:string,actor_id:string,action:object)=>
    applyOrder(live as unknown as LiveSession,'s','l',{tool,actor_id,action},2);
  await dispatch('flight_deck','actor-1',{op:'launch',aircraft_id:'plane',loadout_id:'fit-1',count:2,hold:true});
  await dispatch('formation','actor-1',{op:'set_control_mode',mode:'follow_leader'});
  await dispatch('act','actor-3',{op:'set_vertical_preset',preset_id:'periscope'});
  await dispatch('control_wire_torpedo','actor-3',{speed_knots:35});
  assert.deepEqual(calls[0],['s','actor-1','plane','fit-1',2,'Theater','l',true]);
  assert.deepEqual(calls[1][5],{kind:7,formation_roster:['actor-1','actor-2'],setting_id:'formation-mode',setting_value:'follow_leader'});
  assert.deepEqual(calls[2],['s','actor-3','set_depth','periscope','Theater','l']);
  assert.deepEqual(calls[3][2],{shot_id:'shot-1',wire_depth_ft:undefined,wire_speed_index:1,cut_wire:undefined});
  await assert.rejects(dispatch('control_wire_torpedo','actor-3',{speed_knots:40}),/wire speeds/);
  await assert.rejects(dispatch('control_wire_torpedo','actor-2',{cut_wire:true}),/active wire/);
  await assert.rejects(dispatch('act','actor-1',{op:'radio_identify',track_ids:['track-1']}),/opponent/);
  assert.equal(calls.length,4);
});

test('project only player-observable fields, including contact estimates and own stores',()=>{
  const report=picture({session_id:'secret',simulation_s:2.43,simulation_rate:1,own_units:[],
    contacts:[],hidden_units:[{name:'secret'}],mission_ini:'secret',own_weapons_in_flight:[],
    battlefield_events:[{kind:'damage',hidden:'secret'}]});
  assert.equal(report.simulation_s,2.4);
  assert.deepEqual(report.own_weapons_in_flight,{});
  assert.ok(!JSON.stringify(report).includes('secret'));
});
