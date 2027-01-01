import {lstatSync} from 'node:fs';
import {lstat} from 'node:fs/promises';
import {constants,openSync,fstatSync,readSync,closeSync} from 'node:fs';import {open,readdir,realpath,stat} from 'node:fs/promises';import {basename,dirname,join,relative,resolve,sep} from 'node:path';import {createHash} from 'node:crypto';
import type {Scenario,ScenarioBriefing} from '../shared/scenarios.ts';

// The only intentionally listed hidden mission; it stays out of normal play's picker.
export const legacyOpponent='missions/Legacy/All Your Guam Belong to Us (Blue Side).ini';

const stockRoot=(game:string)=>join(game,'Sea Power_Data/StreamingAssets/original');
const userRoot=(game:string)=>join(game,'Sea Power_Data/StreamingAssets/user');
function missionLocation(game:string,raw:string):{root:string;rel:string}|undefined{
  const normalized=raw.replaceAll('\\','/');
  const user=/^(?:.*\/StreamingAssets\/)?user\/(missions\/.+\.ini)$/i.exec(normalized);
  if(user)return {root:userRoot(game),rel:user[1]};
  const stock=normalized.replace(/^.*\/StreamingAssets\/original\//i,'');
  if(/^(?:missions|campaigns)\/.+\.ini$/i.test(stock))return {root:stockRoot(game),rel:stock};
}
const briefingLimit=131072;
const briefingManifestLimit=16384;
const maxBriefingImages=4;
const briefingImageLimit=3*1024*1024;
const briefingImagesTotalLimit=6*1024*1024;
const supportedImageExts=['.png','.jpg','.jpeg','.webp'] as const;
export type BriefingImageMime='image/png'|'image/jpeg'|'image/webp';
export type BriefingImage={key:string;mimeType:BriefingImageMime;data:string};
async function boundedBytes(root:string,path:string,limit:number){
  try{const actual=await realpath(path);if(actual!==path||!actual.startsWith(root+sep))return;
    const fd=await open(actual,'r');try{const info=await fd.stat();if(!info.isFile()||info.size>limit)return;
      const b=Buffer.alloc(info.size);const {bytesRead}=await fd.read(b,0,b.length,0);return b.subarray(0,bytesRead);}finally{await fd.close();}
  }catch{return;}
}
const bounded=async(root:string,path:string,limit:number)=>(await boundedBytes(root,path,limit))?.toString('utf8')??'';
const missionLimit=4*1024*1024;
const entities=(s:string)=>s.replace(/&(?:amp|lt|gt|quot|apos|#10|#xA);/g,x=>({'&amp;':'&','&lt;':'<','&gt;':'>','&quot;':'"','&apos;':"'",'&#10;':'\n','&#xA;':'\n'})[x]!);
const stripXmlComments=(xml:string)=>xml.replace(/<!--[\s\S]*?-->/g,'');
const safeAssetKey=/^[A-Za-z0-9._ -]{1,128}$/;
const decorativeAssetKey=/(?:^ts_banner(?:_|$)|(?:print_grain|paper_wear|paper_finish)$)/i;
function isSubstantiveBriefingImageKey(key:string){
  const trimmed=key.trim();
  if(!safeAssetKey.test(trimmed)||trimmed.includes('..')||trimmed.startsWith('.')||trimmed.endsWith('.'))return false;
  return !decorativeAssetKey.test(trimmed);
}
function substantiveImageKey(attrs:string):string|undefined{
  if(/\bIsHitTestVisible\s*=\s*"false"/i.test(attrs)||/\bVisibility\s*=\s*"(?:Collapsed|Hidden)"/i.test(attrs))return;
  const opacity=attrs.match(/\bOpacity\s*=\s*"([^"]*)"/i)?.[1];
  if(opacity!==undefined){const value=Number(opacity.trim());if(Number.isFinite(value)&&value<0.5)return;}
  const source=attrs.match(/\bSource\s*=\s*"([^"]*)"/i)?.[1];
  const key=source?.match(/\bAssets\s*\[\s*([^\]]+?)\s*\]/)?.[1]?.trim();
  if(!key||!isSubstantiveBriefingImageKey(key))return;
  return key;
}
function detectImageMime(bytes:Buffer):BriefingImageMime|undefined{
  if(bytes.length>=8&&bytes[0]===0x89&&bytes[1]===0x50&&bytes[2]===0x4e&&bytes[3]===0x47&&bytes[4]===0x0d&&bytes[5]===0x0a&&bytes[6]===0x1a&&bytes[7]===0x0a)return 'image/png';
  if(bytes.length>=3&&bytes[0]===0xff&&bytes[1]===0xd8&&bytes[2]===0xff)return 'image/jpeg';
  if(bytes.length>=12&&bytes[0]===0x52&&bytes[1]===0x49&&bytes[2]===0x46&&bytes[3]===0x46&&bytes[8]===0x57&&bytes[9]===0x45&&bytes[10]===0x42&&bytes[11]===0x50)return 'image/webp';
}
export function extractBriefingImageKeys(xml:string):string[]{
  if(!xml)return [];
  const clean=stripXmlComments(xml),keys:string[]=[],seen=new Set<string>();
  for(const match of clean.matchAll(/<Image\b([^>]*?)(?:\/>|>)/gi)){
    if(keys.length>=maxBriefingImages)break;
    const key=substantiveImageKey(match[1]);
    if(!key)continue;
    const norm=key.toLowerCase();
    if(seen.has(norm))continue;
    seen.add(norm);keys.push(key);
  }
  return keys;
}
export function parseBriefingXml(xml:string){
  if(!xml)return '';
  const clean=stripXmlComments(xml),parts:string[]=[],seenImages=new Set<string>();let imageCount=0;
  for(const m of clean.matchAll(/<TextBlock\b([^>]*?)(?:\/>|>([\s\S]*?)<\/TextBlock>)|<Image\b([^>]*?)(?:\/>|>)/gi)){
    if(m[3]!==undefined){
      if(imageCount>=maxBriefingImages)continue;
      const key=substantiveImageKey(m[3]);
      if(!key)continue;
      const norm=key.toLowerCase();
      if(seenImages.has(norm))continue;
      seenImages.add(norm);imageCount++;
      parts.push(`[Briefing image: ${key}]`);
      continue;
    }
    const text=entities((m[1].match(/\bText="([^"]*)"/)?.[1]??m[2]??'')
      .replace(/<Run\b[^>]*?\bText="([^"]*)"[^>]*\/>/g,'$1').replace(/<LineBreak\s*\/>/g,'\n').replace(/<[^>]*>/g,'').trim());
    if(text)parts.push(text);
  }
  return parts.join('\n\n').replace(/\r\n?/g,'\n').replace(/\n(?:[\t ]*\n){2,}/g,'\n\n').slice(0,12000);
}
async function readNoFollowBytes(path:string,limit:number){
  try{
    // Windows lacks O_NOFOLLOW. Verify the opened identity before reading.
    if(!(await lstat(dirname(path))).isDirectory())return;
    const expected=await lstat(path,{bigint:true});
    if(!expected.isFile())return;
    const fd=await open(path,constants.O_RDONLY|(constants.O_NONBLOCK??0)|(constants.O_NOFOLLOW??0));
    try{const actual=await fd.stat({bigint:true});
      if(actual.dev!==expected.dev||actual.ino!==expected.ino||!actual.isFile()||actual.size<=0||actual.size>limit)return;
      const info={size:Number(actual.size)};
      const b=Buffer.alloc(info.size);const {bytesRead}=await fd.read(b,0,b.length,0);return b.subarray(0,bytesRead);
    }finally{await fd.close();}
  }catch{return;}
}
function readNoFollowBytesSync(path:string,limit:number){
  try{
    // Windows lacks O_NOFOLLOW. Verify the opened identity before reading.
    if(!(lstatSync(dirname(path))).isDirectory())return;
    const expected=lstatSync(path,{bigint:true});
    if(!expected.isFile())return;
    const fd=openSync(path,constants.O_RDONLY|(constants.O_NONBLOCK??0)|(constants.O_NOFOLLOW??0));
    try{const actual=fstatSync(fd,{bigint:true});
      if(actual.dev!==expected.dev||actual.ino!==expected.ino||!actual.isFile()||actual.size<=0||actual.size>limit)return;
      const info={size:Number(actual.size)};
      const b=Buffer.alloc(info.size);const bytesRead=readSync(fd,b,0,b.length,0);return b.subarray(0,bytesRead);
    }finally{closeSync(fd);}
  }catch{return;}
}
type ManifestEntry={key:string;fileName:string;mimeType:BriefingImageMime};
function parseBriefingImageManifest(text:string):ManifestEntry[]{
  const entries:ManifestEntry[]=[],seen=new Set<string>();
  for(const rawLine of text.split(/\r?\n/)){
    if(entries.length>=maxBriefingImages)break;
    const line=rawLine.trim();if(!line)continue;
    const [key,fileName,mimeType]=line.split('\t');
    if(!key||!fileName||!mimeType||!isSubstantiveBriefingImageKey(key))continue;
    if(!/^[A-Za-z0-9._-]{1,160}$/.test(fileName)||fileName.includes('..')||fileName.startsWith('.'))continue;
    if(mimeType!=='image/png'&&mimeType!=='image/jpeg'&&mimeType!=='image/webp')continue;
    const norm=key.toLowerCase();if(seen.has(norm))continue;
    seen.add(norm);entries.push({key,fileName,mimeType});
  }
  return entries;
}
export async function readStagedBriefing(dir:string){
  const bytes=await readNoFollowBytes(join(dir,'briefing.xml'),briefingLimit);
  return bytes?parseBriefingXml(bytes.toString('utf8')):'';
}
export function readStagedBriefingSync(dir:string){
  const bytes=readNoFollowBytesSync(join(dir,'briefing.xml'),briefingLimit);
  return bytes?parseBriefingXml(bytes.toString('utf8')):'';
}
export async function readStagedBriefingImages(dir:string):Promise<BriefingImage[]>{
  const raw=await readNoFollowBytes(join(dir,'briefing-images'),briefingManifestLimit);
  if(!raw)return [];
  const entries=parseBriefingImageManifest(raw.toString('utf8'));
  const images:BriefingImage[]=[];let total=0;
  for(const entry of entries){
    const bytes=await readNoFollowBytes(join(dir,'briefing-assets',entry.fileName),briefingImageLimit);
    if(!bytes||total+bytes.length>briefingImagesTotalLimit)continue;
    const detected=detectImageMime(bytes);
    if(detected!==entry.mimeType)continue;
    total+=bytes.length;
    images.push({key:entry.key,mimeType:detected,data:bytes.toString('base64')});
  }
  return images;
}
export function readStagedBriefingImagesSync(dir:string):BriefingImage[]{
  const raw=readNoFollowBytesSync(join(dir,'briefing-images'),briefingManifestLimit);
  if(!raw)return [];
  const entries=parseBriefingImageManifest(raw.toString('utf8'));
  const images:BriefingImage[]=[];let total=0;
  for(const entry of entries){
    const bytes=readNoFollowBytesSync(join(dir,'briefing-assets',entry.fileName),briefingImageLimit);
    if(!bytes||total+bytes.length>briefingImagesTotalLimit)continue;
    const detected=detectImageMime(bytes);
    if(detected!==entry.mimeType)continue;
    total+=bytes.length;
    images.push({key:entry.key,mimeType:detected,data:bytes.toString('base64')});
  }
  return images;
}
export async function briefingPane(game:string,raw:string){
  const loc=missionLocation(game,raw);
  if(!loc)return '';
  try{const root=await realpath(loc.root);const xml=await bounded(root,resolve(root,loc.rel.slice(0,-4)+'_briefing','BriefingText_en.xml'),briefingLimit);
    return parseBriefingXml(xml);
  }catch{return '';}
}
export async function briefingPaneImages(game:string,raw:string):Promise<BriefingImage[]>{
  const loc=missionLocation(game,raw);
  if(!loc)return [];
  try{
    const root=await realpath(loc.root),folder=resolve(root,loc.rel.slice(0,-4)+'_briefing');
    const xml=await bounded(root,join(folder,'BriefingText_en.xml'),briefingLimit);
    const keys=extractBriefingImageKeys(xml);
    if(!keys.length)return [];
    const images:BriefingImage[]=[];let total=0;
    for(const key of keys){
      let bytes:Buffer|undefined;
      for(const ext of supportedImageExts){
        bytes=await boundedBytes(root,resolve(folder,key+ext),briefingImageLimit);
        if(bytes)break;
      }
      if(!bytes||!bytes.length||total+bytes.length>briefingImagesTotalLimit)continue;
      const mimeType=detectImageMime(bytes);
      if(!mimeType)continue;
      total+=bytes.length;
      images.push({key,mimeType,data:bytes.toString('base64')});
    }
    return images;
  }catch{return [];}
}
function sections(text:string){
  const out=new Map<string,Map<string,string>>();let name='';for(const line of text.split(/\r?\n/)){const section=/^\s*\[([^\]]+)\]/.exec(line);if(section){name=section[1].toLowerCase();continue;}
    if(!['general','language_en','mission'].includes(name))continue;
    const pair=/^\s*(\w+)\s*=\s*(.+?)\s*$/.exec(line);if(!pair)continue;let values=out.get(name);if(!values)out.set(name,values=new Map());const key=pair[1].toLowerCase();if(!values.has(key))values.set(key,pair[2]);}return out;
}
const lines=(s:string)=>s.replace(/\\n/g,'\n');
type Entry=Scenario & {relative:string;opening:string;stockVisible:boolean};
export class ScenarioCatalog{
  private cache?:{until:number;entries:Promise<Map<string,Entry>>};
  private readonly fileCache=new Map<string,{mtimeMs:number;size:number;entry:Entry|null}>();
  private readonly game:string;
  constructor(game:string){this.game=game;}
  private entries(){if(!this.cache||this.cache.until<Date.now())this.cache={until:Date.now()+15000,entries:this.scan()};return this.cache.entries;}
  private async scan(){
    const found=new Map<string,Entry>();
    const seenPaths=new Set<string>();
    const scanRoot=async(base:string,prefix:string,defaultGroup:string,isStock:boolean)=>{
      let root;try{root=await realpath(base);}catch{return;}
      const top=join(root,'missions');if(await realpath(top).catch(()=>null)!==top)return;
      const walk=async(dir:string,depth:number,group:string)=>{
        if(depth>4||found.size>=250)return;
        const meta=sections(await bounded(root,join(dir,'_info.ini'),65536)),hidden=meta.get('general')?.get('hidden')?.toLowerCase()==='true';
        if(hidden&&(!isStock||dir!==dirname(resolve(root,legacyOpponent))))return;
        const category=meta.get('language_en')?.get('name')??basename(dir);
        const entries=await readdir(dir,{withFileTypes:true}).catch(()=>[]);entries.sort((a,b)=>a.name.localeCompare(b.name));
        for(const d of entries){if(found.size>=250)break;if(d.name.startsWith('_')||d.name.startsWith('.')||/[\x00-\x1f\\:]/.test(d.name))continue;const path=join(dir,d.name);
          if(d.isDirectory()&&!hidden&&!/_(?:briefing|data)$/i.test(d.name)){await walk(path,depth+1,depth===0?'':group||category);continue;}
          if(!d.isFile()||!/\.ini$/i.test(d.name))continue;
          const rel=prefix+relative(root,path).split(sep).join('/');if(hidden&&(!isStock||rel!==legacyOpponent))continue;
          const cacheKey=`${path}|${group}|${category}|${hidden?1:0}`;
          seenPaths.add(cacheKey);
          let fileStat;try{fileStat=await stat(path);}catch{continue;}
          const cached=this.fileCache.get(cacheKey);
          if(cached&&cached.mtimeMs===fileStat.mtimeMs&&cached.size===fileStat.size){
            if(cached.entry)found.set(cached.entry.id,cached.entry);
            continue;
          }
          const bytes=await boundedBytes(root,path,missionLimit);
          const doc=sections(bytes?.toString('utf8')??''),lang=doc.get('language_en'),mission=doc.get('mission'),general=doc.get('general');
          if(!mission||general?.get('hidden')?.toLowerCase()==='true'||(isStock&&relVideo(root,path))){
            this.fileCache.set(cacheKey,{mtimeMs:fileStat.mtimeMs,size:fileStat.size,entry:null});continue;
          }
          const id=createHash('sha256').update(rel).digest('hex').slice(0,24),side=mission.get('playertaskforce');
          // Never expose another side's start message, future events, or raw mission data.
          const start=side&&/^Taskforce\d+$/i.test(side)?lang?.get(`${side.toLowerCase()}startmessage`):undefined;
          const entry:Entry={id,relative:rel,title:(lang?.get('name')??basename(path,'.ini')).slice(0,180),group:group||(depth===0&&defaultGroup?defaultGroup:category),
             description:lines(lang?.get('description')??'').slice(0,2400),opening:lines(start?.split('|')[1]??'').slice(0,12000),
             stockVisible:!hidden};
          this.fileCache.set(cacheKey,{mtimeMs:fileStat.mtimeMs,size:fileStat.size,entry});
          found.set(id,entry);
        }
      };await walk(top,0,'');
    };
    await scanRoot(userRoot(this.game),'user/','User Missions',false);
    await scanRoot(stockRoot(this.game),'','',true);
    for(const key of this.fileCache.keys())if(!seenPaths.has(key))this.fileCache.delete(key);
    return found;
  }
  async list(opponent=false):Promise<Scenario[]>{return [...(await this.entries()).values()].filter(s=>s.stockVisible||opponent)
    .map(({id,title,group,description})=>({id,title,group,description}));}
  async get(id:string,opponent=false){
    if(!/^[a-f0-9]{24}$/.test(id))return;
    const entry=(await this.entries()).get(id);if(!entry)return;
    if(entry.stockVisible)return entry;
    if(!opponent)return;
    // Recheck the hidden exception at launch; the file can be replaced while listed.
    this.cache=undefined;
    return (await this.entries()).get(id);
  }
  async brief(id:string,opponent=false):Promise<ScenarioBriefing|undefined>{const s=await this.get(id,opponent);if(!s)return;return {id,title:s.title,group:s.group,description:s.description,briefing:await briefingPane(this.game,s.relative)||s.opening};}
}
const relVideo=(root:string,path:string)=>relative(root,path).split(sep)[1]?.toLowerCase()==='video tutorials';
