import assert from 'node:assert/strict';
import {test} from 'node:test';
import {promptAddress,replyAddress,sentMessageAddress,structuredPrompt,type ChatLine} from '../shared/chat.ts';
import {activity,collapseActivity,eventFact,messagePreview,reviewText} from '../web/chat-display.ts';
import {commanderNameColor,taskFeedColor} from '../shared/commander-colors.ts';
import {indexTrace} from '../shared/replay.ts';
import {activityCounts,commanderReceipt,orderAction,receiptLabel,reportedReceipt} from '../shared/feed-display.ts';

const prompt:ChatLine={event:'agent_prompt',thread:'Theater',session:'fixture',simulation_s:74,text:'Check the current report.\n{"scheduled_review_due":false}'};

test('message participants keep their own colors in live and replay, independent of the receiving thread',async()=>{
  const group='Sovremennyy Strike Group';
  const message={...prompt,simulation_s:63,text:`From ${group}: Holding position.`,data:{sender:group,submission:5}};
  const sent={...message,event:'agent_tool',thread:group,text:'send_message',data:{to:'Theater',submission:5,message:'Holding position.'}};
  const player={...prompt,simulation_s:64,text:'Report status.',data:{sender:'Operator',submission:6}};
  const reply={...player,event:'agent_reply',simulation_s:65,text:'Holding position.',data:{submission:6}};
  const live=[sentMessageAddress(sent),promptAddress(message.thread,message.data.sender),promptAddress(player.thread,player.data.sender),replyAddress(reply.thread,player.data.sender)];
  assert.deepEqual(live,[{sender:group,recipient:'Theater'},{sender:group,recipient:'Theater'},
    {sender:'Player',recipient:'Theater'},{sender:'Theater',recipient:'Player'}]);
  const {marks}=await indexTrace(new Blob([sent,message,player,reply].map(row=>JSON.stringify(row)+'\n')));
  assert.deepEqual(marks.map(mark=>mark.address),live);
  assert.equal(commanderNameColor(group),taskFeedColor(group));
  assert.equal(commanderNameColor(group,true),taskFeedColor(group,true));
  assert.notEqual(commanderNameColor(group),commanderNameColor(group,true));
  for(const opposing of [false,true]){
    assert.equal(commanderNameColor('Theater',opposing),'#e2e3e5');
    assert.equal(commanderNameColor('Player',opposing),'#94c6e8');
    assert.equal(commanderNameColor('Unknown sender',opposing),undefined);
  }
});

test('routine receipts give the same factual event to the commander and replay; a refusal retains its reason',()=>{
  for(const [reason_code,event] of [['native_recovery_ordered_not_landed','Recovery ordered'],['native_contact_request_admitted_not_launch','Engagement accepted'],['native_prepared_launch_authorized_not_airborne','Launch authorized']]){
    const row={stage:8,task_id:'task-1',reason_code};assert.equal(receiptLabel(row),event);assert.deepEqual(reportedReceipt(row),{stage:8,task_id:'task-1',event});
  }
  const refusal={stage:10,reason_code:'waypoint_anchor_changed'};assert.equal(reportedReceipt(refusal),refusal);
  const admission={stage:10,command_id:'cmd-1',simulation_s:5,reason_code:'native_route_partial_admission',route_admission_failure:{leg_number:3,detail:'native_attack_waypoint_refused'}};
  assert.deepEqual(commanderReceipt(admission).route_admission_failure,admission.route_admission_failure);
});

test('only automatic inputs and tools are collapsed; operator and peer messages stay readable',()=>{
  assert.equal(activity({...prompt,data:{sender:'Operator'}}),undefined);
  assert.equal(activity({...prompt,data:{sender:'Survey'}}),undefined);
  assert.equal(activity({...prompt,data:{sender:'Mission clock'}})?.title,'Scheduled review');
  assert.equal(activity({...prompt,data:{sender:'Review clock',review_kind:'idle'}})?.title,'Idle review');
  assert.deepEqual(activity({...prompt,event:'agent_tool',text:'read_player_report'}),{title:'Theater · Read player report',context:undefined});
  assert.deepEqual(activity({...prompt,event:'agent_tool',text:'read_report'}),{title:'Theater · Read report',context:undefined});
  assert.equal(activity({...prompt,event:'agent_tool',text:'flight_deck',data:{actor_name:'Carrier',requested:{actor_id:'ship-1',op:'authorize_launch'}}})?.title,
    'Carrier · Authorize prepared launch');
  assert.deepEqual(activity({...prompt,event:'agent_tool',text:'flight_deck',data:{actor_name:'Carrier',requested:{op:'launch',hold:true},
    native_receipt:{stage:8,reason_code:'native_aircraft_preparation_queued_for_hold'}}}),
    {title:'Carrier · Prepare and hold aircraft',context:'Preparation queued; launch held'});
  assert.equal(orderAction({kind:7,setting_id:'launch-aircraft',setting_value:'hold'}),'Prepare and hold aircraft');
  assert.deepEqual(activity({...prompt,event:'agent_tool',text:'act',data:{actor_name:'Lockwood',requested:{actor_id:'ship-1',op:'visual_identify'},
    native_receipt:{stage:8,reason_code:'native_setting_order_returned_check_observation'}}}),
  {title:'Lockwood · Request visual identification',context:'Setting sent'});
  for(const name of ['plan','plan_waypoints'])
    assert.equal(activity({...prompt,event:'agent_tool',text:name})?.title,'Theater · Plan waypoints');
  for(const name of ['act','take_action'])
    assert.equal(activity({...prompt,event:'agent_tool',text:name})?.title,'Theater · Issue action');
});

