import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,open,readFile,readdir,rename,rm,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import { gzipSync, strToU8, zipSync } from 'fflate';
import { indexTrace, indexTaskRoles, original, promptPlacementAt, snapshotPlot, at, nearest, logEntries, replayOpening, replayOwnersAt, taskRoleAt } from '../shared/replay.ts';
import { readAcmi, acmiPlot } from '../shared/acmi.ts';
import {activeCommanders,focusPlots} from '../shared/ownership.ts';
import {cleanupFinishedMatch,compactRecording,deleteRecording,listRecordings,recordedChat} from '../host/replay-files.ts';
import {recordedTacview,saveReplayMetadata,tacviewBytes} from '../host/tacview-replay.ts';
import {nativeTacviewFixture} from './fixture-tacview.ts';
import {mergeChatHistory,peerMessageKey,withoutPeerEchoes,type ChatLine} from '../shared/chat.ts';
import {unitInventory} from '../shared/unit-inventory.ts';
import {jammingBadge,trackMarker,trackOverlays} from '../web/track-overlays.ts';
import {destinationCoord} from '../shared/ground-motion.ts';
import type {Coord,Row} from '../shared/replay.ts';

test('lazy byte ranges preserve UTF-8, report gaps and do not invent bearing-only contact positions',async()=>{
  const first={scene_generation:2,snapshot_sequence:1,simulation_s:12,own_units:[{actor_id:'A',identity:{display_name:'Bodø'},position:{latitude_deg:65,longitude_deg:7}}],contacts:[{track_id:'B',location_kind:2,bearing_from_actor_id:'A',bearing_deg:82}]};
  const second={...first,snapshot_sequence:6,simulation_s:20};const blob=new Blob(['{bad}\r\n',JSON.stringify(first),'\n',JSON.stringify(second)]);
  const t=await indexTrace(blob);assert.equal(t.skipped,1);const item=at(t.snapshots,19)!;assert.equal(await original(blob,item).then(s=>s.snapshot_sequence),1);
  assert.deepEqual(snapshotPlot(first)[1].bearing,{origin:[7,65],degrees:82});assert.equal(snapshotPlot(first)[1].position,undefined);
});

test('opening a combined replay seeks to the first frame of its default map source',async()=>{
  const rows=[{event:'agent_reply',simulation_s:2,text:'Earlier transcript entry'},
    {scene_generation:4,snapshot_sequence:1,simulation_s:12,own_units:[],contacts:[]}];
  const trace=await indexTrace(new Blob(rows.map(r=>JSON.stringify(r)+'\n')));
  assert.deepEqual(replayOpening(trace,0),{source:'snapshot',scene:4,time:12,start:0});
  assert.deepEqual(replayOpening(trace),{source:'snapshot',scene:4,time:12,start:2});
  assert.deepEqual(replayOpening(trace,0,9),{source:'snapshot',scene:4,time:12,start:0});
  assert.equal(replayOpening({...trace,end:18},0,13).time,13);
  assert.equal(replayOpening(trace,0,20).time,trace.end);
  assert.deepEqual(replayOpening(undefined,5),{source:'tacview',scene:0,time:5,start:5});
});
test('recorded mission briefings belong to their scene and keep opening text rather than later reports',async()=>{
  const frame=(scene:number,seq:number,fields:Row={})=>({scene_generation:scene,snapshot_sequence:seq,simulation_s:seq,own_units:[],contacts:[],...fields});
  const rows=[
    {event:'companion_session',title:'Channel survey',description:'Original description',briefing:'Original briefing'},
    frame(4,1,{mission_briefing:{known:true,source:'native_start_orders',text_chunks:['Check the ','channel.']}}),
    frame(4,2,{mission_briefing:{known:true,text_chunks:['Changed briefing cache']},mission_reports:[{text_chunks:['Later report']}]}),
    {event:'companion_reattach',title:'Repeated title'},frame(4,3),
    {event:'companion_session',title:'Harbor survey'},frame(8,4,{mission_briefing:{known:false,text_chunks:['Unavailable text']}}),
    frame(8,5,{mission_briefing:{known:true,scenario_description_chunks:['Survey the harbor.'],text_chunks:['Recorded side briefing.']}}),
    frame(9,6,{mission_reports:[{text_chunks:['Not an opening briefing.']}]}),
  ];
  const trace=await indexTrace(new Blob(rows.map(row=>JSON.stringify(row)+'\n')));
  assert.deepEqual(trace.missions,{
    4:{title:'Channel survey',description:'Original description',briefing:'Original briefing',orders:'Check the channel.'},
    8:{title:'Harbor survey',description:'Survey the harbor.',briefing:'Recorded side briefing.'},
  });
});

test('assignment messages use the unit names recorded in their own scene',async()=>{
  const frame=(scene:number,sequence:number,name:string)=>({scene_generation:scene,snapshot_sequence:sequence,simulation_s:sequence,
    own_units:[{actor_id:'actor-11',identity:{display_name:name}}]});
  const assignment=(time:number)=>({event:'agent_prompt',thread:'Screen',simulation_s:time,data:{sender:'Theater'},
    text:JSON.stringify({from:'Theater',assignment:{name:'Screen',actors:['actor-11','unrecorded']}})});
  const rows=[frame(1,1,'Tarbox 1-1'),assignment(2),frame(1,3,'Tarbox 2-1'),frame(2,4,'Patrol 1'),assignment(5)];
  const blob=new Blob(rows.map(row=>JSON.stringify(row)+'\n')),{marks}=await indexTrace(blob);
  assert.deepEqual(marks.map(mark=>mark.message?.assignmentUnits),[['Tarbox 1-1','unrecorded'],['Patrol 1','unrecorded']]);
  assert.deepEqual(await original(blob,marks[0]),rows[1]);
  const packet=JSON.parse(assignment(2).text);
  packet.battlefield_baseline={state:{units:{'actor-11':{name:'Tarbox 3-1'}}}};
  const cropped=await indexTrace(new Blob([JSON.stringify({...rows[1],text:JSON.stringify(packet)})]));
  assert.deepEqual(cropped.marks[0].message?.assignmentUnits,['Tarbox 3-1','unrecorded']);
});

test('replay feed roles come from recorded evidence, stay visible before activation, and distinguish reused group names',async()=>{
  const prompt={event:'agent_prompt',thread:'Screen',text:'Report status.',simulation_s:12,data:{role:'strike'}};
  const subPrompt={event:'agent_prompt',thread:'Wolfpack',text:'Maintain depth.',simulation_s:24,data:{role:'submarine'}};
  const assignment={event:'agent_tool',thread:'Theater',text:'assign_task_group',simulation_s:18,data:{name:'Screen',active:true,role:'fleet'}};
  const rows=[
    {scene_generation:1,snapshot_sequence:1,simulation_s:0,own_units:[]},
    {...prompt,thread:'Submarine Patrol',data:{}},prompt,
    {...assignment,simulation_s:17,data:{...assignment.data,active:false,role:'strike'}},assignment,
    {scene_generation:2,snapshot_sequence:2,simulation_s:0,own_units:[]},
    {...subPrompt,simulation_s:1,thread:'Screen'},subPrompt,
  ];
  const {marks}=await indexTrace(new Blob(rows.map(row=>JSON.stringify(row)+'\n')));
  assert.deepEqual(marks.filter(m=>m.scene===1).map(m=>m.taskRole),[undefined,{name:'Screen',role:'strike'},undefined,{name:'Screen',role:'fleet'}]);
  const index=indexTaskRoles(marks);
  assert.deepEqual([0,12,17,18,0].map(t=>taskRoleAt(index,1,'Screen',t)),['strike','strike','strike','fleet','strike']);
  assert.equal(taskRoleAt(index,1,'Wolfpack',0),'submarine');
  assert.equal(taskRoleAt(index,1,'Submarine Patrol',0),undefined);
  assert.equal(taskRoleAt(index,2,'Screen',0),'submarine');
  assert.equal(taskRoleAt(index,3,'Screen',0),'strike','scene clocks can restart; use the first role in file order as fallback');
});

