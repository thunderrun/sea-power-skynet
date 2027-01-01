import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {BACKGROUND_CONTEXT as ctx,withCancel} from '@earendil-works/chord/context';
import type {Models} from '@earendil-works/pi-ai/models';
import {isRetryableAssistantError} from '@earendil-works/pi-ai/utils/retry';
import {Harness,createRegistry,defineTool,defineExtension,defineTask,hook,hookTask,section,GenerationTask,CompactionTask,AgentDoc,AssistantEntry,ToolResultEntry,LiveDoc,configure,defineDoc,type AfterToolsDecision,type ConversationId,type Conversation,type AgentChange,type Submission,type EntryId,type LiveState as PiLiveState} from '@earendil-works/pi-durable';
import {openNodeSqliteStorage} from '@earendil-works/pi-durable/storage/sqlite/node';
import {createCodemodeExtension} from '@earendil-works/pi-durable/codemode';
import {CodemodeSandbox} from '@earendil-works/pi-codemode';
import {obj,str,num,bool,arr,opt,oneOf,lit,union} from '@earendil-works/pi-schema';
import {verticalReport} from './vertical.ts';
import {formationReport,movementScope,ownerOf,formationMembers,requireWholeFormations,formationConflicts,formationToolArgs,inspectFormation,validateFormationInput} from './formation.ts';
import {canCancelRtb,canReturnToBase,landingReports} from './recovery.ts';
import {isReturningToBase} from '../shared/aircraft-recovery.ts';
import {silentRunningReport} from './silent-running.ts';
import {aaSalvoSizes,doctrineReport,doctrineValues,validateDoctrineUpdate,type DoctrineUpdate} from './doctrine.ts';
import {activeJammingReport,canJam,emconReport,emconStates,snorkelReport,snorkelActions} from './platform-switches.ts';
import {distanceNmi,isTrackTarget,point,pointRef,targetRef,validPoint} from './point-ref.ts';
import {sensorPowerReport,radarRoleReport,radarRoles,powerStates} from './sensor-power.ts';
import {sonarModeReport,sonarModes} from './sonar-mode.ts';
import {sonobuoyModeReport,sonobuoyModes} from './sonobuoy.ts';
import {towedArrayReport,towedDecoyReport,arrayActions,towedSearchDepths} from './towed-array.ts';
import {deckReport,flightDeckToolArgs,takeoffReports,validateFlightDeckInput,type DeckReportMode} from './deck.ts';
import {activeVisualIdentifyReport,canCancelAction,canMarkContact,canVisualIdentify,contactInfo,contactsByTrack,knownAffiliations,reportedAffiliation,reportedContactPoint} from './contacts.ts';
import {canRadioIdentify,radioBatchLimit,radioResult} from './radio.ts';
import {weaponActions,storeReport,storeObservations} from './native-orders.ts';
import {ReportCursor} from '../shared/report-delta.ts';
import {electronicWarfare} from '../shared/electronic-warfare.ts';
import {commanderReceipt,reportedReceipt} from '../shared/feed-display.ts';
import {ReportReads,reportToolArgs,reportChangesArgs,scopedReport,validateReportInput} from './report-reads.ts';
import {requestDeadlineMs,retryAfterDelayMs,streamAwareDeadline,withModelDeadline} from './model-deadline.ts';
import {endpointTotalSlots} from './endpoint-providers.ts';
import {prepareBriefingImageBlocks} from './briefing-images.ts';
import {sanitizeAssistantText,sanitizeHistoryMessages} from './assistant-sanitize.ts';
import {applyModelCompatibility} from './model-compatibility.ts';
import {referenceToolArgs,validateReferenceInput} from './reference.ts';
import {actorId,reportedId,trackId,unitArgs} from './tool-inputs.ts';
import {analysisPolicy,openingMarker,reviewPrompt,singleCommanderPolicy,taskPolicy,theaterPolicy} from './commander-prompts.ts';
import {analysisJobs,restoreAnalysisWorkers,workerOwner} from './analysis-worker.ts';
import {refreshTaskReport,ReviewClock} from './review-clock.ts';
import {admitMessage,assignmentUpdateKind,attachTaskReport,needsTaskReport,outstandingMessages,pendingMessages,ReplacementError,type MessageOptions,type OutgoingMessage} from './message-inbox.ts';
import {isGroundedAircraft,isTargetFixEvent,isThreatWarning,MissionEvents,reportedObjectiveState,type MissionEvent} from './mission-events.ts';
import {displayContactMotion} from '../shared/contact-motion.ts';
import {canEvade,canOrderRefuel,movementActions,waypointToolArgs,nativeWaypointOptions,routeCommand,validatePlanInput,plannedRouteLegs} from './native-route.ts';
import {resolveProfile,taskRoles,type MatchSettings,type Role,type Settings,type TaskRole} from '../shared/settings.ts';
import type {Row} from '../shared/replay.ts';
import {simulationPausedMessage,type LiveSession} from './live.ts';
import {stripRichText} from '../shared/mission-briefing.ts';

import type {ChatLine,PromptPlacement} from '../shared/chat.ts';
export type {ChatLine} from '../shared/chat.ts';
type Assignment={name:string;id:ConversationId;role?:TaskRole;actors:string[];order:string};
const assignmentRole=(a:Pick<Assignment,'role'>):TaskRole=>a.role??'fleet';
const theaterOpeningSimS=30;
const theaterContactSettleSimS=15;
const takeoffSettleMaxSimS=120;
const landingBatchMaxCount=4;
const landingSettleGapSimS=120;
const landingBatchMaxSimS=300;
const commandCreditWaitMs=12_000;
const eventThreatRadiusNmi=25;
const eventOrdnanceRadiusNmi=60;
const eventDormantTorpedoRadiusNmi=4;
const eventDormantTorpedoAgeS=180;
const unitEventKinds=new Set(['own_unit_hit','own_unit_destroyed','waypoint_arrived','final_waypoint_reached','waypoint_finished_unconfirmed','attack_waypoint_triggered']);

/** Hold takeoff-only wakes while another air peer in the same native formation is still launching on deck. */
function pendingFormationTakeoff(triggers:MissionEvent[],s:Row){
  if(!triggers.length||!triggers.every(e=>e.kind==='own_aircraft_took_off'))return false;
  let latest=-Infinity;
  for(const e of triggers)if(e.simulation_s>latest)latest=e.simulation_s;
  if(!Number.isFinite(latest)||s.simulation_s<latest||s.simulation_s-latest>=takeoffSettleMaxSimS)return false;
  const byId=new Map<string,Row>((s.own_units??[]).map((u:Row)=>[u.actor_id,u]));
  const tookOff=new Set<string>(triggers.map(e=>e.actor_id).filter((id):id is string=>typeof id==='string'));
  const formations=new Set<string>();
  for(const e of triggers){
    const fd=typeof e.deck_actor_id==='string'?byId.get(e.deck_actor_id)?.tactical_state?.flight_deck:undefined;
    if(fd?.inoperable===true||fd?.disabled_by_mission===true||fd?.launches_disabled===true)return false;
    const unit=typeof e.actor_id==='string'?byId.get(e.actor_id):undefined;
    const fid=unit?.tactical_state?.formation_id;
    if(typeof fid==='string'&&fid)formations.add(fid);
  }
  if(!formations.size)return false;
  return (s.own_units??[]).some((u:Row)=>{
    if(u.tactical_state?.damage_state==='destroyed'||u.player_controlled===true||!isGroundedAircraft(u))return false;
    const fid=u.tactical_state?.formation_id;
    return typeof fid==='string'&&formations.has(fid)&&!tookOff.has(u.actor_id);
  });
}

