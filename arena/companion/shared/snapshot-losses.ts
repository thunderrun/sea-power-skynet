import {ownedDomain,reportedDomain,snapshotAffiliation,type Domain} from './ntds.ts';
import type {Coord,Plot,Row} from './replay.ts';
import type {CommanderSide} from './settings.ts';

export const destroyedColor='#a0a4ad';
export const destroyedAirRetentionS=300;
const isAirLoss=(domain:Domain)=>domain==='aircraft'||domain==='helicopter'||domain==='missile';
type Fix={id:string;label:string;position:Coord;time:number;domain:Domain;affiliation:number;commandShip?:boolean;classLabel?:string};
export type SnapshotLoss=Omit<Fix,'time'>&{destroyedAt:number};

/** Display-only history for one side. Remember one position per ID, not entire snapshots. */
export class SnapshotLossHistory{
  private scene?:number;
  private link?:string;
  private time=-Infinity;
  private fixes=new Map<string,Fix>();
  private seen=new Set<string>();
  readonly losses:SnapshotLoss[]=[];

  clear(){this.scene=undefined;this.link=undefined;this.time=-Infinity;this.fixes.clear();this.seen.clear();this.losses.length=0;}

  observe(snapshot:Row){
    const time=snapshot.simulation_s,added:SnapshotLoss[]=[];
    if(!Number.isFinite(time))return added;
    if(snapshot.scene_generation!==this.scene||time<this.time)this.clear();
    // Keep confirmed marks on a reattach, but do not match new events to an old link's IDs.
    if(snapshot.session_id!==this.link)this.fixes.clear();
    this.scene=snapshot.scene_generation;this.link=snapshot.session_id;this.time=time;

    for(const e of Array.isArray(snapshot.battlefield_events)?snapshot.battlefield_events:[]){
      const owned=e?.kind==='own_unit_destroyed';
      if(!owned&&e?.kind!=='contact_destroyed')continue;
      const id=owned?e.actor_id:e.track_id,destroyedAt=e.simulation_s;
      if(typeof id!=='string'||!Number.isFinite(destroyedAt)||destroyedAt>time)continue;
      const key=(owned?'unit:':'contact:')+id;
      if(this.seen.has(key))continue;
      this.seen.add(key);
      const fix=this.fixes.get(key);this.fixes.delete(key);
      if(!fix||fix.time>destroyedAt)continue;
      const {time:_,...track}=fix;
      if(track.label===id&&typeof e.label==='string'&&e.label)track.label=e.label;
      const loss={...track,destroyedAt};this.losses.push(loss);added.push(loss);
    }

    const remember=(key:string,point:Row|undefined,read:()=>Omit<Fix,'time'|'position'>)=>{
      const x=point?.longitude_deg,y=point?.latitude_deg;
      if(this.seen.has(key)||!Number.isFinite(x)||!Number.isFinite(y)||Math.abs(x)>180||Math.abs(y)>90)return;
      this.fixes.set(key,{...read(),time,position:[x,y]});
    };
    for(const u of snapshot.own_units??[]){
      if(typeof u.actor_id!=='string')continue;
      remember('unit:'+u.actor_id,u.position,()=>({id:u.actor_id,label:u.identity?.display_name||u.actor_id,domain:ownedDomain(u.kind),
        affiliation:1,commandShip:u.kind===1&&u.formation_control===2,classLabel:u.identity?.class_label}));
    }
    for(const c of snapshot.contacts??[]){
      if(typeof c.track_id!=='string'||c.location_kind!==1)continue;
      remember('contact:'+c.track_id,c.position_estimate,()=>({id:c.track_id,label:c.details?.class_label||c.classification?.label||c.track_id,
        domain:reportedDomain(c.details?.reported_type),affiliation:c.affiliation,classLabel:c.classification?.detail_label}));
    }
    return added;
  }
}

export function snapshotWithLosses(rows:Plot[],losses:readonly SnapshotLoss[],time:number,side:CommanderSide,hideDestroyedAir=true):Plot[]{
  if(!Number.isFinite(time))return rows;
  const markers=new Map<string,Plot|null>();
  for(const loss of losses){
    if(loss.destroyedAt>time)continue;
    const {id,label,domain,position,commandShip,classLabel,destroyedAt}=loss;
    if(hideDestroyedAir&&isAirLoss(domain)&&time-destroyedAt>=destroyedAirRetentionS){
      markers.set(id,null);
      continue;
    }
    markers.set(id,{id,label,domain,position,commandShip,destroyedAt,color:destroyedColor,kind:'Destroyed',
      affiliation:snapshotAffiliation(loss.affiliation,side),details:{classLabel}});
  }
  if(!markers.size)return rows;
  const out=rows.filter(p=>!markers.has(p.id));
  for(const marker of markers.values())if(marker)out.push(marker);
  return out;
}
