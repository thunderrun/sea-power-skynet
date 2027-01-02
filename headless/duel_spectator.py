"""Read-only spectator for one Skynet duel. Reads only committed Commander traces.

Run: python -B headless/duel_spectator.py <run directory> [--no-browser]
The browser reads a sibling data file. No game connection or server is opened.
"""

import argparse
import json
from pathlib import Path
import time
import uuid
import webbrowser

from duel_clients import ASTRA, ORCHESTRATOR, HELIUM, NEON
from duel_prompt import CARRIERS
from duel_report import SIDES, Trace, replace_text
from runner import read_json, retry_sharing_violation

ACTIVE = {"starting", "briefing", "running"}
MODEL_NAMES = {ASTRA: "GPT-6.3 Astra", ORCHESTRATOR: "Gemini Neon Orchestrator",
               HELIUM: "Gemini Helium", NEON: "Gemini Neon"}


class Plot(Trace):
    """Own units and sensor reports stay on their respective plots."""

    latest = None

    def observe(self, row):
        super().observe(row)
        self.latest = row


def point(position):
    if not position:
        return None
    x, y = position.get("longitude_deg"), position.get("latitude_deg")
    if (isinstance(x, (int, float)) and isinstance(y, (int, float))
            and -180 <= x <= 180 and -90 <= y <= 90):
        return [x, y]


def vessel(unit):
    state = unit.get("tactical_state") or {}
    control = unit.get("platform_controls") or {}
    identity = unit.get("identity") or {}
    weapons = (unit.get("surface_weapons") or {}).get("entries") or []
    return dict(id=unit["actor_id"], name=identity.get("display_name") or unit["actor_id"],
                kind=identity.get("class_label"), p=point(unit.get("position")),
                hdg=state.get("heading_deg"), knots=unit.get("speed_knots"), height=state.get("height_m"),
                activity=control.get("activity"), damage=state.get("damage_state"),
                route=[p for w in unit.get("waypoint_queue") or [] if (p := point(w.get("point")))],
                aircraft=[[a.get("name"), a.get("count")] for a in state.get("aircraft") or []],
                weapons=[[w.get("label"), w.get("available_rounds")] for w in weapons])


def report(track):
    return dict(id=track.get("track_id"), kind=(track.get("details") or {}).get("reported_type"),
                p=point(track.get("position_estimate")), age=track.get("age_sim_s"))


def picture(folder, readers, match):
    if match["run_id"] != folder.name:
        raise ValueError("Mismatched match identifier")
    labels = ("Britain", "Argentina") if match["scenario"] == CARRIERS else ("Player", "Opponent")
    data = dict(scenario=match["scenario"].removesuffix(".ini"), state=match["state"], sides=[])
    for side, label in zip(SIDES, labels):
        seat = (match.get("seats") or {}).get(side) or {}
        path = seat.get("replay")
        if not path:
            return None
        capture = str(uuid.UUID(Path(path).stem))
        trace = folder / "commander" / "matches" / (capture + ".jsonl")
        if path != "commander/matches/" + trace.name or trace.resolve() != trace.absolute():
            raise ValueError("Expected a local Commander recording")
        reader = readers.setdefault(trace, Plot(side))
        if reader.side != side:
            raise ValueError("Overlapping recordings")
        retry_sharing_violation(lambda: reader.update(trace))
        row = reader.latest
        if not row:
            return None
        model = seat.get("model", "")
        data["sides"].append(dict(label=label, model=MODEL_NAMES.get(model, model),
                                  clock=row["simulation_s"], rate=row.get("simulation_rate"),
                                  orders=seat.get("submitted_orders", 0), decisions=seat.get("received", 0),
                                  ships=[vessel(a) for a in row["own_units"]],
                                  tracks=[report(t) for t in row.get("contacts") or []]))
    return data


