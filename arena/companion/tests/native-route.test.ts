import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createModels} from '@earendil-works/pi-ai/models';
import {fauxProvider,fauxToolCall,fauxAssistantMessage} from '@earendil-works/pi-ai/providers/faux';
import {fixtureBridge} from './fixture-bridge.ts';
import {LiveSession} from '../host/live.ts';
import {openTheater,type ChatLine} from '../host/theater.ts';
import {defaults} from './fixture-settings.ts';
import {MissionEvents} from '../host/mission-events.ts';
import {routeCommand,validatePlanInput,plannedRouteLegs} from '../host/native-route.ts';
import type {Row} from '../shared/replay.ts';

test('plan replaces an existing commander route immediately by default, or keeps the active leg when requested',()=>{
  const point={latitude_deg:4,longitude_deg:5},owned={actor_id:'A',owned_tasks:[{kind:1,task_id:'route-3'}]},idle={actor_id:'A',owned_tasks:[]};
  assert.deepEqual(routeCommand({own_units:[owned]},{actor_id:'A',legs:[{point}]}),
    {kind:1,navigation_policy:1,target_task_id:'route-3',replace_active_leg:true,route_legs:[{point}]});
  assert.deepEqual(routeCommand({own_units:[owned]},{actor_id:'A',keep_active_leg:true,legs:[{point}]}),
    {kind:1,navigation_policy:1,target_task_id:'route-3',route_legs:[{point}]});
  assert.deepEqual(routeCommand({own_units:[owned]},{actor_id:'A',keep_active_leg:true,legs:[]}),
    {kind:1,navigation_policy:1,target_task_id:'route-3',route_legs:[]});
  assert.deepEqual(routeCommand({own_units:[idle]},{actor_id:'A',legs:[{point}]}),
    {kind:1,navigation_policy:1,route_legs:[{point}]});
  assert.throws(()=>routeCommand({own_units:[idle]},{actor_id:'A',keep_active_leg:true,legs:[{point}]}),/no active commander route/);
});

test('formation inspection reads current geometry without sending an order or advancing the report cursor',{timeout:8000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-formation-')),live=new LiveSession(dir,dir);
  const bridge=await fixtureBridge(live,dir);let commander:Awaited<ReturnType<typeof openTheater>>|undefined;
  t.after(async()=>{await commander?.close();live.close();bridge.socket.destroy();await rm(dir,{recursive:true,force:true});});
  const station={bearing_deg:180,distance_nmi:4,bearing_frame:'chart'};
  const frame=(seq:number,distance_nmi:number)=>({session_id:'link',scene_generation:1,execution_profile_id:'fixture-profile',
    snapshot_sequence:seq,simulation_s:seq,simulation_rate:1,contacts:[],own_units:['leader','wing'].map((actor_id,i)=>({actor_id,kind:1,
      formation_control:i?3:2,tactical_state:{formation_id:'group',formation_leader_id:'leader',following_formation:i===1},
      formation_details:i?{station:{...station,distance_nmi},can_change_station:true}:{pattern:'line_astern',spacing_nmi:.5}}))});
  await bridge.observation(frame(1,2));live.playEnabled=true;
  const models=createModels(),fake=fauxProvider({models:[{id:defaults.theater.model,reasoning:true}]});models.setProvider(fake.provider);
  const call=(name:string,args:Row)=>fauxAssistantMessage(fauxToolCall(name,args),{stopReason:'toolUse'});
  fake.setResponses([
    ()=>call('read_changes',{}),
    async()=>{await bridge.observation(frame(2,3));return call('formation',{actor_id:'wing',action:{op:'inspect'}});},
    ()=>call('read_changes',{since:1}),
    ()=>call('formation',{actor_id:'wing',action:{op:'change_station',station}}),
    async()=>{await bridge.observation(frame(3,4));return call('formation',{actor_id:'leader',action:{op:'inspect'}});},
    fauxAssistantMessage('Station inspected.'),
  ]);
  const done=new Promise<void>(ok=>{function finished(l:ChatLine){if(l.event==='agent_reply'){live.off('chat',finished);ok();}}live.on('chat',finished);});
  commander=await openTheater(live,dir,models,defaults,live.state.session!);await commander.send('Inspect and adjust station.','formation-fixture');
  const cmd=await bridge.command();
  assert.deepEqual([cmd.setting_id,cmd.actor_id,cmd.formation_roster,cmd.formation_station,cmd.source_snapshot_sequence],
    ['formation-station','wing',['leader','wing'],station,2]);
  await bridge.receipt({...cmd,stage:8,reason_code:'native_setting_order_returned_check_observation'});await done;
  const reports=live.chat.filter(l=>l.text==='read_changes').map(l=>l.data?.result);
  assert.equal(reports[0].battlefield_baseline.state.units.wing.formation_details,undefined);
  assert.equal(reports[0].battlefield_baseline.state.units.wing.formation.station,undefined);
  assert.equal(reports[1].battlefield_delta.base_snapshot_sequence,1);
  assert.deepEqual(reports[1].battlefield_delta.state_changes,{});
  const inspections=live.chat.filter(l=>l.text==='formation'&&l.data?.requested.op==='inspect').map(l=>l.data!.result);
  assert.equal(inspections[0].snapshot_sequence,2);assert.equal(inspections[0].member.station.distance_nmi,3);
  assert.equal(inspections[1].pattern,'line_astern');assert.deepEqual(inspections[1].members[1].station,station);
});

