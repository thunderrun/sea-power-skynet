import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {createModels} from '@earendil-works/pi-ai/models';
import {fauxProvider,fauxAssistantMessage,fauxToolCall} from '@earendil-works/pi-ai/providers/faux';
import {profileProbe} from '../host/profile-probe.ts';
import {defaults} from '../shared/settings.ts';

test('a real Pi harness runs three independent tool-using conversations against a scripted provider',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sea-power-pi-test-'));
  try{
    const models=createModels(),fake=fauxProvider({models:[defaults.theater,defaults.fleet].map(p=>({id:p.model,reasoning:true}))});
    models.setProvider(fake.provider);fake.setResponses(Array.from({length:6},()=>context=>context.messages.filter(m=>m.role!=='system').at(-1)?.role==='toolResult' ? fauxAssistantMessage('7') : fauxAssistantMessage(fauxToolCall('inspect_counter',{}),{stopReason:'toolUse'})));
    const r=await profileProbe(models,'faux',join(dir,'match.sqlite'));assert.deepEqual(r.results,['done','done','done']);assert.equal(r.threadsWithToolCalls,3);assert.deepEqual(r.configuredModels,[defaults.theater.model,defaults.fleet.model,defaults.fleet.model]);
  }finally{await rm(dir,{recursive:true,force:true});}
});
