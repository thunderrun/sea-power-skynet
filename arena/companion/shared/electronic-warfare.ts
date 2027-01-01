export type ElectronicWarfare={jammed?:boolean;jamming?:true;jam_bearings_true_deg?:number[];
  jam_bearing_basis?:'own_sensors'|'estimated_from_own_emitter';jam_bearings_observed_sim_s?:number;jamming_observed_sim_s?:number};

/** Use only the detached snapshot facts; absent fields in older recordings remain unknown. */
export function electronicWarfare(row:Record<string,any>,own:boolean):ElectronicWarfare|undefined{
  const ew=row.electronic_warfare;
  if(!ew)return;
  const state:ElectronicWarfare={};
  if(typeof ew.jammed==='boolean')state.jammed=ew.jammed;
  if(ew.jammed===true&&Array.isArray(ew.jam_bearings_true_deg)&&(!own||Number.isFinite(ew.jam_bearings_observed_sim_s))){
    const directions=ew.jam_bearings_true_deg.filter((bearing:unknown)=>typeof bearing==='number'&&Number.isFinite(bearing)&&bearing>=0&&bearing<360).slice(0,8);
    if(directions.length){
      state.jam_bearings_true_deg=directions;
      state.jam_bearing_basis=own?'own_sensors':'estimated_from_own_emitter';
      if(own)state.jam_bearings_observed_sim_s=ew.jam_bearings_observed_sim_s;
    }
  }
  if(!own&&Number.isFinite(ew.jamming_observed_sim_s)){
    state.jamming=true;
    state.jamming_observed_sim_s=ew.jamming_observed_sim_s;
  }
  return Object.keys(state).length?state:undefined;
}
