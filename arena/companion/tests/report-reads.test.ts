import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createModels} from '@earendil-works/pi-ai/models';
import {fauxProvider,fauxAssistantMessage,fauxToolCall} from '@earendil-works/pi-ai/providers/faux';
import {openTheater,type ChatLine} from '../host/theater.ts';
import {LiveSession} from '../host/live.ts';
import {defaults} from './fixture-settings.ts';
import type {Row} from '../shared/replay.ts';

test('direct and nested scoped reads survive a large side picture; only a complete pinned read commits its cursor',{timeout:10_000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-report-pages-'));await mkdir(join(dir,'matches'));const live=new LiveSession(dir,dir);
  const fallback=[{latitude_deg:3,longitude_deg:5}];
  const small=[{actor_id:'A',kind:2,identity:{display_name:'Survey'},tactical_state:{height_m:-100,waypoints:fallback},
    waypoint_queue:[{leg_id:'leg-2',kind:'relative'}]}];
  const lastName='Néréide 🧭',longText='測量🧭'.repeat(5100);
  const lastUnit={actor_id:'unit-33',kind:3,identity:{display_name:lastName},tactical_state:{height_m:300,waypoints:[{latitude_deg:3,longitude_deg:4}]},
    waypoint_queue:[{leg_id:'leg-1',kind:'navigate',point:{latitude_deg:3,longitude_deg:4}}]};
  const large=[...small,...Array.from({length:33},(_,i)=>({actor_id:`unit-${i}`,identity:{display_name:'測量🧭'.repeat(160)}})),lastUnit];
  const frame=(seq:number,big=false)=>{live.snapshot={session_id:'report-link',simulation_s:seq,snapshot_sequence:seq,scene_generation:1,execution_profile_id:'same',simulation_rate:1,own_units:big?large:small,contacts:[],
    ...(big?{mission_reports:[{kind:'message',text_chunks:[longText]}]}:{})};};
  live.state={phase:'live',title:'Fixture',briefing:'',description:'',session:'report-fixture'};live.playEnabled=true;frame(1);
  const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(s=>({id:s.model}))});models.setProvider(fake.provider);
  const action=(tool:string,args:Row={})=>fauxAssistantMessage(fauxToolCall(tool,args),{stopReason:'toolUse'});
  const checks:unknown[]=[],scope={actor_ids:['unit-33','missing'],section:'movement'};let nested='';
  const joined:Row={},delta:Row={};let wholeUnitSeen=false,appendSeen=false;
  function applyEntries(report:Row,entries:Row[]){
    for(const entry of entries){
      const {path,value,append_text}=entry;
      assert.ok(Array.isArray(path)&&path.length>0);
      let target=report;
      for(let i=0;i<path.length-1;i++)target=target[path[i]]??=(typeof path[i+1]==='number'?[]:{});
      const key=path.at(-1);
      if(append_text){assert.equal(typeof target[key],'string');target[key]+=value;appendSeen=true;}
      else target[key]=value;
      if(path[0]==='own_units'&&path[1]===34&&path.length===2&&value.name===lastName)wholeUnitSeen=true;
    }
  }
  fake.setResponses(Array.from({length:65},()=>context=>{
    try{
      const input=String(context.messages.findLast(m=>m.role==='user')?.content);
      const m=context.messages.findLast(m=>m.role!=='system');const tool=m?.role==='toolResult'?m:undefined;
      const txt=tool?.content.flatMap(b=>b.type==='text'?[b.text]:[]).join('')??'';
      if(input==='Nested lookup'){
        if(!tool)return action('codemode',{code:`const r=JSON.parse(await tools.read_report(${JSON.stringify(scope)}));return r.own_units[0].name;`});
        assert.equal(tool.isError,false);nested=txt;return fauxAssistantMessage('Lookup complete.');
      }
      if(input.startsWith('{"job_id"'))return fauxAssistantMessage('Worker done.');
      if(input==='Delegate')return tool?fauxAssistantMessage('Delegated.'):action('delegate_analysis',{question:'Nested lookup'});
       if(!tool)return input==='Delta'?action('read_changes',{since:1}):input==='Scoped'?action('read_report',{...scope,actor_ids:[...scope.actor_ids,'A']}):input==='Last delta'?action('read_changes',{since:4}):
         input==='Paged delta'?action('read_changes',{since:6}):action('read_report');
      const value=JSON.parse(txt);assert.ok(Buffer.byteLength(txt)<=48*1024);
      if(input==='Incomplete'){assert.equal(value.status,'report_page');assert.ok(value.next_page);}
       if(input==='Scoped'){
         const [submarine,aircraft]=value.own_units;
         assert.equal(aircraft.name,lastName);assert.deepEqual(value.unavailable_actor_ids,['missing']);assert.equal(value.snapshot_sequence,2);
         assert.equal(aircraft.observed_altitude_ft,984.3);assert.equal(aircraft.queued_waypoints,null);
         assert.deepEqual(aircraft.waypoint_queue,lastUnit.waypoint_queue);
         assert.equal(submarine.observed_depth_ft,328.1);assert.deepEqual(submarine.queued_waypoints,fallback);
       }
      if(input==='Delta')assert.equal(value.battlefield_delta.base_snapshot_sequence,1);
      if(input==='Complete'){
         assert.equal(value.snapshot_sequence,4);assert.equal(value.status,'report_page');applyEntries(joined,value.entries);
         frame(5,true);if(value.next_page){assert.match(value.next_page,/^page-\d+$/);return action('read_report',{page_token:value.next_page});}
         assert.equal(joined.own_units.at(-1).name,lastName);assert.equal(joined.mission_reports[0].text,longText);
       }
       if(input==='Last delta'){assert.equal(value.battlefield_delta.base_snapshot_sequence,4);assert.deepEqual(value.battlefield_delta.state_changes,{});}
       if(input==='Paged delta'){
         assert.equal(value.snapshot_sequence,7);assert.equal(value.base_snapshot_sequence,6);
         assert.equal(value.status,'report_page');applyEntries(delta,value.entries);
         if(value.next_page)return action('read_report',{page_token:value.next_page});
         assert.equal(delta.battlefield_delta.base_snapshot_sequence,6);
         assert.equal(delta.battlefield_delta.state_changes.patch.units.set['unit-33'].name,lastName);
         assert.equal(delta.battlefield_delta.state_changes.set.mission_reports[0].text,longText);
       }
    }catch(error){checks.push(error);}
    return fauxAssistantMessage('Done.');
  }));
  const theater=await openTheater(live,dir,models,defaults,'report-fixture');
  function answer(text:string){return new Promise<void>(ok=>{const listen=(l:ChatLine)=>{if(l.text===text&&l.event==='agent_reply'){live.off('chat',listen);ok();}};live.on('chat',listen);});}
  async function exchange(text:string){const done=answer('Done.');await theater.send(text,text);await done;}
  try{
    await exchange('Small');frame(2,true);await exchange('Incomplete');await exchange('Scoped');
    const worker=answer('Worker done.');await theater.send('Delegate','delegate');await worker;
    frame(3);await exchange('Delta');frame(4,true);await exchange('Complete');await exchange('Last delta');
     frame(6);await exchange('New base');frame(7,true);await exchange('Paged delta');
     assert.deepEqual(checks,[]);assert.ok(nested.includes(lastName));assert.ok(wholeUnitSeen&&appendSeen);
  }finally{await theater.close();live.close();await rm(dir,{recursive:true,force:true});}
});

