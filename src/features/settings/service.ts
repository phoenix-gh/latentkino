import {generationDefaults,validateGenerationSettings} from './video-settings';
import { randomUUID } from 'node:crypto';
import type { StudioDb } from '../../storage/database';
import { assert,StudioError,type Provider,type ComfyService,type Settings,type HeaderConfig,type ModelRef,type Workflow } from '../../shared/domain';
import { buildHeaders } from './headers';
export interface SecretStore {set(key:string,value:string):void;get(key:string):string}
export const MASK='••••••••';
function checkUrl(raw:string){const url=new URL(raw);assert(['http:','https:'].includes(url.protocol)&&!url.username&&!url.password,'INVALID_URL','请输入有效的 HTTP(S) 接口地址。');return raw.replace(/\/+$/,'');}
export class SettingsService {
  constructor(private db:StudioDb,private mediaRoot:string,private secrets:SecretStore){}
  async fetchModels(input:{id?:string;baseUrl:string;apiKey?:string;headers:HeaderConfig[];clearKey?:boolean}):Promise<string[]>{
    const baseUrl=checkUrl(input.baseUrl);if(input.id)this.db.require<Provider>('provider',input.id);
    const key=input.clearKey?'':input.apiKey&&input.apiKey!==MASK?input.apiKey:input.id?this.secrets.get(`provider:${input.id}:key`):'';
    const headers=input.headers.map(h=>{if(h.value!==MASK)return h;assert(input.id,'SECRET_REQUIRED','请填写请求头密钥。');const value=this.secrets.get(`${input.id}:header:${h.name.toLowerCase()}`);assert(value,'SECRET_REQUIRED','请求头名称已改变，请重新填写对应的敏感值。');return {...h,value};});
    let response:Response;
    try{response=await fetch(baseUrl+'/models',{method:'GET',headers:buildHeaders(key?{Authorization:`Bearer ${key}`}:{},headers),signal:AbortSignal.timeout(30000),redirect:'error'});}catch{throw new StudioError('MODEL_LIST_FAILED','无法获取模型列表，请检查地址、网络和自定义请求头。');}
    assert(response.ok,'MODEL_LIST_FAILED',`获取模型列表失败（HTTP ${response.status}），请检查接口地址、认证及服务是否支持 /models。`);
    let body:any;try{body=await response.json();}catch{throw new StudioError('MODEL_LIST_FAILED','服务未返回有效的模型列表 JSON。');}
    assert(Array.isArray(body?.data),'MODEL_LIST_FAILED','服务返回的模型列表格式不受支持，应包含 data 数组。');
    return [...new Set<string>(body.data.filter((m:any)=>typeof m?.id==='string'&&m.id.trim()).map((m:any)=>m.id.trim()))].sort();
  }
  private storeSecret(key:string,value:string,clear=false){if(clear)this.secrets.set(key,'');else if(value&&value!==MASK)this.secrets.set(key,value);return this.secrets.get(key)?MASK:'';}
  private headerValues(prefix:string,headers:HeaderConfig[],resolve=false):HeaderConfig[]{
    return headers.map(h=>{const key=`${prefix}:header:${h.name.toLowerCase()}`,sensitive=h.sensitive??/authorization|token|secret|api.?key/i.test(h.name);
      return {...h,sensitive,value:sensitive?(resolve?this.secrets.get(key):this.storeSecret(key,h.value)):h.value};});
  }
  private validateHeaders(id:string,headers:HeaderConfig[]){buildHeaders({},headers.map(h=>{if(h.value!==MASK)return h;assert(h.sensitive!==false,'SECRET_REQUIRED','取消隐藏时请重新填写请求头值，避免保存密码占位符。');const value=this.secrets.get(`${id}:header:${h.name.toLowerCase()}`);assert(value,'SECRET_REQUIRED','请求头名称已改变，请重新填写对应的敏感值。');return {...h,value};}));}
  saveProvider(input:Partial<Provider>&Pick<Provider,'name'|'baseUrl'|'headers'|'models'|'enabled'> & {clearKey?:boolean}):Provider {
    assert(input.name.trim(),'INVALID_NAME');const id=input.id??randomUUID();this.validateHeaders(id,input.headers);
    assert(input.apiType===undefined||input.apiType==='chat-completions'||input.apiType==='responses','INVALID_API_TYPE','请选择有效的 LLM 接口类型。');
    const baseUrl=checkUrl(input.baseUrl);if(input.id)assert(this.db.require<Provider>('provider',id).revision===input.revision,'REVISION_CONFLICT','配置已更新，请重新打开后修改。');
    return this.db.transaction(()=>{const {clearKey,...fields}=input;const value={...fields,apiType:input.apiType??'chat-completions',id,baseUrl,apiKey:this.storeSecret(`provider:${id}:key`,input.apiKey??'',clearKey),headers:this.headerValues(id,input.headers)};return this.db.put('provider',id,value,input.id?input.revision:0).data as Provider;});
  }
  resolveProvider(id:string):Provider {const p=this.db.require<Provider>('provider',id);assert(p.enabled,'PROVIDER_DISABLED');return {...p,apiKey:this.secrets.get(`provider:${id}:key`),headers:this.headerValues(id,p.headers,true)};}
  resolveModel(projectRef?:ModelRef){
    const settings=this.list();let ref=projectRef??settings.defaultModelRef;
    if(!ref){const candidates=settings.providers.filter(p=>p.enabled).flatMap(p=>p.models.filter(m=>m.model.trim()).map(m=>({providerId:p.id,modelId:m.id})));assert(candidates.length,'MODEL_NOT_CONFIGURED','请在设置中添加并启用 LLM 提供商和模型。');assert(candidates.length===1,'MODEL_SELECTION_REQUIRED','系统已配置多个 LLM 模型，请在设置中指定默认模型，或在项目设置中选择模型。');ref=candidates[0];}
    const selected=settings.providers.find(p=>p.id===ref.providerId);assert(selected?.enabled&&selected.models.some(m=>m.id===ref.modelId&&m.model.trim()),'MODEL_UNAVAILABLE',projectRef?'项目指定的模型不可用，请在项目设置中重新选择 LLM。':'默认模型不可用，请在设置中重新指定默认模型。');
    const provider=this.resolveProvider(ref.providerId),model=provider.models.find(m=>m.id===ref.modelId)!;return {provider,model};
  }
  saveComfyService(input:Partial<ComfyService>&Pick<ComfyService,'name'|'baseUrl'|'headers'|'enabled'>):ComfyService {
    assert(input.name.trim(),'INVALID_NAME');const id=input.id??randomUUID();this.validateHeaders(id,input.headers);
    const baseUrl=checkUrl(input.baseUrl);if(input.id)assert(this.db.require<ComfyService>('comfy_service',id).revision===input.revision,'REVISION_CONFLICT','配置已更新，请重新打开后修改。');
    return this.db.transaction(()=>this.db.put('comfy_service',id,{...input,id,baseUrl,headers:this.headerValues(id,input.headers)},input.id?input.revision:0).data as ComfyService);
  }
  resolveComfy(id:string):ComfyService {const s=this.db.require<ComfyService>('comfy_service',id);assert(s.enabled,'SERVICE_DISABLED');return {...s,headers:this.headerValues(id,s.headers,true)};}
  setActiveComfyService(input:{serviceId?:string}){const serviceId=input.serviceId||undefined;if(serviceId)this.resolveComfy(serviceId);this.db.put('preference','active-comfy-service',{value:serviceId});return {serviceId};}
  generationServiceId(workflowServiceId:string){const selected=this.db.get<{value?:string}>('preference','active-comfy-service')?.data.value;if(selected){this.resolveComfy(selected);return selected;}return workflowServiceId;}
  setDefaultModel(ref:ModelRef){const p=this.db.require<Provider>('provider',ref.providerId);assert(p.models.some(m=>m.id===ref.modelId),'MODEL_NOT_FOUND');this.db.put('preference','default-model',{value:ref});return ref;}
  setGenerationDefaults(input:import('../../shared/domain').VideoGenerationSettings){const value=validateGenerationSettings(this.db,input);this.db.put('preference','generation-defaults',{value});return value;}
  setMediaRoot(root:string){this.mediaRoot=root;this.db.put('preference','media-root',{value:root});return root;}
  list():Settings{return {activeComfyServiceId:this.db.get<{value?:string}>('preference','active-comfy-service')?.data.value,generationDefaults:generationDefaults(this.db),providers:this.db.list('provider'),services:this.db.list('comfy_service'),workflows:this.db.list<Workflow>('workflow').filter(w=>w.enabled),removedWorkflows:this.db.list<Workflow>('workflow').filter(w=>!w.enabled),defaultModelRef:this.db.get<{value:ModelRef}>('preference','default-model')?.data.value,mediaRoot:this.db.get<{value:string}>('preference','media-root')?.data.value??this.mediaRoot};}
}