test('replay seeks prompt placement by session, thread and submission without changing the original row',async t=>{
  const prompt={event:'agent_prompt',session:'match-a',thread:'Theater',text:'Inspect the harbor.',simulation_s:12,data:{submission:7,sender:'Operator',placement:'queued'}};
  const update={...prompt,event:'agent_prompt_status',text:'',data:{submission:7,placement:'placed'}};
  const rows=[prompt,{...prompt,thread:'Survey'},{...prompt,session:'match-b'},{...prompt,text:'Survey report.',data:{...prompt.data,submission:8,sender:'Survey'}},
    {...update,thread:'Survey',simulation_s:13},{...update,session:'match-b',simulation_s:14},{...update,data:{...update.data,submission:8},simulation_s:15},
    {...update,simulation_s:18}];
  const blob=new Blob(rows.map(r=>JSON.stringify(r)+'\n')),trace=await indexTrace(blob),[mark]=trace.marks;
  assert.deepEqual(trace.marks.map(m=>m.kind),Array(4).fill('agent_prompt'));assert.equal(trace.end,18);
  assert.deepEqual([11,12,17,18,17].map(time=>promptPlacementAt(mark,time)),['not yet submitted','queued','queued','placed','queued']);
  assert.deepEqual(trace.marks.map(m=>promptPlacementAt(m,15)),['queued','placed','placed','placed']);
  const theaterPrompts=[mark,trace.marks[3]],labels=['Player → Theater','Survey → Theater'];
  for(const [time,states] of [[12,['queued','queued']],[15,['queued','placed']],[18,['placed','placed']],[15,['queued','placed']],[12,['queued','queued']]] as const){
    assert.deepEqual(theaterPrompts.map(m=>[m.label,promptPlacementAt(m,time)]),labels.map((label,i)=>[label,states[i]]));
  }
  assert.deepEqual(await original(blob,mark),prompt);
  const legacy=await indexTrace(new Blob([JSON.stringify({...prompt,thread:undefined,data:{submission:7}})]));assert.equal(promptPlacementAt(legacy.marks[0],99),'placement not recorded');assert.equal(legacy.marks[0].label,'Unknown sender → Unknown recipient');
  t.diagnostic('One Theater row for submission 7: at 17 s queued, at 18 s placed, back at 17 s queued. Other submissions, sessions and threads stayed independent.');
});
test('named tool calls retain their own original records across replay seeks',async()=>{
  const text=await readFile(new URL('./fixtures/replay-tool-calls.jsonl',import.meta.url),'utf8');
  const blob=new Blob([text]),{marks}=await indexTrace(blob),records=text.trim().split('\n').map(l=>JSON.parse(l));
  assert.deepEqual(marks.map(m=>m.label),['Theater · Assign units','Theater → Survey']);
  for(const [time,index] of [[17,1],[18,2],[17,1]]){
    const mark=at(marks,time)!;assert.equal(mark.label,index===1?'Theater · Assign units':'Theater → Survey');assert.deepEqual(await original(blob,mark),records[index]);
  }
  const legacy=await indexTrace(new Blob([JSON.stringify({event:'agent_tool',data:{name:'not the tool name'}})]));
  assert.equal(legacy.marks[0].label,'Unknown commander · Unrecorded action');
});

test('native feedback stays with its named order and tool calls use the acting unit',async()=>{
  const stamp={session_id:'link',scene_generation:1,actor_id:'a',command_id:'long-command-id'};
  const order={event:'command_sent',thread:'Survey',simulation_s:10,command:{...stamp,kind:2,speed_knots:18}};
  const queued={...stamp,simulation_s:11,stage:2};
  const completed={...stamp,simulation_s:12,stage:8,reason_code:'native_speed_order_returned_not_motion_proof'};
  const tool={event:'agent_tool',thread:'Survey',simulation_s:12,text:'take_action',data:{requested:{actor_id:'a',op:'set_speed'}}};
  const blob=new Blob([{...stamp,snapshot_sequence:1,simulation_s:9,contacts:[],own_units:[{actor_id:'a',identity:{display_name:'Bodø'}}]},
    order,queued,completed,tool,{...queued,session_id:'different-link',simulation_s:13}].map(row=>JSON.stringify(row)+'\n'));
  const {marks}=await indexTrace(blob);
  assert.deepEqual(marks.map(m=>[m.kind,m.label]),[['command','Bodø · Set speed'],['agent_tool','Bodø · Set speed'],['receipt','Bodø · Queued for game']]);
  assert.equal(marks[0].preview,'18 kt');
  assert.deepEqual(marks[0].updates?.map(u=>[u.time,u.label]),[[11,'Queued for game'],[12,'Speed ordered']]);
  assert.deepEqual(await original(blob,marks[0].updates![1]),completed);
});

test('only the exact sender echo is hidden in the combined feed; both records remain available',async()=>{
  const receipt={event:'agent_tool',session:'s',thread:'Theater',text:'send_message',simulation_s:2,data:{to:'Survey',submission:4}};
  const incoming={event:'agent_prompt',session:'s',thread:'Survey',text:'From Theater: Check the harbor.\nReport back.',simulation_s:3,data:{sender:'Theater',submission:4}};
  const rows=[receipt,{...receipt,data:{...receipt.data,submission:5,message:'New recording'}},{...receipt,session:'other'},
    {...incoming,thread:'Screen',text:'From Theater: Different recipient'},incoming];
  const update={...incoming,event:'agent_prompt_status',text:'',data:{submission:4,battlefield_delta:{snapshot_sequence:3}}};
  const blob=new Blob([...rows,update].map(r=>JSON.stringify(r)+'\n')),{marks}=await indexTrace(blob);
  const receipts=marks.filter(m=>m.kind==='agent_tool');
  assert.deepEqual(receipts.map(m=>m.peerText),['Check the harbor.\nReport back.','New recording',undefined]);
  assert.deepEqual(withoutPeerEchoes(rows,row=>row.event,peerMessageKey),rows.slice(1));
  assert.deepEqual(withoutPeerEchoes(marks,mark=>mark.kind,mark=>mark.peerKey),marks.slice(1));
  assert.equal(marks.at(-1)?.message?.text,'Check the harbor.\nReport back.');
  assert.deepEqual(await original(blob,receipts[0]),receipt);
  assert.deepEqual(await original(blob,marks.at(-1)!),incoming);
});

test('a sender receipt retains its recorded placement even across a gap in recipient history',async()=>{
  const receipt={event:'agent_tool',session:'s',thread:'Theater',text:'send_message',simulation_s:2,data:{to:'Survey',submission:4,mode:'steer',placement:'queued',message:'Inspect the harbor.'}};
  const prompt={event:'agent_prompt',session:'s',thread:'Survey',text:'From Theater: Inspect the harbor.',simulation_s:3,data:{sender:'Theater',submission:4,mode:'steer',placement:'placed'}};
  for(const rows of [[receipt],[receipt,prompt]]){
    const {marks}=await indexTrace(new Blob(rows.map(row=>JSON.stringify(row)+'\n')));
    assert.equal(promptPlacementAt(marks[0],2),'queued');assert.equal(promptPlacementAt(marks[0],3),rows.length===2?'placed':'queued');
  }
});

test('reply titles reverse the matching prompt without inventing a recipient for automatic reviews',async()=>{
  const prompt={event:'agent_prompt',session:'s',thread:'Survey',text:'Check the harbor.',simulation_s:1,data:{submission:5,sender:'Theater'}};
  const reply={...prompt,event:'agent_reply',text:'Harbor checked.',simulation_s:3,data:{submission:5}};
  const rows=[prompt,{...prompt,session:'other',data:{submission:5,sender:'Operator'}},
    {...prompt,simulation_s:2,data:{submission:6,sender:'Game events'}},reply,{...reply,data:{submission:6}},{...reply,data:{submission:99}}];
  const {marks}=await indexTrace(new Blob(rows.map(r=>JSON.stringify(r)+'\n')));
  assert.deepEqual(marks.filter(m=>m.kind==='agent_reply').map(m=>m.label),['Survey → Theater','Survey','Survey']);
});
test('sparse ACMI transforms and deletion seek identically in text, gzip and ZIP',async()=>{
  const bytes=strToU8('FileType=text/acmi/tacview\nFileVersion=2.2\n0,ReferenceLongitude=10\n#0\nA,T=1|2|300,Name=First\\, flight,Color=Blue\n#2\nA,T=|3\n#4\n-A\n');
  for(const payload of [bytes,gzipSync(bytes),zipSync({'mission.acmi':bytes})]){
    const r=await readAcmi(new Blob([Uint8Array.from(payload)]));const [p]=acmiPlot(r,3);assert.deepEqual(p.position,[11,3]);assert.equal(p.label,'First, flight');assert.deepEqual(acmiPlot(r,4),[]);
  }
});

