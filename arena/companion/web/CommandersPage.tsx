import {batch,createEffect,createResource,createSignal,For,onCleanup,onMount,Show,untrack} from 'solid-js';
import {HugeiconsIcon} from '@hugeicons/solid-js';
import {LibraryIcon, PlugIcon, PlusSignIcon, Copy01Icon, HistoryIcon} from '@hugeicons/core-free-icons';
import {activeRoles,assignedProfile,configuredRoles,defaults,formatReviewMinutes,isInheritedProfile,isSpecialtyRole,maxRequestTimeoutSeconds,minRequestTimeoutSeconds,minTurnOutputTokens,minutesToSeconds,readiness,resolveProfile,roleInstructions,roleName,roles,sameRoleInstructions,sameSettings,sameStoredSettings,sideName,sides,taskRoles,validBaseProfile,validSettings,validSpecialtyProfile,withRoleInstructions,type CommanderSide,type Library,type MatchSettings,type NamedProfile,type Profile,type ProviderChoice,type Role,type Settings,type SlotBudget,type SpecialtyTaskRole,type TaskRole,type ToolSchemaMode} from '../shared/settings.ts';
import {builtInPresetForProfile,builtInPresets,defaultProfileSettings} from '../shared/default-profile.ts';
import {SideIcon} from './SideIcon.tsx';
import {LiveToggle} from './LiveToggle.tsx';
import {ModalDialog} from './ModalDialog.tsx';
import {PageHeading} from './PageHeading.tsx';
import {ProvidersPanel} from './ProvidersPanel.tsx';
import {ProviderBrand} from './ProviderBrand.tsx';
import {CommanderIcon} from './CommanderIcon.tsx';
import {commanderRequest} from './commander-request.ts';

type Assignments={library:Library;current:Partial<Record<CommanderSide,MatchSettings>>;warning?:string};
const interval=(s:number)=>s>=60?(s%60===0?`${s/60} min`:`${formatReviewMinutes(s)} min`):`${s} sec`;
const schemaLabel:Record<ToolSchemaMode,string>={original:'Original',typed:'Typed enums and constants'};
const roleDescription:Record<Role,string>={
  theater:'Sets priorities for the whole side, commands flight decks, runs analysis workers, and assigns task groups.',
  fleet:'General task commander for surface groups, air defense/CAP, ASW, escorts, patrols, and mixed tasks.',
  strike:'Commander for air & missile strikes, saturation attacks, SEAD, etc.',
  submarine:'Commander for submarine warfare.',
};

function RoleSummary(props:{settings:MatchSettings;providers:ProviderChoice[]}){
  return <dl class="role-summary crt-screen"><For each={roles}>{role=>{
    const profile=()=>resolveProfile(props.settings,role);
    const cadence=()=>interval(profile().reviewIntervalSeconds);
    const timing=()=>role==='theater'?`Reviews every ${cadence()} (real-world time)`:`Reviews after ${cadence()} of inactivity (real-world time)`;
    const provider=()=>props.providers.find(p=>p.id===profile().provider);
    const model=()=>provider()?.models.find(m=>m.id===profile().model);
    const status=()=>role!=='theater'&&props.settings.singleCommander?'Off in Single Commander':
      isSpecialtyRole(role)&&isInheritedProfile(props.settings[role])?'Same as Fleet':undefined;
    return <div><dt><CommanderIcon role={role}/>{roleName[role]}</dt>
      <Show when={status()} fallback={<>
        <dd><strong>{model()?.name??profile().model}</strong>
          <small class="provider-identity"><ProviderBrand id={profile().provider}/>{provider()?.name??profile().provider}</small>
          <Show when={!model()}><small class="inline-error">Model unavailable</small></Show>
        </dd><dd class="cadence" aria-label={timing()} title={timing()}>
          <HugeiconsIcon icon={HistoryIcon} aria-hidden="true"/>{cadence()}
        </dd>
      </>}>{label=><dd class="role-summary-status">{label()}</dd>}</Show>
    </div>;
  }}</For></dl>;
}

