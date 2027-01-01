import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,open,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {indexTrace,snapshotAnnotations,snapshotPlot,type Coord,type MapAnnotation} from '../shared/replay.ts';
import {isMissionBulletin,missionBulletin,missionFeedThread} from '../shared/chat.ts';
import {snapshotBriefing,snapshotReports,stripRichText} from '../shared/mission-briefing.ts';
import {activityCounts} from '../shared/feed-display.ts';
import {collapseActivity} from '../web/chat-display.ts';
import {annotationAnchor,annotationOverlays,trackOverlays} from '../web/track-overlays.ts';
import {LiveSession} from '../host/live.ts';
import {compactRecording,recordedChat} from '../host/replay-files.ts';
import {reviewPrompt} from '../host/commander-prompts.ts';
import {MissionEvents} from '../host/mission-events.ts';
import {playerReport} from '../host/theater.ts';
import {fixtureBridge} from './fixture-bridge.ts';

test('snapshotAnnotations and annotationOverlays render mission areas, native annotations, and clean up on backward seek',()=>{
  const snapshot={
    own_units:[],
    contacts:[],
    mission_areas:{known:true,reason_code:'native_side_area_centers',entries:[
      {area_id:'area-1',label:'Exit Zone',center:{latitude_deg:-51.5,longitude_deg:-57.5},radius_nmi:12,moving:false,completed:false},
      {area_id:'area-2',label:'Moving Datum',center:{latitude_deg:-51.8,longitude_deg:-57.8},moving:true,completed:true},
    ]},
    map_annotations:{known:true,reason_code:'native_side_map_annotations',entries:[
      {annotation_id:'sym-Airfield',kind:'label',source:'authored_symbol',label:'Stanley Airfield',center:{latitude_deg:-51.68,longitude_deg:-57.77}},
      {annotation_id:'sym-Route',kind:'line',source:'authored_symbol',label:'Outbound',color:'blue',points:[{latitude_deg:-9,longitude_deg:-15.5},{latitude_deg:-51.68,longitude_deg:-57.77}]},
      {annotation_id:'zone-Box',kind:'rectangle',source:'authored_zone',label:'CAP Box',zone_type:'Deployment',center:{latitude_deg:-51.4,longitude_deg:-57.2},width_nmi:10,height_nmi:20,bearing_deg:30},
      {annotation_id:'pz-CAP1',kind:'patrol_zone',source:'patrol_zone',label:'North CAP',zone_type:'CAP',center:{latitude_deg:-51.2,longitude_deg:-57.4},altitude_ft:15000,moving:true,
        points:[{latitude_deg:-51.1,longitude_deg:-57.3},{latitude_deg:-51.3,longitude_deg:-57.3},{latitude_deg:-51.2,longitude_deg:-57.5}]},
    ]},
  };

  const anns=snapshotAnnotations(snapshot);
  assert.equal(anns.length,6);
  assert.deepEqual(anns.map(a=>[a.id,a.kind]),[
    ['area:area-1','mission_area'],
    ['area:area-2','mission_area'],
    ['ann:sym-Airfield','label'],
    ['ann:sym-Route','line'],
    ['ann:zone-Box','rectangle'],
    ['ann:pz-CAP1','patrol_zone'],
  ]);

  const placed=new Map<string,{a:MapAnnotation;pos:Coord;selected:boolean}>(),removed:string[]=[];
  const draw=annotationOverlays((a,pos,selected)=>{
    placed.set(a.id,{a,pos,selected});
    return {remove(){placed.delete(a.id);removed.push(a.id);}};
  });
  const fitPoints:Coord[]=[];
  const fc=draw(anns,p=>fitPoints.push(p),'area:area-1');
  // Polygons (area-1 circle, zone-Box rectangle, pz-CAP1 patrol polygon) emit fill + outline; line emits annotation-line.
  assert.equal(fc.features.filter(f=>f.properties?.kind==='annotation-fill').length,3);
  assert.equal(fc.features.filter(f=>f.properties?.kind==='annotation-outline').length,3);
  assert.equal(fc.features.filter(f=>f.properties?.kind==='annotation-line').length,1);
  assert.equal(placed.size,6);
  assert.equal(placed.get('area:area-1')?.selected,true);
  // North-rim label sits north of circle center.
  const areaAnchor=annotationAnchor(anns[0])!;
  assert.ok(areaAnchor[1]>anns[0].center![1]+0.15);
  // Only active mission areas extend auto-fit bounds.
  assert.deepEqual(fitPoints,[[-57.5,-51.5]]);

  // Backward seek to empty frame removes all annotation markers cleanly.
  const emptyFc=draw([]);
  assert.equal(emptyFc.features.length,0);
  assert.equal(placed.size,0);
  assert.equal(removed.length,6);
});