test('intact formation receives native waypoint plans and separate immediate actions',{timeout:8000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-native-route-')),live=new LiveSession(dir,dir);
  const bridge=await fixtureBridge(live,dir);
  const members=['leader','wing'],point={latitude_deg:4,longitude_deg:5},area={latitude_deg:4,longitude_deg:6};
  const unit=(actor_id:string,index:number)=>({actor_id,kind:1,formation_control:index===0?2:3,navigation:{availability:2},maximum_waypoints:1,speed:{availability:index===0?2:1},
    resolved_auto_engagement:{auto_attack_surface:false},
    tactical_state:{formation_id:'formation-1',formation_leader_id:'leader',following_formation:false,
      native_actions:['set_doctrine','return_to_station','cease_fire',...(index===0?['formation_cease_fire']:[])]},
    surface_weapons:{known:true,remaining_request_budget:4,entries:[{weapon_id:'weapon-1',available_rounds:4,accepts_point:true}]}});
  const snapshot={session_id:'link',scene_generation:1,execution_profile_id:'fixture-profile',snapshot_sequence:1,simulation_s:12,simulation_rate:1,contacts:[],own_units:members.map(unit)};
  await bridge.observation(snapshot);
  const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(p=>({id:p.model,reasoning:true}))});models.setProvider(fake.provider);
  const tool=(name:string,args:Parameters<typeof fauxToolCall>[1])=>fauxAssistantMessage(fauxToolCall(name,args),{stopReason:'toolUse'});
  const roleInputs=new Map<string,{instructions:string;tools:string[]}>();
  let theaterCalls=0,taskCalls=-1,partialRejected=false,followerCeaseFireRejected=false,landReceipt:Row|undefined,attackError='';
  fake.setResponses(Array.from({length:16},()=> (context,_,__,model)=>{
    if(!roleInputs.has(model.id)){
      const system=context.messages.filter(m=>m.role==='system');
      roleInputs.set(model.id,{instructions:JSON.stringify(system.map(m=>m.sections)),tools:system.flatMap(m=>m.toolsAdded?.map(t=>t.name)??[])});
    }
    const last=context.messages.at(-1);
    if(model.id===defaults.theater.model){
      switch(theaterCalls++){
        case 0:return tool('assign_task_group',{name:'Surface',actors:['leader'],order:'Clear the bay.'});
        case 1:partialRejected=last?.role==='toolResult'&&last.isError;return tool('assign_task_group',{name:'Surface',actors:members,order:'Clear the bay.'});
        default:return fauxAssistantMessage('Delegated.');
      }
    }
    switch(taskCalls++){
      case -1:return tool('plan',{actor_id:'leader',legs:[{point,attack:{weapon_id:'weapon-1',rounds:2}}]});
      case 0:
        if(last?.role==='toolResult'&&last.isError)attackError=last.content.find(c=>c.type==='text')?.text??'';
        return tool('plan',{actor_id:'leader',legs:[{point,surface_radar:true},{point,attack:{target:area,weapon_id:'weapon-1',rounds:2}},{point:area}]});
       case 1:{
         const text=last?.role==='toolResult'?last.content.find(c=>c.type==='text'):undefined;
         if(text)landReceipt=JSON.parse(text.text).native_receipt;
         return tool('plan',{actor_id:'leader',legs:[{point},{point:area}]});
       }
       case 2:return tool('act',{actor_id:'wing',action:{op:'set_doctrine',value:'free_air'}});
       case 3:return tool('act',{actor_id:'wing',action:{op:'return_to_station'}});
       case 4:return tool('formation',{actor_id:'leader',action:{op:'set_control_mode',mode:'synchronized'}});
       case 5:return tool('act',{actor_id:'leader',action:{op:'release_route'}});
       case 6:return tool('act',{actor_id:'wing',action:{op:'formation_cease_fire'}});
       case 7:followerCeaseFireRejected=last?.role==='toolResult'&&last.isError;return tool('act',{actor_id:'wing',action:{op:'cease_fire'}});
       case 8:return tool('act',{actor_id:'leader',action:{op:'formation_cease_fire'}});
       case 9:return tool('read_report',{});
      default:return fauxAssistantMessage('Executing the plan.');
    }
  }));
  const commander=await openTheater(live,dir,models,defaults,live.state.session!);
  try{
    const done=new Promise<void>(ok=>{const listener=(r:ChatLine)=>{if(r.event==='agent_reply'&&r.thread==='Surface'){live.off('chat',listener);ok();}};live.on('chat',listener);});
    live.playEnabled=true;
    const session=live.state.session!;
    const defaulted=routeCommand(snapshot,{actor_id:'leader',legs:[{point}]},members);
    assert.equal(defaulted.movement_scope,1);
    const mismatch={...defaulted,movement_scope:undefined};
    await assert.rejects(live.issueMovement(session,'leader','Theater','link','scope-check',mismatch),/requires movement_scope: formation/);
    await assert.rejects(live.setUnitSpeed(session,'leader',12,'Theater','link','unit'),/requires movement_scope: formation/);
    await commander.send('Assign the formation.','fixture');
    const nextCommand=()=>Promise.race([bridge.command(),new Promise<never>((_,fail)=>{
      const timer=setTimeout(()=>fail(Error(`No command: ${JSON.stringify(live.chat.map(x=>[x.thread,x.event,x.text.slice(0,55)]))}`)),2000);timer.unref();
    })]);
    const route=await nextCommand();assert.equal(partialRejected,true);assert.deepEqual(route.formation_roster,members);
    assert.match(attackError,/target.*missing|attack\/target/);
    assert.deepEqual(route.route_legs,[{point,surface_radar:true},{point,attack:{point:area,weapon_id:'weapon-1',rounds:2}},{point:area}]);
    const intersection={leg_number:3,point:{latitude_deg:4,longitude_deg:5.5}};
    await bridge.receipt({...route,stage:10,reason_code:'native_route_crosses_land',route_land_intersection:intersection});
    const detour=await nextCommand();
    assert.equal(landReceipt?.status,'rejected');assert.equal(landReceipt?.reason,'native_route_crosses_land');
    assert.deepEqual(landReceipt?.route_land_intersection,intersection);
    await bridge.receipt({...detour,stage:3,task_id:'route-1',reason_code:'native_route_queued'});
    const action=await nextCommand();assert.equal(action.actor_id,'wing');assert.equal(action.setting_id,'set-doctrine');assert.equal(action.setting_value,'free_air');assert.equal(action.route_legs,undefined);
    await bridge.receipt({...action,stage:8,reason_code:'native_setting_order_returned_check_observation'});
    const station=await nextCommand();assert.equal(station.actor_id,'wing');assert.equal(station.setting_id,'return-to-station');
    await bridge.receipt({...station,stage:8,reason_code:'native_station_ordered_not_on_station'});
    const mode=await nextCommand();assert.equal(mode.setting_id,'formation-mode');assert.deepEqual(mode.formation_roster,members);
    await bridge.observation({...snapshot,snapshot_sequence:2,simulation_s:13,own_units:snapshot.own_units.map(u=>u.actor_id==='leader'?
      {...u,owned_tasks_known:true,cancel_own_task:{availability:2},owned_tasks:[{kind:1,task_id:'route-1'}]}:u)});
    await bridge.receipt({...mode,stage:8,reason_code:'native_setting_order_returned_check_observation'});
    const release=await nextCommand();assert.equal(release.kind,3);assert.equal(release.target_task_id,'route-1');
    await bridge.receipt({...release,stage:9,task_id:'route-1',reason_code:'exact_native_route_absence_confirmed'});
    const cease=await nextCommand();assert.equal(followerCeaseFireRejected,true);assert.equal(cease.setting_id,'cease-fire');
    assert.equal(cease.actor_id,'wing');assert.equal(cease.formation_roster,undefined);
    await bridge.receipt({...cease,stage:8,reason_code:'native_cease_fire_order_returned_check_observation'});
    const formationCease=await nextCommand();assert.equal(formationCease.setting_id,'formation-cease-fire');
    assert.equal(formationCease.actor_id,'leader');assert.deepEqual(formationCease.formation_roster,members);
    await bridge.receipt({...formationCease,stage:8,reason_code:'native_cease_fire_order_returned_check_observation'});await done;
    for(const {tools} of roleInputs.values()){
      assert.ok(tools.includes('plan')&&tools.includes('act'));
      assert.ok(!tools.includes('plan_waypoints')&&!tools.includes('take_action'));
    }
    const theaterInstructions=roleInputs.get(defaults.theater.model)!.instructions,taskInstructions=roleInputs.get(defaults.fleet.model)!.instructions;
    assert.match(taskInstructions,/with plan\..*queue the approach, target-bound attack leg, and exit together.*Use act for immediate orders\./);
    assert.doesNotMatch(theaterInstructions,/queue the approach, target-bound attack leg, and exit together/);
    const reported=live.chat.find(r=>r.thread==='Surface'&&r.text==='read_report')?.data?.result.own_units;
    assert.ok(reported?.[0].available_actions.includes('plan'));
    assert.deepEqual(reported?.map((u:Row)=>u.available_actions.filter((op:string)=>op.endsWith('cease_fire'))),[['cease_fire','formation_cease_fire'],['cease_fire']]);
    assert.equal(live.chat.filter(r=>r.event==='agent_prompt'&&r.thread==='Surface').length,1);
  }finally{await commander.close();live.close();bridge.socket.destroy();await rm(dir,{force:true,recursive:true});}
});

