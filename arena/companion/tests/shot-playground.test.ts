import test from 'node:test';import assert from 'node:assert/strict';
import {loadReel,sample,sampleActor,type Actor,type Scene} from '../../tools/shot-playground/recording.ts';
import {BufferGeometry,Color,Float32BufferAttribute,LineSegments,Mesh,PerspectiveCamera,Scene as World,Vector2,Vector3} from 'three';
import {Stage,type Curves} from '../../tools/shot-playground/stage.ts';
import {motionKeys} from '../shared/cinematic.ts';
import {brakingEye} from '../../tools/shot-playground/planted-eye.ts';
import {groupStation} from '../../tools/shot-playground/group-framing.ts';
test('a braking eye travels only along its outgoing velocity and stops short of an immediate hit',()=>{
  const eye=new Vector3(2,5,0),mark=new Vector3(0,5,30),velocity=new Vector3(0,0,600),curve={seconds:.65,maxMetres:280,travel:[0,.5]};
  const next=brakingEye(eye,velocity,.65,curve,mark);
  assert.ok(next.z>0&&next.z<=mark.z*.5);assert.deepEqual(brakingEye(eye,velocity,1,curve,mark),next);
  assert.deepEqual(next.clone().sub(eye).normalize(),velocity.clone().normalize());
});
test('formation framing keeps three compact hulls, compresses a column, and rejects scattered ships',()=>{
  const hull=(x:number,z:number,length=126)=>({centre:new Vector3(x,0,z),heading:0,length});
  const trio=[hull(0,0,156),hull(-275,350),hull(310,380)];
  const high=groupStation(trio,'ships',18,16/9,1,3)!;
  assert.equal(high.count,3);assert.ok(high.eye.y>30);
  assert.notDeepEqual(groupStation(trio,'ships',18,16/9,-1,0)?.eye,high.eye);
  const column=[hull(0,0,250),hull(90,2943),hull(150,5750)];
  const low=groupStation(column,'line',6,16/9,1,1)!;
  assert.equal(low.count,2);assert.ok(low.eye.y<high.eye.y);assert.ok(low.eye.z<0);
  assert.equal(groupStation([trio[0],hull(8000,9000)],'ships',18,16/9,1,0),undefined);
});
test('ship views keep a large foreground bow and avoid separating a diagonal pair across the frame',()=>{
  const hull=(x:number,z:number)=>({centre:new Vector3(x,0,z),heading:0,length:126});
  for(const side of [1,-1])for(const style of ['line','ships'] as const){
    const line=style==='line',fov=line?6:18;
    const pair=[hull(0,0),line?hull(-70,2946):hull(400,1500)];
    const view=groupStation(pair,style,fov,16/9,side,2)!;
    const camera=new PerspectiveCamera(fov,16/9,1,10000);
    camera.position.copy(view.eye);camera.lookAt(view.aim);camera.updateMatrixWorld();
    const [lead,escort]=pair.map(h=>h.centre.clone().project(camera));
    if(line){
      const mast=new Vector3(0,25,0).project(camera);
      assert.ok((mast.y-lead.y)/2>.55&&mast.y<1&&lead.y> -1);
      assert.ok((lead.x-escort.x)*side>0,'escort appears beside the bow');
    }else assert.ok(Math.hypot(lead.x-escort.x,lead.y-escort.y)/2<.65);
  }
});
test('flight-quarter fits a three-jet echelon from the leader end and rejects unrecognizable aircraft',()=>{
  const jet=(x:number,y:number,z:number)=>({centre:new Vector3(x,y,z),heading:0,length:17,air:true});
  const echelon=[jet(0,0,0),jet(186,-5,92),jet(371,-10,187)];
  const station=groupStation(echelon,'flight',7,16/9,1,1)!;
  assert.equal(station.count,3);assert.ok(station.eye.x<0);
  assert.equal(groupStation([echelon[0],jet(17000,0,8500)],'flight',7,16/9,1,1),undefined);
  const obscured=jet(0,0,0); // Nearest wingmate crossed behind the lead before acquisition.
  assert.equal(groupStation([echelon[0],obscured],'flight',7,16/9,1,1),undefined);
  assert.deepEqual(groupStation([echelon[0],obscured,echelon[1]],'flight',7,16/9,1,1),
    groupStation(echelon.slice(0,2),'flight',7,16/9,1,1));
  const seaSkim=[jet(0,0,0),jet(186,0,92),jet(371,0,187)];
  const low=groupStation(seaSkim,'flight',7,16/9,1,0,-3)!;
  assert.equal(low.count,3);assert.ok(low.eye.y>=-3);
});
test('a moving or lost composition subject never changes the rendered pose after acquisition',()=>{
  // Use the real shot renderer without WebGL: only the camera transform is under test.
  const camera=new PerspectiveCamera(50,16/9,.1,200000),world=new World();world.background=new Color();
  const keys={...motionKeys(0,0),path:0};
  const curve={step:10,poses:{'refuel-quarter':[[[25,8,2.1]]],'firing-quarter':[[[8,3.5,3.28]]]},pans:{'refuel-quarter':[[[[.01,0,0,0]],[[.01,0,0,0]]]]},flightSway:[[[0,0],[.15,-.08]]],holdBearing:[],runwayChases:[],
    cantLimit:{'refuel-quarter':0},motionLead:30,motionPeriod:48,launchDetails:{},lenses:{'refuel-quarter':[32],'flight-quarter':[7],'firing-quarter':[22]},firingKey:{yawLimit:16,pitchLimit:45,weight:[1,0]},passes:{},details:{},lengthScaled:[]} as unknown as Curves;
  const stage:Stage=Object.assign(Object.create(Stage.prototype),{camera,world,curve,renderer:{render(){}},fleet:new Map(),geo:new Map(),loaded:new Set(),impactMarker:new Mesh(),
    sea:{material:{uniforms:{time:{},phase:{value:new Vector2()}}}},paths:new LineSegments(new BufferGeometry().setAttribute('position',new Float32BufferAttribute(new Float32Array(40*6),3)))});
  const jet=(id:string,lon:number,lat:number):Actor=>({id,label:id,domain:'aircraft',estimated:false,lat,lon,height:1200,heading:0,knots:260});
  const lead=jet('lead',0,0),leaderLater=jet('lead',.01,.01),trims={side:1,distance:1,zoom:0,elevation:0,shake:false};
  for(const [move,peer] of [['refuel-quarter',jet('peer',.0004,0)],['flight-quarter',jet('peer',.0017,-.00085)],['firing-quarter',jet('peer',.0005,.004)]] as const){
    const render=(actors:Actor[],time=5,partner:string|undefined=peer.id)=>{
      const scene:Scene={label:'test',cuts:[],events:[],desk:[],frames:[{time:0,sim:0,rate:1,actors:[lead,peer]},{time:5,sim:5,rate:1,actors:[leaderLater,...actors]}]};
      const result=stage.draw(scene,sample(scene,time),sampleActor(scene,time,lead.id)!,lead,move,1,time,0,1,260,partner,trims,keys);
      assert.equal(result.move,move);return {eye:camera.position.toArray(),aim:camera.quaternion.toArray(),fov:camera.fov};
    };
    const settled=render([]);
    assert.deepEqual(render([jet('peer',.05,.05)]),settled);
    if(move==='firing-quarter')assert.notDeepEqual(render([],0),render([],0,''),'the initial target affects the shot before it is released');
    if(move==='flight-quarter'){
      const initial=render([],0);
      assert.deepEqual(initial.eye,settled.eye);assert.equal(initial.fov,settled.fov);
      assert.notDeepEqual(initial.aim,settled.aim);
    }
  }
});
test('the preview keeps a submarine close underwater, a mast above water, and a shallow torpedo underwater',()=>{
  const camera=new PerspectiveCamera(50,16/9,.1,200000),world=new World();world.background=new Color();
  const curve={step:10,wideEye:[105,17,2.8],subWideEye:[135,4,1.05],subLaunch:[{Ahead:.64,Across:-.54,Height:-.03,LookHeight:.03,aim:[.26,.36]}],holdBearing:[],runwayChases:[],poses:{orbit:[[[62,9,1.25]]],waterline:[[[62,3,1.25]]],'sub-bow':[[[152,-9,.95]]],'sub-stern':[[[18,-4,.90]]],'sub-quarter':[[[138,22,1.05]]],'weapon-profile':[[[80,9,2]]],'torpedo-chase':[[[12,3,2.4]]],'torpedo-profile':[[[68,-2,2.1]]]},
    pans:{},motionLead:30,motionPeriod:48,launchDetails:{},lenses:{wide:[60],orbit:[46],waterline:[42],'sub-launch':[42],'sub-bow':[44],'sub-stern':[42],'sub-quarter':[52],'weapon-profile':[42],'torpedo-chase':[46],'torpedo-profile':[40],'outcome-wide':[46]},passes:{},details:{},lengthScaled:['torpedo-chase','torpedo-profile','sub-bow','sub-stern','sub-quarter'],
    actionChase:{waterClearance:2},waterView:{underwaterClearance:.45,subMaxRange:95,subRangeLengths:1.10,subDepthScale:[1,1,1,1,1,.99]}} as unknown as Curves;
  const stage:Stage=Object.assign(Object.create(Stage.prototype),{camera,world,curve,renderer:{render(){}},fleet:new Map(),geo:new Map(),loaded:new Set(),impactMarker:new Mesh(),
    sea:{material:{uniforms:{time:{},phase:{value:new Vector2()}}}},paths:new LineSegments(new BufferGeometry().setAttribute('position',new Float32BufferAttribute(new Float32Array(40*6),3)))});
  for(const [domain,requested,depth,above] of [['submarine','wide',-2,false],['submarine','sub-launch',-2,false],['submarine','sub-bow',-30,false],['submarine','sub-stern',-30,false],['submarine','sub-quarter',-2,false],['submarine','waterline',-8,true],['torpedo','torpedo-chase',-.3,false],['torpedo','torpedo-profile',-.3,false],['torpedo','outcome-wide',-.3,false],['missile','weapon-profile',-.1,false],['missile','weapon-profile',.1,true]] as const){
    const subject:Actor={id:'primary',domain,label:domain,lat:0,lon:0,height:depth,heading:0,estimated:false};
    const scene:Scene={label:'water',cuts:[],events:[],desk:[],frames:[{time:0,sim:0,rate:1,actors:[subject]}]};
    const shot=stage.draw(scene,sample(scene,0),subject,subject,requested,1,0,0,1,20,undefined,
      {side:1,distance:1,zoom:0,elevation:0,shake:false},{...motionKeys(0,0),path:0});
    assert.equal(camera.position.y>0,above);
    if(requested==='wide'){
      assert.equal(shot.move,'wide');assert.ok(camera.position.z<0,'front-quarter submarine wide sits ahead of midships');
      assert.ok(camera.position.distanceTo(new Vector3(0,depth,0))<=74*1.10+1e-6);
    }
    if(requested==='wide'||requested==='sub-launch'){
      const station=camera.position.clone();
      stage.draw(scene,sample(scene,0),{...subject,height:1,heading:80},subject,requested,1,1,0,1,20,undefined,
        {side:1,distance:1,zoom:0,elevation:0,shake:false},{...motionKeys(0,0),path:0});
      assert.deepEqual(camera.position.toArray(),station.toArray(),'surfacing after the cut must not relocate the planted eye');
    }
  }
});
async function* rows(values:unknown[]){for(const v of values)yield JSON.stringify(v);}
test('the planted flyby preview holds its eye and lens while aiming directly at the aircraft',()=>{
  const camera=new PerspectiveCamera(50,16/9,.1,200000),world=new World();world.background=new Color();
  const curve={step:.2,poses:{},pans:{},holdBearing:[],runwayChases:[],motionLead:30,motionPeriod:48,launchDetails:{},details:{},
    lenses:{'fly-by':[10]},passes:{'fly-by':{placement:{400:[.4,.15,0]},lenses:Array.from({length:41},()=>[10])}}} as unknown as Curves;
  const stage:Stage=Object.assign(Object.create(Stage.prototype),{camera,world,curve,renderer:{render(){}},fleet:new Map(),geo:new Map(),loaded:new Set(),impactMarker:new Mesh(),
    sea:{material:{uniforms:{time:{},phase:{value:new Vector2()}}}},paths:new LineSegments(new BufferGeometry().setAttribute('position',new Float32BufferAttribute(new Float32Array(40*6),3)))});
  const jet:Actor={id:'jet',label:'Jet',domain:'aircraft',estimated:false,lat:0,lon:0,height:1200,heading:90,knots:400};
  const scene:Scene={label:'flyby',cuts:[],events:[],desk:[],frames:[{time:0,sim:0,rate:1,actors:[jet]},
    {time:5,sim:5,rate:1,actors:[{...jet,lon:.009,height:1360,heading:115}]}]};
  const render=(time:number)=>{
    const frame=sample(scene,time),target=frame.actors[0];
    const shot=stage.draw(scene,frame,target,jet,'fly-by',1,time,0,1,400,undefined,
      {side:1,distance:1,zoom:0,elevation:0,shake:false},motionKeys(0,0));
    assert.equal(shot.move,'fly-by');assert.equal(shot.fov,10);
    const aim=camera.getWorldDirection(new Vector3());
    assert.ok(aim.distanceTo(new Vector3(0,target.height,0).sub(camera.position).normalize())<1e-10);
    const eye=camera.position.clone().add(new Vector3(target.lon*111195,0,0));
    return {eye,aim};
  };
  const crossing=render(3.5),departure=render(5),initial=render(0);
  assert.ok(initial.eye.distanceTo(crossing.eye)<1e-6&&initial.eye.distanceTo(departure.eye)<1e-6);
  assert.ok(initial.aim.distanceTo(departure.aim)>.5);
  assert.deepEqual(render(3.5),crossing);
});
const unit=(id:string,lon:number,heading:number)=>({actor_id:id,kind:1,position:{latitude_deg:4,longitude_deg:lon},tactical_state:{heading_deg:heading}});
const contact=(id:string,location_kind:number,identification:number)=>({track_id:id,affiliation:3,location_kind,position_estimate:{latitude_deg:4,longitude_deg:6},details:{identification,track_state:1,reported_type:'surface'}});
const frame=(seq:number,sim:number,lon:number,heading:number)=>({session_id:'s',scene_generation:1,snapshot_sequence:seq,simulation_s:sim,simulation_rate:2,own_units:[unit('ship',lon,heading)],contacts:[contact('estimated',1,3),contact('bearing',2,3),contact('unidentified',1,2)],battlefield_events:[{sequence:1,simulation_s:100,kind:'waypoint_arrived',actor_id:'ship'}]});
test('preview uses released positions, shortest arc, spectator clock, and never blends across a recording gap',async()=>{
  const r=await loadReel(rows([frame(1,100,179,350),frame(2,102,-179,10),{event:'recording_gap'},frame(4,110,12,0),frame(5,108,-8,90)]));
  assert.equal(r.scenes.length,3);const s=r.scenes[0],p=sample(s,.5);assert.deepEqual(p.actors.map(x=>x.id),['ship','estimated']);assert.equal(p.actors[1].estimated,true);
  assert.equal(Math.abs(p.actors[0].lon),180);assert.equal(p.actors[0].heading,360);assert.equal(p.sim,101);assert.equal(p.actors[0].height,undefined);
  assert.equal(s.cuts[0].move,'bow-escort');assert.equal(s.events.length,1);assert.equal(s.events[0].subject,'ship');assert.equal(r.scenes[1].frames[0].time,0);
});
test('manual preview never shows a newly appearing subject before its first fix; clip limit uses spectator time',async()=>{
  const first=frame(1,100,1,0),second=frame(2,102,2,0);second.own_units=[unit('air',3,0)];
  const r=await loadReel(rows([first,second,frame(3,104,4,0)]),1);assert.equal(r.samples,2);assert.equal(r.limited,true);
  assert.equal(sample(r.scenes[0],.99).actors[0].id,'ship');assert.equal(sample(r.scenes[0],1).actors[0].id,'air');
});
test('a short bomb drop starts at the native release, shows the launcher, and keeps one anchor through a salvo',async()=>{
  const first='shot-41',second='shot-42',launcher={...unit('air',5.998,90),kind:3};
  const samples=Array.from({length:10},(_,i)=>({...frame(i+1,100+i,2,45),simulation_rate:1,own_units:[unit('ship',2,45),launcher],
    own_weapons_in_flight:i>=3&&i<5?[first,second].map((shot_id,j)=>({shot_id,launcher_id:'air',weapon_type:'Bomb',target_track_id:'estimated',
      speed_knots:240,position:{latitude_deg:4,longitude_deg:5.998+(i-1)*.0005-j*.0001},height_m:100-(i-1)*32})):[],
    battlefield_events:i<5?[]:[{sequence:1,kind:'weapon_hit',shot_id:first,track_id:'estimated',simulation_s:104.9}]}));
  samples[2].simulation_s=101.8;samples[3].simulation_s=102.6;
  const release=(shot:string,sim:number)=>({event:'cinematic_director',stage:'cue',snapshot_sequence:2,reason:'bomb-release',subject:'air',other:shot,native_simulation_s:sim});
  const prefix=[...samples.slice(0,2),release(first,101.2),release(second,101.3)];
  const {scenes:[s]}=await loadReel(rows([...prefix,...samples.slice(2)]));
  const cut=s.cuts.find(c=>c.reason==='bomb-drop')!;
  assert.equal(cut.subject,first);assert.ok(Math.abs(cut.time-1.2)<1e-8);assert.ok(cut.dropStart);
  assert.ok(sample(s,1.3).actors.some(a=>a.id===first));assert.ok(sample(s,1.3).actors.some(a=>a.id==='air'));
  assert.ok(sample(s,3).actors.some(a=>a.id===second));assert.equal(sample(s,5.5).cut,cut);
  assert.ok(!s.cuts.some(c=>c.subject===second));
  const {scenes:[withoutFix]}=await loadReel(rows([...prefix,...samples.slice(2).map(s=>({...s,own_weapons_in_flight:[],battlefield_events:[]}))]));
  const blank=withoutFix.cuts.find(c=>c.reason==='bomb-drop')!;
  assert.equal(blank.plantedAt,undefined);assert.notEqual(sample(withoutFix,4.1).cut,blank);
});
test('a recorded torpedo waits past lock, uses the legacy closing cue and holds through the exact hit',async()=>{
  const shot='shot-7',w={shot_id:shot,launcher_id:'ship',weapon_type:'Torpedo',target_track_id:'unknown-target',position:{latitude_deg:4,longitude_deg:2},height_m:-40};
  const samples=Array.from({length:18},(_,i)=>({...frame(i+1,100+i,2,45),simulation_rate:1,own_weapons_in_flight:i<13?[w]:[],
    battlefield_events:i<13?[]:[{sequence:1,kind:'weapon_hit',shot_id:shot,simulation_s:112.2}]}));
  const lock={event:'cinematic_director',stage:'lock_state',snapshot_sequence:2,locks:[{shot,launcher:'ship'}]};
  const closing={event:'cinematic_director',stage:'cue',snapshot_sequence:9,reason:'outcome-ready',subject:shot,other:'ship',native_simulation_s:108.1};
  const {scenes:[s]}=await loadReel(rows([...samples.slice(0,2),lock,...samples.slice(2,9),closing,...samples.slice(9)]));
  const chase=s.cuts.find(c=>c.subject===shot)!;
  assert.deepEqual([chase.reason,chase.move,chase.secondary],['weapon-terminal','torpedo-chase',undefined]);
  assert.ok(chase.time>8.1&&chase.time<9);assert.ok(Math.abs(chase.plantedAt!-12.2)<1e-8);
  assert.equal(chase.plantedAt,chase.settledAt);assert.equal(sample(s,15.3).cut,chase);assert.notEqual(sample(s,15.5).cut,chase);
  assert.equal(s.cuts.filter(c=>c.subject===shot).length,1);
});
test('a recorded hit with an identified target bridges the last sample and holds the target through impact',async()=>{
  const shot='shot-9';
  const samples=Array.from({length:18},(_,i)=>({...frame(i+1,100+i,2,45),simulation_rate:1,
    contacts:i<12?[contact('estimated',1,3)]:[],own_weapons_in_flight:i<12?[{shot_id:shot,launcher_id:'ship',weapon_type:'SAM',target_track_id:'estimated',
      position:{latitude_deg:4,longitude_deg:6+.01*(12-i)-.004},height_m:10+(11-i)*12,speed_knots:1500}]:[],
    battlefield_events:i<12?[]:[{sequence:1,kind:'weapon_hit',shot_id:shot,track_id:'estimated',simulation_s:111.9}]}));
  const {scenes:[s]}=await loadReel(rows(samples));
  const chase=s.cuts.find(c=>c.subject===shot)!;
  assert.equal(chase.reason,'weapon-terminal');assert.equal(chase.time,5);
  assert.equal(chase.plantedAt,11);assert.ok(Math.abs(chase.settledAt!-11.9)<1e-8);
  assert.equal(chase.impact?.at,chase.settledAt);
  const outgoing=sampleActor(s,chase.plantedAt!,shot,true),level=sampleActor(s,chase.plantedAt!,shot);
  assert.ok(outgoing!.climb!<0);assert.equal(level?.climb,0);assert.equal(outgoing?.height,level?.height);
  assert.ok(sample(s,11.6).actors.find(a=>a.id===shot)!.lon < chase.lastFix!.lon);
  assert.equal(sample(s,12.6).actors.find(a=>a.id===shot),undefined);
  assert.equal(sample(s,12.6).actors.find(a=>a.id==='estimated')?.estimated,true);
  assert.equal(chase.lastFix?.id,shot);assert.equal(sample(s,15).cut,chase);
  assert.notEqual(sample(s,15.2).cut,chase);assert.equal(s.cuts.filter(c=>c.subject===shot).length,1);
  assert.ok(!sample(s,15.2).actors.some(a=>a.id==='estimated'));
  for(const s of samples)for(const contact of s.contacts)contact.details.identification=2;
  const unidentified=await loadReel(rows(samples));
  assert.equal(unidentified.scenes[0].cuts.find(c=>c.subject===shot)?.impact,undefined);
});
