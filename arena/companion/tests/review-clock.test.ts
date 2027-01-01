import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createModels} from '@earendil-works/pi-ai/models';
import {fauxAssistantMessage,fauxProvider,fauxToolCall} from '@earendil-works/pi-ai/providers/faux';
import {LiveSession,simulationPausedMessage} from '../host/live.ts';
import {ReviewClock} from '../host/review-clock.ts';
import {openTheater,type ChatLine} from '../host/theater.ts';
import type {Row} from '../shared/replay.ts';
import {defaults} from './fixture-settings.ts';

test('ReviewClock staggers co-created groups, separates opposing phase, and enforces simulated-time progress',()=>{
  const blue=new ReviewClock(0),red=new ReviewClock(0.5);
  assert.equal(blue.slotReady(0,120,1),true);
  assert.equal(red.slotReady(0,120,1),false);
  assert.equal(red.slotReady(9,120,1),false);
  assert.equal(red.slotReady(10,120,1),true);
  assert.equal(blue.schedule(1,0,300,30,120,1),300);
  blue.consumeSlot(0);
  const blueTasks=[2,3,4,5].map((id,i)=>blue.schedule(id,0,120,30,120,i+2));
  assert.deepEqual(blueTasks,[120,140,160,180]);

  assert.equal(red.schedule(1,10,300,30,120,1),310);
  red.consumeSlot(10);
  const redTasks=[2,3,4].map((id,i)=>red.schedule(id,10,120,30,120,i+2));
  assert.deepEqual(redTasks,[130,150,170]);

  // Wall time reached 120s, but only 4 simulated seconds passed: routine review waits.
  assert.equal(blue.due(2,120,34,120),false);
  assert.equal(blue.due(2,120,59,120),false);
  assert.equal(blue.due(2,120,60,120),true);
  // Consuming the slot paces the next group even if wall jumped past both.
  blue.schedule(2,145,120,200,120,5);
  blue.consumeSlot(145);
  assert.equal(blue.due(3,145,200,120),true);
  assert.equal(blue.slotReady(145,120,5),false);
  assert.equal(blue.slotReady(164,120,5),false);
  assert.equal(blue.slotReady(165,120,5),true);

  // Reset allows immediate catch-up without simulated-time floor, paced one per slot.
  blue.reset();
  red.reset();
  assert.equal(blue.slotReady(500,120,5),true);
  assert.equal(red.slotReady(500,120,5),false);
  assert.equal(red.slotReady(510,120,5),true);
  assert.equal(blue.due(1,500,200,300),true);
  blue.schedule(1,500,300,200,120,5);
  blue.consumeSlot(500);
  assert.equal(blue.slotReady(500,120,5),false);
  assert.equal(blue.slotReady(502,10,5),true,'a newly active short-interval role need not wait for the old gap');
  assert.equal(blue.slotReady(520,120,5),true);
});

