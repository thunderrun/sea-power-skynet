import assert from 'node:assert/strict';
import test from 'node:test';
import {indexTrace,original,snapshotPlot,at,type Coord,type PlotWaypoint} from '../shared/replay.ts';
import {focusSelection} from '../shared/ownership.ts';
import {trackInspection} from '../shared/track-inspection.ts';
import {trackOverlays,waypointBadge,waypointDescription} from '../web/track-overlays.ts';

test('engagement lines separate current (solid) and planned (dotted) attack targets and highlight on selection',()=>{
  const shipPos={latitude_deg:30,longitude_deg:40},wp1={latitude_deg:31,longitude_deg:40},wp2={latitude_deg:32,longitude_deg:41};
  const enemy1={latitude_deg:31.5,longitude_deg:42},enemy2={latitude_deg:32.5,longitude_deg:43},pointTarget={latitude_deg:33,longitude_deg:42};
  const snapshot={
    own_units:[{
      actor_id:'ship-1',kind:1,identity:{display_name:'USS Yorktown'},position:shipPos,
      surface_weapons:{known:true,entries:[{weapon_id:'w-1',label:'AGM-84A Harpoon',available_rounds:8},{weapon_id:'w-2',label:'SSQ-53',available_rounds:4}]},
      native_engagements:[{track_id:'track-1',phase:'mount'},{track_id:'track-1',phase:'queued'}],
      waypoint_queue:[
        {leg_id:'leg-1',source:'commander',kind:'attack',started:true,point:wp1},
        {leg_id:'leg-2',source:'commander',kind:'attack',started:false,point:wp2},
        {leg_id:'leg-3',source:'commander',kind:'attack',started:false,point:wp2},
      ],
      native_route:[
        {point:wp1,started:true,attack:{track_id:'track-2',weapon_id:'w-1',rounds:2,salvo:'total'}},
        {point:wp2,attack:{point:pointTarget,weapon_id:'w-1',rounds:1}},
        {point:wp2,attack:{point:wp2,weapon_id:'w-2',rounds:1}}, // Sonobuoy-style drop at waypoint itself: no zero-length line.
      ],
    }],
    contacts:[
      {track_id:'track-1',location_kind:1,position_estimate:enemy1,classification:{label:'Krivak'}},
      {track_id:'track-2',location_kind:1,position_estimate:enemy2,classification:{label:'Nanuchka'}},
      {track_id:'track-3',location_kind:2,bearing_from_actor_id:'ship-1',bearing_deg:90},
    ],
    own_weapons_in_flight:[
      {shot_id:'shot-1',launcher_id:'ship-1',name:'RGM-84',weapon_domain:'missile',target_track_id:'track-1',position:{latitude_deg:30.5,longitude_deg:41}},
    ],
  };

  const plots=snapshotPlot(snapshot);
  const ship=plots.find(p=>p.id==='ship-1')!;
  assert.equal(ship.waypoints?.length,3);
  assert.equal(ship.waypoints?.[0].attack?.weaponLabel,'AGM-84A Harpoon');
  assert.equal(ship.waypoints?.[0].attack?.targetLabel,'Nanuchka');
  assert.equal(ship.waypoints?.[2].attack?.weaponLabel,'SSQ-53');
  assert.equal(ship.engagements?.length,3);
  assert.deepEqual(ship.engagements?.map(e=>[e.kind,e.trackId??'point']),[
    ['current','track-1'],
    ['planned','track-2'],
    ['planned','point'],
  ]);

  const draw=trackOverlays(()=>({remove(){}}),()=>({remove(){}}));
  const plain=draw(plots);
  const engageFeatures=plain.features.filter(f=>f.properties?.kind==='engage-current'||f.properties?.kind==='engage-planned');
  assert.equal(engageFeatures.length,3);
  assert.deepEqual(engageFeatures.map(f=>f.properties?.kind),['engage-current','engage-planned','engage-planned']);
  assert.ok(engageFeatures.every(f=>f.properties?.color==='#f0b857'));
  assert.deepEqual(engageFeatures[0].geometry.coordinates,[[40,30],[42,31.5]]);
  assert.deepEqual(engageFeatures[1].geometry.coordinates,[[40,31],[43,32.5]]);
  assert.deepEqual(engageFeatures[2].geometry.coordinates,[[41,32],[42,33]]);

  // Selecting the target contact highlights only engagements targeting it.
  const onContact=draw(plots,undefined,'track-2').features.filter(f=>String(f.properties?.kind).startsWith('engage-'));
  assert.deepEqual(onContact.map(f=>f.properties?.selected),[0,1,0]);

  // In-flight weapon line appears only when that weapon itself is selected.
  const onWeapon=draw(plots,undefined,'shot-1').features.filter(f=>f.properties?.kind==='engage-current');
  assert.equal(onWeapon.length,2);
  assert.deepEqual(onWeapon[1].geometry.coordinates,[[41,30.5],[42,31.5]]);
});

