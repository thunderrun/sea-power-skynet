// Local referee transport for Skynet's isolated Unity lab. No game HTTP or file
// access is delegated to a side. Only the spectator UI can vary the clock.
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {mkdir,readFile,rename,unlink,writeFile} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {compile} from '@earendil-works/pi-schema';
import type {LiveSession} from './live.ts';
import type {Row} from '../shared/replay.ts';
import {commanderReceipt} from '../shared/feed-display.ts';
import {actToolArgs,playerReport,validateActInput,controlWireTorpedoToolArgs,validateWireTorpedoInput,markContactToolArgs} from './theater.ts';
import {formationMembers,formationToolArgs,validateFormationInput} from './formation.ts';
import {routeCommand,validatePlanInput,waypointToolArgs} from './native-route.ts';
import {flightDeckToolArgs} from './deck.ts';
import {storeObservations} from './native-orders.ts';

export function arenaDirectory(game:string,data:string){
  if(process.env.SKYNET_ARENA!=='1')return;
  const dir=process.env.SEAPOWER_LAB_MAILBOX,id=process.env.SEAPOWER_LAB_RUN_ID;
  if(!dir||!id||!/^[a-f0-9]{32}$/.test(id)||resolve(dir)!==resolve(game,'../runs',id,'mailbox')||
     resolve(data)!==resolve(dirname(dir),'commander')||process.env.SEAPOWER_LAB_BRIDGE==='1'||
     JSON.parse(readFileSync(join(game,'headless-lab.json'),'utf8')).product!=='SeaPwrLab')
    throw Error('Arena requires a dedicated Skynet lab run.');
  return join(dir,'arena');
}

