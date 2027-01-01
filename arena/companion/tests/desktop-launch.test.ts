import assert from 'node:assert/strict';
import {execFile,spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdir,mkdtemp,readFile,rename,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {test} from 'node:test';
import {promisify} from 'node:util';
import {bridgeMarker,isDevelopmentGame,launchSeaPower,seaPowerRunning} from '../host/desktop-launch.ts';

test('only the registered private game can receive a development launch', {skip:process.platform!=='linux'},async t=>{
  const root=await mkdtemp(join(tmpdir(),'Commander dev '));
  const before=process.env.SPAI_DEV_ROOT;process.env.SPAI_DEV_ROOT=root;
  t.after(async()=>{if(before===undefined)delete process.env.SPAI_DEV_ROOT;else process.env.SPAI_DEV_ROOT=before;await rm(root,{recursive:true,force:true});});
  const game=join(root,'Sea Power'),marker=join(game,bridgeMarker);
  await mkdir(dirname(marker),{recursive:true});await writeFile(marker,'enabled');
  assert.equal(await isDevelopmentGame(game),false);
  await writeFile(join(root,'commander-development.json'),JSON.stringify({version:1,root}));
  assert.equal(await isDevelopmentGame(game),true);
  const production=join(root,'steamapps/common/Sea Power');
  assert.match((await launchSeaPower(production))!,/isolated/);
  await mkdir(dirname(production),{recursive:true});await rename(game,production);await symlink(production,game);
  assert.equal(await isDevelopmentGame(game),false,'a private game path redirected into Steam cannot launch');
});

test('the source host reserves its slot and browser launch reports prefix initialization failure', {skip:process.platform!=='linux',timeout:8000},async t=>{
  if(await seaPowerRunning()){t.skip('A real game is running');return;}
  const tmp=await mkdtemp(join(tmpdir(),'Commander dispatch ')),root=join(tmp,'dev'),game=join(root,'Sea Power');
  const before=process.env.SPAI_DEV_ROOT;process.env.SPAI_DEV_ROOT=root;
  t.after(async()=>{if(before===undefined)delete process.env.SPAI_DEV_ROOT;else process.env.SPAI_DEV_ROOT=before;await rm(tmp,{recursive:true,force:true});});
  const mod=join(game,'Sea Power_Data/StreamingAssets/SeaPowerCommander');
  for(const path of [mod,dirname(join(game,bridgeMarker)),...['compatdata','cache','data','config'].map(d=>join(root,d))])await mkdir(path,{recursive:true});
  await writeFile(join(game,bridgeMarker),'enabled');await writeFile(join(mod,'.commander-development'),'dev');
  await writeFile(join(root,'commander-development.json'),JSON.stringify({version:1,root,source:join(tmp,'source'),steam:join(tmp,'steam'),runtime:'/bin/false',proton:'/bin/true'}));
  const bin=join(tmp,'bin');await mkdir(bin);
  await writeFile(join(bin,'node'),'#!/bin/sh\necho ready\nread stop\n',{mode:0o700});
  const env={...process.env,PATH:`${bin}:${process.env.PATH}`};
  const host=spawn('python3',['workshop/development.py','host'],{env,stdio:['pipe','pipe','inherit']});
  const exited=once(host,'exit');
  try{
    await once(host.stdout,'data');
    await assert.rejects(promisify(execFile)('python3',['workshop/development.py','game'],{env}),/companion is already in use/);
  }finally{host.stdin.end('stop\n');await exited;}
  assert.match((await launchSeaPower(game))!,/could not initialize the development prefix/);
  await writeFile(join(root,'commander-development.json'),JSON.stringify({version:1,root,source:join(tmp,'source'),steam:join(tmp,'steam'),runtime:'/bin/true',proton:'/bin/true'}));
  assert.equal(await launchSeaPower(game),undefined,'a dispatched process acknowledges the browser request');
});

test('browser launch forwards the exclusive fullscreen override to the development launcher', {skip:process.platform!=='linux',timeout:8000},async t=>{
  if(await seaPowerRunning()){t.skip('A real game is running');return;}
  const tmp=await mkdtemp(join(tmpdir(),'Commander display ')),root=join(tmp,'dev'),game=join(root,'Sea Power');
  const before=process.env.SPAI_DEV_ROOT;process.env.SPAI_DEV_ROOT=root;
  t.after(async()=>{if(before===undefined)delete process.env.SPAI_DEV_ROOT;else process.env.SPAI_DEV_ROOT=before;await rm(tmp,{recursive:true,force:true});});
  const mod=join(game,'Sea Power_Data/StreamingAssets/SeaPowerCommander');
  for(const path of [mod,dirname(join(game,bridgeMarker)),...['compatdata','cache','data','config'].map(d=>join(root,d))])await mkdir(path,{recursive:true});
  await writeFile(join(game,bridgeMarker),'enabled');await writeFile(join(mod,'.commander-development'),'dev');
  const captureArgs=join(tmp,'captured-args.txt'),fakeRuntime=join(tmp,'fake-runtime.sh');
  await writeFile(fakeRuntime,`#!/bin/sh\necho "$@" >> "${captureArgs}"\n`,{mode:0o700});
  await writeFile(join(root,'commander-development.json'),JSON.stringify({version:1,root,source:join(tmp,'source'),steam:join(tmp,'steam'),runtime:fakeRuntime,proton:'/bin/true'}));
  assert.equal(await launchSeaPower(game,undefined,{exclusiveFullscreen:true}),undefined);
  let recorded='';
  for(let i=0;i<80;i++){
    recorded=await readFile(captureArgs,'utf8').catch(()=>'');
    if(recorded.includes('-screen-fullscreen 1'))break;
    await new Promise(r=>setTimeout(r,25));
  }
  assert.match(recorded,/-screen-fullscreen 1 -window-mode exclusive -screen-width 2560 -screen-height 1440/);
});
