import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtemp,mkdir,rm} from 'node:fs/promises';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {createModels} from '@earendil-works/pi-ai/models';import {fauxProvider,fauxAssistantMessage,fauxToolCall} from '@earendil-works/pi-ai/providers/faux';
import {openTheater,type ChatLine} from '../host/theater.ts';
import {LiveSession} from '../host/live.ts';
import {defaults} from './fixture-settings.ts';
import {formationConflicts,requireWholeFormations} from '../host/formation.ts';
import {MissionEvents} from '../host/mission-events.ts';
import {taskPolicy,theaterPolicy} from '../host/commander-prompts.ts';
import {receiptLabel} from '../shared/feed-display.ts';
import type {Row} from '../shared/replay.ts';

test('player-controlled units stay separate in formation checks, prompts, events, and receipts',()=>{
  const s:Row={session_id:'link',scene_generation:1,simulation_s:1,contacts:[],own_units:[
    {actor_id:'a',player_controlled:true,formation_control:2,tactical_state:{formation_id:'tf-1',formation_leader_id:'a'}},
    {actor_id:'b',player_controlled:true,formation_control:3,tactical_state:{formation_id:'tf-1',formation_leader_id:'a'}},
    {actor_id:'c',formation_control:1},
  ]};
  assert.doesNotThrow(()=>requireWholeFormations(s,[{id:1,actors:['c']}]));
  assert.doesNotThrow(()=>requireWholeFormations({...s,own_units:[s.own_units[0],{...s.own_units[1],player_controlled:false,tactical_state:{...s.own_units[1].tactical_state,damage_state:'destroyed'}}]},[]),
    'destroyed member of a player-controlled formation does not block unrelated assignments');
  assert.throws(()=>requireWholeFormations({...s,own_units:[s.own_units[0],{...s.own_units[1],player_controlled:false}]},[]),/entire native formation/);
  assert.deepEqual(formationConflicts(s,[{id:1,actors:['a']}]),[],'player-controlled formations are reconciled by player control, not AI formationConflicts');

  const events=new MissionEvents();
  events.setOwners({'cvn-1':'Player'});
  events.observe({session_id:'link',scene_generation:1,simulation_s:1,contacts:[],own_units:[{actor_id:'cvn-1',player_controlled:true,position:{latitude_deg:1,longitude_deg:2}}]},true);
  const c0=events.cursor;
  events.observe({session_id:'link',scene_generation:1,simulation_s:2,contacts:[
    {track_id:'t-hostile',affiliation:3,location_kind:1,position_estimate:{latitude_deg:1.01,longitude_deg:2.01},
      details:{track_state:1,identification:3,reported_type:'surface',detections_known:true,detections:[{observer_actor_id:'cvn-1',sensor_label:'Visual',source:'local',age_sim_s:0}]}},
  ],own_units:[
    {actor_id:'cvn-1',player_controlled:true,position:{latitude_deg:1,longitude_deg:2}},
    {actor_id:'air-1',kind:3,player_controlled:true,tactical_state:{activity:'Navigate'}},
  ]},true);
  assert.deepEqual(events.since(c0,()=>true,true).filter(e=>e.kind==='owned_unit_added'),[],'newly spawned player-controlled aircraft does not emit owned_unit_added to Theater');
  assert.deepEqual(events.pending(c0,()=>false,false,undefined,'Player').immediate,[],'ContactBubbles does not create dead Player task alerts');

  for(const text of [theaterPolicy(false),taskPolicy('Screen','fleet',false)])
    assert.match(text,/commander: "Player"/);
  for(const text of [theaterPolicy(true),taskPolicy('Screen','fleet',true),taskPolicy('Attack','strike',true),taskPolicy('Boat','submarine',true)]){
    assert.doesNotMatch(text,/commander: "Player"|\bhails?\b|radio_identify/i);
    assert.match(text,/No class ID is required/);
  }
  assert.equal(receiptLabel({stage:10,reason_code:'player_controlled'}),'Player controlled');
});

