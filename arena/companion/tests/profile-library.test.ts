import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';import {tmpdir} from 'node:os';
import {instructionsHash,profileLibrary} from '../host/profile-library.ts';
import {freezeProfiles} from '../host/match-files.ts';
import {assignedProfile as assigned,defaults,findProfile,formatReviewMinutes,maxRequestTimeoutSeconds,minRequestTimeoutSeconds,minutesToSeconds,nextMatchSettings,readiness,resolveProfile,roleInstructions,sameSettings,sameStoredSettings,validSettings,withRoleInstructions,type Library,type CommanderSide,type NamedProfile} from '../shared/settings.ts';
import {builtInPresetForProfile,builtInPresets,defaultProfileSettings,starterProfiles,suggestModel,type BuiltInPreset} from '../shared/default-profile.ts';
function assignedProfile(l:Library,s:CommanderSide){const p=assigned(l,s);assert.ok(p);return p;}

test('starter choice ranks low-tier stable families then falls back to mid-tier or an available chat model',()=>{
  const pick=(...ids:string[])=>suggestModel(ids.map(id=>({id,name:id,efforts:['default']})))?.id;
  assert.equal(pick('gpt-6.1-terra','gpt-6.2-sol','gpt-5.6-luna','gpt-6-luna','gpt-6.1-luna-preview'),'gpt-6-luna');
  assert.equal(pick('claude-haiku-4.5','claude-haiku-5.5','claude-haiku-6-preview','claude-sonnet-5.5','claude-opus-5.5'),'claude-haiku-5.5');
  assert.equal(pick('gemini-3.8-flash','gemini-4-hydrogen','gemini-4-neon','gemini-5-hydrogen-preview'),'gemini-4-hydrogen');
  assert.equal(pick('claude-haiku-5.5','gpt-6-luna','gemini-4-hydrogen'),'gpt-6-luna');
  assert.equal(pick('claude-sonnet-5.2','claude-sonnet-5.10','claude-sonnet-6-preview','claude-opus-6'),'claude-sonnet-5.10');
  assert.equal(pick('gpt-6.1-terra','gpt-6.2-sol','gpt-6.2-terra'),'gpt-6.2-terra');
  assert.equal(pick('gemini-3-flash-lite','gemini-2.5-flash','gemini-3-flash-preview'),'gemini-2.5-flash');
  assert.equal(pick('local'),'local');assert.equal(pick('local-a','local-b'),'local-a');
  assert.equal(pick('local-embed','local-base','local-chat-preview','local-instruct'),'local-instruct');
  assert.equal(pick('local-chat-beta','local-chat-preview'),'local-chat-beta');
  assert.equal(suggestModel([{id:'a',name:'A',efforts:['default']},{id:'b',name:'B',efforts:['default','medium']}])?.id,'b');
  assert.equal(pick('text-embedding-3-small','bge-reranker-v2','whisper-1'),undefined);assert.equal(pick(),undefined);
});

