import {lit,num,obj,opt,str,union,type Static} from '@earendil-works/pi-schema';
import type {Row} from '../shared/replay.ts';
import {missingTrackPointReason,reportedContactPoint} from './contacts.ts';
import {trackId} from './tool-inputs.ts';

const coordinates={latitude_deg:num({minimum:-90,maximum:90}),longitude_deg:num({minimum:-180,maximum:180})};
export const point=obj(coordinates);
export const areaCenter=obj({kind:lit('area_center'),area_id:str()},{description:'Center of a mission area (fixed point target, not a specific contact; requires accepts_point: true for weapons).'});
export const contactEstimate=obj({kind:lit('contact_estimate'),track_id:str()},{description:'Fixed point at a track’s current plot position (area/point drop only when accepts_point: true; prefer {"track_id":"..."} for direct track attacks).'});
export const pointRef=union([obj({kind:opt(lit('coordinates')),...coordinates}),areaCenter,contactEstimate]);
export const trackTarget=obj({track_id:trackId},{description:'Current positioned track on your side plot (preferred for direct track attacks).'});
export const targetRef=union([trackTarget,obj({kind:opt(lit('coordinates')),...coordinates}),areaCenter,contactEstimate],
  {description:'Target: prefer {"track_id":"..."} for any positioned track. Use a fixed point ({"latitude_deg":...,"longitude_deg":...}, {"kind":"contact_estimate","track_id":"..."}, or {"kind":"area_center","area_id":"..."}) only for area/point attacks with an accepts_point: true weapon.'});
export type Point=Static<typeof point>;
export type PointRef=Static<typeof pointRef>;
export type TargetRef=Static<typeof targetRef>;
export function isTrackTarget(t:TargetRef):t is {track_id:string}{return 'track_id' in t&&!('kind' in t);}
export function validPoint(p:Point){return Number.isFinite(p?.latitude_deg)&&Math.abs(p.latitude_deg)<=90&&Number.isFinite(p?.longitude_deg)&&Math.abs(p.longitude_deg)<=180;}
export function distanceNmi(p:Point,d:Point){if(!validPoint(p)||!validPoint(d))return Infinity;
  const rad=Math.PI/180,a=Math.sin((d.latitude_deg-p.latitude_deg)*rad/2)**2+Math.cos(p.latitude_deg*rad)*Math.cos(d.latitude_deg*rad)*Math.sin((d.longitude_deg-p.longitude_deg)*rad/2)**2;
  return 2*3440.065*Math.asin(Math.sqrt(Math.max(0,Math.min(1,a))));}
export function within(p:Point,d:Point,r:number){return distanceNmi(p,d)<=r;}

/** Resolve a fixed geographic point using only the current player-side snapshot. */
export function resolvePoint(s:Row,ref:PointRef):Point|undefined{
  if(ref.kind==='contact_estimate')return reportedContactPoint(s.contacts.find((c:Row)=>c.track_id===ref.track_id));
  const p=ref.kind==='area_center'?(s.mission_areas?.known===true?s.mission_areas.entries.find((a:Row)=>a.area_id===ref.area_id)?.center:undefined):ref;
  if(validPoint(p))return {latitude_deg:p.latitude_deg,longitude_deg:p.longitude_deg};
}

export function missingPointReason(s:Row,ref:PointRef,action:string){
  if(ref.kind==='contact_estimate')return missingTrackPointReason(s,ref.track_id,action);
  if(ref.kind==='area_center')return `Mission area ${ref.area_id} is not available in current mission_areas.`;
  return `${action} requires valid coordinates or a current published point.`;
}
