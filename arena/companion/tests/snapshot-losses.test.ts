import test from 'node:test';
import assert from 'node:assert/strict';
import {indexTrace,snapshotPlot,type Row} from '../shared/replay.ts';
import {destroyedAirRetentionS,destroyedColor,SnapshotLossHistory,snapshotWithLosses,type SnapshotLoss} from '../shared/snapshot-losses.ts';
import {trackMarker} from '../web/track-overlays.ts';

const point=(x:number)=>({latitude_deg:1,longitude_deg:x});
const unit={actor_id:'A',kind:1,formation_control:2,identity:{display_name:'Escort'},position:point(2),
  tactical_state:{heading_deg:60},platform_controls:{waypoints:[point(3)]}};
const contact=(track_id:string,x:number)=>({track_id,affiliation:3,location_kind:1,position_estimate:point(x),details:{reported_type:'surface'}});
const before=(fields:Row={})=>({scene_generation:1,session_id:'one',snapshot_sequence:1,simulation_s:10,own_units:[unit],
  contacts:[contact('track-hit',4),contact('track-missing',5),{track_id:'track-bearing',location_kind:2,bearing_from_actor_id:'A',bearing_deg:82}],...fields});
const losses=[{kind:'own_unit_destroyed',actor_id:'A',simulation_s:15},{kind:'contact_destroyed',track_id:'track-hit',simulation_s:16,label:'Raid vessel'},
  {kind:'contact_destroyed',track_id:'track-bearing',simulation_s:16}, {kind:'target_fix_lost',track_id:'track-missing',simulation_s:16}];
const after=(fields:Row={})=>({...before(),snapshot_sequence:3,simulation_s:20,own_units:[],contacts:[],battlefield_events:losses,...fields});

test('a route carried once in the waypoint queue plots like older coordinate arrays',()=>{
  const compact={...unit,platform_controls:{route_from_queue:true},waypoint_queue:[{point:point(3)}]};
  assert.deepEqual(snapshotPlot(before({own_units:[compact]}))[0].route,snapshotPlot(before())[0].route);
});

test('confirmed unit losses retain only earlier plotted points, deduplicate reports and stay separate by side',()=>{
  const picture=new SnapshotLossHistory(),otherSide=new SnapshotLossHistory();
  picture.observe(before());otherSide.observe(before({contacts:[]}));
  picture.observe(before({snapshot_sequence:2,simulation_s:12,contacts:[{track_id:'track-hit',location_kind:2,bearing_from_actor_id:'A',bearing_deg:82}]}));
  picture.observe(after());otherSide.observe(after({battlefield_events:losses.slice(1)}));
  assert.equal(picture.observe(after({snapshot_sequence:4,simulation_s:25})).length,0);
  assert.equal(otherSide.losses.length,0);
  const markers=snapshotWithLosses([],picture.losses,25,'opponent');
  assert.deepEqual(markers.map(p=>[p.label,p.position,p.destroyedAt,p.affiliation,p.color,trackMarker(p).glyph]),[
    ['Escort',[2,1],15,'hostile',destroyedColor,'\ue011'],['Raid vessel',[4,1],16,'friendly',destroyedColor,'\ue008'],
  ]);
  assert.ok(markers.every(p=>p.kind==='Destroyed'&&!p.route&&!p.bearing&&!p.ellipse&&!p.heading));
});

test('markers in snapshot replays appear at the confirmation time and vanish on backward seeks or scene changes',async()=>{
  const rows=[before(),after(),after({scene_generation:2,snapshot_sequence:4,simulation_s:25})];
  const trace=await indexTrace(new Blob(rows.map(row=>JSON.stringify(row)+'\n')));
  const active=snapshotPlot(before());
  const seek=(time:number,scene=1)=>snapshotWithLosses(time<20?active:[],trace.losses[scene]??[],time,'player');
  assert.equal(seek(14),active);
  assert.deepEqual(seek(15).filter(p=>p.destroyedAt!==undefined).map(p=>p.id),['A']);
  assert.deepEqual(seek(21).map(p=>p.id),['A','track-hit']);
  assert.equal(seek(14),active);
  assert.deepEqual(seek(25,2),[]);
});

test('a new link keeps confirmed markers but does not use a prior link for a new loss fix',()=>{
  const picture=new SnapshotLossHistory();
  picture.observe(before());
  picture.observe(after({battlefield_events:losses.slice(0,1)}));
  picture.observe(after({session_id:'reattached',snapshot_sequence:4,simulation_s:25,battlefield_events:losses}));
  assert.deepEqual(picture.losses.map(p=>p.id),['A']);
  picture.observe(after({session_id:'next-game',scene_generation:2,snapshot_sequence:1,simulation_s:5,battlefield_events:[]}));
  assert.deepEqual(picture.losses,[]);
});

test('destroyed air units auto-hide after retention period by default, stay visible when unchecked, and never resurrect stale rows',()=>{
  const airLosses:SnapshotLoss[]=[
    {id:'jet-1',label:'Cola 3-1',domain:'aircraft',affiliation:1,position:[1,1],destroyedAt:100},
    {id:'helo-1',label:'Lynx',domain:'helicopter',affiliation:1,position:[1.1,1],destroyedAt:100},
    {id:'sam-1',label:'AM39',domain:'missile',affiliation:3,position:[1.2,1],destroyedAt:100},
    {id:'ship-1',label:'Escort',domain:'surface',affiliation:1,position:[1.3,1],destroyedAt:100},
    {id:'sub-1',label:'Victor',domain:'submarine',affiliation:3,position:[1.4,1],destroyedAt:100},
    {id:'base-1',label:'SA-2',domain:'land',affiliation:3,position:[1.5,1],destroyedAt:100},
  ];
  const staleLive=snapshotPlot({own_units:[{actor_id:'jet-1',kind:3,identity:{display_name:'Cola 3-1'},position:point(1)}]});

  // Inside retention window: all destroyed markers appear.
  assert.deepEqual(
    snapshotWithLosses(staleLive,airLosses,100+destroyedAirRetentionS-1,'player').map(p=>p.id).sort(),
    ['base-1','helo-1','jet-1','sam-1','ship-1','sub-1'],
  );

  // At and after retention window (default hideDestroyedAir=true): air losses auto-hide, surface/sub/land stay,
  // and stale live rows for expired air losses stay filtered out.
  assert.deepEqual(
    snapshotWithLosses(staleLive,airLosses,100+destroyedAirRetentionS,'player').map(p=>p.id).sort(),
    ['base-1','ship-1','sub-1'],
  );

  // Unchecking Hide destroyed air (hideDestroyedAir=false) reveals all destroyed air units again.
  assert.deepEqual(
    snapshotWithLosses(staleLive,airLosses,100+destroyedAirRetentionS+600,'player',false).map(p=>p.id).sort(),
    ['base-1','helo-1','jet-1','sam-1','ship-1','sub-1'],
  );

  // Non-finite simulation time leaves rows untouched rather than emitting all losses.
  assert.equal(snapshotWithLosses(staleLive,airLosses,NaN,'player'),staleLive);
});
