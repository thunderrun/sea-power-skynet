import {createMemo,Index,Show} from 'solid-js';
import {HugeiconsIcon} from '@hugeicons/solid-js';
import {Cancel01Icon} from '@hugeicons/core-free-icons';
import type {Coord,MapAnnotation,Plot} from '../shared/replay.ts';
import {coordDisplacement} from '../shared/ground-motion.ts';
import {IconButton} from './IconButton.tsx';
import {annotationColor,annotationGeometry} from './track-overlays.ts';
import {FactList,formatNumber,formatPoint,humanize,type FactRow} from './card-parts.tsx';

const formatNmi=(value:number)=>`${value>=10?value.toFixed(1):value.toFixed(2)} nmi`;

function pointInPolygon(point:Coord,polygon:Coord[]){
  let inside=false;
  const [x,y]=point;
  for(let i=0,j=polygon.length-1;i<polygon.length;j=i++){
    const [xi,yi]=polygon[i],[xj,yj]=polygon[j];
    const intersect=((yi>y)!==(yj>y))&&(x<((xj-xi)*(y-yi))/(yj-yi)+xi);
    if(intersect)inside=!inside;
  }
  return inside;
}

function insideAnnotation(a:MapAnnotation,pos:Coord,polygons:Coord[][]){
  if((a.kind==='mission_area'||a.kind==='circle')&&a.center&&a.radiusNmi&&a.radiusNmi>0){
    return coordDisplacement(a.center,pos).distance<=a.radiusNmi;
  }
  return polygons.some(ring=>ring.length>=3&&pointInPolygon(pos,ring));
}

export function AreaCard(props:{
  annotation:MapAnnotation;
  plots:Plot[];
  onSelect:(id:string)=>void;
  onClose:()=>void;
}){
  const a=()=>props.annotation;
  const subtitle=createMemo(()=>{
    const item=a();
    if(item.kind==='mission_area')return ['Mission area',item.completed?'Completed':'Active',item.moving?'Moving':undefined].filter(Boolean).join(' · ');
    if(item.kind==='patrol_zone')return [item.zoneType?`${item.zoneType} patrol zone`:'Patrol zone',item.moving?'Moving':undefined].filter(Boolean).join(' · ');
    if(item.source==='authored_zone')return [item.zoneType?`${item.zoneType} zone`:'Map zone',humanize(item.kind)].filter(Boolean).join(' · ');
    if(item.source==='map_point')return 'Reference point';
    return ['Map annotation',humanize(item.kind)].filter(Boolean).join(' · ');
  });

  const facts=createMemo(():FactRow[]=>{
    const item=a(),rows:FactRow[]=[];
    const add=(label:string,text?:string)=>{if(text)rows.push({label,text});};
    if(item.kind==='mission_area'){
      add('Status',item.completed?'Completed':'Active');
      add('Anchor',item.moving?'Moving':'Fixed');
    }else if(item.kind==='patrol_zone'){
      if(item.zoneType)add('Role',item.zoneType);
      if(item.altitudeFt!=null)add('Patrol altitude',`${formatNumber.format(item.altitudeFt)} ft`);
      add('Anchor',item.moving?'Moving with unit':'Fixed');
    }
    if(item.center)add(item.kind==='point'||item.kind==='label'?'Position':'Center',formatPoint(item.center));
    if(item.radiusNmi!=null&&item.radiusNmi>0)add('Radius',formatNmi(item.radiusNmi));
    if(item.radiusXNmi!=null&&item.radiusZNmi!=null)add('Semi-axes',`${formatNmi(item.radiusXNmi)} × ${formatNmi(item.radiusZNmi)}`);
    if(item.widthNmi!=null&&item.heightNmi!=null)add('Size',`${formatNmi(item.widthNmi)} × ${formatNmi(item.heightNmi)}`);
    if(item.bearingDeg!=null)add('Orientation',`${String(Math.round((item.bearingDeg%360+360)%360)%360).padStart(3,'0')}°`);
    if(item.points?.length)add(item.kind==='line'?'Waypoints':'Vertices',String(item.points.length));
    add('Area ID',item.rawId);
    return rows;
  });

  const unitsInside=createMemo(()=>{
    const item=a();
    if(item.kind!=='mission_area'&&item.kind!=='circle'&&item.kind!=='oval'&&item.kind!=='rectangle'&&item.kind!=='polygon'&&item.kind!=='patrol_zone')return [];
    const polygons=(item.kind==='mission_area'||item.kind==='circle')&&item.center&&item.radiusNmi&&item.radiusNmi>0?[]:annotationGeometry(item).polygons;
    return props.plots.filter(p=>p.kind==='Owned'&&p.destroyedAt===undefined&&p.position&&insideAnnotation(item,p.position,polygons));
  },[],{equals:(x,y)=>x.length===y.length&&x.every((p,i)=>p.id===y[i].id&&p.label===y[i].label&&p.details?.classLabel===y[i].details?.classLabel&&p.domain===y[i].domain)});

  return <section class="object track-card area-card bolted-panel" aria-label="Selected map annotation">
    <header>
      <span class="area-card-glyph" aria-hidden="true" style={{'--annotation-ink':annotationColor(a())}}/>
      <div>
        <h2>{a().label}</h2>
        <small>{subtitle()}</small>
      </div>
      <IconButton label="Dismiss annotation details" onClick={props.onClose}><HugeiconsIcon icon={Cancel01Icon} aria-hidden="true"/></IconButton>
    </header>
    <FactList rows={facts()} onSelect={props.onSelect}/>
    <Show when={unitsInside().length}><section class="track-section crt-screen" aria-label="Own units inside">
      <h3>Own units inside ({unitsInside().length})</h3>
      <ul class="track-compact-list"><Index each={unitsInside()}>{u=><li>
        <button type="button" class="fact-link" onClick={()=>props.onSelect(u().id)}>{u().label}</button>
        <span>{u().details?.classLabel??humanize(u().domain)}</span>
      </li>}</Index></ul>
    </section></Show>
  </section>;
}
