import {configDirectory,encodePrivate,readPrivate} from './private-config.ts';
import { join } from 'node:path';
import { mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { builtinModels, radiusProvider } from '@earendil-works/pi-ai/providers/all';
import { getSupportedThinkingLevels,type CreateModelsOptions,type Models } from '@earendil-works/pi-ai/models';
import type {Credential, CredentialStore} from '@earendil-works/pi-ai';
import {roleName,configuredRoles,resolveProfile,sideName,type AuthMethod,type CommanderSide,type MatchSettings,type ProviderChoice} from '../shared/settings.ts';
import {azureSetup} from './azure-setup.ts';
import {compatibilityChoices} from './model-compatibility.ts';

type ModelsStore=NonNullable<CreateModelsOptions['modelsStore']>;
type AccountCatalog=Parameters<ModelsStore['write']>[1]&{account?:string};

function catalogAccount(credential?:Credential){
  if(credential?.type==='oauth'&&typeof credential.catalogAccount==='string')return credential.catalogAccount;
  const secret=credential?.type==='api_key'?credential.key:credential?.refresh;
  if(secret)return createHash('sha256').update(`${credential?.type}:${secret}`).digest('hex');
}

function accountRadiusProvider(){
  const radius=radiusProvider();
  const oauth=radius.auth.oauth!;
  return {...radius,auth:{...radius.auth,oauth:{...oauth,async refresh(credential:Parameters<typeof oauth.refresh>[0],signal:AbortSignal){
    // Refresh can rotate tokens without changing accounts.
    return {...await oauth.refresh(credential,signal),catalogAccount:catalogAccount(credential)};
  }}},async refreshModels(context:Parameters<NonNullable<typeof radius.refreshModels>>[0]){
    const account=catalogAccount(context.credential);
    await radius.refreshModels!({...context,publish(publication){
      const persist=publication.persist;
      const catalog:AccountCatalog|null|undefined=persist?{...persist,account}:persist;
      return context.publish({...publication,persist:catalog});
    }});
  }};
}

export {configDirectory};
export async function installationId(directory=configDirectory()){
  const path=join(directory,'installation-id');
  try{return await readFile(path,'utf8');}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
  await mkdir(directory,{recursive:true,mode:0o700});const id=randomUUID();
  try{await writeFile(path,id,{mode:0o600,flag:'wx'});return id;}
  catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;return readFile(path,'utf8');}
}
export function companionModels(directory=configDirectory()) {
  return companionProviders(directory).models;
}
export function companionProviders(directory=configDirectory()) {
  let tail=Promise.resolve();
  function file(id:string,kind='provider'){
    if(!/^[a-z0-9][a-z0-9_-]*$/.test(id))throw Error('Unknown credential store');
    return join(directory,kind==='provider'&&id==='github-copilot'?'copilot.json':`${kind}-${id}.json`);
  }
  async function read(id:string):Promise<Credential|undefined> {
    try{return await readPrivate(file(id));}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return undefined;throw Error('Provider credential store unavailable');}
  }
  async function serial<T>(fn:()=>Promise<T>){const op=tail.then(fn);tail=op.then(()=>{},()=>{});return op;}
  async function writePrivate(path:string,value:unknown){
    await mkdir(directory,{recursive:true,mode:0o700});const tmp=join(directory,randomUUID()+'.tmp');const h=await open(tmp,'wx',0o600);
    try{try{await h.writeFile(await encodePrivate(value));await h.sync();}finally{await h.close();}await rename(tmp,path);}finally{await rm(tmp,{force:true});}
  }
  const credentials:CredentialStore={read,async list(){const rows=await Promise.all(models.getProviders().map(async p=>{const c=await read(p.id);return c&&{providerId:p.id,type:c.type};}));return rows.filter(x=>x!==undefined);},
    modify:(id,fn,opts)=>serial(async()=>{opts?.signal?.throwIfAborted();const before=await read(id),after=await fn(before);if(!after)return before;
      await writePrivate(file(id),after);return after;}),
    delete:(id,opts)=>serial(async()=>{opts?.signal?.throwIfAborted();await rm(file(id),{force:true});})};
  const catalogs:ModelsStore={
    async read(id,opts){
      opts?.signal?.throwIfAborted();
      const account=catalogAccount(await read(id).catch(()=>undefined));
      if(!account)return undefined;
      const catalog=await readPrivate(file(id,'catalog')).catch(()=>undefined);
      return catalog?.account===account&&Array.isArray(catalog.models)?catalog:undefined;
    },
    write:(id,catalog:AccountCatalog,opts)=>serial(async()=>{
      opts?.signal?.throwIfAborted();
      // Ignore a publication that completed after the signed-in account changed.
      if(catalog.account&&catalog.account===catalogAccount(await read(id)))await writePrivate(file(id,'catalog'),catalog);
    }),
    delete:(id,opts)=>serial(async()=>{
      opts?.signal?.throwIfAborted();
      await rm(file(id,'catalog'),{force:true});
    }),
  };
  const models=builtinModels({credentials,modelsStore:catalogs});
  models.setProvider(accountRadiusProvider());
  const hasSavedCredentials=async(id:string)=>stat(file(id)).then(()=>true,()=>false);
  async function resetCatalog(id:string){
    if(id!=='radius')return;
    // Replacing Radius also cancels refreshes and restores the shipped catalog.
    models.setProvider(accountRadiusProvider());await catalogs.delete(id);
  }
  return {models,azure:azureSetup(models,credentials),hasSavedCredentials,resetCatalog};
}

