import assert from 'node:assert/strict';
import test from 'node:test';
import type {ChatLine} from '../shared/chat.ts';
import {LiveHistory} from '../web/live-history.ts';

test('stream retries coalesce behind the active history read; only a new session starts at zero',t=>{
  const jobs:HistoryWorker[]=[];
  class HistoryWorker {
    after?:number;terminated=false;
    onmessage!:({data}:{data:unknown})=>void;
    postMessage({after}:{after:number}){this.after=after;jobs.push(this);}
    terminate(){this.terminated=true;}
    finish(start:number,end:number|null,chat:ChatLine[],session='one'){this.onmessage({data:{type:'live-history',session,start,end,chat}});}
  }
  const descriptor=Object.getOwnPropertyDescriptor(globalThis,'Worker');
  Object.defineProperty(globalThis,'Worker',{value:HistoryWorker,configurable:true});
  t.after(()=>{if(descriptor)Object.defineProperty(globalThis,'Worker',descriptor);else Reflect.deleteProperty(globalThis,'Worker');});

  let published:ChatLine[]=[];const history=new LiveHistory(lines=>{published=lines;});
  history.snapshot('one');
  for(let i=0;i<5;i++){history.reconnect();history.snapshot('one');}
  assert.deepEqual(jobs.map(j=>j.after),[0]);assert.equal(jobs[0].terminated,false);
  const prompt:ChatLine={event:'agent_prompt',session:'one',thread:'Theater',text:'Question',simulation_s:1,data:{submission:7,placement:'queued'}};
  jobs[0].finish(0,4096,[prompt]);assert.deepEqual(jobs.map(j=>j.after),[0,4096]);
  jobs[1].finish(4096,7400,[{...prompt,event:'agent_prompt_status',data:{submission:7,placement:'placed'}}]);
  assert.equal(published.length,1);assert.equal(published[0].data?.placement,'placed');
  history.snapshot('one');assert.equal(jobs.length,2);
  history.reconnect();history.snapshot('one');assert.equal(jobs[2].after,7400);
  history.reset();assert.equal(jobs[2].terminated,true);
  history.snapshot('two');assert.equal(jobs[3].after,0);
  jobs[2].finish(7400,8000,[prompt]);assert.equal(published.length,1);
  jobs[3].finish(0,null,[],'two');history.reconnect();history.snapshot('two');
  assert.equal(jobs.length,4,'a host without cursors is not asked for the whole file again');
  history.reset();
});
