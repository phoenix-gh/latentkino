/**
 * 提示词环节注册表：每个 LLM 环节的名称、所属族、变量清单、输出约定与默认模板只在这里登记。
 * 旧模块（catalog、continuous-catalog、h3-catalog、asset-template-catalog、output-requirements）
 * 从这里派生导出，调用方迁移完成前保持原接口。
 */
import type { Mode } from '../../../shared/domain';
import { GENERATION_MODES } from '../../../shared/generation-modes';
import {
  ASSET_TEMPLATE_STAGES,
  ASSET_TEMPLATE_STAGE_LABELS,
  ASSET_TEMPLATE_TYPES,
  ASSET_TEMPLATE_TYPE_LABELS,
  type AssetTemplateAssetType,
  type AssetTemplateStage,
} from '../../../shared/asset-template';
import {
  ADAPTER_REWRITE_OUTPUT_CONTRACT,
  ASSET_STAGE_OUTPUT_CONTRACTS,
  CONTINUOUS_OUTPUT_CONTRACTS,
  STORYBOARD_OUTPUT_CONTRACTS,
} from './output-contracts';
import { builtinOperationTemplate } from '../builtin-content';

/** 内置“通用”创作方案与工具环节的模板来自 src/prompts/builtin 下的 Markdown 文件。 */
const GENERAL_SCHEME_DIRECTORY = 'schemes/general';
const TOOLS_DIRECTORY = 'tools';
import { VARIABLES, type VariableKey } from './variables';
import type { OperationDefinition, OperationFamily, OperationVariable } from './types';

export const STORYBOARD_OPERATION_KEYS = [
  'script',
  'storyboard',
  'storyboardRewrite',
  'bRoll',
  'editNotes',
  'assets',
  'translate',
  'workflowBinding',
  'storyboardImage',
  'storyboardGrid',
  'coverBrief',
  'coverDesign',
  'coverDescription',
  'coverTranslation',
  'subtitleTranslation',
  'coverStyle',
] as const;

export const CONTINUOUS_OPERATION_KEYS = [
  'continuous:plan',
  'continuous:idea',
  'continuous:image',
  'continuous:first',
  'continuous:continue',
] as const;

export type StoryboardOperationKey = (typeof STORYBOARD_OPERATION_KEYS)[number];
export type ContinuousOperationKey = (typeof CONTINUOUS_OPERATION_KEYS)[number];
export type AssetOperationKey = `asset:${AssetTemplateAssetType}:${AssetTemplateStage}`;
export const ADAPTER_REWRITE_OPERATION_KEY = 'adapter:rewrite';
export type AdapterOperationKey = typeof ADAPTER_REWRITE_OPERATION_KEY;
export type OperationKey =
  StoryboardOperationKey | ContinuousOperationKey | AssetOperationKey | AdapterOperationKey;

/** 变量写法：直接写变量名时使用字典中的简短标签，需要环节专属标签时写成 [变量名, 标签]。 */
type VariableSpec = VariableKey | readonly [VariableKey, string];

function variableList(specs: readonly VariableSpec[]): OperationVariable[] {
  return specs.map((spec) => {
    if (typeof spec !== 'string') return spec;
    const definition: { label: string; shortLabel?: string } = VARIABLES[spec];
    return [spec, definition.shortLabel ?? definition.label] as const;
  });
}

/** 分镜制作环节共用的视频级变量。 */
const STORYBOARD_COMMON_VARIABLES: readonly VariableSpec[] = [
  'project_name',
  'video_title',
  'brief',
  'visual_style',
  'aspect_ratio',
  'width',
  'height',
  'fps',
  'target_seconds',
  'target_duration',
  'video_spec',
  'script',
  'storyboard',
  'assets',
  'context_json',
  'output_requirements',
];

/**
 * 模型适配改写可用的变量：视频级变量（brief、target_seconds 指全片）加当前段变量。
 * 当前段的描述用 source_description / shot_description，时长用 segment_seconds。
 */
