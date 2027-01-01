import { Gunzip, Unzip, UnzipInflate } from 'fflate';
import { at, colors, type Plot } from './replay.ts';
import {recorderDomain} from './ntds.ts';
import {groundDisplacement} from './ground-motion.ts';
import {HeadingCalibrator,correctLegacyHeading,type HeadingCorrection} from './heading-correction.ts';
import type {MissionClock} from './mission-clock.ts';

const rad=Math.PI/180;
const unknownTrackLifetimeS=60;
type State = {time:number; spawnedAt?:number; name?:string; callSign?:string; color?:string; type?:string; lon?:number; lat?:number; deleted?:boolean;
  fixTime?:number;heading?:number;speedKnots?:number;courseDeg?:number};
export type Recording = {tracks: Map<string,State[]>; start:number; end:number; clock?:MissionClock; headingCorrection?:HeadingCorrection};

// Read the subset emitted by the game: sparse T updates, reference coordinates,
// escaped property values and removals. Store per-object histories, not world copies.
export async function readAcmi(blob: Blob): Promise<Recording> {
  const tracks = new Map<string,State[]>(); let time=0, start=Infinity,end=0, lon0=0,lat0=0,header=false;
  let pending='', continuation='', referenceTime=NaN, seaPower=false; const decoder=new TextDecoder();
  const headingCalibrator=new HeadingCalibrator();
  function line(s:string) {
    s=continuation+s.replace(/\r$/,''); continuation='';
    if (s.endsWith('\\')) { continuation=s.slice(0,-1)+'\n'; return; }
    if (!header && s.trim()) { if (!/^FileType=text\/acmi\/tacview$/i.test(s.trim())) throw Error('Not a Tacview text recording.'); header=true;return; }
    if (s.startsWith('#')) { const n=Number(s.slice(1)); if (Number.isFinite(n)) {time=n;start=Math.min(start,time);end=Math.max(end,time);} return; }
    if (s.startsWith('-')) {const id=s.slice(1);headingCalibrator.drop(id);const history=tracks.get(id); if(history) history.push({time,deleted:true});return;}
    const comma=s.indexOf(','); if(comma<1)return;
    const id=s.slice(0,comma);let history=tracks.get(id);const prev=history?.at(-1);
    const state:State=prev && !prev.deleted?{...prev,time}:{time,spawnedAt:time};let changed=false,fix=false;
    for (const pair of s.slice(comma+1).match(/(?:\\.|[^,\\])+/gs) ?? []) {
      const at=pair.indexOf('=');if(at<1)continue;
      const k=pair.slice(0,at),v=pair.slice(at+1).replace(/\\([\\,])/g,'$1');
      if(id==='0') {
        if(k==='ReferenceLongitude')lon0=Number(v)||0;
        if(k==='ReferenceLatitude')lat0=Number(v)||0;
        // Stock Sea Power writes scenario UTC to ReferenceTime. RecordingTime is real-world time.
        if(k==='ReferenceTime'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(v))referenceTime=Date.parse(v)/1000;
        if(k==='DataSource')seaPower=/^Sea Power\b/i.test(v);
        continue;
      }
      if(k==='T') {
        const [x,y,,,,yaw]=v.split('|');
        if(x&&Number.isFinite(+x)){state.lon=+x+lon0;fix=true;}
        if(y&&Number.isFinite(+y)){state.lat=+y+lat0;fix=true;}
        if(yaw&&Number.isFinite(+yaw))state.heading=(+yaw%360+360)%360;
        changed=true;
      }
      if(k==='Name') {if(v)state.name=v;changed=true;}
      if(k==='CallSign') {if(v)state.callSign=v;changed=true;}
      if(k==='Type'){state.type=v;changed=true;}
      if(k==='Color'){state.color=v;changed=true;}
    }
    if(fix&&state.lon!==undefined&&state.lat!==undefined){
      const prior=prev?.fixTime===time?history?.at(-2):prev;
      state.fixTime=time;
      if(prior&&!prior.deleted&&prior.fixTime!==undefined&&prior.fixTime<time&&prior.lon!==undefined&&prior.lat!==undefined){
        const {distance,course}=groundDisplacement({lat:prior.lat*rad,lon:prior.lon*rad},{lat:state.lat*rad,lon:state.lon*rad});
        state.speedKnots=distance/(time-prior.fixTime)*3600;state.courseDeg=distance>0?course:undefined;
      }
    }
    if(seaPower&&changed&&state.lon!==undefined&&state.lat!==undefined&&state.heading!==undefined){
      headingCalibrator.observe(id,time,state.lon,state.lat,state.heading,state.speedKnots);
    }
    if(changed) {if(!history) tracks.set(id,history=[]);if(history.at(-1)?.time===time)history[history.length-1]=state;else history.push(state);}
  }
  function chunk(b:Uint8Array,final=false){
    pending+=decoder.decode(b,{stream:!final});
    let pos=0,i:number;
    while((i=pending.indexOf('\n',pos))!==-1){line(pending.slice(pos,i));pos=i+1;}
    pending=pos?pending.slice(pos):pending;
    if(final && pending){line(pending);pending='';}
  }
  const prefix=new Uint8Array(await blob.slice(0,4).arrayBuffer());let feed=(b:Uint8Array,final:boolean)=>chunk(b,final);
  if(prefix[0]===31 && prefix[1]===139){const z=new Gunzip(chunk);feed=(b,f)=>z.push(b,f);}
  else if(prefix[0]===80&&prefix[1]===75){let found=false;const z=new Unzip(file=>{if(!found&&/\.acmi$/i.test(file.name)){found=true;file.ondata=(err,b,f)=>{if(err)throw err;chunk(b,f);};file.start();}});z.register(UnzipInflate);feed=(b,f)=>z.push(b,f);}
  const reader=blob.stream().getReader();try {for(;;){const {value,done}=await reader.read();if(done)break;feed(value,false);}feed(new Uint8Array(),true);}finally{reader.releaseLock();}
  if(!header||!tracks.size)throw Error('No supported ACMI tracks.');
  const clock=seaPower&&start===0&&Number.isFinite(referenceTime)?{zulu_at_zero_s:referenceTime}:undefined;
  const headingCorrection=seaPower?headingCalibrator.fit():undefined;
  return {tracks,start:Number.isFinite(start)?start:0,end,clock,...(headingCorrection?{headingCorrection}:{})};
}
export function acmiPlot(recording:Recording,time:number):Plot[]{
  const out:Plot[]=[];if(time<recording.start||time>recording.end)return out;
  for(const [id,rows] of recording.tracks){
    if(!rows.length||rows[0].time>time)continue;
    const last=rows[rows.length-1];
    if(last.deleted&&last.time<=time)continue;
    const s=at(rows,time);if(!s||s.deleted||s.lon===undefined||s.lat===undefined)continue;
    const domain=recorderDomain(s.type),dot=domain==='unknown';
    if(dot&&time-(s.spawnedAt??s.time)>=unknownTrackLifetimeS)continue;
    const affiliation=({blue:'friendly',red:'hostile',green:'neutral'} as const)[s.color?.toLowerCase() as 'blue'|'red'|'green']??'unknown';
    const name=s.name?.trim()||undefined;
    out.push({id:`acmi:${id}`,identity:s.callSign??name,label:s.callSign||name||id,position:[s.lon,s.lat],kind:s.type||'Recorded object',domain,affiliation,color:dot?colors.unknown:colors[affiliation],marker:dot?'dot':undefined,
      heading:correctLegacyHeading(s.heading,[s.lon,s.lat],recording.headingCorrection),details:{...(name?{classLabel:name}:{}),speedKnots:s.speedKnots,courseDeg:s.courseDeg}});}
  return out;
}
