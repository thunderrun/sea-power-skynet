import {createMemo,createSignal,For,Index,Show,untrack,type JSX} from 'solid-js';
import {HugeiconsIcon} from '@hugeicons/solid-js';
import {Tick01Icon, ArrowRight01Icon, Clock01Icon} from '@hugeicons/core-free-icons';
import type {ChatLine,MissionBulletin} from '../shared/chat.ts';
import {commanderNameColor} from '../shared/commander-colors.ts';
import type {TimeLabel} from '../shared/mission-clock.ts';
import type {Row} from '../shared/replay.ts';
import {eventFact,reviewText,type ChatItem} from './chat-display.ts';
import {MessageText} from './MessageBody.tsx';

function CommanderName(props:{name:string;opposing?:boolean}){
  return <span class="chat-name" style={{'--commander-ink':commanderNameColor(props.name,props.opposing)}}>{props.name}</span>;
}

export function ChatRow(props:{sender:string;recipient?:string;detail?:string;opposing?:boolean;time:string;status?:string;issue?:boolean;input?:boolean;
  disclosure?:{title?:string;context?:string;open:boolean;onToggle:(button:HTMLButtonElement)=>void};
  current?:boolean;recordOpen?:boolean;rowRef?:(el:HTMLElement)=>void;onTime?:(button:HTMLButtonElement)=>void;children:JSX.Element}){
  const meta=(seek:boolean)=><span class="chat-meta">
      <Show when={seek&&props.onTime} fallback={<time>{props.time}</time>}>
        <button type="button" class="chat-timestamp" title="Seek and inspect record" aria-label={`Seek to ${props.time} and inspect record`}
          aria-expanded={props.recordOpen} onClick={e=>props.onTime?.(e.currentTarget)}><time>{props.time}</time></button>
      </Show>
      <strong><CommanderName name={props.sender} opposing={props.opposing}/><Show when={props.recipient}>{name=><>{' → '}<CommanderName name={name()} opposing={props.opposing}/></>}</Show>
        <Show when={props.detail}>{detail=>` · ${detail()}`}</Show></strong><FeedStatus value={props.status}/>
    </span>;
  return <article ref={el=>props.rowRef?.(el)} class="chat-line"
    classList={{'chat-activity':!!props.disclosure,'chat-issue':props.issue,'chat-input':props.input,'at-playhead':props.current}}
    aria-current={props.current?'time':undefined}>
    <Show when={props.disclosure} fallback={<>{meta(true)}{props.children}</>}>{record=><>
      <button type="button" class="chat-record-toggle" aria-expanded={record().open} onClick={e=>record().onToggle(e.currentTarget)}>
        {meta(false)}
        <span class="chat-record-title"><HugeiconsIcon icon={ArrowRight01Icon} aria-hidden="true"/>
          <span>{record().title}<Show when={record().context}><small>{record().context}</small></Show></span>
        </span>
      </button>
      <Show when={record().open}><div class="chat-record-details">{props.children}</div></Show>
    </>}</Show>
  </article>;
}

export function ActivityRow<T>(props:{group:NonNullable<ChatItem<T>['group']>;time:string;opposing?:boolean;
  current?:boolean;initialOpen?:boolean;onUserToggle?:(open:boolean)=>void;rowRef?:(el:HTMLElement)=>void;children:JSX.Element}){
  const initialOpen=untrack(()=>props.initialOpen??false);
  const [open,setOpen]=createSignal(initialOpen);
  let details!:HTMLDetailsElement;
  return <details ref={el=>{details=el;props.rowRef?.(el);}} open={initialOpen} class="chat-line activity-group" classList={{'at-playhead':props.current}}
    onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary class="activity-summary" aria-current={props.current&&!open()?'time':undefined}
      onClick={()=>props.onUserToggle?.(!details.open)}>
      <span class="chat-meta activity-meta"><time>{props.time}</time><span>
        <For each={[...props.group.names]}>{(name,index)=><>
          {index()>0?', ':''}<strong><CommanderName name={name} opposing={props.opposing}/></strong>
        </>}</For>
      </span><HugeiconsIcon icon={ArrowRight01Icon} aria-hidden="true"/></span>
      <span class="activity-counts"><Index each={[...props.group.counts]}>{(entry,index)=><>
        {index>0?' · ':''}<span>{entry()[0]} ({entry()[1]})</span>
      </>}</Index></span>
    </summary>
    <Show when={open()}><div class="activity-records">{props.children}</div></Show>
  </details>;
}

