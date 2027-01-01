import {createHash,randomUUID} from 'node:crypto';
import {mkdir,stat,writeFile} from 'node:fs/promises';
import {join} from 'node:path';

export async function nativeTacviewFixture(game:string,frame=947.07){
  const name='2026-11-29_tacview_4.acmi',logs=join(game,'Sea Power_Data','Logs'),path=join(logs,name);
  const markers=join(logs,'.commander-tacview'),marker=join(markers,name+'.generation');
  const header='FileType=text/acmi/tacview\r\nFileVersion=2.2\r\n0,ReferenceTime=1985-08-18T05:04:00Z\r\n'+
    '0,RecordingTime=2026-11-29T11:03:00.01Z\r\n0,DataSource=Sea Power fixture\r\n';
  const acmi=header+`#${frame}\r\n1,T=1|2,Name=Fixture\r\n`;
  const generation=randomUUID();
  await mkdir(markers,{recursive:true});
  await writeFile(path,acmi);await writeFile(marker,generation);
  const info=await stat(path,{bigint:true});
  const file={name,generation,header_sha256:createHash('sha256').update(header).digest('hex'),
    file_index:info.ino.toString(16).padStart(16,'0'),volume:BigInt.asUintN(32,info.dev).toString(16).padStart(8,'0')};
  return {path,marker,acmi,header,file,info};
}
