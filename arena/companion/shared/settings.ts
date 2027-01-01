export const taskRoles=['fleet','strike','submarine'] as const;
export const specialtyTaskRoles=['strike','submarine'] as const;
export const roles=['theater',...taskRoles] as const;
export const sides=['player','opponent'] as const;
export type TaskRole=typeof taskRoles[number];
export type SpecialtyTaskRole=typeof specialtyTaskRoles[number];
export type Role=typeof roles[number];
export type CommanderSide=typeof sides[number];
export const roleName:Record<Role,string>={theater:'Theater',fleet:'Fleet',strike:'Strike',submarine:'Submarine'};
export const sideName={player:'Player',opponent:'Opponent'};
export const minTurnOutputTokens=16;
export const minRequestTimeoutSeconds=60;
export const maxRequestTimeoutSeconds=1800;
export type SlotBudget='single'|'multi';
export function minutesToSeconds(minutes:number){
  if(!Number.isFinite(minutes)||minutes<=0)return 0;
  return Math.max(1,Math.round(minutes*60));
}
export function formatReviewMinutes(seconds:number){
  if(!Number.isFinite(seconds)||seconds<=0)return '';
  return String(Number((seconds/60).toFixed(2)));
}
export type ToolSchemaMode='original'|'typed';
export type Profile={provider:string;model:string;effort:string;reviewIntervalSeconds:number;instructions:string;maxOutputTokens?:number;toolSchema?:ToolSchemaMode};
export type InheritedProfile={inheritFleet:true;instructions:string};
export type SpecialtyProfile=InheritedProfile|Profile;
export type Settings={theater:Profile;fleet:Profile;strike:SpecialtyProfile;submarine:SpecialtyProfile;singleCommander?:boolean;singleCommanderSlots?:SlotBudget;singleCommanderTimeoutSeconds?:number};
export type MatchSettings=Settings;
export type RoleInstructions=Record<Role,string>;
export type NamedProfile={id:string;name:string;settings:Settings};
export type BuiltInState={profileId:string;instructionsHash:string};
export type Library={version:3;revision:number;profiles:NamedProfile[];assigned:Partial<Record<CommanderSide,string>>;builtIns?:Record<string,BuiltInState>;idleReviewDefaultsApplied?:true};
export type Choice={id:string;name:string;efforts:string[];maxOutputTokens?:number;toolSchema?:ToolSchemaMode};
export type AuthMethod='api_key'|'oauth';
export type EndpointConfig={url:string;contextWindow?:number;reasoning:'server'|'openai'|'qwen'};
export type ProviderChoice={id:string;name:string;configured:boolean;saved?:boolean;methods:{type:AuthMethod;label:string}[];models:Choice[];dynamic:boolean;endpoint?:EndpointConfig;endpointSlots?:number};
export type AzureConfig={url:string;deploymentMap:string;apiVersion:string;hasKey:boolean;hasEnvironmentEndpoint:boolean};
export const defaults:Settings={
  theater:{provider:'github-copilot',model:'gpt-6.2-sol',effort:'medium',reviewIntervalSeconds:300,instructions:''},
  fleet:{provider:'github-copilot',model:'gpt-6.1-terra',effort:'medium',reviewIntervalSeconds:600,instructions:''},
  strike:{inheritFleet:true,instructions:''},
  submarine:{inheritFleet:true,instructions:''},
};
export function isSpecialtyRole(role:Role):role is SpecialtyTaskRole{return role==='strike'||role==='submarine';}
export function isInheritedProfile(profile:SpecialtyProfile):profile is InheritedProfile{
  return 'inheritFleet' in profile&&profile.inheritFleet===true;
}
export function resolveProfile(settings:Settings,role:Role):Profile{
  const entry=settings[role];
  return isInheritedProfile(entry)?{...settings.fleet,instructions:entry.instructions}:entry;
}
export function roleInstructions(settings:Settings):RoleInstructions{
  return {theater:settings.theater.instructions,fleet:settings.fleet.instructions,strike:settings.strike.instructions,submarine:settings.submarine.instructions};
}
export function sameRoleInstructions(a:RoleInstructions,b:RoleInstructions){
  return roles.every(role=>a[role]===b[role]);
}
export function withRoleInstructions(settings:Settings,instructions:RoleInstructions):Settings{
  return {
    theater:{...settings.theater,instructions:instructions.theater},
    fleet:{...settings.fleet,instructions:instructions.fleet},
    strike:isInheritedProfile(settings.strike)?{inheritFleet:true,instructions:instructions.strike}:{...settings.strike,instructions:instructions.strike},
    submarine:isInheritedProfile(settings.submarine)?{inheritFleet:true,instructions:instructions.submarine}:{...settings.submarine,instructions:instructions.submarine},
    ...(settings.singleCommander?{singleCommander:true}:{}),
    ...(settings.singleCommanderSlots===undefined?{}:{singleCommanderSlots:settings.singleCommanderSlots}),
    ...(settings.singleCommanderTimeoutSeconds===undefined?{}:{singleCommanderTimeoutSeconds:settings.singleCommanderTimeoutSeconds}),
  };
}
export function builtInKeyForProfile(library:Library,id:string|undefined){
  if(!id||!library.builtIns)return undefined;
  for(const [key,entry] of Object.entries(library.builtIns)){
    if(entry.profileId===id)return key;
  }
}
export function findProfile(library:Library,id:string|undefined){return library.profiles.find(p=>p.id===id);}
export function assignedProfile(library:Library,side:CommanderSide){return findProfile(library,library.assigned[side]);}
export function nextMatchSettings(library:Library,side:CommanderSide):MatchSettings|undefined{
  return assignedProfile(library,side)?.settings;
}
export const activeRoles=(settings:MatchSettings):readonly Role[]=>settings.singleCommander?['theater']:roles;
export function configuredRoles(settings:MatchSettings):Role[]{
  return activeRoles(settings).filter(role=>!isInheritedProfile(settings[role]));
}
export function readiness(team:MatchSettings|undefined,catalog:ProviderChoice[]){
  if(!team)return 'profile';
  for(const role of configuredRoles(team)){
    const p=resolveProfile(team,role),provider=catalog.find(c=>c.id===p.provider);
    if(!provider?.configured)return 'provider';
    const model=provider.models.find(m=>m.id===p.model);
    if(!model||!model.efforts.includes(p.effort))return 'model';
  }
  return 'ready';
}
const profileFields=['provider','model','effort','reviewIntervalSeconds','instructions','maxOutputTokens','toolSchema'] as const;
function sameProfile(a:SpecialtyProfile,b:SpecialtyProfile){
  if(isInheritedProfile(a)||isInheritedProfile(b))return isInheritedProfile(a)&&isInheritedProfile(b)&&a.instructions===b.instructions;
  return profileFields.every(key=>a[key]===b[key]);
}
export function sameSettings(a:MatchSettings,b:MatchSettings){
  return Boolean(a.singleCommander)===Boolean(b.singleCommander)
    &&(!a.singleCommander||(a.singleCommanderSlots===b.singleCommanderSlots&&a.singleCommanderTimeoutSeconds===b.singleCommanderTimeoutSeconds))
    &&activeRoles(a).every(role=>sameProfile(a[role],b[role]));
}
export function sameStoredSettings(a:Settings,b:Settings){
  return Boolean(a.singleCommander)===Boolean(b.singleCommander)
    &&a.singleCommanderSlots===b.singleCommanderSlots
    &&a.singleCommanderTimeoutSeconds===b.singleCommanderTimeoutSeconds
    &&roles.every(role=>sameProfile(a[role],b[role]));
}