def coastline(folder, frame):
    """Local Commander chart, filtered to the match neighborhood. Optional."""
    root = Path(__file__).resolve().parents[1]
    chart = root / "arena/companion/web/public/charts/world.geojson"
    if not chart.is_file():
        chart = folder.parent.parent / "game/BepInEx/plugins/SkynetCommander/app/dist/companion/charts/world.geojson"
    if not chart.is_file():
        return []
    positions = [u["p"] for side in frame["sides"] for u in side["ships"] if u["p"]]
    if not positions:
        return []
    xs, ys = zip(*positions)
    w, e, s, n = min(xs)-15, max(xs)+15, min(ys)-10, max(ys)+10
    rings = []
    for feature in read_json(chart)["features"]:
        if feature["properties"].get("band") != "land" or feature["geometry"]["type"] != "Polygon":
            continue
        ring = feature["geometry"]["coordinates"][0]
        if any(w < x < e and s < y < n for x, y in ring):
            rings.append(ring)
    return rings


def encode(obj):
    return json.dumps(obj, allow_nan=False, separators=(",", ":")).replace("<", r"\u003c")


def write_page(folder, frame):
    """Refresh the viewer without starting another writer for its live feed."""
    page = folder / "spectator.html"
    if page.resolve() != page.absolute():
        raise ValueError("Linked spectator output")
    html = PAGE.replace("/*CHART*/", encode(coastline(folder, frame))).replace("/*INITIAL*/", encode(frame))
    replace_text(page, html)
    return page


def follow(folder, open_browser=True, *, attach=False):
    readers, shown = {}, False
    page, feed = folder / "spectator.html", folder / "spectator-feed.js"
    for dest in (page, feed):
        if dest.resolve() != dest.absolute():
            raise ValueError("Linked spectator output")
    # A graphical game may still be starting when the launcher prints the run path.
    # Wait for the referee only if this is a real launch directory.
    summary = folder / "duel.json"
    if not summary.exists() and (folder / "launch.json").is_file():
        if read_json(folder / "launch.json").get("run_id") != folder.name:
            raise ValueError("Mismatched launch identifier")
        until = time.monotonic() + 180
        while not summary.exists() and time.monotonic() < until:
            time.sleep(1)
    while True:
        match = read_json(summary)
        frame = picture(folder, readers, match)
        if frame is not None:
            # A graphical duel already has a background writer. A new Watch
            # command can refresh its HTML without starting a competing feed.
            reuse = attach and not shown and feed.is_file() and time.time() - feed.stat().st_mtime < 6
            if not reuse:
                replace_text(feed, "window.spectatorUpdate(" + encode(frame) + ");\n")
            if not shown:
                write_page(folder, frame)
                print(f"Spectator {page}", flush=True)
                shown = True
                if open_browser:
                    webbrowser.open(page.as_uri())
                if reuse:
                    return
        if match["state"] not in ACTIVE:
            if not shown:
                raise ValueError("No paired snapshots available")
            return
        if time.time() - summary.stat().st_mtime > 150:
            raise RuntimeError("The match stopped updating")
        time.sleep(1)


VIEW_JS = r"""
const BOTH=-1;
// Actor IDs are local to a Commander session. Combine only each fleet's own
// positions, never its estimated contacts with the opposing fleet's units.
function viewFor(sides,chosen){
 const groups=sides.map((f,i)=>({...f,index:i,
  ships:f.ships.map(a=>({...a,key:i+'/'+a.id,owner:i}))
 })).filter(f=>chosen===BOTH||f.index===chosen);
 return {groups,ships:groups.flatMap(f=>f.ships),tracks:chosen===BOTH?[]:groups[0].tracks,
  clock:Math.min(...groups.map(f=>f.clock)),rate:Math.min(...groups.map(f=>f.rate))};
}
"""