test('scopedReport with section deck omits units without a flight deck unless explicitly requested',async()=>{
  const {scopedReport}=await import('../host/report-reads.ts');
  const report={snapshot_sequence:5,simulation_s:60,simulation_rate:1,own_units:[
    {id:'cv-1',name:'Carrier',commander:'Theater',flight_deck:{deck_kind:'carrier'}},
    {id:'dd-1',name:'Escort',commander:'Theater'},
  ]};
  const allDecks=scopedReport(report,undefined,'deck');
  assert.deepEqual(allDecks.own_units.map((u:Row)=>u.id),['cv-1']);
  const explicit=scopedReport(report,['dd-1'],'deck');
  assert.deepEqual(explicit.own_units,[{id:'dd-1',name:'Escort',commander:'Theater',flight_deck:null}]);
  assert.deepEqual(explicit.unavailable_actor_ids,[]);
});

test('read_report poll guard blocks same-snapshot repeats and runaway polling streaks within a turn',{timeout:10000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-poll-guard-'));await mkdir(join(dir,'matches'));
  const live=new LiveSession(dir,dir);live.state={phase:'live',title:'Poll guard',briefing:'',description:'',session:'poll-fixture'};
  live.playEnabled=true;
  const frame=(seq:number)=>{
    live.snapshot={session_id:'poll-link',scene_generation:1,execution_profile_id:'p',snapshot_sequence:seq,simulation_s:seq*5,simulation_rate:1,
      contacts:[],own_units:[{actor_id:'ship-1',kind:1,position:{latitude_deg:34.123456,longitude_deg:18.987654},speed_knots:19.784,tactical_state:{heading_deg:270.94}}]};
  };frame(1);
  const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(s=>({id:s.model,reasoning:true}))});models.setProvider(fake.provider);
  const results:Row[]=[];let step=0;
  fake.setResponses(Array.from({length:8},()=>async context=>{
    const last=context.messages.at(-1);
    if(last?.role==='toolResult'){const txt=last.content.find(b=>b.type==='text');if(txt)results.push(JSON.parse(txt.text));}
    switch(step++){
      case 0:return fauxAssistantMessage(fauxToolCall('read_report',{section:'summary'}),{stopReason:'toolUse'});
      // Same snapshot repeat -> blocked immediately.
      case 1:return fauxAssistantMessage(fauxToolCall('read_report',{section:'summary'}),{stopReason:'toolUse'});
      // Advance snapshot: 2nd and 3rd reads succeed; 4th identical read without action -> blocked.
      case 2:frame(2);return fauxAssistantMessage(fauxToolCall('read_report',{section:'summary'}),{stopReason:'toolUse'});
      case 3:frame(3);return fauxAssistantMessage(fauxToolCall('read_report',{section:'summary'}),{stopReason:'toolUse'});
      case 4:frame(4);return fauxAssistantMessage(fauxToolCall('read_report',{section:'summary'}),{stopReason:'toolUse'});
      default:return fauxAssistantMessage('Ending turn.');
    }
  }));
  const theater=await openTheater(live,dir,models,defaults,'poll-fixture');
  const done=new Promise<void>(ok=>{const listen=(l:ChatLine)=>{if(l.event==='agent_reply'){live.off('chat',listen);ok();}};live.on('chat',listen);});
  try{
    await theater.send('Check status.','poll-1');await done;
    assert.equal(results.length,5);
    assert.equal(results[0].snapshot_sequence,1);assert.equal(results[0].status,undefined);
    assert.equal(results[1].status,'already_current');
    assert.equal(results[2].snapshot_sequence,2);assert.equal(results[2].status,undefined);
    assert.equal(results[3].snapshot_sequence,3);assert.equal(results[3].status,undefined);
    assert.equal(results[4].status,'already_current');
    assert.equal(results[4].snapshot_sequence,4);
  }finally{await theater.close();live.close();await rm(dir,{recursive:true,force:true});}
});

