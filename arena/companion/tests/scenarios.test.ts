import assert from 'node:assert/strict';import {test} from 'node:test';import {EventEmitter} from 'node:events';import {chmod,mkdir,mkdtemp,readFile,rm,symlink,writeFile} from 'node:fs/promises';import {tmpdir} from 'node:os';import {dirname,join} from 'node:path';
import {legacyOpponent,ScenarioCatalog} from '../host/scenarios.ts';import {ScenarioLauncher} from '../host/scenario-launch.ts';import type {LiveSession} from '../host/live.ts';import {bridgeMarker} from '../host/desktop-launch.ts';

test('stock catalog reads opening assets, excludes hidden/non-game entries and never returns private or future text',async t=>{
  const game=await mkdtemp(join(tmpdir(),'stock-catalog-'));t.after(()=>rm(game,{recursive:true,force:true}));
  const root=join(game,'Sea Power_Data/StreamingAssets/original/missions'),dir=join(root,'Intro');await mkdir(dir,{recursive:true});
  const add=async(path:string,data:string)=>{const f=join(root,path);await mkdir(dirname(f),{recursive:true});await writeFile(f,data);return f;};
  const content='[Mission]\nPlayerTaskforce=Taskforce2\n[Language_en]\nName=Visible scenario\nDescription=Opening summary\nTaskforce1StartMessage=Title|Hidden opening|Start\nTaskforce2StartMessage=Title|My side opening|Start\nTaskforce2LaterMessage=Future information\n';
  await add('Intro/_info.ini','[Language_en]\nName=Intro Scenarios\n[Language_en]\nName=Duplicate\n');
  await add('Intro/A.ini',content);await add('Intro/B.ini',content.replace('Visible scenario','Briefing with XML'));
  await add('Intro/B_briefing/BriefingText_en.xml','<StackPanel><TextBlock Text="Beginning &amp; setup"/><TextBlock><Run Text="Go ahead"/></TextBlock></StackPanel>');
  await add('Hidden/_info.ini','[General]\nHidden=True\n');await add('Hidden/Mission.ini',content);await add('Video Tutorials/Video.ini',content);
  await add('Intro/Not a scenario.ini','[Language_en]\nName=Not a scenario\n');await symlink(await add('Hidden/Other.ini',content),join(dir,'Link.ini'));
  const catalog=new ScenarioCatalog(game),list=await catalog.list();assert.equal(list.length,2);const a=list.find(v=>v.title==='Visible scenario')!,b=list.find(v=>v.title==='Briefing with XML')!;
  assert.deepEqual(Object.keys(a),['id','title','group','description']);assert.equal(a.group,'Intro Scenarios');assert.equal((await catalog.brief(a.id))?.briefing,'My side opening');
  assert.equal((await catalog.brief(b.id))?.briefing,'Beginning & setup\n\nGo ahead');assert.equal(await catalog.get('../Intro/A.ini'),undefined);
});

test('opponent picker exposes the legacy mission only in opposing mode and refreshes after removal',async t=>{
  const game=await mkdtemp(join(tmpdir(),'stock-opponents-'));t.after(()=>rm(game,{recursive:true,force:true}));
  const root=join(game,'Sea Power_Data/StreamingAssets/original');
  const write=async(path:string,text:string)=>{const file=join(root,path);await mkdir(dirname(file),{recursive:true});await writeFile(file,text);};
  const mission=(name:string)=>`[Mission]\nPlayerTaskforce=Taskforce1\nEnemyTaskforce=Taskforce2\n[Language_en]\nName=${name}\n`;
  const ordinary='missions/Other/Ready.ini',hidden='missions/Legacy/Unlisted.ini';
  const catalog=new ScenarioCatalog(game);
  await Promise.all([write(ordinary,mission('Ready')),write(legacyOpponent,mission('Legacy fixture')),
    write(hidden,mission('Other legacy fixture')),write('missions/Legacy/_info.ini','[General]\nHidden=True\n')]);
  const stock=await catalog.list(),opponent=await catalog.list(true);
  assert.deepEqual(stock.map(x=>x.title),['Ready']);
  assert.deepEqual(opponent.map(x=>x.title).sort(),['Legacy fixture','Ready']);
  const legacy=opponent.find(x=>x.title==='Legacy fixture')!;
  assert.equal(await catalog.get(legacy.id),undefined);assert.equal((await catalog.get(legacy.id,true))?.title,'Legacy fixture');
  await write(legacyOpponent,mission('New title'));assert.equal((await catalog.get(legacy.id,true))?.title,'New title');
  await rm(join(root,legacyOpponent));assert.equal(await catalog.get(legacy.id,true),undefined);
});

