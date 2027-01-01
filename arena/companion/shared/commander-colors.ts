import {sideColors} from './ntds.ts';

const playerTaskColors=['#96bcff','#b9a0ed','#98dbea','#a6a7ff','#bacddd','#78b5de'];
const opponentTaskColors=['#ffaaa2','#df8baf','#e9a289','#f38c9a','#f0bab1','#e6a1a1'];
export const theaterColor='#e2e3e5';

/** Use the name so filtering, truncated history, and reconnects cannot recolor a group. */
export function taskFeedColor(name:string,opposing=false){
  if(!name||name==='Theater'||name==='Unknown recipient')return;
  const palette=opposing?opponentTaskColors:playerTaskColors;
  let hash=2166136261;
  for(let i=0;i<name.length;i++)hash=Math.imul(hash^name.charCodeAt(i),16777619);
  return palette[(hash>>>0)%palette.length];
}

export function commanderNameColor(name:string,opposing=false){
  switch(name){
    case 'Theater':return theaterColor;
    case 'Player':return sideColors.player;
    case 'Unknown sender':case 'Unknown recipient':case 'Unknown commander':case 'Analysis worker':return;
    default:return taskFeedColor(name,opposing);
  }
}