type SingleCommanderBudget={singleCommanderSlots?:SlotBudget;singleCommanderTimeoutSeconds?:number};
function autoSlotsLabel(slots?:number){
  if(slots===1)return 'Auto (1 slot · compact between turns)';
  if(slots!==undefined)return `Auto (${slots} slots · background compaction)`;
  return 'Auto (background compaction)';
}
function ModelFields(props:{role:Role;value:Profile;providers:ProviderChoice[];change:(p:Partial<Profile>)=>void;addProviders:()=>void;disabled?:boolean;singleCommander?:boolean;onSingleCommander?:(enabled:boolean)=>void;singleCommanderSlots?:SlotBudget;singleCommanderTimeoutSeconds?:number;onSingleCommanderBudget?:(update:SingleCommanderBudget)=>void}){
  const provider=()=>props.providers.find(p=>p.id===props.value.provider),model=()=>provider()?.models.find(m=>m.id===props.value.model);
  const [minutesText,setMinutesText]=createSignal(formatReviewMinutes(props.value.reviewIntervalSeconds));
  createEffect(()=>{
    const seconds=props.value.reviewIntervalSeconds;
    const current=untrack(minutesText);
    if(minutesToSeconds(Number(current))!==seconds)setMinutesText(formatReviewMinutes(seconds));
  });
  function select(providerId:string,modelId:string){
    if(providerId===props.value.provider&&modelId===props.value.model)return;
    const choice=props.providers.find(p=>p.id===providerId)?.models.find(m=>m.id===modelId);
    props.change({provider:providerId,model:modelId,effort:choice?.efforts.includes(props.value.effort)?props.value.effort:'default',maxOutputTokens:undefined,toolSchema:undefined});
  }
  return <fieldset class="profile-fields" disabled={props.disabled} aria-label="Model settings">
    <label>Provider<span class="provider-control"><ProviderBrand id={props.value.provider}/><select onChange={e=>{
      const field=e.currentTarget,id=field.value;
      if(id===''){field.value=props.value.provider;field.focus();props.addProviders();return;}
      select(id,props.providers.find(p=>p.id===id)?.models[0]?.id??'');
    }}>
      <Show when={!provider()?.configured}><option value={props.value.provider} disabled hidden selected>{provider()?.name??props.value.provider} (not configured)</option></Show>
      <For each={props.providers.filter(p=>p.configured)}>{p=><option value={p.id} selected={p.id===props.value.provider}><ProviderBrand id={p.id}/>{p.name}</option>}</For>
      <option value="">Add providers…</option></select></span></label>
    <label>Model<select required onChange={e=>select(props.value.provider,e.currentTarget.value)}><Show when={!model()}><option value={props.value.model} selected>{props.value.model?`${props.value.model} (unavailable)`:'No models available'}</option></Show>
      <For each={provider()?.models}>{m=><option value={m.id} selected={props.value.model===m.id}>{m.name}</option>}</For></select></label>
    <label>Reasoning effort<select onChange={e=>props.change({effort:e.currentTarget.value})}>
      <Show when={!model()?.efforts.includes(props.value.effort)}><option value={props.value.effort} selected>{props.value.effort} (unavailable)</option></Show><For each={model()?.efforts}>{v=><option value={v} selected={props.value.effort===v}>{v==='default'?'Model default':v}</option>}</For></select></label>
    <label>{props.role==='theater'?'Review interval':'Idle review interval'} (real-world min)<input type="text" inputMode="decimal" required
      title={props.role==='theater'?'Real-world minutes between routine reviews. Decimals are rounded to the nearest second.':'Time without an event, message or other task input before a review. Repeated quiet reviews wait longer.'}
      placeholder="e.g. 2 or 0.5" value={minutesText()} onInput={e=>{
        const raw=e.currentTarget.value;
        const parsed=/^\s*(?:\d+(?:\.\d*)?|\.\d+)\s*$/.test(raw)?Number(raw):NaN;
        batch(()=>{
          setMinutesText(raw);
          props.change({reviewIntervalSeconds:minutesToSeconds(parsed)});
        });
      }} onBlur={()=>{
        const seconds=props.value.reviewIntervalSeconds;
        if(seconds>0)setMinutesText(formatReviewMinutes(seconds));
      }}/></label>
    <Show when={model()?.maxOutputTokens||model()?.toolSchema||props.onSingleCommander}>
      <details class="profile-advanced"><summary>Advanced</summary><div class="profile-fields">
        <Show when={props.onSingleCommander}>{toggle=><label class="advanced-toggle"><span>Single commander</span>
          <span class="toggle-control"><input type="checkbox" checked={props.singleCommander===true} onChange={e=>toggle()(e.currentTarget.checked)}/>Theater commands every unit (recommended for local LLMs)</span>
        </label>}</Show>
        <Show when={props.singleCommander===true&&props.onSingleCommanderBudget}>{onBudget=><>
          <label>Server slots<select value={props.singleCommanderSlots??''}
            title="Controls whether context compaction runs in the background during turns or waits between turns. Choose 1 slot for Ollama, LM Studio, or single-slot local servers."
            onChange={e=>{
              const v=e.currentTarget.value;
              onBudget()({singleCommanderSlots:v==='single'||v==='multi'?v:undefined});
            }}>
            <option value="" selected={!props.singleCommanderSlots}>{autoSlotsLabel(provider()?.endpointSlots)}</option>
            <option value="single" selected={props.singleCommanderSlots==='single'}>1 slot (compact between turns)</option>
            <option value="multi" selected={props.singleCommanderSlots==='multi'}>2+ slots (background compaction)</option>
          </select></label>
          <label>Request timeout (sec)<input type="number" min={minRequestTimeoutSeconds} max={maxRequestTimeoutSeconds} step="1"
            title="Total wall-clock budget for each model or compaction request. Time-to-first-token (60%) and stream stall (20%, 30–300 s) scale with this limit. Leave blank for Auto."
            placeholder={`Auto (${provider()?.endpoint?300:240} s)`}
            value={props.singleCommanderTimeoutSeconds??''}
            onInput={e=>onBudget()({singleCommanderTimeoutSeconds:e.currentTarget.value===''?undefined:e.currentTarget.valueAsNumber})}/></label>
        </>}</Show>
        <Show when={model()?.maxOutputTokens}>{max=><label>Max output tokens<input type="number" min={minTurnOutputTokens} max={max()} step="1"
          title="Cap each model response during a turn. Leave blank to use the model limit."
          placeholder={`Auto (${max().toLocaleString()})`} value={props.value.maxOutputTokens??''}
          onInput={e=>props.change({maxOutputTokens:e.currentTarget.value===''?undefined:e.currentTarget.valueAsNumber})}/></label>}</Show>
        <Show when={model()?.toolSchema}>{mode=><label>Tool schema<select title="Changes how tool parameters are declared. Both formats use the same argument validation." onChange={e=>{
          const value=e.currentTarget.value;props.change({toolSchema:value==='typed'||value==='original'?value:undefined});
        }}>
          <option value="" selected={!props.value.toolSchema}>{`Auto (${schemaLabel[mode()].toLowerCase()})`}</option>
          <option value="original" selected={props.value.toolSchema==='original'}>{schemaLabel.original}</option>
          <option value="typed" selected={props.value.toolSchema==='typed'}>{schemaLabel.typed}</option>
        </select></label>}</Show>
      </div></details>
    </Show>
  </fieldset>;
}

