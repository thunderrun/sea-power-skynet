import {builtInKeyForProfile,defaults,withRoleInstructions,type Choice,type Library,type NamedProfile,type ProviderChoice,type RoleInstructions,type Settings} from './settings.ts';

export type BuiltInPreset={
  readonly key:string;
  readonly name:string;
  readonly instructions:RoleInstructions;
  /** Hashes of earlier shipped instructions before built-in tracking existed, so unedited copies still update. */
  readonly legacyInstructionHashes?:readonly string[];
};

const emptyInstructions:RoleInstructions={theater:'',fleet:'',strike:'',submarine:''};
function presetInstructions(instructions:Partial<RoleInstructions>):RoleInstructions{
  return {...emptyInstructions,...instructions};
}

/**
 * Built-in doctrine presets synced into the profile library, grounded in naval command theory:
 * - Aggressive: Wayne Hughes ("attack effectively first"), Halsey's offensive tempo, forward scouting & decisive salvo.
 * - Balanced: default mission-command equilibrium.
 * - Cautious: Nimitz/Spruance ("principle of calculated risk"), Corbett & Woodward (force preservation, layered defense, withdraw threatened/damaged units).
 *
 * Updating a preset's instructions here refreshes existing installations unless the user edited that profile's instructions.
 */
export const defaultBuiltInKey='balanced';
export const builtInPresets:readonly BuiltInPreset[]=[
  {
    key:'aggressive',
    name:'Aggressive',
    instructions:presetInstructions({
      theater:"Command with an offensive, attack-effectively-first posture. Push reconnaissance forward early to locate the enemy's main strike force, then seize the initiative with prompt, concentrated strikes before the opponent can launch. Weight flight-deck sorties and task-group assignments toward offensive strike, forward intercept, and pursuit while keeping defensive screens lean. Accept higher tactical risk and unit attrition to destroy decisive enemy threats and press damaged forces, without abandoning binding mission objectives.",
    }),
    legacyInstructionHashes:['c0a4384e566ad2fe9f7af0ba53ca8e4fee0301754b575080d2e74eaab230b7ee'],
  },
  {
    key:'balanced',
    name:'Balanced',
    instructions:presetInstructions({}),
    legacyInstructionHashes:['695e6e3a76cac61b0f75de2833be51173e4a6aec9dff8d19d10612772bd16b32'],
  },
  {
    key:'cautious',
    name:'Cautious',
    instructions:presetInstructions({
      theater:'Command by the principle of calculated risk: avoid exposing carriers, flagships, and mission-essential units without a clear prospect of inflicting decisively greater damage. Establish layered early warning, CAP, ASW screening, and disciplined EMCON before committing major forces. Favor standoff strikes, submarines, and favorable-range attrition over close engagements, keep a defensive reserve, and withdraw threatened or heavily damaged units rather than trading them. Never uncover a vital objective to chase uncertain targets of opportunity.',
    }),
    legacyInstructionHashes:['7487c72f1c3d8cc9478bd0fd650e4bfe8bf7ba72be012ceca9e262eb8cf4a3cc'],
  },
];
export const starterPresets=builtInPresets;
export function builtInPresetForProfile(library:Library,id:string|undefined,presets:readonly BuiltInPreset[]=builtInPresets){
  const key=builtInKeyForProfile(library,id);
  return key?presets.find(p=>p.key===key):undefined;
}

/** Local /models lists can include services that don't accept chat completions. */
export function suggestModel(models:Choice[]){
  const chat=models.filter(m=>!/(?:^|[\s/:._-])(?:embed(?:ding)?s?|rerank(?:er)?|moderation|whisper|tts|transcribe|dall-e|imagen|gpt-image|stable-diffusion)(?=$|[\s/:._-])/i.test(`${m.id} ${m.name}`));
  const stable=chat.filter(m=>!/(?:preview|beta|experimental|\bexp\b|alpha|nightly)/i.test(`${m.id} ${m.name}`));
  for(const family of [/\bluna\b/i,/haiku/i,/gemini.*hydrogen/i,/gemini.*flash/i,/\bterra\b/i,/sonnet/i,/mistral.*medium/i]){
    const candidates=stable.filter(m=>family.test(m.id)&&!/flash-lite/i.test(m.id));
    const version=(m:Choice)=>(m.id.match(/\d+/g)??[]).map(Number);
    candidates.sort((a,b)=>{
      const x=version(a),y=version(b);
      for(let i=0;i<Math.max(x.length,y.length);i++){const delta=(y[i]??0)-(x[i]??0);if(delta)return delta;}
      return a.id.localeCompare(b.id);
    });
    if(candidates.length)return candidates[0];
  }
  const available=stable.length?stable:chat;
  const assistants=available.filter(m=>/\b(?:chat|instruct|assistant|tool-use)\b/i.test(`${m.id} ${m.name}`));
  const fallback=assistants.length?assistants:available;
  return fallback.find(m=>m.efforts.includes('medium'))??fallback[0];
}
export function defaultProfileSettings(providers:ProviderChoice[],modelId?:string):Settings|undefined{
  for(const provider of providers){
    if(!provider.configured)continue;
    const model=modelId?provider.models.find(m=>m.id===modelId):suggestModel(provider.models);
    if(!model)continue;
    const choice={provider:provider.id,model:model.id,effort:model.efforts.includes('medium')?'medium':'default'};
    return {theater:{...defaults.theater,...choice},fleet:{...defaults.fleet,...choice},strike:{...defaults.strike},submarine:{...defaults.submarine}};
  }
}
export function starterProfiles(providers:ProviderChoice[],modelId?:string):{profiles:NamedProfile[];assignedId:string}|undefined{
  const base=defaultProfileSettings(providers,modelId);
  if(!base)return;
  const profiles:NamedProfile[]=builtInPresets.map(preset=>({
    id:crypto.randomUUID(),
    name:preset.name,
    settings:withRoleInstructions(base,preset.instructions),
  }));
  const balanced=profiles.find((_,index)=>builtInPresets[index].key===defaultBuiltInKey)??profiles[0];
  return {profiles,assignedId:balanced.id};
}
