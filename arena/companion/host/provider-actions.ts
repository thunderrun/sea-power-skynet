import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import type {AuthPrompt,AuthEvent,Models} from '@earendil-works/pi-ai';
import type {AuthMethod} from '../shared/settings.ts';
import {probeModels} from './profile-probe.ts';
import {installationId} from './providers.ts';

export type LoginView={id:string;state:'working'|'done'|'incomplete'|'failed';event?:AuthEvent;progress?:string;message?:string;prompt?:{step:number;input:AuthPrompt}};
export class ProviderError extends Error{}
type ProviderConnected=(provider:string)=>Promise<string|undefined>;

/** Pi owns the sequence of setup questions (including device and callback flows).
 * Only public challenges cross back to the local page, never answers or credentials. */
function beginLogin(models:Models,provider:string,method:AuthMethod,deviceId:string,configured:ProviderConnected){
  const stop=new AbortController(),signal=AbortSignal.any([stop.signal,AbortSignal.timeout(15*60_000)]);
  const view:LoginView={id:crypto.randomUUID(),state:'working'};
  let step=0,answer:((value:string)=>void)|undefined;
  void models.login(provider,method,{signal,notify(event){
    if(event.type==='progress')view.progress=event.message;
    else {view.event=event;delete view.progress;}
  },prompt(input){
    const pending=input.signal?AbortSignal.any([input.signal,signal]):signal;
    pending.throwIfAborted();
    return new Promise<string>((resolve,reject)=>{
      const clear=()=>{pending.removeEventListener('abort',abort);delete view.prompt;answer=undefined;};
      const abort=()=>{clear();reject(Error('Login step cancelled'));};
      const {signal:_signal,...publicInput}=input;
      view.prompt={step:++step,input:publicInput};answer=value=>{clear();resolve(value);};
      pending.addEventListener('abort',abort,{once:true});
    });
  }},{agentName:'Sea Power Commander',getDeviceId:()=>deviceId})
    .then(()=>configured(provider)).then(message=>{view.message=message;view.state=message?'incomplete':'done';},()=>{view.state='failed';})
    .finally(()=>{delete view.event;delete view.progress;delete view.prompt;answer=undefined;});
  return {view,cancel:()=>stop.abort(),respond(index:number,value:string){
    if(!answer||view.prompt?.step!==index)throw new ProviderError('This sign-in step has ended.');
    const prompt=view.prompt.input;
    if(prompt.type==='select'&&!prompt.options.some(option=>option.id===value))throw new ProviderError('Choose an available option.');
    if(prompt.type!=='text'&&!value.trim())throw new ProviderError('Enter a value to continue.');
    answer(prompt.type==='secret'?value.trim():value);
  }};
}

export function providerActions(models:Models,configured:ProviderConnected,resetCatalog:(provider:string)=>Promise<void>){
  let login:ReturnType<typeof beginLogin>|undefined,testing=false,clearing=false;
  return {close:()=>login?.cancel(),async run(input:{action:string;provider?:string;method?:AuthMethod;id?:string;step?:number;answer?:string;model?:string}){
    if(['status','answer','cancel'].includes(input.action)){
      if(!login||input.id!==login.view.id)throw new ProviderError('Sign-in session ended. Start sign-in again.');
      if(input.action==='cancel')login.cancel();
      if(input.action==='answer'){
        if(typeof input.answer!=='string'||typeof input.step!=='number')throw new ProviderError('Missing sign-in answer.');
        login.respond(input.step,input.answer);
      }return login.view;
    }
    const p=input.provider&&models.getProvider(input.provider);if(!p)throw new ProviderError('Unknown Pi provider.');
    if(clearing)throw new ProviderError('Wait for the provider settings to finish clearing.');
    if(input.action==='clear_provider'){
      if(login?.view.state==='working'||testing)throw new ProviderError('Finish provider setup or testing before clearing settings.');
      clearing=true;
      try{await resetCatalog(p.id);await models.logout(p.id);return {};}
      finally{clearing=false;}
    }
    if(input.action==='login'){
      if(!(input.method==='api_key'&&p.auth.apiKey?.login||input.method==='oauth'&&p.auth.oauth))throw new ProviderError('This setup method is unavailable.');
      const deviceId=await installationId();
      if(clearing||login?.view.state==='working')throw new ProviderError('Another provider change is in progress. Finish it before starting setup.');
      login=beginLogin(models,p.id,input.method,deviceId,configured);return login.view;
    }
    if(input.action==='refresh'){
      if(!p.refreshModels||!await models.checkAuth(p.id))throw new ProviderError('Connect a provider with a refreshable model catalog first.');
      const result=await models.refresh({providers:[p.id],force:true,signal:AbortSignal.timeout(30_000)});
      if(result.aborted||result.errors.size)throw new ProviderError('Could not refresh this provider’s catalog. Check its configuration.');return {};
    }
    if(input.action!=='test'||typeof input.model!=='string')throw new ProviderError('Unknown provider action.');
    if(testing)throw new ProviderError('A model test is already running.');
    testing=true;
    try{
      const model=(await models.getAvailable(p.id)).find(m=>m.id===input.model);if(!model)throw new ProviderError('Configure the provider and select an available chat model.');
      const dir=await mkdtemp(join(tmpdir(),'commander-probe-'));
      try{
        const result=await probeModels(models,join(dir,'probe.sqlite'),[{provider:p.id,modelId:model.id}]);
        if(result.results[0]!=='done'||result.threadsWithToolCalls!==1)throw new ProviderError('Fixture tool check failed. Check the account, endpoint, and model access.');
        return {tested:true,provider:p.id,model:model.id};
      }finally{await rm(dir,{recursive:true,force:true});}
    }finally{testing=false;}
  }};
}
