import type {Row} from '../shared/replay.ts';
import {reportedContactPoint} from '../shared/contact-motion.ts';
import {electronicWarfare} from '../shared/electronic-warfare.ts';
export {reportedContactPoint};

export function missingTrackPointReason(s:Row,id:string,action:string){
  const c=s.contacts?.find((x:Row)=>x.track_id===id);
  if(!c)return `Track ${id} is no longer on the current plot (destroyed or lost); check recent_contact_events or current contacts instead of retrying ${action}.`;
  if(c.location_kind===2||c.bearing_sector)return `Track ${id} is bearing-only with no current position estimate; localize it before ${action}.`;
  return `Track ${id} has no current position estimate; localize it before ${action}.`;
}

export const knownAffiliations=['friendly','neutral','hostile'] as const;
export type MarkAffiliation=typeof knownAffiliations[number];
const affiliation=['unknown',...knownAffiliations] as const;
export const reportedAffiliation=(contact:Row)=>affiliation[contact.affiliation]??'unknown';
const identification=['unknown','detected','classified','identified'] as const;
export const reportedIdentification=(contact:Row)=>identification[contact.details?.identification]??'unknown';
// NativePlatformControls projects this block only for an actor it can route platform orders through.
export const canMarkContact=(unit:Row)=>unit.platform_controls!=null;
export const canVisualIdentify=(unit:Row)=>unit.platform_controls?.can_visual_identify===true;
// Aggregate bridge hint. The native writer checks the requested action's ownership at apply time.
export const canCancelAction=(unit:Row)=>unit.platform_controls?.can_cancel_action===true;
export function activeVisualIdentifyReport(unit:Row){
  const pc=unit.platform_controls;
  if(pc?.visual_identify_active!==true)return {};
  return {active_visual_identify:{active:true as const,
    ...(typeof pc.visual_identify_track_id==='string'&&pc.visual_identify_track_id?{track_id:pc.visual_identify_track_id}:{})}};
}
const classificationBasis=['unknown','controlled_side_plot','released_intelligence','operator_designation'];
const affiliationBasis=['unknown','sensor_assessment','released_intelligence','operator_designation','controlled_side_plot'];
export const reportedAffiliationBasis=(c:Row)=>affiliationBasis[c.affiliation_basis]??'unknown';
const round1=(v?:number)=>typeof v==='number'&&Number.isFinite(v)?Math.round(v*10)/10:v;
const round4=(v?:number)=>typeof v==='number'&&Number.isFinite(v)?Math.round(v*1e4)/1e4:v;
const roundInt=(v?:number)=>typeof v==='number'&&Number.isFinite(v)?Math.round(v):v;
const point=(p?:Row)=>p&&{latitude_deg:p.latitude_deg,longitude_deg:p.longitude_deg};
const roundedPoint=(p?:Row)=>p&&{latitude_deg:round4(p.latitude_deg),longitude_deg:round4(p.longitude_deg)};

export function contactGeometry(c:Row,includeUncertainty=false,quantize=false){
  const pt=quantize?roundedPoint:point;
  const estimate=reportedContactPoint(c);
  if(estimate){
    const e=c.uncertainty_ellipse;
    return {location_kind:'position_estimate' as const,position_estimate:pt(estimate),...(includeUncertainty?{uncertainty_radius_nmi:c.uncertainty_radius_nmi,
      uncertainty_ellipse:e&&{semi_major_nmi:e.semi_major_nmi,semi_minor_nmi:e.semi_minor_nmi,major_axis_true_deg:e.major_axis_true_deg,confidence_probability:e.confidence_probability}}:{})};
  }
  // The stock player bridge can report a bearing fan even when location_kind is Unknown.
  // Its origin is the vertex of the fan. Its display extent is not a measured range.
  const s=c.bearing_sector;
  if(c.location_kind===2||s)return {location_kind:'bearing_only' as const,
    ...(c.location_kind===2?{bearing_from_actor_id:c.bearing_from_actor_id,bearing_deg:quantize?roundInt(c.bearing_deg):c.bearing_deg}:{}),
    ...(s?{bearing_sector:{origin_estimate:pt(s.origin_estimate),bearing_true_deg:quantize?roundInt(s.bearing_true_deg):s.bearing_true_deg,half_width_deg:quantize?round1(s.half_width_deg):s.half_width_deg,display_range_nmi:quantize?round1(s.display_range_nmi):s.display_range_nmi}}:{})};
  return {location_kind:'unknown' as const};
}