function RoleFields(props:{role:Role;value:Profile;providers:ProviderChoice[];change:(p:Partial<Profile>)=>void;addProviders:()=>void;inherit?:boolean;singleCommander?:boolean;onSingleCommander?:(enabled:boolean)=>void;singleCommanderSlots?:SlotBudget;singleCommanderTimeoutSeconds?:number;onSingleCommanderBudget?:(update:SingleCommanderBudget)=>void}){
  return <div class="role-columns">
    <ModelFields role={props.role} value={props.value} providers={props.providers} change={props.change} addProviders={props.addProviders} disabled={props.inherit} singleCommander={props.singleCommander} onSingleCommander={props.onSingleCommander} singleCommanderSlots={props.singleCommanderSlots} singleCommanderTimeoutSeconds={props.singleCommanderTimeoutSeconds} onSingleCommanderBudget={props.onSingleCommanderBudget}/>
    <textarea class="role-instructions" aria-label={`${roleName[props.role]} additional instructions`} placeholder={`Additional ${roleName[props.role].toLowerCase()} instructions`} rows={4} maxLength={4000} value={props.value.instructions} onInput={e=>props.change({instructions:e.currentTarget.value})}/>
  </div>;
}

type BeforeLeave=(handler?:(()=>Promise<boolean>))=>void;
function ProfilePicker(props:{library:Library;providers:ProviderChoice[];reloadProviders:()=>Promise<unknown>;side?:CommanderSide;update:(library:Library)=>void;beforeLeave?:BeforeLeave;onDismiss:()=>void}){
  const initial=(props.side&&assignedProfile(props.library,props.side))||props.library.profiles[0];
  const [base,setBase]=createSignal<NamedProfile|undefined>(initial),[draft,setDraft]=createSignal(structuredClone(initial));
  const [revision,setRevision]=createSignal(props.library.revision);
  const [activeTask,setActiveTask]=createSignal<TaskRole>('fleet');
  const activeSpecialty=()=>{const role=activeTask();return isSpecialtyRole(role)?role:undefined;};
  const taskInherits=()=>isInheritedProfile(draft().settings[activeTask()]);
  const [busy,setBusy]=createSignal(false),[message,setMessage]=createSignal('');
  const targets=()=>sides.filter(s=>props.library.assigned[s]===draft().id);
  const [addingProviders,setAddingProviders]=createSignal(false);
  let nameInput:HTMLInputElement|undefined;
  const builtInPreset=()=>builtInPresetForProfile(props.library,draft().id);
  const instructionsModified=()=>{
    const preset=builtInPreset();
    return !!preset&&!sameRoleInstructions(roleInstructions(draft().settings),preset.instructions);
  };
  const dirty=()=>{const p=base();return !p||p.name!==draft().name||!sameStoredSettings(p.settings,draft().settings);};
  let timer:ReturnType<typeof setTimeout>|undefined,writing:Promise<boolean>|undefined;
  function schedule(){clearTimeout(timer);setMessage('Editing…');timer=setTimeout(()=>void flush(),500);}
  onCleanup(()=>clearTimeout(timer));
  function roleUnavailable(role:Role){
    const entry=draft().settings[role];
    if(isInheritedProfile(entry))return false;
    const provider=props.providers.find(c=>c.id===entry.provider);
    if(!provider?.configured)return true;
    const model=provider.models.find(m=>m.id===entry.model);
    return !model||!model.efforts.includes(entry.effort);
  }
  async function flush():Promise<boolean>{
    clearTimeout(timer);
    while(writing)if(!await writing)return false;
    if(!dirty()){if(message()==='Editing…')setMessage('');return true;}
    const snapshot=draft(),p={...snapshot,name:snapshot.name.trim()};
    if(!p.name||!validSettings(p.settings)){setMessage(`Enter a profile name, a model, a positive review interval, and valid optional limits (max output ≥ ${minTurnOutputTokens}, timeout ${minRequestTimeoutSeconds}–${maxRequestTimeoutSeconds} s).`);return false;}
    for(const role of configuredRoles(p.settings)){
      const {provider,model,maxOutputTokens}=resolveProfile(p.settings,role);
      const prev=base()?.settings[role];
      const prevResolved=prev&&!isInheritedProfile(prev)?prev:undefined;
      if(maxOutputTokens===undefined||(prevResolved?.provider===provider&&prevResolved.model===model&&prevResolved.maxOutputTokens===maxOutputTokens))continue;
      const limit=props.providers.find(p=>p.id===provider)?.models.find(m=>m.id===model)?.maxOutputTokens;
      if(limit!==undefined&&maxOutputTokens>limit){setMessage(`${roleName[role]} max output tokens must be ${limit.toLocaleString()} or lower.`);return false;}
    }
    writing=(async()=>{
      try{
        const lib=await commanderRequest<Library>('commanders',{revision:revision(),profile:p});
        props.update(lib);setRevision(lib.revision);setBase(p);
        if(draft()===snapshot){setDraft(p);setMessage('Saved');}
        return true;
      }catch(e){setMessage((e as Error).message);return false;}
      finally{writing=undefined;}
    })();const saved=await writing;return saved&&(!dirty()||await flush());
  }
  const canLeave=async()=>!busy()&&(await flush()||window.confirm('Discard unsaved profile edits?'));
  onMount(()=>{props.beforeLeave?.(canLeave);onCleanup(()=>props.beforeLeave?.());});
  function load(p:NamedProfile,saved:boolean){
    setBase(saved?p:undefined);setDraft(structuredClone(p));setRevision(props.library.revision);setMessage('');
  }
  async function select(p:NamedProfile){if(p.id!==draft().id&&await canLeave())load(p,true);}
  function availableName(stem:string,suffix:string){
    const used=new Set(props.library.profiles.map(p=>p.name.toLowerCase()));
    let n=1,tail=suffix;
    while(used.has((stem.slice(0,80-tail.length)+tail).toLowerCase()))tail=`${suffix} ${++n}`;
    return stem.slice(0,80-tail.length)+tail;
  }
  async function create(kind:'new'|'duplicate'){
    if(busy()||!await flush())return;
    const copy=kind==='duplicate';
    const settings=copy?draft().settings:(defaultProfileSettings(props.providers)??defaults);
    const name=copy?availableName(draft().name,' copy'):availableName('New profile','');
    load({id:crypto.randomUUID(),name,settings},false);schedule();nameInput?.focus();nameInput?.select();
  }
  async function resetInstructions(){
    const preset=builtInPreset();
    if(busy()||!preset||!instructionsModified())return;
    if(!window.confirm(`Reset “${draft().name}” instructions to built-in defaults?`))return;
    setDraft(p=>({...p,settings:withRoleInstructions(p.settings,preset.instructions)}));
    if(await flush())setMessage(`Reset ${draft().name} instructions.`);
  }
  function change(role:Role,update:Partial<Profile>){
    setDraft(p=>{
      const current=p.settings[role];
      if(isInheritedProfile(current)){
        return {...p,settings:{...p.settings,[role]:{inheritFleet:true,instructions:update.instructions??current.instructions}}};
      }
      return {...p,settings:{...p.settings,[role]:{...current,...update}}};
    });schedule();
  }
  function setInherit(role:SpecialtyTaskRole,inherit:boolean){
    setDraft(p=>{
      const instructions=p.settings[role].instructions;
      const next=inherit?{inheritFleet:true as const,instructions}:{...p.settings.fleet,instructions};
      return {...p,settings:{...p.settings,[role]:next}};
    });schedule();
  }
  function setSingleCommander(enabled:boolean){
    setDraft(p=>{
      const {singleCommander:_,...rest}=p.settings;
      if(!enabled){
        const timeout=rest.singleCommanderTimeoutSeconds;
        const validTimeout=timeout===undefined||(Number.isSafeInteger(timeout)&&timeout>=minRequestTimeoutSeconds&&timeout<=maxRequestTimeoutSeconds);
        const next={...rest};
        if(!validTimeout){
          const savedTimeout=base()?.settings.singleCommanderTimeoutSeconds;
          if(savedTimeout!==undefined)next.singleCommanderTimeoutSeconds=savedTimeout;
          else delete next.singleCommanderTimeoutSeconds;
        }
        return {...p,settings:next};
      }
      const saved=base()?.settings;
      const fleet=validBaseProfile(rest.fleet)?rest.fleet:(saved?.fleet??defaults.fleet);
      const strike=validSpecialtyProfile(rest.strike)?rest.strike:(saved?.strike??defaults.strike);
      const submarine=validSpecialtyProfile(rest.submarine)?rest.submarine:(saved?.submarine??defaults.submarine);
      return {...p,settings:{...rest,fleet,strike,submarine,singleCommander:true}};
    });schedule();
  }
  function setSingleCommanderBudget(update:SingleCommanderBudget){
    setDraft(p=>{
      const next={...p.settings,...update};
      if(next.singleCommanderSlots===undefined)delete next.singleCommanderSlots;
      if(next.singleCommanderTimeoutSeconds===undefined)delete next.singleCommanderTimeoutSeconds;
      return {...p,settings:next};
    });schedule();
  }
  async function assign(side:CommanderSide){
    if(busy()||!await flush())return;
    const p=draft();
    setBusy(true);setMessage('');
    try{
      const library=await commanderRequest<Library>('commanders',{revision:revision(),id:p.id,side});
      props.update(library);setRevision(library.revision);
      setMessage(`${p.name} assigned to ${sideName[side]} for the next mission.`);
    }
    catch(e){setMessage((e as Error).message);}finally{setBusy(false);}
  }
  async function remove(){
    if(busy()||!await flush())return;
    const saved=base();if(!saved)return;
    const affected=sides.filter(s=>props.library.assigned[s]===saved.id).map(s=>sideName[s]);
    const detail=affected.length?` ${affected.join(' and ')} will use ${props.library.profiles.find(p=>p.id!==saved.id)?.name} next mission.`:'';
    if(!window.confirm(`Delete “${saved.name}”?${detail}`))return;
    setBusy(true);setMessage('');
    try{const library=await commanderRequest<Library>('commanders',{revision:revision(),deleteId:saved.id});props.update(library);load(library.profiles[0],true);setMessage(`Deleted ${saved.name}.`);}
    catch(e){setMessage((e as Error).message);}finally{setBusy(false);}
  }
  function item(p:NamedProfile){return <button class="picker-choice" type="button" aria-pressed={draft().id===p.id} disabled={busy()} onClick={()=>select(p)}>{p.name}</button>;}
  return <ModalDialog title="Commander Profiles" close={async()=>{if(await canLeave())props.onDismiss();}}>
    <div class="profile-picker"><nav aria-label="Profiles" class="profile-index inset-panel">
      <For each={props.library.profiles}>{item}</For>
      <Show when={!base()}><button class="picker-choice" type="button" aria-pressed="true" onClick={()=>nameInput?.focus()}>{draft().name||'Untitled'}</button></Show>
      <button type="button" class="label-button" disabled={busy()} onClick={()=>void create('new')}><HugeiconsIcon icon={PlusSignIcon} aria-hidden="true" size={15}/>New</button>
      </nav><form class="crt-screen" onSubmit={e=>{e.preventDefault();void flush();}}><fieldset disabled={busy()}>
       <header class="profile-editor-heading">
        <Show when={builtInPreset()} fallback={<input class="profile-name" aria-label="Profile name" ref={nameInput} required maxLength={80} value={draft().name} onInput={e=>{setDraft({...draft(),name:e.currentTarget.value});schedule();}}/>}>
          <div class="profile-name profile-name-fixed"><span>{draft().name}</span><small class="profile-builtin-tag">Built-in</small></div>
        </Show>
        <div class="commander-actions">
          <button type="button" class="label-button" onClick={()=>void create('duplicate')}><HugeiconsIcon icon={Copy01Icon} aria-hidden="true" size={15}/>Duplicate</button>
          <Show when={builtInPreset()} fallback={<Show when={props.library.profiles.length>1}><button type="button" onClick={()=>void remove()}>Delete</button></Show>}>
            <button type="button" disabled={!instructionsModified()} onClick={()=>void resetInstructions()}>Reset instructions</button>
          </Show>
        </div>
      </header>
       <Show when={sides.every(s=>props.library.assigned[s]===draft().id)}><small>Both sides use this profile. Duplicate it to change just one.</small></Show>
      <section class="profile-role" aria-labelledby="profile-role-theater">
        <h3 id="profile-role-theater"><CommanderIcon role="theater"/>Theater Commander</h3>
        <p>{draft().settings.singleCommander?'Commands every unit and flight deck on the side directly without task commanders or analysis workers.':roleDescription.theater}</p>
        <RoleFields role="theater" value={draft().settings.theater} providers={props.providers} change={update=>change('theater',update)} addProviders={()=>setAddingProviders(true)}
          singleCommander={draft().settings.singleCommander===true} onSingleCommander={setSingleCommander}
          singleCommanderSlots={draft().settings.singleCommanderSlots} singleCommanderTimeoutSeconds={draft().settings.singleCommanderTimeoutSeconds}
          onSingleCommanderBudget={setSingleCommanderBudget}/>
      </section>
      <section class="profile-role" aria-label="Task commanders">
        <Show when={!draft().settings.singleCommander} fallback={<p class="single-commander-note">Task commanders are off while Single commander is enabled on Theater. Saved Fleet, Strike, and Submarine settings are kept if you turn it off.</p>}>
          <div class="section-tabs task-role-tabs" role="group" aria-label="Task commander specialty">
            <For each={taskRoles}>{r=><button type="button" aria-pressed={activeTask()===r} classList={{'tab-error':roleUnavailable(r)}} onClick={()=>setActiveTask(r)}>
              <CommanderIcon role={r}/>{roleName[r]}
            </button>}</For>
          </div>
          <div class="task-role-heading">
            <h3><CommanderIcon role={activeTask()}/>{`${roleName[activeTask()]} Commander`}</h3>
            <Show when={activeSpecialty()}>{role=><label class="inherit-toggle">
              <input type="checkbox" checked={taskInherits()} onChange={e=>setInherit(role(),e.currentTarget.checked)}/>Use Fleet model &amp; idle review interval
            </label>}</Show>
          </div>
          <p>{roleDescription[activeTask()]} Events and Theater directives can wake this commander sooner.</p>
          <RoleFields role={activeTask()} value={resolveProfile(draft().settings,activeTask())} inherit={taskInherits()}
            providers={props.providers} change={update=>change(activeTask(),update)} addProviders={()=>setAddingProviders(true)}/>
        </Show>
      </section>
    </fieldset></form></div>
    <footer class="profile-footer"><Show when={message()}><span role="status">{message()}</span></Show>
      <div class="live-toggles" role="group" aria-label="Assign profile for next mission"><For each={sides}>{s=><LiveToggle control={s} label={`Use for ${s}`} pressed={targets().includes(s)} disabled={busy()||targets().includes(s)} onToggle={()=>void assign(s)}/>}</For></div>
      <button class="primary apply-profile" type="button" disabled={busy()} onClick={async()=>{if(await canLeave())props.onDismiss();}}>Done</button>
    </footer>
    <Show when={addingProviders()}><ModalDialog title="Add providers" close={()=>setAddingProviders(false)}><ProvidersPanel providers={props.providers} reload={props.reloadProviders}/></ModalDialog></Show>
  </ModalDialog>;
}