test('trackOverlays draws selection-only area-attack radius and land-ahead terrain hazard line',()=>{
  const plots=snapshotPlot({
    own_units:[{
      actor_id:'ship-1',kind:1,identity:{display_name:'USS Yorktown'},position:{latitude_deg:30,longitude_deg:40},
      tactical_state:{course_terrain:{status:'land_ahead',distance_to_land_on_course_nmi:2.1,intersection:{latitude_deg:30.03,longitude_deg:40.02}}},
      waypoint_queue:[{leg_id:'leg-1',source:'commander',kind:'attack',started:true,point:{latitude_deg:30.5,longitude_deg:40.5}}],
      native_route:[{point:{latitude_deg:30.5,longitude_deg:40.5},started:true,attack:{point:{latitude_deg:31,longitude_deg:41},radius_nmi:2.5,rounds:2}}],
    }],
    contacts:[],
  });

  const draw=trackOverlays(()=>({remove(){}}),()=>({remove(){}}));
  const unselected=draw(plots);
  assert.equal(unselected.features.filter(f=>f.properties?.kind==='attack-area'||f.properties?.kind==='terrain-hazard').length,0);

  const onUnit=draw(plots,undefined,'ship-1');
  assert.equal(onUnit.features.filter(f=>f.properties?.kind==='attack-area').length,1);
  assert.equal(onUnit.features.filter(f=>f.properties?.kind==='terrain-hazard').length,1);
});

test('LiveSession records uncollapsed mission reports, briefing updates, and objective changes with AI off and through compaction',{timeout:10000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-bulletins-'));
  const live=new LiveSession(dir,dir);
  const bridge=await fixtureBridge(live,dir);
  try{
    live.playEnabled=false; // AI Commander is OFF.
    await bridge.observation({
      session_id:'b-link',scene_generation:1,execution_profile_id:'fixture-profile',snapshot_sequence:1,simulation_s:1,simulation_rate:1,
      own_units:[],contacts:[],
      mission_briefing:{known:true,source:'native_side_cache',reason_code:'native_side_cache',text_chunks:['Initial orders: patrol sector north.']},
      player_objectives:{known:true,reason_code:'ui_visible_objectives',entries:[{objective_id:'obj-1',state:1,text_chunks:['Reach exit zone']}]},
      mission_reports:[],
    });
    await bridge.observation({
      session_id:'b-link',scene_generation:1,execution_profile_id:'fixture-profile',snapshot_sequence:2,simulation_s:15,simulation_rate:1,
      own_units:[],contacts:[],
      mission_briefing:{known:true,source:'native_side_cache',reason_code:'native_side_cache',text_chunks:['Revised orders: divert south immediately.']},
      player_objectives:{known:true,reason_code:'ui_visible_objectives',entries:[
        {objective_id:'obj-1',state:2,text_chunks:['Reach exit zone']},
        {objective_id:'obj-2',state:1,text_chunks:['Locate enemy submarine']},
      ]},
      mission_reports:[
        {kind:'intel',time:'1985-06-03T08:30:00',text_chunks:['SOSUS contact detected bearing 045.']},
        {kind:'message',text_chunks:['CINCPAC\n\n','Weapons free authorised.']},
      ],
    });
    const session=live.state.session!;
    const bulletins=live.chat.filter(l=>isMissionBulletin(l.event));
    assert.deepEqual(bulletins.map(b=>[b.event,b.thread,b.data?.report_kind??b.data?.state]),[
      ['mission_briefing_update',missionFeedThread,undefined],
      ['objective_changed',missionFeedThread,'completed'],
      ['objective_changed',missionFeedThread,'active'],
      ['mission_report',missionFeedThread,'intel'],
      ['mission_report',missionFeedThread,'message'],
    ]);
    // Bulletins must never collapse into ActivityRow.
    assert.ok(bulletins.every(b=>activityCounts(b)===undefined));
    const collapsed=collapseActivity(bulletins,activityCounts);
    assert.ok(collapsed.every(item=>item.group===undefined));

    await live.close();
    const tracePath=join(dir,'matches',session+'.jsonl');
    // Uncompacted trace indexes explicit bulletin rows with distinct byte offsets (not the raw snapshot offset).
    const uncompactedTrace=await indexTrace(new Blob([await readFile(tracePath)]));
    const uncompactedBulletins=uncompactedTrace.marks.filter(m=>m.bulletin!==undefined);
    assert.equal(uncompactedBulletins.length,5);
    assert.equal(new Set(uncompactedBulletins.map(m=>m.offset)).size,5,'each explicit bulletin has its own file offset');
    const snapOffsets=new Set(uncompactedTrace.snapshots.map(s=>s.offset));
    assert.ok(uncompactedBulletins.every(m=>!snapOffsets.has(m.offset)),'bulletins do not point at raw snapshot rows');

    // Live chat catch-up streams mission_* and objective_* rows too.
    const fd=await open(tracePath,'r');
    try{
      const stat=await fd.stat();
      const streamed:string[]=[];
      for await(const line of recordedChat(fd,stat.size,new AbortController().signal))streamed.push(line.trim());
      assert.equal(streamed.length,5);
    }finally{await fd.close();}

    // Compaction preserves every bulletin and latest objective state without raw snapshots.
    await compactRecording(tracePath,()=>false);
    const compactedBytes=await readFile(tracePath);
    const trace=await indexTrace(new Blob([compactedBytes]));
    assert.equal(trace.snapshots.length,0);
    const replayBulletins=trace.marks.filter(m=>m.bulletin!==undefined);
    assert.equal(replayBulletins.length,5);
    assert.equal(replayBulletins[0].bulletin?.title,'Briefing update');
    assert.equal(replayBulletins[3].bulletin?.title,'Intel report');
    assert.equal(replayBulletins[3].bulletin?.reportTime,'1985-06-03T08:30:00');
    assert.equal(trace.objectives?.[1]?.at(-1)?.entries.length,2);
  }finally{
    await live.close();
    bridge.socket.destroy();
    await rm(dir,{recursive:true,force:true});
  }
});

