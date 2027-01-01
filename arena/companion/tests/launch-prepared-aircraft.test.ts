import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,readdir,rm} from 'node:fs/promises';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {createModels} from '@earendil-works/pi-ai/models';
import {fauxProvider,fauxAssistantMessage,fauxToolCall} from '@earendil-works/pi-ai/providers/faux';
import {LiveSession} from '../host/live.ts';import {openTheater,type ChatLine} from '../host/theater.ts';
import {defaults} from './fixture-settings.ts';import type {Row} from '../shared/replay.ts';import {connectFixtureOffer,fixtureBridge,fixtureReady,fixtureRendezvous} from './fixture-bridge.ts';

test('Theater authorizes one exact ready group; a later takeoff names the deck and aircraft',{timeout:10000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-deck-')),live=new LiveSession(dir,dir);
  const bridge=await fixtureBridge(live,dir);let theater:Awaited<ReturnType<typeof openTheater>>|undefined;
  try{
    const link='deck-link',deck='survey-deck',other='other-deck',id='deck-launch-survey',otherId='deck-launch-relief';
    const group=(launch_id:string,phase:string,launch_allowed=false)=>({launch_id,name:'Survey group',aircraft_id:'utility',count:1,loadout_id:'loadout-0',loadout_name:'Survey',phase,launch_allowed});
    const host=(actor_id:string,groups:Row[])=>({actor_id,kind:5,tactical_state:{native_actions:['launch_prepared_aircraft'],flight_deck:{pending_groups:groups}}});
    const takeoff=(actor_id:string,deck_actor_id:string,n:number)=>({kind:'own_aircraft_took_off',actor_id,deck_actor_id,sequence:n,simulation_s:n});
    const frame=(seq:number,groups:Row[],events:Row[]=[])=>({schema_version:1,session_id:link,scene_generation:1,objective_generation:1,execution_profile_id:'fixture-profile',
      simulation_s:seq,snapshot_sequence:seq,simulation_rate:1,contacts:[],battlefield_events:events,own_units:[host(deck,groups),host(other,[group(otherId,'ready')]),...(seq>=4?[{actor_id:'survey-plane',kind:3}]:[])]});
    await bridge.observation(frame(1,[group(id,'ready')]));live.playEnabled=true;
    const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(s=>({id:s.model,reasoning:true}))});models.setProvider(fake.provider);
    let step=0;const refused:string[]=[];
    const call=(name:string,args:Row)=>fauxAssistantMessage(fauxToolCall(name,args),{stopReason:'toolUse'});
    const authorize=(actor_id=deck,launch_id=id)=>call('flight_deck',{actor_id,action:{op:'authorize_launch',launch_id}});const read=()=>call('read_report',{});
    fake.setResponses(Array.from({length:20},()=>async request=>{
      const last=request.messages.filter(m=>m.role==='toolResult').at(-1);if(last?.isError)refused.push(JSON.stringify(last.content));
      switch(step++){
        case 0:return read();
        case 1:return authorize('not-owned',otherId);
        case 2:return authorize(deck,otherId);  // Group exists, but only on the other deck.
        case 3:await bridge.observation(frame(2,[group(id,'preparing'),group('spare','ready')]));return authorize();
        case 4:await bridge.observation(frame(3,[group(id,'ready')]));return authorize();
        case 5:return authorize(); // Same snapshot still says ready after acknowledgement.
        case 6:return read();
        case 7:await bridge.observation(frame(4,[],[takeoff('another-plane',other,4)]));return read(); // Queue disappearance and a new actor are not takeoff evidence.
        case 8:await bridge.observation(frame(5,[],[takeoff('another-plane',other,4),takeoff('survey-plane',deck,5)]));return read();
        default:return fauxAssistantMessage('Reported the observed takeoff.');
      }
    }));
    const done=new Promise<void>(ok=>{function finished(l:ChatLine){if(l.thread==='Theater'&&l.event==='agent_reply'){live.off('chat',finished);ok();}}live.on('chat',finished);});
    theater=await openTheater(live,dir,models,defaults,live.state.session!);await theater.send('Authorize the held group when ready.','deck-fixture');
    const cmd=await bridge.command();assert.equal(refused.length,3);assert.match(refused[0],/not on the current plot/);assert.match(refused[1],/Unknown launch_id/);assert.match(refused[2],/not ready/);
    assert.equal(cmd.source_snapshot_sequence,3);assert.equal(cmd.actor_id,deck);assert.equal(cmd.kind,7);assert.equal(cmd.setting_id,'launch-prepared-aircraft');assert.equal(cmd.setting_value,id);
    for(const key of ['aircraft_id','aircraft_count','loadout_id','target_task_id'])assert.equal(cmd[key],undefined);
    await bridge.receipt({session_id:link,scene_generation:1,actor_id:deck,command_id:cmd.command_id,simulation_s:3,stage:8,reason_code:'native_prepared_launch_authorized_not_airborne'});await done;
    assert.equal(refused.length,4);assert.match(refused[3],/already sent/);
    const logs=live.chat.filter(l=>l.thread==='Theater');const receipts=logs.filter(l=>l.text==='flight_deck'&&l.data?.requested.op==='authorize_launch');assert.equal(receipts.length,1);assert.equal(receipts[0].data?.native_receipt.reason_code,'native_prepared_launch_authorized_not_airborne');
    const reports=logs.filter(l=>l.text==='read_report').map(l=>l.data!.result);assert.deepEqual(reports[0].own_units[0].flight_deck.pending_groups.map((g:Row)=>[g.launch_id,g.phase,g.launch_allowed]),[[id,'ready',false]]);
    const peer={actor_id:'another-plane',deck_actor_id:other,sequence:4,simulation_s:4};
    assert.deepEqual(reports.map(r=>[r.snapshot_sequence,r.recent_observed_takeoffs]),[[1,[]],[3,[]],[4,[peer]],[5,[peer,{actor_id:'survey-plane',deck_actor_id:deck,sequence:5,simulation_s:5}]]]);
    t.diagnostic('Unready group: 0 commands. Ready group: 1 exact authorization at snapshot 3; duplicate refused. Peer takeoff at 4; requested deck + airborne aircraft observed at 5.');
  }finally{await theater?.close();live.close();bridge.socket.destroy();await rm(dir,{recursive:true,force:true});}
});

