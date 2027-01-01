import assert from 'node:assert/strict';
import test from 'node:test';
import {MissionEvents} from '../host/mission-events.ts';
import {TheaterContactDigest} from '../host/theater-contact-digest.ts';
import type {Row} from '../shared/replay.ts';

const point=(longitude_deg:number)=>({latitude_deg:0,longitude_deg});
const unit=(actor_id:string,longitude:number)=>({actor_id,position:point(longitude)});
const contact=(track_id:string,longitude:number,affiliation=0,identification=1)=>({track_id,affiliation,location_kind:1,
  position_estimate:point(longitude),details:{identification,track_state:1,reported_type:'aircraft',detections:[{observer_actor_id:'hawkeye'}]}});

test('friendly hits notify both owners and post-loss alerts do not wake the victim owner',()=>{
  const events=new MissionEvents(),first={session_id:'link',scene_generation:1,simulation_s:1,
    own_units:[unit('shooter',0),unit('victim',0.1),unit('other',0.2)],contacts:[]};
  events.observe(first,true);
  const kinds=['own_unit_missile_inbound','own_unit_hit','own_unit_destroyed','own_unit_missile_inbound'];
  const battlefield_events=kinds.map((kind,i)=>({kind,sequence:i+1,simulation_s:2,actor_id:'victim',...(i===1?{launcher_id:'shooter'}:{})}));
  events.observe({...first,simulation_s:2,battlefield_events},true);
  const relevant=(id:string)=>events.since(0,a=>a===id,false);
  assert.deepEqual(relevant('victim'),battlefield_events.slice(1,3),'the hit and loss survive, but neither warning is actionable');
  assert.deepEqual(relevant('shooter'),[battlefield_events[1]]);
  assert.deepEqual(relevant('other'),[]);
});

test('opening warning recovery skips stale, disabled, player-controlled and reattached history',()=>{
  const alert=(sequence:number,simulation_s:number,actor_id='ship')=>({sequence,simulation_s,actor_id,kind:'own_unit_missile_inbound'});
  const fresh=alert(4,59);
  const frame={session_id:'link',scene_generation:1,snapshot_sequence:60,simulation_s:60,contacts:[],
    own_units:[unit('ship',0),{...unit('manual',1),player_controlled:true}],
    battlefield_events:[alert(1,15),alert(2,55,'manual'),{...alert(3,58),kind:'own_unit_hit'},fresh]};
  const pending=(enabled:boolean,after?:number)=>{
    const events=new MissionEvents();events.observe(frame,enabled,after);
    events.observe({...frame,snapshot_sequence:61,simulation_s:61},true);
    return events.pending(0,()=>true,true).immediate;
  };
  assert.deepEqual(pending(true,0),[fresh]);
  assert.deepEqual(pending(true,4),[]);
  assert.deepEqual(pending(true),[]);
  assert.deepEqual(pending(false,0),[]);
});

test('only Theater wakes for generic contact arrivals; a shared missile plot is not a task warning',()=>{
  const events=new MissionEvents(),first={session_id:'link',scene_generation:1,simulation_s:1,
    own_units:[unit('leader',0),unit('wing',0.4),unit('other',3),unit('hawkeye',10)],
    contacts:[contact('already-seen',0),contact('marked',0.8)]};
  events.observe(first,true);
  const after={...first,simulation_s:2,contacts:[contact('already-seen',0),contact('marked',0.8,3),contact('new',0.7),
    contact('hostile-on-arrival',1.9,3,3),contact('neutral',0,2),contact('friendly',0,1),contact('identified-unknown',0,0,3),
    {...contact('bearing-only',0),location_kind:2},contact('outside',7)]};
  events.observe(after,true);

  const owns=(id:string)=>id==='leader'||id==='wing';
  assert.deepEqual(events.since(0,owns,false,new Set(['hostile-on-arrival'])).map(e=>[e.kind,e.track_id]),[['contact_new','hostile-on-arrival']]);
  assert.deepEqual(events.since(0,owns,false),[]);
  assert.deepEqual(events.since(0,id=>id==='hawkeye',true).map(e=>[e.kind,e.track_id]),[
    ['contact_changed','marked'],['contact_new','new'],['contact_new','hostile-on-arrival'],
    ['contact_changed','identified-unknown'],['contact_new','bearing-only'],['contact_new','outside'],
  ]);

  const cursor=events.cursor;
  events.observe({...after,simulation_s:3,contacts:after.contacts.filter(c=>c.track_id!=='new').map(c=>c.track_id==='outside'?contact('outside',0.2):c)},true);
  events.observe({...after,simulation_s:4},true);
  assert.deepEqual(events.since(cursor,owns,false),[], 'motion, repeat snapshots and the same ID reappearing do not wake the bubble');
  assert.deepEqual(events.since(cursor,()=>false,true),[], 'Theater does not wake again on the same unidentified track');
});

const stocked=(id:string,range:number)=>({...unit(id,0),kind:1,surface_weapons:{known:true,entries:[
  {weapon_id:'spent',available_rounds:0,weapon_type:'Missile',target_roles:'AAW',reference_range_nmi:100},
  {weapon_id:'other-role',available_rounds:4,weapon_type:'Missile',target_roles:'ASuW',reference_range_nmi:100},
  {weapon_id:'fitted',available_rounds:2,weapon_type:'Projectile',target_roles:'ASuW,AAW',reference_range_nmi:90,reference_aa_range_nmi:range}]}});
function fixture(){
  const events=new MissionEvents(),units=[stocked('ship',10),stocked('escort',11),stocked('scout',0)];
  events.setOwners({ship:'Transit',escort:'Transit',scout:'Scout'});
  let t=0;
  const frame=(c:Row|undefined,extra:Row={})=>{
    const cursor=events.cursor,now=++t;
    events.observe({session_id:'link',scene_generation:1,simulation_s:now,snapshot_sequence:now,own_units:units,contacts:c?[c]:[],...extra},true);
    return events.pending(cursor,id=>id!=='scout',false,new Set(),'Transit').immediate;
  };
  const air=(longitude:number,affiliation=3)=>({...contact('air',longitude,affiliation),affiliation_basis:4,age_sim_s:1,
    uncertainty_radius_nmi:0.1,reported_motion:{speed_knots:200}});
  frame(undefined);return {events,units,frame,air};
}
test('a moving shared fix yields one documented entry with both owned pairs and trigger-time plot facts',()=>{
  const {air,frame,events}=fixture();assert.deepEqual(frame(air(1)),[]);
  const [wake]=frame(air(.19));assert.equal(wake.kind,'contact_became_relevant');assert.equal(wake.change,'entered_range');
  assert.equal(wake.snapshot_sequence,3);assert.equal(wake.simulation_s,3);assert.equal(wake.range_factor,1.2);
  assert.deepEqual(wake.position_estimate,point(.19));assert.equal(wake.affiliation,'hostile');assert.equal(wake.affiliation_basis,'controlled_side_plot');
  assert.equal(wake.identification,'detected');assert.equal(wake.uncertainty_radius_nmi,.1);assert.equal(wake.reported_speed_knots,200);
  assert.deepEqual(wake.reasons,[{kind:'potential_target',basis:'stocked_reference_range',own_weapons:[{actor_id:'ship',weapon_id:'fitted'},{actor_id:'escort',weapon_id:'fitted'}]}]);
  assert.deepEqual(events.pending(0,()=>true,false,new Set(),'Scout').immediate.flatMap(e=>e.reasons.map((r:Row)=>r.kind)),['closing_threat'],
    'unarmed scout gets closing_threat when hostile aircraft closes to 11.4 nmi, never potential_target');
  assert.deepEqual(frame(air(.23)),[]);assert.deepEqual(frame(air(.19)),[]); // boundary jitter
  assert.deepEqual(frame(undefined),[]);assert.deepEqual(frame(air(.19)),[]); // brief plot gap
  assert.deepEqual(frame(air(.5)),[]);assert.equal(frame(air(.19))[0].change,'entered_range');
});

test('unknowns, missing range, stale/bearing fixes and exhausted inventory do not stand in for weapon evidence',()=>{
  const {units,air,frame}=fixture();const inside=air(.05);
  assert.deepEqual(frame(air(.05,0)),[]);assert.equal(frame(inside)[0].change,'became_hostile');
  for(const u of units)u.surface_weapons.entries[2].available_rounds=0;
  assert.deepEqual(frame(inside),[]);
  const noStock=frame({...inside,track_id:'no-stock'});
  assert.equal(noStock.length,1);
  assert.deepEqual(noStock[0].reasons,[{kind:'closing_threat',tier:'inner',exposed_actor_ids:['ship','escort'],vulnerable_actor_ids:['ship','escort'],min_distance_nmi:3}],
    'out-of-stock ships do not emit potential_target, but still wake via closing_threat against a hostile aircraft 3 nmi away');
  units[0].surface_weapons.entries[2].available_rounds=1;
  assert.deepEqual(frame({...inside,age_sim_s:20,track_id:'stale'}),[]);
  assert.deepEqual(frame({...inside,location_kind:2,phase:'bearing',track_id:'bearing'}),[]);
  assert.equal(frame(inside)[0].kind,'contact_became_relevant');
});

test('a documented class threat can become relevant later; a visual observation belongs to its observer',()=>{
  const {frame,air,events}=fixture();const q=air(.15),[target]=frame(q);assert.equal(target.change,'first_reported_hostile');
  const possible_weapon_ranges=[{target_role:'ASuW',weapon_name:'Fixture store',range_nmi:10}];
  const classified={...q,classification:{basis:1,label:'Fixture class',possible_weapon_ranges}};
  assert.deepEqual(frame(classified),[]); // marking a track hostile does not identify a class
  const identified={...classified,details:{...q.details,identification:3}};
  const [threat]=frame(identified);assert.deepEqual(threat.reasons,[{kind:'potential_threat',basis:'identified_class_reference',possible_weapon_name:'Fixture store',exposed_actor_ids:['ship','escort']}]);
  const visual={...q,track_id:'visual',location_kind:2,position_estimate:undefined,bearing_from_actor_id:'scout',bearing_deg:20,
    details:{...q.details,detections_known:true,detections:[{source:'local',observer_actor_id:'scout',sensor_label:'Visual',age_sim_s:0}]}};
  const cursor=events.cursor;assert.deepEqual(frame(visual),[]);const [wake]=events.pending(cursor,id=>id==='scout',false,new Set(),'Scout').immediate;
  assert.deepEqual(wake.reasons,[{kind:'visual_detection',observer_actor_ids:['scout']}]);assert.equal(wake.position_estimate,undefined);assert.equal(wake.bearing_deg,20);
  events.setOwners({ship:'Transit',escort:'Transit',scout:'Transit'});
  assert.deepEqual(events.pending(cursor,()=>true,false,new Set(),'Scout').immediate,[]);
  assert.equal(frame(visual).length,1);
});

test('Theater groups wide ESM tracks with null age and track_state 0/2 without ghost-count inflation or ownership resets',()=>{
  const events=new MissionEvents();
  const units=[{...unit('cap-1',0),kind:3},{...unit('cap-2',0.05),kind:3}];
  const base={session_id:'link',scene_generation:1,simulation_s:0,own_units:units,contacts:[]};
  events.setOwners({'cap-1':'Screen','cap-2':'Screen'});
  events.observe(base,true);
  const esm=(id:string,lon:number,track_state=0)=>({track_id:id,affiliation:3,location_kind:1,age_sim_s:null,
    position_estimate:point(lon),uncertainty_ellipse:{semi_major_nmi:38,semi_minor_nmi:10},
    details:{identification:3,track_state,reported_type:'aircraft',detections_known:true,
      detections:track_state===2?[]:[{source:'local',observer_actor_id:'cap-1',sensor_label:'ESM',age_sim_s:0.5}]},
    classification:{label:'FRS.1'}});
  const step=(at:number,contacts:Row[],own_units=units)=>{
    const c=events.cursor;events.observe({...base,simulation_s:at,own_units,contacts},true);
    return events.pending(c,()=>false,true).immediate;
  };
  const first=step(10,[esm('e1',2)]);assert.ok(events.theaterDigest.shouldWake(first));events.theaterDigest.delivered(first,10);
  // Delegated task-group sectors establish after one delivered turn; roster updates and dormant ghosts stay suppressed.
  const second=step(20,[esm('e1',2,2),esm('e2',2.2)]);
  assert.equal(events.theaterDigest.shouldWake(second),false,'delegated ESM sector suppresses after one delivered turn');
  events.setOwners({'cap-1':'Screen','cap-2':'Screen','cap-3':'Screen'});
  const third=step(30,[esm('e1',2,2),esm('e2',2.2,2),esm('e3',2.4)]);
  assert.equal(events.theaterDigest.shouldWake(third),false,'ESM churn stays grouped across ownership changes and dormant ghosts');
  // Swapping which delegated fighter in the same group is closer keeps the group anchor stable.
  const swapped=[{...unit('cap-1',0.05),kind:3},{...unit('cap-2',0),kind:3}];
  const fourth=step(40,[esm('e1',2,2),esm('e2',2.2,2),esm('e3',2.4,2),esm('e4',2.1,2)],swapped);
  assert.equal(events.theaterDigest.shouldWake(fourth),false,'dormant-on-arrival ESM blip stays grouped under same delegated group');

  const stale={...esm('stale-local',2.2),age_sim_s:90};
  assert.equal(events.theaterDigest.shouldWake(step(50,[stale])),false,'a current local detection backs the stale top-level age');
  const shared={...stale,track_id:'stale-shared',details:{...stale.details,detections:[{source:'shared',age_sim_s:1}]}};
  assert.equal(events.theaterDigest.shouldWake(step(60,[shared])),true,'a fresh report carried by the shared plot alone does not date this fix');

  events.theaterDigest.clear();
  events.theaterDigest.delivered(step(70,[esm('undated-1',2,2)]),70);
  assert.equal(events.theaterDigest.shouldWake(step(90,[esm('fresh',2)])),true,'undated retained ellipses cannot establish the history that suppresses a fresh notice');

  events.theaterDigest.delivered(step(100,[{...esm('loose-1',2,1),age_sim_s:90,uncertainty_ellipse:{semi_major_nmi:1}}]),100);
  const tight={...esm('dated-position',2,1),age_sim_s:1,uncertainty_ellipse:{semi_major_nmi:1}};
  assert.equal(events.theaterDigest.shouldWake(step(120,[tight])),true,'a fresh detection does not turn a stale position into a tight fix');
});

