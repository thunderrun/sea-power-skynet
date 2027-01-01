import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile,appendFile} from 'node:fs/promises';
import {join} from 'node:path';import {tmpdir} from 'node:os';import {randomUUID} from 'node:crypto';
import {matchIdForProfile,freezeProfiles,reconnectTrace,PendingOrders} from '../host/match-files.ts';
import {defaults} from '../shared/settings.ts';

test('a fresh host keeps the verified match profile, marks a lost receipt unknown and appends after a torn trace line',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-recover-'));try{
    const id=randomUUID(),order=randomUUID(),profile={native_settings:[{code:'companion_match_id',known:true,value:id}]};
    assert.equal(matchIdForProfile(profile),id);assert.throws(()=>matchIdForProfile({}),/invalid companion match ID/);
    const settings=structuredClone(defaults);settings.theater.reviewIntervalSeconds=45;settings.fleet.reviewIntervalSeconds=20;
    const first=freezeProfiles(dir,id,settings);assert.deepEqual(first,settings);
    assert.deepEqual(JSON.parse(await readFile(join(dir,id+'.profiles.json'),'utf8')),settings);
    assert.equal(freezeProfiles(dir,'camera-only',undefined),undefined);
    assert.equal(freezeProfiles(dir,'camera-only',settings),undefined);
    const altered=structuredClone(defaults);altered.theater.model=altered.fleet.model;
    assert.deepEqual(freezeProfiles(dir,id,altered),first);
    const legacyId=randomUUID();const legacy={theater:{model:altered.theater.model,effort:'medium',context:'long'},subagents:{model:defaults.fleet.model,effort:'medium',context:'standard'}};
    const legacyPath=join(dir,legacyId+'.profiles.json');await writeFile(legacyPath,JSON.stringify(legacy));
    assert.deepEqual(freezeProfiles(dir,legacyId,settings),altered);
    assert.equal(await readFile(legacyPath,'utf8'),JSON.stringify(legacy));
    const writer=new PendingOrders(dir,id);writer.issue(order,{actor_id:'A',session_id:'old-link'});
    // The game accepted the call, but the original host did not receive a result.
    const recovered=new PendingOrders(dir,matchIdForProfile(profile));
    assert.deepEqual(recovered.uncertain(),[{command_id:order,actor_id:'A',session_id:'old-link',outcome:'unknown_after_disconnect'}]);
    const otherMatch=new PendingOrders(dir,randomUUID());assert.deepEqual(otherMatch.uncertain(),[]);
    const path=join(dir,id+'.jsonl');await writeFile(path,'{"before":1}\n{"broken":');assert.ok(reconnectTrace(path));await appendFile(path,'{"after":2}\n');
    assert.deepEqual((await readFile(path,'utf8')).trimEnd().split('\n'),['{"before":1}','{"broken":','{"after":2}']);
    recovered.settle(order);assert.deepEqual(new PendingOrders(dir,id).uncertain(),[]);
  }finally{await rm(dir,{recursive:true,force:true});}
});
