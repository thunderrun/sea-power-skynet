import test from 'node:test';import assert from 'node:assert/strict';import {EventEmitter,once} from 'node:events';import {mkdtemp,readFile,rm,watch,writeFile} from 'node:fs/promises';import {join} from 'node:path';import {tmpdir} from 'node:os';import {connect,type Socket} from 'node:net';import {createInterface} from 'node:readline';
import {FilmEditor} from '../host/cinematic-editor.ts';import {cameraLink} from '../host/cinematic-link.ts';import {Cinematic} from '../host/cinematic.ts';import type {LiveSession} from '../host/live.ts';import type {Row} from '../shared/replay.ts';
import {framing,type Profile} from '../host/cinematic-framing.ts';
import {filmStore,motionKeys,motionSalt} from '../shared/cinematic.ts';
const frame=():Row=>({session_id:'a'.repeat(32),scene_generation:1,simulation_rate:1,own_units:[{actor_id:'ship',kind:1,position:{latitude_deg:1,longitude_deg:2},identity:{display_name:'Escort One'}},{actor_id:'air',kind:3}],contacts:[],battlefield_events:[]});
const contact=()=>({track_id:'track-3',affiliation:3,details:{track_state:1,identification:3,reported_type:'surface'},location_kind:1,position_estimate:{latitude_deg:2,longitude_deg:3}});

test('shot keys are distinct within an edit, reproducible on replay and bounded for native framing',()=>{
  const salt=motionSalt('recording:1:100'),draws=Array.from({length:2048},(_,i)=>motionKeys(salt,i+1));
  assert.equal(new Set(draws.map(x=>x.seed)).size,draws.length);assert.equal(new Set(draws.map(x=>x.path)).size,4);
  assert.ok(draws.every(x=>x.pace>=.86&&x.pace<=1.14&&Math.abs(x.lift)<=.28&&x.left>=.78&&x.right<=1.12));
  assert.deepEqual(motionKeys(salt,123),draws[122]);assert.notDeepEqual(motionKeys(motionSalt('other:1:100'),123),draws[122]);
  const s=frame(),a=new FilmEditor(),b=new FilmEditor();assert.deepEqual(a.observe(s,0)?.motion,b.observe(s,0)?.motion);
});