test('idle reviews stagger, defer during slow sim and restart on a scoped task event',{timeout:10000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-stagger-')),session='stagger';await mkdir(join(dir,'matches'));
  const live=new LiveSession(dir,dir);live.state={phase:'live',title:'Stagger fixture',briefing:'',description:'',session};
  const advance=(t:number,battlefield_events:Row[]=[])=>{
    live.snapshot={session_id:'link',scene_generation:1,simulation_s:t,simulation_rate:1,snapshot_sequence:t,contacts:[],
      own_units:[{actor_id:'A'},{actor_id:'B'},{actor_id:'C'}],battlefield_events};
    live.emit('snapshot',live.snapshot);
  };advance(10);
  const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(s=>({id:s.model,reasoning:true}))});models.setProvider(fake.provider);
  let openingStep=0;
  fake.setResponses(Array.from({length:20},()=>(_,__,___,model)=>{
    if(model.id===defaults.theater.model&&openingStep<3){
      const specs=[['Alpha','A'],['Bravo','B'],['Charlie','C']][openingStep++];
      return fauxAssistantMessage(fauxToolCall('assign_task_group',{name:specs[0],actors:[specs[1]],order:`Hold ${specs[0]}.`}),{stopReason:'toolUse'});
    }
    return fauxAssistantMessage('Checked.');
  }));
  const nextReply=(thread:string)=>new Promise<void>((ok,fail)=>{
    const timer=setTimeout(()=>{live.off('chat',listen);fail(Error(`No reply from ${thread}`));},4000);
    function listen(l:ChatLine){if(l.thread===thread&&l.event==='agent_reply'){clearTimeout(timer);live.off('chat',listen);ok();}}live.on('chat',listen);
  });
  // An unused specialty's interval must not narrow the slots for these three Fleet groups.
  const settings={...defaults,fleet:{...defaults.fleet,reviewIntervalSeconds:120},strike:{...defaults.fleet,reviewIntervalSeconds:1}};
  let wall=0;const theater=await openTheater(live,dir,models,settings,session,()=>wall);try{
    live.playEnabled=true;
    const opened=Promise.all([nextReply('Theater'),nextReply('Alpha'),nextReply('Bravo'),nextReply('Charlie')]);
    advance(30);await opened;

    // Slow simulation: wall hits 120s but only 5 simulated seconds passed -> no routine review fires.
    wall=120;advance(35);await new Promise<void>(ok=>setImmediate(ok));
    const routinePrompts=()=>live.chat.filter(l=>l.event==='agent_prompt'&&l.data?.sender==='Review clock').map(l=>[l.thread,l.simulation_s]);
    assert.deepEqual(routinePrompts(),[['Theater',30]]);

    // Once simulated time advances >= 30s, only Alpha fires at wall=120; Bravo waits until 140, Charlie until 160.
    const alphaReview=nextReply('Alpha');advance(70);await alphaReview;
    assert.deepEqual(routinePrompts(),[['Theater',30],['Alpha',70]]);

    // Bravo's scoped event at wall=135 restarts its idle interval without consuming a routine slot.
    const bravoEvent=nextReply('Bravo');wall=135;advance(75,[{sequence:1,kind:'own_unit_hit',actor_id:'B',simulation_s:75}]);await bravoEvent;
    wall=145;advance(120);await new Promise<void>(ok=>setImmediate(ok));
    assert.deepEqual(routinePrompts(),[['Theater',30],['Alpha',70]]);

    // Charlie keeps its original slot.
    const charlieReview=nextReply('Charlie');wall=165;advance(150);await charlieReview;
    assert.deepEqual(routinePrompts(),[['Theater',30],['Alpha',70],['Charlie',150]]);

    // Both roles are now due; Theater cannot jump an older task deadline on a delayed tick.
    const overdueTask=nextReply('Alpha');wall=1000;advance(230);await overdueTask;
    assert.deepEqual(routinePrompts().at(-1),['Alpha',230]);
  }finally{await theater.close();live.close();await rm(dir,{recursive:true,force:true});}
});

test('orders rejected while simulation is paused report the pause clearly and wake the commander on resume',{timeout:10000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-pause-order-')),session='pause-order';await mkdir(join(dir,'matches'));
  const live=new LiveSession(dir,dir);live.state={phase:'live',title:'Pause fixture',briefing:'',description:'',session};
  const emit=(t:number,rate:number)=>{
    live.snapshot={session_id:'link',scene_generation:1,simulation_s:t,simulation_rate:rate,snapshot_sequence:t,contacts:[],
      own_units:[{actor_id:'A',kind:1,speed:{availability:2},maximum_speed_knots:30,tactical_state:{doctrine:'tight'}}],battlefield_events:[]};
    live.emit('snapshot',live.snapshot);
  };emit(10,1);
  const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(s=>({id:s.model,reasoning:true}))});models.setProvider(fake.provider);
  let step=0;let sawPausedError='';
  fake.setResponses(Array.from({length:10},()=>context=>{
    const last=context.messages.at(-1);
    if(last?.role==='toolResult'){
      const txt=last.content.flatMap(b=>b.type==='text'?[b.text]:[]).join('');
      if(txt.includes('Simulation is paused'))sawPausedError=txt;
      return fauxAssistantMessage('Waiting for resume.');
    }
    if(step++===0){
      emit(30,0); // Pause arrives right before the commander submits an order.
      return fauxAssistantMessage(fauxToolCall('act',{actor_id:'A',action:{op:'set_unit_speed',speed_knots:12}}),{stopReason:'toolUse'});
    }
    return fauxAssistantMessage('Resumed and ready.');
  }));
  const nextReply=(text:string)=>new Promise<void>((ok,fail)=>{
    const timer=setTimeout(()=>{live.off('chat',listen);fail(Error(`No reply: ${text}`));},4000);
    function listen(l:ChatLine){if(l.event==='agent_reply'&&l.text===text){clearTimeout(timer);live.off('chat',listen);ok();}}live.on('chat',listen);
  });
  let wall=0;const theater=await openTheater(live,dir,models,defaults,session,()=>wall);try{
    live.playEnabled=true;
    const pausedTurn=nextReply('Waiting for resume.');
    emit(30,1);await pausedTurn;
    assert.ok(sawPausedError.includes(simulationPausedMessage),'paused order receives explicit pause message instead of stale session');
    // Still paused even after full review interval -> no review fires while paused.
    wall=500;emit(31,0);await new Promise<void>(ok=>setImmediate(ok));
    assert.equal(live.chat.filter(l=>l.event==='agent_reply').length,1,'no scheduled review fires while paused');
    // Unpausing immediately wakes the pause-interrupted commander even before normal wall/sim intervals.
    wall=5;const resumedTurn=nextReply('Resumed and ready.');
    emit(32,1);await resumedTurn;
  }finally{await theater.close();live.close();await rm(dir,{recursive:true,force:true});}
});

