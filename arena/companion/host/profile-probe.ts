import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import type { Models } from '@earendil-works/pi-ai/models';
import { Harness,createRegistry,defineExtension,defineTool, type AgentChange } from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { obj } from '@earendil-works/pi-schema';
import {defaults} from '../shared/settings.ts';
import {withModelDeadline,requestDeadlineMs} from './model-deadline.ts';

// Probe uses authored counters only. A successful answer without a tool call is not a pass.
export async function profileProbe(models:Models,provider:string,path:string){
  return probeModels(models,path,[defaults.theater,defaults.fleet,defaults.fleet].map(p=>({provider,modelId:p.model})));
}
export async function probeModels(models:Models,path:string,selected:{provider:string;modelId:string}[]){
  const toolCalls=new Set<number>();
  const inspect=defineTool({name:'inspect_counter',description:'Read the fixture counter for your thread.',parameters:obj({}),
    execute:async(_args,api)=>{toolCalls.add(api.conversationId);return {output:[{type:'text',text:'counter = 7'}]};}});
  const registry=createRegistry();registry.install(defineExtension({name:'probe',tools:[inspect]}));
  const harness=await Harness.open(await openNodeSqliteStorage(path),{models:withModelDeadline(models,requestDeadlineMs),registry,settings:{retry:{enabled:false},stream:{maxRetries:0}}},ctx);
  const agent=(model:typeof selected[number]):AgentChange=>({model,maxTurns:3,instructions:'This is an isolated counter check. Call inspect_counter once, then return its value.'});
  try{
    const sessions=await Promise.all(selected.map((m,i)=>i===0?harness.root(ctx,{agent:agent(m)}):harness.createConversation({ownership:{kind:'ownerless'},agent:agent(m)},ctx)));
    const results=await Promise.all(sessions.map(async s=>{const sub=await s.submit({type:'input',content:'Read the counter using your tool.'},ctx);return (await sub.wait(ctx)).status;}));
    return {results,threadsWithToolCalls:toolCalls.size,configuredModels:await Promise.all(sessions.map(async s=>(await s.agent(ctx)).model?.modelId))};
  }finally{await harness.close(ctx);}
}
