// Optional explicit download. Only original upstream OBJ text and license, no game assets.
import {mkdir,writeFile,rename} from 'node:fs/promises';
const dir=new URL('./public/models/',import.meta.url),src='https://raw.githubusercontent.com/Vyrtuoz/Tacview/721e362bf1568b7eeebe076bf8b7b5208cdffce5/';
await mkdir(dir,{recursive:true});
for(const name of ['LICENSE.txt','Watercraft.Frigate.obj','FixedWing.A-7.obj','Rotorcraft.UH-60.obj','Watercraft.Project 877.obj','Core.Missile.obj','Core.Torpedo.obj']){
  const r=await fetch(src+(name==='LICENSE.txt'?'':'3D%20Models/Data/Meshes/')+encodeURIComponent(name));if(!r.ok)throw Error(`${name}: HTTP ${r.status}`);
  const text=await r.text();if(name.endsWith('.obj')&&!/^f /m.test(text))throw Error(`No faces in ${name}`);
  const tmp=new URL(name+'.tmp',dir);await writeFile(tmp,text);await rename(tmp,new URL(name,dir));console.log(name);
}
