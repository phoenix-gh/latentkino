import {mkdirSync,writeFileSync,renameSync,readFileSync,readdirSync,existsSync} from 'node:fs';import {join} from 'node:path';import {randomUUID} from 'node:crypto';import {assert} from '../../shared/domain';import type {LlmLogEntry,LlmLogSummary} from '../../shared/llm-log';
export class LlmLogStore {
 private summaries=new Map<string,LlmLogSummary>();private fallback=new Map<string,LlmLogEntry>();private warning:string|undefined;
 constructor(private root:string,private notify:()=>void=()=>{}){try{mkdirSync(root,{recursive:true});}catch{this.warn();}for(const name of this.files()){try{const id=name.slice(0,-5),summary=this.readSummary(id);if(summary.status==='pending'){const entry=this.get(id);if(entry.status==='pending')this.finish(id,{status:'interrupted',error:'应用退出时请求尚未完成，未自动重试。'});else this.writeSummary(entry);}}catch{/* Keep unreadable files untouched. */}}}
 private warn(){this.warning='日志暂时无法完整写入磁盘，新增记录将保留在本次运行内存中。关闭应用前可复制所需日志。';}
 private files(){try{return readdirSync(this.root).filter(name=>/^[0-9a-f-]{36}\.json$/.test(name));}catch{this.warn();return [];}}
 private path(id:string){assert(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id),'INVALID_LOG');return join(this.root,id+'.json');}
 private summary(entry:LlmLogEntry):LlmLogSummary{const {request,response,...summary}=entry;return summary;}
 private writeSummary(entry:LlmLogEntry){const summary=this.summary(entry),path=this.path(entry.id)+'.summary.json';this.summaries.set(entry.id,summary);writeFileSync(path+'.tmp',JSON.stringify(summary),'utf8');renameSync(path+'.tmp',path);}
 private readSummary(id:string):LlmLogSummary{
  const memory=this.fallback.get(id);if(memory)return this.summary(memory);const cached=this.summaries.get(id);if(cached)return cached;
  try{const summary=JSON.parse(readFileSync(this.path(id)+'.summary.json','utf8')) as LlmLogSummary;assert(summary.id===id&&typeof summary.startedAt==='string'&&['pending','succeeded','failed','interrupted'].includes(summary.status),'INVALID_LOG');this.summaries.set(id,summary);return summary;}catch{}
  const entry=this.get(id),summary=this.summary(entry);this.summaries.set(id,summary);try{this.writeSummary(entry);}catch{this.warn();}return summary;
 }
 private write(entry:LlmLogEntry){const path=this.path(entry.id);if(entry.status==='pending')this.fallback.set(entry.id,entry);try{writeFileSync(path+'.tmp',JSON.stringify(entry),'utf8');renameSync(path+'.tmp',path);this.writeSummary(entry);if(entry.status!=='pending')this.fallback.delete(entry.id);}catch{this.warn();this.fallback.set(entry.id,entry);}this.notify();}
 start(input:Omit<LlmLogEntry,'id'|'startedAt'|'status'>){const entry:LlmLogEntry={...input,id:randomUUID(),startedAt:new Date().toISOString(),status:'pending'};this.write(entry);return entry.id;}
 finish(id:string,patch:Partial<LlmLogEntry>){const entry=this.get(id);this.write({...entry,...patch,id,finishedAt:new Date().toISOString(),durationMs:Date.now()-Date.parse(entry.startedAt)});}
 get(id:string):LlmLogEntry{const path=this.path(id);if(this.fallback.has(id))return this.fallback.get(id)!;assert(existsSync(path),'NOT_FOUND','日志不存在。');return JSON.parse(readFileSync(path,'utf8'));}
 list(input:{offset?:number}={}){const offset=input.offset??0;assert(Number.isInteger(offset)&&offset>=0,'INVALID_OFFSET');const entries=[...new Set([...this.files().map(name=>name.slice(0,-5)),...this.fallback.keys()])].flatMap(id=>{try{return [this.readSummary(id)];}catch{return [];}}).sort((a,b)=>b.startedAt.localeCompare(a.startedAt)||b.id.localeCompare(a.id));return {items:entries.slice(offset,offset+30),total:entries.length,warning:this.warning};}
}
