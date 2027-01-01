import assert from 'node:assert/strict';
import {createConnection} from 'node:net';
import {createHmac,randomBytes,randomUUID} from 'node:crypto';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';import {once,type EventEmitter} from 'node:events';
import {bridgeRevision,LiveSession,stockHash} from '../host/live.ts';import type {Row} from '../shared/replay.ts';
import {commanderPromptFrame,commanderPromptStatusFrame,replayMetadataFrame} from '../host/wire.ts';

export function wireFrame(kind:number,row:Row){const payload=Buffer.from(JSON.stringify(row)),header=Buffer.alloc(5);header.writeUInt32BE(payload.length+1);header[4]=kind;return Buffer.concat([header,payload]);}
export const fixtureRendezvous=(game:string)=>join(game,'BepInEx/config/SeaPowerCompanion','a'.repeat(32));
export const fixtureReady=(dir:string,ticket:string,reason?:string)=>writeFile(join(dir,'ready'),[ticket,bridgeRevision,...(reason?[reason]:[])].join('\n'));

/** Use the real serialized command boundary; only the native game's queue and observations are authored. */
export async function fixtureBridge(live:LiveSession,game:string,profile:Row={}){
  const dir=fixtureRendezvous(game),ticket='b'.repeat(32);
  await mkdir(dir,{recursive:true});await writeFile(join(dir,'preview'),'briefing\nFixture\n\n');await fixtureReady(dir,ticket);await live.scan();
  return connectFixtureOffer(live,dir,ticket,profile);
}

export async function connectFixtureOffer(live:EventEmitter,dir:string,ticket:string,profile:Row={}){
  const requestPath=join(dir,'request-'+ticket),[port,secret,_,revision]=(await readFile(requestPath,'utf8')).trimEnd().split('\n');
  assert.equal(revision,bridgeRevision);
  const socket=createConnection(Number(port),'127.0.0.1');const iter=socket[Symbol.asyncIterator]();let bytes:Buffer=Buffer.alloc(0);
  async function take(count:number){while(bytes.length<count){const part=await iter.next();assert.equal(part.done,false);bytes=Buffer.concat([bytes,part.value]);}const out=bytes.subarray(0,count);bytes=bytes.subarray(count);return out;}
  const hello=await take(38),peer=randomBytes(32);assert.deepEqual(hello.subarray(0,6),Buffer.from('SPAI\0\x01','binary'));
  const mac=(role:string)=>createHmac('sha256',Buffer.from(secret,'base64')).update(hello.subarray(0,6)).update(role).update(hello.subarray(6)).update(peer).digest();
  socket.write(Buffer.concat([peer,mac('adapter')]));assert.deepEqual(await take(32),mac('service'));
  const overrides:Row[]=profile.native_settings??[];
  const defaults=[{code:'companion_match_id',known:true,value:randomUUID()},{code:'command_max_simulation_rate',known:true,value:'10'}];
  const native_settings=[...defaults.filter(s=>!overrides.some(o=>o.code===s.code)),...overrides];
  socket.write(wireFrame(1,{game_assembly_sha256:stockHash,controlled_side_id:'player',role:1,profile_id:'fixture-profile',...profile,native_settings}));
  const playerModes:number[]=[];
  async function request(kind:number){
    if(kind===8&&playerModes.length)return playerModes.shift();
    for(;;){
      const size=(await take(4)).readUInt32BE(),body=await take(size);
      if(body[0]===8&&kind!==8){playerModes.push(JSON.parse(body.toString('utf8',1)));continue;}
      assert.equal(body[0],kind);return JSON.parse(body.toString('utf8',1));
    }
  }
  const publish=(row:Row)=>socket.write(wireFrame(2,row));
  return {socket,publish,replayMetadata:(row:Row)=>socket.write(wireFrame(replayMetadataFrame,row)),command:()=>request(3),playerMode:()=>request(8),coastalShips:()=>request(9),commanderReport:()=>request(11),referenceRequest:()=>request(6),referenceAnswer:(row:Row)=>socket.write(wireFrame(7,row)),
    commanderPrompt:(row:Row)=>socket.write(wireFrame(commanderPromptFrame,row)),commanderPromptStatus:()=>request(commanderPromptStatusFrame),
    async assertNoMoreCommandsAfterClose(){
      const parts=[bytes];for await(const part of iter)parts.push(part);
      const trailing=Buffer.concat(parts);
      for(let offset=0;offset<trailing.length;offset+=6){
        assert.equal(trailing.readUInt32BE(offset),2);assert.equal(trailing[offset+4],8);assert.match(String.fromCharCode(trailing[offset+5]),/^[0-7]$/);
      }
    },
    async observation(row:Row){const done=once(live,'snapshot');publish(row);await done;},
    async receipt(row:Row){const done=once(live,'receipt');socket.write(wireFrame(4,row));await done;},
    async invalidate(row:Row){const done=once(live,'state');socket.write(wireFrame(5,row));await done;}};
}