test('refuel uses current receiver order availability, not equipment fit',{timeout:8000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-refuel-')),live=new LiveSession(dir,dir);
  const bridge=await fixtureBridge(live,dir);
  let commander:Awaited<ReturnType<typeof openTheater>>|undefined;
  try{
    const link='link',receiver='receiver',tanker='tanker';
    const frame=(seq:number,bingo:boolean)=>({session_id:link,scene_generation:1,execution_profile_id:'fixture-profile',snapshot_sequence:seq,simulation_s:seq,
      simulation_rate:1,contacts:[],own_units:[{actor_id:receiver,kind:3,tactical_state:{can_receive_fuel:true,
        activity:bingo?'BingoFuel':'Loitering',native_actions:bingo?[]:['refuel']}},{actor_id:tanker,kind:3,tactical_state:{can_tanker:true}}]});
    await bridge.observation(frame(1,false));live.playEnabled=true;
    const models=createModels(),fake=fauxProvider({models:[{id:defaults.theater.model,reasoning:true}]});models.setProvider(fake.provider);
    const call=(name:string,args:Row)=>fauxAssistantMessage(fauxToolCall(name,args),{stopReason:'toolUse'});
    const refuel=()=>call('act',{actor_id:receiver,action:{op:'refuel',tanker_id:tanker}});
    let refused:unknown;
    fake.setResponses([
      ()=>call('read_report',{}),
      refuel,
      async()=>{await bridge.observation(frame(2,true));return refuel();},
      context=>{const last=context.messages.at(-1);refused=last?.role==='toolResult'&&last.isError?last.content:undefined;return call('read_report',{});},
      ()=>fauxAssistantMessage('Recovery in progress.'),
    ]);
    const done=new Promise<void>(ok=>{function finished(l:ChatLine){if(l.event==='agent_reply'&&l.thread==='Theater'){live.off('chat',finished);ok();}}live.on('chat',finished);});
    commander=await openTheater(live,dir,models,defaults,live.state.session!);await commander.send('Check refueling.','fixture');
    const cmd=await bridge.command();assert.equal(cmd.setting_id,'refuel-aircraft');assert.equal(cmd.target_actor_id,tanker);assert.equal(cmd.source_snapshot_sequence,1);
    await bridge.receipt({...cmd,stage:8,reason_code:'native_setting_order_returned_check_observation'});await done;
    assert.match(JSON.stringify(refused)??'',/Receiver cannot currently accept a refuel order/);
    const reports=live.chat.filter(l=>l.text==='read_report').map(l=>l.data!.result.own_units[0]);
    assert.deepEqual(reports.map(u=>[u.can_receive_fuel,u.available_actions.includes('refuel')]),[[true,true],[true,false]]);
    assert.equal(live.chat.filter(l=>l.text==='act'&&l.data?.requested.op==='refuel').length,1);
  }finally{await commander?.close();live.close();bridge.socket.destroy();await rm(dir,{recursive:true,force:true});}
});

