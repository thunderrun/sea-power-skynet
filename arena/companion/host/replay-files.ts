import {open,readdir,rm,rmdir,type FileHandle} from 'node:fs/promises';
import {createWriteStream,lstatSync,renameSync,rmSync,unlinkSync} from 'node:fs';
import {createInterface} from 'node:readline';
import {join} from 'node:path';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import type {Row,SavedRecording} from '../shared/replay.ts';
import {captureId,recordedMission} from './tacview-replay.ts';

type CaptureOpening={id:string;created:number;ended:number;title?:string;opponent:boolean;mission?:string};

export function replayContextFromSnapshot(row:Row,options:{includeBriefing?:boolean;includeObjectives?:boolean}={}):Row{
  const {includeBriefing=true,includeObjectives=true}=options;
  return {
    scene_generation:row.scene_generation,mission_clock:row.mission_clock,
    ...(includeBriefing&&row.mission_briefing!==undefined?{mission_briefing:row.mission_briefing}:{}),
    ...(includeObjectives&&row.player_objectives!==undefined?{player_objectives:row.player_objectives}:{}),
    own_units:(row.own_units??[]).filter((u:Row)=>u.identity?.display_name).map((u:Row)=>({actor_id:u.actor_id,identity:{display_name:u.identity.display_name}})),
    contacts:(row.contacts??[]).filter((c:Row)=>c.classification?.label||c.details?.class_label).map((c:Row)=>({track_id:c.track_id,classification:{label:c.classification?.label??c.details.class_label}})),
  };
}

async function openingRows(fd:FileHandle){
  const buffer=Buffer.alloc(64*1024),{bytesRead}=await fd.read(buffer,0,buffer.length,0);
  const prefix=buffer.toString('utf8',0,bytesRead);
  return prefix.slice(0,prefix.lastIndexOf('\n')).split('\n',7).flatMap(line=>{
    try{const row=JSON.parse(line);return row&&typeof row==='object'?[row as Row]:[];}
    catch{return [];}
  });
}

function recordingStart(first:Row|undefined,birthtime:number,mtime:number):number{
  return (first?.event==='replay_archive'||first?.event==='companion_session')&&Number.isFinite(first.created_ms)&&first.created_ms>0&&first.created_ms<=8.64e15?first.created_ms:birthtime||mtime;
}

/** Index only the beginning of each capture; the full recording may be gigabytes. */
export async function listRecordings(dir:string,isRecording:(id:string)=>boolean=()=>false):Promise<SavedRecording[]>{
  const entries=(await readdir(dir,{withFileTypes:true}).catch(()=>[]))
    .filter(e=>e.isFile()&&e.name.endsWith('.jsonl')&&captureId.test(e.name.slice(0,-6)));
  const captures:CaptureOpening[]=[];
  const concurrency=16;
  let next=0;
  await Promise.all(Array.from({length:Math.min(concurrency,entries.length)},async()=>{
    while(next<entries.length){
      const e=entries[next++];
      const file=join(dir,e.name);
      try{
        const fd=await open(file,'r');
        let info,rows;
        try{info=await fd.stat();if(!info.isFile())continue;rows=await openingRows(fd);}finally{await fd.close();}
        const capture:CaptureOpening={id:e.name.slice(0,-6),created:recordingStart(rows[0],info.birthtimeMs,info.mtimeMs),ended:info.mtimeMs,opponent:false};
        for(const row of rows){
          if(row.event==='companion_session'||row.event==='companion_reattach'){
            capture.opponent=row.control_role==='opponent'||row.title==='Opposing side';
            if(typeof row.title==='string'&&row.title.trim()&&row.title!=='Opposing side')capture.title=row.title.trim().slice(0,200);
          }
          if(row.event==='replay_context'||Number.isFinite(row.snapshot_sequence))break;
        }
        capture.mission=await recordedMission(dir,capture.id);
        captures.push(capture);
      }catch{/* Skip unreadable/vanished trace. */}
    }
  }));
  const players=captures.filter(c=>!c.opponent),opponents=captures.filter(c=>c.opponent);
  const groups=new Map(players.map(c=>[c.id,{id:c.id,created:c.created,ended:c.ended,title:c.title??'Untitled recording',player:c.id} as SavedRecording]));
  const playerMissions=new Map<string,string|undefined>(),opponentMissions=new Map<string,string|undefined>();
  for(const c of captures)if(c.mission){
    const side=c.opponent?opponentMissions:playerMissions;
    side.set(c.mission,side.has(c.mission)?undefined:c.id);
  }
  for(const c of opponents){
    const player=c.mission&&opponentMissions.get(c.mission)===c.id?playerMissions.get(c.mission):undefined;
    const group=player?groups.get(player):undefined;
    if(group){group.opponent=c.id;group.created=Math.min(group.created,c.created);group.ended=Math.max(group.ended??0,c.ended);if(group.title==='Untitled recording'&&c.title)group.title=c.title;}
    else groups.set(c.id,{id:c.id,created:c.created,ended:c.ended,title:c.title??'Untitled recording',opponent:c.id});
  }
  for(const group of groups.values())if((group.player&&isRecording(group.player))||(group.opponent&&isRecording(group.opponent)))delete group.ended;
  return [...groups.values()].sort((a,b)=>b.created-a.created);
}