test('resumed session reconciles uncertain prepared-launch receipts from fresh deck state without auto-resending irreversible launches',{timeout:10000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-deck-resume-'));
  const matchId=randomUUID(),deck='survey-deck',launchId='deck-launch-survey';
  const profile={native_settings:[{code:'companion_match_id',known:true,value:matchId}]};
  const frame=(session_id:string,seq:number)=>({schema_version:1,session_id,scene_generation:1,objective_generation:1,execution_profile_id:'fixture-profile',
    simulation_s:seq,snapshot_sequence:seq,simulation_rate:1,contacts:[],own_units:[{actor_id:deck,kind:5,tactical_state:{
      native_actions:['launch_prepared_aircraft','launch_aircraft'],
      aircraft:[{aircraft_id:'utility',name:'Utility',count:2,max_launch_count:2,loadouts:[{loadout_id:'loadout-0',name:'Survey',available:true}]}],
      flight_deck:{pending_groups:[{launch_id:launchId,name:'Survey group',aircraft_id:'utility',count:1,loadout_id:'loadout-0',loadout_name:'Survey',phase:'ready',launch_allowed:false}]}}}]});
  let live1:LiveSession|undefined,live2:LiveSession|undefined,bridge1:Awaited<ReturnType<typeof fixtureBridge>>|undefined,bridge2:Awaited<ReturnType<typeof fixtureBridge>>|undefined;
  try{
    live1=new LiveSession(dir,dir);live1.playEnabled=true;
    bridge1=await fixtureBridge(live1,dir,profile);
    await bridge1.observation(frame('old-link',1));
    // Send both a prepared-launch authorization and an irreversible standby launch, then drop before receipts.
    const authPending=live1.launchPreparedAircraft(matchId,deck,launchId,'Theater','old-link');
    const standbyPending=live1.launchAircraft(matchId,deck,'utility','loadout-0',1,'Theater','old-link');
    const firstAuth=await bridge1.command();const firstStandby=await bridge1.command();
    assert.equal(firstAuth.setting_id,'launch-prepared-aircraft');assert.equal(firstStandby.setting_id,'launch-aircraft');
    await live1.close();bridge1.socket.destroy();
    assert.equal((await authPending).outcome,'unknown_after_disconnect');
    assert.equal((await standbyPending).outcome,'unknown_after_disconnect');
    assert.equal((await readdir(join(dir,'matches',matchId+'.pending'))).length,2);

    // Resume on a fresh session where native observations still show the group ready and awaiting authorization.
    live2=new LiveSession(dir,dir);live2.playEnabled=true;
    const rendezvous=fixtureRendezvous(dir),ticket2='c'.repeat(32);
    await fixtureReady(rendezvous,ticket2);await live2.scan();
    bridge2=await connectFixtureOffer(live2,rendezvous,ticket2,profile);
    await bridge2.observation(frame('new-link',2));
    // Prepared launch uncertainty is reconciled from fresh native state; irreversible standby launch stays unconfirmed.
    assert.deepEqual(live2.unconfirmedOrders().map(o=>o.setting_id),['launch-aircraft']);
    assert.deepEqual(await readdir(join(dir,'matches',matchId+'.pending')),[firstStandby.command_id]);
    // Nothing was resent automatically; an explicit new authorization succeeds.
    const retryPromise=live2.launchPreparedAircraft(matchId,deck,launchId,'Theater','new-link');
    const retryCmd=await bridge2.command();
    assert.equal(retryCmd.setting_id,'launch-prepared-aircraft');assert.equal(retryCmd.setting_value,launchId);assert.notEqual(retryCmd.command_id,firstAuth.command_id);
    await bridge2.receipt({session_id:'new-link',scene_generation:1,actor_id:deck,command_id:retryCmd.command_id,simulation_s:2,stage:8,reason_code:'native_prepared_launch_authorized_not_airborne'});
    assert.equal((await retryPromise).stage,8);
    await live2.close();await bridge2.assertNoMoreCommandsAfterClose();
  }finally{await live1?.close();await live2?.close();bridge1?.socket.destroy();bridge2?.socket.destroy();await rm(dir,{recursive:true,force:true});}
});