test('plain arrivals batch, while waypoint actions and route interruptions wake the owner',()=>{
  const events=new MissionEvents();const snapshot={session_id:'link',scene_generation:1,simulation_s:1,contacts:[],own_units:[{actor_id:'leader'}]};
  events.observe(snapshot,true);const before=events.cursor;
  const step={sequence:1,kind:'waypoint_arrived',actor_id:'leader',task_id:'route-1',simulation_s:2};
  events.observe({...snapshot,simulation_s:2,battlefield_events:[step]},true);
  assert.deepEqual(events.pending(before,()=>true,false),{immediate:[],deferred:[step]});
  const sensor={...step,sequence:2,simulation_s:3,waypoint_actions:['surface_radar','posture']};
  const attack={...step,kind:'attack_waypoint_triggered',sequence:3,simulation_s:3};
  events.observe({...snapshot,simulation_s:3,battlefield_events:[step,sensor,attack]},true);
  assert.deepEqual(events.pending(before,id=>id==='leader',false),{immediate:[sensor,attack],deferred:[step]});
  assert.deepEqual(events.since(before,()=>false,false),[]);
  events.routeOutcome({stage:7,actor_id:'leader',task_id:'route-1',reason_code:'native_route_interrupted_exact_tasks_released'},4);
  assert.deepEqual(events.since(before,()=>true,false).map((e:Row)=>e.kind),['waypoint_arrived','attack_waypoint_triggered','native_route_interrupted']);
  const contact={track_id:'target',location_kind:1,position_estimate:{latitude_deg:4,longitude_deg:5},details:{track_state:1}};
  events.observe({...snapshot,simulation_s:5,contacts:[contact]},true);const prior=events.cursor;
  events.observe({...snapshot,simulation_s:6,contacts:[{...contact,details:{track_state:2}}]},true);
  assert.deepEqual(events.since(prior,()=>true,false,new Set(['target'])).map(e=>e.kind),['target_fix_lost']);
  assert.deepEqual(events.since(prior,()=>true,false,new Set(['another-target'])),[]);
});

