import {createEffect,createMemo,createSignal,For,Show,onCleanup,onMount} from 'solid-js';
import type {ChatLine} from '../shared/chat.ts';
import {chatMessage,feedTaskRole,isMissionBulletin,messageStatus,missionBulletin,missionFeedThread,peerMessageKey,promptAddress,promptKey,receivedPeerText,replyAddress,sentMessageAddress,withoutPeerEchoes} from '../shared/chat.ts';
import type {TaskRole} from '../shared/settings.ts';
import type {Ownership} from '../shared/ownership.ts';
import {activityCounts} from '../shared/feed-display.ts';
import {activity,collapseActivity,type ChatItem} from './chat-display.ts';
import type {TimeLabel} from '../shared/mission-clock.ts';
import {HugeiconsIcon} from '@hugeicons/solid-js';
import {ArrowUp02Icon} from '@hugeicons/core-free-icons';
import {FeedTabs} from './FeedTabs.tsx';
import {MessageBody} from './MessageBody.tsx';
import {ActivityRow,BulletinRow,ChatRow,ReviewDetails,SentMessage} from './ChatFeed.tsx';

type FeedRowKey=string|ChatLine;
type FeedRows={thread:string;items:Map<FeedRowKey,ChatItem<ChatLine>>;latestActivity?:FeedRowKey;incoming:Set<FeedRowKey>};

function LiveRow(props:{line:ChatLine;opposing?:boolean;peerText?:string;received?:ChatLine;promptSender?:string;actorNames:ReadonlyMap<string,string>;timeLabel:TimeLabel;showTechnical?:boolean}){
  const bulletin=createMemo(()=>isMissionBulletin(props.line.event)?missionBulletin(props.line):undefined);
  const actorName=()=>props.line.data?.actor_name??props.actorNames.get(props.line.data?.requested?.actor_id??props.line.data?.actor_id);
  const sent=()=>props.line.event==='agent_tool'&&props.line.text==='send_message';
  const [open,setOpen]=createSignal(false),entry=createMemo(()=>sent()||bulletin()?undefined:activity(props.line,actorName()));
  const address=createMemo(()=>{
    const line=props.line;
    if(sent())return sentMessageAddress(line);
    if(line.event==='agent_prompt'&&!entry())return promptAddress(line.thread,line.data?.sender);
    if(line.event==='agent_reply'||line.event==='agent_partial')return replyAddress(line.thread,props.promptSender);
  });
  const status=()=>{const data=sent()?(props.received?.data??props.line.data):props.line.data;
    return props.line.event==='agent_prompt'||sent()?messageStatus(data,data?.placement,data?.superseded_by):props.line.event==='agent_failure'?'Issue':undefined;};
  const toggle=()=>setOpen(value=>!value);
  return <Show when={bulletin()} fallback={<ChatRow sender={address()?.sender??props.line.thread} recipient={address()?.recipient} opposing={props.opposing}
    time={props.timeLabel(props.line.simulation_s)} status={status()}
    issue={props.line.event==='agent_failure'} input={props.line.event==='agent_prompt'&&!entry()}
    disclosure={entry()&&{title:entry()?.title,context:entry()?.context,open:open(),onToggle:toggle}}>
    <Show when={entry()} fallback={<Show when={sent()} fallback={<MessageBody message={chatMessage(props.line,props.actorNames)} original={props.line.text} showTechnical={props.showTechnical}/>}>
      <SentMessage text={props.peerText}/>
    </Show>}>{item=><Show when={props.line.event==='agent_tool'||props.line.event==='agent_tool_refused'} fallback={<ReviewDetails line={props.line} events={item().events} timeLabel={props.timeLabel} showTechnical={props.showTechnical}/>}>
      <Show when={props.showTechnical} fallback={<p class="chat-text">{item().context||item().title||'Action recorded.'}</p>}>
        <Show when={props.line.data} fallback={<p class="empty">No details recorded.</p>}><pre>{JSON.stringify(props.line.data,null,2)}</pre></Show>
      </Show>
    </Show>}</Show>
  </ChatRow>}>{b=><BulletinRow bulletin={b()} time={props.timeLabel(props.line.simulation_s)}/>}</Show>;
}

