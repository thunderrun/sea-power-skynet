import {createHash,randomUUID} from 'node:crypto';
import {mkdir,rename,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {createProvider,type Model,type ProviderStreams,type ThinkingLevelMap} from '@earendil-works/pi-ai';
import type {MutableModels} from '@earendil-works/pi-ai/models';
import {openAICompletionsApi} from '@earendil-works/pi-ai/api/openai-completions.lazy';
import type {EndpointConfig} from '../shared/settings.ts';
import {configDirectory,encodePrivate,readPrivate} from './private-config.ts';

type EndpointModel={id:string;contextWindow?:number};
type Endpoint=EndpointConfig & {apiKey?:string;models:EndpointModel[];totalSlots?:number;effortLevels?:string[]};
const validWindow=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=2;
const validSlots=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=1&&v<=1024;
const knownEffortValues=['off','none','minimal','low','medium','high','xhigh','max'] as const;
const effortKeys=['minimal','low','medium','high','xhigh','max'] as const;
const validEffort=(v:unknown):v is string=>typeof v==='string'&&(knownEffortValues as readonly string[]).includes(v);
const validId=(v:unknown):v is string=>typeof v==='string'&&!!v.trim()&&v.length<=256;
export class EndpointError extends Error{}
const providerId=(url:string)=>'endpoint-'+createHash('sha256').update(url).digest('hex').slice(0,24);
export const isEndpointProvider=(id?:string):boolean=>typeof id==='string'&&id.startsWith('endpoint-');
const slotsByModels=new WeakMap<object,Map<string,number>>();
function modelSlotMap(models:object){
  let map=slotsByModels.get(models);
  if(!map){map=new Map();slotsByModels.set(models,map);}
  return map;
}
export const endpointTotalSlots=(models:object,id?:string):number|undefined=>id?slotsByModels.get(models)?.get(id):undefined;

const directFetch=(send:typeof fetch=fetch):typeof fetch=>(url,init)=>send(url,{...init,redirect:'error'});
const completions=openAICompletionsApi();
const endpointChat:ProviderStreams={
  stream:(model,context,options)=>completions.stream(model,context,{...options,fetch:directFetch(options?.fetch)}),
  streamSimple:(model,context,options)=>completions.streamSimple(model,context,{...options,fetch:directFetch(options?.fetch)}),
};

function parseConfig(input:Partial<EndpointConfig>):EndpointConfig{
  let url:URL;
  try{url=new URL(input.url??'');}catch{throw new EndpointError('Enter an HTTP or HTTPS API base URL, for example http://localhost:8080/v1.');}
  if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.search||url.hash)throw new EndpointError('Use an HTTP or HTTPS base URL without credentials, query, or fragment.');
  if(url.pathname==='/')url.pathname='/v1';
  const {contextWindow,reasoning}=input;
  if(contextWindow!==undefined&&!validWindow(contextWindow))throw new EndpointError('Enter a whole number of at least 2 tokens, or leave the context window blank for Auto.');
  if(reasoning!=='server'&&reasoning!=='openai'&&reasoning!=='qwen')throw new EndpointError('Choose a supported reasoning format.');
  return {url:url.href.replace(/\/+$/,''),contextWindow,reasoning};
}

