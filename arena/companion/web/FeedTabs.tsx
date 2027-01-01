import {createMemo,For,Show} from 'solid-js';
import {taskFeedColor} from '../shared/commander-colors.ts';
import {activeCommanders,type Ownership} from '../shared/ownership.ts';
import {isSpecialtyRole,roleName,type TaskRole} from '../shared/settings.ts';
import {CommanderIcon} from './CommanderIcon.tsx';

export function FeedTabs(props:{threads:readonly string[];roleFor:(name:string)=>TaskRole|undefined;owners?:Ownership;active:string;opposing?:boolean;onChoose:(name:string)=>void}){
  const activeCommandersAtTime=createMemo(()=>activeCommanders(props.owners));
  return <div class="feed-tabs section-tabs" role="group" aria-label="Commander feed">
    <button type="button" aria-pressed={!props.active} onClick={()=>props.onChoose('')}>All</button>
    <For each={props.threads}>{name=>{
      const specialty=()=>{const role=props.roleFor(name);return role&&isSpecialtyRole(role)?role:undefined;};
      const inactive=()=>activeCommandersAtTime()?.has(name)===false;
      const title=()=>{
        const role=specialty();
        const parts=[role?`${roleName[role]} Commander`:undefined,inactive()?'Inactive':undefined].filter(Boolean);
        return parts.length?parts.join(' · '):undefined;
      };
      return <button type="button" classList={{'feed-inactive':inactive()}} style={{'--task-ink':taskFeedColor(name,props.opposing)}}
        title={title()}
        aria-pressed={props.active===name} onClick={()=>props.onChoose(name)}>
        <Show when={specialty()}>{role=><CommanderIcon role={role()}/>}</Show>{name}
      </button>;
    }}</For>
  </div>;
}
