import {closeSync,existsSync,mkdirSync,openSync,readFileSync,readSync,readdirSync,renameSync,rmdirSync,rmSync,statSync,writeFileSync,writeSync} from 'node:fs';
import {join} from 'node:path';
import {normalizeSavedSettings,type MatchSettings} from '../shared/settings.ts';
import type {Row} from '../shared/replay.ts';

const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
export function matchIdForProfile(profile:Row){
  const key=profile.native_settings?.find((s:Row)=>s.code==='companion_match_id'&&s.known===true)?.value;
  if(typeof key!=='string'||!uuid.test(key))throw Error('invalid companion match ID');
  return key;
}
export function freezeProfiles(dir:string,id:string,defaults:MatchSettings|undefined):MatchSettings|undefined{
  const path=join(dir,id+'.profiles.json');if(existsSync(path)){
    const saved=JSON.parse(readFileSync(path,'utf8'));
    return saved===null?undefined:normalizeSavedSettings(saved);
  }
  const value=defaults?normalizeSavedSettings(defaults):undefined;
  const tmp=path+'.tmp';writeFileSync(tmp,JSON.stringify(value??null),{mode:0o600});renameSync(tmp,path);return structuredClone(value);
}
export function reconnectTrace(path:string){
  // A killed process may leave one partial JSONL record. Preserve it for inspection
  // and start new records on their own lines; no scan of a long match is required.
  if(!existsSync(path)||!statSync(path).size)return false;
  const fd=openSync(path,'a+');try{const byte=Buffer.alloc(1);readSync(fd,byte,0,1,statSync(path).size-1);if(byte[0]!==10)writeSync(fd,'\n');}finally{closeSync(fd);}return true;
}
// Reserve before contacting the provider: even an interruption before Theater opens
// its SQLite file must not start a second paid request on reattach.
export function claimBriefWriter(dir:string,id:string){
  if(existsSync(join(dir,id+'.sqlite')))return false;
  try{writeFileSync(join(dir,id+'.opening'),'',{flag:'wx',mode:0o600});return true;}
  catch(error){if((error as NodeJS.ErrnoException).code==='EEXIST')return false;throw error;}
}
export function saveGeneratedOpening(dir:string,id:string,brief:string){
  const file=join(dir,id+'.opening');
  writeFileSync(file+'.tmp',brief,{mode:0o600});renameSync(file+'.tmp',file);
}
export function savedGeneratedOpening(dir:string,id:string){
  const file=join(dir,id+'.opening');
  try{
    if(statSync(file).size>16_000)return '';
    return readFileSync(file,'utf8').trim();
  }catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')console.warn('Could not read the saved opposing opening.');return '';}
}
/** Small write-ahead record for unacknowledged calls, independent of Pi or replay backpressure. */
export class PendingOrders {
  private readonly dir:string;
  private created=false;
  constructor(dir:string,session:string){this.dir=join(dir,session+'.pending');}
  issue(id:string,data:Row){
    if(!uuid.test(id))throw Error('Invalid local order ID');
    if(!this.created){mkdirSync(this.dir,{recursive:true,mode:0o700});this.created=true;}
    const tmp=join(this.dir,id+'.tmp');writeFileSync(tmp,JSON.stringify(data),{mode:0o600});renameSync(tmp,join(this.dir,id));
  }
  settle(id:string){if(uuid.test(id))rmSync(join(this.dir,id),{force:true});}
  uncertain(){
    let entries:string[];
    try{entries=readdirSync(this.dir);}
    catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return [];throw e;}
    return entries.filter(id=>uuid.test(id)).map(id=>({command_id:id,...JSON.parse(readFileSync(join(this.dir,id),'utf8')),outcome:'unknown_after_disconnect'}));
  }
  cleanup(){
    try{rmdirSync(this.dir);this.created=false;}catch{/* Keep when non-empty or already absent. */}
  }
}
