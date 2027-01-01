import {recoveryBase,type Row} from './replay.ts';

export type UnitInspection={
  kind:'unit';
  commandSpeedKnots?:number;
  maxSpeedKnots?:number;
  posture?:string;
  emcon?:string;
  radars?:string;
  sonar?:string;
  silentRunning?:boolean;
  snorkel?:string;
  sonobuoyMode?:string;
  formation?:{
    role:'leader'|'follower';
    leaderId?:string;leaderLabel?:string;
    mode?:string;pattern?:string;spacingNmi?:number;
    following?:boolean;onStation?:boolean;
    station?:{bearingDeg:number;distanceNmi:number;frame:string};
  };
  fuel?:{
    pct?:number;basis?:string;rangeNmi?:number;
    canTanker?:boolean;canReceiveFuel?:boolean;
  };
  homeBase?:{actorId:string;label:string;estimated?:true};
  activityTarget?:{trackId:string;label:string;reason?:string};
  engagements?:{trackId:string;label:string;phases:string[]}[];
  landAheadNmi?:number;
  movementOwner?:string;
  canCancelRtb?:boolean;
};

export type ContactInspection={
  kind:'contact';
  trackState?:'tracking'|'dormant'|'lost';
  identification?:'detected'|'classified'|'identified';
  radarEchoSize?:string;
  hailAttempted?:boolean;
  uncertainty?:{majorNmi:number;minorNmi:number};
  detections?:{observerLabel?:string;observerActorId?:string;sensorLabel:string}[];
  signatures?:{category:string;label:string}[];
  weaponRanges?:{weaponName:string;targetRole:string;rangeNmi:number}[];
};

export type WeaponInspection={
  kind:'weapon';
  weaponType?:string;
  launcherId?:string;launcherLabel?:string;
  targetTrackId?:string;targetLabel?:string;
};

export type TrackInspection=UnitInspection|ContactInspection|WeaponInspection;

const isTowedSetting=(s:Row)=>/^sensor-(?:tow-)?\d+$/.test(String(s.setting_id??''))&&
  (s.powered!=null||(Array.isArray(s.choices)&&(s.choices.includes('deploy')||s.choices.includes('retract'))));

function formatPosture(u:Row,settings:Map<string,Row>):string|undefined{
  const raw=u.tactical_state?.doctrine??settings.get('weapons')?.value;
  if(typeof raw!=='string'||!raw)return;
  const key=raw.toLowerCase();
  if(key==='free'){
    const autoSurface=u.resolved_auto_engagement?.auto_attack_surface;
    if(autoSurface===true)return 'Weapons free (air & surface)';
    if(autoSurface===false)return 'Weapons free (air only)';
    return 'Weapons free';
  }
  if(key==='tight')return 'Weapons tight';
  if(key==='hold')return 'Weapons hold';
  return raw;
}

function summarizeRadars(settings:Map<string,Row>):string|undefined{
  const parts:string[]=[];
  const air=settings.get('radar-air-search')?.value;
  const surface=settings.get('radar-surface-search')?.value;
  const other=settings.get('sensor-group-other-radar')?.value;
  if(air)parts.push(`Air ${air}`);
  if(surface)parts.push(`Surface ${surface}`);
  if(other==='on'||other==='mixed')parts.push(`Other ${other}`);
  return parts.length?parts.join(' · '):undefined;
}

function summarizeSonar(settingsList:Row[],settings:Map<string,Row>):string|undefined{
  const parts:string[]=[];
  const active=settings.get('sensor-group-active-sonar')?.value;
  if(active)parts.push(`Active ${active}`);
  const towed=settingsList.filter(s=>!s.covered_by_sensor_group&&isTowedSetting(s));
  for(const t of towed){
    if(typeof t.value==='string'&&t.value)parts.push(`Towed ${t.value}`);
  }
  return parts.length?parts.join(' · '):undefined;
}

