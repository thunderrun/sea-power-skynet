import {readFile} from 'node:fs/promises';

type Entry={id:string;family:string;platforms:string[];effect:string;observe:string[];lifecycle:string;
  native:{evidence:string};bridge:{operations:string[];evidence:Record<string,string>;notes?:string}};
type NativeEvent={id:string;title:string;trigger:string;source:string;routing:string;camera:string};
type Source={game:{version:string;build:number};families:string[];actions:Entry[];native_events:NativeEvent[]};
const source:Source=JSON.parse(await readFile(new URL('../../docs/native_actions.json',import.meta.url),'utf8'));
type ContactField={id:string;family:string;lane:string;evidence:string;bridge:string;report:string|null;source:string;notes:string};
const contactBook:{fields:ContactField[]}=JSON.parse(await readFile(new URL('../../docs/native_contact_info.json',import.meta.url),'utf8'));
// Binding a mechanism in C# does not by itself make it callable from the Pi runtime.
const tools=new Map<string,string>();
for(const id of ['set_speed','set_height','set_depth','silent_running','set_weapon_posture','set_emcon','set_submarine_mast','set_sensor_power','set_radar_role','set_sonar_mode','set_towed_array','set_towed_search_depth','set_towed_decoy','radio_identify','visual_identify','cancel_platform_action','jam_point','attack','engage_contact','engage_point','launch_weapon'])tools.set(id,'act');
tools.set('mark_contact','mark_contact');
tools.set('control_wire_weapon','control_wire_torpedo');
tools.set('evade','evade');
for(const id of ['launch_aircraft','launch_prepared_aircraft','cancel_pending_launch'])tools.set(id,'flight_deck');
for(const id of ['navigate','configure_waypoint','attack_at_waypoint','drop_sonobuoy_at_waypoint','dip_sonar','aerial_refuel','route_loop'])tools.set(id,'plan');
for(const id of ['release_engagement','cease_fire','formation_cease_fire','return_to_station','return_to_base','cancel_rtb','release_waypoint'])tools.set(id,'act');
for(const id of ['inspect_formation','change_formation_membership','disband_formation','set_formation_control_mode','change_station','set_formation_pattern'])tools.set(id,'formation');
tools.set('sonobuoy_line','plan');
tools.set('set_sonobuoy_mode','act');
export const catalog={build:source.game.build,version:source.game.version,families:source.families,contactFields:contactBook.fields,events:source.native_events,
  actions:source.actions.map(a=>({id:a.id,family:a.family,platforms:a.platforms,effect:a.effect,observe:a.observe,
    lifecycle:a.lifecycle,nativeEvidence:a.native.evidence,bridge:a.bridge,callable_tool:tools.get(a.id)??null}))};
export type Catalog=typeof catalog;
