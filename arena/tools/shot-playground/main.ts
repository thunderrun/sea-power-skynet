import {Stage,type Curves,type Move} from './stage.ts';
import {sample,type Actor,type Reel,type Cut,type Desk} from './recording.ts';
import {at} from '../../companion/shared/replay.ts';
import {motionKeys} from '../../companion/shared/cinematic.ts';
const defaultMotion=motionKeys(0,0);
const el=<T extends HTMLElement=HTMLElement>(id:string)=>document.getElementById(id) as T;
const sel=(id:string)=>el<HTMLSelectElement>(id),input=(id:string)=>el<HTMLInputElement>(id),button=(id:string)=>el<HTMLButtonElement>(id);
const options=(s:HTMLSelectElement,rows:[string,string][])=>s.replaceChildren(...rows.map(([v,n])=>new Option(n,v)));
const fmt=(s:number)=>`${Math.floor(s/60)}:${(s%60).toFixed(1).padStart(4,'0')}`;
let reel:Reel,stage:Stage,time=0,playing=false,manualStart=0,dirty=true,actorList='',job:Worker|undefined,loadId=0,manualSide=1;
let lastDesk:Desk|undefined;
const scene=()=>reel?.scenes[Number(sel('scene').value)||0],manual=()=>sel('mode').value==='manual';
const cutAt=()=>at(scene().cuts,time),end=()=>scene().frames.at(-1)!.time;
function play(on:boolean){playing=on;button('play').textContent=on?'Pause':'Play';dirty=true;}
function seek(t:number){time=Math.max(0,Math.min(end(),t));dirty=true;}
function load(data:Reel,name:string){reel=data;el('status').textContent=`${name} · ${data.samples.toLocaleString()} snapshots${data.limited?' · bounded clip':''}${data.skipped?` · ${data.skipped} malformed lines`:''}`;
  options(sel('scene'),data.scenes.map((s,i)=>[String(i),s.label]));el<HTMLFieldSetElement>('controls').disabled=false;el<HTMLFieldSetElement>('transport').disabled=false;openScene();}
function openScene(){play(false);time=manualStart=0;actorList='';manualSide=1;takes.clear();for(const k of ['A','B'])button('load'+k).disabled=true;sel('mode').value='director';sel('take').value='';const s=scene();input('timeline').max=String(end());
  options(sel('event'),s.cuts.map((c,i)=>[String(i),`${fmt(c.time)} · ${c.reason} / ${c.move}`]));
  options(sel('mark'),[['','Choose an event'],...s.events.map((e,i):[string,string]=>[String(i),`${fmt(e.time)} · ${e.kind.replaceAll('_',' ')}${e.subject?' / '+e.subject:''}`])]);
  if(!s.cuts.length)sel('mode').value='manual';dirty=true;}
function audition(){if(!manual()){const cut=cutAt();manualStart=cut?.time??time;manualSide=cut?.direction??1;sel('mode').value='manual';}dirty=true;}
sel('mode').onchange=()=>{manualStart=cutAt()?.time??time;manualSide=cutAt()?.direction??1;dirty=true;};sel('scene').onchange=openScene;
sel('event').onchange=()=>{sel('mode').value='director';seek(scene().cuts[+sel('event').value].time);};
sel('mark').onchange=()=>{if(!sel('mark').value)return;const mark=scene().events[+sel('mark').value];play(false);seek(mark.time);sel('mode').value='director';draw();
  if(mark.subject){audition();manualStart=time;sel('actor').value=mark.subject;}dirty=true;};
