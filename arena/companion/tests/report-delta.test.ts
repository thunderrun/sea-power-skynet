import test from 'node:test';import assert from 'node:assert/strict';
import {ReportCursor} from '../shared/report-delta.ts';
import {storeObservations,storeReport} from '../host/native-orders.ts';
import {playerReport} from '../host/theater.ts';

test('group deltas encode removals and nulls; wrong cursors and changed assignments get a fresh baseline',()=>{
  const c=new ReportCursor();const original={units:{A:{speed:12,order:'go'},B:{speed:9}},objectives:[]};
  assert.ok(c.next('group1',7,5,original).battlefield_baseline);
  const now={units:{A:{speed:null}},objectives:[]};const delta=c.next('group1',10,10,now,7).battlefield_delta;
  assert.deepEqual(delta?.state_changes,{patch:{units:{remove:['B'],patch:{A:{set:{speed:null},remove:['order']}}}}});
  assert.ok(c.next('group1',11,11,now,7).battlefield_baseline);assert.ok(c.next('group2',12,12,now,11).battlefield_baseline);
});

test('keyed unit weapons patch only the changed weapon entry in battlefield_delta',()=>{
  const c=new ReportCursor();
  const unit=(samRounds:number)=>storeReport({surface_weapons:{known:true,remaining_request_budget:4,entries:[
    {weapon_id:'w-sam',label:'RIM-66C',available_rounds:samRounds,weapon_type:'Missile',reference_range_nmi:40},
    {weapon_id:'w-chaff',label:'Chaff',available_rounds:70,weapon_type:'Chaff'},
  ]}});
  assert.ok(c.next('link',1,10,{units:{ship:unit(40)}}).battlefield_baseline);
  const delta=c.next('link',2,12,{units:{ship:unit(39)}},1).battlefield_delta;
  assert.deepEqual(delta?.state_changes,{patch:{units:{patch:{ship:{patch:{weapons:{patch:{'w-sam':{set:{available_rounds:39}}}}}}}}}});
});

test('sliding-window recent_*_events emit only newly observed items in battlefield_delta',()=>{
  const c=new ReportCursor();
  const e1={sequence:1,kind:'weapon_fired',shot_id:'s1'},e2={sequence:2,kind:'weapon_fired',shot_id:'s2'};
  const base=c.next('link',1,10,{units:{},recent_store_events:[e1]}).battlefield_baseline;
  assert.deepEqual(base?.state.recent_store_events,[e1]);
  const d1=c.next('link',2,12,{units:{},recent_store_events:[e1,e2]},1).battlefield_delta;
  assert.deepEqual(d1?.state_changes,{set:{recent_store_events:[e2]}});
  // Aging e1 out of the sliding window without new events emits nothing.
  const d2=c.next('link',3,15,{units:{},recent_store_events:[e2]},2).battlefield_delta;
  assert.deepEqual(d2?.state_changes,{});
});

test('projected kinematics are rounded and own_weapons_in_flight patches per shot_id',()=>{
  const snap=(lat:number,spd:number,hdg:number,mLat:number)=>({session_id:'link',snapshot_sequence:1,simulation_s:10,simulation_rate:1,
    own_units:[{actor_id:'ship',kind:1,position:{latitude_deg:lat,longitude_deg:18.9067192},speed_knots:spd,maximum_speed_knots:30.04,tactical_state:{heading_deg:hdg}}],
    contacts:[{track_id:'t1',affiliation:3,location_kind:1,position_estimate:{latitude_deg:31.123456,longitude_deg:16.876543},details:{reported_height_ft:25000.4}}],
    own_weapons_in_flight:[{shot_id:'s1',launcher_id:'ship',position:{latitude_deg:mLat,longitude_deg:18.50001},heading_deg:180.4,height_m:15.14}]});
  const r1=playerReport(snap(34.43561,19.7804,270.94,34.10001));
  const r2=playerReport(snap(34.43564,19.7869,270.95,34.10004));
  assert.deepEqual(r1.own_units[0].position,{latitude_deg:34.4356,longitude_deg:18.9067});
  assert.equal(r1.own_units[0].speed_knots,19.8);
  assert.equal(r1.own_units[0].observed_heading_deg,271);
  assert.deepEqual(r1.contacts.t1.position_estimate,{latitude_deg:31.1235,longitude_deg:16.8765});
  assert.equal(r1.contacts.t1.reported_height_ft,25000);
  // Sub-threshold jitter produces an empty delta.
  const c=new ReportCursor();
  c.next('link',1,10,{units:{ship:r1.own_units[0]},contacts:r1.contacts,...storeObservations(snap(34.43561,19.7804,270.94,34.10001))});
  const d=c.next('link',2,12,{units:{ship:r2.own_units[0]},contacts:r2.contacts,...storeObservations(snap(34.43564,19.7869,270.95,34.10004))},1).battlefield_delta;
  assert.deepEqual(d?.state_changes,{});
});