type RecordingSelection=Pick<SavedRecording,'id'|'player'|'opponent'>;

const privateSidecars=['.sqlite','.sqlite-wal','.sqlite-shm','.profiles.json','.profiles.json.tmp','.opening','.opening.tmp'] as const;

/** Remove transient match runtime artifacts once a mission has permanently unloaded. */
export async function cleanupFinishedMatch(dir:string,id:string){
  if(!captureId.test(id))return;
  for(const suffix of privateSidecars)await rm(join(dir,id+suffix),{force:true}).catch(()=>{});
  await rmdir(join(dir,id+'.pending')).catch(()=>{});
}

function unlinkIfPresent(path:string){
  try{unlinkSync(path);}
  catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
}

export async function deleteRecording(dir:string,selection:RecordingSelection,isActive:(id:string)=>boolean){
  const group=(await listRecordings(dir)).find(r=>r.id===selection.id);
  if(!group)return 'missing';
  if(group.player!==selection.player||group.opponent!==selection.opponent)return 'changed';
  const sides=[group.opponent,group.player].filter((id):id is string=>!!id);
  const missions=new Set<string>();
  for(const side of sides){
    const mission=await recordedMission(dir,side);
    if(mission)missions.add(mission);
  }

  // Keep the live-session check and unlinks in one turn. Remove private sidecars
  // across every side before touching .mission or .jsonl so a partial failure leaves
  // the recording visible and grouped for idempotent retry.
  if(sides.some(isActive))return 'active';
  let firstError:unknown;
  const attempt=(fn:()=>void)=>{try{fn();}catch(e){firstError??=e;}};
  for(const side of sides){
    for(const suffix of privateSidecars)attempt(()=>unlinkIfPresent(join(dir,side+suffix)));
    attempt(()=>rmSync(join(dir,side+'.pending'),{recursive:true,force:true}));
  }
  if(firstError!==undefined)throw firstError;

  // All private sidecars are gone. Remove opponent before player so the group keeps
  // its library ID if removing the player trace fails, and remove .mission before .jsonl
  // so no sidecar outlives its visible trace.
  let removedMission=false;
  try{
    for(const side of sides){
      unlinkIfPresent(join(dir,side+'.mission'));
      removedMission=true;
      unlinkIfPresent(join(dir,side+'.jsonl'));
    }
  }finally{
    if(removedMission&&missions.size){
      const remaining=await readdir(dir,{withFileTypes:true}).catch(()=>[]);
      const referenced=new Set<string>();
      for(const e of remaining)if(e.isFile()&&e.name.endsWith('.mission')){
        const m=await recordedMission(dir,e.name.slice(0,-8));
        if(m)referenced.add(m);
      }
      for(const mission of missions)if(!referenced.has(mission))await rm(join(dir,'tacview',mission+'.json'),{force:true}).catch(()=>{});
    }
  }
  return 'deleted';
}

/** Preserve the original until the transcript is fully written. A reconnect or
 * deletion during the copy must win over the replacement. */
