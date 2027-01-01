import test from 'node:test';import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp,mkdir,rm,writeFile} from 'node:fs/promises';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {createModels} from '@earendil-works/pi-ai/models';import {fauxProvider,fauxAssistantMessage,fauxText,fauxToolCall} from '@earendil-works/pi-ai/providers/faux';
import {effectiveCompactionSlots,openTheater,roleAgent,workingCompaction,type ChatLine} from '../host/theater.ts';import {LiveSession} from '../host/live.ts';import {MissionEvents} from '../host/mission-events.ts';import {chatMessage} from '../shared/chat.ts';import {defaults} from './fixture-settings.ts';
import {updateChat} from '../shared/chat.ts';
import type {Row} from '../shared/replay.ts';
import {connectFixtureOffer,fixtureBridge,fixtureReady,fixtureRendezvous} from './fixture-bridge.ts';

test('both Theaters can use identical actor handles without sharing orders, reports or memory',{timeout:8000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-two-theaters-'));await mkdir(join(dir,'matches'));
  const blue=new LiveSession(dir,dir),red=new LiveSession(dir,dir,()=>blue.presentationDirectory);
  const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(s=>({id:s.model,reasoning:true}))});models.setProvider(fake.provider);
  const calls:string[]=[];
  fake.setResponses(Array.from({length:8},()=>context=>{
    calls.push(JSON.stringify(context.messages.filter(m=>m.role==='system')));
    return context.messages.at(-1)?.role==='user' ? fauxAssistantMessage(fauxToolCall('read_report',{}),{stopReason:'toolUse'}) : fauxAssistantMessage('Done');
  }));
  const configure=(live:LiveSession,label:string)=>{
    live.state={phase:'live',title:label,briefing:`${label} opening`,description:'',session:label};live.playEnabled=true;
    live.snapshot={session_id:`${label}-wire`,simulation_s:12,simulation_rate:1,snapshot_sequence:12,contacts:[],own_units:[{actor_id:'A',identity:{display_name:`${label} ship`}}]};
  };
  configure(blue,'Blue');configure(red,'Red');
  const a=await openTheater(blue,dir,models,defaults,'Blue'),b=await openTheater(red,dir,models,defaults,'Red');
  try{
    const review=async(live:LiveSession,agent:typeof a,label:string)=>{
      const done=new Promise<void>(resolve=>{const listening=(line:ChatLine)=>{if(line.event==='agent_reply'){live.off('chat',listening);resolve();}};live.on('chat',listening);});
      await agent.send(`Inspect ${label}`,`operator-${label}`);await done;
      assert.equal(live.chat.find(l=>l.text==='read_report')?.data?.result.own_units[0].name,`${label} ship`);
      assert.equal(live.chat.filter(l=>l.event==='agent_reply').length,1);
    };
    await Promise.all([review(blue,a,'Blue'),review(red,b,'Red')]);
    assert.ok(calls.some(s=>s.includes('Blue opening')&&!s.includes('Red opening')&&s.includes('Play the player side')));
    assert.ok(calls.some(s=>s.includes('Red opening')&&!s.includes('Blue opening')&&s.includes('Play the opposing side')));
    red.playEnabled=false;assert.equal(blue.playEnabled,true);
  }finally{await Promise.all([a.close(),b.close()]);await Promise.all([blue.close(),red.close()]);await rm(dir,{recursive:true,force:true});}
});

test('a delegated Pi group inherits a native route and sees all units without gaining authority over them',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-theater-')),session='authored';await mkdir(join(dir,'matches'));
  const live=new LiveSession(dir,dir);live.state={phase:'live',title:'Fixture',briefing:'Survey briefing: North pier.',description:'',session};
  const point={latitude_deg:50,longitude_deg:5},stock={latitude_deg:49,longitude_deg:6};
  const fuelRange={basis:'recovery_margin',estimate_nmi:-3.1,command_mach:.52};
  const nativeRoute=[{point}];
  live.snapshot={session_id:'wire-current',simulation_s:12,simulation_rate:1,snapshot_sequence:12,contacts:[],mission_briefing:{initial_orders_chunks:['Record the water level.']},own_units:[
    {actor_id:'A',kind:1,position:stock,speed:{availability:2},platform_controls:{waypoints:[stock]},native_route:nativeRoute,owned_tasks:[{kind:1,task_id:'route-1'}]},
    {actor_id:'B',kind:3,tactical_state:{height_m:1000,fuel_remaining_pct:34.5,fuel_range:fuelRange}},
    {actor_id:'C',kind:4,tactical_state:{fuel_range:{basis:'unlimited'}}},
  ]};
  live.playEnabled=true;
  const writes:string[]=[];live.setUnitSpeed=async(_,actor)=>{writes.push(actor);return {stage:8};};live.issueMovement=async()=>{writes.push('route-order');return {stage:8};};
  const models=createModels(),faux=fauxProvider({models:[defaults.theater,defaults.fleet].map(s=>({id:s.model,reasoning:true}))});models.setProvider(faux.provider);
  const calls=(name:string,args:Parameters<typeof fauxToolCall>[1])=>fauxAssistantMessage(fauxToolCall(name,args),{stopReason:'toolUse'});
  const unit={actor_id:'A'};
  const speed=(speed_knots:number,address=unit)=>calls('act',{...address,action:{op:'set_unit_speed',speed_knots}});
  const roleInputs=new Map<string,string>();
  const taskActResults:string[]=[];
  let step=0,parent=0;faux.setResponses(Array.from({length:16},()=> (context,_,__,model)=>{
    roleInputs.set(model.id,JSON.stringify(context.messages.filter(m=>m.role==='system')));
    if(model.id===defaults.theater.model)switch(parent++){
       case 0:return calls('assign_task_group',{name:'Survey',actors:['A'],order:'Check own speed'});
       case 1:return calls('assign_task_group',{name:'Survey',actors:['A'],order:'Check own speed'});
       case 2:return speed(11);
      default:return fauxAssistantMessage('Assignment issued');
    }
    const last=context.messages.at(-1);
    if(last?.role==='toolResult'&&last.toolName==='act'){
      taskActResults.push(last.isError?last.content.flatMap(block=>block.type==='text'?[block.text]:[]).join('\n'):'accepted');
    }
    switch(step++){
      case 0:return calls('read_report',{});
       case 1:return calls('read_fuel_range',{actor_ids:['missing','B','C','A']});
       case 2:return calls('read_report',{actor_ids:['B','C'],section:'summary'});
       case 3:return speed(7,{actor_id:'B'});
       case 4:return calls('act',{...unit,link_id:'wire-old',action:{op:'set_unit_speed',speed_knots:9}});
       case 5:return calls('act',{...unit,action:{op:'set_unit_speed',actor_id:'B',speed_knots:7}});
       case 6:return calls('act',{actor_id:'A',action:{op:'set_unit_speed',link_id:'wire-current',speed_knots:7}});
       case 7:return speed(9);
       // Only the top-level address is valid.
       case 8:return calls('act',{action:{...unit,op:'set_unit_speed',speed_knots:10}});
      default:return fauxAssistantMessage('Finished');
    }
  }));
  const original=await openTheater(live,dir,models,defaults,session);await original.close();
  live.state.briefing='A later preview.';live.snapshot.mission_briefing={initial_orders_chunks:['Changed preview.']};
  const theater=await openTheater(live,dir,models,defaults,session);try{
    const report=new Promise<void>((ok,fail)=>{const timeout=setTimeout(()=>fail(Error('Missing commander answer')),5000),replies=new Set<string>();live.on('chat',(line:ChatLine)=>{if(line.event==='agent_reply')replies.add(line.thread);if(replies.has('Theater')&&replies.has('Survey')){clearTimeout(timeout);ok();}});});
    await theater.send('Delegate inspection.','fixture-start');await report;
    assert.equal(roleInputs.size,2);for(const instructions of roleInputs.values()){
      assert.ok(instructions.includes('Survey briefing: North pier.')&&instructions.includes('Record the water level.'));
      assert.ok(!instructions.includes('A later preview.')&&!instructions.includes('Changed preview.'));
      assert.match(instructions,/Use delegate_analysis for route planning and timing estimates that benefit from calculation\./);
      assert.match(instructions,/Use contact_info when identification matters\./);
      assert.match(instructions,/clearly fast \(>500 kts\) alone or moving in formation at any speed/);
    }
    const theaterInstructions=roleInputs.get(defaults.theater.model)!,taskInstructions=roleInputs.get(defaults.fleet.model)!;
    assert.match(theaterInstructions,/Assign and release whole native formations/);
    assert.doesNotMatch(taskInstructions,/Assign and release whole native formations/);
    assert.match(taskInstructions,/Order close visual identification only when the risk is acceptable\. Otherwise rely on attack force's own sensors to identify and engage in the same run\./);
    assert.match(taskInstructions,/with plan\./);assert.match(taskInstructions,/Use act for immediate orders/);
    for(const instructions of roleInputs.values()){
      assert.match(instructions,/"name":"act"/);assert.match(instructions,/"name":"plan"/);
      assert.doesNotMatch(instructions,/"name":"(submit_waypoint_program|set_doctrine|set_unit_speed)"/);
    }
    assert.match(taskInstructions,/Use cease_fire \+ waypoints to force disengage but keep the unit ready for tasking\./);
    assert.match(taskInstructions,/Use return_to_base only when recovery is needed\./);
    assert.doesNotMatch(taskInstructions,/cannot accept a withdrawal waypoint, request return_to_base/);
    assert.doesNotMatch(theaterInstructions,/Use cease_fire \+ waypoints to force disengage/);
    assert.doesNotMatch(theaterInstructions,/prefer Weapons Free vs Air \(free_air\) where advertised/);
    assert.match(theaterInstructions,/You command every flight deck/);
    assert.match(theaterInstructions,/ASW helicopters fitted with surface-search radar can scout/);
    assert.match(theaterInstructions,/On observed takeoff, retain aircraft for shared coverage, or assign them to tasks/);
    assert.match(taskInstructions,/Theater commands every flight deck\. You may ask Theater for air support if needed/);
    assert.match(taskInstructions,/Use release_units to return units you no longer need to Theater/);
    assert.doesNotMatch(theaterInstructions,/Use release_units to return units/);
    assert.deepEqual(live.chat.filter(l=>l.text==='assign_task_group').map(l=>l.data?.changed),[true,false]);
    assert.equal(live.chat.filter(l=>l.thread==='Survey'&&l.event==='agent_prompt').length,1);
    const invalidShape=/Validation failed for tool "act"/;
    const expectedResults=[/different commander/,invalidShape,invalidShape,invalidShape,/^accepted$/,invalidShape];
    assert.equal(taskActResults.length,expectedResults.length);
    expectedResults.forEach((expected,i)=>assert.match(taskActResults[i],expected));
    assert.deepEqual(writes,['A']);
    assert.deepEqual(live.chat.filter(l=>l.text==='set_unit_speed').map(l=>l.data?.requested.speed_knots),[9]);
    const inspected=live.chat.find(x=>x.thread==='Survey'&&x.text==='read_report'),units=inspected?.data?.result.own_units;
     assert.deepEqual(units.map((u:{id:string;commander:string})=>[u.id,u.commander]),[['A','Survey'],['B','Theater'],['C','Theater']]);
     assert.deepEqual(units[0].queued_waypoints,[stock]);assert.deepEqual(units[0].native_route,nativeRoute);
    assert.ok(units[0].available_actions.includes('set_unit_speed'));
    const opening=JSON.parse(live.chat.find(x=>x.thread==='Survey'&&x.event==='agent_prompt')!.text).battlefield_baseline.state.units;
    assert.deepEqual(Object.keys(opening),['A','B','C']);assert.deepEqual(opening.A.native_route,nativeRoute);
    const summary=live.chat.filter(x=>x.thread==='Survey'&&x.text==='read_report')[1].data?.result.own_units;
    for(const [plane,helicopter] of [[opening.B,opening.C],units.slice(1),summary]){
      assert.equal(plane.fuel_remaining_pct,34.5);
      assert.equal(helicopter.fuel_remaining_pct,null);assert.equal(helicopter.fuel_unlimited,true);
      assert.equal('fuel_range' in plane||'fuel_range' in helicopter,false);
    }
    assert.equal(units[0].fuel_remaining_pct,undefined);
    const check=live.chat.find(x=>x.thread==='Survey'&&x.text==='read_fuel_range')?.data?.result;
    assert.deepEqual(JSON.parse(JSON.stringify(check)),{snapshot_sequence:12,observed_simulation_s:12,results:[
      {actor_id:'missing',status:'range_unavailable'},
      {actor_id:'B',status:'ok',estimate_nmi:-3.1,command_mach:.52,altitude_ft:3281},
      {actor_id:'C',status:'ok',estimate_nmi:'unlimited'},
      {actor_id:'A',status:'range_unavailable'},
    ]});
  }finally{await theater.close();live.close();await rm(dir,{recursive:true,force:true});}
});

test('roster handoffs and order revisions update independently; messages go through Theater',{timeout:10000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-assign-')),session='assignment-fixture';await mkdir(join(dir,'matches'));
  const live=new LiveSession(dir,dir);live.state={phase:'live',title:'Fixture',briefing:'',description:'',session};
  live.snapshot={session_id:'link',simulation_s:12,simulation_rate:1,snapshot_sequence:12,contacts:[],own_units:['A','B','C'].map(actor_id=>({actor_id}))};live.playEnabled=true;
  const ownership:Row[]=[];live.on('ownership',owners=>ownership.push(owners));
  const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(s=>({id:s.model,reasoning:true}))});models.setProvider(fake.provider);
  const commands=[
    fauxToolCall('assign_task_group',{name:'Survey',actors:['A','B'],order:'Survey the northern passage.'}),
    fauxToolCall('assign_task_group',{name:'Screen',actors:['C'],order:'Guard the convoy.'}),
    fauxToolCall('assign_task_group',{name:'Screen',actors:['C','B']}),
    fauxToolCall('assign_task_group',{name:'Screen',order:'Escort the convoy to port.'}),
    fauxToolCall('assign_task_group',{name:'New',actors:['A']}),
    fauxToolCall('read_report',{}),
    fauxToolCall('send_message',{to:'Survey',text:'Report your support needs.'}),
  ];
  let step=0,rejected=false,peerError='';fake.setResponses(Array.from({length:24},()=> (context,_,__,model)=>{
    const last=context.messages.at(-1);
    if(model.id===defaults.theater.model){
      if(last?.role==='user'&&step<commands.length)return fauxAssistantMessage(commands[step++],{stopReason:'toolUse'});
      if(step===5&&last?.role==='toolResult')rejected=last.isError;
    }else if(context.messages.findLast(m=>m.role==='user')?.content==='From Theater: Report your support needs.'){
      if(last?.role==='user')return fauxAssistantMessage(fauxToolCall('send_message',{to:'Screen',text:'Send cover.'}),{stopReason:'toolUse'});
      if(last?.role==='toolResult'&&last.isError){
        peerError=last.content.find(bit=>bit.type==='text')?.text??'';
        return fauxAssistantMessage(fauxToolCall('send_message',{text:'Request cover.'}),{stopReason:'toolUse'});
      }
    }
    return fauxAssistantMessage('Done.');
  }));
  const theater=await openTheater(live,dir,models,defaults,session);try{
    async function run(label:string,...threads:string[]){
      const expected=new Set(['Theater',...threads]);
      const settled=new Promise<void>((ok,fail)=>{
        const timer=setTimeout(()=>{live.off('chat',listen);fail(Error(`Missing replies: ${[...expected]}`));},3000);
        function listen(l:ChatLine){if(l.event==='agent_reply'&&expected.delete(l.thread)&&!expected.size){clearTimeout(timer);live.off('chat',listen);ok();}}
        live.on('chat',listen);
      });
      const start=live.chat.length;await theater.send(label,label);await settled;
      return Object.fromEntries(live.chat.slice(start).filter(l=>l.event==='agent_prompt'&&l.data?.sender==='Theater'&&l.text.startsWith('{'))
        .map(l=>[l.thread,JSON.parse(l.text).assignment]));
    }
    await run('Create Survey','Survey');await run('Create Screen','Screen');
    assert.deepEqual(await run('Transfer B','Survey','Screen'),{Survey:{name:'Survey',actors:['A']},Screen:{name:'Screen',actors:['C','B']}});
    for(const thread of ['Survey','Screen']){
      const updated=live.chat.findLast(l=>l.thread===thread&&l.event==='agent_prompt')!;
      const delta=updated.data?.battlefield_delta;
      assert.equal(delta?.state_changes.patch.units.patch.B.set.commander,'Screen',`${thread} gets the updated ownership on the same snapshot`);
    }
    assert.deepEqual(await run('Change objective','Screen'),{Screen:{name:'Screen',order:'Escort the convoy to port.'}});
    const revised=live.chat.findLast(l=>l.thread==='Screen'&&l.event==='agent_prompt')!.data?.battlefield_delta;
    assert.equal(revised?.state_changes.patch.assignments.patch.Screen.set.order,'Escort the convoy to port.');
    await run('Reject missing order');assert.equal(rejected,true);
    await run('Inspect assignments');
    assert.deepEqual(live.chat.find(l=>l.text==='read_report')?.data?.result.assignments,{
      Survey:{role:'fleet',actors:['A'],order:'Survey the northern passage.'},Screen:{role:'fleet',actors:['C','B'],order:'Escort the convoy to port.'},
    });
    await run('Check messaging','Survey');
    assert.match(peerError,/to: unknown field/);
    assert.deepEqual(live.chat.filter(l=>l.text==='send_message').map(l=>[l.thread,l.data?.to]),[['Theater','Survey'],['Survey','Theater']]);
    assert.ok(live.chat.some(l=>l.event==='agent_prompt'&&l.thread==='Theater'&&l.text==='From Survey: Request cover.'));
    assert.ok(!live.chat.some(l=>l.event==='agent_prompt'&&l.thread==='Screen'&&l.data?.sender==='Survey'));
    assert.deepEqual(ownership,[{},{A:'Survey',B:'Survey'},{A:'Survey',B:'Survey',C:'Screen'},{A:'Survey',C:'Screen',B:'Screen'}]);
  }finally{await theater.close();live.close();await rm(dir,{recursive:true,force:true});}
});

test('a formation over 64 units can be assigned and released intact',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-large-assignment-')),session='large-assignment';await mkdir(join(dir,'matches'));
  const live=new LiveSession(dir,dir);live.state={phase:'live',title:'Fixture',briefing:'',description:'',session};live.playEnabled=true;
  const formation=Array.from({length:96},(_,i)=>`actor-${i+1}`),last='actor-97';
  live.snapshot={session_id:'link',simulation_s:12,simulation_rate:1,snapshot_sequence:12,contacts:[],
    own_units:[...formation.map(actor_id=>({actor_id,tactical_state:{formation_id:'formation-1'}})),{actor_id:last}]};
  const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(s=>({id:s.model,reasoning:true}))});models.setProvider(fake.provider);
  let assigned=false,released=false;
  fake.setResponses(Array.from({length:12},()=> (context,_,__,model)=>{
    if(context.messages.at(-1)?.role==='user'){
      if(model.id===defaults.theater.model&&!assigned){assigned=true;return fauxAssistantMessage(fauxToolCall('assign_task_group',
        {name:'Survey',actors:[...formation,last],order:'Survey.'}),{stopReason:'toolUse'});}
      if(model.id===defaults.fleet.model&&!released){released=true;return fauxAssistantMessage(fauxToolCall('release_units',
        {actors:formation,handoff:'Returning the formation.'}),{stopReason:'toolUse'});}
    }
    return fauxAssistantMessage('Done.');
  }));
  const theater=await openTheater(live,dir,models,defaults,session);try{
    const deadline=AbortSignal.timeout(3500);
    const handoff=(async()=>{
      await once(live,'ownership',{signal:deadline});
      assert.equal(Object.keys(live.owners).length,97);
      await once(live,'ownership',{signal:deadline});
      assert.deepEqual(live.owners,{[last]:'Survey'});
    })();
    await theater.send('Assign the whole formation.','large-assignment');await handoff;
  }finally{await theater.close();live.close();await rm(dir,{recursive:true,force:true});}
});

