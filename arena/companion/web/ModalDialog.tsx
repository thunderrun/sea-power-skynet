import {createUniqueId,onCleanup,onMount,type JSX} from 'solid-js';
import {HugeiconsIcon} from '@hugeicons/solid-js';
import {Cancel01Icon} from '@hugeicons/core-free-icons';
import {IconButton} from './IconButton.tsx';

export function ModalDialog(props:{title:string;class?:string;close:()=>void;children:JSX.Element}){
  let el!:HTMLDialogElement;
  const titleId=createUniqueId();
  onMount(()=>{el.showModal();onCleanup(()=>el.close());});
  return <dialog class={`commander-dialog ${props.class??''}`} ref={el} aria-labelledby={titleId} onCancel={e=>{e.preventDefault();props.close();}}>
    <header><h2 id={titleId}>{props.title}</h2><IconButton label="Close dialog" onClick={props.close}><HugeiconsIcon icon={Cancel01Icon} aria-hidden="true" size={18}/></IconButton></header>
    {props.children}
  </dialog>;
}
