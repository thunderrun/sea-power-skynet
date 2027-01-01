import {createEffect,createMemo,createResource,createSignal,For,Show,type JSX} from 'solid-js';
import type {Scenario,ScenarioBriefing,ScenarioLaunchState} from '../shared/scenarios.ts';
import {LiveToggle} from './LiveToggle.tsx';
import {PageHeading} from './PageHeading.tsx';
import seaTexture from './textures/north-atlantic-sea.jpg';

async function get<T>(path:string):Promise<T>{const r=await fetch(path);if(!r.ok)throw Error('Request failed');return r.json();}
const scenarioKey='sea-power.scenario';
const briefingLayout=(text:string)=>text.trim().replace(/\r\n?/g,'\n').replace(/\n(?:[\t ]*\n)+/g,'\n\n')
  .replace(/^(FROM|TO|SUBJ|SUBJECT):[\t ]*\n+[\t ]*/gm,'$1: ').replace(/\n\n(?=(?:FROM|TO|SUBJ|SUBJECT): )/g,'\n');
export function LiveSetup(props:{playerControl:JSX.Element;cinemaControl:JSX.Element;cinemaBothSidesControl:JSX.Element;snapshotsControl:JSX.Element;optionError?:string;canLaunch:boolean;busy:boolean;inGame:boolean;launch?:ScenarioLaunchState;feedback?:{text:string;error?:boolean};onLaunch:(scenario?:string,opponent?:boolean)=>void}){
  const [opponent,setOpponent]=createSignal(false);
  const querySuffix=()=>opponent()?'?opponent=1':'';
  const [catalog,{refetch}]=createResource(()=>'/api/scenarios'+querySuffix(),path=>get<Scenario[]>(path));
  let remembered='';try{remembered=localStorage.getItem(scenarioKey)??'';}catch{/* Optional preference. */}
  const [choice,choose]=createSignal(remembered),[query,search]=createSignal('');
  const groups=createMemo(()=>{
    if(catalog.error)return [];
    const q=query().trim().toLowerCase(),out=new Map<string,Scenario[]>();
    for(const s of catalog()??[]){if(q&&!`${s.title} ${s.group}`.toLowerCase().includes(q))continue;const group=out.get(s.group)??[];group.push(s);out.set(s.group,group);}
    return [...out];
  });
  const visible=createMemo(()=>groups().flatMap(([,rows])=>rows));
  const selected=()=>catalog.loading?undefined:visible().find(s=>s.id===choice())??visible()[0];
  const [brief,{refetch:retryBrief}]=createResource(()=>{const id=selected()?.id;return id&&`/api/scenarios/${id}${querySuffix()}`;},path=>get<ScenarioBriefing>(path));
  const fullBriefing=()=>!brief.error&&brief()?.id===selected()?.id?briefingLayout(brief()?.briefing??''):undefined;
  let list!:HTMLDivElement,details!:HTMLElement;
  createEffect(()=>{selected()?.id;if(details)details.scrollTop=0;});
  createEffect(()=>{
    visible();selected()?.id;
    queueMicrotask(()=>{
      const current=list?.querySelector('[aria-current="true"]');if(!current)return;
      const view=list.getBoundingClientRect(),row=current.getBoundingClientRect();
      if(row.top<view.top)list.scrollTop+=row.top-view.top;
      else if(row.bottom>view.bottom)list.scrollTop+=row.bottom-view.bottom;
    });
  });
  function select(id:string){choose(id);try{localStorage.setItem(scenarioKey,id);}catch{/* Apply for this page. */}}
  const pending=()=>props.launch?.phase==='starting'||props.launch?.phase==='loading';
  return <section class="live-setup scroll" aria-labelledby="setup-title" style={{'--setup-sea-bg':`url(${seaTexture})`}}>
    <PageHeading id="setup-title" title="Choose a scenario"/>
    <div class="setup-browser bolted-panel">
      <nav class="scenario-picker inset-panel" aria-label="Installed scenarios">
        <div class="scenario-search"><input type="search" aria-label="Search scenarios" value={query()} onInput={e=>search(e.currentTarget.value)} placeholder="Search scenarios" disabled={pending()}/></div>
        <div class="scenario-list" ref={list} aria-busy={catalog.loading}>
          <Show when={catalog.loading}><p class="muted" role="status">Reading installed scenarios…</p></Show>
          <Show when={catalog.error}><p class="inline-error">Could not read the scenario list.</p><button type="button" onClick={()=>void refetch()}>Retry</button></Show>
          <Show when={!catalog.loading&&!catalog.error}>
            <For each={groups()}>{([name,items])=><section class="scenario-group" aria-label={name}>
              <h2>{name}</h2><ul><For each={items}>{s=><li><button class="picker-choice" type="button" aria-current={selected()?.id===s.id?'true':undefined} disabled={pending()} onClick={()=>select(s.id)}>{s.title}</button></li>}</For></ul>
            </section>}</For>
             <Show when={!visible().length}><p class="muted">{query()?'No matching scenarios.':'No installed scenarios found.'}</p></Show>
          </Show>
        </div>
      </nav>
      <section class="setup-brief crt-screen" ref={details} aria-labelledby="preview-title" tabIndex={0}>
        <Show when={selected()} keyed fallback={<h2 id="preview-title">Select a scenario</h2>}>{scenario=><>
          <h2 id="preview-title">{scenario.title}</h2>
          <Show when={scenario.description}><p class="mission-description">{scenario.description}</p></Show>
          <Show when={brief.loading}><p class="muted" role="status">Loading briefing…</p></Show>
          <Show when={brief.error}><p class="inline-error">Could not read the briefing.</p><button type="button" onClick={()=>void retryBrief()}>Retry</button></Show>
          <Show when={!brief.loading&&fullBriefing()&&fullBriefing()!==scenario.description.trim()}><p class="scenario-briefing">{fullBriefing()}</p></Show>
        </>}</Show>
      </section>
      <footer class="setup-controls inset-panel" aria-label="Launch options">
        <div class="setup-toolbar">
          <div class="live-toggles">{props.playerControl}
            <LiveToggle control="opponent" pressed={opponent()} disabled={props.busy||pending()} onToggle={setOpponent}/>{props.cinemaControl}{props.cinemaBothSidesControl}{props.snapshotsControl}</div>
          <div class="setup-actions"><button type="button" class="setup-secondary" disabled={!props.canLaunch||props.busy||pending()} onClick={()=>props.onLaunch()}>Open game menu</button>
            <button type="button" class="primary" disabled={!selected()||!props.canLaunch||props.busy||pending()} onClick={()=>props.onLaunch(selected()?.id,opponent())}>Launch scenario</button></div>
        </div>
        <Show when={props.inGame&&!pending()}><p>Exit the current mission and select another in Sea Power to switch without relaunching the game.</p></Show>
        <Show when={pending()}><p role="status">{props.launch?.phase==='loading'?'Loading':'Starting Sea Power for'}: {props.launch?.title}</p></Show>
        <Show when={props.optionError}><p class="inline-error" role="alert">{props.optionError}</p></Show>
        <Show when={props.feedback?.text||props.launch?.error}><p classList={{'inline-error':props.feedback?.error||!!props.launch?.error}} role={props.feedback?.error||props.launch?.error?'alert':'status'}>{props.feedback?.text||props.launch?.error}</p></Show>
      </footer>
    </div>
  </section>;
}
