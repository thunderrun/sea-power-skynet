import type {CredentialStore} from '@earendil-works/pi-ai';
import type {MutableModels} from '@earendil-works/pi-ai/models';
import type {AzureConfig} from '../shared/settings.ts';

const provider='azure';
const baseUrl='AZURE_OPENAI_BASE_URL', resource='AZURE_OPENAI_RESOURCE_NAME';
const apiKey='AZURE_OPENAI_API_KEY', deploymentMap='AZURE_OPENAI_DEPLOYMENT_NAME_MAP';
const apiVersion='AZURE_OPENAI_API_VERSION';
const hasEnvironmentEndpoint=()=>!!(process.env[baseUrl]?.trim()||process.env[resource]?.trim());

export class AzureSetupError extends Error{}

const directFetch=(send:typeof fetch=fetch):typeof fetch=>(url,init)=>send(url,{...init,redirect:'error'});

export function azureSetup(models:MutableModels,credentials:CredentialStore){
  const azure=models.getProvider(provider)!;
  const auth=azure.auth.apiKey!;
  models.setProvider({...azure,
    auth:{apiKey:{name:auth.name,async resolve(input){
      const result=await auth.resolve(input);
      if(!result)return;
      // Pi's API-key helper only forwards stored settings when it uses a stored key.
      const env=input.credential?.env;
      if(!(env?.[baseUrl]?.trim()||(await input.ctx.env(baseUrl))?.trim()||env?.[resource]||await input.ctx.env(resource)))return;
      return {...result,env};
    }}},
    // Azure sends a custom api-key header that fetch would forward on a redirect.
    stream:(model,context,options)=>azure.stream(model,context,Object.assign({},options,{fetch:directFetch(options?.fetch)})),
    streamSimple:(model,context,options)=>azure.streamSimple(model,context,{...options,fetch:directFetch(options?.fetch)}),
  });

  async function config():Promise<AzureConfig>{
    const saved=await credentials.read(provider).catch(()=>{throw new AzureSetupError('Could not read the saved Azure settings.');});
    const credential=saved?.type==='api_key'?saved:undefined;
    return {url:credential?.env?.[baseUrl]??'',deploymentMap:credential?.env?.[deploymentMap]??'',
      apiVersion:credential?.env?.[apiVersion]??'',hasKey:!!(credential?.key||process.env[apiKey]),hasEnvironmentEndpoint:hasEnvironmentEndpoint()};
  }

  async function save(input:{url?:unknown;apiKey?:unknown;deploymentMap?:unknown;apiVersion?:unknown}){
    if(typeof input.url!=='string'||typeof input.apiKey!=='string'||typeof input.deploymentMap!=='string'||typeof input.apiVersion!=='string')throw new AzureSetupError('Invalid Azure settings.');
    const url=input.url.trim(), key=input.apiKey.trim(), mapping=input.deploymentMap.trim(), version=input.apiVersion.trim();
    if(url){
      let endpoint:URL|undefined;
      try{endpoint=new URL(url);}catch{}
      if(!endpoint||endpoint.protocol!=='https:'||endpoint.username||endpoint.password||endpoint.search||endpoint.hash||/\/openai\/deployments(\/|$)/i.test(endpoint.pathname)){
        throw new AzureSetupError('Enter an HTTPS Azure OpenAI resource URL or /openai/v1 base URL, without credentials, query, or fragment.');
      }
    }else if(!hasEnvironmentEndpoint())throw new AzureSetupError('Enter the Azure OpenAI endpoint URL.');
    if(mapping&&mapping.split(',').some(pair=>!/^\s*[^=\s]+\s*=\s*[^=\s]+\s*$/.test(pair))){
      throw new AzureSetupError('Enter deployment mappings as comma-separated model-id=deployment pairs.');
    }
    if(version&&!/^[a-z0-9][a-z0-9.-]*$/i.test(version))throw new AzureSetupError('Enter an Azure API version such as v1, or leave it blank.');
    await credentials.modify(provider,async previous=>{
      const saved=previous?.type==='api_key'?previous:undefined;
      const nextKey=key||saved?.key;
      if(!nextKey&&!process.env[apiKey])throw new AzureSetupError('Enter the Azure OpenAI API key.');
      const env={...saved?.env};
      if(url)env[baseUrl]=url;else delete env[baseUrl];
      if(mapping)env[deploymentMap]=mapping;else delete env[deploymentMap];
      if(version)env[apiVersion]=version;else delete env[apiVersion];
      return {type:'api_key',key:nextKey,env};
    });
    return {provider};
  }

  return {config,save};
}
