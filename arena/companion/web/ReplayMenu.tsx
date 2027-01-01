import {createUniqueId} from 'solid-js';
import {HugeiconsIcon} from '@hugeicons/solid-js';
import {MoreHorizontalIcon, LocateFixedIcon, Attachment01Icon} from '@hugeicons/core-free-icons';
import {IconButton} from './IconButton.tsx';

export function ReplayMenu(props:{canLocate:boolean;onLocate:()=>void;canAttach:boolean;onAttach:()=>void}){
  const menuId=createUniqueId();
  let menu!:HTMLDivElement;
  const act=(action:()=>void)=>{menu.hidePopover();action();};
  return <>
    <IconButton label="Replay actions" popoverTarget={menuId}><HugeiconsIcon icon={MoreHorizontalIcon} aria-hidden="true"/></IconButton>
    <div id={menuId} class="replay-menu" popover="auto" ref={menu}>
      <button type="button" disabled={!props.canLocate} onClick={()=>act(props.onLocate)}><HugeiconsIcon icon={LocateFixedIcon} aria-hidden="true"/>Go to playhead</button>
      <button type="button" disabled={!props.canAttach} onClick={()=>act(props.onAttach)}><HugeiconsIcon icon={Attachment01Icon} aria-hidden="true"/>Attach Tacview…</button>
    </div>
  </>;
}
