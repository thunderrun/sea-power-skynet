import {createSignal} from 'solid-js';
import {HugeiconsIcon} from '@hugeicons/solid-js';
import {CheckmarkSquare02Icon, SquareIcon} from '@hugeicons/core-free-icons';

export function DevLaunchOption(props:{enabled?:boolean;onError:(message:string)=>void;onClearNotice:()=>void}){
  const [saving,setSaving]=createSignal(false);
  async function toggle(){
    if(props.enabled===undefined||saving())return;
    setSaving(true);props.onClearNotice();
    try{
      const r=await fetch('/api/exclusive-fullscreen',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({enabled:!props.enabled})});
      if(!r.ok)throw Error();
    }catch{props.onError('Could not save exclusive fullscreen override.');}finally{setSaving(false);}
  }
  return <button type="button" aria-pressed={props.enabled===true} disabled={props.enabled===undefined||saving()} onClick={()=>void toggle()}
    title="Override dev game launch to Exclusive Fullscreen (2560×1440) on the highest-resolution monitor; uncheck to keep Sea Power’s saved display settings."><HugeiconsIcon icon={props.enabled?CheckmarkSquare02Icon:SquareIcon} aria-hidden="true"/>Exclusive Fullscreen (2560×1440)</button>;
}
