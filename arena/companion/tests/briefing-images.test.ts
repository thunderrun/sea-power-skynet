import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import type {Message,UserMessage} from '@earendil-works/pi-ai';
import {createModels} from '@earendil-works/pi-ai/models';
import {fauxAssistantMessage,fauxProvider,fauxToolCall} from '@earendil-works/pi-ai/providers/faux';
import {
  briefingPane,briefingPaneImages,extractBriefingImageKeys,parseBriefingXml,
  readStagedBriefingImages,readStagedBriefingImagesSync,
} from '../host/scenarios.ts';
import {LiveSession} from '../host/live.ts';
import {openTheater,type ChatLine} from '../host/theater.ts';
import {generateOpposingBrief} from '../host/opposing-brief-writer.ts';
import {deflateSync} from 'node:zlib';
import {prepareBriefingImageBlocks} from '../host/briefing-images.ts';
import {defaults} from './fixture-settings.ts';
import {fixtureReady,fixtureRendezvous} from './fixture-bridge.ts';

const tinyPng=Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c49444154789c636868680000030401814bd3d2100000000049454e44ae426082','hex');
const tinyJpeg=Buffer.from('ffd8ffe000104a46494600010200000100010000ffc00011080001000103002200011101021101ffdb00430006040506050406060506070706080a100a0a09090a140e0f0c1017141818171416161a1d251f1a1b231c1616202c20232627292a29191f2d302d283025282928ffdb0043010707070a080a130a0a13281a161a2828282828282828282828282828282828282828282828282828282828282828282828282828282828282828282828282828ffc4001f0000010501010101010100000000000000000102030405060708090a0bffc400b5100002010303020403050504040000017d01020300041105122131410613516107227114328191a1082342b1c11552d1f02433627282090a161718191a25262728292a3435363738393a434445464748494a535455565758595a636465666768696a737475767778797a838485868788898a92939495969798999aa2a3a4a5a6a7a8a9aab2b3b4b5b6b7b8b9bac2c3c4c5c6c7c8c9cad2d3d4d5d6d7d8d9dae1e2e3e4e5e6e7e8e9eaf1f2f3f4f5f6f7f8f9faffc4001f0100030101010101010101010000000000000102030405060708090a0bffc400b51100020102040403040705040400010277000102031104052131061241510761711322328108144291a1b1c109233352f0156272d10a162434e125f11718191a262728292a35363738393a434445464748494a535455565758595a636465666768696a737475767778797a82838485868788898a92939495969798999aa2a3a4a5a6a7a8a9aab2b3b4b5b6b7b8b9bac2c3c4c5c6c7c8c9cad2d3d4d5d6d7d8d9dae2e3e4e5e6e7e8e9eaf2f3f4f5f6f7f8f9faffda000c03000001110211003f0028a28a00ffd9','hex');

const blackBuckXml=`<Border xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation">
  <Grid>
    <Grid.OpacityMask><ImageBrush ImageSource="{Binding Assets[briefing_print_grain]}" Stretch="Fill"/></Grid.OpacityMask>
    <Image Source="{Binding Assets[ts_banner]}" Width="250"/>
    <Image Source="{Binding Assets[paper_wear]}" IsHitTestVisible="False"/>
    <Image Source="{Binding Assets[faint_stamp]}" Opacity="0.25"/>
    <!-- <Image Source="{Binding Assets[Commented_Out]}"/> -->
    <StackPanel>
      <TextBlock>5. 55 Squadron tanker plan is attached in Ref A.</TextBlock>
      <TextBlock>REFERENCE A - TANKER PLAN</TextBlock>
      <Image Source="{Binding Assets[Attachment_A_Tanker_Plan]}" Stretch="Uniform"/>
      <TextBlock Text="SECRET"/>
    </StackPanel>
  </Grid>
</Border>`;