test('Theater waits through the first 30 simulated seconds, retaining early events without a review backlog',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-clock-')),session='clock-fixture';await mkdir(join(dir,'matches'));
  const live=new LiveSession(dir,dir);live.state={phase:'live',title:'Clock fixture',description:'',briefing:'',session};
  const advance=(t:number,rate=1)=>{live.snapshot={simulation_s:t,simulation_rate:rate,snapshot_sequence:t,contacts:[],own_units:[],
    mission_reports:t>=20?[{kind:'message',text_chunks:['New orders.']}]:[]};live.emit('snapshot',live.snapshot);};advance(1);
  const models=createModels(),fake=fauxProvider({models:[{id:defaults.theater.model,reasoning:true}]});models.setProvider(fake.provider);
  let release!:()=>void,started!:()=>void;const hold=new Promise<void>(ok=>release=ok),first=new Promise<void>(ok=>started=ok);
  fake.setResponses([async()=>{started();await hold;return fauxAssistantMessage('First review complete');},fauxAssistantMessage('Second review complete')]);
  const nextReply=()=>new Promise<void>((ok,fail)=>{const timeout=setTimeout(()=>{live.off('chat',listener);fail(Error('No scheduled reply'));},4000);function listener(l:ChatLine){if(l.event==='agent_reply'){clearTimeout(timeout);live.off('chat',listener);ok();}}live.on('chat',listener);});
  let wall=0;const theater=await openTheater(live,dir,models,defaults,session,()=>wall);try{
    advance(10);live.playEnabled=true;advance(20);advance(29);advance(30,0);
    await new Promise<void>(ok=>setImmediate(ok));assert.equal(fake.state.callCount,0);assert.equal(live.chat.length,0);
    const r1=nextReply();advance(30,10);await first;advance(1813);release();await r1;
    for(const t of [1990,2100]){wall+=100;advance(t,30);await new Promise<void>(ok=>setImmediate(ok));}
    assert.equal(fake.state.callCount,1);
    const r2=nextReply();advance(2200,10);await r2;
    const prompts=live.chat.filter(l=>l.event==='agent_prompt');assert.deepEqual(prompts.map(p=>p.simulation_s),[30,2200]);assert.equal(fake.state.callCount,2);
    const opening=JSON.parse(prompts[0].text.split('\n')[1]);assert.equal(opening.battlefield_baseline.simulation_s,30);
    assert.deepEqual(opening.triggering_events.map((e:Row)=>[e.kind,e.simulation_s]),[['mission_report',20]]);
  }finally{release();await theater.close();live.close();await rm(dir,{recursive:true,force:true});}
});

test('opponent gets one urgent opening for unplotted missile, SAM, gunfire and torpedo warnings received while preparing orders',{timeout:10000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-opening-threats-')),parent=fixtureRendezvous(dir),offer=join(parent,'opponent'),ticket='c'.repeat(32);
  const live=new LiveSession(dir,dir,()=>parent,undefined,true);
  let bridge:Awaited<ReturnType<typeof connectFixtureOffer>>|undefined,theater:Awaited<ReturnType<typeof openTheater>>|undefined;
  t.after(async()=>{await theater?.close();await live.close();bridge?.socket.destroy();await rm(dir,{recursive:true,force:true});});
  await mkdir(offer,{recursive:true});await writeFile(join(parent,'preview'),'briefing\nFixture\n\n');await fixtureReady(offer,ticket);
  assert.equal(await live.scan(),true);
  bridge=await connectFixtureOffer(live,offer,ticket,{role:2,controlled_side_id:'opponent'});
  const frame=(t:number,battlefield_events:Row[])=>({session_id:'red-link',scene_generation:1,snapshot_sequence:t,execution_profile_id:'fixture-profile',
    simulation_s:t,simulation_rate:1,contacts:[],own_units:[{actor_id:'ship',kind:1},{actor_id:'plane',kind:3}],battlefield_events});
  await bridge.observation(frame(1,[{sequence:1,simulation_s:1,kind:'own_unit_missile_inbound',actor_id:'ship'}]));
  live.playEnabled=true;
  const warnings=['own_unit_missile_inbound','own_unit_sam_inbound','own_unit_under_fire','own_unit_torpedo_inbound'].map((kind,i)=>
    ({sequence:i+2,simulation_s:i+2,kind,actor_id:i===1?'plane':'ship'}));
  await bridge.observation(frame(6,[...warnings,{sequence:6,simulation_s:6,kind:'own_unit_under_fire',actor_id:'gone'}]));
  await bridge.observation(frame(7,[]));
  const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(s=>({id:s.model,reasoning:true}))});models.setProvider(fake.provider);
  fake.setResponses([fauxAssistantMessage('Defending.')]);
  theater=await openTheater(live,dir,models,defaults,live.state.session!,()=>0);
  while(!live.chat.some(l=>l.event==='agent_reply'))await once(live,'chat',{signal:t.signal});
  const prompt=live.chat.find(l=>l.event==='agent_prompt')!;
  assert.equal(prompt.data?.priority,'urgent');assert.deepEqual(prompt.data?.triggering_events,warnings);
  const packet=JSON.parse(prompt.text.split('\n')[1]);
  assert.equal(packet.scheduled_review_due,false);assert.equal(packet.event_context.contacts,undefined);
  assert.deepEqual(Object.keys(packet.event_context.units).sort(),['plane','ship']);
  await bridge.observation(frame(8,[]));await new Promise<void>(resolve=>setImmediate(resolve));
  assert.equal(live.chat.filter(l=>l.event==='agent_prompt').length,1);
});

test('Theater and task reviews follow separate match profile intervals',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-profile-clock-')),session='profile-clock';await mkdir(join(dir,'matches'));
  const live=new LiveSession(dir,dir);live.state={phase:'live',title:'Clock fixture',briefing:'',description:'',session};
  const advance=(t:number)=>{live.snapshot={session_id:'link',simulation_s:t,simulation_rate:1,snapshot_sequence:t,contacts:[],own_units:[{actor_id:'A'}]};live.emit('snapshot',live.snapshot);};advance(10);
  const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(s=>({id:s.model,reasoning:true}))});models.setProvider(fake.provider);
  let assigned=false;fake.setResponses(Array.from({length:6},()=>()=>{
    if(assigned)return fauxAssistantMessage('Review complete.');assigned=true;
    return fauxAssistantMessage(fauxToolCall('assign_task_group',{name:'Survey',actors:['A'],order:'Inspect current plan.'}),{stopReason:'toolUse'});
  }));
  const settings=structuredClone(defaults);settings.theater.reviewIntervalSeconds=45;settings.fleet.reviewIntervalSeconds=20;
  const nextReply=(thread:string)=>new Promise<void>((ok,fail)=>{
    const timer=setTimeout(()=>{live.off('chat',listen);fail(Error(`No reply from ${thread}`));},4000);
    function listen(l:ChatLine){if(l.thread===thread&&l.event==='agent_reply'){clearTimeout(timer);live.off('chat',listen);ok();}}live.on('chat',listen);
  });
  let wall=0;const theater=await openTheater(live,dir,models,settings,session,()=>wall);try{
    live.playEnabled=true;const opening=Promise.all([nextReply('Theater'),nextReply('Survey')]);advance(30);await opening;
    advance(130);await new Promise<void>(ok=>setImmediate(ok));
    assert.equal(live.chat.filter(l=>l.event==='agent_prompt').length,2);
    const firstTask=nextReply('Survey');wall=20;advance(150);await firstTask;
    const secondTheater=nextReply('Theater');wall=45;advance(275);await secondTheater;
    const secondTask=nextReply('Survey');wall=55;advance(290);await secondTask;
    assert.deepEqual(live.chat.filter(l=>l.event==='agent_prompt'&&l.data?.sender==='Review clock').map(l=>[l.thread,l.simulation_s,l.data?.review_interval_wall_s]),
      [['Theater',30,45],['Survey',150,20],['Theater',275,45],['Survey',290,20]]);
  }finally{await theater.close();live.close();await rm(dir,{recursive:true,force:true});}
});

test('a failed turn drains queued follow-ups and does not stall automatic reviews',{timeout:10000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-failed-run-')),session='failed-run';await mkdir(join(dir,'matches'));
  const live=new LiveSession(dir,dir);live.state={phase:'live',title:'Failure fixture',briefing:'',description:'',session};
  live.snapshot={session_id:'link',simulation_s:12,simulation_rate:1,snapshot_sequence:12,contacts:[],own_units:[]};
  live.playEnabled=true;
  const models=createModels(),fake=fauxProvider({models:[{id:defaults.theater.model,reasoning:true}]});models.setProvider(fake.provider);
  let release!:()=>void,markStarted!:()=>void;
  const hold=new Promise<void>(ok=>release=ok),started=new Promise<void>(ok=>markStarted=ok);
  fake.setResponses([
    async()=>{markStarted();await hold;return fauxAssistantMessage('',{stopReason:'error',errorMessage:'Invalid request (400)'});},
    ({messages})=>{assert.equal(messages.at(-1)?.content,'Queued follow-up');return fauxAssistantMessage('Follow-up answered.');},
    fauxAssistantMessage('Review answered.'),
  ]);
  const next=(event:ChatLine['event'])=>new Promise<ChatLine>((ok,fail)=>{
    const timeout=setTimeout(()=>{live.off('chat',listen);fail(Error(`Missing ${event}`));},3000);
    function listen(line:ChatLine){if(line.event===event){clearTimeout(timeout);live.off('chat',listen);ok(line);}}
    live.on('chat',listen);
  });
  const theater=await openTheater(live,dir,models,defaults,session,()=>0);try{
    const {submission:first}=await theater.send('First input','first');await started;
    const {submission:second}=await theater.send('Queued follow-up','follow-up',{mode:'queue'});
    assert.equal(live.chat.find(l=>l.data?.submission===second)?.data?.placement,'queued');
    const failed=next('agent_failure'),followUp=next('agent_reply');release();
    const failedLine=await failed;
    assert.equal(failedLine.data?.submission,first);
    assert.equal(failedLine.text,'Turn ended: model_error — Invalid request (400)');
    assert.equal(failedLine.data?.detail,'Invalid request (400)');
    assert.equal((await followUp).data?.submission,second);
    const review=next('agent_reply');live.snapshot={...live.snapshot,simulation_s:30,snapshot_sequence:30};live.emit('snapshot',live.snapshot);
    assert.equal((await review).text,'Review answered.');assert.equal(fake.state.callCount,3);
  }finally{release();await theater.close();live.close();await rm(dir,{recursive:true,force:true});}
});

test('all commander roles start background compaction at 80% of the model window',()=>{
  for(const [window,threshold,reserve,keepRecent] of [[1_050_000,840_000,16_384,32_000],[8192,6553,1024,2048]]){
    for(const role of ['theater','fleet','strike','submarine'] as const){
      assert.deepEqual(roleAgent(defaults,role,window,'').compaction,{
        backgroundTokens:window-reserve-threshold,reserveTokens:reserve,keepRecentTokens:keepRecent,
      });
    }
  }
  // Multi-slot/cloud endpoints follow the same 80% rule; 1-slot local servers serialize blocking compaction at 80% between turns.
  assert.deepEqual(workingCompaction(131_072,2),{reserveTokens:16_384,backgroundTokens:9_831,keepRecentTokens:32_000});
  assert.deepEqual(workingCompaction(131_072,1),{reserveTokens:26_215,backgroundTokens:0,keepRecentTokens:32_000});
  assert.deepEqual(workingCompaction(16_384,2),{reserveTokens:2_048,backgroundTokens:1_229,keepRecentTokens:4_096});
  // Single Commander slot budget overrides detected server slots only while Single Commander is enabled.
  assert.equal(effectiveCompactionSlots({...defaults,singleCommander:true,singleCommanderSlots:'single'},4),1);
  assert.equal(effectiveCompactionSlots({...defaults,singleCommander:true,singleCommanderSlots:'multi'},1),2);
  assert.equal(effectiveCompactionSlots({...defaults,singleCommander:true},1),1);
  assert.equal(effectiveCompactionSlots({...defaults,singleCommander:false,singleCommanderSlots:'single'},4),4);
  assert.deepEqual(roleAgent({...defaults,singleCommander:true,singleCommanderSlots:'single'},'theater',131_072,'',undefined).compaction,workingCompaction(131_072,1));
  assert.deepEqual(roleAgent({...defaults,singleCommander:true,singleCommanderSlots:'multi'},'theater',131_072,'',1).compaction,workingCompaction(131_072,2));
});

test('model default explicitly clears a previously saved reasoning effort',()=>{
  const settings={...defaults,theater:{...defaults.theater,effort:'default'}};
  assert.equal(roleAgent(settings,'theater',1_050_000,'').thinkingLevel,null);
});

test('after a failed summarization, local compaction lets the commander recover the live report',{timeout:10000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-compact-')),session='compact';await mkdir(join(dir,'matches'));
  const live=new LiveSession(dir,dir);live.state={phase:'live',title:'Recovery fixture',briefing:'Survey North pier.',description:'',session};
  live.snapshot={session_id:'link',simulation_s:12,simulation_rate:1,snapshot_sequence:12,contacts:[],own_units:[{actor_id:'A',platform_controls:{waypoints:[{latitude_deg:50,longitude_deg:5}]}}]};
  live.playEnabled=true;
  const models=createModels(),fake=fauxProvider({models:[{id:defaults.theater.model,contextWindow:80_000}]});models.setProvider(fake.provider);
  const old='Older plot data. '.repeat(8_000),recent='Recent review. '.repeat(10_000);
  fake.setResponses([
    ({messages})=>{
      const sys=messages.find(m=>m.role==='system');
      assert.match(sys?.sections?.model??'',new RegExp(`<model>\\nYou are powered by the model .*${defaults.theater.model.replaceAll('.','\\.')}.*\\n</model>`));
      return fauxAssistantMessage('Monitoring.');
    },
    ({messages})=>{
      assert.match(JSON.stringify(messages[0]),/context summarization assistant/);
      return fauxAssistantMessage('',{stopReason:'error',errorMessage:'Invalid request (400)'});
    },
    ({messages})=>{
      const text=JSON.stringify(messages);assert.match(text,/Local context recovery/);assert.match(text,/Survey North pier/);
      assert.match(text,/Recent review\./);assert.doesNotMatch(text,/Older plot data\./);
      return fauxAssistantMessage(fauxToolCall('read_changes',{}),{stopReason:'toolUse'});
    },
    ({messages})=>{
      assert.match(JSON.stringify(messages.at(-1)),/battlefield_baseline/);
      return fauxAssistantMessage('Context recovered.');
    },
  ]);
  const theater=await openTheater(live,dir,models,defaults,session);try{
    async function exchange(text:string,id:string,event:ChatLine['event']){
      const response=new Promise<ChatLine>((ok,fail)=>{
        const timer=setTimeout(()=>{live.off('chat',listener);fail(Error(`Missing ${event}`));},3000);
        function listener(line:ChatLine){if(line.event===event){clearTimeout(timer);live.off('chat',listener);ok(line);}}
        live.on('chat',listener);
      });
      await theater.send(text,id);return response;
    }
    await exchange(old,'old','agent_reply');
    const compactionFail=await exchange(recent,'recent','agent_failure');
    assert.match(compactionFail.text,/^Turn ended: model_error — Compaction failed: Summarization failed: Invalid request \(400\)$/);
    assert.match(String(compactionFail.data?.detail),/^Compaction failed: Summarization failed: Invalid request \(400\)$/);
    live.snapshot={...live.snapshot,simulation_s:20,snapshot_sequence:20};
    assert.equal((await exchange('Review now.','recover','agent_reply')).text,'Context recovered.');
    assert.equal(fake.state.callCount,4);
    const baseline=live.chat.find(l=>l.text==='read_changes')?.data?.result.battlefield_baseline;
    assert.equal(baseline.snapshot_sequence,20);assert.deepEqual(baseline.state.units.A.queued_waypoints,[{latitude_deg:50,longitude_deg:5}]);
    assert.equal(live.chat.filter(l=>l.data?.reason==='local_context_recovery').length,1);
  }finally{await theater.close();live.close();await rm(dir,{recursive:true,force:true});}
});