test('migrate single-team and per-side files; preserve unavailable choices, assign independently, freeze per match',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'commander-library-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const path=join(dir,'profiles.json'),old={theater:{model:'retired',effort:'high',context:'standard'},subagents:{...defaults.fleet,instructions:'Keep it short.'}};
  await writeFile(path,JSON.stringify(old));let store=await profileLibrary(dir);
  assert.deepEqual(assignedProfile(store.value,'player').settings,assignedProfile(store.value,'opponent').settings);
  assert.equal(assignedProfile(store.value,'player').settings.theater.provider,'github-copilot');
  assert.deepEqual(assignedProfile(store.value,'player').settings.strike,{inheritFleet:true,instructions:'Keep it short.'});
  assert.deepEqual(assignedProfile(store.value,'player').settings.submarine,{inheritFleet:true,instructions:'Keep it short.'});
  await writeFile(path,JSON.stringify({player:{theater:defaults.theater,subagents:defaults.fleet},opponent:old}));store=await profileLibrary(dir);
  assert.equal(assignedProfile(store.value,'opponent').settings.theater.model,'retired');
  assert.equal(assignedProfile(store.value,'opponent').settings.theater.reviewIntervalSeconds,300);
  const profile:NamedProfile={id:crypto.randomUUID(),name:'Mixed team',settings:{
    theater:defaults.theater,
    fleet:{...defaults.fleet,provider:'azure',instructions:'Use short reports.'},
    strike:{...defaults.fleet,provider:'azure',model:'gpt-6.2-sol',reviewIntervalSeconds:90,instructions:'Sync TOT.'},
    submarine:{inheritFleet:true,instructions:'Stay below layer.'},
  }};
  await store.change({revision:0,profile});assert.equal(assignedProfile(store.value,'player').name,'Imported Player');
  for(const side of ['player','opponent'] as const)await store.change({revision:store.value.revision,id:profile.id,side});
  const frozen=freezeProfiles(dir,'running',assignedProfile(store.value,'player').settings);
  await store.change({revision:store.value.revision,profile:{...profile,settings:defaults}});
  assert.deepEqual(assignedProfile(store.value,'opponent').settings,defaults);
  const copy={...profile,id:crypto.randomUUID(),name:'A copy'};
  const {revision}=store.value;
  const [first,stale]=await Promise.allSettled([store.change({revision,profile:copy}),store.change({revision,id:'economy',side:'opponent'})]);
  assert.equal(first.status,'fulfilled');assert.equal(stale.status,'rejected');
  await assert.rejects(store.change({revision:store.value.revision,profile:{...copy,id:'balanced'}}));
  store=await profileLibrary(dir);assert.deepEqual(findProfile(store.value,copy.id),copy);
  assert.deepEqual(freezeProfiles(dir,'running',assignedProfile(store.value,'player').settings),frozen);
  assert.deepEqual(freezeProfiles(dir,'next',assignedProfile(store.value,'player').settings),defaults);
  assert.equal(JSON.parse(await readFile(path,'utf8')).assigned.opponent,profile.id);
});

test('apply a custom profile to both sides atomically; deleting it replaces only its assignments',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'commander-apply-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const store=await profileLibrary(dir),profile={id:crypto.randomUUID(),name:'Both teams',settings:defaults};
  await store.change({revision:0,profile,sides:['player','opponent']});
  assert.equal(store.value.revision,1);
  assert.deepEqual(store.value.assigned,{player:profile.id,opponent:profile.id});
  await assert.rejects(store.change({revision:0,deleteId:profile.id}),/Reload/);
  await assert.rejects(store.change({revision:1,deleteId:'balanced'}),/custom profile/);
  const other={...profile,id:crypto.randomUUID(),name:'Other'};
  await store.change({revision:1,profile:other,sides:['opponent']});
  await store.change({revision:2,deleteId:profile.id});
  const persisted=(await profileLibrary(dir)).value;
  assert.deepEqual(persisted.assigned,{player:other.id,opponent:other.id});
  assert.equal(findProfile(persisted,profile.id),undefined);
});

