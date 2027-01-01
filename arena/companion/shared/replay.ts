// Recorded data is never a source of live agent knowledge. Keep archive formats at this boundary.
import {ownedDomain,reportedDomain,sideAffiliation,sideColors,snapshotAffiliation,weaponDomain,type Domain,type Affiliation} from './ntds.ts';
import type {CommanderSide,TaskRole} from './settings.ts';
import {addressTitle,chatMessage,feedTaskRole,isMissionBulletin,missionBulletin,missionFeedThread,peerMessageKey,promptAddress,promptKey,replyAddress,sentMessageAddress,structuredPrompt,type ChatAddress,type ChatMessage,type FeedTaskRole,type MissionBulletin,type PromptPlacement} from './chat.ts';
import {activityCounts,orderAction,orderSummary,orderTitle,receiptLabel,toolTitle,type ActivityCount} from './feed-display.ts';
import {ownershipUpdate,type Ownership} from './ownership.ts';
import {ContactMotionHistory,breaksContactContinuity,displayContactMotion,estimatedContactMotions,type DisplayMotion} from './contact-motion.ts';
import {HeadingCalibrator,correctLegacyHeading,hasTrueHeadingFrame,type HeadingCorrection} from './heading-correction.ts';
import {readMissionClock,sameMissionClock,type ClockChange} from './mission-clock.ts';
import {briefingTextBody,objectiveState,reportKind,snapshotBriefing,snapshotObjectives,snapshotReports,type MissionBriefing,type MissionObjectiveItem} from './mission-briefing.ts';
import {SnapshotLossHistory,type SnapshotLoss} from './snapshot-losses.ts';
import {electronicWarfare,type ElectronicWarfare} from './electronic-warfare.ts';
import {destinationCoord} from './ground-motion.ts';
import {isReturningToBase} from './aircraft-recovery.ts';
export type Row = Record<string, any>;
export type Coord = [number, number];
export type WaypointAttack={trackId?:string;targetLabel?:string;point?:Coord;weaponId?:string;weaponLabel?:string;rounds?:number;salvo?:string;radiusNmi?:number};
export type WaypointRelative={referenceActorId:string;referenceLabel?:string;bearingDeg:number;distanceNmi:number;rotateWithReference:boolean;holdStation:boolean};
export type PlotWaypoint={
  id:string;actorId:string;index:number;legId?:string;position:Coord;
  source:'commander'|'scenario'|'native'|'rtb';kind:'navigate'|'relative'|'attack'|'rtb';started?:boolean;
  speed?:string;vertical?:string;altitudeFt?:number;depthFt?:number;
  emcon?:boolean;airRadar?:boolean;surfaceRadar?:boolean;activeSonar?:boolean;towedSonar?:boolean;towedDurationS?:number;
  posture?:string;visualTrackId?:string;visualTargetLabel?:string;
  finish?:'return_to_base'|'return_to_station'|'refuel';tankerId?:string;tankerLabel?:string;
  attack?:WaypointAttack;relative?:WaypointRelative;
  baseActorId?:string;baseLabel?:string;rtbReason?:string;baseEstimated?:true;
};
export type PlotEngagement={
  kind:'current'|'planned';from:Coord;to:Coord;
  trackId?:string;targetLabel?:string;phases?:string[];
  weaponLabel?:string;rounds?:number;salvo?:string;waypointId?:string;
};
export type MapAnnotation={
  id:string;
  kind:'mission_area'|'label'|'circle'|'oval'|'rectangle'|'polygon'|'line'|'point'|'patrol_zone';
  source:'mission_area'|'authored_symbol'|'authored_zone'|'map_point'|'patrol_zone';
  rawId:string;
  label:string;
  hasLabel?:boolean;
  color?:string;
  zoneType?:string;
  center?:Coord;
  radiusNmi?:number;
  radiusXNmi?:number;
  radiusZNmi?:number;
  widthNmi?:number;
  heightNmi?:number;
  bearingDeg?:number;
  points?:Coord[];
  altitudeFt?:number;
  moving?:boolean;
  completed?:boolean;
};
export type CourseTerrainOverlay={status:string;distanceNmi?:number;intersection?:Coord};
type TrackDetails=DisplayMotion & {classLabel?:string;heightFt?:number;activity?:string;damage?:string;effects?:string[];ageS?:number};
export type Plot = { id: string; label: string; position?: Coord; color: string; kind: string; domain:Domain; affiliation:Affiliation; heading?: number; marker?:'dot'; commandShip?:boolean;
  actorId?:string;identity?:string;formationId?:string;formationLeaderId?:string;homeBaseId?:string;dimmed?:boolean;routeDimmed?:boolean;destroyedAt?:number;details?:TrackDetails;electronicWarfare?:ElectronicWarfare;
  courseTerrain?:CourseTerrainOverlay;
  route?: Coord[]; routeLoop?: boolean; waypoints?: PlotWaypoint[]; engagements?: PlotEngagement[];
  bearing?: { origin: Coord; degrees: number; halfWidthDeg?:number; displayRangeNmi?:number }; ellipse?: { major: number; minor: number; angle: number } };
type PlacementChange={time:number;placement:PromptPlacement;superseded_by?:number};
export type OrderUpdate={time:number;label:string;offset:number;length:number};
export type Mark = { time: number; scene: number; label: string; kind: string; offset: number; length: number; thread: string; preview?:string; peerText?:string; address?:ChatAddress;
  placements?:PlacementChange[];delivery?:{mode:string;submission:number;replaces_submission?:number};updates?:OrderUpdate[];message?:ChatMessage;bulletin?:MissionBulletin;activity?:ActivityCount[];peerKey?:string;taskRole?:FeedTaskRole };
export type Snapshot = Pick<Mark, 'time'|'scene'|'offset'|'length'> & {motions?:Record<string,DisplayMotion>;launchDecks?:ReadonlyMap<string,string>};
type RecordedMission=MissionBriefing & {title?:string};
export type ObjectiveSnapshot={time:number;entries:MissionObjectiveItem[]};
export type Trace = { snapshots: Snapshot[]; marks: Mark[]; ownership:{time:number;scene:number;owners:Ownership}[]; clocks:Record<number,ClockChange[]>; missions:Record<number,RecordedMission>; objectives?:Record<number,ObjectiveSnapshot[]>; losses:Record<number,SnapshotLoss[]>; headingCorrections?:Record<number,HeadingCorrection>; skipped: number; end: number; scenes: number[]; side?:CommanderSide };
export type SavedRecording={id:string;created:number;ended?:number;title:string;player?:string;opponent?:string};

