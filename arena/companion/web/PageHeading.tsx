import type {JSX} from 'solid-js';

export function PageHeading(props:{title:string;id?:string;children?:JSX.Element}){
  return <header class="page-heading bolted-panel"><h1 id={props.id}>{props.title}</h1>{props.children}</header>;
}
