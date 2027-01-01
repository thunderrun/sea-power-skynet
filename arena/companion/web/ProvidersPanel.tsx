import {createEffect,createResource,createSignal,createUniqueId,For,onCleanup,onMount,Show} from 'solid-js';
import type {AuthPrompt} from '@earendil-works/pi-ai';
import type {LoginView} from '../host/provider-actions.ts';
import type {AzureConfig,EndpointConfig,ProviderChoice} from '../shared/settings.ts';
import {commanderRequest,CommanderRequestError} from './commander-request.ts';
import {ProviderBrand} from './ProviderBrand.tsx';
import {IconButton} from './IconButton.tsx';
import {HugeiconsIcon} from '@hugeicons/solid-js';
import {ArrowLeft02Icon,ArrowRight01Icon,MoreHorizontalIcon} from '@hugeicons/core-free-icons';

function LoginField(props:{input:AuthPrompt;answer:string;onAnswer:(value:string)=>void}){
  const input=props.input;
  let field!:HTMLInputElement|HTMLSelectElement;
  onMount(()=>field.focus());
  return <label class="provider-field">{input.message}
    {input.type==='select'?<><select required ref={field as HTMLSelectElement} value={props.answer} onChange={e=>props.onAnswer(e.currentTarget.value)}>
      <option value="">Choose…</option><For each={input.options}>{o=><option value={o.id}>{o.label}</option>}</For>
    </select><Show when={input.options.find(o=>o.id===props.answer)?.description}>{description=><small>{description()}</small>}</Show></>:<input ref={field as HTMLInputElement} type={input.type==='secret'||input.type==='manual_code'?'password':'text'} required={input.type!=='text'} autocomplete="off" spellcheck={false}
      value={props.answer} placeholder={input.placeholder} onInput={e=>props.onAnswer(e.currentTarget.value)}/>}
  </label>;
}

function EndpointForm(props:{provider?:ProviderChoice;done:(id:string)=>Promise<void>;back:()=>void}){
  const initial=props.provider?.endpoint;
  const [url,setUrl]=createSignal(initial?.url??''),[key,setKey]=createSignal('');
  const [windowSize,setWindowSize]=createSignal(initial?.contextWindow),[reasoning,setReasoning]=createSignal<EndpointConfig['reasoning']>(initial?.reasoning??'server');
  const [busy,setBusy]=createSignal(false),[error,setError]=createSignal('');
  async function save(){
    if(busy())return;setBusy(true);setError('');
    try{const saved=await commanderRequest<{provider:string}>('providers',{action:'save_endpoint',provider:props.provider?.id,url:url().trim(),apiKey:key(),contextWindow:windowSize(),reasoning:reasoning()});
      setKey('');await props.done(saved.provider);
    }catch(e){setError((e as Error).message);}finally{setBusy(false);}
  }
  return <form class="endpoint-form" onSubmit={e=>{e.preventDefault();void save();}}><button type="button" class="label-button" onClick={props.back} disabled={busy()}><HugeiconsIcon icon={ArrowLeft02Icon} aria-hidden="true"/>All providers</button>
    <h3>{initial?'Endpoint settings':'Add endpoint URL'}</h3><p>{initial?'Profiles use this server address. To change servers, add a new endpoint and select it in the profile.':'Connect a local or hosted OpenAI-compatible endpoint. Saving reads its model list.'}</p>
    <label class="provider-field">API base URL<input required autofocus type="url" readOnly={!!initial} value={url()} placeholder="http://localhost:8080/v1" onInput={e=>setUrl(e.currentTarget.value)}/></label>
    <label class="provider-field">API key (optional)<input type="password" autocomplete="off" placeholder={initial?'Leave blank to keep the saved key':''} value={key()} onInput={e=>setKey(e.currentTarget.value)}/></label>
    <details class="profile-advanced"><summary>Advanced endpoint options</summary>
      <label class="provider-field">Context window (tokens)<input type="number" min="2" step="1" placeholder="Auto" value={windowSize()??''} onInput={e=>setWindowSize(e.currentTarget.value===''?undefined:e.currentTarget.valueAsNumber)}/></label>
      <small>Auto uses each model’s reported limit, or 32,768 tokens if unknown.</small>
      <label class="provider-field">Reasoning control<select value={reasoning()} onChange={e=>setReasoning(e.currentTarget.value as EndpointConfig['reasoning'])}><option value="server">Server default</option><option value="openai">OpenAI reasoning effort</option><option value="qwen">Qwen chat template (off / low to enable)</option></select></label>
    </details>
    <Show when={error()}><p role="alert">{error()}</p></Show><button class="primary" disabled={busy()}>{busy()?'Reading models…':'Save endpoint and load models'}</button>
  </form>;
}