test('briefing XML parser extracts substantive inline images and ignores decorative stamps and brushes',()=>{
  assert.deepEqual(extractBriefingImageKeys(blackBuckXml),['Attachment_A_Tanker_Plan']);
  assert.equal(
    parseBriefingXml(blackBuckXml),
    '5. 55 Squadron tanker plan is attached in Ref A.\n\nREFERENCE A - TANKER PLAN\n\n[Briefing image: Attachment_A_Tanker_Plan]\n\nSECRET',
  );
  // Decorative-only briefings stay identical to plain text extraction.
  const decorativeOnly='<Grid><Image Source="{Binding Assets[ts_banner]}"/><TextBlock Text="Orders here."/></Grid>';
  assert.deepEqual(extractBriefingImageKeys(decorativeOnly),[]);
  assert.equal(parseBriefingXml(decorativeOnly),'Orders here.');
});

test('staged and stock inline briefing image readers validate magic bytes and reject symlinks or traversal',async t=>{
  const root=await mkdtemp(join(tmpdir(),'sp-brief-img-'));
  t.after(()=>rm(root,{recursive:true,force:true}));

  // Staged directory
  const staged=join(root,'staged'),assets=join(staged,'briefing-assets');
  await mkdir(assets,{recursive:true});
  await writeFile(join(assets,'00-Attachment_A_Tanker_Plan.png'),tinyPng);
  await writeFile(join(assets,'01-bad.jpg'),Buffer.from('not-a-jpeg'));
  const outside=join(root,'secret.png');
  await writeFile(outside,tinyPng);
  await symlink(outside,join(assets,'02-link.png'));
  await writeFile(join(staged,'briefing-images'),[
    'Attachment_A_Tanker_Plan\t00-Attachment_A_Tanker_Plan.png\timage/png',
    'Bad_Jpeg\t01-bad.jpg\timage/jpeg',
    'Linked\t02-link.png\timage/png',
    'Traversal\t../secret.png\timage/png',
    'ts_banner\t00-Attachment_A_Tanker_Plan.png\timage/png',
  ].join('\n'));

  const expected=[{key:'Attachment_A_Tanker_Plan',mimeType:'image/png',data:tinyPng.toString('base64')}];
  assert.deepEqual(await readStagedBriefingImages(staged),expected);
  assert.deepEqual(readStagedBriefingImagesSync(staged),expected);

  // Stock fallback
  const game=join(root,'game');
  const missionRel='missions/Campaign Scenarios/South Atlantic 1982/Operation Blackbuck 1.ini';
  const briefingDir=join(game,'Sea Power_Data/StreamingAssets/original',missionRel.slice(0,-4)+'_briefing');
  await mkdir(briefingDir,{recursive:true});
  await writeFile(join(briefingDir,'BriefingText_en.xml'),blackBuckXml);
  await writeFile(join(briefingDir,'Attachment_A_Tanker_Plan.png'),tinyPng);
  assert.match(await briefingPane(game,missionRel),/\[Briefing image: Attachment_A_Tanker_Plan\]/);
  assert.deepEqual(await briefingPaneImages(game,missionRel),expected);
});

test('LiveSession loads staged briefing images without embedding them in LiveState and clears them on menu',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-live-img-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const offer=fixtureRendezvous(dir),red=join(offer,'opponent');
  await mkdir(join(offer,'briefing-assets'),{recursive:true});
  await mkdir(red,{recursive:true});
  await writeFile(join(offer,'briefing.xml'),blackBuckXml);
  await writeFile(join(offer,'briefing-assets','00-Attachment_A_Tanker_Plan.png'),tinyPng);
  await writeFile(join(offer,'briefing-images'),'Attachment_A_Tanker_Plan\t00-Attachment_A_Tanker_Plan.png\timage/png\n');
  await writeFile(join(offer,'preview'),'briefing\nOperation%20Blackbuck%201\nStrike%20Stanley\nmissions%2FBlackbuck.ini\n');
  await fixtureReady(offer,'a'.repeat(32));

  const player=new LiveSession(dir,dir);
  const opposing=new LiveSession(dir,dir,()=>player.presentationDirectory);
  t.after(async()=>{await player.close();await opposing.close();});

  await player.scan();
  await opposing.scan();
  assert.equal(player.briefingImages.length,1);
  assert.equal(player.briefingImages[0].key,'Attachment_A_Tanker_Plan');
  assert.equal(opposing.briefingImages.length,0,'opposing LiveSession does not duplicate player inline briefing images');
  assert.ok(!JSON.stringify(player.state).includes(tinyPng.toString('base64')),'LiveState SSE payload stays free of base64 image bytes');

  await writeFile(join(offer,'preview'),'menu\n\n\n\n');
  await player.scan();
  assert.deepEqual(player.briefingImages,[]);
});

