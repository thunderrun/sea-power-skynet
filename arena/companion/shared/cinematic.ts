export type CinemaScope='player'|'both';
export type CinemaPreferences={enabled:boolean;scope:CinemaScope};
export type FilmBeat='opening'|'reframe'|'roster'|'focus'|'arrival'|'identification'|'reveal'|'station'|'mast'|'surface'|'refuel'|'buoy'|'approach'|'takeoff'|'run-in'|'launch'|'bomb-drop'|'weapon-follow'|'weapon-terminal'|'weapon-outcome'|'intercept'|'gunfire'|'under-fire'|'weapon-lock'|'loss'|'sinking'|'damage'|'impact'|'reaction'|'warning'|'jettison'|'ingress'|'deck';
export const airCloseMoves=['air-portrait','air-release','air-drop-release','air-impact-target','air-impact-flyby','air-landing','air-evasion','air-mount-under','air-mount-aft','air-mount-tail-fwd','air-profile','air-launch-wide','air-wide','air-maneuver','air-mount-cockpit','departure-quarter'] as const;
export const cameraMoves=['orbit','push','pass','trail','wide','pair','ship-formation','ship-line','flight-quarter','refuel-quarter','refuel-aft','backlit','sub-silhouette','sub-launch','sub-bow','sub-stern','sub-quarter','wreck','waterline','sail-by','fly-by','wake','bow','tracking','launch-wide','launch-quarter','launch-close','firing-quarter','release-oblique','bomb-glide','outcome-wide','weapon-profile','weapon-lookback','helo-lift','hull-close','deck-rake','overhead','underside','bow-escort','carrier-bow','carrier-stern','wingman','weapon-chase','weapon-chase-tele','weapon-chase-reveal','weapon-ride','torpedo-chase','torpedo-profile','weapon-pass','departure-right','approach-left','landing-deck',...airCloseMoves] as const;
export const isAirMount=(move?:string)=>move==='air-mount-under'||move==='air-mount-aft'||move==='air-mount-tail-fwd'||move==='air-mount-cockpit';
export const isShipGroup=(move?:string)=>move==='ship-formation'||move==='ship-line';
export const isFormationShot=(move?:string)=>isShipGroup(move)||move==='flight-quarter';
export const holdThroughCrossing=(reason?:FilmBeat)=>reason==='weapon-terminal'||reason==='bomb-drop';
// Old recordings use the native display type even for bombs whose chart symbol was unknown.
export function filmStore(domain:unknown,label:unknown){
  if(domain==='bomb'||domain==='rocket'||domain==='missile'||domain==='torpedo')return domain;
  if(typeof label!=='string')return;
  if(/^(?:(?:guided|unguided|dumb|cluster|glide|general purpose|free[ -]fall|retarded) )?bombs?$/i.test(label))return 'bomb';
  if(/^(?:aerial |unguided )?rockets?$/i.test(label))return 'rocket';
  if(/torpedo/i.test(label))return 'torpedo';
  if(/\b(?:missile|sam|asm|ashm|aam|arm|ssm|asuw|slcm|alcm)\b/i.test(label))return 'missile';
}
export const isWeaponChase=(move:string)=>move==='weapon-chase'||move==='weapon-chase-tele';
export type CinemaLock={shot:string;launcher:string;kind?:'missile'|'torpedo'};
export type Move=typeof cameraMoves[number];
// Seed each edit from the recorded scene/session. The bijective uint32 mixer gives
// distinct shot seeds within an edit; all draws happen once when proposing the cut.
export function motionSalt(scene:string){let h=2166136261;for(const c of scene)h=Math.imul(h^c.charCodeAt(0),16777619);return h>>>0;}
function mix(v:number){v=Math.imul(v^(v>>>16),0x7feb352d);v=Math.imul(v^(v>>>15),0x846ca68b);return (v^(v>>>16))>>>0;}
export function motionSeed(salt:number,key:string|number){return mix(salt+(typeof key==='string'?motionSalt(key):key));}
export function motionKeys(salt:number,id:number){
  const seed=motionSeed(salt,id);let state=seed;const draw=()=>mix(state=(state+0x9e3779b9)>>>0)/4294967296;
  return {seed,path:Math.floor(draw()*4),pace:.86+.28*draw(),left:.78+.34*draw(),right:.78+.34*draw(),headroom:.80+.32*draw(),cant:.72+.40*draw(),lift:-.28+.56*draw(),range:.975+.05*draw()};
}
export type MotionKeys=ReturnType<typeof motionKeys>;
export type Standby={subject:string;move:Move;reason:FilmBeat;score:number;narrative:string;action:string;secondary?:string;formation?:string[]};
export type CinemaShot={id:number;subject:string;other?:string;secondary?:string;formation?:string[];move:Move;direction:number;reason:FilmBeat;focus?:boolean;motion?:MotionKeys;flybyLead?:number;lossFix?:{lat:number;lon:number;heightM:number;label:string};narrative?:string;action?:string};
export type CinemaDisplay=CinemaPreferences & {connected:boolean;subject:string};
