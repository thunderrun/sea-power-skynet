import {ntdsGlyph,sideAffiliation} from '../shared/ntds.ts';
import type {CommanderSide} from '../shared/settings.ts';
import './ntds.css';

export function SideIcon(props:{side:CommanderSide;label?:string}){
  return <span class={`side-icon side-${props.side}`} role={props.label?'img':undefined} aria-label={props.label} title={props.label}
    aria-hidden={props.label?undefined:true}>{ntdsGlyph('surface',sideAffiliation(props.side),undefined,true)}</span>;
}