test('openTheater attaches briefing images only to multimodal models, keeps them across turns, and shares them with analysis workers',{timeout:10000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-theater-img-'));
  await mkdir(join(dir,'matches'));
  const live=new LiveSession(dir,dir);
  live.state={phase:'live',title:'Operation Blackbuck 1',description:'Strike Stanley',briefing:'Ref A attached.\n\n[Briefing image: Attachment_A_Tanker_Plan]',session:'blackbuck'};
  live.briefingImages=[{key:'Attachment_A_Tanker_Plan',mimeType:'image/png',data:tinyPng.toString('base64')}];
  live.snapshot={
    session_id:'wire-bb',simulation_s:10,simulation_rate:1,snapshot_sequence:1,contacts:[],
    own_units:[{actor_id:'VULCAN-1',kind:3,identity:{display_name:'XM607',class_label:'Vulcan B.2'}}],
  };
  live.playEnabled=true;

  const models=createModels();
  const fake=fauxProvider({
    models:[
      {id:defaults.theater.model,reasoning:true,input:['text','image']},
      {id:defaults.fleet.model,reasoning:true,input:['text']},
    ],
  });
  models.setProvider(fake.provider);

  const seen:{modelId:string;messages:Message[]}[]=[];
  let theaterStep=0;
  fake.setResponses(Array.from({length:12},()=> (context,_opts,_state,model)=>{
    seen.push({modelId:model.id,messages:context.messages});
    if(model.id===defaults.theater.model){
      const firstUser=context.messages.find(m=>m.role==='user') as UserMessage|undefined;
      const isWorker=Array.isArray(firstUser?.content)
        ?firstUser.content.some(b=>b.type==='text'&&b.text.includes('Compute tanker leg'))
        :typeof firstUser?.content==='string'&&firstUser.content.includes('Compute tanker leg');
      if(isWorker)return fauxAssistantMessage('Tanker leg analysis done.');
      switch(theaterStep++){
        case 0:return fauxAssistantMessage(fauxToolCall('assign_task_group',{name:'Strike',actors:['VULCAN-1'],order:'Follow Ref A.'}),{stopReason:'toolUse'});
        case 1:return fauxAssistantMessage(fauxToolCall('delegate_analysis',{question:'Compute tanker leg'}),{stopReason:'toolUse'});
        default:return fauxAssistantMessage('Theater ready.');
      }
    }
    return fauxAssistantMessage('Task group ready.');
  }));

  const theater=await openTheater(live,dir,models,defaults,'blackbuck');
  t.after(async()=>{await theater.close();await live.close();await rm(dir,{recursive:true,force:true});});

  const waitReply=(thread:string,count:number)=>new Promise<void>((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error(`Timed out waiting for ${thread} reply #${count}`)),6000);
    const check=()=>{
      if(live.chat.filter(l=>l.event==='agent_reply'&&l.thread===thread).length>=count){
        clearTimeout(timer);live.off('chat',check);resolve();
      }
    };
    live.on('chat',check);check();
  });

  await theater.send('Review Ref A and assign Strike.','turn-1');
  await Promise.all([waitReply('Theater',1),waitReply('Strike',1)]);
  await theater.send('Confirm second turn keeps image prefix.','turn-2');
  await waitReply('Theater',2);

  const imageBlocks=(m:Message)=>m.role==='user'&&Array.isArray(m.content)?m.content.filter(b=>b.type==='image'):[];

  // Theater (multimodal) requests: every request carries the image in the first user message, never in system.
  const theaterCalls=seen.filter(s=>s.modelId===defaults.theater.model);
  assert.ok(theaterCalls.length>=3);
  for(const call of theaterCalls){
    assert.ok(call.messages.every(m=>m.role!=='system'||typeof m.content==='string'||m.content.every(b=>b.type==='text')));
    const firstUserIdx=call.messages.findIndex(m=>m.role==='user');
    assert.equal(firstUserIdx,1);
    const imgs=imageBlocks(call.messages[firstUserIdx]);
    assert.equal(imgs.length,1);
    assert.equal(imgs[0].mimeType,'image/png');
    assert.equal(imgs[0].data,tinyPng.toString('base64'));
    // No duplicate images in later user messages.
    for(let i=firstUserIdx+1;i<call.messages.length;i++)assert.equal(imageBlocks(call.messages[i]).length,0);
  }

  // Analysis worker (multimodal Theater model) also received the briefing image.
  const workerCalls=theaterCalls.filter(call=>{
    const u=call.messages.find(m=>m.role==='user');
    return u?.role==='user'&&Array.isArray(u.content)&&u.content.some(b=>b.type==='text'&&b.text.includes('Compute tanker leg'));
  });
  assert.equal(workerCalls.length,1,'analysis worker received briefing image');

  // Task commander (text-only fleet model) did NOT receive any image blocks.
  const fleetCalls=seen.filter(s=>s.modelId===defaults.fleet.model);
  assert.ok(fleetCalls.length>=1);
  for(const call of fleetCalls){
    for(const m of call.messages)assert.equal(imageBlocks(m).length,0,'text-only role must not receive image blocks');
  }
});