function AzureForm(props:{done:(id:string)=>Promise<void>}){
  const [config,{refetch}]=createResource(()=>commanderRequest<AzureConfig>('providers',{action:'azure_config'}));
  const [busy,setBusy]=createSignal(false),[error,setError]=createSignal('');
  async function save(form:HTMLFormElement){
    if(busy())return;
    const fields=new FormData(form);
    setBusy(true);setError('');
    try{
      const {provider}=await commanderRequest<{provider:string}>('providers',{action:'save_azure',...Object.fromEntries(fields)});
      form.reset();await refetch();await props.done(provider);
    }catch(e){setError((e as Error).message);}finally{setBusy(false);}
  }
  return <Show when={!config.error&&!config.loading&&config()} keyed fallback={config.error
    ?<p role="alert">{config.error.message} <button type="button" onClick={()=>void refetch()}>Retry</button></p>
    :<p role="status">Loading Azure settings…</p>}>
    {saved=><form class="endpoint-form" onSubmit={e=>{e.preventDefault();void save(e.currentTarget);}}>
      <label class="provider-field">Azure OpenAI endpoint URL<input name="url" type="url" required={!saved.hasEnvironmentEndpoint} disabled={busy()}
        value={saved.url} placeholder={saved.hasEnvironmentEndpoint?'Leave blank to use the host environment':'https://your-resource.openai.azure.com'} spellcheck={false}/></label>
      <label class="provider-field">Azure OpenAI API key<input name="apiKey" type="password" autocomplete="off" required={!saved.hasKey} disabled={busy()}
        placeholder={saved.hasKey?'Leave blank to keep using the current key':''}/></label>
      <label class="provider-field">Deployment mappings (optional)<input name="deploymentMap" value={saved.deploymentMap} disabled={busy()}
        placeholder="gpt-6.1-terra=my-terra-deployment" spellcheck={false}/></label>
      <small>If your deployment names differ from the model IDs, enter comma-separated <code>model-id=deployment</code> pairs.</small>
      <label class="provider-field">API version (optional)<input name="apiVersion" value={saved.apiVersion} disabled={busy()} placeholder="Host default (normally v1)" spellcheck={false}/></label>
      <Show when={error()}><p role="alert">{error()}</p></Show>
      <button class="primary" disabled={busy()}>{busy()?'Saving…':'Save Azure settings'}</button>
    </form>}
  </Show>;
}

function ProviderRow(props:{provider:ProviderChoice;locked:boolean;open:()=>void;clear:()=>void}){
  const menuId=createUniqueId(),[confirming,setConfirming]=createSignal(false);
  const removable=()=>!!(props.provider.saved||props.provider.endpoint);
  let menu!:HTMLDivElement,confirmButton!:HTMLButtonElement;
  return <div class="provider-row">
    <button class="provider-open" type="button" disabled={props.locked} onClick={props.open}>
      <span class="provider-identity"><ProviderBrand id={props.provider.id}/>{props.provider.name}</span>
      <Show when={props.provider.configured&&!removable()}><small>Host credentials</small></Show>
      <Show when={!props.provider.configured&&props.provider.saved}><small>Needs setup</small></Show>
      <HugeiconsIcon icon={ArrowRight01Icon} aria-hidden="true" size={15}/>
    </button>
    <Show when={props.provider.configured||removable()}>
      <IconButton label={`Actions for ${props.provider.name}`} disabled={props.locked} popoverTarget={menuId}>
        <HugeiconsIcon icon={MoreHorizontalIcon} aria-hidden="true"/>
      </IconButton>
      <div id={menuId} class="provider-row-menu" popover="auto" ref={menu} onToggle={e=>{if(e.newState==='closed')setConfirming(false);}}>
        <Show when={removable()} fallback={<p>Disconnect this provider at its external credential source, such as a host environment variable or credential file.</p>}>
          <Show when={confirming()} fallback={<button type="button" onClick={()=>{setConfirming(true);confirmButton.focus();}}>{props.provider.endpoint?'Remove endpoint…':'Clear saved setup…'}</button>}>
            <p>{props.provider.endpoint?'Remove this endpoint from Commander?':'Clear this provider’s saved settings from Commander?'}</p>
            <button type="button" ref={confirmButton} onClick={()=>{menu.hidePopover();props.clear();}}>{props.provider.endpoint?'Remove endpoint':'Clear saved setup'}</button>
            <button type="button" onClick={()=>menu.hidePopover()}>Cancel</button>
          </Show>
        </Show>
      </div>
    </Show>
  </div>;
}

