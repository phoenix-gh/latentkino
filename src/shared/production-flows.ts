import { assert, STAGES, STAGE_LABELS, type Video, type Stage } from './domain';
export type ProductionMode = 'continuous' | 'storyboard' | 'cinematic';
// 分镜制作把创意（brief）与故事脚本（script）放在同一页面编辑，步骤栏不再单列创意；
// 两个阶段的数据与确认状态仍分别保存，下游失效规则不变。
const STORYBOARD_HIDDEN_STAGES: readonly Stage[] = ['brief', 'review'];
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
        stages: STAGES.filter((s) => !STORYBOARD_HIDDEN_STAGES.includes(s)) as readonly Stage[],
        labels: STAGE_LABELS.filter((_, i) => !STORYBOARD_HIDDEN_STAGES.includes(STAGES[i])),
      };
}
/** 把阶段换成当前制作方式实际展示的页面：分镜制作的创意阶段并入“创意与脚本”。 */
export function flowPageStage(video: Pick<Video, 'productionMode'>, stage: Stage): Stage {
  return getProductionFlow(video).mode === 'storyboard' && stage === 'brief' ? 'script' : stage;
}