export function replayOpening(trace?:Trace,tacviewStart?:number,resumeAt?:number,tacviewEnd?:number){
  // Start on the first frame of the default map source, not the earliest timestamp across both sources.
  const snapshot=trace?.snapshots[0],mark=trace?.marks[0];
  const source=snapshot||tacviewStart===undefined?'snapshot':'tacview';
  const first=snapshot?.time??tacviewStart??mark?.time??0;
  const start=Math.min(snapshot?.time??Infinity,mark?.time??Infinity,tacviewStart??Infinity);
  const resume=resumeAt!==undefined&&Number.isFinite(resumeAt);
  const end=snapshot?trace!.end:Math.max(trace?.end??0,tacviewEnd??0);
  const time=resume&&Number.isFinite(start)?Math.max(snapshot?.time??start,Math.min(resumeAt,end)):first;
  const frame=resume&&trace?at(trace.snapshots,time):snapshot;
  const transcriptScene=resume&&trace?at(trace.marks,time)?.scene:mark?.scene;
  return {source,scene:frame?.scene??(transcriptScene||trace?.scenes[0]||0),time,start} as const;
}

export async function* lines(source: Blob | ReadableStream<Uint8Array>): AsyncGenerator<[string, number, number]> {
  const decoder = new TextDecoder();
  let parts: Uint8Array[] = [], size = 0, offset = 0;
  function finish(part: Uint8Array): [string, number, number] {
    let bytes = part;
    if (size) {
      bytes = new Uint8Array(size + part.length); let p = 0;
      for (const piece of parts) { bytes.set(piece, p); p += piece.length; } bytes.set(part, p);
    }
    const result: [string, number, number] = [decoder.decode(bytes), offset, bytes.length];
    offset += bytes.length + 1; parts = []; size = 0; return result;
  }
  const reader = (source instanceof ReadableStream ? source : source.stream()).getReader();
  try { for (;;) {
    const {value, done} = await reader.read(); if (done) break;
    let p = 0, nl: number;
    while ((nl = value.indexOf(10, p)) >= 0) { yield finish(value.subarray(p, nl)); p = nl + 1; }
    if (p < value.length) { parts.push(value.subarray(p)); size += value.length - p; }
  } } finally { reader.releaseLock(); }
  if (size) yield finish(new Uint8Array());
}