test('destruction wakes only commanders with exact active target references, including the prior snapshot',()=>{
  const events=new MissionEvents();const snapshot={session_id:'link',scene_generation:1,simulation_s:1,contacts:[],own_units:[
    {actor_id:'leader',native_route:[{attack:{track_id:'track-1'}}]},
    {actor_id:'escort',native_engagements:[{track_id:'track-2'}]},
    {actor_id:'scout',tactical_state:{activity_target_track_id:'track-3'}}]};
  events.observe(snapshot,true);
  const eventsAt2=['track-1','track-2','track-3','track-4'].map((track_id,i)=>({kind:'contact_destroyed',track_id,sequence:i+1,simulation_s:2}));
  events.observe({...snapshot,simulation_s:2,own_units:snapshot.own_units.map(u=>({actor_id:u.actor_id})),battlefield_events:eventsAt2},true);
  for(const [actor,track] of [['leader','track-1'],['escort','track-2'],['scout','track-3']]){
    const {immediate,deferred}=events.pending(0,id=>id===actor,false);
    assert.deepEqual(immediate.map(e=>e.track_id),[track]);
    assert.deepEqual(deferred.map(e=>e.track_id),eventsAt2.filter(e=>e.track_id!==track).map(e=>e.track_id));
  }
  assert.deepEqual(events.pending(0,()=>false,true),{immediate:[],deferred:eventsAt2});
});