test('version 2 profiles migrate cleanly to version 3 without retired context and preserve specialty inheritance',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'commander-profile-context-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const path=join(dir,'profiles.json'),profile={id:crypto.randomUUID(),name:'Existing team',settings:defaults};
  const saved={version:2,revision:7,assigned:{player:profile.id,opponent:profile.id},profiles:[{...profile,settings:{
    theater:{...defaults.theater,context:'standard'},subagents:{...defaults.fleet,context:'long'},
  }}],lite:{player:true,opponent:false}};
  const {lite:_,...expectedSaved}=saved;
  await writeFile(path,JSON.stringify(saved));
  const store=await profileLibrary(dir);
  assert.equal(store.warning,undefined);
  assert.deepEqual(store.value,{...expectedSaved,version:3,profiles:[profile]});
  assert.equal(await readFile(path,'utf8'),JSON.stringify(saved));
  await store.change({revision:7,profile:{...profile,name:'Renamed team'}});
  assert.deepEqual(JSON.parse(await readFile(path,'utf8')),{...expectedSaved,version:3,revision:8,profiles:[{...profile,name:'Renamed team'}]});
  const configured:NamedProfile={...profile,settings:{...defaults,
    theater:{...defaults.theater,model:'gemini-4-neon',maxOutputTokens:8192,toolSchema:'original'},
    strike:{inheritFleet:true,instructions:'Coordinate SEAD first.'},
    submarine:{...defaults.fleet,model:'gpt-6.2-sol',reviewIntervalSeconds:180,instructions:'Prefer below_layer.'},
  }};
  await store.change({revision:8,profile:configured});
  const reloaded=(await profileLibrary(dir)).value;
  assert.deepEqual(assignedProfile(reloaded,'player'),configured);
  assert.equal(resolveProfile(configured.settings,'strike').model,defaults.fleet.model);
  assert.equal(resolveProfile(configured.settings,'strike').instructions,'Coordinate SEAD first.');
  assert.equal(resolveProfile(configured.settings,'submarine').model,'gpt-6.2-sol');
  assert.equal(resolveProfile(configured.settings,'submarine').reviewIntervalSeconds,180);
  assert.ok(!sameSettings(configured.settings,{...configured.settings,theater:{...configured.settings.theater,toolSchema:'typed'}}));
  assert.ok(!sameSettings(configured.settings,{...configured.settings,strike:{inheritFleet:true,instructions:'Different.'}}));
  const catalog=[{id:'github-copilot',name:'GitHub Copilot',configured:true,methods:[],dynamic:false,models:[
    {id:'gemini-4-neon',name:'Neon',efforts:['default','medium']},{id:'gpt-6.1-terra',name:'Terra',efforts:['default','medium']},
  ]}];
  assert.equal(readiness(configured.settings,catalog),'model','custom unavailable submarine model is caught by readiness');
  assert.equal(readiness({...configured.settings,submarine:{inheritFleet:true,instructions:'Prefer below_layer.'}},catalog),'ready');
  await writeFile(join(dir,'legacy-lite.profiles.json'),JSON.stringify({...configured.settings,lite:true}));
  assert.deepEqual(freezeProfiles(dir,'legacy-lite',defaults),configured.settings,'frozen legacy lite profiles load cleanly without lite');
  const single={...configured.settings,singleCommander:true as const,singleCommanderSlots:'single' as const,singleCommanderTimeoutSeconds:600};
  assert.equal(readiness(single,catalog),'ready','single-commander profile only requires Theater model to be ready');
  const syncedSingle=withRoleInstructions(single,roleInstructions(defaults));
  assert.equal(syncedSingle.singleCommander,true,'instruction sync preserves singleCommander');
  assert.equal(syncedSingle.singleCommanderSlots,'single','instruction sync preserves singleCommanderSlots');
  assert.equal(syncedSingle.singleCommanderTimeoutSeconds,600,'instruction sync preserves singleCommanderTimeoutSeconds');
  assert.equal(validSettings({...single,singleCommanderTimeoutSeconds:minRequestTimeoutSeconds}),true);
  assert.equal(validSettings({...single,singleCommanderTimeoutSeconds:maxRequestTimeoutSeconds}),true);
  assert.equal(validSettings({...single,singleCommanderTimeoutSeconds:minRequestTimeoutSeconds-1}),false);
  assert.equal(validSettings({...single,singleCommanderTimeoutSeconds:maxRequestTimeoutSeconds+1}),false);
  assert.equal(validSettings({...single,singleCommanderTimeoutSeconds:120.5}),false);
  assert.equal(validSettings({...single,singleCommanderSlots:'invalid' as unknown as 'single'}),false);
  assert.equal(sameSettings(single,{...single,singleCommanderSlots:'multi'}),false);
  assert.equal(sameSettings(single,{...single,singleCommanderTimeoutSeconds:900}),false);
  assert.equal(sameSettings({...configured.settings,singleCommanderSlots:'single',singleCommanderTimeoutSeconds:600},configured.settings),true,'inactive single-commander budgets do not differ in effective match settings');
  assert.equal(sameStoredSettings({...configured.settings,singleCommanderSlots:'single',singleCommanderTimeoutSeconds:600},configured.settings),false,'stored settings still track single-commander budget edits');
  const savedSingle=await store.change({revision:reloaded.revision,profile:{id:configured.id,name:configured.name,settings:single}});
  const reloadedSingle=(await profileLibrary(dir)).value;
  assert.equal(reloadedSingle.profiles.find(p=>p.id===configured.id)?.settings.singleCommander,true,'singleCommander persists in profiles.json');
  assert.equal(reloadedSingle.profiles.find(p=>p.id===configured.id)?.settings.singleCommanderSlots,'single','singleCommanderSlots persists in profiles.json');
  assert.equal(reloadedSingle.profiles.find(p=>p.id===configured.id)?.settings.singleCommanderTimeoutSeconds,600,'singleCommanderTimeoutSeconds persists in profiles.json');
  const clearedSingle=await store.change({revision:savedSingle.revision,profile:{id:configured.id,name:configured.name,settings:{...configured.settings,singleCommander:false}}});
  assert.equal(clearedSingle.profiles.find(p=>p.id===configured.id)?.settings.singleCommander,undefined,'singleCommander: false normalizes away');
  assert.deepEqual(freezeProfiles(dir,'single-match',single),single,'freezeProfiles freezes singleCommander and its slot/timeout budgets');
  assert.deepEqual(freezeProfiles(dir,'single-match',defaults),single,'reattach preserves frozen singleCommander and its slot/timeout budgets');
  freezeProfiles(dir,'compatibility',nextMatchSettings(reloaded,'player'));
  assert.deepEqual(freezeProfiles(dir,'compatibility',defaults),configured.settings);
});