test('Tacview uses recorded heading or course from recorded fixes with plain motion labels',async()=>{
  const r=await readAcmi(new Blob(['FileType=text/acmi/tacview\n#0\nA,T=179.999|0|0|0|0|40,Type=Sea\nB,T=179.999|0|0,Type=Sea\n#10\nA,T=-179.999|||||\nB,T=-179.999\n#11\n-B\n#12\nB,T=1|2|0,Type=Sea\n']));
  const [a,b]=acmiPlot(r,10);
  assert.equal(a.heading,40);assert.equal(a.details?.courseDeg,90);assert.equal(Math.round(a.details!.speedKnots!),43);
  assert.equal(trackMarker(a).glyph,trackMarker({...a,heading:40,details:undefined}).glyph);
  assert.equal(trackMarker(b).glyph,trackMarker({...b,heading:90,details:undefined}).glyph);
  assert.equal(trackMarker(b).motionLabel,'43 kt · 090° over ground');
  assert.equal(acmiPlot(r,12).find(p=>p.id==='acmi:B')?.details?.speedKnots,undefined);
  assert.equal(acmiPlot(r,0)[0].details?.courseDeg,undefined);
});

test('Snapshot and Tacview use the same friendly palette and map glyphs',async()=>{
  const position={longitude_deg:1,latitude_deg:2};
  const snapshot=snapshotPlot({own_units:[{actor_id:'a',kind:1,position,tactical_state:{heading_deg:40}}],
    own_weapons_in_flight:[{shot_id:'b',name:'AIM-54A',position,weapon_type:'AR AAM',heading_deg:40}]});
  const truth=acmiPlot(await readAcmi(new Blob(['FileType=text/acmi/tacview\n#0\nA,T=1|2|0|0|0|40,Type=Sea,Color=Blue\nB,T=1|2|0|0|0|40,Type=Weapon+Missile,Color=Blue\n'])),0);
  assert.deepEqual(snapshot.map(p=>[p.color,trackMarker(p).glyph]),truth.map(p=>[p.color,trackMarker(p).glyph]));
});

test('opponent snapshots keep fixed side symbols without changing ownership or unknown contacts',async()=>{
  const position={longitude_deg:1,latitude_deg:2};
  const row={snapshot_sequence:1,simulation_s:3,own_units:[{actor_id:'a',kind:1,position}],
    contacts:[0,1,2,3].map(affiliation=>({track_id:`track-${affiliation}`,affiliation,details:{reported_type:'surface'}})),
    own_weapons_in_flight:[{shot_id:'b',position,weapon_domain:'missile'}]};
  const trace=await indexTrace(new Blob([{event:'companion_session',control_role:'opponent'},row].map(r=>JSON.stringify(r)+'\n')));
  assert.equal(trace.side,'opponent');
  assert.equal((await indexTrace(new Blob(['{"event":"companion_session","title":"Opposing side"}\n',JSON.stringify(row)+'\n']))).side,'opponent');
  const player=snapshotPlot(row),opponent=snapshotPlot(row,undefined,trace.side);
  assert.deepEqual(opponent.map(p=>[p.kind,p.affiliation,trackMarker(p).glyph]),[
    ['Owned','hostile','\ue009'],['Contact','unknown','\ue00a'],['Contact','hostile','\ue009'],
    ['Contact','neutral','\ue00b'],['Contact','friendly','\ue008'],['Owned weapon','hostile','\ue019'],
  ]);
  assert.equal(opponent[0].color,player[4].color);
  assert.equal(opponent[4].color,player[0].color);
  assert.equal(opponent[1].color,player[1].color);
  assert.equal(opponent[3].color,player[3].color);
});

test('owned weapon glyphs prefer native domains and recognize older stock labels without guessing contacts',()=>{
  const position={longitude_deg:1,latitude_deg:2};
  const fixtures=[
    ['AIM-7M','SARH AAM',undefined,'missile','\ue018'],
    ['AIM-9M','IR AAM',undefined,'missile','\ue018'],
    ['RIM-66','SAM/ASuW',undefined,'missile','\ue018'],
    ['AGM-45B','ARM',undefined,'missile','\ue018'],
    ['BGM-109C','Land Attack',undefined,'missile','\ue018'],
    ['Mk-48','ASuW Torpedo',undefined,'torpedo','\ue01c'],
    ['Unknown launch','ASW',undefined,'unknown','\ue0a2'],
    ['Localized AAM','主动空对空','missile','missile','\ue018'],
    ['Localized torpedo','Torpille','torpedo','torpedo','\ue01c'],
    ['Unsupported object','AAM','unknown','unknown','\ue0a2'],
  ] as const;
  const plots=snapshotPlot({own_weapons_in_flight:fixtures.map(([name,weapon_type,weapon_domain],i)=>({shot_id:`shot-${i}`,name,weapon_type,weapon_domain,position}))});
  assert.deepEqual(plots.map(p=>[p.label,p.domain,trackMarker(p).glyph]),fixtures.map(([name,,,domain,glyph])=>[name,domain,glyph]));
  const contacts=snapshotPlot({contacts:[{track_id:'a',details:{class_label:'AIM-54A'}},{track_id:'b',affiliation:3,details:{reported_type:'missile'}}]});
  assert.deepEqual(contacts.map(p=>[p.domain,trackMarker(p).glyph]),[['unknown','\ue0a4'],['missile','\ue019']]);
});

test('Tacview keeps pilots and sea sensors out of platform symbols without losing SAM vehicles or torpedoes',async()=>{
  const types=['Ground+Light+Human+Air+Parachutist','Sea+Sensor','Sea+Biologic','Air+Weapon+Bomb','Ground+Vehicle+SAM','Sea+Torpedo',' Air + Rotorcraft '];
  const r=await readAcmi(new Blob(['FileType=text/acmi/tacview\n#0\n',...types.map((type,i)=>`${i+1},T=1|2,Type=${type}\n`)]));
  assert.deepEqual(acmiPlot(r,0).map(p=>[p.domain,p.marker]),[
    ['unknown','dot'],['unknown','dot'],['unknown','dot'],['unknown','dot'],['land',undefined],['torpedo',undefined],['helicopter',undefined],
  ]);
});

test('only owned surface formation leaders use the command-ship glyph',()=>{
  const snapshot=(leader:string)=>snapshotPlot({own_units:[...['a','b'].map(actor_id=>({actor_id,kind:1,formation_control:actor_id===leader?2:3,tactical_state:{heading_deg:90}})),
    {actor_id:'c',kind:3,formation_control:2}],contacts:[{track_id:'d',affiliation:1,details:{reported_type:'surface'}}]});
  const symbols=(leader:string)=>snapshot(leader).map(p=>trackMarker(p).glyph);
  assert.deepEqual(symbols('a'),['\ue010\ue034','\ue008\ue034','\ue000','\ue008']);
  assert.deepEqual(symbols('b'),['\ue008\ue034','\ue010\ue034','\ue000','\ue008']);
});