type LegacyRole=Pick<Profile,'model'|'effort'>&Partial<Profile>;
type LegacySettings={theater:LegacyRole;subagents:LegacyRole};
type SavedSettings=LegacySettings|Settings;
const validSlotBudget=(value:unknown):value is SlotBudget=>value==='single'||value==='multi';
const validTimeoutSeconds=(value:unknown):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=minRequestTimeoutSeconds&&value<=maxRequestTimeoutSeconds;
function normalizeProfile(p:LegacyRole,defaultInterval:number):Profile{
  return {provider:p.provider??'github-copilot',model:p.model,effort:p.effort,
    reviewIntervalSeconds:p.reviewIntervalSeconds??defaultInterval,instructions:p.instructions??'',
    ...(p.maxOutputTokens===undefined?{}:{maxOutputTokens:p.maxOutputTokens}),...(p.toolSchema===undefined?{}:{toolSchema:p.toolSchema})};
}
/** Read both older frozen matches and old installation settings without changing recordings. */
export function normalizeSavedSettings(saved:SavedSettings):Settings{
  const theater=normalizeProfile(saved.theater,defaults.theater.reviewIntervalSeconds);
  const single={
    ...('singleCommander' in saved&&saved.singleCommander===true?{singleCommander:true as const}:{}),
    ...('singleCommanderSlots' in saved&&validSlotBudget(saved.singleCommanderSlots)?{singleCommanderSlots:saved.singleCommanderSlots}:{}),
    ...('singleCommanderTimeoutSeconds' in saved&&validTimeoutSeconds(saved.singleCommanderTimeoutSeconds)?{singleCommanderTimeoutSeconds:saved.singleCommanderTimeoutSeconds}:{}),
  };
  if('fleet' in saved){
    const fleet=normalizeProfile(saved.fleet,defaults.fleet.reviewIntervalSeconds);
    const specialty=(raw:SpecialtyProfile)=>isInheritedProfile(raw)?{inheritFleet:true as const,instructions:raw.instructions}:
      normalizeProfile(raw,defaults.fleet.reviewIntervalSeconds);
    return {theater,fleet,strike:specialty(saved.strike),submarine:specialty(saved.submarine),...single};
  }
  const fleet=normalizeProfile(saved.subagents,defaults.fleet.reviewIntervalSeconds);
  return {theater,fleet,strike:{inheritFleet:true,instructions:fleet.instructions},submarine:{inheritFleet:true,instructions:fleet.instructions},...single};
}
export function validBaseProfile(p:unknown):p is Profile{
  if(!p||typeof p!=='object'||Array.isArray(p))return false;
  const record=p as Record<string,unknown>;
  // Older profiles may still include the retired context preference.
  return Object.keys(record).every(key=>key==='context'||profileFields.some(field=>field===key))
    &&[record.provider,record.model,record.effort].every(s=>typeof s==='string'&&s.trim()&&s.length<=256)
    &&Number.isSafeInteger(record.reviewIntervalSeconds)&&(record.reviewIntervalSeconds as number)>0
    &&typeof record.instructions==='string'&&record.instructions.length<=4000
    &&(record.maxOutputTokens===undefined||Number.isSafeInteger(record.maxOutputTokens)&&(record.maxOutputTokens as number)>=minTurnOutputTokens)
    &&(record.toolSchema===undefined||record.toolSchema==='original'||record.toolSchema==='typed');
}
export function validSpecialtyProfile(p:unknown):p is SpecialtyProfile{
  if(!p||typeof p!=='object'||Array.isArray(p))return false;
  const record=p as Record<string,unknown>;
  if(record.inheritFleet===true){
    return Object.keys(record).every(key=>key==='inheritFleet'||key==='instructions')
      &&typeof record.instructions==='string'&&record.instructions.length<=4000;
  }
  return record.inheritFleet===undefined&&validBaseProfile(p);
}
const settingsOptionKeys=new Set(['singleCommander','singleCommanderSlots','singleCommanderTimeoutSeconds']);
/** Validate the file shape independently of today's catalog or credentials. */
export function validSettings(value:unknown):value is Settings{
  if(!value||typeof value!=='object'||Array.isArray(value))return false;
  const keys=Object.keys(value);
  if(!roles.every(role=>Object.hasOwn(value,role))||!keys.every(key=>settingsOptionKeys.has(key)||roles.some(role=>role===key)))return false;
  const s=value as Settings;
  return (s.singleCommander===undefined||typeof s.singleCommander==='boolean')
    &&(s.singleCommanderSlots===undefined||validSlotBudget(s.singleCommanderSlots))
    &&(s.singleCommanderTimeoutSeconds===undefined||validTimeoutSeconds(s.singleCommanderTimeoutSeconds))
    &&validBaseProfile(s.theater)&&validBaseProfile(s.fleet)&&validSpecialtyProfile(s.strike)&&validSpecialtyProfile(s.submarine);
}
export function validLegacySettings(value:unknown):value is LegacySettings{
  if(!value||typeof value!=='object'||Array.isArray(value))return false;
  const keys=Object.keys(value);
  return keys.length===2&&Object.hasOwn(value,'theater')&&Object.hasOwn(value,'subagents')
    &&validBaseProfile((value as LegacySettings).theater)&&validBaseProfile((value as LegacySettings).subagents);
}