export function LiveChat(props:{session:string;opposing?:boolean;enabled:boolean;lines:ChatLine[];owners?:Ownership;thread:string;onThread:(name:string)=>void;actorNames:ReadonlyMap<string,string>;timeLabel:TimeLabel;showTechnical?:boolean}){
  const [draft,setDraft]=createSignal(''),[sending,setSending]=createSignal(false),[error,setError]=createSignal('');
  const [replacement,setReplacement]=createSignal<number>();
  const pending=createMemo(()=>props.lines.filter(l=>l.session===props.session&&l.event==='agent_prompt'&&l.data?.player_message===true&&l.data.placement==='queued'));
  const thread=()=>props.thread,[following,setFollowing]=createSignal(true);
  let expandNewActivity=false;
  const prompts=createMemo(()=>{
    const peers=new Map<string,ChatLine>(),senders=new Map<string,string>();
    for(const line of props.lines)if(line.event==='agent_prompt'){
      const peer=peerMessageKey(line),key=promptKey(line),sender=line.data?.sender;
      if(peer)peers.set(peer,line);
      if(key&&typeof sender==='string'&&sender.trim())senders.set(key,sender);
    }
    return {peers,senders};
  });
  function sentText(line:ChatLine){
    if(line.event!=='agent_tool'||line.text!=='send_message')return;
    if(typeof line.data?.message==='string')return line.data.message;
    const received=receivedMessage(line);return received&&receivedPeerText(received);
  }
  function receivedMessage(line:ChatLine){const key=peerMessageKey(line);return key?prompts().peers.get(key):undefined;}
  function promptSender(line:ChatLine){
    if(line.event!=='agent_reply'&&line.event!=='agent_partial')return;
    const key=promptKey(line);return key===undefined?undefined:prompts().senders.get(key);
  }
  let viewport!:HTMLDivElement,content!:HTMLDivElement,composer!:HTMLTextAreaElement,frame=0,pinnedTop=0;
  const threads=createMemo(()=>{
    const groups=new Map<string,ChatLine[]>([['Theater',[]]]);
    const roles=new Map<string,TaskRole>();
    for(const line of props.lines){if(line.session!==props.session)continue;
      if(line.thread!==missionFeedThread){
        const group=groups.get(line.thread);if(group)group.push(line);else groups.set(line.thread,[line]);
      }
      const task=feedTaskRole(line);if(task)roles.set(task.name,task.role);
    }
    return {groups,roles};
  });
  const names=createMemo(()=>[...threads().groups.keys()]);
  const lines=createMemo(()=>{
    const selected=thread();
    const sessionLines=props.lines.filter(line=>line.session===props.session);
    if(!selected)return withoutPeerEchoes(sessionLines,line=>line.event,peerMessageKey);
    // Side-wide mission bulletins (intel reports, briefing updates, objective changes) appear in all tabs.
    return sessionLines.filter(line=>line.thread===selected||line.thread===missionFeedThread);
  });
  const replying=()=>lines().some(line=>line.event==='agent_partial');
  const rows=createMemo<FeedRows>(previous=>{
    const tab=thread(),entries=collapseActivity(lines(),activityCounts).map(item=>{
      const line=item.first,id=line.data?.submission;
      const role=line.event==='agent_prompt'?'prompt':['agent_partial','agent_reply','agent_failure'].includes(line.event)?'reply':undefined;
      return [id!=null&&role?JSON.stringify([line.thread,role,id]):line.feed_id??line,item] as const;
    });
    const prior=previous?.thread===tab?previous.items:undefined;
    const latestActivity=entries.findLast(([,item])=>item.group)?.[0];
    // History catch-up can append multiple summaries at once; a prefixed backfill is not live activity.
    const newTail=prior?entries.slice(entries.findLastIndex(([key])=>prior.has(key))+1):[];
    return {thread:tab,items:new Map(entries),latestActivity,incoming:new Set(newTail.map(([key])=>key))};
  });
  function row(line:()=>ChatLine){
    return <LiveRow line={line()} timeLabel={props.timeLabel} opposing={props.opposing} peerText={sentText(line())}
      received={receivedMessage(line())} promptSender={promptSender(line())} actorNames={props.actorNames} showTechnical={props.showTechnical}/>;
  }
  function pin(){if(!following())return;viewport.scrollTop=viewport.scrollHeight;pinnedTop=viewport.scrollTop;}
  function toLatest(){setFollowing(true);pin();}
  function trackScroll(){
    const {scrollHeight,clientHeight,scrollTop}=viewport;
    if(scrollHeight-clientHeight-scrollTop<=1)toLatest();
    // Growth alone leaves scrollTop at the last pinned position; only moving up detaches.
    else if(following()&&scrollTop<pinnedTop-1)setFollowing(false);
  }
  createEffect(()=>{
    thread(); // A different feed can replace the rows without changing their total height.
    cancelAnimationFrame(frame);
    frame=requestAnimationFrame(pin);
  });
  function fitComposer(){
    composer.style.overflowY='hidden';
    composer.style.height='auto';
    const height=composer.scrollHeight;
    composer.style.height=`${height}px`;
    if(height>composer.clientHeight)composer.style.overflowY='auto';
  }
  createEffect(()=>{draft();fitComposer();});
  onMount(()=>{
    const observer=new ResizeObserver(pin);
    observer.observe(viewport);observer.observe(content);
    let width=0;
    const composerWidth=new ResizeObserver(([entry])=>{
      if(width!==entry.contentRect.width){width=entry.contentRect.width;fitComposer();}
    });
    composerWidth.observe(composer);
    window.addEventListener('resize',fitComposer);
    onCleanup(()=>{observer.disconnect();composerWidth.disconnect();window.removeEventListener('resize',fitComposer);});
  });
  onCleanup(()=>cancelAnimationFrame(frame));

  let attempt:{body:string;id:string}|undefined;
  async function send(e:SubmitEvent){
    e.preventDefault();const original=draft(),text=original.trim();if(!props.enabled||!text||sending())return;setSending(true);setError('');
    const session=props.session,side=props.opposing,target=replacement();
    const message={session,text,replaces_submission:target},body=JSON.stringify(message);
    if(attempt?.body!==body)attempt={body,id:crypto.randomUUID()};
    try {const response=await fetch('/api/theater/prompt'+(side?'?side=opponent':''),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...message,request_id:attempt.id})});
      if(!response.ok){const reason=response.headers.get('content-type')?.startsWith('application/json')?(await response.json()).reason:await response.text();
        throw Error(reason||'Could not deliver message');}
      attempt=undefined;if(props.session===session&&props.opposing===side){if(draft()===original)setDraft('');setReplacement(undefined);}}
    catch(reason){if(props.session===session&&props.opposing===side)setError(reason instanceof Error?reason.message:'Could not deliver message');}finally{setSending(false);}
  }
  function showFeed(name:string){setFollowing(true);props.onThread(name);}
  const sameKeys=(a:unknown[],b:unknown[])=>a.length===b.length&&a.every((k,i)=>k===b[i]);
  const rowKeys=createMemo(()=>[...rows().items.keys()],[],{equals:sameKeys});
  const sameFeedItem=(a:FeedRows['items'] extends Map<unknown,infer V>?V:never,b:FeedRows['items'] extends Map<unknown,infer V>?V:never)=>
    a===b||(a.first===b.first&&a.group?.records.length===b.group?.records.length&&(!a.group||a.group.records.at(-1)===b.group?.records.at(-1)));
  return <section class="live-chat" aria-label="Commander messages">
    <div class="feed-bar">
      <FeedTabs threads={names()} roleFor={name=>threads().roles.get(name)} owners={props.owners}
        active={thread()} opposing={props.opposing} onChoose={showFeed}/>
    </div>
    <div class="feed-body crt-screen">
      <div class="feed-scroll" ref={viewport} classList={{following:following()}} onScroll={trackScroll} tabIndex={0} role="region" aria-label={`${thread()||'All'} feed`}>
        <div class="feed-content" ref={content}><Show when={lines().length} fallback={<p class="empty">No messages in this feed yet.</p>}>
           <For each={rowKeys()}>{key=>{
             const item=createMemo(()=>rows().items.get(key)!,undefined,{equals:sameFeedItem});
              return <Show when={item().group} fallback={row(()=>item().first)}>{group=><ActivityRow group={group()} time={props.timeLabel(item().first.simulation_s)} opposing={props.opposing}
                initialOpen={expandNewActivity&&(key===rows().latestActivity||rows().incoming.has(key))}
                onUserToggle={open=>{if(key===rows().latestActivity)expandNewActivity=open;}}>
               <For each={group().records}>{line=>row(()=>line)}</For>
             </ActivityRow>}</Show>;
           }}</For>
         </Show>
          <Show when={replying()}><small class="reply-state" role="status">Replying…</small></Show>
        </div>
      </div>
      <Show when={!following()}><button class="latest" type="button" onClick={()=>{viewport.focus({preventScroll:true});toLatest();}}>↓ Latest</button></Show>
    </div>
    <form class="composer" onSubmit={send}>
      <Show when={pending().length||replacement()}><select class="message-replacement" aria-label="Message to replace" value={String(replacement()??'')} disabled={sending()||!props.enabled}
          onChange={e=>{setReplacement(Number(e.currentTarget.value)||undefined);setError('');}}>
          <option value="">New message</option>
          <For each={pending()}>{l=><option value={l.data!.submission}>Replace #{l.data!.submission}: {l.text.slice(0,60)}</option>}</For>
          <Show when={replacement()&&!pending().some(l=>l.data?.submission===replacement())}><option value={replacement()}>#{replacement()} no longer queued</option></Show>
      </select></Show>
      <div class="composer-input">
        <textarea id="theater-message" ref={composer} rows="1" aria-label="Message Theater" value={draft()} disabled={!props.enabled} onInput={e=>setDraft(e.currentTarget.value)} placeholder="Order theater commander..." onKeyDown={e=>{
          if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing&&e.keyCode!==229){e.preventDefault();if(!e.repeat)e.currentTarget.form?.requestSubmit();}
        }}/>
        <Show when={draft().trim()}><button class="send-button" type="submit" aria-label={sending()?'Sending…':'Send'} title="Send" disabled={!props.enabled||sending()}><HugeiconsIcon icon={ArrowUp02Icon} aria-hidden="true"/></button></Show>
      </div>
      <Show when={error()}><p class="inline-error" role="alert">{error()}</p></Show>
    </form>
  </section>;
}
