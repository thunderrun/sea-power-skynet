export class CommanderRequestError extends Error{
  readonly status:number;
  constructor(status:number,message:string){super(message);this.status=status;}
}
export async function commanderRequest<T>(path:'commanders'|'providers',input?:unknown):Promise<T>{
  const response=await fetch(`/api/${path}`,input===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input)});
  if(!response.ok)throw new CommanderRequestError(response.status,response.status===409?await response.text():'Could not complete the companion request.');
  return response.json();
}