export async function compactRecording(file:string,isRecording:()=>boolean){
  const fd=await open(file,'r');
  const temp=file+'.'+crypto.randomUUID()+'.tmp';
  try{
    const info=await fd.stat(),[opening]=await openingRows(fd);
    if(!info.size)return;
    let signature='',briefingSig='',objectivesSig='',latestTime:number|undefined,contextTime:number|undefined,endTime:number|undefined;
    await pipeline(fd.createReadStream({start:0,end:info.size-1,autoClose:false}),async function*(bytes){
      const lines=createInterface({input:Readable.from(bytes),crlfDelay:Infinity});
      try{
        yield JSON.stringify({event:'replay_archive',created_ms:recordingStart(opening,info.birthtimeMs,info.mtimeMs)})+'\n';
        for await(const line of lines){
          let row:Row|undefined;
          try{row=JSON.parse(line);}catch{/* Preserve any unreadable rows for replay diagnostics. */}
          if(row?.event==='replay_archive'||row?.event==='cinematic_director')continue;
          if(Number.isFinite(row?.snapshot_sequence)&&Array.isArray(row?.own_units)){
            if(Number.isFinite(row.simulation_s)){latestTime=row.simulation_s;endTime=Math.max(endTime??0,row.simulation_s);}
            // Names, briefing and clock support the transcript without keeping a battlefield frame.
            const nextBrief=row.mission_briefing!==undefined?JSON.stringify([row.scene_generation,row.mission_briefing]):'';
            const nextObj=row.player_objectives!==undefined?JSON.stringify([row.scene_generation,row.player_objectives]):'';
            const includeBriefing=!!nextBrief&&nextBrief!==briefingSig;
            const includeObjectives=!!nextObj&&nextObj!==objectivesSig;
            const context=replayContextFromSnapshot(row,{includeBriefing,includeObjectives});
            const next=JSON.stringify(context);
            if(includeBriefing||includeObjectives||next!==signature){
              signature=next;if(includeBriefing)briefingSig=nextBrief;if(includeObjectives)objectivesSig=nextObj;
              contextTime=latestTime;yield JSON.stringify({event:'replay_context',simulation_s:latestTime,...context})+'\n';
            }
          }else{
            if(row?.event==='companion_reattach'||row?.event==='replay_context'){signature='';briefingSig='';objectivesSig='';}
            if((row?.event==='replay_context'||row?.event==='replay_clock')&&Number.isFinite(row.simulation_s)){
              contextTime=latestTime=row.simulation_s;endTime=Math.max(endTime??0,row.simulation_s);
            }
            if(latestTime!==undefined&&latestTime!==contextTime&&![row?.simulation_s,row?.feedback?.simulation_s,row?.context?.battlefield?.simulation_s].some(Number.isFinite)){
              contextTime=latestTime;yield JSON.stringify({event:'replay_clock',simulation_s:latestTime})+'\n';
            }
            yield line+'\n';
          }
        }
        if(endTime!==undefined)yield JSON.stringify({event:'replay_clock',simulation_s:endTime})+'\n';
      }finally{lines.close();}
    },createWriteStream(temp,{flags:'wx',mode:0o600}));
    const output=await open(temp,'r+');
    try{await output.utimes(info.atimeMs/1000,info.mtimeMs/1000);await output.sync();}finally{await output.close();}
    // Windows cannot replace the destination while this reader holds it open.
    // Recheck identity, writer and timestamps after closing, immediately before rename.
    await fd.close();
    const current=lstatSync(file,{throwIfNoEntry:false});
    if(!isRecording()&&current?.ino===info.ino&&current.dev===info.dev&&current.size===info.size&&current.mtimeMs===info.mtimeMs)renameSync(temp,file);
  }finally{await fd.close();await rm(temp,{force:true});}
}

/** Byte cursors cover complete JSONL records; an append in progress belongs to the next read. */
export async function chatRange(fd:FileHandle,size:number,after:number){
  const chunk=Buffer.alloc(8192);let start=after<=size?after:0;
  if(start){const {bytesRead}=await fd.read(chunk,0,1,start-1);if(bytesRead!==1||chunk[0]!==10)start=0;}
  for(let end=size;end>start;){
    const length=Math.min(chunk.length,end-start);end-=length;
    const {bytesRead}=await fd.read(chunk,0,length,end);
    const newline=chunk.subarray(0,bytesRead).lastIndexOf(10);
    if(newline!==-1)return {start,end:end+newline+1};
  }
  return {start,end:start};
}

/** Send just the feed on live catch-up; the observation trace can be gigabytes. */
export async function* recordedChat(file:FileHandle,size:number,signal:AbortSignal,start=0){
  const input=file.createReadStream({start,end:size-1,signal,autoClose:false});
  const lines=createInterface({input,crlfDelay:Infinity});
  try{
    for await(const line of lines)if(line.startsWith('{"event":"agent_')||line.startsWith('{"event":"mission_')||line.startsWith('{"event":"objective_'))yield line+'\n';
  }finally{lines.close();input.destroy();}
}
