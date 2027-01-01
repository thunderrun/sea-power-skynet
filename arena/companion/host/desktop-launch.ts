import { spawn } from 'node:child_process';
import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';

export const bridgeMarker='BepInEx/config/SeaPowerCompanion/enabled';
export const defaultCompanionPort=34731,companionHealthPath='/api/health',companionAppId='sea-power-companion';
export const companionHealth=(bridgeInstalled:boolean)=>({app:companionAppId,bridgeInstalled});

export const developmentRoot=()=>resolve(process.env.SPAI_DEV_ROOT||join(homedir(),'.local/share/sea-power-commander-dev'));
export async function isDevelopmentGame(game:string){
  if(process.platform!=='linux')return false;
  const root=developmentRoot(),expected=join(root,'Sea Power');
  if(resolve(game)!==expected||expected.split('/').includes('steamapps'))return false;
  try{
    const config=JSON.parse(await readFile(join(root,'commander-development.json'),'utf8'));
    return config.version===1&&config.root===root&&await realpath(game)===expected&&await hasBridge(game);
  }catch{return false;}
}

export async function hasBridge(game:string){
  return (await stat(join(game,bridgeMarker)).catch(()=>undefined))?.isFile()??false;
}

export async function seaPowerRunning(){
  for(const pid of await readdir('/proc')){
    if(/^\d+$/.test(pid)&&await readFile(`/proc/${pid}/comm`,'utf8').then(n=>n.trim()==='Sea Power.exe',()=>false))return true;
  }
  return false;
}

// Pass the desktop session and sandbox selection, not the host's provider environment.
function desktopEnvironment(){
  return Object.fromEntries(Object.entries(process.env).filter(([key])=>/^(?:HOME|PATH|USER|LOGNAME|TMPDIR|DISPLAY|WAYLAND_DISPLAY|XAUTHORITY|DBUS_SESSION_BUS_ADDRESS|DESKTOP_SESSION|LANG|LANGUAGE|PULSE_SERVER|PIPEWIRE_REMOTE|SPAI_DEV_ROOT|LC_\w+|XDG_\w+)$/.test(key)));
}
export function dispatchDesktop(command:string,args:string[]){
  return new Promise<void>((resolve,reject)=>{
    const child=spawn(command,args,{detached:true,stdio:'ignore',env:desktopEnvironment()});
    child.once('error',reject);child.once('spawn',()=>{child.unref();resolve();});
  });
}

export type LaunchOptions={exclusiveFullscreen?:boolean};

export async function launchSeaPower(game:string,scenarioToken?:string,options?:LaunchOptions):Promise<string|undefined>{
  if(!await isDevelopmentGame(game))return 'Browser launch requires the isolated Linux development environment.';
  if(await seaPowerRunning())return 'Sea Power is already running. Exit it before launching the development game.';
  if(scenarioToken!==undefined&&!/^[a-f0-9]{32}$/.test(scenarioToken))return 'Invalid scenario launch ticket.';
  const script=fileURLToPath(new URL('../../workshop/development.py',import.meta.url));
  return new Promise(resolve=>{
    const child=spawn('python3',[script,'game','--external-host',...(scenarioToken?['--ticket',scenarioToken]:[]),...(options?.exclusiveFullscreen?['--exclusive-fullscreen']:[])],
      {detached:true,stdio:['ignore','pipe','pipe'],env:desktopEnvironment()});
    let diagnostic='';
    child.stderr.setEncoding('utf8').on('data',text=>{diagnostic=(diagnostic+text).slice(-1024);});
    const output=createInterface({input:child.stdout});
    output.on('line',line=>{
      if(line!=='development-game-started')return;
      output.close();child.stdout.destroy();child.stderr.destroy();child.unref();resolve(undefined);
    });
    child.once('error',()=>resolve('Could not start the development launcher.'));
    child.once('close',()=>resolve(diagnostic.trim().split('\n').pop()||'The development launcher exited before starting the game.'));
  });
}
