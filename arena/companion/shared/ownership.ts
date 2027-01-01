import type {Plot,Row} from './replay.ts';

export type Ownership=Record<string,string>;

export function activeCommanders(owners?:Ownership):ReadonlySet<string>|undefined{
  if(!owners)return;
  return new Set(['Theater',...Object.values(owners)]);
}

/** New recordings carry complete ownership snapshots. Older recordings can recover
 * transfers from recorded assignment and release results, never model prose. */
export function ownershipUpdate(current:Ownership,row:Row):Ownership|undefined{
  if(row.event==='commander_ownership'&&row.owners&&typeof row.owners==='object'&&!Array.isArray(row.owners))
    return Object.fromEntries(Object.entries(row.owners).filter((pair):pair is [string,string]=>typeof pair[1]==='string'));
  const d=row.data;
  if(row.event==='agent_tool'&&(row.text==='assign_task_group'||row.text==='assign_group')&&d?.changed&&typeof d.name==='string'&&Array.isArray(d.actors)){
    return Object.fromEntries([...Object.entries(current).filter(([,owner])=>owner!==d.name),
      ...d.actors.filter((id:unknown)=>typeof id==='string').map((id:string)=>[id,d.name])]);
  }
  if(row.event==='agent_tool'&&row.text==='release_units'&&Array.isArray(d?.actors)){
    const next={...current};for(const id of d.actors)delete next[id];return next;
  }
  // Legacy formation reconciliation may have no tool record, but does notify affected groups.
  if(row.event==='agent_prompt'&&d?.sender==='Theater'&&typeof row.text==='string'&&row.text.startsWith('{"from":"Theater","assignment":')){
    try{
      const a=JSON.parse(row.text).assignment;
      if(Array.isArray(a?.actors))return ownershipUpdate(current,{event:'agent_tool',text:'assign_task_group',data:{...a,changed:true}});
    }catch{/* Don't infer transfers from malformed records. */}
  }
}

function counts(rows:Plot[]){
  const byName=new Map<string,number>();
  for(const p of rows)if(p.identity){const k=p.identity.toLowerCase();byName.set(k,(byName.get(k)??0)+1);}
  return byName;
}

export function focusPlots(rows:Plot[],thread:string,owners?:Ownership,playerRows?:Plot[]):Plot[]{
  if(!owners||!thread)return rows;
  // The ownership map stores delegations; units without an assignment remain with Theater.
  const outsideRoster=(id:string)=>(owners[id]??'Theater')!==thread;
  if(!playerRows)return rows.map(p=>({...p,dimmed:p.kind==='Owned'&&outsideRoster(p.id)||p.kind==='Owned weapon'&&(!p.actorId||outsideRoster(p.actorId))}));
  const ownUnits=playerRows.filter(p=>p.kind==='Owned');
  const snapshotNames=counts(ownUnits),tacviewNames=counts(rows);
  // Tacview IDs and actor IDs are unrelated, and the player can be on either side.
  // Only dim confirmed player-side units. Unmatched and ambiguous tracks stay bright.
  const playerUnits=new Map(ownUnits.filter(p=>p.identity&&snapshotNames.get(p.identity.toLowerCase())===1)
    .map(p=>[p.identity!.toLowerCase(),p]));
  return rows.map(p=>{
    const name=p.identity?.toLowerCase(),unit=name&&tacviewNames.get(name)===1?playerUnits.get(name):undefined;
    return {...p,dimmed:!!unit&&(p.domain===unit.domain||p.domain==='unknown'||unit.domain==='unknown')&&outsideRoster(unit.id)};
  });
}

/** When an owned unit (or one of its waypoints) is selected, dim all other owned units and routes
 * except the selected unit, its formation siblings, its own or leader's routes, and its home base. */
export function focusSelection(rows:Plot[],selected:string):Plot[]{
  if(!selected)return rows;
  const target=selected.startsWith('wp:')
    ? rows.find(p=>p.kind==='Owned'&&p.waypoints?.some(w=>w.id===selected))
    : rows.find(p=>p.kind==='Owned'&&p.id===selected);
  if(!target)return rows;
  const leaderId=target.formationLeaderId;
  const baseId=target.homeBaseId??target.waypoints?.find(w=>w.kind==='rtb')?.baseActorId;
  const isSibling=(p:Plot)=>
    (!!target.formationId&&p.formationId===target.formationId)||
    (!!leaderId&&(p.id===leaderId||p.formationLeaderId===leaderId))||
    p.formationLeaderId===target.id;
  return rows.map(p=>{
    if(p.kind==='Owned weapon')return {...p,dimmed:p.actorId!==target.id,routeDimmed:p.actorId!==target.id};
    if(p.kind!=='Owned')return p;
    const keepUnit=p.id===target.id||isSibling(p)||(!!baseId&&p.id===baseId);
    const keepRoute=p.id===target.id||(!!leaderId&&p.id===leaderId);
    return {...p,dimmed:!keepUnit,routeDimmed:!keepRoute};
  });
}
