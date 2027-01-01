import type {AssistantMessage,Message} from '@earendil-works/pi-ai';

/**
 * Matches a leaked chat-template turn continuation emitted inside an assistant text block
 * (e.g., `\n\nuser\nEvent notice\n{...}`, `\n\nhistory\nuser\nEvent notice\n{...}`, or a
 * bare `\n\nScheduled review\n{"scheduled_review_due":...}` header).
 */
const leakedTurnBoundary=/(?:^|\r?\n)(?:(?:history\r?\n)?(?:user|model|assistant)\r?\n(?:(?:Event notice|Scheduled review|Recovery review|Task update)\r?\n\{|From [^\r\n]+:|Handoff from [^\r\n]+:)|(?:Event notice|Scheduled review|Recovery review|Task update)\r?\n\{"(?:scheduled_review_due|reason|battlefield_delta|battlefield_baseline)":)/;

export function findLeakedTurnIndex(text:string):number{
  const match=leakedTurnBoundary.exec(text);
  return match?match.index:-1;
}

export function sanitizeAssistantText(text:string):{text:string;truncated:boolean;changed:boolean}{
  const leaked=findLeakedTurnIndex(text);
  const sliced=leaked>=0?text.slice(0,leaked):text;
  const cleaned=sliced.trimEnd();
  return {text:cleaned,truncated:leaked>=0,changed:cleaned!==text};
}

/**
 * Clean assistant text blocks without touching thinking blocks, replay signatures, or tool calls.
 * Returns the original message reference when nothing changed.
 */
export function sanitizeAssistantMessage(message:AssistantMessage):AssistantMessage{
  let changed=false;
  const content=message.content.map(block=>{
    if(block.type!=='text')return block;
    const cleaned=sanitizeAssistantText(block.text);
    if(!cleaned.changed)return block;
    changed=true;
    return {...block,text:cleaned.text};
  });
  return changed?{...message,content}:message;
}

/**
 * Clean historical assistant text blocks before sending a request (e.g., when resuming a
 * persisted session created before output sanitization). Returns undefined when already clean.
 */
export function sanitizeHistoryMessages(messages:readonly Message[]):readonly Message[]|undefined{
  let changed=false;
  const next=messages.map(message=>{
    if(message.role!=='assistant')return message;
    const cleaned=sanitizeAssistantMessage(message);
    if(cleaned!==message)changed=true;
    return cleaned;
  });
  return changed?next:undefined;
}
