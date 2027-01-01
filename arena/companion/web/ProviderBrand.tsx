import {Show} from 'solid-js';
import anthropic from '@lobehub/icons-static-svg/icons/anthropic.svg';
import azure from '@lobehub/icons-static-svg/icons/azure.svg';
import baseten from '@lobehub/icons-static-svg/icons/baseten.svg';
import bedrock from '@lobehub/icons-static-svg/icons/bedrock.svg';
import cerebras from '@lobehub/icons-static-svg/icons/cerebras.svg';
import cloudflare from '@lobehub/icons-static-svg/icons/cloudflare.svg';
import codex from '@lobehub/icons-static-svg/icons/codex.svg';
import deepseek from '@lobehub/icons-static-svg/icons/deepseek.svg';
import fireworks from '@lobehub/icons-static-svg/icons/fireworks.svg';
import githubCopilot from '@lobehub/icons-static-svg/icons/githubcopilot.svg';
import google from '@lobehub/icons-static-svg/icons/google.svg';
import groq from '@lobehub/icons-static-svg/icons/groq.svg';
import huggingface from '@lobehub/icons-static-svg/icons/huggingface.svg';
import kimi from '@lobehub/icons-static-svg/icons/kimi.svg';
import ling from '@lobehub/icons-static-svg/icons/ling.svg';
import meta from '@lobehub/icons-static-svg/icons/meta.svg';
import minimax from '@lobehub/icons-static-svg/icons/minimax.svg';
import mistral from '@lobehub/icons-static-svg/icons/mistral.svg';
import moonshot from '@lobehub/icons-static-svg/icons/moonshot.svg';
import nvidia from '@lobehub/icons-static-svg/icons/nvidia.svg';
import openai from '@lobehub/icons-static-svg/icons/openai.svg';
import opencode from '@lobehub/icons-static-svg/icons/opencode.svg';
import openrouter from '@lobehub/icons-static-svg/icons/openrouter.svg';
import qwen from '@lobehub/icons-static-svg/icons/qwen.svg';
import together from '@lobehub/icons-static-svg/icons/together.svg';
import vercel from '@lobehub/icons-static-svg/icons/vercel.svg';
import vertex from '@lobehub/icons-static-svg/icons/vertexai.svg';
import xai from '@lobehub/icons-static-svg/icons/xai.svg';
import xiaomi from '@lobehub/icons-static-svg/icons/xiaomimimo.svg';
import zai from '@lobehub/icons-static-svg/icons/zai.svg';

const brands:Record<string,string>={
  anthropic,azure,baseten,cerebras,deepseek,fireworks,google,groq,huggingface,meta,minimax,mistral,nvidia,openai,opencode,openrouter,together,xai,xiaomi,zai,
  'amazon-bedrock':bedrock,'ant-ling':ling,'cloudflare-ai-gateway':cloudflare,'cloudflare-workers-ai':cloudflare,'github-copilot':githubCopilot,
  'google-vertex':vertex,'kimi-coding':kimi,'minimax-cn':minimax,moonshotai:moonshot,'moonshotai-cn':moonshot,'openai-codex':codex,'opencode-go':opencode,
  'qwen-token-plan-individual':qwen,'qwen-token-plan-individual-cn':qwen,'qwen-token-plan':qwen,'qwen-token-plan-cn':qwen,'vercel-ai-gateway':vercel,
  'xiaomi-token-plan-ams':xiaomi,'xiaomi-token-plan-cn':xiaomi,'xiaomi-token-plan-sgp':xiaomi,'zai-coding-cn':zai,
};

export function ProviderBrand(props:{id:string}){
  return <Show when={brands[props.id]}>{url=><span class="provider-brand" aria-hidden="true" style={{'mask-image':`url("${url()}")`}}/>}</Show>;
}
