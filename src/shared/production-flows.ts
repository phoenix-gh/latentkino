import {assert,STAGES,STAGE_LABELS,type Video,type Stage} from './domain';
export type ProductionMode='continuous'|'storyboard'|'cinematic';
export function getProductionFlow(video:Pick<Video,'productionMode'>){
 const mode=video.productionMode??'storyboard';
 assert(mode==='continuous'||mode==='storyboard','NOT_SUPPORTED','此制作方式尚未开放。');
 return mode==='continuous'?{mode,stages:['brief','plan','export'] as readonly Stage[],labels:['创意与画面','生成与续接','成片导出']}:{mode,stages:STAGES as readonly Stage[],labels:STAGE_LABELS};
}
