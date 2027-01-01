import {EventEmitter} from 'node:events';import {createWriteStream,readFileSync,type WriteStream} from 'node:fs';
import {finished} from 'node:stream/promises';
import {readdir,readFile,link,rm,writeFile,stat,lstat,mkdir} from 'node:fs/promises';import {dirname,join,resolve} from 'node:path';import {randomUUID} from 'node:crypto';
import {briefingPane,briefingPaneImages,readStagedBriefing,readStagedBriefingImages,readStagedBriefingImagesSync,readStagedBriefingSync,type BriefingImage} from './scenarios.ts';
import {developmentRoot} from './desktop-launch.ts';
import {receiveBridge,replayMetadataFrame,commanderPromptFrame} from './wire.ts';import type {Row} from '../shared/replay.ts';
import {updateChat,missionFeedThread,type ChatLine} from '../shared/chat.ts';
import {PendingOrders,matchIdForProfile,reconnectTrace,saveGeneratedOpening,savedGeneratedOpening} from './match-files.ts';
import {presetsFor,verticalSetting,type VerticalAction} from './vertical.ts';
import {canReturnToStation,movementScope,requireMovementScope,wireMovementScope,type FlightPattern,type FlightSpacing,type FormationStationOffset,type MovementScope} from './formation.ts';
import {canCancelRtb,canReturnToBase} from './recovery.ts';
import {storeCommand,type NativeOrder,type StoreBody} from './native-orders.ts';
import {canRadioIdentify,radioBatchLimit} from './radio.ts';
import {canCancelAction,canMarkContact,canVisualIdentify,missingTrackPointReason,reportedContactPoint,type MarkAffiliation} from './contacts.ts';
import {ContactHistory} from './contact-history.ts';
import {bundledLandDistance,CoastalShips} from './coastal-ships.ts';
import {canSetSilentRunning} from './silent-running.ts';
import {validateDoctrineUpdate,type AaSalvoSize,type Doctrine,type DoctrineUpdate} from './doctrine.ts';
import {canJam,emconReport,snorkelReport,type EmconState,type SnorkelAction} from './platform-switches.ts';
import {missingPointReason,resolvePoint,type Point,type PointRef} from './point-ref.ts';
import {isRadarRole,isSensorPowerId,radarRoleReport,sensorPowerReport,type PowerState,type RadarRole} from './sensor-power.ts';
import {isSonarModeId,sonarModeReport,type SonarMode,type SonarModeId} from './sonar-mode.ts';
import {sonobuoyModeReport,type SonobuoyMode} from './sonobuoy.ts';
import {isDecoyDeviceId,isDeviceId,isTowedDepthId,towedArrayReport,towedDecoyReport,type ArrayAction,type DecoyDeviceId,type DeviceId,type TowedArrayValue,type TowedDepthId,type TowedSearchDepth} from './towed-array.ts';
import {cancellableOnDeck,checkStandbySelection,forceRecoverableOnDeck,ownedPendingOnDeck,pendingGroupOnDeck,readyOnDeck} from './deck.ts';
import {toWireReferenceQuery,type ReferenceQuery} from './reference.ts';
import {canEvade,canOrderRefuel,type NativeRouteBody} from './native-route.ts';
import type {Ownership} from '../shared/ownership.ts';
import {commanderReportText,commanderReportTime,commanderPromptTextLimit,promptRequestId,type CommanderPromptRejection,type CommanderPromptScope} from './commander-traffic.ts';
import {taskFeedColor,theaterColor} from '../shared/commander-colors.ts';
import {replayMetadata,saveReplayMetadata,type ReplayMetadata} from './tacview-replay.ts';
import {replayContextFromSnapshot} from './replay-files.ts';
import {briefingTextBody,snapshotBriefing,snapshotObjectives,snapshotReports} from '../shared/mission-briefing.ts';

export const gamePath=()=>resolve(process.env.SEA_POWER_GAME_DIR||join(developmentRoot(),'Sea Power'));
export type LiveState={phase:'waiting'|'menu'|'selected'|'briefing'|'live'|'paused'|'disconnected';title:string;description:string;briefing:string;side?:string;session?:string;error?:string;capturedAt?:number;commandRateLimit?:number;bridgeDetected?:boolean;reconnect?:'available'|'connecting';scenarioToken?:string;scenarioStage?:string};
export const stockHash='5e9d1a19fb48fefdc1647eeab028021085dc3f34d6151591ec2c6865503a8b44';
export const betaStockHash='adc9a5677d2b3cda087e66e38050e65daed14445d2b37b533f5f9937e90f8a74';
export const supportedStockHashes=new Set([stockHash,betaStockHash]);
// Keep in sync with SeaPowerAi.PlayerBridge/SurfaceBridgePlugin.cs.
export const bridgeRevision='companion-54';

const diskReplaySettingIds=new Set(['emcon','snorkel','radar-air-search','radar-surface-search','sensor-group-other-radar','sensor-group-active-sonar','weapons']);
const isDiskTowedSetting=(s:Row)=>/^(?:sensor-(?:tow-)?|decoy-tow-)\d+$/.test(String(s.setting_id??''))&&
  (s.powered!=null||(Array.isArray(s.choices)&&(s.choices.includes('deploy')||s.choices.includes('retract'))));

/** Strip static AI-only schemas and repeated event windows before writing a 1 Hz snapshot to disk,
 * while keeping every frame self-contained for random-access replay map, inspection, and inventory reads. */
export function trimSnapshotForDisk(row:Row,newEvents:Row[],includeBriefing:boolean):Row{
  const own_units=Array.isArray(row.own_units)?row.own_units.map((u:Row)=>{
    const sw=u.surface_weapons;
    const surface_weapons=sw?{known:sw.known,entries:Array.isArray(sw.entries)?sw.entries.map((e:Row)=>({
      weapon_id:e.weapon_id,label:e.label,
      ...(e.weapon_type!==undefined?{weapon_type:e.weapon_type}:{}),
      ...(e.available_rounds!==undefined?{available_rounds:e.available_rounds}:{}),
      ...(Number.isFinite(e.reference_range_nmi)?{reference_range_nmi:e.reference_range_nmi}:{}),
    })):[]}:undefined;
    const pc=u.platform_controls;
    let platform_controls:Row|undefined;
    if(pc){
      const keptSettings:Row[]=[];
      for(const s of Array.isArray(pc.settings)?pc.settings:[]){
        if(diskReplaySettingIds.has(s.setting_id)){
          keptSettings.push({setting_id:s.setting_id,value:s.value});
        }else if(!s.covered_by_sensor_group&&isDiskTowedSetting(s)){
          keptSettings.push({setting_id:s.setting_id,value:s.value,...(s.powered!=null?{powered:s.powered}:{}),...(Array.isArray(s.choices)?{choices:s.choices}:{})});
        }
      }
      platform_controls={
        ...(pc.command_speed_knots!==undefined?{command_speed_knots:pc.command_speed_knots}:{}),
        ...(pc.activity!==undefined?{activity:pc.activity}:{}),
        ...(pc.waypoints!==undefined?{waypoints:pc.waypoints}:{}),
        ...(pc.route_from_queue===true?{route_from_queue:true}:{}),
        ...(pc.active_waypoint!==undefined?{active_waypoint:pc.active_waypoint}:{}),
        ...(keptSettings.length?{settings:keptSettings}:{}),
      };
    }
    const ts=u.tactical_state;
    let tactical_state:Row|undefined;
    if(ts){
      const {aircraft,aircraft_unchanged:_,vertical_presets:__,vertical_presets_unchanged:___,native_actions,flight_deck,...rest}=ts;
      tactical_state={
        ...rest,
        ...(Array.isArray(native_actions)&&native_actions.includes('cancel_rtb')?{native_actions:['cancel_rtb']}:{}),
        ...(Array.isArray(aircraft)?{aircraft:aircraft.map((a:Row)=>({
          name:a.name,count:a.count,
          loadouts:Array.isArray(a.loadouts)?a.loadouts.map((l:Row)=>({name:l.name,...(l.available===false?{available:false}:{})})):[],
        }))}:{}),
        ...(flight_deck?{flight_deck:{
          ...(flight_deck.deck_kind!==undefined?{deck_kind:flight_deck.deck_kind}:{}),
          ...(flight_deck.inoperable===true?{inoperable:true}:{}),
          ...(flight_deck.disabled_by_mission===true?{disabled_by_mission:true}:{}),
          ...(flight_deck.launches_disabled===true?{launches_disabled:true}:{}),
          pending_count:flight_deck.pending_count,launch_task_count:flight_deck.launch_task_count,landing_in_progress:flight_deck.landing_in_progress,
          ...(Array.isArray(flight_deck.pending_groups)&&flight_deck.pending_groups.length?{pending_groups:flight_deck.pending_groups.map((g:Row)=>({
            name:g.name,loadout_name:g.loadout_name,count:g.count,phase:g.phase,launch_allowed:g.launch_allowed,
            ground_crew:g.ground_crew,eta_s:g.eta_s,
          }))}:{}),
        }}:{}),
      };
    }
    const out:Row={actor_id:u.actor_id,kind:u.kind};
    if(u.identity!==undefined)out.identity=u.identity;
    if(u.position!==undefined)out.position=u.position;
    if(u.speed_knots!==undefined)out.speed_knots=u.speed_knots;
    if(u.maximum_speed_knots!==undefined)out.maximum_speed_knots=u.maximum_speed_knots;
    if(u.movement_owner!==undefined)out.movement_owner=u.movement_owner;
    if(u.movement_owner_reason_code==='native_air_operations_steering'||u.movement_owner_reason_code==='native_torpedo_evasion_steering')out.movement_owner_reason_code=u.movement_owner_reason_code;
    if(u.formation_control!==undefined)out.formation_control=u.formation_control;
    if(u.player_controlled===true)out.player_controlled=true;
    if(u.native_route!==undefined)out.native_route=u.native_route;
    if(u.native_route_loop===true)out.native_route_loop=true;
    if(u.waypoint_queue!==undefined)out.waypoint_queue=u.waypoint_queue;
    if(u.native_engagements!==undefined)out.native_engagements=u.native_engagements;
    if(u.native_engagements_truncated===true)out.native_engagements_truncated=true;
    if(u.electronic_warfare!==undefined)out.electronic_warfare=u.electronic_warfare;
    if(u.formation_details!==undefined)out.formation_details=u.formation_details;
    if(u.resolved_auto_engagement!==undefined)out.resolved_auto_engagement=u.resolved_auto_engagement;
    if(surface_weapons!==undefined)out.surface_weapons=surface_weapons;
    if(platform_controls!==undefined)out.platform_controls=platform_controls;
    if(tactical_state!==undefined)out.tactical_state=tactical_state;
    return out;
  }):row.own_units;
  const out:Row={
    ...(row.schema_version!==undefined?{schema_version:row.schema_version}:{}),
    ...(row.session_id!==undefined?{session_id:row.session_id}:{}),
    ...(row.execution_profile_id!==undefined?{execution_profile_id:row.execution_profile_id}:{}),
    ...(row.scene_generation!==undefined?{scene_generation:row.scene_generation}:{}),
    ...(row.objective_generation!==undefined?{objective_generation:row.objective_generation}:{}),
    snapshot_sequence:row.snapshot_sequence,simulation_s:row.simulation_s,simulation_rate:row.simulation_rate,
    ...(row.lane!==undefined?{lane:row.lane}:{}),
    ...(row.mission_clock!==undefined?{mission_clock:row.mission_clock}:{}),
    own_units,contacts:row.contacts,
    ...(row.own_weapons_in_flight!==undefined?{own_weapons_in_flight:row.own_weapons_in_flight}:{}),
    battlefield_events:newEvents,
    ...(row.battlefield_events_degraded===true?{battlefield_events_degraded:true}:{}),
    ...(row.player_objectives!==undefined?{player_objectives:row.player_objectives}:{}),
    ...(includeBriefing&&row.mission_briefing!==undefined?{mission_briefing:row.mission_briefing}:{}),
    ...(row.mission_areas!==undefined?{mission_areas:row.mission_areas}:{}),
    ...(row.map_annotations!==undefined?{map_annotations:row.map_annotations}:{}),
    ...(row.mission_reports!==undefined?{mission_reports:row.mission_reports}:{}),
  };
  return out;
}
// Sea Power publishes valid player units at t=0 while the pre-play briefing is still on screen.
// Once the native clock has advanced, a subsequent pause is an ordinary live pause.
export function missionStarted(row:Row,previous:Row|undefined){return row.simulation_s>0 ||
  (!!previous && previous.session_id===row.session_id && previous.scene_generation===row.scene_generation);}

