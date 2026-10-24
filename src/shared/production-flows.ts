import { assert, STAGES, STAGE_LABELS, type Video, type Stage } from './domain';
export type ProductionMode = 'continuous' | 'storyboard' | 'cinematic';
export function getProductionFlow(video: Pick<Video, 'productionMode'>) {
  const mode = video.productionMode ?? 'storyboard';
  assert(mode === 'continuous' || mode === 'storyboard', 'NOT_SUPPORTED', '此制作方式尚未开放。');
  return mode === 'continuous'
    ? {
        mode,
        stages: ['brief', 'plan', 'export'] as readonly Stage[],
        labels: ['创意开发', '视频生成', '成片剪辑'],
      }
    : {
        mode,
        stages: STAGES.filter((s) => s !== 'review') as readonly Stage[],
        labels: STAGE_LABELS.filter((_, i) => STAGES[i] !== 'review'),
      };
}