test('standbys compete before the cut window; acquisition and tempo use wall time at 50×',()=>{
  const e=new FilmEditor(),s=frame();s.simulation_rate=50;s.battlefield_events=[{sequence:1,kind:'own_unit_hit',actor_id:'ship'}];
  const opening=e.observe(s,0)!;assert.equal(opening.reason,'opening');e.applied(opening.id,1.5);e.applied(opening.id,4); // duplicate receipt cannot extend the hold
  s.contacts=[contact()];s.simulation_s=200;assert.equal(e.observe(s,2),undefined);
  assert.equal(e.native('air','takeoff',3,2),undefined);assert.equal(e.native('ship','launch',3.3,3,'shot-11'),undefined);
  assert.deepEqual(e.preview.slice(0,2).map(p=>p.reason),['launch','takeoff']);assert.equal(e.expire(3.69),undefined);
  const release=e.expire(3.71)!;assert.equal(release.action,'shot-11');e.applied(release.id,3.8);
  s.own_units[0]={...s.own_units[0],tactical_state:{damage_state:'destroyed'}};
  const loss=e.observe(s,5)!;assert.equal(loss.reason,'loss');assert.equal(loss.subject,'ship');assert.equal(loss.lossFix?.label,'Escort One');assert.equal(loss.lossFix?.lon,2);
  assert.equal(e.observe(s,23),undefined);assert.equal(e.observe(s,1000),undefined); // no stale queue or rotation without camera acquisition
});
test('visible action wins regardless of event order, including a release no longer in flight',()=>{
  const batch=[{kind:'own_aircraft_took_off',actor_id:'air',deck_actor_id:'ship'},{kind:'weapon_launched',launcher_id:'ship',weapon_name:'Bomb'}];
  for(const rows of [batch,[...batch].reverse()]){const s=frame(),e=new FilmEditor();e.observe(s,0);s.contacts=[contact()];s.battlefield_events=rows.map((v,i)=>({...v,sequence:i+1}));
    const shot=e.observe(s,3.2)!;assert.equal(shot.subject,'ship');assert.equal(shot.move,'bow');assert.equal(shot.reason,'launch');assert.equal(e.observe(s,25),undefined);}
});
test('one shot covers a close flight run-in and one covers its salvo; the release and terminal cut still earn their own pictures',()=>{
  const s=frame(),e=new FilmEditor();
  const jet=(actor_id:string,longitude_deg:number)=>({actor_id,kind:3,position:{latitude_deg:1,longitude_deg},tactical_state:{formation_id:'flight-a',height_m:400},platform_controls:{activity:'Navigate'}});
  const lead=jet('air',2.01),wing=jet('air-wing',2.013);s.own_units=[s.own_units[0],lead,wing];
  e.applied(e.observe(s,0)!.id,0);
  s.own_units[1]={...lead,platform_controls:{activity:'EngageAirContact'}};const run=e.observe(s,4)!;assert.equal(run.reason,'run-in');e.applied(run.id,4);
  s.own_units[2]={...wing,platform_controls:{activity:'EngageAirContact'}};assert.equal(e.observe(s,6.3),undefined);
  const launch=e.detail('air-wing','missile-release','shot-71',7)!;
  assert.deepEqual([launch.subject,launch.reason],['air-wing','launch']);e.applied(launch.id,7);
  assert.equal(e.detail('air','missile-release','shot-72',9.3),undefined);
  assert.equal(e.expire(12.1),undefined,'a suppressed launch is not a delayed recut');
  const terminal=e.detail('shot-71','terminal-ready','air-wing',12.2)!;assert.deepEqual([terminal.subject,terminal.reason],['shot-71','weapon-terminal']);
});
test('only nearby ships in the same formation share a launch beat; a different weapon or threat can still cut',()=>{
  for(const [group,lon,secondKind,suppressed] of [['screen',2.02,'missile',true],['other',2.02,'missile',false],['screen',2.2,'missile',false],['screen',2.02,'torpedo',false]] as const){
    const s=frame(),e=new FilmEditor();s.own_units[0].tactical_state={formation_id:'screen'};
    s.own_units.push({actor_id:'ship-b',kind:1,position:{latitude_deg:1,longitude_deg:lon},tactical_state:{formation_id:group}});
    e.applied(e.observe(s,0)!.id,0);
    const first=e.detail('ship','missile-release','shot-81',4)!;e.applied(first.id,4);
    assert.equal(e.detail('ship-b',`${secondKind}-release`,'shot-82',6.3)?.subject,suppressed?undefined:'ship-b');
    if(suppressed)assert.equal(e.detail('air','pressure','',7)?.reason,'warning');
  }
});
test('a late selection still consumes a sibling launch observed inside the salvo window',()=>{
  const s=frame(),e=new FilmEditor();s.own_units[0].tactical_state={formation_id:'screen'};
  s.own_units.push({actor_id:'ship-b',kind:1,position:{latitude_deg:1,longitude_deg:2.02},tactical_state:{formation_id:'screen'}});
  e.applied(e.observe(s,0)!.id,0);const first=e.detail('ship','missile-release','shot-81',4)!;e.applied(first.id,4);
  e.collect(()=>e.detail('ship-b','missile-release','shot-82',8.9));
  assert.equal(e.expire(9.2),undefined,'use the cue time, not the next clock tick');
  assert.equal(e.detail('ship-b','missile-release','shot-83',10)?.action,'shot-83','a later salvo can earn a fresh cut');
});
test('fresh takeoff uses the right-rear follow; duplicate direct/snapshot observations do not recut',()=>{
  const s=frame(),e=new FilmEditor();e.observe(s,0);assert.equal(e.observe(s,70),undefined);
  const pass=e.native('air','takeoff',71,4,'ship')!;assert.deepEqual([pass.subject,pass.other,pass.move,pass.direction],['air','ship','departure-right',-1]);
  s.battlefield_events=[{sequence:4,kind:'own_aircraft_took_off',actor_id:'air'}];assert.equal(e.observe(s,72),undefined);assert.equal(e.native('air','takeoff',90,4),undefined);
  s.contacts=[contact()];const reveal=e.observe(s,91)!;assert.equal(reveal.reason,'identification');assert.equal(reveal.subject,'track-3');
});
test('distinct takeoffs rotate close chase, Flyby, aft mount and telephoto quarter across intervening cuts',()=>{
  for(const hostKind of [1,5]){
    const s=frame(),e=new FilmEditor();s.own_units[0].kind=hostKind;
    for(let i=0;i<5;i++)s.own_units.push({actor_id:`plane-${i}`,kind:3});
    e.applied(e.observe(s,0)!.id,0);
    const moves=[];for(let i=0;i<5;i++){const now=5+55*i,id=`plane-${i}`;
      const shot=e.detail(id,'roll','ship',now)!;moves.push(shot.move);assert.deepEqual([shot.subject,shot.other],[id,'ship']);
      if(shot.move==='departure-quarter')assert.equal(shot.direction,-1);
      assert.ok(e.applied(shot.id,now));assert.ok(!e.applied(shot.id,now+.2));assert.equal(e.native(id,'takeoff',now+1,i+1,'ship'),undefined);
      const gun=e.detail('ship','gunfire','',now+5)!;e.applied(gun.id,now+5);
    }assert.deepEqual(moves,['departure-right','pass','air-mount-aft','departure-quarter','departure-right']);
  }
});
test('a rejected departure does not spend a take and a native fallback does not pin later roll shots',()=>{
  const s=frame(),e=new FilmEditor();for(const id of ['air-b','air-c'])s.own_units.push({actor_id:id,kind:3});e.applied(e.observe(s,0)!.id,0);
  const a=e.detail('air','roll','ship',5)!;e.unavailable(a.id,'air',5.1,true);
  const b=e.detail('air-b','roll','ship',11)!;assert.equal(b.move,'departure-right');e.applied(b.id,11,'tracking');
  assert.equal(e.detail('air-c','roll','ship',17)?.move,'pass');
});
test('compressed takeoffs use the telephoto quarter when the aft mount is ineligible',()=>{
  const s=frame(),e=new FilmEditor();s.simulation_rate=5;
  s.own_units.push({actor_id:'air-b',kind:3},{actor_id:'air-c',kind:3},{actor_id:'air-d',kind:3});
  e.applied(e.observe(s,0)!.id,0);
  const moves=[];
  for(const [id,now] of [['air',5],['air-b',60],['air-c',115],['air-d',170]] as const){
    const shot=e.detail(id,'roll','ship',now)!;moves.push(shot.move);assert.ok(e.applied(shot.id,now));
    assert.ok(e.applied(e.detail('ship','gunfire','',now+5)!.id,now+5));
  }
  assert.deepEqual(moves,['departure-right','pass','departure-quarter','departure-right']);
});
test('a takeoff mount uses its short hold only while it is actually on air',()=>{
  for(const failsAtCut of [false,true]){
    const s=frame(),e=new FilmEditor();for(const id of ['air-b','air-c'])s.own_units.push({actor_id:id,kind:3});e.applied(e.observe(s,0)!.id,0);
    for(const [id,now] of [['air',5],['air-b',60]] as const){const shot=e.detail(id,'roll','ship',now)!;assert.ok(e.applied(shot.id,now));
      assert.ok(e.applied(e.detail('ship','gunfire','',now+5)!.id,now+5));}
    const mount=e.detail('air-c','roll','ship',115)!;assert.equal(mount.move,'air-mount-aft');
    e.applied(mount.id,115,failsAtCut?'departure-quarter':undefined);assert.equal(e.sceneDeadline,failsAtCut?128:122);
    if(!failsAtCut){e.reframed(mount.id,'departure-quarter');assert.equal(e.sceneDeadline,128);}
  }
});
test('quiet shots review at 20 seconds and give unpictured classes room across both sides',()=>{
  const s=frame(),e=new FilmEditor();
  s.own_units[0].identity.class_label='Spruance';s.own_units[1].identity={class_label:'F-14'};
  s.own_units.push({actor_id:'air-2',kind:3,identity:{class_label:'F‑14'}},{actor_id:'air-3',kind:3,identity:{class_label:'A-7'}});
  s.contacts=[{...contact(),track_id:'track-1',classification:{label:'F-14'}},{...contact(),track_id:'track-2',classification:{label:'Kashin'}},{...contact(),track_id:'track-3',classification:{label:'Udaloy'}}];
  const opening=e.observe(s,0)!;assert.equal(opening.move,'bow-escort');assert.equal(e.observe(s,45),undefined); // not acquired yet
  e.applied(opening.id,46);assert.equal(e.sceneDeadline,66);assert.equal(e.observe(s,65.99),undefined);
  const classes:Record<string,string>={ship:'Spruance',air:'F-14','air-2':'F-14','track-1':'F-14','air-3':'A-7','track-2':'Kashin','track-3':'Udaloy'};
  const covered=new Set(['Spruance']),angles=new Set<string>();
  for(let i=0;i<4;i++){
    const now=66+20*i,shot=e.expire(now)!;assert.equal(shot.reason,'roster');assert.ok(!covered.has(classes[shot.subject]));
    covered.add(classes[shot.subject]);angles.add(shot.move);e.applied(shot.id,now);
  }
  assert.equal(covered.size,5);assert.ok(angles.size>=3);
});
test('quiet follow-ups vary subjects and angles without mandating an aircraft after ship shots',()=>{
  const secondSubjects=new Set(),secondAngles=new Set(),thirdKinds=new Set();
  const edit=(seed:number)=>{
    const s=frame(),e=new FilmEditor();
    s.session_id=`quiet-${seed}`;
    s.own_units=[s.own_units[0],{actor_id:'escort',kind:1,speed_knots:18},{actor_id:'other-ship',kind:1,speed_knots:22}];
    e.applied(e.observe(s,0)!.id,0);
    const second=e.observe(s,20)!;e.applied(second.id,20);
    s.own_units.push({actor_id:'air',kind:3,speed_knots:250,tactical_state:{height_m:800}});
    assert.equal(e.observe(s,39.99),undefined);
    return [second,e.observe(s,40)!];
  };
  for(let seed=0;seed<24;seed++){
    const [second,third]=edit(seed);assert.deepEqual(edit(seed),[second,third]);
    secondSubjects.add(second.subject);secondAngles.add(second.move);thirdKinds.add(third.subject==='air'?'air':'ship');
  }
  assert.equal(secondSubjects.size,2);assert.ok(secondAngles.size>=3);assert.equal(thirdKinds.size,2);
});
test('a fresh quiet picture competes with a recently shown formation peer even while the engagement is warm',()=>{
  const s=frame(),e=new FilmEditor();
  s.own_units[0].tactical_state={formation_id:'screen'};
  s.own_units=[s.own_units[0],{actor_id:'escort',kind:1,tactical_state:{formation_id:'screen'}}];
  e.applied(e.observe(s,0)!.id,0);
  assert.equal(e.detail('ship','pressure','',12),undefined);
  const covering=e.observe(s,20)!;assert.equal(covering.subject,'escort');e.applied(covering.id,20);
  assert.equal(e.preview.filter(p=>p.subject==='escort').length,1,'the quiet roster offers an alternative rather than duplicating the continuation');
  s.own_units.push({actor_id:'new-ship',kind:1});
  const next=e.observe(s,40)!;
  assert.equal(next.subject,'new-ship','a fresh ship can beat the recently shown one without a cross-domain rule');
});
test('steep angles match the subject, require a height for underside, and have breathing room between cuts',()=>{
  const choices=(p:Profile,h?:number,last:('overhead'|'underside')[]=[])=>new Set(Array.from({length:8},(_,i)=>framing('roster',p,20,false,i,last,h)));
  assert.ok(choices('surface').has('overhead')&&!choices('surface').has('underside'));
  assert.ok(choices('air',400).has('overhead')&&choices('air',400).has('underside')&&!choices('air',0).has('underside'));
  assert.ok(choices('sub',-30).has('sub-silhouette')&&!choices('sub',-30).has('underside')&&!choices('sub').has('sub-silhouette')&&!choices('sub',-120).has('sub-silhouette'));
  for(const p of ['air','surface','sub'] as const)for(const last of ['underside','overhead'] as const){const set=choices(p,p==='sub'?-90:400,[last]);assert.ok(!set.has('overhead')&&!set.has('underside'));}
  assert.equal(framing('mast','sub',2,false,1,[],-3),'waterline');
  assert.equal(framing('launch','surface',20,true,1,[]),'launch-quarter');
  assert.equal(framing('launch','surface',20,false,1,[]),'bow');
  assert.notEqual(framing('reframe','surface',20,false,1,['wide']),'wide');
});
test('surface openings prefer readable own formation members, or stay on the leader',()=>{
  for(const [layout,expected] of [['compact','ship-formation'],['column','ship-line'],['row','ship-line'],['dispersed','bow-escort']] as const){
    const s=frame(),e=new FilmEditor(),lead=s.own_units[0];lead.tactical_state={formation_id:'group',is_leader:true,heading_deg:0};
    const ship=(id:string,deltaLat:number,deltaLon:number,formation_id='group')=>({actor_id:id,kind:1,position:{latitude_deg:1+deltaLat,longitude_deg:2+deltaLon},tactical_state:{formation_id}});
    s.own_units.push(ship('unrelated',.002,0,'other'));
    if(layout==='compact')s.own_units.push(ship('third',-.008,-.006),ship('near',-.004,.003),ship('too-far',.06,0));
    if(layout==='column')s.own_units.push(ship('near',-.027,0),ship('third',-.05,.001));
    if(layout==='row')s.own_units.push(ship('near',0,.025));
    if(layout==='dispersed')s.own_units.push(ship('too-far',-.08,.07));
    const shot=e.observe(s,0)!;assert.equal(shot.subject,'ship');assert.equal(shot.move,expected);
    assert.deepEqual(shot.formation,layout==='compact'?['near','third']:layout==='dispersed'?undefined:['near']);
  }
});
test('carrier portraits remember the last four acquired views per ship across intervening cuts',()=>{
  const s=frame(),e=new FilmEditor(),cv=s.own_units[0];
  cv.speed_knots=22;cv.tactical_state={flight_deck:{deck_kind:'carrier'}};
  s.own_units.push({...cv,actor_id:'second'});
  const first=e.observe(s,0)!;assert.equal(first.move,'carrier-bow');e.applied(first.id,0);
  const recent:string[]=[first.move];
  for(let i=1;i<=12;i++){
    const other=e.focus('second',i*50)!;if(i===1)assert.equal(other.move,'carrier-bow');e.applied(other.id,i*50);
    const next=e.focus('ship',i*50+2)!;
    assert.ok(!recent.slice(-4).includes(next.move),`unexpected repeat: ${recent} → ${next.move}`);
    e.applied(next.id,i*50+2);recent.push(next.move);
  }
  assert.ok(recent.includes('carrier-stern'));
  cv.tactical_state={...cv.tactical_state,formation_id:'fleet',is_leader:true,heading_deg:0};
  s.own_units.push({kind:1,actor_id:'escort',position:{latitude_deg:.98,longitude_deg:2},tactical_state:{formation_id:'fleet'}});
  assert.equal(new FilmEditor().observe(s,0)?.move,'ship-line');
});
test('flight-quarter selects co-moving wingmates on a roster beat without replacing urgent action',()=>{
  const s=frame(),e=new FilmEditor();s.session_id='flight-case-0';
  const jet=(actor_id:string,lon:number,heading_deg=90,group='flight')=>({actor_id,kind:3,speed_knots:320,position:{latitude_deg:1,longitude_deg:lon},tactical_state:{formation_id:group,heading_deg,height_m:2100}});
  s.own_units[1]={...jet('air',2),tactical_state:{...jet('air',2).tactical_state,is_leader:true}};
  s.own_units.push(jet('near',1.997),jet('far',1.992),jet('turning',1.998,145),jet('other-flight',1.996,90,'other'));
  e.applied(e.observe(s,0)!.id,0);
  const shot=e.expire(30)!;assert.equal(shot.move,'flight-quarter');assert.deepEqual(shot.formation,['near','far']);e.applied(shot.id,30);
  const bomb=e.detail('air','bomb-release','shot-21',31)!;assert.equal(bomb.reason,'bomb-drop');
  const fast=new FilmEditor();s.simulation_rate=5;fast.applied(fast.observe(s,0)!.id,0);assert.notEqual(fast.expire(30)?.move,'flight-quarter');
});
test('station coverage can ride with ships or airborne fixed-wing subjects without replacing deck or action shots',()=>{
  assert.equal(framing('station','surface',18,false,0,[]),'bow-escort');
  assert.equal(framing('station','air',300,false,0,[],1200),'air-profile');
  for(const h of [undefined,0,-10])assert.notEqual(framing('station','air',0,false,0,[],h),'wingman');
  assert.equal(framing('station','helo',80,false,0,[],300),'air-profile');
  assert.equal(framing('approach','surface',18,true,0,[]),'pair');
  assert.notEqual(framing('station','air',300,false,0,['bow-escort'],1200),'wingman');
});
test('aircraft and helicopter launches rotate through medium, wide and close views',()=>{
  for(const profile of ['air','helo'] as const){
    assert.deepEqual([0,1,2,3,4,5].map(take=>framing('launch',profile,200,false,take,[])),
      ['air-profile','air-launch-wide','air-profile','air-release',profile==='air'?'air-maneuver':'air-release','air-profile']);
  }
  assert.equal(framing('buoy','helo',85,false,0,[]),'air-profile');
});
test('a turning jet can take a locked gun camera; a low jet keeps standard gun coverage',()=>{
  for(const height of [420,55]){
    const s=frame(),e=new FilmEditor();s.simulation_s=0;
    const jet={...s.own_units[1],speed_knots:320,tactical_state:{height_m:height,heading_deg:358}};s.own_units[1]=jet;
    e.applied(e.observe(s,0)!.id,0);
    s.simulation_s=1;s.own_units[1]={...jet,tactical_state:{height_m:height,heading_deg:12}};e.observe(s,3);
    assert.equal(e.detail('air','gunfire','',3.2)?.move,height>120?'air-maneuver':'firing-quarter');
  }
});
test('gun and unguided rocket attacks use two rear views per medium side view',()=>{
  for(const kind of [3,4]){
    const s=frame(),e=new FilmEditor();s.simulation_s=0;
    s.own_units[1]={...s.own_units[1],kind,speed_knots:320,tactical_state:{height_m:420,heading_deg:45}};
    e.applied(e.observe(s,0)!.id,0);
    const take=(now:number,reason:string,other='')=>{
      s.simulation_s=now;e.collect(()=>e.observe(s,now));const shot=e.detail('air',reason,other,now+.1)!;
      e.applied(shot.id,now+.1);return shot.move;
    };
    assert.equal(take(5,'gunfire'),'air-maneuver');
    assert.equal(e.detail('air','rocket-release','shot-71',8),undefined,'keep the same firing aircraft on screen');
    assert.equal(take(45,'rocket-release','shot-72'),'firing-quarter');
    assert.equal(take(85,'gunfire'),'air-profile');
    assert.equal(e.detail('air','rocket-release','shot-75',88),undefined,'the broadside also covers the rest of the same pass');
    assert.equal(take(125,'rocket-release','shot-73'),'air-maneuver');
    assert.equal(take(165,'missile-release','shot-74'),'air-profile','strafing does not consume the guided launch rotation');
  }
});
test('gun cameras carry an initial aim reference only for an admitted target',()=>{
  for(const [id,expected] of [['track-3','track-3'],['track-404',undefined]] as const){
    const s=frame(),e=new FilmEditor();s.contacts=[contact()];e.applied(e.observe(s,0)!.id,0);
    const shot=e.detail('air','gunfire',id,4)!;
    assert.equal(shot.move,'firing-quarter');assert.equal(shot.other,expected);
  }
});
test('confirmed fixed-wing missile launches include a locked chase after the medium, wide and close views',()=>{
  for(const height of [420,55]){
    const s=frame(),e=new FilmEditor();s.simulation_s=0;
    s.own_units[1]={...s.own_units[1],speed_knots:320,tactical_state:{height_m:height,heading_deg:45}};
    e.applied(e.observe(s,0)!.id,0);
    const actual=[];
    for(let i=0;i<20&&actual.length<6;i++){
      const now=5+i*40;s.simulation_s=now;e.collect(()=>e.observe(s,now));
      const shot=e.detail('air','missile-release',`shot-${70+i}`,now+.1)!;
      assert.equal(shot.reason,'launch');e.applied(shot.id,now+.1);
      if(shot.move!=='air-mount-under')actual.push(shot.move);
    }
    assert.deepEqual(actual,['air-profile','air-launch-wide','air-profile','air-release',height>120?'air-maneuver':'air-release','air-profile']);
  }
});
test('cockpit close-ups are occasional airborne inserts and stay off a recent refueling participant',()=>{
  let cockpit=0;
  for(let seed=0;seed<32;seed++)for(const refueling of [false,true]){
    const s=frame(),e=new FilmEditor();s.session_id=`cockpit-${seed}`;s.simulation_s=0;
    s.own_units[1]={...s.own_units[1],speed_knots:320,tactical_state:{height_m:500}};
    s.own_units.push({actor_id:'tanker',kind:3,speed_knots:260,tactical_state:{height_m:500,can_tanker:true}});
    e.applied(e.observe(s,0)!.id,0);
    if(refueling)e.collect(()=>e.detail('tanker','refuel','air',24));
    s.simulation_s=31;const shot=e.observe(s,31)!;
    if(shot.move==='air-mount-cockpit'){assert.equal(shot.subject,'air');assert.equal(refueling,false);cockpit++;}
  }
  assert.ok(cockpit>0&&cockpit<16);
});
test('a fresh fixed-wing turn can earn the locked chase, while straight and low aircraft use normal coverage',()=>{
  for(const [height,heading,expected] of [[420,12,'air-maneuver'],[420,1,'fly-by'],[55,12,'fly-by']] as const){
    const s=frame(),e=new FilmEditor();s.simulation_s=0;
    s.own_units[1]={...s.own_units[1],speed_knots:320,tactical_state:{height_m:height,heading_deg:358}};
    e.applied(e.observe(s,0)!.id,0);
    s.simulation_s=1;e.observe(s,3);
    s.simulation_s=2;s.own_units[1]={...s.own_units[1],tactical_state:{height_m:height,heading_deg:heading===1?359:heading},platform_controls:{activity:'EngageAirContact'}};
    const runIn=e.observe(s,4)!;assert.equal(runIn.move,expected);
    if(expected==='air-maneuver'){
      e.applied(runIn.id,4);
      assert.equal(e.detail('air','gunfire','',6.3),undefined);
      assert.equal(e.detail('air','missile-release','shot-71',6.7),undefined);
      assert.equal(e.detail('shot-71','terminal-ready','air',8)?.subject,'shot-71');
    }
  }
});
test('producer pressure readies one admitted aircraft and uses an exact reported direction only when available',()=>{
  const s=frame(),e=new FilmEditor();for(const [id,lon] of [['air',2],['far',2.2],['wing',2.002]] as const){
    const u={actor_id:id,kind:3,position:{latitude_deg:1,longitude_deg:lon},tactical_state:{height_m:100,formation_id:'flight'}};
    if(id==='air')s.own_units[1]=u;else s.own_units.push(u);}
  e.applied(e.observe(s,0)!.id,0);assert.equal(e.detail('unknown-shooter','pressure','',3),undefined);
  const shot=e.detail('air','pressure','',3)!;assert.deepEqual([shot.subject,shot.move,shot.secondary],['air','air-evasion',undefined]);
  const exact=new FilmEditor();exact.applied(exact.observe(s,0)!.id,0);
  assert.equal(exact.detail('air','pressure','track-42',3)?.secondary,'track-42');
});
test('warning review is brief at any scale and a flight does not recut for the same threat',()=>{
  const s=frame(),e=new FilmEditor();
  s.own_units[1]={...s.own_units[1],tactical_state:{formation_id:'flight-a'}};
  s.own_units.push({actor_id:'wing',kind:3,tactical_state:{formation_id:'flight-a'}});
  e.applied(e.observe(s,0)!.id,0);
  const warning=e.detail('air','pressure','track-42',3)!;e.applied(warning.id,3,'air-profile');
  assert.equal(e.sceneDeadline,7.5);
  assert.equal(e.detail('wing','pressure','track-42',6),undefined);
  assert.equal(e.detail('wing','pressure','',6.5),undefined);
  const second=e.detail('wing','pressure','track-43',7)!;
  assert.deepEqual([second.subject,second.reason,second.other],['wing','warning','track-43']);
  e.applied(second.id,7);
  assert.equal(e.detail('air','pressure','track-42',10.4),undefined,'a new missile must not reopen an earlier warning');
});
test('an admitted formation leader under fire can show the flight instead of another isolated portrait',()=>{
  const s=frame(),e=new FilmEditor();
  const jet=(actor_id:string,longitude_deg:number,is_leader:boolean)=>({actor_id,kind:3,speed_knots:270,position:{latitude_deg:1,longitude_deg},
    tactical_state:{is_leader,formation_id:'flight-a',heading_deg:0,height_m:420}});
  s.own_units[1]=jet('air',2,true);s.own_units.push(jet('wing',2.004,false));
  e.applied(e.observe(s,0)!.id,0);
  const shot=e.native('air','under-fire',3,1)!;
  assert.deepEqual([shot.subject,shot.move,shot.formation],['air','flight-quarter',['wing']]);
});
test('fresh engagement action beats an unrelated departure at the surface review',()=>{
  const s=frame(),e=new FilmEditor();s.own_units.push({actor_id:'air-2',kind:3,identity:{class_label:'A-7'}});
  const first=e.observe(s,0)!;e.applied(first.id,0);
  s.battlefield_events=[{sequence:1,kind:'weapon_launched',launcher_id:'ship'}];const launch=e.observe(s,30)!;assert.equal(launch.reason,'launch');e.applied(launch.id,30);
  assert.equal(e.observe(s,36.9),undefined);
  e.collect(()=>{e.native('air-2','takeoff',36.95,3);e.detail('ship','gunfire','',37);});
  const firing=e.expire(37)!;assert.equal(firing.reason,'gunfire');e.applied(firing.id,37);assert.equal(firing.narrative,launch.narrative);
  assert.equal(e.observe(s,44)?.reason,'roster');
});
test('the cinematic snapshot distinguishes tank jettison from sonobuoy deployment',()=>{
  const s=frame(),e=new FilmEditor();e.applied(e.observe(s,0)!.id,0);
  s.battlefield_events=[{sequence:1,kind:'fuel_tank_jettisoned',launcher_id:'air',weapon_name:'Fueltank'}];
  const jettison=e.observe(s,10);assert.equal(jettison?.reason,'jettison');e.applied(jettison!.id,10);
  const buoyEditor=new FilmEditor();s.battlefield_events=[];buoyEditor.applied(buoyEditor.observe(s,0)!.id,0);
  s.battlefield_events=[{sequence:2,kind:'sonobuoy_released',launcher_id:'air',shot_id:'shot-1'}];
  assert.equal(buoyEditor.observe(s,18),undefined);
  s.battlefield_events=[{sequence:3,kind:'sonobuoy_deployed',launcher_id:'air',shot_id:'shot-1'}];
  assert.equal(buoyEditor.observe(s,19)?.reason,'buoy');
});
test('quiet review picks a remaining unpictured class after an event cut and rejects duplicate-only cuts',()=>{
  const s=frame(),e=new FilmEditor();s.own_units[0].identity.class_label='Spruance';s.own_units[1].identity={class_label:'F-14'};
  s.own_units.push({actor_id:'last',kind:1,identity:{class_label:'Leahy'}});
  e.applied(e.observe(s,0)!.id,0);const first=e.observe(s,30)!;e.applied(first.id,30);
  const firing=e.detail('ship','gunfire','',35)!;e.applied(firing.id,35);
  s.own_units=s.own_units.filter((u:Row)=>u.actor_id!==first.subject);
  assert.equal(e.observe(s,80)?.subject,first.subject==='air'?'last':'air');
  const single=new FilmEditor(),one=frame();one.own_units[0].identity.class_label='Spruance';one.own_units[1]={...one.own_units[0],actor_id:'duplicate'};
  single.applied(single.observe(one,0)!.id,0);assert.equal(single.expire(30),undefined);assert.equal(single.observe(one,60),undefined);
});
test('an unacquired quiet proposal remains unpictured after its rejection expires',()=>{
  const s=frame(),e=new FilmEditor();s.own_units.push({actor_id:'last',kind:3});
  e.applied(e.observe(s,0)!.id,0);const shown=e.observe(s,30)!;e.applied(shown.id,30);
  const failed=e.observe(s,60)!;assert.notEqual(failed.subject,shown.subject);e.unavailable(failed.id,failed.subject,60.1,true);
  const recovery=e.observe(s,65)!;assert.equal(recovery.reason,'reframe');assert.equal(recovery.subject,shown.subject);e.applied(recovery.id,80);
  assert.equal(e.observe(s,110)?.subject,failed.subject);
});
test('paused and obsolete cues do not become a post-pause montage',()=>{
  const s=frame(),e=new FilmEditor();e.observe(s,0);e.native('air','takeoff',1,1);assert.equal(e.observe(s,20),undefined);
  s.simulation_rate=0;s.battlefield_events=[{sequence:2,kind:'own_unit_hit',actor_id:'ship'}];assert.equal(e.observe(s,30),undefined);
  s.simulation_rate=1;assert.equal(e.observe(s,50),undefined);
});
test('confirmed waypoint and final-waypoint arrivals can end a quiet shot after its hold',()=>{
  for(const kind of ['waypoint_arrived','final_waypoint_reached']){
    const s=frame(),e=new FilmEditor();s.own_units[1].speed_knots=0;const opening=e.observe(s,0)!;e.applied(opening.id,0.5);
    s.battlefield_events=[{sequence:1,kind,actor_id:'air'}];const arrival=e.observe(s,12);assert.equal(arrival?.subject,'air');assert.equal(arrival?.reason,'arrival');assert.equal(arrival?.move,'air-profile');
    s.battlefield_events.push({sequence:2,kind,actor_id:'air'});assert.equal(e.observe(s,60),undefined);
  }
});
test('arrival never interrupts higher-priority action or substitutes an unconfirmed route finish for arrival',()=>{
  const s=frame(),e=new FilmEditor();e.observe(s,0);
  s.battlefield_events=[{sequence:1,kind:'waypoint_finished_unconfirmed',actor_id:'air'},{sequence:2,kind:'attack_waypoint_triggered',actor_id:'air'}];
  assert.equal(e.observe(s,10),undefined);
  s.battlefield_events.push({sequence:3,kind:'waypoint_arrived',actor_id:'air'},{sequence:4,kind:'weapon_launched',launcher_id:'ship'});
  assert.equal(e.observe(s,12)?.reason,'launch');assert.equal(e.observe(s,30),undefined);
});
test('filmed formation arrivals stay one passage, while an actual launch still cuts',()=>{
  const e=new FilmEditor(),s=frame();s.own_units.push({actor_id:'wing',kind:3});for(const u of s.own_units.slice(1))u.tactical_state={formation_id:'flight-1'};
  const first=e.observe(s,0)!;e.applied(first.id,0);const arrival=(id:string,now:number)=>{s.battlefield_events=[{sequence:now,kind:'waypoint_arrived',actor_id:id}];return e.observe(s,now);};
  const a=arrival('air',10)!;e.applied(a.id,10,'air-profile');assert.equal(arrival('wing',23),undefined);const launch=e.native('wing','launch',24,24)!;assert.equal(launch.reason,'launch');e.applied(launch.id,24);
  assert.notEqual(arrival('air',48)?.reason,'arrival','finishing the brief release shot must not reopen the passage');assert.equal(arrival('wing',125)?.reason,'arrival');
});
test('angle memory remembers an acquired fallback and preserves side through a launcher-to-missile cut',()=>{
  const s=frame(),e=new FilmEditor();const a=e.observe(s,0)!;e.applied(a.id,0,'air-profile');
  s.battlefield_events=[{sequence:1,kind:'waypoint_arrived',actor_id:'air'}];const b=e.observe(s,10)!;assert.equal(b.move,'fly-by');e.applied(b.id,10,'trail');
  const launch=e.native('air','launch',20,2,'shot-11')!;assert.equal(launch.direction,b.direction);e.applied(launch.id,20);
  s.own_weapons_in_flight=[{shot_id:'shot-11',launcher_id:'air',weapon_type:'SAM'}];assert.equal(e.observe(s,25),undefined);
  const follow=e.detail('shot-11','terminal-ready','air',25)!;assert.equal(follow.move,'weapon-chase');assert.equal(follow.direction,launch.direction);
});
test('confirmed identification starts on the attributed observer, then reveals only a still-viewable track',()=>{
  const s=frame(),e=new FilmEditor();e.observe(s,0);e.detail('air','identification','track-3',10);
  const c=contact();s.contacts=[c];const detective=e.observe(s,11)!;assert.equal(detective.subject,'air');assert.equal(detective.other,'track-3');e.applied(detective.id,12);
  assert.equal(e.observe(s,16.99),undefined);assert.equal(e.observe(s,17)?.subject,'track-3');
  const ambiguous=new FilmEditor();s.contacts=[];ambiguous.observe(s,0);
  ambiguous.detail('air','identification','track-3',10);ambiguous.detail('ship','identification','track-3',10.5);s.contacts=[c];assert.equal(ambiguous.observe(s,11)?.subject,'track-3');
  const local=new FilmEditor();s.contacts=[];local.observe(s,0);s.contacts=[{...c,details:{...c.details,detections:[{observer_actor_id:'air',source:'local',age_sim_s:1}]}}];assert.equal(local.observe(s,12)?.subject,'air');
  s.contacts=[];assert.equal(local.observe(s,22),undefined);
});
test('look through the deck or tanker to the exact owned aircraft and reject absent/unknown participants',()=>{
  const s=frame(),e=new FilmEditor();e.observe(s,0);
  assert.equal(e.detail('ship','short-final','not-admitted',10),undefined);
  assert.equal(e.detail('ship','approach','air',10),undefined); // Legacy circuit entry is too early for a cut.
  const approach=e.detail('ship','short-final','air',11)!;assert.deepEqual([approach.subject,approach.other,approach.move,approach.direction],['air','ship','air-landing',1]);
  s.battlefield_events=[{sequence:1,kind:'own_aircraft_landed',actor_id:'air'}];assert.equal(e.observe(s,12),undefined);
  const transfer=e.detail('ship','refuel','air',35)!;assert.equal(transfer.reason,'refuel');assert.equal(transfer.other,'air');
  assert.equal(e.detail('ship','intercept','track-20',41),undefined);s.contacts=[{...contact(),track_id:'track-20',details:{reported_type:'missile',track_state:1}}];e.observe(s,41);
  assert.equal(e.detail('ship','intercept','track-20',42)?.subject,'ship');
});
test('a receiver change earns a new refueling take; refreshes of the same hookup do not buy screen time',()=>{
  const s=frame(),e=new FilmEditor();s.own_units.push({actor_id:'tanker',kind:3},{actor_id:'wing',kind:3});e.applied(e.observe(s,0)!.id,0);
  const a=e.detail('tanker','refuel','air',10)!;assert.ok(a.move.startsWith('refuel-'));e.applied(a.id,10);
  assert.equal(e.detail('tanker','refuel','air',22),undefined);
  const b=e.detail('tanker','refuel','wing',23)!;assert.equal(b.other,'wing');assert.notEqual(b.move,a.move);e.applied(b.id,23);
  assert.equal(e.detail('tanker','refuel','air',34),undefined);assert.equal(e.detail('tanker','refuel','wing',35),undefined);
  assert.equal(e.expire(39)?.subject,'wing');
});
test('an identified ship lost on the pause edge gets an aftermath on resume and can be revisited when sinking',()=>{
  const s=frame(),e=new FilmEditor();s.contacts=[contact()];e.applied(e.observe(s,0)!.id,0);
  s.contacts=[];s.simulation_rate=0;s.battlefield_events=[{sequence:1,kind:'contact_destroyed',track_id:'track-3'}];
  assert.equal(e.observe(s,30),undefined);assert.equal(e.observe(s,30),undefined);s.simulation_rate=1;
  const cut=e.observe(s,30.1)!;assert.equal(cut.move,'wreck');assert.equal(cut.lossFix?.lon,3);e.applied(cut.id,30.1);
  e.applied(e.expire(42.2)!.id,42.2);assert.equal(e.detail('unidentified','sinking','',60),undefined);
  const list=e.detail('track-3','sinking','',60)!;assert.equal(list.move,'wreck');assert.equal(list.subject,'track-3');
});
test('one shot lost to plot churn does not make a subsecond unrelated cut',()=>{
  const s=frame(),e=new FilmEditor();e.observe(s,0);s.contacts=[contact()];const c=e.observe(s,10)!;e.applied(c.id,10);
  s.contacts=[];assert.equal(e.observe(s,10.4),undefined);assert.equal(e.expire(11.24),undefined);assert.equal(e.expire(11.25)?.reason,'reframe');
});
test('one shot per buoy line and no belated chase after a missed release',()=>{
  const s=frame(),e=new FilmEditor();e.observe(s,0);
  assert.equal(e.native('air','buoy',10,1)?.reason,'buoy');assert.equal(e.native('air','buoy',30,2),undefined);assert.equal(e.native('air','buoy',70,3),undefined);
  assert.equal(e.native('ship','launch',80,4,'shot-11')?.subject,'ship');s.own_weapons_in_flight=[{shot_id:'shot-11',launcher_id:'ship',weapon_type:'Bomb'}];
  assert.equal(e.observe(s,85),undefined);
  assert.equal(e.native('ship','launch',130,5,'shot-12')?.reason,'launch');s.own_weapons_in_flight=[{shot_id:'shot-12',launcher_id:'ship',weapon_type:'SAM'}];
  assert.equal(e.native('air','impact',134,6)?.subject,'air');assert.equal(e.observe(s,140),undefined);
  const gone=new FilmEditor();gone.observe(s,0);gone.native('ship','launch',10,1,'shot-12');s.own_weapons_in_flight=[];assert.equal(gone.observe(s,20),undefined);
});
test('ship launches vary between the medium and close mount views; an opposing projectile needs its own identified track',()=>{
  const moves=new Set<string>();
  for(let i=0;i<64;i++){
    const e=new FilmEditor(),s=frame();s.session_id=`filmed-${i}`;s.contacts=[contact()];e.applied(e.observe(s,0)!.id,0);
    const launch=e.detail('track-3','missile-release','shot-44',10)!;e.applied(launch.id,10);moves.add(launch.move);
    e.detail('shot-44','release-track','track-4',11);const c=contact();c.track_id='track-4';c.details.reported_type='missile';c.details.identification=2;
    s.contacts.push(c);assert.equal(e.observe(s,13),undefined);assert.equal(e.detail('track-4','terminal-ready','track-3',13),undefined);
    c.details.identification=3;assert.equal(e.observe(s,14),undefined);
    const follow=e.detail('track-4','terminal-ready','track-3',14)!;assert.deepEqual([follow.subject,follow.other,follow.action,follow.move],['track-4','track-3','shot-44','weapon-chase']);
  }
  assert.ok(['launch-quarter','launch-close'].every(m=>moves.has(m)));
});
test('a ship in an acquired mount view covers the next shots in the same salvo',()=>{
  const e=new FilmEditor();e.applied(e.observe(frame(),0)!.id,0);
  const launch=e.detail('ship','missile-release','shot-51',5)!;e.applied(launch.id,5);
  assert.equal(e.detail('ship','missile-release','shot-52',6),undefined);
  assert.equal(e.detail('ship','gunfire','',7),undefined);
});
test('missile waits for closing range and holds the exact round through the native crossing',()=>{
  const e=new FilmEditor(),s=frame();s.contacts=[contact()];e.applied(e.observe(s,0)!.id,0);
  const w={shot_id:'shot-71',launcher_id:'ship',weapon_type:'SAM',target_track_id:'track-3',position:{latitude_deg:2,longitude_deg:3.10},height_m:20};
  const launch=e.detail('ship','missile-release',w.shot_id,4)!;e.applied(launch.id,4);
  assert.equal(e.weaponLocks([{shot:w.shot_id,launcher:'ship',kind:'missile'}],4.5),undefined);
  s.own_weapons_in_flight=[w,{shot_id:'shot-72',launcher_id:'ship',weapon_type:'SAM'}];e.observe(s,5);
  w.position.longitude_deg=3.09;assert.equal(e.observe(s,6),undefined); // about nine spectator seconds left
  w.position.longitude_deg=3.08;assert.equal(e.observe(s,7),undefined);
  w.position.longitude_deg=3.07;const chase=e.observe(s,8)!;
  assert.deepEqual([chase.subject,chase.reason],[w.shot_id,'weapon-terminal']);
  assert.equal(e.detail('air','gunfire','',8.5),undefined);e.applied(chase.id,9);
  assert.equal(e.detail('shot-72','terminal-ready','ship',12),undefined);
  assert.equal(e.detail(w.shot_id,'outcome-ready','ship',13),undefined);
  s.own_weapons_in_flight=[];s.battlefield_events=[{sequence:1,kind:'contact_destroyed',track_id:'track-3'}];
  assert.equal(e.observe(s,15),undefined); // the bridge can still be planting from its last rendered frame
  e.witness(chase.id,w.shot_id,15.1,false);
  assert.equal(e.expire(18),undefined);
  assert.equal(e.witness(chase.id,w.shot_id,18.3,true)?.move,'wreck');
});
test('a ground strike with horizontal closure gets the same terminal hold without a reported elevation',()=>{
  const e=new FilmEditor(),s=frame(),target=contact();target.details.reported_type='land';s.contacts=[target];
  e.applied(e.observe(s,0)!.id,0);
  const w={shot_id:'shot-71',launcher_id:'air',name:'AGM-88A',weapon_domain:'missile',weapon_type:'ARM',target_track_id:target.track_id,position:{latitude_deg:2,longitude_deg:3.10},height_m:2400};
  const launch=e.detail('air','missile-release',w.shot_id,4)!;e.applied(launch.id,4);
  s.own_weapons_in_flight=[w];e.observe(s,5);
  w.position.longitude_deg=3.09;assert.equal(e.observe(s,6),undefined);
  w.position.longitude_deg=3.08;assert.equal(e.observe(s,7),undefined);
  w.position.longitude_deg=3.07;const chase=e.observe(s,8)!;
  assert.deepEqual([chase.subject,chase.reason,chase.move],[w.shot_id,'weapon-terminal','weapon-chase']);e.applied(chase.id,8);
  assert.equal(e.detail('ship','gunfire','',9),undefined);
});
test('only an exact seeker lock can earn a telephoto opening on a terminal missile shot',()=>{
  const moves=new Set();
  for(let i=0;i<32;i++){
    for(const scenario of ['no lock','no range','too late','ready']){
      const e=new FilmEditor(),s=frame();s.session_id=`reveal-${i}`;e.applied(e.observe(s,0)!.id,0);
      const id='shot-71';e.detail('ship','missile-release',id,4);
      const lock={shot:scenario==='no lock'?'shot-72':id,launcher:'ship',kind:'missile'} as const;
      assert.equal(e.weaponLocks([lock],5),undefined);
      const target=contact(),lon=scenario==='too late'?3.02:3.07;
      const round={shot_id:id,launcher_id:'ship',weapon_type:'SAM',target_track_id:target.track_id,position:{latitude_deg:2,longitude_deg:lon+.01},height_m:10};
      if(scenario!=='no range')s.contacts=[target];s.own_weapons_in_flight=[round];e.observe(s,6);
      round.position.longitude_deg=lon;const chase=e.observe(s,7)??e.detail(id,'terminal-ready','ship',7)!;
      if(scenario==='ready')moves.add(chase.move);else assert.equal(chase.move,'weapon-chase');
    }
  }
  assert.deepEqual(moves,new Set(['weapon-chase','weapon-chase-reveal']));
});
test('a terminal cue needs the exact launcher and a stalled chase releases the picture',()=>{
  for(const applied of [true,false]){
    const e=new FilmEditor(),s=frame();e.applied(e.observe(s,0)!.id,0);
    e.detail('ship','missile-release','shot-73',4);
    assert.equal(e.detail('shot-73','terminal-ready','air',7),undefined);
    const shot=e.detail('shot-73','terminal-ready','ship',8)!;if(applied)e.applied(shot.id,8.5);
    const deadline=applied?19.5:10;assert.equal(e.sceneDeadline,deadline);assert.equal(e.expire(deadline-.01),undefined);
    assert.equal(e.expire(deadline)?.reason,'reframe');
  }
});
test('after holding a crossing the director skips a fresher cue for a missile that already hit or disappeared',()=>{
  const e=new FilmEditor(),s=frame();
  s.own_weapons_in_flight=['shot-1','shot-2','shot-3','shot-4'].map(shot_id=>({shot_id,launcher_id:'ship',weapon_domain:'missile'}));
  e.applied(e.observe(s,0)!.id,0);
  const first=e.detail('shot-1','terminal-ready','ship',4)!;e.applied(first.id,4);
  e.witness(first.id,first.subject,6,false);
  e.detail('shot-2','terminal-ready','ship',7);
  e.detail('shot-3','terminal-ready','ship',7.1);
  e.detail('shot-4','terminal-ready','ship',7.2);
  s.own_weapons_in_flight.pop();
  s.battlefield_events=[{kind:'weapon_hit',sequence:1,shot_id:'shot-3',launcher_id:'ship'}];
  assert.equal(e.observe(s,8),undefined);
  assert.equal(e.witness(first.id,first.subject,8.2,true)?.subject,'shot-2');
});
test('a legacy guided bomb can still get a crossing after a missed release',()=>{
  const e=new FilmEditor(),s=frame();s.contacts=[contact()];e.applied(e.observe(s,0)!.id,0);
  const w={shot_id:'shot-62',launcher_id:'air',name:'AGM-62',weapon_type:'Guided Bomb',weapon_domain:'unknown',target_track_id:'track-3',position:{latitude_deg:2,longitude_deg:3.1},height_m:50};
  const release=e.native('air','launch',6,1,w.shot_id)!;e.applied(release.id,6);s.own_weapons_in_flight=[w];
  assert.equal(e.observe(s,9),undefined);
  const other=e.detail('ship','gunfire','',15)!;e.applied(other.id,15);
  w.position.longitude_deg=3.012;e.observe(s,20);w.position.longitude_deg=3.005;
  const crossing=e.observe(s,21)!;assert.deepEqual([crossing.reason,crossing.action,crossing.other],['weapon-outcome',w.shot_id,'air']);
  e.applied(crossing.id,21);e.witness(crossing.id,w.shot_id,21,false);
  s.own_weapons_in_flight=[];s.battlefield_events=[{sequence:2,kind:'contact_destroyed',track_id:'track-3'}];assert.equal(e.observe(s,22),undefined);
  assert.equal(e.witness(crossing.id,w.shot_id,25.3,true)?.move,'wreck');
  assert.equal(filmStore('unknown','Bomb'),'bomb');for(const label of ['Sonobuoy','Fuel Tank','Flare','Paratrooper'])assert.equal(filmStore('unknown',label),undefined);
});
test('an aircraft run-in can plant a pass; the exact owned bomb bypasses the normal cut wait',()=>{
  const e=new FilmEditor(),s=frame();s.own_units[1]={...s.own_units[1],speed_knots:320,platform_controls:{activity:'MoveToEngage'}};e.applied(e.observe(s,0)!.id,0);
  s.own_units[1]={...s.own_units[1],platform_controls:{activity:'EngageSurfaceContact'}};const pass=e.observe(s,10)!;assert.equal(pass.move,'fly-by');e.applied(pass.id,10);
  const follow=e.detail('air','bomb-release','shot-21',10.2)!;
  assert.deepEqual([follow.reason,follow.move,follow.subject],['bomb-drop','bomb-glide','shot-21']);
});
test('one exact bomb owns the whole drop until the native crossing or loss receipt',()=>{
  const s=frame(),e=new FilmEditor();e.observe(s,0);
  const follow=e.detail('air','bomb-release','shot-11',10)!;assert.equal(follow.other,'air');e.applied(follow.id,10.1);
  assert.equal(e.detail('air','bomb-release','shot-12',10.8),undefined);
  assert.equal(e.detail('ship','gunfire','',17),undefined);assert.equal(e.expire(38),undefined);
  assert.equal(e.observe(s,39),undefined); // Native ReportWeaponHit can arrive after the plot drops the bomb.
  const reframe=e.lostWeapon(follow.id,follow.subject,39.1)!;
  assert.deepEqual([reframe.reason,reframe.subject,reframe.move],['reframe','air','air-profile']);
});
test('a bomb release or underwater final can take over a defensive chase and its aftermath',()=>{
  for(const witness of [false,true])for(const kind of ['bomb','torpedo'] as const){
    const e=new FilmEditor(),s=frame(),opponent=frame();
    opponent.own_weapons_in_flight=[{shot_id:'shot-1',launcher_id:'ship',weapon_type:'SAM'}];
    s.own_units.push({actor_id:'sub',kind:2});s.contacts=[contact()];s.contacts[0].details.track_state=0;
    if(kind==='torpedo')s.own_weapons_in_flight=[{shot_id:'shot-2',launcher_id:'sub',weapon_domain:'torpedo',target_track_id:'track-3',height_m:-3}];
    e.applied(e.observe(s,0,undefined,opponent)!.id,0);
    const sam=e.detail('shot-1','terminal-ready','opp:ship',5)!;e.applied(sam.id,5);
    if(witness)e.witness(sam.id,sam.subject,5.2,false);
    const cut=kind==='bomb'?e.detail('air','bomb-release','shot-2',5.4):e.detail('shot-2','terminal-ready','sub',6.5);
    assert.ok(cut);assert.deepEqual([cut.subject,cut.move],['shot-2',kind==='bomb'?'bomb-glide':'torpedo-chase']);
    e.applied(cut.id,6.5);assert.equal(e.witness(sam.id,sam.subject,7,true),undefined);
    assert.equal(e.detail('air','bomb-release','shot-3',8),undefined,'another release cannot steal a surface approach');
    e.witness(cut.id,cut.subject,9,false);
    assert.equal(e.detail('air','bomb-release','shot-4',10),undefined,'protect the surface aftermath too');
  }
});
test('a missed bomb release can return for impact during or just after a defensive crossing',()=>{
  for(const stillHolding of [true,false]){
    const e=new FilmEditor(),s=frame();
    s.own_weapons_in_flight=[{shot_id:'shot-1',launcher_id:'ship',weapon_type:'SAM'},{shot_id:'shot-2',launcher_id:'air',weapon_type:'Bomb'}];
    e.applied(e.observe(s,0)!.id,0);
    const sam=e.detail('shot-1','terminal-ready','ship',5)!;e.applied(sam.id,5);e.witness(sam.id,sam.subject,6,false);
    if(!stillHolding){
      e.detail('ship','missile-release','shot-3',8.9);
      const launch=e.witness(sam.id,sam.subject,9.2,true)!;assert.equal(launch.reason,'launch');e.applied(launch.id,9.2);
    }
    const bomb=e.detail('shot-2','outcome-ready','air',10.5)!;
    assert.deepEqual([bomb.reason,bomb.subject],['weapon-outcome','shot-2']);
    e.applied(bomb.id,10.5);e.witness(bomb.id,bomb.subject,10.6,false);
    assert.equal(e.detail('shot-2','outcome-ready','air',11),undefined);
    assert.notEqual(e.witness(bomb.id,bomb.subject,13.8,true)?.subject,bomb.subject,'one outcome per bomb');
  }
});
test('a locked anti-ship approach survives the preceding impact and beats the next interceptor',()=>{
  const e=new FilmEditor(),s=frame(),opponent=frame();
  s.own_weapons_in_flight=['shot-1','shot-2','shot-3'].map((shot_id,i)=>({shot_id,launcher_id:'air',weapon_type:'ASM',target_track_id:`track-${i}`}));
  opponent.own_weapons_in_flight=[{shot_id:'shot-4',launcher_id:'ship',weapon_type:'SAM'}];
  e.applied(e.observe(s,0,undefined,opponent)!.id,0);
  const first=e.detail('shot-1','terminal-ready','air',5)!;e.applied(first.id,5);
  e.weaponLocks(['shot-2','shot-3'].map(shot=>({shot,launcher:'air',kind:'missile'})),6);
  assert.equal(e.detail('shot-2','terminal-ready','air',9),undefined);
  assert.equal(e.detail('shot-3','terminal-ready','air',9.2),undefined);
  e.witness(first.id,first.subject,10.5,false);
  s.own_weapons_in_flight=s.own_weapons_in_flight.slice(1,2); // The newer round disappeared during the hold.
  assert.equal(e.observe(s,13,undefined,opponent),undefined);
  assert.equal(e.detail('shot-4','terminal-ready','opp:ship',13.8),undefined);
  const next=e.witness(first.id,first.subject,14,true)!;
  assert.deepEqual([next.subject,next.reason],['shot-2','weapon-terminal']);
});
test('a fresh anti-ship crossing can recover a missed approach just after a defensive cut',()=>{
  const e=new FilmEditor(),s=frame();
  s.own_weapons_in_flight=[{shot_id:'shot-1',launcher_id:'ship',weapon_type:'SAM'},{shot_id:'shot-2',launcher_id:'air',weapon_type:'ASM'}];
  e.applied(e.observe(s,0)!.id,0);
  const sam=e.detail('shot-1','terminal-ready','ship',5)!;e.applied(sam.id,5);
  assert.equal(e.detail('shot-2','outcome-ready','air',5.125),undefined);
  assert.equal(e.pendingDeadline,6.25);e.witness(sam.id,sam.subject,5.6,false);
  const cut=e.expire(6.25)!;assert.deepEqual([cut.subject,cut.reason],['shot-2','weapon-terminal']);
});
test('a defensive salvo yields to a ship impact and a wreck holds against fresh interceptors',()=>{
  const e=new FilmEditor(),s=frame();s.contacts=[contact()];
  s.own_weapons_in_flight=['shot-1','shot-2','shot-3'].map(shot_id=>({shot_id,launcher_id:'ship',weapon_type:'SAM/ASuW'}));
  e.applied(e.observe(s,0)!.id,0);
  const sam=e.detail('shot-1','terminal-ready','ship',4)!;e.applied(sam.id,4);e.witness(sam.id,sam.subject,5,false);
  e.native('track-3','impact',8,1);e.detail('shot-2','terminal-ready','ship',8.1);
  const hit=e.witness(sam.id,sam.subject,8.2,true)!;assert.equal(hit.reason,'impact');e.applied(hit.id,8.2);
  assert.equal(e.detail('shot-2','terminal-ready','ship',12),undefined);
  const wreck=e.detail('track-3','hull-loss','',20)!;assert.equal(wreck.move,'wreck');e.applied(wreck.id,20);
  assert.equal(e.detail('shot-3','terminal-ready','ship',21.3),undefined);assert.equal(e.pendingDeadline,23.2);
  s.own_weapons_in_flight.push({shot_id:'shot-4',launcher_id:'air',weapon_type:'ASM'});e.observe(s,22);
  assert.equal(e.detail('shot-4','terminal-ready','air',22.5)?.subject,'shot-4');
});
test('subject-lost receipt is scoped to the current shot; confirmed destruction beats launcher fallback',()=>{
  const s=frame(),e=new FilmEditor();e.observe(s,0);s.contacts=[contact()];e.observe(s,3.5);
  assert.equal(e.detail('ship','missile-release','shot-11',4)?.reason,'launch');
  const follow=e.detail('shot-11','terminal-ready','ship',10)!;e.applied(follow.id,10);e.unavailable(follow.id-1,'shot-11',11,false);
  assert.equal(e.observe(s,13),undefined); // a stale receipt must not tear down the new shot
  e.unavailable(follow.id,'shot-11',14,false);s.own_weapons_in_flight=[];
  s.battlefield_events=[{sequence:2,kind:'contact_destroyed',shot_id:'shot-11',track_id:'track-3'}];
  const loss=e.observe(s,15)!;assert.equal(loss.reason,'loss');assert.equal(loss.subject,'track-3');
});
test('unavailable shots pick a different owned unit and an intentional aftermath can stay in place',()=>{
  const s=frame(),e=new FilmEditor(),opening=e.observe(s,0)!;e.unavailable(opening.id,'ship',1,true);
  const reframe=e.observe(s,10)!;assert.equal(reframe.subject,'air');assert.equal(reframe.reason,'reframe');
  const aftermath=new FilmEditor(),plot=frame();aftermath.observe(plot,0);plot.battlefield_events=[{sequence:1,kind:'own_unit_destroyed',actor_id:'ship'}];
  plot.own_units=plot.own_units.slice(1);const final=aftermath.observe(plot,10)!;assert.equal(final.reason,'loss');assert.ok(final.lossFix);
  assert.equal(aftermath.observe(plot,80),undefined);
});
test('physical submarine cues and stable station arrival remain below immediate visible action',()=>{
  const s=frame(),e=new FilmEditor();s.own_units.push({kind:2,actor_id:'sub'});s.own_units[0].tactical_state={on_station:false,formation_id:'formation-1'};e.observe(s,0);
  s.own_units[0]={...s.own_units[0],tactical_state:{on_station:true,formation_id:'formation-1'}};assert.equal(e.observe(s,8),undefined);assert.equal(e.observe(s,10),undefined);assert.equal(e.observe(s,11),undefined,'on station is already on screen');
  assert.equal(e.detail('sub','mast','',21)?.move,'waterline');assert.equal(e.detail('sub','surface','',24),undefined);assert.equal(e.observe(s,26)?.reason,'surface');
});
test('a hit burst on the pictured ship holds; a new consequence on a different ship can cut',()=>{
  const e=new FilmEditor(),s=frame();s.contacts=[contact()];e.observe(s,0);s.battlefield_events=[{kind:'own_unit_hit',actor_id:'ship',sequence:1}];
  assert.equal(e.observe(s,8),undefined);s.battlefield_events.push({kind:'weapon_hit',track_id:'track-3',sequence:2});assert.equal(e.observe(s,9)?.subject,'track-3');
});
test('impact on the ship in frame protects the explosion from a queued SAM without pinning the camera',()=>{
  for(const direct of [true,false]){
    const e=new FilmEditor(),s=frame(),opponent=frame();
    opponent.own_weapons_in_flight=[{shot_id:'shot-2',launcher_id:'ship',weapon_type:'SAM'}];
    e.applied(e.observe(s,0,undefined,opponent)!.id,0);
    const launch=e.detail('opp:ship','missile-release','shot-1',5)!;e.applied(launch.id,5);
    assert.equal(e.detail('shot-2','terminal-ready','opp:ship',6),undefined);assert.equal(e.pendingDeadline,7.2);
    if(direct)e.collect(()=>e.native('opp:ship','impact',7,1));
    else {opponent.battlefield_events=[{kind:'own_unit_hit',sequence:1,actor_id:'ship'}];assert.equal(e.observe(s,7,undefined,opponent),undefined);}
    assert.equal(e.expire(7.2),undefined);assert.equal(e.pendingDeadline,10.2);
    e.native('opp:ship','impact',8,2);assert.equal(e.pendingDeadline,10.2,'a burst does not restart the hold');
    assert.equal(e.detail('shot-2','terminal-ready','opp:ship',9),undefined);
    assert.equal(e.expire(10.19),undefined);assert.equal(e.expire(10.2)?.subject,'shot-2');
  }
});
test('ordinary surface, ground and submarine action shots review after seven spectator seconds',()=>{
  for(const [kind,domain] of [[1,'surface'],[2,'submarine'],[5,'land']] as const)
    for(const subject of ['ship','track-3'])for(const reason of ['launch','gunfire','impact']){
    const s=frame(),e=new FilmEditor(),target=contact();target.details.reported_type=domain;s.contacts=[target];
    s.own_units[0]={...s.own_units[0],kind};s.own_units.unshift({actor_id:'flagship',kind:1});e.applied(e.observe(s,0)!.id,0);
    const action=reason==='gunfire'?e.detail(subject,'gunfire','',4):e.native(subject,reason,4,1);
    assert.ok(action);e.applied(action.id,5);
    if(domain==='land')assert.ok(['orbit','push'].includes(action.move));
    if(domain==='submarine')assert.ok((reason==='launch'?['sub-launch','sub-bow','wide','sail-by']:['sub-quarter','sub-bow','sub-stern','sub-silhouette']).includes(action.move));
    assert.equal(e.sceneDeadline,12);
    assert.equal(e.expire(11.99),undefined);
    assert.notEqual(e.expire(12)?.subject,undefined,'the next picture can cut at the review, not at the quiet-shot limit');
  }
});
test('a submarine mast or surfacing reveal uses the waterline and a brief review',()=>{
  for(const cue of ['mast','surface']){
    const s=frame(),e=new FilmEditor();s.own_units.push({kind:2,actor_id:'sub'});e.applied(e.observe(s,0)!.id,0);
    const shot=e.detail('sub',cue,'',5)!;assert.equal(shot.move,'waterline');e.applied(shot.id,6);
    assert.equal(e.sceneDeadline,13);
  }
});
test('stock under-fire warning can frame the threatened unit via fast cue or snapshot, but not twice',()=>{
  for(const direct of [false,true]){
    const e=new FilmEditor(),s=frame(),warning={sequence:2,kind:'own_unit_under_fire',actor_id:'air'};
    s.contacts=[contact()];e.applied(e.observe(s,0)!.id,0);
    e.native('track-3','under-fire',3.5,1);
    assert.equal(e.pendingDeadline,undefined,'a hostile contact is not the threatened own unit');
    s.battlefield_events=[warning];const cut=(direct?e.native('air','under-fire',4,2):e.observe(s,4))!;
    assert.deepEqual([cut.reason,cut.subject,cut.move,cut.other],['under-fire','air','air-wide',undefined]);e.applied(cut.id,4);
    s.battlefield_events=[warning];assert.equal(e.observe(s,9),undefined);
    assert.equal(e.native('air','under-fire',10,2),undefined);assert.equal(e.expire(10),undefined);
  }
  const samEditor=new FilmEditor(),s=frame();
  samEditor.applied(samEditor.observe(s,0)!.id,0);
  s.battlefield_events=[{sequence:3,kind:'own_unit_sam_inbound',actor_id:'air'}];
  const samCut=samEditor.observe(s,4)!;
  assert.deepEqual([samCut.reason,samCut.subject],['warning','air'],'SAM inbound cues cinematic warning beat');
});
test('an untyped legacy lock follows the exact release and cannot pin or reclaim the camera',()=>{
  const e=new FilmEditor(),s=frame(),first=e.observe(s,0)!;e.applied(first.id,0);const a={shot:'shot--31',launcher:'ship'},b={shot:'shot-8',launcher:'air'};
  const launch=e.native('ship','launch',4,1,a.shot)!;e.applied(launch.id,4);
  assert.equal(e.weaponLocks([b,a],5),undefined);const chase=e.expire(6.21)!;e.applied(chase.id,6.21);
  assert.deepEqual([chase.subject,chase.action,chase.narrative],[a.shot,launch.action,launch.narrative]);assert.equal(chase.move,'weapon-chase-tele');
  const reset=e.expire(18.22)!;assert.notEqual(reset.subject,a.shot);e.applied(reset.id,18.22);assert.equal(e.weaponLocks([b,a],21),undefined);
});
test('lock loss need not abandon a visible weapon; a vanished weapon can recover immediately',()=>{
  const a={shot:'shot-2',launcher:'ship'};
  const otherLocks=Array.from({length:80},(_,i)=>({shot:`shot-${i+100}`,launcher:'unavailable-launcher'}));
  for(const gone of [true,false]){const e=new FilmEditor(),s=frame();e.observe(s,0);const shot=e.weaponLocks([...otherLocks,a],5)!;e.applied(shot.id,5);
    const otherShots=otherLocks.map(lock=>({shot_id:lock.shot,launcher_id:lock.launcher,weapon_type:'Missile'}));
    s.own_weapons_in_flight=gone?otherShots:[...otherShots,{shot_id:a.shot,launcher_id:'ship',weapon_type:'Torpedo'}];assert.equal(e.weaponLocks([],6),undefined);
    if(gone){assert.equal(e.observe(s,6.1)?.reason,'reframe');}else{assert.equal(e.detail('air','gunfire','',6.1),undefined);assert.equal(e.expire(10),undefined);assert.equal(e.detail('ship','gunfire','',11)?.reason,'gunfire');}}
  const e=new FilmEditor();e.observe(frame(),0);e.weaponLocks([a],1);e.weaponLocks([],2);assert.equal(e.expire(5),undefined);
  const live=new FilmEditor();live.observe(frame(),0);const shot=live.weaponLocks([a],5)!;live.applied(shot.id,5);
  assert.equal(live.lostWeapon(shot.id-1,a.shot,5.2),undefined);const replacement=live.lostWeapon(shot.id,a.shot,5.3)!;
  assert.deepEqual([replacement.reason,replacement.subject],['reframe','ship']);
});
test('fixed-wing roll and approach keep the exact host and side, without recutting at liftoff or rollout',()=>{
  for(const kind of [1,5]){const s=frame();s.own_units[0].kind=kind;const e=new FilmEditor();e.observe(s,0);
    const dep=e.detail('air','roll','ship',5)!;assert.deepEqual([dep.subject,dep.other,dep.move,dep.direction],['air','ship','departure-right',-1]);e.applied(dep.id,5);
    assert.equal(e.native('air','takeoff',12,1,'ship'),undefined);const final=e.detail('ship','short-final','air',18)!;e.applied(final.id,18);
    assert.deepEqual([final.subject,final.other,final.move,final.direction],['air','ship','air-landing',-1]);assert.equal(e.native('air','landing',25,2),undefined);}
});
test('rollout completion never cuts back to the aircraft after the director has moved on',()=>{
  for(const source of ['native','snapshot']){
    const e=new FilmEditor(),s=frame();e.applied(e.observe(s,0)!.id,0);
    const final=e.detail('ship','short-final','air',5)!;e.applied(final.id,5);
    const next=e.detail('ship','gunfire','',10)!;e.applied(next.id,10);
    if(source==='native')assert.equal(e.native('air','landing',16,1,'ship'),undefined);
    else{s.battlefield_events=[{sequence:1,kind:'own_aircraft_landed',actor_id:'air',deck_actor_id:'ship'}];assert.equal(e.observe(s,16),undefined);}
    assert.equal(e.shot?.id,next.id);
  }
});
test('short finals rotate across acquired aircraft, keeping the deck camera on carriers and rollout in the same shot',()=>{
  for(const kind of [1,5]){const s=frame(),e=new FilmEditor();s.own_units[0].kind=kind;
    for(const id of ['b','c','d','e','rejected'])s.own_units.push({actor_id:id,kind:3});e.applied(e.observe(s,0)!.id,0);
    const first=e.detail('ship','short-final','rejected',5)!;e.unavailable(first.id,'rejected',5,true);
    const moves=[];for(const [i,id] of ['air','b','c','d','e'].entries()){
      const t=10+10*i,shot=e.detail('ship','short-final',id,t)!;assert.deepEqual([shot.subject,shot.other],[id,'ship']);moves.push(shot.move);
      e.applied(shot.id,t);assert.equal(e.native(id,'landing',t+2,i+1,'ship'),undefined);
    }assert.deepEqual(moves,['air-landing','pass','approach-left','fly-by','air-landing']);
  }
});
test('legacy settings restore only the camera switch; chat has no director listener or output',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'cinema-settings-'));const live=new EventEmitter() as LiveSession;const host=()=>new Cinematic(live,dir);
  try{const f=join(dir,'cinematic.json');await writeFile(f,JSON.stringify({enabled:true,voices:true,captions:true}));const first=host();await first.start();assert.deepEqual(first.display(),{enabled:true,scope:'player',connected:false,subject:''});assert.equal(live.listenerCount('chat'),0);
    const saved=first.set({enabled:false});await first.close();await saved;assert.deepEqual(JSON.parse(await readFile(f,'utf8')),{enabled:false,scope:'player'});const second=host();await second.start();assert.equal(second.display().enabled,false);assert.equal(second.display().scope,'player');await second.close();}
  finally{await rm(dir,{force:true,recursive:true});}
});
test('the cinematic shortcut hands over the camera with Player commanders off',{timeout:5000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'cinema-play-mode-')),snapshot={...frame(),session_id:'link-a1b2c3d4'},ticket='cinema-'+snapshot.session_id;
  const live=Object.assign(new EventEmitter(),{state:{session:'match'},snapshot,presentationDirectory:dir,playEnabled:false});
  const cinema=new Cinematic(live as unknown as LiveSession,dir);let socket:Socket|undefined;
  try{
    await cinema.start();await cinema.set({enabled:true});
    const files=watch(dir,{signal:t.signal});const first=files.next();live.emit('snapshot');
    for(let event=await first;!event.done&&event.value.filename!==ticket;event=await files.next()){}
    await files.return?.();
    const [port,key]=(await readFile(join(dir,ticket),'utf8')).split('\n');
    socket=connect(+port,'127.0.0.1');socket.setTimeout(3000,()=>socket?.destroy());
    const lines=createInterface({input:socket})[Symbol.asyncIterator]();socket.write(key+'\n');
    let state=JSON.parse((await lines.next()).value!);assert.equal(state.on,true);assert.equal(state.broadcast,false);assert.equal(state.shot.subject,'ship');
    assert.deepEqual(Object.keys(state).sort(),['broadcast','epoch','on','shot']);
    for(const enabled of [false,true]){
      const epoch=state.epoch;
      socket.write(JSON.stringify({kind:'toggle',epoch})+'\n');
      do{state=JSON.parse((await lines.next()).value!);}while(state.epoch===epoch);
      assert.equal(state.epoch,epoch+1);assert.equal(state.on,enabled);
      assert.equal(state.shot?.subject,enabled?'ship':undefined);
    }
    socket.write(JSON.stringify({kind:'select',epoch:state.epoch,subject:'air'})+'\n');
    do{state=JSON.parse((await lines.next()).value!);}while(state.shot?.subject!=='air');
    assert.deepEqual([state.shot.subject,state.shot.reason],['air','focus']);
  }finally{socket?.destroy();await cinema.close();await rm(dir,{recursive:true,force:true});}
  assert.equal(live.listenerCount('play_mode'),0);
});
test('independent camera wire rejects unauthenticated, malformed session, and previous-generation cues',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'cinema-test-')),id='link-11223344',events=new EventEmitter(),feedback:Row[]=[];
  for(const badId of ['','1'.repeat(32),'link-1234','link-123456789','link-ABCDEF12','../link-12345678'])
    await assert.rejects(cameraLink(dir,badId,()=>{},()=>{}),/Invalid wire session/);
  const link=await cameraLink(dir,id,()=>{},r=>{feedback.push(r);events.emit('native');});
  try{const [p,key]=(await readFile(join(dir,'cinema-'+id),'utf8')).split('\n');const bad=connect(+p,'127.0.0.1');bad.write('wrong\n');await once(bad,'close');
    const socket=connect(+p,'127.0.0.1');const lines=createInterface({input:socket})[Symbol.asyncIterator]();link.send({on:true,epoch:4,shot:{subject:'actor-3'}});socket.write(key+'\n');assert.equal(JSON.parse((await lines.next()).value!).shot.subject,'actor-3');
    const read=once(events,'native');socket.write('{"kind":"beat","epoch":3}\n{"kind":"beat","epoch":4,"reason":"takeoff"}\n');await read;assert.deepEqual(feedback.map(r=>r.reason),['takeoff']);
    const locks=Array.from({length:300},(_,i)=>({shot:`shot-${i}`,launcher:`actor-${i}`}));
    const lockState=JSON.stringify({kind:'locks',epoch:4,locks});assert.ok(lockState.length>8192);
    const readLocks=once(events,'native');socket.write(lockState.slice(0,6000));socket.write(lockState.slice(6000)+'\n');
    await readLocks;assert.deepEqual(feedback.at(-1)?.locks,locks);socket.destroy();}
  finally{link.close();await rm(dir,{recursive:true,force:true});}
});
test('fly-by and takeoff pass use short post-crossing deadlines instead of quiet holds',()=>{
  const s=frame(),e=new FilmEditor();e.applied(e.observe(s,0)!.id,0);
  s.battlefield_events=[{sequence:1,kind:'waypoint_arrived',actor_id:'air'}];
  const fly=e.observe(s,10)!;assert.equal(fly.move,'fly-by');e.applied(fly.id,10);
  assert.equal(e.sceneDeadline,17.5);assert.equal(e.expire(17.49),undefined);assert.notEqual(e.expire(17.5),undefined);
  const p=new FilmEditor(),ps=frame();ps.own_units.push({actor_id:'air-b',kind:3});p.applied(p.observe(ps,0)!.id,0);
  const first=p.detail('air','roll','ship',5)!;p.applied(first.id,5);
  const gun=p.detail('ship','gunfire','',10)!;p.applied(gun.id,10);
  const pass=p.detail('air-b','roll','ship',60)!;assert.equal(pass.move,'pass');p.applied(pass.id,60);
  assert.equal(p.sceneDeadline,72);
});
test('active defensive fire holds the engagement at platform review instead of cutting away to roster',()=>{
  const s=frame(),e=new FilmEditor();
  const helo={...contact(),track_id:'track-helo',details:{track_state:1,identification:3,reported_type:'helicopter'},classification:{label:'helicopter'}};
  s.contacts=[contact(),helo];e.applied(e.observe(s,0)!.id,0);
  const launch=e.detail('track-3','missile-release','shot-1',10)!;e.applied(launch.id,10);
  // Suppressed burst keeps the engagement hot during the 7s platform review.
  assert.equal(e.detail('track-3','missile-release','shot-2',14),undefined);
  assert.equal(e.detail('track-3','gunfire','',14.5),undefined);
  assert.equal(e.expire(17.1),undefined,'must not cut away to a hovering helicopter mid-salvo');
  assert.equal(e.expire(19.6)?.reason,'roster','once firing pauses for 5s, normal review resumes');
});
test('fixed land bases never trigger deck or deck-ops reframe shots, and generic tracks share one class bucket',()=>{
  const s=frame(),e=new FilmEditor();
  s.own_units.push({actor_id:'afb',kind:5,identity:{class_label:'Airbase'},tactical_state:{flight_deck:{launch_task_count:0}}});
  e.applied(e.observe(s,0)!.id,0);
  s.own_units[2].tactical_state.flight_deck.launch_task_count=2;
  assert.equal(e.observe(s,10),undefined,'land airbase launch queue does not earn a deck cut');
  const roll=e.detail('air','roll','afb',15)!;e.applied(roll.id,15,'air-mount-aft');
  assert.notEqual(e.expire(22.1)?.subject,'afb','deck-ops reframe must skip fixed land bases');
  const r=new FilmEditor(),rs=frame();rs.own_units[0].identity.class_label='Virginia';rs.own_units[1].identity={class_label:'F-4E'};
  rs.contacts=[
    {...contact(),track_id:'h1',details:{track_state:1,identification:3,reported_type:'helicopter'},classification:{label:'helicopter'}},
    {...contact(),track_id:'h2',details:{track_state:1,identification:3,reported_type:'helicopter'},classification:{label:'helicopter'}},
    {...contact(),track_id:'h3',details:{track_state:1,identification:3,reported_type:'helicopter'},classification:{label:'helicopter'}},
  ];
  r.applied(r.observe(rs,0)!.id,0);
  const picks=[];
  for(let i=0;i<2;i++){const shot=r.expire(20+20*i)!;picks.push(shot.subject);r.applied(shot.id,20+20*i);}
  assert.ok(picks.includes('air'),'three generic helicopters share one bucket instead of crowding out F-4Es');
});
test('identified enemy surface groups compose formation shots from the player plot',()=>{
  const s=frame(),e=new FilmEditor();s.own_units[0].identity.class_label='Virginia';
  s.own_units=[s.own_units[0]];
  s.contacts=[
    {...contact(),track_id:'track-a',classification:{label:'Kiev'},position_estimate:{latitude_deg:2,longitude_deg:3}},
    {...contact(),track_id:'track-b',classification:{label:'Sovremennyy'},position_estimate:{latitude_deg:2.012,longitude_deg:3.01}},
    {...contact(),track_id:'track-c',classification:{label:'Udaloy'},position_estimate:{latitude_deg:1.99,longitude_deg:3.012}},
  ];
  e.applied(e.observe(s,0)!.id,0);
  const cut=e.expire(20)!;assert.equal(cut.move,'ship-formation');assert.equal(cut.formation?.length,2);
  const crossing=new FilmEditor();
  crossing.applied(crossing.observe(s,0,c=>c.track_id==='track-a'?0:c.track_id==='track-b'?90:180)!.id,0);
  assert.equal(crossing.expire(20)?.formation,undefined,'nearby tracks on different reported courses do not make a formation shot');
});
test('surface wrecks survive long terminal holds, skip immediate duplicate wrecks, and air losses retain wingmates',()=>{
  const e=new FilmEditor(),s=frame();s.contacts=[contact()];e.applied(e.observe(s,0)!.id,0);
  e.detail('ship','missile-release','shot-90',4);
  const chase=e.detail('shot-90','terminal-ready','ship',6)!;e.applied(chase.id,6);
  s.contacts=[];s.battlefield_events=[{sequence:1,kind:'contact_destroyed',track_id:'track-3'}];
  assert.equal(e.observe(s,7),undefined);
  e.witness(chase.id,'shot-90',16,false);
  const wreck=e.witness(chase.id,'shot-90',19.2,true)!;
  assert.deepEqual([wreck.move,wreck.subject],['wreck','track-3'],'wreck survives a 12s crossing hold');
  e.applied(wreck.id,19.2);
  assert.equal(e.detail('track-3','sinking','',28),undefined,'do not immediately recut to a second wreck on the same hull');
  // Wingmate continuity after aircraft loss + solo own aircraft loss aftermath.
  const a=new FilmEditor(),as=frame();
  as.own_units[1]={actor_id:'lead',kind:3,position:{latitude_deg:2,longitude_deg:3},tactical_state:{formation_id:'cap-1',height_m:500}};
  as.own_units.push({actor_id:'wing',kind:3,position:{latitude_deg:2.02,longitude_deg:3.02},tactical_state:{formation_id:'cap-1',height_m:500}});
  as.own_units.push({actor_id:'solo',kind:3,position:{latitude_deg:3,longitude_deg:4},tactical_state:{height_m:500}});
  a.applied(a.observe(as,0)!.id,0);
  as.own_units[1]={...as.own_units[1],tactical_state:{damage_state:'destroyed'}};
  const react=a.observe(as,10)!;assert.deepEqual([react.reason,react.subject],['reaction','wing']);a.applied(react.id,10);
  as.own_units[3]={...as.own_units[3],tactical_state:{damage_state:'destroyed'}};
  const soloLoss=a.observe(as,20)!;assert.deepEqual([soloLoss.reason,soloLoss.subject],['loss','solo']);
});
test('a loss after detaching does not cut to the former wingmate',()=>{
  const s=frame(),e=new FilmEditor();
  const jet=(actor_id:string,lon:number)=>({actor_id,kind:3,position:{latitude_deg:2,longitude_deg:lon},tactical_state:{formation_id:'flight',height_m:500}});
  s.own_units=[s.own_units[0],jet('lead',3),jet('wing',3.01)];
  e.applied(e.observe(s,0)!.id,0);
  s.own_units[1]={...s.own_units[1],tactical_state:{height_m:500}};e.observe(s,1);
  s.own_units[1]={...s.own_units[1],tactical_state:{height_m:500,damage_state:'destroyed'}};
  const shot=e.observe(s,10)!;assert.deepEqual([shot.reason,shot.subject],['loss','lead']);
});
test('nighttime framing avoids dark vertical silhouettes and de-prioritizes dark enemy helicopters',()=>{
  for(const reason of ['roster','arrival','station'] as const){
    for(let take=0;take<8;take++){
      const move=framing(reason,'air',300,false,take,[],1500,take,true);
      assert.ok(!['underside','overhead','fly-by'].includes(move),`night ${reason} chose dark silhouette ${move}`);
    }
  }
  const s=frame(),e=new FilmEditor();
  // Guam local night (~20:00 local, solar elevation < -15 deg).
  s.mission_clock={local_offset_hours:9,zulu_at_zero_s:488700300};s.simulation_s=15000;
  s.own_units[0]={...s.own_units[0],position:{latitude_deg:13.5,longitude_deg:144.8},identity:{class_label:'Virginia'}};
  s.own_units[1]={...s.own_units[1],position:{latitude_deg:13.6,longitude_deg:144.9},identity:{class_label:'F-4E'},speed_knots:300,tactical_state:{height_m:1500}};
  s.contacts=[
    {...contact(),track_id:'h1',position_estimate:{latitude_deg:14,longitude_deg:144},details:{track_state:1,identification:3,reported_type:'helicopter'},classification:{label:'Ka-25TS'}},
    {...contact(),track_id:'s1',position_estimate:{latitude_deg:14.1,longitude_deg:144},details:{track_state:1,identification:3,reported_type:'surface'},classification:{label:'Kiev'}},
  ];
  e.applied(e.observe(s,0)!.id,0);
  const first=e.expire(20)!;assert.equal(first.subject,'s1','at night, ships outrank dark enemy helicopters on roster');
});
test('submarine launches frame the front quarter and sub-launched missiles cut quickly to side profile or lookback without blocking terminal',()=>{
  assert.equal(framing('launch','sub',8,true,0,[]),'sub-launch');
  assert.equal(framing('launch','sub',8,true,0,['tracking']),'sub-launch','prior tracking must not penalize sub-launch into wide');
  assert.equal(framing('launch','sub',8,true,0,['sub-bow']),'sub-launch','prior sub-bow must not penalize sub-launch');
  assert.equal(framing('launch','sub',8,true,0,['sub-launch']),'sub-bow');
  assert.equal(framing('launch','sub',8,true,0,['sub-bow','sub-launch']),'wide');
  assert.equal(framing('launch','sub',2,true,0,['wide','sub-bow','sub-launch']),'sub-launch');
  assert.equal(framing('jettison','sub',10,false,0,[]),'sub-stern','submarine noisemaker jettison frames the stern');
  const followMoves=new Set<string>();
  for(let i=0;i<32;i++){
    const s=frame(),e=new FilmEditor();s.session_id=`sub-missile-${i}`;
    s.own_units.push({actor_id:'sub',kind:2,speed_knots:8,position:{latitude_deg:1,longitude_deg:2.1},tactical_state:{height_m:-25}});
    s.contacts=[contact()];e.applied(e.observe(s,0)!.id,0);
    const launch=e.detail('sub','missile-release','shot-501',10)!;
    assert.deepEqual([launch.subject,launch.reason,launch.move],['sub','launch','sub-launch']);e.applied(launch.id,10);
    s.own_weapons_in_flight=[{shot_id:'shot-501',launcher_id:'sub',weapon_domain:'missile',weapon_type:'ASM',target_track_id:'track-3',position:{latitude_deg:1,longitude_deg:2.1},height_m:-24}];
    assert.equal(e.observe(s,10.6),undefined); // waits for 1.25s cut window
    const follow=e.expire(11.26)!;
    assert.deepEqual([follow.subject,follow.reason,follow.other],['shot-501','weapon-follow','sub']);
    assert.ok(follow.move==='weapon-profile'||follow.move==='weapon-lookback');
    followMoves.add(follow.move);e.applied(follow.id,11.26);
    const terminal=e.detail('shot-501','terminal-ready','sub',40)!;
    assert.deepEqual([terminal.subject,terminal.reason,terminal.move],['shot-501','weapon-terminal','weapon-chase']);
  }
  assert.deepEqual(followMoves,new Set(['weapon-profile','weapon-lookback']));
  // Submarine torpedoes stay on sub-launch for the opening release, then cut to torpedo-profile without blocking terminal.
  const ts=frame(),te=new FilmEditor();
  ts.own_units.push({actor_id:'sub',kind:2,speed_knots:8,position:{latitude_deg:1,longitude_deg:2.1},tactical_state:{height_m:-25}});
  te.applied(te.observe(ts,0)!.id,0);
  const tLaunch=te.detail('sub','torpedo-release','shot-601',10)!;
  assert.equal(tLaunch.move,'sub-launch');te.applied(tLaunch.id,10);
  ts.own_weapons_in_flight=[{shot_id:'shot-601',launcher_id:'sub',weapon_domain:'torpedo',weapon_type:'Torpedo',position:{latitude_deg:1,longitude_deg:2.1},height_m:-25}];
  assert.equal(te.observe(ts,12.5),undefined);
  const tFollow=te.observe(ts,15.6)!;
  assert.deepEqual([tFollow.subject,tFollow.reason,tFollow.move],['shot-601','weapon-follow','torpedo-profile']);
  te.applied(tFollow.id,15.6);
  assert.equal(te.sceneDeadline,24.6,'torpedo-profile holds for 9s');
  const tTerm=te.detail('shot-601','terminal-ready','sub',45)!;
  assert.deepEqual([tTerm.subject,tTerm.reason,tTerm.move],['shot-601','weapon-terminal','torpedo-chase']);
  // Submarine warning holds 7.5s (longer than fast 4.5s jet evasion) and sub-silhouette respects its 60s editor cooldown.
  const ws=frame(),we=new FilmEditor();
  ws.own_units.push({actor_id:'sub',kind:2,speed_knots:10,position:{latitude_deg:1,longitude_deg:2},tactical_state:{height_m:-30}});
  we.applied(we.observe(ws,0)!.id,0);
  const warn=we.detail('sub','pressure','',5)!;
  assert.equal(warn.reason,'warning');assert.ok(['sub-quarter','sub-stern','sub-bow'].includes(warn.move));
  we.applied(warn.id,5);
  assert.equal(we.sceneDeadline,12.5,'submarine warning holds 7.5s for slow underwater evasion');
  assert.notEqual(framing('roster','sub',10,false,3,[],-30,undefined,false,false),'sub-silhouette');
  // Hostile noisemaker countermeasures reported with submarine domain must never be filmed as enemy submarines.
  const ns=frame(),ne=new FilmEditor();
  ns.own_units=[{actor_id:'sub',kind:2,speed_knots:10,position:{latitude_deg:1,longitude_deg:2},tactical_state:{height_m:-30}}];
  ne.applied(ne.observe(ns,0)!.id,0);
  ns.contacts=[{track_id:'track-nm',affiliation:3,location_kind:1,position_estimate:{latitude_deg:1.01,longitude_deg:2.01},
    details:{identification:3,track_state:1,reported_type:'submarine',reported_height_ft:-300,detected_signatures:[{category:'UnitCategory',key:'Noisemaker',label:'Noisemaker'}]}}];
  assert.equal(ne.observe(ns,5),undefined,'noisemaker countermeasure must not trigger submarine identification/reveal');
});
test('sea-skimming formations earn flight-quarter on wingmen and combat beats, and low underside is gated out',()=>{
  const s=frame(),e=new FilmEditor();
  const jet=(actor_id:string,longitude_deg:number,is_leader:boolean)=>({actor_id,kind:3,speed_knots:560,position:{latitude_deg:1,longitude_deg},
    tactical_state:{is_leader,formation_id:'strike',heading_deg:180,height_m:25}});
  s.own_units[1]=jet('lead',2,true);s.own_units.push(jet('wing-2',2.002,false),jet('wing-3',2.004,false));
  e.applied(e.observe(s,0)!.id,0);
  const combat=e.native('wing-2','under-fire',4,1)!;
  assert.deepEqual([combat.subject,combat.move,combat.formation],['wing-2','flight-quarter',['lead','wing-3']]);
  e.applied(combat.id,4);
  const lowChoices=new Set(Array.from({length:8},(_,i)=>framing('roster','air',560,false,i,[],80)));
  assert.ok(!lowChoices.has('underside'),'sea-skimming aircraft must not propose underside');
  // Tight air-portrait holds cap at 9s and actually resolve at expiry even on quiet beats.
  const ps=frame(),pe=new FilmEditor();
  pe.applied(pe.observe(ps,0)!.id,0);
  const p=pe.observe(ps,20)!;pe.applied(p.id,20,'air-portrait');
  assert.equal(pe.sceneDeadline,29);
  assert.ok(pe.expire(29),'quiet air-portrait must cut away when its 9s deadline expires');
});
test('warning attaches the nearest plotted hostile missile track without flight-quarter preemption, and mid-low turning jets earn air-maneuver',()=>{
  const s=frame(),e=new FilmEditor();s.simulation_s=0;
  s.own_units[1]={actor_id:'air',kind:3,speed_knots:560,position:{latitude_deg:1,longitude_deg:2},tactical_state:{is_leader:true,formation_id:'strike',height_m:80,heading_deg:358}};
  s.own_units.push({actor_id:'wing',kind:3,speed_knots:560,position:{latitude_deg:1,longitude_deg:2.002},tactical_state:{is_leader:false,formation_id:'strike',height_m:80,heading_deg:358}});
  s.contacts=[
    {track_id:'track-far',affiliation:3,details:{track_state:1,identification:3,reported_type:'missile'},location_kind:1,position_estimate:{latitude_deg:1.1,longitude_deg:2}},
    {track_id:'track-near',affiliation:3,details:{track_state:1,identification:3,reported_type:'missile'},location_kind:1,position_estimate:{latitude_deg:1.01,longitude_deg:2}},
  ];
  e.applied(e.observe(s,0)!.id,0);
  const warn=e.detail('air','pressure','',4)!;
  assert.deepEqual([warn.move,warn.secondary,warn.formation],['air-evasion','track-near',undefined]);
  e.applied(warn.id,4);
  s.simulation_s=1;const next=e.observe(s,16);if(next)e.applied(next.id,16);
  s.contacts.push({track_id:'track-near-2',affiliation:3,details:{track_state:1,identification:3,reported_type:'missile'},location_kind:1,position_estimate:{latitude_deg:1.005,longitude_deg:2}});
  s.simulation_s=2;s.own_units[1]={...s.own_units[1],tactical_state:{is_leader:true,formation_id:'strike',height_m:80,heading_deg:14}};
  e.observe(s,19);
  const turnWarn=e.detail('air','pressure','track-near-2',19)!;
  assert.deepEqual([turnWarn.move,turnWarn.secondary],['air-maneuver','track-near-2']);
});
test('standoff glide bombs release after 12s while letting outcome-ready catch the impact',()=>{
  const s=frame(),e=new FilmEditor();s.contacts=[contact()];e.applied(e.observe(s,0)!.id,0);
  const bomb={shot_id:'shot-620',launcher_id:'air',name:'AGM-62',weapon_type:'Guided Bomb',weapon_domain:'unknown',target_track_id:'track-3',position:{latitude_deg:2,longitude_deg:3.25},height_m:10800};
  const drop=e.detail('air','bomb-release',bomb.shot_id,10)!;assert.deepEqual([drop.reason,drop.move],['bomb-drop','bomb-glide']);
  e.applied(drop.id,10);s.own_weapons_in_flight=[bomb];e.observe(s,11);
  assert.equal(e.sceneDeadline,22,'long standoff glide bomb must not hold for 90s');
  assert.equal(e.expire(21.99),undefined);
  const cut=e.expire(22)!;assert.notEqual(cut.subject,bomb.shot_id);e.applied(cut.id,22);
  // Later when the glide bomb arrives at the target, outcome-ready returns for the impact.
  const impact=e.detail(bomb.shot_id,'outcome-ready','air',120)!;assert.deepEqual([impact.reason,impact.subject],['weapon-outcome',bomb.shot_id]);
});
test('resolving wreck and air-mount shots do not deadlock during hot engagements without a same-story successor',()=>{
  const s=frame(),e=new FilmEditor();s.contacts=[contact()];e.applied(e.observe(s,0)!.id,0);
  const sink=e.detail('track-3','sinking','',10)!;assert.equal(sink.move,'wreck');e.applied(sink.id,10);
  assert.equal(e.sceneDeadline,22);
  const next=e.expire(22)!;assert.equal(next.reason,'roster','roster must beat onAir=0 when resolving a hot wreck');
  // Air-mount-cockpit reframe in a hot story also exits cleanly at 7s.
  const e2=new FilmEditor(),s2=frame();s2.own_units.push({actor_id:'escort',kind:1});e2.applied(e2.observe(s2,0)!.id,0);
  const gun=e2.detail('air','gunfire','',10)!;e2.applied(gun.id,10,'air-mount-cockpit');
  assert.equal(e2.sceneDeadline,17);
  assert.ok(e2.expire(17),'resolving cockpit mount must not wait for 40s hot expiry');
});
test('fly-by recovery reframe preserves the 7.5s pass deadline instead of stretching to 30s',()=>{
  const s=frame(),e=new FilmEditor();s.own_units[1]={...s.own_units[1],speed_knots:350,platform_controls:{activity:'Navigate'}};
  e.applied(e.observe(s,0)!.id,0);
  s.own_units[1]={...s.own_units[1],platform_controls:{activity:'EngageAirContact'}};
  const pass=e.observe(s,10)!;assert.equal(pass.move,'fly-by');e.applied(pass.id,10);
  e.reframed(pass.id,'wingman');
  assert.equal(e.sceneDeadline,17.5,'a reframed fly-by must keep its 7.5s pass budget');
  assert.ok(e.expire(17.5),'reframed fly-by must cut cleanly at 7.5s');
});
test('takeoff and approach non-mount moves resolve at 13s and landing lookbacks stay rare',()=>{
  const s=frame(),e=new FilmEditor();e.applied(e.observe(s,0)!.id,0);
  const dep=e.detail('air','roll','ship',5)!;assert.equal(dep.move,'departure-right');e.applied(dep.id,5);
  assert.equal(e.sceneDeadline,18);assert.ok(e.expire(18),'takeoff departure-right resolves at 13s');
  const a=new FilmEditor(),sa=frame();sa.own_units.push({actor_id:'helo',kind:4});a.applied(a.observe(sa,0)!.id,0);
  const heloApp=a.detail('ship','short-final','helo',10)!;assert.equal(heloApp.move,'pair');a.applied(heloApp.id,10);
  assert.equal(a.sceneDeadline,23);assert.ok(a.expire(23),'helo approach pair resolves at 13s');
  // Landing lookbacks are rare inserts across many approaches, not 1-in-3.
  let mounts=0,passes=0,landings=0;
  for(let i=0;i<30;i++){
    const le=new FilmEditor(),ls=frame();ls.session_id=`land-${i}`;ls.own_units[1]={...ls.own_units[1],speed_knots:130};
    le.applied(le.observe(ls,0)!.id,0);
    const shot=le.detail('ship','short-final','air',150)!;
    if(shot.move==='air-mount-aft')mounts++;else if(shot.move==='pass')passes++;else if(shot.move==='air-landing')landings++;
  }
  assert.ok(mounts>0&&mounts<=8,`landing air-mount-aft should be rare (got ${mounts}/30)`);
  assert.ok(landings>=20,'close chase remains primary on first landings');
  assert.equal(passes,0,'first landing take starts with close chase before rotating to pass');
});
test('air-dropped parachute torpedoes wait until submerged for weapon-terminal and deep sub losses skip blank ocean',()=>{
  const s=frame(),e=new FilmEditor();
  const sub={...contact(),track_id:'track-sub',details:{track_state:1,identification:3,reported_type:'submarine',reported_height_ft:-600}};
  s.contacts=[sub];e.applied(e.observe(s,0)!.id,0);
  const torp={shot_id:'shot-901',launcher_id:'air',weapon_domain:'torpedo',weapon_type:'Torpedo',target_track_id:'track-sub',position:{latitude_deg:2,longitude_deg:3.0005},height_m:140};
  const rel=e.detail('air','torpedo-release',torp.shot_id,5)!;e.applied(rel.id,5);
  s.own_weapons_in_flight=[torp];e.observe(s,6);
  torp.height_m=40; // falling rapidly on parachute in mid-air (remaining < 7.5s, must be ignored above water)
  assert.equal(e.observe(s,7),undefined,'parachute torpedo above water must not trigger weapon-terminal');
  torp.height_m=-20; // enters water and closes on the submerged submarine
  const term=e.observe(s,8)!;assert.deepEqual([term.reason,term.move,term.subject],['weapon-terminal','torpedo-chase','shot-901']);
  // Deeply submerged enemy submarine destruction skips empty-ocean last_position cut.
  const e2=new FilmEditor(),s2=frame();s2.contacts=[sub];e2.applied(e2.observe(s2,0)!.id,0);
  s2.contacts=[];s2.battlefield_events=[{sequence:1,kind:'contact_destroyed',track_id:'track-sub'}];
  assert.equal(e2.observe(s2,10),undefined,'deeply submerged enemy sub loss must not cut to blank surface ocean');
});
test('sonobuoy drops share a global cooldown and hold for 12s below identification',()=>{
  const s=frame(),e=new FilmEditor();s.own_units.push({actor_id:'air-2',kind:3});
  e.applied(e.observe(s,0)!.id,0);
  const first=e.native('air','buoy',10,1)!;assert.equal(first.reason,'buoy');e.applied(first.id,10);
  assert.equal(e.sceneDeadline,22,'buoy holds 12s instead of 20s');
  const after=e.expire(22)!;e.applied(after.id,22);
  assert.equal(e.native('air-2','buoy',27,2),undefined,'second ASW aircraft respects global buoy cooldown');
  assert.equal(e.native('air-2','buoy',135,3)?.reason,'buoy','buoy can cut again after global cooldown expires');
});
test('player unit selection locks cinematic focus for 30s, cycles suitable shots, and resumes directing after timeout',()=>{
  const s=frame(),e=new FilmEditor();
  s.own_units.push({actor_id:'escort',kind:1,speed_knots:18,position:{latitude_deg:1.01,longitude_deg:2.01},tactical_state:{is_leader:false,formation_id:'tf-1',heading_deg:0}});
  s.own_units[0]={...s.own_units[0],speed_knots:18,position:{latitude_deg:1,longitude_deg:2},tactical_state:{is_leader:true,formation_id:'tf-1',heading_deg:0}};
  s.own_units[1]={...s.own_units[1],speed_knots:320,position:{latitude_deg:1.2,longitude_deg:2.2},tactical_state:{height_m:1200}};
  const opening=e.observe(s,0)!;e.applied(opening.id,0);
  assert.equal(opening.subject,'ship');
  // Selecting an unidentified/unknown entity does nothing.
  assert.equal(e.focus('track-unknown',2),undefined);
  // Selecting air cuts immediately and ignores unrelated ship combat during the 30s window.
  const first=e.focus('air',3)!;
  assert.deepEqual([first.subject,first.reason,first.focus],['air','focus',true]);
  e.applied(first.id,3);
  assert.equal(e.detail('ship','missile-release','shot-1',5),undefined,'unrelated unit beats do not steal player focus');
  // Re-selecting the same already-filmed unit extends the 30s window without forcing a cut.
  assert.equal(e.focus('air',6),undefined);
  assert.equal(e.pendingDeadline,36);
  // Combat beat on the focused unit itself DOES cut to an action shot on that unit.
  const action=e.detail('air','gunfire','',8)!;
  assert.deepEqual([action.subject,action.reason],['air','gunfire']);
  e.applied(action.id,8);
  // When the action shot expires inside the focus window, focus cycles to a fresh shot on the same unit.
  const cycled=e.expire(15)!;
  assert.deepEqual([cycled.subject,cycled.reason],['air','focus']);
  assert.notEqual(cycled.move,first.move,'focus cycles framing angles');
  e.applied(cycled.id,15);
  // After 30s from last selection (t=36), focus expires and autonomous directing resumes.
  const resumed=e.detail('ship','missile-release','shot-2',36)!;
  assert.deepEqual([resumed.subject,resumed.reason],['ship','launch']);
  // Selecting a formation prefers a formation shot immediately, even inside formation cooldown.
  e.applied(resumed.id,36);
  const formShot=e.focus('ship',40,true)!;
  assert.equal(formShot.subject,'ship');
  assert.ok(formShot.move==='ship-formation'||formShot.move==='ship-line','formation focus prefers formation framing');
  // Selecting while paused holds focus until unpause, and focused loss releases focus after aftermath.
  const pe=new FilmEditor(),ps=frame();
  pe.applied(pe.observe(ps,0)!.id,0);
  ps.simulation_rate=0;pe.observe(ps,5);
  assert.equal(pe.focus('air',5,false,false),undefined,'paused selection records focus without cutting');
  ps.simulation_rate=1;
  const onResume=pe.observe(ps,6)!;
  assert.deepEqual([onResume.subject,onResume.reason],['air','focus']);
  pe.applied(onResume.id,6);
  ps.own_units[1]={...ps.own_units[1],tactical_state:{damage_state:'destroyed'}};
  const lostShot=pe.observe(ps,8)!;
  assert.deepEqual([lostShot.subject,lostShot.reason],['air','loss']);
  pe.applied(lostShot.id,8);
  const afterLoss=pe.expire(11)!;
  assert.equal(afterLoss.subject,'ship','after focused unit loss finishes, director releases focus early');
  // Focusing an own weapon in flight holds cleanly across 1 Hz snapshots and releases once gone.
  const we=new FilmEditor(),ws=frame();
  ws.own_weapons_in_flight=[{shot_id:'shot-77',launcher_id:'ship',weapon_domain:'missile',weapon_type:'ASM',position:{latitude_deg:1.1,longitude_deg:2.1},height_m:30}];
  we.applied(we.observe(ws,0)!.id,0);
  const wFocus=we.focus('shot-77',2)!;
  assert.deepEqual([wFocus.subject,wFocus.reason,wFocus.move,wFocus.focus],['shot-77','focus','weapon-profile',true]);
  we.applied(wFocus.id,2);
  assert.equal(we.observe(ws,3),undefined,'focused in-flight weapon stays on air without 1 Hz cut spam');
  assert.equal(we.observe(ws,4),undefined);
  ws.own_weapons_in_flight=[];
  const afterGone=we.observe(ws,5)!;
  assert.notEqual(afterGone.subject,'shot-77','director releases focus once focused weapon disappears');
  // Player focus must still cut immediately and cycle even when another narrative is hot or sustained.
  const he=new FilmEditor(),hs=frame();
  hs.own_units[1]={...hs.own_units[1],position:{latitude_deg:3,longitude_deg:4}};
  he.applied(he.observe(hs,0)!.id,0);
  const hotShot=he.detail('ship','missile-release','shot-9',3)!;
  assert.deepEqual([hotShot.subject,hotShot.reason],['ship','launch']);
  he.applied(hotShot.id,3);
  const hotFocus=he.focus('air',6)!;
  assert.deepEqual([hotFocus.subject,hotFocus.reason,hotFocus.focus],['air','focus',true],'focus cuts away from a hot engagement in another narrative');
  he.applied(hotFocus.id,6);
  const hotCycled=he.expire(18)!;
  assert.deepEqual([hotCycled.subject,hotCycled.reason],['air','focus'],'focus continues cycling shots during the 30s window');
  const se=new FilmEditor(),ss=frame();
  ss.own_units[1]={...ss.own_units[1],position:{latitude_deg:3,longitude_deg:4}};
  se.applied(se.observe(ss,0)!.id,0);
  const aswShot=se.native('air','buoy',8,1)!;
  assert.deepEqual([aswShot.subject,aswShot.reason],['air','buoy']);
  se.applied(aswShot.id,8);
  const sustainedFocus=se.focus('ship',10)!;
  assert.deepEqual([sustainedFocus.subject,sustainedFocus.reason,sustainedFocus.focus],['ship','focus',true],'focus cuts away from a sustained narrative');
});
test('broadcast mode films both sides without ID collisions, deduplicates hostile tracks, and bundles quiet shots per side',()=>{
  const blue=():Row=>({
    session_id:'1'.repeat(32),scene_generation:1,snapshot_sequence:1,simulation_s:10,simulation_rate:1,
    own_units:[
      {actor_id:'actor-1',kind:1,identity:{class_label:'Nimitz',display_name:'USS Nimitz'},speed_knots:20,position:{latitude_deg:1,longitude_deg:2},tactical_state:{is_leader:true,formation_id:'formation-1',heading_deg:0}},
      {actor_id:'actor-2',kind:1,identity:{class_label:'Spruance',display_name:'USS Spruance'},speed_knots:20,position:{latitude_deg:1.01,longitude_deg:2.01},tactical_state:{is_leader:false,formation_id:'formation-1',heading_deg:0}},
      {actor_id:'actor-3',kind:3,identity:{class_label:'F-14A',display_name:'Tomcat 1'},speed_knots:360,position:{latitude_deg:1.1,longitude_deg:2.1},tactical_state:{height_m:3000,heading_deg:90}},
      {actor_id:'actor-4',kind:1,identity:{class_label:'Ticonderoga',display_name:'USS Yorktown'},speed_knots:20,position:{latitude_deg:1.02,longitude_deg:2.02},tactical_state:{is_leader:false,formation_id:'formation-1',heading_deg:0}},
    ],
    contacts:[{...contact(),track_id:'track-1',position_estimate:{latitude_deg:2,longitude_deg:3},classification:{label:'Kirov'}}],
    own_weapons_in_flight:[],battlefield_events:[],
  });
  const red=():Row=>({
    session_id:'2'.repeat(32),scene_generation:1,snapshot_sequence:1,simulation_s:10,simulation_rate:1,
    own_units:[
      {actor_id:'actor-1',kind:1,identity:{class_label:'Kirov',display_name:'Kirov'},speed_knots:22,position:{latitude_deg:2,longitude_deg:3},tactical_state:{is_leader:true,formation_id:'formation-1',heading_deg:180}},
      {actor_id:'actor-2',kind:1,identity:{class_label:'Sovremennyy',display_name:'Sovremennyy'},speed_knots:22,position:{latitude_deg:2.01,longitude_deg:3.01},tactical_state:{is_leader:false,formation_id:'formation-1',heading_deg:180}},
      {actor_id:'actor-3',kind:3,identity:{class_label:'Su-27',display_name:'Flanker 1'},speed_knots:380,position:{latitude_deg:2.1,longitude_deg:3.1},tactical_state:{height_m:3200,heading_deg:270}},
      {actor_id:'actor-4',kind:1,identity:{class_label:'Udaloy',display_name:'Udaloy'},speed_knots:22,position:{latitude_deg:2.02,longitude_deg:3.02},tactical_state:{is_leader:false,formation_id:'formation-1',heading_deg:180}},
    ],
    contacts:[{...contact(),track_id:'track-1',position_estimate:{latitude_deg:1,longitude_deg:2},classification:{label:'Nimitz'}}],
    own_weapons_in_flight:[],battlefield_events:[],
  });
  const e=new FilmEditor(),b=blue(),r=red();
  const opening=e.observe(b,0,undefined,r)!;
  assert.equal(opening.subject,'actor-1');
  assert.equal(r.own_units[0].actor_id,'actor-1','must not mutate shared opponent snapshot');
  assert.equal(r.own_units[0].tactical_state.formation_id,'formation-1','must not mutate opponent formation_id');
  e.applied(opening.id,0);
  // Quiet roster shots bundle ~3 shots on the current side before switching to the other side,
  // and never pick duplicated player hostile track-1 while opponent snapshot is live.
  const quietSubjects=[opening.subject];
  for(let i=1;i<=5;i++){
    const t=i*20;
    const next=e.expire(t)!;
    assert.ok(!next.subject.startsWith('track-'),`must not duplicate opposing unit via player track (${next.subject})`);
    quietSubjects.push(next.subject);
    e.applied(next.id,t);
  }
  const sideOf=(id:string)=>id.startsWith('opp:')?'opponent':'player';
  assert.deepEqual(quietSubjects.slice(0,3).map(sideOf),['player','player','player'],'first 3 quiet shots stay bundled on player side');
  assert.deepEqual(quietSubjects.slice(3,6).map(sideOf),['opponent','opponent','opponent'],'next 3 quiet shots transition coherently to opponent side');
  // Opposing launch, lock, and terminal closure work with opp:actor-* IDs while player weapon terminal still reads player contacts.
  const oppLaunch=e.detail('opp:actor-1','missile-release','shot-500',130)!;
  assert.deepEqual([oppLaunch.subject,oppLaunch.reason,oppLaunch.other],['opp:actor-1','launch','shot-500']);
  e.applied(oppLaunch.id,130);
  // Player weapon closing on track-1 (even though track-1 is excluded from standalone tracks) still triggers weapon-terminal.
  const b2=blue(),r2=red();
  b2.snapshot_sequence=2;b2.simulation_s=12;
  b2.own_weapons_in_flight=[{shot_id:'shot-700',launcher_id:'actor-1',weapon_domain:'missile',weapon_type:'ASM',target_track_id:'track-1',position:{latitude_deg:1.98,longitude_deg:3},height_m:20}];
  e.observe(b2,135,undefined,r2);
  const b3=blue();
  b3.snapshot_sequence=3;b3.simulation_s=13;
  b3.own_weapons_in_flight=[{shot_id:'shot-700',launcher_id:'actor-1',weapon_domain:'missile',weapon_type:'ASM',target_track_id:'track-1',position:{latitude_deg:1.995,longitude_deg:3},height_m:20}];
  const term=e.observe(b3,136,undefined,r2)!;
  assert.deepEqual([term.subject,term.reason,term.other],['shot-700','weapon-terminal','actor-1']);
  // Independent battlefield_events sequence numbers on both sides do not collide.
  const e2=new FilmEditor(),pb1=blue(),pr1=red();
  e2.applied(e2.observe(pb1,0,undefined,pr1)!.id,0);
  const pb2=blue(),pr2=red();
  pb2.snapshot_sequence=2;pr2.snapshot_sequence=2;
  pb2.battlefield_events=[{sequence:1,kind:'own_aircraft_took_off',actor_id:'actor-3',deck_actor_id:'actor-1'}];
  pr2.battlefield_events=[{sequence:1,kind:'own_unit_hit',actor_id:'actor-1'}];
  const cross=e2.observe(pb2,10,undefined,pr2)!;
  assert.deepEqual([cross.subject,cross.reason],['opp:actor-1','impact'],'higher-importance opposing hit beats player takeoff even with identical sequence=1');
  // A newly spawned opposing aircraft taking off on the same snapshot gets full air context immediately.
  const e3=new FilmEditor(),sb1=blue(),sr1=red();
  e3.applied(e3.observe(sb1,0,undefined,sr1)!.id,0);
  const sr2=red();
  sr2.snapshot_sequence=2;sr2.simulation_s=12;
  sr2.own_units.push({actor_id:'actor-9',kind:3,identity:{class_label:'Yak-38'},speed_knots:160,position:{latitude_deg:2,longitude_deg:3},tactical_state:{height_m:40,heading_deg:180}});
  sr2.battlefield_events=[{sequence:1,kind:'own_aircraft_took_off',actor_id:'actor-9',deck_actor_id:'actor-1'}];
  const oppTakeoff=e3.observe(sb1,10,undefined,sr2)!;
  assert.deepEqual([oppTakeoff.subject,oppTakeoff.reason,oppTakeoff.other,oppTakeoff.move],['opp:actor-9','takeoff','opp:actor-1','departure-right']);
  // Dropping opponent snapshot cleanly falls back to player units and hostile tracks.
  e3.applied(oppTakeoff.id,10);
  const sb2=blue();sb2.snapshot_sequence=2;sb2.simulation_s=30;
  const fallback=e3.observe(sb2,30)!;
  assert.ok(!fallback.subject.startsWith('opp:'),'disconnected opponent units are not kept');
});
test('broadcast mode persists scope, preserves it on F6 toggle, and routes opposing cues over the camera link',{timeout:5000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'cinema-broadcast-')),snapshot={...frame(),session_id:'link-a1b2c3d4'},ticket='cinema-'+snapshot.session_id;
  const oppSnapshot={...frame(),session_id:'link-22334455',own_units:[{actor_id:'actor-1',kind:1,identity:{class_label:'Kirov'},position:{latitude_deg:2,longitude_deg:3},tactical_state:{is_leader:true}}]};
  let scanned=0;
  const live=Object.assign(new EventEmitter(),{state:{session:'match'},snapshot,presentationDirectory:dir,playEnabled:false});
  const opposing=Object.assign(new EventEmitter(),{state:{session:'opp-match'},snapshot:oppSnapshot,scan(){scanned++;return Promise.resolve(true);}});
  const cinema=new Cinematic(live as unknown as LiveSession,dir,opposing as unknown as LiveSession);let socket:Socket|undefined;
  try{
    await cinema.start();
    await cinema.set({enabled:true,scope:'both'});
    assert.ok(scanned>=1,'enabling broadcast triggers opponent scan');
    assert.deepEqual(cinema.display(),{enabled:true,scope:'both',connected:false,subject:''});
    const files=watch(dir,{signal:t.signal});const first=files.next();live.emit('snapshot');
    for(let event=await first;!event.done&&event.value.filename!==ticket;event=await files.next()){}
    await files.return?.();
    const [port,key]=(await readFile(join(dir,ticket),'utf8')).split('\n');
    socket=connect(+port,'127.0.0.1');socket.setTimeout(3000,()=>socket?.destroy());
    const lines=createInterface({input:socket})[Symbol.asyncIterator]();socket.write(key+'\n');
    let state=JSON.parse((await lines.next()).value!);
    assert.equal(state.on,true);assert.equal(state.broadcast,true);
    // F6 toggle turns camera off and back on while preserving scope='both'.
    for(const expected of [false,true]){
      const ep=state.epoch;
      socket.write(JSON.stringify({kind:'toggle',epoch:ep})+'\n');
      do{state=JSON.parse((await lines.next()).value!);}while(state.epoch===ep);
      assert.equal(state.on,expected);assert.equal(state.broadcast,true);
    }
    // Opposing detail cue cuts directly to opp:actor-1 launch.
    socket.write(JSON.stringify({kind:'detail',epoch:state.epoch,subject:'opp:actor-1',reason:'missile-release',other:'shot-88'})+'\n');
    do{state=JSON.parse((await lines.next()).value!);}while(state.shot?.subject!=='opp:actor-1'||state.shot?.reason!=='launch');
    assert.deepEqual([state.shot.subject,state.shot.reason,state.shot.other],['opp:actor-1','launch','shot-88']);
    // When Sea Power has Hide Unidentified In 3D enabled, host bumps epoch and stays on player side without losing the saved preference.
    const hiddenFrom=state.epoch;
    socket.write(JSON.stringify({kind:'visibility',epoch:hiddenFrom,reason:'hidden'})+'\n');
    do{state=JSON.parse((await lines.next()).value!);}while(state.epoch===hiddenFrom);
    assert.equal(state.epoch,hiddenFrom+1);assert.ok(!state.shot?.subject.startsWith('opp:'));
    assert.equal(cinema.prefs.scope,'both');assert.equal(cinema.isBroadcast,false);
    // Re-reporting the same visibility on the new epoch is a no-op (no epoch loop).
    socket.write(JSON.stringify({kind:'visibility',epoch:state.epoch,reason:'hidden'})+'\n');
    // Turning Hide Unidentified In 3D off bumps epoch and resumes opposing coverage immediately.
    const visibleFrom=state.epoch;
    socket.write(JSON.stringify({kind:'visibility',epoch:visibleFrom,reason:'visible'})+'\n');
    do{state=JSON.parse((await lines.next()).value!);}while(state.epoch===visibleFrom);
    assert.equal(state.epoch,visibleFrom+1);assert.equal(state.shot?.subject,'opp:actor-1');
    assert.equal(cinema.isBroadcast,true);
    // Switching back to player-only increments epoch, clears broadcast, and drops opp:* subjects.
    const prevEpoch=state.epoch;
    await cinema.set({scope:'player'});
    do{state=JSON.parse((await lines.next()).value!);}while(state.epoch===prevEpoch);
    assert.equal(state.broadcast,false);assert.ok(!state.shot?.subject.startsWith('opp:'));
    // Persistence check across restart.
    await cinema.set({scope:'both'});
    const saved=JSON.parse(await readFile(join(dir,'cinematic.json'),'utf8'));
    assert.deepEqual(saved,{enabled:true,scope:'both'});
  }finally{socket?.destroy();await cinema.close();await rm(dir,{recursive:true,force:true});}
});
test('broadcast missile strikes prioritize anti-surface missiles over defending SAMs and preempt SAM holds',()=>{
  const shipContact=(track_id:string,lat:number,lon:number):Row=>({
    track_id,affiliation:3,location_kind:1,position_estimate:{latitude_deg:lat,longitude_deg:lon},
    details:{track_state:1,identification:3,reported_type:'surface'},classification:{label:'Kirov'},
  });
  const missileContact=(track_id:string,lat:number,lon:number):Row=>({
    track_id,affiliation:3,location_kind:1,position_estimate:{latitude_deg:lat,longitude_deg:lon},
    details:{track_state:1,identification:3,reported_type:'missile',reported_height_ft:60},classification:{label:'ASM'},
  });
  const airContact=(track_id:string,lat:number,lon:number):Row=>({
    track_id,affiliation:3,location_kind:1,position_estimate:{latitude_deg:lat,longitude_deg:lon},
    details:{track_state:1,identification:3,reported_type:'aircraft',reported_height_ft:10000},classification:{label:'Tu-22M'},
  });
  const blue=(seq:number,sim:number,weapons:Row[],contacts:Row[]):Row=>({
    session_id:'1'.repeat(32),scene_generation:1,snapshot_sequence:seq,simulation_s:sim,simulation_rate:1,
    own_units:[{actor_id:'actor-1',kind:1,identity:{class_label:'Spruance',display_name:'USS Spruance'},speed_knots:20,position:{latitude_deg:1,longitude_deg:2},tactical_state:{is_leader:true}}],
    contacts,own_weapons_in_flight:weapons,battlefield_events:[],
  });
  const red=(seq:number,sim:number,weapons:Row[],contacts:Row[]):Row=>({
    session_id:'2'.repeat(32),scene_generation:1,snapshot_sequence:seq,simulation_s:sim,simulation_rate:1,
    own_units:[{actor_id:'actor-1',kind:1,identity:{class_label:'Kirov',display_name:'Kirov'},speed_knots:20,position:{latitude_deg:2,longitude_deg:3},tactical_state:{is_leader:true}}],
    contacts,own_weapons_in_flight:weapons,battlefield_events:[],
  });

  // 1. While an ASM is within 22s of a surface ship, defending SAMs targeting that incoming missile
  // must not steal weapon-terminal before the ASM reaches its own 7.5s terminal window.
  const e=new FilmEditor();
  const b0=blue(1,10,[],[shipContact('track-1',2,3)]);
  const r0=red(1,10,[],[missileContact('track-9',1.96,3)]);
  e.applied(e.observe(b0,0,undefined,r0)!.id,0);
  // Blue ASM 15s out (~0.045 deg -> 0.042 deg in 1s => ~14s remaining).
  // Red SAM 3s from intercepting the ASM (~0.015 deg -> 0.010 deg in 1s => 2s remaining).
  const asm1=(lat:number)=>({shot_id:'shot-101',launcher_id:'actor-1',weapon_domain:'missile',weapon_type:'ASM',target_track_id:'track-1',position:{latitude_deg:lat,longitude_deg:3},height_m:20});
  const sam1=(lat:number)=>({shot_id:'shot-201',launcher_id:'actor-1',weapon_domain:'missile',weapon_type:'SAM',target_track_id:'track-9',position:{latitude_deg:lat,longitude_deg:3},height_m:20});
  e.observe(blue(2,11,[asm1(1.955)],[shipContact('track-1',2,3)]),10,undefined,red(2,11,[sam1(1.970)],[missileContact('track-9',1.955,3)]));
  const mid=e.observe(blue(3,12,[asm1(1.958)],[shipContact('track-1',2,3)]),11,undefined,red(3,12,[sam1(1.965)],[missileContact('track-9',1.958,3)]));
  assert.equal(mid,undefined,'anti-missile SAM must not steal terminal camera while an ASM is within 22s of impact');
  // Even a direct bridge terminal-ready cue for the defending SAM is suppressed during the inbound ASM phase.
  assert.equal(e.detail('shot-201','terminal-ready','opp:actor-1',11.2),undefined,'bridge terminal-ready for defending SAM yields to inbound ASM');
  // Once the ASM reaches <= 7.5s (0.018 deg remaining at 0.003 deg/s => 6s), ASM wins weapon-terminal cleanly.
  const asmTerm=e.observe(blue(4,13,[asm1(1.982)],[shipContact('track-1',2,3)]),12,undefined,red(4,13,[sam1(1.984)],[missileContact('track-9',1.982,3)]))!;
  assert.deepEqual([asmTerm.subject,asmTerm.reason,asmTerm.other],['shot-101','weapon-terminal','actor-1']);
  e.applied(asmTerm.id,12);
  // A second ASM must not interrupt the already-active ASM terminal hold.
  const asm2={shot_id:'shot-102',launcher_id:'actor-1',weapon_domain:'missile',weapon_type:'ASM',target_track_id:'track-1',position:{latitude_deg:1.985,longitude_deg:3},height_m:20};
  e.observe(blue(5,14,[asm1(1.985),asm2],[shipContact('track-1',2,3)]),13,undefined,red(5,14,[],[]));
  assert.equal(e.detail('shot-102','terminal-ready','actor-1',13.5),undefined,'second ASM must not break an active ASM terminal hold');

  // 2. If the camera is already holding a SAM terminal chase (or its post-crossing witness hold),
  // an anti-surface missile entering weapon-terminal preempts it immediately.
  for(const inWitness of [false,true]){
    const e2=new FilmEditor();
    const samAir=(lat:number)=>({shot_id:'shot-202',launcher_id:'actor-1',weapon_domain:'missile',weapon_type:'SAM',target_track_id:'track-air',position:{latitude_deg:lat,longitude_deg:3},height_m:1000});
    e2.applied(e2.observe(blue(1,10,[],[shipContact('track-1',2,3)]),0,undefined,red(1,10,[],[airContact('track-air',1.95,3)]))!.id,0);
    // First, no ASM is inbound yet: the SAM vs aircraft wins weapon-terminal normally.
    e2.observe(blue(2,11,[],[shipContact('track-1',2,3)]),5,undefined,red(2,11,[samAir(1.98)],[airContact('track-air',1.95,3)]));
    const samShot=e2.observe(blue(3,12,[],[shipContact('track-1',2,3)]),6,undefined,red(3,12,[samAir(1.97)],[airContact('track-air',1.95,3)]))!;
    assert.deepEqual([samShot.subject,samShot.reason],['shot-202','weapon-terminal']);
    e2.applied(samShot.id,6);
    if(inWitness)e2.witness(samShot.id,'shot-202',7,false);
    // Now an ASM enters its terminal phase: it preempts both the SAM terminal hold and its witness hold.
    e2.observe(blue(4,13,[asm1(1.985)],[shipContact('track-1',2,3)]),8,undefined,red(4,13,[samAir(1.96)],[airContact('track-air',1.95,3)]));
    const preempt=e2.observe(blue(5,14,[asm1(1.992)],[shipContact('track-1',2,3)]),9,undefined,red(5,14,[samAir(1.955)],[airContact('track-air',1.95,3)]))!;
    assert.deepEqual([preempt.subject,preempt.reason],['shot-101','weapon-terminal'],inWitness?'ASM preempts SAM witness hold':'ASM preempts SAM terminal hold');
  }

  // 3. Even when a SAM is exact-matched to the launcher currently on air, a competing ASM still outscores it.
  const e3=new FilmEditor();
  e3.applied(e3.observe(blue(1,10,[],[shipContact('track-1',2,3)]),0,undefined,red(1,10,[],[airContact('track-air',1.95,3)]))!.id,0);
  const redLaunch=e3.detail('opp:actor-1','missile-release','shot-203',5)!;
  e3.applied(redLaunch.id,5);
  const sam3={shot_id:'shot-203',launcher_id:'actor-1',weapon_domain:'missile',weapon_type:'SAM',target_track_id:'track-air',position:{latitude_deg:1.96,longitude_deg:3},height_m:1000};
  e3.observe(blue(2,11,[asm1(1.99)],[shipContact('track-1',2,3)]),6,undefined,red(2,11,[sam3],[airContact('track-air',1.95,3)]));
  e3.collect(()=>{
    e3.detail('shot-203','terminal-ready','opp:actor-1',7.5);
    e3.detail('shot-101','terminal-ready','actor-1',7.5);
  });
  const won=e3.expire(7.5)!;
  assert.deepEqual([won.subject,won.reason],['shot-101','weapon-terminal'],'ASM beats exact-matched SAM in simultaneous terminal competition');
});

