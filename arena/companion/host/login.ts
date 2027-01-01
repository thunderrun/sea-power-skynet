import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { companionModels } from './providers.ts';

const models=companionModels(),provider='github-copilot';
if(process.argv.includes('--status')){
  const ok=!!await models.checkAuth(provider);console.log(`Companion Copilot sign-in: ${ok?'configured':'missing'}`);process.exitCode=ok?0:1;
}else if(!stdin.isTTY||!stdout.isTTY){console.error('Run npm run copilot:login in your own interactive terminal.');process.exitCode=2;}
else{
  const terminal=createInterface({input:stdin,output:stdout});
  try {await models.login(provider,'oauth',{prompt:p=>terminal.question(p.message+' '),notify:e=>{
    if(e.type==='device_code')stdout.write(`Open ${e.verificationUri} and enter ${e.userCode}.\n`);
  }});console.log('Copilot sign-in saved for Sea Power Commander.');}
  catch{console.error('Device sign-in did not complete.');process.exitCode=1;}finally{terminal.close();}
}
