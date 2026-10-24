import type { PromptPairTemplate } from './catalog';
import type { PromptOperation, PromptProfile } from './preset-types';
import { H3_FORMATS } from './h3-catalog';
import { MODE_REQUIREMENTS } from '../../shared/generation-modes';
import type { Mode } from '../../shared/domain';
export const CONTINUOUS_OPERATIONS = [
  'continuous:plan',
  'continuous:idea',
  'continuous:image',
  'continuous:first',
  'continuous:continue',
] as const;
export const CONTINUOUS_LABELS: Partial<Record<PromptOperation, string>> = {
  'continuous:plan': '拆分生成计划',
  'continuous:idea': '创意展开',
  'continuous:image': '起始画面提示词（可选）',
  'continuous:first': '首段视频提示词',
  'continuous:continue': '续接视频提示词',
};
export const CONTINUOUS_VARIABLES = [
  'context_json',
  'generation_plan',
  'segment_index',
  'workflow_limits',
  'creative',
  'motion_intent',
  'shot_description',
  'segment_seconds',
  'adopted_seconds',
  'target_seconds',
  'generation_mode',
  'model_guide',
  'mode_requirements',
  'output_requirements',
  'reference_assets',
  'first_frame',
  'previous_prompt',
  'source_frame',
  'visual_style',
  'aspect_ratio',
  'source_prompt',
  'source_language',
  'target_language',
] as const;
export function continuousDefaults(): Partial<Record<PromptOperation, PromptPairTemplate>> {
  const template = (instruction: string): PromptPairTemplate => ({
    systemPrompt: instruction + '\n{{model_guide}}\n{{output_requirements}}',
    taskPrompt: '{{context_json}}',
  });
  return {
    'continuous:plan': template(
      '将完整视频内容拆分为同一个连续长镜头的顺序生成任务。完整覆盖内容，按动作和运镜进展安排各段，保持空间、时间、运动方向连续，不添加镜头切换。结合目标总时长与工作流单次时长限制，逐段安排不同的内容，不要让首段演绎整条视频。',
    ),
    'continuous:idea': template(
      '将用户文字创意展开为一个持续镜头的画面和运动描述，保持用户意图，形成完整视频内容，保持单一持续镜头，不拆分生成任务，不添加镜头切换。',
    ),
    'continuous:image': template(
      '为持续镜头编写可编辑的起始图片提示词，描述构图、主体、光线与风格。',
    ),
    'continuous:first': template(
      '为持续镜头的第一段视频编写提示词。只完成 generation_plan 中当前段的任务，不提前演绎后续内容。根据实际输入方式描述画面、连续动作和运镜，不添加转场或结尾收束；文生时不得假称存在参考图。',
    ),
    'continuous:continue': template(
      '从实际选定帧继续同一个镜头，延续已确认的运动方向、速度、构图、光线及主体状态。不重新开场、不添加转场、收镜、结束姿态或段尾停顿，不重复前段已经完成的动作。只完成 generation_plan 中当前段的任务，结合完整内容理解连续进展，不提前演绎后段内容。',
    ),
  };
}
export function defaultProfiles(): PromptProfile[] {
  const modes: Mode[] = ['T2VA', 'I2VA', 'FL2VA', 'L2VA', 'Reference'];
  return [
    {
      id: 'generic-video',
      revision: 1,
      name: '通用视频（需按目标模型调整）',
      outputType: 'video',
      modes,
      guides: Object.fromEntries(
        modes.map((m) => [
          m,
          MODE_REQUIREMENTS[m] + '\n描述主体、动作、运镜与声音；只引用实际输入。',
        ]),
      ),
    },
    {
      id: 'h3',
      revision: 1,
      name: 'MiniMax H3',
      outputType: 'video',
      modes,
      guides: Object.fromEntries(
        modes.map((m) => [
          m,
          `MiniMax H3 ${m}。输出结构：${H3_FORMATS[m]}。\n${MODE_REQUIREMENTS[m]}\n动作、运镜与声音按实际本段时长描述；只引用实际图片编号。`,
        ]),
      ),
    },
    {
      id: 'generic-image',
      revision: 1,
      name: '通用图片（需按目标模型调整）',
      outputType: 'image',
      modes: [],
      guides: { image: '描述起始构图、主体、环境、光线和风格，不写多镜头时间线。' },
    },
  ];
}