/** Project rich commander/tactical details only for the currently selected track. */
export function trackInspection(snapshot:Row,id:string,launchDecks?:ReadonlyMap<string,string>):TrackInspection|undefined{
  const ownUnits:Row[]=snapshot.own_units??[];
  const contacts:Row[]=snapshot.contacts??[];
  const weaponsInFlight:Row[]=snapshot.own_weapons_in_flight??[];
  const unitName=(actorId:string)=>ownUnits.find(u=>u.actor_id===actorId)?.identity?.display_name||actorId;
  const contactName=(trackId:string)=>{
    const c=contacts.find(item=>item.track_id===trackId);
    return c?.details?.class_label||c?.classification?.label||trackId;
  };

  const u=ownUnits.find(item=>item.actor_id===id);
  if(u){
    const t=u.tactical_state??{},pc=u.platform_controls??{};
    const settingsList:Row[]=Array.isArray(pc.settings)?pc.settings:[];
    const settings=new Map<string,Row>(settingsList.map(s=>[s.setting_id,s]));
    const emcon=settings.get('emcon')?.value;
    const snorkel=settings.get('snorkel')?.value;

    let formation:UnitInspection['formation'];
    if(u.formation_control===2||u.formation_control===3||t.formation_id){
      const role:'leader'|'follower'=u.formation_control===2||t.is_leader===true?'leader':'follower';
      const fd=u.formation_details;
      formation={
        role,
        ...(role==='follower'&&typeof t.formation_leader_id==='string'?{leaderId:t.formation_leader_id,leaderLabel:unitName(t.formation_leader_id)}:{}),
        ...(typeof t.formation_mode==='string'?{mode:t.formation_mode}:{}),
        ...(typeof fd?.pattern==='string'?{pattern:fd.pattern}:{}),
        ...(Number.isFinite(fd?.spacing_nmi)?{spacingNmi:fd.spacing_nmi}:{}),
        ...(typeof t.following_formation==='boolean'?{following:t.following_formation}:{}),
        ...(typeof t.on_station==='boolean'?{onStation:t.on_station}:{}),
        ...(fd?.station&&Number.isFinite(fd.station.bearing_deg)&&Number.isFinite(fd.station.distance_nmi)?{
          station:{bearingDeg:fd.station.bearing_deg,distanceNmi:fd.station.distance_nmi,frame:fd.station.bearing_frame||''}}:{}),
      };
    }

    let fuel:UnitInspection['fuel'];
    if(u.kind===3||u.kind===4){
      const hasFuel=Number.isFinite(t.fuel_remaining_pct)||t.fuel_range!=null||t.can_tanker===true||t.can_receive_fuel===true;
      if(hasFuel){
        fuel={
          ...(Number.isFinite(t.fuel_remaining_pct)?{pct:t.fuel_remaining_pct}:{}),
          ...(typeof t.fuel_range?.basis==='string'?{basis:t.fuel_range.basis}:{}),
          ...(Number.isFinite(t.fuel_range?.estimate_nmi)?{rangeNmi:t.fuel_range.estimate_nmi}:{}),
          ...(t.can_tanker===true?{canTanker:true}:{}),
          ...(t.can_receive_fuel===true?{canReceiveFuel:true}:{}),
        };
      }
    }

    const base=recoveryBase(u,launchDecks);
    const homeBase=base&&ownUnits.some(u=>u.actor_id===base.id)?{actorId:base.id,label:unitName(base.id),estimated:base.estimated}:undefined;
    const activityTarget=typeof t.activity_target_track_id==='string'?{
      trackId:t.activity_target_track_id,label:contactName(t.activity_target_track_id),
      ...(typeof t.activity_reason==='string'?{reason:t.activity_reason}:{}),
    }:undefined;

    const engMap=new Map<string,Set<string>>();
    const addEng=(trackId:unknown,phase:string)=>{
      if(typeof trackId!=='string')return;
      let set=engMap.get(trackId);if(!set){set=new Set();engMap.set(trackId,set);}
      set.add(phase);
    };
    for(const e of u.native_engagements??[])addEng(e.track_id,e.phase||'active');
    for(const shot of weaponsInFlight)if(shot.launcher_id===u.actor_id&&shot.target_track_id)addEng(shot.target_track_id,'in_flight');
    const engagements=[...engMap.entries()].map(([trackId,phases])=>({trackId,label:contactName(trackId),phases:[...phases]}));

    const movementOwner=u.movement_owner===5?'Human override':u.movement_owner_reason_code==='native_air_operations_steering'?'Air operations':
      u.movement_owner_reason_code==='native_torpedo_evasion_steering'?'Torpedo evasion':undefined;
    const landAheadNmi=t.course_terrain?.status==='land_ahead'&&Number.isFinite(t.course_terrain.distance_to_land_on_course_nmi)
      ?t.course_terrain.distance_to_land_on_course_nmi:undefined;

    return {
      kind:'unit',
      ...(Number.isFinite(pc.command_speed_knots)?{commandSpeedKnots:pc.command_speed_knots}:{}),
      ...(Number.isFinite(u.maximum_speed_knots)?{maxSpeedKnots:u.maximum_speed_knots}:{}),
      ...(formatPosture(u,settings)?{posture:formatPosture(u,settings)}:{}),
      ...(typeof emcon==='string'?{emcon}:{}),
      ...(summarizeRadars(settings)?{radars:summarizeRadars(settings)}:{}),
      ...(summarizeSonar(settingsList,settings)?{sonar:summarizeSonar(settingsList,settings)}:{}),
      ...(typeof t.silent_running==='boolean'?{silentRunning:t.silent_running}:{}),
      ...(typeof snorkel==='string'?{snorkel}:{}),
      ...(typeof t.sonobuoy_mode==='string'?{sonobuoyMode:t.sonobuoy_mode}:{}),
      ...(formation?{formation}:{}),
      ...(fuel?{fuel}:{}),
      ...(homeBase?{homeBase}:{}),
      ...(activityTarget?{activityTarget}:{}),
      ...(engagements.length?{engagements}:{}),
      ...(landAheadNmi!==undefined?{landAheadNmi}:{}),
      ...(movementOwner?{movementOwner}:{}),
      ...(t.native_actions?.includes('cancel_rtb')===true?{canCancelRtb:true}:{}),
    };
  }

  const c=contacts.find(item=>item.track_id===id);
  if(c){
    const d=c.details??{};
    const trackState=([undefined,'tracking','dormant','lost'] as const)[d.track_state];
    const identification=([undefined,'detected','classified','identified'] as const)[d.identification];
    const e=c.uncertainty_ellipse;
    const uncertainty=e&&Number.isFinite(e.semi_major_nmi)&&e.semi_major_nmi>0&&Number.isFinite(e.semi_minor_nmi)
      ?{majorNmi:e.semi_major_nmi,minorNmi:e.semi_minor_nmi}:undefined;
    const seenDet=new Set<string>();
    const detections:NonNullable<ContactInspection['detections']>=[];
    for(const det of Array.isArray(d.detections)?d.detections:[]){
      if(!det?.sensor_label)continue;
      const observerLabel=det.observer_label||(typeof det.observer_actor_id==='string'?unitName(det.observer_actor_id):undefined);
      const key=`${det.observer_actor_id??observerLabel??''}|${det.sensor_label}`;
      if(seenDet.has(key))continue;
      seenDet.add(key);
      detections.push({...(observerLabel?{observerLabel}:{}),...(typeof det.observer_actor_id==='string'?{observerActorId:det.observer_actor_id}:{}),sensorLabel:det.sensor_label});
      if(detections.length>=6)break;
    }
    const seenSig=new Set<string>();
    const signatures:NonNullable<ContactInspection['signatures']>=[];
    for(const sig of Array.isArray(d.detected_signatures)?d.detected_signatures:[]){
      const label=sig?.label||sig?.key;if(!label)continue;
      const category=sig.category||'Signal';
      const key=`${category}|${label}`;
      if(seenSig.has(key))continue;
      seenSig.add(key);signatures.push({category,label});
      if(signatures.length>=6)break;
    }
    const weaponRanges:NonNullable<ContactInspection['weaponRanges']>=(Array.isArray(c.classification?.possible_weapon_ranges)?c.classification.possible_weapon_ranges:[])
      .filter((r:Row)=>r?.weapon_name&&Number.isFinite(r.range_nmi))
      .slice(0,6)
      .map((r:Row)=>({weaponName:r.weapon_name,targetRole:r.target_role||'',rangeNmi:r.range_nmi}));

    return {
      kind:'contact',
      ...(trackState?{trackState}:{}),
      ...(identification?{identification}:{}),
      ...(typeof d.radar_echo_size==='string'?{radarEchoSize:d.radar_echo_size}:{}),
      ...(d.hail_attempted===true?{hailAttempted:true}:{}),
      ...(uncertainty?{uncertainty}:{}),
      ...(detections.length?{detections}:{}),
      ...(signatures.length?{signatures}:{}),
      ...(weaponRanges.length?{weaponRanges}:{}),
    };
  }

  const shot=weaponsInFlight.find(item=>item.shot_id===id);
  if(shot){
    return {
      kind:'weapon',
      ...(typeof shot.weapon_type==='string'?{weaponType:shot.weapon_type}:{}),
      ...(typeof shot.launcher_id==='string'?{launcherId:shot.launcher_id,launcherLabel:unitName(shot.launcher_id)}:{}),
      ...(typeof shot.target_track_id==='string'?{targetTrackId:shot.target_track_id,targetLabel:contactName(shot.target_track_id)}:{}),
    };
  }
}
