import {AssistantEntry,SubmissionSettled,configure,defineDoc,defineExtension,defineTask,defineTool,type AgentChange,type ConversationId,type SettledSubmissionRecord,type TaskId,type Tx} from '@earendil-works/pi-durable';
import {obj,str} from '@earendil-works/pi-schema';

export const workerOwner=defineDoc<{requester?:ConversationId}>({kind:'commander.analysis-owner',version:1,scope:'conversation',history:'latest',fork:'initial',initial:()=>({}),checkpointWhen:()=>false});
const launchedJob=defineDoc<{id?:TaskId<null>}>({kind:'commander.analysis-launch',version:1,scope:'task',initial:()=>({}),checkpointWhen:()=>false});

type Job={question:string};
type Phase={phase:'start'}|{phase:'analyze';worker:ConversationId}|{phase:'collect';worker:ConversationId}|{phase:'report';text:string};
const analysisKind='commander.analysis';
const signalKey='done';

/** Restore the worker's model settings before a pending analysis turn can resume. */
export async function restoreAnalysisWorkers(tx:Tx,agent:AgentChange){
  const query={kind:analysisKind};
  for(let page=await tx.scanTasks(query,32);;page=await tx.scanTasks(query,32,page.next)){
    for(const job of page.items){
      if(job.state.status==='terminal'||job.abortRequested)continue;
      const {items:[worker]}=await tx.scanConversations({ownerTaskId:job.id},1);
      if(worker)await configure(tx,worker.id,agent);
    }
    if(!page.next)break;
  }
}

async function settledText(tx:Tx,settled:SettledSubmissionRecord|undefined){
  if(!settled)return 'Analysis worker could not finish.';
  if(settled.status==='done'&&settled.type==='input'){
    const answer=await tx.entry(AssistantEntry,settled.answer);
    const text=(answer?.model??[]).flatMap(m=>m.role==='assistant'?m.content.flatMap(b=>b.type==='text'?[b.text]:[]):[]).join('\n').trim().slice(0,6000);
    return text||'Analysis worker returned no text.';
  }
  return `Analysis worker did not answer (${settled.status==='unanswered'?settled.reason:settled.status}).`;
}

export function analysisJobs(options:{
  agent:()=>AgentChange;
  active:(id:ConversationId)=>Promise<boolean>;
  finished:(worker:ConversationId)=>void;
  report:(requester:ConversationId,jobId:TaskId<null>,text:string)=>Promise<void>;
  launched:(requester:ConversationId,jobId:TaskId<null>,question:string)=>Promise<void>;
}){
  const task=defineTask<Job,Phase,null>({
    name:analysisKind,version:2,initial:()=>({phase:'start'}),
    migrate:(input,checkpoint)=>({input:input as Job,checkpoint:checkpoint as Phase}),
    phases:{
      start:async(job,run,context)=>{
        const active=await options.active(run.conversationId);
        await run.commit(async tx=>{
          if(!active)return {status:'terminal',outcome:{status:'completed',result:null}};
          const worker=await tx.createConversation({ownership:{kind:'task',taskId:job.id}});
          await configure(tx,worker.id,options.agent());
          (await tx.doc(workerOwner,worker.id)).requester=run.conversationId;
          return {status:'running',checkpoint:{phase:'analyze',worker:worker.id}};
        },context);
      },
      analyze:async(job,run,context)=>{
        const {worker}=job.state.checkpoint;
        const child=(await run.conversation(worker,context))!;
        const report=(text:string)=>({status:'running',checkpoint:{phase:'report',text}} as const);
        if(!await options.active(run.conversationId)){
          try{await child.abort(context);}
          catch(e){if(context.abortSignal?.aborted)throw e;}
          finally{options.finished(worker);}
          await run.commit(()=>report('Analysis worker was cancelled.'),context);
          return;
        }
        const requestId=`analysis:${job.id}`;
        const outcome:{mode:'sleep'|'done'|'legacy'}={mode:'sleep'};
        await run.commit(async tx=>{
          outcome.mode='sleep';
          const existing=await tx.submissionByRequest(worker,requestId);
          if(existing){
            if(existing.status==='done'||existing.status==='unanswered'){
              outcome.mode='done';
              return report(await settledText(tx,existing));
            }
            if(existing.notify?.taskId===run.taskId&&existing.notify.key===signalKey){
              return {status:'sleeping',signals:[SubmissionSettled.key(signalKey)],checkpoint:{phase:'collect',worker}};
            }
            // Pre-v2 submission without notify still in flight: fall back to waiting once.
            outcome.mode='legacy';
            return undefined;
          }
          await child.admit(tx,{type:'input',requestId,content:job.input.question,notify:{taskId:run.taskId,key:signalKey}});
          return {status:'sleeping',signals:[SubmissionSettled.key(signalKey)],checkpoint:{phase:'collect',worker}};
        },context);
        if(outcome.mode==='done'){options.finished(worker);return;}
        if(outcome.mode==='sleep')return;
        let text='Analysis worker could not finish.';
        try{
          const submission=await child.submit({type:'input',requestId,content:job.input.question},context);
          const settled=await submission.wait(context);
          await run.commit(async tx=>report(await settledText(tx,settled)),context);
          return;
        }catch(e){if(context.abortSignal?.aborted)throw e;}
        finally{options.finished(worker);}
        await run.commit(()=>report(text),context);
      },
      collect:async(job,run,context)=>{
        const {worker}=job.state.checkpoint;
        const signal=await run.readSignal(SubmissionSettled,signalKey,context);
        const settled=signal?.kind==='value'?signal.value:undefined;
        options.finished(worker);
        await run.commit(async tx=>({status:'running',checkpoint:{phase:'report',text:await settledText(tx,settled)}}),context);
      },
      report:async(job,run,context)=>{
        await options.report(run.conversationId,job.id,JSON.stringify({job_id:job.id,question:job.input.question,result:job.state.checkpoint.text}));
        await run.commit(()=>({status:'terminal',outcome:{status:'completed',result:null}}),context);
      }
    },
    abort:(job,run,context)=>{
      if('worker' in job.state.checkpoint)options.finished(job.state.checkpoint.worker);
      return run.commit(()=>({status:'terminal',outcome:{status:'aborted'}}),context);
    }
  });
  const launch=defineTool({
    name:'delegate_analysis',description:'Give a read-only background worker one Sea Power analysis question. It can fetch your side’s plot or stock references and calculate in JavaScript. Returns a job ID now. Continue your turn; the answer arrives later in your feed.',
    parameters:obj({question:str({minLength:1,maxLength:4000})}),replay:'safe',
    execute:async({question},api,context)=>{
      if(!question.trim())throw Error('An analysis question is required');
      if(!await options.active(api.conversationId))throw Error('Commander is no longer active');
      // The background task belongs to the requesting conversation, not this tool call.
      const {job_id,created}=await api.commit(async tx=>{
        const saved=await tx.doc(launchedJob,api.taskId);
        if(saved.id!==undefined)return {job_id:saved.id,created:false};
        saved.id=await tx.createTask(task,{question},{ownership:{kind:'conversation'},background:true});
        return {job_id:saved.id,created:true};
      },context);
      if(created)await options.launched(api.conversationId,job_id,question);
      return {output:[{type:'text',text:JSON.stringify({job_id,status:'started'})}]};
    }
  });
  return defineExtension({name:'analysis-jobs',tools:[launch],tasks:[task]});
}
