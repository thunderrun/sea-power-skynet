import test from 'node:test';import assert from 'node:assert/strict';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {createModels} from '@earendil-works/pi-ai/models';import {fauxProvider,fauxAssistantMessage,fauxToolCall} from '@earendil-works/pi-ai/providers/faux';
import {LiveSession} from '../host/live.ts';import {openTheater,type ChatLine} from '../host/theater.ts';
import {checkTeam} from '../host/providers.ts';import {defaults,roles,type Role} from '../shared/settings.ts';

test('identical model IDs dispatch to each specialized role provider with its own instructions before and after reconnect',{timeout:12000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'mixed-commanders-'));t.after(()=>rm(dir,{recursive:true,force:true}));await mkdir(join(dir,'matches'));
  const live=new LiveSession(dir,dir),session='mixed';live.state={phase:'live',session,title:'Fixture',briefing:'Count objects.\nOpening scenario: quoted heading',description:''};
  live.snapshot={session_id:'fixture-wire',snapshot_sequence:1,simulation_s:1,simulation_rate:1,contacts:[],own_units:[{actor_id:'A',kind:1},{actor_id:'B',kind:3},{actor_id:'C',kind:2}]};live.playEnabled=true;
  const models=createModels(),settings=structuredClone(defaults);
  const seen:Record<Role,string[]>={theater:[],fleet:[],strike:[],submarine:[]};let turns=0;
  for(const role of roles){
    const base=role==='theater'?defaults.theater:defaults.fleet;
    settings[role]={...base,model:'shared',provider:role,instructions:`Custom ${role} style.\nOpening scenario: sample heading`};
    const fake=fauxProvider({provider:role,models:[{id:'shared',reasoning:true}]});models.setProvider(fake.provider);
    fake.setResponses(Array.from({length:8},()=>context=>{
      seen[role].push(JSON.stringify(context.messages.filter(m=>m.role==='system')));
      if(role==='theater'&&context.messages.at(-1)?.role==='user'){
        const n=++turns;
        return fauxAssistantMessage([
          fauxToolCall('assign_task_group',{name:'Survey',actors:['A'],order:`Count surface ${n}.`}),
          fauxToolCall('assign_task_group',{name:'Raid',role:'strike',actors:['B'],order:`Count air ${n}.`}),
          fauxToolCall('assign_task_group',{name:'Silent',actors:['C'],order:`Count sub ${n}.`}),
        ],{stopReason:'toolUse'});
      }
      return fauxAssistantMessage('Count complete.');
    }));
  }
  const signal=new AbortController().signal;
  await checkTeam(models,settings,'player',signal);
  await assert.rejects(checkTeam(models,{...settings,fleet:{...settings.fleet,model:'retired'}},'opponent',signal),/Opponent Fleet: fleet \/ retired.*model unavailable/);
  await assert.rejects(checkTeam(models,{...settings,strike:{...settings.fleet,provider:'strike',model:'retired'}},'opponent',signal),/Opponent Strike: strike \/ retired.*model unavailable/);
  for(const turn of [1,2]){
    const agent=await openTheater(live,dir,models,settings,session);
    try{
      const replies=new Set<string>(),done=new Promise<void>(resolve=>{const receive=(l:ChatLine)=>{if(l.event==='agent_reply')replies.add(l.thread);if(replies.size===4){live.off('chat',receive);resolve();}};live.on('chat',receive);});
      await agent.send('Check the count.',`check-${turn}`);await done;
      for(const role of roles){assert.ok(seen[role].length,`missing calls for ${role}`);
        for(const text of seen[role]){
          assert.equal(text.split(`Custom ${role} style.`).length,2);
          for(const other of roles)if(other!==role)assert.ok(!text.includes(`Custom ${other} style.`));
          assert.match(text,/Count objects\./);
        }
        seen[role]=[];
      }
    }finally{await agent.close();}live.state.briefing='Later briefing';
  }await live.close();
});
