import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

test('companion restart replaces the backend on the same port; stop exits it', {skip:process.platform==='win32'||!process.execve,timeout:10000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-lifecycle-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const script=fileURLToPath(new URL('../host/server.ts',import.meta.url));
  const child=spawn(process.execPath,['--experimental-strip-types',script],{
    env:{...process.env,COMPANION_DATA_DIR:dir,SEA_POWER_GAME_DIR:join(dir,'no-game'),XDG_CONFIG_HOME:dir,COMPANION_PORT:'0'},
    stdio:['ignore','pipe','inherit'],
  });
  const exit=once(child,'exit'),log=createInterface({input:child.stdout});
  async function ready(){
    const [line]=await Promise.race([once(log,'line'),exit.then(()=>{throw Error('Host did not start');})]);
    const match=/^Sea Power Commander: (http:\/\/127\.0\.0\.1:\d+)\/$/.exec(line);assert.ok(match);return match[1];
  }
  try{
    const origin=await ready();
    const health=async()=>{
      const r=await fetch(origin+'/api/health');assert.equal(r.status,200);
      assert.deepEqual(await r.json(),{app:'sea-power-companion',bridgeInstalled:false}); // Steam matches this body exactly.
      const id=r.headers.get('X-Companion-Instance');assert.ok(id);return id;
    };
    const action=(op:string,from=origin)=>fetch(`${origin}/api/companion/${op}`,{method:'POST',headers:{Origin:from}});
    const before=await health();
    const denied=await action('stop','https://unrelated.invalid');assert.equal(denied.status,403);await denied.text();
    const reconnect=(from:string)=>fetch(origin+'/api/game/reconnect',{method:'POST',headers:{Origin:from}});
    assert.equal((await reconnect('https://unrelated.invalid')).status,403);
    assert.equal((await reconnect(origin)).status,409);
    assert.equal(await health(),before);
    const replacement=ready();
    const restarting=await action('restart');assert.equal(restarting.status,202);assert.deepEqual(await restarting.json(),{instance:before});
    assert.equal(await replacement,origin);assert.notEqual(await health(),before);
    const stopping=await action('stop');assert.equal(stopping.status,202);await stopping.json();
    assert.deepEqual(await exit,[0,null]);
  }finally{log.close();if(child.exitCode===null&&child.signalCode===null)child.kill();await exit;}
});