test('looping patrol waypoint arrivals and final waypoints stay deferred while non-looping routes still wake',()=>{
  const events=new MissionEvents();
  const loopUnit={...unit('patrol',0),kind:3,native_route_loop:true,owned_tasks:[{kind:1,task_id:'route-1'}]};
  const strikeUnit={...unit('strike',0),kind:3,native_route_loop:false,owned_tasks:[{kind:1,task_id:'route-2'}]};
  events.setOwners({patrol:'CAP',strike:'Strike'});
  const base={session_id:'link',scene_generation:1,simulation_s:1,own_units:[loopUnit,strikeUnit],contacts:[]};
  events.observe(base,true);
  const wpLoop={sequence:1,kind:'waypoint_arrived',actor_id:'patrol',task_id:'route-1',simulation_s:10,waypoint_actions:['emcon','posture']};
  const finalLoop={sequence:2,kind:'final_waypoint_reached',actor_id:'patrol',task_id:'route-1',simulation_s:20,waypoint_actions:['emcon','posture']};
  const wpStrike={sequence:3,kind:'waypoint_arrived',actor_id:'strike',task_id:'route-2',simulation_s:20,waypoint_actions:['emcon','posture']};
  const c0=events.cursor;
  events.observe({...base,simulation_s:20,battlefield_events:[wpLoop,finalLoop,wpStrike]},true);
  assert.deepEqual(events.pending(c0,id=>id==='patrol',false,undefined,'CAP'),{immediate:[],deferred:[wpLoop,finalLoop]});
  assert.deepEqual(events.pending(c0,id=>id==='strike',false,undefined,'Strike'),{immediate:[wpStrike],deferred:[]});

  const periodic=Array.from({length:135},(_,i)=>({...wpLoop,sequence:i+4,simulation_s:i+21}));
  events.observe({...base,simulation_s:155,battlefield_events:periodic},true);
  assert.equal(events.hasGap(c0,'CAP'),false,'expired patrol context does not create an immediate review gap');
  assert.equal(events.hasGap(c0,'Strike'),true,'evicting a decision-relevant arrival is still a gap');

  const cursor=events.cursor,other={...finalLoop,sequence:139,task_id:'route-3',simulation_s:156};
  events.observe({...base,simulation_s:156,battlefield_events:[other]},true);
  assert.deepEqual(events.pending(cursor,id=>id==='patrol',false,undefined,'CAP').immediate,[other],'another route is not covered by the current patrol');
});

for(const kind of ['own_unit_missile_inbound','own_unit_torpedo_inbound'])test(`${kind} coalesces per formation within cooldown while keeping distinct formations and hits immediate`,()=>{
  const events=new MissionEvents();
  const f1a={...unit('a1',0),tactical_state:{formation_id:'formation-5'}};
  const f1b={...unit('a2',0.01),tactical_state:{formation_id:'formation-5'}};
  const f2={...unit('b1',0.1),tactical_state:{formation_id:'formation-6'}};
  const independent={...unit('a3',0.2),tactical_state:{formation_id:'formation-5',following_formation:false}};
  const owner='Strike:West';
  events.setOwners({a1:owner,a2:owner,a3:owner,b1:owner});
  const base={session_id:'link',scene_generation:1,simulation_s:1,own_units:[f1a,f1b,f2,independent],contacts:[]};
  events.observe(base,true);
  const w1={sequence:1,kind,actor_id:'a1',simulation_s:100};
  const c0=events.cursor;
  events.observe({...base,simulation_s:100,battlefield_events:[w1]},true);
  const p1=events.pending(c0,()=>true,false,undefined,owner);
  assert.deepEqual(p1.immediate,[w1]);
  events.acknowledgeWarnings(p1.immediate,owner);
  const c1=events.cursor;
  // Same formation within 45s is deferred; a hit on the same formation and a warning on a second formation stay immediate.
  const w2={sequence:2,kind,actor_id:'a2',simulation_s:120};
  const hit={sequence:3,kind:'own_unit_hit',actor_id:'a1',simulation_s:121};
  const wOther={sequence:4,kind,actor_id:'b1',simulation_s:122};
  const gunfire={sequence:5,kind:'own_unit_under_fire',actor_id:'a2',simulation_s:123};
  const wIndependent={sequence:6,kind,actor_id:'a3',simulation_s:124};
  const otherKind={sequence:7,kind:kind==='own_unit_missile_inbound'?'own_unit_torpedo_inbound':'own_unit_missile_inbound',actor_id:'a2',simulation_s:124};
  events.observe({...base,simulation_s:124,battlefield_events:[w2,hit,wOther,gunfire,wIndependent,otherKind]},true);
  assert.deepEqual(events.pending(c1,()=>true,false,undefined,owner),{immediate:[hit,wOther,gunfire,wIndependent,otherKind],deferred:[w2]});
  events.acknowledgeWarnings([wOther,gunfire,wIndependent,otherKind],owner);
  const c2=events.cursor;
  // After 45s cooldown, formation-5 wakes immediately again.
  const w3={sequence:8,kind,actor_id:'a2',simulation_s:146};
  events.observe({...base,simulation_s:146,battlefield_events:[w3]},true);
  assert.deepEqual(events.pending(c2,()=>true,false,undefined,owner),{immediate:[w3],deferred:[]});
  events.acknowledgeWarnings([w3],owner);
  assert.deepEqual(events.pending(events.cursor,()=>true,false,undefined,owner).immediate,[],'a later acknowledgement does not revive an old deferred warning');
  events.setOwners({a1:owner,a2:'CAP',a3:owner,b1:owner});
  assert.deepEqual(events.pending(events.cursor,id=>id==='a2',false,undefined,'CAP').immediate,[w2],'a fresh deferred warning can still follow its actor to a new owner');
  // Stale throttled warnings (>= 45s old) are retired on ownership transfer instead of waking the new owner.
  const w4={sequence:9,kind,actor_id:'a1',simulation_s:160};
  events.observe({...base,simulation_s:160,battlefield_events:[w4]},true);
  assert.deepEqual(events.pending(events.cursor-1,id=>id==='a1',false,undefined,owner).immediate,[w4]);
  events.acknowledgeWarnings([w4],owner);
  const w5={sequence:10,kind,actor_id:'a1',simulation_s:170};
  events.observe({...base,simulation_s:170,battlefield_events:[w5]},true);
  assert.deepEqual(events.pending(events.cursor-1,id=>id==='a1',false,undefined,owner).deferred,[w5]);
  events.observe({...base,simulation_s:230,battlefield_events:[]},true);
  events.setOwners({a2:'CAP',a3:owner,b1:owner}); // a1 released back to Theater 60s after w5
  assert.deepEqual(events.pending(events.cursor,id=>id==='a1',true,undefined,undefined).immediate,[],'stale deferred warning does not replay on ownership handoff');
  const loss={sequence:11,kind:'own_unit_destroyed',actor_id:'a2',simulation_s:231};
  events.observe({...base,simulation_s:231,battlefield_events:[loss]},true);
  events.setOwners({a3:owner,b1:owner});
  assert.deepEqual(events.pending(events.cursor-1,id=>id==='a2',true).immediate,[loss],'pruning a casualty reports its loss without reviving the unheard warning');
});

test('own_unit_hit bursts collapse and throttle within cooldown while damage changes and distinct units stay immediate',()=>{
  const events=new MissionEvents();
  const site=(id:string,dmg='undamaged')=>({actor_id:id,kind:5,position:point(0),tactical_state:{damage_state:dmg}});
  const base=(sim:number,dmgA='undamaged',dmgB='undamaged',evs:Row[]=[]):Row=>({session_id:'link',scene_generation:1,simulation_s:sim,
    own_units:[site('A',dmgA),site('B',dmgB)],contacts:[],battlefield_events:evs});
  events.setOwners({A:'SAM',B:'SAM'});
  events.observe(base(1),true);
  const c0=events.cursor;
  // Multi-submunition burst in one snapshot collapses to 1 immediate hit + deferred repeats.
  const h1={sequence:1,kind:'own_unit_hit',actor_id:'A',simulation_s:10};
  const h2={sequence:2,kind:'own_unit_hit',actor_id:'A',simulation_s:10.5};
  const h3={sequence:3,kind:'own_unit_hit',actor_id:'A',simulation_s:11};
  events.observe(base(11,'undamaged','undamaged',[h1,h2,h3]),true);
  const p1=events.pending(c0,()=>true,false,undefined,'SAM');
  assert.deepEqual(p1,{immediate:[h1],deferred:[h2,h3]});
  events.acknowledgeHits(p1.immediate,'SAM');
  const c1=events.cursor;
  // Repeat hit on A within 30s is deferred; damage change on A and first hit on B stay immediate.
  const h4={sequence:4,kind:'own_unit_hit',actor_id:'A',simulation_s:25};
  const hB={sequence:5,kind:'own_unit_hit',actor_id:'B',simulation_s:26};
  events.observe(base(26,'light','undamaged',[h4,hB]),true);
  const p2=events.pending(c1,()=>true,false,undefined,'SAM');
  assert.deepEqual(p2.immediate.map(e=>[e.kind,e.actor_id]),[['own_unit_damage_changed','A'],['own_unit_hit','B']]);
  assert.deepEqual(p2.deferred,[h4]);
  events.acknowledgeHits(p2.immediate,'SAM');
  const c2=events.cursor;
  // After 30s cooldown from h1 (10 -> 41), a new hit on A wakes immediately again.
  const h5={sequence:6,kind:'own_unit_hit',actor_id:'A',simulation_s:41};
  events.observe(base(41,'light','undamaged',[h5]),true);
  assert.deepEqual(events.pending(c2,()=>true,false,undefined,'SAM'),{immediate:[h5],deferred:[]});
});

test('ContactBubbles coalesces staggered missile salvo potential_target wakes and ignores inoperable weapon mounts',()=>{
  const events=new MissionEvents();
  const cap=(ready:boolean)=>({actor_id:'cap',kind:3,position:point(0),surface_weapons:{known:true,entries:[
    {weapon_id:'phx',weapon_type:'Missile',target_roles:'AAW',available_rounds:4,reference_range_nmi:80,ready_to_launch:ready},
  ]}});
  const missile=(id:string,lon:number)=>({...contact(id,lon,3,3),age_sim_s:1,details:{identification:3,track_state:1,reported_type:'missile'}});
  events.setOwners({cap:'CAP'});
  // Inoperable mount (ready_to_launch: false) must not trigger a potential_target wake.
  events.observe({session_id:'link',scene_generation:1,simulation_s:1,snapshot_sequence:1,own_units:[cap(false)],contacts:[]},true);
  const c0=events.cursor;
  events.observe({session_id:'link',scene_generation:1,simulation_s:2,snapshot_sequence:2,own_units:[cap(false)],contacts:[missile('m0',0.5)]},true);
  assert.deepEqual(events.pending(c0,id=>id==='cap',false,undefined,'CAP').immediate,[],'inoperable weapon mount does not expand potential_target bubble');
  // Operational mount wakes on the first missile in a salvo, then defers trailing missiles in the same ~30 nmi cell within 30s.
  events.observe({session_id:'link',scene_generation:1,simulation_s:3,snapshot_sequence:3,own_units:[cap(true)],contacts:[]},true);
  const c1=events.cursor;
  events.observe({session_id:'link',scene_generation:1,simulation_s:10,snapshot_sequence:4,own_units:[cap(true)],contacts:[missile('m1',0.5)]},true);
  assert.deepEqual(events.pending(c1,id=>id==='cap',false,undefined,'CAP').immediate.map(e=>e.track_id),['m1']);
  const c2=events.cursor;
  events.observe({session_id:'link',scene_generation:1,simulation_s:15,snapshot_sequence:5,own_units:[cap(true)],contacts:[missile('m1',0.5),missile('m2',0.52),missile('m3',0.54)]},true);
  const p2=events.pending(c2,id=>id==='cap',false,undefined,'CAP');
  assert.deepEqual(p2.immediate,[],'trailing missiles in the same salvo cell stay deferred');
  assert.deepEqual(p2.deferred.map(e=>e.track_id),['m2','m3']);
  // After 30s salvo cooldown, a new missile wakes immediately again.
  const c3=events.cursor;
  events.observe({session_id:'link',scene_generation:1,simulation_s:42,snapshot_sequence:6,own_units:[cap(true)],contacts:[missile('m4',0.5)]},true);
  assert.deepEqual(events.pending(c3,id=>id==='cap',false,undefined,'CAP').immediate.map(e=>e.track_id),['m4']);
});

test('Theater groups comparable air and surface notices after two delivered turns; upgrades and close contacts still wake',()=>{
  const e=new MissionEvents(),s={session_id:'link',scene_generation:1,simulation_s:0,contacts:[],own_units:[unit('own',0)]};e.observe(s,true);
  const batch=(at:number,entries:Row[])=>{const cursor=e.cursor;e.observe({...s,simulation_s:at,contacts:entries},true);
    return e.pending(cursor,()=>true,true).immediate;};
  const air=(id:string,lon=1,aff=0,ident=1,label?:string,err=.1)=>({...contact(id,lon,aff,ident),age_sim_s:1,uncertainty_radius_nmi:err,
    ...(label?{classification:{label}}:{})});
  const first=batch(1,[air('one'),air('two')]);assert.ok(e.theaterDigest.shouldWake(first));e.theaterDigest.delivered(first,1);
  const second=batch(8,[air('one'),air('two'),air('three')]);assert.ok(e.theaterDigest.shouldWake(second));e.theaterDigest.delivered(second,8);
  const third=batch(18,[air('one'),air('two'),air('three'),air('four')]);assert.equal(e.theaterDigest.shouldWake(third),false);
  assert.equal(e.theaterDigest.shouldWake([...third,...batch(100,[air('one'),air('two'),air('five')])]),false,'short churn window stays suppressed');
  assert.ok(e.theaterDigest.shouldWake([...third,...batch(200,[air('one'),air('two'),air('six')])]),'sustained churn reopens after 180s');
  assert.ok(e.theaterDigest.shouldWake(batch(35,[air('near',.1)])),'close contact within 20 nmi wakes immediately');
  assert.ok(e.theaterDigest.shouldWake(batch(320,[air('later-1'),air('later-2')])),'retention expires after 300s');

  // Hostile identified air tracks cover subsequent unknown/detected blips in the same sector.
  const e2=new MissionEvents();e2.observe(s,true);
  const b2=(at:number,entries:Row[])=>{const c=e2.cursor;e2.observe({...s,simulation_s:at,contacts:entries},true);return e2.pending(c,()=>true,true).immediate;};
  const h1=b2(1,[air('f1',1,3,3,'FRS.1',35)]);assert.ok(e2.theaterDigest.shouldWake(h1));e2.theaterDigest.delivered(h1,1);
  const h2=b2(10,[air('f2',1.05,3,3,'FRS.1',35)]);assert.ok(e2.theaterDigest.shouldWake(h2));e2.theaterDigest.delivered(h2,10);
  assert.equal(e2.theaterDigest.shouldWake(b2(20,[air('u1',1.02,0,1,undefined,35)])),false,'wide ESM unknown blip covered by heard FRS.1');
  assert.equal(e2.theaterDigest.shouldWake(b2(25,[air('f3',1.03,3,3,'FRS.1',35)])),false,'wide ESM FRS.1 churn suppressed');
  assert.ok(e2.theaterDigest.shouldWake(b2(30,[air('f4',1.03,3,3,'FRS.1',.1)])),'tight fix upgrade still wakes Theater');

  // Surface contacts are also grouped, while a new class label (e.g. Invincible near Type 42) wakes immediately.
  const surf=(id:string,lon=1,aff=3,ident=3,label='Type 42',err=.5)=>({...contact(id,lon,aff,ident),age_sim_s:1,uncertainty_radius_nmi:err,
    details:{identification:ident,track_state:1,reported_type:'surface'},classification:{label}});
  const s1=b2(40,[surf('s1')]);assert.ok(e2.theaterDigest.shouldWake(s1));e2.theaterDigest.delivered(s1,40);
  const s2=b2(50,[surf('s2')]);assert.ok(e2.theaterDigest.shouldWake(s2));e2.theaterDigest.delivered(s2,50);
  assert.equal(e2.theaterDigest.shouldWake(b2(60,[surf('s3')])),false,'repeat distant surface contact suppressed');
  assert.ok(e2.theaterDigest.shouldWake(b2(65,[surf('s4',1,3,3,'Invincible')])), 'distinct surface class wakes immediately');

  // Missile salvo churn suppresses after one wake in the same engagement zone when units there are delegated.
  const e3=new MissionEvents(),s3={session_id:'link',scene_generation:1,simulation_s:0,contacts:[],own_units:[unit('striker',2)]};
  e3.setOwners({striker:'Strike'});e3.observe(s3,true);
  const b3=(at:number,id:string)=>{const c=e3.cursor;e3.observe({...s3,simulation_s:at,contacts:[{...contact(id,2.05,3,3),age_sim_s:1,
    uncertainty_radius_nmi:.1,details:{identification:3,track_state:1,reported_type:'missile'}}]},true);return e3.pending(c,()=>false,true).immediate;};
  const m1=b3(1,'sam-1');assert.ok(e3.theaterDigest.shouldWake(m1));e3.theaterDigest.delivered(m1,1);
  assert.equal(e3.theaterDigest.shouldWake(b3(5,'sam-2')),false,'subsequent SAMs in delegated strike zone do not flood Theater');
});