test('ReportReads issues short sequential page tokens and duplicate auxiliary lookups are guarded on the same snapshot',{timeout:10000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-aux-guard-'));await mkdir(join(dir,'matches'));
  const live=new LiveSession(dir,dir);live.state={phase:'live',title:'Aux guard',briefing:'',description:'',session:'aux-guard'};live.playEnabled=true;
  live.snapshot={session_id:'aux-link',scene_generation:1,execution_profile_id:'p',snapshot_sequence:1,simulation_s:5,simulation_rate:1,
    contacts:[{track_id:'track-1',affiliation:3,location_kind:1,position_estimate:{latitude_deg:32,longitude_deg:18},age_sim_s:1}],
    own_units:[{actor_id:'air-1',kind:3,tactical_state:{fuel_range:{basis:'remaining_range',estimate_nmi:120,command_mach:0.8}}}]};
  const models=createModels(),fake=fauxProvider({models:[{id:defaults.theater.model,reasoning:true}]});models.setProvider(fake.provider);
  const results:Row[]=[];let step=0;
  fake.setResponses(Array.from({length:6},()=>async context=>{
    const last=context.messages.at(-1);
    if(last?.role==='toolResult'){const txt=last.content.find(b=>b.type==='text');if(txt)results.push(JSON.parse(txt.text));}
    switch(step++){
      case 0:return fauxAssistantMessage(fauxToolCall('contact_info',{track_id:'track-1'}),{stopReason:'toolUse'});
      case 1:return fauxAssistantMessage(fauxToolCall('contact_info',{track_id:'track-1'}),{stopReason:'toolUse'});
      case 2:return fauxAssistantMessage(fauxToolCall('read_fuel_range',{actor_ids:['air-1']}),{stopReason:'toolUse'});
      case 3:return fauxAssistantMessage(fauxToolCall('read_fuel_range',{actor_ids:['air-1']}),{stopReason:'toolUse'});
      default:return fauxAssistantMessage('Done.');
    }
  }));
  const theater=await openTheater(live,dir,models,defaults,'aux-guard');
  const done=new Promise<void>(ok=>{const listen=(l:ChatLine)=>{if(l.event==='agent_reply'){live.off('chat',listen);ok();}};live.on('chat',listen);});
  try{
    await theater.send('Check track and fuel.','aux-1');await done;
    assert.equal(results[0].status,'ok');assert.equal(results[1].status,'already_current');
    assert.equal(results[2].results[0].status,'ok');assert.equal(results[3].status,'already_current');
  }finally{await theater.close();live.close();await rm(dir,{recursive:true,force:true});}
});