sel('actor').onchange=()=>{audition();manualStart=time;};sel('move').onchange=sel('take').onchange=audition;sel('partner').onchange=()=>{audition();manualStart=time;};
input('timeline').oninput=()=>{seek(+input('timeline').value);if(manual())manualStart=time;};
button('play').onclick=()=>{if(time>=end())seek(0);play(!playing);};button('restart').onclick=()=>{seek(manual()?manualStart:cutAt()?.time??0);play(true);};
const trims=()=>({side:input('mirror').checked?-1:1,distance:+input('distance').value,zoom:+input('zoom').value,elevation:+input('elevation').value,shake:input('shake').checked});
function updateTrims(){const k=trims();el('distanceValue').textContent=k.distance.toFixed(2)+'×';el('zoomValue').textContent=k.zoom+'°';el('elevationValue').textContent=k.elevation+' m';dirty=true;}
for(const id of ['mirror','distance','zoom','elevation','shake'])input(id).oninput=updateTrims;
button('reset').onclick=()=>{for(const id of ['zoom','elevation'])input(id).value='0';input('distance').value='1';input('mirror').checked=false;input('shake').checked=true;updateTrims();};
type Take={time:number;start:number;side:number;auto:boolean;actor:string;partner:string;move:string;take:string;knobs:ReturnType<typeof trims>};const takes=new Map<string,Take>();
for(const k of ['A','B']){button('save'+k).onclick=()=>{const cut=cutAt();takes.set(k,{time,start:manual()?manualStart:cut?.time??time,side:manual()?manualSide:cut?.direction??1,auto:!manual(),
  actor:sel('actor').value,partner:sel('partner').value,move:sel('move').value,take:sel('take').value,knobs:trims()});button('load'+k).disabled=false;button('load'+k).title=`${sel('move').value} at ${fmt(time)}`;};
  button('load'+k).onclick=()=>{const v=takes.get(k)!;play(false);seek(v.time);sel('mode').value=v.auto?'director':'manual';manualStart=v.start;manualSide=v.side;draw();
    for(const id of ['actor','partner','move','take'] as const)sel(id).value=v[id];for(const id of ['distance','elevation','zoom'] as const)input(id).value=String(v.knobs[id]);
    input('mirror').checked=v.knobs.side===-1;input('shake').checked=v.knobs.shake;updateTrims();};}
input('file').onchange=()=>{const file=input('file').files?.[0];if(!file)return;loadId++;job?.terminate();play(false);el('status').textContent=`Reading ${file.name}…`;
  const worker=new Worker(new URL('./load.worker.ts',import.meta.url),{type:'module'});job=worker;worker.onmessage=({data})=>{worker.terminate();if(data.error)el('status').textContent=data.error;else load(data.reel,file.name);};worker.onerror=()=>{worker.terminate();el('status').textContent='Could not read this recording.';};worker.postMessage(file);};