test('same-session deck receipt timeout stays blocked on the stale snapshot and unlocks after a fresh observation reconciles readiness',{timeout:10000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-deck-timeout-'));
  const live=new LiveSession(dir,dir);live.playEnabled=true;live.receiptTimeoutMs=50;
  const bridge=await fixtureBridge(live,dir);
  const deck='survey-deck',launchId='deck-launch-survey',link='timeout-link';
  const frame=(seq:number)=>({schema_version:1,session_id:link,scene_generation:1,objective_generation:1,execution_profile_id:'fixture-profile',
    simulation_s:seq,snapshot_sequence:seq,simulation_rate:1,contacts:[],own_units:[{actor_id:deck,kind:5,tactical_state:{
      native_actions:['launch_prepared_aircraft'],
      flight_deck:{pending_groups:[{launch_id:launchId,name:'Survey group',aircraft_id:'utility',count:1,loadout_id:'loadout-0',loadout_name:'Survey',phase:'ready',launch_allowed:false}]}}}]});
  try{
    await bridge.observation(frame(1));
    const session=live.state.session!;
    const timedOut=live.launchPreparedAircraft(session,deck,launchId,'Theater',link);
    const first=await bridge.command();assert.equal(first.setting_id,'launch-prepared-aircraft');
    assert.equal((await timedOut).outcome,'unknown');
    // Still on the same snapshot (seq 1): duplicate remains refused until a fresh observation arrives.
    await assert.rejects(()=>live.launchPreparedAircraft(session,deck,launchId,'Theater',link),/already sent/);
    // Fresh observation (seq 2) still reports ready & launch_allowed: false -> reconciles timeout and allows explicit retry.
    await bridge.observation(frame(2));
    assert.deepEqual(live.unconfirmedOrders(),[]);
    const retry=live.launchPreparedAircraft(session,deck,launchId,'Theater',link);
    const second=await bridge.command();
    assert.equal(second.setting_id,'launch-prepared-aircraft');assert.equal(second.source_snapshot_sequence,2);
    await bridge.receipt({session_id:link,scene_generation:1,actor_id:deck,command_id:second.command_id,simulation_s:2,stage:8,reason_code:'native_prepared_launch_authorized_not_airborne'});
    assert.equal((await retry).stage,8);
    await live.close();await bridge.assertNoMoreCommandsAfterClose();
  }finally{await live.close();bridge.socket.destroy();await rm(dir,{recursive:true,force:true});}
});
