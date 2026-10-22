import type { StudioDb } from '../../storage/database';import type { ProjectService } from '../projects/service';
import type {ContinuousService} from '../continuous/service';
import { assert,type Job,type GenerationResult,type Video,type Segment } from '../../shared/domain';
export class HistoryService {
  constructor(private db:StudioDb,private projects:ProjectService,private continuous?:ContinuousService){}
  list(input:{videoId:string;segmentId?:string;scope?:'segment'|'video'|'composition';offset?:number}){
    this.db.require('video',input.videoId);const jobs=this.db.list<Job>('job').filter(j=>j.videoId===input.videoId&&(!input.segmentId||j.segmentId===input.segmentId)).reverse();return {items:jobs.slice(input.offset??0,(input.offset??0)+30).map(j=>({...j,results:this.db.list<GenerationResult>('result',j.id)})),total:jobs.length,compositions:this.db.list('composition',input.videoId).reverse()};
  }
  adopt(input:{videoId:string;segmentId:string;resultId:string}){
    const video=this.db.require<Video>('video',input.videoId);if(video.productionMode==='continuous'){assert(this.continuous,'INVALID_MODE');const s=this.db.require<Segment>('segment',input.segmentId);return this.continuous.adoptCandidate({...input,expectedRevision:s.revision});}
    const r=this.db.require<GenerationResult>('result',input.resultId),s=this.db.require<Segment>('segment',input.segmentId),v=this.db.require<Video>('video',input.videoId),j=this.db.require<Job>('job',r.jobId);
    assert(r.videoId===v.id&&s.videoId===v.id&&r.segmentId===s.id,'VIDEO_MISMATCH','结果不属于当前视频段落。');assert(j.snapshot.videoSpec.aspectRatio===v.spec.aspectRatio,'SPEC_MISMATCH','历史结果与当前视频画幅不同，请重新生成或调整视频规格。');
    assert(j.status==='succeeded','JOB_INCOMPLETE','任务尚未全部完成，请等待成功后采用结果。');
    return this.db.transaction(()=>{const segment=this.db.put('segment',s.id,{...s,adoptedResultId:r.id,confirmedRevision:s.confirmedRevision===s.revision?s.revision+1:s.confirmedRevision},s.revision).data;if(s.adoptedResultId!==r.id)this.db.put('video',v.id,{...v,stageStates:this.projects.invalidate(v.stageStates,'review')},v.revision);return segment;});
  }
  restore(input:{videoId:string;resultId:string}){
    const r=this.db.require<GenerationResult>('result',input.resultId);assert(r.videoId===input.videoId&&r.segmentId,'VIDEO_MISMATCH');const s=this.db.require<Segment>('segment',r.segmentId),j=this.db.require<Job>('job',r.jobId);
    return this.projects.saveSegment({...s,generationMode:j.snapshot.mode??s.generationMode,promptsForMode:j.snapshot.mode,description:j.snapshot.description,prompts:j.snapshot.prompts,references:j.snapshot.references});
  }
}
