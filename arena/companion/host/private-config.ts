import {readFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {developmentRoot} from './desktop-launch.ts';

export const configDirectory=()=>process.env.COMPANION_CONFIG_DIR || (process.platform==='win32'
  ?join(process.env.LOCALAPPDATA||join(homedir(),'AppData','Local'),'Sea Power Commander','config')
  :join(developmentRoot(),'config'));

// Unix callers create these files atomically with mode 0600. On Windows protect
// the complete document (including OAuth refresh tokens) for this logon user.
export async function encodePrivate(value:unknown){
  const json=JSON.stringify(value);
  if(process.platform!=='win32')return json;
  const {Dpapi}=await import('@primno/dpapi');
  return JSON.stringify({dpapi:Buffer.from(Dpapi.protectData(Buffer.from(json),null,'CurrentUser')).toString('base64')});
}
export async function readPrivate(path:string){
  const saved=JSON.parse(await readFile(path,'utf8'));
  if(process.platform!=='win32'||typeof saved?.dpapi!=='string')return saved;
  const {Dpapi}=await import('@primno/dpapi');
  return JSON.parse(Buffer.from(Dpapi.unprotectData(Buffer.from(saved.dpapi,'base64'),null,'CurrentUser')).toString('utf8'));
}