test('indexTrace synthesizes deduplicated bulletins from legacy snapshot traces and legacy compacted triggering_events',async()=>{
  // 1. Legacy snapshot trace with no explicit mission_report / objective_changed rows.
  const legacySnapshots=[
    {scene_generation:1,snapshot_sequence:1,simulation_s:10,own_units:[],contacts:[],
      player_objectives:{known:true,entries:[{objective_id:'o1',state:1,text_chunks:['Escort convoy']}]},
      mission_reports:[]},
    {scene_generation:1,snapshot_sequence:2,simulation_s:25,own_units:[],contacts:[],
      player_objectives:{known:true,entries:[{objective_id:'o1',state:2,text_chunks:['Escort convoy']}]},
      mission_reports:[{kind:'intel',time:'1985-06-03T09:00:00',text_chunks:['Enemy SAG sighted east of Iceland.']}]},
    {scene_generation:1,snapshot_sequence:3,simulation_s:30,own_units:[],contacts:[],
      player_objectives:{known:true,entries:[{objective_id:'o1',state:2,text_chunks:['Escort convoy']}]},
      mission_reports:[{kind:'intel',time:'1985-06-03T09:00:00',text_chunks:['Enemy SAG sighted east of Iceland.']}]},
  ];
  const snapTrace=await indexTrace(new Blob(legacySnapshots.map(r=>JSON.stringify(r)+'\n')));
  const snapBulletins=snapTrace.marks.filter(m=>m.bulletin!==undefined);
  assert.equal(snapBulletins.length,2);
  assert.deepEqual(snapBulletins.map(m=>[m.kind,m.time,m.bulletin?.title]),[
    ['objective_changed',25,'Objective'],
    ['mission_report',25,'Intel report'],
  ]);
  assert.equal(snapTrace.objectives?.[1]?.length,2);

  // 2. Legacy compacted trace with only agent_prompt triggering_events (including a truncated headline-only echo -> deduplicated to one bulletin).
  const legacyCompacted=[
    {event:'agent_prompt',thread:'Theater',session:'s1',simulation_s:40,text:'Event notice\n{}',data:{sender:'Game events',triggering_events:[
      {kind:'mission_report',simulation_s:39,report_kind:'intel',time:'1985-06-03T09:15:00',text:'Bear-D recon orbiting north.\nFull body details.'},
      {kind:'objective_changed',simulation_s:39,objective_id:'o2',name:'Survive',state:'failed'},
    ]}},
    {event:'agent_prompt',thread:'Strike 1',session:'s1',simulation_s:40,text:'Event notice\n{}',data:{sender:'Game events',triggering_events:[
      {kind:'mission_report',simulation_s:39,report_kind:'intel',headline:'Bear-D recon orbiting north.'},
    ]}},
  ];
  const compTrace=await indexTrace(new Blob(legacyCompacted.map(r=>JSON.stringify(r)+'\n')));
  const compBulletins=compTrace.marks.filter(m=>m.bulletin!==undefined);
  assert.equal(compBulletins.length,2);
  assert.equal(compBulletins[0].bulletin?.text,'Bear-D recon orbiting north.\nFull body details.');
  assert.equal(compBulletins[1].bulletin?.badge,'Failed');
});

