import { indexTrace,at,original,snapshotAnnotations,snapshotPlot,logEntries,lines,replayOpening,type MapAnnotation,type Trace,type Mark,type Snapshot } from '../shared/replay.ts';
import {readAcmi,acmiPlot,type Recording} from '../shared/acmi.ts';
import type {ChatLine} from '../shared/chat.ts';
import {unitInventory} from '../shared/unit-inventory.ts';
import {trackInspection} from '../shared/track-inspection.ts';
import type {Row,Plot} from '../shared/replay.ts';
import type {CommanderSide} from '../shared/settings.ts';
import {snapshotWithLosses} from '../shared/snapshot-losses.ts';

let trace:Trace|undefined, blob:Blob|undefined, captureUrl:string|undefined, recording:Recording|undefined;
let side:CommanderSide='player';
const snapshots=new Map<number,Snapshot[]>();
let cachedFrame:Snapshot|undefined,cachedRead:Promise<{row:Row;plots:Plot[];annotations:MapAnnotation[]}>|undefined;
let captureTag:string|undefined;
async function captureFile(url:string,optional=false){
  const r=await fetch(url);if(optional&&r.status===404)return;
  if(!r.ok)throw Error('Capture could not be opened.');return r.blob();
}
async function readRecord(ref:{offset:number;length:number}):Promise<Row>{
  if(blob)return original(blob,ref);
  if(!captureUrl)throw Error('Capture is not loaded.');
  const r=await fetch(captureUrl,{headers:{Range:`bytes=${ref.offset}-${ref.offset+ref.length-1}`,...(captureTag?{'If-Match':captureTag}:{})}});
  if(r.status!==206){await r.body?.cancel();throw Error('Recording changed or is unavailable. Reopen it from the library.');}
  return JSON.parse(await r.text());
}
self.onmessage=async({data:d})=>{try{
  if(d.type==='live-history'){
    const r=await fetch(`/api/matches/${d.session}/chat?after=${d.after}`);
    if(!r.ok)throw Error('Live history unavailable.');
    const start=Number(r.headers.get('X-Chat-Start')),endHeader=r.headers.get('X-Chat-End');
    const end=endHeader===null?null:Number(endHeader);
    const stream=r.body??await r.blob(),chat:ChatLine[]=[];
    for await(const [line] of lines(stream)){
      let row:ChatLine;try{row=JSON.parse(line);}catch{continue;}
      if(row.session===d.session)chat.push(row);
    }
    self.postMessage({type:'live-history',session:d.session,start,end,chat});
  }else if(d.type==='open'){
    cachedFrame=undefined;cachedRead=undefined;blob=undefined;captureUrl=undefined;captureTag=undefined;snapshots.clear();
    const loadTrace=async()=>{
      if(d.trace){
        const local:Blob=d.trace;
        blob=local;
        trace=await indexTrace(local);
      }else if(d.capture){
        const url=`/api/matches/${d.capture}`;
        const r=await fetch(url);
        if(!r.ok)throw Error('Capture could not be opened.');
        if(r.body&&r.headers.get('Accept-Ranges')==='bytes'){
          captureUrl=url;
          captureTag=r.headers.get('ETag')??undefined;
          trace=await indexTrace(r.body);
        }else{
          const loaded=await r.blob();
          blob=loaded;
          trace=await indexTrace(loaded);
        }
      }else return;
      for(const s of trace.snapshots){const rows=snapshots.get(s.scene);if(rows)rows.push(s);else snapshots.set(s.scene,[s]);}
    };
    const loadTacview=async():Promise<{map?:Recording;warning?:string}>=>{
      try{
        let acmi=d.acmi;
        for(const capture of d.tacviewCaptures??[]){
          if(acmi)break;
          acmi=await captureFile(`/api/matches/${capture}/tacview`,true);
        }
        return {map:acmi?await readAcmi(acmi):undefined};
      }
      catch(e){if(!d.trace&&!d.capture)throw e;return {warning:'Tacview could not be opened'};}
    };
    // A companion transcript is usable while a larger Tacview file is still loading.
    const pendingTacview=d.capture?loadTacview():undefined;
    const [,initial]=await Promise.all([loadTrace(),pendingTacview?undefined:loadTacview()]);
    side=d.side??trace?.side??'player';
    const logs=[];for(const f of d.logs??[])logs.push(...logEntries(await f.text()));
    const initialMap=initial?.map;
    if(initialMap)recording=initialMap;
    self.postMessage({type:'opened',marks:trace?.marks??[],ownership:trace?.ownership??[],scenes:trace?.scenes??[],clocks:trace?.clocks??{},missions:trace?.missions??{},objectives:trace?.objectives??{},tacviewClock:initialMap?.clock,skipped:trace?.skipped??0,snapshotCount:trace?.snapshots.length??0,
       acmiCount:initialMap?.tracks.size??0,opening:replayOpening(trace,initialMap?.start,d.resumeAt,initialMap?.end),side,
        end:Math.max(trace?.end??0,initialMap?.end??0),logs,warning:initial?.warning});
    if(pendingTacview){
      const {map,warning}=await pendingTacview;
      // The transcript can already accept a manual attachment while the download runs.
      if(recording)return;
      recording=map;
      self.postMessage({type:'tacview-loaded',acmiCount:recording?.tracks.size??0,start:recording?.start,end:recording?.end,tacviewClock:recording?.clock,warning});
    }
  }else if(d.type==='attach-tacview'){
    try{
      const next=await readAcmi(d.file);recording=next;
      self.postMessage({type:'attached-tacview',acmiCount:next.tracks.size,start:next.start,end:next.end,tacviewClock:next.clock,file:d.file});
    }catch(e){self.postMessage({type:'attach-error',message:String(e)});}
  }else if(d.type==='seek'){
    const frame=at(snapshots.get(d.scene)??[],d.time);
    const sceneLosses=trace?.losses[d.scene]??[];
    if(frame!==cachedFrame){
      cachedFrame=frame;
      cachedRead=frame&&readRecord(frame).then(row=>({row,plots:snapshotPlot(row,frame.motions,side,frame.launchDecks,trace?.headingCorrections?.[frame.scene]),annotations:snapshotAnnotations(row)})).catch(error=>{
        if(cachedFrame===frame){cachedFrame=undefined;cachedRead=undefined;}
        throw error;
      });
    }
    const picture=await cachedRead,playerRows=picture?.plots??[];
    const rows=d.source==='snapshot'?snapshotWithLosses(playerRows,sceneLosses,d.time,side,d.hideDestroyedAir!==false):recording?acmiPlot(recording,d.time):[];
    // Tacview stays pure Tacview data: side-published annotations only show on Side plot.
    const annotations=d.source==='snapshot'?picture?.annotations??[]:[];
    const trackId=typeof d.object==='string'&&!d.object.startsWith('wp:')&&!d.object.startsWith('area:')&&!d.object.startsWith('ann:')?d.object:'';
    const inventory=picture&&d.source==='snapshot'&&trackId?unitInventory(picture.row,trackId):undefined;
    const inspection=picture&&d.source==='snapshot'&&trackId?trackInspection(picture.row,trackId,frame?.launchDecks):undefined;
    self.postMessage({type:'frame',id:d.id,rows,annotations,playerRows:d.source==='tacview'?playerRows:undefined,snapshotTime:frame?.time,inventory,inspection,object:d.object});
  }else if(d.type==='detail'&&(blob||captureUrl)){const mark:Mark=d.mark;
    const [row,updates]=await Promise.all([readRecord(mark),Promise.all((mark.updates??[]).map(update=>readRecord(update)))]);
    self.postMessage({type:'detail',offset:mark.offset,row,updates});}
}catch(e){self.postMessage({type:'error',message:String(e)});}};