test('unrecognized Tacview objects use yellow dots and expire one simulated minute after spawning',async()=>{
  const r=await readAcmi(new Blob(['FileType=text/acmi/tacview\n#0\nA,T=1|2|0|0|0|40,Type=Weapon+Shell,Color=Red\nB,T=2|3|0,Type=Sea\nC,T=3|4|0\n#30\nA,T=1.1\n-C\n#70\nA,T=1.2\n#80\n-A\n#85\nA,T=1|3|0,Type=Unknown\n#90\n']));
  const before=acmiPlot(r,59.99);
  const shell=before.find(p=>p.id==='acmi:A')!;
  assert.equal(shell.marker,'dot');assert.equal(shell.color,'#e9cd71');assert.ok(shell.details?.courseDeg!=null);
  assert.deepEqual(trackMarker(shell),{glyph:'',label:'',motionLabel:undefined});
  assert.deepEqual(acmiPlot(r,60).map(p=>p.id),['acmi:B']);
  assert.deepEqual(acmiPlot(r,70).map(p=>p.id),['acmi:B']);
  assert.equal(acmiPlot(r,85).find(p=>p.id==='acmi:A')?.marker,'dot');
  assert.equal(acmiPlot(r,30).some(p=>p.id==='acmi:A'),true);
  const [contact]=snapshotPlot({contacts:[{track_id:'u'}]});
  assert.equal(contact.marker,undefined);assert.notEqual(trackMarker(contact).glyph,'');
});
test('live and replay replace a positioned marker with the stock bearing fan from its reported origin',async t=>{
  const frame=(n:number,geometry:Row)=>({scene_generation:1,snapshot_sequence:n,simulation_s:n,own_units:[],contacts:[{track_id:'track-9',...geometry}]});
  const sector={origin_estimate:{longitude_deg:8,latitude_deg:0},bearing_true_deg:90,half_width_deg:30,display_range_nmi:null};
  const frames=[frame(1,{location_kind:1,position_estimate:{longitude_deg:9,latitude_deg:2}}),
    frame(2,{location_kind:0,bearing_sector:sector}),frame(3,{location_kind:0,bearing_sector:{...sector,display_range_nmi:12}})];
  const blob=new Blob(frames.map(f=>JSON.stringify(f)+'\n')),trace=await indexTrace(blob);
  for(const mode of ['live','replay']){
    const markers=new Map<string,Coord>(),removed:string[]=[];
    const draw=trackOverlays((plot,pos)=>{markers.set(plot.id,pos);return {remove(){markers.delete(plot.id);removed.push(plot.id);}};});
    for(const n of mode==='live'?[1,2,3]:[1,2,3,1]){
      const row=mode==='live'?frames[n-1]:await original(blob,at(trace.snapshots,n)!);
      const plots=snapshotPlot(row),{features}=draw(plots);
      if(n===1){assert.deepEqual(markers.get('track-9'),[9,2]);assert.equal(features.length,0);continue;}
      assert.deepEqual(removed,['track-9']);assert.equal(markers.size,0);assert.equal(plots[0].position,undefined);
      assert.equal(features.length,1);const fan=features[0].geometry;assert.equal(fan.type,'LineString');
      const coords=fan.coordinates,arc=coords.slice(1,-1);assert.deepEqual(coords[0],[8,0]);assert.deepEqual(coords.at(-1),[8,0]);
      // From this equatorial origin the 90° axis follows the equator. Edges should span 60°–120°.
      const axis=arc[Math.floor(arc.length/2)];assert.ok(Math.abs(axis[1])<1e-6);assert.ok(Math.abs(axis[0]-(8+(n===2?20:12)/60))<1e-6);
      const heading=([x,y]:number[])=>Math.atan2(x-8,y)*180/Math.PI;
      assert.ok(Math.abs(heading(arc[0])-60)<.01);assert.ok(Math.abs(heading(arc.at(-1)!)-120)<.01);
    }
  }
  t.diagnostic('Both paths removed track-9’s marker and drew one 60°–120° fan from [8,0]; seeking back restored the marker and removed the fan.');
});
test('wall clock logs never borrow an inferred simulation time',()=>{
  const rows=logEntries('<div class="fd info">[10:31] opened</div><div class="fd x">[10:32] [status] [1] 00:28 done</div>');assert.deepEqual(rows.map(x=>x.time),[null,28]);
});

test('jamming badges follow snapshot state without positioning a bearing-only source',()=>{
  const origin={longitude_deg:8,latitude_deg:0},fix={longitude_deg:9,latitude_deg:2};
  const own={actor_id:'unit-1',kind:1,position:origin,electronic_warfare:{jammed:true,jam_bearings_true_deg:[90],jam_bearings_observed_sim_s:5}};
  const target={track_id:'track-1',location_kind:1,position_estimate:fix,electronic_warfare:{jammed:true,jam_bearings_true_deg:[240]}};
  const source={track_id:'track-2',location_kind:0,bearing_sector:{origin_estimate:origin,bearing_true_deg:90,half_width_deg:30},
    electronic_warfare:{jamming_observed_sim_s:5}};
  const markers=new Map<string,{pos:Coord;badge?:string}>();
  const draw=trackOverlays((p,pos)=>{markers.set(p.id,{pos,badge:jammingBadge(p)});return {remove(){markers.delete(p.id);}};});
  const plots=snapshotPlot({own_units:[own],contacts:[target,source]});
  assert.equal(plots[0].electronicWarfare?.jam_bearing_basis,'own_sensors');
  assert.equal(plots[1].electronicWarfare?.jam_bearing_basis,'estimated_from_own_emitter');
  assert.equal(plots[2].position,undefined);
  assert.equal(draw(plots).features.length,1);
  assert.equal(markers.get('unit-1')?.badge,'Jammed');assert.equal(markers.get('track-1')?.badge,'Jammed');
  assert.deepEqual(markers.get('track-2'),{pos:[8,0],badge:'Jamming'});
  const old=snapshotPlot({own_units:[{...own,electronic_warfare:undefined}],contacts:[{...source,electronic_warfare:undefined}]});
  assert.equal(draw(old).features.length,1);
  assert.equal(markers.get('unit-1')?.badge,undefined);assert.ok(!markers.has('track-2'));
});

test('the full transcript is ordered by time and seeks to the closest message on either side',async()=>{
  const rows=Array.from({length:40},(_,i)=>({event:'agent_reply',thread:'Theater',simulation_s:10*(39-i),text:`Message ${39-i}`}));
  const {marks}=await indexTrace(new Blob(rows.map(r=>JSON.stringify(r)+'\n')));
  assert.equal(marks.length,40);
  assert.deepEqual([0,104,105,106,500].map(t=>nearest(marks,t)?.preview),['Message 0','Message 10','Message 10','Message 11','Message 39']);
});

test('snapshot tracks carry reported inspector details without borrowing owned-unit facts for contacts',()=>{
  const [unit,contact]=snapshotPlot({own_units:[{actor_id:'a',kind:3,identity:{display_name:'Patrol',class_label:'Patrol aircraft'},speed_knots:312,
    tactical_state:{heading_deg:278,height_m:609.6,activity:'loiter',damage_state:'damaged',critical_effects:['radar_offline']},platform_controls:{activity:'Following waypoint'}}],
    contacts:[{track_id:'b',age_sim_s:8,classification:{label:'Reported ship'},reported_motion:{speed_knots:0}}]});
  assert.deepEqual(unit.details,{classLabel:'Patrol aircraft',speedKnots:312,heightFt:2000,activity:'Following waypoint',damage:'damaged',effects:['radar_offline']});
  assert.equal(unit.heading,278);
  assert.equal(contact.label,'Reported ship');
  assert.equal(contact.details?.speedKnots,0);assert.equal(contact.details?.ageS,8);
  assert.equal(contact.details?.damage,undefined);assert.equal(contact.heading,undefined);
});

test('contact course uses the owned-unit direction glyph and respects chart rotation',()=>{
  const [contact]=snapshotPlot({contacts:[{track_id:'c',location_kind:1,position_estimate:{latitude_deg:10,longitude_deg:20}}]},
    {c:{speedKnots:60,speedSource:'Reported',estimatedSpeedKnots:10,courseDeg:90}});
  const own={...contact,kind:'Owned',affiliation:'friendly' as const,heading:90};
  for(const rotation of [0,90])assert.equal(trackMarker(contact,rotation).glyph.at(-1),trackMarker(own,rotation).glyph.at(-1));
  assert.equal(trackMarker(contact).motionLabel,'Est. 10 kt · 090° over ground');
  assert.equal(trackMarker({...contact,position:undefined}).glyph.length,1);
  assert.equal(trackMarker({...contact,details:{speedKnots:60}}).glyph.length,1);
});

test('map labels shorten numeric contact IDs without changing the track ID or class label',()=>{
  const [unknown,identified]=snapshotPlot({contacts:[{track_id:'track-7010'},{track_id:'track-7011',classification:{label:'Reported ship'}}]});
  assert.equal(trackMarker(unknown).label,'7010');assert.equal(unknown.id,'track-7010');
  assert.equal(trackMarker(identified).label,'Reported ship');
});