export function CommandersPage(props:{sessions:string;beforeLeave?:BeforeLeave}){
  const [teams,{mutate,refetch}]=createResource(()=>props.sessions,()=>commanderRequest<Assignments>('commanders'));
  const [providers,{refetch:reloadProviders}]=createResource(()=>commanderRequest<ProviderChoice[]>('providers'));
  const [panel,setPanel]=createSignal<CommanderSide|'library'|'providers'|undefined>(location.hash==='#providers'?'providers':location.hash==='#profiles'?'library':undefined),[message,setMessage]=createSignal(''),[saving,setSaving]=createSignal(false);
  const state=()=>teams.error?undefined:teams(),catalog=()=>providers.error?[]:providers()??[];
  const connected=()=>catalog().filter(p=>p.configured),profilesReady=()=>!!state()?.library.profiles.length;
  const [pickedProvider,setPickedProvider]=createSignal(''),[pickedModel,setPickedModel]=createSignal('');
  const provider=()=>connected().find(p=>p.id===pickedProvider())??connected()[0];
  const reload=()=>Promise.all([reloadProviders(),refetch()]);
  async function initialize(){
    if(!provider()||!pickedModel())return;setSaving(true);
    try{const library=await commanderRequest<Library>('commanders',{action:'initialize',provider:provider().id,model:pickedModel()});mutate(v=>v&&({...v,library}));}
    catch(e){setMessage((e as Error).message);}finally{setSaving(false);}
  }
  async function setAssignment(side:CommanderSide,id:string){
    const saved=state();if(!saved||saving())return;setSaving(true);setMessage('');
    try{const library=await commanderRequest<Library>('commanders',{revision:saved.library.revision,side,id});
      mutate(v=>v&&({...v,library}));
    }catch(e){setMessage((e as Error).message);await refetch();}finally{setSaving(false);}
  }
  function open(panel:CommanderSide|'library'|'providers'){setMessage('');setPanel(panel);}
  return <section class="reference-page commander-page" aria-labelledby="commanders-heading"><PageHeading id="commanders-heading" title="Commanders">
    <div class="commander-actions"><Show when={profilesReady()}><button type="button" class="label-button" onClick={()=>open('library')}><HugeiconsIcon icon={LibraryIcon} aria-hidden="true"/>Profiles</button></Show><Show when={connected().length||profilesReady()}><button type="button" class="label-button" onClick={()=>open('providers')}><HugeiconsIcon icon={PlugIcon} aria-hidden="true"/>Model providers</button></Show></div></PageHeading>
    <Show when={teams.error||providers.error}><p role="alert">Could not load commanders. <button type="button" onClick={()=>void Promise.all([refetch(),reloadProviders()])}>Retry</button></p></Show>
    <Show when={state()?.warning}>{w=><p role="alert">{w()}</p>}</Show>
    <Show when={state()&&!providers.error&&providers()} fallback={<Show when={!teams.error&&!providers.error}><p role="status">Loading commanders…</p></Show>}>
      <Show when={profilesReady()} fallback={<article class="team-card bolted-panel"><Show when={connected().length} fallback={<><h2>Connect a model provider</h2><p>Connect an account or a local endpoint to enable AI play. Camera and replays work without one.</p><button type="button" class="primary" onClick={()=>open('providers')}>Connect a provider</button></>}>
        <Show when={state()?.warning} fallback={<><h2>No available chat model</h2><p>Load a chat model on your endpoint and reload its model list, or connect another provider.</p><button type="button" class="primary" onClick={()=>open('providers')}>Manage providers</button></>}>
        <h2>Choose your starting model</h2><p>Editable built-in profiles ({builtInPresets.map(p=>p.name).join(', ')}) for Player and Opponent, starting on Balanced.</p>
        <label>Provider <select value={provider()?.id} onChange={e=>{setPickedProvider(e.currentTarget.value);setPickedModel('');}}><For each={connected()}>{p=><option value={p.id}>{p.name}</option>}</For></select></label>
        <label> Model <select value={pickedModel()} onChange={e=>setPickedModel(e.currentTarget.value)}><option value="">Choose a model…</option><For each={provider()?.models}>{m=><option value={m.id}>{m.name}</option>}</For></select></label>
        <button type="button" disabled={!pickedModel()||saving()} onClick={initialize}>Create starter profiles</button></Show></Show></article>}>
      <div class="team-grid"><For each={sides}>{s=>{const p=()=>assignedProfile(state()!.library,s)!,frozen=()=>state()!.current[s],nextSettings=()=>p().settings,ready=()=>readiness(nextSettings(),catalog());return <article class={`team-card bolted-panel side-${s}`}><h2><SideIcon side={s}/>{sideName[s]} Commander</h2>
        <Show when={ready()!=='ready'}><button type="button" class="team-repair" onClick={()=>open(ready()==='provider'?'providers':s)}>{ready()==='provider'?'Reconnect provider':'Choose another model'}</button></Show>
        <RoleSummary settings={nextSettings()} providers={catalog()}/>
        <Show when={frozen()}>{team=><details classList={{'team-reserved':sameSettings(team(),nextSettings())}}>
          <summary>Current mission settings{team().singleCommander?' · Single Commander':''}</summary><RoleSummary settings={team()} providers={catalog()}/>
          <For each={activeRoles(team())}>{role=>{
            const raw=()=>team()[role],profile=()=>resolveProfile(team(),role),inherited=()=>isSpecialtyRole(role)&&isInheritedProfile(raw());
            return <small>{roleName[role]}: {inherited()?'Same model & idle review interval as Fleet':`${profile().effort} effort`}
              <Show when={!inherited()&&profile().maxOutputTokens}>{limit=>` · ${limit().toLocaleString()} max output tokens`}</Show>
              <Show when={!inherited()&&profile().toolSchema}>{mode=>` · Tool schema: ${schemaLabel[mode()]}`}</Show>
              <Show when={role==='theater'&&team().singleCommander&&team().singleCommanderSlots}>{slots=>` · ${slots()==='single'?'1 slot':'2+ slots'}`}</Show>
              <Show when={role==='theater'&&team().singleCommander&&team().singleCommanderTimeoutSeconds}>{timeout=>` · ${timeout()} s timeout`}</Show>
              {` · ${profile().instructions||'No additional instructions'}`}</small>;
          }}</For>
        </details>}</Show>
        <div class="team-selectors"><label class="team-profile">Profile <select aria-label={`${sideName[s]} profile for next mission`} disabled={saving()} onChange={e=>{
          const field=e.currentTarget,id=field.value;
          field.value=p().id;
          if(id==='')open(s);else void setAssignment(s,id);
        }}>
          <For each={state()!.library.profiles}>{profile=><option value={profile.id} selected={profile.id===p().id}>{profile.name}</option>}</For>
          <option value="">Customize…</option>
        </select></label>
        </div></article>;}}</For></div>
      </Show>
      <Show when={panel()==='providers'}><ModalDialog title="Model Providers" close={()=>setPanel(undefined)}><ProvidersPanel providers={catalog()} reload={reload} completed={async id=>{setPickedProvider(id);await reload();setPanel(undefined);}}/></ModalDialog></Show>
      <Show when={profilesReady()&&(panel()==='library'||panel()==='player'||panel()==='opponent')}><ProfilePicker library={state()!.library} providers={catalog()} reloadProviders={reload} side={panel()==='player'||panel()==='opponent'?panel() as CommanderSide:undefined}
        update={library=>mutate(v=>v&&({...v,library,warning:undefined}))} beforeLeave={props.beforeLeave} onDismiss={()=>setPanel(undefined)}/></Show>
    </Show><Show when={message()}><p role="status">{message()}</p></Show>
  </section>;
}