test('replay labels distinguish the native wire forms of immediate weapon orders',async()=>{
  const commands=[{track_id:'track-1'},{track_id:'track-1',weapon_id:'store'},
    {weapon_id:'store',waypoints:[{latitude_deg:3,longitude_deg:5}]},{weapon_id:'store'}];
  const trace=await indexTrace(new Blob(commands.map(body=>JSON.stringify({command:{kind:5,actor_id:'A',...body},actor_name:'Survey'})+'\n')));
  assert.deepEqual(trace.marks.map(m=>m.label),['Attack track','Engage track','Engage point','Deploy store'].map(label=>`Survey · ${label}`));
});

test('the live feed and replay distinguish starting and stopping submarine evasion',async()=>{
  const orders=['start','stop'].map(setting_value=>({kind:7,actor_id:'A',setting_id:'evade',setting_value}));
  const labels=['Patrol boat · Evade torpedo','Patrol boat · Stop torpedo evasion'];
  const trace=await indexTrace(new Blob(orders.map(command=>JSON.stringify({command,actor_name:'Patrol boat'})+'\n')));
  assert.deepEqual(trace.marks.map(m=>m.label),labels);
  assert.deepEqual(orders.map(c=>activity({...prompt,event:'agent_tool',text:'evade',data:{actor_name:'Patrol boat',requested:{actor_id:'A',state:c.setting_value}}})?.title),labels);
  assert.equal(commanderReceipt({stage:10,reason_code:'native_no_threatening_torpedo'}).event,'No current torpedo threat');
});

test('event disclosures use recorded facts and keep unfamiliar input text intact',()=>{
  const event={kind:'objective_changed',name:'Survey harbor',state:'complete',simulation_s:74};
  const display=activity({...prompt,data:{sender:'Game events',triggering_events:[event]}});
  assert.equal(display?.context,'1 event');
  assert.deepEqual(display?.events?.map(eventFact),[{title:'Objective changed',subject:'Survey harbor',change:'complete',at:74,body:undefined}]);
  assert.deepEqual(reviewText(prompt.text),{heading:'Check the current report.',packet:{scheduled_review_due:false}});
  assert.deepEqual(reviewText('An older input\nthat is not a packet'),{heading:'An older input\nthat is not a packet'});
});

test('consecutive activity sums across commanders and keeps replies and peer messages inline',async()=>{
  const tool=(thread:string,text:string)=>({...prompt,event:'agent_tool',thread,text}) as ChatLine;
  const events={...prompt,data:{sender:'Game events',triggering_events:[{kind:'first'},{kind:'second'}]}};
  const peer={...tool('Carrier Strike','send_message'),data:{to:'Theater',message:'Holding position.'}};
  const reply={...prompt,event:'agent_reply',text:'Orders still stand.'} as const;
  const chat=[events,tool('Carrier Screen','contact_info'),tool('Carrier Strike','plan'),tool('Theater','contact_info'),
    tool('Carrier Screen','plan_waypoints'),tool('Carrier Strike','contact_info'),peer,tool('Carrier Screen','read_report'),reply];
  const {marks}=await indexTrace(new Blob(chat.map(row=>JSON.stringify(row)+'\n')));
  const live=collapseActivity(chat,activityCounts),replay=collapseActivity(marks,mark=>mark.activity,mark=>mark.scene);
  for(const rows of [live,replay]){
    assert.deepEqual(rows.map(row=>row.group?.records.length??0),[6,0,1,0]);
    assert.deepEqual([...rows[0].group!.names],['Theater','Carrier Screen','Carrier Strike']);
    assert.deepEqual([...rows[0].group!.counts],[['Game events',2],['Inspect contact',3],['Plan waypoints',2]]);
  }
  assert.equal(replay[1].first.peerText,'Holding position.');
  assert.equal(replay[3].first.message?.text,'Orders still stand.');
  const acrossScenes=marks.slice(0,2).map((mark,scene)=>({...mark,scene}));
  assert.equal(collapseActivity(acrossScenes,mark=>mark.activity,mark=>mark.scene).length,2);
});