export async function providerCatalog(models:Models,hasSavedCredentials:(id:string)=>Promise<boolean>):Promise<ProviderChoice[]>{
  const rows=await Promise.all(models.getProviders().map(async p=>{
    const [auth,saved]=await Promise.all([models.checkAuth(p.id).catch(()=>undefined),hasSavedCredentials(p.id)]);
    const configured=!!auth;
    // A provider can be signed in but temporarily unable to list models. The other
    // providers, replay library, and camera should still start in that case.
    const choices=configured?await models.getAvailable(p.id,{signal:AbortSignal.timeout(8000)}).catch(()=>[]):models.getModels(p.id);
    const methods:{type:AuthMethod;label:string}[]=[];
    if(p.auth.oauth)methods.push({type:'oauth',label:p.auth.oauth.loginLabel??`Sign in with ${p.name}`});
    if(p.auth.apiKey?.login)methods.push({type:'api_key',label:`Set up ${p.auth.apiKey.name}`});
    return {id:p.id,name:p.name,configured,saved,methods,dynamic:!!p.refreshModels,models:choices.map(m=>({id:m.id,name:m.name,
      efforts:m.reasoning?['default',...getSupportedThinkingLevels(m)]:['default'],...compatibilityChoices(m)}))};
  }));return rows.filter(p=>p.dynamic||p.models.length||models.getModels(p.id).length).sort((a,b)=>Number(b.configured)-Number(a.configured)||a.name.localeCompare(b.name));
}

export class CommanderConfigError extends Error{}
export async function checkTeam(models:Models,settings:MatchSettings,side:CommanderSide,signal:AbortSignal){
  const checked=new Set<string>();
  for(const role of configuredRoles(settings)){
    const p=resolveProfile(settings,role),key=`${p.provider}\0${p.model}\0${p.effort}`;
    if(checked.has(key))continue;
    const label=`${sideName[side]} ${roleName[role]}: ${p.provider} / ${p.model}`;
    if(!await models.checkAuth(p.provider,{signal}))throw new CommanderConfigError(`${label} — configure the provider in Commanders.`);
    if(!models.getModel(p.provider,p.model)&&models.getProvider(p.provider)?.refreshModels)await models.refresh({providers:[p.provider],signal});
    const model=(await models.getAvailable(p.provider,{signal})).find(m=>m.id===p.model);
    if(!model)throw new CommanderConfigError(`${label} — model unavailable. Check the provider account or choose another model for the next mission.`);
    if(p.effort!=='default'&&!getSupportedThinkingLevels(model).some(e=>e===p.effort))throw new CommanderConfigError(`${label} — unsupported reasoning effort: ${p.effort}.`);
    checked.add(key);
  }
}