test('generateOpposingBrief includes inline briefing images only when the writer model supports images',async()=>{
  const models=createModels();
  const fake=fauxProvider({
    models:[
      {id:'vision-writer',reasoning:false,input:['text','image']},
      {id:'text-writer',reasoning:false,input:['text']},
    ],
  });
  models.setProvider(fake.provider);

  const seen:UserMessage['content'][]=[];
  fake.setResponses([
    ctx=>{seen.push((ctx.messages.findLast(m=>m.role==='user') as UserMessage).content);return fauxAssistantMessage('Defend Stanley airfield against long-range bombers.');},
    ctx=>{seen.push((ctx.messages.findLast(m=>m.role==='user') as UserMessage).content);return fauxAssistantMessage('Defend Stanley airfield.');},
  ]);

  const images=[{key:'Attachment_A_Tanker_Plan',mimeType:'image/jpeg' as const,data:tinyJpeg.toString('base64')}];
  const visionSettings={...defaults,theater:{...defaults.theater,provider:'faux',model:'vision-writer',effort:'default' as const}};
  const textSettings={...defaults,theater:{...defaults.theater,provider:'faux',model:'text-writer',effort:'default' as const}};

  const visionBrief=await generateOpposingBrief({models,settings:visionSettings,input:{title:'Operation Blackbuck 1'},images});
  assert.equal(visionBrief,'Defend Stanley airfield against long-range bombers.');
  assert.ok(Array.isArray(seen[0]));
  const img=seen[0].find(b=>b.type==='image');
  assert.deepEqual(img,{type:'image',mimeType:'image/jpeg',data:tinyJpeg.toString('base64')});

  const textBrief=await generateOpposingBrief({models,settings:textSettings,input:{title:'Operation Blackbuck 1'},images});
  assert.equal(textBrief,'Defend Stanley airfield.');
  assert.equal(typeof seen[1],'string');
});

