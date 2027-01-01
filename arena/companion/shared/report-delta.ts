// Each Pi conversation owns one cursor. Scope changes and absent or
// unacknowledged cursors re-baseline instead of patching an unknown report.
type State=Record<string,unknown>;
type Previous={scope:string;sequence:number;simulation_s:number;state:State;seenEvents:Map<string,Set<string>>};
type Patch={set?:State;remove?:string[];patch?:Record<string,Patch>};
const eventListKeys=new Set(['recent_unit_events','recent_store_events','recent_contact_events','recent_observed_takeoffs','recent_observed_landings']);
const maxSeenPerKey=256;
const maxBaselineStoreEvents=20;
function object(v:unknown):v is State{return v!==null&&typeof v==='object'&&!Array.isArray(v);}
function compare(before:State,after:State,skip?:Set<string>):Patch{
  const delta:Patch={};
  for(const [k,v] of Object.entries(after)){
    if(skip?.has(k))continue;
    if(!Object.hasOwn(before,k)){(delta.set??={})[k]=v;continue;}
    const old=before[k];if(object(v)&&object(old)){const child=compare(old,v);if(Object.keys(child).length)(delta.patch??={})[k]=child;}
    else if(JSON.stringify(old)!==JSON.stringify(v))(delta.set??={})[k]=v;
  }
  for(const k of Object.keys(before))if(!skip?.has(k)&&!Object.hasOwn(after,k))(delta.remove??=[]).push(k);
  return delta;
}
function remember(set:Set<string>,key:string){
  set.add(key);
  if(set.size>maxSeenPerKey){const first=set.values().next().value;if(first!==undefined)set.delete(first);}
}
function seedEvents(state:State){
  const map=new Map<string,Set<string>>();
  for(const key of eventListKeys){
    const list=state[key];
    if(!Array.isArray(list))continue;
    const seen=new Set<string>();
    for(const item of list)remember(seen,JSON.stringify(item));
    map.set(key,seen);
  }
  return map;
}
export class ReportCursor {
  private previous?:Previous;
  get sequence(){return this.previous?.sequence;}
  get simulationSeconds(){return this.previous?.simulation_s;}
  knownUnit(scope:string,id:string):State|undefined{
    if(!this.previous||this.previous.scope!==scope)return undefined;
    const units=this.previous.state.units;
    return object(units)&&object(units[id])?units[id]:undefined;
  }
  fork(){const copy=new ReportCursor();copy.previous=this.previous;return copy;}
  next(scope:string,sequence:number,simulation_s:number,state:State,since?:number){
    // Exactly the same JSON representation that the recipient can reconstruct.
    const canonical=JSON.parse(JSON.stringify(state));const p=this.previous;
    if(p&&since===p.sequence&&scope===p.scope&&sequence>=p.sequence){
      const state_changes=compare(p.state,canonical,eventListKeys);
      const seenEvents=new Map<string,Set<string>>();
      for(const key of eventListKeys){
        const prevSeen=p.seenEvents.get(key);
        const nextSeen=new Set(prevSeen);
        const list=canonical[key];
        if(Array.isArray(list)){
          const added:unknown[]=[];
          for(const item of list){
            const sig=JSON.stringify(item);
            if(!nextSeen.has(sig)){remember(nextSeen,sig);added.push(item);}
          }
          if(added.length)(state_changes.set??={})[key]=added;
        }
        if(nextSeen.size)seenEvents.set(key,nextSeen);
      }
      this.previous={scope,sequence,simulation_s,state:canonical,seenEvents};
      return {battlefield_delta:{base_snapshot_sequence:p.sequence,snapshot_sequence:sequence,simulation_s,state_changes}};
    }
    const seenEvents=seedEvents(canonical);
    const baselineState=Array.isArray(canonical.recent_store_events)&&canonical.recent_store_events.length>maxBaselineStoreEvents
      ?{...canonical,recent_store_events:canonical.recent_store_events.slice(-maxBaselineStoreEvents)}:canonical;
    this.previous={scope,sequence,simulation_s,state:canonical,seenEvents};
    return {battlefield_baseline:{snapshot_sequence:sequence,simulation_s,state:baselineState}};
  }
}
