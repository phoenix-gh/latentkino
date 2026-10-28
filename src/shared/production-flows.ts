import { assert, STAGES, STAGE_LABELS, type Video, type Stage } from './domain';
export type ProductionMode = 'continuous' | 'storyboard' | 'cinematic';
// 分镜制作把创意（brief）与故事脚本（script）放在同一页面编辑，步骤栏不再单列创意；
// 分镜设计与视频生成合并为“分镜与生成”（ADR-0002），步骤栏不再单列视频生成。
// 各阶段的数据与确认状态仍分别保存，下游失效规则不变。
const STORYBOARD_HIDDEN_STAGES: readonly Stage[] = ['brief', 'plan', 'review'];
const STORYBOARD_STAGE_LABELS: Partial<Record<Stage, string>> = { storyboard: '分镜与生成' };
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
        labels: STAGES.flatMap((stage, index) =>
          STORYBOARD_HIDDEN_STAGES.includes(stage)
            ? []
            : [STORYBOARD_STAGE_LABELS[stage] ?? STAGE_LABELS[index]],
        ),
      };
}
/**
 * 把阶段换成当前制作方式实际展示的页面：分镜制作的创意阶段并入“创意与脚本”，
 * 视频生成与镜头验收并入“分镜与生成”。
 */
export function flowPageStage(video: Pick<Video, 'productionMode'>, stage: Stage): Stage {
  if (getProductionFlow(video).mode !== 'storyboard') return stage;
  if (stage === 'brief') return 'script';
  if (stage === 'plan' || stage === 'review') return 'storyboard';
  return stage;
}
