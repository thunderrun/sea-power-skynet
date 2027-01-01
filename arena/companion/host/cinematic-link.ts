import {createServer,type Socket} from 'node:net';import {randomBytes,randomUUID} from 'node:crypto';
import {writeFile,rename,rm} from 'node:fs/promises';import {join} from 'node:path';
import type {Row} from '../shared/replay.ts';

/** Independent from the order wire. The game reads this link's capability in the existing private discovery directory. */
export async function cameraLink(dir:string,session:string,changed:(online:boolean)=>void,native:(r:Row)=>void){
  if(!/^link-[a-f0-9]{8}$/.test(session))throw Error('Invalid wire session');
  const key=randomBytes(32).toString('hex'),ticket=join(dir,'cinema-'+session),tmp=ticket+'.'+randomUUID();let peer:Socket|undefined;
  let state:Row|undefined,payload='',closed=false;const clients=new Set<Socket>();
  const send=()=>{if(payload&&peer&&!peer.destroyed){if(peer.writableLength>8192){peer.destroy();return;}peer.write(payload);}};
  const server=createServer(s=>{if(clients.size>=4){s.destroy();return;}clients.add(s);s.setNoDelay(true);s.setTimeout(4000,()=>s.destroy());s.setEncoding('utf8');
    const parts:string[]=[];let authLength=0;
    s.on('error',()=>{});s.on('close',()=>{clients.delete(s);if(s===peer){peer=undefined;if(!closed)changed(false);}});
    s.on('data',(chunk:string)=>{try{let start=0,end:number;
      while((end=chunk.indexOf('\n',start))>=0){
        if(s!==peer&&authLength+end-start>key.length+1)throw Error();
        const tail=chunk.slice(start,end);const line=parts.length?parts.join('')+tail:tail;
        parts.length=0;start=end+1;
        if(s!==peer){if(peer||line!==key&&line!==key+'\r')throw Error();peer=s;s.setTimeout(0);changed(true);send();}
        else{const r=JSON.parse(line);if(state&&r&&typeof r.kind==='string'&&r.epoch===state.epoch)native(r);}}
      if(start<chunk.length){
        if(s!==peer&&(authLength+=chunk.length-start)>key.length+1)throw Error();
        parts.push(chunk.slice(start));
      }
    }catch{s.destroy();}});
  });
  await new Promise<void>((ok,no)=>{server.once('error',no);server.listen(0,'127.0.0.1',()=>{server.off('error',no);ok();});});
  const addr=server.address();if(!addr||typeof addr==='string')throw Error('No cinema listener');
  try{await writeFile(tmp,`${addr.port}\n${key}\n`,{mode:0o600,flag:'wx'});await rename(tmp,ticket);}catch(e){server.close();throw e;}finally{await rm(tmp,{force:true});}
  const timer=setInterval(send,900);timer.unref();
  return {send(next:Row){state=next;payload=JSON.stringify(next)+'\n';send();},close(){closed=true;clearInterval(timer);for(const c of clients)c.destroy();server.close();void rm(ticket,{force:true}).catch(()=>{});}};
}
