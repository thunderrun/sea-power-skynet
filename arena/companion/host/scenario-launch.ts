import {EventEmitter} from 'node:events';import {randomBytes} from 'node:crypto';
import {lstat,realpath,writeFile,rename,rm} from 'node:fs/promises';import {dirname,join} from 'node:path';
import {bridgeMarker,launchSeaPower,seaPowerRunning,type LaunchOptions} from './desktop-launch.ts';
import type {LiveSession} from './live.ts';import type {ScenarioLaunchState} from '../shared/scenarios.ts';

type OpponentLaunch={channel:Pick<LiveSession,'armOpponentLaunch'|'cancelOpponentLaunch'>;orders:string};
export class ScenarioLauncher extends EventEmitter{
  state?:ScenarioLaunchState;private pending?:{token:string;file:string;timer:NodeJS.Timeout;opponent?:OpponentLaunch['channel']};private busy=false;private closed=false;
  private game:string;private live:LiveSession;private launch:typeof launchSeaPower;private running:typeof seaPowerRunning;
  constructor(game:string,live:LiveSession,launch=launchSeaPower,running=seaPowerRunning){super();this.game=game;this.live=live;this.launch=launch;this.running=running;live.on('state',this.advance);}
  get active(){return this.busy||!!this.pending;}
  async menu(options?:LaunchOptions){if(this.closed||this.active)return 'A game or scenario launch is already pending.';this.busy=true;
    try{return await this.launch(this.game,undefined,options);}finally{this.busy=false;}}
  private publish(state?:ScenarioLaunchState){this.state=state;this.emit('state',state??null);}
  private finish(error?:string){const p=this.pending;this.pending=undefined;if(p){clearTimeout(p.timer);void rm(p.file,{force:true}).catch(()=>{});if(error||this.closed)p.opponent?.cancelOpponentLaunch(p.token);}
    this.publish(error&&this.state?{title:this.state.title,phase:'failed',error}:undefined);}
  private advance=()=>{const p=this.pending,s=this.live.state;if(!p||s.scenarioToken!==p.token)return;
    if(s.scenarioStage==='launch-failed')this.finish('Sea Power could not start the selected scenario. Check the game window.');
    else if(s.session||s.scenarioStage==='briefing-ready')this.finish();else if(this.state?.phase==='starting')this.publish({...this.state,phase:'loading'});};
  async start(s:{relative:string;title:string;description:string},opponent?:OpponentLaunch,options?:LaunchOptions){
    if(this.closed||this.active)return 'A scenario launch is already pending.';
    this.busy=true;
    try{
      if(this.live.snapshot||await this.running())return 'Sea Power is already running. Exit it before launching another scenario.';
      const marker=join(this.game,bridgeMarker),root=dirname(marker);
      if(!(await lstat(marker).catch(()=>undefined))?.isFile())return 'Install and enable the current companion bridge before launching a scenario.';
      const dir=await realpath(root),game=await realpath(this.game);const info=await lstat(root);
      if(dir!==join(game,dirname(bridgeMarker))||!info.isDirectory()||(info.mode&0o077)!==0||info.uid!==process.getuid?.())return 'The bridge configuration directory must be private and owned by you.';
      const token=randomBytes(16).toString('hex'),file=join(root,'scenario-'+token),tmp=file+'.tmp';
      const ticket=[Date.now()+120000,s.relative,s.title,s.description];if(opponent)ticket.push('opponent');
      try{await writeFile(tmp,ticket.map(x=>encodeURIComponent(x)).join('\n'),{mode:0o600,flag:'wx'});await rename(tmp,file);}
      finally{await rm(tmp,{force:true});}
      if(this.closed){await rm(file,{force:true});return 'The companion is stopping.';}
      const timer=setTimeout(()=>this.finish('No live scenario was confirmed. Check the development game window and deployed bridge version.'),180000);timer.unref();
      this.pending={token,file,timer,opponent:opponent?.channel};this.publish({title:s.title,phase:'starting'});
      if(opponent&&!opponent.channel.armOpponentLaunch(token,opponent.orders)){
        const error='Could not arm the opposing commander for this scenario.';this.finish(error);return error;
      }
      const error=await this.launch(this.game,token,options);if(error)this.finish(error);return error;
    }catch{if(this.pending)this.finish('Could not hand the scenario to Sea Power.');return 'Could not hand the scenario to Sea Power.';}finally{this.busy=false;}
  }
  close(){this.closed=true;this.live.off('state',this.advance);this.finish();}
}
