import type {Plot} from '../shared/replay.ts';

// Screen-space only: label aggregation never changes a track or its map geometry.
export type Box={left:number;top:number;right:number;bottom:number};
export type LabelPoint={id:string;text:string;family:string;x:number;y:number;rx:number;ry:number;priority:number;unitType?:string;air?:boolean;stem?:string};
type Caption={text:string;dx:number;dy:number;slot:number};
type Group={anchor:LabelPoint;text:string;count:number};
const radius=32,cell=32;

export function trackLabelMeta(p:Pick<Plot,'kind'|'domain'|'details'>):Pick<LabelPoint,'air'|'unitType'>{
  if(p.kind==='Contact'||p.kind==='Destroyed'||(p.domain!=='aircraft'&&p.domain!=='helicopter'))return {};
  const unitType=p.details?.classLabel?.trim()||undefined;
  return unitType?{air:true,unitType}:{air:true};
}

function memberStem(text:string,unitType?:string){
  // Strip a non-callsign flight member number (e.g. "FRS.1 809 NAS-1", "MiG-25P-1"),
  // never a bare aircraft model designation (e.g. "Yak-38", "P-42", "PS-1").
  const match=text.match(/^(.+)-\d+$/);
  if(!match)return;
  const prefix=match[1];
  if(unitType&&text.toLowerCase()===unitType.toLowerCase())return;
  if(unitType&&prefix.toLowerCase()===unitType.toLowerCase())return prefix;
  if(/[\s.-]/.test(prefix))return prefix;
}

function startsWithType(text:string,prefix:string){
  return text===prefix||text.startsWith(`${prefix} `)||text.startsWith(`${prefix}-`)||text.startsWith(`${prefix}/`)||text.startsWith(`${prefix})`)||
    (/\d/.test(prefix)&&text.startsWith(prefix)&&/^[\p{L}\p{N}]+(?:[\s/)-]|$)/u.test(text.slice(prefix.length)));
}

function matchesType(text:string,type:string,designation?:string){
  return startsWithType(text,type)||(designation!==undefined&&startsWithType(text,designation));
}

function hasTypeLabel(text:string,unitType:string){
  const lower=text.toLowerCase(),type=unitType.toLowerCase();
  const first=type.split(/\s+/,1)[0];
  const designation=first!==type&&/\d/.test(first)?first:undefined;
  if(matchesType(lower,type,designation))return true;
  const paren=lower.indexOf('(');
  return paren>=0&&matchesType(lower.slice(paren+1),type,designation);
}

export function groupStem(p:Pick<LabelPoint,'id'|'text'|'unitType'|'air'>){
  const unitType=p.unitType?.trim();
  // Exact aircraft model designations (e.g. "Mirage 2000-5", "Boeing 747-200") keep their full type name.
  if(unitType&&p.text.toLowerCase()===unitType.toLowerCase())return unitType;
  // Strip a flight *member* number, not a hull, model or flight number (e.g. FF-1074, Gunfighter 2).
  const callsignFlight=p.text.match(/^(.+\s+\d+)[-./ ]\d+$/)?.[1];
  if(callsignFlight)return callsignFlight;
  if(unitType){
    // Flights without a radio callsign (opponent, pre-placed, bort-numbered, or unnamed aircraft) group by unit type.
    if(p.text===p.id||/^\d+$/.test(p.text)||hasTypeLabel(p.text,unitType))return unitType;
  }
  const member=p.air||unitType?memberStem(p.text,unitType):undefined;
  return member??p.text;
}