test('task groups with zero operational units skip scheduled reviews while keeping event notices and resuming on reassignment',{timeout:10000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-empty-group-')),session='empty-group';await mkdir(join(dir,'matches'));
  const live=new LiveSession(dir,dir);live.state={phase:'live',title:'Empty group fixture',briefing:'',description:'',session};
  let ownUnits:Row[]=[{actor_id:'A'},{actor_id:'B'},{actor_id:'C'}];
  const advance=(t:number,battlefield_events:Row[]=[])=>{
    live.snapshot={session_id:'link',scene_generation:1,simulation_s:t,simulation_rate:1,snapshot_sequence:t,contacts:[],own_units:ownUnits,battlefield_events};
    live.emit('snapshot',live.snapshot);
  };advance(10);
  const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(s=>({id:s.model,reasoning:true}))});models.setProvider(fake.provider);
  let theaterStep=0;
  let reassignC=false;
  fake.setResponses(Array.from({length:25},()=>(_,__,___,model)=>{
    if(model.id===defaults.theater.model){
      if(theaterStep===0){theaterStep++;return fauxAssistantMessage(fauxToolCall('assign_task_group',{name:'Alpha',role:'strike',actors:['A'],order:'Strike.'}),{stopReason:'toolUse'});}
      if(theaterStep===1){theaterStep++;return fauxAssistantMessage(fauxToolCall('assign_task_group',{name:'Bravo',role:'fleet',actors:['B'],order:'Screen.'}),{stopReason:'toolUse'});}
      if(reassignC){reassignC=false;return fauxAssistantMessage(fauxToolCall('assign_task_group',{name:'Alpha',actors:['C'],order:'Strike with C.'}),{stopReason:'toolUse'});}
    }
    return fauxAssistantMessage('Checked.');
  }));
  const nextReply=(thread:string)=>new Promise<void>((ok,fail)=>{
    const timer=setTimeout(()=>{live.off('chat',listen);fail(Error(`No reply from ${thread}`));},4000);
    function listen(l:ChatLine){if(l.thread===thread&&l.event==='agent_reply'){clearTimeout(timer);live.off('chat',listen);ok();}}live.on('chat',listen);
  });
  const settings={...defaults,strike:{...defaults.fleet,reviewIntervalSeconds:30}};
  let wall=0;const theater=await openTheater(live,dir,models,settings,session,()=>wall);try{
    live.playEnabled=true;
    const opened=Promise.all([nextReply('Theater'),nextReply('Alpha'),nextReply('Bravo')]);
    advance(30);await opened;

    // Actor A is destroyed (removed from own_units): both Theater and Alpha receive the destruction event notice.
    ownUnits=[{actor_id:'B'},{actor_id:'C'}];
    const lossNotices=Promise.all([nextReply('Theater'),nextReply('Alpha')]);
    wall=40;advance(50,[{sequence:1,kind:'own_unit_destroyed',actor_id:'A',label:'Unit A',simulation_s:50}]);await lossNotices;

    // Even well past Alpha's 30s strike interval, Alpha gets NO scheduled review while it has 0 operational units.
    wall=110;advance(120);await new Promise<void>(ok=>setImmediate(ok));
    const routineThreads=()=>live.chat.filter(l=>l.event==='agent_prompt'&&l.data?.sender==='Review clock').map(l=>l.thread);
    assert.deepEqual(routineThreads(),['Theater'],'dead Alpha must not receive scheduled reviews');

    // Actor B is still in own_units with damage_state: 'destroyed' (non-operational).
    // Bravo receives its damage event notice, then skips subsequent scheduled reviews.
    const bravoDamageNotice=nextReply('Bravo');
    ownUnits=[{actor_id:'B',tactical_state:{damage_state:'destroyed'}},{actor_id:'C'}];
    wall=115;advance(125);await bravoDamageNotice;
    wall=280;advance(280);await new Promise<void>(ok=>setImmediate(ok));
    assert.deepEqual(routineThreads(),['Theater'],'group whose only unit has damage_state destroyed must also skip scheduled reviews');

    // Reassign operational unit C to Alpha via Theater's next scheduled review.
    reassignC=true;
    const theaterReassign=nextReply('Theater'),alphaAssigned=nextReply('Alpha');
    wall=320;advance(320);await Promise.all([theaterReassign,alphaAssigned]);

    // Alpha must wait its configured 30s interval after reassignment instead of firing a back-to-back scheduled review.
    wall=345;advance(345);await new Promise<void>(ok=>setImmediate(ok));
    assert.deepEqual(routineThreads(),['Theater','Theater'],'Alpha must not fire a back-to-back scheduled review immediately after reassignment');

    // Once Alpha's 30s strike interval elapses, scheduled reviews resume cleanly.
    const alphaRoutine=nextReply('Alpha');
    wall=360;advance(360);await alphaRoutine;
    assert.deepEqual(routineThreads(),['Theater','Theater','Alpha'],'Alpha resumes scheduled reviews once its interval elapses');
  }finally{await theater.close();live.close();await rm(dir,{recursive:true,force:true});}
});

