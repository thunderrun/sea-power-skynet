import {Vector3} from 'three';

// Matches CinemaGroupFraming.cs. Here north is -Z (Three.js); all distances are metres.
export type Hull={centre:Vector3;heading:number;length:number;air?:boolean;beam?:number};
type Style='ships'|'line'|'flight';
type Box={l:number;r:number;b:number;t:number};
export type GroupStation={eye:Vector3;aim:Vector3;count:number};
const up=new Vector3(0,1,0),rad=Math.PI/180;
const bearing=(a:number)=>new Vector3(Math.sin(a*rad),0,-Math.cos(a*rad));
const size=({l,r,b,t}:Box)=>Math.max(r-l,t-b)*.5;
const area=({l,r,b,t}:Box)=>(r-l)*(t-b);
const overlap=(a:Box,b:Box)=>Math.max(0,Math.min(a.r,b.r)-Math.max(a.l,b.l))*Math.max(0,Math.min(a.t,b.t)-Math.max(a.b,b.b));
const separation=(a:Box,b:Box)=>.5*Math.hypot(Math.max(0,Math.max(a.l,b.l)-Math.min(a.r,b.r)),Math.max(0,Math.max(a.b,b.b)-Math.min(a.t,b.t)));
function corners(h:Hull){const bow=bearing(h.heading).multiplyScalar(h.length*.53),beam=bearing(h.heading+90).multiplyScalar(h.beam&&h.beam>0?h.beam*.53:h.length*(h.air?.40:.13));
  return Array.from({length:8},(_,i)=>h.centre.clone().addScaledVector(bow,i&1?-1:1).addScaledVector(beam,i&2?-1:1).addScaledVector(up,h.length*(h.air?(i&4?.18:-.16):(i&4?.23:-.02))));}
