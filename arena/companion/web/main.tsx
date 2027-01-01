import { batch, createEffect, createMemo, createSignal, For, lazy, Show, onCleanup, onMount } from 'solid-js';
import { createStore, reconcile } from 'solid-js/store';
import { render } from 'solid-js/web';
import {HugeiconsIcon} from '@hugeicons/solid-js';
import {MapIcon, FullScreenIcon, SquareArrowShrink01Icon, FocusIcon, HelpCircleIcon, PlayIcon, PauseIcon, ArrowLeft01Icon, ArrowRight01Icon, ArrowLeft02Icon, FileUploadIcon} from '@hugeicons/core-free-icons';
import type { chart } from './chart.ts';
import { deleteMatch, listMatches, saveMatch, type MatchFiles } from './library.ts';
import type { Coord, MapAnnotation, Mark, Plot, PlotWaypoint, Row, SavedRecording, Trace } from '../shared/replay.ts';
import type {CommanderSide} from '../shared/settings.ts';
import './style.css';
import {ntdsGlyph,sideAffiliation,sideColors,symbolLabel} from '../shared/ntds.ts';
import {at,colors,replayOwnersAt,snapshotAnnotations,snapshotPlot} from '../shared/replay.ts';
import {destroyedAirRetentionS,destroyedColor,snapshotWithLosses,type SnapshotLoss} from '../shared/snapshot-losses.ts';
import {focusPlots,focusSelection,type Ownership} from '../shared/ownership.ts';
import type {LiveState} from '../host/live.ts';
import {mergeChatHistory,updateChat,type ChatLine} from '../shared/chat.ts';
import {LiveChat} from './LiveChat.tsx';
import {LiveHistory} from './live-history.ts';
import {LiveToggle} from './LiveToggle.tsx';
import {SideTabs} from './SideTabs.tsx';
import {PaneDivider} from './PaneDivider.tsx';
import type {ScenarioLaunchState} from '../shared/scenarios.ts';
import {ReplayFeed} from './ReplayFeed.tsx';
import {ReplayMenu} from './ReplayMenu.tsx';
import {ReplayEntry} from './ReplayEntry.tsx';
import {PageHeading} from './PageHeading.tsx';
import {CommandersPage} from './CommandersPage.tsx';
import {clockModes,clockName,formatMissionTime,readMissionClock,sameMissionClock,type ClockMode,type ClockChange,type MissionClock} from '../shared/mission-clock.ts';
import {IconButton} from './IconButton.tsx';
import {CompanionMenu} from './CompanionMenu.tsx';
import {TrackCard} from './TrackCard.tsx';
import {WaypointCard} from './WaypointCard.tsx';
import {AreaCard} from './AreaCard.tsx';
import type {DisplayMotion} from '../shared/contact-motion.ts';
import {unitInventory,type UnitInventory} from '../shared/unit-inventory.ts';
import {trackInspection,type TrackInspection} from '../shared/track-inspection.ts';
import {snapshotBriefing,snapshotObjectives,snapshotReports,type MissionBriefing,type MissionObjectiveItem,type MissionReportItem} from '../shared/mission-briefing.ts';
import {MissionTitle} from './BriefingDialog.tsx';
import {sameAnnotations} from './track-overlays.ts';
import {createTimelineWheelScrubber,type WheelLike} from './wheel-gestures.ts';