test('scoped notices preserve report cursors, tasks review after inactivity and Theater keeps its schedule',{timeout:10000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-event-wake-')),session='event-fixture';await mkdir(join(dir,'matches'));
  const live=new LiveSession(dir,dir);live.state={phase:'live',title:'Event fixture',briefing:'',description:'',session};
  const missile={sequence:1,kind:'own_unit_missile_inbound',actor_id:'A',simulation_s:35};
  const gunfire={sequence:2,kind:'own_unit_under_fire',actor_id:'A',simulation_s:35};
  const hit={sequence:3,kind:'own_unit_hit',actor_id:'A',simulation_s:36};
  const attacked=[missile,gunfire,hit];
  const destroyed={sequence:4,kind:'contact_destroyed',track_id:'track-17',simulation_s:36};
  const advance=(t:number,battlefield_events:Row[]=[],state=1)=>{
    live.snapshot={session_id:'link',scene_generation:1,simulation_s:t,simulation_rate:1,snapshot_sequence:t,contacts:[],own_units:[{actor_id:'A'}],battlefield_events,
      player_objectives:{known:true,entries:[{objective_id:'goal',state,text_chunks:['Survey']}]}};live.emit('snapshot',live.snapshot);
  };advance(10);
  const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(s=>({id:s.model,reasoning:true}))});models.setProvider(fake.provider);
  let theaterTurns=0,taskTurns=0,release!:()=>void,startTask!:()=>void;
  const busy=new Promise<void>(ok=>release=ok),started=new Promise<void>(ok=>startTask=ok);
  const roleInputs=new Map<string,string>();
  fake.setResponses(Array.from({length:12},()=>async(context,_,__,model)=>{
    roleInputs.set(model.id,JSON.stringify(context.messages.filter(m=>m.role==='system')));
    if(model.id===defaults.theater.model&&theaterTurns++===0)return fauxAssistantMessage(fauxToolCall('assign_task_group',{name:'Survey',actors:['A'],order:'Survey.'}),{stopReason:'toolUse'});
    if(model.id===defaults.fleet.model&&taskTurns++===0){startTask();await busy;}
    return fauxAssistantMessage('Reviewed.');
  }));
  const next=(thread:string,event:ChatLine['event'])=>new Promise<ChatLine>((ok,fail)=>{
    const timer=setTimeout(()=>{live.off('chat',listen);fail(Error(`No ${event} from ${thread}`));},3000);
    function listen(l:ChatLine){if(l.thread===thread&&l.event===event){clearTimeout(timer);live.off('chat',listen);ok(l);}}live.on('chat',listen);
  });
  const settings={...defaults,fleet:{...defaults.fleet,reviewIntervalSeconds:120}};
  let wall=0;const theater=await openTheater(live,dir,models,settings,session,()=>wall);try{
    live.playEnabled=true;const opening=next('Theater','agent_reply');advance(30);await Promise.all([opening,started]);
    const urgent=next('Survey','agent_prompt');advance(35,[missile,gunfire]);
    const warning=await urgent;
    assert.equal(warning.data?.placement,'queued');assert.equal(warning.data?.priority,'urgent');
    assert.deepEqual(warning.data?.triggering_events,[missile,gunfire]);
    assert.equal(JSON.parse(warning.text.split('\n')[1]).battlefield_delta,undefined);
    const strategic=next('Theater','agent_prompt'),theaterReply=next('Theater','agent_reply');advance(36,[...attacked,destroyed],2);
    const rootWake=await strategic;await theaterReply;
    assert.equal(rootWake.data?.sender,'Game events');assert.deepEqual(rootWake.data?.triggering_events.map((e:Row)=>e.kind),['objective_changed']);
    const [theaterHeading,theaterPacket]=rootWake.text.split('\n');assert.equal(theaterHeading,'Event notice');
    const notice=JSON.parse(theaterPacket);assert.equal(notice.triggering_events[0].state,'completed');
    assert.deepEqual(notice.deferred_events,[destroyed]);
    assert.equal(notice.scheduled_review_due,false);assert.equal(notice.battlefield_baseline,undefined);assert.equal(notice.battlefield_delta,undefined);
    const warningPlaced=next('Survey','agent_prompt_status');release();assert.equal((await warningPlaced).data?.placement,'placed');
    while(!live.chat.some(l=>l.thread==='Survey'&&l.event==='agent_reply'&&l.data?.submission===warning.data?.submission))await once(live,'chat');
    const taskWake=next('Survey','agent_prompt'),taskReply=next('Survey','agent_reply');advance(37,[...attacked,destroyed],2);
    const local=await taskWake;await taskReply;
    assert.equal(local.data?.sender,'Game events');assert.deepEqual(local.data?.triggering_events.map((e:Row)=>e.kind),['objective_changed',hit.kind]);
    const [taskHeading,taskPacket]=local.text.split('\n');assert.equal(taskHeading,'Event notice');
    const update=JSON.parse(taskPacket);assert.equal(update.scheduled_review_due,false);
    assert.equal(update.battlefield_delta,undefined);
    assert.equal(update.event_context.snapshot_sequence,37);assert.deepEqual(Object.keys(update.event_context.units),['A']);
    assert.deepEqual(update.deferred_events,[destroyed]);assert.deepEqual(update.triggering_events.filter((e:Row)=>e.actor_id==='A'),[hit]);
    assert.deepEqual(update.event_context.recent_unit_events,[hit]);
    assert.deepEqual(update.event_context.recent_contact_events,[destroyed]);
    assert.match(roleInputs.get(defaults.theater.model)??'',/Use send_message .*time-sensitive decision it may miss\. If a new contact only reinforces an existing order, send nothing\./);
    assert.match(roleInputs.get(defaults.fleet.model)??'',/use wake_on_arrival if you need to reassess/);
    assert.match(roleInputs.get(defaults.fleet.model)??'',/prefer Weapons Free vs Air \(free_air\) where advertised/);
    assert.match(roleInputs.get(defaults.fleet.model)??'',/Let the game auto-engage the threat, then return units to Tight when the threat passes/);
    const arrival={sequence:5,kind:'waypoint_arrived',actor_id:'A',task_id:'route-1',simulation_s:40};
    const promptCount=live.chat.filter(l=>l.event==='agent_prompt').length;
    advance(40,[hit,arrival],2);await new Promise<void>(ok=>setImmediate(ok));
    assert.equal(live.chat.filter(l=>l.event==='agent_prompt').length,promptCount);
    const routine=next('Survey','agent_prompt'),routineReply=next('Survey','agent_reply');wall=settings.fleet.reviewIntervalSeconds;advance(150,[],2);
    const taskTick=await routine;assert.equal(taskTick.data?.sender,'Review clock');await routineReply;
    const [routineHeading,routinePacket]=taskTick.text.split('\n');assert.equal(routineHeading,'Scheduled review');
    assert.equal(JSON.parse(routinePacket).battlefield_delta.base_snapshot_sequence,30);
    assert.deepEqual(JSON.parse(routinePacket).deferred_events,[arrival]);
    const pacedNotice=next('Theater','agent_prompt'),pacedReplies=Promise.all([next('Theater','agent_reply'),next('Survey','agent_reply')]);
    wall=300;advance(330,[hit],3);
    assert.equal((await pacedNotice).text.split('\n')[0],'Event notice','an event bypasses the routine slot taken by the older task deadline');
    await pacedReplies;
    const combined=next('Theater','agent_prompt'),settled=next('Theater','agent_reply');wall=320;advance(340,[hit],4);
    const combinedWake=await combined;await settled;
    const [combinedHeading,combinedPacket]=combinedWake.text.split('\n');assert.equal(combinedHeading,'Scheduled review');
    const tick=JSON.parse(combinedPacket);
    assert.equal(combinedWake.data?.review_interval_wall_s,defaults.theater.reviewIntervalSeconds);
    assert.equal(tick.scheduled_review_due,true);assert.equal(tick.battlefield_delta.base_snapshot_sequence,30);
    assert.equal(tick.battlefield_delta.state_changes.set.objectives[0].reported_state,'cancelled');
    assert.equal(tick.triggering_events[0].state,'cancelled');assert.equal(live.chat.filter(l=>l.thread==='Theater'&&l.event==='agent_prompt'&&l.simulation_s===340).length,1);
  }finally{release();await theater.close();live.close();await rm(dir,{recursive:true,force:true});}
});

test('a Theater-owned warning reaches the post-tool boundary ahead of an earlier ordinary follow-up',{timeout:8000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-threat-priority-')),session='threat-priority';await mkdir(join(dir,'matches'));
  const live=new LiveSession(dir,dir);live.state={phase:'live',title:'Fixture',briefing:'',description:'',session};live.playEnabled=true;
  live.snapshot={session_id:'link',scene_generation:1,snapshot_sequence:30,simulation_s:30,simulation_rate:1,contacts:[],own_units:[{actor_id:'A',speed:{availability:2}},{actor_id:'B'}]};
  let release!:()=>void,started!:()=>void;
  const began=new Promise<void>(ok=>started=ok),tool=new Promise<void>(ok=>release=ok);
  live.setUnitSpeed=async()=>{started();await tool;return {stage:8};};
  const models=createModels(),fake=fauxProvider({models:[{id:defaults.theater.model}]});models.setProvider(fake.provider);
  const contexts:string[]=[];
  fake.setResponses(Array.from({length:5},()=>context=>{
    contexts.push(JSON.stringify(context.messages));
    return contexts.length===1 ? fauxAssistantMessage(fauxToolCall('act',{actor_id:'A',action:{op:'set_unit_speed',speed_knots:8}}),{stopReason:'toolUse'}) : fauxAssistantMessage('Reviewed.');
  }));
  const until=async(match:(line:ChatLine)=>boolean)=>{
    for(let line=live.chat.find(match);!line;line=live.chat.find(match))await once(live,'chat');
  };
  const theater=await openTheater(live,dir,models,defaults,session,()=>0);
  try{
    await theater.send('Start work.','start');await began;
    await theater.send('Ordinary follow-up.','follow-up',{mode:'queue'});
    await theater.send('Change the survey priority.','player-steer');
    const warning={kind:'own_unit_missile_inbound',actor_id:'A',sequence:1,simulation_s:31};
    const wing={...warning,actor_id:'B',sequence:2,kind:'own_unit_sam_inbound'};
    live.snapshot={...live.snapshot,snapshot_sequence:31,simulation_s:31,battlefield_events:[warning,wing]};live.emit('snapshot',live.snapshot);
    await until(l=>l.event==='agent_prompt'&&l.data?.priority==='urgent');
    const queued=live.chat.find(l=>l.data?.priority==='urgent')!;
    assert.deepEqual(queued.data?.triggering_events,[warning,wing]);
    const loss={...wing,kind:'own_unit_destroyed',sequence:3,simulation_s:32};
    live.snapshot={...live.snapshot,snapshot_sequence:32,simulation_s:32,own_units:live.snapshot.own_units.slice(0,1),battlefield_events:[loss]};live.emit('snapshot',live.snapshot);
    await until(l=>l.data?.submission===queued.data?.submission&&l.data?.placement==='not placed');
    await until(l=>l.data?.priority==='urgent'&&l.simulation_s===32);
    const urgent=live.chat.find(l=>l.data?.priority==='urgent'&&l.simulation_s===32)!;
    assert.equal(urgent.data?.placement,'queued');
    assert.deepEqual(urgent.data?.triggering_events,[warning]);
    const urgentPayload=JSON.parse(urgent.text.split('\n')[1]);
    assert.ok(urgentPayload.event_context?.units?.A,'urgent warning steer carries scoped event_context for threatened unit');
    release();
    await until(l=>l.event==='agent_prompt'&&l.data?.submission===urgent.data?.submission&&l.data?.placement==='placed');
    await until(l=>l.event==='agent_reply'&&l.thread==='Theater');
    assert.match(contexts[1],/own_unit_missile_inbound/);
    assert.doesNotMatch(contexts[1],/own_unit_sam_inbound/);
    assert.match(contexts[1],/event_context/);
    assert.match(contexts[1],/Change the survey priority\./);
    assert.doesNotMatch(contexts[1],/Ordinary follow-up/);
  }finally{release();await theater.close();live.close();await rm(dir,{recursive:true,force:true});}
});

for(const opposing of [false,true])test(`a torpedo warning steers a busy ${opposing?'opposing':'player'} submarine commander and leaves the plotted contact for normal review`,{timeout:10000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-torpedo-wake-')),session='torpedo';await mkdir(join(dir,'matches'));
  const live=new LiveSession(dir,dir,opposing?()=>dir:undefined),thread='Patrol';
  live.state={phase:'live',title:'Fixture',briefing:'',description:'',session};live.playEnabled=true;
  const alert={kind:'own_unit_torpedo_inbound',sequence:1,simulation_s:31,actor_id:'A'};
  const torpedo={track_id:'track-1',affiliation:3,location_kind:1,age_sim_s:0,position_estimate:{latitude_deg:0,longitude_deg:2/60},
    details:{identification:3,track_state:1,reported_type:'torpedo'}};
  const advance=(t:number)=>{
    live.snapshot={session_id:'link',scene_generation:1,snapshot_sequence:t,simulation_s:t,simulation_rate:1,
      own_units:[{actor_id:'A',kind:2,position:{latitude_deg:0,longitude_deg:0},speed:{availability:2}}],
      contacts:t>30?[torpedo]:[],battlefield_events:t>30?[alert]:[]};
    live.emit('snapshot',live.snapshot);
  };advance(30);
  let release!:()=>void,started!:()=>void;
  const began=new Promise<void>(ok=>started=ok),receipt=new Promise<void>(ok=>release=ok);
  live.setUnitSpeed=async()=>{started();await receipt;return {stage:8};};
  const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(s=>({id:s.model,reasoning:true}))});models.setProvider(fake.provider);
  const contexts:string[]=[];let assigned=false;
  fake.setResponses(Array.from({length:10},()=>(context,_,__,model)=>{
    if(model.id===defaults.theater.model){
      if(assigned)return fauxAssistantMessage('Assigned.');
      assigned=true;return fauxAssistantMessage(fauxToolCall('assign_task_group',{name:thread,actors:['A'],order:'Patrol.'}),{stopReason:'toolUse'});
    }
    contexts.push(JSON.stringify(context.messages));
    return contexts.length===1?fauxAssistantMessage(fauxToolCall('act',{actor_id:'A',action:{op:'set_unit_speed',speed_knots:8}}),{stopReason:'toolUse'}):fauxAssistantMessage('Reviewed.');
  }));
  const lines:ChatLine[]=[];live.on('chat',l=>lines.push(l));
  const until=async(match:(l:ChatLine)=>boolean)=>{
    const signal=AbortSignal.timeout(3000);
    while(!lines.some(match))await once(live,'chat',{signal});
    return lines.find(match)!;
  };
  const notice=(l:ChatLine)=>l.thread===thread&&l.event==='agent_prompt'&&l.data?.sender==='Game events';
  const theater=await openTheater(live,dir,models,defaults,session,()=>0);
  try{
    await theater.send('Start work.','start');await began;
    await until(l=>l.thread==='Theater'&&l.event==='agent_reply');
    advance(31);
    const warning=await until(notice);
    assert.equal(warning.data?.priority,'urgent');assert.equal(warning.data?.placement,'queued');
    const packet=JSON.parse(warning.text.split('\n')[1]);
    assert.deepEqual(packet.triggering_events,[alert]);
    assert.ok(packet.event_context.units.A);assert.ok(packet.event_context.contacts['track-1']);
    assert.equal(packet.scheduled_review_due,false);assert.equal(packet.battlefield_delta,undefined);
    release();
    await until(l=>l.event==='agent_prompt_status'&&l.data?.submission===warning.data?.submission&&l.data?.placement==='placed');
    await until(l=>l.thread===thread&&l.event==='agent_reply');
    assert.match(contexts[1],/own_unit_torpedo_inbound/,'the very next model call includes the warning');
    if(opposing)assert.doesNotMatch(contexts[0],/radio_identify|radio_results|\bhails?\b/i);
    else assert.match(contexts[0],/radio_identify/);
    await new Promise<void>(ok=>setImmediate(ok)); // Both inputs share a reply and settle separately.
    advance(32);
    const followUp=await until(l=>notice(l)&&l!==warning);
    assert.deepEqual(followUp.data?.triggering_events.map((e:Row)=>[e.kind,e.reasons[0].kind,e.reasons[0].tier]),
      [['contact_became_relevant','closing_threat','inner']]);
    assert.equal(followUp.data?.priority,undefined);
    assert.deepEqual(lines.filter(l=>l.data?.priority==='urgent'),[warning]);
  }finally{release();await theater.close();live.close();await rm(dir,{recursive:true,force:true});}
});

test('opposing Submarine commander can start and stop evasion on an unplotted warning for its own boat',{timeout:10000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-evade-')),parent=fixtureRendezvous(dir),offer=join(parent,'opponent'),ticket='d'.repeat(32);
  const live=new LiveSession(dir,dir,()=>parent);
  let bridge:Awaited<ReturnType<typeof connectFixtureOffer>>|undefined,theater:Awaited<ReturnType<typeof openTheater>>|undefined;
  t.after(async()=>{await theater?.close();await live.close();bridge?.socket.destroy();await rm(dir,{recursive:true,force:true});});
  await mkdir(offer,{recursive:true});await writeFile(join(parent,'preview'),'briefing\nFixture\n\n');await fixtureReady(offer,ticket);
  live.configureOpponent(true,'Defend the patrol.');assert.ok(await live.scan());
  bridge=await connectFixtureOffer(live,offer,ticket,{role:2,controlled_side_id:'opponent'});
  const frame=(seq:number)=>({schema_version:1,session_id:'red-wire',scene_generation:1,objective_generation:1,snapshot_sequence:seq,
    execution_profile_id:'fixture-profile',simulation_s:seq,simulation_rate:1,contacts:[],
    own_units:['boat','reserve'].map(actor_id=>({actor_id,kind:2,tactical_state:{native_actions:['evade']},
      platform_controls:{activity:actor_id==='boat'&&seq===3?'TorpedoEvasion':'Default'}})),
    battlefield_events:seq===2?[{kind:'own_unit_torpedo_inbound',actor_id:'boat',sequence:1,simulation_s:2}]:[]});
  await bridge.observation(frame(1));
  const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(s=>({id:s.model,reasoning:true}))});models.setProvider(fake.provider);
  const call=(name:string,args:Row)=>fauxAssistantMessage(fauxToolCall(name,args),{stopReason:'toolUse'});
  let assigned=false,step=0;const inputs:string[]=[];
  fake.setResponses(Array.from({length:10},()=>async(context,_,__,model)=>{
    if(model.id===defaults.theater.model){
      if(assigned)return fauxAssistantMessage('Assigned.');
      assigned=true;return call('assign_task_group',{name:'Patrol',actors:['boat'],order:'Defend the patrol.'});
    }
    inputs.push(JSON.stringify(context.messages));
    switch(step++){
      case 0:return fauxAssistantMessage('On patrol.');
      case 1:return call('evade',{actor_id:'boat',state:'start'});
      case 2:return call('read_report',{section:'movement',actor_ids:['boat']});
      case 3:return call('evade',{actor_id:'reserve',state:'start'});
      case 4:return call('evade',{actor_id:'boat',state:'stop'});
      default:return fauxAssistantMessage('Resuming patrol.');
    }
  }));
  const waitReply=async(thread:string,count:number)=>{while(live.chat.filter(l=>l.event==='agent_reply'&&l.thread===thread).length<count)await once(live,'chat',{signal:t.signal});};
  theater=await openTheater(live,dir,models,defaults,live.state.session!,()=>0);
  await theater.send('Assign patrol.','evade-fixture');await waitReply('Theater',1);await waitReply('Patrol',1);
  const opening=JSON.parse(live.chat.find(l=>l.event==='agent_prompt'&&l.thread==='Patrol')!.text).battlefield_baseline.state.units;
  assert.ok(opening.boat.available_actions.includes('evade')&&!opening.reserve.available_actions.includes('evade'));
  await bridge.observation(frame(2));const start=await bridge.command();
  assert.deepEqual([start.kind,start.setting_id,start.setting_value,start.actor_id,start.track_id],[7,'evade','start','boat',undefined]);
  await bridge.observation(frame(3));
  await bridge.receipt({...start,simulation_s:3,stage:8,reason_code:'native_evasion_started'});
  const stop=await bridge.command();
  assert.deepEqual([stop.kind,stop.setting_id,stop.setting_value,stop.actor_id],[7,'evade','stop','boat']);
  await bridge.receipt({...stop,simulation_s:3,stage:8,reason_code:'native_evasion_stopped'});await waitReply('Patrol',2);
  const warning=live.chat.find(l=>l.event==='agent_prompt'&&l.thread==='Patrol'&&l.data?.priority==='urgent');
  assert.deepEqual(warning?.data?.triggering_events,frame(2).battlefield_events);
  assert.match(inputs[2],/Torpedo evasion started/);
  assert.match(inputs[3],/observed_activity.{1,12}TorpedoEvasion/);assert.match(inputs[4],/different commander/);
  assert.match(inputs[5],/Torpedo evasion stopped/);
  assert.equal(live.chat.filter(l=>l.event==='agent_tool'&&l.text==='evade').length,2);
});

