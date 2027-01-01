import {createSignal,createResource,createMemo,For,Show,type JSX} from 'solid-js';
import {HugeiconsIcon} from '@hugeicons/solid-js';
import {ArrowRight01Icon, Search01Icon} from '@hugeicons/core-free-icons';
import type {Catalog} from '../host/catalog.ts';
import {PageHeading} from './PageHeading.tsx';

type View='actions'|'contacts'|'events';
const readable=(text:string)=>text.replaceAll('_',' ');
const title=(text:string)=>readable(text).replace(/^./,c=>c.toUpperCase());
const sourceLabels:Record<string,string>={'player plot':'Player plot',derived:'Derived from reports',nominal:'Reference data','referee / cheat':'Referee only'};
const platformLabel=(p:string)=>p==='fixed_wing'?'Fixed-wing aircraft':p==='mobile_ground'?'Mobile ground units':title(p);

function CatalogRow(props:{title:string;category:string;access:string;children:JSX.Element}){
  return <details class="catalog-row"><summary>
    <HugeiconsIcon icon={ArrowRight01Icon} size={14} aria-hidden="true"/><strong>{props.title}</strong><small>{props.category} · {props.access}</small>
  </summary><div class="catalog-detail">{props.children}</div></details>;
}

export function ActionCatalog(){
  const [book,{refetch}]=createResource(async():Promise<Catalog>=>{const r=await fetch('/api/catalog');if(!r.ok)throw Error('catalog unavailable');return r.json();});
  const [view,setView]=createSignal<View>('actions'),[contactSearch,searchContacts]=createSignal(''),[lane,setLane]=createSignal('');
  const [search,query]=createSignal(''),[family,setFamily]=createSignal(''),[callable,setCallable]=createSignal(false);
  const actions=()=>view()==='actions';
  const matches=(query:string,...values:(string|null)[])=>{
    const text=readable(values.join(' ')).toLowerCase();return readable(query).toLowerCase().trim().split(/\s+/).every(word=>text.includes(word));
  };
  const rows=createMemo(()=>(book.error?[]:book()?.actions??[]).filter(a=>(!family()||family()===a.family)&&(!callable()||a.callable_tool)&&
    matches(search(),a.id,a.effect,a.callable_tool,...a.platforms)));
  const fields=createMemo(()=>(book.error?[]:book()?.contactFields??[]).filter(f=>(!lane()||lane()===f.lane)&&
    matches(contactSearch(),f.id,f.family,f.report,f.source,f.notes)));
  const count=()=>actions()?rows().length:fields().length;
  const filtered=()=>actions()?!!(search().trim()||family()||callable()):!!(contactSearch().trim()||lane());
  function clear(){if(actions()){query('');setFamily('');setCallable(false);}else{searchContacts('');setLane('');}}

  return <section class="reference-page" aria-labelledby="catalog-title">
    <PageHeading id="catalog-title" title="Catalog">
      <Show when={!book.error&&book()}>{b=><small class="catalog-version">Sea Power {b().version} · Build {b().build}</small>}</Show>
    </PageHeading>
    <div class="catalog-console bolted-panel">
      <div class="section-tabs" role="group" aria-label="Catalog section">
        <button type="button" aria-pressed={actions()} onClick={()=>setView('actions')}>Actions</button>
        <button type="button" aria-pressed={view()==='contacts'} onClick={()=>setView('contacts')}>Contact information</button>
        <button type="button" aria-pressed={view()==='events'} onClick={()=>setView('events')}>Events</button>
      </div>
      <Show when={book.loading}><p class="reference-empty" role="status">Loading catalog…</p></Show>
      <Show when={book.error&&!book.loading}><p class="reference-empty" role="alert">Could not load the catalog. <button type="button" onClick={()=>void refetch()}>Try again</button></p></Show>
      <Show when={!book.error&&book()}>{b=><Show when={view()!=='events'} fallback={
        <div class="catalog-list crt-screen"><For each={b().events}>{e=><CatalogRow title={e.title} category="Player alert" access="Task commander">
          <p>{e.trigger}</p><dl class="fact-list"><div><dt>Event ID</dt><dd><code>{e.id}</code></dd></div>
            <div><dt>Routing</dt><dd>{e.routing}</dd></div><div><dt>Camera</dt><dd>{e.camera}</dd></div>
            <div><dt>Source</dt><dd>{e.source}</dd></div></dl>
        </CatalogRow>}</For></div>
      }>
      <div class="catalog-filters">
        <div class="catalog-search"><HugeiconsIcon icon={Search01Icon} aria-hidden="true" size={16}/><input aria-label={actions()?'Search actions':'Search contact information'} type="search"
          placeholder={actions()?'Search actions or platforms…':'Search contact information…'} value={actions()?search():contactSearch()}
          onInput={e=>actions()?query(e.currentTarget.value):searchContacts(e.currentTarget.value)}/></div>
        <Show when={actions()} fallback={<select aria-label="Information source" value={lane()} onChange={e=>setLane(e.currentTarget.value)}>
          <option value="">All sources</option><For each={[...new Set(b().contactFields.map(f=>f.lane))]}>{l=><option value={l} selected={l===lane()}>{sourceLabels[l]??title(l)}</option>}</For>
        </select>}>
          <select aria-label="Action category" value={family()} onChange={e=>setFamily(e.currentTarget.value)}>
            <option value="">All categories</option><For each={b().families}>{f=><option value={f} selected={f===family()}>{title(f)}</option>}</For>
          </select>
          <label class="catalog-checkbox"><input type="checkbox" checked={callable()} onChange={e=>setCallable(e.currentTarget.checked)}/> Commander tools only</label>
        </Show>
      </div>
      <div class="catalog-results"><small role="status">{count()} {actions()?(count()===1?'action':'actions'):(count()===1?'field':'fields')}</small>
        <button class="clear-filters" type="button" disabled={!filtered()} onClick={clear}>Clear filters</button>
      </div>
      <Show when={count()} fallback={<p class="reference-empty">No matches. Try another search or clear the filters.</p>}>
        <div class="catalog-list crt-screen"><Show when={actions()} fallback={<For each={fields()}>{f=><CatalogRow title={title(f.id)} category={f.family} access={sourceLabels[f.lane]??title(f.lane)}>
          <p>{f.notes}</p><dl class="fact-list"><div><dt>Commander report</dt><dd>{f.report?<code>{f.report}</code>:'Not exposed'}</dd></div>
            <div><dt>Source</dt><dd>{f.source}</dd></div><div><dt>Bridge</dt><dd>{title(f.bridge)}</dd></div><div><dt>Evidence</dt><dd>{title(f.evidence)}</dd></div></dl>
        </CatalogRow>}</For>}>
          <For each={rows()}>{a=><CatalogRow title={title(a.id)} category={title(a.family)} access={a.callable_tool?'Commander tool':'Reference only'}>
            <p>{a.effect}</p><dl class="fact-list"><div><dt>Applies to</dt><dd>{a.platforms.map(platformLabel).join(', ')||'Side plot'}</dd></div>
              <Show when={a.callable_tool}><div><dt>Tool</dt><dd><code>{a.callable_tool}</code></dd></div></Show></dl>
            <details class="catalog-evidence"><summary>Technical details</summary><dl class="fact-list"><div><dt>Action ID</dt><dd><code>{a.id}</code></dd></div>
              <div><dt>Native evidence</dt><dd>{title(a.nativeEvidence)}</dd></div>
              <For each={Object.entries(a.bridge.evidence??{})}>{([domain,level])=><div><dt>{platformLabel(domain)}</dt><dd>{title(level)}</dd></div>}</For>
            </dl><Show when={a.bridge.notes}><p>{a.bridge.notes}</p></Show><p>{a.lifecycle}</p></details>
          </CatalogRow>}</For>
        </Show></div>
      </Show>
      </Show>}</Show>
    </div>
  </section>;
}
