import type {ServerResponse} from 'node:http';

/** One browser owns this queue. A large initial picture is not evidence that the reader is slow. */
export function browserEvents(res:ServerResponse){
  type Entry={kind:string;text:string;backlogBytes:number;replaceable:boolean};
  const queue:Entry[]=[];
  const backlogLimit=1024*1024;
  let initial=true,blocked=false,queuedBytes=0,largeEventQueued=false,timer:NodeJS.Timeout|undefined;

  function write(text:string){
    blocked=!res.write(text);
    if(blocked)timer=setTimeout(()=>res.destroy(),30_000).unref();
  }
  function drain(){
    clearTimeout(timer);blocked=false;
    while(!blocked&&queue.length&&!res.destroyed){
      const entry=queue.shift()!;
      if(entry.backlogBytes>backlogLimit)largeEventQueued=false;
      else queuedBytes-=entry.backlogBytes;
      write(entry.text);
    }
  }
  res.on('drain',drain);
  res.once('close',()=>{clearTimeout(timer);res.off('drain',drain);queue.length=0;});

  function enqueue(kind:string,text:string){
    if(res.destroyed||res.writableEnded)return;
    if(!blocked){write(text);return;}
    // Keep the finite bootstrap in order, then at most one waiting full snapshot per side.
    // Put its replacement at the tail so it cannot jump ahead of a state transition.
    const replaceable=!initial&&(kind==='snapshot'||kind==='opponent_snapshot');
    if(replaceable){
      const old=queue.findIndex(e=>e.replaceable&&e.kind===kind);
      if(old!==-1)queue.splice(old,1);
    }
    const backlogBytes=initial||replaceable?0:Buffer.byteLength(text);
    // Reserve room for one oversized reliable event regardless of where it lands in the burst.
    const large=backlogBytes>backlogLimit;
    if(queue.length>=256||(large?largeEventQueued:queuedBytes+backlogBytes>backlogLimit)){res.destroy();return;}
    queue.push({kind,text,backlogBytes,replaceable});
    if(large)largeEventQueued=true;else queuedBytes+=backlogBytes;
  }
  function send(kind:string,value:unknown){
    if(res.destroyed||res.writableEnded)return;
    enqueue(kind,`event: ${kind}\ndata: ${JSON.stringify(value)}\n\n`);
  }
  return {send,sendRaw:enqueue,finishBootstrap(){initial=false;}};
}
