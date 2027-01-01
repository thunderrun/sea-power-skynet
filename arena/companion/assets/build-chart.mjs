// Optional maintainer command; npm start never downloads geography.
import {mkdir, writeFile} from 'node:fs/promises';
const out=new URL('../web/public/charts/',import.meta.url), base='https://raw.githubusercontent.com/nvkelso/natural-earth-vector/v5.1.2/geojson/';
await mkdir(out,{recursive:true});
function simplify(points) {
  const kept=new Set([0,points.length-1]), work=[[0,points.length-1]];
  while(work.length){const [lo,hi]=work.pop(),[x,y]=points[lo],dx=points[hi][0]-x,dy=points[hi][1]-y,len=dx*dx+dy*dy;let best=.022**2,index=-1;
    for(let i=lo+1;i<hi;i++){const [a,b]=points[i],t=len?Math.min(1,Math.max(0,((a-x)*dx+(b-y)*dy)/len)):0,d=(a-x-t*dx)**2+(b-y-t*dy)**2;if(d>best){best=d;index=i;}}
    if(index>=0){kept.add(index);work.push([lo,index],[index,hi]);}}
  return [...kept].sort((a,b)=>a-b).map(i=>points[i].map(n=>Number(n.toFixed(3))));
}
const features=[];
for(const [name,band] of [['ne_10m_bathymetry_K_200','slope'],['ne_10m_bathymetry_H_3000','deep'],['ne_50m_land','land']]){
  const res=await fetch(base+name+'.geojson');if(!res.ok)throw Error(`${name}: ${res.status}`);
  for(const {geometry} of (await res.json()).features){const polygons=geometry.type==='Polygon'?[geometry.coordinates]:geometry.coordinates;
    for(const poly of polygons){const outer=simplify(poly[0]);if(outer.length<4)continue;const rings=[outer,...poly.slice(1).map(simplify).filter(r=>r.length>=4)];
      features.push({type:'Feature',properties:{band},geometry:{type:'Polygon',coordinates:rings}});}}
}
await writeFile(new URL('world.geojson',out),JSON.stringify({type:'FeatureCollection',features}));console.log('Public-domain chart polygons:',features.length);
