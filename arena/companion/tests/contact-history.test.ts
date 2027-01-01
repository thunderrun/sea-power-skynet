import assert from 'node:assert/strict';
import test from 'node:test';
import {at,indexTrace,original,snapshotPlot,type Row} from '../shared/replay.ts';
import {ContactHistory} from '../host/contact-history.ts';
import {playerReport} from '../host/theater.ts';
import {contactInfo} from '../host/contacts.ts';
import {MissionEvents} from '../host/mission-events.ts';

const track=(longitude:number,changes:Row={})=>({track_id:'track-1',location_kind:1,affiliation:0,
  position_estimate:{latitude_deg:0,longitude_deg:longitude},age_sim_s:1,details:{track_state:1},...changes});
const frame=(at:number,contacts:Row[],changes:Row={})=>({simulation_s:at,snapshot_sequence:at,session_id:'fixture',scene_generation:1,
  own_units:[],contacts,...changes});

test('motion crosses the date line, distinguishes native speed from a plot estimate, and does not wake commanders',()=>{
  const history=new ContactHistory(),events=new MissionEvents();
  const before=frame(10,[track(179.999)]);
  const next=frame(30,[track(-179.998,{details:{track_state:1,reported_type:'submarine',radar_echo_size:'small',signal_strength_db:-2.3,detections_known:false},
    reported_motion:{source:'local_detected_velocity',speed_knots:34,state_epoch_source:'detected_position',state_age_sim_s:2,state_max_age_sim_s:20}})]);
  for(const s of [before,next]){history.observe(s);events.observe(s,true);}
  const c=contactInfo(next.contacts[0],history.read(next,next.contacts[0]));
  assert.deepEqual(c.apparent_motion,{source:'player_plot_displacement',speed_knots:32.4,course_over_ground_deg:90,
    sample_start_sim_s:10,sample_end_sim_s:30,start_plot_age_sim_s:1,end_plot_age_sim_s:1,start_plot_error_nmi:null,end_plot_error_nmi:null});
  assert.deepEqual(JSON.parse(JSON.stringify(c.reported_motion)),{source:'local_detected_velocity',speed_knots:34,state_epoch_source:'detected_position',state_age_sim_s:2,state_max_age_sim_s:20});
  assert.equal(c.radar_echo_size,'small');assert.equal(c.passive_sonar_signal_db,-2.3);
  assert.equal(c.detections_known,false);assert.equal(c.detections,undefined);
  assert.equal(c.detected_signatures,null);
  const summary=playerReport(next,row=>history.motion.read(next,row)).contacts['track-1'];
  assert.deepEqual(summary.reported_motion,{speed_knots:34});assert.deepEqual(summary.apparent_motion,{speed_knots:32.4,course_over_ground_deg:90});
  assert.deepEqual(events.since(0,()=>true,false),[]);
});

test('cannot reuse stale, missing, bearing-only or cross-scene fixes and does not infer stationary from repeated points',()=>{
  for(const interruption of [[],[track(.001,{age_sim_s:11})],[track(.001,{details:{track_state:2}})],
    [track(.001,{location_kind:2})],[track(.001,{age_sim_s:null})]]){
    const history=new ContactHistory();history.observe(frame(10,[track(0)]));history.observe(frame(15,interruption));
    const s=frame(20,[track(.002)]);history.observe(s);assert.equal(history.read(s,s.contacts[0]!)?.apparent_motion,undefined);
  }
  for(const [changes,c] of [[{scene_generation:2},track(.001)],[{},track(0)],[{},track(.001,{uncertainty_radius_nmi:1})]] as const){
    const history=new ContactHistory();history.observe(frame(10,[track(0)]));
    const s=frame(20,[c],changes);history.observe(s);assert.equal(history.read(s,c)?.apparent_motion,undefined);
  }
});

test('shared motion uses distinct receive report epochs; lifecycle resets and current fields never borrow a stored fix',()=>{
  const history=new ContactHistory();
  const shared=(lon:number,age_sim_s:number)=>({position_estimate:{latitude_deg:0,longitude_deg:lon},age_sim_s,position_std_dev_native:[2,1],reported_velocity:[5000]});
  const first=frame(10,[track(0,{shared_position_report:shared(0,2)})]);history.observe(first);
  const repeat=frame(18,[track(0,{shared_position_report:shared(0,10)})]);history.observe(repeat);
  assert.equal(history.read(repeat,repeat.contacts[0]!)?.shared_report_motion,undefined);
  const next=frame(22,[track(.002,{shared_position_report:shared(.002,4),reported_motion:{source:'local_detected_velocity',speed_knots:0,
    velocity_native_xz:[0,0],covariance_native:[1,-1,1],true_velocity:[88]}})]);history.observe(next);
  const project=(s:Row)=>JSON.parse(JSON.stringify(contactInfo(s.contacts[0],history.read(s,s.contacts[0]))));
  const current=project(next);
  assert.deepEqual(current.shared_report_motion,{source:'received_position_displacement',speed_knots:43.2,course_over_ground_deg:90,
    start_report_sim_s:8,end_report_sim_s:18,start_position_std_dev_native:[2,1],end_position_std_dev_native:[2,1]});
  assert.equal(current.reported_motion.speed_knots,0);assert.deepEqual(current.reported_motion.covariance_native,[1,-1,1]);
  assert.ok(!('true_velocity' in current.reported_motion));assert.ok(!('reported_velocity' in current.shared_position_report));
  const fan=frame(23,[track(.002,{location_kind:2,affiliation:3,bearing_deg:90})]);history.observe(fan);
  const bearing=project(fan);
  for(const field of ['reported_motion','shared_report_motion','position_estimate','shared_position_report','apparent_motion'])assert.ok(!(field in bearing));
  assert.deepEqual(bearing.history.last_positioned_observation,{snapshot_sequence:22,simulation_s:22,position_estimate:{latitude_deg:0,longitude_deg:.002},age_sim_s:1});
  assert.deepEqual(bearing.history.recent_changes[0].changes.affiliation,{previous:'unknown',current:'hostile'});
  history.observe(frame(24,[]));const reused=frame(25,[track(.003)]);history.observe(reused);
  assert.deepEqual(project(reused).history,{first_observed:{snapshot_sequence:25,simulation_s:25},recent_changes:[],recent_contact_receipts:[]});
});

test('replay uses live motion estimates without borrowing future fixes or crossing a recorded gap',async()=>{
  const reported={reported_motion:{speed_knots:0}};
  const first=frame(10,[track(0)]),second=frame(20,[track(.001,reported)]),third=frame(30,[track(.002)]);
  const blob=new Blob([first,second,third,{event:'recording_gap',omitted:1},frame(40,[track(.003)]),
    frame(50,[track(.004,{location_kind:2,bearing_deg:90})])].map(r=>JSON.stringify(r)+'\n'));
  const trace=await indexTrace(blob),motion=async(t:number)=>{
    const frame=at(trace.snapshots,t)!;return snapshotPlot(await original(blob,frame),frame.motions)[0].details;
  };
  const history=new ContactHistory();history.observe(first);history.observe(second);
  const live=history.read(second,second.contacts[0])!.apparent_motion!;
  const values=await Promise.all([20,30,10,40,50].map(motion));
  assert.deepEqual(values.map(d=>[d?.speedKnots,d?.speedSource,d?.courseDeg]),
    [[0,'Reported',live.course_over_ground_deg],[live.speed_knots,'Estimated',live.course_over_ground_deg],
      [undefined,undefined,undefined],[undefined,undefined,undefined],[undefined,undefined,undefined]]);
});
