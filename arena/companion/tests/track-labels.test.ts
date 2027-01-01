import assert from 'node:assert/strict';
import {test} from 'node:test';
import {acmiPlot,readAcmi} from '../shared/acmi.ts';
import {snapshotPlot,type Plot} from '../shared/replay.ts';
import {layoutTrackLabels,trackLabelMeta,type Box,type LabelPoint} from '../web/track-labels.ts';
import {trackMarker} from '../web/track-overlays.ts';

const point=(id:string,text:string,x:number,y:number,family='owned/aircraft/friendly'):LabelPoint=>({id,text,x,y,family,rx:8,ry:8,priority:1});
const measure=(text:string)=>text.length*6;
const plan=(points:LabelPoint[],selected='')=>layoutTrackLabels(points,500,360,14,measure,selected);
const fromPlots=(plots:Plot[],at:(p:Plot,index:number)=>[number,number]):LabelPoint[]=>plots.map((p,i)=>{
  const [x,y]=at(p,i);
  return {id:p.id,text:trackMarker(p).label,x,y,rx:8,ry:8,...trackLabelMeta(p),
    family:`${p.kind}/${p.domain}/${p.affiliation}/${!!p.dimmed}`,priority:p.dimmed||p.destroyedAt!==undefined?0:p.commandShip?2:1};
});

test('local counts keep exact names or strip only the numbered flight member; distant tracks stay separate',()=>{
  const missiles=Array.from({length:8},(_,i)=>point(`w${i}`,'RGM-109B',80+i,70,'weapon'));
  const flight=Array.from({length:4},(_,i)=>point(`f${i}`,`Gunfighter 1-${i+1}`,200+i,170));
  const far=point('far','Gunfighter 1-5',420,250),other=point('other','Gunfighter 2-1',195,175);
  const points=[...missiles,...flight,far,other,point('off','Gunfighter 1-6',520,250)];
  assert.deepEqual([...plan(points).values()].map(l=>l.text).sort(),['Gunfighter 1 (4)','Gunfighter 1-5','Gunfighter 2-1','RGM-109B (8)']);
  assert.deepEqual(plan(points.toReversed()),plan(points));
  const selected=plan(points,'f2');assert.equal(selected.get('f2')?.text,'Gunfighter 1-3');
  assert.ok([...selected.values()].some(l=>l.text==='Gunfighter 1 (3)'));
  const spread=flight.map((p,i)=>({...p,x:70+i*110}));assert.equal(plan(spread).size,4);
});

test('different names, affiliations and focused rosters keep separate labels around shared positions',()=>{
  const points=[point('a','Merchant',200,160,'neutral'),point('b','Merchant',202,161,'hostile'),
    point('c','Merchant',200,161,'neutral/dimmed'),point('d','Guardfish',205,160),point('dot','',12,12)];
  const obstacle={left:216,top:149,right:293,bottom:172};
  const placed=layoutTrackLabels(points,400,300,14,measure,'a',[obstacle]);assert.equal(placed.size,4);
  const occupied:Box[]=[obstacle,...points.map(p=>({left:p.x-p.rx,top:p.y-p.ry,right:p.x+p.rx,bottom:p.y+p.ry}))];
  for(const [id,l] of placed){const p=points.find(p=>p.id===id)!;assert.equal(l.text,p.text);
    const left=p.x+l.dx,top=p.y+l.dy,right=left+measure(l.text),bottom=top+14;
    assert.ok(occupied.every(r=>right<=r.left||left>=r.right||bottom<=r.top||top>=r.bottom));
    occupied.push({left,top,right,bottom});
  }
  const packed=Array.from({length:20},(_,i)=>point(String(i),`Track ${i}`,75,35));
  const sparse=layoutTrackLabels(packed,150,70,14,measure,'19');assert.ok(sparse.has('19')&&sparse.size<packed.length);
});

test('interior captions and group counts translate without changing slots across fractional pans',()=>{
  // Two close but nonoverlapping captions can share a grid cell.
  const points=[point('a','Survey',120,110),point('b','Patrol',120,127),
    point('f1','Flight 1-1',230,140),point('f2','Flight 1-2',235,141)];
  const initial=plan(points);assert.equal(initial.size,3);assert.equal(initial.get('f1')?.text,'Flight 1 (2)');
  let previous=initial;
  for(const shift of [.75,2.5,15.25,34.5,-23.25,0]){
    const moved=points.map(p=>({...p,x:p.x+shift,y:p.y-shift}));
    previous=layoutTrackLabels(moved,500,360,14,measure,'',[],previous);
    assert.deepEqual(previous,initial);
  }
});

