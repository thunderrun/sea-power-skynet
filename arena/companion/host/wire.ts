import {createServer,type Socket} from 'node:net';
import {randomBytes,createHmac,timingSafeEqual} from 'node:crypto';
import {promisify} from 'node:util';
import {gunzip} from 'node:zlib';
import type {Row} from '../shared/replay.ts';
import type {CommanderPromptStatus,CommanderReport} from './commander-traffic.ts';

const magic=Buffer.from('SPAI\0\x01','binary');
const decompress=promisify(gunzip),compressedObservation=10;
export const replayMetadataFrame=12;
export const commanderPromptFrame=13;
export const commanderPromptStatusFrame=14;
const incoming=new Set([1,2,4,5,7,compressedObservation,replayMetadataFrame,commanderPromptFrame]);

/** Hold received chunks until the frame is complete; only coalesce its bytes once. */
function fromSocket(socket:Socket){
  const chunks=socket[Symbol.asyncIterator]();
  let rest:Buffer=Buffer.alloc(0);
  return async function read(size:number,allowEof=false):Promise<Buffer|undefined>{
    if(rest.length>=size){const bytes=rest.subarray(0,size);rest=rest.subarray(size);return bytes;}
    const parts:Buffer[]=[];
    let remaining=size;
    while(remaining){
      if(!rest.length){
        const next=await chunks.next();
        if(next.done){if(allowEof&&remaining===size)return;throw Error('Incomplete bridge frame');}
        rest=next.value;
      }
      const length=Math.min(remaining,rest.length);
      parts.push(rest.subarray(0,length));rest=rest.subarray(length);remaining-=length;
    }
    return parts.length===1?parts[0]:Buffer.concat(parts,size);
  };
}

// Partner of SeaPowerAi.Transport.LoopbackClient. The ticket is used once and never logged.
export async function receiveBridge(onFrame:(kind:number,row:Row)=>void,onClose:(reason:string)=>void,onAuthenticated?:()=>void){
  const key=randomBytes(32);let socket:Socket|undefined,closed=false,authenticated=false;
  let markClosed!:()=>void;
  const whenClosed=new Promise<void>(resolve=>{markClosed=resolve;});
  const server=createServer(s=>{
    if(socket){s.destroy();return;}socket=s;const nonce=randomBytes(32);
    const mac=(role:string,peer:Buffer)=>createHmac('sha256',key).update(magic).update(role).update(nonce).update(peer).digest();
    s.setNoDelay(true);s.setTimeout(3000,()=>s.destroy());s.on('error',()=>{});
    const read=fromSocket(s);
    s.write(Buffer.concat([magic,nonce]));
    void (async()=>{
      let reason='disconnected';
      try{
        const proof=await read(64,true);if(!proof||closed)return;
        const peer=proof.subarray(0,32);if(!timingSafeEqual(mac('adapter',peer),proof.subarray(32)))throw Error('authentication failed');
        s.write(mac('service',peer));authenticated=true;s.setTimeout(0);key.fill(0);onAuthenticated?.();
        while(!closed){
          const header=await read(5,true);if(!header)break;
          const length=header.readInt32BE(),kind=header[4];
          if(!incoming.has(kind)||length<2||kind===replayMetadataFrame&&length>1025||kind===commanderPromptFrame&&length>8193)throw Error('invalid bridge frame');
          const body=(await read(length-1))!;
          const json=kind===compressedObservation?await decompress(body):body;
          if(!closed)onFrame(kind===compressedObservation?2:kind,JSON.parse(json.toString('utf8')));
        }
      }catch(error){if(error!==s.errored)reason='invalid bridge message';}
      finally{if(!closed){close();onClose(reason);}}
    })();
  });
  function close(){if(closed)return;closed=true;socket?.destroy();server.close();key.fill(0);markClosed();}
  await new Promise<void>((yes,no)=>{server.once('error',no);server.listen(0,'127.0.0.1',()=>{server.off('error',no);yes();});});
  const addr=server.address();if(!addr||typeof addr==='string')throw Error('bridge listener unavailable');
  function send(kind:3|6|8|9|11|14,row:Row|number){
    if(closed||!authenticated||!socket?.writable)throw Error('Bridge is not connected');
    const body=Buffer.from(JSON.stringify(row));
    if(kind===11&&body.length>8192)return;
    if(kind===commanderPromptStatusFrame&&body.length>1024)throw Error('Commander prompt status too large');
    const header=Buffer.allocUnsafe(5);header.writeInt32BE(1+body.length);header[4]=kind;
    socket.cork();try{socket.write(header);socket.write(body);}finally{socket.uncork();}
  }
  return {port:addr.port,key,close,whenClosed,get authenticated(){return authenticated&&!closed;},sendCommand:(row:Row)=>send(3,row),sendReference:(row:Row)=>send(6,row),
    sendPlayerMode:(commander:boolean,autoExit:boolean,startAllUnits=true)=>send(8,(commander?1:0)|(autoExit?2:0)|(startAllUnits?4:0)),sendCoastalShips:(watch:Row)=>{
      // The final buffered snapshot can finish decoding after the peer sends EOF.
      // A best-effort chart update must not interrupt delivery of the terminal frames.
      if(!closed&&authenticated&&socket?.writable&&!socket.readableEnded)send(9,watch);
    },sendCommanderReport:(report:CommanderReport)=>{
      // Presentation traffic is best effort. Leave space for orders on a slow link.
      if(!socket?.writable||socket.readableEnded||socket.writableLength>=64*1024||!authenticated||closed)return;
      try{send(11,report);}catch{/* The next native observation or command will handle link errors. */}
    },sendCommanderPromptStatus:(status:CommanderPromptStatus)=>{
      // Readiness is sent once per mode epoch, even when a paused link has no more pictures to send.
      if(!socket?.writable||socket.readableEnded||status.request_id!==undefined&&socket.writableLength>=64*1024)return false;
      try{send(commanderPromptStatusFrame,status);return true;}catch{return false;}
    }};
}
