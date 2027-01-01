import {onCleanup,onMount} from 'solid-js';
import {render} from 'solid-js/web';
import {sideColors} from '../shared/ntds.ts';
import {CommandersPage} from './CommandersPage.tsx';
import './style.css';

function EmbeddedSetup(){
  let canLeave:(()=>Promise<boolean>)|undefined;
  const bridge=()=> (window as Window & {vuplex?:EventTarget & {postMessage:(message:string)=>void}}).vuplex;
  const close=async()=>bridge()?.postMessage(!canLeave||await canLeave()?'commander-close':'commander-stay');
  const request=(e:Event)=>{if((e as MessageEvent).data==='commander-leave')void close();};
  const ready=()=>{bridge()?.addEventListener('message',request);bridge()?.postMessage('commander-ready');};
  const key=(e:KeyboardEvent)=>{if(e.key==='Escape'&&!document.querySelector('dialog[open]')){e.preventDefault();void close();}};
  onMount(()=>{ready();window.addEventListener('vuplexready',ready);window.addEventListener('keydown',key);});
  onCleanup(()=>{window.removeEventListener('vuplexready',ready);window.removeEventListener('keydown',key);bridge()?.removeEventListener('message',request);});
  return <main class="embedded-setup" style={{'--player-ink':sideColors.player,'--opponent-ink':sideColors.opponent}}><CommandersPage sessions="setup" beforeLeave={handler=>{canLeave=handler;}}/></main>;
}
render(EmbeddedSetup,document.getElementById('root')!);
