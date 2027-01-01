export const defaultRoutineGapCapSeconds=20;
export const defaultRoutineMinSimSeconds=30;
export const maxNoopBackoffMultiplier=4;
export const maxNoopBackoffIntervalSeconds=1200;
export const taskReportMaxAgeSimS=300;

/** Refresh a task's wider picture on an existing turn. Its age alone never starts one. */
export function refreshTaskReport(lastSim:number|undefined,sim:number,urgent:boolean){
  return !urgent&&(lastSim===undefined||sim<lastSim||sim-lastSim>=taskReportMaxAgeSimS);
}

type Entry={nextWall:number;lastSim?:number;scheduledAt?:number;spacing?:number};

/** Monotonic wall-time scheduler with staggered slots, simulated-time floor, and optional no-op backoff. */
export class ReviewClock {
  private entries=new Map<number,Entry>();
  private noopStreaks=new Map<number,number>();
  private resetGenerations=new Map<number,number>();
  private firstEligibleWall?:number;
  private lastDispatchWall?:number;
  private resetCount=0;
  private readonly phaseFraction:number;

  constructor(phaseFraction=0){
    this.phaseFraction=phaseFraction;
  }

  /** Spacing between routine reviews so groups created or reset together do not burst simultaneously. */
  gap(baseInterval:number,activeCount:number){
    return Math.min(defaultRoutineGapCapSeconds,baseInterval/Math.max(2,activeCount));
  }

  /** Minimum simulated time before another routine review fires (prevents spam when sim stalls). */
  minSimAdvance(interval:number){
    return Math.min(defaultRoutineMinSimSeconds,interval/2);
  }

  /** Back off after two quiet reviews, without shortening longer configured intervals. */
  backoffInterval(id:number,baseInterval:number){
    const streak=this.noopStreaks.get(id)??0;
    if(streak<2)return baseInterval;
    const mult=streak===2?2:maxNoopBackoffMultiplier;
    return Math.min(Math.max(baseInterval,maxNoopBackoffIntervalSeconds),baseInterval*mult);
  }

  recordNoop(id:number,baseInterval:number){
    const streak=(this.noopStreaks.get(id)??0)+1;
    this.noopStreaks.set(id,streak);
    const effective=this.backoffInterval(id,baseInterval);
    const entry=this.entries.get(id);
    if(entry&&entry.scheduledAt!==undefined&&effective>baseInterval){
      const spacing=entry.spacing??0;
      let candidate=entry.scheduledAt+effective;
      const others=[...this.entries.entries()]
        .filter(([otherId])=>otherId!==id)
        .map(([,e])=>e.nextWall)
        .sort((a,b)=>a-b);
      for(const wall of others){
        if(candidate>wall-spacing&&candidate<wall+spacing)candidate=wall+spacing;
      }
      if(candidate>entry.nextWall)entry.nextWall=candidate;
    }
    return effective;
  }

  resetGeneration(id:number){
    return this.resetGenerations.get(id)??0;
  }

  resetNoop(id:number,now?:number,baseInterval?:number){
    this.resetGenerations.set(id,(this.resetGenerations.get(id)??0)+1);
    const had=this.noopStreaks.delete(id);
    if(had&&now!==undefined&&baseInterval!==undefined){
      const entry=this.entries.get(id);
      if(entry&&entry.nextWall>now+baseInterval)entry.nextWall=now+baseInterval;
    }
  }

  due(id:number,now:number,simS:number,interval:number){
    const entry=this.entries.get(id);
    if(!entry)return true;
    if(now<entry.nextWall)return false;
    if(entry.lastSim===undefined)return true;
    return simS<entry.lastSim||simS-entry.lastSim>=this.minSimAdvance(interval);
  }

  /** True when a scheduled review is imminent enough to fold into a triggering event turn. */
  dueSoon(id:number,now:number,simS:number,interval:number){
    const entry=this.entries.get(id);
    if(!entry)return false;
    const window=Math.min(30,interval/4);
    if(entry.nextWall-now>window)return false;
    if(entry.lastSim===undefined)return true;
    return simS<entry.lastSim||simS-entry.lastSim>=this.minSimAdvance(interval);
  }

  overdueAt(id:number){
    return this.entries.get(id)?.nextWall??-Infinity;
  }

  get generation(){return this.resetCount;}

  /** Start the phase when there is eligible routine work, not while the opening or pause blocks it. */
  slotReady(now:number,baseInterval:number,activeCount:number){
    const spacing=this.gap(baseInterval,activeCount);
    if(this.lastDispatchWall!==undefined)return now>=this.lastDispatchWall+spacing;
    this.firstEligibleWall??=now;
    return now>=this.firstEligibleWall+spacing*this.phaseFraction;
  }

  consumeSlot(now:number){
    this.lastDispatchWall=now;
  }

  /** Theater keeps its own cadence. Tasks restart their idle interval when an input is placed. */
  schedule(id:number,now:number,interval:number,simS:number,baseInterval=interval,activeCount=1){
    const count=Math.max(activeCount,this.entries.size+(this.entries.has(id)?0:1));
    const spacing=this.gap(baseInterval,count);
    let candidate=now+interval;
    const others=[...this.entries.entries()]
      .filter(([otherId])=>otherId!==id)
      .map(([,e])=>e.nextWall)
      .sort((a,b)=>a-b);
    for(const wall of others){
      if(candidate>wall-spacing&&candidate<wall+spacing)candidate=wall+spacing;
    }
    this.entries.set(id,{nextWall:candidate,lastSim:simS,scheduledAt:now,spacing});
    return candidate;
  }

  reset(){
    this.entries.clear();
    this.noopStreaks.clear();
    this.resetGenerations.clear();
    this.firstEligibleWall=undefined;
    this.lastDispatchWall=undefined;
    this.resetCount++;
  }

  has(id:number){
    return this.entries.has(id);
  }

  forget(id:number){
    this.entries.delete(id);
    this.noopStreaks.delete(id);
    this.resetGenerations.delete(id);
  }
}
