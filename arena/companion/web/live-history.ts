import {promptKey,type ChatLine} from '../shared/chat.ts';

/** One independent recording cursor per side. A stream retry must not restart an in-flight trace read. */
export class LiveHistory {
  private worker?:Worker;
  private after:number|null=0;
  private requested=true;
  private retryAt=0;
  private recorded:ChatLine[]=[];
  private prompts=new Map<string,number>();
  private publish:(lines:ChatLine[])=>void;
  constructor(publish:(lines:ChatLine[])=>void){this.publish=publish;}
  reconnect(){this.requested=true;}
  reset(){
    this.worker?.terminate();this.worker=undefined;this.after=0;this.recorded=[];this.prompts.clear();
    this.requested=true;this.retryAt=0;
  }
  snapshot(session:string){
    // A still-running host without byte cursors can supply one complete read per session.
    if(this.worker||!this.requested||this.after===null||Date.now()<this.retryAt)return;
    const worker=new Worker(new URL('./replay.worker.ts',import.meta.url),{type:'module'});
    this.worker=worker;this.requested=false;
    const failed=()=>{
      if(this.worker!==worker)return;
      worker.terminate();this.worker=undefined;this.requested=true;this.retryAt=Date.now()+15000;
    };
    worker.onerror=failed;
    worker.onmessage=({data})=>{
      if(this.worker!==worker)return;
      if(data.type!=='live-history'||data.session!==session||(data.start!==0&&data.start!==this.after)||
        (data.end!==null&&(!Number.isSafeInteger(data.end)||data.end<data.start))){failed();return;}
      if(data.start===0){this.recorded=[];this.prompts.clear();}
      for(const row of data.chat as ChatLine[]){
        const key=promptKey(row);
        if(row.event==='agent_prompt_status'){
          const index=key===undefined?undefined:this.prompts.get(key);
          if(index!==undefined){const prompt=this.recorded[index];this.recorded[index]={...prompt,data:{...prompt.data,...row.data}};}
        }else{
          if(row.event==='agent_prompt'&&key!==undefined)this.prompts.set(key,this.recorded.length);
          this.recorded.push(row);
        }
      }
      this.after=data.end;
      if(data.chat.length||data.start===0)this.publish(this.recorded);
      worker.terminate();this.worker=undefined;
      if(this.requested)this.snapshot(session);
    };
    worker.postMessage({type:'live-history',session,after:this.after});
  }
}