test('launch hands Steam an opaque token, keeps the ticket private and waits for the matching live scenario', {skip:process.platform!=='linux'},async t=>{
  const game=await mkdtemp(join(tmpdir(),'scenario-launch-'));t.after(()=>rm(game,{recursive:true,force:true}));const root=dirname(join(game,bridgeMarker));
  await mkdir(root,{recursive:true,mode:0o700});await chmod(root,0o700);await writeFile(join(game,bridgeMarker),'companion discovery v1\n');
  const live=Object.assign(new EventEmitter(),{state:{} as Record<string,unknown>,snapshot:undefined});let token='';let ticket='';const seenOptions:unknown[]=[];
  const launcher=new ScenarioLauncher(game,live as unknown as LiveSession,async(g,id,options)=>{
    assert.equal(g,game);seenOptions.push(options);
    if(id===undefined)return undefined;
    assert.match(id,/^[a-f0-9]{32}$/);token=id;ticket=join(root,'scenario-'+token);
    const [expires,path,title,description]=(await readFile(ticket,'utf8')).split('\n').map(decodeURIComponent);assert.ok(+expires>Date.now());
    assert.equal(path,"missions/NATO/Commander’s choice.ini");assert.equal(title,'Selected scenario');assert.equal(description,'Opening only');return undefined;
  },async()=>false);t.after(()=>launcher.close());
  assert.equal(await launcher.menu({exclusiveFullscreen:true}),undefined);
  assert.deepEqual(seenOptions,[{exclusiveFullscreen:true}]);
  const s={relative:"missions/NATO/Commander’s choice.ini",title:'Selected scenario',description:'Opening only'};
  assert.equal(await launcher.start(s,undefined,{exclusiveFullscreen:true}),undefined);assert.equal(launcher.state?.phase,'starting');assert.match((await launcher.start(s))!,/already pending/);
  assert.deepEqual(seenOptions,[{exclusiveFullscreen:true},{exclusiveFullscreen:true}]);
  live.state={scenarioToken:'different',session:'wrong'};live.emit('state');assert.equal(launcher.state?.phase,'starting');
  live.state={scenarioToken:token,scenarioStage:'loading'};live.emit('state');assert.equal(launcher.state?.phase,'loading');
  live.state={scenarioToken:token,scenarioStage:'started',session:'correct'};live.emit('state');assert.equal(launcher.state,undefined);assert.equal(launcher.active,false);
  assert.equal(await launcher.start(s),undefined);
  live.state={scenarioToken:token,scenarioStage:'briefing-ready'};live.emit('state');assert.equal(launcher.active,false,'a human can stay on the loaded briefing past the launch watchdog');
});

