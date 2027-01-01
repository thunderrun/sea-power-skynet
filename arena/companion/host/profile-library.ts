import {createHash} from 'node:crypto';
import {copyFile,mkdir,readFile,rename,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {builtInPresetForProfile,builtInPresets,defaultBuiltInKey,type BuiltInPreset} from '../shared/default-profile.ts';
import {defaults,findProfile,normalizeSavedSettings,roleInstructions,roles,sideName,sides,validLegacySettings,validSettings,withRoleInstructions,type BuiltInState,type CommanderSide,type Library,type NamedProfile,type RoleInstructions,type Settings} from '../shared/settings.ts';

export class ProfileError extends Error{}
const customId=(id:unknown)=>typeof id==='string'&&/^(?:imported-(?:player|opponent|balanced|economy)|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/.test(id);
const builtInKey=(key:unknown)=>typeof key==='string'&&/^[a-z0-9][a-z0-9_-]{0,63}$/.test(key)&&!(key in Object.prototype);
const sha256Hex=(hash:unknown)=>typeof hash==='string'&&/^[a-f0-9]{64}$/.test(hash);
export function instructionsHash(instructions:RoleInstructions){
  return createHash('sha256').update(JSON.stringify(roles.map(role=>instructions[role]))).digest('hex');
}
function validProfileShape(p:NamedProfile,allowLegacy=false){
  return p&&Object.keys(p).length===3&&customId(p.id)&&typeof p.name==='string'&&p.name.trim()&&p.name.length<=80
    &&(validSettings(p.settings)||(allowLegacy&&validLegacySettings(p.settings)));
}
function normalizeBuiltIns(raw:unknown,profiles:NamedProfile[]):Record<string,BuiltInState>|undefined{
  if(raw===undefined)return undefined;
  if(!raw||typeof raw!=='object'||Array.isArray(raw))throw Error('Invalid built-in profile state');
  const ids=new Set(profiles.map(p=>p.id)),claimed=new Set<string>();
  const out:Record<string,BuiltInState>={};
  for(const [key,value] of Object.entries(raw)){
    if(!builtInKey(key)||!value||typeof value!=='object'||Array.isArray(value))throw Error('Invalid built-in profile state');
    const entry=value as Record<string,unknown>;
    if(Object.keys(entry).length!==2||!customId(entry.profileId)||!sha256Hex(entry.instructionsHash))throw Error('Invalid built-in profile state');
    if(!ids.has(entry.profileId as string)||claimed.has(entry.profileId as string))continue;
    claimed.add(entry.profileId as string);
    out[key]={profileId:entry.profileId as string,instructionsHash:entry.instructionsHash as string};
  }
  return Object.keys(out).length?out:undefined;
}
function emptyLibrary():Library{return {version:3,revision:0,profiles:[],assigned:{}};}
function readLibrary(raw:string):Library{
  const saved=JSON.parse(raw);
  if('version' in saved){
    if(saved.version===1){
      for(const side of sides){
        const old=saved.assigned[side];if(old!=='balanced'&&old!=='economy')continue;
        const id=`imported-${old}`;
        if(!findProfile(saved,id))saved.profiles.push({id,name:old==='balanced'?'Balanced':'Economy',settings:old==='balanced'?defaults:{
          theater:{...defaults.theater,model:'gpt-6.1-terra',reviewIntervalSeconds:600},
          fleet:{...defaults.fleet,model:'gpt-6-luna',effort:'low',reviewIntervalSeconds:300},
          strike:{inheritFleet:true,instructions:''},
          submarine:{inheritFleet:true,instructions:''}}});
        saved.assigned[side]=id;
      }
      saved.version=2;
    }
    const legacyVersion=saved.version===2;
    if((saved.version===2||saved.version===3)&&Number.isSafeInteger(saved.revision)&&Array.isArray(saved.profiles)&&saved.profiles.every((p:NamedProfile)=>validProfileShape(p,legacyVersion))&&sides.every(s=>findProfile(saved,saved.assigned?.[s]))){
      saved.version=3;
      delete saved.lite;
      for(const profile of saved.profiles)profile.settings=normalizeSavedSettings(profile.settings);
      const builtIns=normalizeBuiltIns(saved.builtIns,saved.profiles);
      if(builtIns)saved.builtIns=builtIns;else delete saved.builtIns;
      return saved;
    }
    throw Error('Unrecognized commander profile library');
  }
  const library=emptyLibrary();
  for(const side of sides){
    const settings=normalizeSavedSettings('player' in saved?saved[side]:saved);
    if(!validSettings(settings))throw Error('Invalid legacy commander settings');
    const id=`imported-${side}`;library.profiles.push({id,name:`Imported ${sideName[side]}`,settings});library.assigned[side]=id;
  }
  return library;
}
export async function profileLibrary(directory:string){
  const path=join(directory,'profiles.json');
  let library=emptyLibrary(),warning:string|undefined,raw:string|undefined;
  try{raw=await readFile(path,'utf8');}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
  if(raw!==undefined){
    try{library=readLibrary(raw);}catch{warning='Could not read profiles.json. Set up a profile to continue; the original file will be backed up.';console.warn(warning);}
  }
  let writes=Promise.resolve();
  async function persist(next:Library){
    next.revision++;
    await mkdir(directory,{recursive:true,mode:0o700});const tmp=path+'.'+crypto.randomUUID();
    if(warning)await copyFile(path,`${path}.${crypto.randomUUID()}.bak`);
    try{await writeFile(tmp,JSON.stringify(next),{mode:0o600,flag:'wx'});await rename(tmp,path);}finally{await rm(tmp,{force:true});}
    library=next;warning=undefined;
    return library;
  }
  function change(input:{revision:number;profile?:NamedProfile;side?:CommanderSide;sides?:CommanderSide[];id?:string;deleteId?:string}){
    const operation=writes.then(async()=>{
      if(input.revision!==library.revision)throw new ProfileError('Profiles changed. Reload the library before saving.');
      const next=structuredClone(library);
      const targets=input.sides??(input.side===undefined?[]:[input.side]);
      if(!Array.isArray(targets)||targets.some(s=>!sides.includes(s))||new Set(targets).size!==targets.length||input.sides!==undefined&&input.side!==undefined)throw new ProfileError('Choose valid commander sides.');
      if(input.deleteId!==undefined){
        if(input.profile||targets.length||input.id||!next.profiles.some(p=>p.id===input.deleteId))throw new ProfileError('Choose a saved custom profile to delete.');
        if(builtInPresetForProfile(next,input.deleteId))throw new ProfileError('Built-in profiles cannot be deleted.');
        if(next.profiles.length===1)throw new ProfileError('Keep at least one profile.');
        next.profiles=next.profiles.filter(p=>p.id!==input.deleteId);
        if(next.builtIns){
          for(const [key,entry] of Object.entries(next.builtIns)){
            if(entry.profileId===input.deleteId)delete next.builtIns[key];
          }
          if(!Object.keys(next.builtIns).length)delete next.builtIns;
        }
        for(const side of sides)if(next.assigned[side]===input.deleteId)next.assigned[side]=next.profiles[0].id;
      }else if(input.profile){
        const p=input.profile;if(!validProfileShape(p))throw new ProfileError('Invalid custom profile. Check its name, intervals and instructions.');
        const name=p.name.trim();if(next.profiles.some(other=>other.id!==p.id&&other.name.toLowerCase()===name.toLowerCase()))throw new ProfileError('Choose a distinct profile name.');
        const builtIn=builtInPresetForProfile(next,p.id);
        const index=next.profiles.findIndex(other=>other.id===p.id);
        if(builtIn&&index>=0&&name!==next.profiles[index].name)throw new ProfileError('Built-in profiles cannot be renamed. Duplicate the profile to rename it.');
        if(!next.profiles.length)next.assigned={player:p.id,opponent:p.id};
        const profile={...p,name,settings:normalizeSavedSettings(p.settings)};
        if(index<0)next.profiles.push(profile);else next.profiles[index]=profile;
        if(builtIn&&next.builtIns?.[builtIn.key]){
          const targetHash=instructionsHash(builtIn.instructions);
          if(instructionsHash(roleInstructions(profile.settings))===targetHash){
            next.builtIns[builtIn.key].instructionsHash=targetHash;
          }
        }
      }else if(!targets.length)throw new ProfileError('Choose a profile and side.');
      if(targets.length){
        const id=input.profile?.id??input.id;if(!id||!findProfile(next,id))throw new ProfileError('Choose an existing commander profile.');
        for(const side of targets)next.assigned[side]=id;
      }
      return persist(next);
    });writes=operation.then(()=>{},()=>{});return operation;
  }
  function syncBuiltIns(baseSettings:Settings|undefined,options:{presets?:readonly BuiltInPreset[];defaultKey?:string}={}){
    const presets=options.presets??builtInPresets;
    const defaultKey=options.defaultKey??defaultBuiltInKey;
    const operation=writes.then(async()=>{
      if(!presets.length)return {library,changed:false};
      const next=structuredClone(library);
      const wasEmpty=!next.profiles.length;
      const normalizedBase=baseSettings?normalizeSavedSettings(baseSettings):undefined;
      if(normalizedBase&&!validSettings(normalizedBase))throw new ProfileError('Invalid starter profile settings.');
      const builtIns:Record<string,BuiltInState>={...(next.builtIns??{})};
      let changed=false;
      const claimed=new Set<string>();
      for(const [key,entry] of Object.entries(builtIns)){
        if(findProfile(next,entry.profileId))claimed.add(entry.profileId);
        else {delete builtIns[key];changed=true;}
      }
      const seenKeys=new Set<string>(),seenNames=new Set<string>();
      for(const preset of presets){
        const presetName=typeof preset.name==='string'?preset.name.trim():'';
        const nameKey=presetName.toLowerCase();
        if(!builtInKey(preset.key)||seenKeys.has(preset.key)||!presetName||presetName.length>80||seenNames.has(nameKey)
          ||roles.some(role=>typeof preset.instructions[role]!=='string'||preset.instructions[role].length>4000)){
          throw new ProfileError('Invalid built-in presets.');
        }
        seenKeys.add(preset.key);
        seenNames.add(nameKey);
        const targetHash=instructionsHash(preset.instructions);
        const tracked=Object.hasOwn(builtIns,preset.key)?builtIns[preset.key]:undefined;
        if(tracked){
          const profile=findProfile(next,tracked.profileId);
          if(profile){
            const currentHash=instructionsHash(roleInstructions(profile.settings));
            if(currentHash===tracked.instructionsHash){
              if(currentHash!==targetHash){
                profile.settings=normalizeSavedSettings(withRoleInstructions(profile.settings,preset.instructions));
                tracked.instructionsHash=targetHash;
                changed=true;
              }
            }else if(currentHash===targetHash){
              tracked.instructionsHash=targetHash;
              changed=true;
            }
            continue;
          }
          delete builtIns[preset.key];
          changed=true;
        }
        const matched=next.profiles.find(p=>!claimed.has(p.id)&&p.name.trim().toLowerCase()===nameKey);
        if(matched){
          const currentHash=instructionsHash(roleInstructions(matched.settings));
          const legacy=preset.legacyInstructionHashes??[];
          if(currentHash!==targetHash&&legacy.includes(currentHash)){
            matched.settings=normalizeSavedSettings(withRoleInstructions(matched.settings,preset.instructions));
          }
          builtIns[preset.key]={profileId:matched.id,instructionsHash:targetHash};
          claimed.add(matched.id);
          changed=true;
          continue;
        }
        if(!normalizedBase||next.profiles.some(p=>p.name.trim().toLowerCase()===nameKey))continue;
        const created:NamedProfile={
          id:crypto.randomUUID(),
          name:presetName,
          settings:normalizeSavedSettings(withRoleInstructions(normalizedBase,preset.instructions)),
        };
        next.profiles.push(created);
        builtIns[preset.key]={profileId:created.id,instructionsHash:targetHash};
        claimed.add(created.id);
        changed=true;
      }
      if(wasEmpty&&next.profiles.length){
        const preferredId=builtIns[defaultKey]?.profileId??next.profiles[0].id;
        next.assigned={player:preferredId,opponent:preferredId};
      }
      if(Object.keys(builtIns).length)next.builtIns=builtIns;
      else delete next.builtIns;
      // Older starters used 120 seconds, including the pre-preset profile named Default.
      // Remember the migration so a player can explicitly choose two minutes again.
      if(next.profiles.length&&next.idleReviewDefaultsApplied!==true){
        for(const profile of next.profiles){
          if(profile.name!=='Default'&&!builtInPresetForProfile(next,profile.id))continue;
          const fleet=profile.settings.fleet;
          if(fleet.reviewIntervalSeconds===120)fleet.reviewIntervalSeconds=defaults.fleet.reviewIntervalSeconds;
        }
        next.idleReviewDefaultsApplied=true;
        changed=true;
      }
      if(!changed)return {library,changed:false};
      return {library:await persist(next),changed:true};
    });writes=operation.then(()=>{},()=>{});return operation;
  }
  return {get value(){return library;},get warning(){return warning;},change,syncBuiltIns,flushed:()=>writes};
}
