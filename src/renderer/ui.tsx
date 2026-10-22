import React,{useEffect,useRef,useState} from 'react';
import { X,Image as ImageIcon,LoaderCircle,Copy,Film } from 'lucide-react';
import type { Result } from '../shared/domain';
export async function unwrap<T>(value:Promise<Result<T>>):Promise<T>{const result=await value;if(!result.ok)throw new Error(result.error.message);return result.value;}
export const mediaUrl=(id:string)=>`studio-media://media/${id}`;
export function Button({children,primary=false,small=false,loading=false,disabled,onClick,...props}:React.ButtonHTMLAttributes<HTMLButtonElement>&{primary?:boolean;small?:boolean;loading?:boolean}){
 const [pending,setPending]=useState(false),inFlight=useRef(false),waiting=loading||pending;
 const click=async(event:React.MouseEvent<HTMLButtonElement>)=>{if(inFlight.current||disabled||loading)return;inFlight.current=true;try{const result:unknown=onClick?.(event);if(result&&typeof (result as PromiseLike<unknown>).then==='function'){setPending(true);await result;}}finally{inFlight.current=false;setPending(false);}};
 return <button type="button" {...props} disabled={disabled||waiting} onClick={click} aria-busy={waiting||undefined} data-loading={waiting?'true':undefined} className={`button ${primary?'primary':''} ${small?'small':''} ${props.className??''}`}>{waiting&&<LoaderCircle size={16} className="button-spinner spin" aria-hidden="true"/>}{children}</button>;
}
export function Field({label,children,hint}:React.PropsWithChildren<{label:string;hint?:string}>){return <label className="field"><span>{label}</span>{children}{hint&&<small>{hint}</small>}</label>;}
export function Modal({title,onClose,children,wide=false,drawer=false}:React.PropsWithChildren<{title:string;onClose:()=>void;wide?:boolean;drawer?:boolean}>){
 const ref=useRef<HTMLDivElement>(null),closeRef=useRef(onClose);closeRef.current=onClose;
 useEffect(()=>{const before=document.activeElement as HTMLElement|null;ref.current?.focus();const key=(e:KeyboardEvent)=>{if(e.key==='Escape')closeRef.current();if(e.key==='Tab'){const list=Array.from(ref.current?.querySelectorAll<HTMLElement>('button,input,select,textarea,[tabindex="0"]')??[]).filter(el=>!el.hasAttribute('disabled'));const first=list[0],last=list.at(-1);if(e.shiftKey&&document.activeElement===first){e.preventDefault();last?.focus();}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first?.focus();}}};document.addEventListener('keydown',key);return()=>{document.removeEventListener('keydown',key);before?.focus();};},[]);
 return <div className={'modal-backdrop '+(drawer?'drawer-backdrop':'')}><div ref={ref} tabIndex={-1} className={`modal ${wide?'wide':''} ${drawer?'drawer':''}`} role="dialog" aria-modal="true" aria-label={title}><div className="modal-title"><h2>{title}</h2><button className="icon-button" aria-label={title==='生成历史'?'关闭历史':`关闭${title}`} onClick={onClose}><X size={19}/></button></div><div className="modal-body">{children}</div></div></div>;
}
export function Empty({title,description,children}:React.PropsWithChildren<{title:string;description?:string}>){return <div className="empty"><div className="empty-mark"><Film size={34}/></div><h2>{title}</h2>{description&&<p>{description}</p>}{children}</div>;}
export function MediaImage({fileId,className='',alt='参考素材'}:{fileId?:string;className?:string;alt?:string}){return fileId?<img className={'media-image '+className} src={mediaUrl(fileId)} alt={alt}/>:<div className={'media-placeholder '+className}><ImageIcon size={25}/></div>;}
export function Busy(){return <span className="busy"><LoaderCircle size={16} className="spin"/>处理中</span>;}
export const STATUS:Record<string,string>={created:'待提交',uploading:'上传素材',submitting:'提交中',queued:'排队中',running:'生成中',downloading:'下载结果',succeeded:'成功',failed:'失败',unknown:'待核实',interrupted:'已中断',editing:'编辑中',pending_confirmation:'待确认',confirmed:'已确认',needs_update:'需要更新'};
export function Status({value}:{value:string}){return <span className={`badge ${['succeeded','confirmed'].includes(value)?'success':['failed','unknown','needs_update'].includes(value)?'warning':''}`}>{STATUS[value]??value}</span>;}
export async function copyText(text:string){await navigator.clipboard.writeText(text);}
export function CopyButton({text}:{text:string}){return <button className="text-button" onClick={()=>void copyText(text)}><Copy size={16}/>复制</button>;}
export interface ViewProps {busy:boolean;run:(action:()=>Promise<unknown>)=>Promise<void>;refresh:()=>Promise<void>}