test('review interval minute conversion rounds decimals to whole seconds and starter presets seed Aggressive, Balanced, and Cautious',async t=>{
  assert.equal(minutesToSeconds(5),300);
  assert.equal(minutesToSeconds(2),120);
  assert.equal(minutesToSeconds(0.5),30);
  assert.equal(minutesToSeconds(1.25),75);
  assert.equal(minutesToSeconds(0.01),1);
  assert.equal(minutesToSeconds(0),0);
  assert.equal(minutesToSeconds(-1),0);
  assert.equal(minutesToSeconds(Number.NaN),0);
  assert.equal(formatReviewMinutes(300),'5');
  assert.equal(formatReviewMinutes(90),'1.5');
  assert.equal(formatReviewMinutes(30),'0.5');

  const dir=await mkdtemp(join(tmpdir(),'commander-starter-presets-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const providers=[{id:'fixture',name:'Fixture',configured:true,methods:[],dynamic:false,models:[
    {id:'gpt-6.2-terra',name:'Terra',efforts:['default','medium']},
    {id:'gpt-6-luna',name:'Luna',efforts:['default','medium','high']},
  ]}];
  const seeded=starterProfiles(providers);assert.ok(seeded);
  assert.deepEqual(seeded.profiles.map(p=>p.name),['Aggressive','Balanced','Cautious']);
  const [aggressive,balanced,cautious]=seeded.profiles;
  assert.equal(seeded.assignedId,balanced.id);
  assert.equal(balanced.settings.theater.model,'gpt-6-luna');
  assert.equal(balanced.settings.theater.effort,'medium');
  assert.equal(balanced.settings.fleet.model,'gpt-6-luna');
  assert.equal(balanced.settings.fleet.effort,'medium');
  assert.equal(balanced.settings.fleet.reviewIntervalSeconds,600);
  assert.equal(balanced.settings.theater.reviewIntervalSeconds,300);
  assert.ok(aggressive.settings.theater.instructions.includes('attack-effectively-first'));
  assert.equal(balanced.settings.theater.instructions,'');
  assert.ok(cautious.settings.theater.instructions.includes('calculated risk'));
  for(const preset of builtInPresets){
    assert.ok(preset.legacyInstructionHashes?.includes(instructionsHash(preset.instructions)),`${preset.key} legacy hash covers v1 instructions`);
  }
  const base=defaultProfileSettings(providers);assert.ok(base);
  const store=await profileLibrary(dir);
  const first=await store.syncBuiltIns(base);
  assert.equal(first.changed,true);
  assert.equal(store.value.profiles.length,3);
  assert.equal(assignedProfile(store.value,'player').name,'Balanced');
  assert.equal(assignedProfile(store.value,'opponent').name,'Balanced');
  const second=await store.syncBuiltIns(base);
  assert.equal(second.changed,false);
  assert.equal(store.value.revision,1);
});