test('clickable waypoints preserve commander orders, relative fixes, patrol loops and reconcile on backward seek',()=>{
  const carrierPos={latitude_deg:35,longitude_deg:20},capPos={latitude_deg:35.2,longitude_deg:20.2};
  const wp1={latitude_deg:36,longitude_deg:20},wp2={latitude_deg:36,longitude_deg:21};
  const first={
    own_units:[
      {actor_id:'cv-1',kind:1,identity:{display_name:'USS Nimitz'},position:carrierPos,tactical_state:{heading_deg:90}},
      {actor_id:'tanker-1',kind:3,identity:{display_name:'KA-6D 1'},position:{latitude_deg:35.5,longitude_deg:20.5}},
      {
        actor_id:'cap-1',kind:3,identity:{display_name:'F-14A 1'},position:capPos,
        native_route_loop:true,
        waypoint_queue:[
          {leg_id:'leg-10',source:'commander',kind:'navigate',started:true,point:wp1},
          {leg_id:'leg-11',source:'commander',kind:'relative',started:false},
          {leg_id:'leg-12',source:'scenario',kind:'navigate',started:false,point:wp2},
        ],
        native_route:[
          {point:wp1,started:true,speed:'full',altitude_ft:25000,air_radar:true,emcon:false,posture:'free',visual_track_id:'track-9'},
          {relative:{reference_actor_id:'cv-1',bearing_deg:90,distance_nmi:10,rotate_with_reference:true,hold_station:false},finish:'refuel',tanker_id:'tanker-1'},
        ],
      },
    ],
    contacts:[{track_id:'track-9',location_kind:1,position_estimate:{latitude_deg:37,longitude_deg:21},classification:{label:'Tu-95'}}],
  };

  const plots=snapshotPlot(first);
  const cap=plots.find(p=>p.id==='cap-1')!;
  assert.equal(cap.routeLoop,true);
  assert.equal(cap.waypoints?.length,3);
  const [leg1,leg2,leg3]=cap.waypoints!;
  assert.equal(leg1.id,'wp:cap-1:leg-10');
  assert.equal(leg1.started,true);
  assert.equal(leg1.speed,'full');
  assert.equal(leg1.altitudeFt,25000);
  assert.equal(leg1.airRadar,true);
  assert.equal(leg1.emcon,false);
  assert.equal(leg1.posture,'free');
  assert.equal(leg1.visualTargetLabel,'Tu-95');

  assert.equal(leg2.kind,'relative');
  assert.equal(leg2.relative?.referenceLabel,'USS Nimitz');
  assert.equal(leg2.finish,'refuel');
  assert.equal(leg2.tankerLabel,'KA-6D 1');
  // Carrier heading 90° + relative bearing 90° = 180° (due south ~10 nmi = ~0.167° lat).
  assert.ok(leg2.position[1]<carrierPos.latitude_deg-.1&&Math.abs(leg2.position[0]-carrierPos.longitude_deg)<.02);
  const [carrier,...otherUnits]=first.own_units;
  const withoutHeading=snapshotPlot({...first,own_units:[{...carrier,tactical_state:{}},...otherUnits]}).find(p=>p.id==='cap-1');
  assert.ok(!withoutHeading?.waypoints?.some(w=>w.id===leg2.id),'cannot resolve a heading-relative waypoint without a heading');

  assert.equal(leg3.source,'scenario');
  assert.equal(waypointBadge(leg1),'1');
  assert.match(waypointDescription(cap,leg2),/Relative to USS Nimitz.*Then refuel \(KA-6D 1\)/);

  const wpMarkers=new Map<string,{wp:PlotWaypoint;pos:Coord}>(),removed:string[]=[];
  const draw=trackOverlays(
    ()=>({remove(){}}),
    (_,wp)=>{wpMarkers.set(wp.id,{wp,pos:wp.position});return {remove(){wpMarkers.delete(wp.id);removed.push(wp.id);}};},
  );
  const loopLines=draw(plots,undefined,leg1.id).features.filter(f=>f.properties?.kind==='route');
  assert.equal(loopLines.length,1);
  // Patrol loop closes back to waypoint 1.
  assert.deepEqual(loopLines[0].geometry.coordinates.at(-1),leg1.position);
  assert.equal(wpMarkers.size,3);

  // Seeking to a frame without waypoints removes all waypoint markers cleanly.
  const empty=snapshotPlot({own_units:[{actor_id:'cap-1',kind:3,position:capPos}],contacts:[]});
  draw(empty);
  assert.equal(wpMarkers.size,0);
  assert.equal(removed.length,3);
});