test('missiles do not wake aircraft via visual detection or guns; deck-spotting aircraft wait for takeoff',()=>{
  const events=new MissionEvents();
  const bomber={actor_id:'bomber',kind:3,position:point(0),surface_weapons:{known:true,entries:[
    {weapon_id:'gun',available_rounds:200,weapon_type:'Projectile',target_roles:'AAW,ASuW',reference_aa_range_nmi:2,reference_range_nmi:2},
  ]}};
  events.setOwners({bomber:'Strike'});
  events.observe({session_id:'link',scene_generation:1,simulation_s:1,snapshot_sequence:1,own_units:[bomber],contacts:[]},true);
  const cursor=events.cursor;
  const sam={track_id:'sam-1',affiliation:3,location_kind:1,position_estimate:point(.01),age_sim_s:0.5,
    details:{identification:3,track_state:1,reported_type:'missile',detections_known:true,
      detections:[{source:'local',observer_actor_id:'bomber',sensor_label:'Visual',age_sim_s:0}]}};
  const spotting={actor_id:'deck-jet',kind:3,position:point(0),tactical_state:{activity:'NoMotionController'}};
  const airborne={actor_id:'reinforcement',kind:3,position:point(0),tactical_state:{activity:'Loitering'}};
  events.observe({session_id:'link',scene_generation:1,simulation_s:2,snapshot_sequence:2,own_units:[bomber,spotting,airborne],contacts:[sam]},true);
  assert.deepEqual(events.pending(cursor,id=>id==='bomber',false,new Set(),'Strike').immediate,[],'SAM visual sighting and aircraft gun do not trigger contact_became_relevant');
  assert.deepEqual(events.pending(cursor,id=>id!=='bomber',true).immediate.filter(e=>e.kind==='owned_unit_added').map(e=>e.actor_id),['reinforcement'],
    'deck-spotting NoMotionController aircraft skip owned_unit_added while airborne additions still wake Theater');
  bomber.surface_weapons.entries.push({weapon_id:'shorter-missile',available_rounds:2,weapon_type:'Missile',target_roles:'AAW',reference_aa_range_nmi:1,reference_range_nmi:1});
  const afterGunOnly=events.cursor;
  events.observe({session_id:'link',scene_generation:1,simulation_s:3,snapshot_sequence:3,own_units:[bomber,spotting,airborne],contacts:[sam]},true);
  assert.deepEqual(events.pending(afterGunOnly,id=>id==='bomber',false,new Set(),'Strike').immediate[0]?.reasons,
    [{kind:'potential_target',basis:'stocked_reference_range',own_weapons:[{actor_id:'bomber',weapon_id:'shorter-missile'}]}]);
});

test('distant wide fixes group only against fresh evidence using the same reference unit',()=>{
  const digest=new TheaterContactDigest();
  const notice=(at:number,anchor:string,age:number)=>{
    const c={...contact(`contact-${at}`,1,3),age_sim_s:age,uncertainty_ellipse:{semi_major_nmi:35}};
    const e={kind:'contact_new',simulation_s:at,track_id:c.track_id};
    digest.capture(e,c,{own_units:[unit(anchor,0)],contacts:[c]},{});
    return [e];
  };
  digest.delivered(notice(1,'first',1),1);
  digest.delivered(notice(2,'first',1),2);
  assert.equal(digest.shouldWake(notice(3,'first',1)),false);
  assert.equal(digest.shouldWake(notice(4,'second',1)),true);
  assert.equal(digest.shouldWake(notice(5,'first',30)),true);
  digest.clear();
  digest.delivered(notice(6,'first',30),6);
  digest.delivered(notice(7,'first',30),7);
  assert.equal(digest.shouldWake(notice(8,'first',1)),true);
  digest.delivered(notice(10,'first',1),320);
  digest.delivered(notice(11,'first',1),321);
  assert.equal(digest.shouldWake(notice(322,'first',1)),true,'delivery of an old event cannot make its observation fresh again');
});

test('exact watched tracks still wake outside the bubble or with a bearing only',()=>{
  const events=new MissionEvents(),first={session_id:'link',scene_generation:1,simulation_s:1,
    own_units:[unit('leader',0)],contacts:[contact('distant',15),{...contact('bearing',0),location_kind:2}]};
  events.observe(first,true);
  events.observe({...first,simulation_s:2,contacts:first.contacts.map(c=>({...c,affiliation:3}))},true);
  assert.deepEqual(events.since(0,()=>true,false),[]);
  assert.deepEqual(events.since(0,()=>true,false,new Set(['distant','bearing'])).map(e=>[e.kind,e.track_id]),[
    ['contact_changed','distant'],['contact_changed','bearing'],
  ]);
});

test('a busy task hears its plan track change even if the native leg finishes on that snapshot',()=>{
  const {events,air,frame,units}=fixture();const q=air(4,0);
  frame(q,{own_units:[{...units[0],native_route:[{visual_track_id:'air'}]},...units.slice(1)]});
  const alerts=frame({...q,affiliation:3});
  assert.deepEqual(alerts.map(e=>e.kind),['contact_changed']);
  assert.ok(!('reasons' in alerts[0]));
  const cursor=events.cursor,warning={kind:'own_unit_missile_inbound',actor_id:'ship',sequence:1,simulation_s:5};
  frame(q,{battlefield_events:[warning]});
  assert.deepEqual(events.pending(cursor,id=>id==='ship',false,new Set(),'Transit').immediate,[warning]);
});

test('a confirmed loss wakes its task and goes into Theater’s next report without a duplicate lost-fix notice',()=>{
  const events=new MissionEvents(),first={session_id:'link',scene_generation:1,simulation_s:1,
    own_units:[{...unit('leader',0),tactical_state:{activity_target_track_id:'confirmed'}}],
    contacts:[contact('confirmed',1,3,3),contact('unconfirmed',2,3,3)]};
  events.observe(first,true);
  const destroyed={sequence:1,kind:'contact_destroyed',simulation_s:1.9,track_id:'confirmed',label:'Osa'};
  const after={...first,simulation_s:2,contacts:[],battlefield_events:[destroyed]};
  events.observe(after,true);
  assert.deepEqual(events.pending(0,()=>false,true),{immediate:[],deferred:[destroyed]});
  assert.deepEqual(events.since(0,()=>true,false,new Set(['confirmed','unconfirmed'])).map(e=>[e.kind,e.track_id]),[
    ['target_fix_lost','unconfirmed'],['contact_destroyed','confirmed'],
  ]);
  const cursor=events.cursor;events.observe({...after,simulation_s:3},true);
  assert.deepEqual(events.since(cursor,()=>true,true),[]);
});

test('a missing catalog range cannot rearm a notice just because a shorter range is known',()=>{
  const {frame,air,units}=fixture();
  const ship=stocked('ship',10),shorter={...ship.surface_weapons.entries[2],weapon_id:'short',reference_aa_range_nmi:1};
  const own_units=[{...ship,surface_weapons:{known:true,entries:[ship.surface_weapons.entries[2],shorter]}},...units.slice(2)];
  assert.equal(frame(air(.15),{own_units}).length,1);
  const partial={...own_units[0],surface_weapons:{known:true,entries:[{...ship.surface_weapons.entries[2],reference_aa_range_nmi:undefined,reference_range_nmi:undefined},shorter]}};
  assert.deepEqual(frame(air(.15),{own_units:[partial]}),[]);
  assert.deepEqual(frame(air(.15),{own_units}),[]);
  const missingShort={...shorter,reference_aa_range_nmi:undefined,reference_range_nmi:undefined};
  const partialShort={...ship,surface_weapons:{known:true,entries:[ship.surface_weapons.entries[2],missingShort]}};
  assert.deepEqual(frame(air(.3),{own_units:[partialShort]}),[]);
  assert.equal(frame(air(.15),{own_units:[partialShort]})[0].change,'entered_range');
});

test('a gap cannot establish a range crossing between the two recorded fixes',()=>{
  const {frame,air}=fixture();frame(air(1));
  const [wake]=frame(air(.15),{snapshot_sequence:16});
  assert.equal(wake.change,'newly_relevant');assert.equal(wake.snapshot_sequence,16);
});

test('Theater groups repeats after one turn when its entire roster is delegated',()=>{
  const events=new MissionEvents(),s={session_id:'link',scene_generation:1,simulation_s:0,own_units:[unit('own',0)],contacts:[]};
  events.setOwners({own:'Transit'});events.observe(s,true);
  for(let t=1;t<=3;t++){
    const cursor=events.cursor;
    events.observe({...s,simulation_s:t,contacts:[{...contact('air'+t,1,3),age_sim_s:1,uncertainty_radius_nmi:.1}]},true);
    const batch=events.pending(cursor,()=>false,true).immediate;
    assert.equal(events.theaterDigest.shouldWake(batch),t===1);
    if(t===1)events.theaterDigest.delivered(batch,t);
  }
});

test('a Theater-only plot burst does not force an unrelated task into gap recovery',()=>{
  const events=new MissionEvents(),s={session_id:'link',scene_generation:1,simulation_s:0,own_units:[unit('own',0)],contacts:[]};
  events.setOwners({own:'Transit'});events.observe(s,true);
  events.observe({...s,simulation_s:1,contacts:Array.from({length:150},(_,i)=>contact('new-'+i,2))},true);
  assert.equal(events.hasGap(0),true);
  assert.equal(events.hasGap(0,'Transit'),false);
});

test('handoff removes only departing evidence from both latches and pending notice',()=>{
  const {events,air,frame}=fixture();const cursor=events.cursor,q=air(.15);
  const visual={...q,details:{...q.details,detections_known:true,detections:['ship','escort'].map(observer_actor_id=>({source:'local',observer_actor_id,sensor_label:'Visual',age_sim_s:0}))}};
  assert.equal(frame(visual).length,1);
  events.setOwners({ship:'Scout',escort:'Transit',scout:'Scout'});
  const pending=events.pending(cursor,id=>id==='escort',false,undefined,'Transit').immediate;
  assert.deepEqual(pending[0].reasons.map((r:Row)=>r.own_weapons??r.observer_actor_ids),[[{actor_id:'escort',weapon_id:'fitted'}],['escort']]);
  const next=events.cursor;
  assert.deepEqual(frame(visual),[],'surviving evidence does not notify twice');
  assert.equal(events.pending(next,id=>id!=='escort',false,undefined,'Scout').immediate.length,1);
});

test('Theater suppresses unidentified distant air churn across count ticks, altitude bands, coasting ellipses, and recovering anchors',()=>{
  const events=new MissionEvents();
  const recon={...unit('recon',0),kind:3};
  const rtbAt=(lon:number)=>({...unit('rtb',lon),kind:3,tactical_state:{native_actions:['cancel_rtb']}});
  const base={session_id:'link',scene_generation:1,simulation_s:0,own_units:[recon,rtbAt(-1)],contacts:[]};
  events.observe(base,true);
  const blip=(id:string,lon:number,height=30000,aff=0,ident=1,state=1,err=0.1,age:number|null=1)=>({
    ...contact(id,lon,aff,ident),age_sim_s:age,
    ...(err>10?{uncertainty_ellipse:{semi_major_nmi:err,semi_minor_nmi:1}}:{uncertainty_radius_nmi:err}),
    details:{identification:ident,track_state:state,reported_type:'aircraft',reported_height_ft:height},
  });
  const step=(at:number,contacts:Row[],own_units=base.own_units)=>{
    const c=events.cursor;events.observe({...base,simulation_s:at,own_units,contacts},true);
    return events.pending(c,()=>true,true).immediate;
  };
  const t1=step(10,[blip('a1',1),blip('a2',1.05)]);assert.ok(events.theaterDigest.shouldWake(t1));events.theaterDigest.delivered(t1,10);
  const t2=step(20,[blip('a1',1),blip('a2',1.05),blip('a3',1.1)]);assert.ok(events.theaterDigest.shouldWake(t2));events.theaterDigest.delivered(t2,20);
  // Count tick 3 -> 4 (< 2*3), altitude band shift (high -> low), 20 nmi CAP offset, coasting ellipse, and closer recovering bomber stay suppressed.
  assert.equal(events.theaterDigest.shouldWake(step(30,[blip('a1',1),blip('a2',1.05),blip('a3',1.1),blip('a4',1.33,300)])),false,
    'incremental count tick, altitude shift, and CAP-width offset for unknown distant aircraft stay suppressed');
  assert.equal(events.theaterDigest.shouldWake(step(40,[blip('a5',1.05,30000,0,1,2,38,6)])),false,
    'coasting wide ellipse with fresh age matches established sector without waking');
  assert.equal(events.theaterDigest.shouldWake(step(50,[blip('a1',1),blip('a6',1.1,5000)],[recon,rtbAt(0.5)])),false,
    'recovering Theater aircraft flying closer does not flip the distant anchor');
  const returning={...rtbAt(0.5),tactical_state:{native_actions:[]},platform_controls:{activity:'BingoFuel'}};
  assert.equal(events.theaterDigest.shouldWake(step(52,[blip('a1',1),blip('bingo',1.1)],[recon,returning])),false,
    'reported recovery activity is sufficient when cancel_rtb is unavailable');
  // Close contact within 20 nmi of even a recovering aircraft still wakes immediately.
  assert.ok(events.theaterDigest.shouldWake(step(55,[blip('close',0.6,5000)],[recon,rtbAt(0.5)])),
    'contact within 20 nmi of a recovering Theater unit still wakes immediately');
  // Doubling count (3 -> 6) wakes immediately.
  assert.ok(events.theaterDigest.shouldWake(step(60,Array.from({length:6},(_,i)=>blip(`double-${i}`,1+i*.02)))),
    'doubling simultaneous count wakes Theater');
  // Reopen at 200s carries forward established suppression past the 300s expiry of t1/t2.
  const reopen=[...step(70,[blip('a1',1),blip('r1',1.02)]),...step(260,[blip('a1',1),blip('r2',1.02)])];
  assert.ok(events.theaterDigest.shouldWake(reopen));
  events.theaterDigest.delivered(reopen,260);
  assert.equal(events.theaterDigest.shouldWake(step(330,[blip('a1',1),blip('r3',1.02)])),false,
    'established suppression carries across a 180s reopen turn after initial turns age out');
  // Identified hostile aircraft changing altitude band still wakes.
  const h1=step(400,[blip('h1',1,30000,3,3)]);events.theaterDigest.delivered(h1,400);
  const h2=step(410,[blip('h2',1,30000,3,3)]);events.theaterDigest.delivered(h2,410);
  assert.ok(events.theaterDigest.shouldWake(step(420,[blip('h3',1,500,3,3)])),'hostile identified air contact dropping low still wakes');
  assert.equal(events.theaterDigest.shouldWake(step(701,[blip('h4',1,30000,3,3)])),false,
    'the second independent delivery establishes the sector until that observation expires');
  assert.ok(events.theaterDigest.shouldWake(step(711,[blip('h5',1,30000,3,3)])),'fresh evidence expires after 300 seconds');
});