test('consecutive tool-refusal circuit breaker warns on round 3 and terminates runaway loops on round 5 without blocking later turns',{timeout:10_000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-refusal-breaker-')),session='refusal-breaker';await mkdir(join(dir,'matches'));
  const live=new LiveSession(dir,dir);live.state={phase:'live',title:'Fixture',briefing:'',description:'',session};live.playEnabled=true;
  live.snapshot={session_id:'link',scene_generation:1,snapshot_sequence:1,simulation_s:1,simulation_rate:1,contacts:[],own_units:[{actor_id:'A',kind:1}]};
  const models=createModels(),fake=fauxProvider({models:[{id:defaults.theater.model}]});models.setProvider(fake.provider);
  const seenContexts:string[]=[];
  let turn=0;
  fake.setResponses(Array.from({length:12},()=>context=>{
    const json=JSON.stringify(context.messages);
    seenContexts.push(json);
    if(json.includes('Fresh follow-up turn.'))return fauxAssistantMessage('Recovered cleanly.');
    turn++;
    const badPlan=fauxToolCall('plan',{actor_id:'A',legs:[{point:{latitude_deg:31,longitude_deg:16},attack:{weapon_id:'weapon-1'}}]});
    // Mix a read_report with the failing plan on round 2 to prove read-only tools cannot reset the refusal streak.
    return fauxAssistantMessage(turn===2?[fauxToolCall('read_report',{actor_ids:['A']}),badPlan]:[badPlan],{stopReason:'toolUse'});
  }));
  const until=async(match:(line:ChatLine)=>boolean)=>{
    for(let line=live.chat.find(match);!line;line=live.chat.find(match))await once(live,'chat');
  };
  const theater=await openTheater(live,dir,models,{...defaults,singleCommander:true},session,()=>0);
  try{
    await theater.send('Start broken loop.','broken-loop');
    await until(l=>l.event==='agent_status'&&l.data?.state==='refusal_limit_reached');
    // Wait long enough that a broken breaker would have kept calling rounds 6..12.
    await new Promise(r=>setTimeout(r,150));
    assert.equal(turn,5,'circuit breaker must stop strictly after 5 consecutive refused rounds');
    assert.doesNotMatch(seenContexts[2],/Repeated refusal/);
    assert.match(seenContexts[3],/Repeated refusal \(3 consecutive failed rounds/);
    assert.match(seenContexts[4],/Repeated refusal \(4 consecutive failed rounds/);
    assert.equal(live.chat.some(l=>l.event==='agent_failure'),false,'circuit breaker ends cleanly without agent_failure');
    assert.equal(live.chat.some(l=>l.event==='agent_reply'),false,'terminated tool round does not emit empty agent_reply');
    const statusRow=live.chat.find(l=>l.event==='agent_status'&&l.data?.state==='refusal_limit_reached')!;
    assert.equal(chatMessage(statusRow).modelStatus,undefined,'non-timing agent_status does not format NaN modelStatus');
    // Verify inFlight is freed and a subsequent turn runs cleanly with a fresh refusal counter.
    await theater.send('Fresh follow-up turn.','follow-up');
    await until(l=>l.event==='agent_reply'&&l.text==='Recovered cleanly.');
  }finally{await theater.close();live.close();await rm(dir,{recursive:true,force:true});}
});

test('a task receives documented entry evidence and the fresh plot; Theater receives global contact changes',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-contact-bubble-')),session='bubble-fixture';await mkdir(join(dir,'matches'));
  const live=new LiveSession(dir,dir);live.state={phase:'live',title:'Contact bubble fixture',briefing:'',description:'',session};
  const point=(longitude_deg:number)=>({latitude_deg:0,longitude_deg});
  let seq=0;
  const advance=(t:number,contacts:Row[]=[])=>{
    live.snapshot={session_id:'link',scene_generation:1,snapshot_sequence:++seq,simulation_s:t,simulation_rate:1,contacts,own_units:[
      {actor_id:'ship',kind:1,position:point(0),surface_weapons:{known:true,entries:[{weapon_id:'fixture',weapon_type:'Missile',target_roles:'AAW',available_rounds:1,reference_range_nmi:5}]}},{actor_id:'hawkeye',position:point(3)}]};
    live.emit('snapshot',live.snapshot);
  };advance(10);
  const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(s=>({id:s.model,reasoning:true}))});models.setProvider(fake.provider);
  let opening=true;
  fake.setResponses(Array.from({length:6},()=> (_context,_,__,model)=>{
    if(model.id===defaults.theater.model&&opening){opening=false;return fauxAssistantMessage(fauxToolCall('assign_task_group',{name:'Transit',actors:['ship'],order:'Transit.'}),{stopReason:'toolUse'});}
    return fauxAssistantMessage('Reviewed.');
  }));
  const nextReply=(thread:string)=>new Promise<void>((ok,fail)=>{
    const timer=setTimeout(()=>{live.off('chat',listen);fail(Error(`No reply from ${thread}`));},3000);
    function listen(l:ChatLine){if(l.thread===thread&&l.event==='agent_reply'){clearTimeout(timer);live.off('chat',listen);ok();}}live.on('chat',listen);
  });
  const theater=await openTheater(live,dir,models,defaults,session,()=>0);
  try{
    live.playEnabled=true;const ready=Promise.all([nextReply('Theater'),nextReply('Transit')]);advance(30);await ready;
    const missile={track_id:'new-missile',affiliation:3,location_kind:1,position_estimate:point(0.37),age_sim_s:0.5,
      details:{reported_type:'missile',identification:3,track_state:1,detections_known:true,detections:[{observer_actor_id:'hawkeye',age_sim_s:0.5,source:'local'}]}};
    const air={...missile,track_id:'new-air',position_estimate:point(.09),details:{...missile.details,reported_type:'aircraft',identification:1,
      detected_signatures:[{key:'Radar_Weather_Radar',category:'ESM',label:'Airliner Weather Radar'}]}};
    const transitDone=nextReply('Transit');advance(31,[missile,air]);await transitDone;
    // Theater holds non-urgent contact notices for the 15s sim-time settle window so fast classifications coalesce into one wake.
    const theaterRepliesBefore=live.chat.filter(l=>l.thread==='Theater'&&l.event==='agent_reply').length;
    advance(38,[missile,{...air,details:{...air.details,identification:3}}]);
    await new Promise<void>(ok=>setImmediate(ok));
    assert.equal(live.chat.filter(l=>l.thread==='Theater'&&l.event==='agent_reply').length,theaterRepliesBefore,'Theater waits during the contact settle window');
    const rootDone=nextReply('Theater');advance(46,[missile,{...air,details:{...air.details,identification:3}}]);await rootDone;
    const wake=live.chat.filter(l=>l.thread==='Transit'&&l.event==='agent_prompt').at(-1)!;
    const packet=JSON.parse(wake.text.split('\n')[1]);
    assert.equal(packet.scheduled_review_due,false);
    assert.deepEqual(packet.triggering_events.map((e:Row)=>[e.kind,e.track_id]),[
      ['contact_became_relevant','new-air'],
    ]);
    assert.ok(packet.triggering_events.every((e:Row)=>!('relevant_actor_ids' in e)));
    assert.deepEqual(packet.triggering_events[0].position_estimate,point(.09));
    assert.deepEqual(packet.triggering_events[0].reasons[0].own_weapons,[{actor_id:'ship',weapon_id:'fixture'}]);
    assert.equal(packet.battlefield_delta,undefined);
    assert.deepEqual(Object.keys(packet.event_context.units),['ship']);
    const plots=packet.event_context.contacts;
    assert.equal(plots['new-missile'].reported_type,'missile');assert.ok(!('detections' in plots['new-missile']));
    assert.equal(plots['new-air'].detected_signature_count,1);assert.ok(!('detected_signatures' in plots['new-air']));
    const rootWake=live.chat.filter(l=>l.thread==='Theater'&&l.event==='agent_prompt').at(-1)!;
    const notice=JSON.parse(rootWake.text.split('\n')[1]);
    assert.equal(notice.scheduled_review_due,false);assert.equal(notice.battlefield_delta,undefined);
    assert.deepEqual(Object.keys(notice.event_context.contacts).sort(),['new-air','new-missile']);
    assert.equal(notice.event_context.units,undefined);
    assert.deepEqual(notice.triggering_events.map((e:Row)=>[e.kind,e.track_id,e.reported_type]),[
      ['contact_new','new-missile','missile'],['contact_new','new-air','aircraft'],['contact_changed','new-air','aircraft'],
    ]);
    assert.ok(notice.triggering_events.every((e:Row)=>!('relevant_actor_ids' in e)));
  }finally{await theater.close();live.close();await rm(dir,{recursive:true,force:true});}
});

test('a two-part group reply streams to its own panel row and settles once',{timeout:10000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-chat-')),session='stream-fixture';await mkdir(join(dir,'matches'));
  const live=new LiveSession(dir,dir);live.state={phase:'live',title:'Fixture',briefing:'',description:'',session};
  live.snapshot={session_id:'fixture-link',simulation_s:12,simulation_rate:1,snapshot_sequence:12,contacts:[],own_units:[{actor_id:'A'}]};live.playEnabled=true;
  const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(s=>({id:s.model,reasoning:true})),
    tokenSize:{min:4,max:4},tokensPerSecond:16});models.setProvider(fake.provider);
  const first='Survey standing.',answer=first+' Orders checked.';let root=0;
  fake.setResponses(Array.from({length:3},()=> (_request,_,__,model)=>model.id===defaults.theater.model?
    root++===0?fauxAssistantMessage(fauxToolCall('assign_task_group',{name:'Survey',actors:['A'],order:'Report.'}),{stopReason:'toolUse'}):fauxAssistantMessage('Delegated.'):
    fauxAssistantMessage(answer)));
  let panel:ChatLine[]=[];const events:ChatLine[]=[];
  live.on('chat',(l:ChatLine)=>{events.push(l);panel=updateChat(panel,l);});
  const next=(check:(line:ChatLine)=>boolean)=>new Promise<void>(ok=>{function see(l:ChatLine){if(check(l)){live.off('chat',see);ok();}}live.on('chat',see);});
  const early=next(l=>l.event==='agent_partial'&&l.text===first),done=next(l=>l.event==='agent_reply'&&l.thread==='Survey');
  const theater=await openTheater(live,dir,models,defaults,session);
  try{
    await theater.send('Delegate the report.','stream-test');await early;
    assert.deepEqual(panel.filter(l=>l.event==='agent_partial'&&l.text===first).map(l=>l.thread),['Survey']);
    assert.ok(!events.some(l=>l.event==='agent_reply'&&l.thread==='Survey'));
    // A reconnect starts with the same in-progress row as the event stream.
    assert.deepEqual(live.chat,panel);await done;
    const displayed=panel.filter(l=>l.thread==='Survey'&&(l.event==='agent_partial'||l.event==='agent_reply'));
    assert.deepEqual(displayed.map(l=>[l.event,l.text]),[['agent_reply',answer]]);
    assert.equal(events.filter(l=>l.thread==='Survey'&&l.event==='agent_reply').length,1);assert.deepEqual(live.chat,panel);
    t.diagnostic('Survey panel before settlement: “Survey standing.” After settlement: one “Survey standing. Orders checked.” row; no remaining draft.');
  }finally{await theater.close();live.close();await rm(dir,{recursive:true,force:true});}
});

test('the native Event Log receives only the completed player report over the bridge',{timeout:10000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-command-traffic-')),live=new LiveSession(dir,dir);
  const models=createModels(),fake=fauxProvider({models:[{id:defaults.theater.model,reasoning:true}]});models.setProvider(fake.provider);
  fake.setResponses([
    fauxAssistantMessage([fauxText('Checking with read_report.'),fauxToolCall('read_report',{})],{stopReason:'toolUse'}),
    fauxAssistantMessage('```json\n{"snapshot_sequence":12}\n```\n**Bridge to Command:** Holding course.'),
  ]);
  const bridge=await fixtureBridge(live,dir,{native_settings:[{code:'commander_reports',known:true,value:'plain-text-v2'}]});
  t.signal.addEventListener('abort',()=>bridge.socket.destroy());
  let theater:Awaited<ReturnType<typeof openTheater>>|undefined;
  try{
    await bridge.observation({session_id:'fixture-link',scene_generation:3,execution_profile_id:'fixture-profile',
      simulation_s:12,simulation_rate:1,snapshot_sequence:12,mission_clock:{zulu_at_zero_s:21600},contacts:[],own_units:[]});
    const session=live.state.session!;
    live.playEnabled=true;theater=await openTheater(live,dir,models,defaults,session);
    live.reportCommanderTraffic('old-match','Theater','This belongs to another mission.');
    await theater.send('Report your position.','report-test');
    assert.deepEqual(await bridge.commanderReport(),{session_id:'fixture-link',scene_generation:3,
      time:'06:00:12 Z',sender:'Theater',sender_color:0xe2e3e5,text:'Bridge to Command: Holding course.'});
    assert.ok(live.chat.some(line=>line.event==='agent_tool'&&line.text==='read_report'));
    assert.match(live.chat.find(line=>line.event==='agent_reply')!.text,/snapshot_sequence/);
    live.playEnabled=false;
    live.reportCommanderTraffic(session,'Theater','This arrived after stand-down.');
    live.playEnabled=true;
    live.reportCommanderTraffic(session,'Theater','{"snapshot_sequence":12}');
    assert.equal(await bridge.playerMode(),4);assert.equal(await bridge.playerMode(),5);
    assert.equal(await bridge.playerMode(),4);assert.equal(await bridge.playerMode(),5);
  }finally{await theater?.close();bridge.socket.destroy();await live.close();await rm(dir,{recursive:true,force:true});}
});

test('a follow-up to busy Theater moves from queued to placed on its existing prompt row',{timeout:10000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-placement-')),session='placement-fixture';await mkdir(join(dir,'matches'));
  const live=new LiveSession(dir,dir);live.state={phase:'live',title:'Fixture',briefing:'',description:'',session};
  live.snapshot={session_id:'fixture-link',simulation_s:12,simulation_rate:1,snapshot_sequence:12,contacts:[],own_units:[]};live.playEnabled=true;
  const models=createModels(),fake=fauxProvider({models:[{id:defaults.theater.model,reasoning:true}]});models.setProvider(fake.provider);
  let releaseFirst!:()=>void,releaseSecond!:()=>void,started!:()=>void;
  const first=new Promise<void>(ok=>releaseFirst=ok),second=new Promise<void>(ok=>releaseSecond=ok),running=new Promise<void>(ok=>started=ok);
  fake.setResponses([async()=>{started();await first;return fauxAssistantMessage('First reply.');},async()=>{await second;return fauxAssistantMessage('Second reply.');}]);
  let panel:ChatLine[]=[];live.on('chat',(l:ChatLine)=>{panel=updateChat(panel,l);});
  function next(check:(l:ChatLine)=>boolean){return new Promise<void>(ok=>{function see(l:ChatLine){if(check(l)){live.off('chat',see);ok();}}live.on('chat',see);});}
  const theater=await openTheater(live,dir,models,defaults,session);
  try{
    await theater.send('First prompt','one');await running;
    assert.equal(panel[0].data?.placement,'placed');
    const {submission:id}=await theater.send('Second prompt','two',{mode:'queue'});
    const prompts=()=>panel.filter(l=>l.event==='agent_prompt'&&l.data?.submission===id);
    const [queued]=prompts();assert.equal(queued.data?.placement,'queued');const index=panel.indexOf(queued);
    const placed=next(l=>l.event==='agent_prompt_status'&&l.data?.submission===id&&l.data.placement==='placed');
    live.snapshot!.simulation_s=13;releaseFirst();await placed;
    assert.deepEqual(prompts(),[{...queued,data:{...queued.data,placement:'placed'}}]);assert.equal(panel[index],prompts()[0]);assert.deepEqual(live.chat,panel);
    assert.ok(!panel.some(l=>l.event==='agent_reply'&&l.data?.submission===id));
    const answered=next(l=>l.event==='agent_reply'&&l.data?.submission===id);releaseSecond();await answered;
    assert.equal(prompts().length,1);t.diagnostic('Second prompt queued during first reply; placed before its own reply; same submission, timestamp and row index.');
  }finally{releaseFirst();releaseSecond();await theater.close();live.close();await rm(dir,{recursive:true,force:true});}
});

test('task commander specialties route prompts, auto-select submarine for all-sub rosters, inherit Fleet or override, and reject role changes',{timeout:10000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-specialties-')),session='specialties';await mkdir(join(dir,'matches'));
  const live=new LiveSession(dir,dir);live.state={phase:'live',title:'Specialties fixture',briefing:'Coordinate forces.',description:'',session};
  live.snapshot={session_id:'spec-link',simulation_s:12,simulation_rate:1,snapshot_sequence:12,contacts:[],own_units:[
    {actor_id:'ship',kind:1},{actor_id:'bomber',kind:3},{actor_id:'sub1',kind:2},{actor_id:'sub2',kind:2},{actor_id:'ship2',kind:1},{actor_id:'sub3',kind:2},
  ]};
  live.playEnabled=true;
  const subModel='sub-model';
  const settings={
    theater:{...defaults.theater,instructions:'Theater priority note.'},
    fleet:{...defaults.fleet,instructions:'Fleet screen note.'},
    strike:{inheritFleet:true as const,instructions:'Strike ingress note.'},
    submarine:{...defaults.fleet,model:subModel,reviewIntervalSeconds:180,instructions:'Submarine stealth note.'},
  };
  const models=createModels(),fake=fauxProvider({models:[defaults.theater.model,defaults.fleet.model,subModel].map(id=>({id,reasoning:true}))});models.setProvider(fake.provider);
  const promptsByThread=new Map<string,{model:string;system:string}>();
  let roleChangeError='';
  let theaterStep=0;
  fake.setResponses(Array.from({length:16},()=> (context,_,__,model)=>{
    const system=context.messages.filter(m=>m.role==='system').map(m=>m.sections?.instructions??'').join('\n');
    const last=context.messages.at(-1);
    if(system.includes('You are Theater.')){
      promptsByThread.set('Theater',{model:model.id,system});
      if(last?.role==='toolResult'&&last.isError)roleChangeError=last.content.flatMap(b=>b.type==='text'?[b.text]:[]).join('\n');
      switch(theaterStep++){
        case 0:return fauxAssistantMessage([
          fauxToolCall('assign_task_group',{name:'SurfaceGroup',actors:['ship'],order:'Escort the convoy.'}),
          fauxToolCall('assign_task_group',{name:'StrikeGroup',role:'strike',actors:['bomber'],order:'Strike the carrier.'}),
          fauxToolCall('assign_task_group',{name:'SubGroup',actors:['sub1','sub2'],order:'Ambush the strait.'}),
          fauxToolCall('assign_task_group',{name:'MixedGroup',actors:['ship2','sub3'],order:'Hold the barrier.'}),
        ],{stopReason:'toolUse'});
        case 1:return fauxAssistantMessage(fauxToolCall('assign_task_group',{name:'StrikeGroup',role:'fleet',order:'Switch specialty.'}),{stopReason:'toolUse'});
        default:return fauxAssistantMessage('All groups tasked.');
      }
    }
    const match=/You command "([^"]+)"/.exec(system);
    if(match)promptsByThread.set(match[1],{model:model.id,system});
    return fauxAssistantMessage('Acknowledged.');
  }));
  const theater=await openTheater(live,dir,models,settings,session);
  try{
    const done=new Promise<void>((ok,fail)=>{
      const timer=setTimeout(()=>fail(Error('Timed out waiting for specialty replies')),5000);
      const replied=new Set<string>();
      live.on('chat',(l:ChatLine)=>{
        if(l.event==='agent_reply')replied.add(l.thread);
        if(['Theater','SurfaceGroup','StrikeGroup','SubGroup','MixedGroup'].every(t=>replied.has(t))){clearTimeout(timer);ok();}
      });
    });
    await theater.send('Assign specialized groups.','spec-open');await done;
    assert.match(roleChangeError,/Create a new task group to use a different commander role/);
    const assignLogs=live.chat.filter(l=>l.event==='agent_tool'&&l.text==='assign_task_group').map(l=>[l.data?.name,l.data?.role]);
    assert.deepEqual(assignLogs,[['SurfaceGroup','fleet'],['StrikeGroup','strike'],['SubGroup','submarine'],['MixedGroup','fleet']]);

    const tPrompt=promptsByThread.get('Theater')!;
    const fPrompt=promptsByThread.get('SurfaceGroup')!;
    const sPrompt=promptsByThread.get('StrikeGroup')!;
    const uPrompt=promptsByThread.get('SubGroup')!;
    const mPrompt=promptsByThread.get('MixedGroup')!;

    assert.equal(fPrompt.model,defaults.fleet.model);
    assert.equal(sPrompt.model,defaults.fleet.model,'Strike inherits Fleet model when inheritFleet is true');
    assert.equal(uPrompt.model,subModel,'Submarine uses its custom overridden model');
    assert.equal(mPrompt.model,defaults.fleet.model,'Mixed surface+sub roster stays Fleet');

    assert.ok(tPrompt.system.includes('Theater priority note.'));
    assert.ok(fPrompt.system.includes('Fleet screen note.')&&!fPrompt.system.includes('Strike ingress note.'));
    assert.ok(sPrompt.system.includes('Strike ingress note.')&&!sPrompt.system.includes('Fleet screen note.'));
    assert.ok(uPrompt.system.includes('Submarine stealth note.')&&!uPrompt.system.includes('Fleet screen note.'));

    // Theater prompt stays strategic and omits domain-specific tactical rules.
    assert.match(tPrompt.system,/Choose the group's role at creation/);
    assert.doesNotMatch(tPrompt.system,/sonobuoy_line|observed_depth_ft|Weapons Hold|prefer Weapons Free vs Air/);
    // Fleet prompt has AAW/ASW and omits submarine depth and bomber Weapons Hold.
    assert.match(fPrompt.system,/Fleet commander/);
    assert.match(fPrompt.system,/sonobuoy_line/);
    assert.match(fPrompt.system,/prefer Weapons Free vs Air/);
    assert.doesNotMatch(fPrompt.system,/observed_depth_ft|thermal layer|Weapons Hold/);
    // Strike prompt has saturation strike / Weapons Hold / escort handling and omits ASW / submarine depth.
    assert.match(sPrompt.system,/Strike commander/);
    assert.match(sPrompt.system,/coordinated saturation strikes/);
    assert.match(sPrompt.system,/Weapons Hold/);
    assert.match(sPrompt.system,/dedicated fighter escorts/);
    assert.doesNotMatch(sPrompt.system,/sonobuoy_line|observed_depth_ft|thermal layer/);
    // Submarine prompt has depth/layer/triangulation/counter-launch and omits air defense, sonobuoys, RTB, and saturation strikes.
    assert.match(uPrompt.system,/Submarine commander/);
    assert.match(uPrompt.system,/observed_depth_ft/);
    assert.match(uPrompt.system,/thermal layer/);
    assert.match(uPrompt.system,/counter-launches/);
    assert.doesNotMatch(uPrompt.system,/sonobuoy_line|Weapons Free vs Air|return_to_base|coordinated saturation strikes/);
  }finally{await theater.close();live.close();await rm(dir,{recursive:true,force:true});}
});

