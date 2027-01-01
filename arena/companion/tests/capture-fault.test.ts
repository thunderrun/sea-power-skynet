import assert from 'node:assert/strict';
import test from 'node:test';
import {once} from 'node:events';
import {mkdir,mkdtemp,readFile,rm,utimes,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {LiveSession} from '../host/live.ts';
import {connectFixtureOffer,fixtureBridge,fixtureReady,fixtureRendezvous} from './fixture-bridge.ts';

test('Connect retries an unclaimed initial ticket and clears at authentication, even at the game menu',{timeout:5000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-connect-')),live=new LiveSession(dir,dir),rendezvous=fixtureRendezvous(dir);
  t.after(async()=>{await live.close();await rm(dir,{recursive:true,force:true});});
  const ticket='a'.repeat(32),request=join(rendezvous,'request-'+ticket),preview=join(rendezvous,'preview');
  await mkdir(rendezvous,{recursive:true});await writeFile(preview,'menu\n\n\n');await fixtureReady(rendezvous,ticket);
  t.mock.timers.enable({apis:['Date'],now:Date.now()});
  assert.ok(await live.scan()); // The first offer is automatic; the fixture doesn't consume it.
  const initial=await readFile(request,'utf8');
  t.mock.timers.tick(16000);await utimes(preview,new Date(),new Date());await live.scan();
  assert.equal(live.state.reconnect,'available');await assert.rejects(readFile(request),{code:'ENOENT'});
  await writeFile(request,'another host');assert.equal(await live.reconnect(),false);
  assert.equal(live.state.reconnect,undefined);assert.equal(await readFile(request,'utf8'),'another host');
  await rm(request);await live.scan();assert.equal(live.state.reconnect,'available');
  const discovery=live.scan(),connect=live.reconnect();await discovery;assert.ok(await connect);
  assert.equal(live.state.reconnect,'connecting');assert.notEqual(await readFile(request,'utf8'),initial);
  const bridge=await connectFixtureOffer(live,rendezvous,ticket);t.after(()=>bridge.socket.destroy());
  assert.equal(live.state.phase,'menu');assert.equal(live.state.reconnect,undefined);assert.equal(await live.reconnect(),false);
});

test('capture invalidation clears the live picture and its cause survives socket EOF',{timeout:10000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-capture-fault-')),live=new LiveSession(dir,dir);
  const bridge=await fixtureBridge(live,dir);
  try{
    await bridge.observation({session_id:'capture-link',scene_generation:1,execution_profile_id:'fixture-profile',
      snapshot_sequence:1,simulation_s:1,simulation_rate:1,contacts:[],own_units:[]});
    assert.ok(live.snapshot);
    await bridge.invalidate({session_id:'capture-link',scene_generation:2,last_snapshot_sequence:1,reason_code:'native_capture_failed'});
    assert.equal(live.state.phase,'disconnected');assert.equal(live.snapshot,undefined);
    assert.equal(live.state.error,'native_capture_failed');
    const closed=once(live,'state');bridge.socket.end();await closed;
    assert.equal(live.state.error,'native_capture_failed');assert.equal(live.state.session,undefined);
  }finally{live.close();bridge.socket.destroy();await rm(dir,{recursive:true,force:true});}
});

test('a bridge advertises manual recovery after cleanup; only an explicit request attaches a fresh link',{timeout:10000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-reconnect-')),live=new LiveSession(dir,dir),rendezvous=fixtureRendezvous(dir);
  const match='00000000-0000-0000-0000-000000000001',ticket='c'.repeat(32);
  const profile={native_settings:[{code:'companion_match_id',known:true,value:match}]};
  const initial=await fixtureBridge(live,dir,profile);let repaired:Awaited<ReturnType<typeof connectFixtureOffer>>|undefined;
  const frame=(session_id:string,seq:number,simulation_rate:number)=>({session_id,scene_generation:1,execution_profile_id:'fixture-profile',
    snapshot_sequence:seq,simulation_s:seq,simulation_rate,contacts:[],own_units:[]});
  try{
    await initial.observation(frame('before',1,1));assert.equal(live.state.session,match);
    const closed=once(live,'state');initial.socket.end();await closed;
    assert.equal(await live.reconnect(),false);assert.equal(Boolean(live.snapshot),false);
    await fixtureReady(rendezvous,ticket,'observation_encoding_failed');await live.scan();await live.scan();
    assert.deepEqual([live.state.phase,live.state.reconnect,live.state.error],['disconnected','available','observation_encoding_failed']);
    await assert.rejects(readFile(join(rendezvous,'request-'+ticket)),{code:'ENOENT'});
    assert.equal(await live.reconnect(),true);assert.equal(live.state.reconnect,'connecting');assert.equal(await live.reconnect(),false);
    repaired=await connectFixtureOffer(live,rendezvous,ticket,profile);
    await repaired.observation(frame('after',3,0));
    assert.deepEqual([live.state.phase,live.state.reconnect,live.state.session,live.snapshot?.session_id],['paused',undefined,match,'after']);
    assert.equal(await live.reconnect(),false);
    const observed=once(live,'state');repaired.socket.end();await observed;
    const next='d'.repeat(32);await fixtureReady(rendezvous,next,'native_capture_failed');await live.scan();assert.equal(live.state.reconnect,'available');
    const stale=new Date(Date.now()-20000);await utimes(join(rendezvous,'preview'),stale,stale);
    assert.equal(await live.reconnect(),false);
    assert.deepEqual([live.state.phase,live.state.reconnect,live.state.bridgeDetected,live.state.title],['disconnected',undefined,false,'']);
    await assert.rejects(readFile(join(rendezvous,'request-'+next)),{code:'ENOENT'});
    await live.close();
    const records=(await readFile(join(dir,'matches',match+'.jsonl'),'utf8')).trim().split('\n').map(l=>JSON.parse(l));
    assert.deepEqual(records.filter(r=>r.event).map(r=>r.event),['companion_session','companion_reattach']);
  }finally{await live.close();initial.socket.destroy();repaired?.socket.destroy();await rm(dir,{recursive:true,force:true});}
});
