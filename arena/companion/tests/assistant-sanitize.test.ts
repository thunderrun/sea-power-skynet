import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,mkdir,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import type {AssistantMessage,Model} from '@earendil-works/pi-ai';
import {createModels} from '@earendil-works/pi-ai/models';
import {fauxAssistantMessage,fauxProvider} from '@earendil-works/pi-ai/providers/faux';
import {AssistantMessageEventStream} from '@earendil-works/pi-ai/utils/event-stream';
import {sanitizeAssistantMessage,sanitizeAssistantText,sanitizeHistoryMessages} from '../host/assistant-sanitize.ts';
import {withModelDeadline} from '../host/model-deadline.ts';
import {LiveSession} from '../host/live.ts';
import {openTheater,type ChatLine} from '../host/theater.ts';
import {defaults} from './fixture-settings.ts';

const zeroUsage={input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}};
const stubModel:Model<'openai-completions'>={id:'gemini-4-neon',name:'Gemini 4 Neon',api:'openai-completions',provider:'github-copilot',
  baseUrl:'https://example.invalid',reasoning:true,input:['text'],cost:{input:0,output:0,cacheRead:0,cacheWrite:0},contextWindow:1_048_576,maxTokens:65_536};

test('sanitizeAssistantText trims trailing whitespace and strips leaked turn continuations without false positives',()=>{
  const clean=sanitizeAssistantText('CAP West reporting.\n\nHolding 04°36\'W barrier.');
  assert.deepEqual(clean,{text:'CAP West reporting.\n\nHolding 04°36\'W barrier.',truncated:false,changed:false});

  const trailing=sanitizeAssistantText('Standing by.\n\n\n\n');
  assert.deepEqual(trailing,{text:'Standing by.',truncated:false,changed:true});

  const leakedHistory=sanitizeAssistantText('A second Hawk launcher is identified. Standing by.\n\n\n\n\nhistory\nuser\nEvent notice\n{"scheduled_review_due":false,"triggering_events":[]}');
  assert.deepEqual(leakedHistory,{text:'A second Hawk launcher is identified. Standing by.',truncated:true,changed:true});

  const leakedReview=sanitizeAssistantText('Korshun 4 recovered. Standing by.\n\nuser\nScheduled review\n{"scheduled_review_due":true,"battlefield_delta":{}}');
  assert.deepEqual(leakedReview,{text:'Korshun 4 recovered. Standing by.',truncated:true,changed:true});

  const leakedBare=sanitizeAssistantText('Standing by.\n\nEvent notice\n{"scheduled_review_due":false}');
  assert.deepEqual(leakedBare,{text:'Standing by.',truncated:true,changed:true});
  const leakedUpdate=sanitizeAssistantText('Patrolling.\n\nTask update\n{"battlefield_delta":{}}');
  assert.deepEqual(leakedUpdate,{text:'Patrolling.',truncated:true,changed:true});

  const leakedAtZero=sanitizeAssistantText('user\nEvent notice\n{"scheduled_review_due":false}');
  assert.deepEqual(leakedAtZero,{text:'',truncated:true,changed:true});

  // Guard against O(N^2) backtracking on long runs of newlines without a leaked turn header.
  const started=performance.now();
  const huge=sanitizeAssistantText('Standing by.'+'\n'.repeat(60_000)+'end');
  assert.equal(huge.changed,false);
  assert.ok(performance.now()-started<250,'linear time on 60k consecutive newlines');
});

test('sanitizeAssistantMessage and sanitizeHistoryMessages preserve thinking signatures, tool calls, and clean references',()=>{
  const cleanMsg:AssistantMessage={role:'assistant',provider:'github-copilot',model:'gemini-4-neon',api:'openai-completions',stopReason:'stop',timestamp:1,usage:zeroUsage,
    content:[{type:'thinking',thinking:'Assess tracks.\n\n',thinkingSignature:'opaque-sig'},{type:'text',text:'Standing by.'},{type:'toolCall',id:'c1',name:'read_report',arguments:{}}]};
  assert.equal(sanitizeAssistantMessage(cleanMsg),cleanMsg);
  assert.equal(sanitizeHistoryMessages([cleanMsg]),undefined);

  const dirtyMsg:AssistantMessage={...cleanMsg,content:[
    cleanMsg.content[0],
    {type:'text',text:'Standing by.\n\n\nuser\nEvent notice\n{"scheduled_review_due":false}'},
    cleanMsg.content[2],
  ]};
  const cleaned=sanitizeAssistantMessage(dirtyMsg);
  assert.notEqual(cleaned,dirtyMsg);
  assert.equal(cleaned.content[0],cleanMsg.content[0]);
  assert.deepEqual(cleaned.content[1],{type:'text',text:'Standing by.'});
  assert.equal(cleaned.content[2],cleanMsg.content[2]);
  const repaired=sanitizeHistoryMessages([dirtyMsg]);
  assert.ok(repaired);
  assert.deepEqual((repaired[0] as AssistantMessage).content[1],{type:'text',text:'Standing by.'});
});

