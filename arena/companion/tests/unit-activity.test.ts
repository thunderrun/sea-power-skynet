import assert from 'node:assert/strict';
import test from 'node:test';
import {playerReport} from '../host/theater.ts';
import {scopedReport} from '../host/report-reads.ts';
import {ReportCursor} from '../shared/report-delta.ts';

test('reports carry native alignment reasons separately, and the next delta can clear them',()=>{
  const view=(aligning:boolean)=>playerReport({contacts:[],own_units:[{actor_id:'A',
    platform_controls:{activity:aligning?'Aligning':'Heading to waypoint'},tactical_state:aligning?
      {activity_target_track_id:'track-9',activity_reason:'target_too_far'}:{}}]}).own_units[0];
  const cursor=new ReportCursor();
  const before=cursor.next('link',1,10,{units:{A:view(true)}}).battlefield_baseline!;
  assert.equal(before.state.units.A.observed_activity,'Aligning');
  assert.equal(before.state.units.A.activity_target_track_id,'track-9');
  assert.equal(before.state.units.A.observed_activity_reason,'target_too_far');
  const next=cursor.next('link',2,11,{units:{A:view(false)}},1).battlefield_delta!;
  assert.deepEqual(next.state_changes,{patch:{units:{patch:{A:{set:{observed_activity:'Heading to waypoint'},
    remove:['activity_target_track_id','observed_activity_reason']}}}}});
});

test('aerial refueling status and tanker queue project into full reports, deltas, and scoped reads only when present',()=>{
  const frame=(queued:boolean)=>playerReport({snapshot_sequence:queued?1:2,simulation_s:queued?10:20,simulation_rate:1,contacts:[],own_units:[
    {actor_id:'F1',kind:3,identity:{display_name:'Fast Eagle 1-2'},platform_controls:{activity:queued?'Refueling':'Loitering'},
      tactical_state:queued?{fuel_remaining_pct:11.5,refuel:{tanker_id:'T1',phase:'queued',queue_position:2,active_receiver_id:'E1'}}:{fuel_remaining_pct:95}},
    {actor_id:'T1',kind:3,identity:{display_name:'Raygun 1'},platform_controls:{activity:'Heading to waypoint'},
      tactical_state:{can_tanker:true,fuel_remaining_pct:58.8,tanker:{can_refuel:true,fuel_cargo_pct:44.2,active_receiver_id:queued?'E1':undefined,queue_actor_ids:queued?['E1','F1']:undefined}}},
    {actor_id:'S1',kind:1,identity:{display_name:'Nimitz'},platform_controls:{activity:'Default'},tactical_state:{}},
  ]});
  const first=frame(true),second=frame(false);
  const f1=first.own_units[0],t1=first.own_units[1],s1=first.own_units[2];
  assert.equal(f1.observed_activity,'Refueling');
  assert.deepEqual(f1.refuel,{tanker_id:'T1',phase:'queued',queue_position:2,active_receiver_id:'E1'});
  assert.deepEqual(t1.tanker,{can_refuel:true,fuel_cargo_pct:44.2,active_receiver_id:'E1',queue_actor_ids:['E1','F1']});
  assert.equal('refuel' in s1,false);assert.equal('tanker' in s1,false);
  const summary=scopedReport(first,undefined,'summary');
  assert.deepEqual(summary.own_units[0].refuel,f1.refuel);
  assert.deepEqual(summary.own_units[1].tanker,t1.tanker);
  assert.equal('refuel' in summary.own_units[2],false);assert.equal('tanker' in summary.own_units[2],false);
  const cursor=new ReportCursor();
  cursor.next('link',1,10,{units:{F1:f1}});
  const delta=cursor.next('link',2,20,{units:{F1:second.own_units[0]}},1).battlefield_delta!;
  assert.deepEqual(delta.state_changes.patch?.units?.patch?.F1?.remove,['refuel']);
});