async function readJsonBody(response:Response,limitBytes:number):Promise<unknown>{
  if(!response.body)return undefined;
  const reader=response.body.getReader(),chunks:Uint8Array[]=[];let bytes=0;
  for(;;){
    const {value,done}=await reader.read();if(done)break;
    bytes+=value.length;
    if(bytes>limitBytes){await reader.cancel();throw new EndpointError(`Endpoint response exceeds ${Math.round(limitBytes/1024)} KiB.`);}
    chunks.push(value);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

type EndpointProps={totalSlots?:number;contextWindow?:number;effortLevels?:string[]};
async function probeProps(url:string,key?:string):Promise<EndpointProps>{
  const root=url.replace(/\/v1$/i,'');
  try{
    const r=await fetch(root+'/props',{headers:key?{Authorization:`Bearer ${key}`}:{},redirect:'error',signal:AbortSignal.timeout(2000)});
    if(!r.ok){await r.body?.cancel();return {};}
    const body=await readJsonBody(r,256*1024);
    if(!body||typeof body!=='object')return {};
    const props=body as Record<string,unknown>;
    const totalSlots=validSlots(props.total_slots)?props.total_slots:undefined;
    const gen=props.default_generation_settings as Record<string,unknown>|undefined;
    const contextWindow=validWindow(gen?.n_ctx)?gen.n_ctx:undefined;
    const caps=props.chat_template_caps as Record<string,unknown>|undefined;
    const rawLevels=Array.isArray(caps?.reasoning_effort_levels)?caps.reasoning_effort_levels.filter(validEffort):[];
    const effortLevels=rawLevels.length?[...new Set(rawLevels)]:undefined;
    return {totalSlots,contextWindow,effortLevels};
  }catch{return {};}
}

async function discover(url:string,key?:string):Promise<{models:EndpointModel[];props:EndpointProps}>{
  let data:unknown;
  try{
    const r=await fetch(url+'/models',{headers:key?{Authorization:`Bearer ${key}`}:{},redirect:'error',signal:AbortSignal.timeout(8000)});
    if(!r.ok||!r.body){await r.body?.cancel();throw new EndpointError(`Model listing returned HTTP ${r.status}. Check the base URL and API key.`);}
    const parsed=await readJsonBody(r,4*1024*1024);
    data=(parsed as {data?:unknown})?.data;
  }catch(e){if(e instanceof EndpointError)throw e;throw new EndpointError('Could not read the endpoint’s /models list. Check the URL and that the server is reachable from the companion.');}
  const rows=Array.isArray(data)?data:[];
  const isLlamaCpp=rows.some(row=>row?.owned_by==='llamacpp'||validWindow(row?.meta?.n_ctx));
  const props=isLlamaCpp?await probeProps(url,key):{};
  const found=new Map<string,EndpointModel>();
  for(const row of rows){
    if(!validId(row?.id))continue;
    const listed=[row.loaded_context_length,row.max_model_len,row.context_length,row.context_window,row.max_context_length,row.meta?.n_ctx].find(validWindow);
    // A hosted route or another deployment of the same model can advertise a smaller window.
    // For single-model llama.cpp servers, /props default_generation_settings.n_ctx is the per-slot limit.
    const limits=[listed,row.top_provider?.context_length,rows.length===1?props.contextWindow:undefined,found.get(row.id)?.contextWindow].filter(validWindow);
    found.set(row.id,{id:row.id,contextWindow:limits.length?Math.min(...limits):props.contextWindow});
  }
  if(!found.size)throw new EndpointError('No model IDs were returned. Load a tool-capable chat model on the server.');
  return {models:[...found.values()],props};
}

const llamaEffortKwargs={
  enable_thinking:{$var:'thinking.enabled' as const},
  reasoning_effort:{$var:'thinking.effort' as const},
};

function llamaEffortMap(effortLevels?:string[]):ThinkingLevelMap|undefined{
  if(!effortLevels?.length)return undefined;
  const supported=new Set(effortLevels);
  if(!effortKeys.some(level=>supported.has(level)))return undefined;
  // Leave `off` unmapped unless the template declares a dedicated `none`/`off` level:
  // `off: null` hides `off`, whereas leaving it unmapped offers `off` (sending `enable_thinking: false`).
  const map:Record<string,string|null>=supported.has('none')?{off:'none'}:supported.has('off')?{off:'off'}:{};
  for(const level of effortKeys)map[level]=supported.has(level)?level:null;
  return map as ThinkingLevelMap;
}

function register(models:MutableModels,e:Endpoint){
  const id=providerId(e.url);
  const slotMap=modelSlotMap(models);
  if(validSlots(e.totalSlots))slotMap.set(id,e.totalSlots);else slotMap.delete(id);
  const llamaEfforts=e.reasoning==='openai'?llamaEffortMap(e.effortLevels):undefined;
  const effortMap=e.reasoning==='qwen'?{minimal:null,medium:null,high:null}:llamaEfforts;
  const entries=e.models.map((model):Model<'openai-completions'>=>{
    const contextWindow=e.contextWindow??model.contextWindow??32768;
    return {id:model.id,name:model.id,api:'openai-completions',provider:id,baseUrl:e.url,
      input:['text'],reasoning:e.reasoning!=='server',contextWindow,maxTokens:Math.min(32768,contextWindow),
      ...(effortMap?{thinkingLevelMap:effortMap}:{}),cost:{input:0,output:0,cacheRead:0,cacheWrite:0},
      compat:{supportsStore:false,supportsDeveloperRole:false,supportsStrictMode:false,maxTokensField:'max_tokens',
        supportsReasoningEffort:e.reasoning==='openai'&&!llamaEfforts,
        thinkingFormat:e.reasoning==='qwen'?'qwen-chat-template':llamaEfforts?'chat-template':'openai',
        ...(llamaEfforts?{chatTemplateKwargs:llamaEffortKwargs}:{})}};
  });
  models.setProvider(createProvider({id,name:e.url,baseUrl:e.url,models:entries,api:endpointChat,
    auth:{apiKey:{name:'Endpoint API key',resolve:async()=>({auth:{apiKey:e.apiKey||'local'}})}}}));
}

export async function endpointProviders(models:MutableModels,directory=configDirectory()){
  const path=join(directory,'endpoints.json');
  let entries:Endpoint[]=[],loadError:string|undefined;
  try{
    const saved=await readPrivate(path);
    if(!Array.isArray(saved))throw Error();
    entries=saved.map(e=>{
      const config=parseConfig(e);
      const savedModels=e.models??e.modelIds?.map((id:string)=>({id})); // Older endpoint files stored only IDs.
      if(!Array.isArray(savedModels)||!savedModels.every(m=>validId(m?.id)&&(m.contextWindow===undefined||validWindow(m.contextWindow)))||e.apiKey!==undefined&&typeof e.apiKey!=='string')throw Error();
      const totalSlots=validSlots(e.totalSlots)?e.totalSlots:undefined;
      const effortLevels=Array.isArray(e.effortLevels)&&e.effortLevels.length&&e.effortLevels.every(validEffort)?[...new Set(e.effortLevels as string[])]:undefined;
      return {...config,models:savedModels,apiKey:e.apiKey,...(totalSlots!==undefined?{totalSlots}:{}),...(effortLevels?{effortLevels}:{})};
    });
    for(const entry of entries)register(models,entry);
  }catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT'){
    loadError='Could not read endpoints.json in the companion configuration directory. Repair the file before saving endpoints.';console.warn(loadError);
  }}
  let tail=Promise.resolve();
  function serial<T>(run:()=>Promise<T>){
    const operation=tail.then(async()=>{
      if(loadError)throw new EndpointError(loadError);
      return run();
    });tail=operation.then(()=>{},()=>{});return operation;
  }
  async function persist(next:Endpoint[]){
    await mkdir(directory,{recursive:true,mode:0o700});const tmp=path+'.'+randomUUID();
    try{await writeFile(tmp,await encodePrivate(next),{mode:0o600,flag:'wx'});await rename(tmp,path);}finally{await rm(tmp,{force:true});}
  }
  function save(input:Partial<EndpointConfig>&{provider?:string;apiKey?:string}){
    return serial(async()=>{
      const config=parseConfig(input),old=entries.find(e=>e.url===config.url);
      if(input.provider!==undefined&&(!old||input.provider!==providerId(config.url)))throw new EndpointError('To use another server address, add a new endpoint and select it in your profile.');
      if(old&&input.provider===undefined)throw new EndpointError('Endpoint already configured. Open it under Configured to edit its settings.');
      if(input.apiKey!==undefined&&typeof input.apiKey!=='string')throw new EndpointError('Invalid API key.');
      const apiKey=input.apiKey?.trim()||old?.apiKey;
      const {models:discovered,props}=await discover(config.url,apiKey);
      const endpoint:Endpoint={...config,apiKey,models:discovered,
        ...(props.totalSlots!==undefined?{totalSlots:props.totalSlots}:{}),
        ...(props.effortLevels?{effortLevels:props.effortLevels}:{})};
      const next=[...entries.filter(e=>e!==old),endpoint];
      await persist(next);
      register(models,endpoint);entries=next;return {provider:providerId(config.url)};
    });
  }
  function remove(id:string){
    return serial(async()=>{
      const next=entries.filter(e=>providerId(e.url)!==id);
      if(next.length===entries.length)return;
      await persist(next);models.deleteProvider(id);slotsByModels.get(models)?.delete(id);entries=next;
    });
  }
  return {save,remove,config(id:string):EndpointConfig|undefined{
    const e=entries.find(e=>providerId(e.url)===id);if(e)return {url:e.url,reasoning:e.reasoning,contextWindow:e.contextWindow};
  }};
}