test('Theater stays idle when all player units are un-delegated and receives initial baseline on first delegation',{timeout:10000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-optin-delegation-')),live=new LiveSession(dir,dir);
  const models=createModels(),fake=fauxProvider({models:[{id:defaults.theater.model,reasoning:true}]});
  models.setProvider(fake.provider);
  let calls=0,firstPrompt='';
  fake.setResponses(Array.from({length:4},()=>(context)=>{
    calls++;
    const last=context.messages.at(-1);
    if(calls===1&&last?.role==='user'){
      firstPrompt=typeof last.content==='string'?last.content:last.content.flatMap(b=>b.type==='text'?[b.text]:[]).join('\n');
    }
    return fauxAssistantMessage('Standing by.');
  }));
  const bridge=await fixtureBridge(live,dir,{native_settings:[
    {code:'commander_reports',known:true,value:'plain-text-v2'},
  ]});
  t.signal.addEventListener('abort',()=>bridge.socket.destroy());
  let theater:Awaited<ReturnType<typeof openTheater>>|undefined;
  try{
    const snap=(seq:number,sim:number,playerControlled:boolean)=>({
      session_id:'optin-link',scene_generation:2,execution_profile_id:'fixture-profile',
      simulation_s:sim,simulation_rate:1,snapshot_sequence:seq,contacts:[],
      own_units:[{actor_id:'ship-1',kind:1,identity:{display_name:'USS Oliver Hazard Perry'},player_controlled:playerControlled,tactical_state:{damage_state:'undamaged'}}],
    });
    await bridge.observation(snap(1,40,true));
    live.playEnabled=true;
    theater=await openTheater(live,dir,models,defaults,live.state.session!);
    // All live player units are player_controlled: Theater must not run an automatic scheduled review.
    await bridge.observation(snap(2,45,true));
    await new Promise(r=>setTimeout(r,80));
    assert.equal(calls,0,'Theater skips automatic reviews when zero player units are delegated');

    // Delegating ship-1 wakes Theater immediately with player_delegated_control and the initial battlefield_baseline.
    await bridge.observation(snap(3,50,false));
    const report=await bridge.commanderReport();
    assert.equal(report.text,'Standing by.');
    const firstPacket=JSON.parse(firstPrompt.slice(firstPrompt.indexOf('\n')+1));
    assert.deepEqual(firstPacket.triggering_events,[{kind:'player_delegated_control',simulation_s:50,actor_id:'ship-1',name:'USS Oliver Hazard Perry'}]);
    assert.equal(firstPacket.battlefield_baseline?.snapshot_sequence,3,'Theater first opt-in delegation wake includes the initial battlefield_baseline');
    assert.equal(firstPacket.battlefield_baseline?.state?.units?.['ship-1']?.commander,'Theater');
  }finally{await theater?.close();bridge.socket.destroy();await live.close();await rm(dir,{recursive:true,force:true});}
});

test('event_context omits unchanged static unit schemas for baseline-known units and keeps full schemas for unseen units',{timeout:10000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-event-compact-')),session='event-compact';await mkdir(join(dir,'matches'));
  const live=new LiveSession(dir,dir);live.state={phase:'live',title:'Compact event fixture',briefing:'',description:'',session};
  const makeUnit=(actor_id:string,rounds:number,radarPower:'on'|'off',altFt:number,opts:{canCancelRtb?:boolean;readyToLaunch?:boolean;emptyWeapons?:boolean;towed?:string;noPresets?:boolean}={}):Row=>({
    actor_id,kind:3,identity:{display_name:actor_id==='air-1'?'Fast Eagle 1':'Fast Eagle 2',class_label:'F-14A'},
    position:{latitude_deg:40.1,longitude_deg:170.2},speed_knots:450,maximum_speed_knots:920,
    navigation:{availability:2},maximum_waypoints:8,speed:{availability:2},
    engage_contact:{availability:2},
    surface_weapons:{known:true,reason_code:'ok',remaining_request_budget:7,entries:opts.emptyWeapons?[]:[
      {weapon_id:'wpn-1',label:'AIM-54A',available_rounds:rounds,weapon_type:'Missile',target_roles:'AAW',accepts_point:false,reference_range_nmi:100,reference_aa_range_nmi:100,
        ...(opts.readyToLaunch===false?{ready_to_launch:false}:{})},
    ]},
    platform_controls:{command_speed_knots:450,activity:'Heading to waypoint',settings:[
      {setting_id:'emcon',label:'EMCON',value:radarPower==='on'?'off':'on',choices:['on','off']},
      {setting_id:'radar-air-search',label:'Air-search radars',value:radarPower,choices:['on','off']},
      {setting_id:'sensor-group-esm',label:'ESM',value:'on',choices:['on','off']},
      {setting_id:'sensor-group-active-sonar',label:'Active sonar',value:'off',choices:['on','off']},
      {setting_id:'sensor-9',label:'Dipping sonar',value:opts.towed??'retracted',powered:opts.towed==='deployed',minimum_deploy_knots:0,maximum_deploy_knots:15,choices:['deploy','retract']},
    ]},
    tactical_state:{damage_state:'undamaged',critical_effects:[],doctrine:'tight',height_m:altFt/3.28084,fuel_remaining_pct:80,
      native_actions:[...(opts.noPresets?[]:['set_height']),'set_doctrine','return_to_base',...(opts.canCancelRtb?['cancel_rtb']:[])],
      ...(opts.noPresets?{}:{vertical_presets:[{preset_id:'height-0',feet:1000},{preset_id:'height-1',feet:30000}]})},
  });
  const advance=(seq:number,units:Row[],events:Row[]=[])=>{
    live.snapshot={session_id:'link',scene_generation:1,simulation_s:seq,simulation_rate:1,snapshot_sequence:seq,contacts:[],own_units:units,battlefield_events:events};
    live.emit('snapshot',live.snapshot);
  };
  advance(10,[makeUnit('air-1',4,'off',30000,{readyToLaunch:false,towed:'retracted'})]);
  const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(s=>({id:s.model,reasoning:true}))});models.setProvider(fake.provider);
  let assigned=false;
  fake.setResponses(Array.from({length:16},()=>(_,__,___,model)=>{
    if(model.id===defaults.theater.model&&!assigned){
      assigned=true;
      return fauxAssistantMessage(fauxToolCall('assign_task_group',{name:'CAP',actors:['air-1'],order:'Hold screen.'}),{stopReason:'toolUse'});
    }
    return fauxAssistantMessage('Roger.');
  }));
  const nextReply=(thread:string)=>new Promise<void>((ok,fail)=>{
    const timer=setTimeout(()=>{live.off('chat',listen);fail(Error(`No reply from ${thread}`));},4000);
    function listen(l:ChatLine){if(l.thread===thread&&l.event==='agent_reply'){clearTimeout(timer);live.off('chat',listen);ok();}}live.on('chat',listen);
  });
  let wall=0;const theater=await openTheater(live,dir,models,defaults,session,()=>wall);
  try{
    live.playEnabled=true;
    const opened=Promise.all([nextReply('Theater'),nextReply('CAP')]);
    advance(30,[makeUnit('air-1',4,'off',30000,{readyToLaunch:false,towed:'retracted'})]);await opened;

    // Trigger an Event notice for baseline-known air-1 with updated rounds, ready_to_launch recovery, towed_arrays deployment, and changed available_actions.
    const ev1=nextReply('CAP');
    advance(35,[makeUnit('air-1',3,'on',30000,{canCancelRtb:true,readyToLaunch:true,towed:'deployed'})],[{sequence:1,kind:'own_unit_hit',actor_id:'air-1',simulation_s:35}]);
    await ev1;
    const capEvent=live.chat.filter(l=>l.thread==='CAP'&&l.event==='agent_prompt'&&l.data?.sender==='Game events').at(-1)!;
    const u=JSON.parse(capEvent.text.split('\n')[1]).event_context.units['air-1'];
    // Unchanged static schemas are omitted:
    assert.equal(u.vertical_presets,undefined,'unchanged vertical_presets omitted from event_context');
    assert.equal(u.doctrine_choices,undefined,'unchanged doctrine_choices omitted from event_context');
    assert.equal(u.native_waypoint_options,undefined,'unchanged native_waypoint_options omitted from event_context');
    assert.equal(u.maximum_speed_knots,undefined,'unchanged maximum_speed_knots omitted from event_context');
    // Dynamic state & compact rounds/sensor/towed values are retained:
    assert.deepEqual(u.weapons['wpn-1'],{label:'AIM-54A',available_rounds:3,ready_to_launch:true},'weapon metadata omitted, live rounds & ready_to_launch recovery kept');
    assert.equal(u.radar_roles['radar-air-search'],'on','radar role compacted to current power string');
    assert.equal(u.sensor_power['sensor-group-esm'],'on','sensor power compacted to current power string');
    assert.equal(u.sonar_modes['sensor-group-active-sonar'],'off','sonar mode compacted to current mode string');
    assert.deepEqual(u.towed_arrays['sensor-9'],{observed_deployment:'deployed',powered:true},'towed_arrays preserves deployment and power rather than collapsing to null');
    // Changed capabilities ARE included:
    assert.ok(Array.isArray(u.available_actions)&&u.available_actions.includes('cancel_rtb'),'changed available_actions included');

    // Emptied weapons and vanished static keys (vertical_presets) are explicitly reported rather than silently omitted.
    const evEmpty=nextReply('CAP');
    advance(70,[makeUnit('air-1',0,'on',30000,{emptyWeapons:true,noPresets:true})],[{sequence:2,kind:'own_unit_hit',actor_id:'air-1',simulation_s:70}]);
    await evEmpty;
    const capEmpty=live.chat.filter(l=>l.thread==='CAP'&&l.event==='agent_prompt'&&l.data?.sender==='Game events').at(-1)!;
    const uEmpty=JSON.parse(capEmpty.text.split('\n')[1]).event_context.units['air-1'];
    assert.deepEqual(uEmpty.weapons,{},'emptied weapons map is explicitly reported as {}');
    assert.equal(uEmpty.vertical_presets,null,'vanished static key vertical_presets is explicitly reported as null');

    // Newly appearing unit (not in Theater's baseline cursor) receives full schema in Theater's event_context.
    const ev2=nextReply('Theater');
    advance(75,[makeUnit('air-1',0,'on',30000,{emptyWeapons:true,noPresets:true}),makeUnit('air-2',4,'off',20000)],[{sequence:3,kind:'own_aircraft_took_off',actor_id:'air-2',deck_actor_id:'air-1',simulation_s:75}]);
    await ev2;
    const theaterEvent=live.chat.filter(l=>l.thread==='Theater'&&l.event==='agent_prompt'&&l.data?.sender==='Game events').at(-1)!;
    const u2=JSON.parse(theaterEvent.text.split('\n')[1]).event_context.units['air-2'];
    assert.ok(u2.vertical_presets,'newly appearing unit still receives full vertical_presets');
    assert.equal(u2.weapons['wpn-1'].reference_range_nmi,100,'newly appearing unit still receives full weapon metadata');
  }finally{await theater.close();live.close();await rm(dir,{recursive:true,force:true});}
});

test('staggered formation takeoffs coalesce via native in_flight while hovering helos, ship peers, disabled decks and stall timeout still wake',{timeout:10000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-takeoff-coalesce-')),session='takeoff-coalesce';await mkdir(join(dir,'matches'));
  const live=new LiveSession(dir,dir);live.state={phase:'live',title:'Takeoff fixture',briefing:'',description:'',session};
  live.playEnabled=true;
  const cv=(extra:Row={})=>({actor_id:'cv-1',kind:1,speed_knots:16,position:{latitude_deg:0,longitude_deg:0},tactical_state:{formation_id:'formation-1',height_m:0,flight_deck:{deck_kind:'carrier',...extra}}});
  // Include a high-elevation airbase height (300 m MSL) when grounded to verify native in_flight, not altitude, governs coalescing.
  const jet=(id:string,fid:string|null,airborne:boolean,kind=3,height_m=airborne?240:300,speed_knots=airborne?250:6)=>({actor_id:id,kind,speed_knots,position:{latitude_deg:0,longitude_deg:0},
    tactical_state:{formation_id:fid,height_m,in_flight:airborne,activity:airborne?'MovingInFormation':'Default'}});
  const heloHover={actor_id:'helo-1',kind:4,speed_knots:0,position:{latitude_deg:0,longitude_deg:0},tactical_state:{formation_id:'formation-h',height_m:15,in_flight:true,activity:'Default'}};
  let seq=0;
  const advance=(t:number,own_units:Row[],battlefield_events:Row[]=[])=>{
    live.snapshot={session_id:'link',scene_generation:1,simulation_s:t,simulation_rate:1,snapshot_sequence:++seq,contacts:[],own_units,battlefield_events};
    live.emit('snapshot',live.snapshot);
  };
  advance(0,[cv(),heloHover]);
  const models=createModels(),fake=fauxProvider({models:[{id:defaults.theater.model,reasoning:true}]});models.setProvider(fake.provider);
  const prompts:string[]=[];
  fake.setResponses(Array.from({length:10},()=>async({messages})=>{
    prompts.push(String(messages.at(-1)?.content??''));
    return fauxAssistantMessage('Noted.');
  }));
  const nextReply=()=>new Promise<ChatLine>((ok,fail)=>{
    const timer=setTimeout(()=>{live.off('chat',listen);fail(Error('Missing Theater reply'));},3000);
    function listen(line:ChatLine){if(line.event==='agent_reply'&&line.thread==='Theater'){clearTimeout(timer);live.off('chat',listen);ok(line);}}
    live.on('chat',listen);
  });
  const theater=await openTheater(live,dir,models,defaults,session,()=>0);try{
    const opening=nextReply();advance(30,[cv(),heloHover,jet('air-1','formation-2',false),jet('air-2','formation-2',false)]);await opening;
    // Formation-2 launches 2 aircraft: air-1 airborne while air-2 is still grounded (even at 300 m MSL) -> Theater waits.
    advance(40,[cv(),heloHover,jet('air-1','formation-2',true),jet('air-2','formation-2',false)],[{sequence:1,kind:'own_aircraft_took_off',actor_id:'air-1',deck_actor_id:'cv-1',simulation_s:40}]);
    await new Promise(r=>setTimeout(r,80));
    assert.equal(prompts.length,1,'Theater does not wake mid-launch while a formation peer has in_flight=false');
    // When air-2 takes off, Theater wakes once with both takeoffs coalesced.
    const bothUp=nextReply();
    advance(110,[cv(),heloHover,jet('air-1','formation-2',true),jet('air-2','formation-2',true)],[{sequence:2,kind:'own_aircraft_took_off',actor_id:'air-2',deck_actor_id:'cv-1',simulation_s:110}]);
    await bothUp;
    const coalesced=JSON.parse(prompts.at(-1)!.split('\n')[1]).triggering_events;
    assert.deepEqual(coalesced.map((e:Row)=>e.actor_id),['air-1','air-2'],'both formation takeoffs arrive in one Theater wake');
    // A low/slow hovering helicopter peer (in_flight=true, Default, 15m, 0kt) does NOT block a peer's takeoff wake.
    const heloUp=nextReply();
    advance(115,[cv(),heloHover,jet('helo-2','formation-h',false,4,8,0)]);
    advance(118,[cv(),heloHover,jet('helo-2','formation-h',true,4,80,90)],[{sequence:3,kind:'own_aircraft_took_off',actor_id:'helo-2',deck_actor_id:'cv-1',simulation_s:118}]);
    await heloUp;
    assert.deepEqual(JSON.parse(prompts.at(-1)!.split('\n')[1]).triggering_events.map((e:Row)=>e.actor_id),['helo-2']);
    // Aircraft taking off into ship formation-1 is NOT held by ship peers.
    advance(119,[cv(),jet('air-3','formation-1',false)]);
    const shipForm=nextReply();
    advance(120,[cv(),jet('air-3','formation-1',true)],[{sequence:4,kind:'own_aircraft_took_off',actor_id:'air-3',deck_actor_id:'cv-1',simulation_s:120}]);
    await shipForm;
    assert.deepEqual(JSON.parse(prompts.at(-1)!.split('\n')[1]).triggering_events.map((e:Row)=>e.actor_id),['air-3']);
    // launches_disabled releases a held formation immediately.
    advance(125,[cv(),jet('air-4','formation-3',false),jet('air-5','formation-3',false)]);
    advance(130,[cv(),jet('air-4','formation-3',true),jet('air-5','formation-3',false)],[{sequence:5,kind:'own_aircraft_took_off',actor_id:'air-4',deck_actor_id:'cv-1',simulation_s:130}]);
    await new Promise(r=>setTimeout(r,80));
    assert.equal(prompts.length,4,'partial formation still holds while deck is active');
    const disabled=nextReply();
    advance(135,[cv({launches_disabled:true}),jet('air-4','formation-3',true),jet('air-5','formation-3',false)],[]);
    await disabled;
    assert.deepEqual(JSON.parse(prompts.at(-1)!.split('\n')[1]).triggering_events.map((e:Row)=>e.actor_id),['air-4']);
    // Stalled peer releases automatically after 120s without deadlock.
    advance(140,[cv(),jet('air-6','formation-4',false),jet('air-7','formation-4',false)]);
    advance(145,[cv(),jet('air-6','formation-4',true),jet('air-7','formation-4',false)],[{sequence:6,kind:'own_aircraft_took_off',actor_id:'air-6',deck_actor_id:'cv-1',simulation_s:145}]);
    await new Promise(r=>setTimeout(r,80));
    assert.equal(prompts.length,5,'partial formation still holds before stall timeout');
    const stalled=nextReply();
    advance(266,[cv(),jet('air-6','formation-4',true),jet('air-7','formation-4',false)],[]);
    await stalled;
    assert.deepEqual(JSON.parse(prompts.at(-1)!.split('\n')[1]).triggering_events.map((e:Row)=>e.actor_id),['air-6']);
  }finally{await theater.close();live.close();await rm(dir,{recursive:true,force:true});}
});

