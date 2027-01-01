import type {Row} from '../shared/replay.ts';

export const radioBatchLimit=8;
export const canRadioIdentify=(unit:Row)=>unit.radio_identify?.availability===2;

// RadioIdentificationOutcome in the bridge contract. Only the receipt supplies these outcomes.
const outcomes=['unknown','unavailable','communication_failed','no_response','refused','reply_received','effects_unconfirmed','already_attempted'];
const affiliation=['unknown','friendly','neutral','hostile'] as const;
const identification=['unknown','detected','classified','identified'] as const;
const classificationBasis=['unknown','controlled_side_plot','released_intelligence','operator_designation'] as const;
export function radioResult(receipt:Row){
  return {radio_results:receipt.radio_identifications?.map((r:Row)=>({
    track_id:r.track_id,
    outcome:outcomes[r.outcome]??'unknown',
    ...(r.affiliation!==undefined?{affiliation:affiliation[r.affiliation]??'unknown'}:{}),
    ...(r.identification!==undefined?{identification:identification[r.identification]??'unknown'}:{}),
    ...(r.classification?{classification:{label:r.classification.label,...(r.classification.detail_label?{detail_label:r.classification.detail_label}:{}),basis:classificationBasis[r.classification.basis]??'unknown'}}:{}),
  }))??null};
}