test('return to base plots an RTB waypoint route pointing to the base for live, planned and recorded traces',async()=>{
  const carrierPos={latitude_deg:30,longitude_deg:40},airfieldPos={latitude_deg:31,longitude_deg:41},planePos={latitude_deg:32,longitude_deg:42};
  const wpPos={latitude_deg:32.5,longitude_deg:42.5};

  // 1. Direct home_base_actor_id during active RTB and planned finish: return_to_base.
  const direct=snapshotPlot({
    own_units:[
      {actor_id:'cv-1',kind:1,identity:{display_name:'USS Enterprise'},position:carrierPos,tactical_state:{flight_deck:{pending_count:0,launch_task_count:0,landing_in_progress:false}}},
      {actor_id:'base-2',kind:5,identity:{display_name:'Andersen'},position:airfieldPos,tactical_state:{flight_deck:{pending_count:0,launch_task_count:0,landing_in_progress:false}}},
      {actor_id:'rtb-1',kind:3,identity:{display_name:'Strike 1'},position:planePos,tactical_state:{activity:'BingoFuel',home_base_actor_id:'cv-1'},
        platform_controls:{activity:'Heading to waypoint',waypoints:[wpPos]}},
      {actor_id:'plan-1',kind:3,identity:{display_name:'Scout 1'},position:planePos,tactical_state:{home_base_actor_id:'base-2'},
        waypoint_queue:[{leg_id:'leg-1',source:'commander',kind:'navigate',started:true,point:wpPos}],
        native_route:[{point:wpPos,started:true,finish:'return_to_base'}]},
    ],
    contacts:[],
  });

  const rtbUnit=direct.find(p=>p.id==='rtb-1')!;
  assert.equal(rtbUnit.waypoints?.length,2);
  const rtb=rtbUnit.waypoints?.at(-1);
  assert.equal(rtb?.kind,'rtb');
  assert.equal(rtb?.started,true);
  assert.equal(rtb?.baseActorId,'cv-1');
  assert.equal(rtb?.baseLabel,'USS Enterprise');
  assert.equal(rtb?.rtbReason,'Bingo fuel');
  assert.deepEqual(rtb?.position,[40,30]);

  const plannedUnit=direct.find(p=>p.id==='plan-1')!;
  assert.equal(plannedUnit.waypoints?.length,2);
  assert.equal(plannedUnit.waypoints?.[1].kind,'rtb');
  assert.equal(plannedUnit.waypoints?.[1].baseLabel,'Andersen');
  assert.equal(plannedUnit.waypoints?.[1].rtbReason,'Planned recovery');
  assert.equal(waypointBadge(plannedUnit.waypoints![1]),'RTB');

  const draw=trackOverlays(()=>({remove(){}}),()=>({remove(){}}));
  const rtbLines=draw(direct).features.filter(f=>f.properties?.kind==='rtb');
  assert.equal(rtbLines.length,2);
  assert.ok(rtbLines.every(f=>f.properties?.color===rtbUnit.color));
  assert.deepEqual(rtbLines[0].geometry.coordinates,[[42,32],[40,30]]);
  assert.deepEqual(rtbLines[1].geometry.coordinates,[[42.5,32.5],[41,31]]);

  // 2. Older recording without home_base_actor_id recovers base from takeoff event across frames.
  const rows=[
    {scene_generation:1,snapshot_sequence:1,simulation_s:10,own_units:[
      {actor_id:'cv-1',kind:1,identity:{display_name:'USS Enterprise'},position:carrierPos,tactical_state:{flight_deck:{pending_count:0,launch_task_count:0,landing_in_progress:false}}},
      {actor_id:'base-2',kind:5,identity:{display_name:'Andersen'},position:airfieldPos,tactical_state:{flight_deck:{pending_count:0,launch_task_count:0,landing_in_progress:false}}},
    ],contacts:[],battlefield_events:[{kind:'own_aircraft_took_off',actor_id:'legacy-1',deck_actor_id:'cv-1',simulation_s:10,sequence:1}]},
    {scene_generation:1,snapshot_sequence:2,simulation_s:50,own_units:[
      {actor_id:'cv-1',kind:1,identity:{display_name:'USS Enterprise'},position:carrierPos,tactical_state:{flight_deck:{pending_count:0,launch_task_count:0,landing_in_progress:false}}},
      {actor_id:'base-2',kind:5,identity:{display_name:'Andersen'},position:airfieldPos,tactical_state:{flight_deck:{pending_count:0,launch_task_count:0,landing_in_progress:false}}},
      {actor_id:'legacy-1',kind:3,identity:{display_name:'Legacy 1'},position:planePos,tactical_state:{activity:'ReturnToBase',native_actions:['cancel_rtb']}},
      {actor_id:'unknown-base',kind:3,identity:{display_name:'Unknown 1'},position:planePos,tactical_state:{activity:'ReturnToBase'}},
    ],contacts:[]},
  ];
  const moved={...rows[1],snapshot_sequence:3,simulation_s:60,battlefield_events:[
    {kind:'own_aircraft_took_off',actor_id:'legacy-1',deck_actor_id:'base-2',simulation_s:60,sequence:2},
    {kind:'own_aircraft_took_off',actor_id:'unknown-base',deck_actor_id:'base-2',simulation_s:60,sequence:3},
  ]};
  const modern={...moved,snapshot_sequence:4,simulation_s:70};
  const blob=new Blob([...rows,moved,{event:'companion_reattach',recovery_destinations_recorded:true},modern].map(r=>JSON.stringify(r)+'\n'));
  const trace=await indexTrace(blob);
  const plotsAt=async(time:number)=>{
    const frame=at(trace.snapshots,time)!;
    return snapshotPlot(await original(blob,frame),frame.motions,'player',frame.launchDecks);
  };
  assert.equal((await plotsAt(60)).find(p=>p.id==='legacy-1')?.waypoints?.[0].baseActorId,'base-2');
  const legacyPlots=await plotsAt(50);
  const estimated=legacyPlots.find(p=>p.id==='legacy-1')?.waypoints?.[0];
  assert.equal(estimated?.baseActorId,'cv-1');
  assert.equal(estimated?.baseEstimated,true);
  assert.equal(legacyPlots.find(p=>p.id==='unknown-base')?.waypoints,undefined);
  assert.equal((await plotsAt(70)).find(p=>p.id==='legacy-1')?.waypoints,undefined,'modern traces preserve an unreported destination');

  // 3. A visible flight deck is not evidence that an aircraft is recovering there.
  const sole=snapshotPlot({own_units:[
    {actor_id:'cv-1',kind:1,identity:{display_name:'USS Enterprise'},position:carrierPos,tactical_state:{flight_deck:{pending_count:0,launch_task_count:0,landing_in_progress:false}}},
    {actor_id:'solo-1',kind:3,position:planePos,tactical_state:{activity:'ReturnToBase'}},
  ],contacts:[]});
  assert.equal(sole.find(p=>p.id==='solo-1')?.waypoints,undefined);
});

