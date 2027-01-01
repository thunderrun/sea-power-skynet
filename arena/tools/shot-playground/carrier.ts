import {BoxGeometry,BufferGeometry,Float32BufferAttribute,Color,Shape,ExtrudeGeometry} from 'three';
import {mergeGeometries} from 'three/addons/utils/BufferGeometryUtils.js';

// Generic flat-top silhouette, in fractions of hull length. Bow is -Z.
export function carrierProxy(length:number){
  const parts:BufferGeometry[]=[];
  function add(g:BufferGeometry,paint:number){
    const part=g.index?g.toNonIndexed():g;
    part.deleteAttribute('uv');
    const rgb=new Color(paint),count=part.getAttribute('position').count,colors=new Float32Array(count*3);
    for(let i=0;i<count;i++)rgb.toArray(colors,i*3);
    part.setAttribute('color',new Float32BufferAttribute(colors,3));parts.push(part);
  }
  function box(x:number,y:number,z:number,w:number,h:number,d:number,paint:number,angle=0){
    add(new BoxGeometry(w,h,d).rotateY(angle).translate(x,y,z),paint);
  }
  function slab(points:number[][],base:number,depth:number,paint:number){
    const shape=new Shape();
    points.forEach(([x,z],i)=>i?shape.lineTo(x,-z):shape.moveTo(x,-z));shape.closePath();
    add(new ExtrudeGeometry(shape,{depth,bevelEnabled:false}).rotateX(-Math.PI/2).translate(0,base,0),paint);
  }
  slab([[0,-.49],[.04,-.34],[.056,-.18],[.056,.32],[.04,.49],[-.04,.49],[-.056,.32],[-.056,-.18],[-.04,-.34]],-.028,.085,0x586675);
  slab([[-.054,-.5],[.056,-.5],[.09,-.27],[.09,.35],[.054,.5],[-.054,.5],[-.066,.28],[-.122,-.08],[-.117,-.25],[-.062,-.31]],.057,.012,0x394552);
  for(const x of [-.046,.046])box(x,.070,-.35,.003,.001,.28,0xe6e4cc);
  for(const x of [-.051,.013])box(x,.070,.106,.003,.001,.72,0xe6e4cc,.13);
  for(let i=0;i<15;i++)box(-.019+(i-7)*.0059,.070,.106+(i-7)*.045,.002,.001,.02,0xf7c660,.13);
  box(.069,.09,.08,.033,.041,.13,0x8897a3);
  box(.069,.114,.061,.042,.009,.112,0x354450);
  box(.069,.122,.061,.044,.006,.116,0x95a3ac);
  box(.069,.15,.069,.006,.055,.006,0x647482);
  for(const y of [.135,.15,.17])box(.069,y,.069,.044,.003,.01,0x647482);
  const hull=mergeGeometries(parts)!;hull.scale(length,length,length);
  for(const part of parts)part.dispose();
  return hull;
}