test('edge reflow and incoming tracks do not dislodge a valid interior label',()=>{
  const points=[point('center','Survey',200,100),point('edge','Patrol',440,100)];
  const before=plan(points),moved=points.map(p=>({...p,x:p.x+45}));
  moved.push({...point('new','Escort',245,100),priority:2});
  const after=layoutTrackLabels(moved,500,360,14,measure,'',[],before);
  assert.deepEqual(after.get('center'),before.get('center'));
  assert.ok(before.get('edge')!.dx>0&&after.get('edge')!.dx<0);
  assert.ok(after.has('new'));
});

test('opponent snapshot flights without radio callsigns group by unit type while keeping ships and unclassified contacts separate',()=>{
  const plots=snapshotPlot({
    own_units:[
      // Squadron + member suffix (opponent carrier flight)
      ...Array.from({length:4},(_,i)=>({actor_id:`frs-${i}`,kind:3,position:{latitude_deg:1,longitude_deg:1},
        identity:{display_name:`FRS.1 809 NAS-${i+1}`,class_label:'FRS.1'}})),
      // Duplicate leader names across two nearby opponent flights collapse to unit type, not "...-1 (2)"
      {actor_id:'a4-1',kind:3,position:{latitude_deg:2,longitude_deg:2},identity:{display_name:'A-4Q EA33-1',class_label:'A-4Q'}},
      {actor_id:'a4-2',kind:3,position:{latitude_deg:2,longitude_deg:2},identity:{display_name:'A-4Q EA33-1',class_label:'A-4Q'}},
      // Missing display_name falls back to unit type when grouped
      {actor_id:'anon-1',kind:3,position:{latitude_deg:3,longitude_deg:3},identity:{class_label:'MiG-23MLD'}},
      {actor_id:'anon-2',kind:3,position:{latitude_deg:3,longitude_deg:3},identity:{class_label:'MiG-23MLD'}},
      // Named surface ships and submarines of the same class stay separate
      {actor_id:'bdk-1',kind:1,position:{latitude_deg:4,longitude_deg:4},identity:{display_name:'BDK-14',class_label:'Ropucha'}},
      {actor_id:'bdk-2',kind:1,position:{latitude_deg:4,longitude_deg:4},identity:{display_name:'BDK-32',class_label:'Ropucha'}},
      {actor_id:'sub-1',kind:2,position:{latitude_deg:5,longitude_deg:5},identity:{display_name:'K-454',class_label:'Victor 1'}},
      {actor_id:'sub-2',kind:2,position:{latitude_deg:5,longitude_deg:5},identity:{display_name:'K-517',class_label:'Victor 1'}},
    ],
    contacts:[
      {track_id:'track-7004',affiliation:3,location_kind:1,position_estimate:{latitude_deg:6,longitude_deg:6},details:{reported_type:'aircraft'}},
      {track_id:'track-7010',affiliation:3,location_kind:1,position_estimate:{latitude_deg:6,longitude_deg:6},details:{reported_type:'aircraft'}},
      {track_id:'track-7011',affiliation:3,location_kind:1,position_estimate:{latitude_deg:7,longitude_deg:7},details:{reported_type:'aircraft'},classification:{label:'F-14A'}},
      {track_id:'track-7012',affiliation:3,location_kind:1,position_estimate:{latitude_deg:7,longitude_deg:7},details:{reported_type:'aircraft'},classification:{label:'F-14A'}},
    ],
  },undefined,'opponent');
  const coords:Record<string,[number,number]>={
    'frs-0':[80,60],'frs-1':[84,61],'frs-2':[88,62],'frs-3':[82,64],
    'a4-1':[220,60],'a4-2':[224,62],
    'anon-1':[360,60],'anon-2':[365,61],
    'bdk-1':[80,150],'bdk-2':[85,152],
    'sub-1':[220,150],'sub-2':[225,152],
    'track-7004':[360,150],'track-7010':[365,152],
    'track-7011':[80,250],'track-7012':[84,252],
  };
  const points=fromPlots(plots,p=>coords[p.id]);
  const placed=plan(points);
  assert.deepEqual([...placed.values()].map(l=>l.text).sort(),[
    '7004','7010','A-4Q (2)','BDK-14','BDK-32','F-14A (2)','FRS.1 (4)','K-454','K-517','MiG-23MLD (2)',
  ]);
  const selected=plan(points,'frs-2');
  assert.equal(selected.get('frs-2')?.text,'FRS.1 809 NAS-3');
  assert.ok([...selected.values()].some(l=>l.text==='FRS.1 (3)'));
});

