import type {Api,ImageContent,Model,TextContent} from '@earendil-works/pi-ai';
import {fitImage} from '@earendil-works/pi-durable/images/fit';
import {createNodePiImages} from '@earendil-works/pi-durable/images/pi-images/node';
import type {ImageLimits,ImageProcessor} from '@earendil-works/pi-durable/tools';
import type {BriefingImage} from './scenarios.ts';

export type BriefingContentBlock=TextContent|ImageContent;

const defaultImageLimits:ImageLimits={maxWidth:2000,maxHeight:2000,maxBytes:4.5*1024*1024};

/** Resolve model image resize limits without importing pi-durable's coding tools bundle. */
export function briefingImageLimits(model:Model<Api>|undefined):ImageLimits{
  const resize=model?.inputLimits?.images?.resize;
  return {
    maxWidth:resize?.maxWidth??defaultImageLimits.maxWidth,
    maxHeight:resize?.maxHeight??defaultImageLimits.maxHeight,
    maxBytes:resize?.maxBytes??defaultImageLimits.maxBytes,
  };
}

let sharedProcessor:Promise<ImageProcessor>|undefined;
function defaultProcessor(){
  if(!sharedProcessor)sharedProcessor=createNodePiImages({worker:false}).catch(err=>{sharedProcessor=undefined;throw err;});
  return sharedProcessor;
}

const cache=new WeakMap<readonly BriefingImage[],Map<string,Promise<readonly BriefingContentBlock[]>>>();
const limitsKey=(limits:ImageLimits)=>`${limits.maxWidth}x${limits.maxHeight}:${limits.maxBytes}`;

/**
 * Prepare inline mission briefing images to fit `model`'s limits (EXIF upright, resized, and
 * format-verified via `@earendil-works/pi-images`), caching once per `(images, limits)` pair.
 */
export function prepareBriefingImageBlocks(
  images:readonly BriefingImage[],
  model:Model<Api>|undefined,
  processor?:ImageProcessor,
):Promise<readonly BriefingContentBlock[]>{
  if(!images.length||!model?.input.includes('image'))return Promise.resolve([]);
  const limits=briefingImageLimits(model);
  const key=limitsKey(limits);
  const run=async()=>{
    const proc=processor??await defaultProcessor();
    const blocks:BriefingContentBlock[]=[];
    for(const img of images){
      const bytes=Buffer.from(img.data,'base64');
      const fitted=await fitImage(bytes,img.mimeType,limits,proc);
      if(fitted.kind==='omitted'){
        blocks.push({type:'text',text:`Mission briefing image (${img.key}): ${fitted.note}`});
        continue;
      }
      const note=fitted.notes.length?` (${fitted.notes.join(' ')})`:'';
      blocks.push({type:'text',text:`Mission briefing image (${img.key})${note}:`});
      blocks.push(fitted.image);
    }
    return blocks;
  };
  if(processor)return run();
  let byLimits=cache.get(images);
  if(!byLimits){byLimits=new Map();cache.set(images,byLimits);}
  let pending=byLimits.get(key);
  if(!pending){
    pending=run().catch(err=>{byLimits!.delete(key);throw err;});
    byLimits.set(key,pending);
  }
  return pending;
}