test('the previous Fleet default moves to ten minutes once, preserving custom profiles, overrides and running matches',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'commander-idle-upgrade-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const old={...defaults,theater:{...defaults.theater,reviewIntervalSeconds:180},fleet:{...defaults.fleet,reviewIntervalSeconds:120}};
  const profiles=builtInPresets.map(p=>({id:crypto.randomUUID(),name:p.name,settings:withRoleInstructions(old,p.instructions)}));
  const [aggressive,balanced,cautious]=profiles;
  const builtIns=Object.fromEntries(builtInPresets.map((p,i)=>[p.key,{profileId:profiles[i].id,instructionsHash:instructionsHash(p.instructions)}]));
  balanced.settings.fleet={...old.fleet,model:'custom',instructions:'Keep this.'};
  balanced.settings.strike={...old.fleet,reviewIntervalSeconds:90};
  cautious.settings.fleet={...old.fleet,reviewIntervalSeconds:240};
  const copy={id:crypto.randomUUID(),name:'My own team',settings:old};
  const assigned={player:balanced.id,opponent:copy.id};
  await writeFile(join(dir,'profiles.json'),JSON.stringify({version:3,revision:7,profiles:[...profiles,copy],assigned,builtIns}));
  const frozen=freezeProfiles(dir,'underway',balanced.settings);
  const store=await profileLibrary(dir);
  const {changed,library}=await store.syncBuiltIns(old);
  assert.ok(changed);assert.equal(library.revision,8);assert.deepEqual(library.assigned,assigned);
  const next=assignedProfile(library,'player');
  assert.deepEqual(next.settings,{...balanced.settings,fleet:{...balanced.settings.fleet,reviewIntervalSeconds:600}});
  assert.equal(resolveProfile(next.settings,'submarine').reviewIntervalSeconds,600);
  assert.equal(resolveProfile(next.settings,'strike').reviewIntervalSeconds,90);
  assert.equal(findProfile(library,aggressive.id)!.settings.fleet.reviewIntervalSeconds,600);
  assert.deepEqual(findProfile(library,cautious.id),cautious);assert.deepEqual(assignedProfile(library,'opponent'),copy);
  assert.deepEqual(freezeProfiles(dir,'underway',next.settings),frozen);
  await store.change({revision:library.revision,profile:balanced});
  const reopened=await profileLibrary(dir);
  assert.equal((await reopened.syncBuiltIns(old)).changed,false);
  assert.equal(assignedProfile(reopened.value,'player').settings.fleet.reviewIntervalSeconds,120);
});