test('Theater filters single unknown air blips, digests close task-group fights, calms far-field contacts, and settles non-urgent contact notices',()=>{
  const events=new MissionEvents();
  const ship=stocked('ship',25),recon={...unit('recon',2),kind:3};
  events.setOwners({ship:'Screen'});
  const base={session_id:'link',scene_generation:1,simulation_s:0,snapshot_sequence:1,own_units:[ship,recon],contacts:[]};
  events.observe(base,true);
  let seq=1;
  const step=(at:number,contacts:Row[])=>{
    const c=events.cursor;
    events.observe({...base,simulation_s:at,snapshot_sequence:++seq,contacts},true);
    return events.pending(c,id=>id==='recon',true).immediate;
  };
  const air=(id:string,lon:number,aff=0,ident=1,label?:string)=>({...contact(id,lon,aff,ident),age_sim_s:1,uncertainty_radius_nmi:.1,
    ...(label?{classification:{label}}:{})});

  // Rule 3: single distant unknown aircraft is deferred; hostile/surface/sub or a 2-aircraft cluster wakes.
  const soloUnknown=step(10,[air('u1',1,0,1)]);
  assert.equal(events.theaterDigest.shouldWake(soloUnknown),false,'single unknown air blip >20 nmi from Theater unit stays deferred');
  const pairUnknown=step(12,[air('u1',1,0,1),air('u2',1.02,0,1)]);
  assert.equal(events.theaterDigest.shouldWake(pairUnknown),true,'2-aircraft unknown cluster wakes Theater');
  assert.equal(events.theaterDigest.settleSince(pairUnknown),12,'non-urgent contact cluster is eligible for settle coalescing');

  const sub=step(15,[{...contact('sub-1',1,0,1),age_sim_s:1,details:{identification:1,track_state:1,reported_type:'submarine'}}]);
  assert.equal(events.theaterDigest.shouldWake(sub),true,'unknown submarine wakes Theater');
  assert.equal(events.theaterDigest.settleSince(sub),undefined,'submarine wakes immediately without settling');

  const nearRecon=step(18,[air('near-recon',2.1,0,1)]);
  assert.equal(events.theaterDigest.shouldWake(nearRecon),true,'unknown air within 20 nmi of Theater-owned unit wakes');
  assert.equal(events.theaterDigest.settleSince(nearRecon),undefined,'threat within 20 nmi of Theater-owned unit bypasses settle');

  const theaterMissile=step(20,[{...contact('m-theater',2.5,3,3),age_sim_s:1,uncertainty_radius_nmi:.1,
    details:{identification:3,track_state:1,reported_type:'missile'}}]);
  assert.equal(events.theaterDigest.shouldWake(theaterMissile),true,'missile approaching Theater-owned unit wakes');
  assert.equal(events.theaterDigest.settleSince(theaterMissile),undefined,'missile anchored to Theater-owned unit bypasses settle');

  // Rule 1 + Rule 4: close-in fight around delegated Screen (<=20 nmi from ship, >100 nmi from recon) anchors to Screen and suppresses after 1 wake.
  const raid1=step(30,[air('raid-1',0.15,3,3,'GR.3')]);
  assert.equal(events.theaterDigest.shouldWake(raid1),true,'first hostile contact in Screen fight wakes Theater once');
  assert.equal(events.theaterDigest.settleSince(raid1),30,'delegated task-group contact stays inside settle window');
  events.theaterDigest.delivered(raid1,30);
  const raid2=step(40,[air('raid-1',0.15,3,3,'GR.3'),air('raid-2',0.12,3,3,'GR.3')]);
  assert.equal(events.theaterDigest.shouldWake(raid2),false,'close-in follow-up inside delegated task group fight does not re-wake Theater');
  const oppositeAxis=step(45,[air('raid-1',0.15,3,3,'GR.3'),air('north-1',0,3,3,'A-4Q')].map(c=>c.track_id==='north-1'?{...c,position_estimate:{latitude_deg:0.15,longitude_deg:0}}:c));
  assert.equal(events.theaterDigest.shouldWake(oppositeAxis),true,'new threat axis (>45 deg) still wakes Theater');

  // Rule 4: far-field contacts (>100 nmi from all own units) establish after 1 turn and stay quiet past 300s (until 600s reopen / 900s retention).
  const far1=step(100,[air('far-1',4.5,3,3,'FRS.1')]);
  assert.equal(events.theaterDigest.shouldWake(far1),true);
  events.theaterDigest.delivered(far1,100);
  assert.equal(events.theaterDigest.shouldWake(step(200,[air('far-2',4.55,3,3,'FRS.1')])),false,'far-field sector suppresses after 1 turn');
  assert.equal(events.theaterDigest.shouldWake(step(500,[air('far-3',4.52,3,3,'FRS.1')])),false,'far-field retention extends past 300s');
  assert.equal(events.theaterDigest.shouldWake(step(520,[air('far-close',4.2,3,3,'FRS.1')])),true,'far-field contact closing >=10 nmi wakes immediately');
  assert.equal(events.theaterDigest.shouldWake(step(1010,[air('far-4',4.52,3,3,'FRS.1')])),true,'far-field retention expires after 900s');

  // When two task groups both cover the same contact, anchor to the nearest engaged group regardless of registration order.
  const digest=new TheaterContactDigest();
  const farGroup={...unit('strike',1),kind:3},nearGroup=unit('escort',0.1);
  const c1=air('shared-1',0.12,3,3,'GR.3'),c2=air('shared-2',0.13,3,3,'GR.3');
  const e1={kind:'contact_new',simulation_s:10,track_id:c1.track_id};
  digest.capture(e1,c1,{own_units:[farGroup,nearGroup],contacts:[c1]},{strike:'Strike',escort:'Screen'},['Strike','Screen']);
  digest.delivered([e1],10);
  const e2={kind:'contact_new',simulation_s:20,track_id:c2.track_id};
  digest.capture(e2,c2,{own_units:[farGroup,nearGroup],contacts:[c1,c2]},{strike:'Strike',escort:'Screen'},['Screen','Strike']);
  assert.equal(digest.shouldWake([e2]),false,'nearest bubble owner keeps the sector anchor stable across group order');
});

test('own_unit_sam_inbound wakes its owner and keeps a separate cooldown bucket from own_unit_missile_inbound',()=>{
  const events=new MissionEvents();
  const f1a={actor_id:'a1',kind:3,position:point(0),tactical_state:{formation_id:'formation-5',following_formation:true}};
  const f1b={actor_id:'a2',kind:3,position:point(0),tactical_state:{formation_id:'formation-5',following_formation:true}};
  const owner='Strike';
  events.setOwners({a1:owner,a2:owner});
  const base={session_id:'link',scene_generation:1,simulation_s:1,own_units:[f1a,f1b],contacts:[]};
  events.observe(base,true);
  const sam1={sequence:1,kind:'own_unit_sam_inbound',actor_id:'a1',simulation_s:100};
  const c0=events.cursor;
  events.observe({...base,simulation_s:100,battlefield_events:[sam1]},true);
  const p1=events.pending(c0,()=>true,false,undefined,owner);
  assert.deepEqual(p1,{immediate:[sam1],deferred:[]});
  events.acknowledgeWarnings(p1.immediate,owner);
  const c1=events.cursor;
  // Repeat SAM warning on same formation within 45s is deferred, while an air-launched missile warning wakes immediately.
  const sam2={sequence:2,kind:'own_unit_sam_inbound',actor_id:'a2',simulation_s:115};
  const aam={sequence:3,kind:'own_unit_missile_inbound',actor_id:'a2',simulation_s:116};
  events.observe({...base,simulation_s:116,battlefield_events:[sam2,aam]},true);
  assert.deepEqual(events.pending(c1,()=>true,false,undefined,owner),{immediate:[aam],deferred:[sam2]});
  events.acknowledgeWarnings([aam],owner);
  const c2=events.cursor;
  // After 45s SAM cooldown, a fresh SAM warning wakes immediately again.
  const sam3={sequence:4,kind:'own_unit_sam_inbound',actor_id:'a2',simulation_s:146};
  events.observe({...base,simulation_s:146,battlefield_events:[sam3]},true);
  assert.deepEqual(events.pending(c2,()=>true,false,undefined,owner),{immediate:[sam3],deferred:[]});
});

test('target_fix_lost and target_fix_regained collapse within-batch flicker and respect per-track cooldown',()=>{
  const events=new MissionEvents();
  const sub={actor_id:'sub-1',kind:2,position:point(0),native_route:[{attack:{track_id:'cv'}}]};
  const cvFixed=contact('cv',1,3,3);
  const cvDormant={...cvFixed,details:{...cvFixed.details,track_state:2}};
  const fixed=(t:number)=>({session_id:'link',scene_generation:1,simulation_s:t,snapshot_sequence:t,own_units:[sub],contacts:[cvFixed]});
  const dormant=(t:number)=>({session_id:'link',scene_generation:1,simulation_s:t,snapshot_sequence:t,own_units:[sub],contacts:[cvDormant]});
  events.setOwners({'sub-1':'Sub'});
  events.observe(fixed(10),true);
  // First fix loss wakes immediately.
  const c0=events.cursor;
  events.observe(dormant(20),true);
  const p0=events.pending(c0,id=>id==='sub-1',false,new Set(['cv']),'Sub');
  assert.deepEqual(p0.immediate.map(e=>e.kind),['target_fix_lost']);
  events.acknowledgeTargetFixChanges(p0.immediate,'Sub');
  // Production keeps cursor unadvanced while only deferred events exist.
  const c1=events.cursor;
  events.observe(fixed(35),true);
  const p1=events.pending(c1,id=>id==='sub-1',false,new Set(['cv']),'Sub');
  assert.deepEqual(p1.immediate,[],'quick regain within 30s flip cooldown is deferred');
  assert.deepEqual(p1.deferred.map(e=>e.kind),['target_fix_regained']);
  // Flicker back to lost at t=40 cancels the unadvanced regained@35 into net-zero change, even later at t=52.
  events.observe(dormant(40),true);
  events.observe(dormant(52),true);
  const p2=events.pending(c1,id=>id==='sub-1',false,new Set(['cv']),'Sub');
  assert.deepEqual(p2.immediate,[],'even flip pair stays suppressed even after flip cooldown passes');
  assert.deepEqual(p2.deferred.map(e=>e.kind),['target_fix_regained','target_fix_lost']);
  // Regain after 30s flip cooldown (20 -> 55) delivers only the final net event immediately.
  events.observe(fixed(55),true);
  const p3=events.pending(c1,id=>id==='sub-1',false,new Set(['cv']),'Sub');
  assert.deepEqual(p3.immediate.map(e=>[e.kind,e.simulation_s]),[['target_fix_regained',55]]);
  assert.equal(p3.deferred.length,2);
  events.acknowledgeTargetFixChanges(p3.immediate,'Sub');
  // A stable transition that starts inside the 30s flip cooldown matures and wakes once cooldown expires.
  const c2=events.cursor;
  events.observe(dormant(70),true);
  assert.deepEqual(events.pending(c2,id=>id==='sub-1',false,new Set(['cv']),'Sub').immediate,[],'loss 15s after regain is deferred');
  events.observe(dormant(86),true);
  assert.deepEqual(events.pending(c2,id=>id==='sub-1',false,new Set(['cv']),'Sub').immediate.map(e=>[e.kind,e.simulation_s]),[['target_fix_lost',70]],
    'stable fix loss matures and wakes once 30s flip cooldown passes');
  // Within-batch even flip (lost -> regained) cancels out; odd flips deliver only the final net event.
  const c3=events.cursor;
  events.observe(fixed(160),true);
  events.observe(dormant(162),true);
  assert.deepEqual(events.pending(c3,id=>id==='sub-1',false,new Set(['cv']),'Sub').immediate,[]);
  events.observe(fixed(164),true);
  assert.deepEqual(events.pending(c3,id=>id==='sub-1',false,new Set(['cv']),'Sub').immediate.map(e=>[e.kind,e.simulation_s]),[['target_fix_regained',164]]);
});