test('player-scope cinematic ignores opposing snapshot ticks instead of double-ingesting player state',{timeout:5000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'cinema-player-only-'));
  const snapshot={...frame(),session_id:'link-aabbccdd'};
  const oppSnapshot={...frame(),session_id:'link-eeff0011'};
  const live=Object.assign(new EventEmitter(),{state:{session:'match'},snapshot,presentationDirectory:dir,playEnabled:false});
  const opposing=Object.assign(new EventEmitter(),{state:{session:'opp-match'},snapshot:oppSnapshot});
  const cinema=new Cinematic(live as unknown as LiveSession,dir,opposing as unknown as LiveSession);
  try{
    await cinema.start();
    await cinema.set({enabled:true,scope:'player'});
    let observes=0;
    const orig=(cinema as unknown as {observe:()=>void}).observe.bind(cinema);
    (cinema as unknown as {observe:()=>void}).observe=()=>{observes++;orig();};
    opposing.emit('snapshot',oppSnapshot);
    opposing.emit('state',{phase:'live'});
    await new Promise(r=>setImmediate(r));
    assert.equal(observes,0,'opposing events do not schedule observe() in player scope');
    live.emit('snapshot',snapshot);
    await new Promise(r=>setImmediate(r));
    assert.equal(observes,1,'player snapshot still schedules observe()');
  }finally{await cinema.close();await rm(dir,{recursive:true,force:true,maxRetries:4});}
});

