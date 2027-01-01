import maplibregl,{type GeoJSONSource} from 'maplibre-gl';
import type * as GeoJSON from 'geojson';
import 'maplibre-gl/dist/maplibre-gl.css';
import type {MapAnnotation,Plot} from '../shared/replay.ts';
import {symbolLabel} from '../shared/ntds.ts';
import {coordDisplacement} from '../shared/ground-motion.ts';
import {annotationColor,annotationDescription,annotationOverlays,engagementColor,jammingBadge,sameAnnotations,trackMarker,trackOverlays,waypointBadge,waypointDescription} from './track-overlays.ts';
import {groupStem,layoutTrackLabels,trackLabelMeta,type LabelPoint} from './track-labels.ts';
import {createMapWheelClassifier,type WheelLike} from './wheel-gestures.ts';

const empty=():GeoJSON.FeatureCollection=>({type:'FeatureCollection',features:[]});
// Geographic graticule, anchored to the chart as it pans and zooms.
const graticule:GeoJSON.MultiLineString={type:'MultiLineString',coordinates:[
  ...Array.from({length:36},(_,i)=>[[-180+i*10,-85],[-180+i*10,85]]),
  ...Array.from({length:17},(_,i)=>[[-180,-80+i*10],[0,-80+i*10],[180,-80+i*10]])
]};
export function chart(container:HTMLElement,select:(id:string)=>void) {
  const map=new maplibregl.Map({container,center:[135,15],zoom:3,trackResize:false,attributionControl:false,
    dragRotate:false,touchPitch:false,style:{version:8,sources:{
    world:{type:'geojson',data:'/charts/world.geojson'},grid:{type:'geojson',data:graticule},annotations:{type:'geojson',data:empty()},lines:{type:'geojson',data:empty()}},layers:[
    {id:'water',type:'background',paint:{'background-color':'#0f2247'}},
    ...([['slope','#091633'],['deep','#050d22'],['land','#1c2d2d']] as const).map(([band,color])=>({id:band,type:'fill' as const,source:'world',filter:['==',['get','band'],band] as maplibregl.FilterSpecification,paint:{'fill-color':color}})),
    {id:'graticule',type:'line',source:'grid',paint:{'line-color':'#4b86c9','line-width':1,'line-opacity':.32}},
    {id:'coast',type:'line',source:'world',filter:['==',['get','band'],'land'],paint:{'line-color':'#44aa77','line-width':1.15}},
    {id:'annotations-fill',type:'fill',source:'annotations',filter:['==',['get','kind'],'annotation-fill'],paint:{'fill-color':['get','color'],'fill-opacity':['get','fillOpacity']}},
    {id:'annotations-outline-dashed',type:'line',source:'annotations',filter:['all',['==',['get','kind'],'annotation-outline'],['==',['get','dashed'],1]],paint:{'line-color':['get','color'],'line-opacity':['get','opacity'],'line-width':['get','width'],'line-dasharray':[5,4]}},
    {id:'annotations-outline-solid',type:'line',source:'annotations',filter:['all',['==',['get','kind'],'annotation-outline'],['==',['get','dashed'],0]],paint:{'line-color':['get','color'],'line-opacity':['get','opacity'],'line-width':['get','width']}},
    {id:'annotations-line',type:'line',source:'annotations',filter:['==',['get','kind'],'annotation-line'],paint:{'line-color':['get','color'],'line-opacity':['get','opacity'],'line-width':['get','width'],'line-dasharray':[6,3]}},
    {id:'routes',type:'line',source:'lines',filter:['in',['get','kind'],['literal',['route','rtb']]],paint:{'line-color':['get','color'],'line-opacity':['get','opacity'],'line-width':0.5,'line-dasharray':[4,3]}},
    {id:'bearings',type:'line',source:'lines',filter:['==',['get','kind'],'bearing'],paint:{'line-color':['get','color'],'line-opacity':['get','opacity'],'line-width':1.2,'line-dasharray':[4,3]}},
    {id:'attack-area',type:'line',source:'lines',filter:['==',['get','kind'],'attack-area'],paint:{'line-color':['get','color'],'line-opacity':['get','opacity'],'line-width':1,'line-dasharray':[3,3]}},
    {id:'terrain-hazard',type:'line',source:'lines',filter:['==',['get','kind'],'terrain-hazard'],paint:{'line-color':['get','color'],'line-opacity':['get','opacity'],'line-width':1.6,'line-dasharray':[2,2]}},
    {id:'engage-planned',type:'line',source:'lines',filter:['==',['get','kind'],'engage-planned'],layout:{'line-cap':'round'},paint:{'line-color':['get','color'],'line-opacity':['get','opacity'],'line-width':0.5,'line-dasharray':[0.5,4]}},
    {id:'engage-current',type:'line',source:'lines',filter:['==',['get','kind'],'engage-current'],paint:{'line-color':['get','color'],'line-opacity':['get','opacity'],'line-width':0.5}},
    {id:'uncertainty',type:'line',source:'lines',filter:['==',['get','kind'],'uncertainty'],layout:{'line-cap':'round'},paint:{'line-color':['get','color'],'line-opacity':['get','opacity'],'line-width':0.5,'line-dasharray':[0,6]}}
  ]}});
  map.touchZoomRotate.disableRotation();
  map.keyboard.disableRotation();
  map.addControl(new maplibregl.NavigationControl({showCompass:false}),'bottom-left');map.addControl(new maplibregl.ScaleControl({unit:'nautical'}),'bottom-right');
  let last:Plot[]=[],lastAnnotations:MapAnnotation[]=[],renderedAnnotations:MapAnnotation[]|undefined,renderedAnnSelected='',selected='',recordedColors=false;let needsFit=true,hadLines=false,hadAnnotations=false;
  type CaptionNode={plot:Plot;text:string;marker:maplibregl.Marker;span:HTMLElement;air?:boolean;unitType?:string;stem:string;family:string;priority:number};
  const captions:CaptionNode[]=[],context=document.createElement('canvas').getContext('2d')!;
  const textWidths=new Map<string,number>();
  let cachedFont='',cachedLineHeight=0;
  let placement:ReturnType<typeof layoutTrackLabels>|undefined;
  let frame=0;
  function clearFontMetrics(){cachedFont='';cachedLineHeight=0;textWidths.clear();}
  function measureWidth(text:string){
    let width=textWidths.get(text);
    if(width===undefined){
      if(textWidths.size>=1024)textWidths.clear();
      width=context.measureText(text).width;
      textWidths.set(text,width);
    }
    return width;
  }
  function queueLabels(){if(!frame)frame=requestAnimationFrame(placeLabels);}
  function placeLabels(){
    frame=0;const view=container.getBoundingClientRect();if(!view.width||!view.height||!captions.length){placement=undefined;return;}
    if(!cachedFont){
      const css=getComputedStyle(captions[0].span);
      cachedFont=`${css.fontSize} ${css.fontFamily}`;
      cachedLineHeight=Math.ceil(parseFloat(css.lineHeight));
      context.font=cachedFont;
      textWidths.clear();
    }
    const height=cachedLineHeight;
    // Batch geometry reads before any DOM writes. Markers supply the actual wrapped
    // world copy, icon dimensions and screen center used by MapLibre.
    const points:LabelPoint[]=captions.map(({plot:p,marker,text,air,unitType,stem,family,priority})=>{
      const r=marker.getElement().getBoundingClientRect(),rx=r.width/2,ry=r.height/2;
      return {id:p.id,text,x:r.left-view.left+rx,y:r.top-view.top+ry,rx,ry,air,unitType,stem,family,priority};
    });
    const obstacles=Array.from(container.parentElement!.querySelectorAll('.mapbar,.symbol-key summary,.symbol-key[open] .symbol-panel,.track-card,.maplibregl-ctrl'),el=>{
      const r=el.getBoundingClientRect();return {left:r.left-view.left,top:r.top-view.top,right:r.right-view.left,bottom:r.bottom-view.top};
    });
    placement=layoutTrackLabels(points,view.width,view.height,height,measureWidth,selected,obstacles,placement);
    for(const {plot,span} of captions){const label=placement.get(plot.id);span.hidden=!label;if(!label)continue;
      if(span.textContent!==label.text)span.textContent=label.text;
      const transform=`translate(${label.dx}px,${label.dy}px)`;
      if(span.style.transform!==transform)span.style.transform=transform;
    }
  }
  const observer=new ResizeObserver(([entry])=>{if(entry.contentRect.width&&entry.contentRect.height){map.resize();if(needsFit)draw(last);queueLabels();}});observer.observe(container);
  const overlays=trackOverlays<maplibregl.Marker>((p,pos,marker)=>{
    if(!marker){const el=document.createElement('button');el.type='button';el.className='track';const icon=document.createElement('b'),label=document.createElement('span');
      const bearings=document.createElement('span'),badge=document.createElement('span');bearings.className='track-jam-bearings';badge.className='track-jam-badge';
      bearings.setAttribute('aria-hidden','true');badge.setAttribute('aria-hidden','true');
      label.className='track-label';label.hidden=true;el.append(icon,bearings,badge,label);el.onclick=e=>{e.stopPropagation();select(p.id);};
      marker=new maplibregl.Marker({element:el,anchor:'center',subpixelPositioning:true}).setLngLat(pos).addTo(map);}
    const mapBearing=map.getBearing(),dot=p.marker==='dot',{glyph,label,motionLabel}=trackMarker(p,mapBearing);
    // Offset a bearing-only badge toward its fan so it doesn't cover the observing
    // unit at the vertex. This is a pixel offset, not a second plotted position.
    const fan=!p.position&&p.bearing,angle=fan?(fan.degrees-mapBearing)*Math.PI/180:0;
    const [x,y]=fan?[24*Math.sin(angle),-24*Math.cos(angle)]:[0,0],offset=marker.getOffset();
    if(offset.x!==x||offset.y!==y)marker.setOffset([x,y]);
    const currentPos=marker.getLngLat();
    if(currentPos.lng!==pos[0]||currentPos.lat!==pos[1])marker.setLngLat(pos);
    const el=marker.getElement();
    if(el.dataset.color!==p.color){el.dataset.color=p.color;el.style.color=p.color;}
    el.classList.toggle('track-dimmed',!!p.dimmed);
    const jamming=jammingBadge(p),ew=p.electronicWarfare;
    const bearings=el.children[1] as HTMLElement,badge=el.children[2] as HTMLElement;
    badge.hidden=!jamming;
    const badgeGlyph=jamming?'☼':'';if(badge.textContent!==badgeGlyph)badge.textContent=badgeGlyph;
    el.classList.toggle('track-bearing-badge',!p.position);
    bearings.classList.toggle('estimated',ew?.jam_bearing_basis==='estimated_from_own_emitter');
    const headings=p.position?ew?.jam_bearings_true_deg:undefined;
    const bearingKey=headings?`${mapBearing}:${headings.join(',')}`:'';
    if(bearings.dataset.angles!==bearingKey){
      bearings.dataset.angles=bearingKey;
      bearings.replaceChildren(...(headings??[]).map(heading=>{
        const arc=document.createElement('i');arc.style.transform=`rotate(${heading-mapBearing}deg)`;return arc;
      }));
    }
    el.classList.toggle('track-dot',dot);
    const pressed=String(p.id===selected);if(el.getAttribute('aria-pressed')!==pressed)el.setAttribute('aria-pressed',pressed);
    const description=`${p.label} · ${symbolLabel(p.affiliation,recordedColors)} · ${p.domain}${p.destroyedAt!==undefined?' · Destroyed · last reported position':motionLabel?` · ${motionLabel}`:''}${fan?' · Bearing only':''}${jamming?` · ${jamming}`:''}`;
    const title=dot?'':description;if(el.title!==title)el.title=title;
    if(el.getAttribute('aria-label')!==description)el.setAttribute('aria-label',description);
    if(el.firstElementChild!.textContent!==glyph)el.firstElementChild!.textContent=glyph;
    const span=el.lastElementChild as HTMLElement;
    if(p.position){
      const {air,unitType}=trackLabelMeta(p);
      const stem=groupStem({id:p.id,text:label,air,unitType});
      const family=`${p.kind}/${p.domain}/${p.affiliation}/${!!p.dimmed}`;
      const priority=p.dimmed||p.destroyedAt!==undefined?0:p.commandShip?2:1;
      captions.push({plot:p,text:label,marker,span,air,unitType,stem,family,priority});
    }else span.hidden=true;
    return marker;
  },(p,wp,prevPos,activeRoute,marker)=>{
    if(!marker){
      const el=document.createElement('button');el.type='button';el.className='waypoint';
      const pip=document.createElement('i'),num=document.createElement('span');
      pip.setAttribute('aria-hidden','true');num.className='waypoint-num';
      el.append(pip,num);
      el.onclick=e=>{e.stopPropagation();if(el.dataset.id)select(el.dataset.id);};
      marker=new maplibregl.Marker({element:el,anchor:'center',subpixelPositioning:true}).setLngLat(wp.position).addTo(map);
    }
    const mapBearing=map.getBearing();
    let ox=0,oy=0;
    if(wp.kind==='rtb'){
      // Offset the RTB node slightly along the inbound leg so it never covers the base's NTDS icon.
      const {distance,course}=coordDisplacement(wp.position,prevPos);
      const angle=((distance>1e-4?course:0)-mapBearing)*Math.PI/180;
      ox=12*Math.sin(angle);oy=-12*Math.cos(angle);
    }
    const offset=marker.getOffset();
    if(Math.abs(offset.x-ox)>.5||Math.abs(offset.y-oy)>.5)marker.setOffset([ox,oy]);
    const currentPos=marker.getLngLat();
    if(currentPos.lng!==wp.position[0]||currentPos.lat!==wp.position[1])marker.setLngLat(wp.position);
    const el=marker.getElement();
    if(el.dataset.id!==wp.id)el.dataset.id=wp.id;
    const wpColor=wp.kind==='attack'?engagementColor:p.color;
    if(el.dataset.color!==wpColor){el.dataset.color=wpColor;el.style.color=wpColor;}
    el.classList.toggle('waypoint-attack',wp.kind==='attack');
    el.classList.toggle('waypoint-relative',wp.kind==='relative');
    el.classList.toggle('waypoint-rtb',wp.kind==='rtb');
    el.classList.toggle('waypoint-started',wp.started===true);
    el.classList.toggle('waypoint-active-route',activeRoute);
    el.classList.toggle('waypoint-dimmed',!!(p.dimmed||p.routeDimmed));
    const pressed=String(wp.id===selected);if(el.getAttribute('aria-pressed')!==pressed)el.setAttribute('aria-pressed',pressed);
    const description=waypointDescription(p,wp);
    if(el.title!==description)el.title=description;
    if(el.getAttribute('aria-label')!==description)el.setAttribute('aria-label',description);
    const num=el.lastElementChild as HTMLElement;
    const badge=waypointBadge(wp);
    if(num.textContent!==badge)num.textContent=badge;
    return marker;
  });
  const annotations=annotationOverlays<maplibregl.Marker>((a,pos,isSelected,marker)=>{
    const labelOnly=a.kind==='label';
    if(marker&&(marker.getElement().tagName==='SPAN')!==labelOnly){marker.remove();marker=undefined;}
    if(!marker){
      const el=document.createElement(labelOnly?'span':'button');
      if(el instanceof HTMLButtonElement){
        el.type='button';
        el.onclick=e=>{e.stopPropagation();if(el.dataset.id)select(el.dataset.id);};
      }else{
        el.setAttribute('aria-hidden','true');
      }
      el.className='map-annotation';
      const text=document.createElement('span');text.className='map-annotation-label';
      el.append(text);
      marker=new maplibregl.Marker({element:el,anchor:'center',subpixelPositioning:true}).setLngLat(pos).addTo(map);
    }
    const currentPos=marker.getLngLat();
    if(currentPos.lng!==pos[0]||currentPos.lat!==pos[1])marker.setLngLat(pos);
    const el=marker.getElement();
    if(el.dataset.id!==a.id)el.dataset.id=a.id;
    const color=annotationColor(a);
    if(el.dataset.color!==color){el.dataset.color=color;el.style.color=color;}
    const hasArea=a.kind==='mission_area'&&(a.radiusNmi??0)>0||a.kind==='circle'&&(a.radiusNmi??0)>0||a.kind==='oval'||a.kind==='rectangle'||a.kind==='polygon'||a.kind==='patrol_zone';
    el.classList.toggle('annotation-completed',a.completed===true);
    el.classList.toggle('annotation-moving',a.moving===true);
    el.classList.toggle('annotation-patrol',a.kind==='patrol_zone');
    el.classList.toggle('annotation-area',hasArea);
    el.classList.toggle('annotation-label-only',labelOnly);
    el.classList.toggle('annotation-point',!hasArea&&!labelOnly);
    if(!labelOnly){
      const pressed=String(isSelected);if(el.getAttribute('aria-pressed')!==pressed)el.setAttribute('aria-pressed',pressed);
      const description=annotationDescription(a);
      if(el.title!==description)el.title=description;
      if(el.getAttribute('aria-label')!==description)el.setAttribute('aria-label',description);
    }
    const labelText=a.completed?`${a.label} ✓`:a.label;
    const span=el.lastElementChild as HTMLElement;
    if(span.textContent!==labelText)span.textContent=labelText;
    return marker;
  });
  function draw(rows:Plot[],focus=false){last=rows;const source=map.getSource<GeoJSONSource>('lines');if(!source)return;
    const bounds=new maplibregl.LngLatBounds();captions.length=0;
    const fitExtend=focus||needsFit?(pos:[number,number])=>bounds.extend(pos):undefined;
    const collection=overlays(rows,fitExtend,selected);
    const hasLines=collection.features.length>0;
    if(hasLines||hadLines){source.setData(collection);hadLines=hasLines;}
    const annSource=map.getSource<GeoJSONSource>('annotations');
    if(annSource){
      const annSelected=selected.startsWith('area:')||selected.startsWith('ann:')?selected:'';
      const unchanged=renderedAnnotations!==undefined&&renderedAnnSelected===annSelected&&
        (renderedAnnotations===lastAnnotations||sameAnnotations(renderedAnnotations,lastAnnotations));
      if(!unchanged||fitExtend){
        renderedAnnotations=lastAnnotations;renderedAnnSelected=annSelected;
        const annCollection=annotations(lastAnnotations,fitExtend,annSelected);
        const hasAnn=annCollection.features.length>0;
        if(hasAnn||hadAnnotations){annSource.setData(annCollection);hadAnnotations=hasAnn;}
      }
    }
    queueLabels();
    if(!bounds.isEmpty()&&container.clientWidth&&container.clientHeight){map.resize();map.fitBounds(bounds,{padding:62,maxZoom:8,duration:0});needsFit=false;}
  }
  function resetPlacement(){placement=undefined;}
  const onFontsLoaded=()=>{clearFontMetrics();queueLabels();};
  map.on('load',()=>{renderedAnnotations=undefined;draw(last);});map.on('rotateend',()=>draw(last));map.on('move',queueLabels);
  map.on('zoom',resetPlacement);map.on('rotate',resetPlacement);map.on('pitch',resetPlacement);
  const canvasContainer=map.getCanvasContainer();
  const mapWheel=createMapWheelClassifier();
  const onWheel=(e:WheelEvent)=>{
    const gesture=mapWheel.classify(e as WheelEvent&WheelLike,performance.now(),container.clientHeight||400);
    if(gesture.action!=='pan')return;
    e.preventDefault();
    e.stopPropagation();
    if(gesture.dx||gesture.dy)map.panBy([gesture.dx,gesture.dy],{animate:false},{originalEvent:e});
  };
  canvasContainer.addEventListener('wheel',onWheel,{passive:false,capture:true});
  const pane=container.parentElement!;pane.addEventListener('toggle',queueLabels,true);
  document.fonts.addEventListener('loadingdone',onFontsLoaded);
  return {draw:(rows:Plot[],id:string,tacview:boolean,anns:MapAnnotation[]=[])=>{selected=id;recordedColors=tacview;lastAnnotations=anns;draw(rows);},reset:()=>{needsFit=true;renderedAnnotations=undefined;mapWheel.reset();resetPlacement();},fit:()=>draw(last,true),destroy:()=>{observer.disconnect();canvasContainer.removeEventListener('wheel',onWheel,true);pane.removeEventListener('toggle',queueLabels,true);document.fonts.removeEventListener('loadingdone',onFontsLoaded);map.remove();cancelAnimationFrame(frame);}};
}