test('coalesced inputs in one fast-failing Pi run emit only a single agent_failure',{timeout:10000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-coalesced-fail-')),session='coalesced-fail';await mkdir(join(dir,'matches'));
  const live=new LiveSession(dir,dir);live.state={phase:'live',title:'Coalesced failure',briefing:'',description:'',session};
  live.snapshot={session_id:'link',scene_generation:1,simulation_s:10,simulation_rate:1,snapshot_sequence:10,contacts:[],own_units:[{actor_id:'A'}]};
  live.playEnabled=true;
  const models=createModels(),fake=fauxProvider({models:[{id:defaults.theater.model,reasoning:true}]});models.setProvider(fake.provider);
  let release1!:()=>void,started1!:()=>void;
  const hold1=new Promise<void>(ok=>release1=ok),onStart1=new Promise<void>(ok=>started1=ok);
  fake.setResponses([
    async()=>{started1();await hold1;return fauxAssistantMessage('First done.');},
    // Fail immediately without holding run 2 open so watchDoc fast-settlement is exercised.
    ()=>fauxAssistantMessage('',{stopReason:'error',errorMessage:'Invalid request (400)'}),
  ]);
  const theater=await openTheater(live,dir,models,defaults,session,()=>0);try{
    await theater.send('Initial turn','turn-1');await onStart1;
    // Queue three steer messages while turn-1 is running; Pi places all three together into the next run.
    const r2=await theater.send('Queued steer 1','steer-1',{mode:'steer'});
    const r3=await theater.send('Queued steer 2','steer-2',{mode:'steer'});
    const r4=await theater.send('Queued steer 3','steer-3',{mode:'steer'});
    const failed=new Promise<void>(ok=>{
      function listen(line:ChatLine){if(line.event==='agent_failure'){live.off('chat',listen);ok();}}
      live.on('chat',listen);
    });
    release1();await failed;
    await new Promise(r=>setTimeout(r,80));
    const failures=live.chat.filter(l=>l.event==='agent_failure');
    assert.equal(failures.length,1,'coalesced fast-failing run emits exactly one agent_failure');
    assert.equal(failures[0].data?.submission,r2.submission);
    for(const id of [r2.submission,r3.submission,r4.submission]){
      assert.equal(live.chat.find(l=>l.event==='agent_prompt'&&l.data?.submission===id)?.data?.placement,'placed',`submission ${id} marked placed`);
    }
  }finally{release1();await theater.close();live.close();await rm(dir,{recursive:true,force:true});}
});

test('assign_task_group seeds ContactBubbles, opening delay is relative to restarted scene start, and event_context does not repeat old hits',{timeout:10000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-redsea-fixes-')),live=new LiveSession(dir,dir),bridge=await fixtureBridge(live,dir);
  let theater:Awaited<ReturnType<typeof openTheater>>|undefined;
  try{
    const point=(longitude_deg:number)=>({latitude_deg:12.9,longitude_deg});
    const hostile=(track_id:string,lon:number)=>({track_id,affiliation:3,affiliation_basis:4,location_kind:1,position_estimate:point(lon),age_sim_s:1,
      details:{reported_type:'surface',identification:3,track_state:1,detections_known:true,detections:[{source:'local',observer_actor_id:'ship',sensor_label:'Visual',age_sim_s:0.5}]},
      classification:{label:'P6'}});
    const snap=(seq:number,sim:number,contacts:Row[],battlefield_events:Row[]=[])=>({
      schema_version:1,session_id:'restart-link',scene_generation:2,objective_generation:1,execution_profile_id:'fixture-profile',
      simulation_s:sim,snapshot_sequence:seq,simulation_rate:1,contacts,battlefield_events,
      own_units:[{actor_id:'ship',kind:1,identity:{display_name:'Yorktown CG-48'},position:point(43.1),
        surface_weapons:{known:true,entries:[{weapon_id:'wpn-9',weapon_type:'Missile',target_roles:'ASuW',available_rounds:8,reference_range_nmi:80}]}}],
    });
    // Restarted mission begins at simulation_s = 428.7 (not 0).
    await bridge.observation(snap(1,428.7,[]));live.playEnabled=true;
    const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(s=>({id:s.model,reasoning:true}))});models.setProvider(fake.provider);
    let opening=true;
    fake.setResponses(Array.from({length:10},()=> (_context,_,__,model)=>{
      if(model.id===defaults.theater.model&&opening){
        opening=false;
        return fauxAssistantMessage(fauxToolCall('assign_task_group',{name:'Breakout',actors:['ship'],order:'Force the strait.'}),{stopReason:'toolUse'});
      }
      return fauxAssistantMessage('Acknowledged.');
    }));
    const nextReply=(thread:string)=>new Promise<void>((ok,fail)=>{
      const timer=setTimeout(()=>{live.off('chat',listen);fail(Error(`No reply from ${thread}`));},3000);
      function listen(l:ChatLine){if(l.thread===thread&&l.event==='agent_reply'){clearTimeout(timer);live.off('chat',listen);ok();}}live.on('chat',listen);
    });
    theater=await openTheater(live,dir,models,defaults,live.state.session!,()=>0);
    // Sensors settle at 432.5s; Theater must wait 30s from scene start (458.7s) rather than waking at 430.5s.
    await bridge.observation(snap(2,432.5,[hostile('track-7002',43.2)]));
    await new Promise(r=>setTimeout(r,80));
    assert.equal(live.chat.filter(l=>l.thread==='Theater'&&l.event==='agent_prompt').length,0,'Theater waits 30s from restarted scene start');

    const opened=Promise.all([nextReply('Theater'),nextReply('Breakout')]);
    await bridge.observation(snap(3,459.0,[hostile('track-7002',43.2)]));
    await opened;
    // Snapshot immediately after assign_task_group must NOT emit a stale contact_became_relevant for track-7002 already in the opening baseline.
    const breakoutPromptsAfterOpen=live.chat.filter(l=>l.thread==='Breakout'&&l.event==='agent_prompt').length;
    await bridge.observation(snap(4,460.0,[hostile('track-7002',43.2)]));
    await new Promise(r=>setTimeout(r,80));
    assert.equal(live.chat.filter(l=>l.thread==='Breakout'&&l.event==='agent_prompt').length,breakoutPromptsAfterOpen,
      'already-visible opening contact does not trigger a stale contact_became_relevant on snapshot N+1');

    // A hit is delivered once in event_context.recent_unit_events, then NOT repeated on a later event_context wake while still in the native buffer.
    const hit1={sequence:10,kind:'own_unit_hit',actor_id:'ship',simulation_s:500};
    const hitReply=nextReply('Breakout');
    await bridge.observation(snap(5,500,[hostile('track-7002',43.2)],[hit1]));
    await hitReply;
    const hitPrompt=JSON.parse(live.chat.filter(l=>l.thread==='Breakout'&&l.event==='agent_prompt').at(-1)!.text.split('\n')[1]);
    assert.deepEqual(hitPrompt.event_context.recent_unit_events,[hit1]);

    const newContactReply=nextReply('Breakout');
    await bridge.observation(snap(6,540,[hostile('track-7002',43.2),hostile('track-7006',43.25)],[hit1]));
    await newContactReply;
    const secondPrompt=JSON.parse(live.chat.filter(l=>l.thread==='Breakout'&&l.event==='agent_prompt').at(-1)!.text.split('\n')[1]);
    assert.equal(secondPrompt.triggering_events[0].track_id,'track-7006');
    assert.equal(secondPrompt.event_context.recent_unit_events,undefined,'previously delivered own_unit_hit is not repeated in later event_context');

    // A newer hit with higher sequence IS delivered.
    const hit2={sequence:11,kind:'own_unit_hit',actor_id:'ship',simulation_s:580};
    const hit2Reply=nextReply('Breakout');
    await bridge.observation(snap(7,580,[hostile('track-7002',43.2),hostile('track-7006',43.25)],[hit1,hit2]));
    await hit2Reply;
    const thirdPrompt=JSON.parse(live.chat.filter(l=>l.thread==='Breakout'&&l.event==='agent_prompt').at(-1)!.text.split('\n')[1]);
    assert.deepEqual(thirdPrompt.event_context.recent_unit_events,[hit2]);
  }finally{await theater?.close();live.close();bridge.socket.destroy();await rm(dir,{recursive:true,force:true});}
});

test('destroyed or departed actors are pruned from surviving rosters and do not block release_units from closing the group',{timeout:10000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-prune-roster-')),session='prune-roster';await mkdir(join(dir,'matches'));
  const live=new LiveSession(dir,dir);live.state={phase:'live',title:'Prune fixture',briefing:'',description:'',session};live.playEnabled=true;
  let ownUnits:Row[]=[{actor_id:'A'},{actor_id:'B'},{actor_id:'C'}];
  const advance=(seq:number,events:Row[]=[])=>{
    live.snapshot={session_id:'prune-link',scene_generation:1,simulation_s:seq,simulation_rate:1,snapshot_sequence:seq,contacts:[],own_units:ownUnits,battlefield_events:events};
    live.emit('snapshot',live.snapshot);
  };advance(40);
  const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(s=>({id:s.model,reasoning:true}))});models.setProvider(fake.provider);
  let assigned=false,releaseTriggered=false,releaseResult:Row|undefined;
  fake.setResponses(Array.from({length:16},()=>(context,_,__,model)=>{
    const last=context.messages.at(-1);
    if(model.id===defaults.theater.model){
      if(!assigned){assigned=true;return fauxAssistantMessage(fauxToolCall('assign_task_group',{name:'Strike',actors:['A','B','C'],order:'Attack.'}),{stopReason:'toolUse'});}
      return fauxAssistantMessage('Noted.');
    }
    if(last?.role==='toolResult'&&releaseTriggered){
      const txt=last.content.find(b=>b.type==='text');if(txt)releaseResult=JSON.parse(txt.text);
      return fauxAssistantMessage('Released.');
    }
    if(releaseTriggered&&last?.role==='user'){
      return fauxAssistantMessage(fauxToolCall('release_units',{actors:['A'],handoff:'Only A survives.'}),{stopReason:'toolUse'});
    }
    return fauxAssistantMessage('Standing by.');
  }));
  const nextReply=(thread:string)=>new Promise<void>((ok,fail)=>{
    const timer=setTimeout(()=>{live.off('chat',listen);fail(Error(`No reply from ${thread}`));},3000);
    function listen(l:ChatLine){if(l.thread===thread&&l.event==='agent_reply'){clearTimeout(timer);live.off('chat',listen);ok();}}live.on('chat',listen);
  });
  const theater=await openTheater(live,dir,models,defaults,session,()=>0);
  try{
    const opened=Promise.all([nextReply('Theater'),nextReply('Strike')]);
    await theater.send('Assign Strike.','assign-prune');await opened;
    assert.deepEqual(live.owners,{A:'Strike',B:'Strike',C:'Strike'});

    // B is destroyed (removed from own_units); C has damage_state: destroyed.
    // On the next tick, Strike receives the loss notice, then B and C are pruned automatically from the surviving roster.
    ownUnits=[{actor_id:'A'},{actor_id:'C',tactical_state:{damage_state:'destroyed'}}];
    const lost=Promise.all([nextReply('Theater'),nextReply('Strike')]);
    advance(50,[{sequence:1,kind:'own_unit_destroyed',actor_id:'B',label:'Ship B',simulation_s:50}]);
    await lost;
    // Wait a microtask for pruneDepartedActors at the end of tick() to settle.
    await new Promise(r=>setTimeout(r,30));
    assert.deepEqual(live.owners,{A:'Strike'},'dead B and C pruned automatically while survivor A stays assigned');

    // Releasing surviving A ends the assignment cleanly (remaining: []).
    releaseTriggered=true;
    const closed=nextReply('Strike');
    advance(55,[{sequence:2,kind:'own_unit_hit',actor_id:'A',simulation_s:55}]);
    await closed;
    assert.deepEqual(releaseResult?.remaining,[],'release_units ends assignment with empty remaining');
    assert.deepEqual(live.owners,{});
  }finally{await theater.close();live.close();await rm(dir,{recursive:true,force:true});}
});

test('returning aircraft landings batch up to 4 planes per flight, flush on deck clear or timeout, and never hold non-landing alerts',{timeout:10000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-landing-batch-')),session='landing-batch';await mkdir(join(dir,'matches'));
  const live=new LiveSession(dir,dir);live.state={phase:'live',title:'Landing batch fixture',briefing:'',description:'',session};
  live.playEnabled=true;
  const cv=(landing_in_progress:boolean)=>({actor_id:'cv-1',kind:1,speed_knots:20,position:{latitude_deg:0,longitude_deg:0},
    tactical_state:{flight_deck:{deck_kind:'carrier',landing_in_progress}}});
  const jet=(id:string,name:string,activity='Default')=>({actor_id:id,kind:3,speed_knots:200,identity:{display_name:name},position:{latitude_deg:0,longitude_deg:0},
    tactical_state:{in_flight:true,activity}});
  const allAir=[
    ['a1','Korshun 1'],['a2','Korshun 2'],['a3','Korshun 3'],['a4','Korshun 4'],
    ['b1','Vyuga 1'],['b2','Vyuga 2'],['c1','Nalim 1'],
    ['d1','Yastreb 1'],['d2','Yastreb 2'],['e1','Berkut 1'],['e2','Berkut 2'],
  ] as const;
  const landed=new Set<string>();
  const fleet=(landing:boolean,returning:readonly string[]=[])=>[
    cv(landing),
    ...allAir.filter(([id])=>!landed.has(id)).map(([id,name])=>jet(id,name,returning.includes(id)?'ReturnToBase':'Default')),
  ];
  let seq=0,evSeq=0;
  const advance=(t:number,own_units:Row[],battlefield_events:Row[]=[])=>{
    live.snapshot={session_id:'link',scene_generation:1,simulation_s:t,simulation_rate:1,snapshot_sequence:++seq,contacts:[],own_units,battlefield_events};
    live.emit('snapshot',live.snapshot);
  };
  advance(0,fleet(true,['a1','a2','a3','a4']));
  const models=createModels(),fake=fauxProvider({models:[{id:defaults.theater.model,reasoning:true}]});models.setProvider(fake.provider);
  const prompts:string[]=[];
  fake.setResponses(Array.from({length:12},()=>async({messages})=>{
    prompts.push(String(messages.at(-1)?.content??''));
    return fauxAssistantMessage('Noted.');
  }));
  const nextReply=()=>new Promise<ChatLine>((ok,fail)=>{
    const timer=setTimeout(()=>{live.off('chat',listen);fail(Error('Missing Theater reply'));},3000);
    function listen(line:ChatLine){if(line.event==='agent_reply'&&line.thread==='Theater'){clearTimeout(timer);live.off('chat',listen);ok(line);}}
    live.on('chat',listen);
  });
  const theater=await openTheater(live,dir,models,defaults,session,()=>0);
  try{
    const opening=nextReply();
    advance(30,fleet(true,['a1','a2','a3','a4']));
    await opening;
    assert.equal(prompts.length,1);

    // 4-ship return: landings 1, 2, 3 hold while landing_in_progress=true; landing 4 flushes immediately as one 4-plane batch.
    landed.add('a1');advance(100,fleet(true,['a2','a3','a4']),[{sequence:++evSeq,kind:'own_aircraft_landed',actor_id:'a1',simulation_s:100}]);
    landed.add('a2');advance(160,fleet(true,['a3','a4']),[{sequence:++evSeq,kind:'own_aircraft_landed',actor_id:'a2',simulation_s:160}]);
    landed.add('a3');advance(220,fleet(true,['a4']),[{sequence:++evSeq,kind:'own_aircraft_landed',actor_id:'a3',simulation_s:220}]);
    await new Promise(r=>setTimeout(r,80));
    assert.equal(prompts.length,1,'first three traps stay batched while recovery continues');
    const fourBatch=nextReply();
    landed.add('a4');advance(280,fleet(true),[{sequence:++evSeq,kind:'own_aircraft_landed',actor_id:'a4',simulation_s:280}]);
    await fourBatch;
    assert.deepEqual(JSON.parse(prompts.at(-1)!.split('\n')[1]).triggering_events.map((e:Row)=>e.actor_id),['a1','a2','a3','a4']);

    // 2-ship return: holds while landing_in_progress=true, flushes as soon as landing_in_progress clears.
    landed.add('b1');advance(320,fleet(true,['b2']),[{sequence:++evSeq,kind:'own_aircraft_landed',actor_id:'b1',simulation_s:320}]);
    landed.add('b2');advance(380,fleet(true),[{sequence:++evSeq,kind:'own_aircraft_landed',actor_id:'b2',simulation_s:380}]);
    await new Promise(r=>setTimeout(r,80));
    assert.equal(prompts.length,2,'2-ship return waits while deck still reports landing_in_progress');
    const twoBatch=nextReply();
    advance(410,fleet(false));
    await twoBatch;
    assert.deepEqual(JSON.parse(prompts.at(-1)!.split('\n')[1]).triggering_events.map((e:Row)=>e.actor_id),['b1','b2']);

    // Solo landing with deck clear wakes immediately without waiting.
    const solo=nextReply();
    landed.add('c1');advance(430,fleet(false),[{sequence:++evSeq,kind:'own_aircraft_landed',actor_id:'c1',simulation_s:430}]);
    await solo;
    assert.deepEqual(JSON.parse(prompts.at(-1)!.split('\n')[1]).triggering_events.map((e:Row)=>e.actor_id),['c1']);

    // Stalled recovery flushes automatically after 120s settle gap.
    landed.add('d1');advance(450,fleet(true,['d2']),[{sequence:++evSeq,kind:'own_aircraft_landed',actor_id:'d1',simulation_s:450}]);
    await new Promise(r=>setTimeout(r,80));
    assert.equal(prompts.length,4,'stalled recovery holds before 120s gap');
    const timeoutFlush=nextReply();
    advance(571,fleet(true,['d2']));
    await timeoutFlush;
    assert.deepEqual(JSON.parse(prompts.at(-1)!.split('\n')[1]).triggering_events.map((e:Row)=>e.actor_id),['d1']);

    // A non-landing alert flushes a held landing batch immediately.
    landed.add('e1');advance(610,fleet(true,['e2']),[{sequence:++evSeq,kind:'own_aircraft_landed',actor_id:'e1',simulation_s:610}]);
    await new Promise(r=>setTimeout(r,80));
    assert.equal(prompts.length,5);
    const mixed=nextReply();
    landed.add('e2');advance(615,fleet(true),[{sequence:++evSeq,kind:'own_unit_destroyed',actor_id:'e2',label:'Berkut 2',simulation_s:615}]);
    await mixed;
    assert.deepEqual(JSON.parse(prompts.at(-1)!.split('\n')[1]).triggering_events.map((e:Row)=>e.kind),['own_aircraft_landed','own_unit_destroyed']);
  }finally{await theater.close();live.close();await rm(dir,{recursive:true,force:true});}
});