const development=import.meta.env.MODE==='development';
const LiveSetup=import.meta.env.MODE==='development'?lazy(()=>import('./LiveSetup.tsx').then(m=>({default:m.LiveSetup}))):null;
const ActionCatalog=import.meta.env.MODE==='development'?lazy(()=>import('./ActionCatalog.tsx').then(m=>({default:m.ActionCatalog}))):null;
const DevLaunchOption=import.meta.env.MODE==='development'?lazy(()=>import('./DevLaunchOption.tsx').then(m=>({default:m.DevLaunchOption}))):null;
const playerPages=[['live','Play'],['replays','Replays'],['commanders','Commanders']] as const;
const pages=development?[...playerPages,['catalog','Catalog']] as const:playerPages;
const clockKey='sea-power.clock-mode';
const technicalKey='sea-power.technical-details';
const hideDestroyedAirKey='sea-power.hide-destroyed-air';
const showAnnotationsKey='sea-power.show-annotations';
type Page=typeof pages[number][0];
const phaseLabel={waiting:'Waiting for game',menu:'Game menu',selected:'Scenario selected',briefing:'Briefing',live:'Live',paused:'Paused',disconnected:'Disconnected'};
const disconnectReason=(code?:string)=>{
  switch(code){
    case 'observation_encoding_failed':return 'The bridge could not encode an observation.';
    case 'native_capture_failed':return 'The bridge could not read the current game state.';
    case 'scene_changed':return 'The game changed scenes.';
    case 'game_destroyed':return 'Sea Power closed.';
    case 'bridge_connection_timed_out':return 'The game bridge did not respond in time.';
    case 'bridge_revision_mismatch':return development?'The game bridge and companion versions differ. Close the development game and redeploy from this checkout.':'The game bridge and companion versions differ. Close Sea Power, let Steam update Commander, and restart.';
    case 'invalid bridge message':return 'The companion rejected an invalid bridge message.';
    default:return 'The connection to the game bridge ended.';
  }
};
const speeds=[1,2,3,5,10];
function SymbolKey(props:{side:CommanderSide;truth:boolean;hideDestroyedAir:boolean;onToggleHideDestroyedAir:(hide:boolean)=>void;showAnnotations:boolean;onToggleShowAnnotations:(show:boolean)=>void}){
  const examples=[['surface','friendly'],['surface','hostile'],['aircraft','hostile'],['helicopter','friendly'],['submarine','unknown'],['land','neutral'],['missile','hostile'],['torpedo','friendly'],['unknown','unknown']] as const;
  const own=()=>sideAffiliation(props.side);
  return <details class="symbol-key"><summary class="icon-button" aria-label="NTDS symbols" title="NTDS symbols"><HugeiconsIcon icon={HelpCircleIcon} aria-hidden="true"/></summary>
    <div class="symbol-panel" role="region" aria-label="Map legend" tabIndex={0}><strong>{props.truth?'NTDS symbols · Tacview':'NTDS symbols'}</strong><For each={examples}>{e=><div><i aria-hidden="true" style={{color:colors[e[1]]}}>{ntdsGlyph(e[0],e[1])}</i>{symbolLabel(e[1],props.truth)} · {e[0]==='unknown'?'class unknown':e[0]}</div>}</For>
      <Show when={!props.truth}><div><i aria-hidden="true" style={{color:colors[own()]}}>{ntdsGlyph('surface',own(),undefined,true)}</i>Own surface formation leader</div>
        <div><i aria-hidden="true" style={{color:destroyedColor}}>{ntdsGlyph('surface',own())}</i>Confirmed destroyed</div>
        <div class="symbol-legend-line"><span class="legend-swatch swatch-engage-current" aria-hidden="true"/>Current attack target</div>
        <div class="symbol-legend-line"><span class="legend-swatch swatch-engage-planned" aria-hidden="true"/>Planned attack target</div>
        <div class="symbol-legend-line"><span class="legend-swatch swatch-route" style={{color:colors[own()]}} aria-hidden="true"/>Waypoint route (click nodes)</div>
        <div class="symbol-legend-line"><span class="legend-swatch swatch-area" aria-hidden="true"/>Mission area / zone</div>
        <div class="symbol-legend-line"><span class="legend-swatch swatch-patrol" aria-hidden="true"/>Patrol zone</div>
        <label class="symbol-option" title="Show mission areas, map symbols, and patrol zones on the Side plot"><input type="checkbox" checked={props.showAnnotations} onChange={e=>props.onToggleShowAnnotations(e.currentTarget.checked)}/>Show map annotations</label>
        <label class="symbol-option" title={`Auto-hide destroyed air units after ${Math.round(destroyedAirRetentionS/60)} min`}><input type="checkbox" checked={props.hideDestroyedAir} onChange={e=>props.onToggleHideDestroyedAir(e.currentTarget.checked)}/>Hide destroyed air</label></Show>
    </div></details>;
}
function ClockButton(props:{text:string;mode:ClockMode;modes:readonly ClockMode[];onChange:(mode:ClockMode)=>void}){
  const next=()=>props.modes[(props.modes.indexOf(props.mode)+1)%props.modes.length];
  const hint=()=>`${clockName[props.mode]} · Switch to ${clockName[next()].toLowerCase()}`;
  return <Show when={props.modes.length>1} fallback={<time title="Only elapsed time is available">{props.text}</time>}>
    <button class="clock-switch" type="button" title={hint()} aria-label={`${props.text} · ${hint()}`} onClick={()=>props.onChange(next())}><time>{props.text}</time></button>
  </Show>;
}
function sameStringMap(a:Map<string,string>,b:Map<string,string>){
  if(a.size!==b.size)return false;
  for(const [k,v] of a)if(b.get(k)!==v)return false;
  return true;
}
function sameBriefing(a:MissionBriefing|undefined,b:MissionBriefing|undefined){
  return a?.description===b?.description&&a?.briefing===b?.briefing&&a?.orders===b?.orders;
}
function hasHorizontalScroll(target:EventTarget|null,boundary:HTMLElement){
  let el=target instanceof Element?target:null;
  while(el&&el!==boundary){
    if(el instanceof HTMLElement&&el.scrollWidth>el.clientWidth+1){
      const overflowX=getComputedStyle(el).overflowX;
      if(overflowX==='auto'||overflowX==='scroll')return true;
    }
    el=el.parentElement;
  }
  return false;
}
function Workspace(props:{onStop:()=>void}){
  let node!:HTMLDivElement,paneNode!:HTMLElement,timelineInput:HTMLInputElement|undefined,fileInput!:HTMLInputElement,tacviewInput!:HTMLInputElement,map:ReturnType<typeof chart>|undefined,chartLoading:Promise<void>|undefined,disposed=false,worker:Worker|undefined,id=0,scrubFrame=0,scrubDelta=0;
  const footerScrubber=createTimelineWheelScrubber(false),feedScrubber=createTimelineWheelScrubber(true);
  const [library,setLibrary]=createSignal<MatchFiles[]>([]),[match,setMatch]=createSignal<MatchFiles>(),[notice,setNotice]=createSignal('');
  const importedLibrary=createMemo(()=>library().filter(m=>!m.capture));
  const [recordingGroup,setRecordingGroup]=createSignal<SavedRecording>();
  const [deletingReplay,setDeletingReplay]=createSignal<string>();
  const [attachingTacview,setAttachingTacview]=createSignal(false),[findingTacview,setFindingTacview]=createSignal(false);
  const [replaySide,setReplaySide]=createSignal<CommanderSide>('player'),[feedWidth,setFeedWidth]=createSignal<number>();
  const narrow=window.matchMedia('(max-width: 720px)'),mapKey='sea-power.map-visible';
  let preference:string|null=null;try{preference=localStorage.getItem(mapKey);}catch{/* Browser storage is optional. */}
  let explicitLayout=preference!==null;
  const [mapShown,setMapShown]=createSignal(explicitLayout?preference==='true':!narrow.matches),[chartError,setChartError]=createSignal(false),[mapFull,setMapFull]=createSignal(false);
  function toggleMap(){explicitLayout=true;setMapFull(false);setMapShown(v=>!v);try{localStorage.setItem(mapKey,String(mapShown()));}catch{/* Still works for this page. */}}
  const [source,setSource]=createSignal<'snapshot'|'tacview'>('snapshot'),[scene,setScene]=createSignal(0),[scenes,setScenes]=createSignal<number[]>([]),[counts,setCounts]=createSignal([0,0]);
  const hash=location.hash;
  const initialPage:Page=['#commanders','#providers','#profiles'].includes(hash)?'commanders':
    hash==='#catalog'?(development?'catalog':'replays'):hash==='#replays'?'replays':'live';
  const [page,setPage]=createSignal<Page>(initialPage),[time,setTime]=createSignal(0),[start,setStart]=createSignal(0),[end,setEnd]=createSignal(0),[playing,setPlaying]=createSignal(false),[speed,setSpeed]=createSignal(1);
  let savedClock:string|null=null;try{savedClock=localStorage.getItem(clockKey);}catch{/* Browser storage is optional. */}
  const [clockMode,setClockMode]=createSignal<ClockMode>(savedClock==='zulu'||savedClock==='local'?savedClock:'elapsed');
  function changeClock(mode:ClockMode){setClockMode(mode);try{localStorage.setItem(clockKey,mode);}catch{/* Applies for this page. */}}
  let savedTechnical:string|null=null;try{savedTechnical=localStorage.getItem(technicalKey);}catch{/* Browser storage is optional. */}
  const [showTechnical,setShowTechnical]=createSignal(savedTechnical==='true');
  function toggleTechnical(){const next=!showTechnical();setShowTechnical(next);try{localStorage.setItem(technicalKey,String(next));}catch{/* Applies for this page. */}}
  let savedHideDestroyedAir:string|null=null;try{savedHideDestroyedAir=localStorage.getItem(hideDestroyedAirKey);}catch{/* Browser storage is optional. */}
  const [hideDestroyedAir,setHideDestroyedAir]=createSignal(savedHideDestroyedAir!=='false');
  function toggleHideDestroyedAir(next:boolean){setHideDestroyedAir(next);try{localStorage.setItem(hideDestroyedAirKey,String(next));}catch{/* Applies for this page. */}}
  let savedShowAnnotations:string|null=null;try{savedShowAnnotations=localStorage.getItem(showAnnotationsKey);}catch{/* Browser storage is optional. */}
  const [showAnnotations,setShowAnnotations]=createSignal(savedShowAnnotations!=='false');
  function toggleShowAnnotations(next:boolean){setShowAnnotations(next);try{localStorage.setItem(showAnnotationsKey,String(next));}catch{/* Applies for this page. */}}
  const [replayClocks,setReplayClocks]=createSignal<Record<number,ClockChange[]>>({}),[tacviewClock,setTacviewClock]=createSignal<MissionClock>();
  const [replayMissions,setReplayMissions]=createSignal<Trace['missions']>({});
  const [replayObjectivesMap,setReplayObjectivesMap]=createSignal<NonNullable<Trace['objectives']>>({});
  const replayMission=()=>replayMissions()[scene()];
  function replayClockAt(t:number,sceneId:number){
    const changes=replayClocks()[sceneId];
    return (changes && (at(changes,t)??changes[0])?.clock)??(scenes().length<=1?tacviewClock():undefined);
  }
  const replayModes=createMemo(()=>clockModes(replayClockAt(time(),scene())));
  const replayMode=createMemo(()=>replayModes().includes(clockMode())?clockMode():'elapsed');
  const replayTime=(t:number,sceneId=scene())=>formatMissionTime(t,replayMode(),replayMode()==='elapsed'?undefined:replayClockAt(t,sceneId));
  const referencePage=()=>page()==='commanders'||page()==='catalog';
  const replayHasPicture=()=>page()!=='replays'||!!match()&&(!indexed()||counts().some(Boolean));
  const showMap=()=>mapShown()&&!referencePage()&&!showSetup()&&replayHasPicture();
  const [marks,setMarks]=createSignal<Mark[]>([]),[replayOwnership,setReplayOwnership]=createSignal<Trace['ownership']>([]),[thread,setThread]=createSignal(''),[liveThread,setLiveThread]=createSignal(''),[selected,setSelected]=createSignal<Mark>(),[detail,setDetail]=createSignal<Row>(),[object,setObject]=createSignal('');
  const [orderRecords,setOrderRecords]=createSignal<Row[]>([]);
  const sceneOwnership=createMemo(()=>replayOwnership().filter(row=>row.scene===scene()));
  const replayOwners=createMemo(()=>replayOwnersAt(sceneOwnership(),time()));
  const [replayFrame,setReplayFrame]=createSignal<{rows:Plot[];annotations?:MapAnnotation[];playerRows?:Plot[];owners?:Ownership;snapshotTime?:number;inventory?:UnitInventory;inspection?:TrackInspection;object?:string}>({rows:[]}),[liveOwners,setLiveOwners]=createSignal<Ownership>();
  const [indexed,setIndexed]=createSignal(false);
  const [logs,setLogs]=createSignal<{label:string;time:number|null}[]>([]);
  async function loadSettings(){
    try{const r=await fetch('/api/settings');if(r.ok)setCanLaunchGame((await r.json()).canLaunchGame===true);}
    catch{setCanLaunchGame(false);}
  }
  const [live,setLive]=createSignal<LiveState>({phase:'waiting',title:'',description:'',briefing:''}),[native,setNative]=createSignal<Row>(),[recordings,setRecordings]=createStore<SavedRecording[]>([]);
  const [opponent,setOpponent]=createSignal<LiveState>({phase:'waiting',title:'Opposing side',description:'',briefing:''}),[opponentSnapshot,setOpponentSnapshot]=createSignal<Row>();
  const [opponentMotions,setOpponentMotions]=createSignal<Record<string,DisplayMotion>>(),[opponentOwners,setOpponentOwners]=createSignal<Ownership>();
  const [liveLosses,setLiveLosses]=createSignal<SnapshotLoss[]>([]),[opponentLosses,setOpponentLosses]=createSignal<SnapshotLoss[]>([]);
  const [opponentChat,setOpponentChat]=createSignal<ChatLine[]>([]),[opponentEnabled,setOpponentEnabled]=createSignal<boolean>(),[opponentBrief,setOpponentBrief]=createSignal('');
  const [opponentBusy,setOpponentBusy]=createSignal(false),[opponentError,setOpponentError]=createSignal(''),[viewOpponent,setViewOpponent]=createSignal(false);
  const [editingOpponent,setEditingOpponent]=createSignal(false);
  const viewing=()=>viewOpponent()?opponent():live(),viewSnapshot=()=>viewOpponent()?opponentSnapshot():native();
  const liveSide=():CommanderSide=>viewOpponent()?'opponent':'player';
  const activeSide=():CommanderSide=>page()==='live'&&!showSetup()?liveSide():page()==='replays'&&match()?replaySide():'player';
  const viewOwners=()=>viewOpponent()?opponentOwners():liveOwners();
  function chooseSide(opposing:boolean){batch(()=>{setViewOpponent(opposing);setLiveThread('');setObject('');});}
  const [streamIssue,setStreamIssue]=createSignal(''),[requestingReconnect,setRequestingReconnect]=createSignal(false),[reconnectError,setReconnectError]=createSignal('');
  const streamDown=()=>!!streamIssue();
  const disconnected=()=>live().phase==='disconnected',reconnectAvailable=()=>live().reconnect==='available';
  const missionEnded=()=>live().error==='scene_changed'||live().error==='mission_unavailable';
  const reconnecting=()=>requestingReconnect()||live().reconnect==='connecting';
  async function reconnect(){
    if(streamDown()||!disconnected()||!reconnectAvailable()||reconnecting())return;
    setRequestingReconnect(true);setReconnectError('');
    try{
      const r=await fetch('/api/game/reconnect',{method:'POST'});
      if(!r.ok&&disconnected()&&live().reconnect!=='connecting')setReconnectError(r.status===409?'The bridge is no longer ready to connect.':'Could not request a connection to Sea Power.');
    }catch{if(disconnected())setReconnectError('Could not reach the companion.');}
    finally{setRequestingReconnect(false);}
  }
  const liveClock=createMemo(()=>readMissionClock(viewSnapshot()?.mission_clock),undefined,{equals:sameMissionClock});
  const liveModes=createMemo(()=>clockModes(liveClock()));
  const liveMode=createMemo(()=>liveModes().includes(clockMode())?clockMode():'elapsed');
  const liveTime=(t:number)=>formatMissionTime(t,liveMode(),liveMode()==='elapsed'?undefined:liveClock());
  const liveTitle=()=>live().title||'Live commander';
  const liveBriefing=createMemo<MissionBriefing|undefined>(()=>{
    if(viewOpponent()){
      const brief=opponent().briefing.trim();
      return brief?{briefing:brief}:undefined;
    }
    const snap=snapshotBriefing(native());
    const description=live().description.trim()||snap.description;
    const briefing=live().briefing.trim()||snap.briefing;
    const orders=snap.orders;
    if(!description&&!briefing&&!orders)return;
    return {
      ...(description?{description}:{}),
      ...(briefing&&briefing!==description?{briefing}:{}),
      ...(orders&&orders!==description&&orders!==briefing?{orders}:{}),
    };
  },undefined,{equals:sameBriefing});
  const [liveMotions,setLiveMotions]=createSignal<Record<string,DisplayMotion>>();
  const [chat,setChat]=createSignal<ChatLine[]>([]);
  const [film,setFilm]=createSignal<import('../shared/cinematic.ts').CinemaDisplay>(),[savingFilm,setSavingFilm]=createSignal(false),[filmError,setFilmError]=createSignal('');
  async function filmPreference(patch:{enabled?:boolean;scope?:import('../shared/cinematic.ts').CinemaScope}){setSavingFilm(true);setFilmError('');
    try{const r=await fetch('/api/cinematic',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(patch)});if(!r.ok)throw Error();}
    catch{setFilmError('Could not save cinematic mode.');}finally{setSavingFilm(false);}}
  const [playEnabled,setPlayEnabled]=createSignal<boolean>(),[savingPlay,setSavingPlay]=createSignal(false),[playError,setPlayError]=createSignal('');
  const [autoExit,setAutoExit]=createSignal<boolean>();
  const [exclusiveFullscreen,setExclusiveFullscreen]=createSignal<boolean>();
  const [saveSnapshots,setSaveSnapshots]=createSignal<boolean>(),[savingSnapshots,setSavingSnapshots]=createSignal(false),[snapshotsError,setSnapshotsError]=createSignal('');
  async function snapshotPreference(enabled:boolean){setSavingSnapshots(true);setSnapshotsError('');
    try{const r=await fetch('/api/save-snapshots',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({enabled})});if(!r.ok)throw Error();}
    catch{setSnapshotsError('Could not save tactical replay preference.');}finally{setSavingSnapshots(false);}}
  async function setPlay(enabled:boolean){setSavingPlay(true);setPlayError('');try{const r=await fetch('/api/play',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({enabled})});if(!r.ok)throw Error();}catch{setPlayError('Could not change AI Commander mode.');}finally{setSavingPlay(false);}}
  async function setOpponentPlay(enabled:boolean){
    setOpponentBusy(true);setOpponentError('');
    try{const r=await fetch('/api/play?side=opponent',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({enabled,brief:opponent().briefing||opponentBrief()})});
      if(!r.ok){setOpponentError(await r.text());return;}setEditingOpponent(false);
    }catch{setOpponentError('Could not change opposing commander mode.');}finally{setOpponentBusy(false);}
  }
  const [canLaunchGame,setCanLaunchGame]=createSignal(false),[launching,setLaunching]=createSignal(false);
  const [captureEnabled,setCaptureEnabled]=createSignal(true),[workshop,setWorkshop]=createSignal<boolean>(),[hasProfile,setHasProfile]=createSignal(false);
  const [launchResult,setLaunchResult]=createSignal<{text:string;error?:boolean}>();
  const [scenarioLaunch,setScenarioLaunch]=createSignal<ScenarioLaunchState>();
  const [browsingScenarios,setBrowsingScenarios]=createSignal(false);
  const pendingLaunch=()=>scenarioLaunch()?.phase==='starting'||scenarioLaunch()?.phase==='loading';
  const chooseBeforeGame=()=>!native()&&(live().phase==='waiting'||disconnected()&&!live().bridgeDetected);
  const hasScenarioLauncher=()=>development&&canLaunchGame()&&!workshop();
  const showSetup=()=>hasScenarioLauncher()&&page()==='live'&&!streamDown()&&(browsingScenarios()||!native()&&(pendingLaunch()||chooseBeforeGame()));
  async function launchGame(scenario?:string,against=false){
    setLaunching(true);setLaunchResult();
    try{
      const r=await fetch(scenario?`/api/scenarios/${scenario}/launch${against?'?opponent=1':''}`:'/api/game/launch',{method:'POST'});
      if(r.status===409||r.status===404)setLaunchResult({text:await r.text(),error:true});
      else if(!r.ok)throw Error();
       else if(!scenario&&showSetup())setLaunchResult({text:'Development game launch requested. If the bridge does not connect, check the deployed development build.'});
    }catch{setLaunchResult({text:'Could not request the launch.',error:true});}
    finally{setLaunching(false);}
  }
  let recordingsRequest=0;
  async function updateRecordings(){
    const request=++recordingsRequest;
    try{
      const r=await fetch('/api/matches');if(!r.ok)return;
      const listed=await r.json() as SavedRecording[];
      if(request===recordingsRequest)setRecordings(reconcile(listed.map(x=>x.player||x.opponent?x:x.title?.endsWith(' - opponent')?{...x,title:x.title.slice(0,-11),opponent:x.id}:{...x,title:x.title||'Untitled recording',player:x.id}).sort((a,b)=>b.created-a.created)));
    }catch{/* Keep the last list while the companion is unreachable. */}
  }
  const livePicture=createMemo(()=>{
    const snapshot=viewSnapshot();if(!snapshot)return [];
    const side=liveSide(),opposing=viewOpponent(),plots=snapshotPlot(snapshot,opposing?opponentMotions():liveMotions(),side);
    return snapshotWithLosses(plots,opposing?opponentLosses():liveLosses(),snapshot.simulation_s,side,hideDestroyedAir());
  });
  const liveAnnotations=createMemo<MapAnnotation[]>(()=>snapshotAnnotations(viewSnapshot()),[],{equals:sameAnnotations});
  const liveObjectives=createMemo<MissionObjectiveItem[]>(()=>snapshotObjectives(viewSnapshot()),[],{equals:(a,b)=>a.length===b.length&&a.every((x,i)=>x.id===b[i].id&&x.state===b[i].state&&x.name===b[i].name)});
  const viewingSession=createMemo(()=>viewing().session);
  const liveImagesUrl=createMemo(()=>viewSnapshot()&&!viewOpponent()?'/api/briefing-images':undefined);
  const liveBulletinLines=createMemo<ChatLine[]>(()=>{
    const session=viewingSession(),lines=viewOpponent()?opponentChat():chat();
    return lines.filter(l=>l.session===session&&(l.event==='mission_report'||l.event==='mission_briefing_update'));
  },[],{equals:(a,b)=>a.length===b.length&&(a.length===0||a.at(-1)?.feed_id===b.at(-1)?.feed_id&&a.at(-1)?.text===b.at(-1)?.text)});
  const liveSnapshotReports=createMemo<MissionReportItem[]>(()=>snapshotReports(viewSnapshot()),[],{
    equals:(a,b)=>a.length===b.length&&a.every((x,i)=>x.kind===b[i].kind&&x.time===b[i].time&&x.text===b[i].text&&x.truncated===b[i].truncated),
  });
  const liveReports=createMemo<MissionReportItem[]>(()=>{
    const items:MissionReportItem[]=[];
    const seen=new Set<string>();
    for(const l of liveBulletinLines()){
      const kind=l.event==='mission_briefing_update'?'briefing':l.data?.report_kind==='intel'?'intel':l.data?.report_kind==='briefing'?'briefing':'message';
      const rt=typeof l.data?.time==='string'&&l.data.time.trim()?l.data.time.trim():undefined;
      const text=l.text.trim();if(!text)continue;
      const sig=JSON.stringify([kind,rt??null,text]);if(seen.has(sig))continue;seen.add(sig);
      items.push({kind,time:rt,text,truncated:l.data?.truncated===true||undefined,simulation_s:l.simulation_s});
    }
    for(const r of liveSnapshotReports()){
      const sig=JSON.stringify([r.kind,r.time??null,r.text]);
      if(seen.has(sig))continue;seen.add(sig);items.push(r);
    }
    return items;
  },[],{equals:(a,b)=>a.length===b.length&&a.every((x,i)=>x.kind===b[i].kind&&x.time===b[i].time&&x.text===b[i].text&&x.truncated===b[i].truncated)});
  const replayObjectives=createMemo<MissionObjectiveItem[]>(()=>{
    const list=replayObjectivesMap()[scene()];
    if(!list?.length)return [];
    return (at(list,time())??list[0])?.entries??[];
  },[],{equals:(a,b)=>a===b||a.length===b.length&&a.every((x,i)=>x.id===b[i].id&&x.state===b[i].state&&x.name===b[i].name)});
  const replayBulletinMarks=createMemo(()=>{
    const sc=scene(),multi=scenes().length>1;
    return marks().filter(m=>(!multi||m.scene===sc||m.scene===0)&&!!m.bulletin&&(m.bulletin.kind==='intel'||m.bulletin.kind==='briefing'||m.bulletin.kind==='message'));
  });
  const replayReports=createMemo<MissionReportItem[]>(()=>{
    const now=time(),list=replayBulletinMarks();
    const out:MissionReportItem[]=[];
    for(const m of list){
      if(m.time>now)break;
      const b=m.bulletin!;
      out.push({kind:b.kind as MissionReportItem['kind'],time:b.reportTime,text:b.text,truncated:b.truncated,simulation_s:m.time});
    }
    return out;
  },[],{equals:(a,b)=>a.length===b.length&&(a.length===0||a.at(-1)?.text===b.at(-1)?.text&&a.at(-1)?.simulation_s===b.at(-1)?.simulation_s)});
  const truth=()=>!!match()&&source()==='tacview';
  const replayAnnotations=createMemo<MapAnnotation[]>(()=>truth()?[]:replayFrame().annotations??[],[],{equals:sameAnnotations});
  const mapAnnotations=createMemo<MapAnnotation[]>(()=>{
    if(!showMap()||!showAnnotations()||truth())return [];
    return match()?replayAnnotations():liveAnnotations();
  },[],{equals:sameAnnotations});
  const liveActorNames=createMemo(()=>new Map<string,string>(viewSnapshot()?.own_units?.filter((u:Row)=>u.identity?.display_name)
    .map((u:Row)=>[u.actor_id,u.identity.display_name])),undefined,{equals:sameStringMap});
  const mapRows=createMemo(()=>{
    if(!showMap())return [];
    const focused=match()
      ? focusPlots(replayFrame().rows,thread(),replayFrame().owners,replayFrame().playerRows)
      : focusPlots(livePicture(),liveThread(),viewOwners());
    return focusSelection(focused,object());
  });
  const selectedTrack=createMemo(()=>{
    const id=object();if(!id||id.startsWith('wp:')||id.startsWith('area:')||id.startsWith('ann:'))return;
    return mapRows().find(p=>p.id===id);
  });
  const selectedAnnotation=createMemo(()=>{
    const id=object();if(!id||(!id.startsWith('area:')&&!id.startsWith('ann:')))return;
    return mapAnnotations().find(a=>a.id===id);
  });
  const selectedWaypoint=createMemo(():{plot:Plot;waypoint:PlotWaypoint}|undefined=>{
    const id=object();if(!id||!id.startsWith('wp:'))return;
    for(const plot of mapRows()){
      const waypoint=plot.waypoints?.find(w=>w.id===id);
      if(waypoint)return {plot,waypoint};
    }
  });
  const targetPositions=createMemo(()=>new Map<string,Coord>(mapRows().filter((p):p is Plot&{position:Coord}=>!!p.position).map(p=>[p.id,p.position])));
  function trackTime(){const t=selectedTrack()?.destroyedAt??(match()?(truth()?time():replayFrame().snapshotTime):viewSnapshot()?.simulation_s);
    return t==null?undefined:match()?replayTime(t):liveTime(t);}
  const inventory=createMemo(()=>{
    const p=selectedTrack();if(p?.kind!=='Owned'||truth())return;
    if(match()){const f=replayFrame();return f.object===p.id?f.inventory:undefined;}
    const s=viewSnapshot();return s&&unitInventory(s,p.id);
  });
  const inspection=createMemo(()=>{
    const p=selectedTrack();if(!p||truth()||p.destroyedAt!==undefined)return;
    if(match()){const f=replayFrame();return f.object===p.id?f.inspection:undefined;}
    const s=viewSnapshot();return s&&trackInspection(s,p.id);
  });
  function commander(plot:Plot){
    if(truth()||plot.kind!=='Owned')return;
    const owners=match()?replayFrame().owners:viewOwners();
    return owners?(owners[plot.id]??'Theater'):undefined;
  }
  function closeReplay(){if(!match())return;cancelScrub();id++;worker?.terminate();worker=undefined;setIndexed(false);setPlaying(false);setSelected();setDetail();setCounts([0,0]);setScenes([]);setReplayMissions({});setReplayObjectivesMap({});setReplayOwnership([]);setTime(0);setEnd(0);setSource('snapshot');setObject('');map?.reset();setMatch();setRecordingGroup();}
  function navigate(next:Page){if(page()===next)return;setNotice('');if(next==='live')closeReplay();if(next==='replays')void updateRecordings();else setPlaying(false);setPage(next);}
  function seek(){if(indexed())worker?.postMessage({type:'seek',id:++id,source:source(),scene:scene(),time:time(),object:object(),hideDestroyedAir:hideDestroyedAir()});}
  createEffect(seek);
  createEffect(()=>{
    if(!showMap())return;
    const rows=mapRows(),selectedId=object(),tacview=truth(),anns=mapAnnotations();
    if(map){map.draw(rows,selectedId,tacview,anns);return;}
    if(!chartError()&&!chartLoading){
      chartLoading=import('./chart.ts').then(({chart:createChart})=>{
        if(disposed)return;
        try{map=createChart(node,setObject);map.draw(mapRows(),object(),truth(),mapAnnotations());}
        catch{setChartError(true);}
      },()=>{if(!disposed)setChartError(true);});
    }
  });
  createEffect(()=>{
    if(!playing())return;
    const timer=window.setInterval(()=>{setTime(t=>Math.min(end(),t+.25*speed()));if(time()>=end())setPlaying(false);},250);
    onCleanup(()=>clearInterval(timer));
  });
  const adaptLayout=(e:MediaQueryListEvent)=>{if(!explicitLayout&&!mapFull())setMapShown(!e.matches);};
  const exitFull=(e:KeyboardEvent)=>{
    // Let the browser dismiss the top-layer control before handling map shortcuts.
    if(e.key!=='Escape'||e.defaultPrevented||!showMap()||document.querySelector('dialog:modal,:popover-open'))return;
    if(mapFull()){e.preventDefault();setMapFull(false);}
    else if(object()){e.preventDefault();setObject('');}
  };
  const playerHistory=new LiveHistory(history=>setChat(lines=>mergeChatHistory(history,lines)));
  const opponentHistory=new LiveHistory(history=>setOpponentChat(lines=>mergeChatHistory(history,lines)));
  createEffect(()=>{
    const session=viewing().session;
    // Both sides receive the live feed. Scan older recording rows when that feed is opened.
    if(page()==='live'&&!showSetup()&&!streamDown()&&session&&viewSnapshot()){
      (viewOpponent()?opponentHistory:playerHistory).snapshot(session);
    }
  });
  function clearLivePicture(){
    setNative();setLiveMotions();
    if(!match()){setObject('');if(page()==='live')setMapFull(false);}
  }
  function liveState(incoming:LiveState,fromSnapshot=false){
    const prev=live();
    const state:LiveState=fromSnapshot
      ?{...incoming,briefing:incoming.briefing??prev.briefing,description:incoming.description??prev.description}
      :incoming;
    if(state.session!==prev.session){playerHistory.reset();clearLivePicture();setLiveThread('');setLiveOwners();setChat([]);}
    if(state.phase!=='disconnected'||state.reconnect!==prev.reconnect||state.error!==prev.error)setReconnectError('');
    setStreamIssue('');setLive(state);
    if(!showSetup())setLaunchResult();
  }
  function opponentState(incoming:LiveState,fromSnapshot=false){
    const previous=opponent();
    const state:LiveState=fromSnapshot
      ?{...incoming,briefing:incoming.briefing??previous.briefing,description:incoming.description??previous.description}
      :incoming;
    if(previous.session!==state.session){opponentHistory.reset();setOpponentSnapshot();setOpponentMotions();setOpponentOwners();setOpponentChat([]);if(viewOpponent()){setLiveThread('');setObject('');}}
    if(state.phase!=='live'&&state.phase!=='paused'){setOpponentSnapshot();setOpponentMotions();}
    if(previous.briefing&&!state.briefing){setOpponentBrief('');setEditingOpponent(false);if(viewOpponent())chooseSide(false);}
    setOpponent(state);
  }
  const needsLiveFeed=createMemo(()=>page()==='live');
  createEffect(()=>{
    const full=needsLiveFeed();
    if(!full){setNative();setOpponentSnapshot();}
    const events=new EventSource(full?'/api/events':'/api/events?view=library');
    onCleanup(()=>events.close());
    const refreshLibrary=()=>{if(page()==='replays'&&!match())void updateRecordings();};
    events.addEventListener('state',e=>{const state:LiveState=JSON.parse(e.data);batch(()=>{liveState(state);if(state.phase!=='paused'&&state.phase!=='live')clearLivePicture();});refreshLibrary();});
    events.addEventListener('recordings',refreshLibrary);
    events.addEventListener('capture_mode',e=>{const state=JSON.parse(e.data);setCaptureEnabled(state.enabled);setWorkshop(state.workshop);setHasProfile(state.hasProfile);});
    events.addEventListener('snapshot',e=>{const {state,snapshot,motions,losses}=JSON.parse(e.data);batch(()=>{liveState(state,true);setNative(snapshot);setLiveMotions(motions);setLiveLosses(losses??[]);});});
    events.addEventListener('chat_history',e=>{
      setChat(lines=>mergeChatHistory(lines.filter(l=>l.event!=='agent_partial'),JSON.parse(e.data)));
    });events.addEventListener('chat',e=>setChat(lines=>updateChat(lines,JSON.parse(e.data),Infinity)));
    events.addEventListener('ownership',e=>setLiveOwners(JSON.parse(e.data)));
    events.addEventListener('cinematic',e=>setFilm(JSON.parse(e.data)));
    events.onopen=()=>{batch(()=>{setPlayEnabled();setOpponentEnabled();setFilm();setAutoExit();setExclusiveFullscreen();setSaveSnapshots();});playerHistory.reconnect();opponentHistory.reconnect();};
    events.addEventListener('play_mode',e=>setPlayEnabled(JSON.parse(e.data).enabled===true));
    events.addEventListener('auto_exit',e=>setAutoExit(JSON.parse(e.data).enabled===true));
    if(development)events.addEventListener('exclusive_fullscreen',e=>setExclusiveFullscreen(JSON.parse(e.data).enabled===true));
    events.addEventListener('save_snapshots',e=>setSaveSnapshots(JSON.parse(e.data).enabled===true));
    events.addEventListener('opponent_state',e=>batch(()=>opponentState(JSON.parse(e.data))));
    events.addEventListener('opponent_snapshot',e=>{const {state,snapshot,motions,losses}=JSON.parse(e.data);batch(()=>{opponentState(state,true);setOpponentSnapshot(snapshot);setOpponentMotions(motions);setOpponentLosses(losses??[]);});});
    events.addEventListener('opponent_chat_history',e=>setOpponentChat(lines=>mergeChatHistory(lines.filter(l=>l.event!=='agent_partial'),JSON.parse(e.data))));
    events.addEventListener('opponent_chat',e=>setOpponentChat(lines=>updateChat(lines,JSON.parse(e.data),Infinity)));
    events.addEventListener('opponent_ownership',e=>setOpponentOwners(JSON.parse(e.data)));
    events.addEventListener('opponent_play_mode',e=>setOpponentEnabled(JSON.parse(e.data).enabled===true));
    events.addEventListener('scenario_launch',e=>setScenarioLaunch(JSON.parse(e.data)??undefined));
    events.onerror=()=>setStreamIssue(events.readyState===EventSource.CLOSED?'Live stream closed':'Reconnecting to companion');
  });
  onMount(async()=>{
    if(page()==='replays')void updateRecordings();
    narrow.addEventListener('change',adaptLayout);
    window.addEventListener('keydown',exitFull);
    paneNode.addEventListener('wheel',onPaneWheel,{passive:false});
    if(development)void loadSettings();
    try{setLibrary(await listMatches());}catch{setNotice('Could not load local replay library.');}
  });onCleanup(()=>{disposed=true;cancelScrub();worker?.terminate();playerHistory.reset();opponentHistory.reset();map?.destroy();narrow.removeEventListener('change',adaptLayout);window.removeEventListener('keydown',exitFull);paneNode.removeEventListener('wheel',onPaneWheel);});
  function load(m:MatchFiles,group?:SavedRecording,resumeAt?:number){cancelScrub();worker?.terminate();const next=new Worker(new URL('./replay.worker.ts',import.meta.url),{type:'module'});worker=next;
    const side=group?(m.id===group.opponent?'opponent':'player'):undefined;
    const tacviewCaptures=[group?.player,group?.opponent].filter((id):id is string=>!!id);
    const acmi=m.acmi??tacviewCaptures.map(id=>library().find(entry=>entry.capture&&entry.id===id)?.acmi).find(Boolean);
    let openedAt=0;
    batch(()=>{
      setIndexed(false);setPlaying(false);setAttachingTacview(false);setFindingTacview(m.capture===true);
      // Collapsing the range would clamp the slider even when the resumed time hasn't changed.
      if(resumeAt===undefined){setSpeed(1);setStart(0);setEnd(0);}
      setSelected();setDetail();setObject('');setMarks([]);setReplayOwnership([]);setLogs([]);setReplayFrame({rows:[]});setReplayClocks({});setReplayMissions({});setReplayObjectivesMap({});setTacviewClock();setCounts([0,0]);setScenes([]);setTime(resumeAt??0);setThread('');setMatch(m);setRecordingGroup(group);setReplaySide(side??'player');map?.reset();setNotice('Opening recording…');
    });
    next.onerror=e=>{if(worker===next)setNotice('Replay worker: '+e.message);};next.onmessage=({data:d})=>{if(worker!==next)return;if(d.type==='opened'){
      batch(()=>{
        const {scene,source,start,time}=d.opening;
        openedAt=time;
        setScenes(d.scenes);setScene(scene);setReplayClocks(d.clocks);setReplayMissions(d.missions);setReplayObjectivesMap(d.objectives??{});setTacviewClock(d.tacviewClock);setCounts([d.snapshotCount,d.acmiCount]);setSource(source);setReplaySide(d.side);
        if(!d.snapshotCount&&!d.acmiCount)setMapFull(false);
        setMarks(d.marks);setReplayOwnership(d.ownership);setLogs(d.logs);setStart(Number.isFinite(start)?start:0);setTime(time);setEnd(d.end);
        setNotice([d.skipped?`Skipped ${d.skipped} unreadable rows.`:'',d.warning].filter(Boolean).join(' '));setIndexed(true);
      });
    }else if(d.type==='tacview-loaded'){
      batch(()=>{
        setFindingTacview(false);
        if(d.warning)setNotice(previous=>[previous,d.warning].filter(Boolean).join(' '));
        if(!d.acmiCount)return;
        const snapshots=counts()[0];
        setTacviewClock(d.tacviewClock);setCounts([snapshots,d.acmiCount]);
        setStart(Math.min(start(),d.start));setEnd(Math.max(end(),d.end));
        if(!snapshots){
          setSource('tacview');
          if(time()===openedAt&&!selected()&&!playing())setTime(Math.max(start(),Math.min(end(),resumeAt??d.start)));
        }
      });
    }else if(d.type==='attached-tacview'){
      const saved=group?{id:group.id,created:group.created,title:group.title,acmi:d.file,capture:true}:{...m,acmi:d.file};
      setLibrary(list=>[...list.filter(entry=>entry.id!==saved.id),saved].sort((a,b)=>b.created-a.created));
      void saveMatch(saved).catch(()=>{if(worker===next)setNotice('Tacview is open; browser storage could not retain the imported file.');});
       setTacviewClock(d.tacviewClock);setCounts([counts()[0],d.acmiCount]);setStart(Math.min(start(),d.start));setEnd(Math.max(end(),d.end));setSource('tacview');setObject('');setAttachingTacview(false);setFindingTacview(false);setNotice('');
    }else if(d.type==='attach-error'){setAttachingTacview(false);setNotice(d.message);
    }else if(d.type==='frame'&&id===d.id)setReplayFrame({...d,owners:replayOwners()});else if(d.type==='detail'&&selected()?.offset===d.offset)batch(()=>{setDetail(d.row);setOrderRecords(d.updates);});else if(d.type==='error')setNotice(d.message);};
    next.postMessage({type:'open',trace:m.trace,acmi,logs:m.logs,capture:m.capture?m.id:undefined,tacviewCaptures,resumeAt,side});
  }
  function openRecording(group:SavedRecording,capture=group.player??group.opponent,resumeAt?:number){
    if(capture&&capture!==match()?.id)load({id:capture,created:group.created,title:group.title,capture:true},group,resumeAt);
  }
  function switchRecordingSide(opposing:boolean){const group=recordingGroup(),capture=opposing?group?.opponent:group?.player;if(group&&capture)openRecording(group,capture,time());}
  async function removeReplay(entry:SavedRecording){
    if(deletingReplay())return;
    const {id,player,opponent}=entry,recorded=player||opponent;
    const detail=recorded?'This permanently deletes the recorded replay, including tactical maps from both sides if present. Sea Power’s Tacview file is kept.'
      :'This removes the imported copy from the replay library. The original files are kept.';
    if(!window.confirm(`Delete “${entry.title}”?\n\n${detail}`))return;
    setDeletingReplay(id);setNotice('');
    let message='Recording deleted.';
    try{
      if(recorded){
        const params=new URLSearchParams();
        if(player)params.set('player',player);
        if(opponent)params.set('opponent',opponent);
        const r=await fetch(`/api/matches/${id}?${params}`,{method:'DELETE'});
        if(r.ok){
          recordingsRequest++;
          setRecordings(reconcile(recordings.filter(m=>m.id!==id)));
          const sides=[player,opponent].filter((side):side is string=>!!side);
          try{await Promise.all(sides.map(deleteMatch));setLibrary(list=>list.filter(m=>!m.capture||!sides.includes(m.id)));}
          catch{message='Recording deleted. Browser storage could not be checked for imported Tacview copies.';}
        }
        else if(r.status===404)message='This replay entry is no longer available. Check the refreshed library.';
        else if(r.status===409)message=await r.text();
        else throw Error();
      }else{
        await deleteMatch(id);
        setLibrary(list=>list.filter(m=>m.id!==id));
      }
    }catch{message='Could not delete the recording.';}
    finally{
      if(recorded)await updateRecordings();
      setDeletingReplay();
      if(page()==='replays'&&!match())setNotice(message);
    }
  }
  async function importFiles(input:FileList|null){if(!input?.length)return;const fs=[...input],trace=fs.find(f=>/\.jsonl$/i.test(f.name)),acmi=fs.find(f=>/\.(acmi|zip|gz)$/i.test(f.name)),log=fs.filter(f=>/\.html?$/i.test(f.name));if(!trace&&!acmi){setNotice('Select a trace (.jsonl) or Tacview recording (.acmi, .zip, .gz).');return;}
    const m:MatchFiles={id:crypto.randomUUID(),title:(acmi??trace)!.name,trace,acmi,logs:log,created:Date.now()};load(m);try{await saveMatch(m);setLibrary(await listMatches());}catch{setNotice('Session is open; browser storage could not retain the imported files.');}fileInput.value='';}
  const [replayLocate,setReplayLocate]=createSignal<(()=>void)|undefined>();
  const canAttachReplay=()=>indexed()&&counts()[1]===0&&!attachingTacview()&&!findingTacview();
  function inspect(m?:Mark){batch(()=>{setPlaying(false);setSelected(m);setDetail();if(m)setTime(m.time);});if(m)worker?.postMessage({type:'detail',mark:m});}
  function movePlayhead(t:number){setPlaying(false);setTime(Math.max(start(),Math.min(end(),t)));}
  function cancelScrub(){if(scrubFrame)cancelAnimationFrame(scrubFrame);scrubFrame=0;scrubDelta=0;footerScrubber.reset();feedScrubber.reset();}
  function queueScrub(deltaSeconds:number){
    if(!deltaSeconds)return;
    scrubDelta+=deltaSeconds;
    if(!scrubFrame){
      scrubFrame=requestAnimationFrame(()=>{
        scrubFrame=0;const delta=scrubDelta;scrubDelta=0;
        if(delta&&playbackReady())movePlayhead(time()+delta);
      });
    }
  }
  function onFooterWheel(e:WheelEvent){
    if(!playbackReady())return;
    const result=footerScrubber.handle(e as WheelEvent&WheelLike,end()-start(),speed(),timelineInput?.clientWidth??0);
    if(!result.handled)return;
    e.preventDefault();
    queueScrub(result.deltaSeconds);
  }
  function onPaneWheel(e:WheelEvent){
    if(page()!=='replays'||!match()||!playbackReady())return;
    if(e.target instanceof Element&&e.target.closest('dialog'))return;
    if(hasHorizontalScroll(e.target,paneNode)){feedScrubber.reset();return;}
    const result=feedScrubber.handle(e as WheelEvent&WheelLike,end()-start(),speed(),timelineInput?.clientWidth??0);
    if(!result.handled)return;
    e.preventDefault();
    queueScrub(result.deltaSeconds);
  }
  function togglePlaying(){if(!playing()&&time()>=end())setTime(start());setPlaying(!playing());}
  const playbackReady=()=>indexed()&&end()>start();
  const stepLabel=(dir:string)=>`${dir} ${speed()} ${speed()===1?'second':'seconds'}`;
   const playerControl=()=><LiveToggle control="player" pressed={captureEnabled()&&playEnabled()} disabled={!captureEnabled()||streamDown()||savingPlay()} onToggle={setPlay}/>;
   const cinemaControl=()=><LiveToggle control="cinematic" pressed={captureEnabled()&&film()?.enabled} disabled={!captureEnabled()||savingFilm()||streamDown()} title={film()?.scope==='both'?'Cinematic mode follows both sides':'Cinematic mode follows the player side'} onToggle={enabled=>void filmPreference({enabled})}/>;
   const cinemaBothSidesControl=()=><LiveToggle control="bothSides" pressed={captureEnabled()&&(film()?film()!.scope==='both':undefined)} disabled={!captureEnabled()||savingFilm()||streamDown()} title='Turn off "Hide Unidentified In 3D" to follow both sides' onToggle={both=>void filmPreference({scope:both?'both':'player'})}/>;
   const snapshotsControl=()=><LiveToggle control="snapshots" pressed={captureEnabled()&&saveSnapshots()} disabled={!captureEnabled()||savingSnapshots()||streamDown()}
    title="Record side-specific tactical map for replay (~300 MB/hr per recorded side)" onToggle={snapshotPreference}/>;
   const opponentControl=()=><LiveToggle control="opponent" pressed={captureEnabled()&&opponentEnabled()} disabled={!captureEnabled()||streamDown()||opponentBusy()}
    onToggle={enabled=>{if(enabled&&!opponent().briefing){setOpponentError('');setEditingOpponent(v=>!v);}else void setOpponentPlay(enabled);}}/>;
  return <main style={{'--player-ink':sideColors.player,'--opponent-ink':sideColors.opponent}} classList={{'map-fullscreen':mapFull(),'opponent-view':activeSide()==='opponent'}}><header class="topbar bolted-panel"><strong class="app-brand"><i class="app-icon" aria-hidden="true"/><span>SEA POWER COMMANDER</span></strong>
    <nav aria-label="Workspace"><For each={pages}>{([key,label])=><button aria-current={page()===key?'page':undefined} classList={{active:page()===key}} onClick={()=>navigate(key)}>{label}</button>}</For></nav>
    <div class="topbar-actions">
      <Show when={showSetup()&&browsingScenarios()&&!chooseBeforeGame()}><button type="button" class="live-return"
        aria-label="Return to live feed" title="Return to live feed" onClick={()=>setBrowsingScenarios(false)}>Return to live feed</button></Show>
      <Show when={page()==='live'&&!showSetup()}>
      <Show when={viewSnapshot()}>{n=><div class="session-clock"><ClockButton text={liveTime(n().simulation_s)} mode={liveMode()} modes={liveModes()} onChange={changeClock}/><span>{Number(n().simulation_rate.toFixed(2))}×</span></div>}</Show>
       <span class="phase" role="status" classList={{'phase-live':!streamDown()&&live().phase==='live','phase-held':streamDown()||['paused','disconnected'].includes(live().phase)}}>{streamIssue()||(reconnecting()&&disconnected()?'Reconnecting':phaseLabel[live().phase])}</span></Show>
       <Show when={!referencePage()&&!showSetup()&&replayHasPicture()}><IconButton class="map-toggle" controls="mission-map" label="Show map" pressed={mapShown()} onClick={toggleMap}><HugeiconsIcon icon={MapIcon} aria-hidden="true"/></IconButton></Show>
        <Show when={page()==='live'&&!streamDown()&&disconnected()&&(reconnectAvailable()||reconnecting())}><button type="button" class="primary" disabled={reconnecting()} title="Connect to the running Sea Power game" onClick={()=>void reconnect()}>{reconnecting()?'Connecting…':'Connect'}</button></Show>
        <CompanionMenu autoExit={streamDown()?undefined:autoExit()} devOptions={development&&DevLaunchOption?(controls=><Show when={hasScenarioLauncher()}><DevLaunchOption enabled={streamDown()?undefined:exclusiveFullscreen()} {...controls}/></Show>):undefined} showTechnical={showTechnical()} onToggleTechnical={toggleTechnical} gameManaged={!development||workshop()!==false} onStop={props.onStop}/></div>
    <Show when={!streamDown()&&reconnectError()}><p class="companion-notice" role="alert">{reconnectError()}</p></Show>
  </header>
   <section class="desk" classList={{'chat-only':!showMap()}} style={{'--feed-width':feedWidth()===undefined?undefined:`${feedWidth()}%`}}><div class="ocean bolted-panel" id="mission-map" hidden={!showMap()}>
    <div ref={node} class="chart"/>
     <Show when={!chartError()} fallback={<p class="map-error">The map requires WebGL. Messages and replays are still available.</p>}><Show when={showMap()}>
       <div class="mapbar"><Show when={match()&&counts()[0]>0&&counts()[1]>0}><div class="map-sources" role="group" aria-label="Map source">
         <button type="button" aria-pressed={source()==='snapshot'} onClick={()=>{setObject('');setSource('snapshot');}}>Side plot</button>
         <button type="button" aria-pressed={source()==='tacview'} onClick={()=>{setObject('');setSource('tacview');}}>Tacview</button>
      </div></Show><IconButton label="Fit tracks" disabled={!mapRows().length} onClick={()=>map?.fit()}><HugeiconsIcon icon={FocusIcon} aria-hidden="true"/></IconButton>
        <IconButton label={mapFull()?'Exit fullscreen map':'Fullscreen map'} onClick={()=>setMapFull(v=>!v)}><Show when={mapFull()} fallback={<HugeiconsIcon icon={FullScreenIcon} aria-hidden="true"/>}><HugeiconsIcon icon={SquareArrowShrink01Icon} aria-hidden="true"/></Show></IconButton>
      </div>
       <SymbolKey side={activeSide()} truth={truth()} hideDestroyedAir={hideDestroyedAir()} onToggleHideDestroyedAir={toggleHideDestroyedAir} showAnnotations={showAnnotations()} onToggleShowAnnotations={toggleShowAnnotations}/>
       <Show when={selectedTrack()}>{p=><TrackCard track={p()} inspection={inspection()} inventory={inventory()} commander={commander(p())} truth={truth()} timeLabel={trackTime()} onSelect={setObject} onClose={()=>setObject('')}/>}</Show>
       <Show when={selectedWaypoint()}>{item=><WaypointCard plot={item().plot} waypoint={item().waypoint} commander={commander(item().plot)} targetPositions={targetPositions()} onSelect={setObject} onClose={()=>setObject('')}/>}</Show>
       <Show when={selectedAnnotation()}>{a=><AreaCard annotation={a()} plots={mapRows()} onSelect={setObject} onClose={()=>setObject('')}/>}</Show>
    </Show></Show>
  </div>
     <Show when={showMap()&&!mapFull()}><PaneDivider onFeedWidth={setFeedWidth}/></Show>
     <aside class="workspace-pane" ref={paneNode}>
    <Show when={page()==='live'}>
    <Show when={showSetup()} fallback={<>
     <section class="session-bar" aria-label="Game session">
          <div class="session-heading">
               <div class="mission-title"><Show when={hasScenarioLauncher()}><IconButton label="Back to scenario selection" onClick={()=>{setMapFull(false);setBrowsingScenarios(true);}}><HugeiconsIcon icon={ArrowLeft02Icon} aria-hidden="true"/></IconButton></Show><MissionTitle title={liveTitle()} briefing={liveBriefing()} objectives={liveObjectives()} reports={liveReports()} annotations={liveAnnotations()} imagesUrl={liveImagesUrl()} onSelectAnnotation={id=>{if(!mapShown())setMapShown(true);if(!showAnnotations())toggleShowAnnotations(true);setObject(id);}}/></div>
             <SideTabs opposing={viewOpponent()} onChoose={viewOpponent()||opponent().briefing||opponentSnapshot()?chooseSide:undefined}/>
          </div>
           <div class="session-controls">
               <Show when={!captureEnabled()}><p>Enable Commander in Sea Power.</p></Show>
              <div class="live-toggles" role="group" aria-label="Live controls"><Show when={hasProfile()} fallback={<button onClick={()=>navigate('commanders')}>Set up AI commanders</button>}>{playerControl()}{opponentControl()}</Show>{cinemaControl()}</div>
          </div>
           <Show when={editingOpponent()&&!opponent().briefing}><form class="opponent-controls side-opponent" onSubmit={e=>{e.preventDefault();void setOpponentPlay(true);}}>
             <label for="opposing-orders">Opposing orders (optional)</label><textarea id="opposing-orders" rows={2} maxLength={4000} value={opponentBrief()}
              placeholder="Give the opposing commander its objective and limits." onInput={e=>setOpponentBrief(e.currentTarget.value)}/>
              <div><button type="button" onClick={()=>setEditingOpponent(false)}>Cancel</button><button type="submit" class="primary" disabled={opponentBusy()||streamDown()}>Enable Opponent AI</button></div>
          </form></Show>
           <Show when={playError()||opponentError()||filmError()}><p class="inline-error" role="alert">{playError()||opponentError()||filmError()}</p></Show>
        <Show when={scenarioLaunch()?.error&&!native()}><p class="inline-error" role="alert">{scenarioLaunch()?.error}</p></Show>
       <Show when={(native()?.simulation_rate??0)>10}><p class="inline-error" role="status">{native()!.simulation_rate>(live().commandRateLimit??10)
         ?`New AI orders are held above ${live().commandRateLimit??10}×. Live observations continue.`:'Experimental compression: Sea Power uses approximate physics and orders may expire faster.'}</p></Show>
         <Show when={!disconnected()&&!streamDown()&&live().error}><p class="inline-error" role="alert">{live().error}</p></Show>
    </section>
      <Show when={viewSnapshot()&&viewing().session} keyed fallback={<div class="scroll">
        <Show when={viewOpponent()}>
          <p class="empty">{opponent().error?disconnectReason(opponent().error):'Waiting for the opposing side to attach.'}</p>
           <Show when={!streamDown()&&opponent().reconnect==='available'}><button type="button" class="primary" onClick={()=>void fetch('/api/game/reconnect?side=opponent',{method:'POST'})}>Reconnect opposing side</button></Show>
        </Show>
        <Show when={!viewOpponent()}>
       <Show when={!streamDown()} fallback={<p class="empty" role="status">The browser lost its connection to the companion. It retries automatically.</p>}>
         <Show when={disconnected()} fallback={<p class="empty">Commander feeds and messaging are available when a mission is attached.</p>}>
              <p class="empty" role="status">{live().error==='bridge_revision_mismatch'?disconnectReason(live().error):missionEnded()?'Mission ended. Start another scenario in Sea Power to reconnect.':<>{disconnectReason(live().error)} {reconnecting()?'Waiting for the game bridge.':reconnectAvailable()?'Select Connect in the header to attach to Sea Power.':live().error==='game_destroyed'?'Launch Sea Power to attach again.':live().bridgeDetected?'Waiting for a new bridge connection.':'If Sea Power is still open, restart it with the bridge enabled.'}</>}</p>
         </Show>
        </Show></Show>
      </div>}>
           {session=><LiveChat session={session} opposing={viewOpponent()} enabled={(viewOpponent()?opponentEnabled()===true&&!opponentBusy():playEnabled()===true&&!savingPlay())&&!streamDown()} lines={viewOpponent()?opponentChat():chat()} owners={viewOwners()} thread={liveThread()} onThread={setLiveThread} actorNames={liveActorNames()} timeLabel={liveTime} showTechnical={showTechnical()}/>}
     </Show>
        </>}>{development&&LiveSetup&&<LiveSetup playerControl={playerControl()} cinemaControl={cinemaControl()} cinemaBothSidesControl={cinemaBothSidesControl()} snapshotsControl={snapshotsControl()} optionError={playError()||filmError()||snapshotsError()} canLaunch={canLaunchGame()&&chooseBeforeGame()} busy={launching()||savingPlay()||savingFilm()||savingSnapshots()||playEnabled()===undefined||!film()} inGame={!chooseBeforeGame()} launch={scenarioLaunch()} feedback={launchResult()} onLaunch={(s,against)=>{setBrowsingScenarios(false);void launchGame(s,against);}}/>}</Show>
    </Show>
      <Show when={page()==='replays'&&match()}><ReplayFeed title={match()!.capture?match()!.title:replayMission()?.title??match()!.title} briefing={replayMission()} objectives={replayObjectives()} reports={replayReports()} annotations={replayAnnotations()} onSelectAnnotation={truth()?undefined:id=>{if(!mapShown())setMapShown(true);if(!showAnnotations())toggleShowAnnotations(true);setObject(id);}} marks={marks()} owners={replayOwners()} time={time()} scene={scene()} multiScene={scenes().length>1} thread={thread()} timeLabel={replayTime}
        opposing={replaySide()==='opponent'} showTechnical={showTechnical()} sideTabs={match()?.capture||match()?.trace?<SideTabs opposing={replaySide()==='opponent'} onChoose={recordingGroup()?.player&&recordingGroup()?.opponent?switchRecordingSide:undefined}/>:undefined}
      onThread={name=>{inspect();setThread(name);}} selected={selected()} detail={detail()} orderRecords={orderRecords()} onExpand={inspect}
       onBack={()=>{closeReplay();setNotice('');void updateRecordings();}} notice={notice()} logs={logs()}
       findingTacview={indexed()&&findingTacview()&&!counts()[0]} missingTacview={indexed()&&!!match()?.capture&&!counts().some(Boolean)&&!attachingTacview()&&!findingTacview()}
     onAttach={()=>tacviewInput.click()} onLocateControl={fn=>setReplayLocate(()=>fn)}/></Show>
    <Show when={page()!=='live'&&!(page()==='replays'&&match())}><div class="scroll" classList={{'reference-scroll':referencePage()}}>
   {development&&ActionCatalog&&<Show when={page()==='catalog'}><ActionCatalog/></Show>}
    <Show when={page()==='replays'&&!match()}><PageHeading title="Replay library"><button type="button" class="label-button" onClick={()=>fileInput.click()}><HugeiconsIcon icon={FileUploadIcon} aria-hidden="true"/>Import recording…</button></PageHeading>
       <Show when={recordings.length||importedLibrary().length} fallback={<p class="empty">No recordings yet. Import a trace or Tacview recording to get started.</p>}>
        <div class="replay-library bolted-panel"><div class="replay-list crt-screen">
       <For each={recordings}>{m=><ReplayEntry title={m.title} created={m.created} ended={m.ended} player={m.player} opponent={m.opponent}
         deleting={deletingReplay()===m.id} onOpen={()=>openRecording(m)} onDelete={()=>void removeReplay(m)}/>}</For>
       <For each={importedLibrary()}>{m=><ReplayEntry title={m.title} created={m.created} deleting={deletingReplay()===m.id}
         onOpen={()=>load(m)} onDelete={()=>void removeReplay(m)}/>}</For>
       </div></div></Show></Show>
      <Show when={page()==='commanders'}><CommandersPage sessions={`${live().session??''}:${opponent().session??''}`}/></Show>
    <Show when={notice()}><p class="notice" role="status">{notice()}</p></Show>
    </div></Show></aside></section>
     <Show when={page()==='replays'&&match()}><footer class="replay-footer bolted-panel" ref={el=>{el.addEventListener('wheel',onFooterWheel,{passive:false});onCleanup(()=>el.removeEventListener('wheel',onFooterWheel));}}><div class="transport">
      <div class="transport-buttons" role="group" aria-label="Playback">
        <IconButton label={stepLabel('Back')} disabled={!playbackReady()||time()<=start()} onClick={()=>movePlayhead(time()-speed())}><HugeiconsIcon icon={ArrowLeft01Icon} aria-hidden="true"/></IconButton>
        <IconButton class="playback-main" label={playing()?'Pause':'Play'} disabled={!playbackReady()} onClick={togglePlaying}><Show when={playing()} fallback={<HugeiconsIcon icon={PlayIcon} aria-hidden="true"/>}><HugeiconsIcon icon={PauseIcon} aria-hidden="true"/></Show></IconButton>
        <IconButton label={stepLabel('Forward')} disabled={!playbackReady()||time()>=end()} onClick={()=>movePlayhead(time()+speed())}><HugeiconsIcon icon={ArrowRight01Icon} aria-hidden="true"/></IconButton>
      </div>
      <select aria-label="Playback speed" title="Playback speed" value={speed()} onChange={e=>setSpeed(+e.currentTarget.value)}><For each={speeds}>{s=><option value={s} selected={s===speed()}>{s}×</option>}</For></select>
       <div class="transport-timeline"><ClockButton text={replayTime(time())} mode={replayMode()} modes={replayModes()} onChange={changeClock}/><input ref={el=>{timelineInput=el;onCleanup(()=>{if(timelineInput===el)timelineInput=undefined;});}} type="range" aria-label="Playhead" aria-valuetext={replayTime(time())}
         disabled={!playbackReady()} min={start()} max={end()} step="any" value={time()} onInput={e=>movePlayhead(+e.currentTarget.value)}/><time>{replayTime(end())}</time></div>
      <Show when={scenes().length>1}><select aria-label="Replay scene" title="Replay scene" value={scene()} onChange={e=>{inspect();setObject('');setScene(+e.currentTarget.value);}}><For each={scenes()}>{s=><option value={s} selected={s===scene()}>Scene {s}</option>}</For></select></Show>
      <ReplayMenu canLocate={!!replayLocate()} onLocate={()=>replayLocate()?.()} canAttach={canAttachReplay()} onAttach={()=>tacviewInput.click()}/>
    </div></footer></Show>
   <input hidden ref={fileInput} type="file" multiple accept=".jsonl,.acmi,.gz,.zip,.html,.htm" onChange={e=>void importFiles(e.currentTarget.files)}/>
    <input hidden ref={tacviewInput} type="file" accept=".acmi,.gz,.zip" onChange={e=>{const file=e.currentTarget.files?.[0];if(file&&!attachingTacview()){setAttachingTacview(true);setNotice('Opening Tacview…');worker?.postMessage({type:'attach-tacview',file});}e.currentTarget.value='';}}/></main>;
}
function App(){
  const [stopped,setStopped]=createSignal(false);
  return <Show when={!stopped()} fallback={<main class="companion-stopped"><h1>Companion stopped</h1><p>You can close this tab. Sea Power is left open.</p></main>}>
    <Workspace onStop={()=>setStopped(true)}/>
  </Show>;
}
render(App,document.getElementById('root')!);