test('routine sonobuoy drop triggers stay deferred while weapon attack triggers still wake immediately',()=>{
  const events=new MissionEvents();
  const drop={latitude_deg:16.0,longitude_deg:141.5},strike={latitude_deg:16.2,longitude_deg:140.8};
  const helo={actor_id:'helo',kind:4,owned_tasks:[{kind:1,task_id:'route-1'}],
    surface_weapons:{known:true,entries:[{weapon_id:'buoy-1',weapon_type:'Sonobuoy',available_rounds:10},{weapon_id:'torp-1',weapon_type:'Torpedo',available_rounds:2}]},
    native_route:[{point:drop,attack:{point:drop,weapon_id:'buoy-1',rounds:1}},{point:strike,attack:{track_id:'track-1',weapon_id:'torp-1',rounds:1}}]};
  const base={session_id:'link',scene_generation:1,simulation_s:1,contacts:[],own_units:[helo]};
  events.setOwners({helo:'ASW'});events.observe(base,true);
  const c0=events.cursor;
  const buoyDrop={sequence:1,kind:'attack_waypoint_triggered',actor_id:'helo',task_id:'route-1',simulation_s:10,waypoint:drop,waypoint_actions:['sonobuoy_drop']};
  events.observe({...base,simulation_s:10,own_units:[{...helo,native_route:helo.native_route.slice(1)}],battlefield_events:[buoyDrop]},true);
  assert.deepEqual(events.pending(c0,id=>id==='helo',false,undefined,'ASW'),{immediate:[],deferred:[buoyDrop]},
    'sonobuoy drop attack_waypoint_triggered is deferred');
  const c1=events.cursor;
  const torpDrop={sequence:2,kind:'attack_waypoint_triggered',actor_id:'helo',task_id:'route-1',simulation_s:20,waypoint:strike};
  events.observe({...base,simulation_s:20,own_units:[{...helo,native_route:[]}],battlefield_events:[torpDrop]},true);
  assert.deepEqual(events.pending(c1,id=>id==='helo',false,undefined,'ASW'),{immediate:[torpDrop],deferred:[]},
    'torpedo attack_waypoint_triggered wakes immediately');
  // A sonobuoy leg with explicit waypoint_actions (e.g. radar/posture change) still wakes.
  const c2=events.cursor;
  const withAction={...buoyDrop,sequence:3,simulation_s:30,waypoint_actions:['sonobuoy_drop','surface_radar']};
  const revised={...torpDrop,waypoint:drop,sequence:4,simulation_s:30};
  events.observe({...base,simulation_s:25,own_units:[helo],battlefield_events:[]},true);
  events.observe({...base,simulation_s:30,own_units:[{...helo,native_route:[]}],battlefield_events:[withAction,revised]},true);
  assert.deepEqual(events.pending(c2,id=>id==='helo',false,undefined,'ASW').immediate,[withAction,revised],
    'a reused route ID and point do not identify a trigger as a buoy drop');
});