/** Batch landing-only wakes up to a 4-aircraft return flight while recovery is still in progress. */
function pendingFlightLanding(triggers:MissionEvent[],s:Row,group?:Assignment){
  if(!triggers.length||triggers.length>=landingBatchMaxCount||!triggers.every(e=>e.kind==='own_aircraft_landed'))return false;
  let earliest=Infinity,latest=-Infinity;
  for(const e of triggers){
    if(e.simulation_s<earliest)earliest=e.simulation_s;
    if(e.simulation_s>latest)latest=e.simulation_s;
  }
  if(!Number.isFinite(latest)||s.simulation_s<latest||s.simulation_s-latest>=landingSettleGapSimS||s.simulation_s-earliest>=landingBatchMaxSimS)return false;
  const units:Row[]=s.own_units??[];
  const byId=new Map<string,Row>(units.map((u:Row)=>[u.actor_id,u]));
  for(const e of triggers){
    const deck=typeof e.deck_actor_id==='string'?byId.get(e.deck_actor_id):undefined;
    const fd=deck?.tactical_state?.flight_deck;
    if(deck?.tactical_state?.damage_state==='destroyed'||fd?.inoperable===true||fd?.disabled_by_mission===true)return false;
  }
  const operationalDeck=(u:Row)=>{
    if(u.tactical_state?.damage_state==='destroyed'||u.player_controlled===true)return false;
    const fd=u.tactical_state?.flight_deck;
    return !!fd&&fd.inoperable!==true&&fd.disabled_by_mission!==true;
  };
  if(!units.some(operationalDeck))return false;
  const hasActiveLandingDeck=units.some((u:Row)=>operationalDeck(u)&&u.tactical_state?.flight_deck?.landing_in_progress===true);
  const isAirborne=(u:Row)=>(u.kind===3||u.kind===4)&&u.tactical_state?.damage_state!=='destroyed'&&u.player_controlled!==true&&!isGroundedAircraft(u);
  const isReturning=(u:Row)=>isAirborne(u)&&isReturningToBase(u);
  if(!group)return hasActiveLandingDeck||units.some(isReturning);
  const owned=new Set(group.actors);
  const groupAir=units.filter((u:Row)=>owned.has(u.actor_id)&&isAirborne(u));
  return groupAir.some(isReturning)||(groupAir.length>0&&hasActiveLandingDeck);
}
const readOnlyTools=new Set(['read_report','read_changes','contact_info','lookup_reference','read_fuel_range','preview_engagement_range','sample_terrain']);
function isReadOnlyToolCall(block:{type:string;name?:string;arguments?:unknown}){
  if(block.type!=='toolCall'||typeof block.name!=='string')return true;
  if(readOnlyTools.has(block.name))return true;
  if(block.name==='formation'&&typeof block.arguments==='object'&&block.arguments!==null&&
    (block.arguments as {action?:{op?:unknown}}).action?.op==='inspect')return true;
  return false;
}
const staticEventUnitKeys=new Set([
  'vertical_presets','available_actions','doctrine_choices','emcon_choices','snorkel_choices','sonobuoy_mode_choices',
  'can_set_silent_running','can_set_doctrine','can_set_emcon','can_radio_identify','can_visual_identify',
  'can_cancel_action','can_jam','can_tanker','can_receive_fuel','maximum_speed_knots','navigation_scope','speed_scope',
  'engage_contact','resolved_auto_engagement','native_waypoint_options',
]);
const sensorPowerMapKeys=['sensor_power','radar_roles','sonar_modes'] as const;
const weaponMetaKeys=['weapon_type','target_roles','accepts_point','reference_range_nmi','reference_aa_range_nmi','also_air_defense','gun_window_sim_s'] as const;
function sameList(a:unknown,b:readonly string[]){return Array.isArray(a)&&a.length===b.length&&b.every((v,i)=>a[i]===v);}
function compactSensorControls(map:Record<string,Row>|null|undefined,kind:'power'|'sonar'):Record<string,unknown>|undefined{
  if(!map)return undefined;
  const entries=Object.entries(map);
  if(!entries.length)return undefined;
  const out:Record<string,unknown>={};
  for(const [sid,entry] of entries){
    const isGroup=sid.startsWith('sensor-group-')||sid.startsWith('radar-');
    const state=kind==='sonar'?entry.observed_mode:entry.observed_power;
    const defaultChoices=kind==='sonar'?(sid==='sensor-group-active-sonar'?['on','off']:['active','passive']):['on','off'];
    const isDefault=sameList(entry.choices,defaultChoices);
    if(isGroup&&isDefault){out[sid]=state;}
    else{
      const stateKey=kind==='sonar'?'observed_mode':'observed_power';
      out[sid]={...(isGroup?{}:{label:entry.label}),[stateKey]:state,...(isDefault?{}:{choices:entry.choices})};
    }
  }
  return out;
}
function sensorStateValue(entry:unknown,kind:'power'|'sonar'){
  if(typeof entry==='string')return entry;
  if(entry&&typeof entry==='object')return kind==='sonar'?(entry as Row).observed_mode??null:(entry as Row).observed_power??null;
  return null;
}
function sensorMetaEqual(a:unknown,b:unknown){
  if(typeof a==='string'&&typeof b==='string')return true;
  if(a&&typeof a==='object'&&b&&typeof b==='object'){
    return (a as Row).label===(b as Row).label&&JSON.stringify((a as Row).choices)===JSON.stringify((b as Row).choices);
  }
  return false;
}
function sameWeaponMeta(a:Row,b:Row){
  return weaponMetaKeys.every(m=>JSON.stringify(a[m])===JSON.stringify(b[m]));
}
function compactWeaponEntry(w:Row,ref?:Row){
  return {label:w.label,available_rounds:w.available_rounds,
    ...(w.ready_to_launch===false?{ready_to_launch:false}:ref?.ready_to_launch===false&&w.ready_to_launch!==false?{ready_to_launch:true}:{})};
}
function pruneSameClassFollowers(units:Row[]):Row[]{
  const byId=new Map<string,Row>(units.map(u=>[u.id,u]));
  return units.map(u=>{
    if(u.formation?.role!=='follower'||u.formation?.following_formation!==true||typeof u.formation?.leader_id!=='string')return u;
    const leader=byId.get(u.formation.leader_id);
    if(!leader||leader.id===u.id||leader.formation?.role==='follower'||!leader.class||leader.class!==u.class)return u;
    let changed=false;
    const next:Row={...u};
    if(u.vertical_presets!==undefined&&JSON.stringify(u.vertical_presets)===JSON.stringify(leader.vertical_presets)){
      delete next.vertical_presets;changed=true;
    }
    if(u.weapons&&typeof u.weapons==='object'&&leader.weapons&&typeof leader.weapons==='object'){
      const leaderWeapons=Object.values(leader.weapons as Record<string,Row>);
      const compactWeapons:Record<string,Row>={};
      let prunedAny=false;
      for(const [wid,w] of Object.entries(u.weapons as Record<string,Row>)){
        const byLabel=leaderWeapons.filter(lw=>lw.label===w.label);
        if(byLabel.length>0&&byLabel.every(lw=>sameWeaponMeta(w,lw))){compactWeapons[wid]=compactWeaponEntry(w);prunedAny=true;}
        else compactWeapons[wid]=w;
      }
      if(prunedAny){next.weapons=compactWeapons;changed=true;}
    }
    if(!changed)return u;
    if(u.vertical_presets===undefined&&leader.vertical_presets!==undefined)next.vertical_presets=null;
    return {...next,same_class_as:leader.id};
  });
}
function compactEventUnit(full:Row,baseline?:Row,leaderBaseline?:Row):Row{
  if(!baseline)return full;
  const out:Row={};
  for(const [key,value] of Object.entries(full)){
    if(staticEventUnitKeys.has(key)){
      const ref=Object.hasOwn(baseline,key)?baseline[key]:(key==='vertical_presets'&&baseline.same_class_as?leaderBaseline?.vertical_presets:undefined);
      if(JSON.stringify(value)!==JSON.stringify(ref))out[key]=value;
      continue;
    }
    if(key==='weapons'&&value&&typeof value==='object'&&!Array.isArray(value)&&baseline.weapons&&typeof baseline.weapons==='object'){
      const baseWeapons=baseline.weapons as Record<string,Row>;
      const leaderWeapons=baseline.same_class_as&&leaderBaseline?.weapons&&typeof leaderBaseline.weapons==='object'
        ?Object.values(leaderBaseline.weapons as Record<string,Row>):[];
      const compact:Record<string,Row>={};
      for(const [wid,w] of Object.entries(value as Record<string,Row>)){
        const bw=baseWeapons[wid];
        if(bw){
          const bwPruned=Boolean(baseline.same_class_as)&&weaponMetaKeys.every(m=>bw[m]===undefined);
          const sameMeta=bwPruned
            ?(()=>{const byLabel=leaderWeapons.filter(lw=>lw.label===w.label);return byLabel.length>0&&byLabel.every(lw=>sameWeaponMeta(w,lw));})()
            :sameWeaponMeta(w,bw);
          compact[wid]=sameMeta?compactWeaponEntry(w,bw):w;
        }else compact[wid]=w;
      }
      if(Object.keys(compact).length||Object.keys(baseWeapons).length)out.weapons=compact;
      continue;
    }
    if((key==='towed_arrays'||key==='towed_decoys')&&value&&typeof value==='object'&&!Array.isArray(value)&&baseline[key]&&typeof baseline[key]==='object'){
      const baseMap=baseline[key] as Record<string,Row>;
      const compact:Record<string,Row>={};
      for(const [sid,entry] of Object.entries(value as Record<string,Row>)){
        const prev=baseMap[sid];
        if(prev&&entry.label===prev.label&&JSON.stringify(entry.choices)===JSON.stringify(prev.choices)&&
          entry.minimum_deploy_knots===prev.minimum_deploy_knots&&entry.maximum_deploy_knots===prev.maximum_deploy_knots&&
          JSON.stringify(entry.search_depth_choices)===JSON.stringify(prev.search_depth_choices)){
          compact[sid]={observed_deployment:entry.observed_deployment,...(entry.powered!=null?{powered:entry.powered}:{}),
            ...(entry.observed_search_depth!==undefined?{observed_search_depth:entry.observed_search_depth}:{})};
        }else compact[sid]=entry;
      }
      if(Object.keys(compact).length||Object.keys(baseMap).length)out[key]=compact;
      continue;
    }
    if((sensorPowerMapKeys as readonly string[]).includes(key)&&value&&typeof value==='object'&&!Array.isArray(value)&&baseline[key]&&typeof baseline[key]==='object'){
      const baseMap=baseline[key] as Record<string,unknown>;
      const kind=key==='sonar_modes'?'sonar':'power';
      const stateKey=kind==='sonar'?'observed_mode':'observed_power';
      const compact:Record<string,unknown>={};
      for(const [sid,entry] of Object.entries(value as Record<string,unknown>)){
        const prev=baseMap[sid];
        if(prev!==undefined&&sensorMetaEqual(entry,prev)){
          const hasExplicitChoices=entry!==null&&typeof entry==='object'&&Object.hasOwn(entry as Row,'choices');
          const state=sensorStateValue(entry,kind);
          compact[sid]=hasExplicitChoices?{[stateKey]:state,choices:(entry as Row).choices}:state;
        }else compact[sid]=entry;
      }
      if(Object.keys(compact).length||Object.keys(baseMap).length)out[key]=compact;
      continue;
    }
    out[key]=value;
  }
  for(const key of staticEventUnitKeys){
    const hadKey=(Object.hasOwn(baseline,key)&&baseline[key]!==undefined&&baseline[key]!==null)
      ||(!Object.hasOwn(baseline,key)&&key==='vertical_presets'&&Boolean(baseline.same_class_as)&&leaderBaseline?.vertical_presets!=null);
    if(hadKey&&!Object.hasOwn(full,key)){
      out[key]=null;
    }
  }
  for(const key of ['sensor_power','radar_roles','sonar_modes','towed_arrays','towed_decoys'] as const){
    const baseMap=baseline[key];
    if(baseMap&&typeof baseMap==='object'&&Object.keys(baseMap as Record<string,unknown>).length>0&&!Object.hasOwn(full,key)){
      out[key]={};
    }
  }
  return out;
}
const round1=(v?:number)=>typeof v==='number'&&Number.isFinite(v)?Math.round(v*10)/10:v;
const round4=(v?:number)=>typeof v==='number'&&Number.isFinite(v)?Math.round(v*1e4)/1e4:v;
const roundInt=(v?:number)=>typeof v==='number'&&Number.isFinite(v)?Math.round(v):v;
const roundedPoint=(p?:Row)=>p&&{latitude_deg:round4(p.latitude_deg),longitude_deg:round4(p.longitude_deg)};
const assignments=defineDoc<{items:Assignment[]}>({kind:'commander.assignments',version:1,scope:'conversation',history:'latest',fork:'initial',initial:()=>({items:[]}),checkpointWhen:()=>false});
const exactEngagementId=reportedId('Exact owned engagement task_id from active_tasks.');
const fittedWeaponId=reportedId('Fitted weapon_id from this unit’s weapons.');
const positionedTrackId=reportedId('Track id with a current position_estimate.');
export const markContactToolArgs=obj({track_id:trackId,affiliation:oneOf(knownAffiliations)});
const actArgs=(opposing:boolean)=>obj({
  actor_id:opt(actorId),
  actor_ids:opt(arr(actorId,{minItems:1,maxItems:16,uniqueItems:true,description:'Batch target IDs (supported by set_doctrine; provide actor_id or actor_ids, not both).'})),
  action:union([
  ...(opposing?[]:[obj({op:lit('radio_identify',{description:'Hail from actor_id (any surfaced/airborne unit). Range is LOS + 1.2x radio horizon (~24 nmi ship-to-ship; much farther with altitude). communication_failed means out of range/no LOS, not a refusal. In-range hails can disclose the caller. Read radio_results for outcomes and any immediate plot identification on reply_received.'}),track_ids:arr(trackId,{minItems:1,maxItems:radioBatchLimit,uniqueItems:true})})]),
  obj({op:lit('visual_identify'),track_id:positionedTrackId}),
  obj({op:lit('jam',{description:'Aim offensive ECM (bounded by range, horizon/LOS, and jam cone). Set target to {"track_id":"..."} to track a contact, or coordinates / contact_estimate / area_center for a fixed point. Verify active_jamming in the next observation (observed_emcon can stay on while radars remain off).'}),target:targetRef}),obj({op:lit('cancel_action'),action:oneOf(['visual_identify','jam'])}),
  obj({op:lit('set_unit_speed',{description:'Set speed in knots along the current heading or route (use plan to relocate or withdraw a loitering unit). Aircraft speed is clamped by altitude/performance; submarine speed is capped while silent_running is on.'}),speed_knots:num()}),
  obj({op:lit('set_vertical_preset',{description:'Change altitude/depth preset immediately; also updates queued waypoint heights/depths.'}),preset_id:reportedId('Preset ID from this unit’s vertical_presets.')}),
  obj({op:lit('silent_running',{description:'Submarine cavitation-avoidance speed cap; separate from EMCON/sensors.'}),state:oneOf(['on','off'])}),
  obj({op:lit('set_doctrine',{description:'Set weapons posture and/or standing orders present in resolved_auto_engagement. Provide at least one field; omit fields to leave unchanged. Pass top-level actor_ids (up to 16) to apply the same update across a flight, formation, or package in one call.'}),
    value:opt(oneOf(doctrineValues,{description:'Weapons posture from doctrine_choices. Verify observed_doctrine and resolved_auto_engagement.auto_attack_surface.'})),
    sprint_and_drift:opt(bool({description:'Surface ships (when in resolved_auto_engagement): cycle 10m Full sprint (towed sonar retracted) and 2m 1/3 drift (passive towed sonar deployed) along waypoint routes.'})),
    allow_alignment:opt(bool({description:'Surface ships (when in resolved_auto_engagement): allow (true) or forbid (false) automatic turns to unmask weapon firing arcs.'})),
    aa_salvo_size:opt(oneOf(aaSalvoSizes,{description:'Player ships (when in resolved_auto_engagement): automatic SAM salvo size per air/missile target.'})),
    fighters_engage_ashm:opt(bool({description:'Player fighters (when in resolved_auto_engagement): allow (true) or block (false) automatic anti-ship missile intercepts.'}))}),
  obj({op:lit('set_emcon',{description:'on silences emitters, stops offensive jamming, and retracts active towed sonars/decoys; off clears EMCON without re-enabling sensors (enabling an active radar/sonar/ECM also clears EMCON).'}),state:oneOf(emconStates)}),obj({op:lit('set_submarine_mast'),action:oneOf(snorkelActions)}),
  obj({op:lit('set_sensor_power',{description:'Toggle sensor group or device power. Enabling an active emitter clears EMCON; submerged submarine masts require periscope depth and Sea State <= 5.'}),setting_id:reportedId('Setting ID from this unit’s sensor_power.'),state:oneOf(powerStates)}),obj({op:lit('set_radar_role',{description:'Toggle air- or surface-search radars. Enabling clears EMCON; submerged submarine masts require periscope depth and Sea State <= 5.'}),role:oneOf(radarRoles),state:oneOf(powerStates)}),
  obj({op:lit('set_sonar_mode'),setting_id:reportedId('Setting ID from this unit’s sonar_modes.'),mode:oneOf(sonarModes,{description:'Use this setting’s choices (on/off for the active-sonar group; active/passive for a device).'})}),
  obj({op:lit('set_towed_array'),system_id:reportedId('System ID from this unit’s towed_arrays.'),state:opt(oneOf(arrayActions,{description:'Physical deploy/retract within reported deploy speed, altitude, and water-depth bounds.'})),search_depth:opt(oneOf(towedSearchDepths,{description:'Optional towed/VDS/dipping sonar layer depth (above_layer or below_layer). May be set alone or together with state: "deploy".'}))}),
  obj({op:lit('set_towed_decoy'),system_id:reportedId('System ID from this unit’s towed_decoys.'),state:oneOf(arrayActions,{description:'Deploy or retract a fitted towed torpedo decoy within reported deploy speed and water-depth bounds. Deploying clears EMCON; EMCON on retracts it.'})}),
  obj({op:lit('set_sonobuoy_mode',{description:'Aircraft-wide depth mode for future sonobuoy drops.'}),mode:oneOf(sonobuoyModes)}),
  ...weaponActions,
  ...movementActions,
  obj({op:lit('release_engagement',{description:'Cancel one commander-owned engagement listed in active_tasks (omit task_id if only one exists). Use cease_fire to stop native engagements.'}),task_id:opt(exactEngagementId)}),
  obj({op:lit('cease_fire',{description:'Clear this unit’s attack work, including attack waypoints; stop offensive jamming and laser guidance; cancel active visual_identify and return_to_base orders; set Weapons Tight. Use plan to order withdrawal, or act with return_to_base for recovery.'})}),
  obj({op:lit('formation_cease_fire',{description:'Address the leader to stop native formation attacks without recall (preserves weapons posture; independent members may continue).'})}),
])});
export const actToolArgs=actArgs(false);
const opposingActToolArgs=actArgs(true);
export const controlWireTorpedoToolArgs=obj({...unitArgs,
  shot_id:opt(reportedId('On-wire torpedo shot_id from own_weapons_in_flight. Optional when actor_id has exactly one active on-wire torpedo.')),
  depth_ft:opt(num({minimum:0,maximum:10000,description:'Optional ordered run/search depth in feet (requires can_control_wire_depth: true).'})),
  speed_knots:opt(num({exclusiveMinimum:0,description:'Optional speed in knots from wire_speed_options_knots (speeds above wire_max_speed_knots break the wire).'})),
  cut_wire:opt(bool({description:'Optional: true cuts the guidance wire (e.g., before going flank speed to evade).'})),
});
export function validateActInput(args:Row){
  const hasSingle=args.actor_id!==undefined,hasBatch=args.actor_ids!==undefined;
  if(hasSingle===hasBatch)throw Error('Provide actor_id, or actor_ids for set_doctrine (not both)');
  if(hasBatch&&args.action?.op!=='set_doctrine')throw Error('actor_ids is only supported for set_doctrine');
  if(args.action?.op==='jam'&&!args.action.target)
    throw Error('jam requires target: {"track_id":"..."} or a point ({"latitude_deg":...,"longitude_deg":...})');
  if(args.action?.op==='set_towed_array'){
    if(args.action.state===undefined&&args.action.search_depth===undefined)
      throw Error('Provide state and/or search_depth for set_towed_array');
    if(args.action.state==='retract'&&args.action.search_depth!==undefined)
      throw Error('Cannot combine state: "retract" with search_depth');
  }
  if(args.action?.op==='set_doctrine'&&args.action.value===undefined&&args.action.sprint_and_drift===undefined&&
    args.action.allow_alignment===undefined&&args.action.aa_salvo_size===undefined&&args.action.fighters_engage_ashm===undefined)
    throw Error('Provide a doctrine value or at least one standing order field for set_doctrine');
}
export function validateWireTorpedoInput(args:Row){
  if(args.depth_ft===undefined&&args.speed_knots===undefined&&args.cut_wire!==true)
    throw Error('Provide at least one of depth_ft, speed_knots, or cut_wire: true');
}
function availableActions(u:Row,r:Row){
  const choices=(entries?:Row)=>Object.values(entries??{}).some((v:Row)=>v.choices?.length||v.search_depth_choices?.length);
  const stores=u.surface_weapons,canEngage=stores?.known&&stores.remaining_request_budget>0&&u.engage_contact?.availability===2;
  const usableWeapon=(w:Row)=>w.ready_to_launch!==false&&(w.available_rounds==null||w.available_rounds>0)&&w.weapon_type!=='Chaff'&&w.weapon_type!=='Noisemaker';
  const hasTrackWeapon=canEngage&&stores.entries.some((w:Row)=>usableWeapon(w)&&w.weapon_type!=='Sonobuoy'&&w.weapon_type!=='MOSS');
  const hasPointWeapon=canEngage&&stores.entries.some((w:Row)=>usableWeapon(w)&&w.accepts_point);
  const releasable=u.cancel_own_task?.availability===2&&u.owned_tasks_known;
  const hasTask=(...kinds:number[])=>releasable&&u.owned_tasks?.some((t:Row)=>kinds.includes(t.kind));
  const leader=r.formation.role==='leader',native=u.tactical_state?.native_actions;
  return [
    [r.speed_scope,'set_unit_speed'],[r.navigation_scope||u.native_route?.length,'plan'],[canOrderRefuel(u),'refuel'],
    [r.formation?.can_return_to_station,'return_to_station'],[r.can_return_to_base,'return_to_base'],[r.can_cancel_rtb,'cancel_rtb'],[r.vertical_presets,'set_vertical_preset'],
    [r.can_set_silent_running,'silent_running'],[r.can_set_doctrine,'set_doctrine'],[r.emcon_choices?.length,'set_emcon'],[r.snorkel_choices?.length,'set_submarine_mast'],
    [choices(r.sensor_power),'set_sensor_power'],[choices(r.radar_roles),'set_radar_role'],[choices(r.sonar_modes),'set_sonar_mode'],[choices(r.towed_arrays),'set_towed_array'],[choices(r.towed_decoys),'set_towed_decoy'],
    [r.sonobuoy_mode_choices?.length,'set_sonobuoy_mode'],
    [r.can_radio_identify,'radio_identify'],[r.can_visual_identify,'visual_identify'],[r.can_cancel_action,'cancel_action'],[r.can_jam,'jam'],
    [hasTrackWeapon,'attack_track'],[hasTrackWeapon||hasPointWeapon,'engage'],
    [canEngage&&stores.entries.some((w:Row)=>w.available_rounds>0&&((w.weapon_type==='Chaff'&&w.ready_to_launch!==false)||w.weapon_type==='Noisemaker'||([3,4].includes(u.kind)&&w.weapon_type==='Sonobuoy'))),'deploy_store'],
    [hasTask(5),'release_engagement'],[hasTask(1),'release_route'],
    [r.formation.id,'detach'],[r.formation.id&&leader,'set_control_mode'],[r.formation.id&&leader,'disband'],[r.formation.id&&leader,'merge'],[r.formation.role==='independent','join'],
    [native?.includes('cease_fire'),'cease_fire'],[leader&&native?.includes('formation_cease_fire'),'formation_cease_fire'],
  ].filter(([available])=>available).map(([,name])=>name as string);
}
export function workingCompaction(window:number,totalSlots?:number){
  const reserve=Math.min(16384,Math.floor(window/8));
  const threshold=Math.floor(window*0.8);
  const keepRecent=Math.min(32000,Math.floor(window/4));
  if(totalSlots===1){
    // Single-slot local servers contend on slot 0 during concurrent background compaction; compact cleanly between turns instead.
    return {reserveTokens:Math.max(reserve,window-threshold),backgroundTokens:0,keepRecentTokens:keepRecent};
  }
  return {reserveTokens:reserve,backgroundTokens:window-reserve-threshold,keepRecentTokens:keepRecent};
}
export function effectiveCompactionSlots(settings:Settings,detectedSlots?:number){
  if(settings.singleCommander&&settings.singleCommanderSlots!==undefined){
    return settings.singleCommanderSlots==='single'?1:2;
  }
  return detectedSlots;
}
export function roleAgent(settings:Settings,role:Role,window:number,instructions:string,totalSlots?:number):AgentChange{
  const p=resolveProfile(settings,role);
  return {model:{provider:p.provider,modelId:p.model},thinkingLevel:p.effort==='default'?null:p.effort as AgentChange['thinkingLevel'],instructions,
    compaction:workingCompaction(window,effectiveCompactionSlots(settings,totalSlots))};
}
function missionAreas(areas?:Row){
  if(!areas)return null;
  return {known:areas.known,reason_code:areas.reason_code,by_id:areas.known?Object.fromEntries(areas.entries.map((a:Row)=>[a.area_id,{
    label:a.label??null,center:roundedPoint(a.center),radius_nmi:round1(a.radius_nmi)??null,moving:a.moving,completed:a.completed}])):null};
}
function mapAnnotations(annotations?:Row){
  if(!annotations?.known||!Array.isArray(annotations.entries)||!annotations.entries.length)return undefined;
  return Object.fromEntries(annotations.entries.map((a:Row)=>[a.annotation_id,{
    kind:a.kind,source:a.source,
    ...(a.label?{label:a.label}:{}),
    ...(a.zone_type?{zone_type:a.zone_type}:{}),
    ...(a.center?{center:roundedPoint(a.center)}:{}),
    ...(Number.isFinite(a.radius_nmi)?{radius_nmi:a.radius_nmi}:{}),
    ...(Number.isFinite(a.radius_x_nmi)?{radius_x_nmi:a.radius_x_nmi}:{}),
    ...(Number.isFinite(a.radius_z_nmi)?{radius_z_nmi:a.radius_z_nmi}:{}),
    ...(Number.isFinite(a.width_nmi)?{width_nmi:a.width_nmi}:{}),
    ...(Number.isFinite(a.height_nmi)?{height_nmi:a.height_nmi}:{}),
    ...(Number.isFinite(a.bearing_deg)?{bearing_deg:a.bearing_deg}:{}),
    ...(Array.isArray(a.points)&&a.points.length?{points:a.points.map(roundedPoint)}:{}),
    ...(Number.isFinite(a.altitude_ft)?{altitude_ft:a.altitude_ft}:{}),
    ...(a.moving===true?{moving:true}:{}),
  }]));
}
const inheritedRouteGuidance='Owned units with source "scenario" or "native" legs in waypoint_queue automatically apply each leg’s listed speed and vertical/altitude_ft/depth_ft when that leg starts, and its emcon/sensor/posture/attack/finish orders on arrival—overwriting earlier act tweaks. Keep an inherited route if it matches your intent, or replace it with plan so your own speed, depth/altitude, and emission profile persist across waypoints.';
function inheritedRouteNote(ownUnits:Row[],ownerName?:string){
  if(!ownerName)return undefined;
  return ownUnits.some(u=>u.commander===ownerName&&Array.isArray(u.waypoint_queue)&&
    u.waypoint_queue.some((w:Row)=>w?.source==='scenario'||w?.source==='native'))?inheritedRouteGuidance:undefined;
}
function fallbackWaypoints(unit:Row){
  if(unit.platform_controls?.route_from_queue===true)return undefined;
  const points=unit.platform_controls?.waypoints??unit.tactical_state?.waypoints;
  const queue=unit.waypoint_queue;
  if(points==null||queue?.length!==points.length)return points;
  const duplicate=points.every((point:Row,index:number)=>{
    const queued=queue[index].point;
    return queued!=null&&queued.latitude_deg===point.latitude_deg&&queued.longitude_deg===point.longitude_deg;
  });
  return duplicate?undefined:points;
}
function roundEventTime(e:Row){return typeof e?.simulation_s==='number'?{...e,simulation_s:round1(e.simulation_s)}:e;}
function roundWaypoints(list?:Row[]|null){
  if(!Array.isArray(list)||!list.length)return undefined;
  return list.map((w:Row)=>{
    if(!w||typeof w!=='object')return w;
    if(w.point||w.attack?.point){
      return {...w,
        ...(w.point?{point:roundedPoint(w.point)}:{}),
        ...(w.attack?.point?{attack:{...w.attack,point:roundedPoint(w.attack.point)}}:{})};
    }
    return w.latitude_deg!==undefined?roundedPoint(w):w;
  });
}
function projectPlayerUnit(u:Row,includeDeckStores:boolean,deckMode:DeckReportMode|boolean='full'){
  const tasks=u.owned_tasks?.length?Object.fromEntries(u.owned_tasks.map((t:Row,i:number)=>{const {task_id,...rest}=reportedReceipt(t);return [typeof task_id==='string'&&task_id?task_id:String(i),rest];})):undefined;
  const rawSensorPower=sensorPowerReport(u),rawRadarRoles=radarRoleReport(u),rawSonarModes=sonarModeReport(u),rawTowedArrays=towedArrayReport(u);
  const compactPower=compactSensorControls(rawSensorPower.sensor_power,'power');
  const compactRadar=compactSensorControls(rawRadarRoles.radar_roles,'power');
  const compactSonar=compactSensorControls(rawSonarModes.sonar_modes,'sonar');
  const towedArrays=rawTowedArrays.towed_arrays&&Object.keys(rawTowedArrays.towed_arrays).length?rawTowedArrays.towed_arrays:undefined;
  const vertical=verticalReport(u),silent=silentRunningReport(u),towedDecoys=towedDecoyReport(u);
  const air=u.kind===3||u.kind===4,rtb=air&&isReturningToBase(u),sonobuoyMode=air?sonobuoyModeReport(u):{};
  const criticalEffects=u.tactical_state?.critical_effects;
  const doctrine=doctrineReport(u);
  const emcon=emconReport(u);
  const snorkel=snorkelReport(u);
  const navigationScope=u.navigation?.availability===2&&u.maximum_waypoints>=1?movementScope(u):null;
  const speedScope=u.speed?.availability===2?movementScope(u):null;
  const fallbackPts=roundWaypoints(fallbackWaypoints(u));
  const rawForActions={...vertical,...silent,...doctrine,...emcon,...snorkel,...rawSensorPower,...rawRadarRoles,...rawSonarModes,...rawTowedArrays,...towedDecoys,
    can_radio_identify:canRadioIdentify(u),can_visual_identify:canVisualIdentify(u),can_cancel_action:canCancelAction(u),formation:formationReport(u),
    ...(air?{can_return_to_base:canReturnToBase(u),...(rtb?{can_cancel_rtb:canCancelRtb(u)}:{}),...sonobuoyMode}:{}),
    can_jam:canJam(u),navigation_scope:navigationScope,speed_scope:speedScope};
  const actions=availableActions(u,rawForActions);
  const r={id:u.actor_id,name:u.identity?.display_name,class:u.identity?.class_label,...vertical,...deckReport(u,includeDeckStores,deckMode),...silent,
    ...doctrine,...emcon,...snorkel,
    ...(compactPower?{sensor_power:compactPower}:{}),
    ...(compactRadar?{radar_roles:compactRadar}:{}),
    ...(compactSonar?{sonar_modes:compactSonar}:{}),
    ...(towedArrays?{towed_arrays:towedArrays}:{}),
    ...towedDecoys,
    ...(u.radio_identify?{can_radio_identify:rawForActions.can_radio_identify}:{}),can_visual_identify:rawForActions.can_visual_identify,can_cancel_action:rawForActions.can_cancel_action,
    formation:rawForActions.formation,speed_knots:round1(u.speed_knots),command_speed_knots:round1(u.platform_controls?.command_speed_knots),position:roundedPoint(u.position),
    ...storeReport(u),...(air?{can_return_to_base:rawForActions.can_return_to_base,
      ...(rtb?{can_cancel_rtb:rawForActions.can_cancel_rtb}:{}),
      fuel_remaining_pct:round1(u.tactical_state?.fuel_remaining_pct)??null,
      ...(u.tactical_state?.fuel_range?.basis==='unlimited'?{fuel_unlimited:true}:{}),
      ...(u.tactical_state?.refuel?{refuel:u.tactical_state.refuel}:{}),
      ...(u.tactical_state?.tanker?{tanker:u.tactical_state.tanker}:{}),...sonobuoyMode}:{}),
    damage_state:u.tactical_state?.damage_state??'unknown',
    ...(criticalEffects==null?{critical_effects:null}:criticalEffects.length?{critical_effects:criticalEffects}:{}),
    electronic_warfare:electronicWarfare(u,true),...activeJammingReport(u),...activeVisualIdentifyReport(u),
    ...(u.air_defense_busy===true?{air_defense_busy:true}:{}),
    ...(u.resolved_auto_engagement?{resolved_auto_engagement:u.resolved_auto_engagement}:{}),
    ...(u.native_engagements?.length?{native_engagements:u.native_engagements}:{}),
    ...(u.native_engagements_truncated===true?{native_engagements_truncated:true}:{}),
    can_jam:rawForActions.can_jam,maximum_speed_knots:round1(u.maximum_speed_knots),observed_heading_deg:roundInt(u.tactical_state?.heading_deg),
    ...(u.tactical_state?.course_terrain?{course_terrain:u.tactical_state.course_terrain}:{}),
    observed_activity:u.platform_controls?.activity??u.tactical_state?.activity??null,
    ...(u.tactical_state?.activity_target_track_id?{activity_target_track_id:u.tactical_state.activity_target_track_id}:{}),
    ...(u.tactical_state?.activity_reason?{observed_activity_reason:u.tactical_state.activity_reason}:{}),
    ...(tasks?{active_tasks:tasks}:{}),
    ...(u.owned_tasks_known===false?{active_tasks_known:false}:{}),
    ...(fallbackPts?{queued_waypoints:fallbackPts}:{}),
    ...(navigationScope?{navigation_scope:navigationScope}:{}),
    ...(speedScope?{speed_scope:speedScope}:{})};
  return {...r,available_actions:actions};
}
export function playerReport(snapshot:Row,motion?:(contact:Row)=>Row|undefined,includeDeckStores=false,deckMode:DeckReportMode|boolean='full'){
  const annotations=mapAnnotations(snapshot.map_annotations);
  const contactEvents=snapshot.battlefield_events?.filter((e:Row)=>e.kind==='contact_destroyed'&&e.track_id).map(roundEventTime);
  return {simulation_s:round1(snapshot.simulation_s),simulation_rate:snapshot.simulation_rate,snapshot_sequence:snapshot.snapshot_sequence,
  objectives:snapshot.player_objectives?.entries?.map((e:Row)=>({objective_id:e.objective_id,name:e.text_chunks?.join(''),state:e.state,reported_state:reportedObjectiveState(e.state)})),
  mission_reports:snapshot.mission_reports?.map((r:Row)=>({kind:r.kind,text:stripRichText(r.text_chunks.join('')),time:r.time??null,truncated:r.truncated??false}))??null,
  mission_areas:missionAreas(snapshot.mission_areas),
  ...(annotations?{map_annotations:annotations}:{}),
  own_units:snapshot.own_units.map((u:Row)=>projectPlayerUnit(u,includeDeckStores,deckMode)),
    reported_contacts:snapshot.contacts.length,contacts:contactsByTrack(snapshot.contacts,snapshot.simulation_s,motion),
   recent_contact_events:contactEvents??null};}