test('expanded inventory shows only the selected unit’s reported weapons and deck',()=>{
  const snapshot={own_units:[{actor_id:'a',surface_weapons:{known:true,entries:[{label:'Gun',available_rounds:0},{label:'Missile'}]},
    tactical_state:{aircraft:[{name:'Helicopter',count:2,loadouts:[{name:'Patrol'},{name:'Unavailable',available:false}]}],
      flight_deck:{pending_count:2,launch_task_count:1,landing_in_progress:true,pending_groups:[{name:'Helicopter',loadout_name:'Patrol',count:2,phase:'prepared'}]}}},
    {actor_id:'b',surface_weapons:{known:false,entries:[{label:'Not reported'}]}}],contacts:[{track_id:'x'}]};
  assert.deepEqual(unitInventory(snapshot,'a'),{weapons:[{label:'Gun',rounds:0},{label:'Missile',rounds:undefined}],aircraft:[{name:'Helicopter',count:2,loadouts:['Patrol']}],
    deck:{pending:2,launchTasks:1,recovering:true,groups:[{name:'Helicopter',loadout:'Patrol',count:2,phase:'prepared'}]}});
  assert.equal(unitInventory(snapshot,'b'),undefined);assert.equal(unitInventory(snapshot,'x'),undefined);
});

test('ownership follows the playhead and dims only friendly units outside the selected roster',async()=>{
  const units=[{actor_id:'a',kind:1,identity:{display_name:'Survey Ship'}},{actor_id:'b',kind:1,identity:{display_name:'Reserve Ship'}}];
  const snapshots=snapshotPlot({own_units:units,contacts:[{track_id:'u'},{track_id:'f',affiliation:1}],
    own_weapons_in_flight:[{shot_id:'w',launcher_id:'b',position:{longitude_deg:1,latitude_deg:2}}]});
  const assign=(simulation_s:number,actors:string[],text='assign_group')=>({event:'agent_tool',thread:'Theater',text,simulation_s,data:{name:'Survey',actors,changed:true}});
  const {marks,ownership,scenes}=await indexTrace(new Blob([
    {scene_generation:1,snapshot_sequence:1,simulation_s:0,own_units:units},assign(10,['a']),
    {event:'agent_tool',text:'release_units',thread:'Survey',simulation_s:15,data:{actors:['a']}},
    {event:'commander_ownership',scene_generation:1,simulation_s:20,owners:{b:'Survey'}},assign(21,['a']),
    {scene_generation:2,snapshot_sequence:2,simulation_s:0,own_units:units},assign(5,['a'],'assign_task_group'),
    {scene_generation:3,snapshot_sequence:3,simulation_s:0,own_units:units},
    {event:'commander_ownership',scene_generation:4,simulation_s:0,owners:{}},
  ].map(r=>JSON.stringify(r)+'\n')));
  assert.deepEqual(scenes,[1,2,3,4]);
  const first=ownership.filter(r=>r.scene===1),ownersAt=(time:number)=>replayOwnersAt(first,time);
  const unknown=replayOwnersAt(ownership.filter(r=>r.scene===3),25);
  assert.equal(activeCommanders(unknown),undefined,'rosters in other scenes do not establish inactivity in this scene');
  assert.equal(focusPlots(snapshots,'Survey',unknown),snapshots);
  assert.deepEqual([0,10,15,21].map(t=>[...activeCommanders(ownersAt(t))!]),
    [['Theater'],['Theater','Survey'],['Theater'],['Theater','Survey']]);
  assert.deepEqual([10,15,21,10].map(t=>focusPlots(snapshots,'Survey',ownersAt(t)).map(p=>p.dimmed)),
    [[false,true,false,false,true],[true,true,false,false,true],[true,false,false,false,false],[false,true,false,false,true]]);
  assert.deepEqual([10,15,21,10].map(t=>focusPlots(snapshots,'Theater',ownersAt(t)).map(p=>p.dimmed)),
    [[true,false,false,false,false],[false,false,false,false,false],[false,true,false,false,true],[true,false,false,false,false]]);
  assert.equal(focusPlots(snapshots,'',ownersAt(21)),snapshots);
  assert.deepEqual(ownership.filter(r=>r.scene===2).map(r=>r.owners),[{a:'Survey'}]);
  assert.equal(marks.length,4);
  const record=await readAcmi(new Blob(['FileType=text/acmi/tacview\n#0\n1,T=1|2,CallSign=Reserve Ship,Name=Class,Color=Red,Type=Sea+Watercraft\n2,T=2|3,CallSign=Survey Ship,Color=Red,Type=Sea+Watercraft\n3,T=3|4,CallSign=Survey Ship,Color=Blue,Type=Sea+Watercraft\n4,T=4|5,CallSign=Other Ship,Color=Blue,Type=Sea+Watercraft\n']));
  const truth=acmiPlot(record,0);
  assert.deepEqual(focusPlots(truth,'Survey',ownersAt(21),snapshots).map(p=>p.dimmed),[false,false,false,false]);
  assert.deepEqual(focusPlots(truth,'Survey',ownersAt(10),snapshots).map(p=>p.dimmed),[true,false,false,false]);
  assert.deepEqual(focusPlots(truth,'Theater',ownersAt(21),snapshots).map(p=>p.dimmed),[true,false,false,false]);
  assert.deepEqual(focusPlots(truth,'Theater',ownersAt(10),snapshots).map(p=>p.dimmed),[false,false,false,false]);
  assert.equal(focusPlots(truth,'',ownersAt(21),snapshots),truth);
});

test('recorded catch-up keeps live-only feed rows before their next shared entry',()=>{
  const reply=(id:string):ChatLine=>({event:'agent_reply',session:'one',thread:'Theater',feed_id:id,text:id,simulation_s:12});
  const [a,b,c,d,e]=['a','b','c','d','e'].map(reply);
  assert.deepEqual(mergeChatHistory([a,b,d],[b,c,d,e]),[a,b,c,d,e]);
});

test('local captures stream chat separately',async()=>{
  const root=await mkdtemp(join(tmpdir(),'sea-power-replay-'));
  try{
    const trace=join(root,'trace.jsonl');
    const prompt={event:'agent_prompt',session:'mission',thread:'Theater',simulation_s:0,text:'Test',data:{submission:4,placement:'queued'}} as const;
    await writeFile(trace,[{snapshot_sequence:1,own_units:[]},prompt].map(r=>JSON.stringify(r)+'\n').join(''));
    const info=await stat(trace);
    const fd=await open(trace,'r'),lines=[];
    try{for await(const line of recordedChat(fd,info.size,new AbortController().signal))lines.push(JSON.parse(line));}finally{await fd.close();}
    assert.deepEqual(lines,[prompt]);
    const placed:ChatLine={...prompt,data:{...prompt.data,placement:'placed'}},partial:ChatLine={...prompt,event:'agent_partial',text:'Draft'};
    const reply:ChatLine={...prompt,event:'agent_reply',text:'Reply'};
    assert.deepEqual(mergeChatHistory([...lines,reply],[placed,partial]),[placed,reply]);
  }finally{await rm(root,{recursive:true,force:true});}
});

test('recording library groups both sides by the native mission instance',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-replay-names-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const capture=(seq:number)=>`00000000-0000-0000-0000-${String(seq).padStart(12,'0')}`;
  async function write(seq:number,title:string,role:string,time:number,clock:number){
    const header={event:'companion_session',title,control_role:role,simulation_s:time};
    const row={snapshot_sequence:1,mission_clock:{zulu_at_zero_s:clock}};
    await writeFile(join(dir,capture(seq)+'.jsonl'),[header,row].map(r=>JSON.stringify(r)+'\n').join(''));
  }
  await Promise.all([write(1,'Baltim','player',1,20),write(2,'Opposing side','opponent',1,20),write(3,'Denmark Strait','opponent',2,30),
    write(4,'Opposing side','opponent',1,30),write(5,'','player',3,40)]);
  const groups=async()=>Object.fromEntries((await listRecordings(dir)).map(({id,created,ended,...r})=>[id,r]));
  assert.deepEqual(await groups(),{[capture(1)]:{title:'Baltim',player:capture(1)},[capture(2)]:{title:'Untitled recording',opponent:capture(2)},
    [capture(3)]:{title:'Denmark Strait',opponent:capture(3)},[capture(4)]:{title:'Untitled recording',opponent:capture(4)},
    [capture(5)]:{title:'Untitled recording',player:capture(5)}});
  await write(6,'Another mission','player',1,20);
  assert.equal((await groups())[capture(2)].title,'Untitled recording');
  await saveReplayMetadata(dir,capture(1),{mission:capture(10)});
  await saveReplayMetadata(dir,capture(2),{mission:capture(10)});
  await write(7,'Denmark Strait','player',1,30);
  await saveReplayMetadata(dir,capture(7),{mission:capture(11)});
  await saveReplayMetadata(dir,capture(3),{mission:capture(11)});
  const linked=await groups();
  assert.equal(linked[capture(1)].opponent,capture(2));assert.equal(linked[capture(2)],undefined);
  assert.equal(linked[capture(7)].opponent,capture(3),'an explicit pair works for an opponent that joined later');
});