test('tacview groups callsign flights by callsign and non-callsign flights on either side by unit type',async()=>{
  const recording=await readAcmi(new Blob([
    'FileType=text/acmi/tacview\n#0\n',
    // Blue radio-callsign flight
    '1,T=1|1|1000,Color=Blue,Type=Air+FixedWing,Name=A-4Q,CallSign=Cola 3-1\n',
    '2,T=1|1|1000,Color=Blue,Type=Air+FixedWing,Name=A-4Q,CallSign=Cola 3-2\n',
    // Blue solo callsigns stay separate even with the same aircraft type
    '3,T=2|2|1000,Color=Blue,Type=Air+FixedWing,Name=FRS.1,CallSign=Black 1\n',
    '4,T=2|2|1000,Color=Blue,Type=Air+FixedWing,Name=FRS.1,CallSign=Black 2\n',
    // Blue bort-numbered helicopters without radio callsigns group by unit type
    '5,T=3|3|500,Color=Blue,Type=Air+Rotorcraft,Name=Lynx HAS.2,CallSign=336 (Lynx HAS.2 815 NAS)\n',
    '6,T=3|3|500,Color=Blue,Type=Air+Rotorcraft,Name=Lynx HAS.2,CallSign=337 (Lynx HAS.2 815 NAS)\n',
    // Red squadron flight with NATO reporting name in Name, including one detached member without -N
    '7,T=4|4|1000,Color=Red,Type=Air+FixedWing,Name=Q-5 Fantan,CallSign=Q-5 50th Attack Division-1\n',
    '8,T=4|4|1000,Color=Red,Type=Air+FixedWing,Name=Q-5 Fantan,CallSign=Q-5 50th Attack Division-2\n',
    '9,T=4|4|1000,Color=Red,Type=Air+FixedWing,Name=Q-5 Fantan,CallSign=Q-5 50th Attack Division\n',
    // Red flight with no CallSign uses Name
    'A,T=5|5|1000,Color=Red,Type=Air+FixedWing,Name=Tu-22M2\n',
    'B,T=5|5|1000,Color=Red,Type=Air+FixedWing,Name=Tu-22M2\n',
    // Red flight with numeric bort numbers groups by unit type
    'C,T=6|6|1000,Color=Red,Type=Air+FixedWing,Name=Su-27,CallSign=301\n',
    'D,T=6|6|1000,Color=Red,Type=Air+FixedWing,Name=Su-27,CallSign=302\n',
    // Neutral named airliners stay separate
    'E,T=7|7|8000,Color=Green,Type=Air+FixedWing,Name=Tu-154 Airliner,CallSign=Aviaflot\n',
    'F,T=7|7|8000,Color=Green,Type=Air+FixedWing,Name=Tu-154 Airliner,CallSign=Flughansa\n',
  ]));
  const plots=acmiPlot(recording,0);
  assert.equal(plots.find(p=>p.id==='acmi:1')?.details?.classLabel,'A-4Q');
  const coords:Record<string,[number,number]>={
    'acmi:1':[80,60],'acmi:2':[84,61],
    'acmi:3':[220,60],'acmi:4':[225,62],
    'acmi:5':[360,60],'acmi:6':[365,61],
    'acmi:7':[80,170],'acmi:8':[84,171],'acmi:9':[86,173],
    'acmi:A':[220,170],'acmi:B':[224,171],
    'acmi:C':[360,170],'acmi:D':[364,171],
    'acmi:E':[80,270],'acmi:F':[85,272],
  };
  const placed=plan(fromPlots(plots,p=>coords[p.id]));
  assert.deepEqual([...placed.values()].map(l=>l.text).sort(),[
    'Aviaflot','Black 1','Black 2','Cola 3 (2)','Flughansa','Lynx HAS.2 (2)','Q-5 Fantan (3)','Su-27 (2)','Tu-22M2 (2)',
  ]);
});