export function promptPlacementAt(mark:Mark,time:number){
  if(time<mark.time)return 'not yet submitted';
  return mark.placements?.findLast(change=>change.time<=time)?.placement??'placement not recorded';
}
export async function indexTrace(blob: Blob | ReadableStream<Uint8Array>): Promise<Trace> {
  const snapshots: Snapshot[] = [], marks: Mark[] = [], scenes = new Set<number>();
  const ownership:Trace['ownership']=[];let owners:Ownership={},authoritative=false;
  const clocks:Trace['clocks']={};
  const missions:Trace['missions']={},briefed=new Set<number>();let nextMission:RecordedMission|undefined;
  const objectivesHistory:Record<number,ObjectiveSnapshot[]>={};
  const lastObjectivesSig=new Map<number,string>();
  const lastRawBriefingSig=new Map<number,string>();
  const lastRawObjectivesSig=new Map<number,string>();
  const lastRawReports=new Map<number,Row[]>();
  const sceneSeenReports=new Map<number,Set<string>>();
  const sceneSeenReportHeadlines=new Map<number,Set<string>>();
  const sceneSeenObjectives=new Map<number,Map<string,string>>();
  const sceneObjectivesKnown=new Set<number>();
  const sceneBriefingBody=new Map<number,string>();
  const sceneSeenBriefings=new Map<number,Set<string>>();
  const getSet=(map:Map<number,Set<string>>,sc:number)=>{let s=map.get(sc);if(!s){s=new Set();map.set(sc,s);}return s;};
  const getObjMap=(sc:number)=>{let m=sceneSeenObjectives.get(sc);if(!m){m=new Map();sceneSeenObjectives.set(sc,m);}return m;};
  const reportSig=(kind:string,reportTime:string|undefined,text:string)=>JSON.stringify([kind,reportTime??null,text.trim()]);
  const reportHeadlineSig=(kind:string,text:string)=>JSON.stringify([kind,text.trim().split('\n',1)[0].slice(0,120)]);
  const prompts=new Map<string,Mark>();
  const senders=new Map<string,string>(),replies=new Map<Mark,string>();
  const peerPrompts=new Map<string,Mark>(),peerReceipts=new Map<Mark,string>();
  const orders=new Map<string,Mark>(),receipts=new Map<Mark,{key:string;label:string}>(),toolOrders=new Map<Mark,string[]>();
  let actors=new Map<string,string>(),contacts=new Map<string,string>();
  const motion=new ContactMotionHistory();
  const lossHistory=new SnapshotLossHistory(),losses:Trace['losses']={};
  const headingCalibrators=new Map<number,HeadingCalibrator>();
  let legacyHeadings=false,lastHeadingSnapshot:Row|undefined;
  let launchDecks:ReadonlyMap<string,string>|undefined,takeoffSequence=0,recoveryDestinationsRecorded=false;
  let scene = 0, clock = 0, end = 0, skipped = 0;
  let side:CommanderSide|undefined,archived=false;
  for await (const [line, offset, length] of lines(blob)) {
    if (!line.trim()) continue;
    let row: Row; try { row = JSON.parse(line); } catch { skipped++; motion.clear(); continue; }
    if (!row || typeof row !== 'object') { skipped++; motion.clear(); continue; }
    if(row.event==='replay_archive'){archived=true;continue;}
    const snapshot=Number.isFinite(row.snapshot_sequence)&&Array.isArray(row.own_units);
    const context=row.event==='replay_context'&&Array.isArray(row.own_units);
    // Snapshot and explicit roster rows establish the scene; invalidation/feedback may
    // cite a different generation and must not move later transcript entries into it.
    if (Number.isFinite(row.scene_generation) && (Array.isArray(row.own_units)||row.event==='commander_ownership')&&scene!==row.scene_generation){
      scene=row.scene_generation;owners={};authoritative=false;actors.clear();contacts.clear();launchDecks=undefined;takeoffSequence=0;lastHeadingSnapshot=undefined;
    }
    const time = [row.simulation_s, row.feedback?.simulation_s, row.context?.battlefield?.simulation_s, clock].find(Number.isFinite);
    end = Math.max(end, time);
    if(row.event==='replay_clock'){clock=time;continue;}
    if (snapshot||context) {
      // Session headers precede the first observation that identifies their scene.
      if(nextMission){const mission=missions[scene]??={};
        for(const key of ['title','description','briefing'] as const)if(!mission[key]&&nextMission[key])mission[key]=nextMission[key];
        nextMission=undefined;
      }
      if(!briefed.has(scene)){
        const rawBrief=row.mission_briefing?JSON.stringify(row.mission_briefing):'';
        if(rawBrief&&rawBrief!==lastRawBriefingSig.get(scene)){
          lastRawBriefingSig.set(scene,rawBrief);
          const opening=snapshotBriefing(row);
          if(Object.keys(opening).length){
            missions[scene]={...opening,...missions[scene]};
            briefed.add(scene);
            const body=briefingTextBody(opening);
            if(body){sceneBriefingBody.set(scene,body);getSet(sceneSeenBriefings,scene).add(body);}
          }
        }
      }else if(snapshot&&row.mission_briefing){
        const rawBrief=JSON.stringify(row.mission_briefing);
        if(rawBrief!==lastRawBriefingSig.get(scene)){
          lastRawBriefingSig.set(scene,rawBrief);
          const updated=snapshotBriefing(row);
          const body=briefingTextBody(updated);
          const prev=sceneBriefingBody.get(scene);
          if(body&&prev&&body!==prev){
            sceneBriefingBody.set(scene,body);
            const seen=getSet(sceneSeenBriefings,scene);
            if(!seen.has(body)){
              seen.add(body);
              const bulletin=missionBulletin({event:'mission_briefing_update',text:body});
              if(bulletin)marks.push({time,scene,offset,length,kind:'mission_briefing_update',label:bulletin.title,thread:missionFeedThread,preview:body.split('\n',1)[0].slice(0,200),bulletin});
            }
          }
        }
      }
      if(row.player_objectives&&row.player_objectives.known!==false){
        const rawObj=JSON.stringify(row.player_objectives);
        if(rawObj!==lastRawObjectivesSig.get(scene)){
          lastRawObjectivesSig.set(scene,rawObj);
          const objItems=snapshotObjectives(row);
          if(row.player_objectives.known===true||objItems.length){
            const sig=JSON.stringify(objItems);
            if(lastObjectivesSig.get(scene)!==sig){
              lastObjectivesSig.set(scene,sig);
              (objectivesHistory[scene]??=[]).push({time,entries:objItems});
            }
            if(snapshot){
              const seenObj=getObjMap(scene),known=sceneObjectivesKnown.has(scene);
              for(const o of objItems){
                if(o.state==='unknown')continue;
                const prev=seenObj.get(o.id);
                if(prev!==o.state&&(known||o.state!=='active')){
                  const bulletin=missionBulletin({event:'objective_changed',text:o.name,data:{objective_id:o.id,previous_state:prev??null,state:o.state}});
                  if(bulletin)marks.push({time,scene,offset,length,kind:'objective_changed',label:`Objective · ${bulletin.badge}`,thread:missionFeedThread,preview:o.name.slice(0,200),bulletin});
                }
                seenObj.set(o.id,o.state);
              }
              sceneObjectivesKnown.add(scene);
            }
          }
        }
      }
      if(snapshot&&Array.isArray(row.mission_reports)&&row.mission_reports.length){
        const prevReports=lastRawReports.get(scene);
        const sameReports=!!prevReports&&prevReports.length===row.mission_reports.length&&row.mission_reports.every((r:Row,i:number)=>{
          const p=prevReports[i];
          return r?.kind===p?.kind&&r?.time===p?.time&&r?.text===p?.text&&r?.truncated===p?.truncated&&r?.text_chunks?.length===p?.text_chunks?.length&&
            (r?.text_chunks??[]).every((c:string,j:number)=>c===p?.text_chunks?.[j]);
        });
        if(!sameReports){
          lastRawReports.set(scene,row.mission_reports);
          const seen=getSet(sceneSeenReports,scene),headlines=getSet(sceneSeenReportHeadlines,scene);
          for(const r of snapshotReports(row)){
            const sig=reportSig(r.kind,r.time,r.text);
            if(seen.has(sig))continue;
            seen.add(sig);headlines.add(reportHeadlineSig(r.kind,r.text));
            const bulletin=missionBulletin({event:'mission_report',text:r.text,data:{report_kind:r.kind,time:r.time??null,truncated:r.truncated}});
            if(bulletin)marks.push({time,scene,offset,length,kind:'mission_report',label:bulletin.title,thread:missionFeedThread,preview:r.text.split('\n',1)[0].slice(0,200),bulletin});
          }
        }
      }
      const sample=readMissionClock(row.mission_clock);
      if(sample){const changes=clocks[scene]??=[];if(!sameMissionClock(changes.at(-1)?.clock,sample))changes.push({time,clock:sample});}
      for(const unit of row.own_units){
        if(unit.identity?.display_name)actors.set(unit.actor_id,unit.identity.display_name);
      }
      contacts=new Map((row.contacts??[]).filter((c:Row)=>c.classification?.label||c.details?.class_label)
        .map((c:Row)=>[c.track_id,c.classification?.label??c.details.class_label]));
      clock = time; scenes.add(scene);
      if(context)continue;
      // Pin the latest observed launch deck to each frame. Never project a later
      // takeoff or recovery order backwards when seeking through an old trace.
      let updatedDecks:Map<string,string>|undefined;
      const lastTakeoff=takeoffSequence;
      for(const event of !recoveryDestinationsRecorded&&Array.isArray(row.battlefield_events)?row.battlefield_events:[]){
        if(event?.kind!=='own_aircraft_took_off'||typeof event.actor_id!=='string'||typeof event.deck_actor_id!=='string'||
          !Number.isSafeInteger(event.sequence)||event.sequence<=lastTakeoff)continue;
        (updatedDecks??=new Map(launchDecks)).set(event.actor_id,event.deck_actor_id);
        takeoffSequence=Math.max(takeoffSequence,event.sequence);
      }
      launchDecks=updatedDecks??launchDecks;
      motion.observe(row);
      if(legacyHeadings){
        let cal=headingCalibrators.get(scene);
        if(!cal){cal=new HeadingCalibrator();headingCalibrators.set(scene,cal);}
        if(!cal.full){
          if(breaksContactContinuity(lastHeadingSnapshot,row))cal.resetContinuity();
          lastHeadingSnapshot=row;
          for(const u of row.own_units){
            const p=coord(u.position),h=u.tactical_state?.heading_deg;
            if(p&&Number.isFinite(h))cal.observe(`u:${u.actor_id}`,time,p[0],p[1],h,u.speed_knots);
          }
          for(const w of row.own_weapons_in_flight??[]){
            const p=coord(w.position),h=w.heading_deg;
            if(p&&Number.isFinite(h)&&w.shot_id)cal.observe(`w:${w.shot_id}`,time,p[0],p[1],h,w.speed_knots);
          }
        }
      }
      const confirmed=lossHistory.observe(row);
      if(confirmed.length)(losses[scene]??=[]).push(...confirmed);
      const motions=estimatedContactMotions(motion,row);
      snapshots.push({time, scene, offset, length,motions,launchDecks});
    } else {
      if(row.event==='companion_session'||row.event==='companion_reattach'){
        launchDecks=undefined;takeoffSequence=0;
        recoveryDestinationsRecorded=row.recovery_destinations_recorded===true;
        legacyHeadings=!hasTrueHeadingFrame(row.native_settings);
        if(row.control_role==='player'||row.control_role==='opponent')side??=row.control_role;
        else if(row.title==='Opposing side')side??='opponent';
        nextMission={};for(const key of ['title','description','briefing'] as const)
          if(typeof row[key]==='string'&&row[key].trim())nextMission[key]=row[key].trim();
      }
      if(['companion_session','companion_reattach','recording_gap'].includes(row.event)){
        motion.clear();lastHeadingSnapshot=undefined;for(const cal of headingCalibrators.values())cal.resetContinuity();
      }
      const feedback = row.feedback ?? row;
      const kind = row.command ? 'command' : feedback.stage != null ? 'receipt' : row.event ?? 'metadata';
      const thread=typeof row.thread==='string'&&row.thread.trim()?row.thread:kind==='agent_prompt'?'Unknown recipient':'Theater';
      const address=kind==='agent_prompt'?promptAddress(thread,row.data?.sender):kind==='agent_tool'?sentMessageAddress(row):undefined;
      const label = address ? addressTitle(address) : kind === 'receipt' ? `${actors.get(feedback.actor_id)??'Game bridge'} · ${receiptLabel(feedback)}` :
        kind === 'command' ? orderTitle(row.command,row.actor_name??actors.get(row.command.actor_id)) :
        kind === 'agent_tool' || kind === 'agent_tool_refused' ? toolTitle(row,row.actor_name??actors.get(row.data?.requested?.actor_id??row.data?.actor_id))! :
        kind === 'agent_reply' ? thread : String(kind).replaceAll('_',' ');
      if(row.event==='commander_ownership')authoritative=true;
      if(!authoritative||row.event==='commander_ownership'){
        const next=ownershipUpdate(owners,row);
        if(next){owners=next;ownership.push({time,scene,owners});if(scene!==0)scenes.add(scene);}
      }
      if(row.event==='companion_briefing'){
        if(typeof row.briefing==='string'&&row.briefing.trim()){
          const target=Number.isFinite(row.scene_generation)?row.scene_generation:scene;
          const mission=missions[target]??={};
          if(!mission.briefing)mission.briefing=row.briefing.trim();
        }
        continue;
      }
      if(row.event==='commander_ownership'||row.event==='cinematic_director')continue; // Spectator diagnostics do not belong in the commander feed.
      if(isMissionBulletin(kind)){
        const bulletin=missionBulletin(row);
        if(!bulletin)continue;
        const targetScene=Number.isFinite(row.scene_generation)?row.scene_generation:Number.isFinite(row.data?.scene_generation)?row.data.scene_generation:scene;
        if(kind==='mission_report'){
          const rk=bulletin.kind==='intel'?'intel':bulletin.kind==='briefing'?'briefing':'message';
          const sig=reportSig(rk,bulletin.reportTime,bulletin.text);
          const seen=getSet(sceneSeenReports,targetScene);
          if(seen.has(sig))continue;
          seen.add(sig);getSet(sceneSeenReportHeadlines,targetScene).add(reportHeadlineSig(rk,bulletin.text));
        }else if(kind==='mission_briefing_update'){
          const seen=getSet(sceneSeenBriefings,targetScene);
          if(seen.has(bulletin.text))continue;
          seen.add(bulletin.text);
          sceneBriefingBody.set(targetScene,bulletin.text);
        }else if(kind==='objective_changed'){
          const objId=typeof row.data?.objective_id==='string'&&row.data.objective_id?row.data.objective_id:bulletin.text;
          const seenObj=getObjMap(targetScene);
          const st=bulletin.objectiveState??'unknown';
          if(seenObj.get(objId)===st)continue;
          seenObj.set(objId,st);
          sceneObjectivesKnown.add(targetScene);
        }
        marks.push({time,scene:targetScene,offset,length,kind,label:bulletin.badge?`${bulletin.title} · ${bulletin.badge}`:bulletin.title,
          thread:missionFeedThread,preview:bulletin.text.split('\n',1)[0].slice(0,200),bulletin});
        continue;
      }
      if(kind==='agent_prompt'&&Array.isArray(row.data?.triggering_events)){
        // Legacy compacted recordings without snapshots or explicit mission_* rows may still hold reports/objectives in triggering_events.
        for(const ev of row.data.triggering_events as Row[]){
          if(!ev||typeof ev!=='object')continue;
          const evTime=Number.isFinite(ev.simulation_s)?ev.simulation_s as number:time;
          if(ev.kind==='mission_report'){
            const hasFullText=typeof ev.text==='string'&&ev.text.trim().length>0;
            const text=hasFullText?ev.text.trim():typeof ev.headline==='string'?ev.headline.trim():'';
            if(!text)continue;
            const rk=reportKind(ev.report_kind),rt=typeof ev.time==='string'&&ev.time.trim()?ev.time.trim():undefined;
            const sig=reportSig(rk,rt,text),hlSig=reportHeadlineSig(rk,text);
            const seen=getSet(sceneSeenReports,scene),headlines=getSet(sceneSeenReportHeadlines,scene);
            if(seen.has(sig)||(!hasFullText&&headlines.has(hlSig)))continue;
            seen.add(sig);headlines.add(hlSig);
            const bulletin=missionBulletin({event:'mission_report',text,data:{report_kind:rk,time:rt??null,truncated:ev.truncated===true}});
            if(bulletin)marks.push({time:evTime,scene,offset,length,kind:'mission_report',label:bulletin.title,thread:missionFeedThread,preview:text.split('\n',1)[0].slice(0,200),bulletin});
          }else if(ev.kind==='objective_changed'){
            const name=typeof ev.name==='string'?ev.name.trim():'';
            const st=objectiveState(ev.state);
            if(!name||st==='unknown')continue;
            const objId=typeof ev.objective_id==='string'&&ev.objective_id?ev.objective_id:name;
            const seenObj=getObjMap(scene);
            if(seenObj.get(objId)===st)continue;
            seenObj.set(objId,st);sceneObjectivesKnown.add(scene);
            const bulletin=missionBulletin({event:'objective_changed',text:name,data:{objective_id:objId,previous_state:ev.previous_state??null,state:st}});
            if(bulletin)marks.push({time:evTime,scene,offset,length,kind:'objective_changed',label:`Objective · ${bulletin.badge}`,thread:missionFeedThread,preview:name.slice(0,200),bulletin});
          }
        }
      }
      const text=typeof row.text==='string'&&['agent_prompt','agent_reply','agent_failure','agent_status'].includes(kind)?row.text:undefined;
      const packet=structuredPrompt(row);
      const preview=packet?.kind==='assignment'?'Assignment update':packet?.kind==='analysis'?'Analysis result':kind==='agent_tool_refused'?(typeof row.data?.error==='string'?row.data.error:typeof row.text==='string'?row.text:'').slice(0,200):text?.split('\n',1)[0].slice(0,200);
      const mark:Mark={time,scene,offset,length,kind,label,thread,preview};
      const taskRole=feedTaskRole(row);if(taskRole)mark.taskRole=taskRole;
      mark.activity=kind==='command'?[{label:orderAction(row.command),count:1}]:kind==='receipt'?[{label:'Bridge receipts',count:1}]:activityCounts(row);
      if(text!==undefined&&!mark.activity)mark.message=chatMessage(row,actors,packet);
      if(address&&!mark.activity)mark.address=address;
      if(kind==='agent_status')mark.label=`${thread} · Model status`;
      if(kind==='command'){
        mark.preview=orderSummary(row.command,id=>contacts.get(id));
        if(typeof row.command.command_id==='string')orders.set(commandKey(row.command,scene),mark);
      }else if(kind==='receipt'&&typeof feedback.command_id==='string')receipts.set(mark,{key:commandKey(feedback,scene),label:receiptLabel(feedback)});
      if(kind==='agent_tool'){
        if(typeof row.data?.native_receipt?.command_id==='string'){
          const receipt=row.data.native_receipt;
          toolOrders.set(mark,[commandKey({...receipt,session_id:receipt.session_id??row.data.requested?.link_id},scene)]);
        }else if(Array.isArray(row.data?.results)){
          const keys=row.data.results.filter((r:Row)=>typeof r?.native_receipt?.command_id==='string')
            .map((r:Row)=>commandKey({...r.native_receipt,session_id:r.native_receipt.session_id??row.data.requested?.link_id},scene));
          if(keys.length)toolOrders.set(mark,keys);
        }
      }
      if(kind==='agent_reply'){
        const key=promptKey(row);if(key)replies.set(mark,key);
      }
      const peerId=peerMessageKey(row),peer=peerId&&JSON.stringify([scene,peerId]);
      if(peer)mark.peerKey=peer;
      if(peer&&kind==='agent_prompt')peerPrompts.set(peer,mark);
      if((kind==='agent_prompt'||kind==='agent_tool'&&row.text==='send_message')&&['queue','steer'].includes(row.data?.mode))
        mark.delivery={mode:row.data.mode,submission:row.data.submission,replaces_submission:row.data.replaces_submission};
      if(kind==='agent_tool'&&row.text==='send_message'){
        if(typeof row.data?.message==='string')mark.peerText=row.data.message;
        if(mark.delivery&&(row.data?.placement==='queued'||row.data?.placement==='placed'))mark.placements=[{time,placement:row.data.placement}];
        if(peer)peerReceipts.set(mark,peer);
      }
      if(kind==='agent_prompt'||kind==='agent_prompt_status'){
        const key=promptKey(row),status=row.data?.placement;
        const prompt=kind==='agent_prompt'?mark:key===undefined?undefined:prompts.get(key);
        if(kind==='agent_prompt'&&key!==undefined){
          prompts.set(key,mark);
          if(typeof row.data?.sender==='string'&&row.data.sender.trim())senders.set(key,row.data.sender);
        }
        if(prompt&&(status==='queued'||status==='placed'||status==='not placed'||status==='superseded')){
          (prompt.placements??=[]).push({time,placement:status,...(row.data?.superseded_by?{superseded_by:row.data.superseded_by}:{})});
        }
        if(kind==='agent_prompt_status'&&prompt)continue; // Placement and attached task reports belong to the original input.
      }
      marks.push(mark);
    }
  }
  if (!archived&&!snapshots.length && !marks.some(m => /terra_request|review_input|agent_|command|mission_report|mission_briefing_update|objective_changed/.test(m.kind))) throw Error('No supported trace records.');
  for(const [mark,key] of peerReceipts){
    const prompt=peerPrompts.get(key);mark.peerText??=prompt?.message?.text;
    if(mark.delivery&&prompt?.placements?.length){
      const initial=mark.placements?.[0];
      mark.placements=initial&&initial.time<prompt.placements[0].time?[initial,...prompt.placements]:prompt.placements;
    }
  }
  for(const [mark,key] of replies){
    const address=replyAddress(mark.thread,senders.get(key));
    if(address){mark.address=address;mark.label=addressTitle(address);}
  }
  // Keep the dispatch and tool result inspectable, but count their shared action once per summary.
  for(const [mark,keys] of toolOrders){
    const action=mark.activity?.[0];if(!action)continue;
    const matched:string[]=[];
    for(const key of keys){
      const order=orders.get(key);
      if(order?.scene!==mark.scene||order.thread!==mark.thread)continue;
      order.activity=[{...action,orderKey:key}];
      matched.push(key);
    }
    if(matched.length)mark.activity=matched.map(key=>({...action,orderKey:key}));
  }
  const grouped=new Set<Mark>();
  for(const [mark,{key,label}] of receipts){
    const order=orders.get(key);if(!order)continue;
    grouped.add(mark);(order.updates??=[]).push({time:mark.time,label,offset:mark.offset,length:mark.length});
  }
  for(const order of orders.values())order.updates?.sort((a,b)=>a.time-b.time||a.offset-b.offset);
  const timeline=marks.filter(mark=>!grouped.has(mark));
  timeline.sort((a,b)=>a.time-b.time||a.offset-b.offset);
  // Assignment receipts may share the exact same timestamp; keep append order for ties.
  ownership.sort((a,b)=>a.time-b.time);
  const headingCorrections:Record<number,HeadingCorrection>={};
  for(const [sc,cal] of headingCalibrators){
    const fit=cal.fit();
    if(fit)headingCorrections[sc]=fit;
  }
  return {snapshots, marks:timeline, ownership, clocks, missions, ...(Object.keys(objectivesHistory).length?{objectives:objectivesHistory}:{}), losses, ...(Object.keys(headingCorrections).length?{headingCorrections}:{}), scenes:[...scenes], skipped, end, side};
}
function commandKey(c:Row,scene:number){return JSON.stringify([c.session_id??'',c.scene_generation??scene,c.command_id]);}
export async function original(blob: Blob, r: Pick<Snapshot, 'offset'|'length'>): Promise<Row> {
  return JSON.parse(await blob.slice(r.offset, r.offset+r.length).text());
}
export function at<T extends {time:number}>(rows: T[], t: number): T | undefined {
  let lo=0, hi=rows.length;
  while (lo<hi) { const mid=(lo+hi)>>>1; if (rows[mid].time<=t) lo=mid+1; else hi=mid; }
  return rows[lo-1];
}
/** Within a scene the roles follow simulation time; across scenes only file offsets are chronological. */
export function indexTaskRoles(marks:readonly Mark[]){
  const byScene=new Map<number,Map<string,{time:number;role:TaskRole}[]>>();
  const first=new Map<string,{offset:number;role:TaskRole}>();
  for(const {taskRole,time,scene,offset} of marks){
    if(!taskRole)continue;
    const {name,role}=taskRole,earliest=first.get(name);
    if(!earliest||offset<earliest.offset)first.set(name,{offset,role});
    let groups=byScene.get(scene);
    if(!groups){groups=new Map();byScene.set(scene,groups);}
    const prior=groups.get(name);
    if(!prior)groups.set(name,[{time,role}]);
    else if(prior.at(-1)?.role!==role)prior.push({time,role});
  }
  return {byScene,first};
}
export function taskRoleAt(index:ReturnType<typeof indexTaskRoles>,scene:number,name:string,time:number):TaskRole|undefined{
  const history=index.byScene.get(scene)?.get(name);
  if(history?.length)return (at(history,time)??history[0]).role;
  return index.first.get(name)?.role;
}
export function replayOwnersAt(sceneOwnership:Trace['ownership'],time:number):Ownership|undefined{
  return sceneOwnership.length?(at(sceneOwnership,time)?.owners??emptyRoster):undefined;
}
const emptyRoster:Ownership=Object.freeze({});
export function nearest<T extends {time:number}>(rows:T[],time:number):T|undefined{
  let lo=0,hi=rows.length;
  while(lo<hi){const mid=(lo+hi)>>>1;if(rows[mid].time<time)lo=mid+1;else hi=mid;}
  const next=rows[lo],previous=rows[lo-1];
  if(!previous)return next;
  return next&&next.time-time<time-previous.time?next:previous;
}
function coord(v?: Row): Coord|undefined { return v && Number.isFinite(v.longitude_deg) && Number.isFinite(v.latitude_deg) ? [v.longitude_deg,v.latitude_deg] : undefined; }
const feet=(metres:unknown)=>typeof metres==='number'&&Number.isFinite(metres)?metres/0.3048:undefined;
export const colors = {unknown:'#e9cd71', hostile:sideColors.opponent, neutral:'#89dbac', friendly:sideColors.player};