test('own_weapon_intercepted bundles offensive salvo losses per owner, suppresses AAW missile self-intercepts, and throttles repeats',()=>{
  const events=new MissionEvents();
  const ship=(actor_id:string)=>({actor_id,kind:1,position:point(0)});
  const surfaceTarget={track_id:'track-ship',affiliation:3,location_kind:1,position_estimate:point(0.5),age_sim_s:0.5,details:{identification:3,track_state:1,reported_type:'surface'}};
  const missileTarget={track_id:'track-msl',affiliation:3,location_kind:1,position_estimate:point(0.1),age_sim_s:0.5,details:{identification:3,track_state:1,reported_type:'missile'}};
  const frame=(seq:number,inFlight:Row[],bfEvents:Row[]=[])=>({session_id:'link',scene_generation:1,simulation_s:seq,snapshot_sequence:seq,
    own_units:[ship('a'),ship('b')],contacts:[surfaceTarget,missileTarget],own_weapons_in_flight:inFlight,battlefield_events:bfEvents});
  events.setOwners({a:'SAG',b:'SAG'});
  events.observe(frame(1,[]),true);

  // 1) Single offensive Harpoon intercepted -> wakes SAG immediately with target track_id; does not wake Theater.
  const c0=events.cursor;
  events.observe(frame(2,[{shot_id:'s1',launcher_id:'a',name:'RGM-84A',target_track_id:'track-ship'}]),true);
  events.observe(frame(3,[],[{sequence:1,kind:'own_weapon_intercepted',simulation_s:3,launcher_id:'a',shot_id:'s1',weapon_name:'RGM-84A'}]),true);
  const sag1=events.pending(c0,id=>id==='a'||id==='b',false,new Set(),'SAG');
  assert.deepEqual(sag1.immediate,[{kind:'own_weapon_intercepted',simulation_s:3,weapon_name:'RGM-84A',count:1,launcher_id:'a',track_id:'track-ship'}]);
  assert.deepEqual(events.pending(c0,()=>false,true).immediate.filter(e=>e.kind==='own_weapon_intercepted'),[],'delegated offensive intercept does not wake Theater');

  // 2) Repeat offensive intercept within 45s cooldown is deferred instead of waking again.
  const c1=events.cursor;
  events.observe(frame(20,[{shot_id:'s2',launcher_id:'a',name:'RGM-84A',target_track_id:'track-ship'}]),true);
  events.observe(frame(21,[],[{sequence:2,kind:'own_weapon_intercepted',simulation_s:21,launcher_id:'a',shot_id:'s2',weapon_name:'RGM-84A'}]),true);
  const sagCooldown=events.pending(c1,id=>id==='a'||id==='b',false,new Set(),'SAG');
  assert.deepEqual(sagCooldown.immediate,[],'repeat intercept within 45s cooldown stays deferred');
  assert.equal(sagCooldown.deferred.filter(e=>e.kind==='own_weapon_intercepted').length,1);

  // 3) Multi-missile salvo (SS-N-9) holds while sibling shots remain in flight, then emits ONE bundled alert.
  const c2=events.cursor;
  const ssn=(shot_id:string,launcher_id:string)=>({shot_id,launcher_id,name:'SS-N-9',target_track_id:'track-ship'});
  events.observe(frame(100,[ssn('m1','a'),ssn('m2','a'),ssn('m3','b')]),true);
  events.observe(frame(105,[ssn('m2','a'),ssn('m3','b')],[{sequence:3,kind:'own_weapon_intercepted',simulation_s:105,launcher_id:'a',shot_id:'m1',weapon_name:'SS-N-9'}]),true);
  assert.deepEqual(events.pending(c2,id=>id==='a'||id==='b',false,new Set(),'SAG').immediate,[],'held while sibling SS-N-9s are still in flight');
  events.observe(frame(110,[ssn('m3','b')],[{sequence:4,kind:'own_weapon_intercepted',simulation_s:110,launcher_id:'a',shot_id:'m2',weapon_name:'SS-N-9'}]),true);
  assert.deepEqual(events.pending(c2,id=>id==='a'||id==='b',false,new Set(),'SAG').immediate,[],'still held while final SS-N-9 is in flight');
  events.observe(frame(115,[],[{sequence:5,kind:'own_weapon_intercepted',simulation_s:115,launcher_id:'b',shot_id:'m3',weapon_name:'SS-N-9'}]),true);
  assert.deepEqual(events.pending(c2,id=>id==='a'||id==='b',false,new Set(),'SAG').immediate,
    [{kind:'own_weapon_intercepted',simulation_s:115,weapon_name:'SS-N-9',count:3,launcher_id:'a',launcher_ids:['a','b'],track_id:'track-ship'}]);

  // 4) Defensive AAW missile-on-missile self-intercept is ignored.
  const c3=events.cursor;
  events.observe(frame(200,[{shot_id:'sam1',launcher_id:'a',name:'RIM-66C',target_track_id:'track-msl'}]),true);
  events.observe(frame(202,[],[{sequence:6,kind:'own_weapon_intercepted',simulation_s:202,launcher_id:'a',shot_id:'sam1',weapon_name:'RIM-66C'}]),true);
  assert.deepEqual(events.pending(c3,id=>id==='a'||id==='b',false,new Set(),'SAG').immediate,[],'AAW interceptor targeting missile does not trigger wake');
});

test('Theater digests coastal land clusters and slow unmarked surface craft near a Theater helicopter',()=>{
  const events=new MissionEvents();
  const cruiser=stocked('cruiser',12),helo={...unit('helo',0.2),kind:4};
  events.setOwners({cruiser:'TU'});
  const base={session_id:'link',scene_generation:1,simulation_s:0,snapshot_sequence:1,own_units:[cruiser,helo],contacts:[]};
  events.observe(base,true);
  let seq=1;
  const step=(at:number,contacts:Row[])=>{
    const c=events.cursor;
    events.observe({...base,simulation_s:at,snapshot_sequence:++seq,contacts},true);
    return events.pending(c,id=>id==='helo',true).immediate;
  };
  const land=(id:string,lon:number,aff=3,ident=3,label?:string)=>({
    track_id:id,affiliation:aff,location_kind:1,position_estimate:point(lon),age_sim_s:1,uncertainty_radius_nmi:0.1,
    details:{identification:ident,track_state:1,reported_type:'land'},...(label?{classification:{label}}:{})});
  const boat=(id:string,lon:number,speed:number,aff=0,ident=1)=>({
    track_id:id,affiliation:aff,location_kind:1,position_estimate:point(lon),age_sim_s:1,uncertainty_radius_nmi:0.1,
    reported_motion:{speed_knots:speed},details:{identification:ident,track_state:1,reported_type:'surface'}});

  // Land cluster within 20 nmi of Theater helicopter still digests under delegated TU and retains past 300s.
  const b1=step(10,[land('b1',-0.05,3,3,'Medium AAA')]);
  assert.equal(events.theaterDigest.shouldWake(b1),true,'first coastal battery wakes Theater once');
  events.theaterDigest.delivered(b1,10);
  assert.equal(events.theaterDigest.shouldWake(step(20,[land('b1',-0.05,3,3,'Medium AAA'),land('b2',-0.06,3,3,'Medium AAA')])),false,
    'second same-class coastal battery in delegated sector stays suppressed even within 20 nmi of Theater helo');
  assert.equal(events.theaterDigest.shouldWake(step(450,[land('b1',-0.05,3,3,'Medium AAA'),land('b3',-0.07,0,1)])),false,
    'unidentified land blip in already-heard coastal sector stays suppressed past 300s');

  // Slow unmarked surface craft (sampans) within 20 nmi of Theater helicopter digest instead of bypassing on close air range.
  const s1=step(500,[boat('sampan-1',-0.02,3)]);
  assert.equal(events.theaterDigest.shouldWake(s1),true,'first unknown fishing boat wakes Theater once');
  events.theaterDigest.delivered(s1,500);
  assert.equal(events.theaterDigest.shouldWake(step(520,[boat('sampan-1',-0.02,3),boat('sampan-2',-0.03,2.5)])),false,
    'subsequent slow unmarked sampans near Theater helicopter stay suppressed');
  // Fast unmarked surface craft (PT boat) within 20 nmi of Theater helicopter still bypasses digest and wakes immediately.
  assert.equal(events.theaterDigest.shouldWake(step(530,[boat('sampan-1',-0.02,3),boat('pt-1',-0.03,40)])),true,
    'fast unmarked patrol craft near Theater helicopter still wakes immediately');
});

test('ContactBubbles skips visual_detection on already-plotted land tracks and keeps visual latch across LOS flicker',()=>{
  const events=new MissionEvents();
  const aaw=stocked('aaw',20);
  events.setOwners({aaw:'AAW'});
  let seq=0;
  const base=(t:number,contacts:Row[])=>({session_id:'link',scene_generation:1,simulation_s:t,snapshot_sequence:++seq,own_units:[aaw],contacts});
  events.observe(base(1,[]),true);
  const shore=(withVisual:boolean,withThreat=false)=>({
    track_id:'shore-1',affiliation:3,location_kind:1,position_estimate:point(0.2),age_sim_s:1,uncertainty_radius_nmi:0.1,
    details:{identification:3,track_state:1,reported_type:'land',detections_known:true,
      detections:withVisual?[{source:'local',observer_actor_id:'aaw',sensor_label:'Visual',age_sim_s:0}]:[]},
    classification:{basis:1,label:'Coastal Artillery',...(withThreat?{possible_weapon_ranges:[{target_role:'ASuW',weapon_name:'B-13 Gun',range_nmi:13.8}]}:{})},
  });
  const c0=events.cursor;
  events.observe(base(2,[shore(true,false)]),true);
  assert.deepEqual(events.pending(c0,id=>id==='aaw',false,new Set(),'AAW').immediate,[],'visual sighting of plotted land target does not wake unrelated AAW group');
  const c1=events.cursor;
  events.observe(base(3,[shore(true,true)]),true);
  assert.deepEqual(events.pending(c1,id=>id==='aaw',false,new Set(),'AAW').immediate.map(e=>e.reasons[0].kind),['potential_threat'],
    'coastal battery within threat range still wakes via potential_threat');

  // Mobile visual contact wakes once and does not re-wake after 60s of non-visual while still plotted.
  const surf=(withVisual:boolean)=>({
    track_id:'boat-1',affiliation:3,location_kind:1,position_estimate:point(2),age_sim_s:1,uncertainty_radius_nmi:0.1,
    details:{identification:1,track_state:1,reported_type:'surface',detections_known:true,
      detections:withVisual?[{source:'local',observer_actor_id:'aaw',sensor_label:'Visual',age_sim_s:0}]:[]},
  });
  const c2=events.cursor;
  events.observe(base(10,[surf(true)]),true);
  assert.equal(events.pending(c2,id=>id==='aaw',false,new Set(),'AAW').immediate.length,1);
  events.observe(base(50,[surf(false)]),true);
  const c3=events.cursor;
  events.observe(base(90,[surf(true)]),true);
  assert.deepEqual(events.pending(c3,id=>id==='aaw',false,new Set(),'AAW').immediate,[],'visual LOS flicker on a continuously tracked surface contact does not re-wake');
});

test('ongoing gunfire warnings and unchanged-damage hits back off progressively while keeping missiles and damage escalation immediate',()=>{
  const events=new MissionEvents();
  const ship=(dmg='undamaged')=>({actor_id:'okc',kind:1,position:point(0),tactical_state:{damage_state:dmg,formation_id:'f1'}});
  const base=(t:number,dmg='undamaged',evs:Row[]=[]):Row=>({session_id:'link',scene_generation:1,simulation_s:t,snapshot_sequence:t,own_units:[ship(dmg)],contacts:[],battlefield_events:evs});
  events.setOwners({okc:'TU'});
  events.observe(base(1),true);

  // First gunfire warning wakes and can steer; repeat within 120s is deferred; second wakes at 125s without steering; next cooldown is 240s.
  const g1={sequence:1,kind:'own_unit_under_fire',actor_id:'okc',simulation_s:10};
  let c=events.cursor;events.observe(base(10,'undamaged',[g1]),true);
  const p1=events.pending(c,()=>true,false,undefined,'TU');
  assert.deepEqual(p1.immediate,[g1]);
  assert.equal(events.shouldSteerWarning(g1,'TU'),true,'first gunfire warning may steer');
  events.acknowledgeWarnings(p1.immediate,'TU');

  const g2={sequence:2,kind:'own_unit_under_fire',actor_id:'okc',simulation_s:70};
  c=events.cursor;events.observe(base(70,'undamaged',[g2]),true);
  assert.deepEqual(events.pending(c,()=>true,false,undefined,'TU').immediate,[],'repeat gunfire within 120s stays deferred');

  const g3={sequence:3,kind:'own_unit_under_fire',actor_id:'okc',simulation_s:135};
  c=events.cursor;events.observe(base(135,'undamaged',[g3]),true);
  const p3=events.pending(c,()=>true,false,undefined,'TU');
  assert.deepEqual(p3.immediate,[g3]);
  assert.equal(events.shouldSteerWarning(g3,'TU'),false,'ongoing repeat gunfire does not mid-turn steer');
  events.acknowledgeWarnings(p3.immediate,'TU');

  const g4={sequence:4,kind:'own_unit_under_fire',actor_id:'okc',simulation_s:260};
  c=events.cursor;events.observe(base(260,'undamaged',[g4]),true);
  assert.deepEqual(events.pending(c,()=>true,false,undefined,'TU').immediate,[],'third gunfire warning backs off to 240s');

  // Unchanged-damage hits back off 30s -> 120s -> 240s, and reset streak when damage worsens.
  const h1={sequence:5,kind:'own_unit_hit',actor_id:'okc',simulation_s:300};
  c=events.cursor;events.observe(base(300,'light',[h1]),true);
  const hp1=events.pending(c,()=>true,false,undefined,'TU');
  assert.deepEqual(hp1.immediate.map(e=>e.kind),['own_unit_damage_changed','own_unit_hit']);
  events.acknowledgeHits(hp1.immediate,'TU');

  const h2={sequence:6,kind:'own_unit_hit',actor_id:'okc',simulation_s:335};
  c=events.cursor;events.observe(base(335,'light',[h2]),true);
  const hp2=events.pending(c,()=>true,false,undefined,'TU');
  assert.deepEqual(hp2.immediate,[h2],'second hit after 30s still wakes immediately');
  events.acknowledgeHits(hp2.immediate,'TU');

  const h3={sequence:7,kind:'own_unit_hit',actor_id:'okc',simulation_s:400};
  c=events.cursor;events.observe(base(400,'light',[h3]),true);
  assert.deepEqual(events.pending(c,()=>true,false,undefined,'TU').immediate,[],'third unchanged-damage hit within 120s stays deferred');

  const h4={sequence:8,kind:'own_unit_hit',actor_id:'okc',simulation_s:420};
  c=events.cursor;events.observe(base(420,'moderate',[h4]),true);
  assert.deepEqual(events.pending(c,()=>true,false,undefined,'TU').immediate.map(e=>e.kind),['own_unit_damage_changed','own_unit_hit'],
    'damage escalation wakes immediately and resets the hit backoff streak');
});

test('deck_group_ready wakes only Theater on ready transitions, ignores opening/held/player decks, and respects launches_disabled',()=>{
  const events=new MissionEvents();
  const ddg=(groups:Row[],extra:Row={})=>({actor_id:'ddg-1',kind:1,identity:{display_name:'Spruance'},position:point(0),
    tactical_state:{flight_deck:{deck_kind:'helipad',pending_groups:groups,...extra}}});
  const playerCv=(groups:Row[])=>({actor_id:'cv-p',kind:1,player_controlled:true,identity:{display_name:'Player CV'},position:point(0),
    tactical_state:{flight_deck:{deck_kind:'carrier',pending_groups:groups}}});
  let seq=0;
  const frame=(t:number,units:Row[])=>({session_id:'link',scene_generation:1,simulation_s:t,snapshot_sequence:++seq,own_units:units,contacts:[]});
  events.setOwners({'ddg-1':'SAG'});

  // Opening baseline has launch-0 already ready -> seeded, does not fire a spurious wake.
  const ready0={launch_id:'launch-0',name:'SH-60B',loadout_name:'ASW',count:1,phase:'ready',launch_allowed:false};
  const prep1={launch_id:'launch-1',name:'SH-60B',loadout_name:'Surface Search',count:1,phase:'preparing',launch_allowed:false};
  events.observe(frame(0,[ddg([ready0,prep1]),playerCv([])]),true);
  assert.deepEqual(events.pending(0,()=>false,true).immediate,[]);

  // launch-1 transitions to ready -> wakes Theater ONLY (NOT SAG which owns ddg-1).
  const c0=events.cursor;
  const ready1={...prep1,phase:'ready'};
  events.observe(frame(60,[ddg([ready0,ready1]),playerCv([{launch_id:'p-1',name:'F-14A',loadout_name:'CAP',count:2,phase:'ready',launch_allowed:false}])]),true);
  assert.deepEqual(events.pending(c0,()=>false,true).immediate,[
    {kind:'deck_group_ready',simulation_s:60,deck_actor_id:'ddg-1',name:'Spruance',launch_id:'launch-1',aircraft_name:'SH-60B',loadout_name:'Surface Search',count:1},
  ]);
  assert.deepEqual(events.pending(c0,id=>id==='ddg-1',false,undefined,'SAG').immediate,[],'delegated ship owner must not wake for Theater-only deck readiness');

  // Leaving launch-1 held across a launches_disabled flicker does not re-fire; a new group ready while launches_disabled wakes once launches re-enable.
  const ready2={launch_id:'launch-2',name:'SH-60B',loadout_name:'ASW',count:1,phase:'ready',launch_allowed:false};
  const c1=events.cursor;
  events.observe(frame(90,[ddg([ready0,ready1,ready2],{launches_disabled:true})]),true);
  assert.deepEqual(events.pending(c1,()=>false,true).immediate,[],'launches_disabled holds deck_group_ready until authorizable');
  const c2=events.cursor;
  events.observe(frame(120,[ddg([ready0,ready1,ready2],{launches_disabled:false})]),true);
  assert.deepEqual(events.pending(c2,()=>false,true).immediate.map(e=>e.launch_id),['launch-2'],'only newly authorizable group wakes; previously held groups stay silent');

  // Rewind re-seeds readyDeckGroups silently instead of re-emitting already-ready groups.
  const cRewind=events.cursor;
  events.observe({session_id:'link',scene_generation:1,simulation_s:10,snapshot_sequence:1,own_units:[ddg([ready0,ready1,ready2])],contacts:[]},true);
  assert.deepEqual(events.pending(cRewind,()=>false,true).immediate,[],'rewind must not re-emit already-ready deck groups');
  seq=1;

  // Overflowing the ring with Theater-only deck events never forces an unrelated task group into gap recovery.
  const taskCursor=events.cursor;
  for(let i=0;i<140;i++){
    events.observe(frame(200+i,[ddg([{launch_id:`spam-${i}`,name:'SH-60B',loadout_name:'ASW',count:1,phase:'ready',launch_allowed:false}])]),true);
  }
  assert.equal(events.hasGap(taskCursor,'SAG'),false,'theaterOnly eviction must not force task group gap recovery');
  assert.equal(events.hasGap(taskCursor),true,'Theater still sees gap when its own events evict');
});