const SEGMENT_REWRITE_VARIABLES: readonly VariableSpec[] = [
  ...STORYBOARD_COMMON_VARIABLES,
  'video_target_seconds',
  'video_brief',
  'segment',
  'shot_description',
  'segment_seconds',
  'segment_seconds_fixed',
  'reference_assets',
  'reference_audios',
  'first_frame',
  'last_frame',
  'generation_mode',
  'mode_requirements',
  'h3_format',
  'source_description',
  'storyboard_grid',
];

/** 持续镜头各环节共用一份变量清单，具体环节未用到的变量为空值。 */
const CONTINUOUS_VARIABLES: readonly VariableSpec[] = [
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
  'mode_requirements',
  'output_requirements',
  'reference_assets',
  'reference_audios',
  'first_frame',
  'previous_prompt',
  'source_frame',
  'visual_style',
  'aspect_ratio',
  'source_prompt',
  'source_language',
  'target_language',
];

const ASSET_VARIABLES: readonly VariableSpec[] = [
  'project_name',
  ['project_background', '项目背景'],
  ['visual_style', '生效画风'],
  ['asset_name', '资产名称'],
  ['asset_type', '资产类型'],
  ['asset_scope', '共享素材或本集素材'],
  ['asset_description', '简单描述与补充要求'],
  ['asset_design', '已编辑的美术设定'],
  ['asset_prompt', '已有图片提示词'],
  ['context_json', '当前资产完整上下文'],
  ['character_json', '当前角色信息'],
  ['output_requirements', '当前环节输出要求'],
];
/** 构图和尺寸只用于图片提示词环节，美术设定不随构图和画幅分叉（ADR-0005）。 */
const ASSET_IMAGE_PROMPT_VARIABLES: readonly VariableSpec[] = [
  ...ASSET_VARIABLES,
  ['composition', '所选构图'],
  ['image_size', '本次出图尺寸'],
  ['video_aspect_ratio', '所属视频画幅'],
];

function storyboardOperation(
  key: StoryboardOperationKey,
  label: string,
  options: {
    produces?: OperationDefinition['produces'];
    extraVariables?: readonly VariableSpec[];
  } = {},
): OperationDefinition {
  return {
    key,
    label,
    family: 'storyboard',
    produces: options.produces ?? 'text',
    variables: variableList([...STORYBOARD_COMMON_VARIABLES, ...(options.extraVariables ?? [])]),
    outputContract: STORYBOARD_OUTPUT_CONTRACTS[key as keyof typeof STORYBOARD_OUTPUT_CONTRACTS],
    defaults: builtinOperationTemplate(GENERAL_SCHEME_DIRECTORY, key),
  };
}