test('air-dropped missiles stay in a single air-drop-release shot through ignition and protect against early warnings',()=>{
  const s=frame(),e=new FilmEditor();s.simulation_s=0;
  s.own_units[1]={...s.own_units[1],speed_knots:440,tactical_state:{height_m:6000,heading_deg:90}};
  e.applied(e.observe(s,0)!.id,0);
  const paths:number[]=[];
  for(let i=0;i<6;i++){
    const now=5+i*20;s.simulation_s=now;e.collect(()=>e.observe(s,now));
    const shot=e.detail('air','drop-missile-release',`shot-${800+i}`,now+.1)!;
    assert.deepEqual([shot.subject,shot.reason,shot.move],['air','launch','air-drop-release']);
    e.applied(shot.id,now+.1);paths.push(shot.motion!.path);
    assert.equal(e.sceneDeadline,now+7.1,'air-drop-release holds for 7s');
    // Stays in 1 shot on the aircraft rather than switching midway to weapon-follow.
    s.own_weapons_in_flight=[{shot_id:`shot-${800+i}`,launcher_id:'air',weapon_domain:'missile',weapon_type:'ASM',position:{latitude_deg:1,longitude_deg:2},height_m:5950}];
    assert.equal(e.observe(s,now+3.2),undefined,'does not switch midway onto the dropping missile');
    // Protected against premature warning cuts through drop + ignition (5.2s), but allows warnings afterwards.
    assert.equal(e.detail('ship','pressure','',now+3.5),undefined,'warning waits past drop-and-ignite window');
    const warn=e.expire(now+5.35);
    assert.equal(warn?.reason,'warning','warning can cut once ignition window finishes');
    if(warn)e.applied(warn.id,now+5.35);
    s.own_weapons_in_flight=[];
  }
  assert.ok(new Set(paths).size>=3,'drop releases cycle across distinct high-quarter angles');
  // Legacy recordings without drop-missile-release cues still classify known drop-ASM weapon_launched events.
  const legacy=new FilmEditor(),ls=frame();ls.simulation_s=0;
  legacy.applied(legacy.observe(ls,0)!.id,0);
  ls.simulation_s=5;ls.battlefield_events=[{sequence:1,simulation_s:5,kind:'weapon_launched',launcher_id:'air',shot_id:'shot-901',weapon_name:'AGM-84D'}];
  const legShot=legacy.observe(ls,5)!;
  assert.deepEqual([legShot.subject,legShot.reason,legShot.move],['air','launch','air-drop-release']);
});

