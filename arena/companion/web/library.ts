export type MatchFiles={id:string;title:string;created:number;trace?:File;acmi?:File;logs?:File[];capture?:boolean};
const db=()=>new Promise<IDBDatabase>((resolve,reject)=>{const r=indexedDB.open('sea-power-companion',1);r.onupgradeneeded=()=>r.result.createObjectStore('matches',{keyPath:'id'});r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
async function request<T>(mode:IDBTransactionMode,run:(s:IDBObjectStore)=>IDBRequest<T>):Promise<T>{const d=await db();try{return await new Promise<T>((res,rej)=>{const tx=d.transaction('matches',mode),r=run(tx.objectStore('matches'));tx.oncomplete=()=>res(r.result);tx.onerror=()=>rej(tx.error);tx.onabort=()=>rej(tx.error);});}finally{d.close();}}
export const saveMatch=(m:MatchFiles)=>request('readwrite',s=>s.put(m));
export const deleteMatch=(id:string)=>request('readwrite',s=>s.delete(id));
export const listMatches=async()=>(await request<MatchFiles[]>('readonly',s=>s.getAll())).sort((a,b)=>b.created-a.created);