export function recoveryBase(unit:Row,launchDecks?:ReadonlyMap<string,string>):{id:string;estimated?:true}|undefined{
  if(unit.kind!==3&&unit.kind!==4)return;
  const direct=unit.tactical_state?.home_base_actor_id;
  if(typeof direct==='string')return {id:direct};
  const launch=launchDecks?.get(unit.actor_id);
  if(launch)return {id:launch,estimated:true};
}

const isEngagementActivity=(activity:unknown)=>typeof activity==='string'&&/^(?:aligning|attack(?:ing)?)$/i.test(activity.replace(/[\s_-]+/g,''));
const samePoint=(a:Coord,b:Coord)=>Math.abs(a[0]-b[0])<1e-5&&Math.abs(a[1]-b[1])<1e-5;

export function snapshotPlot(row: Row,motions?:Record<string,DisplayMotion>,side:CommanderSide='player',launchDecks?:ReadonlyMap<string,string>,headingCorrection?:HeadingCorrection): Plot[] {
  // Snapshots report affiliation relative to their observer. The chart keeps colors fixed by side.
  const own=sideAffiliation(side);
  const rawUnits:Row[]=row.own_units??[],rawContacts:Row[]=row.contacts??[],rawWeapons:Row[]=row.own_weapons_in_flight??[];
  const ownedPos=new Map<string,Coord>(),ownedLabel=new Map<string,string>(),ownedHeading=new Map<string,number>();
  for(const u of rawUnits){
    const p=coord(u.position);if(p)ownedPos.set(u.actor_id,p);
    ownedLabel.set(u.actor_id,u.identity?.display_name||u.actor_id);
    const h=correctLegacyHeading(u.tactical_state?.heading_deg,p,headingCorrection);
    if(h!==undefined)ownedHeading.set(u.actor_id,h);
  }
  const contactPos=new Map<string,Coord>(),contactLabel=new Map<string,string>();
  for(const c of rawContacts){
    contactLabel.set(c.track_id,c.details?.class_label||c.classification?.label||c.track_id);
    if(c.location_kind===1){const p=coord(c.position_estimate);if(p)contactPos.set(c.track_id,p);}
  }
  const launchedTargets=new Map<string,Set<string>>();
  for(const shot of rawWeapons){
    if(typeof shot.launcher_id==='string'&&typeof shot.target_track_id==='string'){
      let set=launchedTargets.get(shot.launcher_id);
      if(!set){set=new Set();launchedTargets.set(shot.launcher_id,set);}
      set.add(shot.target_track_id);
    }
  }
  const units: Plot[] = rawUnits.map((u:Row) => {
    const pos=ownedPos.get(u.actor_id);
    const activity=u.platform_controls?.activity??u.tactical_state?.activity;
    const weaponName=(id:unknown)=>typeof id==='string'?(u.surface_weapons?.entries?.find((w:Row)=>w.weapon_id===id)?.label||id):undefined;
    const resolveLegPos=(leg:Row|undefined,queuedPoint:Row|undefined,started?:boolean):Coord|undefined=>{
      const direct=coord(queuedPoint)??coord(leg?.point);
      if(direct)return direct;
      if(started){const active=coord(u.platform_controls?.active_waypoint);if(active)return active;}
      const rel=leg?.relative;
      if(rel&&typeof rel.reference_actor_id==='string'&&Number.isFinite(rel.bearing_deg)&&Number.isFinite(rel.distance_nmi)){
        const refPos=ownedPos.get(rel.reference_actor_id);
        if(refPos){
          const refHeading=ownedHeading.get(rel.reference_actor_id);
          if(rel.rotate_with_reference&&refHeading===undefined)return;
          const bearing=rel.bearing_deg+(rel.rotate_with_reference?(refHeading??0):0);
          return destinationCoord(refPos,bearing,rel.distance_nmi);
        }
      }
    };
    const buildWaypoint=(position:Coord,source:PlotWaypoint['source'],baseKind:PlotWaypoint['kind'],leg?:Row,legId?:string,started?:boolean):PlotWaypoint=>{
      const rawAttack=leg?.attack;
      const attack:WaypointAttack|undefined=rawAttack?{
        ...(typeof rawAttack.track_id==='string'?{trackId:rawAttack.track_id,targetLabel:contactLabel.get(rawAttack.track_id)??rawAttack.track_id}:{}),
        ...(coord(rawAttack.point)?{point:coord(rawAttack.point)}:{}),
        ...(typeof rawAttack.weapon_id==='string'?{weaponId:rawAttack.weapon_id,weaponLabel:weaponName(rawAttack.weapon_id)}:{}),
        ...(Number.isFinite(rawAttack.rounds)?{rounds:rawAttack.rounds}:{}),
        ...(typeof rawAttack.salvo==='string'?{salvo:rawAttack.salvo}:{}),
        ...(Number.isFinite(rawAttack.radius_nmi)?{radiusNmi:rawAttack.radius_nmi}:{}),
      }:undefined;
      const rawRel=leg?.relative;
      const relative:WaypointRelative|undefined=rawRel&&typeof rawRel.reference_actor_id==='string'?{
        referenceActorId:rawRel.reference_actor_id,
        referenceLabel:ownedLabel.get(rawRel.reference_actor_id)??rawRel.reference_actor_id,
        bearingDeg:rawRel.bearing_deg,distanceNmi:rawRel.distance_nmi,
        rotateWithReference:rawRel.rotate_with_reference===true,holdStation:rawRel.hold_station===true,
      }:undefined;
      const kind:PlotWaypoint['kind']=attack?'attack':relative?'relative':baseKind;
      return {
        id:'',actorId:u.actor_id,index:0,position,source,kind,
        ...(legId?{legId}:{}),
        ...(started?{started:true}:{}),
        ...(typeof leg?.speed==='string'?{speed:leg.speed}:{}),
        ...(typeof leg?.vertical==='string'?{vertical:leg.vertical}:{}),
        ...(Number.isFinite(leg?.altitude_ft)?{altitudeFt:leg!.altitude_ft}:{}),
        ...(Number.isFinite(leg?.depth_ft)?{depthFt:leg!.depth_ft}:{}),
        ...(typeof leg?.emcon==='boolean'?{emcon:leg.emcon}:{}),
        ...(typeof leg?.air_radar==='boolean'?{airRadar:leg.air_radar}:{}),
        ...(typeof leg?.surface_radar==='boolean'?{surfaceRadar:leg.surface_radar}:{}),
        ...(typeof leg?.active_sonar==='boolean'?{activeSonar:leg.active_sonar}:{}),
        ...(typeof leg?.towed_sonar==='boolean'?{towedSonar:leg.towed_sonar}:{}),
        ...(Number.isFinite(leg?.towed_duration_s)?{towedDurationS:leg!.towed_duration_s}:{}),
        ...(typeof leg?.posture==='string'?{posture:leg.posture}:{}),
        ...(typeof leg?.visual_track_id==='string'?{visualTrackId:leg.visual_track_id,visualTargetLabel:contactLabel.get(leg.visual_track_id)??leg.visual_track_id}:{}),
        ...(leg?.finish==='return_to_base'||leg?.finish==='return_to_station'||leg?.finish==='refuel'?{finish:leg.finish}:{}),
        ...(typeof leg?.tanker_id==='string'?{tankerId:leg.tanker_id,tankerLabel:ownedLabel.get(leg.tanker_id)??leg.tanker_id}:{}),
        ...(attack?{attack}:{}),
        ...(relative?{relative}:{}),
      };
    };

    const waypoints:PlotWaypoint[]=[];
    const queue:Row[]=Array.isArray(u.waypoint_queue)?u.waypoint_queue:[];
    const planned:Row[]=Array.isArray(u.native_route)?u.native_route:[];
    if(queue.length){
      let plannedIndex=0;
      for(const w of queue){
        const src:PlotWaypoint['source']=w.source==='commander'?'commander':w.source==='scenario'?'scenario':'native';
        const leg=src==='commander'?planned[plannedIndex++]:undefined;
        const started=w.started===true||leg?.started===true;
        const p=resolveLegPos(leg,w.point,started);
        if(!p)continue;
        const baseKind:PlotWaypoint['kind']=w.kind==='attack'?'attack':w.kind==='relative'?'relative':'navigate';
        waypoints.push(buildWaypoint(p,src,baseKind,leg,typeof w.leg_id==='string'?w.leg_id:undefined,started));
      }
    }else if(planned.length){
      for(const leg of planned){
        const started=leg.started===true;
        const p=resolveLegPos(leg,undefined,started);
        if(!p)continue;
        waypoints.push(buildWaypoint(p,'commander','navigate',leg,undefined,started));
      }
    }else{
      const rawPoints:Row[]=u.platform_controls?.waypoints??u.tactical_state?.waypoints??[];
      const fallback=rawPoints.map(coord).filter((p):p is Coord=>!!p);
      if(fallback.length){
        for(const [i,p] of fallback.entries())waypoints.push(buildWaypoint(p,'native','navigate',undefined,undefined,i===0&&activity==='Heading to waypoint'));
      }else{
        const active=coord(u.platform_controls?.active_waypoint);
        if(active)waypoints.push(buildWaypoint(active,'native','relative',undefined,undefined,true));
      }
    }

    const base=recoveryBase(u,launchDecks),homeBaseId=base&&ownedLabel.has(base.id)?base.id:undefined;
    const rtbActive=isReturningToBase(u);
    const rtbPlanned=!rtbActive&&waypoints.at(-1)?.finish==='return_to_base';
    if(rtbActive||rtbPlanned){
      const basePos=homeBaseId?ownedPos.get(homeBaseId):undefined;
      if(homeBaseId&&basePos){
        waypoints.push({
          id:`wp:${u.actor_id}:rtb`,actorId:u.actor_id,index:waypoints.length,position:basePos,
          source:'rtb',kind:'rtb',started:rtbActive,baseEstimated:base?.estimated,
          baseActorId:homeBaseId,baseLabel:ownedLabel.get(homeBaseId)??homeBaseId,
          rtbReason:rtbPlanned?'Planned recovery':/bingo/i.test(u.tactical_state?.activity??activity??'')?'Bingo fuel':'Return to base',
        });
      }
    }
    const usedIds=new Set<string>();
    for(let i=0;i<waypoints.length;i++){
      const w=waypoints[i];
      w.index=i;
      let key=w.kind==='rtb'?'rtb':w.legId??String(i);
      let id=`wp:${u.actor_id}:${key}`;
      if(usedIds.has(id))id=`wp:${u.actor_id}:${key}-${i}`;
      usedIds.add(id);w.id=id;
    }

    const engagements:PlotEngagement[]=[];
    if(pos){
      const current=new Map<string,Set<string>>();
      const addCurrent=(trackId:unknown,phase:string)=>{
        if(typeof trackId!=='string')return;
        let set=current.get(trackId);if(!set){set=new Set();current.set(trackId,set);}
        set.add(phase);
      };
      for(const e of u.native_engagements??[])addCurrent(e.track_id,e.phase||'active');
      if(isEngagementActivity(activity))addCurrent(u.tactical_state?.activity_target_track_id,'aligning');
      for(const trackId of launchedTargets.get(u.actor_id)??[])addCurrent(trackId,'in_flight');
      for(const [trackId,phases] of current){
        const to=contactPos.get(trackId);if(!to)continue;
        engagements.push({kind:'current',from:pos,to,trackId,targetLabel:contactLabel.get(trackId)??trackId,phases:[...phases]});
      }
      for(const wp of waypoints){
        if(!wp.attack)continue;
        const to=wp.attack.trackId?contactPos.get(wp.attack.trackId):wp.attack.point;
        if(!to||samePoint(wp.position,to))continue;
        engagements.push({kind:'planned',from:wp.position,to,trackId:wp.attack.trackId,targetLabel:wp.attack.targetLabel,
          weaponLabel:wp.attack.weaponLabel,rounds:wp.attack.rounds,salvo:wp.attack.salvo,waypointId:wp.id});
      }
    }

    const rawTerrain=u.tactical_state?.course_terrain;
    const terrainPoint=coord(rawTerrain?.intersection);
    const courseTerrain:CourseTerrainOverlay|undefined=rawTerrain?.status==='land_ahead'&&terrainPoint
      ?{status:rawTerrain.status,distanceNmi:Number.isFinite(rawTerrain.distance_to_land_on_course_nmi)?rawTerrain.distance_to_land_on_course_nmi:undefined,intersection:terrainPoint}:undefined;

    return {id:u.actor_id,identity:u.identity?.display_name, label:u.identity?.display_name || u.actor_id,
      color:colors[own], kind:'Owned', affiliation:own,domain:ownedDomain(u.kind),position:pos, heading:ownedHeading.get(u.actor_id),
      commandShip:u.kind===1&&u.formation_control===2,
      ...(typeof u.tactical_state?.formation_id==='string'?{formationId:u.tactical_state.formation_id}:{}),
      ...(typeof u.tactical_state?.formation_leader_id==='string'?{formationLeaderId:u.tactical_state.formation_leader_id}:{}),
      ...(homeBaseId?{homeBaseId}:{}),
      electronicWarfare:electronicWarfare(u,true),
      ...(courseTerrain?{courseTerrain}:{}),
      details:{classLabel:u.identity?.class_label,speedKnots:u.speed_knots,heightFt:feet(u.tactical_state?.height_m),
        activity,damage:u.tactical_state?.damage_state,effects:u.tactical_state?.critical_effects},
      route:waypoints.map(w=>w.position),
      ...(u.native_route_loop===true?{routeLoop:true}:{}),
      ...(waypoints.length?{waypoints}:{}),
      ...(engagements.length?{engagements}:{})};
  });
  for (const c of rawContacts) {
    const affiliation=snapshotAffiliation(c.affiliation,side);
    const p: Plot = {id:c.track_id,label:contactLabel.get(c.track_id)!,kind:'Contact',affiliation,domain:reportedDomain(c.details?.reported_type),color:colors[affiliation],
       electronicWarfare:electronicWarfare(c,false),
       details:{classLabel:c.classification?.detail_label,...(motions&&Object.hasOwn(motions,c.track_id)?motions[c.track_id]:displayContactMotion(c)),heightFt:c.details?.reported_height_ft,ageS:c.age_sim_s}};
    if (c.location_kind===1) {
      p.position=contactPos.get(c.track_id);
      const e=c.uncertainty_ellipse;
      if (e) p.ellipse={major:e.semi_major_nmi,minor:e.semi_minor_nmi,angle:e.major_axis_true_deg};
    } else {
      // The stock bridge publishes its map fan with Unknown location and its own reported vertex.
      const s=c.bearing_sector,vertex=coord(s?.origin_estimate);
      if(vertex&&Number.isFinite(s.bearing_true_deg)&&s.half_width_deg>0&&s.half_width_deg<=180){
        p.bearing={origin:vertex,degrees:s.bearing_true_deg,halfWidthDeg:s.half_width_deg,
          ...(Number.isFinite(s.display_range_nmi)&&s.display_range_nmi>0?{displayRangeNmi:s.display_range_nmi}:{})};
      }else if(c.location_kind===2){
        const origin=ownedPos.get(c.bearing_from_actor_id); if (origin && Number.isFinite(c.bearing_deg)) p.bearing={origin,degrees:c.bearing_deg};
      }
    }
    units.push(p);
  }
  for (const shot of rawWeapons) {
    const position=coord(shot.position);if(!position||!shot.shot_id)continue;
    const domain=weaponDomain(shot.weapon_domain,shot.weapon_type);
    const targetPos=typeof shot.target_track_id==='string'?contactPos.get(shot.target_track_id):undefined;
    units.push({id:shot.shot_id,actorId:shot.launcher_id,label:shot.name||shot.shot_id,kind:'Owned weapon',domain,affiliation:own,color:colors[own],position,heading:correctLegacyHeading(shot.heading_deg,position,headingCorrection),
      details:{speedKnots:shot.speed_knots,heightFt:feet(shot.height_m)},
      ...(targetPos?{engagements:[{kind:'current',from:position,to:targetPos,trackId:shot.target_track_id,targetLabel:contactLabel.get(shot.target_track_id)??shot.target_track_id,phases:['in_flight']}]}:{})});
  }
  return units;
}

