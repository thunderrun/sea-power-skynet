import type {CommanderSide} from './settings.ts';

// Base and heading codepoints from NTDS Icons d8ea3a1, assets/codepoints.json.
const base={aircraft:0xe000,helicopter:0xe004,surface:0xe008,submarine:0xe00c,land:0xe014,missile:0xe018,torpedo:0xe01c,unknown:0xe0a2};
const offset={friendly:0,hostile:1,unknown:2,neutral:3};
export type Domain=keyof typeof base;
export type Affiliation=keyof typeof offset;
export const sideColors={player:'#94c6e8',opponent:'#eb8883'};
export const sideAffiliation=(side:CommanderSide):Affiliation=>side==='opponent'?'hostile':'friendly';
export function snapshotAffiliation(value:number,side:CommanderSide='player'):Affiliation{
  return (['unknown',sideAffiliation(side),'neutral',sideAffiliation(side==='player'?'opponent':'player')] as const)[value]??'unknown';
}
export function ownedDomain(kind:number):Domain{
  return (['unknown','surface','submarine','aircraft','helicopter','land'] as const)[kind]??'unknown';
}
export function symbolLabel(affiliation:Affiliation,recordedColors=false){
  if(affiliation==='friendly')return recordedColors?'Recorded blue':'Player';
  if(affiliation==='hostile')return recordedColors?'Recorded red':'Opponent';
  return affiliation==='neutral'?'Neutral':'Unknown';
}
export function ntdsGlyph(domain:Domain,affiliation:Affiliation,heading?:number,commandShip=false){
  const symbol=String.fromCodePoint((commandShip&&domain==='surface'?0xe010:base[domain])+offset[affiliation]);
  return Number.isFinite(heading)?symbol+String.fromCodePoint(0xe022+((Math.round(heading!/5)%72+72)%72)):symbol;
}
export function reportedDomain(value:unknown):Domain {
  return typeof value==='string' && Object.hasOwn(base,value)?value as Domain:'unknown';
}
export function weaponDomain(native:unknown,displayType:unknown):Domain {
  if(native==='missile'||native==='torpedo'||native==='unknown')return native;
  // Older bridges and recordings carry only a localized label, e.g. AR AAM or SAM/ASuW.
  if(typeof displayType!=='string')return 'unknown';
  if(/\btorpedo\b/i.test(displayType))return 'torpedo';
  return /\b(?:missile|sam|asm|aam|ssm|ashm|arm|tbm|slcm|alcm|asroc|land\s+attack)\b/i.test(displayType)?'missile':'unknown';
}
export function recorderDomain(type:string|undefined):Domain {
  const tags=new Set((type??'').toLowerCase().split('+').map(tag=>tag.trim()));
  if(tags.has('torpedo'))return 'torpedo';
  if(tags.has('missile'))return 'missile';
  // Sea+Sensor and Ground+Light+Human+Air+Parachutist are not platforms.
  if(['weapon','projectile','sensor','human','parachutist','biologic','decoy'].some(tag=>tags.has(tag)))return 'unknown';
  for(const [tag,domain] of [['rotorcraft','helicopter'],['submarine','submarine'],['air','aircraft'],['sea','surface'],['ground','land']] as const)
    if(tags.has(tag))return domain;
  return 'unknown';
}