export function ProvidersPanel(props:{providers:ProviderChoice[];reload:()=>Promise<unknown>;completed?:(id:string)=>Promise<void>}){
  const [editingEndpoint,setEditingEndpoint]=createSignal(false);
  const [query,search]=createSignal(''),[chosen,choose]=createSignal(''),[model,setModel]=createSignal('');
  const filtered=()=>props.providers.filter(p=>`${p.name} ${p.id}`.toLowerCase().includes(query().toLowerCase()));
  const provider=()=>props.providers.find(p=>p.id===chosen());
  const selectedModel=()=>provider()?.models.find(m=>m.id===model())?.id??provider()?.models[0]?.id;
  const [login,setLogin]=createSignal<LoginView>(),[answer,setAnswer]=createSignal(''),[busy,setBusy]=createSignal(false),[message,setMessage]=createSignal('');
  const [tested,setTested]=createSignal('');
  const [reconnecting,setReconnecting]=createSignal(false),[copied,setCopied]=createSignal('');
  let mounted=true;
  function clear(){setMessage('');setTested('');setAnswer('');setReconnecting(false);}
  async function clearProvider(id:string){
    setBusy(true);clear();
    try{
      const {configured}=await commanderRequest<{configured:boolean}>('providers',{action:'clear_provider',provider:id});
      await props.reload();setMessage(configured?'Saved setup cleared. This provider is still connected through host credentials.':'Provider setup removed.');
    }catch(e){setMessage((e as Error).message);}finally{setBusy(false);}
  }
  async function run(action:string,fields:object={}){
    const providerId=provider()?.id,modelId=selectedModel();setBusy(true);setMessage('');
    try{
      if(action==='test'){
        setTested('');await commanderRequest('providers',{action,provider:providerId,model:modelId});setTested(`${providerId} / ${modelId}`);
      }else if(action==='refresh'){
        await commanderRequest('providers',{action,provider:providerId});await props.reload();setMessage('Catalog refreshed.');
      }else{
        const state=await commanderRequest<LoginView>('providers',{action,provider:providerId,id:login()?.id,...fields});
        setAnswer('');if(!mounted&&state.state==='working'){void commanderRequest('providers',{action:'cancel',id:state.id}).catch(()=>{});return;}
        setLogin(action==='cancel'?undefined:state);
      }
    }catch(e){setMessage(e instanceof Error?e.message:'Provider setup failed.');}finally{setBusy(false);}
  }
  createEffect(()=>{
    const state=login();if(!state)return;
    if(state.state!=='working'){setLogin(undefined);setMessage(state.message??(state.state==='done'?'Provider setup complete.':'Provider setup ended. Check the provider requirements and try again.'));if(state.state==='done'&&props.completed)void props.completed(chosen());else void props.reload();return;}
    let active=true;
    async function poll(){
      try{const next=await commanderRequest<LoginView>('providers',{action:'status',id:state!.id});if(!active)return;
        setReconnecting(false);
        if(JSON.stringify(next)===JSON.stringify(state)){timer=setTimeout(poll,650);return;}setLogin(next);}
      catch(e){
        if(!active)return;
        if(e instanceof CommanderRequestError&&e.status===409){setLogin(undefined);setReconnecting(false);setMessage(e.message);return;}
        setReconnecting(true);timer=setTimeout(poll,2000);
      }
    }
    let timer=setTimeout(poll,650);
    onCleanup(()=>{active=false;clearTimeout(timer);});
  });
  onCleanup(()=>{mounted=false;const id=login()?.id;if(id)void commanderRequest('providers',{action:'cancel',id}).catch(()=>{});});
  function leavePage(){const id=login()?.id;if(id)void fetch('/api/providers',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'cancel',id}),keepalive:true}).catch(()=>{});}
  window.addEventListener('pagehide',leavePage);onCleanup(()=>window.removeEventListener('pagehide',leavePage));
  const locked=()=>busy()||!!login();
  const link=(url:string)=>/^https?:\/\//i.test(url)?url:undefined;
  return <section class="provider-browser crt-screen" aria-label="Manage providers">
    <Show when={!editingEndpoint()} fallback={<EndpointForm provider={provider()} back={()=>{choose('');setEditingEndpoint(false);}} done={async id=>{if(props.completed){await props.completed(id);return;}await props.reload();if(!mounted)return;choose(id);setModel('');setEditingEndpoint(false);setMessage('Endpoint saved.');}}/>}>
    <Show when={provider()} fallback={<><div class="provider-search"><input type="search" aria-label="Search providers" placeholder="Search providers…" value={query()} onInput={e=>search(e.currentTarget.value)}/></div>
      <button type="button" class="label-button" onClick={()=>{clear();setEditingEndpoint(true);}}>Add endpoint URL</button>
      <For each={[true,false]}>{configured=><Show when={filtered().some(p=>p.configured===configured)}><h3>{configured?'Configured':'Available providers'}</h3><div class="provider-list"><For each={filtered().filter(p=>p.configured===configured)}>{p=><ProviderRow provider={p} locked={locked()} open={()=>{clear();choose(p.id);setModel('');}} clear={()=>void clearProvider(p.id)}/>}</For></div></Show>}</For><Show when={!filtered().length&&!busy()}><p>No matching providers.</p></Show></>}>{p=><>
      <div class="provider-heading"><button type="button" class="label-button" disabled={locked()} onClick={()=>{choose('');clear();}}><HugeiconsIcon icon={ArrowLeft02Icon} aria-hidden="true"/>All providers</button>
        <h3 class="provider-identity"><ProviderBrand id={p().id}/>{p().name}</h3></div>
      <Show when={login()} fallback={<>
        <Show when={p().id==='azure'} fallback={<div class="provider-methods"><For each={p().methods}>{m=><button type="button" disabled={busy()} onClick={()=>{clear();void run('login',{method:m.type});}}>{m.label}<HugeiconsIcon icon={ArrowRight01Icon} aria-hidden="true" size={15}/></button>}</For>
          <Show when={p().endpoint}><button type="button" onClick={()=>{clear();setEditingEndpoint(true);}}>Edit endpoint and reload models</button></Show>
          <Show when={!p().methods.length&&!p().endpoint}><p>Configure credentials in the companion host’s environment.</p></Show></div>}>
          <AzureForm done={async id=>{if(props.completed){await props.completed(id);return;}await props.reload();if(mounted)setMessage('Azure settings saved.');}}/>
        </Show>
        <details class="provider-test"><summary>Test a model</summary>
          <label class="provider-field">Model<select disabled={busy()} onChange={e=>{setModel(e.currentTarget.value);clear();}}><For each={p().models}>{m=><option value={m.id} selected={selectedModel()===m.id}>{m.name}</option>}</For></select></label>
          <small>Runs a live tool check with no mission data.</small><div class="provider-actions"><Show when={p().dynamic}><button type="button" disabled={busy()||!p().configured} onClick={()=>void run('refresh')}>Refresh models</button></Show>
          <button type="button" disabled={busy()||!p().configured||!selectedModel()} onClick={()=>void run('test')}>Test model</button></div></details>
        <Show when={!p().endpoint}><a class="setup-help" href="https://www.npmjs.com/package/@earendil-works/pi-ai/v/1.10.0#environment-variables" target="_blank" rel="noreferrer">Endpoint and environment setup ↗</a></Show>
      </>}>{s=><form class="login-steps" onSubmit={e=>{e.preventDefault();const prompt=s().prompt;if(prompt&&!busy())void run('answer',{step:prompt.step,answer:answer()});}}>
        {(()=>{const event=s().event;if(!event)return;
          if(event.type==='device_code')return <p>Open <a href={link(event.verificationUri)} target="_blank" rel="noreferrer">{event.verificationUri}</a> and enter <strong>{event.userCode}</strong>{' '}
            <Show when={event.copyCodeOnConfirm!==false&&navigator.clipboard}><button type="button" onClick={()=>void navigator.clipboard.writeText(event.userCode).then(()=>setCopied(event.userCode),()=>setMessage('Could not copy the sign-in code.'))}>{copied()===event.userCode?'Copied':'Copy code'}</button></Show></p>;
          if(event.type==='auth_url')return <p><a href={link(event.url)} target="_blank" rel="noreferrer">Open provider sign-in</a> {event.instructions}</p>;
          return <p>{event.message} {event.type==='info'&&event.links?.map(l=><a href={link(l.url)} target="_blank" rel="noreferrer">{l.label??l.url} </a>)}</p>;
        })()}
        <Show when={s().progress}>{progress=><p role="status">{progress()}</p>}</Show>
        <Show when={s().prompt?.step} keyed>{_step=>{setAnswer('');return <LoginField input={s().prompt!.input} answer={answer()} onAnswer={setAnswer}/>;}}</Show>
        <Show when={reconnecting()} fallback={<Show when={!s().prompt&&!s().event}><p role="status">Waiting for the provider…</p></Show>}><p role="status">Reconnecting to sign-in…</p></Show>
        <div class="provider-actions"><button type="button" disabled={busy()} onClick={()=>void run('cancel')}>Cancel</button>
          <Show when={s().prompt}><button class="primary provider-continue" type="submit" disabled={busy()}>Continue</button></Show></div>
      </form>}</Show>
    </>}</Show><Show when={message()||tested()||busy()}><p role="status">{message()||(tested()?`Tested: ${tested()} · connection check passed.`:'Working…')}</p></Show></Show>
  </section>;
}