/** Slow-changing facts only; timestamps and drifting geometry don't create transitions. */
export function contactFacts(c:Row){
  const d=c.details,k=c.classification;
  return {affiliation:reportedAffiliation(c),affiliation_basis:reportedAffiliationBasis(c),
    track_state:['unknown','tracking','dormant','lost'][d?.track_state]??'unknown',identification:reportedIdentification(c),
    reported_type:d?.reported_type,classification:k&&{label:k.label,detail_label:k.detail_label,basis:classificationBasis[k.basis]??'unknown'},
    hail_attempted:d?.hail_attempted};
}

const motionSummary=(m?:Row)=>m&&{speed_knots:round1(m.speed_knots),course_over_ground_deg:roundInt(m.course_over_ground_deg)};

/** Routine plot: keep stable decision inputs and a cue to inspect the signature evidence. */
export function contactsByTrack(contacts:Row[],simulation_s:number,motion?:(contact:Row)=>Row|undefined){
  return Object.fromEntries(contacts.map(c=>{
    const d=c.details,m=c.reported_motion,{hail_attempted:_,...facts}=contactFacts(c);
    const recent=motion?.(c);
    return [c.track_id,{...contactGeometry(c,false,true),...facts,reported_height_ft:roundInt(d?.reported_height_ft),electronic_warfare:electronicWarfare(c,false),
      last_detection_sim_s:Number.isFinite(c.age_sim_s)&&c.age_sim_s>=0?Math.round((simulation_s-c.age_sim_s)*10)/10:undefined,
      detected_signature_count:d?.detected_signatures?.length,reported_motion:m&&{speed_knots:round1(m.speed_knots)},
      apparent_motion:motionSummary(recent?.apparent_motion),shared_report_motion:motionSummary(recent?.shared_report_motion)}];
  }));
}

/** One track's contact panel, allowlisted from the detached player-side picture. */
export function contactInfo(c:Row,recent?:Row){
  const d=c.details,m=c.reported_motion,shared=c.shared_position_report;
  return {...contactGeometry(c,true),...contactFacts(c),age_sim_s:c.age_sim_s??null,
    electronic_warfare:electronicWarfare(c,false),
    reported_height_ft:d?.reported_height_ft,radar_echo_size:d?.radar_echo_size,passive_sonar_signal_db:d?.signal_strength_db,
    esm_signal_watts:d?.esm_signal_watts,
    detected_signatures:d?.detected_signatures?.map(({key,label,category}:Row)=>({key,label,category}))??null,
    detected_signatures_truncated:d?.detected_signatures_truncated??false,
    detections_known:d?.detections_known??false,detections_truncated:d?.detections_truncated,detections_scan_limited:d?.detections_scan_limited,
    detections:d?.detections_known===true?d.detections.map((e:Row)=>({observer_actor_id:e.observer_actor_id,
      observer_label:e.observer_label,sensor_label:e.sensor_label,age_sim_s:e.age_sim_s,source:e.source})):undefined,
    reported_motion:m&&{source:m.source,speed_knots:m.speed_knots,state_epoch_source:m.state_epoch_source,
      state_age_sim_s:m.state_age_sim_s,state_max_age_sim_s:m.state_max_age_sim_s,
      velocity_native_xz:m.velocity_native_xz?.slice(),covariance_native:m.covariance_native?.slice()},
    shared_position_report:shared&&{position_estimate:point(shared.position_estimate),age_sim_s:shared.age_sim_s,
      position_std_dev_native:shared.position_std_dev_native?.slice()},
    apparent_motion:recent?.apparent_motion,shared_report_motion:recent?.shared_report_motion,history:recent?.history};
}