test('salvo_resolved coalesces offensive ASM/torpedo/bomb outcomes, handles grace ticks, handoffs, dead launchers, and skips defensive AAW/gunfire',()=>{
  const events=new MissionEvents();
  const ship=(actor_id:string,extra:Row={})=>({actor_id,kind:1,position:point(0),...extra});
  const surfaceTarget={track_id:'track-ship',affiliation:3,location_kind:1,position_estimate:point(0.5),age_sim_s:0.5,details:{identification:3,track_state:1,reported_type:'surface'}};
  const airTarget={track_id:'track-air',affiliation:3,location_kind:1,position_estimate:point(0.3),age_sim_s:0.5,details:{identification:3,track_state:1,reported_type:'aircraft'}};
  const missileTarget={track_id:'track-msl',affiliation:3,location_kind:1,position_estimate:point(0.1),age_sim_s:0.5,details:{identification:3,track_state:1,reported_type:'missile'}};
  const frame=(seq:number,inFlight:Row[],bfEvents:Row[]=[],units:Row[]=[ship('a'),ship('b'),ship('p',{player_controlled:true})])=>({session_id:'link',scene_generation:1,simulation_s:seq,snapshot_sequence:seq,
    own_units:units,contacts:[surfaceTarget,airTarget,missileTarget],own_weapons_in_flight:inFlight,battlefield_events:bfEvents});
  events.setOwners({a:'SAG',b:'SAG',p:'Player'});
  events.observe(frame(1,[]),true);

  // 1) Multi-ship ASM salvo: 1 hit (target survives), 1 miss -> held while h2 flies, then 1-snapshot grace before finalizing unresolved miss.
  const c0=events.cursor;
  const asm=(shot_id:string,launcher_id:string)=>({shot_id,launcher_id,name:'RGM-84A',weapon_domain:'missile',weapon_type:'ASM',target_track_id:'track-ship'});
  events.observe(frame(10,[asm('h1','a'),asm('h2','b')]),true);
  events.observe(frame(15,[asm('h2','b')],[{sequence:1,kind:'weapon_hit',simulation_s:15,shot_id:'h1',launcher_id:'a',track_id:'track-ship'}]),true);
  assert.deepEqual(events.pending(c0,id=>id==='a'||id==='b',false,new Set(),'SAG').immediate,[],'held while h2 is still in flight');
  events.observe(frame(20,[]),true);
  assert.deepEqual(events.pending(c0,id=>id==='a'||id==='b',false,new Set(),'SAG').immediate,[],'held 1 grace snapshot in case late weapon_hit lands');
  events.observe(frame(21,[]),true);
  assert.deepEqual(events.pending(c0,id=>id==='a'||id==='b',false,new Set(),'SAG').immediate,[
    {kind:'salvo_resolved',simulation_s:20,weapon_name:'RGM-84A',count:2,hits:1,unresolved:1,launcher_id:'a',launcher_ids:['a','b'],track_id:'track-ship'},
  ]);
  assert.deepEqual(events.pending(c0,()=>false,true).immediate,[],'delegated salvo_resolved does not wake Theater');

  // 2) Repeat salvo_resolved within 45s cooldown is deferred; late weapon_hit on the grace tick is accurately credited.
  const c1=events.cursor;
  events.observe(frame(40,[asm('h3','a')]),true);
  events.observe(frame(45,[]),true);
  events.observe(frame(46,[],[{sequence:2,kind:'weapon_hit',simulation_s:46,shot_id:'h3',launcher_id:'a',track_id:'track-ship'}]),true);
  const cd=events.pending(c1,id=>id==='a',false,new Set(),'SAG');
  assert.deepEqual(cd.immediate,[]);
  const deferredSalvo=cd.deferred.filter(e=>e.kind==='salvo_resolved');
  assert.equal(deferredSalvo.length,1);
  assert.equal(deferredSalvo[0].hits,1,'late weapon_hit on grace tick credited');

  // 3) Target confirmed destroyed wakes SAG via contact_destroyed even WITHOUT watch/activeTargetTracks and suppresses duplicate salvo_resolved.
  const c2=events.cursor;
  const torp={shot_id:'t1',launcher_id:'a',name:'Mk 48',weapon_domain:'torpedo',weapon_type:'Torpedo',target_track_id:'track-ship'};
  events.observe(frame(100,[torp]),true);
  events.observe(frame(110,[],[
    {sequence:3,kind:'weapon_hit',simulation_s:110,shot_id:'t1',launcher_id:'a',track_id:'track-ship'},
    {sequence:4,kind:'contact_destroyed',simulation_s:110,track_id:'track-ship'},
  ]),true);
  assert.deepEqual(events.pending(c2,id=>id==='a',false,new Set(),'SAG').immediate.map(e=>e.kind),['contact_destroyed'],
    'standoff salvo launcher wakes via contact_destroyed without needing watch and suppresses duplicate salvo_resolved');

  // 4) Mixed intercept+hit resolves immediately (all shots accounted for) and emits both.
  const c3=events.cursor;
  events.observe(frame(200,[asm('m1','a'),asm('m2','a')]),true);
  events.observe(frame(210,[],[
    {sequence:5,kind:'own_weapon_intercepted',simulation_s:210,shot_id:'m1',launcher_id:'a',weapon_name:'RGM-84A'},
    {sequence:6,kind:'weapon_hit',simulation_s:210,shot_id:'m2',launcher_id:'a',track_id:'track-ship'},
  ]),true);
  const mixed=events.pending(c3,id=>id==='a',false,new Set(),'SAG').immediate;
  assert.deepEqual(mixed.map(e=>e.kind),['own_weapon_intercepted','salvo_resolved']);
  assert.deepEqual(mixed[1],{kind:'salvo_resolved',simulation_s:210,weapon_name:'RGM-84A',count:2,hits:1,intercepted:1,launcher_id:'a',track_id:'track-ship'});

  // 5) Staggered pure-intercept salvo (>30s): early flush throttles final intercept batch, so salvo_resolved wakes SAG on completion.
  const cStag=events.cursor;
  events.observe(frame(300,[asm('st1','a'),asm('st2','a'),asm('st3','a')]),true);
  events.observe(frame(305,[asm('st2','a'),asm('st3','a')],[{sequence:7,kind:'own_weapon_intercepted',simulation_s:305,shot_id:'st1',launcher_id:'a',weapon_name:'RGM-84A'}]),true);
  events.observe(frame(336,[asm('st3','a')],[{sequence:8,kind:'own_weapon_intercepted',simulation_s:336,shot_id:'st2',launcher_id:'a',weapon_name:'RGM-84A'}]),true);
  assert.equal(events.pending(cStag,id=>id==='a',false,new Set(),'SAG').immediate.filter(e=>e.kind==='own_weapon_intercepted').length,1);
  const cStagEnd=events.cursor;
  events.observe(frame(345,[],[{sequence:9,kind:'own_weapon_intercepted',simulation_s:345,shot_id:'st3',launcher_id:'a',weapon_name:'RGM-84A'}]),true);
  const stagEnd=events.pending(cStagEnd,id=>id==='a',false,new Set(),'SAG').immediate;
  assert.deepEqual(stagEnd,[{kind:'salvo_resolved',simulation_s:345,weapon_name:'RGM-84A',count:3,hits:0,intercepted:3,launcher_id:'a',track_id:'track-ship'}]);

  // 6) Defensive SAMs vs air/missile, AAMs vs air, gun shells, rockets, and player-controlled shots are excluded; anti-surface SM-2, LGBs, and RBUs are included.
  const c4=events.cursor;
  events.observe(frame(400,[
    {shot_id:'sam-air',launcher_id:'a',name:'RIM-66C',weapon_domain:'missile',weapon_type:'SAM',target_track_id:'track-air'},
    {shot_id:'sam-msl',launcher_id:'a',name:'RIM-66C',weapon_domain:'missile',weapon_type:'SAM',target_track_id:'track-msl'},
    {shot_id:'aam-air',launcher_id:'a',name:'AIM-54A',weapon_domain:'missile',weapon_type:'AR AAM',target_track_id:'track-air'},
    {shot_id:'shell-1',launcher_id:'a',name:'127mm',weapon_domain:'unknown',weapon_type:'Projectile',target_track_id:'track-ship'},
    {shot_id:'moss-1',launcher_id:'a',name:'Mk 57 MOSS',weapon_domain:'unknown',weapon_type:'MOSS'},
    {shot_id:'player-asm',launcher_id:'p',name:'RGM-84A',weapon_domain:'missile',weapon_type:'ASM',target_track_id:'track-ship'},
  ]),true);
  events.observe(frame(410,[]),true);
  events.observe(frame(411,[]),true);
  assert.deepEqual(events.pending(c4,id=>id==='a'||id==='b'||id==='p',false,new Set(),'SAG').immediate,[],'defensive AAW, gunfire, and player shots do not emit salvo_resolved');

  const c5=events.cursor;
  events.observe(frame(450,[
    {shot_id:'sm2-asuw',launcher_id:'a',name:'RIM-66C',weapon_domain:'missile',weapon_type:'SAM',target_track_id:'track-ship'},
    {shot_id:'lgb-1',launcher_id:'b',name:'GBU-12',weapon_domain:'unknown',weapon_type:'LGB'},
    {shot_id:'rbu-1',launcher_id:'b',name:'RGB-60',weapon_domain:'unknown',weapon_type:'RBU'},
  ]),true);
  events.observe(frame(460,[]),true);
  events.observe(frame(461,[]),true);
  assert.deepEqual(events.pending(c5,id=>id==='a'||id==='b',false,new Set(),'SAG').immediate.map(e=>[e.kind,e.weapon_name,e.unresolved]),[
    ['salvo_resolved','RIM-66C',1],
    ['salvo_resolved','GBU-12',1],
    ['salvo_resolved','RGB-60',1],
  ]);

  // 7) Mid-salvo player_controlled transition drops the player's shots cleanly without emitting a phantom miss.
  const c6=events.cursor;
  events.observe(frame(520,[asm('pc1','a')]),true);
  events.observe(frame(525,[asm('pc1','a')],[],[ship('a',{player_controlled:true}),ship('b')]),true);
  events.observe(frame(526,[],[],[ship('a',{player_controlled:true}),ship('b')]),true);
  assert.deepEqual(events.pending(c6,id=>id==='a'||id==='b',false,new Set(),'SAG').immediate,[],'player takeover mid-salvo must not emit phantom miss');

  // 8) Dead/pruned launcher from a multi-unit group routes salvo_resolved to the surviving task group, not Theater.
  const c7=events.cursor;
  events.observe(frame(600,[asm('dead1','a')]),true);
  events.setOwners({b:'SAG',p:'Player'});
  events.observe(frame(610,[],[],[ship('b'),ship('p',{player_controlled:true})]),true);
  events.observe(frame(611,[],[],[ship('b'),ship('p',{player_controlled:true})]),true);
  assert.equal(events.pending(c7,id=>id==='b',false,new Set(),'SAG').immediate.filter(e=>e.kind==='salvo_resolved').length,1,'surviving group receives salvo_resolved after launcher pruned');
  assert.equal(events.pending(c7,id=>id!=='b'&&id!=='p',true).immediate.filter(e=>e.kind==='salvo_resolved').length,0,'Theater does not steal pruned task launcher salvo');
});

test('own_aircraft_bingo_fuel wakes on unexpected BingoFuel, suppresses already-RTB aircraft, and coalesces formation peers even if BingoFuel clears following_formation',()=>{
  const events=new MissionEvents();
  const air=(actor_id:string,activity:string,extra:Row={})=>({
    actor_id,kind:3,identity:{display_name:actor_id},position:point(0),
    tactical_state:{in_flight:true,activity,fuel_remaining_pct:18.5,formation_id:'f-cap',following_formation:true,...extra},
  });
  let seq=0;
  const frame=(t:number,units:Row[])=>({session_id:'link',scene_generation:1,simulation_s:t,snapshot_sequence:++seq,own_units:units,contacts:[]});
  events.setOwners({f1:'CAP',f2:'CAP',f3:'CAP',f4:'CAP',fp:'Player'});
  events.observe(frame(1,[
    air('f1','CAP',{is_leader:true,following_formation:undefined}),
    air('f2','CAP'),
    air('f3','CAP',{following_formation:false}),
    air('f4','ReturnToBase',{formation_id:'f-other'}),
    {...air('fp','CAP',{formation_id:'f-p'}),player_controlled:true},
  ]),true);

  // f1 hits BingoFuel -> wakes CAP; f4 (already RTB) and fp (player-controlled) stay silent.
  const c0=events.cursor;
  events.observe(frame(10,[
    air('f1','BingoFuel',{is_leader:true,following_formation:undefined}),
    air('f2','CAP'),
    air('f3','CAP',{following_formation:false}),
    air('f4','BingoFuel',{formation_id:'f-other'}),
    {...air('fp','BingoFuel',{formation_id:'f-p'}),player_controlled:true},
  ]),true);
  assert.deepEqual(events.pending(c0,id=>id!=='fp',false,undefined,'CAP').immediate,[
    {kind:'own_aircraft_bingo_fuel',simulation_s:10,actor_id:'f1',name:'f1',fuel_remaining_pct:18.5},
  ]);

  // Wingman f2 enters BingoFuel 5s later (even if Sea Power clears following_formation on BingoFuel entry) -> deferred; detached f3 wakes independently.
  const c1=events.cursor;
  events.observe(frame(15,[
    air('f1','BingoFuel',{is_leader:true,following_formation:undefined}),
    air('f2','BingoFuel',{following_formation:false}),
    air('f3','BingoFuel',{following_formation:false}),
    air('f4','BingoFuel',{formation_id:'f-other'}),
  ]),true);
  const p1=events.pending(c1,id=>id!=='fp',false,undefined,'CAP');
  assert.deepEqual(p1.immediate.map(e=>e.actor_id),['f3'],'detached wingman wakes independently');
  assert.deepEqual(p1.deferred.map(e=>e.actor_id),['f2'],'in-formation peer within cooldown stays deferred using prior formation membership');
});

