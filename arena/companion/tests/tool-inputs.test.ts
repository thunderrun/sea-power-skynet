import assert from 'node:assert/strict';
import test from 'node:test';
import {compile,union,type Schema} from '@earendil-works/pi-schema';
import {actToolArgs,markContactToolArgs,playerReport,validateActInput} from '../host/theater.ts';
import {flightDeckToolArgs,validateFlightDeckInput,checkStandbySelection,deckReport} from '../host/deck.ts';
import {storeCommand,weaponActions} from '../host/native-orders.ts';
import {snorkelReport} from '../host/platform-switches.ts';
import {movementActions,nativeWaypointOptions,routeCommand,validatePlanInput,waypointToolArgs} from '../host/native-route.ts';
import {formationToolArgs,validateFormationInput} from '../host/formation.ts';
import {referenceToolArgs,validateReferenceInput} from '../host/reference.ts';
import {reportToolArgs,reportChangesArgs,validateReportInput} from '../host/report-reads.ts';
import {MissionEvents} from '../host/mission-events.ts';
import {LiveSession} from '../host/live.ts';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fixtureBridge} from './fixture-bridge.ts';

const unit={actor_id:'A'},point={latitude_deg:3,longitude_deg:5};

function check<T>(schema:Schema<T>,accepted:unknown[],rejected:(unknown|[unknown,RegExp])[],validate?:(value:T)=>void){
  const validator=compile(schema,{coerce:true}); // Same coercion used at the live tool boundary.
  for(const args of accepted){
    const parsed=validator.parse(args);
    assert.ok(parsed.ok,`Expected valid: ${JSON.stringify(args)}`);
    if(validate)assert.doesNotThrow(()=>validate(parsed.value),`Expected validator pass: ${JSON.stringify(args)}`);
  }
  for(const entry of rejected){
    const [args,pattern]=Array.isArray(entry)?entry:[entry,undefined];
    const parsed=validator.parse(args);
    let message:string|undefined;
    if(!parsed.ok){
      message=parsed.errors.map(e=>`${e.path||'root'}: ${e.message}`).join('; ');
    }else if(validate){
      try{validate(parsed.value);}catch(error){message=error instanceof Error?error.message:String(error);}
    }
    assert.ok(message!==undefined,`Expected rejection: ${JSON.stringify(args)}`);
    assert.ok(!message.includes('must not match the schema in not'),`Opaque validation error for ${JSON.stringify(args)}: ${message}`);
    if(pattern)assert.match(message,pattern,`Unexpected error for ${JSON.stringify(args)}`);
  }
}

test('whole-string grammar decoders can emit complete reported IDs and multiword names',()=>{
  // Model a decoder that treats JSON Schema pattern as a whole-string grammar.
  const grammar=<T>(schema:Schema<T>):Schema<T>=>JSON.parse(JSON.stringify(schema),(key,v)=>key==='pattern'?`^(?:${v})$`:v);
  const plan={actor_id:'actor-19',legs:[{point,attack:{target:{track_id:'track-12'},weapon_id:'weapon-1'}}]};
  check(grammar(waypointToolArgs),[plan],[{...plan,actor_id:' '},{...plan,actor_id:'x'.repeat(129)}]);
  check(grammar(reportToolArgs),[{actor_ids:['actor-19','actor-20']},{page_token:'page-123'}],[{page_token:'x'.repeat(65)}]);
  check(grammar(flightDeckToolArgs),[{actor_id:'actor-1',action:{op:'authorize_launch',launch_id:'launch-21'}}],[]);
  check(grammar(referenceToolArgs),[{query:'Survey aircraft'}],[{query:'  '}],validateReferenceInput);
});

