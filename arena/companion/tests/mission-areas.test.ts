import assert from 'node:assert/strict';import test from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {createModels} from '@earendil-works/pi-ai/models';import {fauxProvider,fauxAssistantMessage,fauxToolCall} from '@earendil-works/pi-ai/providers/faux';
import {LiveSession} from '../host/live.ts';import {openTheater,type ChatLine} from '../host/theater.ts';
import {defaults} from './fixture-settings.ts';import type {Row} from '../shared/replay.ts';import {fixtureBridge} from './fixture-bridge.ts';

test('a later order resolves to a published area whose moving center does not establish arrival',{timeout:10000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sp-mission-areas-')),live=new LiveSession(dir,dir);
  const bridge=await fixtureBridge(live,dir);let theater:Awaited<ReturnType<typeof openTheater>>|undefined;
  try{
    const before={latitude_deg:50,longitude_deg:3},stationary={latitude_deg:50,longitude_deg:4};
    const frame=(seq:number)=>({session_id:'areas-link',scene_generation:1,execution_profile_id:'fixture-profile',simulation_s:seq,snapshot_sequence:seq,simulation_rate:1,
      contacts:[],own_units:[{actor_id:'survey-boat',position:stationary}],player_objectives:{entries:[{text_chunks:['Complete the survey.'],state:1}]},
      mission_reports:seq===1?[]:[{kind:'message',text_chunks:['Proceed to Glass Cove.']}],mission_areas:{known:true,reason_code:'native_side_area_centers',entries:[
        {area_id:'area-2',label:'Harbor',center:stationary,moving:false,completed:true},
         {area_id:'area-7',label:'Glass Cove',center:seq<3?before:stationary,radius_nmi:3.5,moving:true,completed:false}]}});
    await bridge.observation(frame(1));live.playEnabled=true;
    const models=createModels(),fake=fauxProvider({models:[{id:defaults.theater.model,reasoning:true}]});models.setProvider(fake.provider);
    const call=(name:string,args:Row={})=>fauxAssistantMessage(fauxToolCall(name,args),{stopReason:'toolUse'});
    let step=0,resolved:string|undefined;const received:Row[]=[];
    fake.setResponses(Array.from({length:6},()=>async(context)=>{
      const last=context.messages.at(-1),text=last?.role==='toolResult'&&last.content.find(b=>b.type==='text');
      const packet=text&&JSON.parse(text.text);if(packet)received.push(packet);
      switch(step++){
        case 0:return call('read_changes');
        case 1:await bridge.observation(frame(2));return call('read_report');
        case 2:{const order=packet.mission_reports[0].text;
          resolved=Object.entries<Row>(packet.mission_areas.by_id).find(([,area])=>area.label&&order.includes(area.label))?.[0];
           return call('read_changes',{since:packet.snapshot_sequence});}
        case 3:await bridge.observation(frame(3));return call('read_changes',{since:2});
        case 4:return call('read_report');
        default:return fauxAssistantMessage('Area update read.');
      }
    }));
    const done=new Promise<void>(ok=>{function finished(l:ChatLine){if(l.thread==='Theater'&&l.event==='agent_reply'){live.off('chat',finished);ok();}}live.on('chat',finished);});
    theater=await openTheater(live,dir,models,defaults,live.state.session!);await theater.send('Resolve the area in the later order.','area-fixture');await done;
    const [opening,order,orderDelta,update,full]=received;assert.deepEqual(opening.battlefield_baseline.state.mission_reports,[]);
    assert.equal(resolved,'area-7');assert.deepEqual(order.mission_areas.by_id[resolved],{label:'Glass Cove',center:before,radius_nmi:3.5,moving:true,completed:false});
    assert.equal(order.mission_areas.by_id['area-2'].radius_nmi,null);
    assert.equal(orderDelta.battlefield_delta.base_snapshot_sequence,order.snapshot_sequence);
    assert.deepEqual(orderDelta.battlefield_delta.state_changes,{}); // Full read at 2 already supplied the new order.
    assert.deepEqual(update.battlefield_delta.state_changes,{patch:{mission_areas:{patch:{by_id:{patch:{[resolved]:{patch:{center:{set:{longitude_deg:4}}}}}}}}}});
    const area=full.mission_areas.by_id[resolved];assert.deepEqual(area.center,full.own_units[0].position);assert.equal(area.completed,false);assert.equal(full.objectives[0].state,1);
    t.diagnostic('Later order “Proceed to Glass Cove.” resolved to area-7. Only center longitude changed (3° → 4°). Center coincided with the stationary boat; area incomplete, survey objective active.');
  }finally{await theater?.close();live.close();bridge.socket.destroy();await rm(dir,{recursive:true,force:true});}
});
