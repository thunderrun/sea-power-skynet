import assert from 'node:assert/strict';
import test from 'node:test';
import {MissionEvents} from '../host/mission-events.ts';
import {reviewPrompt,taskPolicy,theaterPolicy} from '../host/commander-prompts.ts';
import {checkStandbySelection,deckReport} from '../host/deck.ts';
import {playerReport} from '../host/theater.ts';
import {unitInventory} from '../shared/unit-inventory.ts';
import type {Row} from '../shared/replay.ts';

test('pre-impact alerts follow their actor across handoffs until placed, including with Theater',()=>{
  const events=new MissionEvents(),first={session_id:'link',scene_generation:1,simulation_s:1,contacts:[],
    own_units:[{actor_id:'ship'},{actor_id:'air'}]};
  events.setOwners({ship:'Screen',air:'Strike'});events.observe(first,true);
  const cursor=events.cursor,missile={sequence:1,kind:'own_unit_missile_inbound',actor_id:'air',simulation_s:2};
  const gunfire={sequence:2,kind:'own_unit_under_fire',actor_id:'ship',simulation_s:2};
  const next={...first,simulation_s:2,battlefield_events:[missile,gunfire]};events.observe(next,true);
  assert.deepEqual(events.since(cursor,id=>id==='ship',false),[gunfire]);
  assert.deepEqual(events.since(cursor,id=>id==='air',false),[missile]);
  assert.deepEqual(events.since(cursor,()=>false,false),[]);
  assert.deepEqual(events.since(cursor,()=>false,true),[], 'Theater does not duplicate delegated warnings');
  const settled=events.cursor;
  events.setOwners({ship:'Screen'});
  events.acknowledgeWarnings([missile],'Strike'); // old queued prompt placed after transfer
  assert.deepEqual(events.since(settled,id=>id==='air',true),[missile]);
  events.acknowledgeWarnings([missile]);events.acknowledgeWarnings([gunfire],'Screen');
  events.observe({...next,simulation_s:3},true);
  assert.deepEqual(events.since(settled,()=>true,false),[], 'retained native events do not wake twice');
});

test('damage changes wake the owner and leader mobility loss reaches Theater',()=>{
  const events=new MissionEvents();
  const frame=(time:number,band:string,effects:string[],leader:boolean):Row=>({session_id:'link',scene_generation:1,
    simulation_s:time,contacts:[],own_units:[{actor_id:'A',formation_control:leader?2:1,identity:{display_name:'Lead ship'},
      tactical_state:{damage_state:band,critical_effects:effects,is_leader:leader}}]});
  events.observe(frame(1,'undamaged',[],true),true);
  events.observe(frame(2,'light',[],true),true);
  const owner=(id:string)=>id==='A',elsewhere=()=>false;
  assert.deepEqual(events.since(0,owner,false).map(e=>e.damage_state),['light']);
  assert.deepEqual(events.since(0,elsewhere,true),[]);
  const cursor=events.cursor;
  // The native formation can drop a casualty in the same snapshot as the damage report.
  const struck=frame(3,'light',['immobile'],false);
  events.observe(struck,true);
  const strategic=events.since(cursor,elsewhere,true);
  assert.deepEqual(strategic.map(e=>e.new_critical_effects),[['immobile']]);
  assert.deepEqual(events.since(cursor,owner,false),strategic);
  assert.deepEqual(events.since(cursor,elsewhere,false),[]);
  const notice=JSON.parse(reviewPrompt(true,false,strategic).split('\n')[1]);
  assert.equal(notice.triggering_events[0].damage_state,'light');
  assert.deepEqual(notice.triggering_events[0].critical_effects,['immobile']);
  events.observe({...struck,simulation_s:4},true);
  assert.equal(events.since(cursor,owner,false).length,1);
  const report=playerReport(struck).own_units[0];
  assert.equal(report.damage_state,'light');assert.deepEqual(report.critical_effects,['immobile']);
  const unknown=playerReport({contacts:[],own_units:[{actor_id:'A'}]}).own_units[0];
  assert.equal(unknown.damage_state,'unknown');assert.equal(unknown.critical_effects,null);
});

