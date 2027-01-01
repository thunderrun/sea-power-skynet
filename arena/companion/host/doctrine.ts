import type {Row} from '../shared/replay.ts';

export const doctrineValues=['hold','tight','free_air','free_air_surface'] as const;
export type Doctrine=typeof doctrineValues[number];
export const aaSalvoSizes=['one','two','saturation'] as const;
export type AaSalvoSize=typeof aaSalvoSizes[number];
export type DoctrineUpdate={
  value?:Doctrine;
  sprint_and_drift?:boolean;
  allow_alignment?:boolean;
  aa_salvo_size?:AaSalvoSize;
  fighters_engage_ashm?:boolean;
};

export function canSetDoctrine(unit:Row):boolean{
  return unit.tactical_state?.native_actions?.includes('set_doctrine')===true;
}

export function doctrineChoices(unit:Row):readonly Doctrine[]{
  if(!canSetDoctrine(unit))return [];
  if(typeof unit.resolved_auto_engagement?.auto_attack_surface!=='boolean')return ['hold','tight'];
  return unit.kind===5?['hold','tight','free_air_surface']:doctrineValues;
}

export function validateDoctrineUpdate(unit:Row,update:DoctrineUpdate){
  if(!canSetDoctrine(unit))throw Error('Doctrine controls unavailable for this unit');
  if(update.value===undefined&&update.sprint_and_drift===undefined&&update.allow_alignment===undefined&&
    update.aa_salvo_size===undefined&&update.fighters_engage_ashm===undefined)
    throw Error('Provide a doctrine value or at least one standing order field');
  if(update.value!==undefined&&!doctrineChoices(unit).includes(update.value))
    throw Error('Doctrine choice unavailable for this unit');
  const resolved=unit.resolved_auto_engagement;
  if(update.sprint_and_drift!==undefined&&typeof resolved?.sprint_and_drift!=='boolean')
    throw Error('sprint_and_drift unavailable for this unit');
  if(update.allow_alignment!==undefined&&typeof resolved?.allow_alignment!=='boolean')
    throw Error('allow_alignment unavailable for this unit');
  if(update.aa_salvo_size!==undefined&&(typeof resolved?.aa_salvo_size!=='string'||!aaSalvoSizes.includes(update.aa_salvo_size)))
    throw Error('aa_salvo_size unavailable for this unit');
  if(update.fighters_engage_ashm!==undefined&&typeof resolved?.fighters_engage_ashm!=='boolean')
    throw Error('fighters_engage_ashm unavailable for this unit');
}

export function doctrineReport(unit:Row){
  return {can_set_doctrine:canSetDoctrine(unit),doctrine_choices:doctrineChoices(unit),observed_doctrine:unit.tactical_state?.doctrine??null};
}
