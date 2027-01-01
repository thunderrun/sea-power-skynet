import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {createModels} from '@earendil-works/pi-ai/models';
import {fauxAssistantMessage,fauxProvider,fauxToolCall} from '@earendil-works/pi-ai/providers/faux';
import {githubCopilotProvider} from '@earendil-works/pi-ai/providers/github-copilot';
import {applyModelCompatibility,compatibilityChoices} from '../host/model-compatibility.ts';
import {LiveSession} from '../host/live.ts';
import {openTheater} from '../host/theater.ts';
import {defaults} from '../shared/settings.ts';

const provider='github-copilot',neon='gemini-4-neon';
const tools=[{type:'function',function:{name:'lookup',parameters:{type:'object',properties:{query:{anyOf:[
  {type:'object',properties:{section:{enum:['overview','details']},kind:{const:'name'},value:{type:'string'}},required:['kind','value']},
  {type:'object',properties:{kind:{const:'index'},value:{type:'number'},allowed:{enum:[true,false]}}},
]}}}}}];
const payload={max_completion_tokens:65_536,tools};
const typedTools=structuredClone(tools);
Object.assign(typedTools[0].function.parameters.properties.query.anyOf[0].properties.section!,{type:'string'});
for(const variant of typedTools[0].function.parameters.properties.query.anyOf)Object.assign(variant.properties.kind,{type:'string'});
Object.assign(typedTools[0].function.parameters.properties.query.anyOf[1].properties.allowed!,{type:'boolean'});

test('Copilot Neon adds implied types to tool enums and constants without changing the registered schema',()=>{
  const models=createModels();models.setProvider(githubCopilotProvider());
  const model=models.getModel(provider,neon)!;
  assert.deepEqual(compatibilityChoices(model),{maxOutputTokens:65_536,toolSchema:'typed'});
  assert.deepEqual(applyModelCompatibility(model,payload,defaults.theater),{payload:{...payload,tools:typedTools}});
  assert.notDeepEqual(payload.tools,typedTools);
  assert.equal(applyModelCompatibility(model,payload,{...defaults.theater,toolSchema:'original'}),undefined);
  assert.equal(applyModelCompatibility({...model,provider:'another-provider'},payload,defaults.theater),undefined);
  const sol=models.getModel(provider,'gpt-6.2-sol')!;
  assert.deepEqual(applyModelCompatibility(sol,{max_output_tokens:128_000},{...defaults.theater,maxOutputTokens:8192}),{payload:{max_output_tokens:8192}});
  assert.equal(applyModelCompatibility(sol,{max_output_tokens:4096},{...defaults.theater,maxOutputTokens:8192}),undefined);
});

test('turn compatibility follows the Theater and Task profiles, including analysis workers',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'commander-compat-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  await mkdir(join(dir,'matches'));
  const live=new LiveSession(dir,dir);live.state={phase:'live',title:'Fixture',briefing:'',description:'',session:'fixture'};
  live.snapshot={session_id:'fixture-link',scene_generation:1,snapshot_sequence:12,simulation_s:12,simulation_rate:1,contacts:[],own_units:[{actor_id:'A'}]};
  live.playEnabled=true;
  const models=createModels();models.setProvider(githubCopilotProvider());
  const copilot=models.getModel(provider,neon)!;
  const fake=createModels(),fixture=fauxProvider({models:[{id:'fixture'}]});fake.setProvider(fixture.provider);
  models.streamSimple=(_model,context,options)=>fake.streamSimple(fake.getModel('faux','fixture')!,context,options);
  const settings={theater:{...defaults.theater,model:neon,maxOutputTokens:8192},
    fleet:{...defaults.fleet,model:neon,maxOutputTokens:4096,toolSchema:'original' as const},
    strike:{...defaults.fleet,model:neon,maxOutputTokens:2048,toolSchema:'typed' as const},
    submarine:{inheritFleet:true as const,instructions:''}};
  const requests=new Map<string,unknown>();
  fixture.setResponses(Array.from({length:12},()=>async(context,options)=>{
    const result=await options?.onPayload?.(payload,copilot)??payload;
    const system=context.messages.filter(m=>m.role==='system').map(m=>m.sections?.instructions??'').join('\n');
    const last=context.messages.at(-1),text=last?.role==='user'?String(last.content):'';
    if(text==='Open fixture'){
      requests.set('Theater',result);
      return fauxAssistantMessage([
        fauxToolCall('assign_task_group',{name:'Survey',actors:['A'],order:'Measure the fixture.'}),
        fauxToolCall('assign_task_group',{name:'StrikeOne',role:'strike',actors:['B'],order:'Strike the fixture.'}),
      ],{stopReason:'toolUse'});
    }
    if(last?.role==='toolResult'&&last.toolName==='assign_task_group'){
      return fauxAssistantMessage(fauxToolCall('delegate_analysis',{question:'Analyze the fixture.'}),{stopReason:'toolUse'});
    }
    if(system.includes('You command "Survey"'))requests.set('Fleet',result);
    if(system.includes('You command "StrikeOne"'))requests.set('Strike',result);
    if(text==='Analyze the fixture.')requests.set('Analysis',result);
    return fauxAssistantMessage('Fixture answered.');
  }));
  live.snapshot.own_units.push({actor_id:'B',kind:3});
  const theater=await openTheater(live,dir,models,settings,'fixture');
  try{
    await theater.send('Open fixture','open');
    const deadline=AbortSignal.timeout(3500);
    while(!live.chat.some(row=>row.event==='agent_prompt'&&row.data?.sender==='Analysis worker')||!requests.has('Fleet')||!requests.has('Strike')){
      await once(live,'chat',{signal:deadline});
    }
    assert.deepEqual(requests.get('Theater'),{...payload,max_completion_tokens:8192,tools:typedTools});
    assert.deepEqual(requests.get('Fleet'),{...payload,max_completion_tokens:4096});
    assert.deepEqual(requests.get('Strike'),{...payload,max_completion_tokens:2048,tools:typedTools});
    assert.deepEqual(requests.get('Analysis'),requests.get('Theater'));
  }finally{await theater.close();await live.close();}
});