test('ship missile launches restore weapon-lookback and launch-wide rotation without blocking terminal or close-in SAMs',()=>{
  // 1. Ship missile launches include launch-wide alongside launch-quarter and launch-close.
  assert.equal(framing('launch','surface',20,true,0,['launch-close','launch-quarter']),'launch-wide');
  // 2. Confirmed ship missile launches rotate into weapon-lookback (even right after launch-close) and weapon-profile (7s) without blocking terminal.
  const followMoves=new Set<string>();
  let lookbackAfterClose=false;
  for(let i=0;i<64;i++){
    const s=frame(),e=new FilmEditor();s.session_id=`ship-lookback-${i}`;s.contacts=[contact()];
    e.applied(e.observe(s,0)!.id,0);
    const launch=e.detail('ship','missile-release','shot-701',10)!;
    e.applied(launch.id,10);
    s.own_weapons_in_flight=[{shot_id:'shot-701',launcher_id:'ship',weapon_domain:'missile',weapon_type:'ASM',target_track_id:'track-3',position:{latitude_deg:2,longitude_deg:3.8},height_m:50}];
    assert.equal(e.observe(s,11.5),undefined,'holds ship launch before 2.2s follow window');
    const follow=e.observe(s,12.5);
    if(!follow)continue;
    assert.deepEqual([follow.subject,follow.reason,follow.other],['shot-701','weapon-follow','ship']);
    assert.ok(follow.move==='weapon-lookback'||follow.move==='weapon-profile');
    followMoves.add(follow.move);
    if(launch.move==='launch-close'&&follow.move==='weapon-lookback')lookbackAfterClose=true;
    e.applied(follow.id,12.5);
    assert.equal(e.sceneDeadline,12.5+(follow.move==='weapon-lookback'?5:7),'lookback holds 5s, weapon-profile holds 7s');
    const terminal=e.detail('shot-701','terminal-ready','ship',40)!;
    assert.deepEqual([terminal.subject,terminal.reason,terminal.move],['shot-701','weapon-terminal','weapon-chase']);
  }
  assert.deepEqual(followMoves,new Set(['weapon-lookback','weapon-profile']));
  assert.ok(lookbackAfterClose,'launch-close no longer blocks weapon-lookback on the missile it just fired');
  // 3. A short-range SAM closing within 12s skips weapon-follow and waits for weapon-terminal.
  for(let i=0;i<16;i++){
    const s=frame(),e=new FilmEditor();s.session_id=`short-sam-${i}`;s.contacts=[contact()];
    e.applied(e.observe(s,0)!.id,0);
    const w={shot_id:'shot-710',launcher_id:'ship',weapon_domain:'missile',weapon_type:'SAM',target_track_id:'track-3',position:{latitude_deg:2,longitude_deg:3.10},height_m:20};
    const launch=e.detail('ship','missile-release',w.shot_id,4)!;e.applied(launch.id,4);
    s.own_weapons_in_flight=[w];e.observe(s,5);
    w.position.longitude_deg=3.09;assert.equal(e.observe(s,6),undefined);
    w.position.longitude_deg=3.08;assert.equal(e.observe(s,7),undefined,'closing within 12s skips weapon-follow');
  }
});