test('tiered closing_threat protects unarmed AEW/EW under Theater and Task groups, escalates per vulnerability, coalesces raids by octant, and isolates domains',()=>{
  const events=new MissionEvents();
  const e2c={actor_id:'e2c',kind:3,position:point(0),tactical_state:{in_flight:true,activity:'Loitering'}}; // Theater-held AEW (surface_weapons undefined)
  const f14={actor_id:'f14',kind:3,position:point(0.3),tactical_state:{in_flight:true,doctrine:'tight'},
    surface_weapons:{known:true,entries:[{weapon_id:'aim7',available_rounds:4,weapon_type:'Missile',target_roles:'AAW',reference_range_nmi:25}]}};
  const ea6b={actor_id:'ea6b',kind:3,position:point(0),tactical_state:{in_flight:true},
    surface_weapons:{known:true,entries:[{weapon_id:'harm',available_rounds:2,weapon_type:'Missile',target_roles:'ASuW,Land',reference_range_nmi:60}]}};
  const sub={actor_id:'sub',kind:2,position:point(0),surface_weapons:{known:true,entries:[]}};
  const units=[e2c,f14,ea6b,sub];
  events.setOwners({f14:'Strike',ea6b:'Strike',sub:'Sub'});
  let seq=0;
  const step=(t:number,contacts:Row[],own_units=units)=>{
    const c=events.cursor;
    events.observe({session_id:'link',scene_generation:1,simulation_s:t,snapshot_sequence:++seq,own_units,contacts},true);
    return {
      theater:events.pending(c,id=>id==='e2c',true).immediate,
      strike:events.pending(c,id=>id==='f14'||id==='ea6b',false,undefined,'Strike').immediate,
      sub:events.pending(c,id=>id==='sub',false,undefined,'Sub').immediate,
    };
  };
  const jet=(id:string,lon:number,speed=600,lat=0)=>({
    track_id:id,affiliation:3,location_kind:1,position_estimate:{latitude_deg:lat,longitude_deg:lon},age_sim_s:1,
    uncertainty_radius_nmi:0.1,reported_motion:{speed_knots:speed},details:{identification:1,track_state:1,reported_type:'aircraft'},
  });

  // Opening seed: bandit-open already at 50 nmi from e2c -> seeded silently, does not double-wake on next tick while steady.
  events.observe({session_id:'link',scene_generation:1,simulation_s:0,snapshot_sequence:++seq,own_units:units,contacts:[jet('bandit-open',50/60)]},true);
  assert.deepEqual(step(5,[jet('bandit-open',50/60)]).theater,[],'seeded opening contact holding steady does not wake Theater');

  // 1) Fast unidentified hostile (1200 kts -> 4-min lead = 80 nmi) closes on Theater E-2C and Strike EA-6B from 90 -> 78 nmi.
  step(10,[jet('foxbat',90/60,1200)]);
  const at78=step(20,[jet('foxbat',78/60,1200)]);
  assert.equal(at78.theater[0]?.kind,'contact_became_relevant');
  assert.deepEqual(at78.theater[0]?.reasons,[{kind:'closing_threat',tier:'outer',exposed_actor_ids:['e2c'],vulnerable_actor_ids:['e2c'],min_distance_nmi:78.1}]);
  assert.equal(at78.strike[0]?.reasons[0].kind,'closing_threat');
  assert.deepEqual(at78.strike[0]?.reasons[0].vulnerable_actor_ids,['ea6b'],'unarmed EW wakes at 80 nmi lead-time outer ring');
  assert.deepEqual(at78.sub,[],'submerged submarine ignores overhead hostile aircraft');

  // 2) Receding back out to 82 nmi stays silent (hysteresis + non-closing); closing through 35 nmi escalates to inner!
  assert.deepEqual(step(25,[jet('foxbat',82/60,1200)]).theater,[]);
  const at34=step(40,[jet('foxbat',34/60,1200)]);
  assert.equal(at34.theater[0]?.reasons[0].tier,'inner');
  assert.deepEqual(at34.theater[0]?.reasons[0].vulnerable_actor_ids,['e2c']);

  // 3) Same-octant raid coalescing: second fighter from east crossing 60 nmi 40s later is deferred; fighter from north (>45 deg off axis) wakes immediately!
  step(50,[jet('raid-e',70/60,600),jet('raid-n',0,600,70/60)]);
  const raidE=step(60,[jet('raid-e',58/60,600),jet('raid-n',0,600,65/60)]);
  assert.equal(raidE.theater.filter(e=>e.kind==='contact_became_relevant').length,0,'same-octant outer raid within 120s cooldown is deferred');
  const raidN=step(70,[jet('raid-e',55/60,600),jet('raid-n',0,600,58/60)]);
  assert.equal(raidN.theater.filter(e=>e.kind==='contact_became_relevant').length,1,'new raid from distinct bearing octant wakes immediately');

  // 4) Armed fighter on Weapons Free vs Air does not self-spam closing_threat, while newly exposed unarmed EA-6B still escalates.
  const f14Free={...f14,tactical_state:{in_flight:true,doctrine:'free_air'}};
  const unitsFree=[e2c,f14Free,ea6b,sub];
  step(200,[jet('mig',0.85,600,-0.8)],unitsFree); // ~70 nmi from ea6b, ~60 nmi from f14
  const onlyF14=step(210,[jet('mig',0.65,600,-0.5)],unitsFree); // ~49 nmi from ea6b (still outside? no, wait: sqrt(0.65^2+0.5^2)*60 = 49.2nm) -> inside ea6b!
  assert.equal(onlyF14.strike.filter(e=>e.kind==='contact_became_relevant').length,1);
  assert.deepEqual(onlyF14.strike[0].reasons[0].exposed_actor_ids,['ea6b'],'free_air armed fighter suppressed while vulnerable EA-6B still wakes');

  // 5) Hostile surface ship wakes submerged sub at 30 nmi, does NOT wake airborne E-2C or EA-6B.
  const hostileShip=(lon:number)=>({track_id:'kilo-hunt',affiliation:3,location_kind:1,position_estimate:point(lon),age_sim_s:1,
    details:{identification:1,track_state:1,reported_type:'surface'}});
  step(250,[hostileShip(40/60)]);
  const shipClose=step(260,[hostileShip(28/60)]);
  assert.equal(shipClose.sub[0]?.reasons[0].kind,'closing_threat');
  assert.equal(shipClose.theater.filter(e=>e.kind==='contact_became_relevant').length,0,'airborne E-2C ignores generic hostile surface ship proximity');
});

test('TheaterContactDigest does not suppress fast solo unknown aircraft (>=500 kts)',()=>{
  const events=new MissionEvents();
  const ship=stocked('ship',25),recon={...unit('recon',2),kind:3};
  events.setOwners({ship:'Screen'});
  const base={session_id:'link',scene_generation:1,simulation_s:0,snapshot_sequence:1,own_units:[ship,recon],contacts:[]};
  events.observe(base,true);
  const c0=events.cursor;
  events.observe({...base,simulation_s:10,snapshot_sequence:2,contacts:[{
    ...contact('fast-unk',1,0,1),age_sim_s:1,uncertainty_radius_nmi:0.1,reported_motion:{speed_knots:580},
  }]},true);
  const batch=events.pending(c0,id=>id==='recon',true).immediate;
  assert.equal(events.theaterDigest.shouldWake(batch),true,'fast solo unknown aircraft (>=500 kts) wakes Theater so it can be marked hostile');

  // An established slow unknown air cluster must not suppress a newly arriving fast (>=500 kt) unknown aircraft in the same sector.
  const c1=events.cursor;
  const slow1={...contact('slow-1',1,0,1),age_sim_s:1,uncertainty_radius_nmi:0.1,reported_motion:{speed_knots:220}};
  const slow2={...contact('slow-2',1.02,0,1),age_sim_s:1,uncertainty_radius_nmi:0.1,reported_motion:{speed_knots:220}};
  events.observe({...base,simulation_s:20,snapshot_sequence:3,contacts:[slow1,slow2]},true);
  const b1=events.pending(c1,id=>id==='recon',true).immediate;
  events.theaterDigest.delivered(b1,20);
  events.observe({...base,simulation_s:30,snapshot_sequence:4,contacts:[slow1,slow2,{...slow1,track_id:'slow-3',position_estimate:point(1.01)}]},true);
  events.theaterDigest.delivered(events.pending(c1,id=>id==='recon',true).immediate,30);
  const c2=events.cursor;
  events.observe({...base,simulation_s:40,snapshot_sequence:5,contacts:[slow1,slow2,{...contact('fast-2',1.01,0,1),age_sim_s:1,uncertainty_radius_nmi:0.1,reported_motion:{speed_knots:620}}]},true);
  assert.equal(events.theaterDigest.shouldWake(events.pending(c2,id=>id==='recon',true).immediate),true,
    'established slow unknown air sector must not cover a fast (>=500 kt) unknown aircraft');
});

test('closing_threat handles 1 Hz slow ship closure, takeoff baseline, free_air peer isolation, distant Theater anchors, dead-unit tier recompute, and self-mark suppression',()=>{
  const events=new MissionEvents();
  const ddg={actor_id:'ddg',kind:1,position:point(0),surface_weapons:{known:true,entries:[]}};
  const e2cWest={actor_id:'e2c-w',kind:3,position:point(0),tactical_state:{in_flight:true,activity:'Loitering'}};
  const e2cEast={actor_id:'e2c-e',kind:3,position:point(3),tactical_state:{in_flight:true,activity:'Loitering'}}; // 180 nmi east
  const f14Free={actor_id:'f14-free',kind:3,position:point(0.2),tactical_state:{in_flight:true,doctrine:'free_air'},
    surface_weapons:{known:true,entries:[{weapon_id:'aim9',available_rounds:4,weapon_type:'Missile',target_roles:'AAW',reference_range_nmi:10}]}};
  const f14Tight={actor_id:'f14-tight',kind:3,position:point(0),tactical_state:{in_flight:true,doctrine:'tight'},
    surface_weapons:{known:true,entries:[{weapon_id:'aim9',available_rounds:4,weapon_type:'Missile',target_roles:'AAW',reference_range_nmi:10}]}};
  let seq=0;
  const obs=(t:number,own_units:Row[],contacts:Row[])=>{
    const c=events.cursor;
    events.observe({session_id:'link',scene_generation:1,simulation_s:t,snapshot_sequence:++seq,own_units,contacts},true);
    return c;
  };
  const hShip=(id:string,distNmi:number)=>({track_id:id,affiliation:3,location_kind:1,position_estimate:point(distNmi/60),age_sim_s:1,
    uncertainty_radius_nmi:0.1,details:{identification:1,track_state:1,reported_type:'surface'}});
  const hAir=(id:string,lon:number,lat:number,aff=3)=>({track_id:id,affiliation:aff,location_kind:1,position_estimate:{latitude_deg:lat,longitude_deg:lon},age_sim_s:1,
    uncertainty_radius_nmi:0.1,reported_motion:{speed_knots:600},details:{identification:1,track_state:1,reported_type:'aircraft'}});

  events.setOwners({ddg:'SAG','f14-free':'CAP','f14-tight':'CAP'});
  obs(0,[ddg,e2cWest,e2cEast,f14Free,f14Tight],[]);

  // 1) 1 Hz slow ship (15 kts = 0.0042 nmi/s) creeping across 30 nmi outer ring wakes reliably.
  let wokeSlow=false;
  for(let i=0;i<=20;i++){
    const c=obs(10+i,[ddg],[hShip('slow-dd',30.03-i*0.0042)]);
    const imm=events.pending(c,id=>id==='ddg',false,undefined,'SAG').immediate;
    if(imm.some(e=>e.kind==='contact_became_relevant'&&e.reasons[0]?.kind==='closing_threat'))wokeSlow=true;
  }
  assert.equal(wokeSlow,true,'15 kt hostile ship closing at 1 Hz triggers closing_threat');

  // 2) Suppressed free_air fighter does not block non-suppressed tight peer in the same group.
  obs(100,[f14Free,f14Tight],[hAir('bandit-cap',50/60,0)]); // 38nm from f14-free (suppressed), 50nm from f14-tight
  const cCap=obs(110,[f14Free,f14Tight],[hAir('bandit-cap',38/60,0)]); // now 38nm from f14-tight (<=40nm outer)
  const capWakes=events.pending(cCap,id=>id==='f14-free'||id==='f14-tight',false,undefined,'CAP').immediate;
  assert.equal(capWakes.length,1,'tight peer still wakes despite free_air wingmate inside ring earlier');
  assert.deepEqual(capWakes[0].reasons[0].exposed_actor_ids,['f14-tight']);

  // 3) Distant Theater assets (180 nmi apart) do not suppress each other's north-octant inner raids.
  obs(200,[e2cWest,e2cEast],[hAir('north-w',0,45/60),hAir('north-e',3,45/60)]);
  const cW=obs(210,[e2cWest,e2cEast],[hAir('north-w',0,30/60),hAir('north-e',3,45/60)]);
  assert.equal(events.pending(cW,id=>id==='e2c-w'||id==='e2c-e',true).immediate.filter(e=>e.kind==='contact_became_relevant').length,1);
  const cE=obs(220,[e2cWest,e2cEast],[hAir('north-w',0,30/60),hAir('north-e',3,30/60)]);
  const eWakes=events.pending(cE,id=>id==='e2c-w'||id==='e2c-e',true).immediate.filter(e=>e.kind==='contact_became_relevant');
  assert.equal(eWakes.length,1,'distant Theater asset 180 nmi away is not suppressed by raidCooldowns');
  assert.deepEqual(eWakes[0].reasons[0].exposed_actor_ids,['e2c-e']);

  // 4) Takeoff while hostile is already inside 35 nmi does not silently swallow the tier; next closing tick wakes.
  const jetDeck={actor_id:'new-aew',kind:3,position:point(6),tactical_state:{in_flight:false,activity:'NoMotionController'}};
  const jetAir={actor_id:'new-aew',kind:3,position:point(6),tactical_state:{in_flight:true,activity:'Loitering'}};
  obs(300,[jetDeck],[hAir('ambush',6+30/60,0)]);
  const cTakeoff=obs(310,[jetAir],[hAir('ambush',6+28/60,0)]);
  assert.equal(events.pending(cTakeoff,id=>id==='new-aew',true).immediate.filter(e=>e.kind==='contact_became_relevant').length,0,'first airborne tick establishes baseline');
  const cNext=obs(315,[jetAir],[hAir('ambush',6+25/60,0)]);
  assert.equal(events.pending(cNext,id=>id==='new-aew',true).immediate.filter(e=>e.kind==='contact_became_relevant').length,1,'next closing tick after takeoff wakes immediately');

  // 5) Theater self-marking an unknown aircraft hostile inside 60 nmi does not cause Theater to self-wake 1s later.
  obs(400,[e2cWest],[hAir('self-mark',50/60,0,0)]);
  events.recordContactMark('self-mark','hostile',401,undefined);
  const cMark=obs(402,[e2cWest],[hAir('self-mark',50/60,0,3)]);
  assert.equal(events.pending(cMark,id=>id==='e2c-w',true).immediate.filter(e=>e.track_id==='self-mark').length,0,'Theater does not self-wake on its own mark_contact');
});