test('ordering a destroyed or vanished unit reports unit unavailability instead of another commander',{timeout:10000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-dead-order-')),session='dead-order';await mkdir(join(dir,'matches'));
  const live=new LiveSession(dir,dir);live.state={phase:'live',title:'Dead unit order fixture',briefing:'',description:'',session};
  live.playEnabled=true;
  let seq=0;
  const setSnap=(t:number,own_units:Row[],battlefield_events:Row[]=[])=>{
    live.snapshot={session_id:'link',scene_generation:1,simulation_s:t,simulation_rate:1,snapshot_sequence:++seq,contacts:[],own_units,battlefield_events};
    live.emit('snapshot',live.snapshot);
  };
  setSnap(10,[{actor_id:'A'},{actor_id:'B'},{actor_id:'C'},{actor_id:'D'},{actor_id:'E'}]);
  const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(s=>({id:s.model,reasoning:true}))});models.setProvider(fake.provider);
  let theaterTurn=0,taskTurn=0;
  const errors:string[]=[];
  fake.setResponses(Array.from({length:12},()=>async({messages},_,__,model)=>{
    const last=messages.at(-1);
    if(last?.role==='toolResult'&&last.isError)errors.push(JSON.stringify(last.content));
    if(model.id===defaults.theater.model){
      if(theaterTurn++===0)return fauxAssistantMessage(fauxToolCall('assign_task_group',{name:'Strike',actors:['A','B','C','D','E'],order:'Strike.'}),{stopReason:'toolUse'});
      if(theaterTurn===2){
        return fauxAssistantMessage([
          fauxToolCall('assign_task_group',{name:'Strike',actors:['A','D'],order:'Reassign.'}),
          fauxToolCall('assign_task_group',{name:'Strike',actors:['A','E'],order:'Reassign.'}),
        ],{stopReason:'toolUse'});
      }
      return fauxAssistantMessage('Assigned.');
    }
    if(taskTurn++===0){
      // B vanished without an event; C is still in own_units with damage_state=destroyed;
      // D vanished with own_unit_destroyed; E vanished with own_aircraft_landed.
      setSnap(20,[{actor_id:'A'},{actor_id:'C',tactical_state:{damage_state:'destroyed'}}],[
        {sequence:1,kind:'own_unit_destroyed',actor_id:'D',label:'Ship D',simulation_s:19},
        {sequence:2,kind:'own_aircraft_landed',actor_id:'E',simulation_s:19},
      ]);
      return fauxAssistantMessage([
        fauxToolCall('act',{actor_id:'B',action:{op:'set_doctrine',value:'hold'}}),
        fauxToolCall('act',{actor_id:'C',action:{op:'set_doctrine',value:'hold'}}),
        fauxToolCall('act',{actor_id:'D',action:{op:'set_doctrine',value:'hold'}}),
        fauxToolCall('act',{actor_id:'E',action:{op:'set_doctrine',value:'hold'}}),
        fauxToolCall('release_units',{actors:['D'],handoff:'Lost.'}),
      ],{stopReason:'toolUse'});
    }
    return fauxAssistantMessage('Handled.');
  }));
  const waitReply=(thread:string)=>new Promise<void>((ok,fail)=>{
    const timer=setTimeout(()=>{live.off('chat',listen);fail(Error(`No reply from ${thread}`));},3000);
    function listen(l:ChatLine){if(l.thread===thread&&l.event==='agent_reply'){clearTimeout(timer);live.off('chat',listen);ok();}}live.on('chat',listen);
  });
  const theater=await openTheater(live,dir,models,defaults,session,()=>0);
  try{
    const done=Promise.all([waitReply('Theater'),waitReply('Strike')]);
    await theater.send('Assign Strike.','assign-dead');
    await done;
    const theaterCheck=waitReply('Theater');
    await theater.send('Reassign Strike.','reassign-dead');
    await theaterCheck;
    const refused=live.chat.filter(l=>l.event==='agent_tool_refused'&&l.thread==='Strike').map(l=>l.text);
    assert.deepEqual(refused,[
      'Unit is not on the current plot (destroyed, landed, or unknown)',
      'Unit is destroyed',
      'Unit is destroyed',
      'Unit has already landed',
      'Cannot release destroyed unit: D',
    ]);
    const theaterRefused=live.chat.filter(l=>l.event==='agent_tool_refused'&&l.thread==='Theater').map(l=>l.text);
    assert.deepEqual(theaterRefused,[
      'Cannot assign destroyed unit: D',
      'Cannot assign landed aircraft: E',
    ]);
    assert.equal(errors.some(e=>e.includes('different commander')),false);
  }finally{await theater.close();live.close();await rm(dir,{recursive:true,force:true});}
});

test('delegated task group receives all batched landings even after pruneDepartedActors removes earlier traps',{timeout:10000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-task-land-batch-')),session='task-land-batch';await mkdir(join(dir,'matches'));
  const live=new LiveSession(dir,dir);live.state={phase:'live',title:'Task landing batch',briefing:'',description:'',session};
  live.playEnabled=true;
  const cv=(landing_in_progress:boolean)=>({actor_id:'cv-1',kind:1,speed_knots:20,position:{latitude_deg:0,longitude_deg:0},
    tactical_state:{flight_deck:{deck_kind:'carrier',landing_in_progress}}});
  const jet=(id:string,name:string)=>({actor_id:id,kind:3,speed_knots:200,identity:{display_name:name},position:{latitude_deg:0,longitude_deg:0},
    tactical_state:{in_flight:true,activity:'ReturnToBase'}});
  let seq=0,evSeq=0;
  const advance=(t:number,own_units:Row[],battlefield_events:Row[]=[])=>{
    live.snapshot={session_id:'link',scene_generation:1,simulation_s:t,simulation_rate:1,snapshot_sequence:++seq,contacts:[],own_units,battlefield_events};
    live.emit('snapshot',live.snapshot);
  };
  advance(0,[cv(true),jet('f1','Berkut 1'),jet('f2','Berkut 2')]);
  const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(s=>({id:s.model,reasoning:true}))});models.setProvider(fake.provider);
  let assigned=false;
  const taskPrompts:string[]=[];
  fake.setResponses(Array.from({length:12},()=>async({messages},_,__,model)=>{
    if(model.id===defaults.theater.model){
      if(!assigned){assigned=true;return fauxAssistantMessage(fauxToolCall('assign_task_group',{name:'CAP',actors:['f1','f2'],order:'Recover.'}),{stopReason:'toolUse'});}
      return fauxAssistantMessage('Noted.');
    }
    taskPrompts.push(String(messages.at(-1)?.content??''));
    return fauxAssistantMessage('CAP noted.');
  }));
  const waitReply=(thread:string)=>new Promise<void>((ok,fail)=>{
    const timer=setTimeout(()=>{live.off('chat',listen);fail(Error(`No reply from ${thread}`));},3000);
    function listen(l:ChatLine){if(l.thread===thread&&l.event==='agent_reply'){clearTimeout(timer);live.off('chat',listen);ok();}}live.on('chat',listen);
  });
  const theater=await openTheater(live,dir,models,defaults,session,()=>0);
  try{
    const openDone=Promise.all([waitReply('Theater'),waitReply('CAP')]);
    await theater.send('Assign CAP.','assign-cap');
    await openDone;
    assert.equal(taskPrompts.length,1);

    // f1 lands and vanishes; pruneDepartedActors removes f1 from CAP while CAP's landing batch holds for f2.
    advance(60,[cv(true),jet('f2','Berkut 2')],[{sequence:++evSeq,kind:'own_aircraft_landed',actor_id:'f1',simulation_s:60}]);
    await new Promise(r=>setTimeout(r,80));
    assert.equal(taskPrompts.length,1,'CAP holds f1 landing while f2 is still returning');
    assert.deepEqual(live.owners,{f2:'CAP'},'f1 was pruned from CAP roster');

    // f2 lands; CAP flushes immediately with BOTH f1 and f2 even though f1 was pruned on the previous tick.
    const capLanded=waitReply('CAP');
    advance(120,[cv(true)],[{sequence:++evSeq,kind:'own_aircraft_landed',actor_id:'f2',simulation_s:120}]);
    await capLanded;
    assert.deepEqual(JSON.parse(taskPrompts.at(-1)!.split('\n')[1]).triggering_events.map((e:Row)=>e.actor_id),['f1','f2']);
  }finally{await theater.close();live.close();await rm(dir,{recursive:true,force:true});}
});

test('inoperable or player-controlled decks never stall landing batches and landedOwner clears on group dissolution',{timeout:10000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-land-edge-')),session='land-edge';await mkdir(join(dir,'matches'));
  const live=new LiveSession(dir,dir);live.state={phase:'live',title:'Landing edge fixture',briefing:'',description:'',session};
  live.playEnabled=true;
  const cv=(id:string,extra:Row={})=>({actor_id:id,kind:1,speed_knots:20,position:{latitude_deg:0,longitude_deg:0},
    ...extra,tactical_state:{flight_deck:{deck_kind:'carrier',landing_in_progress:true,...(extra.flight_deck??{})}}});
  const jet=(id:string)=>({actor_id:id,kind:3,speed_knots:200,position:{latitude_deg:0,longitude_deg:0},
    tactical_state:{in_flight:true,activity:'ReturnToBase'}});
  let seq=0,evSeq=0;
  const advance=(t:number,own_units:Row[],battlefield_events:Row[]=[])=>{
    live.snapshot={session_id:'link',scene_generation:1,simulation_s:t,simulation_rate:1,snapshot_sequence:++seq,contacts:[],own_units,battlefield_events};
    live.emit('snapshot',live.snapshot);
  };
  const cvPlayer=cv('cv-p',{player_controlled:true});
  advance(0,[cv('cv-1'),cvPlayer,jet('a1'),jet('a2'),jet('b1'),jet('b2')]);
  const models=createModels(),fake=fauxProvider({models:[{id:defaults.theater.model,reasoning:true}]});models.setProvider(fake.provider);
  const prompts:string[]=[];
  fake.setResponses(Array.from({length:8},()=>async({messages})=>{prompts.push(String(messages.at(-1)?.content??''));return fauxAssistantMessage('Noted.');}));
  const nextReply=()=>new Promise<ChatLine>((ok,fail)=>{
    const timer=setTimeout(()=>{live.off('chat',listen);fail(Error('Missing Theater reply'));},3000);
    function listen(l:ChatLine){if(l.event==='agent_reply'&&l.thread==='Theater'){clearTimeout(timer);live.off('chat',listen);ok(l);}}
    live.on('chat',listen);
  });
  const theater=await openTheater(live,dir,models,defaults,session,()=>0);
  try{
    const opening=nextReply();advance(30,[cv('cv-1'),cvPlayer,jet('a1'),jet('a2'),jet('b1'),jet('b2')]);await opening;
    // Inoperable AI deck (while player-controlled deck still has landing_in_progress=true) flushes immediately even without deck_actor_id.
    const inop=nextReply();
    advance(60,[cv('cv-1',{flight_deck:{inoperable:true}}),cvPlayer,jet('a2'),jet('b1'),jet('b2')],[{sequence:++evSeq,kind:'own_aircraft_landed',actor_id:'a1',simulation_s:60}]);
    await inop;
    assert.deepEqual(JSON.parse(prompts.at(-1)!.split('\n')[1]).triggering_events.map((e:Row)=>e.actor_id),['a1']);
    // Only player-controlled deck left with landing_in_progress=true does not stall AI landings.
    const playerDeck=nextReply();
    advance(90,[cvPlayer,jet('b1'),jet('b2')],[{sequence:++evSeq,kind:'own_aircraft_landed',actor_id:'a2',simulation_s:90}]);
    await playerDeck;
    assert.deepEqual(JSON.parse(prompts.at(-1)!.split('\n')[1]).triggering_events.map((e:Row)=>e.actor_id),['a2']);
  }finally{await theater.close();live.close();await rm(dir,{recursive:true,force:true});}

  // MissionEvents unit check: landedOwner is not recorded for 'Player' and is cleared when a group dissolves.
  const events=new MissionEvents();
  events.setOwners({p1:'CAP',u1:'Player'});
  const f1={session_id:'link',scene_generation:1,simulation_s:1,snapshot_sequence:1,contacts:[],own_units:[{actor_id:'p1'},{actor_id:'u1',player_controlled:true}]};
  events.observe(f1,true);
  events.observe({...f1,simulation_s:2,snapshot_sequence:2,own_units:[],battlefield_events:[
    {sequence:1,kind:'own_aircraft_landed',actor_id:'p1',simulation_s:2},
    {sequence:2,kind:'own_aircraft_landed',actor_id:'u1',simulation_s:2},
  ]},true);
  assert.deepEqual(events.pending(0,()=>false,false,undefined,'CAP').immediate.map(e=>e.actor_id),['p1']);
  assert.deepEqual(events.pending(0,()=>false,false,undefined,'Player').immediate,[]);
  // Dissolving CAP clears landedOwner so a recreated group reusing the name 'CAP' never inherits stale landings.
  events.setOwners({});
  events.setOwners({p2:'CAP'});
  assert.deepEqual(events.pending(0,id=>id==='p2',false,undefined,'CAP').immediate,[]);
});

test('Theater receives deck_group_ready and task group wakes on plan wake_on_arrival leg',{timeout:10000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-event-gaps-')),session='event-gaps';await mkdir(join(dir,'matches'));
  const live=new LiveSession(dir,dir);live.state={phase:'live',title:'Event gaps fixture',briefing:'',description:'',session};
  live.playEnabled=true;
  const ip={latitude_deg:15,longitude_deg:25},target={latitude_deg:16,longitude_deg:26};
  const sentBodies:Row[]=[];
  live.issueMovement=async(_s,_a,_t,_l,command_id,body)=>{sentBodies.push(body as Row);return {command_id,task_id:'route-1',stage:4,reason_code:'native_route_queued',simulation_s:live.snapshot?.simulation_s??0};};
  const ddg=(phase:string)=>({actor_id:'ddg-1',kind:1,identity:{display_name:'Spruance'},position:{latitude_deg:14,longitude_deg:24},
    tactical_state:{flight_deck:{deck_kind:'helipad',pending_groups:[{launch_id:'l-1',name:'SH-60B',loadout_name:'ASW',count:1,phase,launch_allowed:false}]}}});
  const jet=()=>({actor_id:'jet-1',kind:3,identity:{display_name:'A-6E 1'},position:{latitude_deg:14,longitude_deg:24},
    tactical_state:{in_flight:true,activity:'Loitering'}});
  let seq=0;
  const advance=(t:number,phase:string,battlefield_events:Row[]=[])=>{
    live.snapshot={session_id:'link',scene_generation:1,simulation_s:t,simulation_rate:1,snapshot_sequence:++seq,contacts:[],own_units:[ddg(phase),jet()],battlefield_events};
    live.emit('snapshot',live.snapshot);
  };
  advance(0,'preparing');
  const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(s=>({id:s.model,reasoning:true}))});models.setProvider(fake.provider);
  const theaterPrompts:string[]=[],strikePrompts:string[]=[];
  let assigned=false,planned=false;
  fake.setResponses(Array.from({length:12},()=>(context,_,__,model)=>{
    const last=context.messages.at(-1);
    const text=String(last?.content??'');
    if(model.id===defaults.theater.model){
      theaterPrompts.push(text);
      if(!assigned){
        assigned=true;
        return fauxAssistantMessage(fauxToolCall('assign_task_group',{name:'Strike',role:'strike',actors:['ddg-1','jet-1'],order:'Strike target.'}),{stopReason:'toolUse'});
      }
      return fauxAssistantMessage('Deck checked.');
    }
    strikePrompts.push(text);
    if(!planned&&last?.role==='user'){
      planned=true;
      return fauxAssistantMessage(fauxToolCall('plan',{actor_id:'jet-1',legs:[{point:ip,wake_on_arrival:true},{point:target}]}),{stopReason:'toolUse'});
    }
    return fauxAssistantMessage('Roger.');
  }));
  const waitReply=(thread:string)=>new Promise<void>((ok,fail)=>{
    const timer=setTimeout(()=>{live.off('chat',listen);fail(Error(`No reply from ${thread}`));},3000);
    function listen(l:ChatLine){if(l.thread===thread&&l.event==='agent_reply'){clearTimeout(timer);live.off('chat',listen);ok();}}live.on('chat',listen);
  });
  const theater=await openTheater(live,dir,models,defaults,session,()=>0);
  try{
    const opening=Promise.all([waitReply('Theater'),waitReply('Strike')]);
    advance(30,'preparing');
    await opening;
    assert.equal(sentBodies.length,1);
    assert.deepEqual(sentBodies[0].route_legs,[{point:ip},{point:target}],'wire payload strips wake_on_arrival');

    // Deck group becomes ready -> wakes Theater with launch_id/aircraft_name/loadout_name AND pending_groups in event_context, NOT Strike.
    const strikeCountBeforeDeck=strikePrompts.length;
    const deckWoke=waitReply('Theater');
    advance(40,'ready');
    await deckWoke;
    await new Promise(r=>setTimeout(r,40));
    assert.equal(strikePrompts.length,strikeCountBeforeDeck,'Strike must not wake for Theater deck_group_ready');
    const deckPacket=JSON.parse(theaterPrompts.at(-1)!.split('\n')[1]);
    assert.deepEqual(deckPacket.triggering_events[0],{kind:'deck_group_ready',simulation_s:40,deck_actor_id:'ddg-1',name:'Spruance',launch_id:'l-1',aircraft_name:'SH-60B',loadout_name:'ASW',count:1});
    assert.equal(deckPacket.event_context.units['ddg-1'].flight_deck.pending_groups[0].launch_id,'l-1','deck_group_ready event_context includes full pending_groups for the ready deck');

    // Jet reaches IP (plain leg marked wake_on_arrival: true) -> wakes Strike immediately.
    const ipWoke=waitReply('Strike');
    advance(60,'ready',[{sequence:1,kind:'waypoint_arrived',actor_id:'jet-1',task_id:'route-1',simulation_s:60,waypoint:ip}]);
    await ipWoke;
    const ipEvent=JSON.parse(strikePrompts.at(-1)!.split('\n')[1]).triggering_events[0];
    assert.equal(ipEvent.kind,'waypoint_arrived');
    assert.equal(ipEvent.wake_on_arrival,true);
  }finally{await theater.close();live.close();await rm(dir,{recursive:true,force:true});}
});

test('Theater wakes with full closing_threat reasons and exposed unit in event_context when hostile closes on Theater AEW',{timeout:10000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-theater-aew-')),session='theater-aew';await mkdir(join(dir,'matches'));
  const live=new LiveSession(dir,dir);live.state={phase:'live',title:'Theater AEW fixture',briefing:'',description:'',session};
  live.playEnabled=true;
  const e2c={actor_id:'e2c-1',kind:3,identity:{display_name:'E-2C Hawkeye'},position:{latitude_deg:0,longitude_deg:0},
    tactical_state:{in_flight:true,activity:'Loitering'}};
  const bandit=(lon:number)=>({track_id:'track-mig',affiliation:3,location_kind:1,position_estimate:{latitude_deg:0,longitude_deg:lon},
    age_sim_s:1,uncertainty_radius_nmi:0.1,reported_motion:{speed_knots:650},details:{identification:1,track_state:1,reported_type:'aircraft'}});
  let seq=0;
  const advance=(t:number,contacts:Row[])=>{
    live.snapshot={session_id:'link',scene_generation:1,simulation_s:t,simulation_rate:1,snapshot_sequence:++seq,contacts,own_units:[e2c],battlefield_events:[]};
    live.emit('snapshot',live.snapshot);
  };
  advance(0,[bandit(90/60)]);
  const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(s=>({id:s.model,reasoning:true}))});models.setProvider(fake.provider);
  const theaterPrompts:string[]=[];
  fake.setResponses(Array.from({length:6},()=>(context)=>{
    theaterPrompts.push(String(context.messages.at(-1)?.content??''));
    return fauxAssistantMessage('Turning E-2C away.');
  }));
  const waitTheater=()=>new Promise<void>((ok,fail)=>{
    const timer=setTimeout(()=>{live.off('chat',listen);fail(Error('No Theater reply'));},3000);
    function listen(l:ChatLine){if(l.thread==='Theater'&&l.event==='agent_reply'){clearTimeout(timer);live.off('chat',listen);ok();}}live.on('chat',listen);
  });
  const theater=await openTheater(live,dir,models,defaults,session,()=>0);
  try{
    const opening=waitTheater();
    advance(30,[bandit(80/60)]);
    await opening;

    // Bandit closes inside 60 nmi of Theater-held E-2C -> wakes Theater with full closing_threat reasons AND e2c-1 in event_context.
    const woke=waitTheater();
    advance(40,[bandit(55/60)]);
    await woke;
    const packet=JSON.parse(theaterPrompts.at(-1)!.split('\n')[1]);
    assert.equal(packet.triggering_events[0].kind,'contact_became_relevant');
    assert.deepEqual(packet.triggering_events[0].reasons,[{kind:'closing_threat',tier:'outer',exposed_actor_ids:['e2c-1'],vulnerable_actor_ids:['e2c-1'],min_distance_nmi:55}]);
    assert.ok(packet.event_context.units['e2c-1'],'event_context includes exposed Theater AEW unit');
    assert.ok(packet.event_context.contacts['track-mig'],'event_context includes closing hostile track');
  }finally{await theater.close();live.close();await rm(dir,{recursive:true,force:true});}
});

