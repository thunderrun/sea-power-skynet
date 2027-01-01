import {isWeaponChase,motionSeed,type FilmBeat,type Move} from '../shared/cinematic.ts';

export type Profile='surface'|'air'|'helo'|'sub'|'fixed';
type Seen=Move|'aftermath';
export const departures=['departure-right','pass','air-mount-aft','departure-quarter'] as const;
export const arrivals=['air-landing','pass','approach-left','fly-by'] as const;
export const airLaunches=['air-profile','air-launch-wide','air-profile','air-release','air-maneuver'] as const;
export function carrierAngle(recent:readonly Move[],seed:number,deck:boolean,dark:boolean,wallKnots:number|undefined):Move{
  // Alternate deck-axis portraits with transverse views. Deck activity needs a view of the deck.
  const last=recent[0];
  if(!recent.length)return 'carrier-bow';
  const choices:Move[]=['deck-rake','carrier-bow','carrier-stern'];
  if(!dark)choices.push('overhead');
  if(!deck){
    choices.push('hull-close','bow-escort');
    if(!dark&&wallKnots!==undefined&&wallKnots>=4){
      choices.push('wake');if(wallKnots<=260)choices.push('sail-by');
    }
  }
  const axial=(m:Move)=>m==='carrier-bow'||m==='carrier-stern'||m==='bow-escort'||m==='ship-line';
  const score=(m:Move)=>{
    const i=recent.indexOf(m);
    return (i<0?0:10-i)+(axial(last)&&axial(m)?2:0)+motionSeed(seed,m)/4294967296;
  };
  return choices.reduce((best,m)=>score(m)<score(best)?m:best);
}
const roster:Record<Profile,Move[]>={surface:['hull-close','bow-escort','deck-rake','overhead','sail-by','bow'],air:['air-profile','fly-by','air-wide','air-portrait','overhead','wingman','underside'],helo:['air-profile','air-portrait'],sub:['sub-quarter','sub-bow','sub-stern','sub-silhouette','sail-by'],fixed:['orbit','push']};
export function elevationFits(move:'overhead'|'underside',profile:Profile|undefined,heightM?:number){
  if(move==='overhead')return profile==='surface'||profile==='air';
  return Number.isFinite(heightM)&&profile==='air'&&heightM!>=120;
}
const family=(m:Seen)=>{
  if(m==='overhead'||m==='underside')return 'vertical';
  if(m==='bow-escort'||m==='wingman')return 'platform';
  if(['deck-rake','hull-close','tracking','bow','push','air-portrait','air-release','air-landing','air-maneuver','air-mount-aft','air-mount-under'].includes(m))return 'close';
  if(['fly-by','sail-by','pass'].includes(m))return 'pass';
  if(['wide','wake','launch-wide','air-launch-wide','air-wide','aftermath','pair','sub-quarter'].includes(m))return 'context';return m;
};
const primary:Record<FilmBeat,Move>={opening:'wide',reframe:'wide',roster:'wide',focus:'wide',arrival:'wide',identification:'orbit',reveal:'orbit',station:'wide',mast:'waterline',surface:'waterline',refuel:'refuel-quarter',buoy:'trail',approach:'pair',takeoff:'pass','run-in':'fly-by','weapon-outcome':'outcome-wide','weapon-follow':'weapon-profile','weapon-terminal':'weapon-chase','bomb-drop':'bomb-glide',launch:'launch-wide',intercept:'wide',gunfire:'launch-wide','under-fire':'wide','weapon-lock':'weapon-chase',loss:'wide',sinking:'wreck',damage:'wide',impact:'wide',reaction:'tracking',warning:'wide',jettison:'tracking',ingress:'tracking',deck:'wide'};