test('trackInspection projects audited commander details for units, contacts and owned weapons',()=>{
  const snapshot={
    own_units:[
      {actor_id:'lead-1',kind:1,identity:{display_name:'USS Yorktown'},position:{latitude_deg:30,longitude_deg:40},
        formation_control:2,tactical_state:{formation_id:'f-1',formation_mode:'follow_leader'}},
      {actor_id:'sub-1',kind:2,identity:{display_name:'USS Los Angeles'},position:{latitude_deg:30.1,longitude_deg:40.1},
        formation_control:3,speed_knots:12,maximum_speed_knots:30,air_defense_busy:false,
        resolved_auto_engagement:{auto_attack_surface:false},
        native_engagements:[{track_id:'track-1',phase:'queued'}],
        formation_details:{station:{bearing_deg:45,distance_nmi:2.5,bearing_frame:'chart'}},
        platform_controls:{command_speed_knots:18,settings:[
          {setting_id:'emcon',value:'on',choices:['on','off']},
          {setting_id:'radar-air-search',value:'off',choices:['on','off']},
          {setting_id:'radar-surface-search',value:'off',choices:['on','off']},
          {setting_id:'sensor-group-active-sonar',value:'off',choices:['on','off']},
          {setting_id:'sensor-tow-0',value:'deployed',powered:true,choices:['deploy','retract']},
          {setting_id:'snorkel',value:'lowered',choices:['raise','lower']},
        ]},
        tactical_state:{doctrine:'free',silent_running:true,formation_id:'f-1',formation_leader_id:'lead-1',following_formation:true,on_station:true,
          activity_target_track_id:'track-1',activity_reason:'target_too_far',course_terrain:{status:'land_ahead',distance_to_land_on_course_nmi:2.4}}},
    ],
    contacts:[{
      track_id:'track-1',location_kind:1,position_estimate:{latitude_deg:31,longitude_deg:41},
      classification:{label:'Krivak',possible_weapon_ranges:[{weapon_name:'SS-N-14',target_role:'ASW',range_nmi:27}]},
      uncertainty_ellipse:{semi_major_nmi:1.5,semi_minor_nmi:0.8,major_axis_true_deg:45},
      details:{track_state:1,identification:3,radar_echo_size:'medium',hail_attempted:true,
        detections:[{observer_actor_id:'sub-1',observer_label:'USS Los Angeles',sensor_label:'Towed sonar'}],
        detected_signatures:[{category:'Acoustic',label:'Steam turbine'}]},
    }],
    own_weapons_in_flight:[{shot_id:'shot-9',launcher_id:'sub-1',name:'Mk-48',weapon_type:'ASW Torpedo',target_track_id:'track-1',position:{latitude_deg:30.5,longitude_deg:40.5}}],
  };

  const unit=trackInspection(snapshot,'sub-1');
  assert.equal(unit?.kind,'unit');
  if(unit?.kind==='unit'){
    assert.equal(unit.commandSpeedKnots,18);
    assert.equal(unit.posture,'Weapons free (air only)');
    assert.equal(unit.emcon,'on');
    assert.equal(unit.radars,'Air off · Surface off');
    assert.equal(unit.sonar,'Active off · Towed deployed');
    assert.equal(unit.silentRunning,true);
    assert.equal(unit.snorkel,'lowered');
    assert.equal(unit.formation?.leaderLabel,'USS Yorktown');
    assert.equal(unit.formation?.onStation,true);
    assert.equal(unit.activityTarget?.reason,'target_too_far');
    assert.deepEqual(unit.engagements,[{trackId:'track-1',label:'Krivak',phases:['queued','in_flight']}]);
    assert.equal(unit.landAheadNmi,2.4);
  }

  const contact=trackInspection(snapshot,'track-1');
  assert.equal(contact?.kind,'contact');
  if(contact?.kind==='contact'){
    assert.equal(contact.trackState,'tracking');
    assert.equal(contact.identification,'identified');
    assert.equal(contact.hailAttempted,true);
    assert.deepEqual(contact.uncertainty,{majorNmi:1.5,minorNmi:0.8});
    assert.equal(contact.detections?.[0].observerLabel,'USS Los Angeles');
    assert.equal(contact.signatures?.[0].label,'Steam turbine');
    assert.equal(contact.weaponRanges?.[0].weaponName,'SS-N-14');
  }

  const weapon=trackInspection(snapshot,'shot-9');
  assert.deepEqual(weapon,{kind:'weapon',weaponType:'ASW Torpedo',launcherId:'sub-1',launcherLabel:'USS Los Angeles',targetTrackId:'track-1',targetLabel:'Krivak'});
});

