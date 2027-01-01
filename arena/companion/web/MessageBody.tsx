import {createMemo,createSignal,Show} from 'solid-js';
import type {ChatMessage} from '../shared/chat.ts';
import {messagePreview} from './chat-display.ts';

export function MessageText(props:{text:string}){
  const [expanded,setExpanded]=createSignal(false);
  const preview=createMemo(()=>messagePreview(props.text));
  return <>
    <p class="chat-text">{expanded()?props.text:preview().text}</p>
    <Show when={preview().truncated}><button type="button" class="expand-message" aria-expanded={expanded()} onClick={()=>setExpanded(v=>!v)}>
      {expanded()?'Show less':'Show more'}
    </button></Show>
  </>;
}

export function MessageBody(props:{message:ChatMessage;original?:string;showTechnical?:boolean}){
  const packet=()=>props.message.packet;
  const assignment=()=>{const p=packet();return p?.kind==='assignment'?p:undefined;};
  const analysis=()=>{const p=packet();return p?.kind==='analysis'?p:undefined;};
  const [showRaw,setShowRaw]=createSignal(false);
  return <Show when={packet()} fallback={<>
    <Show when={props.message.text!==undefined}><MessageText text={props.message.text!}/></Show>
    <Show when={props.message.modelStatus}><small>{props.message.modelStatus}</small></Show>
  </>}>
    <div class="chat-packet">
      <strong>{assignment()?'Assignment update':'Analysis result'}</strong>
      <dl>
        <Show when={assignment()?.order}>{order=><><dt>Order</dt><dd><MessageText text={order()}/></dd></>}</Show>
        <Show when={props.message.assignmentUnits}>{units=><><dt>Units</dt><dd><MessageText text={units().join(', ')||'None'}/></dd></>}</Show>
        <Show when={analysis()}>{a=><>
          <dt>Question</dt><dd><MessageText text={a().question}/></dd>
          <dt>Result</dt><dd><MessageText text={a().result}/></dd>
        </>}</Show>
      </dl>
      <Show when={props.showTechnical&&props.original!==undefined}><details onToggle={e=>setShowRaw(e.currentTarget.open)}><summary>Original packet</summary>
        <Show when={showRaw()}><pre>{props.original}</pre></Show>
      </details></Show>
    </div>
  </Show>;
}
