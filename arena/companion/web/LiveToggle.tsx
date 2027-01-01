import {HugeiconsIcon} from '@hugeicons/solid-js';
import {ClapperboardIcon,MapIcon,ViewIcon} from '@hugeicons/core-free-icons';
import {SideIcon} from './SideIcon.tsx';

const controls={player:'Player AI',opponent:'Opponent AI',cinematic:'Cinematic',bothSides:'See both sides',snapshots:'Record tactical replay'};

export function LiveToggle(props:{control:keyof typeof controls;label?:string;pressed?:boolean;disabled?:boolean;onToggle:(pressed:boolean)=>void;title?:string}){
  const icon=()=>props.control==='cinematic'?<HugeiconsIcon icon={ClapperboardIcon} aria-hidden="true"/>
    :props.control==='bothSides'?<HugeiconsIcon icon={ViewIcon} aria-hidden="true"/>
    :props.control==='snapshots'?<HugeiconsIcon icon={MapIcon} aria-hidden="true"/>:<SideIcon side={props.control}/>;
  return <button type="button" class="live-toggle" aria-pressed={props.pressed} disabled={props.disabled||props.pressed===undefined} title={props.title} onClick={()=>props.onToggle(!props.pressed)}>
    {icon()}{props.label??controls[props.control]}{props.pressed===undefined?' · awaiting status':''}
  </button>;
}
