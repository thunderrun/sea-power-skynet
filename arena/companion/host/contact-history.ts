import type {Row} from '../shared/replay.ts';
import {breaksContactContinuity,ContactMotionHistory} from '../shared/contact-motion.ts';
import {contactFacts,contactGeometry} from './contacts.ts';
import {radioResult} from './radio.ts';

type Track={first:Row;facts:Row;lastFix?:Row;changes:Row[];receipts:Row[];pending:Row[]};
const retainRecent=(rows:Row[],row:Row)=>{rows.push(row);if(rows.length>4)rows.shift();};
const stamp=(s:Row)=>({snapshot_sequence:s.snapshot_sequence,simulation_s:s.simulation_s});
function sameFact(a:unknown,b:unknown):boolean{
  if(a===b)return true;
  if(!a||!b||typeof a!=='object'||typeof b!=='object')return false;
  if(Array.isArray(a)||Array.isArray(b)){
    if(!Array.isArray(a)||!Array.isArray(b)||a.length!==b.length)return false;
    for(let i=0;i<a.length;i++)if(!sameFact(a[i],b[i]))return false;
    return true;
  }
  const ao=a as Row,bo=b as Row;let an=0,bn=0;
  for(const k in ao)if(ao[k]!==undefined){an++;if(!sameFact(ao[k],bo[k]))return false;}
  for(const k in bo)if(bo[k]!==undefined)bn++;
  return an===bn;
}

/** Host-only history. Observe even between turns so an unusable plot always breaks continuity. */
export class ContactHistory {
  private last?:Row;
  private readonly tracks=new Map<string,Track>();
  readonly motion=new ContactMotionHistory();
  clear(){this.last=undefined;this.tracks.clear();this.motion.clear();}

  observe(s:Row){
    if(breaksContactContinuity(this.last,s))this.clear();
    this.last=s;
    this.motion.observe(s);
    const retained=new Set<string>();
    for(const c of s.contacts){
      retained.add(c.track_id);
      const geometry=contactGeometry(c),facts:Row={location_kind:geometry.location_kind,...contactFacts(c)};
      let t=this.tracks.get(c.track_id);
      if(!t){t={first:stamp(s),facts,changes:[],receipts:[],pending:[]};this.tracks.set(c.track_id,t);}
      else{
        let changes:Row|undefined;
        for(const k in facts){
          const prev=t.facts[k],curr=facts[k];
          if(!sameFact(prev,curr))(changes??={})[k]={previous:prev??null,current:curr??null};
        }
        if(changes)retainRecent(t.changes,{...stamp(s),changes});
        t.facts=facts;
        if(t.pending.length){for(const row of t.pending)retainRecent(t.receipts,row);t.pending=[];}
      }
      if(geometry.location_kind==='position_estimate')t.lastFix={...stamp(s),position_estimate:geometry.position_estimate,age_sim_s:c.age_sim_s??null};
    }
    for(const id of this.tracks.keys())if(!retained.has(id))this.tracks.delete(id);
  }

  recordReceipt(order:Row,receipt:Row){
    if(!this.last||receipt.session_id!==this.last.session_id||receipt.scene_generation!==this.last.scene_generation)return;
    const add=(track:string,result:Row)=>{
      const t=this.tracks.get(track);
      if(t&&t.first.snapshot_sequence<=order.source_snapshot_sequence)retainRecent(t.pending,{...result,simulation_s:receipt.simulation_s,
        actor_id:order.actor_id,source_snapshot_sequence:order.source_snapshot_sequence});
    };
    if(order.setting_id==='mark-contact'&&receipt.reason_code==='native_setting_order_returned_check_observation')
      add(order.track_id,{kind:'designation_receipt',requested_affiliation:order.setting_value});
    if(order.kind===6)for(const item of radioResult(receipt).radio_results??[])
      if(order.track_ids.includes(item.track_id))add(item.track_id,{kind:'hail_receipt',outcome:item.outcome});
  }

  read(s:Row,c:Row){
    const t=s===this.last?this.tracks.get(c.track_id):undefined;if(!t)return;
    return {...this.motion.read(s,c),
      history:{first_observed:t.first,recent_changes:t.changes.slice(),recent_contact_receipts:t.receipts.slice(),
        last_positioned_observation:t.facts.location_kind!=='position_estimate'?t.lastFix:undefined}};
  }
}