const STORYBOARD_OPERATIONS: Record<StoryboardOperationKey, OperationDefinition> = {
  script: storyboardOperation('script', '故事脚本'),
  storyboardImage: storyboardOperation('storyboardImage', '分镜图片提示词', {
    produces: 'imageDescription',
  }),
  storyboardGrid: storyboardOperation('storyboardGrid', '宫格故事板提示词', {
    produces: 'imageDescription',
    extraVariables: ['storyboard_grid', 'grid_rows', 'grid_cols', 'panel_count'],
  }),
  storyboard: storyboardOperation('storyboard', '分镜设计', {
    extraVariables: ['workflow_limits'],
  }),
  storyboardRewrite: storyboardOperation('storyboardRewrite', '按简述重写镜头', {
    extraVariables: [
      'workflow_limits',
      'storyboard_rules',
      'board_segment',
      'neighbor_shots',
      'board_outline',
    ],
  }),
  bRoll: storyboardOperation('bRoll', 'B-roll 设计', {
    extraVariables: ['workflow_limits', 'b_roll_designs', 'board_outline'],
  }),
  editNotes: storyboardOperation('editNotes', '剪辑要点分析', {
    extraVariables: ['edit_segments'],
  }),
  assets: storyboardOperation('assets', '素材方案'),
  translate: {
    key: 'translate',
    label: '提示词翻译',
    family: 'tool',
    produces: 'text',
    variables: variableList([
      ...STORYBOARD_COMMON_VARIABLES,
      'source_prompt',
      'source_language',
      'target_language',
    ]),
    outputContract: STORYBOARD_OUTPUT_CONTRACTS.translate,
    defaults: builtinOperationTemplate(TOOLS_DIRECTORY, 'translate'),
  },
  coverBrief: {
    key: 'coverBrief',
    label: '封面方案',
    family: 'tool',
    produces: 'text',
    variables: variableList([
      'project_name',
      'video_title',
      'brief',
      'script',
      'cover_template',
      'episode_characters',
      'output_requirements',
    ]),
    outputContract: STORYBOARD_OUTPUT_CONTRACTS.coverBrief,
    defaults: builtinOperationTemplate(TOOLS_DIRECTORY, 'coverBrief'),
  },
  coverDesign: {
    key: 'coverDesign',
    label: '平台封面与文案设计',
    family: 'tool',
    produces: 'text',
    variables: variableList([
      'project_name',
      'video_title',
      'platform_spec',
      'design_preset_prompt',
      'user_instruction',
      'brief',
      'script',
      'cover_template',
      'description_guide',
      'episode_characters',
      'output_requirements',
    ]),
    outputContract: STORYBOARD_OUTPUT_CONTRACTS.coverDesign,
    defaults: builtinOperationTemplate(TOOLS_DIRECTORY, 'coverDesign'),
  },
  coverDescription: {
    key: 'coverDescription',
    label: '视频简介',
    family: 'tool',
    produces: 'text',
    variables: variableList([
      'project_name',
      'video_title',
      'cover_headline',
      'brief',
      'script',
      'cover_template',
      'description_guide',
      'description_languages',
      'episode_characters',
      'output_requirements',
    ]),
    outputContract: STORYBOARD_OUTPUT_CONTRACTS.coverDescription,
    defaults: builtinOperationTemplate(TOOLS_DIRECTORY, 'coverDescription'),
  },
  coverTranslation: {
    key: 'coverTranslation',
    label: '简介翻译',
    family: 'tool',
    produces: 'text',
    variables: variableList([
      'description_languages',
      'main_language',
      'main_title',
      'main_description',
      'description_guide',
      'output_requirements',
    ]),
    outputContract: STORYBOARD_OUTPUT_CONTRACTS.coverTranslation,
    defaults: builtinOperationTemplate(TOOLS_DIRECTORY, 'coverTranslation'),
  },
  subtitleTranslation: {
    key: 'subtitleTranslation',
    label: '字幕翻译',
    family: 'tool',
    produces: 'text',
    variables: variableList([
      'target_language',
      'episode_characters',
      'subtitle_lines',
      'output_requirements',
    ]),
    outputContract: STORYBOARD_OUTPUT_CONTRACTS.subtitleTranslation,
    defaults: builtinOperationTemplate(TOOLS_DIRECTORY, 'subtitleTranslation'),
  },
  coverStyle: {
    key: 'coverStyle',
    label: '封面风格分析',
    family: 'tool',
    produces: 'text',
    variables: variableList(['project_name', 'cover_template', 'output_requirements']),
    outputContract: STORYBOARD_OUTPUT_CONTRACTS.coverStyle,
    defaults: builtinOperationTemplate(TOOLS_DIRECTORY, 'coverStyle'),
  },
  workflowBinding: {
    key: 'workflowBinding',
    label: 'AI 工作流绑定',
    family: 'tool',
    produces: 'text',
    variables: variableList([
      'workflow_json',
      'output_type',
      'binding_sources',
      ['context_json', '完整工作流分析上下文 JSON'],
      'output_requirements',
    ]),
    outputContract: STORYBOARD_OUTPUT_CONTRACTS.workflowBinding,
    defaults: builtinOperationTemplate(TOOLS_DIRECTORY, 'workflowBinding'),
  },
};