const act=compile(actToolArgs),plan=compile(waypointToolArgs),deck=compile(flightDeckToolArgs);
const formation=compile(formationToolArgs),wire=compile(controlWireTorpedoToolArgs),mark=compile(markContactToolArgs);
function interactiveClock(){
  return process.env.SKYNET_ARENA==='1'&&process.env.SEAPOWER_LAB_SPECTATOR==='1';
}
export async function applyOrder(live:LiveSession,session:string,link:string,order:Row,basis?:number){
  const s=live.snapshot;
  const interactive=interactiveClock();
  if(!s||live.state.session!==session||s.session_id!==link||!live.playEnabled||
     (interactive?(!Number.isFinite(s.simulation_rate)||s.simulation_rate<=0):s.simulation_rate!==1)||
     !live.state.capturedAt||Date.now()-live.state.capturedAt>5000)
    throw Error(interactive?'An active, unpaused link is required.':'The active 1x link is required.');
  // A batch can span several snapshots while earlier receipts are pending.
  if(basis!==undefined&&!currentTime(basis,s.simulation_s))throw Error('Expired order.');
  const actor=order.actor_id,unit=s.own_units.find((u:Row)=>u.actor_id===actor);
  if(!unit||unit.tactical_state?.damage_state==='destroyed')throw Error('Unknown or lost own unit.');
  const name='Theater',id=randomUUID();
  const args={actor_id:actor,action:order.action};
  if(order.tool==='plan'){
    const p={actor_id:actor,legs:order.legs, ...('loop'in order?{loop:order.loop}:{}),
      ...('keep_active_leg'in order?{keep_active_leg:order.keep_active_leg}:{})};
    if(!plan.check(p))throw Error('Invalid route legs.');
    validatePlanInput(p);
    return live.issueMovement(session,actor,name,link,id,routeCommand(s,p,formationMembers(s,actor)));
  }
  if(order.tool==='flight_deck'&&deck.check(args)){
    const a=args.action;
    if(a.op==='launch')return live.launchAircraft(session,actor,a.aircraft_id,a.loadout_id,a.count,name,link,a.hold);
    if(a.op==='authorize_launch')return live.launchPreparedAircraft(session,actor,a.launch_id,name,link);
    if(a.op==='cancel_launch')return live.cancelPendingLaunch(session,actor,a.launch_id,name,link);
    return live.forceRecoverLaunch(session,actor,a.aircraft_actor_id,name,link);
  }
  if(order.tool==='formation'&&formation.check(args)){
    validateFormationInput(args);
    const a=args.action,roster=formationMembers(s,actor);
    if(a.op==='join'||a.op==='merge'){
      const target=formationMembers(s,a.leader_id);
      if(!target)throw Error('No destination formation');
      return live.issueMovement(session,actor,name,link,id,{kind:7,setting_id:a.op==='join'?'join-formation':'merge-formation',
        setting_value:'start',target_actor_id:a.leader_id,formation_roster:roster,target_formation_roster:target});
    }
    if(!roster||a.op==='inspect')throw Error('Use the own formation roster.');
    if(a.op==='change_station')return live.issueMovement(session,actor,name,link,id,{kind:7,setting_id:'formation-station',
      setting_value:'start',formation_roster:roster,formation_station:a.station});
    if(a.op==='reform')return live.issueMovement(session,actor,name,link,id,{kind:7,setting_id:'formation-reform',
      setting_value:'start',formation_roster:roster,formation_pattern:a.pattern,formation_spacing:a.spacing});
    return live.issueMovement(session,actor,name,link,id,{kind:7,formation_roster:roster,
      setting_id:a.op==='set_control_mode'?'formation-mode':a.op==='detach'?'detach-formation':'disband-formation',
      setting_value:'mode' in a?a.mode:'start'});
  }
  if(order.tool==='mark_contact'&&mark.check(order.action))
    return live.markContact(session,actor,order.action.track_id,order.action.affiliation,name,link);
  if(order.tool==='evade'&&['start','stop'].includes(order.state))
    return live.issueMovement(session,actor,name,link,id,{kind:7,setting_id:'evade',setting_value:order.state});
  if(order.tool==='control_wire_torpedo'){
    const control={...order.action,actor_id:actor};
    if(!wire.check(control))throw Error('Invalid wire controls');
    validateWireTorpedoInput(control);
    const active=(s.own_weapons_in_flight??[]).filter((w:Row)=>w.launcher_id===actor&&w.on_wire===true&&(!control.shot_id||w.shot_id===control.shot_id));
    if(active.length!==1)throw Error('Select one active wire by shot_id.');
    const weapon=active[0],idx=control.speed_knots===undefined?undefined:(weapon.wire_speed_options_knots??[]).indexOf(control.speed_knots);
    if(idx===-1)throw Error('Use one of the advertised wire speeds.');
    return live.controlWireTorpedo(session,actor,{shot_id:weapon.shot_id,wire_depth_ft:control.depth_ft,
      wire_speed_index:idx,cut_wire:control.cut_wire},name,link);
  }
  if(order.tool!=='act'||!act.check(args))throw Error('Unknown tool or invalid action fields.');
  validateActInput(args);
  const a=args.action;
  switch(a.op){
    case 'set_unit_speed':return live.setUnitSpeed(session,actor,a.speed_knots,name,link);
    case 'set_vertical_preset':return live.setVerticalPreset(session,actor,unit.kind===2?'set_depth':'set_height',a.preset_id,name,link);
    case 'silent_running':return live.setSilentRunning(session,actor,a.state,name,link);
    case 'set_doctrine':return live.setDoctrine(session,actor,a,name,link);
    case 'set_emcon':return live.setEmcon(session,actor,a.state,name,link);
    case 'set_submarine_mast':return live.setSnorkel(session,actor,a.action,name,link);
    case 'set_sensor_power':return live.setSensorPower(session,actor,a.setting_id,a.state,name,link);
    case 'set_radar_role':return live.setRadarRole(session,actor,a.role,a.state,name,link);
    case 'set_sonar_mode':return live.setSonarMode(session,actor,a.setting_id,a.mode,name,link);
    case 'set_towed_array':return live.setTowedArray(session,actor,a.system_id,a.state,a.search_depth,name,link);
    case 'set_towed_decoy':return live.setTowedDecoy(session,actor,a.system_id,a.state,name,link);
    case 'set_sonobuoy_mode':return live.setSonobuoyMode(session,actor,a.mode,name,link);
    case 'attack_track':case 'engage':case 'deploy_store':return live.issueNativeOrder(session,{...a,actor_id:actor},name,link);
    case 'return_to_base':return live.returnToBase(session,actor,name,link,a.base_actor_id,a.speed);
    case 'cancel_rtb':return live.cancelRtb(session,actor,name,link);
    case 'return_to_station':return live.returnToStation(session,actor,name,link);
    case 'visual_identify':return live.visualIdentify(session,actor,a.track_id,name,link);
    case 'radio_identify':if(live.opposing)throw Error('Radio hail unavailable for opponent');
      return live.radioIdentify(session,actor,a.track_ids,name,link);
    case 'jam':return 'track_id'in a.target?live.jamTrack(session,actor,a.target.track_id,name,link):live.jamPoint(session,actor,a.target,name,link);
    case 'cancel_action':return live.cancelAction(session,actor,a.action,name,link);
    case 'refuel':return live.issueMovement(session,actor,name,link,id,{kind:7,setting_id:'refuel-aircraft',setting_value:'start',target_actor_id:a.tanker_id});
    case 'cease_fire':return live.issueMovement(session,actor,name,link,id,{kind:7,setting_id:'cease-fire',setting_value:'start'});
    case 'formation_cease_fire':{
      const roster=formationMembers(s,actor);if(!roster)throw Error('No formation');
      return live.issueMovement(session,actor,name,link,id,{kind:7,setting_id:'formation-cease-fire',setting_value:'start',formation_roster:roster});
    }
    case 'release_route':case 'release_engagement':{
      const tasks=(unit.owned_tasks??[]).filter((t:Row)=>a.op==='release_route'?t.kind===1:t.kind===5&&(!a.task_id||t.task_id===a.task_id));
      if(tasks.length!==1)throw Error('Select exactly one owned task.');
      return live.issueMovement(session,actor,name,link,id,{kind:3,target_task_id:tasks[0].task_id});
    }
  }
  throw Error('Unsupported action.');
}