test('Theater event-only reviewPrompt preserves full intel & opponent mission_report bodies, MissionEvents wakes on briefing mutations, and playerReport exposes map_annotations',()=>{
  const intelEvent={kind:'mission_report',simulation_s:50,report_kind:'intel',time:'1985-06-03T09:00:00',
    text:'INTELLIGENCE BULLETIN\nSecond line with coordinates 52N 030W and full enemy order of battle.',truncated:false};
  for(const mode of ['player','opponent'] as const){
    const text=reviewPrompt(true,false,[intelEvent],undefined,[],mode);
    const packet=JSON.parse(text.split('\n')[1]);
    assert.equal(packet.triggering_events[0].text,intelEvent.text,`full body preserved for ${mode}`);
  }

  // MissionEvents detects mid-mission mission_briefing text updates.
  const events=new MissionEvents();
  events.observe({session_id:'s',scene_generation:1,snapshot_sequence:1,simulation_s:1,own_units:[],contacts:[],
    mission_briefing:{known:true,text_chunks:['Hold station.']}},true);
  events.observe({session_id:'s',scene_generation:1,snapshot_sequence:2,simulation_s:20,own_units:[],contacts:[],
    mission_briefing:{known:true,text_chunks:['Proceed to Waypoint Alpha immediately.']}},true);
  const {immediate}=events.pending(0,()=>true,true);
  assert.equal(immediate.length,1);
  assert.equal(immediate[0].kind,'mission_report');
  assert.equal(immediate[0].report_kind,'briefing');
  assert.equal(immediate[0].text,'Proceed to Waypoint Alpha immediately.');

  // playerReport includes map_annotations when populated and omits when absent/empty.
  const withoutAnns=playerReport({simulation_s:1,simulation_rate:1,snapshot_sequence:1,own_units:[],contacts:[]});
  assert.equal('map_annotations' in withoutAnns,false);
  const withAnns=playerReport({simulation_s:1,simulation_rate:1,snapshot_sequence:1,own_units:[],contacts:[],
    map_annotations:{known:true,reason_code:'native_side_map_annotations',entries:[
      {annotation_id:'pz-1',kind:'patrol_zone',source:'patrol_zone',label:'North CAP',zone_type:'CAP',center:{latitude_deg:50.12345,longitude_deg:-10.54321},altitude_ft:15000,moving:true},
    ]}});
  assert.deepEqual(withAnns.map_annotations,{'pz-1':{kind:'patrol_zone',source:'patrol_zone',label:'North CAP',zone_type:'CAP',center:{latitude_deg:50.1235,longitude_deg:-10.5432},altitude_ft:15000,moving:true}});

  // missionBulletin helper produces clean labels for all kinds.
  assert.equal(missionBulletin({event:'mission_report',text:'Contact',data:{report_kind:'intel'}})?.title,'Intel report');
  assert.equal(missionBulletin({event:'mission_report',text:'Orders',data:{report_kind:'briefing'}})?.title,'Briefing update');
  assert.equal(missionBulletin({event:'mission_report',text:'Notice',data:{report_kind:'message'}})?.title,'Mission message');
});

test('stripRichText cleans Unity TMP and Noesis XAML inline markup without eating plain angle brackets',()=>{
  const raw='<size=24>Eastern Mediterranean - Blue Side</size>\n<b>DON\'T MESS WITH TEXAS</b>\n<color=DarkOrange>16 October 1981 / 0900Z</color><LineBreak/><LineBreak/><#ffaa00>Maintain altitude <2000 ft</color> and report <unknown> contacts.<br/>Use <Span Foreground="SandyBrown">caution</Span>.';
  assert.equal(
    stripRichText(raw),
    "Eastern Mediterranean - Blue Side\nDON'T MESS WITH TEXAS\n16 October 1981 / 0900Z\n\nMaintain altitude <2000 ft and report <unknown> contacts.\nUse caution.",
  );

  // Also cleans snapshotReports, snapshotBriefing, and already-recorded mission_report bulletins.
  const bulletin=missionBulletin({event:'mission_report',text:'<size=24>Header</size>\n\n<color=Red>Alert!</color>',data:{report_kind:'briefing'}});
  assert.equal(bulletin?.text,'Header\n\nAlert!');
  const reports=snapshotReports({mission_reports:[{kind:'message',text_chunks:['<size=18>Notice</size>\nBody']}],simulation_s:10});
  assert.equal(reports[0].text,'Notice\nBody');
  const brief=snapshotBriefing({mission_briefing:{known:true,scenario_description_chunks:['Line 1<LineBreak/><Span Foreground="Red">Line 2</Span>']}});
  assert.equal(brief.description,'Line 1\nLine 2');
});