test('flight_deck_inoperable wakes Theater even on a non-leader, alerts on repair, and blocks standby launch',()=>{
  const events=new MissionEvents();
  const carrier=(time:number,inoperable:boolean,band='undamaged'):Row=>({session_id:'link',scene_generation:1,
    simulation_s:time,contacts:[],own_units:[{actor_id:'cvn',kind:1,formation_control:3,identity:{display_name:'USS Nimitz'},
      tactical_state:{damage_state:band,critical_effects:inoperable?['flight_deck_inoperable']:[],is_leader:false,
        native_actions:inoperable?[]:['launch_aircraft'],
        aircraft:[{aircraft_id:'f14',name:'F-14A',count:4,max_launch_count:4,loadouts:[{loadout_id:'loadout-0',name:'CAP',available:true}]}],
        flight_deck:{deck_kind:'carrier',inoperable,pending_count:0,launch_task_count:0,landing_in_progress:false,owned_pending:[],pending_groups:[]}}}]});
  const owner=(id:string)=>id==='cvn',elsewhere=()=>false;
  events.observe(carrier(1,false,'undamaged'),true);
  const c1=events.cursor;
  const hit=carrier(2,true,'moderate');
  events.observe(hit,true);
  const theaterHit=events.since(c1,elsewhere,true);
  assert.equal(theaterHit.length,1);
  assert.deepEqual(theaterHit[0].new_critical_effects,['flight_deck_inoperable']);
  assert.deepEqual(events.since(c1,owner,false),theaterHit);

  // Full and summary deck reports expose inoperable; standby launch selection rejects inoperable deck.
  const unit=hit.own_units[0];
  assert.equal(deckReport(unit,false,false).flight_deck?.inoperable,true);
  assert.equal(deckReport(unit,false,true).flight_deck?.inoperable,true);
  assert.equal(unitInventory(hit,'cvn')?.deck?.inoperable,true);
  assert.throws(()=>checkStandbySelection(unit,'f14','loadout-0',2),/Flight deck is inoperable/);

  // Repairing the flight deck clears flight_deck_inoperable and wakes Theater again even if damage band stays moderate.
  const c2=events.cursor;
  events.observe(carrier(3,false,'moderate'),true);
  const restored=events.since(c2,elsewhere,true);
  assert.equal(restored.length,1);
  assert.deepEqual(restored[0].critical_effects,[]);
  assert.deepEqual(restored[0].new_critical_effects,[]);
  assert.deepEqual(restored[0].cleared_critical_effects,['flight_deck_inoperable']);
  assert.equal(deckReport(carrier(3,false,'moderate').own_units[0],false,false).flight_deck?.inoperable,undefined);

  // Destroying an inoperable carrier must not fire a false deckRestored wake to Theater.
  events.observe(carrier(4,true,'severe'),true);
  const c3=events.cursor;
  events.observe(carrier(5,false,'destroyed'),true);
  assert.deepEqual(events.since(c3,elsewhere,true),[],'carrier destruction does not trigger a false flight-deck repair wake');

  // Prompts carry BDA discipline and inoperable flight deck guidance.
  assert.match(theaterPolicy(),/contact_destroyed.*weapon_hit/);
  assert.match(taskPolicy('Strike','strike'),/contact_destroyed.*weapon_hit/);
  assert.match(theaterPolicy(),/flight_deck\.inoperable/);
  assert.match(taskPolicy('SAG','fleet'),/acoustic torpedo.*sharp beam or course change.*set_towed_decoy/);
  assert.match(taskPolicy('SAG','fleet'),/wake-homing torpedo.*ahead of your bow.*stop.*dormant in a ship’s baffles/);
  assert.match(taskPolicy('SAG','fleet'),/sprint_and_drift.*set_doctrine/);
  assert.match(taskPolicy('SAG','fleet'),/aa_salvo_size.*set_doctrine/);
  assert.match(taskPolicy('SAG','fleet'),/Weapons Tight or Free.*fire-control horizon.*manual engage cannot bypass/);
  assert.match(taskPolicy('SAG','fleet'),/fighters_engage_ashm: true.*set_doctrine/);
  assert.match(taskPolicy('SAG','fleet'),/allow_alignment: false/);
  assert.match(taskPolicy('Sub','submarine'),/sprint and drift.*plan/);
  assert.match(taskPolicy('Sub','submarine'),/raised masts expose you.*mask launch transients/);
  assert.match(taskPolicy('Sub','submarine'),/MOSS decoy.*engage with a point target.*acoustically mask.*control_wire_torpedo/);
  assert.doesNotMatch(taskPolicy('SAG','fleet'),/MOSS decoy/);
  assert.doesNotMatch(taskPolicy('Strike','strike'),/dormant in a ship’s baffles|MOSS decoy/);
  assert.doesNotMatch(theaterPolicy(),/dormant in a ship’s baffles|MOSS decoy/);
});
