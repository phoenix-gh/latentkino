import {assertMode} from '../../shared/generation-modes';
import {getProductionFlow,type ProductionMode} from '../../shared/production-flows';
import {invalidateDescendants} from '../continuous/dependencies';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { DEFAULT_SPEC,STAGES,assert,type Project,type Video,type Segment,type VideoSpec,type Workspace,type Shot } from '../../shared/domain';
import type { StudioDb } from '../../storage/database';
const specSchema=z.object({aspectRatio:z.string().regex(/^\d+:\d+$/),width:z.number().int().min(64).max(8192),height:z.number().int().min(64).max(8192),fps:z.number().min(1).max(120),targetSeconds:z.number().min(1).max(3600)});
export class ProjectService {
  constructor(private db:StudioDb){}
  create(input:{name:string;style?:string;defaultSpec?:VideoSpec}):Project {
    assert(input.name.trim(),'INVALID_NAME','请输入项目名称。');
    const p={name:input.name.trim(),description:'',style:input.style??'',defaultSpec:input.defaultSpec??DEFAULT_SPEC,ratioLocked:false};
    return this.db.put('project',randomUUID(),p).data as Project;
  }
  list(){return this.db.list<Project>('project');}
  save(input:Project):Project {
    assert(input.name.trim(),'INVALID_NAME','请输入项目名称。');specSchema.parse(input.defaultSpec);
    return this.db.transaction(()=>{
      const old=this.db.require<Project>('project',input.id);
      const {mode:_legacyMode,...value}=input;const saved=this.db.put('project',input.id,value,input.revision).data;
      if(input.ratioLocked&&(!old.ratioLocked||old.defaultSpec.aspectRatio!==input.defaultSpec.aspectRatio)){
        for(const v of this.listVideos(input.id))this.db.put('video',v.id,{...v,spec:{...v.spec,aspectRatio:input.defaultSpec.aspectRatio,width:input.defaultSpec.width,height:input.defaultSpec.height},stageStates:this.invalidate(v.stageStates,'brief')},v.revision);
      }
      return saved;
    });
  }
  createVideo(input:{projectId:string;title:string;brief?:string;spec?:VideoSpec;productionMode?:ProductionMode}):Video {
    const p=this.db.require<Project>('project',input.projectId);assert(input.title.trim(),'INVALID_NAME','请输入视频名称。');
    return this.db.transaction(()=>{
      getProductionFlow({productionMode:input.productionMode});
      const v=this.db.put('video',randomUUID(),{projectId:p.id,title:input.title.trim(),brief:input.brief??'',spec:p.ratioLocked?p.defaultSpec:input.spec??p.defaultSpec,stageStates:{brief:'editing'},productionMode:input.productionMode??'storyboard',...(input.productionMode==='continuous'?{continuous:{firstMode:'T2VA',motionIntent:''}}:{})},0,p.id).data as Video;
      const shot=this.newShot(v.id,0,input.brief??'');
      this.newSegment(v.id,0,'镜头 01',input.productionMode==='continuous'?5:v.spec.targetSeconds,'',shot.id);
      return v;
    });
  }
  listVideos(projectId:string){return this.db.list<Video>('video',projectId);}
  saveVideo(input:Video):Video {
    const old=this.db.require<Video>('video',input.id),p=this.db.require<Project>('project',old.projectId);assert(input.projectId===old.projectId,'PROJECT_MISMATCH');
    assert((input.productionMode??'storyboard')===(old.productionMode??'storyboard'),'MODE_IMMUTABLE','已有视频不能直接切换制作方式。');
    if(old.productionMode==='continuous')assert(input.brief===old.brief&&JSON.stringify(input.continuous)===JSON.stringify(old.continuous),'CONTINUOUS_OPERATION_REQUIRED','请通过持续镜头的创意与画面步骤保存创意和起始图。');
    specSchema.parse(input.spec);assert(input.title.trim(),'INVALID_NAME');
    if(p.ratioLocked)assert(input.spec.aspectRatio===p.defaultSpec.aspectRatio,'RATIO_LOCKED','项目已锁定画幅比例，请到项目设置调整。');
    const [rw,rh]=input.spec.aspectRatio.split(':').map(Number);
    assert(Math.abs(input.spec.width/input.spec.height-rw/rh)<.02,'INVALID_SPEC','尺寸与选择的画幅比例不一致。');
    const changed=old.brief!==input.brief||JSON.stringify(old.spec)!==JSON.stringify(input.spec);
    return this.db.put('video',input.id,{...input,stageStates:changed?this.invalidate(old.stageStates,'brief'):old.stageStates},input.revision).data;
  }
  invalidate(states:Video['stageStates'],stage:typeof STAGES[number]) {
    const result={...states};const index=STAGES.indexOf(stage);
    for(let i=index;i<STAGES.length;i++)if(result[STAGES[i]])result[STAGES[i]]='needs_update';
    return result;
  }
  newShot(videoId:string,order:number,description=''):Shot {this.db.require('video',videoId);return this.db.put('shot',randomUUID(),{videoId,order,description,motionIntent:''},0,videoId).data;}
  newSegment(videoId:string,order:number,title:string,seconds:number,description='',shotId?:string):Segment {
    if(shotId)assert(this.db.require<Shot>('shot',shotId).videoId===videoId,'VIDEO_MISMATCH');
    return this.db.put('segment',randomUUID(),{videoId,shotId:shotId??randomUUID(),order,title,description,plannedSeconds:seconds,active:true,prompts:{zh:'',en:'',submitLanguage:'en',syncState:'synced'},references:[]},0,videoId).data as Segment;
  }
  saveSegment(input:Segment):Segment {
    const old=this.db.require<Segment>('segment',input.id);assert(old.videoId===input.videoId,'VIDEO_MISMATCH');
    const video=this.db.require<Video>('video',input.videoId);
    for(const ref of input.references){const asset=this.db.require<any>('asset_version',ref.assetVersionId);assert(asset.projectId===video.projectId,'PROJECT_MISMATCH','只能引用当前项目的素材。');}
    if(input.generationMode!==undefined)assertMode(input.generationMode);
    assert(Number.isFinite(input.plannedSeconds)&&input.plannedSeconds>0,'INVALID_DURATION','段落时长必须是大于 0 的秒数。');
    const modeChanged=(old.generationMode??'T2VA')!==(input.generationMode??old.generationMode??'T2VA');
    const changed=old.plannedSeconds!==input.plannedSeconds||modeChanged||old.description!==input.description||JSON.stringify(old.prompts)!==JSON.stringify(input.prompts)||JSON.stringify(old.references)!==JSON.stringify(input.references);
    const prompts={...input.prompts};if(modeChanged)prompts.syncState='outdated';if(old.prompts.zh!==prompts.zh||old.prompts.en!==prompts.en)prompts.syncState='outdated';
    const saved={...old,plannedSeconds:input.plannedSeconds,generationMode:input.generationMode??old.generationMode,promptsForMode:input.promptsForMode??old.promptsForMode??((old.prompts.zh||old.prompts.en)?old.generationMode??'T2VA':undefined),title:input.title,description:input.description,prompts,references:input.references,confirmedRevision:changed?undefined:(old.confirmedRevision===old.revision?old.revision+1:old.confirmedRevision)};
    return this.db.transaction(()=>{if(changed&&video.productionMode==='continuous'&&old.adoptedResultId)saved.continuityState='needs_review';const segment=this.db.put('segment',input.id,saved,input.revision).data;if(changed){if(video.productionMode==='continuous')invalidateDescendants(this.db,video.id,input.id);else this.db.put('video',video.id,{...video,stageStates:this.invalidate(video.stageStates,'plan')},video.revision);}return segment;});
  }
  workspace(videoId:string):Workspace {
    const video=this.db.require<Video>('video',videoId),project=this.db.require<Project>('project',video.projectId);
    const activeSegments=this.db.list<Segment>('segment',videoId).filter(s=>s.active).sort((a,b)=>a.order-b.order);
    const currentRanges=activeSegments.filter(s=>s.adoptedSelection).map(s=>({segmentId:s.id,...s.adoptedSelection!}));
    const compositions=this.db.list<import('../../shared/domain').Composition>('composition',videoId).map(c=>video.productionMode==='continuous'&&c.items?{...c,outdated:activeSegments.some(s=>s.adoptedResultId&&s.continuityState!=='confirmed')||JSON.stringify(c.items.map(i=>({segmentId:i.segmentId,resultId:i.resultId,inUs:i.inUs,outUs:i.outUs})))!==JSON.stringify(currentRanges)||!!c.specSnapshot&&JSON.stringify(c.specSnapshot)!==JSON.stringify(video.spec)}:c);
    return {project,video,seams:this.db.list('seam',videoId),shots:this.db.list<Shot>('shot',videoId),segments:this.db.list<Segment>('segment',videoId).filter(s=>s.active).sort((a,b)=>a.order-b.order),assets:this.db.list('asset',project.id),assetVersions:this.db.list<any>('asset_version').filter(a=>a.projectId===project.id),results:this.db.list<any>('result').filter(r=>r.videoId===videoId),stages:this.db.list('stage',videoId),jobs:this.db.list<any>('job').filter(j=>j.videoId===videoId||j.projectId===project.id&&j.assetId),compositions};
  }
}