test('replay summaries count named actions once when both a dispatch and its tool result are present',async()=>{
  const command=(command_id:string,kind:number,setting_id?:string)=>({thread:'Theater',simulation_s:74,
    command:{command_id,kind,setting_id,actor_id:'A',session_id:'wire'}});
  const result={...prompt,event:'agent_tool',text:'set_towed_array',data:{native_receipt:{command_id:'array',session_id:'wire'}}};
  const reply={...prompt,event:'agent_reply',text:'Holding course.'};
  const records=[command('array',7,'sensor-7'),command('speed',2),result,reply,
    {...result,data:{native_receipt:{command_id:'array',session_id:'other'}}}];
  const {marks}=await indexTrace(new Blob(records.map(row=>JSON.stringify(row)+'\n')));
  const groups=collapseActivity(marks,mark=>mark.activity,mark=>mark.scene);
  assert.deepEqual(groups[0].group?.records.map(mark=>mark.kind),['command','command','agent_tool']);
  assert.deepEqual([...groups[0].group!.counts],[['Set towed array',1],['Set speed',1]]);
  assert.equal(groups[2].first.activity?.[0].orderKey,undefined);
  assert.deepEqual([...groups[2].group!.counts],[['Set towed array',1]]);
});

test('known assignment and analysis packets have readable fields and replay previews',async()=>{
  const assignment={...prompt,data:{sender:'Theater'},text:JSON.stringify({from:'Theater',assignment:{name:'Survey',order:'Log the next report.',actors:['a']},battlefield_baseline:{large:'packet'}})};
  const analysis={...prompt,data:{sender:'Analysis worker'},text:JSON.stringify({job_id:'job',question:'Has the report arrived?',result:'Not yet.'})};
  assert.deepEqual(structuredPrompt(assignment),{kind:'assignment',order:'Log the next report.',actors:['a']});
  assert.deepEqual(structuredPrompt(analysis),{kind:'analysis',question:'Has the report arrived?',result:'Not yet.'});
  assert.deepEqual(structuredPrompt({...analysis,text:analysis.text.replace('"job"','4')}),structuredPrompt(analysis));
  assert.equal(structuredPrompt({...assignment,data:{sender:'Operator'}}),undefined);
  assert.equal(structuredPrompt({...analysis,event:'agent_partial'}),undefined);
  assert.equal(structuredPrompt({...analysis,text:'{"job_id":'}),undefined);
  const trace=await indexTrace(new Blob([assignment,analysis].map(line=>JSON.stringify(line)+'\n')));
  assert.deepEqual(trace.marks.map(m=>m.preview),['Assignment update','Analysis result']);
});

test('short and in-progress prose stays intact; large paragraphs and lists get bounded previews',()=>{
  const short='A first paragraph.\n\n- One item\n- Another item';
  assert.deepEqual(messagePreview(short),{text:short,truncated:false});
  const long='Latest report: '.repeat(60),condensed=messagePreview(long);
  assert.ok(condensed.truncated&&condensed.text.length<=481);
  assert.match(condensed.text,/report:…$/);
  assert.deepEqual(messagePreview('1\n2\n3\n4\n5\n6\n7'),{text:'1\n2\n3\n4\n5\n6…',truncated:true});
});

test('refused tool calls render with unit title, refusal context, and replay indexing',async()=>{
  const refused:ChatLine={...prompt,event:'agent_tool_refused',thread:'Theater',text:'Unit is excluded from AI commanders under direct player control',
    data:{tool:'mark_contact',actor_name:'Yorktown CG-48',requested:{actor_id:'actor-1',track_id:'track-7001',affiliation:'hostile'},
      error:'Unit is excluded from AI commanders under direct player control'}};
  assert.deepEqual(activity(refused),{title:'Yorktown CG-48 · Mark contact',context:'Refused · Unit is excluded from AI commanders under direct player control'});
  assert.deepEqual(activityCounts(refused),[{label:'Mark contact (refused)',count:1}]);
  const {marks}=await indexTrace(new Blob([JSON.stringify(refused)+'\n']));
  assert.equal(marks.length,1);
  assert.equal(marks[0].kind,'agent_tool_refused');
  assert.equal(marks[0].label,'Yorktown CG-48 · Mark contact');
  assert.equal(marks[0].preview,'Unit is excluded from AI commanders under direct player control');
});