test('ReviewClock backs off sub commanders after consecutive no-op reviews and resets immediately on action or event',{timeout:10000},async()=>{
  // Unit check on ReviewClock backoff curve: 1x -> 1x -> 2x -> 4x and reset.
  const clock=new ReviewClock(0);
  clock.schedule(2,0,120,0,120,2);
  assert.equal(clock.backoffInterval(2,120),120);
  assert.equal(clock.recordNoop(2,120),120,'first no-op stays at 1x');
  assert.equal(clock.overdueAt(2),120);
  clock.schedule(2,120,120,120,120,2);
  assert.equal(clock.recordNoop(2,120),240,'second consecutive no-op backs off to 2x');
  assert.equal(clock.overdueAt(2),360);
  clock.schedule(2,360,240,360,120,2);
  assert.equal(clock.recordNoop(2,120),480,'third consecutive no-op backs off to 4x');
  assert.equal(clock.overdueAt(2),840);
  clock.resetNoop(2,400,120);
  assert.equal(clock.backoffInterval(2,120),120);
  assert.equal(clock.overdueAt(2),520,'reset clamps extended deadline down to now + baseInterval');

  // Integration check via openTheater: quiet sub commander backs off on consecutive no-ops, then resets on an event.
  const dir=await mkdtemp(join(tmpdir(),'sp-backoff-')),session='backoff';await mkdir(join(dir,'matches'));
  const live=new LiveSession(dir,dir);live.state={phase:'live',title:'Backoff fixture',briefing:'',description:'',session};
  const advance=(t:number,battlefield_events:Row[]=[])=>{
    live.snapshot={session_id:'link',scene_generation:1,simulation_s:t,simulation_rate:1,snapshot_sequence:t,contacts:[],
      own_units:[{actor_id:'sub-1',kind:2,speed:{availability:2},maximum_speed_knots:25}],battlefield_events};
    live.emit('snapshot',live.snapshot);
  };advance(10);
  const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(s=>({id:s.model,reasoning:true}))});models.setProvider(fake.provider);
  let assigned=false;
  fake.setResponses(Array.from({length:20},()=>(_,__,___,model)=>{
    if(model.id===defaults.theater.model&&!assigned){
      assigned=true;
      return fauxAssistantMessage(fauxToolCall('assign_task_group',{name:'Omaha',actors:['sub-1'],order:'Patrol quietly.'}),{stopReason:'toolUse'});
    }
    return fauxAssistantMessage('Holding course.');
  }));
  const nextReply=(thread:string)=>new Promise<void>((ok,fail)=>{
    const timer=setTimeout(()=>{live.off('chat',listen);fail(Error(`No reply from ${thread}`));},4000);
    function listen(l:ChatLine){if(l.thread===thread&&l.event==='agent_reply'){clearTimeout(timer);live.off('chat',listen);ok();}}live.on('chat',listen);
  });
  const settings={...defaults,theater:{...defaults.theater,reviewIntervalSeconds:3000},fleet:{...defaults.fleet,reviewIntervalSeconds:120}};
  let wall=0;const theater=await openTheater(live,dir,models,settings,session,()=>wall);try{
    live.playEnabled=true;
    const opened=Promise.all([nextReply('Theater'),nextReply('Omaha')]);
    advance(30);await opened;

    const omahaRoutineCount=()=>live.chat.filter(l=>l.thread==='Omaha'&&l.event==='agent_prompt'&&l.data?.sender==='Review clock').length;

    // Review #1 at wall=120 -> no-op #1 -> stays at 1x (next due at 240).
    const r1=nextReply('Omaha');wall=120;advance(120);await r1;
    assert.equal(omahaRoutineCount(),1);

    // Review #2 at wall=240 -> no-op #2 -> backs off to 2x (next due at 240 + 240 = 480).
    const r2=nextReply('Omaha');wall=240;advance(240);await r2;
    assert.equal(omahaRoutineCount(),2);

    // At wall=360 (120s later), Omaha must NOT wake because it backed off to 240s.
    wall=360;advance(360);await new Promise<void>(ok=>setImmediate(ok));
    assert.equal(omahaRoutineCount(),2,'second consecutive no-op pushes next review to 2x (wall=480)');

    // Review #3 at wall=480 -> no-op #3 -> backs off to 4x (next due at 480 + 480 = 960).
    const r3=nextReply('Omaha');wall=480;advance(480);await r3;
    assert.equal(omahaRoutineCount(),3);
    wall=720;advance(720);await new Promise<void>(ok=>setImmediate(ok));
    assert.equal(omahaRoutineCount(),3,'third consecutive no-op pushes next review to 4x (wall=960)');

    // Event notice at wall=750 resets backoff and clamps next scheduled review to wall=750+120=870.
    const evReply=nextReply('Omaha');wall=750;advance(750,[{sequence:1,kind:'own_unit_hit',actor_id:'sub-1',simulation_s:750}]);await evReply;
    const r4=nextReply('Omaha');wall=870;advance(870);await r4;
    assert.equal(omahaRoutineCount(),4,'event notice resets backoff back to base 120s interval');

    // A scheduled review coinciding with a triggering event resets backoff instead of incrementing the no-op streak.
    const r5=nextReply('Omaha');wall=990;advance(990,[{sequence:2,kind:'own_unit_hit',actor_id:'sub-1',simulation_s:990}]);await r5;
    // Still at base 120s (not backed off to 240s), so wall=1110 fires cleanly!
    const r6=nextReply('Omaha');wall=1110;advance(1110);await r6;
    assert.equal(omahaRoutineCount(),5,'scheduled review coinciding with an event does not back off');

    // A local event just before the idle deadline stays scoped. It restarts the timer.
    const r7=nextReply('Omaha');wall=1215;advance(1215,[{sequence:3,kind:'own_unit_hit',actor_id:'sub-1',simulation_s:1215}]);await r7;
    const promptsAt1215=live.chat.filter(l=>l.thread==='Omaha'&&l.event==='agent_prompt'&&l.simulation_s===1215);
    assert.equal(promptsAt1215.length,1);
    assert.equal(promptsAt1215[0].text.split('\n')[0],'Event notice');
    assert.equal(JSON.parse(promptsAt1215[0].text.split('\n')[1]).scheduled_review_due,false);
    // At wall=1231 (past the old 1230 deadline), no back-to-back scheduled review fires.
    wall=1235;advance(1250);await new Promise<void>(ok=>setImmediate(ok));
    assert.equal(live.chat.filter(l=>l.thread==='Omaha'&&l.event==='agent_prompt'&&l.simulation_s>1215).length,0,
      'coalescing pushed the next scheduled review a full interval forward');

    // Pi stores each tool round separately from the final text reply. Two inspections
    // should back off; a speed order followed by another inspection should reset it.
    const inspect=()=>fauxAssistantMessage(fauxToolCall('formation',{actor_id:'sub-1',action:{op:'inspect'}}),{stopReason:'toolUse'});
    const done=()=>fauxAssistantMessage('Reviewed.');
    const speeds:number[]=[];
    live.setUnitSpeed=async(_session,_actor,knots)=>{speeds.push(knots);return {stage:8};};
    fake.setResponses([
      inspect(),done(),inspect(),done(),
      fauxAssistantMessage(fauxToolCall('act',{actor_id:'sub-1',action:{op:'set_unit_speed',speed_knots:8}}),{stopReason:'toolUse'}),
      inspect(),done(),done(),
    ]);
    for(const t of [1335,1455,1695]){
      const reply=nextReply('Omaha');wall=t;advance(t);await reply;
    }
    const intervals=()=>live.chat.filter(l=>l.thread==='Omaha'&&l.event==='agent_prompt'&&l.simulation_s>=1335).map(l=>l.data?.review_interval_wall_s);
    assert.deepEqual(intervals(),[120,120,240]);
    assert.deepEqual(speeds,[8]);
    const activeReview=nextReply('Omaha');wall=1815;advance(1815);await activeReview;
    assert.deepEqual(intervals(),[120,120,240,120],'an earlier write in the run restores the base interval');
  }finally{await theater.close();live.close();await rm(dir,{recursive:true,force:true});}
});