test('plan validates routes and movementActions validates immediate movement orders cleanly',()=>{
  check(waypointToolArgs,[
    {...unit,legs:[{point}]},
    {...unit,keep_active_leg:true,legs:[]},
    {...unit,keep_active_leg:true,legs:[{point}]},
    {...unit,loop:true,legs:[{point},{point}]},
    {...unit,legs:[{point,altitude_ft:1000,finish:'refuel',tanker_id:'B'}]},
    {...unit,legs:[{point,vertical:'above_layer'}]},
    {...unit,legs:[{point,attack:{target:{track_id:'track-1'},weapon_id:'store',rounds:1,salvo:'total'}}]},
    {...unit,legs:[{point,attack:{target:{track_id:'track-1'},weapon_id:'store'}}]},
    {...unit,legs:[{point,attack:{target:point,weapon_id:'store'}}]},
    {...unit,legs:[{point,towed_sonar:true,towed_duration_s:300}]},
    {...unit,legs:[{sonobuoy_line:{start:point,end:point,weapon_id:'buoy',spacing_nmi:4}}]},
  ],[
    [unit,/legs/],
    [{...unit,legs:[]},/Provide at least one leg/],
    [{...unit,edit:{leg_id:'leg-1',placement:'after'},legs:[{point}]},/edit: unknown field/],
    [{...unit,op:'return_to_base'},/op: unknown field/],
    [{...unit,loop:true,legs:[{point}]},/at least two navigation legs/],
    [{...unit,loop:true,legs:[{point,finish:'return_to_base'},{point}]},/loop: true only allows navigation legs/],
    [{...unit,legs:[{point,altitude_ft:1000,vertical:'shallow'}]},/at most one of altitude_ft/],
    [{...unit,legs:[{point,depth_ft:300}]},/depth_ft: unknown field/],
    [{...unit,legs:[{point,vertical:'high'}]},/expected one of/],
    [{...unit,legs:[{speed:'half'}]},/point|sonobuoy_line/],
    [{...unit,legs:[{relative:{reference_actor_id:'B',bearing_deg:20,distance_nmi:3,rotate_with_reference:false,hold_station:true}}]},/relative/],
    [{...unit,legs:[{point,finish:'return_to_station'}]},/finish.*expected one of \["return_to_base","refuel"\]/],
    [{...unit,legs:[{sonobuoy_line:{start:point,end:point,weapon_id:'buoy',spacing_nmi:6}}]},/spacing_nmi.*expected one of \[1,2,4,5,8,10\]/],
    [{...unit,legs:[{point,finish:'refuel'}]},/finish: refuel requires tanker_id/],
    [{...unit,legs:[{point,tanker_id:'B'}]},/tanker_id is only allowed when finish is refuel/],
    [{...unit,legs:[{point,attack:{target:{track_id:'track-1'},weapon_id:'store',rounds:1.5}}]},/multiple of 1/],
    [{...unit,legs:[{point,attack:{target:{track_id:'track-1'},weapon_id:'store',rounds:1,salvo:'per_target'}}]},/expected one of/],
    [{...unit,legs:[{point,attack:{area:point,radius_nmi:5}}]},/attack\/area: unknown field/],
    [{...unit,legs:[{point,attack:{weapon_id:'store',rounds:1}}]},/attack\/target: missing/],
    [{...unit,legs:[{point,towed_duration_s:60}]},/towed_duration_s requires towed_sonar: true/],
    [{...unit,legs:[{point,visual_track_id:'track-1'}]},/visual_track_id: unknown field/],
    [{...unit,link_id:'link',legs:[{point}]},/link_id: unknown field/],
    [{...unit,movement_scope:'formation',legs:[{point}]},/movement_scope: unknown field/],
  ],validatePlanInput);
  check(union(movementActions),[
    {op:'return_to_base'},
    {op:'return_to_base',base_actor_id:'carrier-2'},
    {op:'return_to_station'},
    {op:'cancel_rtb'},
    {op:'refuel',tanker_id:'B'},
    {op:'release_route'},
  ],[
    [{op:'refuel'},/tanker_id/],
    [{op:'release_route',route_id:'route-1'},/route_id: unknown field/],
    [{op:'return_to_base',movement_scope:'formation'},/unknown field/],
  ]);
  check(actToolArgs,[
    {...unit,action:{op:'silent_running',state:'on'}},
    {...unit,action:{op:'cease_fire'}},
    {...unit,action:{op:'formation_cease_fire'}},
    {...unit,action:{op:'jam',target:{track_id:'track-1'}}},
    {...unit,action:{op:'jam',target:point}},
    {...unit,action:{op:'set_vertical_preset',preset_id:'height-1'}},
    {...unit,action:{op:'set_unit_speed',speed_knots:12}},
    {...unit,action:{op:'release_engagement'}},
    {...unit,action:{op:'engage',target:{track_id:'track-1'},weapon_id:'weapon-1'}},
    {...unit,action:{op:'engage',target:point,weapon_id:'weapon-1'}},
    {actor_ids:['A','B'],action:{op:'set_doctrine',value:'hold'}},
  ],[
    [{action:{op:'set_doctrine',value:'hold'}},/Provide actor_id, or actor_ids/],
    [{...unit,actor_ids:['A','B'],action:{op:'set_doctrine',value:'hold'}},/Provide actor_id, or actor_ids/],
    [{actor_ids:['A','B'],action:{op:'cease_fire'}},/actor_ids is only supported for set_doctrine/],
    [{...unit,link_id:'link',action:{op:'cease_fire'}},/link_id: unknown field/],
    [{...unit,action:{op:'set_unit_speed',speed_knots:12,movement_scope:'formation'}},/movement_scope: unknown field/],
    [{...unit,action:{op:'set_vertical_preset',action:'set_height',preset_id:'height-1'}},/action: unknown field/],
    [{...unit,action:{op:'mark_contact',track_id:'track-1',affiliation:'hostile'}},/action\/op.*expected one of/],
    [{...unit,action:{op:'set_silent_running',state:'on'}},/action\/op.*expected one of.*silent_running/],
    [{...unit,action:{op:'jam'}},/action\/target: missing/],
    [{...unit,action:{op:'jam',track_id:'track-1',destination:point}},/unknown field|target/],
  ],validateActInput);
  check(markContactToolArgs,[{track_id:'track-1',affiliation:'hostile'}],[
    [{track_id:'track-1',affiliation:'hostile',actor_id:'A'},/actor_id: unknown field/],
    [{track_id:'track-1',affiliation:'unknown'},/expected one of/],
  ]);
});