test('event_context retains recently dormant nearby hostile torpedoes for vessel groups and omits stale or distant ones',{timeout:10000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-torp-ctx-')),session='torp-ctx';await mkdir(join(dir,'matches'));
  const live=new LiveSession(dir,dir);live.state={phase:'live',title:'Fixture',briefing:'',description:'',session};live.playEnabled=true;
  const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(s=>({id:s.model,reasoning:true}))});
  models.setProvider(fake.provider);
  const point=(lon:number)=>({latitude_deg:0,longitude_deg:lon});
  const ship={actor_id:'ff-1',kind:1,identity:{display_name:'Naiad'},position:point(0),tactical_state:{damage_state:'undamaged'}};
  const helo={actor_id:'helo-1',kind:4,identity:{display_name:'Wasp'},position:point(0),tactical_state:{damage_state:'undamaged',in_flight:true}};
  const shore={track_id:'shore-1',affiliation:3,location_kind:1,position_estimate:point(0.5),age_sim_s:1,details:{reported_type:'land',identification:3,track_state:1}};
  const dormantTorp=(id:string,distNmi:number,age:number)=>({
    track_id:id,affiliation:3,location_kind:1,position_estimate:point(distNmi/60),age_sim_s:age,
    details:{reported_type:'torpedo',identification:3,track_state:2},
  });
  let seq=0;
  const advance=(s:number,contacts:Row[]=[],battlefield_events:Row[]=[])=>{
    live.snapshot={session_id:'fixture-link',scene_generation:1,simulation_s:s,simulation_rate:1,snapshot_sequence:++seq,own_units:[ship,helo],contacts,battlefield_events};
    live.emit('snapshot',live.snapshot);
  };
  advance(0,[shore]);
  let opening=true;
  fake.setResponses(Array.from({length:8},()=> (_ctx,_,__,model)=>{
    if(model.id===defaults.theater.model&&opening){
      opening=false;
      return fauxAssistantMessage([
        fauxToolCall('assign_task_group',{name:'SAG',actors:['ff-1'],order:'Transit.'}),
        fauxToolCall('assign_task_group',{name:'Helo',actors:['helo-1'],order:'Scout.'}),
      ],{stopReason:'toolUse'});
    }
    return fauxAssistantMessage('Acknowledged.');
  }));
  const nextReply=(thread:string)=>new Promise<void>((ok,fail)=>{
    const timer=setTimeout(()=>{live.off('chat',listen);fail(Error(`No reply from ${thread}`));},3000);
    function listen(l:ChatLine){if(l.thread===thread&&l.event==='agent_reply'){clearTimeout(timer);live.off('chat',listen);ok();}}live.on('chat',listen);
  });
  const theater=await openTheater(live,dir,models,defaults,session,()=>0);
  try{
    const ready=Promise.all([nextReply('Theater'),nextReply('SAG'),nextReply('Helo')]);
    advance(30,[shore]);
    await ready;

    // Trigger an unrelated event wake on SAG (own_unit_hit) while three dormant hostile torpedoes exist:
    // near+recent (1.2 nmi, 95s) -> included; stale (1.0 nmi, 220s) -> omitted; far (5.5 nmi, 40s) -> omitted.
    const torpContacts=[
      dormantTorp('torp-baffles',1.2,95),
      dormantTorp('torp-stale',1.0,220),
      dormantTorp('torp-far',5.5,40),
    ];
    const sagWoke=nextReply('SAG');
    advance(120,torpContacts,[{sequence:1,kind:'own_unit_hit',simulation_s:120,actor_id:'ff-1'}]);
    await sagWoke;
    const sagPrompt=live.chat.filter(l=>l.thread==='SAG'&&l.event==='agent_prompt').at(-1)!;
    const sagContacts=Object.keys(JSON.parse(sagPrompt.text.split('\n')[1]).event_context.contacts??{});
    assert.deepEqual(sagContacts,['torp-baffles'],'recent nearby dormant torpedo remains visible to vessel group during unrelated event wake');

    // Airborne-only group (Helo) does not pull in dormant torpedoes on its event wakes.
    const heloWoke=nextReply('Helo');
    advance(130,torpContacts,[{sequence:2,kind:'own_unit_hit',simulation_s:130,actor_id:'helo-1'}]);
    await heloWoke;
    const heloPrompt=live.chat.filter(l=>l.thread==='Helo'&&l.event==='agent_prompt').at(-1)!;
    const heloContacts=Object.keys(JSON.parse(heloPrompt.text.split('\n')[1]).event_context.contacts??{});
    assert.deepEqual(heloContacts,[],'airborne-only group omits dormant torpedoes from event_context');
  }finally{await theater.close();live.close();await rm(dir,{recursive:true,force:true});}
});

test('inherited_route_note appears only for the commander currently owning scenario/native waypoint_queue legs and clears when replaced',{timeout:10000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-theater-inherited-')),session='inherited';await mkdir(join(dir,'matches'));
  const live=new LiveSession(dir,dir);live.state={phase:'live',title:'Sub Duel',briefing:'Transit.',description:'',session};
  let seq=1;
  const subUnit=(source:'scenario'|'commander'):Record<string,unknown>=>({
    actor_id:'sub-1',kind:2,position:{latitude_deg:68,longitude_deg:-22},speed_knots:6,
    navigation:{availability:2,reason:0},maximum_waypoints:1,
    waypoint_queue:[{leg_id:'leg-1',source,kind:'navigate',started:true,point:{latitude_deg:68.1,longitude_deg:-22.5},...(source==='scenario'?{speed:'full',vertical:'shallow'}:{})}],
    ...(source==='commander'?{native_route:[{point:{latitude_deg:68.1,longitude_deg:-22.5},speed:'slow',vertical:'below_layer',started:true}]}:{}),
  });
  live.snapshot={session_id:'wire-inh',simulation_s:0,simulation_rate:1,snapshot_sequence:seq,contacts:[],own_units:[subUnit('scenario')]};
  live.playEnabled=true;
  const models=createModels(),faux=fauxProvider({models:[defaults.theater,defaults.fleet].map(s=>({id:s.model,reasoning:true}))});models.setProvider(faux.provider);
  const calls=(name:string,args:Parameters<typeof fauxToolCall>[1])=>fauxAssistantMessage(fauxToolCall(name,args),{stopReason:'toolUse'});
  let theaterTurn=0,subTurn=0;
  let theaterOpeningPacket:Record<string,unknown>|undefined,subOpeningPacket:Record<string,unknown>|undefined,subAfterReplacePacket:Record<string,unknown>|undefined;
  faux.setResponses(Array.from({length:12},()=>(context,_,__,model)=>{
    const lastUser=[...context.messages].reverse().find(m=>m.role==='user');
    const txt=lastUser&&typeof lastUser.content==='string'?lastUser.content:'';
    if(model.id===defaults.theater.model){
      if(theaterTurn===0&&txt.includes('battlefield_baseline')){
        theaterOpeningPacket=JSON.parse(txt.slice(txt.indexOf('{')));
        theaterTurn++;
        return calls('assign_task_group',{name:'Alpha Sub',role:'submarine',actors:['sub-1'],order:'Transit quietly'});
      }
      theaterTurn++;
      return fauxAssistantMessage('Delegated.');
    }
    if(subTurn===0&&txt.includes('battlefield_baseline')){
      subOpeningPacket=JSON.parse(txt.slice(txt.indexOf('{')));
      subTurn++;
      return fauxAssistantMessage('On station.');
    }
    if(txt.includes('battlefield_delta')||txt.includes('battlefield_baseline'))subAfterReplacePacket=JSON.parse(txt.slice(txt.indexOf('{')));
    subTurn++;
    return fauxAssistantMessage('Updated.');
  }));
  const nextReply=(thread:string)=>new Promise<void>((ok,fail)=>{
    const timer=setTimeout(()=>fail(Error(`Timeout waiting for ${thread}`)),5000);
    const onChat=(line:ChatLine)=>{if(line.event==='agent_reply'&&line.thread===thread){clearTimeout(timer);live.off('chat',onChat);ok();}};
    live.on('chat',onChat);
  });
  let now=0;
  const theater=await openTheater(live,dir,models,{...defaults,fleet:{...defaults.fleet,reviewIntervalSeconds:120}},session,()=>now);
  try{
    const opening=Promise.all([nextReply('Theater'),nextReply('Alpha Sub')]);
    live.snapshot={...live.snapshot!,simulation_s:30,snapshot_sequence:++seq};live.emit('snapshot',live.snapshot);
    await opening;
    assert.ok(typeof (theaterOpeningPacket?.battlefield_baseline as Record<string,unknown>)?.state==='object');
    assert.ok(typeof ((theaterOpeningPacket!.battlefield_baseline as Record<string,Record<string,unknown>>).state.inherited_route_note)==='string',
      'Theater baseline includes inherited_route_note while owning a scenario-routed unit');
    assert.ok(typeof ((subOpeningPacket!.battlefield_baseline as Record<string,Record<string,unknown>>).state.inherited_route_note)==='string',
      'Task group baseline includes inherited_route_note when assigned a scenario-routed unit');

    // Replace the scenario leg with a commander leg and trigger a scheduled review on Alpha Sub: inherited_route_note must be removed.
    const replaced=nextReply('Alpha Sub');
    now+=300;
    live.snapshot={...live.snapshot!,simulation_s:200,snapshot_sequence:++seq,own_units:[subUnit('commander')]};
    live.emit('snapshot',live.snapshot);
    await replaced;
    const removed=((subAfterReplacePacket?.battlefield_delta as Record<string,Record<string,unknown>>)?.state_changes?.remove as string[]|undefined)??[];
    assert.ok(removed.includes('inherited_route_note'),'inherited_route_note is removed once inherited route is replaced with a commander plan');
  }finally{await theater.close();live.close();await rm(dir,{recursive:true,force:true});}
});

test('baselines compact flight decks, prune same-class formation followers, bound store events, and restore full state on detach',{timeout:10000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-baseline-compact-')),session='baseline-compact';await mkdir(join(dir,'matches'));
  const live=new LiveSession(dir,dir);live.state={phase:'live',title:'Compact baseline fixture',briefing:'',description:'',session};
  live.playEnabled=true;
  const presets=[{preset_id:'height-0',feet:50.000003814697266},{preset_id:'height-1',feet:10000.0009765625}];
  const weapons=(id:string,rounds:number)=>({known:true,remaining_request_budget:8,entries:[
    {weapon_id:id,label:'AGM-88A',weapon_type:'Missile',target_roles:'ASuW,Land',accepts_point:false,reference_range_nmi:60.0000123,reference_aa_range_nmi:6.76099443,available_rounds:rounds}]});
  const jet=(actor_id:string,name:string,weaponId:string,following:boolean,leader=false,restrictedSensors=true,keepSensors=true)=>({
    actor_id,kind:3,identity:{display_name:name,class_label:'A-7E'},position:{latitude_deg:31.5,longitude_deg:16.7},speed_knots:420,
    formation_control:leader?2:following?3:1,
    engage_contact:{availability:2},surface_weapons:weapons(weaponId,2),
    tactical_state:{damage_state:keepSensors?'undamaged':'light',critical_effects:[],height_m:3048,native_actions:['set_height'],vertical_presets:presets,
      formation_id:leader||following?'f-1':undefined,formation_leader_id:leader||following?'lead':undefined,following_formation:following},
    platform_controls:{settings:keepSensors?[
      {setting_id:'radar-air-search',label:'Air-search',value:'on',choices:['on','off']},
      ...(restrictedSensors?[{setting_id:'sensor-group-other-radar',label:'Other radars',value:'off',choices:[]}]:[]),
    ]:[]},
  });
  const cv={actor_id:'cv-1',kind:1,identity:{display_name:'Saratoga',class_label:'Forrestal'},position:{latitude_deg:34.4,longitude_deg:18.9},
    tactical_state:{native_actions:['launch_aircraft','launch_prepared_aircraft'],
      aircraft:[{aircraft_id:'usn_f-14a',name:'F-14A',count:4,max_launch_count:4,loadouts:[
        {loadout_id:'loadout-0',name:'CAP',available:true,max_launch_count:4,stores:[{reference_id:'ammunition:aim-54',rounds_per_aircraft:4}]}]}],
      flight_deck:{deck_kind:'carrier',pending_groups:[{launch_id:'l-1',name:'F-14A',count:2,loadout_name:'CAP',phase:'ready',launch_allowed:false}],owned_pending:[]}}};
  const storeEvents=Array.from({length:30},(_,i)=>({kind:'weapon_launched',sequence:i+1,shot_id:`shot-${i+1}`,launcher_id:'lead',simulation_s:10+i+0.123456}));
  let seq=0;
  const advance=(t:number,following:boolean,events:Row[]=[],keepWingSensors=true)=>{
    live.snapshot={session_id:'link',scene_generation:1,simulation_s:t,simulation_rate:1,snapshot_sequence:++seq,contacts:[],
      own_units:[cv,jet('lead','Red Falcon 1-1','w-100',false,true),jet('wing','Red Falcon 1-2','w-106',following,false,true,keepWingSensors)],
      battlefield_events:events};
    live.emit('snapshot',live.snapshot);
  };
  advance(0,true,storeEvents);
  const models=createModels(),fake=fauxProvider({models:[{id:defaults.theater.model,reasoning:true}]});models.setProvider(fake.provider);
  const packets:Row[]=[];
  let step=0;
  fake.setResponses(Array.from({length:12},()=>({messages})=>{
    const last=messages.at(-1);
    if(last?.role==='user'&&typeof last.content==='string'&&last.content.includes('{'))packets.push(JSON.parse(last.content.slice(last.content.indexOf('{'))));
    if(step===0){step++;return fauxAssistantMessage(fauxToolCall('read_report',{actor_ids:['cv-1'],section:'deck'}),{stopReason:'toolUse'});}
    if(step===1){step++;return fauxAssistantMessage(fauxToolCall('read_report',{}),{stopReason:'toolUse'});}
    if(step===2){step++;return fauxAssistantMessage(fauxToolCall('read_changes',{since:2}),{stopReason:'toolUse'});}
    step++;
    return fauxAssistantMessage('Checked.');
  }));
  const nextReply=()=>new Promise<void>((ok,fail)=>{
    const timer=setTimeout(()=>fail(Error('Timeout waiting for Theater')),5000);
    const onChat=(line:ChatLine)=>{if(line.event==='agent_reply'&&line.thread==='Theater'){clearTimeout(timer);live.off('chat',onChat);ok();}};
    live.on('chat',onChat);
  });
  let now=0;
  const theater=await openTheater(live,dir,models,{...defaults,singleCommander:true},session,()=>now);
  try{
    const opening=nextReply();
    advance(30,true,storeEvents);
    await opening;
    const baseState=packets[0].battlefield_baseline.state;
    // 1. Flight deck baseline omits nested loadouts while keeping standby counts and ready pending_groups; explicit section:'deck' returns full loadouts + stores.
    assert.deepEqual(baseState.units['cv-1'].flight_deck.standby_aircraft,[{aircraft_id:'usn_f-14a',name:'F-14A',count:4,max_launch_count:4}]);
    assert.equal(baseState.units['cv-1'].flight_deck.pending_groups[0].launch_id,'l-1');
    const deckRead=live.chat.find(l=>l.text==='read_report')?.data?.result;
    assert.equal(deckRead.own_units[0].flight_deck.standby_aircraft[0].loadouts[0].loadout_id,'loadout-0');
    assert.equal(deckRead.own_units[0].flight_deck.standby_aircraft[0].loadouts[0].stores[0].reference_id,'ammunition:aim-54');
    // Unscoped read_report({}) matches prepareReport canonical format so an immediate read_changes({since}) produces zero synthetic schema churn.
    const noChurnDelta=live.chat.find(l=>l.text==='read_changes')?.data?.result;
    assert.deepEqual(noChurnDelta.battlefield_delta.state_changes,{});
    // 2. Rounded vertical_presets map, rounded weapon ranges, compact radar_roles string, bounded recent_store_events (<=20) on baseline.
    assert.deepEqual(baseState.units.lead.vertical_presets,{set_height:{'height-0':50,'height-1':10000}});
    assert.equal(baseState.units.lead.weapons['w-100'].reference_range_nmi,60);
    assert.equal(baseState.units.lead.weapons['w-100'].reference_aa_range_nmi,6.8);
    assert.equal(baseState.units.lead.radar_roles['radar-air-search'],'on');
    assert.deepEqual(baseState.units.lead.sensor_power['sensor-group-other-radar'],{observed_power:'off',choices:[]});
    assert.equal(baseState.recent_store_events.length,20);
    assert.equal(baseState.recent_store_events[0].shot_id,'shot-11');
    assert.equal(baseState.recent_store_events[0].simulation_s,20.1);
    // 3. Same-class active follower is pruned against leader in baseline.
    assert.equal(baseState.units.wing.same_class_as,'lead');
    assert.equal(baseState.units.wing.vertical_presets,undefined);
    assert.deepEqual(baseState.units.wing.weapons['w-106'],{label:'AGM-88A',available_rounds:2});
    // 4. Event notice for pruned follower reuses leader static specs, preserves restricted choices:[], and reports vanished sensor maps as {}.
    const hit=nextReply();
    advance(40,true,[...storeEvents,{kind:'own_unit_hit',sequence:100,actor_id:'wing',simulation_s:40.123}],true);
    await hit;
    const hitUnit=packets.at(-1)!.event_context.units.wing;
    assert.equal(hitUnit.vertical_presets,undefined,'event_context reuses leader vertical_presets for pruned follower');
    assert.deepEqual(hitUnit.weapons['w-106'],{label:'AGM-88A',available_rounds:2},'event_context reuses leader weapon metadata for pruned follower');
    assert.deepEqual(hitUnit.sensor_power['sensor-group-other-radar'],{observed_power:'off',choices:[]},'restricted sensor keeps explicit choices:[] in event_context');
    const hitLostSensors=nextReply();
    advance(50,true,[...storeEvents,{kind:'own_unit_hit',sequence:101,actor_id:'wing',simulation_s:50}],false);
    await hitLostSensors;
    assert.deepEqual(packets.at(-1)!.event_context.units.wing.sensor_power,{},'vanished sensor_power map reported explicitly as {}');
    assert.deepEqual(packets.at(-1)!.event_context.units.wing.radar_roles,{},'vanished radar_roles map reported explicitly as {}');
    // 5. Detaching follower restores full vertical_presets and weapon metadata via battlefield_delta and removes same_class_as; >20 new store events arrive uncapped in delta.
    const bigSalvo=Array.from({length:25},(_,i)=>({kind:'weapon_launched',sequence:200+i,shot_id:`salvo-${i+1}`,launcher_id:'lead',simulation_s:90+i}));
    const review=nextReply();
    now+=300;
    advance(100,false,[...storeEvents,...bigSalvo],true);
    await review;
    const deltaChanges=packets.at(-1)!.battlefield_delta.state_changes;
    assert.equal(deltaChanges.set.recent_store_events.length,25,'deltas deliver >20 newly observed store events without dropping any');
    const wingDelta=deltaChanges.patch.units.patch.wing;
    assert.ok(wingDelta.remove.includes('same_class_as'));
    assert.deepEqual(wingDelta.set.vertical_presets,{set_height:{'height-0':50,'height-1':10000}});
    assert.equal(wingDelta.patch.weapons.patch['w-106'].set.accepts_point,false);
  }finally{await theater.close();live.close();await rm(dir,{recursive:true,force:true});}
});