function groups(points:LabelPoint[],selected:string){
  const result:Group[]=[],buckets=new Map<string,Group[]>();
  for(const p of points){
    if(!p.text)continue;
    const stem=p.stem??groupStem(p);
    const gx=Math.floor(p.x/radius),gy=Math.floor(p.y/radius),key=`${p.family}\t${stem.toLowerCase()}\t`;
    let nearest:Group|undefined,best=radius*radius;
    if(p.id!==selected){
      for(let x=gx-1;x<=gx+1;x++)for(let y=gy-1;y<=gy+1;y++){
        for(const g of buckets.get(`${key}${x},${y}`)??[]){
          const d=(p.x-g.anchor.x)**2+(p.y-g.anchor.y)**2;
          if(d<=best){nearest=g;best=d;}
        }
      }
    }
    if(nearest){nearest.count++;if(p.text!==nearest.text||(p.unitType&&stem===p.unitType))nearest.text=stem;continue;}
    const g={anchor:p,text:p.text,count:1};result.push(g);
    if(p.id!==selected){const k=`${key}${gx},${gy}`,list=buckets.get(k);if(list)list.push(g);else buckets.set(k,[g]);}
  }
  return result;
}

/** The grid only finds nearby boxes: sharing a cell is not itself a collision.
 * Exact bounds and symbol-relative slots stay the same under a common translation. */
export function layoutTrackLabels(points:LabelPoint[],width:number,height:number,lineHeight:number,
  measure:(text:string)=>number,selected='',obstacles:Box[]=[],previous?:ReadonlyMap<string,Caption>){
  const labels=new Map<string,Caption>();if(!width||!height)return labels;
  const cols=Math.ceil(width/cell),rows=Math.ceil(height/cell),occupied:Box[][]=[];
  function visit(box:Box,write:boolean){
    const left=Math.max(0,Math.floor(box.left/cell)),right=Math.min(cols,Math.ceil(box.right/cell));
    const top=Math.max(0,Math.floor(box.top/cell)),bottom=Math.min(rows,Math.ceil(box.bottom/cell));
    if(left>=right||top>=bottom)return true;
    for(let y=top;y<bottom;y++)for(let x=left;x<right;x++){
      const i=y*cols+x;
      if(write)(occupied[i]??=[]).push(box);
      else if(occupied[i]?.some(b=>b.left<box.right&&box.left<b.right&&b.top<box.bottom&&box.top<b.bottom))return false;
    }
    return true;
  }
  const visible=points.filter(p=>p.x>=0&&p.y>=0&&p.x<width&&p.y<height);
  for(const b of obstacles)visit(b,true);
  for(const p of visible)visit({left:p.x-p.rx,top:p.y-p.ry,right:p.x+p.rx,bottom:p.y+p.ry},true);
  visible.sort((a,b)=>Number(b.id===selected)-Number(a.id===selected)||b.priority-a.priority||(a.id<b.id?-1:a.id>b.id?1:0));
  const pending:(()=>void)[]=[];
  for(const {anchor:p,text,count} of groups(visible,selected)){
    const caption=count>1?`${text} (${count})`:text,w=Math.ceil(measure(caption))+1,h=lineHeight;
    const right=p.rx+5,left=-right-w,above=-p.ry-5-h,below=p.ry+5;
    const offsets=[[right,-h/2],[left,-h/2],[-w/2,above],[-w/2,below],[right,above],[left,above],[right,below],[left,below]];
    const place=(slot:number)=>{
      const [dx,dy]=offsets[slot],x=p.x+dx,y=p.y+dy,box={left:x-2,top:y-2,right:x+w+2,bottom:y+h+2};
      if(box.left<0||box.top<0||box.right>width||box.bottom>height||!visit(box,false))return false;
      visit(box,true);labels.set(p.id,{text:caption,dx,dy,slot});return true;
    };
    const prior=previous?.get(p.id);if(prior&&place(prior.slot))continue;
    const choose=()=>{for(let i=0;i<offsets.length;i++)if(place(i))break;};
    // The selection has first choice. Otherwise keep valid captions before finding
    // room for newcomers or for captions displaced by a viewport edge or control.
    if(p.id===selected)choose();else pending.push(choose);
  }
  for(const choose of pending)choose();
  return labels;
}