test('per-loadout max_launch_count is reported and enforced before dispatch',()=>{
  const deckUnit={tactical_state:{native_actions:['launch_aircraft'],flight_deck:{deck_kind:'airfield'},
    aircraft:[{aircraft_id:'b52',name:'B-52G',count:4,max_launch_count:4,loadouts:[
      {loadout_id:'loadout-0',name:'Strike',available:true,max_launch_count:4},
      {loadout_id:'loadout-1',name:'Anti Ship Heavy',available:true,max_launch_count:1},
      {loadout_id:'loadout-2',name:'Empty',available:false},
    ]}]}};
  const report=deckReport(deckUnit);
  assert.deepEqual(report.flight_deck?.standby_aircraft?.[0].loadouts,[
    {loadout_id:'loadout-0',name:'Strike',available:true,max_launch_count:4},
    {loadout_id:'loadout-1',name:'Anti Ship Heavy',available:true,max_launch_count:1},
    {loadout_id:'loadout-2',name:'Empty',available:false},
  ]);
  assert.doesNotThrow(()=>checkStandbySelection(deckUnit,'b52','loadout-1',1));
  assert.throws(()=>checkStandbySelection(deckUnit,'b52','loadout-1',2),/available stores for Anti Ship Heavy \(max 1\)/);
  assert.doesNotThrow(()=>checkStandbySelection(deckUnit,'b52','loadout-0',4));
});

