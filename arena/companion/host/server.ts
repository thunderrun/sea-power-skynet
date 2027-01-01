import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import {createInterface} from 'node:readline';
import {timingSafeEqual} from 'node:crypto';
import { mkdir, open, readFile, realpath, rename, stat, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, extname, sep, join } from 'node:path';
import {companionProviders,providerCatalog,checkTeam,CommanderConfigError} from './providers.ts';
import {providerActions,ProviderError} from './provider-actions.ts';
import {AzureSetupError} from './azure-setup.ts';
import {endpointProviders,endpointTotalSlots,EndpointError} from './endpoint-providers.ts';
import {profileLibrary,ProfileError} from './profile-library.ts';
import {activeRoles,assignedProfile,nextMatchSettings,readiness,resolveProfile,type CommanderSide,type ProviderChoice} from '../shared/settings.ts';
import {defaultProfileSettings} from '../shared/default-profile.ts';
import {LiveSession,gamePath,trimSnapshotForDisk,type LiveState} from './live.ts';
import {attachArena,arenaDirectory} from './skynet-arena.ts';
import type {Row} from '../shared/replay.ts';
import {browserEvents} from './browser-events.ts';
import {Cinematic,validCinema} from './cinematic.ts';
import {ScenarioCatalog,readStagedBriefingImages} from './scenarios.ts';
import {ScenarioLauncher} from './scenario-launch.ts';
import {catalog} from './catalog.ts';
import {claimBriefWriter,freezeProfiles} from './match-files.ts';
import {openTheater,type ChatLine} from './theater.ts';
import {buildBriefWriterInput,generateOpposingBrief,readEnemyTriggerSummary} from './opposing-brief-writer.ts';
import {ReplacementError,type MessageOptions} from './message-inbox.ts';
import {promptRequestId} from './commander-traffic.ts';
import {chatRange,cleanupFinishedMatch,compactRecording,deleteRecording,listRecordings,recordedChat} from './replay-files.ts';
import {captureId,recordedTacview,tacviewBytes} from './tacview-replay.ts';
import {estimatedContactMotions} from '../shared/contact-motion.ts';
import {SnapshotLossHistory} from '../shared/snapshot-losses.ts';
import {companionHealth,companionHealthPath,defaultCompanionPort,developmentRoot,dispatchDesktop,hasBridge,isDevelopmentGame} from './desktop-launch.ts';

const workshop=process.argv.includes('--workshop');
const nativeKey=process.env.SPAI_NATIVE_SETTINGS_KEY;
delete process.env.SPAI_NATIVE_SETTINGS_KEY;
const nativeAuthorization=!workshop&&/^[a-f0-9]{64}$/.test(nativeKey??'')?Buffer.from('Bearer '+nativeKey):undefined;
const nativeMenu=workshop||nativeAuthorization!==undefined;
const root=fileURLToPath(new URL(workshop?'../../dist/companion/':'../../dist/development/companion/',import.meta.url));
const port=Number(process.env.COMPANION_PORT??(workshop?defaultCompanionPort:34732)),openDesktop=process.argv.includes('--open');
const instance=crypto.randomUUID();let stopping=false;
let captureEnabled=!workshop;
async function desktopError(message:string){
  console.error(message);
  if(openDesktop)await dispatchDesktop('notify-send',['Sea Power Commander',message]).catch(()=>{});
}
async function openBrowser(url:string){
  try{await dispatchDesktop('xdg-open',[url]);}
  catch{await desktopError(`Could not open the browser. Open ${url} manually.`);}
}
if(openDesktop&&!(await stat(resolve(root,'index.html')).catch(()=>undefined))?.isFile()){
  await desktopError('Development web files not found. Run npm run build:dev in the project directory.');
  throw Error('Companion web files not found');
}
const data=resolve(process.env.COMPANION_DATA_DIR || (workshop?'.companion':join(developmentRoot(),'data')));
const matches=resolve(data,'matches');
const game=gamePath(),discovery=workshop?process.env.COMPANION_DISCOVERY_ROOT:undefined;
const arena=workshop?arenaDirectory(game,data):undefined;
if(!workshop){
  const resolvedGame=await realpath(game).catch(()=>game),root=join(resolvedGame,'BepInEx/config/SeaPowerCompanion');
  if(/(?:^|[\\/])steamapps[\\/]common[\\/]/i.test(resolvedGame)||await realpath(root).catch(()=>root)!==root){
    throw Error('The source host needs a separate development game and discovery directory. Use npm run dev:setup, then npm start.');
  }
}
let cinemaRef:Cinematic|undefined;
const live=new LiveSession(game,data,undefined,discovery);
const opposing=new LiveSession(game,data,()=>live.presentationDirectory,discovery,()=>workshop||(cinemaRef?.isBroadcast??false));
live.allowCapture=()=>captureEnabled;
opposing.allowCapture=()=>captureEnabled;
live.saveSnapshots=()=>saveSnapshots;
opposing.saveSnapshots=()=>saveSnapshots;
live.recordDirectorEnabled=!workshop;
opposing.recordDirectorEnabled=!workshop;
const scenarios=new ScenarioCatalog(game),launch=new ScenarioLauncher(game,live);
const cinema=new Cinematic(live,data,opposing);cinemaRef=cinema;await cinema.start();
const {models,azure,hasSavedCredentials,resetCatalog}=companionProviders(),endpoints=await endpointProviders(models),library=await profileLibrary(data);
const playPath=resolve(data,'play-mode.json');
let saveSnapshots=false,preferOpponent=false,exclusiveFullscreen=false;
try{const saved=JSON.parse(await readFile(playPath,'utf8'));live.playEnabled=saved?.enabled===true;live.autoExitOnCompletion=saved?.autoExitOnCompletion===true;live.startAllUnits=saved?.startAllUnits!==false;saveSnapshots=saved?.saveSnapshots===true;exclusiveFullscreen=!workshop&&saved?.exclusiveFullscreen===true;
  if(nativeMenu&&typeof saved?.master==='boolean')captureEnabled=saved.master;preferOpponent=saved?.opponent===true;}
catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')live.playEnabled=!workshop;else{saveSnapshots=true;console.warn('Could not read saved play mode; live AI is disabled and snapshots will be kept.');}}
// The private lab uses external drivers exclusively. It never calls a provider
// through the built-in Theater or generates an opening from hidden triggers.
if(arena){
  live.attachDuringBriefing=opposing.attachDuringBriefing=true;
  captureEnabled=true; saveSnapshots=true; live.startAllUnits=true;
  live.playEnabled=true; preferOpponent=true;
  opposing.configureOpponent(true,'');
  attachArena(arena,live,opposing);
}
const types:Record<string,string>={'.html':'text/html; charset=utf-8','.js':'text/javascript','.css':'text/css','.geojson':'application/geo+json','.json':'application/json','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.woff2':'font/woff2'};
const playMode=(side=live)=>({enabled:side.playEnabled,epoch:side.playEpoch});
let preferPlayer=live.playEnabled,playWrites=Promise.resolve();
let replayDeletes=Promise.resolve();
const recordingActive=(id:string)=>live.isRecording(id)||opposing.isRecording(id);
const archiveWrites=new Map<Promise<void>,string>();
const stableRecording=(id:string)=>!recordingActive(id)&&![...archiveWrites.values()].includes(id);
const retention=new Map<string,boolean>();
for(const side of [live,opposing])side.on('state',()=>{
  const id=side.state.session;if(id&&!retention.has(id))retention.set(id,saveSnapshots);
});
function finishRecording(id:string,flushed:Promise<boolean>,needsCompaction=true){
  const preference=playWrites.then(()=>{const keep=retention.get(id)??saveSnapshots;retention.delete(id);return keep;});
  const job=Promise.all([flushed,preference]).then(async([complete,keepSnapshots])=>{
    if(complete&&!keepSnapshots&&needsCompaction&&!recordingActive(id))await compactRecording(join(matches,id+'.jsonl'),()=>recordingActive(id));
    if(complete&&!recordingActive(id)){
      await Promise.all([playerCommander.drained(),opponentCommander.drained()]);
      if(!recordingActive(id))await cleanupFinishedMatch(matches,id);
    }
  }).catch(()=>console.warn('Could not finalize the completed recording.'))
    .finally(()=>{archiveWrites.delete(job);live.emit('recordings');});
  archiveWrites.set(job,id);
}
live.on('recording_ended',finishRecording);opposing.on('recording_ended',finishRecording);
// Freeze only the authored text at the first player observation, not later reports or objective changes.
let playerOpening:{session:string;state:Pick<LiveState,'title'|'description'|'briefing'>;briefingImages:LiveSession['briefingImages'];mission_briefing:Row|undefined;player_objectives:Row|undefined}|undefined;
live.on('state',()=>{if(playerOpening?.session!==live.state.session)playerOpening=undefined;});
live.on('snapshot',row=>{
  const {session,title,description,briefing}=live.state;
  if(!playerOpening&&session)playerOpening={session,state:{title,description,briefing},briefingImages:[...live.briefingImages],mission_briefing:row.mission_briefing,player_objectives:row.player_objectives};
});
function pairedOpening(){return live.currentMissionId&&live.currentMissionId===opposing.currentMissionId?playerOpening:undefined;}
function waitForOpening(signal:AbortSignal){
  if(pairedOpening()||signal.aborted)return Promise.resolve();
  return new Promise<void>(done=>{
    const check=()=>{if(pairedOpening())finish();};
    const finish=()=>{clearTimeout(timer);live.off('snapshot',check);live.off('recordings',check);signal.removeEventListener('abort',finish);done();};
    const timer=setTimeout(finish,2000);timer.unref();
    live.on('snapshot',check);live.on('recordings',check);signal.addEventListener('abort',finish,{once:true});
  });
}
async function prepareOpposingOpening(session:string,selected:NonNullable<ReturnType<typeof nextMatchSettings>>,signal:AbortSignal){
  if(opposing.state.briefing||opposing.snapshot?.mission_reports?.length)return;
  try{
    const missionPath=nativeMission||opposing.previewPath;
    const triggers=missionPath||opposing.stagedMissionPath?await readEnemyTriggerSummary(game,missionPath,opposing.stagedMissionPath):undefined;
    if(signal.aborted||triggers?.hasNativeOpposingOpening)return;
    await waitForOpening(signal);
    if(signal.aborted||opposing.state.briefing||opposing.snapshot?.mission_reports?.length)return;
    const player=pairedOpening();
    const input=buildBriefWriterInput({playerState:player?.state,playerSnapshot:player,opponentSnapshot:opposing.snapshot,triggers});
    if(!input||!claimBriefWriter(matches,session))return;
    opposing.reportChat({event:'agent_status',text:'Preparing opposing opening orders…',session,thread:'Theater',simulation_s:opposing.snapshot?.simulation_s??0});
    const images=player?.briefingImages.length?player.briefingImages:opposing.presentationDirectory?await readStagedBriefingImages(dirname(opposing.presentationDirectory)):[];
    const brief=await generateOpposingBrief({models,settings:selected,input,images,signal});
    if(signal.aborted)return;
    if(brief){opposing.applyGeneratedOpening(session,brief);return;}
  }catch(e){
    if(signal.aborted)throw e;
  }
  opposing.reportChat({event:'agent_status',text:'Could not generate opposing opening orders; continuing from own picture and existing assignments.',session,thread:'Theater',simulation_s:opposing.snapshot?.simulation_s??0});
}
const nextTeamSettings=(side:CommanderSide)=>nextMatchSettings(library.value,side);
function commanderFor(sideSession:LiveSession,side:CommanderSide,prepareOpening?:(session:string,settings:NonNullable<ReturnType<typeof nextMatchSettings>>,signal:AbortSignal)=>Promise<void>){
const nextSettings=()=>nextTeamSettings(side);
let matchProfiles=nextSettings(),matchId:string|undefined,agent:ReturnType<typeof openTheater>|undefined;
let previousClose=Promise.resolve(),retryOpenAfter=0,startup:AbortController|undefined;
sideSession.on('state',()=>{if(stopping||matchId===sideSession.state.session)return;matchId=sideSession.state.session;matchProfiles=matchId?freezeProfiles(matches,matchId,nextSettings()):nextSettings();const old=agent;agent=undefined;
  startup?.abort();retryOpenAfter=0;
  if(old)previousClose=previousClose.then(()=>old).then(x=>x.close()).catch(()=>{});});
sideSession.on('play_mode',()=>{startup?.abort();retryOpenAfter=0;});
function startAgent(automatic:boolean){
  if(arena)return;
  const session=matchId,snapshot=sideSession.snapshot,epoch=sideSession.playEpoch;
  if(stopping||!captureEnabled||!sideSession.playEnabled||!session||!snapshot)return;
  if(automatic&&(agent||snapshot.simulation_rate<=0||sideSession.compressionHeld||Date.now()<retryOpenAfter))return;
  if(agent)return agent;
  const selected=matchProfiles,closing=previousClose,link=snapshot.session_id;
  const auth=new AbortController();startup=auth;
  const current=()=>!stopping&&sideSession.state.session===session&&sideSession.snapshot?.session_id===link&&sideSession.playEnabled&&sideSession.playEpoch===epoch&&
    (!automatic||sideSession.snapshot!.simulation_rate>0&&!sideSession.compressionHeld);
  const opening=(async()=>{
    try{
      await closing; // A quick reattach can reopen the same match database.
      if(!current())throw Error('Commander mode or match changed');
      if(!selected)throw new CommanderConfigError('Connect a provider and choose a profile before starting the mission.');
      await checkTeam(models,selected,side,auth.signal);
      if(!current())throw Error('Commander mode or match changed');
      if(prepareOpening){
        await prepareOpening(session,selected,auth.signal);
        if(!current())throw Error('Commander mode or match changed');
      }
    }finally{if(startup===auth)startup=undefined;}
    return openTheater(sideSession,data,models,selected,session);
  })();agent=opening;
  void opening.catch(e=>{if(agent!==opening)return;agent=undefined;
    if(current()){retryOpenAfter=Date.now()+15000;sideSession.reportChat({event:'agent_failure',text:e instanceof CommanderConfigError?e.message:'Commander could not start; check the provider and model in Commanders.',session,thread:'Theater',simulation_s:sideSession.snapshot?.simulation_s??0});}});
  return opening;
}
// First eligible observation starts the commander even with no browser, including after a late enable.
sideSession.on('snapshot',()=>{startAgent(true);});
return {startAgent,get current(){return matchId?matchProfiles:undefined;},get matchId(){return matchId;},get agent(){return agent;},drained(){return previousClose;},close(){startup?.abort();const old=agent;agent=undefined;previousClose=previousClose.then(()=>old).then(x=>x?.close()).catch(()=>{});return previousClose;}};
}
const playerCommander=commanderFor(live,'player'),opponentCommander=commanderFor(opposing,'opponent',prepareOpposingOpening);
type TheaterPrompt=MessageOptions & {session:string|undefined;text:string;request_id?:string};
async function sendTheaterPrompt(side:LiveSession,runtime:typeof playerCommander,prompt:TheaterPrompt,linkCurrent=()=>true){
  if(!captureEnabled)return {status:409 as const,reason:'Enable Commander in Sea Power first.'};
  if(!side.playEnabled)return {status:409 as const,reason:'AI Commander is off'};
  if(!runtime.matchId||prompt.session!==runtime.matchId||!side.snapshot)return {status:409 as const,reason:'Match changed or not live'};
  const epoch=side.playEpoch,opening=runtime.startAgent(false);
  const current=()=>!stopping&&captureEnabled&&side.playEnabled&&side.playEpoch===epoch&&prompt.session===runtime.matchId&&linkCurrent();
  const changed={status:409 as const,reason:'AI Commander mode or match changed'};
  try{
    const commander=await opening;
    if(!commander||opening!==runtime.agent||!current())return changed;
    const receipt=await commander.send(prompt.text,prompt.request_id??crypto.randomUUID(),{mode:prompt.mode,replaces_submission:prompt.replaces_submission});
    return {status:202 as const,receipt};
  }catch(e){
    if(!current())return changed;
    if(e instanceof ReplacementError)return {status:409 as const,reason:e.message,replacement:e.status};
    if(e instanceof CommanderConfigError)return {status:409 as const,reason:e.message};
    return {status:503 as const,reason:'Theater unavailable'};
  }
}
live.onCommanderPrompt=async(text,request_id,current)=>{
  const result=await sendTheaterPrompt(live,playerCommander,{session:live.state.session,text,request_id},current);
  if(result.status===202){
    if(result.receipt.placement==='placed'||result.receipt.placement==='queued')return;
    return {reason:'Message was not delivered. Send again if still needed.',new_request:true};
  }
  return {reason:result.reason,...(result.replacement==='not_pending'||result.replacement==='request_id_conflict'?{new_request:true}:{})};
};
opposing.on('recordings',()=>live.emit('recordings'));
function displayLosses(side:LiveSession){
  const history=new SnapshotLossHistory();let session:string|undefined;
  // Keep the side's map evidence even when no browser is listening.
  side.on('snapshot',snapshot=>{
    if(side.state.session!==session){session=side.state.session;history.clear();}
    history.observe(snapshot);
  });
  return history;
}
const playerLosses=displayLosses(live),opponentLosses=displayLosses(opposing);
function snapshotEncoder(side:LiveSession,losses:SnapshotLossHistory,prefix=''){
  let lastSnapshot:Row|undefined,lastState:LiveState|undefined,lastLosses=0,lastText='';
  return ()=>{
    const snapshot=side.snapshot;if(!snapshot)return;
    if(snapshot!==lastSnapshot||side.state!==lastState||losses.losses.length!==lastLosses){
      lastSnapshot=snapshot;lastState=side.state;lastLosses=losses.losses.length;
      const displaySnapshot=trimSnapshotForDisk(snapshot,snapshot.battlefield_events??[],true);
      // Static briefing/description are delivered by the `state` event; avoid resending them at 1 Hz.
      const {briefing:_b,description:_d,...lightState}=side.state;
      lastText=`event: ${prefix}snapshot\ndata: ${JSON.stringify({state:lightState,snapshot:displaySnapshot,motions:estimatedContactMotions(side.contactHistory.motion,snapshot),losses:losses.losses})}\n\n`;
    }
    return lastText;
  };
}
const playerSnapshotText=snapshotEncoder(live,playerLosses),opponentSnapshotText=snapshotEncoder(opposing,opponentLosses,'opponent_');
type Preference='enabled'|'opponent'|'master'|'autoExitOnCompletion'|'saveSnapshots'|'startAllUnits'|'exclusiveFullscreen';
function savePreference(key:Preference,enabled:boolean,brief=''){
  const ids=[live.state.session,opposing.state.session];
  const save=playWrites.then(async()=>{
    if(key==='opponent'&&!opposing.acceptsOpponent(enabled,brief))throw new CommanderConfigError('An attached mission keeps its opening orders (up to 4,000 characters).');
    const prefs={enabled:preferPlayer,opponent:preferOpponent,master:captureEnabled,autoExitOnCompletion:live.autoExitOnCompletion,saveSnapshots,startAllUnits:live.startAllUnits,...(workshop?{}:{exclusiveFullscreen}),[key]:enabled};
    await mkdir(data,{recursive:true,mode:0o700});const tmp=playPath+'.'+crypto.randomUUID();
    await writeFile(tmp,JSON.stringify(prefs),{mode:0o600});await rename(tmp,playPath);
    if(key==='autoExitOnCompletion')live.autoExitOnCompletion=enabled;
    else if(key==='startAllUnits')live.startAllUnits=enabled;
    else if(key==='exclusiveFullscreen'){exclusiveFullscreen=enabled;live.emit('exclusive_fullscreen');}
    else if(key==='saveSnapshots'){
      saveSnapshots=enabled;for(const id of ids)if(id)retention.set(id,enabled);
      live.emit('save_snapshots');
    }else if(key==='master')captureEnabled=enabled;
    else if(key==='opponent'){preferOpponent=enabled;opposing.configureOpponent(enabled,brief);}
    else {preferPlayer=enabled;live.playEnabled=enabled;}
    return key==='enabled'?playMode():{enabled};
  });playWrites=save.then(()=>{},()=>{});return save;
}