function solidPng(width:number,height:number){
  const crc32=(buf:Buffer)=>{let c=0xffffffff;for(const b of buf){c^=b;for(let i=0;i<8;i++)c=(c>>>1)^(c&1?0xedb88320:0);}return (c^0xffffffff)>>>0;};
  const chunk=(type:string,data:Buffer)=>{
    const len=Buffer.alloc(4);len.writeUInt32BE(data.length);
    const t=Buffer.from(type),crc=Buffer.alloc(4);crc.writeUInt32BE(crc32(Buffer.concat([t,data])));
    return Buffer.concat([len,t,data,crc]);
  };
  const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(width,0);ihdr.writeUInt32BE(height,4);ihdr[8]=8;ihdr[9]=2;
  const rows=Array.from({length:height},()=>Buffer.alloc(1+width*3,64));
  for(const row of rows)row[0]=0;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',ihdr),chunk('IDAT',deflateSync(Buffer.concat(rows))),chunk('IEND',Buffer.alloc(0))]);
}

test('prepareBriefingImageBlocks resizes oversized images to model limits, caches results, and omits corrupt images',async()=>{
  const models=createModels();
  const fake=fauxProvider({models:[{id:'tight-vlm',reasoning:false,input:['text','image']}]});
  models.setProvider(fake.provider);
  const tightModel={...models.getModel('faux','tight-vlm')!,inputLimits:{images:{resize:{maxWidth:32,maxHeight:32,maxBytes:100_000}}}};
  const images=[
    {key:'Oversized_Chart',mimeType:'image/png' as const,data:solidPng(96,48).toString('base64')},
    {key:'Corrupt_Scan',mimeType:'image/png' as const,data:Buffer.from('89504e470d0a1a0a00000000','hex').toString('base64')},
  ];
  const first=await prepareBriefingImageBlocks(images,tightModel);
  const second=await prepareBriefingImageBlocks(images,tightModel);
  assert.equal(first,second,'fitted blocks are cached per (images, limits)');
  assert.equal(first.length,3);
  assert.equal(first[0].type,'text');
  assert.match(first[0].text,/Resized from 96x48 to 32x16/);
  assert.equal(first[1].type,'image');
  assert.notEqual(first[1].data,images[0].data);
  assert.equal(first[2].type,'text');
  assert.match(first[2].text,/Corrupt_Scan.*cannot be prepared/i);
});

test('openTheater never attaches player inline briefing images to Opposing Commander turns',{timeout:10000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-opp-no-img-'));
  await mkdir(join(dir,'matches'));
  const opposing=new LiveSession(dir,dir,()=>dir);
  opposing.state={phase:'live',title:'Operation Blackbuck 1',description:'Strike Stanley',briefing:'Defend Stanley airfield.',session:'opp-blackbuck'};
  // Even if briefingImages were populated directly, Opposing Theater must never attach player images.
  opposing.briefingImages=[{key:'Attachment_A_Tanker_Plan',mimeType:'image/png',data:tinyPng.toString('base64')}];
  opposing.snapshot={
    session_id:'wire-opp',simulation_s:10,simulation_rate:1,snapshot_sequence:1,contacts:[],
    own_units:[{actor_id:'SAM-1',kind:4,identity:{display_name:'Roland 1',class_label:'Roland'}}],
  };
  opposing.playEnabled=true;

  const models=createModels();
  const fake=fauxProvider({models:[{id:defaults.theater.model,reasoning:false,input:['text','image']}]});
  models.setProvider(fake.provider);
  const seen:Message[][]= [];
  fake.setResponses([ctx=>{seen.push(ctx.messages.slice());return fauxAssistantMessage('Defenses ready.');}]);

  const theater=await openTheater(opposing,dir,models,defaults,'opp-blackbuck');
  t.after(async()=>{await theater.close();await opposing.close();await rm(dir,{recursive:true,force:true});});
  await theater.send('Report readiness.','opp-turn-1');
  const deadline=Date.now()+4000;
  while(!seen.length&&Date.now()<deadline)await new Promise(r=>setTimeout(r,20));
  assert.ok(seen.length>=1,'opposing theater took a turn');
  const hasImage=seen[0].some(m=>m.role==='user'&&Array.isArray(m.content)&&m.content.some(b=>b.type==='image'));
  assert.equal(hasImage,false,'Opposing Commander must not receive player inline briefing images');
});
