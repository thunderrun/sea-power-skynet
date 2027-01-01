import {lines} from '../../companion/shared/replay.ts';
import {loadReel} from './recording.ts';
self.onmessage=async({data:file}:{data:File})=>{
  try{async function* rows(){for await(const [line] of lines(file))yield line;}self.postMessage({reel:await loadReel(rows())});}
  catch(e){self.postMessage({error:String(e)});}
};