const CONTINUOUS_LABELS: Record<ContinuousOperationKey, string> = {
  'continuous:plan': '拆分生成计划',
  'continuous:idea': '创意展开',
  'continuous:image': '起始画面提示词（可选）',
  'continuous:first': '首段中文描述',
  'continuous:continue': '续接中文描述',
};

const CONTINUOUS_PRODUCES: Record<ContinuousOperationKey, OperationDefinition['produces']> = {
  'continuous:plan': 'text',
  'continuous:idea': 'text',
  'continuous:image': 'imageDescription',
  'continuous:first': 'videoDescription',
  'continuous:continue': 'videoDescription',
};

const CONTINUOUS_OPERATIONS = Object.fromEntries(
  CONTINUOUS_OPERATION_KEYS.map((key): [ContinuousOperationKey, OperationDefinition] => [
    key,
    {
      key,
      label: CONTINUOUS_LABELS[key],
      family: 'continuous',
      produces: CONTINUOUS_PRODUCES[key],
      variables: variableList(CONTINUOUS_VARIABLES),
      outputContract: CONTINUOUS_OUTPUT_CONTRACTS[key],
      // 持续镜头模板只存在于视频套装中，不提供旧版全局编辑。
      defaults: builtinOperationTemplate(GENERAL_SCHEME_DIRECTORY, key),
    },
  ]),
) as Record<ContinuousOperationKey, OperationDefinition>;

const ASSET_OPERATIONS = Object.fromEntries(
  ASSET_TEMPLATE_TYPES.flatMap((assetType) =>
    ASSET_TEMPLATE_STAGES.map((stage): [AssetOperationKey, OperationDefinition] => {
      const key: AssetOperationKey = `asset:${assetType}:${stage}`;
      return [
        key,
        {
          key,
          label: `${ASSET_TEMPLATE_TYPE_LABELS[assetType]} · ${ASSET_TEMPLATE_STAGE_LABELS[stage]}`,
          family: 'asset',
          produces: stage === 'design' ? 'text' : 'imageDescription',
          variables: variableList(
            stage === 'imagePrompt' ? ASSET_IMAGE_PROMPT_VARIABLES : ASSET_VARIABLES,
          ),
          outputContract: ASSET_STAGE_OUTPUT_CONTRACTS[stage],
        },
      ];
    }),
  ),
) as Record<AssetOperationKey, OperationDefinition>;

/** 适配器改写模板：把当前段的中文描述改写为目标模型的最终提示词。 */
const ADAPTER_REWRITE_OPERATION: OperationDefinition = {
  key: ADAPTER_REWRITE_OPERATION_KEY,
  label: '模型适配 · 改写',
  family: 'adapter',
  produces: 'videoDescription',
  variables: variableList(SEGMENT_REWRITE_VARIABLES),
  outputContract: ADAPTER_REWRITE_OUTPUT_CONTRACT,
};

export const OPERATIONS: Record<OperationKey, OperationDefinition> = {
  ...STORYBOARD_OPERATIONS,
  ...CONTINUOUS_OPERATIONS,
  ...ASSET_OPERATIONS,
  [ADAPTER_REWRITE_OPERATION_KEY]: ADAPTER_REWRITE_OPERATION,
};

export function isOperationKey(key: string): key is OperationKey {
  return Object.hasOwn(OPERATIONS, key);
}

export function getOperation(key: string): OperationDefinition | undefined {
  return isOperationKey(key) ? OPERATIONS[key] : undefined;
}

export function operationVariableKeys(key: string): VariableKey[] {
  return getOperation(key)?.variables.map(([variable]) => variable) ?? [];
}

/** 编辑器按前缀判断环节族，未登记的资产变体（如角色头像）也归入资产族。 */
export function operationFamily(key: string): OperationFamily | undefined {
  if (key.startsWith('asset:')) return 'asset';
  if (key.startsWith('continuous:')) return 'continuous';
  if (key.startsWith('adapter:')) return 'adapter';
  return getOperation(key)?.family;
}
