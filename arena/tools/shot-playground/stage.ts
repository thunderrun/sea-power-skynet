import * as T from 'three';
import {OBJLoader} from 'three/addons/loaders/OBJLoader.js';
import {mergeGeometries} from 'three/addons/utils/BufferGeometryUtils.js';
import {wrap,type Actor,type Cut,type Scene,sample,sampleActor} from './recording.ts';
import {elevationFits,type Profile} from '../../companion/host/cinematic-framing.ts';
type Domain=Actor['domain'];
import type {CinemaShot,MotionKeys} from '../../companion/shared/cinematic.ts';
import {brakingEye,type BrakeCurve} from './planted-eye.ts';
import {groupStation,type GroupStation} from './group-framing.ts';
import {carrierProxy} from './carrier.ts';
import {isFormationShot,isShipGroup} from '../../companion/shared/cinematic.ts';

export type Move=CinemaShot['move']|'aftermath';
type Pass={placement:Record<string,number[]>;lenses:number[][]};
type Detail={Ahead:number;Across:number;Height:number;LookHeight:number;aim:number[]};
type LaunchDetail={Across:number;Ahead:number;Rise:number;headroom:number[];mix:number[]};
export type Curves={step:number;poses:Partial<Record<Move,number[][][]>>;pans:Partial<Record<Move,number[][][][]>>;flightSway:number[][][];airMounts?:Partial<Record<Move,number[][]>>;wideEye:[number,number,number];subWideEye?:[number,number,number];subLaunch?:Detail[];runwayChases:Move[];evasionLead?:number[];holdBearing:Move[];cantLimit:Record<Move,number>;motionLead:number;motionPeriod:number;actionChase:{maxLengths:number;x:number;y:number;waterClearance:number};waterView:{underwaterClearance:number;subMaxRange:number;subRangeLengths:number;subDepthScale?:number[]};brake:BrakeCurve;bombGuide:{yawLead:number;pitchLimit:number};firingKey:{yawLimit:number;pitchLimit:number;weight:number[]};launchDetails:Partial<Record<Move,LaunchDetail[]>>;torpedoLead:number;pairReach:number;pairStandoff:number;lenses:Record<Move,number[]>;passes:Partial<Record<Move,Pass>>;details:Partial<Record<Move,Detail>>;lengthScaled:Move[];detailTravel:number;detailClearance:number};
export type Tuning={side:number;distance:number;zoom:number;elevation:number;shake:boolean};
const size:Record<Domain,number>={surface:126,aircraft:15,helicopter:20,submarine:74,land:68,missile:4.5,torpedo:5,bomb:3,unknown:8};
// Rendering proxies are not the actual hulls. Give full-size flight decks honest scale.
const shipLength=(actor:Actor)=>/\bLH[AD]-\d+\b/.test(actor.label)?250:actor.carrier||/\bCVN?-\d+\b/.test(actor.label)?300:126;
const meshes:Partial<Record<Domain,string>>={surface:'Watercraft.Frigate',aircraft:'FixedWing.A-7',helicopter:'Rotorcraft.UH-60',submarine:'Watercraft.Project 877',missile:'Core.Missile',torpedo:'Core.Torpedo'};
const profiles:Partial<Record<Domain,Profile>>={surface:'surface',aircraft:'air',submarine:'sub',helicopter:'helo',land:'fixed'};
const rad=Math.PI/180,NM=1852;
const local=(a:Actor,b:Actor)=>new T.Vector3(wrap(a.lon-b.lon)*111195*Math.cos(b.lat*rad),a.height??0,-(a.lat-b.lat)*111195);
const forward=(degrees:number)=>new T.Vector3(Math.sin(degrees*rad),0,-Math.cos(degrees*rad));
function airframe(scene:Scene,actor:Actor,t:number,rate:number){
  const a=sampleActor(scene,Math.max(0,t-.65),actor.id),b=sampleActor(scene,t+.65,actor.id);
  // Archived player plots contain heading and height, not a rendered aircraft transform.
  // Show a bounded bank estimate so the preview illustrates the attitude lock honestly.
  const d=a&&b?local(b,a):undefined;
  const pitch=d?Math.atan2(d.y-(a?.height??0),Math.max(1,Math.hypot(d.x,d.z))):0;
  const yawRate=a?.heading!==undefined&&b?.heading!==undefined?wrap(b.heading-a.heading)*rad/(1.3*Math.max(1,rate)):0;
  const bank=T.MathUtils.clamp(Math.atan(((actor.knots??0)*.514444)*yawRate/9.81),-.8,.8);
  return new T.Quaternion().setFromEuler(new T.Euler(T.MathUtils.clamp(pitch,-.55,.55),-(actor.heading??0)*rad,bank,'YXZ'));
}
function fallback(d:Domain){const len=size[d];
  if(d==='land')return new T.BoxGeometry(len,.16*len,.6*len).translate(0,.08*len,0);
  if(d==='unknown')return new T.OctahedronGeometry(len/2);
  const body=new T.SphereGeometry(1,10,6).scale(len*(d==='surface'?.09:.11),len*.09,len*.5);
  if(d==='aircraft'||d==='helicopter')return mergeGeometries([body.toNonIndexed(),new T.BoxGeometry(.95*len,.025*len,.14*len).toNonIndexed()])!;
  if(d==='surface')return mergeGeometries([body.toNonIndexed(),new T.BoxGeometry(.13*len,.11*len,.3*len).translate(0,.1*len,0).toNonIndexed()])!;
  return body;
}
export class Stage{
  private renderer:T.WebGLRenderer;private world=new T.Scene();private camera=new T.PerspectiveCamera(50,1,.1,200000);
  private group?:{scene:Scene;key:string;station?:GroupStation};
  private sea:T.Mesh;private paths:T.LineSegments;private curve:Curves;private fleet=new Map<string,T.Mesh>();
  private carrier=carrierProxy(size.surface);private deck=new T.MeshStandardMaterial({vertexColors:true,roughness:.75});
  private readonly impactMarker=new T.Mesh(new T.SphereGeometry(5,12,8),new T.MeshBasicMaterial({color:0xffbb60,wireframe:true,depthTest:false}));
  private geo=new Map<Domain,T.BufferGeometry>();private loaded=new Set<Domain>();private actors=new T.MeshStandardMaterial({color:0xaebdc4,roughness:.75});private estimate=new T.MeshStandardMaterial({color:0xdba572});
  private redraw:()=>void;
  constructor(canvas:HTMLCanvasElement,curves:Curves,redraw:()=>void){this.redraw=redraw;this.curve=curves;this.renderer=new T.WebGLRenderer({canvas,antialias:true});this.renderer.setPixelRatio(Math.min(2,devicePixelRatio));
    this.world.background=new T.Color(0x99b9ce);this.world.fog=new T.FogExp2(0xa7c4cd,.000038);
    this.impactMarker.visible=false;this.impactMarker.renderOrder=1;this.world.add(this.impactMarker);
    this.world.add(new T.HemisphereLight(0xf2f6fc,0x507076,2));const sun=new T.DirectionalLight(0xffe7c3,2.2);sun.position.set(-2,3,-1);this.world.add(sun);
    this.sea=new T.Mesh(new T.PlaneGeometry(300000,300000),new T.ShaderMaterial({side:T.DoubleSide,transparent:true,uniforms:{phase:{value:new T.Vector2()},time:{value:0}},
      vertexShader:`varying vec3 p;void main(){vec4 w=modelMatrix*vec4(position,1.);p=w.xyz;gl_Position=projectionMatrix*viewMatrix*w;}`,
      fragmentShader:`varying vec3 p;uniform vec2 phase;uniform float time;void main(){vec2 v=p.xz+phase;float dist=length(p-cameraPosition);float ripple=sin(v.x*.19+v.y*.23+time)*.5+sin(v.x*.13-v.y*.07+time*.6)*.5;
        if(cameraPosition.y<0.){float up=clamp(-cameraPosition.y/max(dist,.01),0.,1.);gl_FragColor=vec4(mix(vec3(.14,.25,.30),vec3(.42,.65,.68),up*up)+ripple*.018*exp(-dist*.001),1.);return;}
        float fade=exp(-dist*.0007);vec3 c=mix(vec3(.55,.68,.74),vec3(.10,.30,.37)+ripple*.027*exp(-dist*.002),fade);gl_FragColor=vec4(c,1.);}`}));this.sea.rotation.x=-Math.PI/2;this.world.add(this.sea);
    const history=new T.BufferGeometry().setAttribute('position',new T.Float32BufferAttribute(new Float32Array(40*6),3).setUsage(T.DynamicDrawUsage));history.setDrawRange(0,0);
    this.paths=new T.LineSegments(history,new T.LineBasicMaterial({color:0xd0e9e8,transparent:true,opacity:.65}));this.paths.frustumCulled=false;this.world.add(this.paths);
    for(const d of Object.keys(size) as Domain[])this.geo.set(d,fallback(d));
    for(const [d,name] of Object.entries(meshes) as [Domain,string][])void this.loadMesh(d,name);
    new ResizeObserver(()=>{const w=canvas.clientWidth,h=canvas.clientHeight;if(!w||!h)return;this.renderer.setSize(w,h,false);this.camera.aspect=w/h;this.camera.updateProjectionMatrix();}).observe(canvas);
  }
  private async loadMesh(d:Domain,name:string){try{const res=await fetch(`/models/${encodeURIComponent(name)}.obj`);if(!res.ok)return;
    // The A-7 has an object named a literal backslash. OBJLoader interprets it as a line
    // continuation and consumes the first vertex; normalize that name on read only.
    const obj=new OBJLoader().parse((await res.text()).replace(/^o[ \t]+\\[ \t]*\r?$/gm,'o body')),parts:T.BufferGeometry[]=[];
    obj.traverse(o=>{if(o instanceof T.Mesh){const g=o.geometry.clone();for(const k of Object.keys(g.attributes))if(k!=='position')g.deleteAttribute(k);parts.push(g);}});
    const g=mergeGeometries(parts);if(!g)return;g.computeBoundingBox();const box=g.boundingBox!;const k=size[d]/(box.max.z-box.min.z);if(!Number.isFinite(k))return;
    g.translate(-(box.min.x+box.max.x)/2,0,-(box.max.z+box.min.z)/2);g.scale(k,k,k);g.computeVertexNormals();this.geo.set(d,g);this.loaded.add(d);for(const p of parts)p.dispose();this.redraw();
  }catch{/* The procedural proxy remains available offline. */}}
  clear(){for(const mesh of this.fleet.values())this.world.remove(mesh);this.fleet.clear();this.paths.visible=false;this.impactMarker.visible=false;this.renderer.render(this.world,this.camera);}
  draw(scene:Scene,frame:ReturnType<typeof sample>,target:Actor,anchor:Actor,move:Move,side:number,t:number,start:number,rate:number,startKnots:number,partnerId:string|undefined,knobs:Tuning,keys:MotionKeys,flight?:Cut,formation:readonly string[]=[]){
    const group=isShipGroup(move)&&target.domain==='surface';
    const mount=target.domain==='aircraft'||target.domain==='helicopter'&&move==='air-maneuver'?this.curve.airMounts?.[move]?.[keys.path]:undefined;
    const attitude=mount?airframe(scene,target,frame.time,frame.rate):undefined;
    const seen=new Set<string>();for(const a of frame.actors){const p=local(a,target);if(p.length()>90000)continue;seen.add(a.id);let mesh=this.fleet.get(a.id);
      if(!mesh){mesh=new T.Mesh();this.world.add(mesh);this.fleet.set(a.id,mesh);}
      mesh.geometry=a.carrier?this.carrier:this.geo.get(a.domain)!;mesh.material=a.estimated?this.estimate:a.carrier?this.deck:this.actors;mesh.position.copy(p);mesh.rotation.set((a.climb??0)*rad,-(a.heading??0)*rad,0,'YXZ');
      if(attitude&&a.id===target.id)mesh.quaternion.copy(attitude);
      mesh.scale.setScalar(a.domain==='surface'?shipLength(a)/size.surface:1);}
    for(const [id,mesh] of this.fleet)if(!seen.has(id)){this.world.remove(mesh);this.fleet.delete(id);}
    // Reconstruct the outgoing flight frame at detachment, including when scrubbing
    // directly to aftermath. Mesh positions remain at the playhead.
    const pictured=target,handoff=start,hit=flight?frame.cut?.impact:undefined;
    this.impactMarker.visible=!!hit&&frame.time>=hit.at;
    if(hit&&this.impactMarker.visible)this.impactMarker.position.copy(local(hit.point,pictured));
    if(flight){partnerId=flight.move==='torpedo-chase'||flight.move==='air-impact-target'||flight.move==='air-impact-flyby'||flight.move==='air-mount-aft'||flight.move==='air-mount-tail-fwd'?flight.secondary:flight.other;
      // On an exact sample boundary the preceding segment supplies the outgoing flight angle.
      target=sampleActor(scene,handoff,flight.subject,true)??anchor;
      anchor=sampleActor(scene,flight.time,flight.subject)??target;t=start-flight.time;start=flight.time;
      keys=flight.motion??keys;side=flight.direction;move=flight.move;}
    const partner=partnerId?sampleActor(scene,start,partnerId):undefined;
    let station:GroupStation|undefined;
    if(isFormationShot(move)){
      const peers=(formation.length?formation:partner?[partner.id]:[]).slice(0,2),aspect=this.camera.aspect;
      const fov=this.curve.lenses[move][0],key=JSON.stringify([move,start,anchor.id,peers,side,knobs.side,keys.path,aspect]);
      const air=move==='flight-quarter',domain=air?'aircraft':'surface';
      if(this.group?.key!==key||this.group.scene!==scene){
        const height=anchor.height??0,actors=[anchor,...peers.map(id=>sampleActor(scene,start,id)).filter((a):a is Actor=>a?.domain===domain&&(!air||(a.height??0)>=10))];
        this.group={key,scene,station:anchor.domain===domain&&(!air||height>=10)?groupStation(actors.map(a=>({centre:local(a,anchor).add(new T.Vector3(0,-height,0)),heading:a.heading??anchor.heading??0,length:air?size.aircraft:shipLength(a),air})),air?'flight':move==='ship-line'?'line':'ships',fov,aspect,side*knobs.side,keys.path,air?12-height:-Infinity):undefined};}
      station=this.group.station;if(!station)move=group?'bow-escort':air&&target.domain==='aircraft'?'air-wide':'tracking';}
    const len=target.domain==='surface'?shipLength(target):size[target.domain],base=len*1.28,pivot=target.domain==='surface'?len*.05:target.domain==='land'?len*.09:0;
    const deckFollow=move==='departure-right'||move==='departure-quarter'||move==='landing-deck';
    if((deckFollow||this.curve.runwayChases.includes(move))&&target.domain!=='aircraft')move='tracking';
    const runway=this.curve.runwayChases.includes(move);
    const focus=new T.Vector3(0,(target.height??0)+pivot,0);let sign=(move==='approach-left'?1:deckFollow&&move!=='tracking'?-1:side)*knobs.side;
    if(move==='weapon-lookback'&&(!partner||!['torpedo','missile'].includes(target.domain)))move='weapon-profile';
    if(move==='helo-lift'&&(target.domain!=='helicopter'||partner?.domain!=='surface'))move='tracking';
    if(this.curve.launchDetails[move]&&target.domain!=='surface')move='launch-wide';
    const refuel=move==='refuel-quarter'||move==='refuel-aft';let receiverOffset:T.Vector3|undefined;
    // Partner is sampled at acquisition, in the primary subject's cut-relative space.
    const cutOffset=partner?local(partner,anchor).add(new T.Vector3(0,-(anchor.height??0),0)):undefined;
    if(target.domain==='aircraft'&&(move==='trail'||move==='tracking'&&(partner?.domain!=='aircraft'||!cutOffset||cutOffset.length()<15||cutOffset.length()>650)))move='air-wide';
    if(target.domain==='helicopter'&&(move==='wide'||move==='trail'||move==='tracking'))move='air-profile';
    const submergedSub=target.domain==='submarine'&&(target.height??0)<0&&move!=='waterline';
    const submergedAtCut=anchor.domain==='submarine'&&(anchor.height??0)<0;
    if(move==='air-evasion'&&partner?.domain==='missile'&&cutOffset){const across=cutOffset.dot(forward((anchor.heading??0)+90));
      if(Math.abs(across)>len)sign=(across>0?-1:1)*knobs.side;}
    if(refuel&&cutOffset){receiverOffset=cutOffset;
      const across=receiverOffset.dot(forward((anchor.heading??0)+90));if(Math.abs(across)>.12*len)sign=-Math.sign(across)*knobs.side;}
    if(refuel&&(!receiverOffset||receiverOffset.length()>5*len))move='tracking';
    if(move==='sub-silhouette'&&(target.domain!=='submarine'||(target.height??0)>=0||(target.height??0)<-60))move='sub-bow';
    const sampleCurve=(values:number[],seconds=t)=>{const at=T.MathUtils.clamp(seconds/this.curve.step,0,values.length-1),i=Math.floor(at);return T.MathUtils.lerp(values[i],values[Math.min(i+1,values.length-1)],at-i);};
    const subDepthScale=(heightM:number)=>{const table=this.curve.waterView?.subDepthScale;if(!table?.length)return 1;
      const at=T.MathUtils.clamp(-heightM/10,0,table.length-1),i=Math.floor(at);return T.MathUtils.lerp(table[i],table[Math.min(i+1,table.length-1)],at-i);};
    const motionT=t*keys.pace,take=keys.path,{motionLead,motionPeriod,step}=this.curve;
    const motionSample=(motionT<motionLead?motionT:motionLead+(motionT-motionLead)%motionPeriod)/step;
    const poseAt=(m:Move)=>{const takes=this.curve.poses[m];if(!takes)return;const rows=takes[take];
      const i=Math.floor(motionSample),p=rows[i].map((v,k)=>T.MathUtils.lerp(v,rows[Math.min(rows.length-1,i+1)][k],motionSample-i));if(!runway)p[1]+=keys.lift;p[2]*=keys.range;return p;};
    if(((move==='bow-escort'||move==='carrier-bow'||move==='carrier-stern')&&target.domain!=='surface')||(move==='wingman'&&(target.domain!=='aircraft'||!(target.height!=null&&target.height>0))))
      move=target.domain==='aircraft'?'air-profile':target.domain==='submarine'?'sub-bow':target.domain==='surface'?'bow':'orbit';
    if(move==='overhead'||move==='underside'){
      const pose=poseAt(move)!;const eye=focus.y+base*pose[2]*knobs.distance*Math.sin(pose[1]*rad)+knobs.elevation;
      if(!elevationFits(move,profiles[target.domain],target.height)||(move==='underside'&&(eye>=focus.y||(target.domain==='aircraft'&&eye<5))))
        move=target.domain==='aircraft'?'air-profile':target.domain==='submarine'?'sub-bow':target.domain==='surface'?'bow':'orbit';
    }
    let pass=this.curve.passes[move],placement=pass?.placement[Math.round(Math.abs(startKnots)*rate)];
    if(pass&&!placement){move=move==='fly-by'?(target.domain==='aircraft'&&(target.height??0)>0?'wingman':target.domain==='aircraft'?'air-profile':target.domain==='surface'?'bow':'orbit'):target.domain==='submarine'?'sub-quarter':'wide';pass=undefined;}
    const head=target.heading??0;let detail=this.curve.details[move];
    let subDetail=move==='sub-launch'?this.curve.subLaunch?.[take]:undefined;
    if(subDetail){const h=anchor.heading??0,scale=submergedAtCut?Math.min(len,this.curve.waterView.subMaxRange*subDepthScale(anchor.height??0)/.88):len;
      this.camera.position.copy(local(anchor,target)).addScaledVector(forward(h),scale*subDetail.Ahead).addScaledVector(forward(h+90),scale*subDetail.Across*sign*knobs.distance);
      if(target.domain!=='submarine'||Math.abs(startKnots)*rate*.514444>len*this.curve.detailTravel||Math.hypot(this.camera.position.x,this.camera.position.z)<len*.45){move='sub-bow';subDetail=undefined;}
    }
    if(detail){const h=anchor.heading??head;
      this.camera.position.copy(local(anchor,target)).addScaledVector(forward(h),len*detail.Ahead).addScaledVector(forward(h+90),len*detail.Across*sign*knobs.distance);
      if(target.domain!=='surface'||Math.abs(startKnots)*rate*.514444>len*this.curve.detailTravel||Math.hypot(this.camera.position.x,this.camera.position.z)<len*this.curve.detailClearance){move='bow';detail=undefined;}
    }
    const fixedBearing=this.curve.holdBearing.includes(move);
    let bearing=fixedBearing?(anchor.heading??0):head,bombTilt=0,bombLength=17;
    if(move==='air-impact-target'&&cutOffset&&Math.hypot(cutOffset.x,cutOffset.z)>1)bearing=Math.atan2(cutOffset.x,-cutOffset.z)/rad;
    if(move==='bomb-glide'){
      const drop=flight??frame.cut,recorded=drop?.reason==='bomb-drop'&&drop.subject===target.id;
      const launcher=recorded&&drop.other?sampleActor(scene,start,drop.other):undefined;
      bearing=launcher?.heading??bearing;if(launcher)bombLength=size[launcher.domain];
      const aim=recorded?(drop.secondary?sampleActor(scene,start,drop.secondary):undefined):partner;
      if(aim){const ray=local(aim,anchor);ray.y-=anchor.height??0;
        const range=Math.hypot(ray.x,ray.z),delta=wrap(Math.atan2(ray.x,-ray.z)/rad-bearing);
        const {yawLead,pitchLimit}=this.curve.bombGuide;
        if(range>bombLength&&Math.abs(delta)<90)bearing+=T.MathUtils.clamp(delta,-yawLead,yawLead);
        bombTilt=T.MathUtils.clamp(-.8*Math.atan2(ray.y,range)/rad,0,pitchLimit);}}
    let fov=sampleCurve(this.curve.lenses[move]??[46]);
    const rows=this.curve.pans[move]?.[take][sign<0?1:0];
    const samplePan=()=>{if(!rows)return;const time=move==='weapon-chase'?motionT%this.curve.motionPeriod:motionT;
      const x=Math.min(rows.length-1,time/this.curve.step),i=Math.floor(x);
      const [sx,sy,along,cant]=rows[i].map((v,j)=>T.MathUtils.lerp(v,rows[Math.min(i+1,rows.length-1)][j],x-i));
      return {sx:sx*(sx<0?keys.left:keys.right),sy:sy*keys.headroom,along:along*(along<0?keys.left:keys.right),cant:T.MathUtils.clamp(cant*keys.cant,-this.curve.cantLimit[move],this.curve.cantLimit[move])};};
    const screen=move==='wide'&&target.domain==='submarine'?undefined:samplePan();
    const launch=this.curve.launchDetails[move]?.[take];
    let mountView:T.Quaternion|undefined;
    if(mount&&attitude){const [x,y,z,yaw,pitch]=mount;
      const localEye=new T.Vector3(x*sign,y,-z).multiplyScalar(len*knobs.distance).add(new T.Vector3(0,knobs.elevation,0));
      this.camera.position.copy(localEye.applyQuaternion(attitude)).add(new T.Vector3(0,target.height??0,0));
      const yawDegrees=move==='air-mount-aft'||move==='air-mount-cockpit'?180+sign*(yaw-180):yaw*sign;
      mountView=attitude.clone().multiply(new T.Quaternion().setFromEuler(new T.Euler(-pitch*rad,-yawDegrees*rad,0,'YXZ')));
    }else if(station){
      const ray=station.aim.clone().sub(station.eye);
      const origin=new T.Vector3(0,target.height??0,0);
      this.camera.position.copy(station.aim).addScaledVector(ray,-knobs.distance).add(origin);
      this.camera.position.y+=knobs.elevation;
      focus.copy(station.aim).add(origin);
    }else if(launch){
      // Archives have no mount transform. Plant beside the proxy deck and give the plume headroom.
      const heading=anchor.heading??head;this.camera.position.copy(local(anchor,target)).addScaledVector(forward(heading+90),sign*len*launch.Across*knobs.distance).addScaledVector(forward(heading),len*(.15+launch.Ahead*keys.left));
      this.camera.position.y=Math.max(2,(anchor.height??0)+len*(.05+launch.Rise)+knobs.elevation);
      const forwardDeck=1-sampleCurve(launch.mix);
      focus.setY((target.height??0)+len*(.05*forwardDeck+sampleCurve(launch.headroom))).addScaledVector(forward(head),.15*len*forwardDeck);
    }else if(subDetail){const scale=submergedAtCut?Math.min(len,this.curve.waterView.subMaxRange*subDepthScale(anchor.height??0)/.88):len;
      this.camera.position.y=(anchor.height??0)+scale*subDetail.Height+knobs.elevation;
      if(submergedAtCut)this.camera.position.y=Math.min(-this.curve.waterView.underwaterClearance,this.camera.position.y);
      else this.camera.position.y=Math.max(4,(anchor.height??0)+Math.max(.06,subDetail.Height)*scale+knobs.elevation);
      focus.y=(target.height??0)+len*subDetail.LookHeight;focus.addScaledVector(forward(head),len*sampleCurve(subDetail.aim));
    }else if(detail){this.camera.position.y=Math.max(4,(anchor.height??0)+len*detail.Height+knobs.elevation);
      focus.y=(target.height??0)+len*detail.LookHeight;focus.addScaledVector(forward(head),len*sampleCurve(detail.aim));
    }else if(move==='air-impact-flyby'){
      const h=anchor.heading??head,speed=Math.abs(startKnots)*rate;
      // Plant from the estimate at acquisition. The eventual crossing can happen elsewhere.
      const cut=flight??frame.cut;
      const lead=T.MathUtils.clamp(cut?.subject===anchor.id&&cut.time===start?cut.flybyLead??3:3,1.5,4.5);
      const ahead=T.MathUtils.clamp((speed/3600)*lead,.08,.85);
      const across=T.MathUtils.clamp(Math.max(105,len*5.2)/NM,.055,.095);
      const missileSide=cutOffset&&cutOffset.dot(forward(h+90))<0?-1:1;
      this.camera.position.copy(local(anchor,target)).addScaledVector(forward(h),ahead*NM).addScaledVector(forward(h+90),missileSide*across*NM*knobs.distance);
      this.camera.position.y=Math.max(45.7,(anchor.height??0)-16.8)+knobs.elevation;
    }else if(pass&&placement){let [ahead,across,lead]=placement;const h=anchor.heading??0;
      if(submergedAtCut){const r=Math.hypot(ahead,across),cap=80*subDepthScale(anchor.height??0)/NM;if(r>cap&&r>0){const k=cap/r;ahead*=k;across*=k;lead*=k;}
        const minAcross=Math.max(36,len*.42)/NM;if(Math.abs(across)<minAcross)across=(across<0?-1:1)*minAcross;}
      this.camera.position.copy(local(anchor,target)).addScaledVector(forward(h),ahead*NM).addScaledVector(forward(h+90),-sign*across*NM*knobs.distance);
      this.camera.position.y=submergedAtCut?Math.min(-this.curve.waterView.underwaterClearance,(anchor.height??0)+knobs.elevation):Math.max(move==='fly-by'?45.7:8.5,(anchor.height??0)+(move==='fly-by'?-19.8:8.2))+knobs.elevation;
      focus.addScaledVector(forward(head),lead*NM);
      const crossing=T.MathUtils.clamp(2*ahead*3600/Math.max(1,Math.abs(startKnots)*rate),0,40),i=Math.floor(crossing);
      fov=T.MathUtils.lerp(sampleCurve(pass.lenses[i]),sampleCurve(pass.lenses[Math.min(40,i+1)]),crossing-i);
    }else{
      let yaw=head+sign*62,pitch=9,distance=base*1.25,loopLowPitch:number|undefined;const pose=poseAt(move);
      if(pose){yaw=bearing+sign*pose[0];pitch=pose[1];distance=(this.curve.lengthScaled.includes(move)?len:base)*pose[2];
        if(move==='firing-quarter'&&cutOffset&&cutOffset.dot(forward(anchor.heading??0))>len*.5){
          const {yawLimit,pitchLimit,weight}=this.curve.firingKey,blend=sampleCurve(weight,motionT);
          const offset=wrap(Math.atan2(cutOffset.x,-cutOffset.z)/rad-(anchor.heading??0));
          yaw+=T.MathUtils.clamp(offset,-yawLimit,yawLimit)*blend;
          pitch-=T.MathUtils.clamp(Math.atan2(cutOffset.y,Math.hypot(cutOffset.x,cutOffset.z))/rad,-pitchLimit,pitchLimit)*blend;
        }
        if(move==='weapon-chase'&&screen){ // Same inverse viewing ray as CinemaFraming.ChaseEye.
          const scale=2*Math.tan(T.MathUtils.clamp(fov+knobs.zoom,10,105)*rad/2),x=screen.sx*this.camera.aspect*scale,y=screen.sy*scale,v=Math.hypot(1,y);
          const a=Math.asin(T.MathUtils.clamp(Math.sin(T.MathUtils.clamp(target.climb??0,-70,70)*rad)*Math.hypot(v,x)/v,-1,1));
          yaw=bearing+Math.atan2(x,v*Math.cos(a))/rad;pitch=T.MathUtils.clamp((-a-Math.atan(y))/rad,-70,70);
          const chase=this.curve.actionChase,climb=T.MathUtils.clamp(target.climb??0,-70,70)*rad;
          const lowX=climb>0?chase.x*1.13*this.camera.aspect*scale:0;
          loopLowPitch=-Math.asin(T.MathUtils.clamp(Math.sin(climb)*Math.hypot(1,lowX),-1,1))/rad-Math.atan(chase.y*1.13*scale)/rad;
          distance=Math.min(distance,chase.maxLengths*len*keys.range);
         }else if(move==='weapon-pass'||move==='weapon-chase-tele'||move==='weapon-chase-reveal'||move==='weapon-ride'||move==='torpedo-chase'||move==='torpedo-profile')pitch=T.MathUtils.clamp(pitch-(target.climb??0),-70,70);
         if(move==='bomb-glide'){distance=bombLength*pose[2];pitch=Math.max(pitch,bombTilt);}
         if(move==='tracking'&&partner?.domain==='aircraft'&&target.domain==='aircraft'&&cutOffset){
           const d=cutOffset;if(d.length()>=15&&d.length()<=650){yaw=head+wrap(Math.atan2(d.x,-d.z)/rad-(anchor.heading??0))+sign*12;pitch=3;distance=len*3.5;}}
         if(refuel&&receiverOffset&&move!=='tracking'){
           const initial=this.curve.poses[move]![take][0],cutYaw=(anchor.heading??0)+sign*initial[0],cutPitch=(initial[1]+keys.lift)*rad;
           const horizontal=receiverOffset.dot(forward(cutYaw+90)),along=receiverOffset.dot(forward(cutYaw));
           const up=receiverOffset.y*Math.cos(cutPitch)+along*Math.sin(cutPitch),depth=along*Math.cos(cutPitch)-receiverOffset.y*Math.sin(cutPitch);
           const tan=Math.tan(fov*rad/2);distance=Math.max(len*initial[2]*keys.range,Math.max((.7*Math.abs(horizontal)+len*.6)/(Math.max(1,this.camera.aspect)*tan),(.7*Math.abs(up)+len*.24)/tan)+.6*Math.abs(depth));}
        // The preview scene has a fixed directional light; recorded plots contain no weather.
        if(move==='sub-silhouette'||move==='backlit')yaw=Math.atan2(-2,1)/rad+sign*pose[0];
        if(move==='helo-lift'&&partner)yaw=(partner.heading??head)+sign*pose[0];
         if(move==='weapon-lookback'&&partner&&cutOffset){const ray=cutOffset.clone();ray.y+=size[partner.domain]*(partner.domain==='surface'?.05:0);
          const flat=Math.hypot(ray.x,ray.z);yaw=(flat>len?Math.atan2(ray.x,-ray.z)/rad:(anchor.heading??head)+180)+sign*pose[0];
           const atCut=T.MathUtils.clamp(-Math.atan2(ray.y,flat)/rad,-58,65);
           pitch=T.MathUtils.clamp((anchor.domain==='missile'&&(anchor.height??0)<0?T.MathUtils.clamp(atCut,6,45):atCut)+pose[1],-84,84);}
         if(move==='pair'&&cutOffset){const span=cutOffset.length();if(span<base*this.curve.pairReach)distance=Math.max(distance,this.curve.pairStandoff*span);}}
      else if(move==='wreck'){yaw=(anchor.heading??0)+180+sign*(62+7*take);pitch=5+take;distance=len*(1.55+.15*take)*keys.range;}
      else if(move==='outcome-wide'){yaw=(anchor.heading??head)-sign*75;pitch=target.domain==='torpedo'?4:18;distance=190;}
       else if(move==='wide'||move==='aftermath'||move==='pass'){const [rear,up,range]=move==='wide'&&target.domain==='submarine'&&this.curve.subWideEye?this.curve.subWideEye:this.curve.wideEye;
         pitch=move==='pass'?5:up;yaw=(anchor.heading??0)+sign*rear;distance=(move==='wide'&&target.domain==='submarine'?len:base)*(move==='pass'?5:range);}
       distance*=knobs.distance;
       const planted=['wide','pass','aftermath','outcome-wide'].includes(move);
       const subUnderwater=planted?submergedAtCut:submergedSub;
       if(subUnderwater)distance=Math.min(distance,len*this.curve.waterView.subRangeLengths,this.curve.waterView.subMaxRange*subDepthScale((planted?anchor.height:target.height)??0));
      const origin=planted?local(anchor,target).add(new T.Vector3(0,pivot,0)):focus;
       const submergedWeapon=(target.domain==='torpedo'&&(move==='torpedo-chase'||move==='torpedo-profile'||move==='outcome-wide')||target.domain==='missile')&&target.height!==undefined&&target.height<0;
       if(target.domain==='missile'&&!submergedWeapon&&(move==='weapon-chase'||move==='weapon-chase-tele'||move==='weapon-chase-reveal'||move==='weapon-ride'||move==='weapon-profile'||move==='weapon-lookback')){
        const rise=this.curve.actionChase.waterClearance-origin.y-knobs.elevation;distance=Math.max(distance,Math.SQRT2*rise);
        const minPitch=Math.asin(T.MathUtils.clamp(rise/distance,-1,1))/rad;
          pitch=Math.min(70,pitch+Math.max(0,minPitch-Math.min(pitch,loopLowPitch??pitch)));}
       if((target.domain==='submarine'||submergedWeapon||target.domain==='torpedo'&&(move==='torpedo-chase'||move==='torpedo-profile'||move==='outcome-wide'))&&(planted?anchor.height:target.height)!==undefined){
         const submerged=subUnderwater||submergedWeapon;
         const bound=submerged?-this.curve.waterView.underwaterClearance:this.curve.actionChase.waterClearance;
         const limit=Math.asin(T.MathUtils.clamp((bound-origin.y-knobs.elevation)/distance,-1,1))/rad;
         pitch=submerged?Math.min(pitch,limit):Math.max(pitch,limit);
       }
      this.camera.position.copy(origin).addScaledVector(forward(yaw),-distance*Math.cos(pitch*rad));this.camera.position.y+=distance*Math.sin(pitch*rad)+knobs.elevation;
      if(move==='carrier-bow'||move==='carrier-stern')focus.y+=.07*len-pivot;
      if(target.domain!=='submarine'&&target.domain!=='torpedo'&&!submergedWeapon)this.camera.position.y=Math.max(1,this.camera.position.y);
      if(move==='wide'&&target.domain==='submarine'&&subUnderwater)focus.addScaledVector(forward(head),len*.14);
      if(refuel&&receiverOffset&&move!=='tracking')focus.addScaledVector(receiverOffset,.38);
       if(move==='release-oblique'&&partner?.domain==='bomb'&&cutOffset)focus.add(cutOffset.clone().multiplyScalar(.32).clampLength(0,len*.8));
    }
    this.camera.fov=T.MathUtils.clamp(fov+knobs.zoom,station?5:10,105);this.camera.updateProjectionMatrix();
    if(mountView)this.camera.quaternion.copy(mountView);else this.camera.lookAt(focus);
    if(station&&move==='flight-quarter'){
      const sway=this.curve.flightSway[take],i=Math.floor(motionSample),next=sway[Math.min(i+1,sway.length-1)];
      const yaw=T.MathUtils.lerp(sway[i][0],next[0],motionSample-i),pitch=T.MathUtils.lerp(sway[i][1],next[1],motionSample-i);
      this.camera.rotateY(-yaw*rad);this.camera.rotateX(-pitch*rad);
    }
    if(screen&&!mountView){let {sx,sy,along,cant}=screen;
      if(knobs.shake&&(move==='weapon-pass'||move==='weapon-chase-tele')){const w=T.MathUtils.smoothstep(t,0,.45)*(move==='weapon-pass'?.0035*Math.exp(-(((t-3.7)/1.35)**2)):.0016);sx+=w*Math.sin(15*t);sy+=w*(.7*Math.sin(19*t)+.3*Math.sin(26*t));}
      const tan=Math.tan(this.camera.fov*rad/2),aspect=this.camera.aspect;
      const axis=forward(bearing).multiplyScalar(len*along/Math.max(.01,focus.distanceTo(this.camera.position)));
      if(move==='torpedo-chase'&&cutOffset)axis.addScaledVector(cutOffset.clone().normalize(),this.curve.torpedoLead);
      if(move==='air-evasion'&&cutOffset&&partner?.domain==='missile'&&this.curve.evasionLead)axis.addScaledVector(cutOffset.clone().normalize(),sampleCurve(this.curve.evasionLead));
      axis.applyQuaternion(this.camera.quaternion.clone().invert());const z=Math.max(.1,1-axis.z);
      const verticalLimit=(move==='air-drop-release'?.62:.34)*tan;
      const ray=new T.Vector3(T.MathUtils.clamp(axis.x/z-2*sx*aspect*tan,-.48*aspect*tan,.48*aspect*tan),T.MathUtils.clamp(axis.y/z-2*sy*tan,-verticalLimit,verticalLimit),-1);
      if(fixedBearing){const rotation=new T.Matrix4().lookAt(new T.Vector3(),ray,this.camera.up);this.camera.quaternion.multiply(new T.Quaternion().setFromRotationMatrix(rotation));}
      else this.camera.lookAt(this.camera.position.clone().add(ray.applyQuaternion(this.camera.quaternion)));
      this.camera.rotateZ(-cant*rad);}
    if(flight){const shift=local(target,pictured);shift.y=0;this.camera.position.add(shift);
      const lastFix=hit?.point??frame.cut?.lastFix;
      const previousTime=Math.max(flight.time,handoff-.2),previous=sampleActor(scene,previousTime,flight.subject);
      if(move!=='air-impact-flyby'&&previous&&handoff>previousTime){const travel=local(target,previous);travel.y=(target.height??0)-(previous.height??0);
        const vel=travel.divideScalar(handoff-previousTime).multiplyScalar(move==='weapon-ride'?.30:1);
        this.camera.position.copy(brakingEye(this.camera.position,vel,frame.time-handoff,this.curve.brake,move==='weapon-ride'?undefined:lastFix&&local(lastFix,pictured)));}
      target=pictured;move='outcome-wide';}
    const sub=this.camera.position.y<0;const material=this.sea.material as T.ShaderMaterial;material.uniforms.time.value=frame.sim%1000;
    material.uniforms.phase.value.set(target.lon*111195*Math.cos(target.lat*rad),-target.lat*111195);
    (this.world.background as T.Color).setHex(sub?0x24424f:0x99b9ce);
    // Trail is a plot of past fixes, not a generated wake or a predicted path.
    const vertices=this.paths.geometry.getAttribute('position');let count=0,prev:Actor|undefined=target;
    for(let j=frame.index;j>=0&&frame.index-j<40;j--){const f=scene.frames[j];const x=f.actors.find(a=>a.id===target.id);if(!x||!prev||frame.sim-f.sim>180)break;
      const p=local(prev,target),q=local(x,target);vertices.setXYZ(count++,p.x,p.y+.6,p.z);vertices.setXYZ(count++,q.x,q.y+.6,q.z);prev=x;}
    this.paths.visible=count>0;vertices.needsUpdate=true;this.paths.geometry.setDrawRange(0,count);
    this.renderer.render(this.world,this.camera);return {move,fov:this.camera.fov,model:target.carrier?'carrier proxy':this.loaded.has(target.domain)?meshes[target.domain]!:'geometric proxy',group:station?.count,mounted:!!mountView};
  }
}