test('aircraft waypoints use altitude_ft while submarines keep vertical depth bands',()=>{
  const airOpts=nativeWaypointOptions({kind:3,native_waypoint_sensors:['air_radar','towed_sonar']},{});
  assert.equal(airOpts.vertical,undefined);assert.equal(airOpts.altitude_ft,true);
  assert.deepEqual(airOpts.sensors,['air_radar','towed_sonar']);
  const subOpts=nativeWaypointOptions({kind:2},{});
  assert.deepEqual(subOpts.vertical,['surface','periscope','shallow','above_layer','below_layer','deep','very_deep']);
  assert.equal(subOpts.altitude_ft,undefined);
  const airSnap={own_units:[{actor_id:'A',kind:3}]};
  assert.deepEqual(routeCommand(airSnap,{...unit,legs:[{point,altitude_ft:0}]}).route_legs,[{point,altitude_ft:0}]);
  assert.throws(()=>routeCommand(airSnap,{...unit,legs:[{point,vertical:'shallow'}]}),/submarines; use altitude_ft for aircraft/);
  const subSnap={own_units:[{actor_id:'A',kind:2}]};
  assert.deepEqual(routeCommand(subSnap,{...unit,legs:[{point,vertical:'shallow'}]}).route_legs,[{point,vertical:'shallow'}]);
  assert.throws(()=>routeCommand(subSnap,{...unit,legs:[{point,altitude_ft:1000}]}),/altitude_ft applies only to aircraft/);
  assert.throws(()=>routeCommand({own_units:[{actor_id:'A'}]},{...unit,legs:[{point,altitude_ft:1000}]}),/altitude_ft applies only to aircraft/);
});

test('deck and immediate engagement schemas require whole counts before dispatch',()=>{
  const launch={op:'launch',aircraft_id:'aircraft',loadout_id:'fit'};
  check(flightDeckToolArgs,[{...unit,action:{...launch,count:2}},{...unit,action:{...launch,count:2,hold:true}}],
    [{...unit,action:{...launch,count:2.5}},{action:{...unit,...launch,count:2}},{...unit,action:{...launch,count:2,actor_id:'B'}},
      {...unit,action:{...launch,count:1,hold:'later'}},{...unit,action:{op:'authorize_launch',launch_id:'launch-2',hold:true}}],validateFlightDeckInput);
  check(flightDeckToolArgs,[{...unit,action:{op:'cancel_launch',launch_id:'pending'}},{...unit,action:{op:'force_recover',aircraft_actor_id:'grounded'}}],[
    [{...unit,action:{op:'cancel_launch'}},/launch_id: missing/],
    [{...unit,action:{op:'force_recover'}},/aircraft_actor_id: missing/],
    [{...unit,action:{op:'cancel_launch',launch_id:'pending',aircraft_actor_id:'grounded'}},/aircraft_actor_id: unknown field/],
  ],validateFlightDeckInput);
  const engagement={op:'engage',target:{track_id:'track-1'},weapon_id:'store'};
  check(union(weaponActions),[{...engagement,rounds:2}],[{...engagement,rounds:2.5}]);
});

test('formation and reference use object roots and keep their input variants distinct',()=>{
  assert.equal(formationToolArgs.type,'object');
  assert.equal(referenceToolArgs.type,'object');
  check(formationToolArgs,[{actor_id:'A',action:{op:'inspect'}},{actor_id:'A',action:{op:'reform',spacing:'spread'}}],[
    {action:{op:'inspect',actor_id:'A'}},
    {actor_id:'A',action:{op:'inspect',link_id:'link'}},
    {actor_id:'A',action:{op:'reform',link_id:'link',spacing:'spread'}},
    [{actor_id:'A',action:{op:'reform'}},/pattern or spacing/],
  ],validateFormationInput);
  check(referenceToolArgs,[{query:'F-14A'},{query:'vessels:fixture',section:'overview'},{query:'F-14A',kind:'platform'}],[
    {query:{name:'F-14A'}},
    {query:'  '},
    [{},/query: missing/],
    [{name:'F-14A'},/query: missing|unknown field/],
  ],validateReferenceInput);
});

