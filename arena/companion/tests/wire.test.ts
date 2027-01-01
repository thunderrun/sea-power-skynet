import test from 'node:test';
import assert from 'node:assert/strict';
import {createConnection} from 'node:net';
import {createHmac,randomBytes} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {receiveBridge} from '../host/wire.ts';
import type {Row} from '../shared/replay.ts';

function header(kind:number,bytes:number){const h=Buffer.alloc(5);h.writeInt32BE(bytes+1);h[4]=kind;return h;}

test('large pictures and formation messages cross the authenticated wire in order',{timeout:5000},async()=>{
  const frames:{kind:number;row:Row}[]=[];
  let disconnected!:(reason:string)=>void;
  const disconnect=new Promise<string>(resolve=>{disconnected=resolve;});
  const wire=await receiveBridge((kind,row)=>{
    frames.push({kind,row});
    if(kind===2&&frames.length===2)wire.sendCoastalShips({actor_ids:[]});
  },disconnected);
  const key=Buffer.from(wire.key),peer=createConnection(wire.port,'127.0.0.1');
  const input=peer[Symbol.asyncIterator]();let unread=Buffer.alloc(0);
  async function take(size:number){
    while(unread.length<size){const next=await input.next();assert.equal(next.done,false);unread=Buffer.concat([unread,next.value]);}
    const bytes=unread.subarray(0,size);unread=unread.subarray(size);return bytes;
  }
  const request=async(kind:number)=>{const head=await take(5);assert.equal(head[4],kind);return JSON.parse((await take(head.readInt32BE()-1)).toString());};
  try{
    const hello=await take(38),nonce=randomBytes(32);
    const proof=(role:string)=>createHmac('sha256',key).update(hello.subarray(0,6)).update(role).update(hello.subarray(6)).update(nonce).digest();
    peer.write(Buffer.concat([nonce,proof('adapter')]));assert.deepEqual(await take(32),proof('service'));

    const actors=Array.from({length:2500},(_,i)=>`actor-${i+1000}`);
    assert.ok(Buffer.byteLength(JSON.stringify(actors))>16384);
    wire.sendCommand({formation_roster:actors});assert.deepEqual(await request(3),{formation_roster:actors});
    wire.sendCoastalShips({actor_ids:actors});assert.deepEqual(await request(9),{actor_ids:actors});

    const picture={own_units:actors.map(actor_id=>({actor_id,identity:{display_name:'Flight member'},
      platform_controls:{settings:Array.from({length:12},(_,i)=>({setting_id:`sensor-${i}`,value:'on'}))}})),contacts:[]};
    const json=Buffer.from(JSON.stringify(picture)),compressed=gzipSync(json);
    const receipt={formation_route_effects:actors.map(actor_id=>({actor_id,removed_waypoints:1}))};
    const receiptJson=Buffer.from(JSON.stringify(receipt)),end=Buffer.from('{"reason_code":"scene_changed"}');
    assert.ok(json.length>1048576&&receiptJson.length>16384);
    peer.write(header(2,json.length));peer.write(json);
    peer.end(Buffer.concat([header(10,compressed.length),compressed,header(4,receiptJson.length),receiptJson,header(5,end.length),end]));
    assert.equal(await disconnect,'disconnected');
    assert.deepEqual(frames,[{kind:2,row:picture},{kind:2,row:picture},{kind:4,row:receipt},{kind:5,row:{reason_code:'scene_changed'}}]);
  }finally{peer.destroy();wire.close();}
});