PAGE = r"""<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none';script-src 'unsafe-inline' file:;style-src 'unsafe-inline'">
<title>Skynet · Both sides</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#071820;color:#e3edf1;font:14px "Segoe UI",sans-serif}
header,.bar,nav,footer{display:flex;align-items:center;gap:14px}header{padding:14px 20px;background:#112731;border-bottom:1px solid #304956}
small,.sub,footer{font-size:12px;color:#9dbac7}small{letter-spacing:1.7px;text-transform:uppercase}h1{font-size:19px;margin:3px 0 0}
nav{flex:1;justify-content:center;gap:5px}button{border:1px solid #385561;border-radius:5px;color:inherit;background:#152f3a;padding:8px 13px;cursor:pointer;font:inherit}button:hover{background:#234655}
button[aria-pressed=true]{border-color:#77dacc;background:#154746;color:#b8fff3}
#status{color:#79e2cb;text-align:right;font:13px Consolas,monospace}#time{font:22px Consolas,monospace;text-align:right}
main{display:grid;grid-template-columns:1fr clamp(290px,24vw,380px);height:calc(100dvh - 83px);min-height:470px}
#plot{position:relative;min-width:0;overflow:hidden;background:radial-gradient(ellipse at center,#123140,#061722)}
canvas{width:100%;height:100%;touch-action:none;cursor:grab}canvas:active{cursor:grabbing}
.bar,footer{position:absolute;left:14px;padding:6px 9px;background:#0a1e29ee;border:1px solid #284652;border-radius:6px}
.bar{top:14px;gap:6px}.bar button{padding:5px 11px}footer{bottom:12px;flex-wrap:wrap;gap:11px}
aside{display:flex;flex-direction:column;min-height:0;background:#0d222d;border-left:1px solid #344e58}
section{padding:13px 17px}h2{font-size:17px;margin:3px 0 6px;line-height:1.3}
#list{min-height:90px;overflow:auto;flex:1}#list button{border-width:0 0 1px;border-radius:0;text-align:left;width:100%;display:flex;align-items:center;justify-content:space-between;gap:4px;padding:10px 16px}
#list span{max-width:74%;text-overflow:ellipsis;overflow:hidden;white-space:nowrap}#list b{font:12px Consolas,monospace;color:#a8cfde;white-space:nowrap}
#info{max-height:48%;overflow:auto;border-top:1px solid #35505d;white-space:pre-line;line-height:1.6}
#fleet{color:#7ce3d0}#contacts{color:#ffbf80}#count{margin-top:6px}.sub{line-height:1.6}
#list{position:relative}.group{padding:8px 16px;background:#081b25;position:sticky;top:0;font-weight:600}
#jump button{display:flex;gap:4px;align-items:center;justify-content:space-between;width:100%;margin-top:6px;text-align:left;padding:6px 9px;font-size:13px}
#jump b{font-size:12px;white-space:nowrap}
#list button{border-left:3px solid var(--fleet);padding-left:13px}
#list button[aria-pressed=true]{border-left-color:var(--fleet);background:#274452;color:white}
button:disabled{opacity:.5;cursor:default}
nav button{white-space:nowrap}
@media(max-width:940px){header{flex-wrap:wrap;gap:8px}main{grid-template-columns:1fr;height:auto}#plot{height:62vh}aside{height:60vh}h1{font-size:14px}header small{display:none}}
@media(max-width:620px){nav{order:3;flex-basis:100%}header{justify-content:space-between;padding:10px}nav button,.bar button{padding:6px 8px}footer{right:10px}footer span:last-child{display:none}}
</style></head><body>
<header><div><small>Skynet / Read-only spectator</small><h1 id="title"></h1></div>
<nav aria-label="Fleet view"><button id="both">Both sides</button><button id="s0"></button><button id="s1"></button></nav>
<div><div id="time"></div><div id="status"></div></div></header>
<main><div id="plot"><canvas id="map"></canvas><div class="bar">
<button id="out" title="Zoom out">−</button><button id="in" title="Zoom in">+</button>
<button id="fit">Fit fleet</button><button id="all">Fit tracks</button><button id="follow">Follow</button></div>
<footer><span id="fleet"></span><span id="contacts"></span><span>Drag to pan · Scroll to zoom · North up</span></footer></div>
<aside><section><small id="side"></small><h2 id="model"></h2><div id="jump"></div><div id="count" class="sub"></div></section>
<div id="list"></div><section id="info"></section></aside></main>
<script>
'use strict';
const $=id=>document.getElementById(id), text=(id,t)=>$(id).textContent=t;
const canvas=$('map'),g=canvas.getContext('2d'),land=/*CHART*/;
""" + VIEW_JS + r"""
const colors=['#78ead4','#ffbf80'], marks=['▲','◆'];
let report,side=BOTH,ship='',z=1,cx=0,cy=0,ratio=1,w=1,h=1,drag,targets=[],tracking=false,seen=0;
let view,autoFit='units';
const local=p=>[w/2+(p[0]-cx)*ratio*z,h/2-(p[1]-cy)*60*z];
const fmt=(v,s='')=>Number.isFinite(v)?Number(v.toFixed(1))+s:'—';
function clock(t){return [t/3600,(t%3600)/60,t%60].map(a=>String(Math.floor(a)).padStart(2,'0')).join(':')}
function size(){
 w=canvas.clientWidth;h=canvas.clientHeight;
 const d=window.devicePixelRatio||1;canvas.width=w*d;canvas.height=h*d;g.setTransform(d,0,0,d,0,0);
 if(autoFit)fit(autoFit==='tracks');else draw()
}
function fit(all=false){
 autoFit=all?'tracks':'units';
 const units=view.ships.concat(all?view.tracks:[]).filter(a=>a.p);
 if(!units.length){draw();return}
 const x=units.map(a=>a.p[0]),y=units.map(a=>a.p[1]);
 cx=(Math.min(...x)+Math.max(...x))/2;cy=(Math.min(...y)+Math.max(...y))/2;
 ratio=Math.max(1,60*Math.cos(Math.PI*cy/180));
 z=Math.max(.01,Math.min(w*.68/Math.max(5,(Math.max(...x)-Math.min(...x))*ratio),h*.58/Math.max(5,(Math.max(...y)-Math.min(...y))*60)));
 tracking=false;draw()
}
function zoom(f,x=w/2,y=h/2){
 autoFit=null;
 const prev=z; z=Math.min(900,Math.max(.01,z*f));
 cx+=(x-w/2)*(1/prev-1/z)/ratio;cy-=(y-h/2)*(1/prev-1/z)/60;tracking=false;draw()
}
function draw(){
 if(!view)return; const u=view.ships.find(a=>a.key===ship);
 if(tracking&&u?.p)[cx,cy]=u.p;
 $('follow').setAttribute('aria-pressed',String(tracking));
 g.clearRect(0,0,w,h);targets=[];
 const step=[.1,.2,.5,1,2,5,10,20,50,100,200,500,1000,2000,5000,10000].find(n=>n*z>=68)||10000;
 const cell=step*z, [gx,gy]=local([0,0]);g.strokeStyle='#234250';g.lineWidth=.7;g.beginPath();
 for(let x=gx%cell;x<w;x+=cell){g.moveTo(x,0);g.lineTo(x,h)}
 for(let y=gy%cell;y<h;y+=cell){g.moveTo(0,y);g.lineTo(w,y)}g.stroke();
 g.strokeStyle='#587467';g.fillStyle='#2e4847';
 for(const ring of land){g.beginPath();for(const p of ring)g.lineTo(...local(p));g.closePath();g.fill();g.stroke()}
 g.fillStyle='#9bbbca';g.font='12px Consolas, monospace';g.fillText(step+' nm / grid',w-118,26);
 if(u?.p&&u.route.length){g.beginPath();g.moveTo(...local(u.p));for(const p of u.route)g.lineTo(...local(p));
 g.setLineDash([5,5]);g.strokeStyle=colors[u.owner];g.lineWidth=1.4;g.stroke();g.setLineDash([])}
 const occupied=[{l:0,t:0,r:Math.max(275,$('plot').querySelector('.bar').offsetWidth+20),b:60},
  {l:w-130,t:0,r:w,b:40},{l:0,t:h-52,r:w,b:h}];
 const rows=view.ships.filter(a=>a!==u).concat(view.tracks);if(u)rows.push(u);
 const labels=[];
 for(const a of rows){
  if(!a.p)continue;const [x,y]=local(a.p);
  if(x<-10||x>w+10||y<-10||y>h+10)continue;
  const own=a.owner!==undefined,active=a===u,color=own?colors[a.owner]:'#f9da80';
  g.save();g.translate(x,y);g.fillStyle=own?['#12655f','#723e22'][a.owner]:'#403d28';g.lineWidth=1.7;
  if(active){g.strokeStyle='#fff';g.beginPath();g.arc(0,0,14,0,2*Math.PI);g.stroke()}
  g.strokeStyle=color;
  if(own){
   targets.push({x,y,a});
   if(Number.isFinite(a.hdg)){g.save();g.rotate(a.hdg*Math.PI/180);
    g.beginPath();g.moveTo(0,0);g.lineTo(0,-12);g.stroke();g.restore()}
  }
  g.beginPath();
  if(!own)g.arc(0,0,6,0,2*Math.PI);
  else if(a.owner===0){g.moveTo(0,-8);g.lineTo(7,6);g.lineTo(-7,6)}
  else {g.moveTo(0,-8);g.lineTo(7,0);g.lineTo(0,8);g.lineTo(-7,0)}
  g.closePath();g.fill();g.stroke();g.restore();
  const priority=active?0:own&&a.id===report.sides[a.owner].ships[0]?.id?1:2;
  labels.push({x,y,color,priority,t:own?a.name:(a.kind||'Track')+' '+a.id})
 }
 g.font='12px "Segoe UI", sans-serif';
 for(const {x,y,color,t} of labels.sort((a,b)=>a.priority-b.priority)){
  const len=g.measureText(t).width+8;
  for(const off of [0,-19,19,-38,38]){
   const l=x+len+15>w?x-len-11:x+11, top=y-10+off;
   if(l<0||top<0||top+18>h||occupied.some(r=>l<r.r&&l+len>r.l&&top<r.b&&top+18>r.t))continue;
   occupied.push({l,r:l+len,t:top,b:top+18});g.fillStyle='#071822df';g.fillRect(l,top,len,18);
   g.fillStyle=color;g.fillText(t,l+4,top+13);break
  }
 }
}
function select(a,center){
 ship=a.key;if(center&&a.p){autoFit=null;[cx,cy]=a.p;z=Math.max(z,Math.min(w,h)/30)}
 render()
}
function render(){
 view=viewFor(report.sides,side);
 const both=side===BOTH,f=view.groups[0];
 text('title',report.scenario);text('time',clock(view.clock));
 const active=['running','briefing','starting'].includes(report.state);
 const state=report.state==='running'&&view.rate===0?'paused':report.state.replaceAll('_',' ');
 text('status',active&&Date.now()-seen>8000?'Waiting for feed':state+' · '+fmt(view.rate,'×'));
 $('both').setAttribute('aria-pressed',String(both));
 document.title='Skynet · '+(both?'Both sides':f.label);
 for(let i=0;i<2;i++){text('s'+i,report.sides[i].label);$('s'+i).setAttribute('aria-pressed',String(side===i))}
 text('fit',both?'Fit both':'Fit fleet');$('all').hidden=both;
 text('side',both?'Both sides · '+view.ships.length+' units':f.label+' / Commander');
 $('model').hidden=both;text('model',both?'':f.model);
 text('count',both?'Select a commander to jump to its fleet.':f.decisions+' decisions · '+f.orders+' orders');
 const legend=i=>marks[i]+' '+report.sides[i].label+' · '+report.sides[i].ships.length;
 text('fleet',legend(f.index));$('fleet').style.color=colors[f.index];
 text('contacts',both?legend(1):'○ '+f.tracks.length+' reported contacts');
 $('contacts').style.color=both?colors[1]:'#f9da80';
 let u=view.ships.find(a=>a.key===ship);
 if(!u){tracking=false;u=view.ships[0];ship=u?.key||''}
 $('follow').disabled=!u?.p;
 const list=$('list'),prev=list.scrollTop;list.replaceChildren();$('jump').replaceChildren();
 for(const group of view.groups){
  const roster=document.createElement('div');list.append(roster);
  if(both){
   const label=document.createElement('div');label.className='group';label.style.color=colors[group.index];
   label.textContent=legend(group.index)+' units · '+group.orders+' orders';roster.append(label);
   const jump=document.createElement('button'),name=document.createElement('span'),tag=document.createElement('b');
   name.textContent=group.model;tag.textContent=marks[group.index]+' '+group.label;tag.style.color=colors[group.index];
   jump.append(name,tag);jump.onclick=()=>{list.scrollTop=roster.offsetTop};
   $('jump').append(jump);
  }
  for(const a of group.ships){
   const b=document.createElement('button'),n=document.createElement('span'),v=document.createElement('b');
   b.style.setProperty('--fleet',colors[a.owner]);b.dataset.key=a.key;
   b.title=group.label+' · '+a.name;b.setAttribute('aria-label',b.title);
   n.textContent=a.name;v.textContent=fmt(a.knots,' kt');b.append(n,v);
   b.setAttribute('aria-pressed',String(a===u));b.onclick=()=>select(a,true);roster.append(b)
  }
 }
 list.scrollTop=prev;
 const inventory=(tag,items)=>items.length?tag+' · '+items.map(([n,q])=>(n||'—')+' × '+(q??'—')).join(', '):'';
 const details=u?[report.sides[u.owner].label+' · '+u.name,u.kind,u.activity,fmt(u.hdg,'°')+'   '+fmt(u.knots,' kt')+'   '+fmt(u.height,' m'),
  u.p&&u.p[1].toFixed(4)+'°, '+u.p[0].toFixed(4)+'°',u.damage,
  inventory('Aircraft',u.aircraft),inventory('Weapons',u.weapons)].filter(Boolean).join('\n'):'No current units';
 if($('info').textContent!==details)text('info',details);draw()
}
function choose(i){
 if(side===i)return;
 side=i;tracking=false;ship='';$('list').scrollTop=0;render();fit()
}
$('both').onclick=()=>choose(BOTH);
for(let i=0;i<2;i++)$('s'+i).onclick=()=>choose(i);
$('fit').onclick=()=>fit();$('all').onclick=()=>fit(true);$('in').onclick=()=>zoom(1.6);$('out').onclick=()=>zoom(1/1.6);
$('follow').onclick=()=>{tracking=!tracking;autoFit=null;draw()};
canvas.onwheel=e=>{e.preventDefault();zoom(e.deltaY<0?1.3:1/1.3,e.offsetX,e.offsetY)};
canvas.onpointerdown=e=>{canvas.setPointerCapture(e.pointerId);drag=[e.offsetX,e.offsetY,cx,cy]};
canvas.onpointermove=e=>{if(!drag)return;tracking=false;autoFit=null;cx=drag[2]-(e.offsetX-drag[0])/ratio/z;cy=drag[3]+(e.offsetY-drag[1])/60/z;draw()};
canvas.onpointerup=e=>{if(drag&&Math.hypot(e.offsetX-drag[0],e.offsetY-drag[1])<5){
 const dist=p=>Math.hypot(e.offsetX-p.x,e.offsetY-p.y);
 const a=targets.filter(p=>dist(p)<12).sort((a,b)=>dist(a)-dist(b))[0];if(a)select(a.a,false)
}drag=null}; canvas.onpointercancel=()=>drag=null;
window.spectatorUpdate=frame=>{report=frame;seen=Date.now();render()};
window.spectatorUpdate(/*INITIAL*/);size();new ResizeObserver(size).observe(canvas);
function poll(){
 const script=document.createElement('script');script.src='spectator-feed.js?t='+Date.now();
 script.onload=script.onerror=()=>{script.remove();if(Date.now()-seen>8000)render();if(['running','starting','briefing'].includes(report.state))setTimeout(poll,1000)};
 document.head.append(script)
}
poll();
</script></body></html>"""


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    selection = parser.add_mutually_exclusive_group(required=True)
    selection.add_argument("directory", nargs="?", type=Path)
    selection.add_argument("--lab", type=Path)
    parser.add_argument("--run-id")
    parser.add_argument("--no-browser", action="store_true")
    args = parser.parse_args()
    if args.run_id and not args.lab:
        parser.error("--run-id requires --lab")
    try:
        if args.lab:
            from duel_replay import select_run
            folder, _ = select_run(args.lab.resolve(), args.run_id, watching=True)
        else:
            folder = args.directory.resolve()
        follow(folder, not args.no_browser, attach=bool(args.lab))
    except KeyboardInterrupt:
        pass
    except (ValueError, OSError, RuntimeError) as error:
        parser.exit(1, f"Spectator unavailable. {error}\n")


if __name__ == "__main__":
    main()