test('report inputs cannot turn malformed continuation or delta requests into full reads',()=>{
  check(reportToolArgs,[{}, {actor_ids:['A'],section:'movement'}, {page_token:'next'}],[
    {page_token:''},
    [{page_token:'next',section:'movement'},/page_token alone/],
    [{page_token:'next',actor_ids:['A']},/page_token alone/],
  ],validateReportInput);
  check(reportChangesArgs,[{}, {since:1}],[{since:0},{since:-1},{since:1.5}]);
});

test('unowned deck takeoffs and landings do not wake the deck ship task commander',()=>{
  const events=new MissionEvents();
  const base={session_id:'link',scene_generation:1,simulation_s:1,snapshot_sequence:1,contacts:[],
    own_units:[{actor_id:'carrier',kind:1},{actor_id:'jet',kind:3,identity:{display_name:'Red Falcon 1'}}],battlefield_events:[]};
  events.setOwners({carrier:'CVBG_Defense'});
  events.observe(base,true);
  events.observe({...base,simulation_s:2,snapshot_sequence:2,battlefield_events:[
    {kind:'own_aircraft_took_off',actor_id:'jet',deck_actor_id:'carrier',simulation_s:2,sequence:1},
    {kind:'own_aircraft_landed',actor_id:'jet',deck_actor_id:'carrier',simulation_s:2,sequence:2},
  ]},true);
  // Theater (owns jet and all decks) wakes on both events when jet is unassigned.
  assert.deepEqual(events.since(0,id=>id!=='carrier',true).map(e=>e.kind),['own_aircraft_took_off','own_aircraft_landed']);
  // Once jet is already assigned to a task group, Theater wakes on landing (deck ops) but not on wingman/assigned takeoff.
  assert.deepEqual(events.since(0,id=>id!=='carrier'&&id!=='jet',true).map(e=>e.kind),['own_aircraft_landed']);
  // CVBG_Defense (owns carrier only, not jet) does NOT wake on unowned aircraft deck activity.
  assert.deepEqual(events.since(0,id=>id==='carrier',false),[]);
  // An aircraft owner DOES wake on its own aircraft's takeoff/landing.
  assert.deepEqual(events.since(0,id=>id==='jet',false).map(e=>e.kind),['own_aircraft_took_off','own_aircraft_landed']);
});

test('unavailable speed control on a formation leader fails directly without blaming movement_scope',{timeout:5000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-speed-avail-')),live=new LiveSession(dir,dir);
  const bridge=await fixtureBridge(live,dir);
  t.after(async()=>{live.close();bridge.socket.destroy();await rm(dir,{recursive:true,force:true});});
  await bridge.observation({schema_version:1,session_id:'link',scene_generation:1,objective_generation:1,execution_profile_id:'fixture-profile',
    simulation_s:1,snapshot_sequence:1,simulation_rate:1,contacts:[],
    own_units:[{actor_id:'lead',kind:3,formation_control:2,speed:{availability:1}}]});
  live.playEnabled=true;
  await assert.rejects(()=>live.setUnitSpeed(live.state.session!,'lead',400,'CAP','link','unit'),/Speed control unavailable/);
});