// Compact the same side-scoped report the normal Commander uses. Keep native
// estimates and unknowns. Never serialize the raw object graph or a scenario.
export function picture(s:Row,motion?:(c:Row)=>Row|undefined){
  return {...playerReport(s,motion),...storeObservations(s,undefined,16),
    warnings:(s.battlefield_events??[]).slice(-16).map(({kind,actor_id,track_id,simulation_s}:Row)=>({kind,actor_id,track_id,simulation_s}))};
}

function currentTime(basis:number,clock:number){
  // playerReport rounds to tenths. Allow only rounding error into the future.
  return Number.isFinite(basis)&&basis>=0&&clock-basis<=120&&basis-clock<=0.051;
}
export function validBatch(req:Row,side:string,session:string,link:string,clock:number){
  return req.side===side&&req.session===session&&req.link===link&&
    currentTime(req.simulation_s,clock)&&
    Array.isArray(req.orders)&&req.orders.length<=12;
}

// An active Python reader or an indexer can briefly hold the destination
// without FILE_SHARE_DELETE on Windows. Retry only the filesystem operation,
// never the command or the exclusive decision claim.
export async function retrySharing<T>(operation:()=>Promise<T>):Promise<T>{
  for(let attempt=0;;attempt++){
    try{return await operation();}
    catch(error){
      const code=(error as NodeJS.ErrnoException).code;
      if(attempt>=16||!['EPERM','EBUSY','EACCES'].includes(code??''))throw error;
      await delay(Math.min(200,10*(attempt+1)));
    }
  }
}

export async function publish(directory:string,file:string,value:unknown){
  const path=join(directory,file);
  const body=JSON.stringify(value);
  await retrySharing(()=>writeFile(path+'.tmp',body));
  await retrySharing(()=>rename(path+'.tmp',path));
}
export function attachArena(directory:string,player:LiveSession,opponent:LiveSession){
  for(const live of [player,opponent]){
    const side=live.opposing?'opponent':'player';
    const dir=join(directory,side);
    let busy=false,previous=0,seen=0;
    const tick=async()=>{
      if(busy)return;
      busy=true;
      try{
        await mkdir(dir,{recursive:true});
        const s=live.snapshot,session=live.state.session;
        if(!s||!session||!live.playEnabled)return;
        const link=s.session_id;
        const interactive=interactiveClock();
        if(Date.now()-previous>=(interactive&&s.simulation_rate>1?200:950)){
          previous=Date.now();
          await publish(dir,'observation.json',{side,session,link,captured:live.state.capturedAt,
            report:picture(s,c=>live.contactHistory.motion.read(s,c))});
        }
        // Keep an unclaimed batch in place across a pause. Recheck the side,
        // live session and simulation age when the player resumes.
        if(interactive&&s.simulation_rate===0)return;
        const pending=join(dir,'request.json');
        let body:string;
        try{body=await retrySharing(()=>readFile(pending,'utf8'));}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return;throw e;}
        if(body.length>65536)throw Error('Orders too large');
        const req=JSON.parse(body);
        if(!Number.isSafeInteger(req.id)||req.id<=seen)throw Error('Duplicate or invalid decision id');
        // Persist an exclusive claim BEFORE actuation, including across restarts.
        await writeFile(join(dir,'consumed-'+req.id+'.json'),body,{flag:'wx'});
        await retrySharing(()=>unlink(pending));
        seen=req.id;
        const results:Row[]=[];
        if(!validBatch(req,side,session,link,s.simulation_s)){
          results.push({status:'rejected',reason:'Wrong side, expired snapshot or invalid order batch.'});
        }else{
          if(typeof req.note==='string'&&req.note.trim()){
            const text=req.note.trim().slice(0,420);
            live.reportChat({event:'agent_status',text,session,thread:'Theater',simulation_s:s.simulation_s});
            live.reportCommanderTraffic(session,'Theater',text);
          }
          for(const order of req.orders){
            try{
              const receipt=await applyOrder(live,session,link,order,req.simulation_s);
              results.push({actor_id:order.actor_id,op:order.action?.op??order.tool,...commanderReceipt(receipt)});
            }catch(error){results.push({actor_id:order?.actor_id,op:order?.action?.op??order?.tool,
              status:'rejected',reason:(error as Error).message.slice(0,240)});}
          }
        }
        await publish(dir,'reply.json',{id:req.id,session,side,link,results});
      }finally{busy=false;}
    };
    setInterval(()=>void tick().catch(async e=>{
      try{await publish(dir,'error.json',{message:String(e).slice(0,320)});}catch{/* a closed lab owns its own diagnostics */}
    }),200).unref();
  }
}
