import {
  assert,
  PUBLISH_VIDEO_LABEL,
  STAGES,
  STAGE_LABELS,
  type Video,
  type Stage,
} from './domain';
export type ProductionMode = 'continuous' | 'storyboard' | 'free' | 'cinematic';
/** 项目级制作方式：新建项目时二选一，项目里新建的视频都用它（持续镜头不再新建）。 */
export type ProjectProductionMode = 'free' | 'storyboard';
export const PROJECT_PRODUCTION_MODES: readonly ProjectProductionMode[] = ['free', 'storyboard'];
export const PRODUCTION_MODE_LABELS: Record<'free' | 'storyboard' | 'continuous', string> = {
  free: '自由创作',
  storyboard: '故事创作',
  continuous: '持续镜头',
};
// 分镜制作把创意（brief）与故事脚本（script）放在同一页面编辑，步骤栏不再单列创意；
// 分镜设计与视频生成合并为一个工作台（ADR-0002），步骤名为“视频创作”，步骤栏不再单列视频生成。
// 各阶段的数据与确认状态仍分别保存，下游失效规则不变。
const STORYBOARD_HIDDEN_STAGES: readonly Stage[] = ['brief', 'plan', 'review'];
const STORYBOARD_STAGE_LABELS: Partial<Record<Stage, string>> = { storyboard: '视频创作' };
export function getProductionFlow(video: Pick<Video, 'productionMode'>) {
  const mode = video.productionMode ?? 'storyboard';
  assert(
    mode === 'continuous' || mode === 'storyboard' || mode === 'free',
    'NOT_SUPPORTED',
    '此制作方式尚未开放。',
  );
  // 自由创作复用故事创作的工作台，从素材直接进入视频创作。
  if (mode === 'free')
    return {
      mode,
      stages: ['assets', 'storyboard', 'export', 'cover'] as readonly Stage[],
      labels: ['素材', '视频创作', '成片剪辑', PUBLISH_VIDEO_LABEL],
    };
  return mode === 'continuous'
    ? {
        mode,
        stages: ['brief', 'plan', 'export', 'cover'] as readonly Stage[],
        labels: ['创意开发', '视频生成', '成片剪辑', PUBLISH_VIDEO_LABEL],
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
/** 故事创作与自由创作都以分镜段为生产单位，段落由分镜段同步；持续镜头不是。 */
export function usesBoardShots(video: Pick<Video, 'productionMode'>): boolean {
  const mode = video.productionMode ?? 'storyboard';
  return mode === 'storyboard' || mode === 'free';
}
/**
 * 把阶段换成当前制作方式实际展示的页面：分镜制作的创意阶段并入“创意与脚本”，
 * 视频生成与镜头验收并入“视频创作”。
 */
export function flowPageStage(video: Pick<Video, 'productionMode'>, stage: Stage): Stage {
  const mode = getProductionFlow(video).mode;
  // 自由创作没有创意和脚本页，这些阶段（包括打开视频时的默认阶段）都落到视频创作。
  if (mode === 'free')
    return stage === 'assets' || stage === 'export' || stage === 'cover' ? stage : 'storyboard';
  if (mode !== 'storyboard') return stage;
  if (stage === 'brief') return 'script';
  if (stage === 'plan' || stage === 'review') return 'storyboard';
  return stage;
}
/** 切换视频时默认打开的创作页：故事/自由创作进入“视频创作”，持续镜头进入“视频生成”。 */
export function videoCreationStage(video: Pick<Video, 'productionMode'>): Stage {
  return getProductionFlow(video).mode === 'continuous' ? 'plan' : 'storyboard';
}
