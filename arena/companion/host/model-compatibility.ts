import type {Api,Model} from '@earendil-works/pi-ai';
import {minTurnOutputTokens,type Choice,type Profile,type ToolSchemaMode} from '../shared/settings.ts';
import {isEndpointProvider} from './endpoint-providers.ts';

const outputFields:Partial<Record<Api,readonly string[]>>={
  'openai-completions':['max_completion_tokens','max_tokens'],
  'openai-responses':['max_output_tokens'],
  'azure-openai-responses':['max_output_tokens'],
  'openai-codex-responses':['max_output_tokens'],
};

function outputTokenFields(model:Model<Api>){
  if(model.api==='openai-completions'){
    const compat=(model as Model<'openai-completions'>).compat;
    if(compat?.supportsThinkingTokenBudget||compat?.thinkingTokenBudgetField)return;
  }
  return outputFields[model.api];
}

function defaultToolSchema(model:Model<Api>):ToolSchemaMode|undefined{
  if(model.api!=='openai-completions')return;
  // Copilot's Gemini 4 Neon route rejects otherwise valid tool schemas with untyped nested enums.
  return model.provider==='github-copilot'&&model.id==='gemini-4-neon'?'typed':'original';
}

export function compatibilityChoices(model:Model<Api>):Pick<Choice,'maxOutputTokens'|'toolSchema'>{
  return {maxOutputTokens:outputTokenFields(model)&&model.maxTokens>=minTurnOutputTokens?model.maxTokens:undefined,toolSchema:defaultToolSchema(model)};
}

const isRecord=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const schemaMaps=['properties','patternProperties','$defs','definitions','dependentSchemas'];
const subschemas=['anyOf','oneOf','allOf','prefixItems','items','additionalProperties','if','then','else','not','contains','propertyNames','unevaluatedProperties','unevaluatedItems'];

/** Adding a type implied by an enum or constant does not change the accepted inputs. */
function typedToolSchema(schema:unknown):unknown{
  if(Array.isArray(schema))return schema.map(typedToolSchema);
  if(!isRecord(schema))return schema;
  const typed={...schema};
  for(const key of schemaMaps){
    const map=schema[key];
    if(isRecord(map))typed[key]=Object.fromEntries(Object.entries(map).map(([name,value])=>[name,typedToolSchema(value)]));
  }
  for(const key of subschemas)if(Object.hasOwn(schema,key))typed[key]=typedToolSchema(schema[key]);
  const values=Array.isArray(schema.enum)?schema.enum:[schema.const];
  const type=typeof values[0];
  if(schema.type===undefined&&(type==='string'||type==='number'||type==='boolean')&&values.every(value=>typeof value===type))typed.type=type;
  return typed;
}

export function applyModelCompatibility(model:Model<Api>,payload:unknown,profile:Profile):{payload:unknown}|undefined{
  if(!isRecord(payload))return;
  const limit=profile.maxOutputTokens;
  const field=limit===undefined?undefined:outputTokenFields(model)?.find(key=>typeof payload[key]==='number'&&payload[key]>limit);
  const defaults=defaultToolSchema(model);
  const tools=defaults&&(profile.toolSchema??defaults)==='typed'&&Array.isArray(payload.tools)?payload.tools:undefined;
  const dropDefaultEffort=isEndpointProvider(model.provider)&&profile.effort==='default'&&(Object.hasOwn(payload,'reasoning_effort')||Object.hasOwn(payload,'chat_template_kwargs'));
  if(!field&&!tools&&!dropDefaultEffort)return;
  const request={...payload};
  if(field)request[field]=limit;
  if(dropDefaultEffort){delete request.reasoning_effort;delete request.chat_template_kwargs;}
  if(tools)request.tools=tools.map(tool=>{
    if(!isRecord(tool)||tool.type!=='function'||!isRecord(tool.function)||!Object.hasOwn(tool.function,'parameters'))return tool;
    return {...tool,function:{...tool.function,parameters:typedToolSchema(tool.function.parameters)}};
  });
  return {payload:request};
}