const defaultTiming:{deadlineMs:number;delayedMs:number;backoffMs:number;streamAware?:boolean}={deadlineMs:requestDeadlineMs,delayedMs:60_000,backoffMs:2000,streamAware:true};
export async function openTheater(live:LiveSession,data:string,models:Models,settings:MatchSettings,session:string,wallSeconds=()=>performance.now()/1000,timing=defaultTiming){
  const link=live.snapshot?.session_id,openingEpoch=live.playEpoch;
  const singleCommander=settings.singleCommander===true;
  const timeoutOverrideMs=singleCommander&&settings.singleCommanderTimeoutSeconds!==undefined?settings.singleCommanderTimeoutSeconds*1000:undefined;
  const delayedMs=timeoutOverrideMs!==undefined?Math.min(timing.delayedMs,Math.floor(timeoutOverrideMs/2)):timing.delayedMs;
  const reviewMode=live.opposing?'opponent':'player';
  const theaterInstructions=singleCommander?singleCommanderPolicy(live.opposing):theaterPolicy(live.opposing),taskInstructions=(name:string,taskRole:TaskRole)=>taskPolicy(name,taskRole,live.opposing);
  const fresh=()=>{if(live.state.session!==session||!live.snapshot||live.snapshot.session_id!==link)throw Error('Match is no longer attached');return live.snapshot;};
  const record=(event:ChatLine['event'],text:string,data?:Row,thread='Theater')=>{if(live.state.session!==session)return;live.reportChat({event,text,data,session,thread,simulation_s:live.snapshot?.simulation_s??0});};
  const result=(data:unknown)=>({output:[{type:'text' as const,text:JSON.stringify(data)}]});
  let harness:Harness,root:Conversation;
  const conversationRoles=new Map<ConversationId,Role>();
  const roleFor=(id:ConversationId):Role=>conversationRoles.get(id)??'theater';
  // Admission and roster transfer touch the same ownership boundary. Serialize only
  // these short operations, never the trip, native feedback or another model turn.
  let leaseTail=Promise.resolve();function withLease<T>(fn:(epoch:number)=>Promise<T>,epoch=live.playEpoch){
    const op=leaseTail.then(()=>{requirePlay(epoch);return fn(epoch);});leaseTail=op.then(()=>{},()=>{});return op;
  }
  const reviewInterval=(role:Role)=>resolveProfile(settings,role).reviewIntervalSeconds;
  const rosterInterval=(groups:Assignment[])=>groups.reduce((min,g)=>Math.min(min,reviewInterval(assignmentRole(g))),settings.theater.reviewIntervalSeconds);
  const hasOperationalUnits=(s:Row,group:Assignment,unitsById?:Map<string,Row>)=>group.actors.some(actorId=>{
    const unit=unitsById?unitsById.get(actorId):s.own_units.find((u:Row)=>u.actor_id===actorId);
    return unit!==undefined&&unit.tactical_state?.damage_state!=='destroyed';
  });
  const clock=new ReviewClock(live.opposing?0.5:0),inFlight=new Map<ConversationId,number>(),
    missionEvents=new MissionEvents((s,c)=>displayContactMotion(c,live.contactHistory.motion.read(s,c)).speedKnots,singleCommander),
    eventCursors=new Map<ConversationId,number>();let stopped=false,dispatching=false;
  let playRun=withCancel(ctx),quiescing:Promise<void>|undefined,pauseFailed=false;
  const admitting=new Set<Promise<unknown>>();
  const playing=(epoch=live.playEpoch)=>!stopped&&!quiescing&&!pauseFailed&&live.playEnabled&&epoch===live.playEpoch&&live.state.session===session&&live.snapshot?.session_id===link;
  function requirePlay(epoch:number){if(!playing(epoch))throw Error('AI Commander is off or changing mode');return playRun.context;}
  function customInstructions(key:Role){
    const text=resolveProfile(settings,key).instructions.trim();return text?`\n\nAdditional commander instructions:\n${text}`:'';
  }
  function role(key:Role,instructions:string,custom=true){
    const p=resolveProfile(settings,key),model=models.getModel(p.provider,p.model);
    if(!model)throw Error(`Selected ${key} model unavailable: ${p.provider} / ${p.model}`);
    return roleAgent(settings,key,model.contextWindow,instructions+(custom?customInstructions(key):'')+missionOpening,endpointTotalSlots(models,p.provider));
  }
  let cachedRoster:Assignment[]|undefined;
  const current=async()=>{if(cachedRoster!==undefined)return cachedRoster;return cachedRoster=((await harness.snapshot(assignments,root.id,ctx))?.items??[]);};
  const playerExcluded=(s:Row)=>new Set<string>(s.own_units.filter((u:Row)=>u.player_controlled===true).map((u:Row)=>u.actor_id));
  const isPlayerControlled=(s:Row,actor:string)=>s.own_units.some((u:Row)=>u.actor_id===actor&&u.player_controlled===true);
  const actorDestroyed=(s:Row,actor:string,unit?:Row)=>{
    const u=unit??s.own_units.find((x:Row)=>x.actor_id===actor);
    return u?.tactical_state?.damage_state==='destroyed'||missionEvents.isDestroyed(actor)||
      (s.battlefield_events??[]).some((e:Row)=>e.kind==='own_unit_destroyed'&&e.actor_id===actor);
  };
  const actorLanded=(s:Row,actor:string)=>
    missionEvents.isLanded(actor)||(s.battlefield_events??[]).some((e:Row)=>e.kind==='own_aircraft_landed'&&e.actor_id===actor);
  function assertControl(all:Assignment[],owner:ConversationId|undefined,actor:string){
    const s=fresh(),unit=s.own_units.find((u:Row)=>u.actor_id===actor);
    if(actorDestroyed(s,actor,unit))throw Error('Unit is destroyed');
    if(!unit){
      if(actorLanded(s,actor))throw Error('Unit has already landed');
      throw Error('Unit is not on the current plot (destroyed, landed, or unknown)');
    }
    const members=(formationMembers(s,actor)??[actor]).filter(id=>s.own_units.some((u:Row)=>u.actor_id===id&&u.tactical_state?.damage_state!=='destroyed'));
    if(members.some(id=>isPlayerControlled(s,id)))throw Error('Unit or native formation is excluded from AI commanders under direct player control');
    if(members.some(id=>ownerOf(all,id)!==owner))throw Error('Unit or native formation belongs to a different commander');
  }
  const copyRoster=(items:Assignment[])=>items.map(({id,name,role:taskRole,order,actors})=>({id,name,role:assignmentRole({role:taskRole}),order,actors:[...actors]}));
  async function scope(id:ConversationId){const all=await current();const assignment=all.find(g=>g.id===id);if(!assignment&&id!==root.id)throw Error('Assignment ended');return {all,assignment,name:assignment?.name??'Theater'};}
  async function readScope(id:ConversationId){
    const epoch=live.playEpoch;requirePlay(epoch);
    const requester=(await harness.snapshot(workerOwner,id,ctx))?.requester;
    const result=await scope(requester??id);requirePlay(epoch);return {...result,worker:requester!==undefined};
  }
  const lastAnswer=new Map<ConversationId,EntryId>();
  const reportedFailures=new Map<ConversationId,Set<Submission['id']>>();
  let requestTick:()=>void;
  type WarningBatch={warnings:MissionEvent[];pending?:Submission;withdrawing?:boolean};
  const queuedWarnings=new Map<ConversationId,WarningBatch>();
  function withdrawStaleWarning(batch:WarningBatch){
    if(!batch.pending||batch.withdrawing||!batch.warnings.some(e=>missionEvents.retiredWarning(e)))return;
    // Pi withdraws only this unplaced input. Surviving threats remain unheard for the next dispatch.
    batch.withdrawing=true;
    void batch.pending.abort(ctx).catch(()=>{batch.withdrawing=false;});
  }
  const terminatedRefusalAnswers=new Set<EntryId>();
  function failureDetailText(value:unknown){
    if(typeof value!=='string')return undefined;
    const cleaned=value.replace(/\s+/g,' ').trim();
    if(!cleaned)return undefined;
    return cleaned.length>400?cleaned.slice(0,399).trimEnd()+'…':cleaned;
  }
  function settleTurn(id:ConversationId){const n=inFlight.get(id)??0;if(n<=1)inFlight.delete(id);else inFlight.set(id,n-1);}
  async function relayReply(c:Conversation,thread:string,submitted:Submission,model:string,placement:PromptPlacement,epoch:number,placed?:()=>void,finished?:()=>void,review?:{clockGen:number;resetGen:number}){
    let primary=submitted.id,previous='',failureDetail:string|undefined;
    const meta=()=>({submission:primary,model});
    const recordFailure=(text:string,extra?:Row)=>{
      let seen=reportedFailures.get(c.id);
      if(seen?.has(primary))return;
      if(!seen){seen=new Set();reportedFailures.set(c.id,seen);}
      seen.add(primary);
      if(seen.size>32){const oldest=seen.values().next().value;if(oldest!==undefined)seen.delete(oldest);}
      record('agent_failure',text,{...meta(),...extra},thread);
    };
    function finishPlacement(next:'placed'|'not placed'){
      if(placement!=='queued')return;placement=next;
      if(next==='placed')placed?.();
      record('agent_prompt_status','',{submission:submitted.id,placement},thread);
    }
    function preview(state:Readonly<PiLiveState>){
      if(!playing(epoch))return;
      if(state.run?.inputs.includes(submitted.id)){
        finishPlacement('placed'); // Every input in Pi's run is placed, including coalesced follow-ups.
        // Pi can place several inputs in one run. Only its leading input publishes the draft.
        primary=state.run.inputs[0];if(primary!==submitted.id)return;
        const text=(state.generation?.message?.content??[]).filter(b=>b.type==='text').map(b=>sanitizeAssistantText(b.text).text).join('\n');
        if(text!==previous){previous=text;record('agent_partial',text,meta(),thread);}
      }else if(state.runFailure?.inputs.includes(submitted.id)){
        primary=state.runFailure.inputs[0];
        failureDetail??=failureDetailText(state.runFailure.detail);
      }
    }
    try{
      const watch=await harness.watchDoc(LiveDoc,c.id,ctx);
      let final:Awaited<ReturnType<Submission['wait']>>;
      try{
        if(watch){preview(watch.value);watch.start(async call=>{if(call.kind==='value')preview(call.value);});}
        final=await submitted.wait(ctx);
        if(watch)preview(watch.value);
      }finally{await watch?.stop();}
      if(stopped)return;
      // A fast settlement can outrun the live-doc watch. A terminal input with an entry was placed.
      if(final.status==='unanswered'&&final.reason==='superseded')return; // Replacement records both IDs; this is not a failed turn.
      if(final.type==='input')finishPlacement(final.entry!=null?'placed':'not placed');
      if(final.type==='input'&&final.status==='unanswered'&&final.reason==='aborted'&&final.entry==null&&queuedWarnings.get(c.id)?.pending===submitted){
        // Recheck surviving threats after the conversation is released in finally.
        if(playing(epoch))queueMicrotask(requestTick);
        return;
      }
      if(final.status!=='done'||final.type!=='input'){
        const reason=final.status==='unanswered'?final.reason:final.status;
        let detail=(final.status==='unanswered'?failureDetailText(final.detail):undefined)??failureDetail;
        if(primary===submitted.id||!detail){
          const liveState=await harness.snapshot(LiveDoc,c.id,ctx).catch(()=>undefined);
          if(liveState?.runFailure?.inputs.includes(submitted.id)){
            primary=liveState.runFailure.inputs[0];
            detail??=failureDetailText(liveState.runFailure.detail);
          }
        }
        recordFailure(detail?`Turn ended: ${reason} — ${detail}`:`Turn ended: ${reason}`,{reason,...(detail?{detail}:{})});return;
      }
      const answer=await c.commit(tx=>tx.entry(AssistantEntry,final.answer),ctx);
      if(stopped||lastAnswer.get(c.id)===final.answer)return;
      lastAnswer.set(c.id,final.answer);
      if(terminatedRefusalAnswers.delete(final.answer))return;
      const report=answer?.model?.at(-1);
      const completedCleanly=report?.role==='assistant'&&report.stopReason==='stop';
      if(playing(epoch)&&completedCleanly){
        if(review&&clock.has(c.id)&&clock.generation===review.clockGen&&clock.resetGeneration(c.id)===review.resetGen)
          clock.recordNoop(c.id,reviewInterval(roleFor(c.id)));
        live.reportCommanderTraffic(session,thread,report.content.filter(b=>b.type==='text').map(b=>b.text).join('\n'));
      }
      const output=(answer?.model??[]).flatMap(m=>m.role==='assistant'?m.content.filter(b=>b.type==='text').map(b=>b.text):[]).join('\n');
      record('agent_reply',output||'(No text output)',meta(),thread);
    }catch{if(!stopped)recordFailure('Turn interrupted');}
    finally{finished?.();settleTurn(c.id);}
  }
  async function deliver(c:Conversation,thread:string,text:string,id:string,sender:string,epoch:number,details?:{triggers?:MissionEvent[];scheduled?:boolean;idle?:boolean;assignmentUpdate?:boolean;placed?:()=>void;recover?:boolean;message?:OutgoingMessage;radioText?:string}){
    const context=requirePlay(epoch);fresh();
    const warnings=details?.triggers?.filter(isThreatWarning)??[];
    const hits=details?.triggers?.filter(e=>e.kind==='own_unit_hit')??[];
    const fixChanges=details?.triggers?.filter(isTargetFixEvent)??[];
    const generation=clock.generation;
    const owner=c.id===root.id?undefined:thread;
    const priority:WarningBatch|undefined=warnings.some(e=>missionEvents.shouldSteerWarning(e,owner))?{warnings}:undefined;
    if(priority)queuedWarnings.set(c.id,priority);
    const release=()=>{if(priority&&queuedWarnings.get(c.id)===priority)queuedWarnings.delete(c.id);};
    // Capture before submission: any action or coalesced event during this review invalidates the no-op.
    const review=details?.idle?{clockGen:generation,resetGen:clock.resetGeneration(c.id)}:undefined;
    const placed=()=>{
      missionEvents.acknowledgeWarnings(warnings,owner);
      missionEvents.acknowledgeHits(hits,owner);
      missionEvents.acknowledgeTargetFixChanges(fixChanges,owner);
      if(c.id!==root.id&&playing(epoch)&&generation===clock.generation&&!live.compressionHeld){
        const s=fresh(),roster=(cachedRoster??[]).filter(g=>hasOperationalUnits(s,g));
        const group=roster.find(g=>g.id===c.id);
        if(group){
          if(!review)clock.resetNoop(c.id);
          // A scoped event restarts the idle timer independently of the shared-picture cursor.
          // Preserve a missing deadline (catch-up owed) when only an interruption is placed.
          if(clock.has(c.id)||sender==='Theater'||details?.scheduled||details?.recover){
            const count=roster.length+1,base=reviewInterval(assignmentRole(group));
            clock.schedule(c.id,wallSeconds(),clock.backoffInterval(c.id,base),s.simulation_s,rosterInterval(roster),count);
          }
        }
      }
      release();details?.placed?.();
      if(details?.radioText!==undefined&&playing(epoch))live.reportCommanderTraffic(session,sender,details.radioText,thread);
    };
    inFlight.set(c.id,(inFlight.get(c.id)??0)+1);
    try{
      const message=details?.message;
      const admissionPending=message?admitMessage(harness,c,id,text,sender,fresh().simulation_s,message,context):
        c.submit({type:'input',requestId:id,content:text,whenBusy:details?.recover||priority?'steer':'followUp',
          ...(details?.assignmentUpdate?{entry:{kind:assignmentUpdateKind}}:{})},context)
          .then(submitted=>({submitted,duplicate:false,replaced:false,fallback:undefined as 'already_placed'|'not_pending'|undefined}));
      admitting.add(admissionPending);
      let accepted;try{accepted=await admissionPending;}finally{admitting.delete(admissionPending);}
      const {submitted,duplicate,replaced,fallback}=accepted;
      const admission=await submitted.status(ctx);
      const placement:PromptPlacement=admission.status==='queued'?'queued':admission.entry!=null?'placed':admission.status==='unanswered'&&admission.reason==='superseded'?'superseded':'not placed';
      const delivery:{mode?:OutgoingMessage['mode'];replaces_submission?:number}=message?{mode:message.mode,...(replaced&&message.replaces_submission!==undefined?{replaces_submission:message.replaces_submission}:{})}:{};
      const receipt={submitted_to:thread,submission:submitted.id,placement,...delivery,
        ...(fallback?{replaced:false,replacement_status:fallback,note:'Prior message was already placed; delivered as a new message.'}:{})};
      if(duplicate){settleTurn(c.id);return receipt;}
      if(placement==='placed')placed();
      if(priority&&placement==='queued'&&!details?.scheduled&&!details?.recover&&warnings.length===details?.triggers?.length){
        priority.pending=submitted;
        withdrawStaleWarning(priority); // A loss can arrive during admission.
      }
      if(replaced&&message?.replaces_submission!==undefined)record('agent_prompt_status','',{submission:message.replaces_submission,placement:'superseded',superseded_by:submitted.id},thread);
      const assignedRole=roleFor(c.id),config=resolveProfile(settings,assignedRole);
      const effectiveReviewInterval=c.id===root.id?config.reviewIntervalSeconds:clock.backoffInterval(c.id,config.reviewIntervalSeconds);
      record('agent_prompt',text,{sender,submission:submitted.id,placement,...delivery,...(message?.senderId==='operator'?{player_message:true}:{}),role:assignedRole,model:config.model,effort:config.effort,
        ...(priority?{priority:'urgent'}:{}),...(details?.scheduled?{review_interval_wall_s:effectiveReviewInterval}:{}),...(details?.idle?{review_kind:'idle'}:{}),...(details?.triggers?{triggering_events:details.triggers}:{})},thread);
      void relayReply(c,thread,submitted,config.model,placement,epoch,placed,release,review);return receipt;
    }catch(e){release();settleTurn(c.id);throw e;}
  }
  const submarineCommander=(id:ConversationId,all:Assignment[])=>singleCommander&&id===root.id?'Theater':all.find(g=>g.id===id&&g.role==='submarine')?.name;
  function projectSharedUnit(raw:Row,u:Row,owners:Map<string,string>,subCommander?:string){
    const playerOwned=raw.player_controlled===true;
    const commander=playerOwned?'Player':(owners.get(u.id)??'Theater');
    if(commander===subCommander&&canEvade(raw))u.available_actions.push('evade');
    const nativeRoute=roundWaypoints(raw.native_route);
    const waypointQueue=roundWaypoints(raw.waypoint_queue);
    return {...u,commander,...(u.flight_deck?{flight_deck:{...u.flight_deck,commander:playerOwned?'Player':'Theater'}}:{}),
      ...(nativeRoute?{native_route:nativeRoute}:{}),
      ...(waypointQueue?{waypoint_queue:waypointQueue}:{}),
      ...(raw.native_route_loop===true?{native_route_loop:true}:{}),
      ...(raw.tactical_state?.can_tanker===true?{can_tanker:true}:{}),
      ...(raw.tactical_state?.can_receive_fuel===true?{can_receive_fuel:true}:{}),
      ...(u.navigation_scope||raw.native_route?.length?{native_waypoint_options:nativeWaypointOptions(raw,u)}:{})};
  }
  function sharedReport(id:ConversationId,s:Row,all:Assignment[],includeDeckStores=false,deckMode:DeckReportMode|boolean='full'){
    const report=playerReport(s,c=>live.contactHistory.motion.read(s,c),includeDeckStores,deckMode),owners=new Map(all.flatMap(g=>g.actors.map(actor=>[actor,g.name] as const)));
    const subCommander=submarineCommander(id,all);
    const unitEvents=s.battlefield_events?.filter((e:Row)=>['own_unit_hit','own_unit_destroyed','waypoint_arrived','final_waypoint_reached','waypoint_finished_unconfirmed','attack_waypoint_triggered'].includes(e.kind)).map(roundEventTime);
    const unconfirmed=live.unconfirmedOrders();
    return {...report,own_units:report.own_units.map((u:Row,i:number)=>projectSharedUnit(s.own_units[i],u,owners,subCommander)),...storeObservations(s),recent_observed_takeoffs:takeoffReports(s),recent_observed_landings:landingReports(s),
      recent_unit_events:unitEvents??null,
      ...(s.battlefield_events_degraded===true?{battlefield_events_degraded:true}:{}),
      ...(singleCommander?{}:{assignments:Object.fromEntries(all.map(g=>[g.name,{role:assignmentRole(g),actors:g.actors,order:g.order}]))}),play_enabled:live.playEnabled,command_rate_limit:live.commandRateLimit,
      ...(unconfirmed.length?{unconfirmed_orders:unconfirmed}:{})};
  }
  const reads=new ReportReads<ConversationId>();
  const turnReads=new Map<ConversationId,{counts:Map<string,{n:number;seq:number}>;readRounds:number;lastReadRound:number;anyReadRounds:number;lastAnyReadRound:number;roundId:number;refusalRounds:number}>();
  const resetReadStreak=(id:ConversationId)=>{const st=turnReads.get(id);if(st){st.counts.clear();st.readRounds=0;st.lastReadRound=0;st.anyReadRounds=0;st.lastAnyReadRound=0;st.refusalRounds=0;}};
  function guardReportRead(id:ConversationId,s:Row,key:string,countsAsReport=true){
    const st=turnReads.get(id);if(!st)return;
    const prev=st.counts.get(key);
    const repeatedSameSnap=prev!==undefined&&prev.seq===s.snapshot_sequence;
    const repeatedAcrossSnaps=prev!==undefined&&prev.n>=3;
    const overReportRounds=countsAsReport&&st.lastReadRound!==st.roundId&&st.readRounds>=5;
    const overAnyRounds=st.lastAnyReadRound!==st.roundId&&st.anyReadRounds>=8;
    if(repeatedSameSnap||repeatedAcrossSnaps||overReportRounds||overAnyRounds)
      return {status:'already_current',snapshot_sequence:s.snapshot_sequence,simulation_s:s.simulation_s,
        note:'Already read this turn. Orders take minutes of sim time—end your turn and wait for the next event or review.'};
    st.counts.set(key,{n:(prev?.n??0)+1,seq:s.snapshot_sequence});
    if(countsAsReport&&st.lastReadRound!==st.roundId){st.lastReadRound=st.roundId;st.readRounds++;}
    if(st.lastAnyReadRound!==st.roundId){st.lastAnyReadRound=st.roundId;st.anyReadRounds++;}
  }
  async function outbound(id:ConversationId,context=ctx,all?:Assignment[]){
    if(singleCommander)return [];
    const recipients=id===root.id?(all??await current()):[{id:root.id,name:'Theater'}];
    return pendingMessages(harness,id,recipients,context);
  }
  const readScopeKey=(s:Row)=>JSON.stringify([s.session_id,s.scene_generation,s.execution_profile_id]);
  const inspect=defineTool({name:'read_report',description:'Inspect your side. Select actor_ids and/or a section for a scoped read without moving your report cursor. The deck section includes preparation status and stores per aircraft. A complete unscoped read resets your cursor. Accepted orders take minutes; do not re-read in the same turn to poll. Continue report_page with page_token alone until next_page is null.',parameters:reportToolArgs,replay:'safe',
    execute:(args,api)=>{validateReportInput(args);const {actor_ids,section,page_token}=args;return withLease(async epoch=>{const id=api.conversationId,{all,name,worker}=await readScope(id);requirePlay(epoch);const s=fresh(),key=readScopeKey(s);
      let packet:Row;
      if(page_token){packet=reads.next(id,key,page_token);}
      else{
        const readKey=`read_report:${section??''}:${actor_ids?[...actor_ids].sort().join(','):''}`;
        const guarded=worker?undefined:guardReportRead(id,s,readKey);
        if(guarded){packet=guarded;}
        else{
          const deckSummary=!worker&&id!==root.id;
          const scoped=Boolean(actor_ids||section);
          const shared=sharedReport(id,s,all,section==='deck'&&!deckSummary,deckSummary?'summary':scoped?'full':'compact');
          if(scoped)packet=reads.start(id,key,s,scopedReport(shared,actor_ids,section));
          else{
            const canonical={...shared,own_units:pruneSameClassFollowers(shared.own_units)};
            const pending=worker?[]:await outbound(id,ctx,all);
            const note=worker?undefined:inheritedRouteNote(canonical.own_units,name);
            const fullPacket={...canonical,...(note?{inherited_route_note:note}:{}),...(pending.length?{pending_messages:pending}:{})};
            packet=reads.start(id,key,s,fullPacket,prepareReport(id,s,all,undefined,canonical,worker).placed);
          }
        }
      }
       if(!worker)record('agent_tool','read_report',{result:packet},name);return result(packet);});}});
  const cursors=new Map<ConversationId,ReportCursor>();
  const lastUnitEventSeq=new Map<ConversationId,{scope:string;sequence:number}>();
  const maxUnitSeq=(events?:Row[])=>{
    let max=0;
    for(const e of events??[])if(unitEventKinds.has(e.kind)&&typeof e.sequence==='number'&&e.sequence>max)max=e.sequence;
    return max;
  };
  const advanceUnitEventSeq=(id:ConversationId,scopeKey:string,seq:number)=>{
    if(seq<=0)return;
    const prev=lastUnitEventSeq.get(id);
    if(!prev||prev.scope!==scopeKey||seq>prev.sequence)lastUnitEventSeq.set(id,{scope:scopeKey,sequence:seq});
  };
  function prepareReport(id:ConversationId,s:Row,all:Assignment[],since?:number,report?:Row,worker=false){
    const deckMode:DeckReportMode=!worker&&id!==root.id?'summary':'compact';
    const full=report??sharedReport(id,s,all,false,deckMode);
    const {own_units,snapshot_sequence,simulation_s,...shared}=full;
    const projectedUnits=report?own_units:pruneSameClassFollowers(own_units);
    const ownerName=worker?undefined:id===root.id?'Theater':all.find(g=>g.id===id)?.name;
    const note=inheritedRouteNote(projectedUnits,ownerName);
    const previous=cursors.get(id),c=previous?.fork()??new ReportCursor(),scopeKey=readScopeKey(s),unitSeq=maxUnitSeq(s.battlefield_events);
    const packet=c.next(scopeKey,snapshot_sequence,simulation_s,{...shared,...(note?{inherited_route_note:note}:{}),units:Object.fromEntries(projectedUnits.map((u:Row)=>[u.id,u]))},since);
    // A withdrawn follow-up never became part of the recipient's picture.
    return {packet,placed:()=>{if(cursors.get(id)===previous){cursors.set(id,c);advanceUnitEventSeq(id,scopeKey,unitSeq);}}};
  }
  function eventContext(recipientId:ConversationId,s:Row,all:Assignment[],triggers:MissionEvent[],deferred:MissionEvent[],group?:Assignment){
    const rawUnits=new Map<string,Row>((s.own_units??[]).map((u:Row)=>[u.actor_id,u]));
    const delegated=new Set(all.flatMap(g=>g.actors));
    const unitIds=new Set<string>(group?.actors??[]);
    const trackIds=new Set<string>();
    const addActor=(id:unknown,allowDelegated=false)=>{
      if(typeof id!=='string'||!rawUnits.has(id))return;
      if(!group&&!allowDelegated&&delegated.has(id))return;
      unitIds.add(id);
      if(!allowDelegated)for(const member of formationMembers(s,id)??[])if(group||!delegated.has(member))unitIds.add(member);
    };
    for(const e of triggers){
      addActor(e.actor_id);addActor(e.deck_actor_id,true);addActor(e.launcher_id);
      if(Array.isArray(e.launcher_ids))for(const m of e.launcher_ids)addActor(m);
      if(Array.isArray(e.members))for(const m of e.members)addActor(m);
      if(typeof e.track_id==='string')trackIds.add(e.track_id);
      if(Array.isArray(e.track_ids))for(const tid of e.track_ids)if(typeof tid==='string')trackIds.add(tid);
      if(Array.isArray(e.reasons))for(const r of e.reasons){
        if(Array.isArray(r?.own_weapons))for(const w of r.own_weapons)addActor(w?.actor_id);
        if(Array.isArray(r?.exposed_actor_ids))for(const aid of r.exposed_actor_ids)addActor(aid);
        if(Array.isArray(r?.vulnerable_actor_ids))for(const aid of r.vulnerable_actor_ids)addActor(aid);
        if(Array.isArray(r?.observer_actor_ids))for(const aid of r.observer_actor_ids)addActor(aid);
      }
    }
    if(!group&&trackIds.size){
      for(const u of s.own_units??[]){
        if(u.player_controlled===true||u.tactical_state?.damage_state==='destroyed'||delegated.has(u.actor_id))continue;
        if(typeof u.tactical_state?.activity_target_track_id==='string'&&trackIds.has(u.tactical_state.activity_target_track_id)
          ||(u.native_route??[]).some((l:Row)=>typeof l.attack?.track_id==='string'&&trackIds.has(l.attack.track_id)||typeof l.visual_track_id==='string'&&trackIds.has(l.visual_track_id))
          ||(u.native_engagements??[]).some((eng:Row)=>typeof eng.track_id==='string'&&trackIds.has(eng.track_id)))
          addActor(u.actor_id);
      }
      for(const w of s.own_weapons_in_flight??[]){
        if(typeof w.target_track_id==='string'&&trackIds.has(w.target_track_id)&&typeof w.launcher_id==='string'&&rawUnits.get(w.launcher_id)?.player_controlled!==true)
          addActor(w.launcher_id);
      }
    }
    const activeUnitList=[...unitIds].map(id=>rawUnits.get(id)).filter((u):u is Row=>!!u);
    const unitPoints=activeUnitList.map(u=>u.position).filter(validPoint);
    for(const u of activeUnitList){
      if(typeof u.tactical_state?.activity_target_track_id==='string')trackIds.add(u.tactical_state.activity_target_track_id);
      for(const l of u.native_route??[]){
        if(typeof l.attack?.track_id==='string')trackIds.add(l.attack.track_id);
        if(typeof l.visual_track_id==='string')trackIds.add(l.visual_track_id);
      }
      for(const eng of u.native_engagements??[])if(typeof eng.track_id==='string')trackIds.add(eng.track_id);
    }
    const includeThreats=activeUnitList.length>0||triggers.some(isThreatWarning);
    if(includeThreats){
      const vesselPoints=activeUnitList.filter(u=>(u.kind===1||u.kind===2)&&validPoint(u.position)).map(u=>u.position);
      for(const c of s.contacts??[]){
        if(reportedAffiliation(c)!=='hostile'||c.details?.track_state===3)continue;
        const type=c.details?.reported_type;
        const pt=reportedContactPoint(c);
        if(c.details?.track_state===2){
          if(type==='torpedo'&&pt&&vesselPoints.length&&typeof c.age_sim_s==='number'&&Number.isFinite(c.age_sim_s)&&c.age_sim_s>=0&&c.age_sim_s<=eventDormantTorpedoAgeS&&
            vesselPoints.some(up=>distanceNmi(up,pt)<=eventDormantTorpedoRadiusNmi))trackIds.add(c.track_id);
          continue;
        }
        if(type==='missile'||type==='torpedo'){
          if(!unitPoints.length||!pt||unitPoints.some(up=>distanceNmi(up,pt)<=eventOrdnanceRadiusNmi))trackIds.add(c.track_id);
        }else if(unitPoints.length&&pt&&unitPoints.some(up=>distanceNmi(up,pt)<=eventThreatRadiusNmi)){
          trackIds.add(c.track_id);
        }
      }
    }
    const owners=new Map(all.flatMap(g=>g.actors.map(actor=>[actor,g.name] as const)));
    const subCommander=submarineCommander(recipientId,all);
    const readyDeckIds=new Set(triggers.filter(e=>e.kind==='deck_group_ready'&&typeof e.deck_actor_id==='string').map(e=>e.deck_actor_id as string));
    const cursor=cursors.get(recipientId),scopeKey=readScopeKey(s);
    // Event context keeps flight decks summarized (except decks waking via deck_group_ready) and omits unchanged static schemas already in the conversation's baseline.
    const units=Object.fromEntries(activeUnitList.map(raw=>{
      const full=projectSharedUnit(raw,projectPlayerUnit(raw,false,readyDeckIds.has(raw.actor_id)?'compact':'summary'),owners,subCommander);
      const base=cursor?.knownUnit(scopeKey,raw.actor_id);
      const leaderBase=typeof base?.same_class_as==='string'?cursor?.knownUnit(scopeKey,base.same_class_as):undefined;
      return [raw.actor_id,compactEventUnit(full,base,leaderBase)];
    }));
    const relevantContacts=trackIds.size?(s.contacts??[]).filter((c:Row)=>trackIds.has(c.track_id)):[];
    const contacts=relevantContacts.length?contactsByTrack(relevantContacts,s.simulation_s,c=>live.contactHistory.motion.read(s,c)):{};
    const actors=activeUnitList.length?[...unitIds]:[];
    const store=actors.length?storeObservations(s,actors,20):undefined;
    const destroyedTracks=new Set<string>([...trackIds,...[...triggers,...deferred].filter(e=>e.kind==='contact_destroyed'&&typeof e.track_id==='string').map(e=>e.track_id as string)]);
    const prevUnit=lastUnitEventSeq.get(recipientId);
    const highestPresent=maxUnitSeq(s.battlefield_events);
    const minSeq=prevUnit&&prevUnit.scope===scopeKey&&highestPresent>=prevUnit.sequence?prevUnit.sequence:0;
    const mentionedSeq=new Set<number>([...triggers,...deferred].filter(e=>unitEventKinds.has(e.kind)&&typeof e.sequence==='number').map(e=>e.sequence as number));
    const recentUnitEvents=actors.length?(s.battlefield_events?.filter((e:Row)=>unitEventKinds.has(e.kind)&&typeof e.actor_id==='string'&&unitIds.has(e.actor_id)&&(typeof e.sequence!=='number'||e.sequence>minSeq||mentionedSeq.has(e.sequence))).map(roundEventTime)??[]):[];
    const deliveredSeq=Math.max(minSeq,maxUnitSeq(recentUnitEvents));
    const recentContactEvents=destroyedTracks.size?(s.battlefield_events?.filter((e:Row)=>e.kind==='contact_destroyed'&&typeof e.track_id==='string'&&destroyedTracks.has(e.track_id)).map(roundEventTime)??[]):[];
    return {
      packet:{event_context:{
        snapshot_sequence:s.snapshot_sequence,simulation_s:round1(s.simulation_s),simulation_rate:s.simulation_rate,
        ...(Object.keys(units).length?{units}:{}),
        ...(Object.keys(contacts).length?{contacts}:{}),
        ...(store?.own_weapons_in_flight&&Object.keys(store.own_weapons_in_flight).length?{own_weapons_in_flight:store.own_weapons_in_flight}:{}),
        ...(store?.recent_store_events?.length?{recent_store_events:store.recent_store_events}:{}),
        ...(recentUnitEvents.length?{recent_unit_events:recentUnitEvents}:{}),
        ...(recentContactEvents.length?{recent_contact_events:recentContactEvents}:{}),
      }},
      placed:()=>{if(deliveredSeq>minSeq)advanceUnitEventSeq(recipientId,scopeKey,deliveredSeq);},
    };
  }
  const changes=defineTool({name:'read_changes',description:'Use the last complete battlefield report’s snapshot_sequence as since. Omit since (or supply a missing base) for a baseline. Baselines and deltas key units by id. Continue report_page results with read_report(page_token: next_page).',parameters:reportChangesArgs,replay:'safe',
    execute:({since},api)=>withLease(async epoch=>{const id=api.conversationId,{all,name,worker}=await readScope(id);requirePlay(epoch);const s=fresh();
      const guarded=worker?undefined:guardReportRead(id,s,`read_changes:${since??''}`);
      let packet:Row;
      if(guarded){packet=guarded;}
      else{const update=prepareReport(id,s,all,since,undefined,worker);packet=reads.start(id,readScopeKey(s),s,update.packet,update.placed);}
       if(!worker)record('agent_tool','read_changes',{result:packet},name);return result(packet);})});
  const inspectContact=defineTool({name:'contact_info',description:'Inspect one current track on your side by track_id: electronic_warfare, detected signatures, sensor reports and ages, uncertainty, and history. Jammed means under ECM coverage. Jamming means a recent ESM source report. Signatures are accumulated evidence. If a track returns track_unavailable, stop querying it until a fresh report reintroduces it.',parameters:obj({track_id:trackId}),replay:'safe',
     execute:async({track_id},api)=>{const id=api.conversationId,{name,worker}=await readScope(id),s=fresh();
       const guarded=worker?undefined:guardReportRead(id,s,`contact_info:${track_id}`,false);
       const c=guarded?undefined:s.contacts.find((c:Row)=>c.track_id===track_id);
       const loss=guarded||c?undefined:s.battlefield_events?.findLast((e:Row)=>e.kind==='contact_destroyed'&&e.track_id===track_id);
       const card=guarded??{track_id,snapshot_sequence:s.snapshot_sequence,simulation_s:s.simulation_s,
         ...(c?{status:'ok',contact:contactInfo(c,live.contactHistory.read(s,c))}:loss?{status:'destroyed',event:loss}:{status:'track_unavailable'})};
      if(!worker)record('agent_tool','contact_info',{result:card},name);return result(card);}});
  const fuelRange=defineTool({name:'read_fuel_range',description:'Read the estimated range for airborne units at current speed, altitude and loadout, with return allowance already deducted.',
    parameters:obj({actor_ids:arr(reportedId('Aircraft or helicopter ID from the current side report.'),{minItems:1,maxItems:16,uniqueItems:true})}),replay:'safe',
    execute:async({actor_ids},api)=>{const id=api.conversationId,{name,worker}=await readScope(id),s=fresh();
      const guarded=worker?undefined:guardReportRead(id,s,`read_fuel_range:${[...actor_ids].sort().join(',')}`,false);
      if(guarded){record('agent_tool','read_fuel_range',{result:guarded},name);return result(guarded);}
      const results=actor_ids.map(actor_id=>{
        const unit=s.own_units.find((u:Row)=>u.actor_id===actor_id&&(u.kind===3||u.kind===4));
        const range=unit?.tactical_state?.fuel_range,height=unit?.tactical_state?.height_m;
        if(!range)return {actor_id,status:'range_unavailable'};
        return {actor_id,status:'ok',estimate_nmi:range.basis==='unlimited'?'unlimited':range.estimate_nmi,command_mach:range.command_mach,
          ...(unit.kind===3&&range.basis!=='unlimited'&&Number.isFinite(height)?{altitude_ft:Math.round(height*3.28084)}:{})};
      });
      const card={snapshot_sequence:s.snapshot_sequence,observed_simulation_s:s.simulation_s,results};
      if(!worker)record('agent_tool','read_fuel_range',{result:card},name);return result(card);}});
  const lookupReference=defineTool({name:'lookup_reference',description:'Read nominal specifications from Sea Power’s encyclopedia. Pass a game name or reference_id in query. Request the section you need, or omit section for the full card. For ambiguous names, query a returned reference_id.',parameters:referenceToolArgs,replay:'safe',
    execute:async(query,api)=>{validateReferenceInput(query);const epoch=live.playEpoch,id=api.conversationId,{name,worker}=await readScope(id);requirePlay(epoch);
      const guarded=worker?undefined:guardReportRead(id,fresh(),`lookup_reference:${JSON.stringify(query)}`,false);
      if(guarded){record('agent_tool','lookup_reference',{args:query,result:guarded},name);return result(guarded);}
      const card=await live.referenceLookup(session,query)??{status:'reference_unavailable'};requirePlay(epoch);
       if(!worker)record('agent_tool','lookup_reference',{args:query,result:card},name);return result(card);}});
  const terrainMap=defineTool({name:'sample_terrain',description:'Sample Sea Power’s terrain around center for coastal route planning. Returns 15 north-to-south rows of west-to-east samples: . water, # land, ? unknown. Pixel centers: latitude = north_latitude_deg - row * latitude_step_deg; longitude = west_longitude_deg + column * longitude_step_deg (wrap to ±180). Zero-based indices. spacing_nmi defaults to 1. Water samples do not certify clearance between samples or depth.',
    parameters:obj({center:{...point,description:'Explicit coordinates. Keep the whole grid below 89.5° absolute latitude.'},
      spacing_nmi:opt(num({minimum:.25,maximum:5,default:1,description:'Grid spacing in nautical miles.'}))}),replay:'safe',
    execute:async({center,spacing_nmi=1},api)=>{const epoch=live.playEpoch,{name,worker}=await readScope(api.conversationId);requirePlay(epoch);
      if(Math.abs(center.latitude_deg)+7*spacing_nmi/60>=89.5)throw Error('Keep the whole terrain grid below 89.5° absolute latitude; move center or reduce spacing_nmi');
      const scene=fresh().scene_generation,card=await live.terrainMap(session,center,spacing_nmi);requirePlay(epoch);
      const map=fresh().scene_generation===scene&&card&&(card.status!=='ok'||card.scene_generation===scene)?card:{status:'terrain_unavailable'};
      if(!worker)record('agent_tool','sample_terrain',{center,spacing_nmi,status:map.status},name);return result(map);}});
  const engagementRange=defineTool({name:'preview_engagement_range',description:'Preview the stock range envelope for a fitted weapon against a current positioned track. Compare estimated_contact_distance_nmi with min_range_nmi and max_range_nmi; check limiting_factor and observed_simulation_s. Skip calling this when the unit is already well beyond the weapon’s known max_range_nmi, or on fleeting terminal missiles already covered by native air defense.',
    parameters:obj({actor_id:actorId,weapon_id:fittedWeaponId,track_id:positionedTrackId}),replay:'safe',
    execute:async(args,api)=>{const epoch=live.playEpoch,id=api.conversationId,{name,worker}=await readScope(id);requirePlay(epoch);
      const guarded=worker?undefined:guardReportRead(id,fresh(),`preview_engagement_range:${args.actor_id}:${args.weapon_id}:${args.track_id}`,false);
      if(guarded){record('agent_tool','preview_engagement_range',{args,result:guarded},name);return result(guarded);}
      const scene=fresh().scene_generation,card=await live.engagementRange(session,args.actor_id,args.weapon_id,args.track_id);requirePlay(epoch);
      const preview=fresh().scene_generation===scene&&card&&(card.status!=='ok'||card.scene_generation===scene)?card:{status:'engagement_range_unavailable'};
       if(!worker)record('agent_tool','preview_engagement_range',{args,result:preview},name);return result(preview);}});
  const pausedOrders=new Set<ConversationId>();
  async function recordRefusal(conversation:ConversationId,epoch:number,tool:string,requested:Row,error:unknown){
    if(stopped||!playing(epoch))return;
    const thread=conversation===root.id?'Theater':(await current().catch(()=>undefined))?.find(g=>g.id===conversation)?.name;
    if(!thread||!playing(epoch))return;
    const actorName=typeof requested.actor_id==='string'?live.snapshot?.own_units?.find((u:Row)=>u.actor_id===requested.actor_id)?.identity?.display_name:undefined;
    const message=error instanceof Error?error.message:String(error);
    record('agent_tool_refused',message,{tool,requested,error:message,...(actorName?{actor_name:actorName}:{})},thread);
  }
  async function assignedOrder(conversation:ConversationId,tool:string,args:Row&{actor_id?:string;leader_id?:string;aircraft_actor_id?:string},send:(thread:string,linkId:string,actorId:string)=>Promise<Row>,describe?:(receipt:Row)=>Row,authority:'unit'|'deck'|'plot'='unit'){
    const expires=Date.now()+commandCreditWaitMs,epoch=live.playEpoch;
    let releasePermit:(()=>void)|undefined;
    try{
      for(;;){
        const dispatch=await withLease(async()=>{const {all,assignment,name}=await scope(conversation);requirePlay(epoch);
          const s=fresh();let unit:Row|undefined;let actorId=args.actor_id;
          if(authority==='plot'){
            const delegated=new Set(all.flatMap(g=>g.actors));
            const eligible=(u:Row)=>u.player_controlled!==true&&u.tactical_state?.damage_state!=='destroyed'&&canMarkContact(u);
            unit=conversation===root.id
              ?(s.own_units.find((u:Row)=>eligible(u)&&!delegated.has(u.actor_id))??s.own_units.find(eligible))
              :s.own_units.find((u:Row)=>eligible(u)&&assignment?.actors.includes(u.actor_id));
            if(!unit)throw Error(conversation===root.id?'No AI-controlled unit available to mark contacts':'Contact marking is unavailable for your units');
            actorId=unit.actor_id;
          }else{
            unit=s.own_units.find((u:Row)=>u.actor_id===actorId);
            if(authority==='deck'){
              if(conversation!==root.id)throw Error('Theater commands all flight decks');
              if(actorDestroyed(s,actorId!,unit))throw Error('Unit is destroyed');
              if(!unit)throw Error('Unit is not on the current plot (destroyed, landed, or unknown)');
              if(unit.player_controlled===true)throw Error('Flight deck is excluded from AI commanders under direct player control');
              if(args.aircraft_actor_id){
                if(actorDestroyed(s,args.aircraft_actor_id))throw Error('Aircraft is destroyed');
                if(!s.own_units.some((u:Row)=>u.actor_id===args.aircraft_actor_id)&&actorLanded(s,args.aircraft_actor_id))throw Error('Aircraft has already landed');
                if(isPlayerControlled(s,args.aircraft_actor_id))throw Error('Aircraft is excluded from AI commanders under direct player control');
              }
            }else assertControl(all,assignment?.id,actorId!);
            if(args.leader_id)assertControl(all,assignment?.id,args.leader_id);
          }
          if(s.simulation_rate<=0){pausedOrders.add(conversation);throw Error(simulationPausedMessage);}
          if(!live.movementCredit())return;
          pausedOrders.delete(conversation);
          const reply=send(name,s.session_id,actorId!);
          releasePermit?.();releasePermit=undefined;
          return {name,actorName:authority==='plot'?undefined:unit?.identity?.display_name,reply};
        },epoch);
        // Wait outside the ownership lease; resolve fresh ownership and operands on admission.
        if(!dispatch){
          releasePermit?.();releasePermit=undefined;
          releasePermit=await live.waitForCommandCredit(expires-Date.now(),playRun.context.abortSignal);
          continue;
        }
        resetReadStreak(conversation);
        const native_receipt=await dispatch.reply,response={requested:args,native_receipt,...describe?.(native_receipt)};
        record('agent_tool',tool,{...response,...(dispatch.actorName?{actor_name:dispatch.actorName}:{})},dispatch.name);return result({...response,native_receipt:commanderReceipt(native_receipt)});
      }
    }catch(error){
      releasePermit?.();releasePermit=undefined;
      await recordRefusal(conversation,epoch,tool,args,error);
      throw error;
    }
  }
  const messageDesc='Wake one task commander. Lead with what changes for that group or what it needs to decide. Include a track or deadline only if it affects that decision. The commander receives a current battlefield update. Skip plot relays, routine check-ins and acknowledgments. Check pending messages before sending.';
  const messageFields={
    text:str({minLength:1,description:'Message to deliver.'}),mode:opt(oneOf(['queue','steer'],{description:'Steer to change the next decision after the current tool round (default to a task). Queue to wait for the current answer (default to Theater). Both start an idle recipient.'})),
    replaces_submission:opt(num({minimum:1,maximum:Number.MAX_SAFE_INTEGER,multipleOf:1,description:'Optional: submission ID of your still-queued message to the same recipient to replace; if already placed, this is delivered as a new message.'}))};
  const executeMessage=({to:requestedTo,text,mode,replaces_submission}:{to?:string;text:string;mode?:'queue'|'steer';replaces_submission?:number},api:{conversationId:ConversationId;taskId:unknown})=>{
    const to=api.conversationId===root.id?(requestedTo??''):'Theater';
    const epoch=live.playEpoch;return withLease(async leaseEpoch=>{
    if(!text.trim())throw Error('Provide nonblank message text');
    const {name,all}=await scope(api.conversationId);
    const target=to==='Theater'?root.id:all.find(a=>a.name===to)?.id;
    if(!target||target===api.conversationId)throw Error('Unknown or self recipient');
    const c=await harness.conversation(target,ctx);if(!c)throw Error('Conversation unavailable');
    const deliveryMode=mode??(api.conversationId===root.id?'steer':'queue');
    const receipt=await deliver(c,to,`From ${name}: ${text}`,`message-${api.taskId}`,name,leaseEpoch,{message:{senderId:api.conversationId,mode:deliveryMode,replaces_submission,fallbackIfPlaced:true},radioText:text});
    resetReadStreak(api.conversationId);
    record('agent_tool','send_message',{to,message:text,...receipt},name);
    return result(receipt);
  },epoch).catch(async error=>{
    await recordRefusal(api.conversationId,epoch,'send_message',{to,text,mode,replaces_submission},error);
    if(error instanceof ReplacementError)return result({status:error.status,reason:error.message,replaces_submission});
    throw error;
  });};
  const theaterMessage=defineTool({name:'send_message',description:messageDesc,parameters:obj({to:str({minLength:1,description:'Exact task group name from assignments.'}),...messageFields}),replay:'unsafe',execute:executeMessage});
  const taskMessage=defineTool({name:'send_message',description:'Message Theater only when it needs to act, decide, or adjust a commitment. Never message just to relay shared plot updates, contact or loss notices, unavailable tracks, or an acknowledgment with no action—Theater already sees the shared plot and events. Check your pending messages before repeating a request.',parameters:obj(messageFields),replay:'unsafe',execute:executeMessage});
  const liveActorIds=(s:Row)=>new Set<string>(s.own_units.filter((u:Row)=>u.tactical_state?.damage_state!=='destroyed').map((u:Row)=>u.actor_id));
  const plan=defineTool({name:'plan',description:'Queue or revise a unit’s native route. Omit optional leg fields to keep current settings unchanged. On leg start: speed and altitude_ft/vertical apply while transiting to leg.point. On arrival at leg.point: emcon, sensors (air_radar/surface_radar/active_sonar/towed_sonar), posture, attack, and finish trigger only after reaching leg.point—use act for immediate weapon, sensor, posture, or recovery orders from the unit’s current position. Inherited "scenario"/"native" legs in waypoint_queue carry their own leg-start and arrival transitions that override earlier act tweaks; replace them with plan when you want your own profile to persist. For an attack waypoint, place leg.point at the launch position and set attack: {"target": {"track_id":"..."} or point, "weapon_id":"...", "rounds":...} on the same leg. On a land refusal, use native_receipt.route_land_intersection to plan a detour.',parameters:waypointToolArgs,replay:'unsafe',execute:async(a,api)=>{const epoch=live.playEpoch;try{validatePlanInput(a);}catch(error){await recordRefusal(api.conversationId,epoch,'plan',a,error);throw error;}return assignedOrder(api.conversationId,'plan',a,(name,linkId)=>{
    const s=fresh(),body=routeCommand(s,a,formationMembers(s,a.actor_id)),wakeLegs=plannedRouteLegs(s,a);
    const prevWakes=missionEvents.snapshotWaypointWakes(a.actor_id);
    missionEvents.setWaypointWakes(a.actor_id,wakeLegs,a.keep_active_leg===true,body.target_task_id);
    try{
      return live.issueMovement(session,a.actor_id,name,linkId,randomUUID(),body).then(receipt=>{
        if(receipt.stage===3||receipt.stage===4||receipt.stage===8)missionEvents.confirmWaypointWakes(a.actor_id,typeof receipt.task_id==='string'?receipt.task_id:undefined);
        else missionEvents.restoreWaypointWakes(a.actor_id,prevWakes);
        return receipt;
      },error=>{missionEvents.restoreWaypointWakes(a.actor_id,prevWakes);throw error;});
    }catch(error){missionEvents.restoreWaypointWakes(a.actor_id,prevWakes);throw error;}
  });}});
  function syncHandoffs(before:Assignment[],after:Assignment[],snap=live.snapshot){
    for(const group of before)if(!after.some(g=>g.id===group.id)){clock.forget(group.id);pausedOrders.delete(group.id);cursors.delete(group.id);lastUnitEventSeq.delete(group.id);eventCursors.delete(group.id);reads.forget(group.id);turnReads.delete(group.id);lastAnswer.delete(group.id);reportedFailures.delete(group.id);forgetRequest(group.id);}
    publishOwnership(after,snap);
  }
  function publishOwnership(roster:Assignment[],snap=live.snapshot){
    const owners:Record<string,string>=Object.fromEntries(roster.flatMap(g=>g.actors.map(id=>[id,g.name])));
    for(const u of snap?.own_units??[])if(u.player_controlled===true)owners[u.actor_id]='Player';
    missionEvents.setOwners(owners);live.reportOwnership(session,owners);
  }
  function pendingAlerts(s:Row,roster:Assignment[],group?:Assignment,excluded:Set<string>=playerExcluded(s)){
    const actors=new Set(group?group.actors:roster.flatMap(g=>g.actors));
    const owns=(id:string)=>!excluded.has(id)&&(group?actors.has(id):!actors.has(id));
    const watch=group||singleCommander?new Set<string>(s.own_units.filter((u:Row)=>owns(u.actor_id)).flatMap((u:Row)=>
      (u.native_route??[]).flatMap((l:Row)=>[l.attack?.track_id,l.visual_track_id].filter(Boolean)))):undefined;
    const cursor=eventCursors.get(group?.id??root.id)??0;
    return {cursor,...missionEvents.pending(cursor,owns,!group,watch,group?.name)};
  }
  async function notify(group:Assignment,text:string,key:string,epoch:number,placed?:()=>void,order?:string){
    try{
      if(!playing(epoch))return;const c=await harness.conversation(group.id,ctx);
      if(c)await deliver(c,group.name,text,key,'Theater',epoch,{placed,assignmentUpdate:!placed,radioText:order===undefined?undefined:`Order: ${order}`});
    }
    catch{if(playing(epoch))record('agent_failure','Assignment was transferred, but the prompt could not be delivered',undefined,group.name);}
  }
  const giveBack=defineTool({name:'release_units',description:'Return specified units and ongoing work to Theater; returning the last unit ends your assignment. Include the handoff here; Theater is notified.',parameters:obj({actors:arr(actorId,{minItems:1,uniqueItems:true,description:'Actor IDs in your current assignment. Return whole native formations.'}),handoff:str()}),replay:'unsafe',execute:async({actors,handoff},api)=>{
    const epoch=live.playEpoch;
    try{
      const {name,remaining}=await withLease(async()=>{
        const snap=fresh();
        if(actors.some(a=>isPlayerControlled(snap,a)))throw Error('Player-controlled units cannot be released by AI commanders');
        const {before,after,name,remaining}=await root.commit(async tx=>{const state=await tx.doc(assignments,root.id);const before=copyRoster(state.items);const group=before.find(g=>g.id===api.conversationId);
          const destroyed=actors.filter(a=>actorDestroyed(snap,a));
          if(destroyed.length)throw Error(`Cannot release destroyed unit${destroyed.length===1?'':'s'}: ${destroyed.join(', ')}`);
          const landed=actors.filter(a=>!snap.own_units.some((u:Row)=>u.actor_id===a)&&actorLanded(snap,a));
          if(landed.length)throw Error(`Cannot release landed aircraft: ${landed.join(', ')}`);
          if(!group||!actors.every(a=>group.actors.includes(a)))throw Error('Release only units in your current assignment');
          const liveIds=liveActorIds(snap);
          const remaining=group.actors.filter(a=>!actors.includes(a)&&liveIds.has(a));const after=before.flatMap(g=>g!==group?[g]:remaining.length?[{...g,actors:remaining}]:[]);requireWholeFormations(snap,after);requirePlay(epoch);state.items=after;
          return {before,after,name:group.name,remaining};},requirePlay(epoch));
        cachedRoster=copyRoster(after);
        syncHandoffs(before,after);return {name,remaining};
      },epoch);
      const r={actors:[...new Set(actors)],remaining,to:'Theater',handoff};resetReadStreak(api.conversationId);record('agent_tool','release_units',r,name);
      try{await deliver(root,'Theater',`Handoff from ${name}: You now command ${r.actors.join(', ')}. Existing orders continue. ${handoff}`,`release-${api.taskId}`,name,epoch);}
      catch{if(playing(epoch))record('agent_failure','Units were returned, but the handoff prompt could not be delivered',undefined,name);}
      return result(r);
    }catch(error){
      await recordRefusal(api.conversationId,epoch,'release_units',{actors,handoff},error);
      throw error;
    }
  }});
  const registry=createRegistry();
  const rangeAvailable=live.profile?.native_settings?.some((s:Row)=>s.code==='engagement_range'&&s.known===true&&s.value==='native-hover-v1');
  const modelSection=section('model',({agent})=>{
    const ref=agent.model;if(!ref)return;
    const resolved=models.getModel(ref.provider,ref.modelId);
    const name=resolved?.name||ref.modelId;
    const details=name===ref.modelId?`provider: ${ref.provider}`:`id: ${ref.modelId}, provider: ${ref.provider}`;
    return `You are powered by the model ${name} (${details}).`;
  });
  const readTools=defineExtension({name:'player-read',tools:[inspect,changes,inspectContact,fuelRange,lookupReference,
    ...(rangeAvailable?[engagementRange]:[]),terrainMap],sections:[modelSection],hooks:[hook(GenerationTask,{
      // This extension is shared by every role, including analysis workers restored from an older recording.
      beforeProviderRequest:({model,payload},api)=>applyModelCompatibility(model,payload,resolveProfile(settings,roleFor(api.conversationId))),
    })]});registry.install(readTools);
  const editFormation=defineTool({name:'formation',description:'Inspect or edit one native formation. inspect reads one member’s assigned station, or the leader’s whole formation, without changing orders or the report cursor. change_station edits an eligible ship follower using its reported bearing_frame: heading rotates with the leader; chart stays fixed on the map. reform uses the flight leader’s advertised pattern and spacing choices. native_receipt.formation_route_effects identifies observed removals. Check inspect for the new assignment and on_station. Use plan to maneuver temporarily, or act with return_to_station to return to an assigned station.',parameters:formationToolArgs,replay:'unsafe',execute:async(args,api)=>{
    const epoch=live.playEpoch;
    try{validateFormationInput(args);}catch(error){await recordRefusal(api.conversationId,epoch,'formation',{...args.action,actor_id:args.actor_id},error);throw error;}
    const {actor_id,action}=args,a={...action,actor_id};
    if(a.op==='inspect')return withLease(async()=>{
      const {name}=await readScope(api.conversationId),view=inspectFormation(fresh(),a.actor_id);
      record('agent_tool','formation',{requested:a,result:view},name);return result(view);
    });
    return assignedOrder(api.conversationId,'formation',a,(name,linkId)=>{
      const s=fresh(),roster=formationMembers(s,a.actor_id),commandId=randomUUID();
      if('leader_id' in a){
        const target=formationMembers(s,a.leader_id);
        if(!target||target.includes(a.actor_id)||(a.op==='merge'?!roster:!!roster))
          throw Error('Join an independent unit or merge an entire formation into another native formation');
        return live.issueMovement(session,a.actor_id,name,linkId,commandId,{kind:7,
          setting_id:a.op==='join'?'join-formation':'merge-formation',setting_value:'start',
          target_actor_id:a.leader_id,target_formation_roster:target,...(roster?{formation_roster:roster}:{})});
      }
      if(!roster)throw Error('Current native formation required');
      const detail=s.own_units.find((u:Row)=>u.actor_id===a.actor_id)?.formation_details;
      if(a.op==='change_station'){
        if(!detail?.can_change_station||detail.station?.bearing_frame!==a.station.bearing_frame)throw Error('Inspect the ship’s current station and bearing_frame before editing it');
        return live.issueMovement(session,a.actor_id,name,linkId,commandId,{kind:7,setting_id:'formation-station',setting_value:'start',
          formation_roster:roster,formation_station:a.station});
      }
      if(a.op==='reform'){
        if(!detail?.can_reform||(!a.pattern&&!a.spacing))throw Error('Use an eligible flight leader and choose a pattern or spacing from inspect');
        return live.issueMovement(session,a.actor_id,name,linkId,commandId,{kind:7,setting_id:'formation-reform',setting_value:'start',
          formation_roster:roster,formation_pattern:a.pattern,formation_spacing:a.spacing});
      }
      return live.issueMovement(session,a.actor_id,name,linkId,commandId,{kind:7,formation_roster:roster,
        setting_id:a.op==='set_control_mode'?'formation-mode':a.op==='detach'?'detach-formation':'disband-formation',setting_value:'mode' in a?a.mode:'start'});
    });
  }});
  const markContact=defineTool({name:'mark_contact',description:'Mark a track’s affiliation on the shared plot.',parameters:markContactToolArgs,replay:'unsafe',execute:(args,api)=>
    assignedOrder(api.conversationId,'mark_contact',args,(name,linkId,carrierId)=>{
      const at=fresh().simulation_s;
      missionEvents.recordContactMark(args.track_id,args.affiliation,at,name==='Theater'?undefined:name);
      try{
        return live.markContact(session,carrierId,args.track_id,args.affiliation,name,linkId).then(receipt=>{
          if(receipt.stage>=9)missionEvents.clearContactMark(args.track_id,args.affiliation);
          return receipt;
        },error=>{missionEvents.clearContactMark(args.track_id,args.affiliation);throw error;});
      }catch(error){missionEvents.clearContactMark(args.track_id,args.affiliation);throw error;}
    },undefined,'plot')});
  async function assignedDoctrineBatch(conversation:ConversationId,actorIds:string[],fields:Row,update:DoctrineUpdate){
    const expires=Date.now()+commandCreditWaitMs,epoch=live.playEpoch;
    const requested={actor_ids:actorIds,...fields};
    const results:Row[]=[];
    let succeeded=0,threadName='',releasePermit:(()=>void)|undefined;
    try{
      for(let i=0;i<actorIds.length;i++){
        const actorId=actorIds[i];
        try{
          for(;;){
            const dispatch=await withLease(async()=>{
              const {all,assignment,name}=await scope(conversation);requirePlay(epoch);
              threadName=name;
              const s=fresh();
              if(s.simulation_rate<=0){pausedOrders.add(conversation);throw Error(simulationPausedMessage);}
              const unit=s.own_units.find((u:Row)=>u.actor_id===actorId);
              try{
                assertControl(all,assignment?.id,actorId);
                validateDoctrineUpdate(unit!,update);
              }catch(error){
                return {refused:true as const,actorName:unit?.identity?.display_name,error:error instanceof Error?error.message:String(error)};
              }
              if(!live.movementCredit())return;
              pausedOrders.delete(conversation);
              const reply=live.setDoctrine(session,actorId,update,name,s.session_id);
              releasePermit?.();releasePermit=undefined;
              return {refused:false as const,actorName:unit?.identity?.display_name,reply};
            },epoch);
            if(!dispatch){
              releasePermit?.();releasePermit=undefined;
              releasePermit=await live.waitForCommandCredit(expires-Date.now(),playRun.context.abortSignal);
              continue;
            }
            if(dispatch.refused){
              results.push({actor_id:actorId,...(dispatch.actorName?{actor_name:dispatch.actorName}:{}),status:'refused',error:dispatch.error});
              break;
            }
            const native_receipt=await dispatch.reply;
            succeeded++;
            results.push({actor_id:actorId,...(dispatch.actorName?{actor_name:dispatch.actorName}:{}),status:'ok',native_receipt});
            break;
          }
        }catch(error){
          releasePermit?.();releasePermit=undefined;
          if(succeeded>0&&playing(epoch)){
            const message=error instanceof Error?error.message:String(error);
            for(let j=i;j<actorIds.length;j++)results.push({actor_id:actorIds[j],status:'refused',error:message});
            break;
          }
          throw error;
        }
      }
      if(succeeded===0){
        const unique=[...new Set(results.map(r=>r.error as string))];
        const summary=unique.length===1?unique[0]:results.map(r=>`${r.actor_id}: ${r.error}`).join('; ');
        throw Error(summary);
      }
      resetReadStreak(conversation);
      record('agent_tool','set_doctrine',{requested,results},threadName);
      return result({requested,results:results.map(r=>r.status==='ok'?{...r,native_receipt:commanderReceipt(r.native_receipt)}:r)});
    }catch(error){
      releasePermit?.();releasePermit=undefined;
      await recordRefusal(conversation,epoch,'set_doctrine',requested,error);
      throw error;
    }
  }
  const act=defineTool({name:'act',description:'Issue one immediate order to the addressed unit (only formation-scoped set_unit_speed and formation_cease_fire act on a formation; set_doctrine also accepts top-level actor_ids for up to 16 units). Use advertised actions and choices; verify in the next observation. Weapon engagements may take time to align and release.',parameters:live.opposing?opposingActToolArgs:actToolArgs,replay:'unsafe',execute:async(args,api)=>{
    const epoch=live.playEpoch;
    try{validateActInput(args);}catch(error){await recordRefusal(api.conversationId,epoch,args.action?.op??'act',{...args.action,...(args.actor_id!==undefined?{actor_id:args.actor_id}:{}),...(args.actor_ids!==undefined?{actor_ids:args.actor_ids}:{})},error);throw error;}
    if(args.actor_ids&&args.action.op==='set_doctrine'){
      const {op:_,...fields}=args.action;
      const update:DoctrineUpdate={
        ...(fields.value!==undefined?{value:fields.value}:{}),
        ...(fields.sprint_and_drift!==undefined?{sprint_and_drift:fields.sprint_and_drift}:{}),
        ...(fields.allow_alignment!==undefined?{allow_alignment:fields.allow_alignment}:{}),
        ...(fields.aa_salvo_size!==undefined?{aa_salvo_size:fields.aa_salvo_size}:{}),
        ...(fields.fighters_engage_ashm!==undefined?{fighters_engage_ashm:fields.fighters_engage_ashm}:{}),
      };
      return assignedDoctrineBatch(api.conversationId,args.actor_ids,fields,update);
    }
    const action={...args.action,actor_id:args.actor_id!};
    if(action.op==='cease_fire'||action.op==='formation_cease_fire')return assignedOrder(api.conversationId,'act',action,(name,linkId)=>{
      if(action.op==='cease_fire')return live.issueMovement(session,action.actor_id,name,linkId,randomUUID(),{kind:7,setting_id:'cease-fire',setting_value:'start'});
      const roster=formationMembers(fresh(),action.actor_id);if(!roster)throw Error('Current native formation required');
      return live.issueMovement(session,action.actor_id,name,linkId,randomUUID(),{kind:7,setting_id:'formation-cease-fire',setting_value:'start',formation_roster:roster});
    });
    if(action.op==='release_route')return assignedOrder(api.conversationId,'act',action,(name,linkId)=>{
      const unit=fresh().own_units.find((u:Row)=>u.actor_id===action.actor_id);
      const owned=unit?.owned_tasks?.find((t:Row)=>t.kind===1);
      if(!owned)throw Error('Unit has no active commander route to release');
      return live.issueMovement(session,action.actor_id,name,linkId,randomUUID(),{kind:3,target_task_id:owned.task_id}).then(receipt=>{
        if(receipt.stage===9)missionEvents.clearWaypointWakes(action.actor_id);
        return receipt;
      });
    });
    if(action.op==='refuel')return assignedOrder(api.conversationId,'act',action,(name,linkId)=>
      live.issueMovement(session,action.actor_id,name,linkId,randomUUID(),{kind:7,setting_id:'refuel-aircraft',setting_value:'start',target_actor_id:action.tanker_id}));
    if(action.op==='cancel_rtb')return assignedOrder(api.conversationId,'act',action,(name,linkId)=>live.cancelRtb(session,action.actor_id,name,linkId));
    if(action.op==='return_to_base'||action.op==='return_to_station')return assignedOrder(api.conversationId,'act',action,(name,linkId)=>
      (action.op==='return_to_base'
        ?live.returnToBase(session,action.actor_id,name,linkId,action.base_actor_id,action.speed)
        :live.returnToStation(session,action.actor_id,name,linkId)).then(receipt=>{
        if(receipt.stage===8)missionEvents.clearWaypointWakes(action.actor_id);
        return receipt;
      }));
    if(action.op==='release_engagement')return assignedOrder(api.conversationId,'act',action,(name,linkId)=>{
      const unit=fresh().own_units.find((u:Row)=>u.actor_id===action.actor_id);
      const engagements=(unit?.owned_tasks??[]).filter((t:Row)=>t.kind===5);
      const target=action.task_id?engagements.find((t:Row)=>t.task_id===action.task_id):engagements.length===1?engagements[0]:undefined;
      if(!target)throw Error(action.task_id?'Use an exact owned engagement ID':engagements.length>1?'Unit has multiple active engagements; supply task_id':'Unit has no active commander engagement to release');
      return live.issueMovement(session,action.actor_id,name,linkId,randomUUID(),{kind:3,target_task_id:target.task_id});
    });
    const {op,actor_id,...fields}=action;
    return assignedOrder(api.conversationId,op,{actor_id,...fields},(name,linkId)=>{
      switch(action.op){
        case 'radio_identify':return live.radioIdentify(session,actor_id,action.track_ids,name,linkId);
        case 'visual_identify':return live.visualIdentify(session,actor_id,action.track_id,name,linkId);
        case 'jam':return isTrackTarget(action.target)?live.jamTrack(session,actor_id,action.target.track_id,name,linkId):live.jamPoint(session,actor_id,action.target,name,linkId);
        case 'cancel_action':return live.cancelAction(session,actor_id,action.action,name,linkId);
        case 'set_unit_speed':return live.setUnitSpeed(session,actor_id,action.speed_knots,name,linkId);
        case 'set_vertical_preset':{
          const unit=fresh().own_units.find((u:Row)=>u.actor_id===actor_id);
          return live.setVerticalPreset(session,actor_id,unit?.kind===2?'set_depth':'set_height',action.preset_id,name,linkId);
        }
        case 'silent_running':return live.setSilentRunning(session,actor_id,action.state,name,linkId);
        case 'set_doctrine':return live.setDoctrine(session,actor_id,{
          ...(action.value!==undefined?{value:action.value}:{}),
          ...(action.sprint_and_drift!==undefined?{sprint_and_drift:action.sprint_and_drift}:{}),
          ...(action.allow_alignment!==undefined?{allow_alignment:action.allow_alignment}:{}),
          ...(action.aa_salvo_size!==undefined?{aa_salvo_size:action.aa_salvo_size}:{}),
          ...(action.fighters_engage_ashm!==undefined?{fighters_engage_ashm:action.fighters_engage_ashm}:{}),
        },name,linkId);
        case 'set_emcon':return live.setEmcon(session,actor_id,action.state,name,linkId);
        case 'set_submarine_mast':return live.setSnorkel(session,actor_id,action.action,name,linkId);
        case 'set_sensor_power':return live.setSensorPower(session,actor_id,action.setting_id,action.state,name,linkId);
        case 'set_radar_role':return live.setRadarRole(session,actor_id,action.role,action.state,name,linkId);
        case 'set_sonar_mode':return live.setSonarMode(session,actor_id,action.setting_id,action.mode,name,linkId);
        case 'set_towed_array':return live.setTowedArray(session,actor_id,action.system_id,action.state,action.search_depth,name,linkId);
        case 'set_towed_decoy':return live.setTowedDecoy(session,actor_id,action.system_id,action.state,name,linkId);
        case 'set_sonobuoy_mode':return live.setSonobuoyMode(session,actor_id,action.mode,name,linkId);
        case 'attack_track':case 'engage':case 'deploy_store':return live.issueNativeOrder(session,action,name,linkId);
      }
      throw Error('Unsupported immediate action');
    },op==='radio_identify'?radioResult:undefined);
  }});
  const evade=defineTool({name:'evade',description:'Start or stop submarine evasion against the current torpedo threat. Sea Power controls steering, speed, depth and noisemakers while observed_activity is TorpedoEvasion. Waypoints stay queued. Evasion ends naturally or on stop; check speed and depth afterward.',
    parameters:obj({...unitArgs,state:oneOf(['start','stop'])}),replay:'unsafe',execute:(args,api)=>
      assignedOrder(api.conversationId,'evade',args,(name,linkId)=>live.issueMovement(session,args.actor_id,name,linkId,randomUUID(),{kind:7,setting_id:'evade',setting_value:args.state}))});
  const controlWireTorpedo=defineTool({name:'control_wire_torpedo',description:'Control a submarine’s active on-wire torpedo or MOSS decoy (listed in own_weapons_in_flight with on_wire: true): adjust depth_ft, select speed_knots from wire_speed_options_knots, or set cut_wire: true before flank evasion. Omit shot_id when the unit has only one on-wire weapon.',
    parameters:controlWireTorpedoToolArgs,replay:'unsafe',execute:async(a,api)=>{
      const epoch=live.playEpoch;
      try{validateWireTorpedoInput(a);}catch(error){await recordRefusal(api.conversationId,epoch,'control_wire_torpedo',a,error);throw error;}
      return assignedOrder(api.conversationId,'control_wire_torpedo',a,(name,linkId)=>{
        const snap=fresh(),onWire=(snap.own_weapons_in_flight??[]).filter((w:Row)=>w.launcher_id===a.actor_id&&w.on_wire===true);
        const torp=a.shot_id?onWire.find((w:Row)=>w.shot_id===a.shot_id):onWire.length===1?onWire[0]:undefined;
        if(!torp){
          if(a.shot_id)throw Error('No active on-wire torpedo matching shot_id for this unit');
          if(onWire.length===0)throw Error('No active on-wire torpedo launched by this unit');
          throw Error(`Multiple on-wire torpedoes active (${onWire.map((w:Row)=>w.shot_id).join(', ')}); specify shot_id`);
        }
        let wire_speed_index:number|undefined;
        if(a.speed_knots!==undefined){
          const opts:number[]=Array.isArray(torp.wire_speed_options_knots)?torp.wire_speed_options_knots:[];
          if(!opts.length)throw Error('Wire speed control is unavailable for this torpedo');
          let best=-1,bestDiff=Infinity;
          for(let i=0;i<opts.length;i++){const d=Math.abs(opts[i]-a.speed_knots);if(d<bestDiff){bestDiff=d;best=i;}}
          if(best<0||bestDiff>2)throw Error(`Unsupported wire speed ${a.speed_knots} kt; advertised options: ${opts.join(', ')} kt`);
          wire_speed_index=best;
        }
        return live.controlWireTorpedo(session,a.actor_id,{shot_id:torp.shot_id,
          ...(a.depth_ft!==undefined?{wire_depth_ft:a.depth_ft}:{}),
          ...(wire_speed_index!==undefined?{wire_speed_index}:{}),
          ...(a.cut_wire===true?{cut_wire:true}:{})},name,linkId);
      });
    }});
  const groupTools=defineExtension({name:'player-group',tools:[act,plan,editFormation,markContact]});registry.install(groupTools);
  const submarineTools=defineExtension({name:'submarine-control',tools:[evade,controlWireTorpedo]});registry.install(submarineTools);
  const sandbox=singleCommander?undefined:new CodemodeSandbox({timeoutMs:5000,memoryLimitBytes:32*1024*1024});
  const code=sandbox?createCodemodeExtension({sandbox,models:false}):undefined;if(code)registry.install(code);
  const requester=async(id:ConversationId)=>{
    const epoch=live.playEpoch;if(!playing(epoch))return;
    const name=id===root.id?'Theater':(await current()).find(g=>g.id===id)?.name;
    return playing(epoch)?name:undefined;
  };
  const contextRecovery=defineExtension({name:'commander-context-recovery',hooks:[hook(CompactionTask,{
    beforeCompact:async({reason},api,context)=>{
      if(reason==='manual')return;
      const failure=(await api.snapshot(LiveDoc,api.conversationId,context))?.compactionFailure;
      // Pi only records this once its summarizer settles unsuccessfully, after any provider retries.
      if(!failure?.error.startsWith('Summarization '))return;
      const name=await requester(api.conversationId);if(!name)return;
      cursors.delete(api.conversationId);
      record('agent_failure','Model compaction failed; attempting local context recovery',{reason:'local_context_recovery'},name);
      return {kind:'summary',summary:'Local context recovery: older history could not be summarized. On the first turn after recovery, call read_changes without since before issuing orders. Use that fresh baseline for the current assignment, objectives, plot and active work, then resume normal delta updates. Keep valid native orders and programs running; never resend an uncertain order. Confirm any missing commitment before relying on it.'};
    }
  })]});registry.install(contextRecovery);
  type RequestWatch={name:string;epoch:number;scene:number;simulation_s:number;started:number;late:ReturnType<typeof setTimeout>;stop:AbortController};
  const watches=new Map<ConversationId,RequestWatch>();
  const episodes=new Map<ConversationId,{failures:number;delayed:boolean}>();
  function forgetRequest(id:ConversationId){const w=watches.get(id);if(w){clearTimeout(w.late);w.stop.abort();watches.delete(id);}episodes.delete(id);}
  function clearRequests(){for(const id of watches.keys())forgetRequest(id);episodes.clear();turnReads.clear();terminatedRefusalAnswers.clear();}
  const maxConsecutiveRefusalRounds=5;
  const refusalWarnRounds=3;
  const stopRefusalLoop=defineTask<null,{phase:'stop'},AfterToolsDecision>({
    name:'commander.stop_refusal_loop',
    version:1,
    initial:()=>({phase:'stop'}),
    phases:{
      stop:async(_task,runtime,context)=>{
        await runtime.commit(async()=>({status:'terminal',outcome:{status:'completed',result:{terminate:true}}}),context);
      },
    },
    abort:async(_task,runtime,context)=>{
      await runtime.commit(async()=>({status:'terminal',outcome:{status:'aborted'}}),context);
    },
  });
  const requestHealth=defineExtension({name:'commander-request-health',tasks:[stopRefusalLoop],hooks:[hook(GenerationTask,{
    beforeRequest:async({messages},api,context)=>{
      const id=api.conversationId,epoch=live.playEpoch,name=await requester(id);if(!name||!playing(epoch))return;
      const tr=turnReads.get(id)??{counts:new Map(),readRounds:0,lastReadRound:0,anyReadRounds:0,lastAnyReadRound:0,roundId:0,refusalRounds:0};
      if(messages.at(-1)?.role==='user'){tr.counts.clear();tr.readRounds=0;tr.lastReadRound=0;tr.anyReadRounds=0;tr.lastAnyReadRound=0;tr.refusalRounds=0;}
      tr.roundId++;turnReads.set(id,tr);
      const s=fresh(),episode=episodes.get(id)??{failures:0,delayed:false};episodes.set(id,episode);
      const prevWatch=watches.get(id);if(prevWatch)clearTimeout(prevWatch.late);
      const w:RequestWatch={name,epoch,scene:s.scene_generation,simulation_s:s.simulation_s,started:performance.now(),stop:new AbortController(),late:setTimeout(()=>{
        if(watches.get(id)!==w||!playing(epoch)||episode.delayed)return;episode.delayed=true;
        record('agent_status','Waiting for model response',{state:'delayed',attempt:episode.failures+1,source_simulation_s:w.simulation_s,wall_elapsed_ms:Math.round(performance.now()-w.started)},name);
      },delayedMs)};watches.set(id,w);
      const sanitized=sanitizeHistoryMessages(messages);
      let base=sanitized??messages;
      let modified=sanitized!==undefined;
      if(tr.refusalRounds>=refusalWarnRounds&&base.at(-1)?.role==='toolResult'){
        const lastErrIdx=base.findLastIndex(m=>m.role==='toolResult'&&m.isError===true);
        if(lastErrIdx>=0){
          const target=base[lastErrIdx];
          if(target.role==='toolResult'){
            const hint=`\n\n[Repeated refusal (${tr.refusalRounds} consecutive failed rounds this turn). Fix the exact missing or invalid field named above, issue a different valid order, or finish your turn now with a brief radio report.]`;
            const content=[...target.content,{type:'text' as const,text:hint}];
            base=[...base.slice(0,lastErrIdx),{...target,content},...base.slice(lastErrIdx+1)];
            modified=true;
          }
        }
      }
      const pending=await outbound(id,context);
      if(!pending.length)return modified?{messages:base}:undefined;
      // Request-local status: never write previews back into the transcript or split a tool round.
      const index=base.findLastIndex(m=>m.role==='user');
      const at=index<0?base.length:index;
      const overflow=pending.length>8?` (${pending.length} total; read_report for the full list)`:'';
      return {messages:[...base.slice(0,at),{role:'user',timestamp:Date.now(),content:`Your pending outbound messages${overflow}\n${JSON.stringify(pending.slice(0,8))}`},...base.slice(at)]};
    },
    afterTools:async(assistant,results,api,context)=>{
      const id=api.conversationId,epoch=live.playEpoch,name=await requester(id);
      if(!name||!playing(epoch)||!results.length)return;
      let minId=results[0],maxId=results[0];
      for(const entryId of results){if(entryId<minId)minId=entryId;if(entryId>maxId)maxId=entryId;}
      const resultSet=new Set(results);
      const roundResults:Array<{isError:boolean;toolName:string}>=[];
      let cursor;
      for(;;){
        const page=await api.entries({minEntryId:minId,maxEntryId:maxId},64,cursor,context);
        for(const entry of page.items){
          if(!resultSet.has(entry.id)||entry.kind!==ToolResultEntry.kind||!entry.model)continue;
          for(const m of entry.model)if(m.role==='toolResult')roundResults.push({isError:m.isError===true,toolName:m.toolName});
        }
        if(!page.next)break;
        cursor=page.next;
      }
      if(!roundResults.length)return;
      const tr=turnReads.get(id)??{counts:new Map(),readRounds:0,lastReadRound:0,anyReadRounds:0,lastAnyReadRound:0,roundId:0,refusalRounds:0};
      const hadError=roundResults.some(r=>r.isError);
      const hadNonReadSuccess=roundResults.some(r=>!r.isError&&!readOnlyTools.has(r.toolName));
      if(hadNonReadSuccess)tr.refusalRounds=0;
      else if(hadError)tr.refusalRounds++;
      turnReads.set(id,tr);
      if(tr.refusalRounds>=maxConsecutiveRefusalRounds){
        const rounds=tr.refusalRounds;
        tr.refusalRounds=0;
        terminatedRefusalAnswers.add(assistant);
        record('agent_status',`Stopped after ${rounds} consecutive refused tool rounds; next review will resume on fresh state.`,{state:'refusal_limit_reached',refusal_rounds:rounds},name);
        return {tasks:[hookTask(stopRefusalLoop,null)]};
      }
    },
    afterResponse:async(message,api,context)=>{
      const id=api.conversationId,w=watches.get(id),episode=episodes.get(id);if(!w||!episode)return;clearTimeout(w.late);
      const active=()=>playing(w.epoch)&&live.snapshot?.scene_generation===w.scene&&!w.stop.signal.aborted;
      if(!active()){forgetRequest(id);return;}
      // Each Pi tool round has its own assistant entry. The final reply usually contains only text.
      if(id!==root.id&&message.stopReason==='toolUse'&&message.content.some(b=>!isReadOnlyToolCall(b)))
        clock.resetNoop(id,wallSeconds(),reviewInterval(roleFor(id)));
      const meta={attempt:episode.failures+1,source_simulation_s:w.simulation_s,wall_elapsed_ms:Math.round(performance.now()-w.started)};
      if(message.stopReason!=='error'||!isRetryableAssistantError(message)){
        if((episode.delayed||episode.failures)&&['toolUse','stop','length'].includes(message.stopReason))record('agent_status','Model response resumed',{state:'recovered',...meta},w.name);
        forgetRequest(id);return;
      }
      const timeout=/timeout|timed out/i.test(message.errorMessage??'');
      if(!episode.failures)record('agent_status',timeout?'Model request timed out':'Model temporarily unavailable',{state:timeout?'timed_out':'unavailable',...meta},w.name);
      episode.failures++;
      const signal=AbortSignal.any([w.stop.signal,...[context.abortSignal,playRun.context.abortSignal].filter((s):s is AbortSignal=>!!s)]);
      try{
        const backoffMs=Math.min(60_000,timing.backoffMs*2**Math.min(episode.failures-1,8));
        const hintedMs=retryAfterDelayMs(message);
        const waitMs=hintedMs!==undefined?Math.max(backoffMs,Math.min(60_000,hintedMs)):backoffMs;
        await delay(waitMs,undefined,{signal});
        const c=await harness.conversation(id,context);if(!c)return;
        while(active()&&!signal.aborted){
          if(!(live.snapshot!.simulation_rate>0)||live.compressionHeld){await once(live,'snapshot',{signal});continue;}
          const settled=await withLease(async()=>{
            const all=await current();if(!active()||signal.aborted||id!==root.id&&!all.some(g=>g.id===id))return true;
            const s=fresh();if(!(s.simulation_rate>0)||live.compressionHeld)return false;
            const latest=missionEvents.cursor,update=prepareReport(id,s,all,cursors.get(id)?.sequence),generation=clock.generation;
            const {cursor,immediate,deferred}=pendingAlerts(s,all,all.find(g=>g.id===id));
            const triggers=queuedWarnings.has(id)?immediate.filter(e=>!isThreatWarning(e)):immediate;
            const facts={...missionEvents.recoveryFacts(cursor,id===root.id?undefined:w.name),triggering_events:triggers,deferred_events:deferred};
            // A steer and the oldest queued follow-up are placed together at Pi's failed-run
            // boundary. This is a durable new input; no retry can run against the old cutoff.
            await deliver(c,w.name,`Recovery review\n${JSON.stringify({reason:'model_request_interrupted',...facts,...update.packet})}`,
              `recover-${api.taskId}`,'Recovery',w.epoch,{recover:true,triggers,placed:()=>{
                if(!active())return;update.placed();eventCursors.set(id,latest);
                if(id===root.id&&clock.generation===generation){
                  const operational=all.filter(g=>hasOperationalUnits(s,g));
                  clock.schedule(id,wallSeconds(),reviewInterval('theater'),s.simulation_s,rosterInterval(operational),operational.length+1);
                }
              }});
            return true;
          },w.epoch);
          if(settled)break;
        }
      }catch{if(active()&&!signal.aborted)record('agent_failure','Could not deliver the recovery review',undefined,w.name);}
      finally{if(watches.get(id)===w)watches.delete(id);}
    }
  })]});registry.install(requestHealth);
  // Player inline briefing images belong strictly to the player side; never attach them to Opposing Commander turns.
  const matchBriefingImages=live.opposing?[]:live.briefingImages;
  const briefingAttachments=defineExtension({name:'commander-briefing-images',hooks:[hook(GenerationTask,{
    beforeRequest:async({messages},api)=>{
      if(!matchBriefingImages.length)return;
      const p=resolveProfile(settings,roleFor(api.conversationId));
      const model=models.getModel(p.provider,p.model);
      const prefix=await prepareBriefingImageBlocks(matchBriefingImages,model);
      if(!prefix.length)return;
      const index=messages.findIndex(m=>m.role==='user');
      if(index<0)return;
      const target=messages[index];
      if(target.role!=='user')return;
      const content=typeof target.content==='string'
        ?[...prefix,{type:'text' as const,text:target.content}]
        :[...prefix,...target.content];
      return {messages:[...messages.slice(0,index),{...target,content},...messages.slice(index+1)]};
    }
  })]});registry.install(briefingAttachments);
  const analysisAgent=()=>({...role('theater',analysisPolicy,false),extensions:code?[readTools,code,briefingAttachments]:[readTools,briefingAttachments],tools:null,modelTools:null});
  const delegation=singleCommander?undefined:analysisJobs({
    agent:analysisAgent,
    active:async id=>(await requester(id))!==undefined,
    finished:id=>{cursors.delete(id);reads.forget(id);},
    launched:async(id,jobId,question)=>{resetReadStreak(id);const name=await requester(id);if(name)record('agent_tool','delegate_analysis',{job_id:jobId,question},name);},
    report:async(id,jobId,text)=>{
      const epoch=live.playEpoch;if(!playing(epoch))return;
      try{await withLease(async()=>{
        const name=await requester(id);if(!name)return;
        const c=await harness.conversation(id,ctx);if(c)await deliver(c,name,text,`analysis-report:${jobId}`,'Analysis worker',epoch);
      },epoch);}catch(e){if(playing(epoch))throw e;}
    }
  });if(delegation)registry.install(delegation);
  const taskTools=defineExtension({name:'task-control',tools:[giveBack,taskMessage],hooks:[hook(GenerationTask,{
    beforeRequest:async({messages},api,context)=>{
      if(!needsTaskReport(messages))return;
      const id=api.conversationId,epoch=live.playEpoch;
      return withLease(async()=>{
        const all=await current(),group=all.find(g=>g.id===id);if(!group)return;
        const attachment=await harness.commit(tx=>attachTaskReport(tx,id,messages,api.now(),()=>{
          requirePlay(epoch);return prepareReport(id,fresh(),all,cursors.get(id)?.sequence);
        }),context);
        if(!attachment)return;
        const {submission,at,report,update}=attachment;
        update.placed();
        record('agent_prompt_status','',{submission,...update.packet},group.name);
        return {messages:[...messages.slice(0,at),report,...messages.slice(at)]};
      },epoch);
    },
  })]});if(!singleCommander)registry.install(taskTools);
  const taskExtensions=delegation?[readTools,groupTools,taskTools,delegation,contextRecovery,briefingAttachments,requestHealth]:[readTools,groupTools,taskTools,contextRecovery,briefingAttachments,requestHealth];
  const extensionsForTask=(r:TaskRole)=>r==='submarine'?[...taskExtensions,submarineTools]:taskExtensions;
  const assign=defineTool({name:'assign_task_group',description:'Create a task group with a full roster and one short order. For an existing group, actors replaces the full roster; order replaces the objective and limits. Omitted fields stay as they are. Added units transfer; removed units return to Theater. An empty roster ends the group. Existing native orders continue.',parameters:obj({name:str({minLength:1}),role:opt(oneOf(taskRoles,{description:'Commander specialty, fixed at creation. When omitted for a new group, defaults to submarine for an all-submarine roster or fleet otherwise.'})),actors:opt(arr(actorId,{uniqueItems:true})),order:opt(str({minLength:1}))}),replay:'unsafe',execute:async(args,api)=>{
    const epoch=live.playEpoch;
    try{
      if(api.conversationId!==root.id||args.name==='Theater'||args.name==='Player'||!args.name.trim())throw Error('Invalid assignment');
      const roster=args.actors===undefined?undefined:[...new Set(args.actors)],directive=args.order?.trim();
      if((roster===undefined&&directive===undefined)||directive==='')throw Error('Provide actors or a nonblank order');
      const {before,after,target,prevRole,opening,rosterChanged,orderChanged}=await withLease(async()=>{
        const snap=fresh(),liveIds=liveActorIds(snap);
        if(roster?.some(id=>!liveIds.has(id))){
          const destroyed=roster.filter(id=>actorDestroyed(snap,id));
          if(destroyed.length)throw Error(`Cannot assign destroyed unit${destroyed.length===1?'':'s'}: ${destroyed.join(', ')}`);
          const landed=roster.filter(id=>!liveIds.has(id)&&actorLanded(snap,id));
          if(landed.length)throw Error(`Cannot assign landed aircraft: ${landed.join(', ')}`);
          const missing=roster.filter(id=>!liveIds.has(id));
          throw Error(`Only live units on the current plot can be assigned (unavailable: ${missing.join(', ')})`);
        }
        if(roster?.some(id=>isPlayerControlled(snap,id)))throw Error('Player-controlled units cannot be assigned to AI task groups');
        const change=await root.commit(async tx=>{const state=await tx.doc(assignments,root.id);const before=copyRoster(state.items),prev=before.find(a=>a.name===args.name);
          if(!prev&&(roster===undefined||(roster.length>0&&directive===undefined)))throw Error('A new assignment requires a roster and an order');
          if(prev&&args.role!==undefined&&args.role!==assignmentRole(prev))throw Error('Create a new task group to use a different commander role');
          const actors=roster??prev?.actors.filter(id=>liveIds.has(id))??[],order=directive??prev?.order??'';
          if(actors.some(id=>isPlayerControlled(snap,id)))throw Error('Player-controlled units cannot be assigned to AI task groups');
          const rosterChanged=prev?prev.actors.length!==actors.length||actors.some(a=>!prev.actors.includes(a)):actors.length>0;
          const orderChanged=actors.length>0&&order!==prev?.order;
          const prevRole=prev&&assignmentRole(prev);
          if(!rosterChanged&&!orderChanged)return {before,after:before,target:prev,prevRole,first:false,rosterChanged,orderChanged};
          const after=before.filter(g=>g!==prev).map(g=>({...g,actors:g.actors.filter(a=>!actors.includes(a))})).filter(g=>g.actors.length);
          requireWholeFormations(snap,actors.length?[...after,{id:prev?.id??-1,actors}]:after);
          const id=actors.length?(prev?.id??(await tx.createConversation({ownership:{kind:'ownerless'}})).id):undefined;
          const taskRole=prevRole??args.role??(actors.length>0&&actors.every(id=>snap.own_units.find((u:Row)=>u.actor_id===id)?.kind===2)?'submarine':'fleet');
          const target=id===undefined?undefined:{id,name:args.name,role:taskRole,actors,order};
          if(target&&!prev)await configure(tx,target.id,{...role(taskRole,taskInstructions(target.name,taskRole)),extensions:extensionsForTask(taskRole)});
          requirePlay(epoch);if(target)after.push(target);state.items=after;
          return {before,after,target,prevRole,first:!prev,rosterChanged,orderChanged};},requirePlay(epoch));
        const g=change.target;
        cachedRoster=copyRoster(change.after);
        if(g&&change.first)conversationRoles.set(g.id,assignmentRole(g));
        if(change.rosterChanged)syncHandoffs(change.before,change.after);
        if(!g||!playing(epoch)||!change.first)return {...change,opening:undefined};
        const s=fresh();
        // Latch contacts already shown in the new group's opening baseline so snapshot N+1 does not replay them.
        missionEvents.seedGroupBubbles(g.name,s);
        const report=prepareReport(g.id,s,change.after),latest=missionEvents.cursor;
        return {...change,opening:{packet:report.packet,placed:()=>{
          if(!playing(epoch))return;
          report.placed();eventCursors.set(g.id,latest);
        }}};
      },epoch);
      const groupRole=target?assignmentRole(target):prevRole;
      resetReadStreak(api.conversationId);
      const r={name:args.name,...(groupRole?{role:groupRole}:{}),actors:target?.actors??[],order:target?.order,active:!!target,changed:rosterChanged||orderChanged};record('agent_tool','assign_task_group',r);
      if(target&&r.changed)await notify(target,JSON.stringify({from:'Theater',assignment:{name:target.name,...(opening?.packet?{role:assignmentRole(target)}:{}),
        ...(rosterChanged?{actors:target.actors}:{}),...(orderChanged?{order:target.order}:{})},...opening?.packet}),`assign-${api.taskId}`,epoch,opening?.placed,orderChanged?target.order:undefined);
      await Promise.all(after.filter(g=>g.id!==target?.id&&g.actors.length!==before.find(b=>b.id===g.id)?.actors.length).map(g=>notify(g,JSON.stringify({from:'Theater',assignment:{name:g.name,actors:g.actors}}),`transfer-${api.taskId}-${g.id}`,epoch)));
      return result(r);
    }catch(error){
      await recordRefusal(api.conversationId,epoch,'assign_task_group',args,error);
      throw error;
    }
  }});
  const flightDeck=defineTool({name:'flight_deck',description:'Issue one deck order. launch queues standby aircraft; authorize_launch releases a ready, held group. In pending_groups, eta_s estimates simulation seconds left to prepare with the current ground_crew. Runway waits can follow. launch_task_count counts only aircraft spawned for launch, so zero is normal during preparation. cancel_launch discards preparation for aircraft still waiting to spawn (launch_id from owned_pending). force_recover aborts a grounded launch aircraft back into standby (aircraft_actor_id from force_recoverable_aircraft); Sea Power lists every aircraft during normal taxi (airfields take ~2-3 min), so use it only if a grounded aircraft stays stuck and blocks the deck across checks.',parameters:flightDeckToolArgs,replay:'unsafe',execute:async(args,api)=>{
    const epoch=live.playEpoch;
    try{validateFlightDeckInput(args);}catch(error){await recordRefusal(api.conversationId,epoch,'flight_deck',{...args.action,actor_id:args.actor_id},error);throw error;}
    const {actor_id,action:a}=args;
    return assignedOrder(api.conversationId,'flight_deck',{...a,actor_id},(name,linkId)=>{
      switch(a.op){
        case 'launch':return live.launchAircraft(session,actor_id,a.aircraft_id,a.loadout_id,a.count,name,linkId,a.hold);
        case 'authorize_launch':return live.launchPreparedAircraft(session,actor_id,a.launch_id,name,linkId);
        case 'cancel_launch':return live.cancelPendingLaunch(session,actor_id,a.launch_id,name,linkId);
        case 'force_recover':return live.forceRecoverLaunch(session,actor_id,a.aircraft_actor_id,name,linkId);
      }
    },undefined,'deck');}});
  const theaterTools=defineExtension({name:'theater-control',tools:singleCommander?[flightDeck]:[assign,flightDeck,theaterMessage]});registry.install(theaterTools);
  const theaterExtensions=singleCommander?[readTools,groupTools,submarineTools,theaterTools,contextRecovery,briefingAttachments,requestHealth]:[readTools,groupTools,theaterTools,...(delegation?[delegation]:[]),contextRecovery,briefingAttachments,requestHealth];
  async function reconcileFormations(s:Row,epoch:number,sendNotices:boolean){
    if(cachedRoster!==undefined&&cachedRoster.length===0)return;
    const change=await withLease(async()=>{
      const before=copyRoster(await current());
      if(!before.length)return;
      const splits=formationConflicts(fresh(),before);
      if(!splits.length)return;
      const after=copyRoster(before);
      for(const {members,owner} of splits){
        for(const group of after)if(group.id!==owner)group.actors=group.actors.filter(id=>!members.includes(id));
        const target=after.find(g=>g.id===owner);
        if(target)for(const member of members)if(!target.actors.includes(member))target.actors.push(member);
      }
      const remaining=after.filter(g=>g.actors.length);
      await root.commit(async tx=>{const state=await tx.doc(assignments,root.id);requirePlay(epoch);state.items=remaining;},requirePlay(epoch));
      cachedRoster=copyRoster(remaining);
      syncHandoffs(before,remaining);return {before,after:remaining,splits};
    },epoch);
    if(!change||!sendNotices||!playing(epoch))return;
    const changed=change.after.filter(g=>{const old=change.before.find(b=>b.id===g.id)!;return old.actors.length!==g.actors.length||g.actors.some(id=>!old.actors.includes(id));});
    const key=`native-formation-${s.session_id}-${s.snapshot_sequence}`;
    for(const g of changed)await notify(g,JSON.stringify({from:'Theater',assignment:{name:g.name,actors:g.actors}}),`${key}-${g.id}`,epoch);
    const triggers:MissionEvent[]=change.splits.map(x=>({
      kind:'formation_membership_reconciled',
      simulation_s:s.simulation_s,
      members:x.members,
      commander:change.after.find(g=>g.id===x.owner)?.name??'Theater',
    }));
    await deliver(root,'Theater',reviewPrompt(true,false,triggers,undefined,[],reviewMode),key,'Game events',epoch,{triggers});
  }
  const snapshot=fresh();
  const isSpottingAircraft=(u:Row)=>isGroundedAircraft(u);
  let lastPlayerControlled=playerExcluded(snapshot);
  const knownOwnUnits=new Set<string>(snapshot.own_units.filter((u:Row)=>!isSpottingAircraft(u)).map((u:Row)=>u.actor_id));
  const pendingPlayerTaken=new Set<string>(),pendingPlayerReturned=new Set<string>();
  const pendingGroupLosses=new Map<ConversationId,{group:Assignment;lost:Set<string>;ended:boolean}>();
  let theaterIdleNoUnits=false;
  const playerControlEvent=(s:Row,kind:'player_took_control'|'player_delegated_control',id:string,extra:Row={}):MissionEvent=>{
    const u=s.own_units.find((x:Row)=>x.actor_id===id);
    return {kind,simulation_s:s.simulation_s,actor_id:id,...(u?.identity?.display_name?{name:u.identity.display_name}:{}),
      ...(u?.tactical_state?.flight_deck?{includes_flight_deck:true}:{}),...extra};
  };
  async function pruneDepartedActors(s:Row,epoch:number){
    if(cachedRoster!==undefined&&cachedRoster.length===0)return;
    await withLease(async()=>{
      const before=copyRoster(await current());
      if(!before.length)return;
      const liveIds=liveActorIds(s);
      const destroyedIds=new Set<string>(s.own_units.filter((u:Row)=>u.tactical_state?.damage_state==='destroyed').map((u:Row)=>u.actor_id));
      const departed=(id:string)=>destroyedIds.has(id)||(!liveIds.has(id)&&knownOwnUnits.has(id));
      // Prune dead/landed actors from multi-unit rosters once survivors remain; keep a zero-operational group alive
      // (skipping scheduled reviews) until its commander releases it or Theater reassigns/closes it.
      let changed=false;
      const after=before.map(g=>{
        const kept=g.actors.filter(id=>!departed(id));
        if(kept.length>0&&kept.length<g.actors.length){changed=true;return {...g,actors:kept};}
        return g;
      });
      if(!changed)return;
      await root.commit(async tx=>{const state=await tx.doc(assignments,root.id);requirePlay(epoch);state.items=after;},requirePlay(epoch));
      cachedRoster=copyRoster(after);
      syncHandoffs(before,after,s);
    },epoch);
  }
  async function syncPlayerControl(s:Row,epoch:number,queueNotices:boolean){
    const currentExcluded=new Set<string>();
    for(const u of s.own_units)if(u.player_controlled===true&&u.tactical_state?.damage_state!=='destroyed')currentExcluded.add(u.actor_id);
    if(currentExcluded.size===0&&lastPlayerControlled.size===0){
      for(const u of s.own_units)if(u.tactical_state?.damage_state!=='destroyed'&&!isSpottingAircraft(u))knownOwnUnits.add(u.actor_id);
      return;
    }
    await withLease(async()=>{
      const liveIds=new Set<string>(s.own_units.filter((u:Row)=>u.tactical_state?.damage_state!=='destroyed').map((u:Row)=>u.actor_id));
      const operationalKnown=new Set<string>(s.own_units.filter((u:Row)=>u.tactical_state?.damage_state!=='destroyed'&&!isSpottingAircraft(u)).map((u:Row)=>u.actor_id));
      const newlyExcluded=[...currentExcluded].filter(id=>!lastPlayerControlled.has(id)&&knownOwnUnits.has(id));
      const newlyReturned=[...lastPlayerControlled].filter(id=>!currentExcluded.has(id)&&liveIds.has(id));
      const setChanged=currentExcluded.size!==lastPlayerControlled.size||[...currentExcluded].some(id=>!lastPlayerControlled.has(id));
      const before=copyRoster(await current());
      const hasConflict=before.some(g=>g.actors.some(id=>currentExcluded.has(id)));
      const lostByGroup:{group:Assignment;lost:string[];ended:boolean}[]=[];
      if(hasConflict){
        const after:Assignment[]=[];
        for(const g of before){
          const lost=g.actors.filter(id=>currentExcluded.has(id));
          const kept=g.actors.filter(id=>!currentExcluded.has(id));
          if(lost.length)lostByGroup.push({group:{...g,actors:kept},lost,ended:kept.length===0});
          if(kept.length)after.push({...g,actors:kept});
        }
        await root.commit(async tx=>{const state=await tx.doc(assignments,root.id);requirePlay(epoch);state.items=after;},requirePlay(epoch));
        cachedRoster=copyRoster(after);
        syncHandoffs(before,after,s);
      }else if(setChanged){
        publishOwnership(before,s);
      }
      lastPlayerControlled=currentExcluded;
      for(const id of operationalKnown)knownOwnUnits.add(id);
      if(!queueNotices)return;
      const taken=[...new Set([...newlyExcluded,...lostByGroup.flatMap(x=>x.lost)])];
      for(const id of taken){
        if(!pendingPlayerReturned.delete(id))pendingPlayerTaken.add(id);
      }
      for(const id of newlyReturned){
        if(!pendingPlayerTaken.delete(id))pendingPlayerReturned.add(id);
      }
      for(const item of lostByGroup){
        const entry=pendingGroupLosses.get(item.group.id);
        if(entry){
          entry.group=item.group;entry.ended=item.ended;
          for(const id of item.lost)entry.lost.add(id);
        }else{
          pendingGroupLosses.set(item.group.id,{group:item.group,lost:new Set(item.lost),ended:item.ended});
        }
      }
    },epoch);
  }
  async function flushPlayerControlNotices(s:Row,epoch:number){
    if(!playing(epoch)||(!pendingPlayerTaken.size&&!pendingPlayerReturned.size&&!pendingGroupLosses.size))return;
    const taken=[...pendingPlayerTaken],returned=[...pendingPlayerReturned],losses=[...pendingGroupLosses.values()];
    pendingPlayerTaken.clear();pendingPlayerReturned.clear();pendingGroupLosses.clear();
    const key=`player-control-${s.session_id}-${s.snapshot_sequence}`;
    const theaterTriggers:MissionEvent[]=[];
    if(taken.length||losses.length){
      const liveTaken=taken.length?taken:[...new Set(losses.flatMap(x=>[...x.lost]))];
      for(const item of losses){
        if(item.ended)continue;
        const c=await harness.conversation(item.group.id,ctx);
        if(!c||!playing(epoch))continue;
        const taskTriggers=[...item.lost].map(id=>playerControlEvent(s,'player_took_control',id,{remaining_actors:item.group.actors}));
        await deliver(c,item.group.name,reviewPrompt(false,false,taskTriggers,undefined,[],reviewMode),`${key}-${item.group.id}`,'Game events',epoch,{triggers:taskTriggers});
      }
      for(const id of liveTaken){
        const loss=losses.find(x=>x.lost.has(id));
        theaterTriggers.push(playerControlEvent(s,'player_took_control',id,{
          ...(loss?{previous_group:loss.group.name,...(loss.ended?{group_ended:true}:{})}:{}),
        }));
      }
    }
    for(const id of returned)theaterTriggers.push(playerControlEvent(s,'player_delegated_control',id));
    if(theaterTriggers.length){
      const needsReport=returned.length>0&&(!cursors.has(root.id)||theaterIdleNoUnits);
      const roster=needsReport?await current():undefined;
      const latest=missionEvents.cursor,generation=clock.generation;
      const update=needsReport?prepareReport(root.id,s,roster!,cursors.get(root.id)?.sequence):undefined;
      if(returned.length>0)theaterIdleNoUnits=false;
      await deliver(root,'Theater',reviewPrompt(!singleCommander,false,theaterTriggers,update?.packet,[],reviewMode),`${key}-theater`,'Game events',epoch,{
        triggers:theaterTriggers,
        ...(update?{placed:()=>{
          if(!playing(epoch))return;
          update.placed();
          eventCursors.set(root.id,latest);
          const interval=reviewInterval('theater');
          if(clock.generation===generation)clock.schedule(root.id,wallSeconds(),interval,s.simulation_s,rosterInterval(roster!),roster!.length+1);
        }}:{}),
      });
    }
  }
  const brief=snapshot.mission_briefing;
  let missionOpening=`${openingMarker}${live.state.title}\n${live.state.description}\n${live.state.briefing}\nInitial orders: ${brief?.initial_orders_chunks?.join('')??brief?.text_chunks?.join('')??''}`;
  // Pi's default parks queued follow-ups after a failed run. A parked submission
  // still counts as in flight here, so the review clock can't wake the conversation.
  const modelDeadline=timing.streamAware?streamAwareDeadline(timing.deadlineMs,timeoutOverrideMs):timing.deadlineMs;
  harness=await Harness.open(await openNodeSqliteStorage(join(data,'matches',session+'.sqlite')),{models:withModelDeadline(models,modelDeadline),registry,
    settings:{steeringMode:'all',afterFailedRun:'continue',retry:{enabled:false},stream:{maxRetries:0}}},ctx);
  try{
    root=await harness.root(ctx,{agent:{...role('theater',theaterInstructions),extensions:theaterExtensions}});
    // Rebuild each role from its frozen settings, preserving the original mission opening.
    await root.commit(async tx=>{
      const old=(await tx.doc(AgentDoc,root.id)).instructions,extra=customInstructions('theater');
      // The briefing and custom text can both quote the opening marker. Match the frozen prefix once.
      const index=old?.indexOf(extra+openingMarker)??-1;
      if(old&&index>=0)missionOpening=old.slice(index+extra.length);
      conversationRoles.set(root.id,'theater');
      await configure(tx,root.id,{...role('theater',theaterInstructions),extensions:theaterExtensions,modelTools:null});
      if(!singleCommander){
        for(const a of (await tx.doc(assignments,root.id)).items){
          const taskRole=assignmentRole(a);
          conversationRoles.set(a.id,taskRole);
          await configure(tx,a.id,{...role(taskRole,taskInstructions(a.name,taskRole)),extensions:extensionsForTask(taskRole),modelTools:null});
        }
        await restoreAnalysisWorkers(tx,analysisAgent());
      }
    },ctx);
    publishOwnership(await current());
    let resumeReview=false;
    function quiesce(){
      clock.reset();pausedOrders.clear();clearRequests();reads.clear();pendingPlayerTaken.clear();pendingPlayerReturned.clear();pendingGroupLosses.clear();resumeReview=true;
      if(quiescing)return;
      // Fence new work immediately. Let admissions already crossing the Pi boundary settle
      // before withdrawing queued inputs, including those for retired ownerless groups.
      quiescing=(async()=>{
        await Promise.allSettled([leaseTail,...admitting]);if(stopped)return;
        const ids=await root.commit(async tx=>{
          const owners:ConversationId[]=[];
          for(let page=await tx.scanConversations({},32);;page=await tx.scanConversations({},32,page.next)){
            for(const conversation of page.items)if(!conversation.owner)owners.push(conversation.id);
            if(!page.next)return owners;
          }
        },ctx);
        const settled=await Promise.allSettled(ids.map(async id=>{
          const conversation=id===root.id?root:await harness.conversation(id,ctx);
          await conversation?.abort(ctx,{background:true});
        }));
        if(settled.some(result=>result.status==='rejected'))throw Error('Commander abort failed');
      })().then(()=>{pauseFailed=false;},()=>{
        pauseFailed=true;if(!stopped)record('agent_failure','Could not stop every turn; switch AI Commander off and on to retry.');
      }).finally(()=>{quiescing=undefined;});
    }
    const onPlayMode=()=>{
      if(live.playEnabled)playRun=withCancel(ctx);
      else {playRun.cancel();quiesce();}
    };
    let openingOriginSimS=live.sessionOpeningSimS??0;
    const beforeOpening=(s:Row)=>{
      if(live.sessionOpeningSimS!==undefined&&s.simulation_s<openingOriginSimS)openingOriginSimS=s.simulation_s;
      return s.simulation_s-openingOriginSimS<theaterOpeningSimS;
    };
    let tickAgain=false;
    requestTick=()=>{const epoch=live.playEpoch;void tick().catch(()=>{if(playing(epoch))record('agent_failure','Mission review unavailable');});};
    async function tick(){
      const epoch=live.playEpoch;
      if(!playing(epoch)||live.compressionHeld)return;
      if(dispatching){tickAgain=true;return;}
      const snap=live.snapshot;if(!snap||snap.simulation_rate<=0)return;dispatching=true;
      try{await syncPlayerControl(snap,epoch,!resumeReview);
        if(!playing(epoch))return;
        if(!resumeReview)await flushPlayerControlNotices(snap,epoch);
        if(!playing(epoch))return;
        if(!singleCommander)await reconcileFormations(snap,epoch,!resumeReview);
        if(!playing(epoch))return;resumeReview=false;
        const ownerView=live.owners;
        const roster=singleCommander?[]:await current();
        // A handoff can finish while Pi is resolving the roster or a conversation.
        // Reselect before sending plot evidence to the old owner.
        const rosterChanged=()=>{
          if(ownerView===live.owners)return false;
          tickAgain=true;return true;
        };
        const snapUnits=new Map<string,Row>(snap.own_units.map((u:Row)=>[u.actor_id,u]));
        let liveOwnCount=0,aiDelegatedCount=0;
        for(const u of snap.own_units){
          if(u.tactical_state?.damage_state==='destroyed')continue;
          liveOwnCount++;
          if(u.player_controlled!==true)aiDelegatedCount++;
        }
        const allPlayerControlled=!live.opposing&&liveOwnCount>0&&aiDelegatedCount===0;
        const operationalRoster=roster.filter(g=>hasOperationalUnits(snap,g,snapUnits));
        const now=wallSeconds(),activeCount=operationalRoster.length+1,baseReviewInterval=rosterInterval(operationalRoster),generation=clock.generation;
        let routineWinner:ConversationId|undefined,earliestDue=Infinity;
        for(const group of [undefined,...roster]){
          const id=group?.id??root.id,isTheater=!group;
          if(isTheater&&allPlayerControlled){theaterIdleNoUnits=true;pausedOrders.delete(id);clock.forget(id);continue;}
          if(isTheater)theaterIdleNoUnits=false;
          if(!isTheater&&!hasOperationalUnits(snap,group,snapUnits)){pausedOrders.delete(id);clock.forget(id);continue;}
          if(queuedWarnings.has(id)||inFlight.has(id)||(isTheater&&beforeOpening(snap)))continue;
          const interval=reviewInterval(isTheater?'theater':assignmentRole(group));
          const pausedResume=pausedOrders.has(id);
          if(!pausedResume&&!clock.due(id,now,snap.simulation_s,interval))continue;
          const dueAt=pausedResume?-Infinity:clock.overdueAt(id);
          // With equal deadlines, Theater is first. Older work wins once already overdue.
          if(routineWinner===undefined||dueAt<earliestDue){routineWinner=id;earliestDue=dueAt;}
        }
        if(routineWinner!==undefined&&!pausedOrders.has(routineWinner)&&!clock.slotReady(now,baseReviewInterval,activeCount))routineWinner=undefined;
        const snapExcluded=playerExcluded(snap);
        for(const group of [undefined,...roster]){
          if(rosterChanged())break;
          const id=group?.id??root.id,isTheater=!group;if(queuedWarnings.has(id))continue;
          if(isTheater&&allPlayerControlled&&operationalRoster.length===0){eventCursors.set(id,missionEvents.cursor);continue;}
          const name=group?.name??'Theater',interval=reviewInterval(isTheater?'theater':assignmentRole(group));
          if(!playing(epoch)||live.compressionHeld)break;
          const s=fresh();if(s.simulation_rate<=0)break;
          const latest=missionEvents.cursor;
          const {cursor,immediate:triggers,deferred}=pendingAlerts(s,roster,group,s===snap?snapExcluded:playerExcluded(s)),gap=missionEvents.hasGap(cursor,group?.name);
          const warningsOnly=inFlight.has(id)||isTheater&&beforeOpening(s);
          if(warningsOnly&&!triggers.some(e=>missionEvents.shouldSteerWarning(e,group?.name)))continue;
          const operational=isTheater||hasOperationalUnits(s,group,s===snap?snapUnits:undefined);
          const nowWall=wallSeconds();
          let routine=operational&&!warningsOnly&&id===routineWinner&&clock.generation===generation&&(pausedOrders.has(id)||clock.due(id,nowWall,s.simulation_s,interval));
          if(!triggers.length&&!routine&&!gap){if(!deferred.length)eventCursors.set(id,latest);continue;}
          if(isTheater&&!routine&&!gap&&!missionEvents.theaterDigest.shouldWake(triggers))continue;
          if(!routine&&!gap&&(pendingFormationTakeoff(triggers,s)||pendingFlightLanding(triggers,s,group)))continue;
          if(isTheater&&!routine&&!gap){
            const settle=missionEvents.theaterDigest.settleSince(triggers);
            if(settle!==undefined&&s.simulation_s>=settle&&s.simulation_s-settle<theaterContactSettleSimS)continue;
          }
          const c=isTheater?root:await harness.conversation(id,ctx);if(!c||!playing(epoch)||live.compressionHeld||!(live.snapshot?.simulation_rate>0))continue;
          if(rosterChanged())break;
          const eligible=triggers.filter(e=>!isThreatWarning(e)||missionEvents.warningOwnedBy(e,group?.name));
          try{
            if(warningsOnly||inFlight.has(id)){
              // Give Pi only the addressed facts and scoped threat context at its next safe model boundary.
              // Routine events and the report cursor stay with the next review.
              const warnings=eligible.filter(e=>missionEvents.shouldSteerWarning(e,group?.name));if(!warnings.length)continue;
              const scoped=eventContext(id,s,roster,warnings,[],group);
              await deliver(c,name,reviewPrompt(isTheater&&!singleCommander,false,warnings,scoped.packet,[],reviewMode),
                `warning-${id}-${randomUUID()}`,'Game events',epoch,{triggers:warnings,placed:()=>{if(playing(epoch))scoped.placed();}});
              continue;
            }
            const urgent=eligible.some(e=>missionEvents.shouldSteerWarning(e,group?.name));
            if(!eligible.length&&!routine&&!gap)continue;
            const mergeNow=wallSeconds();
            const catchUp=group&&(!clock.has(id)||pausedOrders.has(id));
            if(group&&!catchUp&&(eligible.length||gap))routine=false;
            if(isTheater&&!routine&&eligible.length&&operational&&clock.generation===generation&&(routineWinner===undefined||routineWinner===id)&&
              clock.slotReady(mergeNow,baseReviewInterval,activeCount)&&clock.dueSoon(id,mergeNow,s.simulation_s,interval))routine=true;
            const cursorState=cursors.get(id);
            const includeReport=routine||gap||!cursorState||
              (!isTheater&&refreshTaskReport(cursorState.simulationSeconds,s.simulation_s,urgent));
            const update=includeReport?prepareReport(id,s,roster,gap?undefined:cursorState?.sequence):undefined;
            const scoped=includeReport?undefined:eventContext(id,s,roster,eligible,deferred,group);
            const packet=gap?{...missionEvents.recoveryFacts(cursor,group?.name),...update?.packet}:(update?.packet??scoped?.packet);
            const receipt=await deliver(c,name,reviewPrompt(isTheater&&!singleCommander,routine,eligible,packet,deferred,reviewMode),eligible.length?`event-${id}-${s.snapshot_sequence}-${latest}`:`review-${id}-${s.snapshot_sequence}`,
              eligible.length?'Game events':'Review clock',epoch,{triggers:eligible.length?eligible:undefined,scheduled:routine,idle:!isTheater&&routine&&!catchUp,placed:()=>{
                if(!playing(epoch))return;
                pausedOrders.delete(id);
                update?.placed();
                scoped?.placed();
                if(isTheater)missionEvents.theaterDigest.delivered(eligible,s.simulation_s);
                eventCursors.set(id,latest);
                const placedAt=wallSeconds();
                if(isTheater&&includeReport&&clock.generation===generation)clock.schedule(id,placedAt,interval,s.simulation_s,baseReviewInterval,activeCount);
              }});
            if(!playing(epoch))break;
            if(routine&&clock.generation===generation&&(receipt.placement==='placed'||receipt.placement==='queued'))
              clock.consumeSlot(wallSeconds());
          }catch{if(playing(epoch))record('agent_failure','Mission review deferred',undefined,name);}
        }
        if(!singleCommander&&playing(epoch))await pruneDepartedActors(fresh(),epoch);
      }finally{
        dispatching=false;
        if(tickAgain){tickAgain=false;requestTick();}
      }
    }
    // Collect pending/placed messages before a snapshot listener can start another run.
    const resumed=[];
    if(playing(openingEpoch))for(const group of [{id:root.id,name:'Theater'},...(singleCommander?[]:await current())]){
      const c=await harness.conversation(group.id,ctx);if(!c)continue;
      for(const item of await outstandingMessages(c,ctx)){
        const submitted=await harness.submission(item.id,ctx);if(submitted)resumed.push({c,thread:group.name,submitted,placed:item.placed});
      }
    }
    missionEvents.observe(fresh(),live.playEnabled,openingEpoch===live.playEpoch?live.openingWarningsAfter:undefined);
    const onSnapshot=(s:Row)=>{if(stopped||live.state.session!==session||s.session_id!==link)return;const epoch=live.playEpoch;missionEvents.observe(s,live.playEnabled);
      if(!playing(epoch))return;
      for(const batch of queuedWarnings.values())withdrawStaleWarning(batch);
      if(live.compressionHeld){clock.reset();pausedOrders.clear();return;} // Review once with a fresh report when the rate is lowered, not once per missed interval.
      if(s.simulation_rate<=0){void syncPlayerControl(s,epoch,!resumeReview).catch(()=>{});return;}
      requestTick();};live.on('snapshot',onSnapshot);
    const onReceipt=(f:Row)=>{if(!stopped&&live.playEnabled&&f.session_id===link&&f.task_id?.startsWith('route-')&&
      (f.stage===7||f.reason_code==='native_route_finished_not_effect_proof'))missionEvents.routeOutcome(f,f.simulation_s??live.snapshot?.simulation_s??0);};
    live.on('receipt',onReceipt);
    live.on('play_mode',onPlayMode);
    if(openingEpoch!==live.playEpoch)quiesce();else if(live.playEnabled){
      for(const {c,thread,submitted,placed} of resumed){
        if(placed)record('agent_prompt_status','',{submission:submitted.id,placement:'placed'},thread);
        inFlight.set(c.id,(inFlight.get(c.id)??0)+1);
        void relayReply(c,thread,submitted,resolveProfile(settings,roleFor(c.id)).model,placed?'placed':'queued',openingEpoch);
      }
      harness.resume();
      if(missionEvents.cursor>0)requestTick();
    }
    return {close:async()=>{stopped=true;clearRequests();playRun.cancel();live.off('play_mode',onPlayMode);live.off('snapshot',onSnapshot);live.off('receipt',onReceipt);try{await harness.close(ctx);}finally{await sandbox?.close();}},
      send:(text:string,id:string,options:MessageOptions={})=>withLease(epoch=>deliver(root,'Theater',text,id,'Operator',epoch,{message:{...options,senderId:'operator',mode:options.mode??'steer'}}))};
  }catch(e){await harness.close(ctx);await sandbox?.close();throw e;}
}
