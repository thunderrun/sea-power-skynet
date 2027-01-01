import {createEffect,createMemo,createSelector,createSignal,For,Show,onCleanup,type JSX} from 'solid-js';
import {indexTaskRoles,nearest,promptPlacementAt,taskRoleAt,type MapAnnotation,type Mark,type Row} from '../shared/replay.ts';
import {isMissionBulletin,messageStatus,missionFeedThread,withoutPeerEchoes,type ChatLine} from '../shared/chat.ts';
import type {Ownership} from '../shared/ownership.ts';
import type {MissionBriefing,MissionObjectiveItem,MissionReportItem} from '../shared/mission-briefing.ts';
import {activity,collapseActivity} from './chat-display.ts';
import {ActivityRow,BulletinRow,ChatRow,ReviewDetails,SentMessage} from './ChatFeed.tsx';
import {HugeiconsIcon} from '@hugeicons/solid-js';
import {ArrowLeft02Icon} from '@hugeicons/core-free-icons';
import {IconButton} from './IconButton.tsx';
import {FeedTabs} from './FeedTabs.tsx';
import {MissionTitle} from './BriefingDialog.tsx';
import {MessageBody} from './MessageBody.tsx';

export function ReplayFeed(props:{title:string;briefing?:MissionBriefing;objectives?:MissionObjectiveItem[];reports?:MissionReportItem[];annotations?:MapAnnotation[];onSelectAnnotation?:(id:string)=>void;marks:Mark[];owners?:Ownership;time:number;scene:number;multiScene:boolean;thread:string;onThread:(name:string)=>void;timeLabel:(time:number,scene:number)=>string;
  selected?:Mark;detail?:Row;orderRecords:Row[];onExpand:(mark?:Mark)=>void;onBack:()=>void;notice:string;
  logs:{label:string;time:number|null}[];onAttach:()=>void;findingTacview:boolean;missingTacview:boolean;sideTabs?:JSX.Element;opposing:boolean;showTechnical?:boolean;onLocateControl?:(locate?:()=>void)=>void}){
  let viewport!:HTMLDivElement,frame=0,entrySeek:number|undefined;
  const markKey=(m:Mark)=>m.bulletin?`${m.offset}:${m.kind}:${m.bulletin.kind}:${m.bulletin.badge??''}:${m.bulletin.text.slice(0,40)}`:String(m.offset);
  const elements=new Map<string,HTMLElement>(),groupElements=new Map<string,HTMLElement>();
  const sceneMarks=createMemo(()=>props.marks.filter(m=>!props.multiScene||m.scene===props.scene||m.scene===0));
  const threads=createMemo(()=>{
    const names=new Set(props.marks.map(m=>m.thread).filter(t=>t!==missionFeedThread));
    return names.delete('Theater')?['Theater',...names]:[...names];
  });
  const taskRoles=createMemo(()=>indexTaskRoles(props.marks));
  const visible=createMemo(()=>props.thread?sceneMarks().filter(m=>m.thread===props.thread||m.thread===missionFeedThread):withoutPeerEchoes(sceneMarks(),mark=>mark.kind,mark=>mark.peerKey));
  const rows=createMemo(()=>collapseActivity(visible(),mark=>mark.activity,mark=>mark.scene));
  const activityOffsets=createMemo(()=>{
    const offsets=new Map<string,string>();
    for(const {first,group} of rows()){const gk=markKey(first);for(const mark of group?.records??[])offsets.set(markKey(mark),gk);}
    return offsets;
  });
  const messages=createMemo(()=>visible().filter(m=>['agent_prompt','agent_reply','agent_failure','agent_status'].includes(m.kind)||isMissionBulletin(m.kind)));
  const near=createMemo(()=>props.selected?.time===props.time?props.selected:nearest(messages().length?messages():visible(),props.time));
  const nearKey=()=>near()?markKey(near()!):'';
  const nearGroup=()=>activityOffsets().get(nearKey())??'';
  const isNearRow=createSelector(nearKey);
  const isNearGroup=createSelector(nearGroup);
  const isSelectedRow=createSelector(()=>props.selected?markKey(props.selected):'');
  const [showLogs,setShowLogs]=createSignal(false);
  function locate(){
    const m=near(),key=m?markKey(m):'',el=key&&(elements.get(key)??groupElements.get(nearGroup()));if(!el||!el.isConnected)return;
    const bounds=viewport.getBoundingClientRect(),line=el.getBoundingClientRect();
    if(line.top<bounds.top+4||line.bottom>bounds.bottom-4)viewport.scrollTop+=line.top-bounds.top-viewport.clientHeight*.25;
  }
  createEffect(()=>{props.onLocateControl?.(near()?locate:undefined);});
  onCleanup(()=>props.onLocateControl?.(undefined));
  createEffect(()=>{
    const t=props.time;visible();cancelAnimationFrame(frame);
    if(entrySeek!==t)frame=requestAnimationFrame(locate);
    entrySeek=undefined;
  });
  // The clicked header stays put even when it moves the playhead or closes a row above it.
  function expand(button:HTMLButtonElement,mark?:Mark){
    cancelAnimationFrame(frame);
    const top=button.getBoundingClientRect().top;
    if(mark&&mark.time!==props.time)entrySeek=mark.time;
    props.onExpand(mark);
    viewport.scrollTop+=button.getBoundingClientRect().top-top;
  }
  onCleanup(()=>cancelAnimationFrame(frame));
  function formatTime(mark:Mark,t=mark.time){return props.timeLabel(t,mark.scene||props.scene);}

  function ReplayRow(row:{mark:Mark}){
    const m=row.mark,key=markKey(m),prompt=m.kind==='agent_prompt',issue=m.kind==='agent_failure';
    if(m.bulletin){
      const open=()=>isSelectedRow(key);
      const hasDetails=()=>props.showTechnical===true;
      const seek=(button:HTMLButtonElement)=>expand(button,open()&&hasDetails()?undefined:m);
      onCleanup(()=>elements.delete(key));
      return <BulletinRow bulletin={m.bulletin} time={formatTime(m)} current={isNearRow(key)}
        rowRef={el=>elements.set(key,el)} onTime={seek} recordOpen={open()&&hasDetails()}>
        <Show when={open()&&hasDetails()}><section class="replay-details" aria-label="Recorded details">
          <Show when={props.detail} fallback={<p class="notice">Loading details…</p>}>{record=><details open>
            <summary>Original record</summary><pre>{JSON.stringify(record(),null,2)}</pre>
          </details>}</Show>
        </section></Show>
      </BulletinRow>;
    }
    const sent=m.kind==='agent_tool'&&!m.activity,inline=!!m.message||sent;
    const address=inline?m.address:undefined;
    const detail=issue?'Issue':m.kind==='agent_status'?'Model status':undefined;
    const label=issue?`${m.thread} · Issue`:m.label;
    const open=()=>isSelectedRow(key);
    const hasDetails=()=>!inline||props.showTechnical===true;
    const seek=(button:HTMLButtonElement)=>expand(button,open()&&hasDetails()?undefined:m);
    const update=()=>m.updates?.length?m.updates.findLast(u=>u.time<=props.time)?.label:undefined;
    const placement=()=>prompt||m.delivery?messageStatus(m.delivery,promptPlacementAt(m,props.time),m.placements?.findLast(p=>p.time<=props.time)?.superseded_by):undefined;
    const context=()=>[m.kind==='command'?'Order sent':m.kind==='agent_tool'?'Tool result':m.kind==='agent_tool_refused'?'Refused':undefined,!prompt&&m.preview,update()].filter(Boolean).join(' · ');
    onCleanup(()=>elements.delete(key));
    return <ChatRow sender={address?.sender??m.thread} recipient={address?.recipient} detail={inline?detail:undefined} opposing={props.opposing} time={formatTime(m)} status={placement()}
      input={prompt&&inline} issue={issue} current={isNearRow(key)}
      rowRef={el=>elements.set(key,el)} onTime={inline?seek:undefined} recordOpen={open()&&hasDetails()}
      disclosure={inline?undefined:{title:prompt?m.activity?.[0]?.label??label:label,context:context(),open:open(),onToggle:seek}}>
      <Show when={inline}>
        <Show when={m.message} fallback={<SentMessage text={m.peerText}/>}>{message=><MessageBody message={message()} showTechnical={props.showTechnical}/>}</Show>
      </Show>
      <Show when={open()&&hasDetails()}><section class="replay-details" aria-label="Recorded details">
        <Show when={props.detail} fallback={<p class="notice">Loading details…</p>}>{record=>{
          const automatic=()=>prompt?activity(record() as ChatLine):undefined;
          return <>
            <Show when={prompt&&props.showTechnical}><p>Prompt at playhead: <strong>{placement()}</strong></p></Show>
            <Show when={automatic()} fallback={<>
              <Show when={m.kind==='command'}>
                <p class="chat-text">{m.preview||'Order sent to Sea Power.'}</p>
                <Show when={m.updates?.length} fallback={<p class="empty">No order updates recorded.</p>}>
                  <ul class="event-list"><For each={m.updates}>{u=><li><strong>{u.label}</strong><time>{formatTime(m,u.time)}</time></li>}</For></ul>
                </Show>
              </Show>
              <Show when={!props.showTechnical&&m.kind!=='command'&&!inline}><p class="chat-text">{m.preview||m.label||'Recorded entry.'}</p></Show>
              <Show when={props.showTechnical}>
                <Show when={(m.kind==='agent_tool'||m.kind==='agent_tool_refused')&&!sent&&record().data}><pre>{JSON.stringify(record().data,null,2)}</pre></Show>
                <Show when={record().mission_session?.model_update}><details><summary>Exact model packet</summary><pre>{JSON.stringify(record().mission_session.model_update,null,2)}</pre></details></Show>
                <details open={!['command','receipt'].includes(m.kind)&&!m.kind.startsWith('agent_')&&!record().mission_session?.model_update}>
                  <summary>Original record</summary><pre>{JSON.stringify(record(),null,2)}</pre>
                  <Show when={props.orderRecords.length}><details><summary>Bridge records</summary><pre>{JSON.stringify(props.orderRecords,null,2)}</pre></details></Show>
                </details>
              </Show>
            </>}>{review=><ReviewDetails line={record() as ChatLine} events={review().events} timeLabel={t=>formatTime(m,t)} showTechnical={props.showTechnical}/>}</Show>
          </>;
        }}</Show>
      </section></Show>
    </ChatRow>;
  }
  return <section class="replay-feed" aria-label="Replay transcript">
    <header class="session-bar"><div class="session-heading"><div class="mission-title"><IconButton label="Back to library" onClick={props.onBack}><HugeiconsIcon icon={ArrowLeft02Icon} aria-hidden="true"/></IconButton>
      <MissionTitle title={props.title} briefing={props.briefing} objectives={props.objectives} reports={props.reports} annotations={props.annotations} onSelectAnnotation={props.onSelectAnnotation}/>
    </div>{props.sideTabs}</div></header>
    <div class="feed-bar">
      <FeedTabs threads={threads()} roleFor={name=>taskRoleAt(taskRoles(),props.scene,name,props.time)} owners={props.owners}
        active={props.thread} opposing={props.opposing} onChoose={props.onThread}/>
    </div>
    <div class="feed-scroll replay-scroll crt-screen" ref={viewport} tabIndex={0} role="region" aria-label={`${props.thread||'All feeds'} timeline`}>
      <div class="feed-content">
        <Show when={props.notice}><p class="notice" role="status">{props.notice}</p></Show>
        <Show when={props.findingTacview}><p class="notice" role="status">Loading Tacview…</p></Show>
        <Show when={props.missingTacview}><p class="notice"><button type="button" onClick={props.onAttach}>Import Tacview…</button> No Tacview recording was found. Enable Tacview recording in Sea Power’s settings for future games.</p></Show>
        <For each={rows()}>{({first,group})=>{
          if(!group)return <ReplayRow mark={first}/>;
          const gk=markKey(first);
          onCleanup(()=>groupElements.delete(gk));
          return <ActivityRow group={group} time={formatTime(first)} opposing={props.opposing} current={isNearGroup(gk)}
            rowRef={el=>groupElements.set(gk,el)}>
            <For each={group.records}>{mark=><ReplayRow mark={mark}/>}</For>
          </ActivityRow>;
        }}</For>
        <Show when={!props.notice&&!visible().length}><p class="empty">{props.marks.length?'No entries for this feed in this scene.':'No commander transcript in this recording.'}</p></Show>
        <Show when={props.logs.length}><details onToggle={e=>setShowLogs(e.currentTarget.open)}><summary>Game logs ({props.logs.length})</summary>
          <Show when={showLogs()}><For each={props.logs}>{entry=><p>{entry.label}</p>}</For></Show>
        </details></Show>
      </div>
    </div>
  </section>;
}