/** Choose among suitable framings only after a beat wins. */
export function framing(reason:FilmBeat,profile:Profile|undefined,wallKnots:number|undefined,partner:boolean,take:number,history:Seen[],heightM?:number,variation?:number,dark=false,allowSubSilhouette=true):Move{
  const air=profile==='air',helo=profile==='helo',ship=profile==='surface';let choices:Move[]=[primary[reason]];
  if((reason==='roster'||reason==='focus')&&profile){const all=roster[profile],i=(variation??take)%all.length;choices=[...all.slice(i),...all.slice(0,i)];}
  else if(profile==='fixed'&&['opening','reframe','arrival','station','identification','reveal','launch','gunfire','impact','damage','under-fire'].includes(reason))choices=['orbit','push'];
  else if(profile==='sub'&&reason==='launch')choices=['sub-launch','sub-bow','wide','sail-by'];
  else if(profile==='sub'&&reason==='jettison')choices=['sub-stern','sub-quarter'];
  else if(profile==='sub'&&reason==='warning')choices=['sub-quarter','sub-stern','sub-bow'];
  else if(profile==='sub'&&['opening','reframe','arrival','station','identification','reveal','gunfire','impact','damage','under-fire'].includes(reason))choices=['sub-quarter','sub-bow','sub-stern','sub-silhouette'];
  else if(reason==='refuel')choices=take%2?['refuel-aft','refuel-quarter']:['refuel-quarter','refuel-aft'];
  else if(reason==='opening')choices=ship?['bow-escort','sail-by','bow']:air||helo?['air-profile','air-portrait']:['wide'];
  else if(reason==='reframe')choices=ship?['bow','bow-escort','deck-rake','hull-close']:air?['air-profile','air-wide','air-portrait']:helo?['air-profile','air-portrait']:choices;
  else if(reason==='arrival')choices=ship?['sail-by','deck-rake','overhead','wake','hull-close']:air?['air-profile','fly-by','air-wide','overhead','air-portrait']:helo?['air-profile','air-portrait']:['wide'];
  else if(reason==='reveal'||reason==='identification')choices=ship?['hull-close','deck-rake','sail-by','bow']:air||helo?['air-profile','air-portrait']:['orbit','wide'];
  else if(reason==='station'&&(ship||air||helo))choices=ship?['bow-escort','sail-by','bow']:air?['air-profile','air-wide','air-portrait']:['air-profile','air-portrait'];
  else if((air||helo)&&(reason==='ingress'||reason==='reaction'))choices=air?['air-wide','fly-by','air-profile']:['air-profile','air-portrait'];
  else if(air&&reason==='jettison')choices=['air-wide','air-profile'];
  else if(reason==='gunfire')choices=air||helo?['firing-quarter','trail','tracking']:ship?['bow','deck-rake','launch-wide']:choices;
  else if(reason==='run-in')choices=air?['fly-by','air-wide','air-profile','firing-quarter']:helo?['air-profile']:['trail'];
  else if(reason==='warning'&&air)choices=['air-evasion'];
  else if(reason==='under-fire'||reason==='warning'||reason==='damage'||reason==='impact')choices=air?['air-wide','fly-by','air-profile','air-portrait']:helo?['air-profile','air-portrait']:ship?['bow','wide','hull-close']:['wide','orbit'];
  else if(reason==='weapon-lock'){
    const chase=take%2?'weapon-chase':'weapon-chase-tele';choices=[chase,'weapon-pass'];
    history=history.map(m=>isWeaponChase(m)?chase:m); // Keep the separate pass in rotation.
  }
  else if(air&&reason==='takeoff'){const i=take%departures.length;choices=[...departures.slice(i),...departures.slice(0,i)];}
  else if(air&&reason==='approach'){const i=take%arrivals.length;choices=[...arrivals.slice(i),...arrivals.slice(0,i)];history=history.slice(0,1);}
  else if((air||helo)&&reason==='launch'){
    const move=airLaunches[take%airLaunches.length];return helo&&move==='air-maneuver'?'air-release':move;
  }
  else if(reason==='launch'&&ship)choices=partner?['launch-quarter','launch-close','launch-wide']:['bow','deck-rake','launch-wide'];
  else if(reason==='launch'&&history[0]==='launch-wide')choices=air?['overhead','launch-wide']:['wide'];
  else if(reason==='deck'&&ship)choices=['deck-rake','wide'];
  else if(reason==='buoy'||reason==='takeoff'){
    if(helo)choices=['air-profile','air-portrait'];else if(ship)choices=['deck-rake','wide'];
  }
  if((ship||profile==='sub')&&wallKnots!==undefined&&wallKnots<4)choices=choices.filter(m=>m!=='wake'&&m!=='sail-by');
  if(air&&wallKnots!==undefined&&(wallKnots<40||wallKnots>1800))choices=choices.filter(m=>m!=='fly-by');
  if(air&&!(Number.isFinite(heightM)&&heightM!>0))choices=choices.filter(m=>m!=='wingman');
  choices=choices.filter(m=>(m!=='overhead'&&m!=='underside')||(elevationFits(m,profile,heightM)&&!history.some(h=>family(h)==='vertical')));
  choices=choices.filter(m=>m!=='sub-silhouette'||(allowSubSilhouette&&heightM!==undefined&&heightM>=-60&&heightM<0));
  if(dark&&['opening','roster','focus','reframe','arrival','station'].includes(reason)){
    const readable=choices.filter(m=>air||helo?m!=='underside'&&m!=='overhead'&&m!=='fly-by':ship?m!=='overhead'&&m!=='wake'&&m!=='sail-by':true);
    if(readable.length)choices=readable;
  }
  if(!choices.length)return 'wide';
  const score=(m:Move,i:number)=>i+(variation===undefined?0:motionSeed(variation,m)/4294967296*2.5)+
    history.reduce((n,seen,j)=>n+(m===seen?12:family(m)===family(seen)?3:0)/(j+1),0);
  let best=choices[0],lowest=score(best,0);
  for(let i=1;i<choices.length;i++){const value=score(choices[i],i);if(value<lowest){lowest=value;best=choices[i];}}
  return best;
}
