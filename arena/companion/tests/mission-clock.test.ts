import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readAcmi} from '../shared/acmi.ts';
import {clockModes,formatMissionTime,readMissionClock} from '../shared/mission-clock.ts';
import {at,indexTrace} from '../shared/replay.ts';

const zulu_at_zero_s=Date.parse('1987-04-30T22:10:00Z')/1000;
const clock={zulu_at_zero_s,local_offset_hours:3};

test('mission time uses the recorded offset, wraps midnight, and stays elapsed when no clock was captured',()=>{
  assert.deepEqual(clockModes(clock),['elapsed','zulu','local']);
  assert.equal(formatMissionTime(30.25,'elapsed',clock),'0:30');
  assert.equal(formatMissionTime(30.25,'zulu',clock),'22:10:30 Z');
  assert.equal(formatMissionTime(30.25,'local',clock),'01:10:30 L');
  assert.equal(formatMissionTime(30.25,'local',readMissionClock({zulu_at_zero_s,local_offset_hours:20})),'0:30');
  assert.equal(formatMissionTime(30.25,'zulu'),'0:30');
});

test('snapshot replay indexes clock changes per scene, not per frame',async()=>{
  const rows=[
    {scene:1,t:10,c:clock},{scene:1,t:15,c:clock},{scene:1,t:21,c:{...clock,local_offset_hours:2}},
    {scene:2,t:1,c:undefined},
  ].map(({scene,t,c},i)=>JSON.stringify({scene_generation:scene,snapshot_sequence:i+1,simulation_s:t,own_units:[],contacts:[],mission_clock:c}));
  const trace=await indexTrace(new Blob([rows.join('\n')]));
  assert.equal(trace.clocks[2],undefined);
  assert.deepEqual(trace.clocks,{1:[{time:10,clock},{time:21,clock:{zulu_at_zero_s,local_offset_hours:2}}]});
  assert.equal(formatMissionTime(15,'local',at(trace.clocks[1],15)?.clock),'01:10:15 L');
  assert.equal(formatMissionTime(21,'local',at(trace.clocks[1],21)?.clock),'00:10:21 L');
});

test('a Sea Power ACMI beginning at zero can supply Zulu but not a local clock',async()=>{
  const acmi=(start:number)=>new Blob([`FileType=text/acmi/tacview\n0,DataSource=Sea Power v0.9\n0,ReferenceTime=1987-04-30T22:10:00Z\n0,RecordingTime=2026-11-23T09:00:00Z\n#${start}\n1,T=1|2\n`]);
  const recording=await readAcmi(acmi(0));
  assert.deepEqual(recording.clock,{zulu_at_zero_s});
  assert.deepEqual(clockModes(recording.clock),['elapsed','zulu']);
  assert.equal((await readAcmi(acmi(30))).clock,undefined);
});