test('built-in profiles sync into existing libraries, forbid rename/delete, update untouched instructions, and resume updates after reset',async t=>{
  // 1. Existing pre-preset installation with only Default: adds built-ins using Default's model/cadence while keeping Default assigned.
  const dir=await mkdtemp(join(tmpdir(),'commander-builtin-sync-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const defaultId=crypto.randomUUID();
  const existingSettings={
    theater:{provider:'anthropic',model:'claude-sonnet-5',effort:'high',reviewIntervalSeconds:240,instructions:'My custom default theater.'},
    fleet:{provider:'anthropic',model:'claude-sonnet-5',effort:'medium',reviewIntervalSeconds:90,instructions:'My custom default fleet.'},
    strike:{inheritFleet:true as const,instructions:'My custom strike.'},
    submarine:{provider:'anthropic',model:'claude-sonnet-5',effort:'low',reviewIntervalSeconds:150,instructions:'Stay deep.'},
  };
  await writeFile(join(dir,'profiles.json'),JSON.stringify({
    version:3,revision:4,
    profiles:[{id:defaultId,name:'Default',settings:existingSettings}],
    assigned:{player:defaultId,opponent:defaultId},
  }));
  let store=await profileLibrary(dir);
  const synced=await store.syncBuiltIns(existingSettings);
  assert.equal(synced.changed,true);
  assert.deepEqual(store.value.profiles.map(p=>p.name),['Default','Aggressive','Balanced','Cautious']);
  assert.deepEqual(store.value.assigned,{player:defaultId,opponent:defaultId});
  const agg=store.value.profiles.find(p=>p.name==='Aggressive')!;
  const bal=store.value.profiles.find(p=>p.name==='Balanced')!;
  const cau=store.value.profiles.find(p=>p.name==='Cautious')!;
  assert.equal(agg.settings.theater.provider,'anthropic');
  assert.equal(agg.settings.theater.model,'claude-sonnet-5');
  assert.equal(agg.settings.theater.reviewIntervalSeconds,240);
  assert.equal(agg.settings.fleet.instructions,'');
  assert.equal(agg.settings.strike.instructions,'');
  assert.equal(agg.settings.submarine.instructions,'');
  assert.equal(resolveProfile(agg.settings,'submarine').reviewIntervalSeconds,150);
  assert.equal(agg.settings.theater.instructions,builtInPresets[0].instructions.theater);
  assert.deepEqual(store.value.profiles[0].settings,existingSettings);
  assert.equal(builtInPresetForProfile(store.value,defaultId),undefined);
  assert.equal(builtInPresetForProfile(store.value,agg.id)?.key,'aggressive');

  // 2. Built-in profiles cannot be deleted or renamed; duplicated and legacy custom profiles can.
  await assert.rejects(store.change({revision:store.value.revision,deleteId:bal.id}),/Built-in profiles cannot be deleted/);
  await assert.rejects(store.change({revision:store.value.revision,profile:{...agg,name:'Renamed Aggressive'}}),/Built-in profiles cannot be renamed/);
  const dup:NamedProfile={id:crypto.randomUUID(),name:'Aggressive copy',settings:structuredClone(agg.settings)};
  await store.change({revision:store.value.revision,profile:dup});
  await store.change({revision:store.value.revision,profile:{...dup,name:'My Aggressive Variant'}});
  assert.equal(findProfile(store.value,dup.id)?.name,'My Aggressive Variant');
  await store.change({revision:store.value.revision,deleteId:dup.id});
  assert.equal(findProfile(store.value,dup.id),undefined);
  // Legacy Default profile stays a custom profile (renamable & deletable).
  await store.change({revision:store.value.revision,profile:{...store.value.profiles[0],name:'Old Default'}});
  assert.equal(findProfile(store.value,defaultId)?.name,'Old Default');

  // 3. Customize model/interval on Aggressive (without changing instructions); customize Cautious's fleet instructions; customize then reset Balanced instructions.
  const aggEdited:NamedProfile={
    ...agg,
    settings:{...agg.settings,theater:{...agg.settings.theater,model:'gpt-6.2-sol',reviewIntervalSeconds:180}},
  };
  await store.change({revision:store.value.revision,profile:aggEdited});
  const cauEdited:NamedProfile={
    ...cau,
    settings:{...cau.settings,fleet:{...cau.settings.fleet,instructions:'User edited fleet doctrine.'}},
  };
  await store.change({revision:store.value.revision,profile:cauEdited});
  const balCustomized:NamedProfile={
    ...bal,
    settings:{...bal.settings,theater:{...bal.settings.theater,instructions:'Temporary custom balanced.'}},
  };
  await store.change({revision:store.value.revision,profile:balCustomized});
  // Reset Balanced back to built-in instructions.
  await store.change({revision:store.value.revision,profile:{...balCustomized,settings:withRoleInstructions(balCustomized.settings,builtInPresets[1].instructions)}});

  // 4. Future release updates Aggressive, Balanced & Cautious instructions, and adds a 4th built-in preset.
  const v2Presets:readonly BuiltInPreset[]=[
    {key:'aggressive',name:'Aggressive',instructions:{theater:'Aggressive v2 theater.',fleet:'Aggressive v2 fleet.',strike:'Aggressive v2 strike.',submarine:''}},
    {key:'balanced',name:'Balanced',instructions:{theater:'Balanced v2 theater.',fleet:'',strike:'',submarine:''}},
    {key:'cautious',name:'Cautious',instructions:{theater:'Cautious v2 theater.',fleet:'',strike:'',submarine:''}},
    {key:'stealth',name:'Stealth',instructions:{theater:'Minimize emissions.',fleet:'',strike:'',submarine:'Favor passive sonar.'}},
  ];
  store=await profileLibrary(dir);
  const updated=await store.syncBuiltIns(existingSettings,{presets:v2Presets});
  assert.equal(updated.changed,true);
  const reloaded=(await profileLibrary(dir)).value;
  // Aggressive had its model changed, NOT instructions -> receives v2 instructions, keeps custom model & interval.
  const aggV2=findProfile(reloaded,agg.id)!;
  assert.equal(aggV2.name,'Aggressive');
  assert.equal(aggV2.settings.theater.model,'gpt-6.2-sol');
  assert.equal(aggV2.settings.theater.reviewIntervalSeconds,180);
  assert.deepEqual(roleInstructions(aggV2.settings),v2Presets[0].instructions);
  // Balanced was reset back to built-in instructions -> receives v2 instructions.
  assert.deepEqual(roleInstructions(findProfile(reloaded,bal.id)!.settings),v2Presets[1].instructions);
  // Cautious had fleet instructions edited by user -> untouched!
  const cauV2=findProfile(reloaded,cau.id)!;
  assert.deepEqual(roleInstructions(cauV2.settings),roleInstructions(cauEdited.settings));
  // Stealth was added; assignments stay on Default.
  const stealth=reloaded.profiles.find(p=>p.name==='Stealth')!;
  assert.deepEqual(roleInstructions(stealth.settings),v2Presets[3].instructions);
  assert.deepEqual(reloaded.assigned,{player:defaultId,opponent:defaultId});

  // Re-running with same v2 presets is a no-op.
  store=await profileLibrary(dir);
  assert.equal((await store.syncBuiltIns(existingSettings,{presets:v2Presets})).changed,false);
});

test('pre-tracking starter profiles adopt seamlessly, update via legacy hash, and preserve user-edited instructions while linking Reset',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'commander-legacy-builtin-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const aggId=crypto.randomUUID(),balId=crypto.randomUUID(),cauId=crypto.randomUUID();
  const makeSettings=(theater:string)=>({
    theater:{...defaults.theater,instructions:theater},
    fleet:{...defaults.fleet},
    strike:{inheritFleet:true as const,instructions:''},
    submarine:{inheritFleet:true as const,instructions:''},
  });
  // Simulate a v0.16.11 profiles.json (no builtIns field): Aggressive is unedited v1, Balanced is unedited v1, Cautious was edited by user.
  await writeFile(join(dir,'profiles.json'),JSON.stringify({
    version:3,revision:2,
    profiles:[
      {id:aggId,name:'Aggressive',settings:makeSettings(builtInPresets[0].instructions.theater)},
      {id:balId,name:'Balanced',settings:makeSettings('')},
      {id:cauId,name:'Cautious',settings:makeSettings('My own cautious instructions.')},
    ],
    assigned:{player:balId,opponent:aggId},
  }));
  const v2Presets:readonly BuiltInPreset[]=[
    {...builtInPresets[0],instructions:{...builtInPresets[0].instructions,theater:'Tuned aggressive v2.'}},
    builtInPresets[1],
    {...builtInPresets[2],instructions:{...builtInPresets[2].instructions,theater:'Tuned cautious v2.'}},
  ];
  const store=await profileLibrary(dir);
  const res=await store.syncBuiltIns(defaults,{presets:v2Presets});
  assert.equal(res.changed,true);
  assert.equal(store.value.profiles.length,3);
  // Unedited v1 Aggressive matched legacyInstructionHashes and updated to v2 without duplication.
  assert.equal(findProfile(store.value,aggId)!.settings.theater.instructions,'Tuned aggressive v2.');
  // Unedited Balanced adopted cleanly.
  assert.equal(store.value.builtIns?.balanced?.profileId,balId);
  // User-edited Cautious keeps its custom instructions AND is linked so UI offers Reset instructions without overwriting on future syncs.
  assert.equal(findProfile(store.value,cauId)!.settings.theater.instructions,'My own cautious instructions.');
  assert.equal(store.value.builtIns?.cautious?.profileId,cauId);
  const v3Presets:readonly BuiltInPreset[]=[
    v2Presets[0],
    v2Presets[1],
    {...builtInPresets[2],instructions:{...builtInPresets[2].instructions,theater:'Tuned cautious v3.'}},
  ];
  const v3Res=await store.syncBuiltIns(defaults,{presets:v3Presets});
  assert.equal(v3Res.changed,false);
  assert.equal(findProfile(store.value,cauId)!.settings.theater.instructions,'My own cautious instructions.');

  // Dangling builtIns entries are pruned cleanly on reload; malformed builtIns produce a recoverable warning.
  const persisted=JSON.parse(await readFile(join(dir,'profiles.json'),'utf8'));
  persisted.builtIns.dangling={profileId:crypto.randomUUID(),instructionsHash:'0'.repeat(64)};
  await writeFile(join(dir,'profiles.json'),JSON.stringify(persisted));
  const pruned=await profileLibrary(dir);
  assert.equal(pruned.warning,undefined);
  assert.equal(pruned.value.builtIns?.dangling,undefined);
  persisted.builtIns.constructor={profileId:aggId,instructionsHash:'0'.repeat(64)};
  await writeFile(join(dir,'profiles.json'),JSON.stringify(persisted));
  const bad=await profileLibrary(dir);
  assert.ok(bad.warning);
});