test('ergonomic defaults and native limits: rounds default, chaff readiness, snorkel limits, alternate RTB base',()=>{
  const snap={session_id:'link',simulation_s:10,simulation_rate:1,snapshot_sequence:1,
    contacts:[{track_id:'track-1',location_kind:1,position_estimate:point}],
    own_units:[{actor_id:'A',kind:1,engage_contact:{availability:2},
      surface_weapons:{known:true,remaining_request_budget:10,entries:[
        {weapon_id:'w-missile',weapon_type:'Missile',available_rounds:4,accepts_point:true},
        {weapon_id:'w-chaff-busy',weapon_type:'Chaff',available_rounds:4,ready_to_launch:false},
        {weapon_id:'w-chaff-ready',weapon_type:'Chaff',available_rounds:4,ready_to_launch:true},
      ]}},
    {actor_id:'sub',kind:2,platform_controls:{settings:[
      {setting_id:'snorkel',label:'Snorkel mast',value:'lowered',choices:['raise','lower'],maximum_depth_ft:45,maximum_deploy_knots:12}]}},
    {actor_id:'reloading-ship',kind:1,engage_contact:{availability:2},
      surface_weapons:{known:true,remaining_request_budget:10,entries:[
        {weapon_id:'w-chaff-busy',weapon_type:'Chaff',available_rounds:4,ready_to_launch:false},
      ]}}]};
  // Optional rounds defaults to 1 on engage (both track and point targets).
  assert.deepEqual(storeCommand(snap,{op:'engage',actor_id:'A',target:{track_id:'track-1'},weapon_id:'w-missile'}),
    {kind:5,weapon_id:'w-missile',rounds:1,track_id:'track-1'});
  assert.deepEqual(storeCommand(snap,{op:'engage',actor_id:'A',target:point,weapon_id:'w-missile'}),
    {kind:5,weapon_id:'w-missile',rounds:1,waypoints:[point]});
  // Self-correcting errors distinguish vanished tracks, bearing-only tracks, and accepts_point: false.
  assert.throws(()=>storeCommand(snap,{op:'engage',actor_id:'A',target:{track_id:'track-gone'},weapon_id:'w-missile'}),
    /no longer on the current plot \(destroyed or lost\)/);
  const bearingSnap={...snap,contacts:[{track_id:'track-b',location_kind:2,bearing_deg:90}]};
  assert.throws(()=>storeCommand(bearingSnap,{op:'engage',actor_id:'A',target:{track_id:'track-b'},weapon_id:'w-missile'}),
    /bearing-only with no current position estimate/);
  const noPointSnap={...snap,own_units:[{...snap.own_units[0],surface_weapons:{known:true,remaining_request_budget:10,entries:[
    {weapon_id:'w-sam',label:'RIM-66C',weapon_type:'Missile',available_rounds:4,accepts_point:false}]}}]};
  assert.throws(()=>storeCommand(noPointSnap,{op:'engage',actor_id:'A',target:point,weapon_id:'w-sam'}),
    /RIM-66C \(w-sam\) does not accept a point target \(accepts_point: false\)/);
  assert.throws(()=>routeCommand(noPointSnap,{actor_id:'A',legs:[{point,attack:{target:point,weapon_id:'w-sam'}}]}),
    /Leg 1: RIM-66C \(w-sam\) does not accept a point target \(accepts_point: false\)/);
  // Reloading chaff mount is rejected before dispatch and omitted from available_actions.
  assert.throws(()=>storeCommand(snap,{op:'deploy_store',actor_id:'A',weapon_id:'w-chaff-busy'}),/w-chaff-busy mount is currently reloading/);
  // Inoperable non-chaff weapon mount (ready_to_launch: false) is also rejected before dispatch and excluded from available_actions.
  const brokenSnap={...snap,own_units:[{...snap.own_units[0],surface_weapons:{known:true,remaining_request_budget:10,entries:[
    {weapon_id:'w-gun',weapon_type:'Projectile',available_rounds:289,gun_window_sim_s:30,accepts_point:true,ready_to_launch:false}]}}]};
  assert.throws(()=>storeCommand(brokenSnap,{op:'engage',actor_id:'A',target:{track_id:'track-1'},weapon_id:'w-gun'}),/w-gun mount is inoperable or offline/);
  assert.throws(()=>storeCommand(brokenSnap,{op:'engage',actor_id:'A',target:{track_id:'track-1'},weapon_id:'w-gun',rounds:2}),/continuous gun mount/);
  const brokenActions=playerReport(brokenSnap).own_units[0].available_actions;
  assert.equal(brokenActions.includes('engage'),false);
  assert.equal(brokenActions.includes('attack_track'),false);
  // A sonobuoy-only aircraft keeps engage (for point drops) and deploy_store without falsely advertising attack_track.
  const buoySnap={...snap,own_units:[{...snap.own_units[0],kind:3,surface_weapons:{known:true,remaining_request_budget:10,entries:[
    {weapon_id:'w-buoy',weapon_type:'Sonobuoy',available_rounds:8,accepts_point:true}]}}]};
  const buoyActions=playerReport(buoySnap).own_units[0].available_actions;
  assert.equal(buoyActions.includes('attack_track'),false);
  assert.equal(buoyActions.includes('engage'),true);
  assert.equal(buoyActions.includes('deploy_store'),true);
  // Continuous aircraft gun engagements ignore rounds above remaining stock when at least 1 round remains, and empty/low stores name the weapon and remaining rounds.
  const airGunSnap={...snap,own_units:[{...snap.own_units[0],kind:3,surface_weapons:{known:true,remaining_request_budget:10,entries:[
    {weapon_id:'w-cannon',weapon_type:'Projectile',available_rounds:2,accepts_point:true},
    {weapon_id:'w-empty',label:'AGM-88A',weapon_type:'Missile',available_rounds:0,accepts_point:false},
    {weapon_id:'w-low',label:'CBU-100',weapon_type:'Bomb',available_rounds:1,accepts_point:true}]}}]};
  assert.deepEqual(storeCommand(airGunSnap,{op:'engage',actor_id:'A',target:{track_id:'track-1'},weapon_id:'w-cannon',rounds:5}),
    {kind:5,weapon_id:'w-cannon',rounds:5,track_id:'track-1'});
  assert.throws(()=>storeCommand(airGunSnap,{op:'engage',actor_id:'A',target:{track_id:'track-1'},weapon_id:'w-empty',rounds:2}),
    /AGM-88A \(w-empty\) has 0 rounds remaining/);
  assert.throws(()=>storeCommand(airGunSnap,{op:'engage',actor_id:'A',target:{track_id:'track-1'},weapon_id:'w-low',rounds:3}),
    /CBU-100 \(w-low\) only has 1 round remaining \(requested 3\)/);
  assert.throws(()=>storeCommand(airGunSnap,{op:'engage',actor_id:'A',target:{track_id:'track-1'},weapon_id:'w-missing',rounds:1}),
    /Weapon w-missing is not in this unit’s fitted weapons/);
  // return_to_base schema allows optional speed: 'cruise' while defaulting to native behavior when omitted.
  check(actToolArgs,[
    {...unit,action:{op:'return_to_base'}},
    {...unit,action:{op:'return_to_base',speed:'cruise'}},
  ],[
    {...unit,action:{op:'return_to_base',speed:'flank'}},
  ],validateActInput);
  assert.deepEqual(storeCommand(snap,{op:'deploy_store',actor_id:'A',weapon_id:'w-chaff-ready'}),
    {kind:5,weapon_id:'w-chaff-ready',rounds:1});
  const rep=playerReport(snap);
  assert.equal(rep.own_units[0].available_actions.includes('deploy_store'),true);
  assert.equal(rep.own_units[2].available_actions.includes('deploy_store'),false);
  // Snorkel depth and speed limits appear in snorkelReport.
  assert.deepEqual(snorkelReport(snap.own_units[1]),{snorkel_choices:['raise','lower'],observed_snorkel:'lowered',snorkel_max_depth_ft:45,snorkel_max_speed_knots:12});
});