test('wake_on_arrival strips from wire legs, rejects loops, wakes in leg order on revisited points, and preserves active leg on keep_active_leg',()=>{
  const p1={latitude_deg:10,longitude_deg:20},p2={latitude_deg:11,longitude_deg:21},p3={latitude_deg:12,longitude_deg:22};
  const unit={actor_id:'strike-1',kind:3,owned_tasks:[{kind:1,task_id:'route-7'}],native_route:[{point:p1},{point:p2}]};
  const snap={session_id:'link',scene_generation:1,simulation_s:1,contacts:[],own_units:[unit]};

  // Validation rejects wake_on_arrival on looping patrols.
  assert.throws(()=>validatePlanInput({actor_id:'strike-1',loop:true,legs:[{point:p1,wake_on_arrival:true},{point:p2}]}),/wake_on_arrival/);

  // Wire body omits wake_on_arrival while plannedRouteLegs resolves ordered wake flags.
  const plan={actor_id:'strike-1',legs:[{point:p1},{point:p2},{point:p1,wake_on_arrival:true},{point:p3}]};
  validatePlanInput(plan);
  const wire=routeCommand(snap,plan);
  assert.deepEqual(wire.route_legs,[{point:p1},{point:p2},{point:p1},{point:p3}],'wire payload must not include wake_on_arrival');
  const legs=plannedRouteLegs(snap,plan);
  assert.deepEqual(legs,[{point:p1,wake:false},{point:p2,wake:false},{point:p1,wake:true},{point:p3,wake:false}]);

  const events=new MissionEvents();
  events.setOwners({'strike-1':'Strike'});
  events.observe(snap,true);
  events.setWaypointWakes('strike-1',legs,false,'route-7');

  // Out-and-back route: first arrival at unmarked leg 1 (p1) stays deferred; second visit at marked leg 3 (p1) wakes!
  const c0=events.cursor;
  const arr1={sequence:1,kind:'waypoint_arrived',actor_id:'strike-1',task_id:'route-7',simulation_s:10,waypoint:p1};
  events.observe({...snap,simulation_s:10,battlefield_events:[arr1]},true);
  assert.deepEqual(events.pending(c0,id=>id==='strike-1',false,undefined,'Strike'),{immediate:[],deferred:[arr1]},
    'unmarked first visit to revisited coordinate stays deferred');

  const c1=events.cursor;
  const arr2={sequence:2,kind:'waypoint_arrived',actor_id:'strike-1',task_id:'route-7',simulation_s:20,waypoint:p2};
  events.observe({...snap,simulation_s:20,battlefield_events:[arr2]},true);
  assert.deepEqual(events.pending(c1,id=>id==='strike-1',false,undefined,'Strike'),{immediate:[],deferred:[arr2]});

  // Revising future legs with keep_active_leg keeps leg 3 (now active leg 0, marked wake: true) and appends p3 (wake: true).
  events.setWaypointWakes('strike-1',[{point:p3,wake:true}],true,'route-7');

  const c2=events.cursor;
  const arr3={sequence:3,kind:'waypoint_arrived',actor_id:'strike-1',task_id:'route-7',simulation_s:30,waypoint:p1};
  events.observe({...snap,simulation_s:30,battlefield_events:[arr3]},true);
  assert.deepEqual(events.pending(c2,id=>id==='strike-1',false,undefined,'Strike'),{
    immediate:[{...arr3,wake_on_arrival:true}],deferred:[],
  });

  // Clearing wakes (e.g., release_route / RTB) stops p3 from waking.
  events.clearWaypointWakes('strike-1');
  const c3=events.cursor;
  const arr4={sequence:4,kind:'waypoint_arrived',actor_id:'strike-1',task_id:'route-7',simulation_s:40,waypoint:p3};
  events.observe({...snap,simulation_s:40,battlefield_events:[arr4]},true);
  assert.deepEqual(events.pending(c3,id=>id==='strike-1',false,undefined,'Strike'),{immediate:[],deferred:[arr4]});
});
