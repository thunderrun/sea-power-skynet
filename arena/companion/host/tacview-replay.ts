import {createHash,randomUUID} from 'node:crypto';
import {constants} from 'node:fs';
import {link,lstat,mkdir,open,realpath,rm,writeFile,type FileHandle} from 'node:fs/promises';
import {join} from 'node:path';

export const captureId=/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/;
const nativeName=/^\d{4}-\d{2}-\d{2}_tacview_\d{1,10}\.acmi$/;
const match=(value:unknown,pattern:RegExp):value is string=>typeof value==='string'&&pattern.test(value);
const readRegular=constants.O_RDONLY|(constants.O_NONBLOCK??0)|(constants.O_NOFOLLOW??0);

type RecordedFile={name:string;generation:string;header_sha256:string;file_index:string;volume:string};
export type ReplayMetadata={mission:string;file?:RecordedFile};

function recordedFile(value:unknown):RecordedFile|undefined{
  if(!value||typeof value!=='object')return;
  const {name,generation,header_sha256,file_index,volume}=value as Record<string,unknown>;
  if(match(name,nativeName)&&match(generation,captureId)&&match(header_sha256,/^[a-f0-9]{64}$/)&&
    match(file_index,/^[a-f0-9]{16}$/)&&file_index!=='0000000000000000'&&match(volume,/^[a-f0-9]{8}$/)){
    return {name,generation,header_sha256,file_index,volume};
  }
}

export function replayMetadata(mission:unknown,file:unknown):ReplayMetadata|undefined{
  if(match(mission,captureId))return {mission,file:recordedFile(file)};
}

async function smallFile(path:string,maximum:number){
  try{
    const info=await lstat(path);if(!info.isFile()||info.size>maximum)return;
    const handle=await open(path,readRegular);
    try{
      const buffer=Buffer.alloc(maximum+1),{bytesRead}=await handle.read(buffer,0,buffer.length,0);
      if(bytesRead===info.size)return buffer.toString('utf8',0,bytesRead);
    }finally{await handle.close();}
  }catch{return;}
}

async function writeOnce(path:string,text:string){
  const temp=path+'.'+randomUUID()+'.tmp';
  try{
    await writeFile(temp,text,{flag:'wx',mode:0o600});
    try{await link(temp,path);}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;}
  }finally{await rm(temp,{force:true});}
}

// Store the recording once for the mission; either side may learn about it first.
export async function saveReplayMetadata(dir:string,id:string,value:ReplayMetadata){
  if(value.file){
    const shared=join(dir,'tacview');await mkdir(shared,{recursive:true,mode:0o700});
    await writeOnce(join(shared,value.mission+'.json'),JSON.stringify({version:1,file:value.file}));
  }
  await writeOnce(join(dir,id+'.mission'),value.mission);
}

export async function recordedMission(dir:string,id:string){
  const mission=await smallFile(join(dir,id+'.mission'),36);
  if(match(mission,captureId))return mission;
}

type TacviewSource={handle:FileHandle;size:number;stillCurrent:()=>Promise<boolean>};
export async function recordedTacview(game:string,dir:string,id:string):Promise<TacviewSource|undefined>{
  const mission=await recordedMission(dir,id);if(!mission)return;
  const json=await smallFile(join(dir,'tacview',mission+'.json'),1024);if(!json)return;
  let handle:FileHandle|undefined;
  try{
    const saved=JSON.parse(json),file=saved?.version===1&&recordedFile(saved.file);if(!file)return;
    const logs=join(await realpath(game),'Sea Power_Data','Logs'),markers=join(logs,'.commander-tacview');
    if(await realpath(markers)!==markers)return;
    const path=join(logs,file.name),marker=join(markers,file.name+'.generation');
    const expectedIndex=BigInt('0x'+file.file_index),expectedVolume=BigInt('0x'+file.volume);
    if(!(await lstat(path)).isFile())return;
    const forReplay=await open(path,readRegular);handle=forReplay;
    const info=await forReplay.stat({bigint:true}),size=Number(info.size);
    if(!info.isFile()||!Number.isSafeInteger(size)||info.ino!==expectedIndex||
      // On the Linux source host Proton uses the backing inode with its own volume number.
      process.platform==='win32'&&BigInt.asUintN(32,info.dev)!==expectedVolume)return;
    const stillCurrent=async()=>{
      try{
        const pathInfo=await lstat(path,{bigint:true});
        if(!pathInfo.isFile()||pathInfo.ino!==info.ino||pathInfo.dev!==info.dev||pathInfo.size<info.size)return false;
        const prefix=Buffer.alloc(1024),{bytesRead}=await forReplay.read(prefix,0,prefix.length,0);
        let end=-1;
        for(let i=0;i<5;i++){end=prefix.indexOf(10,end+1);if(end<0||end>=bytesRead)return false;}
        if(end+1>=size||createHash('sha256').update(prefix.subarray(0,end+1)).digest('hex')!==file.header_sha256)return false;
        return await smallFile(marker,36)===file.generation;
      }catch{return false;}
    };
    if(!await stillCurrent())return;
    handle=undefined;return {handle:forReplay,size,stillCurrent};
  }catch{return;}
  finally{await handle?.close();}
}

/** Hold the last bytes until the same handle and generation are rechecked. A
 * native truncate-and-reopen cannot complete an HTTP response for the old file. */
export async function* tacviewBytes(source:TacviewSource){
  let tail:Buffer|undefined,bytes=0;
  for await(const chunk of source.handle.createReadStream({start:0,end:source.size-1,autoClose:false})){
    if(tail)yield tail;
    tail=chunk as Buffer;bytes+=tail.length;
  }
  if(!tail||bytes!==source.size||!await source.stillCurrent())throw Error('Tacview recording changed during read');
  yield tail;
}