// Both native menus use the same state and request handlers. Workshop uses its
// child-process pipes; the development game authenticates to its external host.
let nativeReady=false,lastNativeState='';
let nativeWrites=Promise.resolve();
function nativeState(error?:string){
  if(!nativeReady||stopping)return;
  const addr=listener.address();if(!addr||typeof addr==='string')return;
  const lib=library.value;
  const modelName=({provider,model}:{provider:string;model:string})=>models.getModel(provider,model)?.name??model;
  const active=(current:typeof playerCommander.current)=>current?{model:modelName(current.theater)}:undefined;
  const text=JSON.stringify({port:addr.port,master:captureEnabled,player:live.playEnabled,opponent:opposing.playEnabled,
    startAllUnits:live.startAllUnits,
    current:{player:active(playerCommander.current),opponent:active(opponentCommander.current)},
    cinematic:cinema.prefs.enabled,cinematicScope:cinema.prefs.scope,snapshots:saveSnapshots,revision:lib.revision,assigned:lib.assigned,
    profiles:lib.profiles.map(({id,name,settings})=>({id,name,model:modelName(settings.theater)})),
    providerConnected:catalogState.some(p=>p.configured),readiness:{player:sideReadiness('player'),opponent:sideReadiness('opponent')},error});
  if(text!==lastNativeState){lastNativeState=text;if(workshop)process.stdout.write(text+'\n');}
}
let catalogState:ProviderChoice[]=[];
function sideReadiness(side:CommanderSide){
  const runtime=side==='player'?playerCommander:opponentCommander;
  return readiness(runtime.matchId?runtime.current:nextTeamSettings(side),catalogState);
}
let nativeMission='',nativeMissionLoaded=false;
function prepareMission(path:string){
  if(nativeMission&&nativeMission!==path)opposing.clearPendingOpening();
  nativeMission=path;
}
function preferredReady(side:CommanderSide){
  if(arena)return true;
  return (side==='player'?preferPlayer:preferOpponent)&&readiness(nextTeamSettings(side),catalogState)==='ready';
}
if(nativeMenu)opposing.nextOpponentEnabled=()=>preferredReady('opponent');
function restoreTeams(){
  if(!nativeMenu)return;
  live.playEnabled=preferredReady('player');
  opposing.restoreOpponentPreference(preferredReady('opponent'));
}
function restoreTeamsBeforeMission(){
  if(!nativeMissionLoaded&&!playerCommander.matchId&&!opponentCommander.matchId)restoreTeams();
}
async function validateWorkshopTeam(side:CommanderSide){
  if(!nativeMenu)return;
  const runtime=side==='player'?playerCommander:opponentCommander;
  const match=runtime.matchId;
  const team=match?runtime.current:nextTeamSettings(side);
  if(!team)throw new CommanderConfigError('Choose a profile before starting the mission.');
  await checkTeam(models,team,side,AbortSignal.timeout(10_000));
  if(stopping||!captureEnabled||runtime.matchId!==match)throw new CommanderConfigError('Mission changed; review the current Commander settings.');
}
let catalogWrites=Promise.resolve();
function syncBaseSettings(connected:ProviderChoice[],modelId?:string){
  const current=library.value;
  if(!current.profiles.length)return defaultProfileSettings(connected,modelId);
  const existing=assignedProfile(current,'player')?.settings??assignedProfile(current,'opponent')?.settings??current.profiles[0]?.settings;
  if(existing&&readiness(existing,catalogState)==='ready')return existing;
  return defaultProfileSettings(connected)??defaultProfileSettings(catalogState.filter(p=>p.configured))??existing;
}
function refreshSetup(providerId?:string,modelId?:string){
  const task=catalogWrites.then(async()=>{
    catalogState=(await providerCatalog(models,hasSavedCredentials)).map(p=>{
      const endpoint=endpoints.config(p.id),endpointSlots=endpointTotalSlots(models,p.id);
      return {...p,...(endpoint?{endpoint}:{}),...(endpointSlots!==undefined?{endpointSlots}:{})};
    });
    if(library.warning&&!modelId)return;
    const connected=catalogState.filter(p=>p.configured&&(!providerId||p.id===providerId));
    const base=syncBaseSettings(connected,modelId);
    if(base||library.value.profiles.length){
      await library.syncBuiltIns(base);return;
    }
    if(modelId)throw new ProfileError(connected.length?'Choose an available model.':'Connect the provider first.');
  }).then(restoreTeamsBeforeMission);catalogWrites=task.catch(()=>{});return task;
}
await models.refresh({allowNetwork:false});
await refreshSetup();
const providers=providerActions(models,async provider=>{
  if(stopping)return;
  let message:string|undefined;
  if(!await models.checkAuth(provider).catch(()=>undefined))message='Settings saved. Check the provider’s credential requirements to finish connecting.';
  else if(models.getProvider(provider)?.refreshModels){
    await resetCatalog(provider);
    const result=await models.refresh({providers:[provider],signal:AbortSignal.timeout(8000)});
    if(result.aborted||result.errors.size)message='Credentials saved. Use Refresh models to retry loading your account’s model list.';
  }
  await refreshSetup(provider);live.emit('capture_mode');nativeState();
  return message;
},resetCatalog);
async function nativeRequest(line:string){
  if(line.length>4096)throw Error('Settings request too large');
  const v=JSON.parse(line);
  switch(v.action){
    case 'status':await refreshSetup();live.emit('capture_mode');break;
    case 'unload':
      nativeMission='';nativeMissionLoaded=false;live.missionUnloaded();opposing.missionUnloaded();restoreTeams();break;
    case 'selection':
      if(typeof v.path==='string'&&v.path!==nativeMission){nativeMission=v.path;opposing.clearPendingOpening();}
      break;
    case 'mission':
      nativeMissionLoaded=true;
      if(captureEnabled&&typeof v.path==='string')prepareMission(v.path);
      break;
    case 'master':
      if(typeof v.enabled!=='boolean')throw Error('Invalid capture setting');
      if(captureEnabled!==v.enabled){
        if(v.enabled&&typeof v.path==='string'){nativeMissionLoaded=true;prepareMission(v.path);}
        await savePreference('master',v.enabled);live.emit('capture_mode');
        if(captureEnabled){
          restoreTeams();
          live.start();opposing.start();
        }
        else{
          await Promise.all([live.stopCapture(),opposing.stopCapture()]);
          if(nativeAuthorization)live.start(); // Keep the development launcher informed while capture is off.
        }
      }
      break;
    case 'profile':
      await library.change({revision:v.revision,side:v.side,id:v.id});
      restoreTeamsBeforeMission();
      break;
    case 'player':case 'opponent':case 'cinematic':case 'snapshots':case 'startAllUnits':
      if(!captureEnabled||typeof v.enabled!=='boolean')throw Error('Enable Commander in Sea Power first.');
      if(v.enabled&&(v.action==='player'||v.action==='opponent'))await validateWorkshopTeam(v.action);
      if(v.action==='player')await savePreference('enabled',v.enabled);
      if(v.action==='opponent')await savePreference('opponent',v.enabled);
      if(v.action==='cinematic')await cinema.set({enabled:v.enabled});
      if(v.action==='snapshots')await savePreference('saveSnapshots',v.enabled);
      if(v.action==='startAllUnits')await savePreference('startAllUnits',v.enabled);
      break;
    case 'cinematicScope':
      if(!captureEnabled)throw Error('Enable Commander in Sea Power first.');
      if(v.scope!=='player'&&v.scope!=='both')throw Error('Invalid cinematic scope');
      await cinema.set({scope:v.scope});
      break;
    default:throw Error('Unknown Commander setting');
  }
  nativeState();
}
function enqueueNativeRequest(line:string){
  nativeWrites=nativeWrites.then(()=>{if(!stopping)return nativeRequest(line);})
    .catch(e=>nativeState(e instanceof ProfileError||e instanceof CommanderConfigError?e.message:'Could not apply the Commander setting.'));
  return nativeWrites;
}
const listener=createServer(async(req,res)=>{
  try{
    // The isolated game has two private sides. No observer API or web UI
    // should reveal the other side or change the referee's clock mid-duel.
    if(arena){res.writeHead(403).end('Private duel in progress');return;}
    const addr=listener.address(),activePort=typeof addr==='object'&&addr?addr.port:port,host=`127.0.0.1:${activePort}`;
    if(req.headers.host!==host){res.writeHead(403).end();return;}
    const url=new URL(req.url??'/',`http://${host}`);res.setHeader('X-Content-Type-Options','nosniff');
    const side=url.searchParams.get('side')==='opponent'?opposing:live,runtime=side===opposing?opponentCommander:playerCommander;
    const json=(v:unknown)=>{res.setHeader('Content-Type','application/json');res.setHeader('Cache-Control','no-store');res.end(JSON.stringify(v));};
    if(stopping){res.writeHead(503).end('Companion is shutting down');return;}
    if(url.pathname==='/api/native-settings'){
      if(!nativeAuthorization){res.writeHead(404).end();return;}
      const presented=Buffer.from(req.headers.authorization??'');
      if(req.headers.origin||presented.length!==nativeAuthorization.length||!timingSafeEqual(nativeAuthorization,presented)){res.writeHead(403).end();return;}
      if(req.method==='POST'){
        if(!req.headers['content-type']?.startsWith('application/json')){res.writeHead(415).end();return;}
        const chunks:Buffer[]=[];let size=0;
        for await(const chunk of req){size+=chunk.length;if(size>4096){res.writeHead(413).end();return;}chunks.push(chunk);}
        await enqueueNativeRequest(Buffer.concat(chunks).toString());
      }else if(req.method!=='GET'){res.writeHead(405).end();return;}
      res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(lastNativeState);return;
    }
    if(req.method==='POST'&&(url.pathname==='/api/game/launch'||/^\/api\/scenarios\/[^/]+\/launch$/.test(url.pathname))&&(workshop||!await isDevelopmentGame(game))){
      res.writeHead(409).end('Launch missions in Sea Power. Browser launch is available only in the isolated development environment.');return;
    }
    if(!captureEnabled&&['/api/play','/api/cinematic','/api/save-snapshots','/api/start-all-units','/api/game/reconnect','/api/theater/prompt'].includes(url.pathname)&&req.method!=='GET'){
      res.writeHead(409).end('Enable Commander in Sea Power first.');return;
    }
    if(req.method==='GET'&&url.pathname===companionHealthPath){
      res.setHeader('X-Companion-Instance',instance);
      const devId=process.env.SPAI_DEV_INSTANCE;if(devId&&/^[a-f0-9]{64}$/.test(devId))res.setHeader('X-Companion-Dev-Instance',devId);
      json(companionHealth(await hasBridge(game)));return;
    }
    if(req.method==='POST'&&(url.pathname==='/api/companion/restart'||url.pathname==='/api/companion/stop')){
      if(req.headers.origin!==`http://${host}`){res.writeHead(403).end();return;}
      const restart=url.pathname==='/api/companion/restart';
      if(workshop){res.writeHead(409).end('This companion is managed by the running game.');return;}
      if(restart&&(process.platform==='win32'||!process.execve)){res.writeHead(501).end('In-app restart is not available on this platform');return;}
      stopping=true;
      res.once('finish',()=>void shutdown(restart?activePort:undefined));
      res.statusCode=202;res.setHeader('Connection','close');json({instance});return;
    }
    if(req.method==='POST'&&url.pathname==='/api/game/launch'){
      if(req.headers.origin!==`http://${host}`){res.writeHead(403).end();return;}
      const error=await launch.menu(exclusiveFullscreen?{exclusiveFullscreen:true}:undefined);
      if(error){res.writeHead(409,{'Content-Type':'text/plain; charset=utf-8'}).end(error);return;}
      res.writeHead(202).end();return;
    }
    const withOpponent=url.searchParams.get('opponent')==='1';
    if(req.method==='GET'&&url.pathname==='/api/scenarios'){json(await scenarios.list(withOpponent));return;}
    const scenario=/^\/api\/scenarios\/([a-f0-9]{24})(\/launch)?$/.exec(url.pathname);
    if(scenario&&req.method==='GET'&&!scenario[2]){const card=await scenarios.brief(scenario[1],withOpponent);if(!card){res.writeHead(404).end();return;}json(card);return;}
    if(scenario&&req.method==='POST'&&scenario[2]){
      if(req.headers.origin!==`http://${host}`){res.writeHead(403).end();return;}
      const selected=await scenarios.get(scenario[1],withOpponent);
      if(!selected){res.writeHead(404).end('Scenario not found');return;}
      if(stopping){res.writeHead(503).end('Companion is shutting down');return;}
      if(withOpponent&&!captureEnabled){res.writeHead(409).end('Enable Commander in Sea Power before launching with an opposing commander.');return;}
      const error=await launch.start(selected,withOpponent?{channel:opposing,orders:''}:undefined,exclusiveFullscreen?{exclusiveFullscreen:true}:undefined);
      if(error){res.writeHead(409,{'Content-Type':'text/plain; charset=utf-8'}).end(error);return;}
      res.writeHead(202).end();return;
    }
    if(req.method==='POST'&&url.pathname==='/api/game/reconnect'){
      if(req.headers.origin!==`http://${host}`){res.writeHead(403).end();return;}
      res.writeHead(await side.reconnect()?202:409).end();return;
    }
    if(req.method==='GET'&&url.pathname==='/api/catalog'){json(catalog);return;}
    if(req.method==='PUT'&&url.pathname==='/api/cinematic'){
      if(req.headers.origin!==`http://${host}`||!req.headers['content-type']?.startsWith('application/json')){res.writeHead(403).end();return;}
      let body='';for await(const chunk of req){body+=chunk;if(body.length>256){res.writeHead(413).end();return;}}
      let p;try{p=JSON.parse(body);}catch{}if(!validCinema(p)){res.writeHead(400).end('Invalid cinematic preferences');return;}
      await cinema.set(p);json(cinema.display());return;
    }
    if(req.method==='GET' && url.pathname==='/api/briefing-images'){
      // Staged inline briefing images belong to the player's opening briefing; keep them out of the opposing view.
      json({images:side===live?live.briefingImages:[]});return;
    }
    if(req.method==='GET' && url.pathname==='/api/status'){
      const team=runtime.matchId?runtime.current:nextTeamSettings(side===live?'player':'opponent');
      const commanderModels=Object.fromEntries(await Promise.all((team?activeRoles(team):[]).map(async role=>{
        const {provider,model}=resolveProfile(team!,role);return [role,{provider,model,configured:!!await models.checkAuth(provider)}];
      })));
      json({...side.state,liveBridge:!!side.profile,commanderModels,snapshotSequence:side.snapshot?.snapshot_sequence});return;
    }
    if(req.method==='GET' && url.pathname==='/api/events'){
       res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store','Connection':'keep-alive'});
       const {send,sendRaw,finishBootstrap}=browserEvents(res);
       const master=()=>send('capture_mode',{enabled:captureEnabled,workshop,hasProfile:library.value.profiles.length>0});
       live.on('capture_mode',master);res.on('close',()=>live.off('capture_mode',master));master();
       const launchDisplay=()=>send('exclusive_fullscreen',{enabled:exclusiveFullscreen});
       if(url.searchParams.get('view')==='library'){
         // Keep the header and library current without serializing live pictures or chat.
        const state=()=>send('state',live.state),other=()=>send('opponent_state',opposing.state);
        const recordings=()=>send('recordings',null),autoExit=()=>send('auto_exit',{enabled:live.autoExitOnCompletion});
        live.on('state',state);opposing.on('state',other);live.on('recordings',recordings);live.on('auto_exit',autoExit);
        if(!workshop)live.on('exclusive_fullscreen',launchDisplay);
        state();other();autoExit();if(!workshop)launchDisplay();finishBootstrap();
        res.on('close',()=>{live.off('state',state);opposing.off('state',other);live.off('recordings',recordings);live.off('auto_exit',autoExit);if(!workshop)live.off('exclusive_fullscreen',launchDisplay);});return;
      }
      function streamSide(side:LiveSession,encode:()=>string|undefined,prefix=''){
        const state=()=>send(prefix+'state',side.state);const frame=()=>{const text=encode();
          if(text)sendRaw(prefix+'snapshot',text);};
        const chat=(line:ChatLine)=>send(prefix+'chat',line),ownership=()=>send(prefix+'ownership',side.owners);
        const play=()=>send(prefix+'play_mode',playMode(side));
        side.on('chat',chat);side.on('state',state);side.on('snapshot',frame);side.on('ownership',ownership);side.on('play_mode',play);
        res.on('close',()=>{side.off('play_mode',play);side.off('chat',chat);side.off('state',state);side.off('snapshot',frame);side.off('ownership',ownership);});
        play();state();
        return {
          picture(){if(side.snapshot){frame();ownership();}},
          history(){if(side.snapshot)send(prefix+'chat_history',side.chat);},
        };
      }
      const player=streamSide(live,playerSnapshotText),opponent=streamSide(opposing,opponentSnapshotText,'opponent_');
      const film=()=>send('cinematic',cinema.display());cinema.on('display',film);film();
      const autoExit=()=>send('auto_exit',{enabled:live.autoExitOnCompletion});live.on('auto_exit',autoExit);autoExit();
      if(!workshop){live.on('exclusive_fullscreen',launchDisplay);launchDisplay();}
       const snapshots=()=>send('save_snapshots',{enabled:saveSnapshots});live.on('save_snapshots',snapshots);snapshots();
      const recordings=()=>send('recordings',null);live.on('recordings',recordings);
      const scenario=()=>send('scenario_launch',launch.state??null);launch.on('state',scenario);scenario();
      // Make both sides selectable and report their settings before sending bulk data.
      player.picture();opponent.picture();player.history();opponent.history();
      finishBootstrap();
        res.on('close',()=>{launch.off('state',scenario);cinema.off('display',film);live.off('auto_exit',autoExit);if(!workshop)live.off('exclusive_fullscreen',launchDisplay);live.off('save_snapshots',snapshots);live.off('recordings',recordings);});return;
    }
    if(url.pathname==='/api/theater/prompt'&&req.method==='POST'){
      if((req.headers.origin&&req.headers.origin!==`http://${host}`)||!req.headers['content-type']?.startsWith('application/json')){res.writeHead(403).end();return;}
      let raw='';for await(const chunk of req){raw+=chunk;if(raw.length>32768){res.writeHead(413).end();return;}}
      let prompt;try{prompt=JSON.parse(raw);}catch{res.writeHead(400).end();return;}
      if(typeof prompt?.text!=='string'||!prompt.text.trim()){res.writeHead(400).end('Empty prompt');return;}
      if(prompt.request_id!==undefined&&(typeof prompt.request_id!=='string'||!promptRequestId.test(prompt.request_id))){res.writeHead(400).end('Invalid request ID');return;}
      if((prompt.mode!==undefined&&prompt.mode!=='queue'&&prompt.mode!=='steer')||(prompt.replaces_submission!==undefined&&(!Number.isSafeInteger(prompt.replaces_submission)||prompt.replaces_submission<1))){
        res.writeHead(400).end('Invalid message mode or replacement ID');return;
      }
      const result=await sendTheaterPrompt(side,runtime,prompt);
      if(result.status===202){res.statusCode=202;json(result.receipt);}
      else if(result.replacement){res.statusCode=result.status;json({status:result.replacement,reason:result.reason});}
      else res.writeHead(result.status).end(result.reason);
      return;
    }
    const changingAutoExit=url.pathname==='/api/auto-exit';
    const changingSnapshots=url.pathname==='/api/save-snapshots';
    const changingStartAllUnits=url.pathname==='/api/start-all-units';
    const changingExclusiveFullscreen=url.pathname==='/api/exclusive-fullscreen';
    if((url.pathname==='/api/play'||changingAutoExit||changingSnapshots||changingStartAllUnits||changingExclusiveFullscreen)&&req.method==='PUT'){
      const sharedSetting=changingAutoExit||changingSnapshots||changingStartAllUnits||changingExclusiveFullscreen,checkOrigin=sharedSetting||req.headers.origin!==undefined;
      if((checkOrigin&&req.headers.origin!==`http://${host}`)||!req.headers['content-type']?.startsWith('application/json')){res.writeHead(403).end();return;}
      if(changingExclusiveFullscreen&&workshop){res.writeHead(409).end('This option is available only in the development companion.');return;}
      if(sharedSetting&&side===opposing){res.writeHead(400).end(changingStartAllUnits?'This setting applies to the player commander only.':'This setting applies to both sides');return;}
      let raw='';for await(const chunk of req){raw+=chunk;if(raw.length>(side===opposing?24576:128)){res.writeHead(413).end();return;}}
      let value;try{value=JSON.parse(raw);}catch{res.writeHead(400).end();return;}if(typeof value?.enabled!=='boolean'){res.writeHead(400).end();return;}
      if(!sharedSetting&&value.enabled){try{await validateWorkshopTeam(side===opposing?'opponent':'player');}
        catch(e){res.writeHead(409).end(e instanceof CommanderConfigError?e.message:'Could not verify the selected model.');return;}}
      if(side===opposing){
        const brief=typeof value.brief==='string'?value.brief:'';
        if(!opposing.acceptsOpponent(value.enabled,brief)){res.writeHead(400).end('Opposing orders are optional (up to 4,000 characters); an attached mission keeps its opening orders.');return;}
        if(nativeMenu)await savePreference('opponent',value.enabled,brief);else opposing.configureOpponent(value.enabled,brief);
        json(playMode(opposing));return;
      }
      json(await savePreference(changingAutoExit?'autoExitOnCompletion':changingSnapshots?'saveSnapshots':changingStartAllUnits?'startAllUnits':changingExclusiveFullscreen?'exclusiveFullscreen':'enabled',value.enabled));return;
    }
    if(req.method==='GET'&&url.pathname==='/api/matches'){json(await listRecordings(matches,recordingActive));return;}
    const replay=/^\/api\/matches\/([\da-f-]{36})(?:\/(tacview|chat))?$/.exec(url.pathname);
    if(replay&&!captureId.test(replay[1])){res.writeHead(404).end();return;}
    if(req.method==='DELETE'&&replay&&!replay[2]){
      if(req.headers.origin!==`http://${host}`){res.writeHead(403).end();return;}
      const selection={id:replay[1],player:url.searchParams.get('player')??undefined,opponent:url.searchParams.get('opponent')??undefined};
      const deleting=replayDeletes.then(()=>deleteRecording(matches,selection,id=>!stableRecording(id)));
      replayDeletes=deleting.then(()=>{},()=>{});
      const result=await deleting;
      if(result==='active'){res.writeHead(409).end('This match is still recording. Finish the match before deleting it.');return;}
      if(result==='changed'){res.writeHead(409).end('The recorded sides changed. Check the replay entry and try again.');return;}
      res.writeHead(result==='missing'?404:204).end();return;
    }
    if(req.method==='GET'&&replay){
      // An open handle still refers to its old contents if compaction replaces the path during stat().
      const stableAtOpen=!replay[2]&&stableRecording(replay[1]);
      const trace=await open(join(matches,replay[1]+'.jsonl'),'r').catch(()=>undefined);
      if(!trace){res.writeHead(404).end();return;}
      try{
        const info=await trace.stat();if(!info.isFile()){res.writeHead(404).end();return;}
        if(replay[2]==='chat'){
          const after=url.searchParams.get('after');
          if(after===null&&!info.size){res.writeHead(404).end();return;}
          if(after!==null&&(!/^\d+$/.test(after)||!Number.isSafeInteger(Number(after)))){res.writeHead(400).end();return;}
          const abort=new AbortController();res.once('close',()=>abort.abort());
          const {start,end}=after===null?{start:0,end:info.size}:await chatRange(trace,info.size,Number(after));
          if(res.destroyed)return;
          res.setHeader('X-Chat-Start',String(start));res.setHeader('X-Chat-End',String(end));
          res.writeHead(200,{'Content-Type':'application/x-ndjson','Cache-Control':'no-store'});
          if(start===end){res.end();return;}
          await pipeline(recordedChat(trace,end,abort.signal,start),res).catch(()=>res.destroy());return;
        }
        if(replay[2]==='tacview'){
          const source=await recordedTacview(game,matches,replay[1]);
          if(!source){res.writeHead(404).end();return;}
          try{
            if(res.destroyed)return;
            res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Length':source.size,'Cache-Control':'no-store'});
            await pipeline(tacviewBytes(source),res).catch(()=>res.destroy());
          }finally{await source.handle.close();}
          return;
        }
        if(!info.size||res.destroyed){res.writeHead(404).end();return;}
        const stable=stableAtOpen&&stableRecording(replay[1]);
        const tag=`"${info.ino}-${info.size}-${info.ctimeMs}"`;
        if(req.headers['if-match']&&(!stable||req.headers['if-match']!==tag)){res.writeHead(412).end();return;}
        const range=stable&&typeof req.headers.range==='string'?/^bytes=(\d+)-(\d*)$/.exec(req.headers.range.trim()):null;
        if(range){
          const start=Number(range[1]),end=range[2]?Math.min(Number(range[2]),info.size-1):info.size-1;
          if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start>end||start>=info.size){
            res.writeHead(416,{'Content-Range':`bytes */${info.size}`,'Cache-Control':'no-store'}).end();return;
          }
          res.writeHead(206,{'Content-Type':'application/x-ndjson','Accept-Ranges':'bytes','ETag':tag,'Content-Range':`bytes ${start}-${end}/${info.size}`,
            'Content-Length':end-start+1,'Cache-Control':'no-store'});
          await pipeline(trace.createReadStream({start,end,autoClose:false}),res).catch(()=>res.destroy());return;
        }
        res.writeHead(200,{'Content-Type':'application/x-ndjson',...(stable?{'Accept-Ranges':'bytes','ETag':tag}:{}),'Content-Length':info.size,'Cache-Control':'no-store'});
        await pipeline(trace.createReadStream({start:0,end:info.size-1,autoClose:false}),res).catch(()=>res.destroy());return;
      }finally{await trace.close();}
    }
    if(url.pathname==='/api/settings'&&req.method==='GET'){json({playEnabled:live.playEnabled,autoExitOnCompletion:live.autoExitOnCompletion,saveSnapshots,startAllUnits:live.startAllUnits,...(workshop?{}:{exclusiveFullscreen}),canLaunchGame:!workshop&&await isDevelopmentGame(game)});return;}
    if(url.pathname==='/api/commanders'||url.pathname==='/api/providers'){
      const catalog=url.pathname==='/api/providers';
      if(req.method==='GET'){json(catalog?catalogState:{library:library.value,warning:library.warning,current:{player:playerCommander.current,opponent:opponentCommander.current}});return;}
      if(req.method!=='POST'){res.writeHead(405).end();return;}
      if(req.headers.origin!==`http://${host}`||!req.headers['content-type']?.startsWith('application/json')){res.writeHead(403).end();return;}
      // Four role profiles can each include 4,000 UTF-16 code units encoded as JSON escapes.
      const byteLimit=catalog?64*1024:128*1024;
      const chunks:Buffer[]=[];let bytes=0;for await(const chunk of req){bytes+=chunk.length;if(bytes>byteLimit){res.writeHead(413).end();return;}chunks.push(chunk);}
      let input;try{input=JSON.parse(Buffer.concat(chunks).toString());}catch{}if(!input||typeof input!=='object'){res.writeHead(400).end('Expected a JSON object');return;}
      try{
        const revision=library.value.revision;
        if(!catalog){
          if(input.action==='initialize'){
            if(typeof input.provider!=='string'||!input.provider||typeof input.model!=='string'||!input.model)throw new ProfileError('Choose a provider and an available model.');
            await refreshSetup(input.provider,input.model);json(library.value);
          }else {const updated=await library.change(input);restoreTeamsBeforeMission();json(updated);}
        }else if(input.action==='save_endpoint'){
          const result=await endpoints.save(input);await refreshSetup(result.provider);json(result);
        }else if(input.action==='azure_config'){
          json(await azure.config());
        }else if(input.action==='save_azure'){
          const result=await azure.save(input);await refreshSetup(result.provider);json(result);
        }else if(input.action==='clear_provider'){
          const provider=input.provider;
          if(typeof provider!=='string'||!models.getProvider(provider))throw new ProviderError('Choose a configured provider.');
          if(endpoints.config(provider))await endpoints.remove(provider);
          else if(await hasSavedCredentials(provider))await providers.run(input);
          else throw new ProviderError('No saved settings to clear. Host credentials are managed outside Commander.');
          await refreshSetup();json({configured:catalogState.some(p=>p.id===provider&&p.configured)});
        }else{
          const result=await providers.run(input);
          if(input.action==='refresh')await refreshSetup(input.provider);
          json(result);
        }
        if(revision!==library.value.revision)live.emit('capture_mode');nativeState();
      }
      catch(e){if(!(e instanceof ProviderError||e instanceof ProfileError||e instanceof EndpointError||e instanceof AzureSetupError))throw e;res.writeHead(409).end(e.message);}return;
    }
    if(req.method!=='GET'&&req.method!=='HEAD'){res.writeHead(405).end();return;}
    const path=resolve(root,'.'+decodeURIComponent(url.pathname==='/'?'/index.html':url.pathname));
    if(!path.startsWith(resolve(root)+sep)){res.writeHead(404).end();return;}
    let file;try{file=await stat(path);}catch{res.writeHead(404).end();return;}if(!file.isFile()){res.writeHead(404).end();return;}
    const cache=extname(path)==='.html'?'no-cache':url.pathname.startsWith('/assets/')?'public, max-age=31536000, immutable':
      (url.pathname.startsWith('/fonts/')||url.pathname.startsWith('/textures/')||url.pathname.startsWith('/charts/'))?'public, max-age=3600':undefined;
    res.writeHead(200,{'Content-Type':types[extname(path)]??'application/octet-stream','Content-Length':file.size,
      ...(cache?{'Cache-Control':cache}:{})});
    if(req.method==='HEAD'){res.end();return;}const stream=createReadStream(path);stream.on('error',()=>res.destroy());res.on('close',()=>stream.destroy());stream.pipe(res);
  }catch{if(!res.headersSent)res.writeHead(500);res.end('Companion request failed');}
});
listener.on('error',async(e:NodeJS.ErrnoException)=>{
  process.exitCode=1;await desktopError(e.code==='EADDRINUSE'?`Port ${port} is already in use.`:`Companion could not listen: ${e.message}`);
});
listener.listen(port,'127.0.0.1',()=>{
  if(captureEnabled||nativeAuthorization)live.start();
  if(captureEnabled)opposing.start();
  const addr=listener.address(),url=`http://127.0.0.1:${typeof addr==='object'&&addr?.port}/`;
  if(!workshop)console.log(`Sea Power Commander: ${url}`);if(openDesktop)void openBrowser(url);
  if(nativeMenu){
    nativeReady=true;nativeState();
    let lastCinemaEnabled=cinema.prefs.enabled,lastCinemaScope=cinema.prefs.scope;
    const changed=()=>nativeState();
    const cinemaChanged=()=>{if(cinema.prefs.enabled!==lastCinemaEnabled||cinema.prefs.scope!==lastCinemaScope){lastCinemaEnabled=cinema.prefs.enabled;lastCinemaScope=cinema.prefs.scope;nativeState();}};
    live.on('play_mode',changed);opposing.on('play_mode',changed);live.on('state',changed);opposing.on('state',changed);
    live.on('save_snapshots',changed);live.on('start_all_units',changed);cinema.on('display',cinemaChanged);
  }
  if(workshop){
    const input=createInterface({input:process.stdin});
    input.on('line',line=>void enqueueNativeRequest(line));
    input.once('close',()=>{void nativeWrites.then(async()=>{
      if(stopping)return;
      stopping=true;
      await Promise.all([live.drainOnGameExit(),opposing.drainOnGameExit()]);
      await shutdown();
    });});
  }
});
async function shutdown(restartPort?:number){
  if(workshop)process.stdin.destroy();
  await nativeWrites;
  // Closing the wire lets the game's bridge clean up only its own work. Do not stop Sea Power.
  launch.close();const filmSaved=cinema.close(),flushed=live.close(workshop),opponentFlushed=opposing.close(workshop);
  const closed=new Promise<void>(ok=>listener.close(()=>ok()));listener.closeAllConnections();
  providers.close();await Promise.all([filmSaved,flushed,opponentFlushed,closed,playWrites,replayDeletes,...archiveWrites.keys(),catalogWrites,library.flushed(),playerCommander.close(),opponentCommander.close()]);
  if(restartPort!==undefined){
    try{
      // Replace this host on the same port, without --open (the existing tab reloads itself).
       process.execve!(process.execPath,[process.execPath,...process.execArgv,fileURLToPath(import.meta.url),...process.argv.slice(2).filter(arg=>arg!=='--open')],
         {...process.env,...(nativeAuthorization?{SPAI_NATIVE_SETTINGS_KEY:nativeKey}:{}),COMPANION_PORT:String(restartPort)});
    }catch{console.error('Could not restart the companion.');process.exitCode=1;}
  }
}
process.once('SIGTERM',()=>{if(!stopping){stopping=true;void shutdown();}});