test('opponent launches arm the exact scenario before Steam and cancel the arm only on failure', {skip:process.platform!=='linux'},async t=>{
  const game=await mkdtemp(join(tmpdir(),'scenario-opponent-launch-'));t.after(()=>rm(game,{recursive:true,force:true}));
  const root=dirname(join(game,bridgeMarker));await mkdir(root,{recursive:true});await chmod(root,0o700);await writeFile(join(game,bridgeMarker),'companion discovery v1\n');
  const live=Object.assign(new EventEmitter(),{state:{} as Record<string,unknown>,snapshot:undefined});
  let token='',armed='',fail=false;const cancelled:string[]=[];
  const failure='Could not start Steam. Check that the steam command is available.' as const;
  const orders='Private opposing orders.',s={relative:'missions/NATO/Fixture.ini',title:'Fixture',description:'Public card'};
  const channel={armOpponentLaunch(id:string,brief:string){assert.equal(brief,orders);armed=id;return true;},cancelOpponentLaunch(id:string){cancelled.push(id);}};
  const launcher=new ScenarioLauncher(game,live as unknown as LiveSession,async(g,id)=>{
    assert.equal(g,game);assert.equal(id,armed);token=id!;
    const ticket=(await readFile(join(root,'scenario-'+token),'utf8')).split('\n').map(decodeURIComponent);
    assert.deepEqual(ticket.slice(1),[s.relative,s.title,s.description,'opponent']);return fail?failure:undefined;
  },async()=>false);t.after(()=>launcher.close());
  assert.equal(await launcher.start(s,{channel,orders}),undefined);
  live.state={scenarioToken:token,session:'fixture',scenarioStage:'started'};live.emit('state');
  assert.deepEqual(cancelled,[],'successful player attachment must not remove the opponent’s arm');
  fail=true;assert.equal(await launcher.start(s,{channel,orders}),failure);assert.deepEqual(cancelled,[token]);
});

test('catalog includes user missions with briefings and rejects symlinks',async t=>{
  const game=await mkdtemp(join(tmpdir(),'user-catalog-'));t.after(()=>rm(game,{recursive:true,force:true}));
  const stock=join(game,'Sea Power_Data/StreamingAssets/original/missions/NATO');
  const user=join(game,'Sea Power_Data/StreamingAssets/user/missions');
  const write=async(path:string,data:string)=>{await mkdir(dirname(path),{recursive:true});await writeFile(path,data);return path;};
  const content=(name:string)=>`[Mission]\nPlayerTaskforce=Taskforce1\nEnemyTaskforce=Taskforce2\n[Language_en]\nName=${name}\nDescription=${name} summary\nTaskforce1StartMessage=Title|${name} opening|Start\nTaskforce2StartMessage=Title|Hidden enemy orders|Start\n`;
  await write(join(stock,'Stock.ini'),content('Stock mission'));
  await write(join(user,'user_missions/_info.ini'),'[Language_en]\nName=User Missions\n');
  await write(join(user,'user_missions/Atlantic Showdown.ini'),content('Atlantic Showdown'));
  await write(join(user,'user_missions/Atlantic Showdown_briefing/BriefingText_en.xml'),'<StackPanel><TextBlock Text="Custom XML briefing"/></StackPanel>');
  await write(join(user,'Direct.ini'),content('Direct user mission'));
  await write(join(user,'Hidden/_info.ini'),'[General]\nHidden=True\n');
  await write(join(user,'Hidden/Secret.ini'),content('Hidden user mission'));
  const outside=await write(join(game,'outside.ini'),content('Outside'));
  if(process.platform!=='win32')await symlink(outside,join(user,'user_missions/Link.ini'));

  const catalog=new ScenarioCatalog(game),list=await catalog.list();
  assert.deepEqual(list.map(x=>[x.group,x.title]),[
    ['User Missions','Direct user mission'],
    ['User Missions','Atlantic Showdown'],
    ['NATO','Stock mission'],
  ]);
  const showdown=list.find(x=>x.title==='Atlantic Showdown')!;
  const direct=list.find(x=>x.title==='Direct user mission')!;
  assert.equal((await catalog.get(showdown.id))?.relative,'user/missions/user_missions/Atlantic Showdown.ini');
  assert.equal((await catalog.get(direct.id))?.relative,'user/missions/Direct.ini');
  assert.equal((await catalog.brief(showdown.id))?.briefing,'Custom XML briefing');
  assert.equal((await catalog.brief(direct.id))?.briefing,'Direct user mission opening');
});
