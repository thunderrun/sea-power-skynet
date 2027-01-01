import {obj,oneOf,opt,str,type Static} from '@earendil-works/pi-schema';

const sections=['overview','armament','sensors_ew','air_wing','stealth','cost','performance','guidance','effects','service'] as const;
const section=opt(oneOf(sections));
const queryText=(description:string)=>str({minLength:1,maxLength:128,description});
const referenceIdPattern=/^(?:vessels|aircraft|land_units|biologic|ammunition):[a-zA-Z0-9_.-]+(?::[0-9]+)?$/i;
const referenceQuery=obj({
  query:queryText('Exact game name (e.g. "F-14A", "RGM-84A") or reference_id (e.g. "vessels:usn_cg_ticonderoga", "ammunition:usn_aim-54a").'),
  kind:opt(oneOf(['platform','weapon'] as const,{description:'Optional filter when querying by name (ignored for reference_id).'})),
  section,
});
export type ReferenceQuery=Static<typeof referenceQuery>;
export type WireReferenceQuery={reference_id?:string;name?:string;kind?:'platform'|'weapon';section?:typeof sections[number]};
export const referenceToolArgs=referenceQuery;
export function validateReferenceInput(q:ReferenceQuery){
  if(!q.query.trim())throw Error('Provide a nonblank reference query');
}
export function toWireReferenceQuery(q:ReferenceQuery):WireReferenceQuery{
  const trimmed=q.query.trim();
  if(referenceIdPattern.test(trimmed))return {reference_id:trimmed,...(q.section?{section:q.section}:{})};
  return {name:trimmed,...(q.kind?{kind:q.kind}:{}),...(q.section?{section:q.section}:{})};
}