const annotationKinds=new Set(['label','circle','oval','rectangle','polygon','line','point','patrol_zone']);
const annotationSources=new Set(['authored_symbol','authored_zone','map_point','patrol_zone']);

export function snapshotAnnotations(row?:Row):MapAnnotation[]{
  if(!row)return [];
  const items:MapAnnotation[]=[];
  if(row.mission_areas?.known===true&&Array.isArray(row.mission_areas.entries)){
    for(const a of row.mission_areas.entries as Row[]){
      const center=coord(a?.center);
      if(!center||typeof a.area_id!=='string'||!a.area_id)continue;
      const radius=Number.isFinite(a.radius_nmi)&&a.radius_nmi>=0?a.radius_nmi as number:undefined;
      items.push({
        id:`area:${a.area_id}`,
        kind:'mission_area',
        source:'mission_area',
        rawId:a.area_id,
        label:typeof a.label==='string'&&a.label.trim()?a.label.trim():a.area_id,
        hasLabel:true,
        center,
        ...(radius!==undefined?{radiusNmi:radius}:{}),
        moving:a.moving===true,
        completed:a.completed===true,
      });
    }
  }
  if(row.map_annotations?.known===true&&Array.isArray(row.map_annotations.entries)){
    for(const a of row.map_annotations.entries as Row[]){
      if(!a||typeof a.annotation_id!=='string'||!a.annotation_id)continue;
      if(!annotationKinds.has(a.kind)||!annotationSources.has(a.source))continue;
      const center=coord(a.center);
      const points=Array.isArray(a.points)?a.points.map(coord).filter((p):p is Coord=>!!p):undefined;
      if(!center&&(!points||!points.length))continue;
      const defaultLabel=a.kind==='patrol_zone'?(typeof a.zone_type==='string'&&a.zone_type?`${a.zone_type} patrol`:'Patrol zone'):
        a.source==='map_point'?'Reference point':a.source==='authored_zone'?'Zone':'Map annotation';
      const explicitLabel=typeof a.label==='string'&&a.label.trim()?a.label.trim():undefined;
      items.push({
        id:`ann:${a.annotation_id}`,
        kind:a.kind,
        source:a.source,
        rawId:a.annotation_id,
        label:explicitLabel??defaultLabel,
        hasLabel:explicitLabel!==undefined||a.kind==='patrol_zone'||a.source==='map_point',
        ...(typeof a.color==='string'&&a.color.trim()?{color:a.color.trim()}:{}),
        ...(typeof a.zone_type==='string'&&a.zone_type.trim()?{zoneType:a.zone_type.trim()}:{}),
        ...(center?{center}:{}),
        ...(Number.isFinite(a.radius_nmi)&&a.radius_nmi>=0?{radiusNmi:a.radius_nmi}:{}),
        ...(Number.isFinite(a.radius_x_nmi)&&a.radius_x_nmi>=0?{radiusXNmi:a.radius_x_nmi}:{}),
        ...(Number.isFinite(a.radius_z_nmi)&&a.radius_z_nmi>=0?{radiusZNmi:a.radius_z_nmi}:{}),
        ...(Number.isFinite(a.width_nmi)&&a.width_nmi>=0?{widthNmi:a.width_nmi}:{}),
        ...(Number.isFinite(a.height_nmi)&&a.height_nmi>=0?{heightNmi:a.height_nmi}:{}),
        ...(Number.isFinite(a.bearing_deg)?{bearingDeg:a.bearing_deg}:{}),
        ...(points?.length?{points}:{}),
        ...(Number.isFinite(a.altitude_ft)&&a.altitude_ft>=0?{altitudeFt:a.altitude_ft}:{}),
        ...(a.moving===true?{moving:true}:{}),
      });
    }
  }
  return items;
}

// HTML is parsed as text, not inserted into the page.
export function logEntries(text: string) {
  return [...text.matchAll(/<div\s+class=["']fd\s+([^"']+)["'][^>]*>([\s\S]*?)<\/div>/gi)].map(m=>{
    const label=m[2].replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').trim();
    const sim=label.match(/^\[[^\]]+\]\s*\[[^\]]+\]\s*\[\d+\]\s*(\d+:\d\d(?::\d\d)?)/);
    return {label,time:sim?sim[1].split(':').reduce((n,v)=>60*n+Number(v),0):null};
  });
}