function project(points:Vector3[],eye:Vector3,right:Vector3,vertical:Vector3,forward:Vector3,tan:number,aspect:number):Box|undefined{
  let l=Infinity,r=-Infinity,b=Infinity,t=-Infinity;
  const ex=eye.dot(right),ey=eye.dot(vertical),ez=eye.dot(forward);
  for(const p of points){const z=p.dot(forward)-ez;if(!(z>1))return;
    const x=(p.dot(right)-ex)/(z*tan*aspect),y=(p.dot(vertical)-ey)/(z*tan);
    l=Math.min(l,x);r=Math.max(r,x);b=Math.min(b,y);t=Math.max(t,y);}
  return {l,r,b,t};
}
function frame(hulls:Hull[],style:Style,fov:number,aspect:number,side:number,take:number,minEyeY=-Infinity,maxLeaderRange=Infinity):GroupStation|undefined{
  const air=style==='flight',line=style==='line';
  const delta=hulls[1].centre.clone().sub(hulls[0].centre),axis=Math.atan2(-delta.x,delta.z)/rad;
  const largest=Math.max(...hulls.map(h=>h.length)),centre=hulls.reduce((v,h)=>v.add(h.centre),new Vector3()).divideScalar(hulls.length);
  if(!air)centre.y+=largest*.085;
  const points=hulls.map(corners),tan=Math.tan(fov*rad*.5);let best:GroupStation|undefined,high=-Infinity;
  const portrait=hulls[0].centre.clone().addScaledVector(up,hulls[0].length*.105);
  for(let a=0;a<(air?12:line?12:28);a++)for(let h=0;h<(air?7:line?2:4);h++){
    const nearLead=line||a>=24;
    const angle=air?axis+side*(1+a*1.35):line?axis+side*(2+a*.65):nearLead?axis+side*(6+(a-24)*4):axis+side*(a<12?5+a*7.5:185+(a-12)*7.5);
    const pitch=air?Math.atan2(-delta.y,Math.hypot(delta.x,delta.z))+(-5+h*2.5)*rad:(line?-.75+h*.85:nearLead?3+3*h:5+5*h)*rad;
    const offset=bearing(angle).multiplyScalar(Math.cos(pitch)).addScaledVector(up,Math.sin(pitch));
    const maxRange=air?Math.max(2200,largest*95):line?Math.min(7000,hulls[0].length*16):5100;
    for(let range=line?Math.max(1,hulls[0].length*3.2):Math.max(air?65:90,largest*.9);range<=maxRange;range*=line?1.08:1.13){
      const aim=(nearLead?portrait:centre).clone();let boxes:Box[]|undefined;
      const eye=aim.clone().addScaledVector(offset,range);if(line)eye.y=Math.max(8,eye.y);
      if(!air&&!line&&eye.y<22||eye.y<minEyeY||eye.distanceTo(hulls[0].centre)>maxLeaderRange)continue;
      for(let pass=0;pass<3;pass++){
        const forward=aim.clone().sub(eye).normalize(),right=new Vector3().crossVectors(forward,up).normalize(),vertical=new Vector3().crossVectors(right,forward);
        const projected=points.map(h=>project(h,eye,right,vertical,forward,tan,aspect));
        if(!projected.every(b=>b!==undefined)){boxes=undefined;break;}
        boxes=projected;
        if(pass<2){const l=Math.min(...boxes.map(b=>b.l)),r=Math.max(...boxes.map(b=>b.r)),b=Math.min(...boxes.map(b=>b.b)),t=Math.max(...boxes.map(b=>b.t));
          const depth=aim.distanceTo(eye);let shift=(l+r)*.5;
          if(line&&r-l<1.68)shift=Math.max(r-.84,Math.min(l+.84,(boxes[0].l+boxes[0].r)*.5+(boxes[1].l>boxes[0].l?.34:-.34)));
          aim.addScaledVector(right,shift*aspect*tan*depth).addScaledVector(vertical,(t+b+(line?0:.06))*.5*tan*depth);}}
      if(!boxes||size(boxes[0])<(air?.145:line?.36:.16))continue;
      const minimum=air?.052:size(boxes[0])>=.40?.045:.065;
      if(!boxes.every((b,i)=>b.l>-.87&&b.r<.87&&
        (line&&i===0?b.b>-.93&&b.t<.93:b.b>-.84&&b.t<.86)&&size(b)>=minimum&&
        boxes!.slice(0,i).every(p=>overlap(b,p)<=(air?.12:line?.30:.18)*Math.min(area(b),area(p)))))continue;
      const sizes=boxes.map(size),prefer=air?Math.abs(h-(take+1))*.018+Math.abs(bearing(hulls[0].heading).dot(bearing(angle)))*.14:
        line?Math.abs(a-(take+2))*.005+Math.abs(h-(take&1))*.012:Math.abs(h-take)*.016+(Math.floor(a/12)===(take>>1)?0:.012);
      const gap=air?0:Math.max(...boxes.map(b=>Math.min(...boxes!.map(p=>b===p?Infinity:separation(b,p)))));
      if(gap>.26)continue;
      const spacing=Math.abs(boxes[0].l+boxes[0].r-boxes[1].l-boxes[1].r)*.25;
      const score=line?sizes[0]+Math.min(...sizes)*.25-Math.abs(spacing-.36)-prefer:
        Math.min(...sizes)*1.6+sizes.reduce((a,b)=>a+b)*.27+sizes[0]*.22-prefer-gap*.65;
      if(score>high){high=score;best={eye,aim,count:hulls.length};}
      break;
    }}
  return best;
}

export function groupStation(hulls:Hull[],style:Style,fov:number,aspect:number,side:number,take:number,minEyeY=-Infinity,maxLeaderRange=Infinity){
  if(!(aspect>=.5&&aspect<=4))return;
  const place=(group:Hull[])=>{
    for(const direction of [side,-side]){const result=frame(group,style,fov,aspect,direction,take,minEyeY,maxLeaderRange);if(result&&result.eye.y>=minEyeY)return result;}
  };
  for(let n=Math.min(hulls.length,style==='line'?2:3);n>=2;n--){const group=hulls.slice(0,n);
    const result=place(group);if(result)return result;}
  if(style==='flight'&&hulls.length>=3)return place([hulls[0],hulls[2]]);
}
