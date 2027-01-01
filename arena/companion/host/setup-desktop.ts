import { copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

if(process.platform!=='linux')throw Error('Desktop launcher installation is supported on Linux.');
const root=resolve(fileURLToPath(new URL('../..',import.meta.url)));
const name='Sea Power Commander Beta';
if(!(await stat(join(root,'dist/development/companion/index.html')).catch(()=>undefined))?.isFile())throw Error(`Run npm run dev:deploy (or npm run build:dev) from the main checkout before installing ${name}.`);

// Path uses desktop-entry string escaping; Exec has only fixed arguments.
const desktopValue=(value:string)=>value.replaceAll('\\','\\\\').replaceAll('\n','\\n').replaceAll('\r','\\r').replaceAll('\t','\\t');
const data=process.env.XDG_DATA_HOME||join(homedir(),'.local/share');
const iconDir=join(data,'icons','hicolor','512x512','apps');
const launcher=(name:string,comment:string,icon:string)=>`[Desktop Entry]
Type=Application
Name=${name}
Comment=${comment}
Exec=python3 workshop/development.py host --open
Path=${desktopValue(root)}
Icon=${icon}
Terminal=false
Categories=Game;
`;
const entry=launcher(name,'Open the local Beta companion','sea-power-commander');
const dir=join(data,'applications');
const primaryFile=join(dir,'sea-power-commander.desktop');
const legacyFile=join(dir,'sea-power-commander-dev.desktop');
const readLauncher=async (file:string)=>{
  try{return await readFile(file,'utf8');}
  catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
};
const primary=await readLauncher(primaryFile);
const legacy=primary===undefined?await readLauncher(legacyFile):undefined;
// Reuse the installed desktop ID to preserve GNOME favorites.
const file=legacy===undefined?primaryFile:legacyFile;
const existing=primary??legacy;
if(existing!==undefined&&existing!==entry){
  const previousNames=['Sea Power Commander (Dev)','Sea Power Commander (Development)'];
  const previousIcons=['sea-power-commander','applications-games',desktopValue(join(root,'companion/web/icons/commander.svg'))];
  const matches=previousNames.some(name=>previousIcons.some(icon=>
    existing===launcher(name,'Open the isolated development companion',icon)));
  if(!matches)throw Error(`Not replacing existing launcher: ${file}`);
}
await mkdir(iconDir,{recursive:true});
await copyFile(join(root,'icon.png'),join(iconDir,'sea-power-commander.png'));
await mkdir(dir,{recursive:true});
if(existing!==entry)await writeFile(file,entry,{flag:existing===undefined?'wx':'w'});
console.log(`${name} is available in the app list: ${file}`);