test('focusSelection dims other own units and routes except selected unit, formation siblings, own/leader routes, and home base',()=>{
  const pos=(lat:number)=>({latitude_deg:lat,longitude_deg:20});
  const plots=snapshotPlot({
    own_units:[
      {actor_id:'cv-1',kind:1,position:pos(30),tactical_state:{flight_deck:{pending_count:0,launch_task_count:0,landing_in_progress:false}},platform_controls:{waypoints:[pos(30.5)]}},
      {actor_id:'lead',kind:3,position:pos(31),formation_control:2,tactical_state:{formation_id:'f-air',formation_leader_id:'lead',home_base_actor_id:'cv-1'},
        waypoint_queue:[{leg_id:'leg-1',source:'commander',kind:'navigate',started:true,point:pos(32)}]},
      {actor_id:'wing-a',kind:3,position:pos(31.1),formation_control:3,tactical_state:{formation_id:'f-air',formation_leader_id:'lead',home_base_actor_id:'cv-1'}},
      {actor_id:'wing-b',kind:3,position:pos(31.2),formation_control:3,tactical_state:{formation_id:'f-air',formation_leader_id:'lead',home_base_actor_id:'cv-1'},platform_controls:{waypoints:[pos(31.8)]}},
      {actor_id:'other',kind:1,position:pos(29),platform_controls:{waypoints:[pos(29.5)]}},
    ],
    contacts:[{track_id:'enemy-1',location_kind:1,position_estimate:pos(33)}],
    own_weapons_in_flight:[
      {shot_id:'shot-mine',launcher_id:'wing-a',name:'AIM-54',weapon_domain:'missile',position:pos(31.5)},
      {shot_id:'shot-other',launcher_id:'other',name:'RGM-84',weapon_domain:'missile',position:pos(29.8)},
    ],
  });

  // Selecting follower wing-a: keep wing-a, lead, wing-b, cv-1 and wing-a's weapons bright; keep only wing-a & lead routes bright; dim other units, routes and other units' weapons.
  const onFollower=focusSelection(plots,'wing-a');
  assert.deepEqual(onFollower.map(p=>[p.id,!!p.dimmed,!!p.routeDimmed]),[
    ['cv-1',false,true],
    ['lead',false,false],
    ['wing-a',false,false],
    ['wing-b',false,true],
    ['other',true,true],
    ['enemy-1',false,false],
    ['shot-mine',false,false],
    ['shot-other',true,true],
  ]);

  // Selecting a waypoint of lead produces the exact same focus as selecting lead.
  const onWaypoint=focusSelection(plots,'wp:lead:leg-1');
  assert.deepEqual(onWaypoint.map(p=>[p.id,!!p.dimmed,!!p.routeDimmed]),[
    ['cv-1',false,true],
    ['lead',false,false],
    ['wing-a',false,true],
    ['wing-b',false,true],
    ['other',true,true],
    ['enemy-1',false,false],
    ['shot-mine',true,true],
    ['shot-other',true,true],
  ]);

  // Selecting a contact leaves all own units undimmed.
  assert.equal(focusSelection(plots,'enemy-1'),plots);
});