const previewPhase=(stage:string)=>stage==='briefing'||stage==='briefing-ready'?'briefing':stage==='selected'?'selected':'menu';
const discoveryError='Companion discovery unavailable';
export const simulationPausedMessage='Simulation is paused; orders cannot be applied until time resumes';

export class LiveSession extends EventEmitter{
  // The private Skynet lab has no human pre-play briefing. It waits for both
  // sides to take control at time zero before advancing the shared clock.
  attachDuringBriefing=false;
  state:LiveState={phase:'waiting',title:'',description:'',briefing:''};briefingImages:BriefingImage[]=[];snapshot:Row|undefined;profile:Row|undefined;
  readonly contactHistory=new ContactHistory();
  private game:string;private root:string;private data:string;private timer?:NodeJS.Timeout;private scanning?:Promise<boolean>;private ended=false;private directory='';private preview='';private previewFile='';private nonce='';private offerAt=0;
  private availableTicket='';
  private readonly playerDirectory?:()=>string;
  private scenarioTitle='';
  private wire?:Awaited<ReturnType<typeof receiveBridge>>;private trace?:WriteStream;private traceGap=0;
  private traceHasRawSnapshots=false;private traceContextSig='';private traceContextBriefingSig='';private traceContextObjectivesSig='';private traceLatestTime?:number;private traceContextTime?:number;
  private wireSceneKey='';private lastBattlefieldEventSeq=0;private recentBattlefieldEvents:Row[]=[];
  private pendingDiskEvents:Row[]=[];private traceSeededDiskEvents=false;
  private readonly lastUnitAircraft=new Map<string,Row[]>();private readonly lastUnitVerticalPresets=new Map<string,Row[]>();private lastMapAnnotations?:Row;
  private recordedBriefingScene?:number;
  private recordedBriefingKey?:string;
  private bulletinKey='';
  private seenBulletinReports=new Set<string>();
  private lastBulletinObjectives=new Map<string,string>();
  private bulletinObjectivesKnown=false;
  private lastBulletinBriefing?:string;
  private lastRawBriefingSig='';
  private lastRawObjectivesSig='';
  private lastRawReports:Row[]=[];
  private readonly traceWriters=new Map<WriteStream,string>();
  private readonly replayWrites=new Map<string,Promise<void>>();
  private pendingReplay?:ReplayMetadata;
  private missionId?:string;
  private recordingSession?:string;
  private recordingUnloaded=false;
  private offerPath?:string;
  private invalidationReason?:string;
  private readonly referencePending=new Map<string,(card?:Row)=>void>();
  private readonly referenceCache=new Map<string,Row>();
  private readonly referenceInFlight=new Map<string,Promise<Row|undefined>>();
  private fastReferenceInFlight=0;
  private terrainTail=Promise.resolve();
  private terrainQueued=0;
  chat:ChatLine[]=[];
  owners:Ownership={};
  sessionOpeningSimS?:number;
  private enabled=false;
  private promptScope?:CommanderPromptScope;
  private promptInFlight?:LiveSession['wire'];
  onCommanderPrompt?: (text:string,id:string,current:()=>boolean)=>Promise<CommanderPromptRejection|undefined>;
  private autoExit=false;
  private delegateAllAtStart=true;
  get autoExitOnCompletion(){return this.autoExit;}
  set autoExitOnCompletion(enabled:boolean){
    if(this.opposing||this.autoExit===enabled)return;
    this.autoExit=enabled;this.syncPlayerMode();this.emit('auto_exit');
  }
  get startAllUnits(){return this.delegateAllAtStart;}
  set startAllUnits(enabled:boolean){
    if(this.opposing||this.delegateAllAtStart===enabled)return;
    this.delegateAllAtStart=enabled;this.syncPlayerMode();this.emit('start_all_units');
  }
  private syncPlayerMode(){if(this.wire?.authenticated){
    try{this.wire.sendPlayerMode(this.enabled,this.autoExit,this.delegateAllAtStart);}catch{this.drop();this.disconnected('disconnected');}
  }}
  private opponentBrief='';
  private opponentStarted=false;
  private opponentLaunch?:string;
  get opposing(){return this.playerDirectory!==undefined;}
  // The menu restores the saved switch after a mission; explicit launch tickets stay per mission.
  nextOpponentEnabled=()=>false;
  restoreOpponentPreference(enabled:boolean){
    if(!this.opponentLaunch&&this.playEnabled!==enabled)this.configureOpponent(enabled,'');
  }
  clearPendingOpening(){
    if(this.opposing&&!this.opponentStarted&&!this.opponentLaunch){this.opponentBrief='';this.setState({briefing:''});}
  }
  setPreparedOpening(brief:string){
    if(this.opposing&&!this.opponentStarted&&!this.opponentLaunch&&!this.opponentBrief){
      this.opponentBrief=brief;this.setState({briefing:brief});
    }
  }
  applyGeneratedOpening(session:string,brief:string){
    const opening=brief.trim();
    if(!this.opposing||!opening||opening.length>4000||this.state.session!==session||this.opponentBrief||
      !this.snapshot||this.recordingUnloaded||this.snapshot.mission_reports?.length)return false;
    saveGeneratedOpening(join(this.data,'matches'),session,opening);
    this.publishOpening(opening,this.snapshot);
    return true;
  }
  private publishOpening(briefing:string,row:Row){
    this.opponentBrief=briefing;this.setState({briefing});
    this.record({event:'companion_briefing',briefing,scene_generation:row.scene_generation,simulation_s:row.simulation_s},true);
  }
  private clearOpponent(){this.opponentBrief='';this.opponentStarted=false;this.opponentLaunch=undefined;this.playEnabled=this.nextOpponentEnabled();}
  missionUnloaded(){
    if(this.opposing){this.clearOpponent();this.setState({briefing:''});}
    if(this.recordingSession){this.recordingUnloaded=true;if(!this.state.session)this.finishRecording();}
  }
  armOpponentLaunch(token:string,brief:string){
    if(this.opponentStarted||!this.configureOpponent(true,brief))return false;
    this.opponentLaunch=token;return true;
  }
  cancelOpponentLaunch(token:string){
    if(this.opponentLaunch!==token)return;
    this.drop();this.clearOpponent();this.disconnected('scenario_launch_cancelled',{briefing:''});
  }
  private canOffer(){return !this.opposing||(this.playEnabled||this.opponentStarted||this.observeOpponent())&&(!this.opponentLaunch||
    this.state.scenarioToken===this.opponentLaunch&&this.state.scenarioStage!=='launch-failed');}
  acceptsOpponent(enabled:boolean,brief:string){
    const opening=brief.trim();return this.opposing&&opening.length<=4000&&!(enabled&&opening&&(this.opponentStarted||this.opponentLaunch)&&this.opponentBrief!==opening);
  }
  configureOpponent(enabled:boolean,brief:string){
    if(!this.acceptsOpponent(enabled,brief))return false;
    const opening=brief.trim();
    if(enabled){if(opening)this.opponentBrief=opening;this.setState({briefing:this.opponentBrief});}
    else if(!this.opponentStarted&&!this.observeOpponent()){this.drop();this.clearOpponent();this.setState({briefing:''});}
    this.playEnabled=enabled;return true;
  }
  private playRevision=0;
  private enabledAfterEventSeq=0;
  get playEnabled(){return this.enabled;}
  set playEnabled(enabled:boolean){
    if(enabled===this.enabled)return;
    if(enabled)this.enabledAfterEventSeq=this.lastBattlefieldEventSeq;
    this.enabled=enabled;this.playRevision++;this.promptScope=undefined;
    this.syncPlayerMode();this.emit('play_mode');this.syncCommanderPrompt();
  }
  get playEpoch(){return this.playRevision;}
  // An opening brief can still be in progress while this link receives combat events.
  // Leave the initial event history alone on reattach or for time spent switched off.
  get openingWarningsAfter(){return this.sessionOpeningSimS===undefined?undefined:this.enabledAfterEventSeq;}
  get presentationDirectory(){return this.directory;}
  get previewPath(){return this.previewFile;}
  get stagedMissionPath(){return this.directory?join(this.opposing?dirname(this.directory):this.directory,'mission.ini'):undefined;}
  get currentMissionId(){return this.profile&&this.snapshot&&!this.recordingUnloaded?this.missionId:undefined;}
  isRecording(id:string){return this.recordingSession===id||this.state.session===id||this.replayWrites.has(id)||[...this.traceWriters.values()].includes(id);}
  get commandRateLimit(){return this.state.commandRateLimit??10;}
  get compressionHeld(){return (this.snapshot?.simulation_rate??0)>this.commandRateLimit;}
  private journal?:PendingOrders;
  pendingRecovery:Row[]=[];
  private outstanding=new Map<string,{resolve:(r:Row)=>void;order:Row}>();
  private commandWaiters=new Set<(fromPermit?:boolean)=>void>();
  private pendingCommandWakes=0;
  private feedEpoch=randomUUID();
  private feedSequence=0;
  // Suppress a second send while observations still show the old queue state.
  // These records track issued commands, never ownership of a deck task.
  private deckRequests=new Map<string,{actor:string;id:string;settingId:'launch-prepared-aircraft'|'cancel-launch'|'force-recover-launch';commandId:string;sessionId:string}>();
  private timedOutAtSeq=new Map<string,number>();
  receiptTimeoutMs=15000;
  private static deckActionEligible(unit:Row|undefined,settingId:'launch-prepared-aircraft'|'cancel-launch'|'force-recover-launch',target:unknown):boolean{
    if(!unit||typeof target!=='string')return false;
    if(settingId==='launch-prepared-aircraft')return readyOnDeck(unit,target);
    if(settingId==='cancel-launch')return cancellableOnDeck(unit,target);
    return forceRecoverableOnDeck(unit,target);
  }
  private reconcileDeckOrders(row:Row){
    for(const [key,req] of this.deckRequests){
      if(this.outstanding.has(req.commandId))continue;
      const unit=row.own_units.find((u:Row)=>u.actor_id===req.actor);
      const timedOutAt=this.timedOutAtSeq.get(req.commandId);
      const freshAfterTimeout=timedOutAt!==undefined&&row.snapshot_sequence>timedOutAt;
      if(req.sessionId!==row.session_id||freshAfterTimeout||!LiveSession.deckActionEligible(unit,req.settingId,req.id))
        this.deckRequests.delete(key);
    }
    if(!this.pendingRecovery.length)return;
    const keep:Row[]=[];
    for(const order of this.pendingRecovery){
      const setting=order.setting_id;
      if(setting!=='launch-prepared-aircraft'&&setting!=='cancel-launch'&&setting!=='force-recover-launch'){keep.push(order);continue;}
      const target=setting==='force-recover-launch'?order.target_actor_id:order.setting_value;
      const unit=row.own_units.find((u:Row)=>u.actor_id===order.actor_id);
      const timedOutAt=typeof order.command_id==='string'?this.timedOutAtSeq.get(order.command_id):undefined;
      const freshAfterDisconnect=order.outcome==='unknown_after_disconnect'||order.session_id!==row.session_id;
      const freshAfterTimeout=timedOutAt!==undefined&&row.snapshot_sequence>timedOutAt;
      const noLongerEligible=!LiveSession.deckActionEligible(unit,setting,target);
      if(freshAfterDisconnect||freshAfterTimeout||noLongerEligible){
        if(typeof order.command_id==='string'){this.journal?.settle(order.command_id);this.timedOutAtSeq.delete(order.command_id);}
      }else keep.push(order);
    }
    this.pendingRecovery=keep;
  }
  movementCredit(){return this.outstanding.size<4;}
  async waitForCommandCredit(remainingMs:number,signal?:AbortSignal):Promise<()=>void>{
    if(signal?.aborted)throw Error('AI Commander is off or changing mode');
    if(remainingMs<=0)throw Error('Native command queue busy');
    if(this.movementCredit())return ()=>{};
    if(this.commandWaiters.size>=32)throw Error('Native command queue busy');
    let held=false;
    await new Promise<void>((ok,fail)=>{
      const cleanup=()=>{clearTimeout(timeout);signal?.removeEventListener('abort',onAbort);this.commandWaiters.delete(wake);};
      const wake=(fromPermit=false)=>{cleanup();held=fromPermit;ok();};
      const onAbort=()=>{cleanup();fail(Error('AI Commander is off or changing mode'));};
      const timeout=setTimeout(()=>{cleanup();fail(Error('Native command queue busy'));},remainingMs);
      signal?.addEventListener('abort',onAbort,{once:true});
      this.commandWaiters.add(wake);
    });
    return ()=>{
      if(!held)return;
      held=false;
      if(this.pendingCommandWakes>0)this.pendingCommandWakes--;
      this.wakeCommandWaiters();
    };
  }
  private wakeCommandWaiters(){
    while(this.outstanding.size+this.pendingCommandWakes<4&&this.commandWaiters.size){
      const wake=this.commandWaiters.values().next().value;
      if(!wake)break;
      this.pendingCommandWakes++;
      wake(true);
    }
  }
  private wakeAllCommandWaiters(){this.pendingCommandWakes=0;for(const wake of [...this.commandWaiters])wake(false);}
  unconfirmedOrders(){return [...this.pendingRecovery,...Array.from(this.outstanding.values(),entry=>entry.order)];}
  issueNativeOrder(session:string,order:NativeOrder,thread:string,linkId:string){
    if(!this.snapshot)throw Error('No current game observation');
    return this.issueMovement(session,order.actor_id,thread,linkId,randomUUID(),storeCommand(this.snapshot,order));
  }
  radioIdentify(session:string,actor:string,tracks:string[],thread:string,linkId:string){
    return this.issueMovement(session,actor,thread,linkId,randomUUID(),{kind:6,track_ids:tracks});
  }
  markContact(session:string,actor:string,track:string,affiliation:MarkAffiliation,thread:string,linkId:string){
    return this.issueMovement(session,actor,thread,linkId,randomUUID(),{kind:7,setting_id:'mark-contact',track_id:track,setting_value:affiliation});
  }
  visualIdentify(session:string,actor:string,track:string,thread:string,linkId:string){
    return this.issueMovement(session,actor,thread,linkId,randomUUID(),{kind:7,setting_id:'visual-identify',track_id:track,setting_value:'start'});
  }
  jamPoint(session:string,actor:string,destination:PointRef,thread:string,linkId:string){
    const fixed=this.snapshot&&resolvePoint(this.snapshot,destination);
    if(!fixed)throw Error(this.snapshot?missingPointReason(this.snapshot,destination,'jam'):'Jam point requires valid coordinates or a current published point');
    return this.issueMovement(session,actor,thread,linkId,randomUUID(),{kind:7,setting_id:'jam-point',setting_value:'start',waypoints:[fixed]});
  }
  jamTrack(session:string,actor:string,track:string,thread:string,linkId:string){
    return this.issueMovement(session,actor,thread,linkId,randomUUID(),{kind:7,setting_id:'jam-track',track_id:track,setting_value:'start'});
  }
  cancelAction(session:string,actor:string,action:'visual_identify'|'jam',thread:string,linkId:string){
    return this.issueMovement(session,actor,thread,linkId,randomUUID(),{kind:7,setting_id:'cancel-action',setting_value:action});
  }
  setUnitSpeed(session:string,actor:string,knots:number,thread:string,linkId:string,scope?:MovementScope){
    const unit=this.snapshot?.own_units.find((u:Row)=>u.actor_id===actor);
    const effective=scope??(unit?movementScope(unit)??undefined:undefined);
    return this.issueMovement(session,actor,thread,linkId,randomUUID(),{kind:2,speed_knots:knots,...wireMovementScope(effective)});
  }
  setVerticalPreset(session:string,actor:string,action:VerticalAction,preset:string,thread:string,linkId:string){
    return this.issueMovement(session,actor,thread,linkId,randomUUID(),{kind:7,setting_id:verticalSetting[action],setting_value:preset});
  }
  setSilentRunning(session:string,actor:string,state:'on'|'off',thread:string,linkId:string){
    return this.issueMovement(session,actor,thread,linkId,randomUUID(),{kind:7,setting_id:'silent-running',setting_value:state});
  }
  setDoctrine(session:string,actor:string,value:Doctrine|DoctrineUpdate,thread:string,linkId:string){
    const update:DoctrineUpdate=typeof value==='string'?{value}:value;
    return this.issueMovement(session,actor,thread,linkId,randomUUID(),{kind:7,setting_id:'set-doctrine',setting_value:update.value??'update',
      ...(update.sprint_and_drift!==undefined?{sprint_and_drift:update.sprint_and_drift}:{}),
      ...(update.allow_alignment!==undefined?{allow_alignment:update.allow_alignment}:{}),
      ...(update.aa_salvo_size!==undefined?{aa_salvo_size:update.aa_salvo_size}:{}),
      ...(update.fighters_engage_ashm!==undefined?{fighters_engage_ashm:update.fighters_engage_ashm}:{})});
  }
  setEmcon(session:string,actor:string,state:EmconState,thread:string,linkId:string){
    return this.issueMovement(session,actor,thread,linkId,randomUUID(),{kind:7,setting_id:'emcon',setting_value:state});
  }
  setSnorkel(session:string,actor:string,state:SnorkelAction,thread:string,linkId:string){
    return this.issueMovement(session,actor,thread,linkId,randomUUID(),{kind:7,setting_id:'snorkel',setting_value:state});
  }
  setSensorPower(session:string,actor:string,settingId:string,state:PowerState,thread:string,linkId:string){
    if(!isSensorPowerId(settingId))throw Error('Not a sensor power setting ID');
    return this.issueMovement(session,actor,thread,linkId,randomUUID(),{kind:7,setting_id:settingId,setting_value:state});
  }
  setRadarRole(session:string,actor:string,role:RadarRole,state:PowerState,thread:string,linkId:string){
    return this.issueMovement(session,actor,thread,linkId,randomUUID(),{kind:7,setting_id:role,setting_value:state});
  }
  setSonarMode(session:string,actor:string,id:string,mode:SonarMode,thread:string,linkId:string){
    if(!isSonarModeId(id))throw Error('Not a sonar mode setting ID');
    return this.issueMovement(session,actor,thread,linkId,randomUUID(),{kind:7,setting_id:id,setting_value:mode});
  }
  setTowedArray(session:string,actor:string,id:string,state:ArrayAction|undefined,searchDepth:TowedSearchDepth|undefined,thread:string,linkId:string){
    if(!isDeviceId(id))throw Error('Not an individual sensor device ID');
    if(state==='deploy'&&searchDepth)return this.issueMovement(session,actor,thread,linkId,randomUUID(),{kind:7,setting_id:id,setting_value:`deploy_${searchDepth}`});
    if(state)return this.issueMovement(session,actor,thread,linkId,randomUUID(),{kind:7,setting_id:id,setting_value:state});
    if(searchDepth)return this.issueMovement(session,actor,thread,linkId,randomUUID(),{kind:7,setting_id:`depth-${id}` as TowedDepthId,setting_value:searchDepth});
    throw Error('Provide state or search_depth for set_towed_array');
  }
  setTowedDecoy(session:string,actor:string,id:string,state:ArrayAction,thread:string,linkId:string){
    if(!isDecoyDeviceId(id))throw Error('Not a towed decoy device ID');
    return this.issueMovement(session,actor,thread,linkId,randomUUID(),{kind:7,setting_id:id,setting_value:state});
  }
  controlWireTorpedo(session:string,actor:string,opts:{shot_id:string;wire_depth_ft?:number;wire_speed_index?:number;cut_wire?:boolean},thread:string,linkId:string){
    return this.issueMovement(session,actor,thread,linkId,randomUUID(),{kind:7,setting_id:'control-wire-torpedo',setting_value:'start',shot_id:opts.shot_id,
      ...(opts.wire_depth_ft!==undefined?{wire_depth_ft:opts.wire_depth_ft}:{}),
      ...(opts.wire_speed_index!==undefined?{wire_speed_index:opts.wire_speed_index}:{}),
      ...(opts.cut_wire===true?{cut_wire:true}:{})});
  }
  returnToStation(session:string,actor:string,thread:string,linkId:string){
    return this.issueMovement(session,actor,thread,linkId,randomUUID(),{kind:7,setting_id:'return-to-station',setting_value:'start'});
  }
  returnToBase(session:string,actor:string,thread:string,linkId:string,baseActorId?:string,speed?:'cruise'){
    return this.issueMovement(session,actor,thread,linkId,randomUUID(),{kind:7,setting_id:'return-to-base',setting_value:speed==='cruise'?'cruise':'start',...(baseActorId?{target_actor_id:baseActorId}:{})});
  }
  cancelRtb(session:string,actor:string,thread:string,linkId:string){
    return this.issueMovement(session,actor,thread,linkId,randomUUID(),{kind:7,setting_id:'cancel-rtb',setting_value:'start'});
  }
  launchAircraft(session:string,actor:string,aircraftId:string,loadoutId:string,count:number,thread:string,linkId:string,hold=false){
    return this.issueMovement(session,actor,thread,linkId,randomUUID(),{kind:7,setting_id:'launch-aircraft',setting_value:hold?'hold':'start',aircraft_id:aircraftId,loadout_id:loadoutId,aircraft_count:count});
  }
  setSonobuoyMode(session:string,actor:string,mode:SonobuoyMode,thread:string,linkId:string){
    return this.issueMovement(session,actor,thread,linkId,randomUUID(),{kind:7,setting_id:'sonobuoy-mode',setting_value:mode});
  }
  launchPreparedAircraft(session:string,actor:string,launchId:string,thread:string,linkId:string){
    return this.issueMovement(session,actor,thread,linkId,randomUUID(),{kind:7,setting_id:'launch-prepared-aircraft',setting_value:launchId});
  }
  cancelPendingLaunch(session:string,actor:string,launchId:string,thread:string,linkId:string){
    return this.issueMovement(session,actor,thread,linkId,randomUUID(),{kind:7,setting_id:'cancel-launch',setting_value:launchId});
  }
  forceRecoverLaunch(session:string,deck:string,aircraft:string,thread:string,linkId:string){
    return this.issueMovement(session,deck,thread,linkId,randomUUID(),{kind:7,setting_id:'force-recover-launch',setting_value:'start',target_actor_id:aircraft});
  }
  async issueMovement(session:string,actor:string,thread:string,linkId:string,id:string,
    body:NativeRouteBody|StoreBody|{kind:6;track_ids:string[]}|{kind:2;speed_knots:number;movement_scope?:1}|{kind:3;target_task_id:string}|
    {kind:7;setting_id:'launch-aircraft';setting_value:'start'|'hold';aircraft_id:string;loadout_id:string;aircraft_count:number}|
    {kind:7;setting_id:'silent-running';setting_value:'on'|'off'}|
    {kind:7;setting_id:'evade';setting_value:'start'|'stop'}|
    {kind:7;setting_id:'set-doctrine';setting_value:Doctrine|'update';sprint_and_drift?:boolean;allow_alignment?:boolean;aa_salvo_size?:AaSalvoSize;fighters_engage_ashm?:boolean}|
    {kind:7;setting_id:'mark-contact';track_id:string;setting_value:MarkAffiliation}|
    {kind:7;setting_id:'visual-identify';track_id:string;setting_value:'start'}|
    {kind:7;setting_id:'jam-point';setting_value:'start';waypoints:[Point]}|
    {kind:7;setting_id:'jam-track';track_id:string;setting_value:'start'}|
    {kind:7;setting_id:'cancel-action';setting_value:'visual_identify'|'jam'}|
    {kind:7;setting_id:'emcon';setting_value:EmconState}|
    {kind:7;setting_id:'snorkel';setting_value:SnorkelAction}|
    {kind:7;setting_id:`sensor-${string}`|RadarRole;setting_value:PowerState}|
     {kind:7;setting_id:SonarModeId;setting_value:SonarMode}|
     {kind:7;setting_id:'sonobuoy-mode';setting_value:SonobuoyMode}|
    {kind:7;setting_id:DeviceId;setting_value:TowedArrayValue}|
    {kind:7;setting_id:TowedDepthId;setting_value:TowedSearchDepth}|
    {kind:7;setting_id:DecoyDeviceId;setting_value:ArrayAction}|
    {kind:7;setting_id:'control-wire-torpedo';setting_value:'start';shot_id:string;wire_depth_ft?:number;wire_speed_index?:number;cut_wire?:true}|
    {kind:7;setting_id:'cease-fire';setting_value:'start'}|{kind:7;setting_id:'formation-cease-fire';setting_value:'start';formation_roster:string[]}|
    {kind:7;setting_id:'height-preset'|'depth-preset'|'launch-prepared-aircraft'|'cancel-launch';setting_value:string}|{kind:7;setting_id:'return-to-station'|'cancel-rtb';setting_value:'start'}|
    {kind:7;setting_id:'return-to-base';setting_value:'start'|'cruise';target_actor_id?:string}|
    {kind:7;setting_id:'formation-mode'|'detach-formation'|'disband-formation';setting_value:string;formation_roster:string[]}|
    {kind:7;setting_id:'formation-station';setting_value:'start';formation_roster:string[];formation_station:FormationStationOffset}|
    {kind:7;setting_id:'formation-reform';setting_value:'start';formation_roster:string[];formation_pattern?:FlightPattern;formation_spacing?:FlightSpacing}|
    {kind:7;setting_id:'join-formation'|'merge-formation';setting_value:'start';formation_roster?:string[];target_formation_roster:string[];target_actor_id:string}|
    {kind:7;setting_id:'refuel-aircraft'|'force-recover-launch';setting_value:'start';target_actor_id:string}):Promise<Row>{
    const row=this.snapshot,unit=row?.own_units.find((u:Row)=>u.actor_id===actor);
    if(this.ended||!this.playEnabled||!this.wire||!row||this.state.session!==session||linkId!==row.session_id)throw Error('Live command session is not ready; read a fresh report');
    if(row.simulation_rate<=0)throw Error(simulationPausedMessage);
    if(Date.now()-(this.state.capturedAt??0)>10000)throw Error('Live command session is not ready; read a fresh report');
    if(this.compressionHeld)throw Error(`New AI orders are held above ${this.commandRateLimit}× time compression`);
    if(!unit)throw Error('Unit not currently owned');
    if(body.kind===2&&(unit.speed?.availability!==2||!Number.isFinite(body.speed_knots)))throw Error('Speed control unavailable for this unit');
    if(body.kind===1){
      if(body.target_task_id){
        if(!unit.owned_tasks?.some((t:Row)=>t.task_id===body.target_task_id&&t.kind===1))throw Error('Native route no longer present');
      }else if(unit.navigation?.availability!==2||!(unit.maximum_waypoints>=1))throw Error('Waypoint unavailable for this unit');
    }
    if(body.kind===2||body.kind===1&&body.route_legs.length)requireMovementScope(unit,body.movement_scope===1?'formation':'unit');
    if(body.kind===6){
      if(!canRadioIdentify(unit))throw Error('Radio identification unavailable for this caller');
      const tracks=body.track_ids;
      if(!tracks.length||tracks.length>radioBatchLimit||new Set(tracks).size!==tracks.length)throw Error('Provide one to eight distinct track IDs');
      if(!tracks.every(id=>row.contacts.some((c:Row)=>c.track_id===id)))throw Error('Radio request requires current player-side tracks');
    }
    let deckKey:string|undefined,deckRequest:{actor:string;id:string;settingId:'launch-prepared-aircraft'|'cancel-launch'|'force-recover-launch';commandId:string;sessionId:string}|undefined;
    if(body.kind===7){
      if(body.setting_id==='silent-running'){
        if(!canSetSilentRunning(unit))throw Error('Silent running unavailable for this unit');
      }else if(body.setting_id==='evade'){
        if(!canEvade(unit))throw Error('Torpedo evasion unavailable for this unit');
      }else if(body.setting_id==='mark-contact'){
        if(!canMarkContact(unit))throw Error('Contact marking unavailable for this unit');
        if(!row.contacts.some((c:Row)=>c.track_id===body.track_id))throw Error('Contact mark requires a current player-side track');
      }else if(body.setting_id==='visual-identify'){
        if(!canVisualIdentify(unit))throw Error('Visual identification unavailable for this unit');
        if(!reportedContactPoint(row.contacts.find((c:Row)=>c.track_id===body.track_id)))throw Error(missingTrackPointReason(row,body.track_id,'visual_identify'));
      }else if(body.setting_id==='jam-point'){
        if(!canJam(unit))throw Error('Point jamming unavailable for this unit');
      }else if(body.setting_id==='jam-track'){
        if(!canJam(unit))throw Error('Offensive jamming unavailable for this unit');
        if(!reportedContactPoint(row.contacts.find((c:Row)=>c.track_id===body.track_id)))throw Error(missingTrackPointReason(row,body.track_id,'jam'));
      }else if(body.setting_id==='cancel-action'){
        if(!canCancelAction(unit))throw Error('No cancellable platform action advertised for this unit');
      }else if(body.setting_id==='set-doctrine'){
        validateDoctrineUpdate(unit,{
          ...(body.setting_value!=='update'?{value:body.setting_value}:{}),
          ...(body.sprint_and_drift!==undefined?{sprint_and_drift:body.sprint_and_drift}:{}),
          ...(body.allow_alignment!==undefined?{allow_alignment:body.allow_alignment}:{}),
          ...(body.aa_salvo_size!==undefined?{aa_salvo_size:body.aa_salvo_size}:{}),
          ...(body.fighters_engage_ashm!==undefined?{fighters_engage_ashm:body.fighters_engage_ashm}:{}),
        });
      }else if(body.setting_id==='cease-fire'||body.setting_id==='formation-cease-fire'){
        const op=body.setting_id==='cease-fire'?'cease_fire':'formation_cease_fire';
        if(!unit.tactical_state?.native_actions?.includes(op))throw Error('Cease Fire is not currently advertised for this scope');
        if(body.setting_id==='formation-cease-fire'&&(unit.formation_control!==2||!body.formation_roster.includes(actor)))throw Error('Formation Cease Fire requires the current leader and roster');
      }else if(body.setting_id==='emcon'){
        if(!emconReport(unit).emcon_choices.includes(body.setting_value))throw Error('EMCON choice unavailable for this unit');
      }else if(body.setting_id==='snorkel'){
        if(!snorkelReport(unit).snorkel_choices?.includes(body.setting_value))throw Error('Snorkel choice unavailable for this unit');
      }else if(isSonarModeId(body.setting_id)){
        if(!sonarModeReport(unit).sonar_modes?.[body.setting_id]?.choices.some(v=>v===body.setting_value))throw Error('Sonar mode choice unavailable for this unit');
      }else if(body.setting_id==='sonobuoy-mode'){
        if(!sonobuoyModeReport(unit).sonobuoy_mode_choices.includes(body.setting_value))throw Error('Sonobuoy mode unavailable for this unit');
      }else if(isTowedDepthId(body.setting_id)){
        const deviceId=body.setting_id.slice(6);
        if(!towedArrayReport(unit).towed_arrays?.[deviceId]?.search_depth_choices?.includes(body.setting_value))throw Error('Towed sonar search depth unavailable for this unit');
      }else if(body.setting_id.startsWith('sensor-')){
        if(body.setting_value==='deploy'||body.setting_value==='retract'){
          if(!towedArrayReport(unit).towed_arrays?.[body.setting_id]?.choices.includes(body.setting_value))throw Error('Towed array choice unavailable for this unit');
        }else if(body.setting_value==='deploy_above_layer'||body.setting_value==='deploy_below_layer'){
          const entry=towedArrayReport(unit).towed_arrays?.[body.setting_id];
          const depth=body.setting_value==='deploy_below_layer'?'below_layer':'above_layer';
          if(!entry?.choices.includes('deploy')||!entry.search_depth_choices?.includes(depth))throw Error('Towed array deploy/search depth choice unavailable for this unit');
        }else if(!sensorPowerReport(unit).sensor_power?.[body.setting_id]?.choices.includes(body.setting_value as PowerState))throw Error('Sensor power choice unavailable for this unit');
      }else if(isDecoyDeviceId(body.setting_id)){
        if(!towedDecoyReport(unit).towed_decoys?.[body.setting_id]?.choices.includes(body.setting_value))throw Error('Towed decoy choice unavailable for this unit');
      }else if(body.setting_id==='control-wire-torpedo'){
        const torp=(row.own_weapons_in_flight??[]).find((w:Row)=>w.shot_id===body.shot_id&&w.launcher_id===actor);
        if(!torp||torp.on_wire!==true)throw Error('No active on-wire torpedo matching shot_id for this unit');
        if(body.wire_depth_ft!==undefined&&torp.can_control_wire_depth!==true)throw Error('Wire depth control is unavailable for this torpedo');
        if(body.wire_speed_index!==undefined&&(!Array.isArray(torp.wire_speed_options_knots)||body.wire_speed_index<0||body.wire_speed_index>=torp.wire_speed_options_knots.length))
          throw Error('Wire speed setting is unavailable for this torpedo');
        if(body.cut_wire===true&&torp.can_cut_wire!==true)throw Error('Cutting the guidance wire is unavailable for this torpedo');
      }else if(isRadarRole(body.setting_id)){
        if(!radarRoleReport(unit).radar_roles?.[body.setting_id]?.choices.some(v=>v===body.setting_value))throw Error('Radar role choice unavailable for this unit');
      }else if(body.setting_id==='join-formation'||body.setting_id==='merge-formation'){
        if(!('target_formation_roster' in body)||!body.target_formation_roster.includes(body.target_actor_id))throw Error('Current destination formation required');
      }else if(body.setting_id==='refuel-aircraft'){
        if(!canOrderRefuel(unit))throw Error('Receiver cannot currently accept a refuel order');
        const tanker='target_actor_id' in body?row.own_units.find((u:Row)=>u.actor_id===body.target_actor_id&&u.tactical_state?.can_tanker):undefined;
        if(!tanker)throw Error('Owned airborne tanker required');
        if(tanker.tactical_state?.tanker?.can_refuel===false)throw Error('Selected tanker has no transferable fuel cargo');
      }else if('formation_roster' in body){
        if(!body.formation_roster?.includes(actor)||!unit.tactical_state?.formation_id)throw Error('Current native formation required');
      }else if(body.setting_id==='return-to-station'){
        if(!canReturnToStation(unit))throw Error('Return to station requires a current follower advertising return_to_station');
      }else if(body.setting_id==='return-to-base'){
        if(!canReturnToBase(unit))throw Error('Stock recovery destination unavailable for this aircraft');
        if(body.target_actor_id){
          const base=row.own_units.find((u:Row)=>u.actor_id===body.target_actor_id);
          if(!base||!base.tactical_state?.flight_deck||base.tactical_state.damage_state==='destroyed')
            throw Error('Alternate recovery base must be an operational friendly carrier or airfield');
        }
      }else if(body.setting_id==='cancel-rtb'){
        if(!canCancelRtb(unit))throw Error('This aircraft cannot currently cancel RTB');
      }else if(body.setting_id==='launch-aircraft'){
        checkStandbySelection(unit,body.aircraft_id,body.loadout_id,body.aircraft_count);
      }else if(body.setting_id==='launch-prepared-aircraft'||body.setting_id==='cancel-launch'||body.setting_id==='force-recover-launch'){
        const force=body.setting_id==='force-recover-launch',cancel=body.setting_id==='cancel-launch';
        const target=force?body.target_actor_id:body.setting_value;
        if(force&&(!forceRecoverableOnDeck(unit,target)||!row.own_units.some((u:Row)=>u.actor_id===target)))throw Error('Aircraft is not currently eligible for Force Recover on this deck');
        if(cancel&&!cancellableOnDeck(unit,target)){
          const existing=ownedPendingOnDeck(unit,target);
          if(existing?.cancel_requested===true)throw Error('Cancellation already requested for this launch_id');
          if(!existing)throw Error('Unknown launch_id on this deck; check flight_deck.owned_pending');
          throw Error('No cancellable owned pending request with this ID on this deck');
        }
        if(!force&&!cancel){
          if(unit.tactical_state?.flight_deck?.inoperable===true)throw Error('Flight deck is inoperable');
          if(unit.tactical_state?.flight_deck?.disabled_by_mission===true)throw Error('Flight deck is disabled by mission');
          if(!pendingGroupOnDeck(unit,target))throw Error('Unknown launch_id on this deck; check flight_deck.pending_groups');
          if(!readyOnDeck(unit,target))throw Error('Group is not ready and awaiting authorization on this deck');
        }
        deckKey=JSON.stringify([actor,body.setting_id,target]);
        deckRequest={actor,id:target,settingId:body.setting_id,commandId:id,sessionId:linkId};
        if(this.deckRequests.has(deckKey)||this.pendingRecovery.some(o=>o.actor_id===actor&&o.setting_id===body.setting_id&&(force?o.target_actor_id:o.setting_value)===target))
          throw Error(`${force?'Force Recover':cancel?'Cancellation':'Authorization'} already sent; inspect deck observations`);
      }else if(!presetsFor(unit,body.setting_id==='height-preset'?'set_height':'set_depth').some(p=>p.preset_id===body.setting_value))throw Error('Preset is not currently advertised for this action on this unit');
    }
    if(body.kind===3&&(unit.cancel_own_task?.availability!==2||!unit.owned_tasks_known||!unit.owned_tasks?.some((t:Row)=>[1,5].includes(t.kind)&&t.task_id===body.target_task_id)))throw Error('Exact owned task is not currently releasable');
    if(this.outstanding.size>=4)throw Error('Native command queue busy');
    const command:Row={...body,command_id:id,actor_id:actor,max_snapshot_wall_age_ms:10000,source_snapshot_sequence:row.snapshot_sequence,valid_until_sim_s:row.simulation_s+30};
    for(const k of ['schema_version','session_id','scene_generation','objective_generation','execution_profile_id'])command[k]=row[k];
    if(!this.journal)throw Error('No current match journal');const order={...body,actor_id:actor,thread,session_id:linkId,simulation_s:row.simulation_s};this.journal.issue(id,order);
    const reply=new Promise<Row>(resolve=>this.outstanding.set(id,{resolve,order:{...order,source_snapshot_sequence:row.snapshot_sequence,command_id:id,outcome:'awaiting_native_receipt'}}));
    this.record({event:'command_sent',thread,actor_name:unit.identity?.display_name,simulation_s:row.simulation_s,command});
    try {this.wire.sendCommand(command);}catch(e){this.outstanding.delete(id);this.wakeCommandWaiters();throw e;}
    if(deckKey&&deckRequest)this.deckRequests.set(deckKey,deckRequest);
    const timer=setTimeout(()=>{const pending=this.outstanding.get(id);if(!pending)return;
      this.timedOutAtSeq.set(id,this.snapshot?.snapshot_sequence??row.snapshot_sequence);
      const receipt={command_id:id,outcome:'unknown',reason:'No application receipt; do not resend automatically'};this.pendingRecovery.push({...pending.order,...receipt});
      this.outstanding.delete(id);pending.resolve(receipt);this.wakeCommandWaiters();},this.receiptTimeoutMs);
    try{const receipt=await reply;if(deckKey&&this.deckRequests.get(deckKey)===deckRequest&&(receipt.stage===10||receipt.stage===11))this.deckRequests.delete(deckKey);return receipt;}finally{clearTimeout(timer);}
  }
  reportChat(line:ChatLine){if(line.session!==this.state.session)return;
    line={...line,feed_id:`${this.feedEpoch}:${++this.feedSequence}`};
    this.chat=updateChat(this.chat,line);if(line.event!=='agent_partial')this.record(line);this.emit('chat',line);}
  reportCommanderTraffic(session:string,thread:string,output:string,to?:string){
    const row=this.snapshot,wire=this.wire;
    if(this.ended||this.opposing||!this.playEnabled||!wire?.authenticated||!row||this.state.session!==session||
      !this.profile?.native_settings?.some((s:Row)=>s.code==='commander_reports'&&s.known===true&&s.value==='plain-text-v2'))return;
    const text=commanderReportText(output);
    if(!text)return;
    const name=(group:string)=>commanderReportText(group.slice(0,80).replace(/\s+/g,' '))??'Task Command';
    const color=(group:string)=>parseInt((taskFeedColor(group)??theaterColor).slice(1),16);
    wire.sendCommanderReport({session_id:row.session_id,scene_generation:row.scene_generation,
      time:commanderReportTime(row.simulation_s,row.mission_clock),sender:name(thread),sender_color:color(thread),text,
      ...(to!==undefined?{recipient:name(to),recipient_color:color(to)}:{})});
  }
  private syncCommanderPrompt(){
    const row=this.snapshot,wire=this.wire;
    if(this.ended||this.recordingUnloaded||this.opposing||!this.onCommanderPrompt||!this.allowCapture()||!this.playEnabled||!wire?.authenticated||!row)return;
    if(this.promptScope?.session_id===row.session_id&&this.promptScope?.scene_generation===row.scene_generation)return;
    if(!this.profile?.native_settings?.some((s:Row)=>s.code==='commander_prompt'&&s.known===true&&s.value==='theater-v1'))return;
    const scope={session_id:row.session_id,scene_generation:row.scene_generation,play_epoch:this.playEpoch};
    if(wire.sendCommanderPromptStatus(scope))this.promptScope=scope;
  }
  private async receiveCommanderPrompt(row:Row){
    const wire=this.wire,scope=this.promptScope,snapshot=this.snapshot,submit=this.onCommanderPrompt;
    if(this.ended||this.opposing||!wire?.authenticated||!submit||!snapshot||!row||
      typeof row.request_id!=='string'||!promptRequestId.test(row.request_id)||!Number.isSafeInteger(row.play_epoch)||row.play_epoch<0||
      row.session_id!==snapshot.session_id||row.scene_generation!==snapshot.scene_generation)return;
    const {request_id,session_id,scene_generation,play_epoch}=row;
    const reply=(result:{time:string}|CommanderPromptRejection)=>{
      if(this.wire===wire)wire.sendCommanderPromptStatus({session_id,scene_generation,play_epoch,request_id,...result});
    };
    // The native menu can acknowledge unload before the bridge flushes its invalidation.
    const current=()=>!this.ended&&!this.recordingUnloaded&&this.wire===wire&&this.allowCapture()&&this.playEnabled&&this.playEpoch===play_epoch&&
      this.promptScope===scope&&!!scope&&this.snapshot?.session_id===session_id&&this.snapshot?.scene_generation===scene_generation;
    if(!current()){reply({reason:'Player AI or the live mission changed.'});return;}
    const text=typeof row.text==='string'&&row.text.length<=commanderPromptTextLimit?row.text.trim():'';
    if(!text){reply({reason:'Enter a message within the text limit.'});return;}
    if(this.promptInFlight===wire){reply({reason:'Theater is still admitting a message. Try again.'});return;}
    this.promptInFlight=wire;
    try{
      const time=commanderReportTime(snapshot.simulation_s,snapshot.mission_clock);
      const error=await submit(text,request_id,current);
      if(error)reply({...error,reason:error.reason.replace(/[\p{Cc}\p{Cf}]/gu,' ').slice(0,128).replace(/[\uD800-\uDBFF]$/,'').trim()||'Theater unavailable.'});
      else reply({time});
    }catch{reply({reason:'Theater unavailable. Retry the same text to check delivery.'});}
    finally{if(this.promptInFlight===wire)this.promptInFlight=undefined;}
  }
  reportOwnership(session:string,owners:Ownership){
    if(session!==this.state.session||!this.snapshot)return;
    this.owners=owners;this.record({event:'commander_ownership',scene_generation:this.snapshot.scene_generation,simulation_s:this.snapshot.simulation_s,owners});
    this.emit('ownership',owners);
  }
  private readonly observeOpponent:()=>boolean;
  allowCapture=()=>true;
  saveSnapshots=()=>true;
  recordDirectorEnabled=true;
  constructor(game:string,data:string,playerDirectory?:()=>string,discoveryRoot=join(game,'BepInEx/config/SeaPowerCompanion'),observeOpponent:boolean|(()=>boolean)=false){super();this.game=game;this.root=discoveryRoot;this.data=data;this.playerDirectory=playerDirectory;this.observeOpponent=typeof observeOpponent==='function'?observeOpponent:()=>observeOpponent;}
  start(){if(this.timer)return;void this.scan();this.timer=setInterval(()=>void this.scan(),900);this.timer.unref();}
  // Stopping capture closes the writer; the same match can reattach until mission unload or game exit.
  async stopCapture(){
    clearInterval(this.timer);this.timer=undefined;await this.scanning;
    await this.drop();this.directory=this.nonce=this.preview='';this.briefingImages=[];
    if(this.opposing)this.clearOpponent();this.disconnected('capture_disabled',{bridgeDetected:false,briefing:''});
  }
  async drainOnGameExit(){
    this.ended=true;clearInterval(this.timer);
    const wire=this.wire;if(!wire?.authenticated)return;
    // The control pipe can close before the authenticated socket delivers its final frames.
    let timer:NodeJS.Timeout|undefined;
    try{await Promise.race([wire.whenClosed,new Promise<void>(resolve=>{timer=setTimeout(resolve,1000);})]);}
    finally{clearTimeout(timer);}
  }
  close(finalize=false){this.ended=true;clearInterval(this.timer);
    const flushed=this.trace?finished(this.trace,{cleanup:true}).catch(()=>{}):Promise.resolve();this.drop();
    if(finalize){this.disconnected('game_destroyed');this.finishRecording();}return Promise.all([flushed,...this.replayWrites.values()]).then(()=>{});}
  private setState(change:Partial<LiveState>){this.state={...this.state,...change};this.emit('state',this.state);}
  private closeTrace(){
    const out=this.trace;if(!out)return;
    if(this.traceLatestTime!==undefined&&this.traceLatestTime!==this.traceContextTime)
      out.write(JSON.stringify({event:'replay_clock',simulation_s:this.traceLatestTime})+'\n');
    this.trace=undefined;this.traceGap=0;this.pendingDiskEvents=[];this.traceSeededDiskEvents=false;out.end();
  }
  private clearWireCaches(){
    this.wireSceneKey='';this.lastBattlefieldEventSeq=0;this.enabledAfterEventSeq=0;this.recentBattlefieldEvents=[];
    this.pendingDiskEvents=[];this.traceSeededDiskEvents=false;
    this.lastUnitAircraft.clear();this.lastUnitVerticalPresets.clear();this.lastMapAnnotations=undefined;this.recordedBriefingScene=undefined;this.recordedBriefingKey=undefined;
  }
  private rehydrateObservation(row:Row):Row[]{
    const sceneKey=`${row.session_id??''}:${row.scene_generation??0}`;
    if(sceneKey!==this.wireSceneKey){this.clearWireCaches();this.wireSceneKey=sceneKey;}
    const liveActors=new Set<string>();
    let seenAir=0,seenVert=0;
    for(const u of row.own_units??[]){
      if(typeof u?.actor_id==='string')liveActors.add(u.actor_id);
      const ts=u?.tactical_state;if(!ts)continue;
      if(Array.isArray(ts.aircraft)){this.lastUnitAircraft.set(u.actor_id,ts.aircraft);seenAir++;}
      else if(ts.aircraft_unchanged===true){
        const cached=this.lastUnitAircraft.get(u.actor_id);
        if(cached){ts.aircraft=cached;seenAir++;}
        delete ts.aircraft_unchanged;
      }else{this.lastUnitAircraft.delete(u.actor_id);}
      if(Array.isArray(ts.vertical_presets)){this.lastUnitVerticalPresets.set(u.actor_id,ts.vertical_presets);seenVert++;}
      else if(ts.vertical_presets_unchanged===true){
        const cached=this.lastUnitVerticalPresets.get(u.actor_id);
        if(cached){ts.vertical_presets=cached;seenVert++;}
        delete ts.vertical_presets_unchanged;
      }else{this.lastUnitVerticalPresets.delete(u.actor_id);}
    }
    if(this.lastUnitAircraft.size>seenAir)for(const id of this.lastUnitAircraft.keys())if(!liveActors.has(id))this.lastUnitAircraft.delete(id);
    if(this.lastUnitVerticalPresets.size>seenVert)for(const id of this.lastUnitVerticalPresets.keys())if(!liveActors.has(id))this.lastUnitVerticalPresets.delete(id);
    if(row.map_annotations!==undefined){this.lastMapAnnotations=row.map_annotations;delete row.map_annotations_unchanged;}
    else if(row.map_annotations_unchanged===true){
      if(this.lastMapAnnotations!==undefined)row.map_annotations=this.lastMapAnnotations;
      delete row.map_annotations_unchanged;
    }else{this.lastMapAnnotations=undefined;}
    const incoming:Row[]=Array.isArray(row.battlefield_events)?row.battlefield_events:[];
    const newEvents:Row[]=[];
    let hasUnsequenced=false;
    for(const e of incoming){
      if(e&&Number.isSafeInteger(e.sequence)){
        if(e.sequence>this.lastBattlefieldEventSeq){
          this.lastBattlefieldEventSeq=e.sequence;
          newEvents.push(e);
          this.recentBattlefieldEvents.push(e);
          if(this.recentBattlefieldEvents.length>64)this.recentBattlefieldEvents.shift();
        }
      }else if(e){
        hasUnsequenced=true;
        newEvents.push(e);
      }
    }
    if(this.recentBattlefieldEvents.length&&!hasUnsequenced){
      row.battlefield_events=this.recentBattlefieldEvents.slice();
    }
    return newEvents;
  }
  private drop(){this.wire?.close();this.wire=undefined;this.promptScope=undefined;this.promptInFlight=undefined;this.snapshot=undefined;this.sessionOpeningSimS=undefined;this.clearWireCaches();this.contactHistory.clear();this.profile=undefined;this.pendingReplay=undefined;this.deckRequests.clear();this.timedOutAtSeq.clear();this.closeTrace();
    const pending=[...this.referencePending.values()];this.referencePending.clear();for(const finish of pending)finish();
    this.referenceCache.clear();this.referenceInFlight.clear();
    for(const [id,p] of this.outstanding)p.resolve({command_id:id,outcome:'unknown_after_disconnect'});this.outstanding.clear();this.wakeAllCommandWaiters();
    const offer=this.offerPath;this.offerPath=undefined;if(offer)return rm(offer,{force:true}).catch(()=>{});}
  private disconnected(error:string,change:Partial<LiveState>={}){
    this.setState({phase:'disconnected',side:undefined,session:undefined,capturedAt:undefined,commandRateLimit:undefined,reconnect:undefined,error,...change});
    if(this.recordingUnloaded)this.finishRecording();
  }
  private hasNativeCapability(code:string,version:string){
    return !!this.profile?.native_settings?.some((s:Row)=>s.code===code&&s.known===true&&s.value===version);
  }
  referenceLookup(session:string,q:ReferenceQuery):Promise<Row|undefined>{
    const wire=this.wire,profile=this.profile;
    if(this.ended||!wire||!profile||this.state.session!==session||!this.snapshot||!this.hasNativeCapability('reference_lookup','resolved-v1'))return Promise.resolve(undefined);
    const wireQuery=toWireReferenceQuery(q);
    const key=JSON.stringify([wireQuery.reference_id?.toLowerCase()??'',wireQuery.name?.toLowerCase()??'',wireQuery.kind??'',wireQuery.section??'']);
    const cached=this.referenceCache.get(key);
    if(cached)return Promise.resolve(structuredClone(cached));
    const existing=this.referenceInFlight.get(key);
    if(existing)return existing.then(card=>!this.ended&&this.wire===wire&&this.profile===profile&&this.state.session===session&&card?structuredClone(card):undefined);
    const request=this.readFastReference(session,wireQuery,'reference_lookup','resolved-v1',5000).then(card=>{
      if(card&&this.wire===wire&&this.profile===profile&&['found','ambiguous','not_found','section_unavailable','reference_too_large','invalid_query'].includes(card.status)){
        if(this.referenceCache.size>=512){const oldest=this.referenceCache.keys().next().value;if(oldest!==undefined)this.referenceCache.delete(oldest);}
        this.referenceCache.set(key,structuredClone(card));
      }
      return card;
    });
    this.referenceInFlight.set(key,request);
    void request.finally(()=>{if(this.referenceInFlight.get(key)===request)this.referenceInFlight.delete(key);});
    return request.then(card=>card?structuredClone(card):undefined);
  }
  terrainMap(session:string,center:{latitude_deg:number;longitude_deg:number},spacing_nmi:number):Promise<Row|undefined>{
    if(!this.snapshot)return Promise.resolve(undefined);
    const wire=this.wire;if(this.ended||!wire||!this.hasNativeCapability('terrain_map','sampled-v1'))return Promise.resolve(undefined);
    if(this.terrainQueued>=8)return Promise.resolve({status:'terrain_busy'});
    const q={terrain_center:center,terrain_spacing_nmi:spacing_nmi,scene_generation:this.snapshot.scene_generation};
    this.terrainQueued++;
    const task=this.terrainTail.then(()=>this.sendWireReference(session,q,wire,10000));
    this.terrainTail=task.then(()=>{this.terrainQueued--;});
    return task;
  }
  engagementRange(session:string,actor:string,weapon:string,track:string):Promise<Row|undefined>{
    if(!this.snapshot)return Promise.resolve(undefined);
    return this.readFastReference(session,{range_actor_id:actor,range_weapon_id:weapon,range_track_id:track,scene_generation:this.snapshot.scene_generation},'engagement_range','native-hover-v1',5000);
  }
  private readFastReference(session:string,q:Row,code:string,version:string,timeout:number):Promise<Row|undefined>{
    const wire=this.wire;if(this.ended||!wire||!this.hasNativeCapability(code,version))return Promise.resolve(undefined);
    if(this.fastReferenceInFlight>=24)return Promise.resolve({status:'reference_busy'});
    this.fastReferenceInFlight++;
    return this.sendWireReference(session,q,wire,timeout).finally(()=>{this.fastReferenceInFlight--;});
  }
  private sendWireReference(session:string,q:Row,wire:NonNullable<LiveSession['wire']>,timeout:number):Promise<Row|undefined>{
    return new Promise<Row|undefined>(resolve=>{
      if(this.ended||this.state.session!==session||this.wire!==wire||!this.snapshot||q.scene_generation!==undefined&&q.scene_generation!==this.snapshot.scene_generation){resolve(undefined);return;}
      const id=randomUUID();
      let settled=false;
      const finish=(card?:Row)=>{if(settled)return;settled=true;clearTimeout(timer);this.referencePending.delete(id);resolve(card);};
      const timer=setTimeout(()=>finish(),timeout);
      this.referencePending.set(id,finish);
      try{wire.sendReference({...q,request_id:id});}catch{finish();}
    });
  }
  private record(row:Row,required=false){const out=this.trace;if(!out)return false;if(out.writableNeedDrain&&!required){this.traceGap++;return false;}
    if(this.traceLatestTime!==undefined&&this.traceLatestTime!==this.traceContextTime&&![row.simulation_s,row.feedback?.simulation_s,row.context?.battlefield?.simulation_s].some(Number.isFinite)){
      this.traceContextTime=this.traceLatestTime;
      out.write(JSON.stringify({event:'replay_clock',simulation_s:this.traceLatestTime})+'\n');
    }
    if(this.traceGap){out.write(JSON.stringify({event:'recording_gap',omitted:this.traceGap,simulation_s:row.simulation_s})+'\n');this.traceGap=0;}out.write(JSON.stringify(row)+'\n');return true;}
  private recordSnapshot(row:Row,newEvents:Row[]){
    this.traceLatestTime=row.simulation_s;
    if(this.saveSnapshots()){
      this.traceHasRawSnapshots=true;this.traceContextSig='';this.traceContextBriefingSig='';this.traceContextObjectivesSig='';
      if(!this.traceSeededDiskEvents){
        this.traceSeededDiskEvents=true;
        const seeded=this.recentBattlefieldEvents.length?this.recentBattlefieldEvents.slice():newEvents.slice();
        const seenSeq=new Set(seeded.map(e=>e?.sequence).filter(Number.isSafeInteger));
        for(const e of newEvents)if(!Number.isSafeInteger(e?.sequence)||!seenSeq.has(e.sequence))seeded.push(e);
        this.pendingDiskEvents=seeded;
      }else if(newEvents.length){
        this.pendingDiskEvents.push(...newEvents);
        if(this.pendingDiskEvents.length>256)this.pendingDiskEvents.splice(0,this.pendingDiskEvents.length-256);
      }
      const brief=snapshotBriefing(row);
      const briefKey=Object.keys(brief).length>0?JSON.stringify(brief):undefined;
      const includeBriefing=briefKey!==undefined&&(this.recordedBriefingScene!==row.scene_generation||this.recordedBriefingKey!==briefKey);
      if(this.record(trimSnapshotForDisk(row,this.pendingDiskEvents,includeBriefing))){
        this.pendingDiskEvents=[];
        if(includeBriefing){this.recordedBriefingScene=row.scene_generation;this.recordedBriefingKey=briefKey;}
        this.traceContextTime=this.traceLatestTime;
      }
      return;
    }
    const nextBrief=row.mission_briefing!==undefined?JSON.stringify([row.scene_generation,row.mission_briefing]):'';
    const nextObj=row.player_objectives!==undefined?JSON.stringify([row.scene_generation,row.player_objectives]):'';
    const includeBriefing=!!nextBrief&&nextBrief!==this.traceContextBriefingSig;
    const includeObjectives=!!nextObj&&nextObj!==this.traceContextObjectivesSig;
    const context=replayContextFromSnapshot(row,{includeBriefing,includeObjectives});
    const next=JSON.stringify(context);
    if((includeBriefing||includeObjectives||next!==this.traceContextSig)&&this.record({event:'replay_context',simulation_s:this.traceLatestTime,...context})){
      this.traceContextSig=next;
      if(includeBriefing)this.traceContextBriefingSig=nextBrief;
      if(includeObjectives)this.traceContextObjectivesSig=nextObj;
      this.traceContextTime=this.traceLatestTime;
    }
  }
  private observeMissionBulletins(row:Row){
    const session=this.state.session;if(!session)return;
    const key=`${session}:${row.scene_generation??0}`;
    if(key!==this.bulletinKey){
      this.bulletinKey=key;
      this.seenBulletinReports.clear();
      this.lastBulletinObjectives.clear();
      this.bulletinObjectivesKnown=false;
      this.lastBulletinBriefing=undefined;
      this.lastRawBriefingSig='';
      this.lastRawObjectivesSig='';
      this.lastRawReports=[];
    }
    const rawBriefSig=row.mission_briefing?JSON.stringify(row.mission_briefing):'';
    if(rawBriefSig!==this.lastRawBriefingSig){
      this.lastRawBriefingSig=rawBriefSig;
      const briefBody=briefingTextBody(snapshotBriefing(row));
      if(briefBody){
        if(this.lastBulletinBriefing!==undefined&&briefBody!==this.lastBulletinBriefing){
          this.reportChat({event:'mission_briefing_update',thread:missionFeedThread,session,simulation_s:row.simulation_s,text:briefBody,
            data:{scene_generation:row.scene_generation}});
        }
        this.lastBulletinBriefing=briefBody;
      }
    }
    if(row.player_objectives?.known===true){
      const rawObjSig=JSON.stringify(row.player_objectives.entries??[]);
      if(rawObjSig!==this.lastRawObjectivesSig){
        this.lastRawObjectivesSig=rawObjSig;
        for(const o of snapshotObjectives(row)){
          if(o.state==='unknown')continue;
          const prev=this.lastBulletinObjectives.get(o.id);
          if(prev!==o.state&&(this.bulletinObjectivesKnown||o.state!=='active')){
            this.reportChat({event:'objective_changed',thread:missionFeedThread,session,simulation_s:row.simulation_s,text:o.name,
              data:{objective_id:o.id,previous_state:prev??null,state:o.state,scene_generation:row.scene_generation}});
          }
          this.lastBulletinObjectives.set(o.id,o.state);
        }
        this.bulletinObjectivesKnown=true;
      }
    }
    const reportList:Row[]=row.mission_reports??[];
    const sameReports=reportList.length===this.lastRawReports.length&&reportList.every((r,i)=>{
      const prev=this.lastRawReports[i];
      return r?.kind===prev?.kind&&r?.time===prev?.time&&r?.text===prev?.text&&r?.truncated===prev?.truncated&&
        r?.text_chunks?.length===prev?.text_chunks?.length&&
        (r?.text_chunks??[]).every((chunk:string,j:number)=>chunk===prev?.text_chunks?.[j]);
    });
    if(!sameReports){
      this.lastRawReports=reportList;
      for(const r of snapshotReports(row)){
        const sig=JSON.stringify([r.kind,r.time??null,r.text]);
        if(this.seenBulletinReports.has(sig))continue;
        this.seenBulletinReports.add(sig);
        this.reportChat({event:'mission_report',thread:missionFeedThread,session,simulation_s:row.simulation_s,text:r.text,
          data:{report_kind:r.kind,time:r.time??null,...(r.truncated?{truncated:true}:{}),scene_generation:row.scene_generation}});
      }
    }
  }
  private persistReplay(id:string){
    const metadata=this.pendingReplay;if(!metadata)return;
    this.pendingReplay=undefined;
    const write=Promise.resolve(this.replayWrites.get(id)).then(()=>saveReplayMetadata(join(this.data,'matches'),id,metadata))
      .then(()=>{this.emit('recordings');},()=>{console.warn('Could not save replay metadata.');})
      .finally(()=>{if(this.replayWrites.get(id)===write)this.replayWrites.delete(id);});
    this.replayWrites.set(id,write);
  }
  private finishRecording(){
    const session=this.recordingSession,needsCompaction=this.traceHasRawSnapshots;this.recordingSession=undefined;this.recordingUnloaded=false;this.traceHasRawSnapshots=false;
    this.journal?.cleanup();this.journal=undefined;
    if(!session)return;
    const writers=[...this.traceWriters].filter(([,id])=>id===session).map(([out])=>finished(out,{cleanup:true}));
    this.emit('recording_ended',session,Promise.all([...writers,this.replayWrites.get(session)]).then(()=>true,()=>false),needsCompaction);
  }
  recordDirector(detail:Row){if(this.recordDirectorEnabled&&this.snapshot)this.record({...detail,event:'cinematic_director',wall_ms:Date.now(),simulation_s:this.snapshot.simulation_s,snapshot_sequence:this.snapshot.snapshot_sequence,scene_generation:this.snapshot.scene_generation});}
  async reconnect(){
    if(this.state.reconnect!=='available')return false;
    const ticket=this.availableTicket;
    if(this.scanning)await this.scanning;
    return this.state.reconnect==='available' && this.scan(ticket);
  }
  scan(ticket?:string):Promise<boolean>{
    if(this.scanning||this.ended)return Promise.resolve(false);
    this.scanning=this.scanOffer(ticket).finally(()=>{this.scanning=undefined;});return this.scanning;
  }
  private async scanOffer(ticket?:string){
    try{
       let best='',newest=Date.now()-12000;
       const primary=this.playerDirectory?.(),opponentDir=primary?join(primary,'opponent'):'';
       // Preview heartbeats locate offers. Keep an authenticated wire pinned to its game.
       if(this.wire?.authenticated&&(!this.opposing||this.directory===opponentDir))best=this.directory;
       else if(this.opposing){if(opponentDir&&(await stat(opponentDir).catch(()=>undefined))?.isDirectory())best=opponentDir;}
       else{
         const dirs=await readdir(this.root,{withFileTypes:true}).catch(()=>[]);
         for(const d of dirs){if(!d.isDirectory()||!/^\w{32}$/.test(d.name))continue;const dir=join(this.root,d.name);try{const m=(await stat(join(dir,'preview'))).mtimeMs;if(m>newest){best=dir;newest=m;}}catch{}}
       }
       if(!best){if(this.directory){this.drop();this.directory='';this.preview='';this.briefingImages=[];if(this.opponentStarted)this.clearOpponent();const reason=this.state.phase==='disconnected'?this.state.error:undefined;
         this.disconnected(reason??'disconnected',{bridgeDetected:false,title:'',description:'',briefing:'',scenarioToken:undefined,scenarioStage:undefined});}return false;}
        if(best!==this.directory){this.drop();this.nonce='';this.preview=this.previewFile=this.scenarioTitle='';this.briefingImages=[];this.directory=best;if(this.opponentStarted)this.clearOpponent();this.setState({phase:'menu',title:'',description:'',briefing:this.opponentBrief,side:undefined,session:undefined,error:undefined,capturedAt:undefined,
         commandRateLimit:undefined,bridgeDetected:true,reconnect:undefined,scenarioToken:undefined,scenarioStage:undefined});}
        const baseDir=this.opposing?dirname(best):best;
        const text=await readFile(join(baseDir,'preview'),'utf8');
        // The unload notice and socket EOF can arrive in either order.
         if(this.recordingSession&&text!==this.preview&&text.startsWith('mission-ended\n'))this.missionUnloaded();
        if(text!==this.preview){const [phase,title='',description='',file='',token='']=text.split('\n').map(s=>decodeURIComponent(s));const reusePreview=!!this.preview&&file===this.previewFile&&phase!=='loading';const briefing=this.opposing?this.opponentBrief:reusePreview?this.state.briefing:(await readStagedBriefing(baseDir))||await briefingPane(this.game,file);
        if(this.opposing||phase==='menu'||phase==='mission-ended')this.briefingImages=[];
        else if(!reusePreview){const stagedImages=await readStagedBriefingImages(baseDir);this.briefingImages=stagedImages.length?stagedImages:file?await briefingPaneImages(this.game,file):[];}
        const phaseBeforePlay=previewPhase(phase),transition=phase==='mission-ended'||phaseBeforePlay!=='menu';
        const normalExit=this.state.error==='scene_changed'||this.state.error==='mission_unavailable';
          this.preview=text;this.previewFile=file;this.scenarioTitle=title;this.setState({phase:this.snapshot||this.state.phase==='disconnected'&&!(transition&&normalExit)?this.state.phase:phaseBeforePlay,title:this.opposing?'Opposing side':title,description:this.opposing?'':description,briefing,
          ...(transition&&normalExit?{error:undefined}:{}),
           scenarioToken:/^[a-f0-9]{32}$/.test(token)?token:undefined,scenarioStage:token?phase:undefined});}
       if(this.state.error===discoveryError)this.setState({error:undefined});
        if(!this.allowCapture()||this.wire?.authenticated||(!this.wire&&!this.canOffer()))return false;
       let textReady='';try{textReady=(await readFile(join(best,'ready'),'utf8')).trim();}catch{}if(this.ended)return false;
       const [ready,revision,mode,...extra]=textReady.split(/\r?\n/),manualReason=mode==='observation_encoding_failed'||mode==='native_capture_failed'?mode:undefined;
       const validTicket=/^[a-f0-9]{32}$/.test(ready);
      // An authenticated bridge at the menu legitimately has no execution profile yet.
       if(this.wire&&!this.wire.authenticated&&!this.profile&&Date.now()-this.offerAt>15000){await this.drop();this.disconnected('bridge_connection_timed_out');}
      if(this.wire)return false;
       if(validTicket&&revision!==bridgeRevision){
         if(this.state.error!=='bridge_revision_mismatch')this.disconnected('bridge_revision_mismatch');
         return false;
       }
       // A timed-out first attach can leave the game's original ready ticket unconsumed.
       // Offer an explicit retry only after the request slot is free; never replace another host's request.
       const lastError=ready===this.nonce?this.state.error:undefined;
       const unclaimed=lastError==='bridge_connection_timed_out'||lastError==='bridge_connection_unavailable';
       const connectReason=unclaimed?lastError:manualReason;
       const dest=join(best,'request-'+ready);
       if(!validTicket||extra.length||(mode!==undefined&&!manualReason)||ready===this.nonce&&!unclaimed||
          connectReason&&await lstat(dest).then(()=>true,e=>e.code!=='ENOENT')){
         if(this.state.reconnect==='available')this.setState({reconnect:undefined});return false;
       }
       if(connectReason && !ticket){
         this.availableTicket=ready;
         if(this.state.reconnect!=='available'||this.state.error!==connectReason)this.disconnected(connectReason,{reconnect:'available'});
         return false;
       }
       if(ticket&&(ready!==ticket||!connectReason||this.state.reconnect!=='available'))return false;
      await mkdir(join(this.data,'matches'),{recursive:true,mode:0o700});
      this.invalidationReason=undefined;
      const coast=new CoastalShips(await bundledLandDistance());
        const wire=await receiveBridge((kind,row)=>{if(this.wire===wire)this.frame(kind,row,coast);},reason=>{if(this.wire!==wire)return;
           const gameExited=this.invalidationReason==='game_destroyed';this.drop();
           if(gameExited&&this.opposing)this.clearOpponent();
           this.disconnected(reason==='disconnected'?(this.invalidationReason??(this.recordingUnloaded?'scene_changed':manualReason??reason)):reason);
           if(gameExited)this.finishRecording();},()=>{
          this.syncPlayerMode();
          if(this.wire?.authenticated&&this.state.reconnect==='connecting')this.setState({phase:previewPhase(this.preview.split('\n',1)[0]),reconnect:undefined,error:undefined});
          else if(this.wire?.authenticated&&this.state.error===discoveryError)this.setState({error:undefined});
         });
       if(this.ended||!this.canOffer()){wire.close();return false;}this.wire=wire;
       this.nonce=ready;this.offerAt=Date.now();const tmp=join(best,'.offer-'+randomUUID());
       if(ticket||this.state.reconnect==='available')this.setState({reconnect:'connecting'});
      try{
        // "off" disables the bridge watchdog, not the AI. A companion link can observe indefinitely without orders.
         await writeFile(tmp,`${wire.port}\n${wire.key.toString('base64')}\noff\n${bridgeRevision}\n`,{mode:0o600,flag:'wx'});
        if(this.wire!==wire)return false;
        await link(tmp,dest);if(this.wire===wire&&!this.profile)this.offerPath=dest;
        else if(this.ended)await rm(dest,{force:true});
        return true;
       }catch{this.drop();this.disconnected('bridge_connection_unavailable');return false;}finally{await rm(tmp,{force:true});}
    }catch{if(!this.wire?.authenticated&&!this.state.error)this.setState({error:discoveryError});return false;}
  }
  private syncPreviewBeforeSession(){
    if(!this.directory)return;
    const baseDir=this.opposing?dirname(this.directory):this.directory;
    let text='';try{text=readFileSync(join(baseDir,'preview'),'utf8');}catch{return;}
    const stagedImages=!this.opposing&&(text!==this.preview||!this.briefingImages.length)?readStagedBriefingImagesSync(baseDir):undefined;
    if(text===this.preview&&(this.opposing||this.state.briefing)&&(!stagedImages||!stagedImages.length))return;
    let parts:string[];try{parts=text.split('\n').map(s=>decodeURIComponent(s));}catch{return;}
    const [phase,title='',description='',file='']=parts;
    if(phase==='menu'||phase==='mission-ended')return;
    const staged=this.opposing?'':readStagedBriefingSync(baseDir);
    const briefing=this.opposing?this.opponentBrief:staged||(file===this.previewFile?this.state.briefing:'');
    this.briefingImages=this.opposing?[]:stagedImages?.length?stagedImages:(file===this.previewFile?this.briefingImages:[]);
    this.preview=text;this.previewFile=file;this.scenarioTitle=title;
    this.state={...this.state,title:this.opposing?'Opposing side':title,description:this.opposing?'':description,briefing};
  }
  private frame(kind:number,row:Row,coast:CoastalShips){
    if(kind===commanderPromptFrame){void this.receiveCommanderPrompt(row);return;}
    if(kind===replayMetadataFrame){
      const profile=this.profile;if(!profile||row?.profile_id!==profile.profile_id)return;
       const incoming=replayMetadata(row.mission_id,row.recording);if(!incoming)return;
       this.missionId=incoming.mission;
      const id=matchIdForProfile(profile);this.pendingReplay=incoming;
      if(this.state.session===id)this.persistReplay(id);
      return;
    }
    if(kind===7){const finish=typeof row.request_id==='string'?this.referencePending.get(row.request_id):undefined;if(finish){const {request_id,...card}=row;finish(card);}return;}
    if(kind===1){if(!supportedStockHashes.has(row.game_assembly_sha256)||row.role!==(this.opposing?2:1)||!row.controlled_side_id)throw Error('unexpected game profile');
      const rate=Number(row.native_settings?.find((s:Row)=>s.code==='command_max_simulation_rate'&&s.known===true)?.value);
      if(!Number.isSafeInteger(rate)||rate<1)throw Error('invalid bridge command rate');
      this.referenceCache.clear();this.referenceInFlight.clear();
      this.pendingReplay=undefined;this.missionId=undefined;this.profile=row;this.offerPath=undefined;this.state={...this.state,commandRateLimit:rate};return;}
    if(kind===2){if(!this.profile||row.execution_profile_id!==this.profile.profile_id||!Number.isFinite(row.simulation_s)||!Array.isArray(row.own_units)||!Array.isArray(row.contacts))throw Error('observation without current side profile');
      const newEvents=this.rehydrateObservation(row);
      if(!this.ended&&this.profile.native_settings?.some((s:Row)=>s.code==='course_forecast'&&s.known===true&&s.value==='coastal-watch-v1')){
        const watch=coast.update(row);if(watch)this.wire?.sendCoastalShips(watch);
      }
      if(!this.attachDuringBriefing&&!missionStarted(row,this.snapshot)){if(this.state.phase!=='briefing')this.setState({phase:'briefing',error:undefined,reconnect:undefined});return;}
      if(this.opposing)this.opponentStarted=true;
      if(!this.trace&&!this.snapshot){this.syncPreviewBeforeSession();this.chat=[];this.owners={};this.emit('ownership',this.owners);this.deckRequests.clear();this.timedOutAtSeq.clear();const session=matchIdForProfile(this.profile),dir=join(this.data,'matches'),path=join(dir,session+'.jsonl');const resumed=reconnectTrace(path);this.sessionOpeningSimS=resumed?undefined:row.simulation_s;
        if(this.recordingSession&&this.recordingSession!==session)this.finishRecording();
        if(this.opposing&&!this.opponentBrief){
          this.opponentBrief=savedGeneratedOpening(dir,session);
          this.state={...this.state,briefing:this.opponentBrief};
        }
        // A single observation can exceed the stream default. Keep nearby command and
        // receipt rows between disk writes without allowing unbounded recording pressure.
        const out=createWriteStream(path,{flags:'a',mode:0o600,highWaterMark:1024*1024});this.trace=out;
        this.recordingSession=session;this.recordingUnloaded=false;
        this.traceHasRawSnapshots=resumed;this.traceContextSig='';this.traceContextBriefingSig='';this.traceContextObjectivesSig='';this.traceLatestTime=undefined;this.traceContextTime=undefined;
        this.traceWriters.set(out,session);out.once('close',()=>this.traceWriters.delete(out));
        this.journal=new PendingOrders(dir,session);this.pendingRecovery=this.journal.uncertain();
        out.on('error',()=>{if(this.trace===out){this.trace=undefined;this.setState({error:'Recording unavailable; live view continues'});}});
        const createdMs=Date.now();
        if(!resumed&&!this.saveSnapshots())this.record({event:'replay_archive',created_ms:createdMs},true);
        this.record({terra_trace_format:1,event:resumed?'companion_reattach':'companion_session',title:this.scenarioTitle||this.state.title,description:this.state.description||undefined,briefing:this.state.briefing||undefined,
           created_ms:resumed?undefined:createdMs,recovery_destinations_recorded:true,
          side:this.profile.controlled_side_id,control_role:this.opposing?'opponent':'player',native_settings:this.profile.native_settings,
          wire_session:row.session_id,command_rate_limit:this.commandRateLimit,uncertain_orders:this.pendingRecovery,simulation_s:row.simulation_s});
        this.reconcileDeckOrders(row);
        this.persistReplay(session);
        // The server needs the match ID before snapshot dispatch. Publish a coherent first state.
        this.setState({session,error:undefined,reconnect:undefined,phase:row.simulation_rate===0?'paused':'live',side:this.profile.controlled_side_id});}
      else this.reconcileDeckOrders(row);
        this.contactHistory.observe(row);this.snapshot=row;this.state={...this.state,phase:row.simulation_rate===0?'paused':'live',capturedAt:Date.now(),side:this.profile.controlled_side_id};
        // Record explicit side-wide bulletin rows before the raw snapshot so uncompacted replays index each bulletin with its own byte offset.
        this.observeMissionBulletins(row);this.recordSnapshot(row,newEvents);
       if(this.opposing&&!this.opponentBrief){
         const intro=row.mission_reports?.find((r:Row)=>r.kind==='briefing');
         const briefing=intro?.text_chunks?.join('').trim();
         if(briefing)this.publishOpening(briefing,row);
       }
       this.syncCommanderPrompt();this.emit('snapshot',row);return;}
    if(kind===4){this.record(row);if(row.stage>2){this.journal?.settle(row.command_id);this.timedOutAtSeq.delete(row.command_id);const pending=this.outstanding.get(row.command_id);
       if(pending){this.contactHistory.recordReceipt(pending.order,row);pending.resolve(row);this.outstanding.delete(row.command_id);this.wakeCommandWaiters();}
      if(this.pendingRecovery.length)this.pendingRecovery=this.pendingRecovery.filter(p=>p.command_id!==row.command_id);}
      this.emit('receipt',row);}
    if(kind===5){this.record(row);coast.reset();this.snapshot=undefined;this.sessionOpeningSimS=undefined;this.clearWireCaches();this.promptScope=undefined;this.contactHistory.clear();this.profile=undefined;this.pendingReplay=undefined;
       this.invalidationReason=typeof row.reason_code==='string'&&/^[a-z0-9_]{1,80}$/.test(row.reason_code)?row.reason_code:undefined;
       // The publisher can flush terminal receipts after invalidation and before closing the socket.
       if(this.invalidationReason==='game_destroyed')return;
       const missionEnded=this.invalidationReason==='scene_changed'||this.invalidationReason==='mission_unavailable';
      this.closeTrace();
      if(this.opposing&&missionEnded)this.clearOpponent();
      this.disconnected(this.invalidationReason??'disconnected',this.opposing?{briefing:this.opponentBrief}:{});
      if(missionEnded)this.finishRecording();}
  }
}
