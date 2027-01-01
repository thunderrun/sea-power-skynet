import type {JSX} from 'solid-js';

export function IconButton(props:{label:string;onClick?:()=>void;children:JSX.Element;class?:string;disabled?:boolean;controls?:string;pressed?:boolean;popup?:'dialog';popoverTarget?:string}){
  return <button type="button" class={`icon-button ${props.class??''}`} aria-label={props.label} title={props.label}
    aria-controls={props.controls} aria-pressed={props.pressed} aria-haspopup={props.popup} popovertarget={props.popoverTarget} disabled={props.disabled} onClick={props.onClick}>
    <span aria-hidden="true">{props.children}</span>
  </button>;
}