test('withModelDeadline sanitizes text_end and done messages without aborting the stream or dropping usage/signatures',async()=>{
  let aborted=false;
  const usage={input:1200,output:85,cacheRead:1000,cacheWrite:0,totalTokens:1285,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}};
  const baseModels={
    streamSimple(_model:Model<'openai-completions'>,_context:unknown,options?:{signal?:AbortSignal}){
      const stream=new AssistantMessageEventStream();
      const partial:AssistantMessage={role:'assistant',provider:stubModel.provider,model:stubModel.id,api:stubModel.api,stopReason:'stop',timestamp:1,usage:zeroUsage,content:[]};
      void (async()=>{
        options?.signal?.addEventListener('abort',()=>{aborted=true;});
        const thinking={type:'thinking' as const,thinking:'Check deck.',thinkingSignature:'encoded-reasoning-opaque'};
        partial.content.push(thinking);
        stream.push({type:'thinking_start',contentIndex:0,partial});
        stream.push({type:'thinking_end',contentIndex:0,content:thinking.thinking,partial});
        const text={type:'text' as const,text:'Korshun 4 recovered. Standing by.\n\n\n\nuser\nEvent notice\n{"scheduled_review_due":false}'};
        partial.content.push(text);
        stream.push({type:'text_start',contentIndex:1,partial});
        stream.push({type:'text_end',contentIndex:1,content:text.text,partial});
        partial.usage=usage;
        stream.push({type:'done',reason:'stop',message:partial});
        stream.end();
      })();
      return stream;
    },
  };
  const guarded=withModelDeadline(baseModels as never,5000);
  const events=[];
  const stream=guarded.streamSimple(stubModel,{messages:[]});
  for await(const e of stream)events.push(e);
  const result=await stream.result();
  assert.equal(aborted,false,'stream completes naturally without mid-stream abort');
  assert.equal(result.stopReason,'stop');
  assert.deepEqual(result.usage,usage,'final chunk usage is preserved');
  assert.deepEqual(result.content,[
    {type:'thinking',thinking:'Check deck.',thinkingSignature:'encoded-reasoning-opaque'},
    {type:'text',text:'Korshun 4 recovered. Standing by.'},
  ]);
  const textEnd=events.find(e=>e.type==='text_end');
  assert.equal(textEnd?.type==='text_end'?textEnd.content:undefined,'Korshun 4 recovered. Standing by.');
});

test('openTheater stores trimmed assistant replies so trailing newlines never compound in history',{timeout:10000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-sanitize-')),session='sanitize-fixture';await mkdir(join(dir,'matches'));
  const live=new LiveSession(dir,dir);live.state={phase:'live',title:'Sanitize fixture',briefing:'',description:'',session};
  live.snapshot={session_id:'link',scene_generation:1,snapshot_sequence:1,simulation_s:35,simulation_rate:1,contacts:[],own_units:[{actor_id:'A'}]};
  live.playEnabled=true;
  const models=createModels(),fake=fauxProvider({models:[{id:defaults.theater.model,reasoning:true}]});models.setProvider(fake.provider);
  const seenAssistantHistory:string[]=[];
  let turn=0;
  fake.setResponses([
    ()=>fauxAssistantMessage('Standing by.\n\n\n\n'),
    async({messages})=>{
      for(const m of messages)if(m.role==='assistant'){
        for(const b of m.content)if(b.type==='text')seenAssistantHistory.push(b.text);
      }
      turn++;
      return fauxAssistantMessage('Second turn clean.\n\nuser\nEvent notice\n{"scheduled_review_due":false}');
    },
  ]);
  const replies:string[]=[];
  const waitReplies=(count:number)=>new Promise<void>((ok,fail)=>{
    const timer=setTimeout(()=>fail(Error(`Expected ${count} replies, got ${replies.length}`)),4000);
    function onChat(line:ChatLine){
      if(line.event==='agent_reply'&&line.thread==='Theater'){
        replies.push(line.text);
        if(replies.length>=count){clearTimeout(timer);live.off('chat',onChat);ok();}
      }
    }
    live.on('chat',onChat);
  });
  const theater=await openTheater(live,dir,models,defaults,session,()=>0);
  try{
    const done=waitReplies(2);
    await theater.send('First prompt','p1');
    while(replies.length<1)await new Promise(r=>setTimeout(r,20));
    await theater.send('Second prompt','p2');
    await done;
    assert.equal(turn,1);
    assert.deepEqual(seenAssistantHistory,['Standing by.'],'prior assistant reply reached turn 2 without trailing newlines');
    assert.deepEqual(replies,['Standing by.','Second turn clean.']);
  }finally{await theater.close();live.close();await rm(dir,{recursive:true,force:true});}
});
