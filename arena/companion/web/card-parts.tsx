import {Index,Show} from 'solid-js';
import {ntdsGlyph} from '../shared/ntds.ts';
import type {Coord,Plot,PlotWaypoint} from '../shared/replay.ts';
import {waypointBadge} from './track-overlays.ts';

export const formatNumber=new Intl.NumberFormat(undefined,{maximumFractionDigits:0});
const coordinate=(value:number,positive:string,negative:string)=>`${Math.abs(value).toFixed(3)}° ${value<0?negative:positive}`;
export const formatPoint=(p:Coord)=>`${coordinate(p[1],'N','S')}, ${coordinate(p[0],'E','W')}`;
export const humanize=(value:string|undefined)=>value?.replaceAll('_',' ').replace(/^./,first=>first.toUpperCase());

export type FactRow={label:string;text?:string;link?:{id:string;text:string};prefix?:string;suffix?:string};

export function TrackGlyph(props:{plot:Plot}){
  return <i class="track-card-glyph" data-domain={props.plot.domain} aria-hidden="true" style={{color:props.plot.color}}>
    {ntdsGlyph(props.plot.domain,props.plot.affiliation,undefined,props.plot.commandShip)}
  </i>;
}

export function FactList(props:{rows:FactRow[];onSelect:(id:string)=>void}){
  return <Show when={props.rows.length}><dl class="fact-list crt-screen"><Index each={props.rows}>{row=><div><dt>{row().label}</dt><dd>
    <Show when={row().link} fallback={row().text}>{link=><>{row().prefix??''}<button type="button" class="fact-link" onClick={()=>props.onSelect(link().id)}>{link().text}</button>{row().suffix??''}</>}</Show>
  </dd></div>}</Index></dl></Show>;
}

export function RouteSteps(props:{waypoints:PlotWaypoint[];selectedId?:string;onSelect:(id:string)=>void}){
  return <div class="route-steps"><Index each={props.waypoints}>{item=><button type="button" class="route-step"
    classList={{'is-attack':item().kind==='attack','is-rtb':item().kind==='rtb'}}
    aria-pressed={props.selectedId!==undefined?item().id===props.selectedId:undefined}
    title={item().kind==='rtb'?`${item().rtbReason??'Return to base'}${item().baseLabel?` → ${item().baseLabel}`:''}`:`Waypoint ${item().index+1}${item().started?' · Active':''}${item().attack?' · Attack':''}`}
    onClick={()=>props.onSelect(item().id)}>{waypointBadge(item())}</button>}</Index></div>;
}