function draw(){const s=scene(),f=sample(s,time),c=f.cut;const list=f.actors.map(a=>a.id).join('|');if(list!==actorList||!sel('actor').options.length){actorList=list;
    for(const id of ['actor','partner']){const pick=sel(id),was=pick.value,rows=f.actors.map(a=>[a.id,`${a.label} · ${a.domain}${a.estimated?' (est.)':''}`] as [string,string]);if(id==='partner')rows.unshift(['','None']);
      options(pick,rows);if(rows.some(([v])=>v===was))pick.value=was;else if(manual()&&was){pick.add(new Option(`${was} · not in current plot`,was));pick.value=was;}}}
  const auto=!manual(),id=auto?c?.subject:sel('actor').value;
  let move:Move=auto?c?.move??'wide':sel('move').value as Move,target=f.actors.find(a=>a.id===id);
  const plantedAt=auto?c?.plantedAt:undefined,planted=plantedAt!==undefined&&time>=plantedAt;
  if(auto&&(move==='outcome-wide'||planted)&&!target)target=c?.impact?.point??c?.lastFix;
  if(auto&&c?.lossFix&&!target){const fix=c.lossFix;target={id:c.subject,label:fix.label+' · last position',lat:fix.lat,lon:fix.lon,height:fix.heightM,domain:move==='wreck'?'surface':'unknown',estimated:true};if(move!=='wreck')move='aftermath';}
  if(auto&&c){sel('actor').value=c.subject;sel('move').value=move;sel('partner').value=c.formation?.[0]??c.secondary??(move==='torpedo-chase'?'':c.other??'');sel('event').value=String(s.cuts.indexOf(c));}
  const desk=at(s.desk,time);el('program').textContent=c?`${c.narrative}  /  ${c.reason}  /  ${f.actors.find(a=>a.id===c.subject)?.label??c.lossFix?.label??c.subject}`:'No on-air subject';
  if(desk!==lastDesk){lastDesk=desk;el('decision').textContent=desk?.decision??'';el('standbys').replaceChildren(...(desk?.standby??[]).map(p=>{
    const b=document.createElement('button');b.textContent=`${p.score} · ${f.actors.find(a=>a.id===p.subject)?.label??p.subject} / ${p.move}${p.formation?` · ${1+p.formation.length} ${p.move==='flight-quarter'?'aircraft':'hulls'}`:p.secondary?(p.move==='torpedo-chase'?' + target':p.move==='air-evasion'||p.move==='air-impact-target'||p.move==='air-impact-flyby'||p.move==='air-mount-aft'||p.move==='air-mount-tail-fwd'||p.move==='air-maneuver'?' + threat':' + wing'):''}`;
    b.title=`Audition ${p.narrative}: ${p.reason} (${p.action})`;b.onclick=()=>{play(false);audition();manualStart=time;sel('actor').value=p.subject;sel('move').value=p.move;sel('partner').value=p.formation?.[0]??p.secondary??'';};return b;}));}
  const start=auto?c?.time??0:manualStart;const age=Math.max(0,time-start);
  if(!target){stage.clear();el('slate').textContent=`${id??'Subject'} · no positioned subject at this time`;}
  else{const eyeStart=planted?plantedAt:start;
    const initial=anchorAt(s,eyeStart,target);
    const partnerId=auto?(c?.formation?.[0]??(move==='tracking'||move==='torpedo-chase'||move==='air-evasion'||move==='air-impact-target'||move==='air-impact-flyby'||move==='air-mount-aft'||move==='air-mount-tail-fwd'?c?.secondary:c?.other)):sel('partner').value;
    const motion=(auto?c:at(s.cuts,manualStart))?.motion??defaultMotion,take=sel('take').value;
    const keys=!auto&&take?{...motion,path:Number(take)-1}:motion;
    const prior=auto&&c?.reason==='weapon-outcome'?s.cuts[s.cuts.indexOf(c)-1]:undefined;
    const flight=planted?c:prior&&prior.subject===id&&prior.move!=='weapon-lookback'&&(prior.reason==='weapon-follow'||prior.reason==='weapon-lock')?prior:undefined;
    const preview=stage.draw(s,f,target,initial.actor,move,auto?c?.direction??1:manualSide,age,eyeStart,initial.rate,initial.actor.knots??0,partnerId,trims(),keys,flight,auto?c?.formation:undefined);
    const path=preview.move==='carrier-bow'?'bow · looking down the flight deck':
      preview.move==='carrier-stern'?'stern · rising over the aft quarter':
      preview.move==='weapon-chase'?`action loop ${keys.path+1}`:preview.move==='weapon-chase-tele'?'rear-quarter drift':preview.move==='weapon-ride'?'ride-in to impact':preview.move==='air-impact-target'?'target quarter to impact':preview.move==='air-impact-flyby'?'planted wide impact flyby':preview.move==='air-mount-tail-fwd'?'forward tail GoPro':preview.move==='aftermath'?'hold':preview.move==='fly-by'?'fixed eye · aircraft centered':preview.move==='air-maneuver'?'off-center rear chase':preview.move==='air-drop-release'?['high side-quarter drop','high rear-quarter drop','high beam drop','high front-quarter drop'][keys.path]:preview.move==='air-wide'?['wide rear quarter','wide beam','high aft quarter','wide front quarter'][keys.path]:preview.move==='air-portrait'?['low centered','shallow side','rear quarter','high front quarter'][keys.path]:preview.move==='sub-quarter'?['high bow quarter','high aft quarter','low sweeping bow','high sail dive'][keys.path]:preview.move==='sub-bow'?'low front quarter':preview.move==='sub-stern'?'astern propeller':preview.move==='torpedo-profile'?'torpedo wake profile':['L→R','R→L','fore→aft','aft→fore'][keys.path];
    const hit=auto?c?.impact:undefined;
    const crossing=preview.mounted?'\nAirframe locked · bank and pitch estimated from the plot':hit&&time>=hit.fromTime?`\n${time<hit.at?'Reconstructed final approach':'Recorded hit · approximate marker'} · ${hit.target.label} (last reported pose)`:
      auto&&c?.dropStart&&time<c.dropStart.at?'\nRelease reconstructed from the recorded aircraft pose':'';
    el('slate').textContent=`${target.label}${target.estimated?' · estimated':''}   /   ${planted?'planted chase':preview.move+(preview.move!==move?' (fallback)':'')}   /   ${preview.fov.toFixed(1)}° vertical\n${auto?c?.reason??'director':'manual audition'}  ·  shot +${age.toFixed(1)} s  ·  ${planted?'hold':preview.group?`${preview.group} ${preview.move==='flight-quarter'?'aircraft · subject anchor':'hulls · leader anchor'}`:path}  ·  ${preview.model}${target.height==null?' · height unknown':''}${crossing}`;}
  input('timeline').value=String(time);el('clock').textContent=`Preview ${fmt(time)} / ${fmt(end())}   ·   sim ${fmt(f.sim)}   ·   recorded rate ${f.rate}×`;
}
let cache:{scene:ReturnType<typeof scene>;start:number;id:string;actor:Actor;rate:number}|undefined;
function anchorAt(s:ReturnType<typeof scene>,start:number,actor:Actor){if(cache?.scene===s&&cache.start===start&&cache.id===actor.id)return cache;
  const f=sample(s,start);return cache={scene:s,start,id:actor.id,actor:f.actors.find(a=>a.id===actor.id)??actor,rate:f.rate||1};}
