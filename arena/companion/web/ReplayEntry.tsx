import {createUniqueId,Show} from 'solid-js';
import {HugeiconsIcon} from '@hugeicons/solid-js';
import {Delete02Icon,MoreHorizontalIcon} from '@hugeicons/core-free-icons';
import {SideIcon} from './SideIcon.tsx';
import {IconButton} from './IconButton.tsx';

const date=new Intl.DateTimeFormat(undefined,{year:'numeric',month:'short',day:'numeric'});
const time=new Intl.DateTimeFormat(undefined,{hour:'2-digit',minute:'2-digit',hourCycle:'h23'});

export function ReplayEntry(props:{title:string;created:number;ended?:number;player?:string;opponent?:string;deleting:boolean;onOpen:()=>void;onDelete:()=>void}){
  const menuId=createUniqueId();
  let menu!:HTMLDivElement;
  return <div class="replay-entry">
    <button class="entry" type="button" disabled={props.deleting} onClick={props.onOpen}>
      <span class="recording-title" title={props.title}>{props.title}</span>
      <small class="recording-info"><span><time dateTime={new Date(props.created).toISOString()}>{date.format(props.created)} {time.format(props.created)}</time>
        <Show when={props.ended}>{end=><> - <time dateTime={new Date(end()).toISOString()}>{date.format(end())===date.format(props.created)?'':date.format(end())+' '}{time.format(end())}</time></>}</Show></span>
        <Show when={props.player||props.opponent}><span class="recording-perspectives">
          <Show when={props.player}><SideIcon side="player" label="Player recording"/></Show>
          <Show when={props.opponent}><SideIcon side="opponent" label="Opponent recording"/></Show>
        </span></Show>
      </small>
    </button>
    <IconButton class="replay-entry-actions" label={`Actions for ${props.title}`} disabled={props.deleting} popoverTarget={menuId}><HugeiconsIcon icon={MoreHorizontalIcon} aria-hidden="true"/></IconButton>
    <div id={menuId} class="replay-menu" popover="auto" ref={menu}>
      <button type="button" onClick={()=>{menu.hidePopover();props.onDelete();}}><HugeiconsIcon icon={Delete02Icon} aria-hidden="true"/>Delete recording…</button>
    </div>
  </div>;
}