test('a second ship follow cannot bypass the lookback cooldown through the legacy insert draw',()=>{
  let pairs=0;
  for(let i=0;i<80;i++){
    const s=frame(),e=new FilmEditor();s.session_id=`ship-repeat-${i}`;
    e.applied(e.observe(s,0)!.id,0);
    const follow=(t:number,id:string)=>{
      const launch=e.detail('ship','missile-release',id,t)!;e.applied(launch.id,t,'launch-quarter');
      s.own_weapons_in_flight=[{shot_id:id,launcher_id:'ship',weapon_domain:'missile',weapon_type:'ASM'}];
      return e.observe(s,t+2.5);
    };
    const first=follow(5,'shot-11');if(first?.move!=='weapon-lookback')continue;
    e.applied(first.id,7.5);
    const second=follow(20,'shot-12');if(!second)continue;
    assert.equal(second.move,'weapon-profile');pairs++;
  }
  assert.ok(pairs>0);
});
test('a broadcast terminal cut distinguishes a locked wingman from a closer jet at the same fix',()=>{
  for(const locked of [true,false]){
    const e=new FilmEditor(),s=frame(),opponent=frame(),plot=contact();
    plot.details.reported_type='aircraft';s.contacts=[plot];
    opponent.own_units=['lead','wing'].map((actor_id,i)=>({actor_id,kind:3,position:{latitude_deg:2,longitude_deg:3+.002*i}}));
    s.own_weapons_in_flight=['shot-81','shot-82'].map(shot_id=>({shot_id,launcher_id:'ship',weapon_domain:'missile',target_track_id:plot.track_id}));
    e.applied(e.observe(s,0,undefined,opponent)!.id,0);
    const first=e.detail('shot-81','terminal-ready','ship',4)!;e.applied(first.id,4);
    e.detail('opp:wing','pressure','shot-82',5);
    e.weaponLocks([{shot:'shot-82',launcher:'ship',kind:'missile'}],5.1);
    if(!locked)e.weaponLocks([],5.2);
    e.detail('shot-82','terminal-ready','ship',6);
    const next=e.witness(first.id,first.subject,7,true)!;
    assert.deepEqual([next.subject,next.secondary,next.move],locked?['opp:wing','shot-82','air-impact-target']:['shot-82',undefined,'weapon-ride']);
  }
});
test('air-target terminal shots rotate across ride-in, target follow, close crossing, aspect-matched GoPro, and impact flyby',()=>{
  const blue=(seq:number,sim:number,weapons:any[],contacts:any[])=>({
    session_id:'air-impacts',scene_generation:1,snapshot_sequence:seq,simulation_s:sim,simulation_rate:1,
    own_units:[{actor_id:'actor-1',kind:3,speed_knots:520,position:{latitude_deg:1,longitude_deg:2},tactical_state:{height_m:8000,heading_deg:90}}],
    contacts,own_weapons_in_flight:weapons,battlefield_events:[]
  });
  const red=(seq:number,sim:number,heading:number,lat=1,lon=2.12)=>({
    session_id:'air-impacts',scene_generation:1,snapshot_sequence:seq,simulation_s:sim,simulation_rate:1,
    own_units:[{actor_id:'actor-9',kind:3,speed_knots:500,position:{latitude_deg:lat,longitude_deg:lon},tactical_state:{height_m:8000,heading_deg:heading}}],
    contacts:[],own_weapons_in_flight:[],battlefield_events:[]
  });
  const airTrack=(lon=2.12)=>({track_id:'track-air',affiliation:3,location_kind:1,position_estimate:{latitude_deg:1,longitude_deg:lon},
    details:{identification:3,track_state:1,reported_type:'aircraft',reported_height_ft:26000}});
  const e=new FilmEditor();
  e.applied(e.observe(blue(1,0,[],[airTrack()]),0,undefined,red(1,0,270))!.id,0);
  const moves:string[]=[];
  // Cycle 5 consecutive broadcast air-target terminals (head-on target heading 270 facing incoming missile from west).
  for(let i=0;i<5;i++){
    const now=10+i*40,sid=`shot-${910+i}`;
    const w={shot_id:sid,launcher_id:'actor-1',weapon_domain:'missile',weapon_type:'AR AAM',target_track_id:'track-air',position:{latitude_deg:1,longitude_deg:2.08},height_m:8000};
    e.observe(blue(2+i*2,now,[w],[airTrack()]),now,undefined,red(2+i*2,now,270));
    const term=e.detail(sid,'terminal-ready','actor-1',now+1)!;
    assert.equal(term.reason,'weapon-terminal');
    moves.push(term.move);
    if(term.move==='air-impact-target'||term.move==='air-mount-tail-fwd'||term.move==='air-impact-flyby'){
      assert.deepEqual([term.subject,term.secondary],['opp:actor-9',sid],'target-anchored terminal pins the target aircraft with the missile as secondary');
    }else assert.equal(term.subject,sid);
    e.applied(term.id,now+1);
    e.witness(term.id,term.subject,now+4,false);
    e.witness(term.id,term.subject,now+7.5,true);
    // Repeated terminal-ready for the same covered missile must not re-fire even when subject was the target aircraft.
    assert.equal(e.detail(sid,'terminal-ready','actor-1',now+8),undefined);
  }
  assert.deepEqual(moves,['weapon-ride','air-impact-target','weapon-chase','air-mount-tail-fwd','air-impact-flyby']);
  // Tail-chase aspect (target heading 90 flying away from west missile) selects dorsal air-mount-aft GoPro and holds an on-air warning target.
  const tailEditor=new FilmEditor();
  tailEditor.applied(tailEditor.observe(blue(1,0,[],[airTrack()]),0,undefined,red(1,0,90))!.id,0);
  const wTail={shot_id:'shot-950',launcher_id:'actor-1',weapon_domain:'missile',weapon_type:'IR AAM',target_track_id:'track-air',position:{latitude_deg:1,longitude_deg:2.08},height_m:8000};
  tailEditor.observe(blue(2,10,[wTail],[airTrack()]),10,undefined,red(2,10,90));
  const warn=tailEditor.detail('opp:actor-9','pressure','shot-950',10.5)!;
  assert.equal(warn.subject,'opp:actor-9');tailEditor.applied(warn.id,10.5);
  const holdTarget=tailEditor.detail('shot-950','terminal-ready','actor-1',12)!;
  assert.deepEqual([holdTarget.subject,holdTarget.secondary,holdTarget.move],['opp:actor-9','shot-950','air-mount-aft'],
    'an already-on-air warning target holds into impact with tail-aspect air-mount-aft GoPro instead of cutting away');
  const stale=new FilmEditor();
  stale.applied(stale.observe(blue(1,0,[],[airTrack()]),0,undefined,red(1,0,90))!.id,0);
  stale.observe(blue(2,10,[wTail],[airTrack()]),10,undefined,red(2,10,90));
  const prior=stale.detail('opp:actor-9','pressure','shot-950',10.5)!;stale.applied(prior.id,10.5);
  stale.observe(blue(3,11,[wTail],[]),11,undefined,red(3,11,90));
  assert.equal(stale.detail('shot-950','terminal-ready','actor-1',12)?.subject,'shot-950','a lost plot association cannot pin the previous aircraft');
});