function FeedStatus(props:{value?:string}){
  return <Show when={props.value&&props.value!=='not yet submitted'}><small class="feed-status">
    <Show when={props.value==='queued'||props.value==='placed'} fallback={props.value}>
      <span role="img" aria-label={props.value==='queued'?'Queued':'Placed'} title={props.value==='queued'?'Queued for delivery':'Placed in conversation'}>
        <Show when={props.value==='queued'} fallback={<HugeiconsIcon icon={Tick01Icon} size={15} aria-hidden="true"/>}><HugeiconsIcon icon={Clock01Icon} size={15} aria-hidden="true"/></Show>
      </span>
    </Show>
  </small></Show>;
}

export function ReviewDetails(props:{line:ChatLine;events?:Row[];timeLabel:TimeLabel;showTechnical?:boolean}){
  const message=createMemo(()=>reviewText(props.line.text));
  const events=createMemo(()=>props.events?.map(eventFact)??[]);
  return <>
    <MessageText text={message().heading}/>
    <Show when={events().length}><ul class="event-list"><For each={events()}>{event=><li>
      <strong>{event.title}</strong>{event.subject?` · ${event.subject}`:''}{event.change?` · ${event.change}`:''}
      <Show when={event.at!==undefined}><time title="Event time">{props.timeLabel(event.at!)}</time></Show>
      <Show when={event.body}><p class="chat-text">{event.body}</p></Show>
    </li>}</For></ul></Show>
    <Show when={props.showTechnical}>
      <Show when={message().packet}>{packet=><details><summary>Formatted input</summary><pre>{JSON.stringify(packet(),null,2)}</pre></details>}</Show>
      <details><summary>Original record</summary><pre>{JSON.stringify(props.line,null,2)}</pre></details>
    </Show>
  </>;
}

export function BulletinRow(props:{bulletin:MissionBulletin;time:string;current?:boolean;recordOpen?:boolean;rowRef?:(el:HTMLElement)=>void;onTime?:(button:HTMLButtonElement)=>void;children?:JSX.Element}){
  const b=()=>props.bulletin;
  return <article ref={el=>props.rowRef?.(el)} class="chat-line chat-bulletin"
    classList={{
      'bulletin-intel':b().kind==='intel',
      'bulletin-briefing':b().kind==='briefing',
      'bulletin-message':b().kind==='message',
      'bulletin-objective':b().kind==='objective',
      'at-playhead':props.current,
      'bulletin-completed':b().objectiveState==='completed',
      'bulletin-failed':b().objectiveState==='failed',
      'bulletin-cancelled':b().objectiveState==='cancelled',
    }}
    aria-current={props.current?'time':undefined}>
    <span class="chat-meta">
      <Show when={props.onTime} fallback={<time>{props.time}</time>}>
        <button type="button" class="chat-timestamp" title="Seek and inspect record" aria-label={`Seek to ${props.time} and inspect record`}
          aria-expanded={props.recordOpen} onClick={e=>props.onTime?.(e.currentTarget)}><time>{props.time}</time></button>
      </Show>
      <strong class="bulletin-heading">{b().title}</strong>
      <Show when={b().badge}>{badge=><span class="bulletin-badge">{badge()}</span>}</Show>
      <Show when={b().reportTime}>{rt=><small class="bulletin-time">{rt()}</small>}</Show>
      <Show when={b().truncated}><small class="bulletin-truncated">Truncated</small></Show>
    </span>
    <MessageText text={b().text}/>
    {props.children}
  </article>;
}

export function SentMessage(props:{text?:string}){
  return <Show when={props.text!==undefined} fallback={<p class="chat-text empty">Message text was not recorded.</p>}><MessageText text={props.text!}/></Show>;
}
