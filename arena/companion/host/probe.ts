import { mkdtemp,rm } from 'node:fs/promises';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {companionModels} from './providers.ts';import {profileProbe} from './profile-probe.ts';
const models=companionModels(),provider='github-copilot';
if(!process.argv.includes('--live')){console.error('Pass --live to call Copilot using the authored fixture.');process.exitCode=2;}
else if(!await models.checkAuth(provider)){console.error('Copilot sign-in required. Run npm run copilot:login in a terminal; no model requests sent.');process.exitCode=1;}
else{const dir=await mkdtemp(join(tmpdir(),'sea-power-profile-'));try{const result=await profileProbe(models,provider,join(dir,'probe.sqlite'));console.log(JSON.stringify(result));if(result.threadsWithToolCalls!==3||result.results.some(x=>x!=='done'))process.exitCode=1;}finally{await rm(dir,{recursive:true,force:true});}}
