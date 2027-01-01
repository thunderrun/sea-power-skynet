import {createEffect,createMemo,createSignal,For,Index,onCleanup,Show} from 'solid-js';
import {stripRichText,type MissionBriefing,type MissionObjectiveItem,type MissionReportItem} from '../shared/mission-briefing.ts';
import type {MapAnnotation} from '../shared/replay.ts';
import {ModalDialog} from './ModalDialog.tsx';

type BriefingImage={key:string;mimeType:string;data:string};

export function hasBriefing(briefing?:MissionBriefing,objectives?:MissionObjectiveItem[],reports?:MissionReportItem[],annotations?:MapAnnotation[]){
  return !!(briefing?.description?.trim()||briefing?.briefing?.trim()||briefing?.orders?.trim()||
    objectives?.length||reports?.length||annotations?.length);
}

const objectiveStateText:Record<MissionObjectiveItem['state'],string>={
  active:'Active',completed:'Completed',failed:'Failed',cancelled:'Cancelled',unknown:'Unknown',
};

export function BriefingDialog(props:{
  title:string;
  briefing?:MissionBriefing;
  objectives?:MissionObjectiveItem[];
  reports?:MissionReportItem[];
  annotations?:MapAnnotation[];
  imagesUrl?:string;
  onSelectAnnotation?:(id:string)=>void;
  close:()=>void;
}){
  const description=createMemo(()=>props.briefing?.description?stripRichText(props.briefing.description)||undefined:undefined);
  const briefing=createMemo(()=>props.briefing?.briefing?stripRichText(props.briefing.briefing)||undefined:undefined);
  const orders=createMemo(()=>props.briefing?.orders?stripRichText(props.briefing.orders)||undefined:undefined);
  const imagesUrl=createMemo(()=>props.imagesUrl);
  const [images,setImages]=createSignal<BriefingImage[]>([]);
  createEffect(()=>{
    const url=imagesUrl();
    setImages([]);
    if(!url)return;
    const abort=new AbortController();
    onCleanup(()=>abort.abort());
    void fetch(url,{signal:abort.signal}).then(r=>r.ok?r.json():undefined)
      .then(data=>{if(!abort.signal.aborted)setImages(Array.isArray(data?.images)?data.images:[]);})
      .catch(()=>{if(!abort.signal.aborted)setImages([]);});
  });

  const missionAreas=createMemo(()=>props.annotations?.filter(a=>a.kind==='mission_area'||a.kind==='patrol_zone'||a.source==='authored_zone')??[]);

  return <ModalDialog title={props.title} class="briefing-dialog" close={props.close}>
    <div class="briefing-text crt-screen">
      <Show when={description()}><p>{description()}</p></Show>
      <Show when={briefing()&&briefing()!==description()}><p>{briefing()}</p></Show>
      <Show when={orders()&&orders()!==description()&&orders()!==briefing()}><h3>Initial orders</h3><p>{orders()}</p></Show>
      <Show when={images().length}><section class="briefing-section">
        <h3>Briefing attachments</h3>
        <div class="briefing-images"><For each={images()}>{img=><figure class="briefing-figure">
          <img src={`data:${img.mimeType};base64,${img.data}`} alt={img.key}/>
          <figcaption>{img.key}</figcaption>
        </figure>}</For></div>
      </section></Show>
      <Show when={props.objectives?.length}><section class="briefing-section">
        <h3>Objectives</h3>
        <ul class="briefing-objectives"><Index each={props.objectives}>{obj=><li class={`obj-state-${obj().state}`}>
          <span class="obj-badge">{objectiveStateText[obj().state]}</span>
          <span>{obj().name}</span>
        </li>}</Index></ul>
      </section></Show>
      <Show when={missionAreas().length}><section class="briefing-section">
        <h3>Map areas &amp; zones</h3>
        <ul class="briefing-areas"><Index each={missionAreas()}>{area=><li>
          <Show when={props.onSelectAnnotation} fallback={<span>{area().label}</span>}>
            <button type="button" class="fact-link" onClick={()=>{props.onSelectAnnotation!(area().id);props.close();}}>{area().label}</button>
          </Show>
          <small>{[
            area().kind==='mission_area'?(area().completed?'Completed':'Active'):area().kind==='patrol_zone'?(area().zoneType?`${area().zoneType} patrol`:'Patrol zone'):(area().zoneType??'Zone'),
            area().radiusNmi!=null&&area().radiusNmi!>0?`${area().radiusNmi!>=10?area().radiusNmi!.toFixed(1):area().radiusNmi!.toFixed(2)} nmi`:undefined,
            area().moving?'Moving':undefined,
          ].filter(Boolean).join(' · ')}</small>
        </li>}</Index></ul>
      </section></Show>
      <Show when={props.reports?.length}><section class="briefing-section">
        <h3>Intel &amp; mission updates</h3>
        <ul class="briefing-reports"><Index each={props.reports}>{r=><li>
          <div class="briefing-report-head">
            <strong>{r().kind==='intel'?'Intel report':r().kind==='briefing'?'Briefing update':'Mission message'}</strong>
            <Show when={r().time}><small>{r().time}</small></Show>
            <Show when={r().truncated}><small>Truncated</small></Show>
          </div>
          <p>{r().text}</p>
        </li>}</Index></ul>
      </section></Show>
    </div>
  </ModalDialog>;
}

export function MissionTitle(props:{
  title:string;
  briefing?:MissionBriefing;
  objectives?:MissionObjectiveItem[];
  reports?:MissionReportItem[];
  annotations?:MapAnnotation[];
  imagesUrl?:string;
  onSelectAnnotation?:(id:string)=>void;
  onOpen?:()=>void;
}){
  const [open,setOpen]=createSignal(false);
  const available=()=>hasBriefing(props.briefing,props.objectives,props.reports,props.annotations);
  createEffect(()=>{if(!available())setOpen(false);});
  const handleClick=()=>props.onOpen?props.onOpen():setOpen(true);
  return <>
    <Show when={available()} fallback={<h1 title={props.title}>{props.title}</h1>}>
      <h1><button type="button" class="title-button" title="View mission briefing, objectives & intel" aria-haspopup="dialog" onClick={handleClick}>{props.title}</button></h1>
    </Show>
    <Show when={!props.onOpen&&open()}><BriefingDialog title={props.title} briefing={props.briefing} objectives={props.objectives} reports={props.reports} annotations={props.annotations} imagesUrl={props.imagesUrl} onSelectAnnotation={props.onSelectAnnotation} close={()=>setOpen(false)}/></Show>
  </>;
}