test('plot-estimated speed powers fastAir and supersonic closing_threat scaling; task salvo/bingo alerts never replay to Theater after release_units; raidCooldowns applies alongside potential_target',()=>{
  const speeds=new Map<string,number>();
  const events=new MissionEvents((_s,c)=>speeds.get(c.track_id));
  const e2c={actor_id:'e2c',kind:3,position:point(0),tactical_state:{in_flight:true,activity:'Loitering'}};
  const f14={actor_id:'f14',kind:3,position:point(0),tactical_state:{in_flight:true,doctrine:'tight'},
    surface_weapons:{known:true,entries:[{weapon_id:'aim54',available_rounds:4,weapon_type:'Missile',target_roles:'AAW',reference_range_nmi:50}]}};
  const a6={actor_id:'a6',kind:3,position:point(0),tactical_state:{in_flight:true,activity:'Loitering',fuel_remaining_pct:12},
    surface_weapons:{known:true,entries:[{weapon_id:'cbu',available_rounds:4,weapon_type:'Bomb',target_roles:'ASuW,Land',reference_range_nmi:5}]}};
  const units=[e2c,f14,a6];
  events.setOwners({f14:'Strike',a6:'Strike'});
  let seq=0;
  const obs=(t:number,contacts:Row[],own_units=units,inFlight:Row[]=[],bfEvents:Row[]=[])=>{
    const c=events.cursor;
    events.observe({session_id:'link',scene_generation:1,simulation_s:t,snapshot_sequence:++seq,own_units,contacts,own_weapons_in_flight:inFlight,battlefield_events:bfEvents},true);
    return c;
  };
  const airNoNativeSpeed=(id:string,lon:number,aff=0)=>({track_id:id,affiliation:aff,location_kind:1,position_estimate:point(lon),
    age_sim_s:1,uncertainty_radius_nmi:0.1,details:{identification:1,track_state:1,reported_type:'aircraft'}});

  // Opening baseline seeds an already-fast unknown aircraft so it does not spuriously re-fire 1s later.
  speeds.set('open-fast',610);
  obs(0,[airNoNativeSpeed('open-fast',95/60,0)]);
  assert.equal(events.pending(0,id=>id==='e2c',true).immediate.length,0);
  const cAfterOpen=obs(2,[airNoNativeSpeed('open-fast',94/60,0)]);
  assert.equal(events.pending(cAfterOpen,id=>id==='e2c',true).immediate.length,0,'opening-seeded fast unknown does not re-emit newlyFastUnknown');

  // 1) Solo unknown aircraft without native reported_motion: suppressed at t=10 when speed unknown; wakes Theater at t=20 once estimated speed >= 500 kts, and stays quiet across a 1-tick dropout.
  const c1=obs(10,[airNoNativeSpeed('unk-fast',90/60,0)]);
  assert.equal(events.theaterDigest.shouldWake(events.pending(c1,id=>id==='e2c',true).immediate),false,'solo unknown without speed estimate stays deferred');
  speeds.set('unk-fast',620);
  const c2=obs(20,[airNoNativeSpeed('unk-fast',88/60,0)]);
  const fastBatch=events.pending(c2,id=>id==='e2c',true).immediate;
  assert.equal(fastBatch.length,1);
  assert.equal(fastBatch[0].estimated_speed_knots,620);
  assert.equal(events.theaterDigest.shouldWake(fastBatch),true,'solo unknown wakes Theater once plot-estimated speed >= 500 kts');
  obs(22,[]);
  const cBlink=obs(24,[airNoNativeSpeed('unk-fast',86/60,0)]);
  assert.equal(events.pending(cBlink,id=>id==='e2c',true).immediate.filter(e=>e.track_id==='unk-fast').length,0,'intermittent track blink does not re-emit newlyFastUnknown');

  // 2) Supersonic estimated speed (1200 kts, no native reported_motion) scales vulnerable-air outer ring to 80 nmi and attaches estimated_speed_knots.
  speeds.set('fox',1200);
  obs(30,[airNoNativeSpeed('fox',90/60,3)]);
  const cFox=obs(40,[airNoNativeSpeed('fox',78/60,3)]);
  const foxWake=events.pending(cFox,id=>id==='e2c',true).immediate.find(e=>e.kind==='contact_became_relevant');
  assert.ok(foxWake,'1200 kt estimated speed expands vulnerable-air outer ring to 80 nmi');
  assert.equal(foxWake.estimated_speed_knots,1200);

  // 3) raidCooldowns applies to closing_threat even when co-occurring with potential_target (50 nmi * 1.2 = 60 nmi):
  //    potential_target MUST stay immediate while redundant closing_threat is omitted!
  speeds.set('w1',600);speeds.set('w2',600);speeds.set('w3',600);
  obs(200,[airNoNativeSpeed('w1',70/60,3),airNoNativeSpeed('w2',70/60,3),airNoNativeSpeed('w3',70/60,3)]);
  const cWave1=obs(210,[airNoNativeSpeed('w1',58/60,3),airNoNativeSpeed('w2',65/60,3),airNoNativeSpeed('w3',65/60,3)]);
  const sWave1=events.pending(cWave1,id=>id==='f14'||id==='a6',false,undefined,'Strike').immediate;
  assert.ok(sWave1.some(e=>e.track_id==='w1'&&e.reasons.some((r:Row)=>r.kind==='closing_threat')&&e.reasons.some((r:Row)=>r.kind==='potential_target')),
    'first wave aircraft emits both potential_target and closing_threat');
  const cWave2=obs(220,[airNoNativeSpeed('w1',56/60,3),airNoNativeSpeed('w2',58/60,3),airNoNativeSpeed('w3',58/60,3)]);
  const sWave2=events.pending(cWave2,id=>id==='f14'||id==='a6',false,undefined,'Strike').immediate;
  assert.deepEqual(sWave2.map(e=>e.track_id).sort(),['w2','w3'],'potential_target stays immediate even when co-occurring closing_threat is raid-cooled');
  assert.equal(sWave2.filter(e=>e.reasons.some((r:Row)=>r.kind==='closing_threat')).length,0,
    'subsequent wave aircraft within raidCooldown omit redundant closing_threat even when potential_target also fires');

  // 4) Dead launcher before pruneDepartedActors still delivers salvo_resolved to surviving Strike group via fallbackOwners,
  //    and task salvo/bingo alerts never replay to Theater after release_units.
  const cDeadSalvo=obs(300,[],units,[{shot_id:'cbu-dead',launcher_id:'a6',name:'CBU-100',weapon_domain:'unknown',weapon_type:'Bomb'}]);
  // a6 vanishes before pruneDepartedActors updates owners; salvo resolves on the same tick.
  obs(310,[],[e2c,f14],[],[{sequence:1,kind:'weapon_hit',simulation_s:310,shot_id:'cbu-dead',launcher_id:'a6'}]);
  events.setOwners({f14:'Strike'}); // pruneDepartedActors removes a6 before Strike reads pending
  assert.equal(events.pending(cDeadSalvo,id=>id==='f14',false,undefined,'Strike').immediate.filter(e=>e.kind==='salvo_resolved').length,1,
    'surviving Strike group still receives salvo_resolved even when launcher vanished before pruneDepartedActors');

  events.setOwners({f14:'Strike',a6:'Strike'});
  obs(400,[],units,[{shot_id:'cbu-1',launcher_id:'a6',name:'CBU-100',weapon_domain:'unknown',weapon_type:'Bomb'}]);
  const theaterCursorBefore=events.cursor;
  const a6Bingo={...a6,tactical_state:{in_flight:true,activity:'BingoFuel',fuel_remaining_pct:3.1}};
  obs(410,[],[e2c,f14,a6Bingo],[],[{sequence:2,kind:'weapon_hit',simulation_s:410,shot_id:'cbu-1',launcher_id:'a6'}]);
  const strikeAlerts=events.pending(theaterCursorBefore,id=>id==='f14'||id==='a6',false,undefined,'Strike').immediate;
  assert.deepEqual(strikeAlerts.map(e=>e.kind).sort(),['own_aircraft_bingo_fuel','salvo_resolved']);
  // Task group releases all units back to Theater; Theater must NOT retroactively replay those task alerts.
  events.setOwners({});
  const theaterAlerts=events.pending(theaterCursorBefore,()=>true,true).immediate;
  assert.deepEqual(theaterAlerts.filter(e=>e.kind==='salvo_resolved'||e.kind==='own_aircraft_bingo_fuel'),[],
    'released units must not replay prior task salvo_resolved or own_aircraft_bingo_fuel alerts to Theater');
});

test('hostile torpedoes wake surface ships and submarines via tiered closing_threat, ignore aircraft, and coalesce salvo peers',()=>{
  const events=new MissionEvents();
  const ship={actor_id:'ff-1',kind:1,position:point(0),surface_weapons:{known:true,entries:[]}};
  const sub={actor_id:'sub-1',kind:2,position:point(0.02),surface_weapons:{known:true,entries:[]}};
  const helo={actor_id:'helo-1',kind:4,position:point(0),tactical_state:{in_flight:true}};
  const units=[ship,sub,helo];
  events.setOwners({'ff-1':'SAG','sub-1':'Sub','helo-1':'Helo'});
  let seq=0;
  const step=(t:number,contacts:Row[])=>{
    const c=events.cursor;
    events.observe({session_id:'link',scene_generation:1,simulation_s:t,snapshot_sequence:++seq,own_units:units,contacts},true);
    return {
      sag:events.pending(c,id=>id==='ff-1',false,undefined,'SAG'),
      sub:events.pending(c,id=>id==='sub-1',false,undefined,'Sub'),
      helo:events.pending(c,id=>id==='helo-1',false,undefined,'Helo'),
    };
  };
  const torp=(id:string,distNmi:number)=>({
    track_id:id,affiliation:3,location_kind:1,position_estimate:point(distNmi/60),age_sim_s:1,
    details:{identification:3,track_state:1,reported_type:'torpedo'},
  });

  events.observe({session_id:'link',scene_generation:1,simulation_s:0,snapshot_sequence:++seq,own_units:units,contacts:[]},true);

  // Far torpedo (12 nmi) does not wake any group.
  const far=step(10,[torp('torp-far',12)]);
  assert.deepEqual(far.sag.immediate,[]);
  assert.deepEqual(far.sub.immediate,[]);
  assert.deepEqual(far.helo.immediate,[]);

  // Torpedo detected at 6 nmi (outer 8 nmi ring) wakes both surface and sub groups immediately, never helos.
  const outer=step(20,[torp('torp-1',6)]);
  assert.deepEqual(outer.sag.immediate.map(e=>[e.kind,e.track_id,e.reasons]),[
    ['contact_became_relevant','torp-1',[{kind:'closing_threat',tier:'outer',exposed_actor_ids:['ff-1'],vulnerable_actor_ids:['ff-1'],min_distance_nmi:6}]],
  ]);
  assert.equal(outer.sub.immediate[0]?.reasons[0].tier,'outer');
  assert.equal(events.shouldSteerWarning(outer.sub.immediate[0],'Sub'),false);
  assert.deepEqual(outer.helo.immediate,[],'airborne helicopter ignores torpedo proximity');

  // Closing inside 3 nmi escalates immediately to inner tier even within outer cooldown.
  const inner=step(35,[torp('torp-1',2.5)]);
  assert.deepEqual(inner.sag.immediate.map(e=>[e.track_id,e.reasons[0].tier]),[['torp-1','inner']]);
  assert.equal(events.shouldSteerWarning(inner.sag.immediate[0],'SAG'),false,'a plotted torpedo alone is not a native inbound warning');

  // Sibling torpedo arriving in the same octant 10s later is coalesced (deferred), while a later torpedo after 60s wakes immediately.
  const sibling=step(45,[torp('torp-1',2.3),torp('torp-2',2.4)]);
  assert.deepEqual(sibling.sag.immediate,[],'same-octant sibling torpedo within 60s inner cooldown stays deferred');
  assert.equal(sibling.sag.deferred.filter(e=>e.track_id==='torp-2').length,1);

  const later=step(105,[torp('torp-1',2.1),torp('torp-2',2.2),torp('torp-3',1.8)]);
  assert.deepEqual(later.sag.immediate.map(e=>[e.track_id,e.reasons[0].tier]),[['torp-3','inner']],
    'fresh torpedo after inner cooldown wakes immediately');
});

test('ContactBubbles covers AirDepthCharge, Cluster, and MLRS as potential_target stores while excluding MOSS decoys',()=>{
  const events=new MissionEvents();
  const armed=(actor_id:string,kind:number,weapon_type:string,target_roles:string)=>({
    actor_id,kind,position:point(0),tactical_state:{in_flight:true},
    surface_weapons:{known:true,entries:[{weapon_id:'w-1',available_rounds:2,weapon_type,target_roles,reference_range_nmi:10}]},
  });
  const units=[
    armed('p3',3,'AirDepthCharge','ASW'),
    armed('a6',3,'Cluster','ASuW,Land'),
    armed('mlrs',5,'MLRS','Land'),
    armed('ssn',2,'MOSS','ASW'),
  ];
  events.setOwners({p3:'ASW',a6:'Strike',mlrs:'Arty',ssn:'Sub'});
  events.observe({session_id:'link',scene_generation:1,simulation_s:0,snapshot_sequence:1,own_units:units,contacts:[]},true);
  const c0=events.cursor;
  const fix=(id:string,reported_type:string)=>({track_id:id,affiliation:3,location_kind:1,position_estimate:point(5/60),age_sim_s:1,details:{identification:3,track_state:1,reported_type}});
  events.observe({session_id:'link',scene_generation:1,simulation_s:10,snapshot_sequence:2,own_units:units,contacts:[
    fix('sub-t','submarine'),fix('ship-t','surface'),fix('land-t','land'),
  ]},true);
  assert.deepEqual(events.pending(c0,id=>id==='p3',false,undefined,'ASW').immediate.map(e=>[e.track_id,e.reasons[0].kind]),[['sub-t','potential_target']]);
  assert.deepEqual(events.pending(c0,id=>id==='a6',false,undefined,'Strike').immediate.map(e=>[e.track_id,e.reasons[0].kind]),[['ship-t','potential_target'],['land-t','potential_target']]);
  assert.deepEqual(events.pending(c0,id=>id==='mlrs',false,undefined,'Arty').immediate.map(e=>[e.track_id,e.reasons[0].kind]),[['land-t','potential_target']]);
  assert.equal(events.pending(c0,id=>id==='ssn',false,undefined,'Sub').immediate.some(e=>e.reasons.some((r:Row)=>r.kind==='potential_target')),false,
    'MOSS decoy does not emit potential_target');
});