test('excluding a unit removes it from AI ownership, notifies affected commanders, blocks AI orders, and returns it to Theater on uncheck',{timeout:10000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-player-control-')),session='player-control';await mkdir(join(dir,'matches'));
  const live=new LiveSession(dir,dir);
  live.state={phase:'live',title:'Fixture',briefing:'Patrol.',description:'',session};
  const makeSnap=(seq:number,sim:number,excluded:string[],extraUnits:Row[]=[]):Row=>({
    session_id:'wire-pc',scene_generation:1,simulation_s:sim,simulation_rate:1,snapshot_sequence:seq,contacts:[],
    own_units:[
      {actor_id:'ship-1',kind:1,identity:{display_name:'USS Spruance'},player_controlled:excluded.includes('ship-1'),
        speed:{availability:2},maximum_speed_knots:30,tactical_state:{damage_state:'undamaged'}},
      {actor_id:'ship-2',kind:1,identity:{display_name:'USS Kidd'},player_controlled:excluded.includes('ship-2'),
        speed:{availability:2},maximum_speed_knots:30,tactical_state:{damage_state:'undamaged'}},
      {actor_id:'cvn-1',kind:1,identity:{display_name:'USS Nimitz'},player_controlled:excluded.includes('cvn-1'),
        speed:{availability:2},maximum_speed_knots:30,tactical_state:{damage_state:'undamaged',native_actions:['launch_aircraft'],
          aircraft:[{aircraft_id:'f14',name:'F-14A',count:2,max_launch_count:2,loadouts:[{loadout_id:'cap',name:'CAP',available:true}]}],
          flight_deck:{deck_kind:'carrier',pending_count:0,launch_task_count:0,landing_in_progress:false,owned_pending:[],pending_groups:[]}}},
      ...extraUnits,
    ],
  });
  live.snapshot=makeSnap(1,35,[]);
  live.playEnabled=true;

  const wireCommands:string[]=[];
  live.setUnitSpeed=async(_,actor)=>{wireCommands.push(`speed:${actor}`);return {stage:8};};
  live.launchAircraft=async(_,actor)=>{wireCommands.push(`launch:${actor}`);return {stage:8};};

  const models=createModels(),faux=fauxProvider({models:[defaults.theater,defaults.fleet].map(s=>({id:s.model,reasoning:true}))});
  models.setProvider(faux.provider);
  const call=(name:string,args:Parameters<typeof fauxToolCall>[1])=>fauxAssistantMessage(fauxToolCall(name,args),{stopReason:'toolUse'});

  const theaterPrompts:string[]=[],screenPrompts:string[]=[],toolErrors:string[]=[];
  let theaterStep=0,screenStep=0;
  faux.setResponses(Array.from({length:24},()=>(context,_,__,model)=>{
    const last=context.messages.at(-1);
    if(last?.role==='toolResult'&&last.isError){
      toolErrors.push(last.content.flatMap(b=>b.type==='text'?[b.text]:[]).join('\n'));
    }
    if(last?.role==='user'){
      const text=typeof last.content==='string'?last.content:last.content.flatMap(b=>b.type==='text'?[b.text]:[]).join('\n');
      if(model.id===defaults.theater.model)theaterPrompts.push(text);else screenPrompts.push(text);
    }
    if(model.id===defaults.theater.model){
      switch(theaterStep++){
        case 0:return call('assign_task_group',{name:'Screen',actors:['ship-1','ship-2'],order:'Screen the carrier'});
        case 1:return fauxAssistantMessage('Screen assigned.');
        // After player takes ship-1 & cvn-1, try assigning ship-1 and launching on cvn-1 (both must fail).
        case 2:return call('assign_task_group',{name:'Screen',actors:['ship-1','ship-2']});
        case 3:return call('flight_deck',{actor_id:'cvn-1',action:{op:'launch',aircraft_id:'f14',loadout_id:'cap',count:1}});
        case 4:return call('read_report',{});
        case 5:return fauxAssistantMessage('Acknowledged player control.');
        // After player returns ship-1 to Theater, Theater can command ship-1 again.
        case 6:return call('act',{actor_id:'ship-1',action:{op:'set_unit_speed',speed_knots:22}});
        default:return fauxAssistantMessage('Resumed command of Spruance.');
      }
    }
    switch(screenStep++){
      case 0:return fauxAssistantMessage('Screen ready.');
      // After player takes ship-1, Screen attempts to order ship-1 (must fail) and orders ship-2 (must succeed).
      case 1:return call('act',{actor_id:'ship-1',action:{op:'set_unit_speed',speed_knots:18}});
      case 2:return call('act',{actor_id:'ship-2',action:{op:'set_unit_speed',speed_knots:20}});
      default:return fauxAssistantMessage('Supporting with Kidd.');
    }
  }));

  const theater=await openTheater(live,dir,models,defaults,session);
  const waitForReply=(thread:string,count:number)=>new Promise<void>(resolve=>{
    const check=()=>{if(live.chat.filter(l=>l.event==='agent_reply'&&l.thread===thread).length>=count){live.off('chat',check);resolve();}};
    live.on('chat',check);check();
  });

  try{
    // 1. Opening delegation: Screen gets ship-1 and ship-2.
    await theater.send('Delegate screen','op-1');
    await Promise.all([waitForReply('Theater',1),waitForReply('Screen',1)]);
    assert.deepEqual(live.owners,{'ship-1':'Screen','ship-2':'Screen'});

    // 2. Player checks Exclude on ship-1 (delegated) and cvn-1 (Theater + flight deck), and launches air-1 from cvn-1.
    live.snapshot=makeSnap(2,40,['ship-1','cvn-1'],[
      {actor_id:'air-1',kind:3,identity:{display_name:'Viper 1'},player_controlled:true,tactical_state:{damage_state:'undamaged',activity:'Navigate'}},
    ]);
    live.emit('snapshot',live.snapshot);
    await Promise.all([waitForReply('Theater',2),waitForReply('Screen',2)]);

    assert.deepEqual(live.owners,{'ship-1':'Player','ship-2':'Screen','cvn-1':'Player','air-1':'Player'});
    const parseNotice=(prompt:string)=>JSON.parse(prompt.slice(prompt.indexOf('\n')+1));
    const theaterTakeover=theaterPrompts.find(p=>p.startsWith('Event notice\n')&&p.includes('player_took_control'));
    assert.ok(theaterTakeover,'Theater receives structured Event notice on player takeover');
    assert.deepEqual(parseNotice(theaterTakeover!),{
      scheduled_review_due:false,
      triggering_events:[
        {kind:'player_took_control',simulation_s:40,actor_id:'ship-1',name:'USS Spruance',previous_group:'Screen'},
        {kind:'player_took_control',simulation_s:40,actor_id:'cvn-1',name:'USS Nimitz',includes_flight_deck:true},
      ],
    });
    const screenTakeover=screenPrompts.find(p=>p.startsWith('Event notice\n')&&p.includes('player_took_control'));
    assert.ok(screenTakeover,'Screen receives structured Event notice on player takeover');
    assert.deepEqual(parseNotice(screenTakeover!),{
      scheduled_review_due:false,
      triggering_events:[
        {kind:'player_took_control',simulation_s:40,actor_id:'ship-1',name:'USS Spruance',remaining_actors:['ship-2']},
      ],
    });
    assert.equal(live.chat.find(l=>l.event==='agent_prompt'&&l.thread==='Screen'&&l.data?.triggering_events)?.data?.sender,'Game events',
      'Task takeover notice records Game events sender and triggering_events metadata');
    assert.ok(toolErrors.some(e=>e.includes('Player-controlled units cannot be assigned')),'assign_task_group rejects player-controlled unit');
    assert.ok(toolErrors.some(e=>e.includes('Flight deck is excluded from AI commanders')),'flight_deck rejects player-controlled carrier deck');
    assert.ok(toolErrors.some(e=>e.includes('excluded from AI commanders')),'Task commander act rejects player-controlled unit');
    assert.deepEqual(wireCommands,['speed:ship-2'],'only the remaining AI-controlled ship-2 received a wire command');

    const report=live.chat.findLast(l=>l.event==='agent_tool'&&l.text==='read_report')?.data?.result;
    const byId=Object.fromEntries(report.own_units.map((u:Row)=>[u.id,u]));
    assert.equal(byId['ship-1'].commander,'Player');
    assert.equal(byId['ship-2'].commander,'Screen');
    assert.equal(byId['cvn-1'].commander,'Player');
    assert.equal(byId['cvn-1'].flight_deck.commander,'Player');
    assert.equal(byId['air-1'].commander,'Player');

    // 3. Player unchecks Exclude on ship-1 while paused -> live.owners updates immediately, notice delivers on unpause!
    live.snapshot={...makeSnap(3,45,['cvn-1'],[
      {actor_id:'air-1',kind:3,identity:{display_name:'Viper 1'},player_controlled:true,tactical_state:{damage_state:'undamaged',activity:'Navigate'}},
    ]),simulation_rate:0};
    live.emit('snapshot',live.snapshot);
    await new Promise(r=>setTimeout(r,40));
    assert.deepEqual(live.owners,{'ship-2':'Screen','cvn-1':'Player','air-1':'Player'},'ownership updates immediately even while paused');
    assert.equal(live.chat.filter(l=>l.event==='agent_reply'&&l.thread==='Theater').length,2,'LLM notice waits until unpause');

    live.snapshot=makeSnap(4,46,['cvn-1'],[
      {actor_id:'air-1',kind:3,identity:{display_name:'Viper 1'},player_controlled:true,tactical_state:{damage_state:'undamaged',activity:'Navigate'}},
    ]);
    live.emit('snapshot',live.snapshot);
    await waitForReply('Theater',3);

    const theaterReturn=theaterPrompts.find(p=>p.startsWith('Event notice\n')&&p.includes('player_delegated_control'));
    assert.ok(theaterReturn,'Theater receives structured Event notice when player delegates ship-1');
    assert.deepEqual(parseNotice(theaterReturn!),{
      scheduled_review_due:false,
      triggering_events:[
        {kind:'player_delegated_control',simulation_s:46,actor_id:'ship-1',name:'USS Spruance'},
      ],
    });
    assert.deepEqual(wireCommands,['speed:ship-2','speed:ship-1'],'Theater can command ship-1 once returned');
  }finally{
    await theater.close();await live.close();await rm(dir,{recursive:true,force:true});
  }
});