let previous=performance.now();function tick(now:number){if(reel&&(playing||dirty)){dirty=false;if(playing){const cut=cutAt(),start=manual()?manualStart:cut?.time??0;
      const next=manual()?Math.min(end(),start+30):scene().cuts[scene().cuts.indexOf(cut as Cut)+1]?.time??end();
      time+=Math.min(.15,(now-previous)/1000)*Number(sel('speed').value);if(input('loop').checked&&time>=next)time=start;else if(time>=end()){time=end();play(false);}}
    draw();}previous=now;requestAnimationFrame(tick);}
async function init(){try{const curves:Curves=await (await fetch('/curves.json')).json();stage=new Stage(el<HTMLCanvasElement>('stage'),curves,()=>dirty=true);
    options(sel('move'),Object.keys(curves.lenses).map(k=>[k,k]));new ResizeObserver(()=>dirty=true).observe(el('stage'));requestAnimationFrame(tick);
    const names:string[]=await (await fetch('/clips.json')).json(),query=new URLSearchParams(location.search);
    const speed=query.get('speed');if(speed&&[...sel('speed').options].some(option=>option.value===speed))sel('speed').value=speed;
    options(sel('clips'),names.map((n,i)=>[String(i),n]));el('library').hidden=!names.length;
    const initialClip=Math.max(0,Math.min(names.length-1,Number(query.get('clip'))||0));sel('clips').value=String(initialClip);
    const review=async(t=0)=>{const id=++loadId;job?.terminate();play(false);const clip=await (await fetch(`/clip.json?i=${sel('clips').value}`)).json();if(id===loadId&&clip){load(clip.reel,clip.name);seek(t);}};
    sel('clips').onchange=()=>void review();if(names.length&&!loadId){
      await review(Number(query.get('t'))||0);
      const move=query.get('move');if(reel&&move&&Object.hasOwn(curves.lenses,move)){
        const f=sample(scene(),time),id=query.get('actor');
        const actor=f.actors.find(a=>a.id===id)??f.actors.find(a=>a.id===f.cut?.subject)??f.actors[0];
        if(actor){draw();audition();manualStart=time;sel('actor').value=actor.id;sel('move').value=move;sel('partner').value=query.get('partner')??'';
          const take=query.get('take');if(take&&/^[1-4]$/.test(take))sel('take').value=take;}}
    }
  }catch(e){el('status').textContent=`Playground unavailable: ${e}`;}}
void init();
