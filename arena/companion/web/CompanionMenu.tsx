import {createSignal,Show,type JSX} from 'solid-js';
import {HugeiconsIcon} from '@hugeicons/solid-js';
import {CheckmarkSquare02Icon, MoreHorizontalIcon, ReloadIcon, SquareIcon, StopIcon} from '@hugeicons/core-free-icons';
import {IconButton} from './IconButton.tsx';

async function waitForReplacement(instance:string){
  const deadline=performance.now()+20000;
  while(performance.now()<deadline){
    try{
      const r=await fetch('/api/health',{cache:'no-store',signal:AbortSignal.timeout(1200)});
      const current=r.headers.get('X-Companion-Instance');
      if(r.ok&&current&&current!==instance)return;
    }catch{/* The old backend has stopped; the replacement may not be listening yet. */}
    await new Promise<void>(ok=>setTimeout(ok,350));
  }
  throw Error('The companion did not come back in time. Reopen it from the launcher if needed.');
}

export function CompanionMenu(props:{autoExit?:boolean;devOptions?:(controls:{onError:(message:string)=>void;onClearNotice:()=>void})=>JSX.Element;showTechnical?:boolean;onToggleTechnical?:()=>void;gameManaged?:boolean;onStop:()=>void}){
  let menu!:HTMLDivElement;
  const [busy,setBusy]=createSignal(false),[notice,setNotice]=createSignal(''),[error,setError]=createSignal(false);
  const [saving,setSaving]=createSignal(false);
  const controls={onError:(message:string)=>{setError(true);setNotice(message);},onClearNotice:()=>{setError(false);setNotice('');}};
  async function toggleAutoExit(){
    if(props.autoExit===undefined||saving())return;
    setSaving(true);setError(false);setNotice('');
    try{
      const r=await fetch('/api/auto-exit',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({enabled:!props.autoExit})});
      if(!r.ok)throw Error();
    }catch{setError(true);setNotice('Could not save auto-exit on completion.');}finally{setSaving(false);}
  }
  async function act(action:'restart'|'stop'){
    setBusy(true);setError(false);setNotice(action==='restart'?'Restarting companion…':'Stopping companion…');menu.hidePopover();
    try{
      const r=await fetch(`/api/companion/${action}`,{method:'POST',signal:AbortSignal.timeout(5000)});
      if(r.status===405||r.status===404)throw Error('This backend predates the menu. Stop it and reopen the companion once to enable these controls.');
      if(!r.ok)throw Error(await r.text()||'Companion request failed');
      if(action==='stop'){props.onStop();window.close();return;}
      const {instance}=await r.json();
      await waitForReplacement(instance);window.location.reload();
    }catch(e){setError(true);setNotice(e instanceof Error?e.message:'Companion request failed');setBusy(false);}
  }
  return <>
    <IconButton class="menu-toggle" label="Companion menu" popoverTarget="companion-menu" disabled={busy()}><HugeiconsIcon icon={MoreHorizontalIcon} aria-hidden="true"/></IconButton>
    <div id="companion-menu" class="companion-menu" popover="auto" ref={menu}>
      <button type="button" aria-pressed={props.autoExit===true} disabled={props.autoExit===undefined||saving()} onClick={()=>void toggleAutoExit()}
        title={`After victory or defeat, continue for 10 minutes of mission time if the scenario allows, dismissing mission messages. Then quit ${props.gameManaged?'Sea Power and its companion':'Sea Power and leave the companion running'}.`}><HugeiconsIcon icon={props.autoExit?CheckmarkSquare02Icon:SquareIcon} aria-hidden="true"/>Auto-exit on completion</button>
      {props.devOptions?.(controls)}
      <Show when={props.onToggleTechnical}><button type="button" aria-pressed={props.showTechnical===true} onClick={()=>props.onToggleTechnical?.()}
        title="Show raw model packets, records, and tool payloads in live and replay feeds"><HugeiconsIcon icon={props.showTechnical?CheckmarkSquare02Icon:SquareIcon} aria-hidden="true"/>Technical details</button></Show>
      <Show when={!props.gameManaged}><button type="button" onClick={()=>void act('restart')}><HugeiconsIcon icon={ReloadIcon} aria-hidden="true"/>Restart</button>
      <button type="button" onClick={()=>void act('stop')}><HugeiconsIcon icon={StopIcon} aria-hidden="true"/>Stop</button></Show>
      <small class="menu-version">Commander v{import.meta.env.VITE_COMMANDER_VERSION}</small>
    </div>
    <Show when={notice()}><p class="companion-notice" role={error()?'alert':'status'}>{notice()}</p></Show>
  </>;
}