test('air units without class metadata still strip squadron member suffixes without stripping model numbers',()=>{
  const points:LabelPoint[]=[
    {...point('m1','MiG-25P-1',80,80,'Owned/aircraft/hostile'),air:true},
    {...point('m2','MiG-25P-2',84,81,'Owned/aircraft/hostile'),air:true},
    {...point('y1','Yak-38',220,80,'Owned/aircraft/hostile'),air:true},
    {...point('p1','PS-1',225,82,'Owned/aircraft/hostile'),air:true},
    {...point('s1','FRS.1 801 NAS-1',360,80,'Owned/aircraft/hostile'),air:true},
    {...point('s2','FRS.1 801 NAS-2',364,81,'Owned/aircraft/hostile'),air:true},
    // Callsign sharing only a prefix with unitType does not falsely collapse into unitType
    {...point('h1','Hawkeye 1',80,200,'Owned/aircraft/friendly'),air:true,unitType:'Hawk'},
    {...point('h2','Hawkeye 2',85,202,'Owned/aircraft/friendly'),air:true,unitType:'Hawk'},
    // Multi-word callsigns and squadron names without the aircraft type keep their own stems
    {...point('fe1','Fast Eagle-1',220,200,'Owned/aircraft/friendly'),air:true,unitType:'F-14A'},
    {...point('fe2','Fast Eagle-2',224,201,'Owned/aircraft/friendly'),air:true,unitType:'F-14A'},
    {...point('rc1','Red Crown-1',226,203,'Owned/aircraft/friendly'),air:true,unitType:'F-14A'},
    {...point('sq1','809 NAS-1',360,200,'Owned/aircraft/hostile'),air:true,unitType:'FRS.1'},
    {...point('sq2','809 NAS',364,201,'Owned/aircraft/hostile'),air:true,unitType:'FRS.1'},
    // Exact model designations and weapon marks matching "<name> <num>-<num>" keep their variant suffix
    {...point('mg1','Mirage 2000-5',80,300,'Owned/aircraft/friendly'),air:true,unitType:'Mirage 2000-5'},
    {...point('mg2','Mirage 2000-5',84,301,'Owned/aircraft/friendly'),air:true,unitType:'Mirage 2000-5'},
    {...point('t1','Mk 46-5',220,300,'Owned weapon/torpedo/friendly')},
    {...point('t2','Mk 46-5',224,301,'Owned weapon/torpedo/friendly')},
    // Non-ASCII variant suffixes still match unitType
    {...point('ru1','МиГ-23МЛД 1',360,300,'Owned/aircraft/hostile'),air:true,unitType:'МиГ-23'},
    {...point('ru2','МиГ-23МЛД 2',364,301,'Owned/aircraft/hostile'),air:true,unitType:'МиГ-23'},
  ];
  assert.deepEqual([...plan(points).values()].map(l=>l.text).sort(),[
    '809 NAS (2)','FRS.1 801 NAS (2)','Fast Eagle (2)','Hawkeye 1','Hawkeye 2','MiG-25P (2)','Mirage 2000-5 (2)','Mk 46-5 (2)','PS-1','Red Crown-1','Yak-38','МиГ-23 (2)',
  ]);
});

test('parenthesized NATO-named bort callsigns group in Tacview and destroyed contacts keep their short class caption',async()=>{
  const recording=await readAcmi(new Blob([
    'FileType=text/acmi/tacview\n#0\n',
    '1,T=1|1|500,Color=Red,Type=Air+Rotorcraft,Name=Ka-25PL Hormone-A,CallSign=04 (Ka-25PL)\n',
    '2,T=1|1|500,Color=Red,Type=Air+Rotorcraft,Name=Ka-25PL Hormone-A,CallSign=05 (Ka-25PL)\n',
    '3,T=2|2|500,Color=Blue,Type=Air+FixedWing,Name=   ,CallSign=Solo 1\n',
  ]));
  const plots=acmiPlot(recording,0);
  assert.equal(plots.find(p=>p.id==='acmi:3')?.details?.classLabel,undefined);
  const coords:Record<string,[number,number]>={'acmi:1':[80,80],'acmi:2':[84,81],'acmi:3':[220,80]};
  assert.deepEqual([...plan(fromPlots(plots,p=>coords[p.id])).values()].map(l=>l.text).sort(),[
    'Ka-25PL Hormone-A (2)','Solo 1',
  ]);
  // Destroyed contacts carry detail_label in details.classLabel and must keep their map caption when grouped.
  const destroyed:Plot[]=[
    {id:'track-1',label:'F-14A',position:[1,1],color:'#a0a4ad',kind:'Destroyed',domain:'aircraft',affiliation:'hostile',destroyedAt:10,details:{classLabel:'F-14A Tomcat'}},
    {id:'track-2',label:'F-14A',position:[1,1],color:'#a0a4ad',kind:'Destroyed',domain:'aircraft',affiliation:'hostile',destroyedAt:10,details:{classLabel:'F-14A Tomcat'}},
  ];
  assert.deepEqual([...plan(fromPlots(destroyed,(_,i)=>[80+i*4,80])).values()].map(l=>l.text),['F-14A (2)']);
});
