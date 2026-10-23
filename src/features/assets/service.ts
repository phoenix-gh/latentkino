import { randomUUID } from 'node:crypto';
import {join} from 'node:path';
import {unlink} from 'node:fs/promises';
import {probeMedia,resolveToolPath,runMediaTool} from '../media/process';
import type { StudioDb } from '../../storage/database';
import { MediaStore } from '../../storage/media-store';
import { assert,type Asset,type AssetVersion,type Segment,type Video,type GenerationResult,type Job,type MediaFile } from '../../shared/domain';
export class AssetService {
  media:MediaStore;
  private tailFrames=new Map<string,Promise<{asset:Asset;version:AssetVersion}>>();
  constructor(private db:StudioDb,mediaRoot:string){this.media=new MediaStore(db,mediaRoot);}
  create(input:Pick<Asset,'projectId'|'type'|'name'|'description'> & {prompt?:string;videoId?:string;sourceAssetVersionId?:string;adoptedVersionId?:string}):Asset {
    this.db.require('project',input.projectId);if(input.videoId)assert(this.db.require<Video>('video',input.videoId).projectId===input.projectId,'PROJECT_MISMATCH');if(input.sourceAssetVersionId){const version=this.db.require<AssetVersion>('asset_version',input.sourceAssetVersionId),source=this.db.require<Asset>('asset',version.assetId);assert(version.projectId===input.projectId&&(!source.videoId||source.videoId===input.videoId),'PROJECT_MISMATCH');}if(input.adoptedVersionId)assert(input.adoptedVersionId===input.sourceAssetVersionId,'INVALID_SOURCE','复用图片请选择确定的来源版本。');assert(input.name.trim(),'INVALID_NAME','请输入素材名称。');
    return this.db.put('asset',randomUUID(),{...input,prompt:input.prompt??''},0,input.projectId).data;
  }
  save(input:Asset):Asset {const old=this.db.require<Asset>('asset',input.id);assert(old.projectId===input.projectId&&old.videoId===input.videoId&&old.sourceAssetVersionId===input.sourceAssetVersionId,'PROJECT_MISMATCH');if(input.adoptedVersionId){const v=this.db.require<AssetVersion>('asset_version',input.adoptedVersionId);assert(v.projectId===old.projectId&&(v.assetId===old.id||v.id===old.sourceAssetVersionId),'INVALID_SOURCE','图片不属于当前素材。');}return this.db.put('asset',input.id,input,input.revision).data;}
  async addVersion(assetId:string,source:string,sourceJobId?:string):Promise<AssetVersion>{
    const asset=this.db.require<Asset>('asset',assetId),file=await this.media.importFile(source);
    assert(file.mime.startsWith('image/'),'INVALID_MEDIA','参考素材必须是图片。');
    return this.addFileVersion(assetId,file.id,sourceJobId);
  }
  addFileVersion(assetId:string,fileId:string,sourceJobId?:string):AssetVersion {
    const a=this.db.require<Asset>('asset',assetId);return this.db.put('asset_version',randomUUID(),{assetId,projectId:a.projectId,fileId,sourceJobId},0,assetId).data;
  }
  share(input:{assetId:string}):Asset {return this.db.transaction(()=>{
    const source=this.db.require<Asset>('asset',input.assetId);assert(source.videoId&&source.type!=='frame','INVALID_SOURCE','请选择本集的角色、场景或道具。');
    const copy=this.create({projectId:source.projectId,type:source.type,name:source.name,description:source.description,prompt:source.prompt});
    const versions=this.db.list<AssetVersion>('asset_version',source.id);if(source.sourceAssetVersionId){const v=this.db.require<AssetVersion>('asset_version',source.sourceAssetVersionId);if(!versions.some(x=>x.id===v.id))versions.push(v);}
    let adoptedVersionId:string|undefined;for(const v of versions){const added=this.addFileVersion(copy.id,v.fileId);if(v.id===source.adoptedVersionId)adoptedVersionId=added.id;}
    return adoptedVersionId?this.save({...copy,adoptedVersionId}):copy;
  });}
  list(projectId:string){const assets=this.db.list<Asset>('asset',projectId).filter(a=>a.type!=='frame'&&!a.videoId),sharedIds=new Set(assets.map(a=>a.id));return {assets,versions:this.db.list<AssetVersion>('asset_version').filter(v=>v.projectId===projectId&&sharedIds.has(v.assetId))};}
  private previousResult(input:{videoId:string;segmentId:string;sourceResultId:string}){
    const video=this.db.require<Video>('video',input.videoId),segments=this.db.list<Segment>('segment',video.id).filter(s=>s.active).sort((a,b)=>a.order-b.order),index=segments.findIndex(s=>s.id===input.segmentId);
    assert(index>0,'PREVIOUS_SEGMENT_REQUIRED','当前段没有上一段可用。');
    const previous=segments[index-1];assert(previous.adoptedResultId&&previous.adoptedResultId===input.sourceResultId,'SOURCE_RESULT_CHANGED','请先为上一段采用生成结果；若结果已变化，请重新打开素材选择。');
    const result=this.db.require<GenerationResult>('result',input.sourceResultId),job=this.db.require<Job>('job',result.jobId),file=this.db.require<MediaFile>('file',result.fileId);
    assert(result.videoId===video.id&&result.segmentId===previous.id&&result.projectId===video.projectId&&job.status==='succeeded'&&file.mime.startsWith('video/'),'INVALID_MEDIA','上一段需要已成功生成并采用的视频。');
    return {video,previous,result};
  }
  async previousTailFrame(input:{videoId:string;segmentId:string;sourceResultId:string}){
    const source=this.previousResult(input),key=source.result.id;
    let task=this.tailFrames.get(key);
    if(!task){task=this.extractTailFrame(source).finally(()=>this.tailFrames.delete(key));this.tailFrames.set(key,task);}
    const value=await task;this.previousResult(input);return value;
  }
  private async extractTailFrame({video,previous,result}:{video:Video;previous:Segment;result:GenerationResult}){
    const cached=this.db.get<{assetId:string;versionId:string}>('tail_frame_asset',`tail-frame-${result.id}`)?.data;
    if(cached){try{const asset=this.db.require<Asset>('asset',cached.assetId),version=this.db.require<AssetVersion>('asset_version',cached.versionId);this.media.resolve(version.fileId);return {asset,version};}catch{}}
    const source=this.media.resolve(result.fileId),info=await probeMedia(source),path=join(this.media.root,randomUUID()+'.png');
    try{
      await runMediaTool(resolveToolPath('ffmpeg'),['-y','-ss',String(Math.max(0,info.durationSeconds-Math.max(1,2/(info.fps||24)))),'-i',source,'-map','0:v:0','-an','-fps_mode','passthrough','-update','1',path]);
      const file=await this.media.register(path);
      return this.db.transaction(()=>{
        const asset=cached?this.db.get<Asset>('asset',cached.assetId)?.data:undefined;
        const savedAsset=asset??this.create({projectId:video.projectId,type:'frame',name:`${previous.title} · 尾帧`,description:`从上一段已采用的视频提取的最后一帧，可作为下一段首帧。`,prompt:''});
        const version=this.db.put('asset_version',randomUUID(),{assetId:savedAsset.id,projectId:video.projectId,fileId:file.id,sourceJobId:result.jobId,sourceResultId:result.id,sourceFrame:'last'},0,savedAsset.id).data as AssetVersion;
        this.db.put('tail_frame_asset',`tail-frame-${result.id}`,{assetId:savedAsset.id,versionId:version.id});return {asset:savedAsset,version};
      });
    }catch(error){await unlink(path).catch(()=>{});throw error;}
  }
}