test('deleting a recording checks the selected sides and removes both traces without touching Tacview',async t=>{
  const root=await mkdtemp(join(tmpdir(),'sp-replay-delete-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const dir=join(root,'matches'),logs=join(root,'Sea Power_Data','Logs');
  await Promise.all([mkdir(dir),mkdir(logs,{recursive:true})]);
  const [player,opponent,other]=['1','2','3'].map(n=>`00000000-0000-0000-0000-00000000000${n}`);
  const tacview=join(logs,'2026-11-23_tacview.acmi');
  const acmi='FileType=text/acmi/tacview\n0,DataSource=Sea Power fixture\n#0.00\n';
  await Promise.all([writeFile(tacview,acmi),...[player,opponent,other].map(id=>writeFile(join(dir,id+'.jsonl'),
    JSON.stringify({event:'companion_session',control_role:id===opponent?'opponent':'player'})+'\n'))]);
  await Promise.all([player,opponent].map(id=>saveReplayMetadata(dir,id,{mission:player})));

  const selection={id:player,player,opponent};
  const inactive=()=>false;
  // Seed companion sidecars that must also be removed on deletion.
  await Promise.all([
    writeFile(join(dir,player+'.sqlite'),'db'),writeFile(join(dir,player+'.sqlite-wal'),'wal'),writeFile(join(dir,player+'.sqlite-shm'),'shm'),
    writeFile(join(dir,player+'.profiles.json'),'{}'),writeFile(join(dir,opponent+'.opening'),'brief'),
    mkdir(join(dir,player+'.pending')).then(()=>writeFile(join(dir,player+'.pending','order'),'{}')),
    mkdir(join(dir,'tacview'),{recursive:true}).then(()=>writeFile(join(dir,'tacview',player+'.json'),'{}')),
  ]);
  assert.equal(await deleteRecording(dir,{id:player,player},inactive),'changed');
  assert.equal(await deleteRecording(dir,{...selection,opponent:other},inactive),'changed');
  assert.equal(await deleteRecording(dir,selection,id=>id===opponent),'active');
  assert.equal(await deleteRecording(dir,selection,inactive),'deleted');
  assert.equal(await deleteRecording(dir,selection,inactive),'missing');
  assert.deepEqual((await readdir(dir)).sort(),[other+'.jsonl','tacview']);
  assert.deepEqual(await readdir(join(dir,'tacview')),[]);
  assert.equal(await readFile(tacview,'utf8'),acmi);
  assert.equal(await deleteRecording(dir,{id:other,player:other},inactive),'deleted');
});

test('a sidecar deletion failure preserves the paired replay for idempotent retry without orphaning private sidecars',async t=>{
  const root=await mkdtemp(join(tmpdir(),'sp-replay-partial-delete-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const dir=join(root,'matches');
  await mkdir(dir);
  const [player,opponent]=['1','2'].map(n=>`00000000-0000-0000-0000-00000000000${n}`);
  await Promise.all([
    writeFile(join(dir,player+'.jsonl'),JSON.stringify({event:'companion_session',control_role:'player',title:'Partial'})+'\n'),
    writeFile(join(dir,opponent+'.jsonl'),JSON.stringify({event:'companion_session',control_role:'opponent',title:'Opposing side'})+'\n'),
    saveReplayMetadata(dir,player,{mission:player}),
    saveReplayMetadata(dir,opponent,{mission:player}),
    // Make player.sqlite a directory so unlinkSync fails deterministically (EISDIR/EPERM) without relying on permissions.
    mkdir(join(dir,player+'.sqlite')).then(()=>writeFile(join(dir,player+'.sqlite','lock'),'held')),
    writeFile(join(dir,player+'.profiles.json'),'{}'),
    writeFile(join(dir,opponent+'.sqlite'),'opponent-db'),
    writeFile(join(dir,opponent+'.opening'),'brief'),
    mkdir(join(dir,player+'.pending')).then(()=>writeFile(join(dir,player+'.pending','order'),'{}')),
    mkdir(join(dir,'tacview'),{recursive:true}).then(()=>writeFile(join(dir,'tacview',player+'.json'),'{}')),
  ]);

  const selection={id:player,player,opponent};
  const inactive=()=>false;
  await assert.rejects(()=>deleteRecording(dir,selection,inactive));

  // Both visible traces, mission links, and the paired library entry must still exist for ordinary retry.
  const listed=await listRecordings(dir);
  assert.equal(listed.length,1);
  assert.deepEqual({id:listed[0].id,player:listed[0].player,opponent:listed[0].opponent},selection);
  assert.deepEqual((await readdir(join(dir,'tacview'))),[player+'.json']);

  // Clear the simulated lock/failure on player.sqlite and retry the exact same deletion.
  await rm(join(dir,player+'.sqlite'),{recursive:true,force:true});
  await writeFile(join(dir,player+'.sqlite'),'player-db');
  assert.equal(await deleteRecording(dir,selection,inactive),'deleted');
  assert.equal(await deleteRecording(dir,selection,inactive),'missing');
  assert.deepEqual((await readdir(dir)).sort(),['tacview']);
  assert.deepEqual(await readdir(join(dir,'tacview')),[]);
});

test('compaction keeps a seekable transcript, recorded clock and Tacview association without map frames',async t=>{
  const root=await mkdtemp(join(tmpdir(),'sp-replay-transcript-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const dir=join(root,'matches'),id='00000000-0000-0000-0000-000000000001';
  await mkdir(dir);
  const file=join(dir,id+'.jsonl'),native=await nativeTacviewFixture(root,12);
  const snapshot={snapshot_sequence:1,scene_generation:4,simulation_s:12,own_units:[{actor_id:'A',identity:{display_name:'Lookout'},position:{latitude_deg:3,longitude_deg:8}}],contacts:[],
    mission_clock:{zulu_at_zero_s:20},mission_briefing:{known:true,source:'native_start_orders',text_chunks:['Watch the harbor.']},padding:'x'.repeat(100_000)};
  const reply={event:'agent_reply',thread:'Theater',text:'Watching the harbor.',simulation_s:17};
  const director={event:'cinematic_director',stage:'proposed',simulation_s:18};
  const rows=[{event:'companion_session',title:'Harbor',control_role:'player',simulation_s:12},snapshot,reply,director,{...snapshot,snapshot_sequence:2,simulation_s:60}];
  await writeFile(file,rows.map(row=>JSON.stringify(row)+'\n').join(''));
  const [before]=await listRecordings(dir);
  await saveReplayMetadata(dir,id,{mission:id,file:native.file});

  await compactRecording(file,()=>true);
  assert.ok((await stat(file)).size>200_000,'an active writer prevents replacement');
  await compactRecording(file,()=>false);
  const [saved]=await listRecordings(dir),text=await readFile(file,'utf8');
  assert.equal(saved.created,before.created);assert.ok(Math.abs(saved.ended!-before.ended!)<2);
  assert.ok(text.length<2000);assert.doesNotMatch(text,/snapshot_sequence|latitude_deg|cinematic_director/);
  const blob=new Blob([text]),trace=await indexTrace(blob);
  assert.deepEqual(trace.snapshots,[]);assert.equal(trace.end,60);assert.equal(trace.missions[4].orders,'Watch the harbor.');
  assert.equal(trace.clocks[4][0].clock.zulu_at_zero_s,20);
  const mark=trace.marks.find(m=>m.kind==='agent_reply')!;
  assert.equal(mark.scene,4);assert.deepEqual(await original(blob,mark),reply);
  assert.deepEqual(replayOpening(trace,undefined,45),{source:'snapshot',scene:4,time:45,start:12});
  assert.deepEqual(replayOpening(trace,0,45,65),{source:'tacview',scene:4,time:45,start:0});
  const source=await recordedTacview(root,dir,id);assert.ok(source);
  try{assert.equal(source.size,Buffer.byteLength(native.acmi));}finally{await source.handle.close();}
});

test('verified Tacview fails closed on same-path reuse, replacement and missing identity',async t=>{
  const root=await mkdtemp(join(tmpdir(),'sp-tacview-generation-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const dir=join(root,'matches'),[old,late,next]=[crypto.randomUUID(),crypto.randomUUID(),crypto.randomUUID()];
  const native=await nativeTacviewFixture(root);await mkdir(dir);
  const at=(id:string)=>recordedTacview(root,dir,id);
  assert.equal(await at(old),undefined,'a plausible stock name alone never attaches');
  await saveReplayMetadata(dir,old,{mission:old,file:native.file});
  await saveReplayMetadata(dir,late,{mission:old});
  const lateSource=await at(late);assert.ok(lateSource);
  try{
    const bytes=[];for await(const chunk of tacviewBytes(lateSource))bytes.push(chunk);
    assert.equal(Buffer.concat(bytes).toString(),native.acmi);
  }finally{await lateSource.handle.close();}

  const racing=await at(old);assert.ok(racing);
  const newer=crypto.randomUUID();
  try{
    await writeFile(native.marker,newer); // acknowledged append open precedes new frames
    await writeFile(native.path,native.acmi.replace('#947.07','#960.01'));
    const reused=await stat(native.path,{bigint:true});
    assert.equal(reused.ino,native.info.ino);
    const stream=tacviewBytes(racing);
    await assert.rejects(stream.next(),/changed during read/);
  }finally{await racing.handle.close();}
  assert.equal(await at(old),undefined,'identical header and inode cannot outlive a new generation');
  await saveReplayMetadata(dir,next,{mission:next,file:{...native.file,generation:newer}});
  const opened=await at(next);assert.ok(opened);await opened.handle.close();
  await writeFile(native.path,native.acmi.replace('00.01Z','00.02Z'));
  assert.equal(await at(next),undefined,'an in-place rewrite without marker update changes the header bytes');
  await rename(native.path,native.path+'.old');await writeFile(native.path,native.acmi);
  assert.equal(await at(next),undefined,'a replacement with identical bytes still has a different file index');
  await rm(native.path);
  assert.equal(await at(next),undefined);
});

test('a late native Tacview download cannot replace a manual attachment',{timeout:5000},async t=>{
  let downloaded!:(response:Response)=>void,transcriptOpened!:()=>void,openFailed!:(reason:Error)=>void;
  const nativeDownload=new Promise<Response>(resolve=>{downloaded=resolve;});
  const opened=new Promise<void>((resolve,reject)=>{transcriptOpened=resolve;openFailed=reject;});
  const messages:Row[]=[];
  const worker={
    onmessage:(_: {data:Row})=>Promise.resolve(),
    postMessage(message:Row){
      messages.push(message);
      if(message.type==='opened')transcriptOpened();
      if(message.type==='error')openFailed(Error(message.message));
    },
  };
  const self=Object.getOwnPropertyDescriptor(globalThis,'self');
  Object.defineProperty(globalThis,'self',{value:worker,configurable:true});
  t.after(()=>{if(self)Object.defineProperty(globalThis,'self',self);else Reflect.deleteProperty(globalThis,'self');});
  t.mock.method(globalThis,'fetch',(path:string)=>{
    assert.equal(path,'/api/matches/player/tacview');return nativeDownload;
  });
  await import('../web/replay.worker.ts');
  const trace=new Blob(['{"event":"agent_reply","simulation_s":0,"thread":"Theater","text":"Ready."}\n']);
  const launch=worker.onmessage({data:{type:'open',capture:'player',tacviewCaptures:['player'],trace}});
  await opened;
  const acmi=(name:string)=>`FileType=text/acmi/tacview\n#0\n1,T=1|2,Name=${name},Type=Sea\n`;
  await worker.onmessage({data:{type:'attach-tacview',file:new Blob([acmi('Manual')])}});
  downloaded(new Response(acmi('Native')));
  await launch;
  await worker.onmessage({data:{type:'seek',id:1,scene:0,time:0,source:'tacview'}});
  assert.deepEqual(messages.map(m=>m.type),['opened','attached-tacview','frame']);
  assert.equal(messages.at(-1)?.rows[0].label,'Manual');
});

test('replay worker answers overlapping seeks while sharing the snapshot Range read',{timeout:5000},async t=>{
  const rows=[
    {event:'companion_session',title:'Range check',control_role:'player',simulation_s:10},
    {scene_generation:1,snapshot_sequence:1,simulation_s:10,own_units:[{actor_id:'actor-1',kind:1,identity:{display_name:'USS Range'},position:{latitude_deg:35,longitude_deg:15}}],contacts:[]},
    {event:'agent_reply',thread:'Theater',simulation_s:12,text:'Holding course.'},
    {scene_generation:1,snapshot_sequence:2,simulation_s:20,own_units:[],contacts:[],battlefield_events:[{kind:'own_unit_destroyed',actor_id:'actor-1',simulation_s:18}]},
  ];
  const bytes=Buffer.from(rows.map(r=>JSON.stringify(r)+'\n').join(''),'utf8');
  const rangeRequests:string[]=[];
  const tag='"fixture-version"';
  let blobCalled=false;
  const messages:Row[]=[];
  const worker={
    onmessage:(_: {data:Row})=>Promise.resolve(),
    postMessage(message:Row){messages.push(message);},
  };
  const self=Object.getOwnPropertyDescriptor(globalThis,'self');
  Object.defineProperty(globalThis,'self',{value:worker,configurable:true});
  t.after(()=>{if(self)Object.defineProperty(globalThis,'self',self);else Reflect.deleteProperty(globalThis,'self');});
  t.mock.method(globalThis,'fetch',(path:string,init?:RequestInit)=>{
    if(path.endsWith('/tacview'))return Promise.resolve(new Response(null,{status:404}));
    assert.equal(path,'/api/matches/range-capture');
    const range=(init?.headers as Record<string,string>|undefined)?.Range;
    if(range){
      assert.equal((init?.headers as Record<string,string>)['If-Match'],tag);
      rangeRequests.push(range);
      const m=/^bytes=(\d+)-(\d+)$/.exec(range)!;
      const slice=bytes.subarray(Number(m[1]),Number(m[2])+1);
      return Promise.resolve(new Response(slice,{status:206,headers:{'Content-Type':'application/x-ndjson','Accept-Ranges':'bytes'}}));
    }
    const res=new Response(bytes,{status:200,headers:{'Content-Type':'application/x-ndjson','Accept-Ranges':'bytes','ETag':tag}});
    res.blob=()=>{blobCalled=true;throw Error('Expected streaming read instead of r.blob()');};
    return Promise.resolve(res);
  });
  await import(new URL('../web/replay.worker.ts?range-test',import.meta.url).href);
  await worker.onmessage({data:{type:'open',capture:'range-capture',tacviewCaptures:['range-capture']}});
  assert.equal(blobCalled,false,'Accept-Ranges response must stream directly into indexTrace');
  const opened=messages.find(m=>m.type==='opened')!;
  assert.equal(opened.snapshotCount,2);assert.equal(opened.marks.length,2);

  await Promise.all([worker.onmessage({data:{type:'seek',id:1,scene:1,time:10,source:'snapshot',object:''}}),
    worker.onmessage({data:{type:'seek',id:2,scene:1,time:10.25,source:'snapshot',object:''}})]);
  assert.deepEqual(messages.filter(m=>m.type==='frame').map(m=>m.id),[1,2]);
  assert.equal(rangeRequests.length,1);

  // Selecting an object reuses the snapshot without another Range fetch.
  await worker.onmessage({data:{type:'seek',id:3,scene:1,time:10.25,source:'snapshot',object:'actor-1'}});
  assert.equal(messages.at(-1)?.inspection?.kind,'unit');
  assert.equal(rangeRequests.length,1);

  // Crossing a loss timestamp updates the map even while displaying the same snapshot.
  await worker.onmessage({data:{type:'seek',id:4,scene:1,time:18,source:'snapshot',object:'actor-1'}});
  assert.equal(messages.at(-1)?.rows[0].kind,'Destroyed');

  // Inspecting a transcript mark fetches its exact byte slice via Range.
  const replyMark=opened.marks.find((m:Row)=>m.kind==='agent_reply')!;
  await worker.onmessage({data:{type:'detail',mark:replyMark}});
  const detail=messages.find(m=>m.type==='detail')!;
  assert.equal(detail.row.text,'Holding course.');
  assert.equal(rangeRequests.length,2);
});

test('cleanupFinishedMatch removes transient SQLite files and empty pending dirs while keeping traces and unsettled orders',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-cleanup-match-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const clean='00000000-0000-0000-0000-000000000011',busy='00000000-0000-0000-0000-000000000012';
  await Promise.all([
    writeFile(join(dir,clean+'.jsonl'),'{}'),writeFile(join(dir,clean+'.mission'),clean),
    writeFile(join(dir,clean+'.sqlite'),'db'),writeFile(join(dir,clean+'.sqlite-wal'),'wal'),writeFile(join(dir,clean+'.sqlite-shm'),'shm'),
    writeFile(join(dir,clean+'.profiles.json'),'{}'),writeFile(join(dir,clean+'.opening'),'brief'),
    mkdir(join(dir,clean+'.pending')),
    writeFile(join(dir,busy+'.sqlite'),'db'),
    mkdir(join(dir,busy+'.pending')).then(()=>writeFile(join(dir,busy+'.pending','order'),'{}')),
  ]);
  await cleanupFinishedMatch(dir,clean);
  await cleanupFinishedMatch(dir,busy);
  assert.deepEqual((await readdir(dir)).sort(),[clean+'.jsonl',clean+'.mission',busy+'.pending']);
});

test('legacy snapshot replays calibrate LCC Unity yaw to true heading for units, missiles and relative waypoints while preserving true-frame recordings',async()=>{
  const shipOrigin:Coord=[35.4,35.08],missileOrigin:Coord=[35.41,35.15];
  const makeRows=(nativeSettings?:Row[])=>[
    {event:'companion_session',title:"Don't Mess With Texas",control_role:'player',simulation_s:0,...(nativeSettings?{native_settings:nativeSettings}:{})},
    ...Array.from({length:8},(_,i)=>{
      const [sLon,sLat]=destinationCoord(shipOrigin,0,i*0.03);
      const [mLon,mLat]=destinationCoord(missileOrigin,23,i*0.15);
      return {
        scene_generation:1,snapshot_sequence:i+1,simulation_s:i*2,
        own_units:[{
          actor_id:'ship-1',kind:1,speed_knots:20,position:{latitude_deg:sLat,longitude_deg:sLon},
          tactical_state:{heading_deg:323.3},
          native_route:[{relative:{reference_actor_id:'ship-1',bearing_deg:90,distance_nmi:1,rotate_with_reference:true,hold_station:false}}],
        }],
        own_weapons_in_flight:[{
          shot_id:'shot-1',launcher_id:'ship-1',name:'RGM-84C',weapon_domain:'missile',speed_knots:540,
          position:{latitude_deg:mLat,longitude_deg:mLon},heading_deg:346.3,
        }],
        contacts:[],
      };
    }),
  ];

  // Legacy recording without heading_frame: true-v1 calibrates the +36.7° LCC offset.
  const legacyBlob=new Blob(makeRows().map(r=>JSON.stringify(r)+'\n'));
  const legacyTrace=await indexTrace(legacyBlob);
  const correction=legacyTrace.headingCorrections?.[1];
  assert.ok(correction,'legacy trace should calibrate LCC grid convergence');
  assert.ok(Math.abs(correction.offsetDeg-36.7)<1,`expected ~+36.7° offset, got ${correction.offsetDeg}`);
  const firstRow=await original(legacyBlob,legacyTrace.snapshots[0]);
  const legacyPlots=snapshotPlot(firstRow,legacyTrace.snapshots[0].motions,'player',undefined,correction);
  const ship=legacyPlots.find(p=>p.id==='ship-1')!,missile=legacyPlots.find(p=>p.id==='shot-1')!;
  const shipErr=Math.abs(((ship.heading!-0+540)%360)-180);
  const missileErr=Math.abs(((missile.heading!-23+540)%360)-180);
  assert.ok(shipErr<1,`expected corrected ship heading ~0°, got ${ship.heading}`);
  assert.ok(missileErr<1,`expected corrected missile heading ~23°, got ${missile.heading}`);
  // Relative waypoint 90° off ship heading (0° true -> due east 090°) should project east, not northeast.
  const expectedWp=destinationCoord(shipOrigin,90,1);
  assert.ok(Math.abs(ship.waypoints![0].position[0]-expectedWp[0])<0.002);
  assert.ok(Math.abs(ship.waypoints![0].position[1]-expectedWp[1])<0.002);

  // New recording advertising heading_frame: true-v1 must never apply legacy correction.
  const modernBlob=new Blob(makeRows([{code:'heading_frame',known:true,value:'true-v1'}]).map(r=>JSON.stringify(r)+'\n'));
  const modernTrace=await indexTrace(modernBlob);
  assert.equal(modernTrace.headingCorrections,undefined);
});

test('legacy snapshot replay fits linear LCC convergence across wide longitude spans',async()=>{
  const trueCourse=45,slope=0.65,centerLon=168;
  const rows:Row[]=[{event:'companion_session',title:'Wide LCC',control_role:'player',simulation_s:0}];
  let seq=0;
  for(const lon of [162,165,168,171,174]){
    const convergence=(lon-centerLon)*slope;
    const rawYaw=((trueCourse-convergence)%360+360)%360;
    for(let step=0;step<3;step++){
      const [pLon,pLat]=destinationCoord([lon,42],trueCourse,step*0.05);
      rows.push({
        scene_generation:1,snapshot_sequence:++seq,simulation_s:seq*2,
        own_units:[{actor_id:`ship-${lon}`,kind:1,speed_knots:25,position:{latitude_deg:pLat,longitude_deg:pLon},tactical_state:{heading_deg:rawYaw}}],
        contacts:[],
      });
    }
  }
  const blob=new Blob(rows.map(r=>JSON.stringify(r)+'\n'));
  const trace=await indexTrace(blob);
  const correction=trace.headingCorrections?.[1];
  assert.ok(correction);
  assert.ok(Math.abs(correction.slopePerLonDeg-slope)<0.08,`expected slope ~${slope}, got ${correction.slopePerLonDeg}`);
  const westPlot=snapshotPlot(await original(blob,trace.snapshots[0]),undefined,'player',undefined,correction)[0];
  const eastPlot=snapshotPlot(await original(blob,trace.snapshots.at(-1)!),undefined,'player',undefined,correction)[0];
  assert.ok(Math.abs(((westPlot.heading!-trueCourse+540)%360)-180)<1);
  assert.ok(Math.abs(((eastPlot.heading!-trueCourse+540)%360)-180)<1);
});

test('Sea Power Tacview replays calibrate LCC yaw while preserving standard Tacview headings',async()=>{
  const origin:Coord=[35.4,35.08];
  const frames=Array.from({length:8},(_,i)=>{
    const [lon,lat]=destinationCoord(origin,0,i*0.03);
    const props=i===0?',Color=Blue,Type=Sea+Watercraft+Warship,CallSign=Texas CGN-39':'';
    return `#${i*2}\n3,T=${lon.toFixed(6)}|${lat.toFixed(6)}|0|0|0|323.3${props}\n`;
  }).join('');
  const sp=await readAcmi(new Blob([`FileType=text/acmi/tacview\n0,DataSource=Sea Power v0.9.3\n${frames}`]));
  assert.ok(sp.headingCorrection,'Sea Power Tacview should calibrate LCC yaw');
  const t0=acmiPlot(sp,0)[0];
  assert.ok(Math.abs(((t0.heading!-0+540)%360)-180)<1,`expected calibrated t=0 heading ~0°, got ${t0.heading}`);
  // Standard (non-Sea-Power) Tacview must leave recorded heading verbatim.
  const generic=await readAcmi(new Blob([`FileType=text/acmi/tacview\n${frames}`]));
  assert.equal(generic.headingCorrection,undefined);
  assert.ok(Math.abs(acmiPlot(generic,0)[0].heading!-323.3)<1e-9);
});
