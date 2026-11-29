import type { Mode } from '../../shared/domain';
import { MODE_REQUIREMENTS } from '../../shared/generation-modes';
import {
  ASSET_TEMPLATE_STAGE_LABELS,
  ASSET_TEMPLATE_TYPE_LABELS,
  type AssetTemplateAssetType,
  type AssetTemplateStage,
} from '../../shared/asset-template';
import { PROMPT_DEFINITIONS, type PromptKey } from './catalog';
import { exampleValues, characterInfoJson } from './context';
import { H3_FORMATS } from './h3-catalog';
import { outputRequirements } from './output-requirements';
import type { PlaceholderDescriptor, PromptValues, TemplateEditorContext } from './editor-types';
import type { PromptOperation } from './preset-types';
import {
  VARIABLES,
  VARIABLE_FORMAT_LABELS,
  VARIABLE_KEYS,
  getOperation,
  isVariableKey,
  operationFamily,
  operationVariableKeys,
  variableDetail,
  type VariableDefinition,
} from './operations';

/** 安全预览只显示图片摘要，避免把多模态内容或大段编码塞进编辑面板。 */
export function previewValue(value: unknown): string {
  const text = String(value ?? '');
  return text
    .replace(
      /data:([\w/+.-]+);base64,[A-Za-z0-9+/=\r\n]+/g,
      (_match, mime: string) => `[${mime} 图片内容已隐藏]`,
    )
    .slice(0, 100_000);
}

/** 预览保留实际文字并将图片转成摘要，不把传给模型的编码内容展示给用户。 */
export function previewMessages(messages: readonly { role: string; content: unknown }[]): {
  system: string;
  task: string;
} {
  function contentText(content: unknown): string {
    if (!Array.isArray(content)) return previewValue(content);
    return content
      .map((part: { type?: string; text?: string }) =>
        part.type === 'text'
          ? previewValue(part.text)
          : part.type === 'image_url'
            ? '[参考图片已提供]'
            : '[多模态内容已提供]',
      )
      .join('\n');
  }
  return {
    system: messages
      .filter((message) => message.role === 'system')
      .map((message) => contentText(message.content))
      .join('\n\n'),
    task: messages
      .filter((message) => message.role !== 'system')
      .map((message) => contentText(message.content))
      .join('\n\n'),
  };
}

export function buildFragmentEditorContext(operation = 'script'): TemplateEditorContext {
  // 片段不绑定具体环节，可使用变量字典中的全部变量。
  const allowedVariables = VARIABLE_KEYS;
  const assetType = operation.startsWith('asset:')
    ? (operation.split(':')[1] as TemplateEditorContext['assetType'])
    : undefined;
  return buildTemplateEditorContext(operation, {
    allowedVariables,
    assetType,
    unavailableReason: '片段库不绑定实际任务；请在目标模板中查看真实当前值。',
  });
}

export function promptVariables(operation: string): readonly string[] {
  return operationVariableKeys(operation);
}

export function promptOperationLabel(operation: string): string {
  const definition = getOperation(operation);
  if (definition?.family === 'continuous') return `持续镜头 · ${definition.label}`;
  if (definition) return definition.label;
  // 未登记的资产变体（如角色头像）按类型与环节拼出名称。
  if (operation.startsWith('asset:')) {
    const parts = operation.split(':');
    const assetType = ASSET_TEMPLATE_TYPE_LABELS[parts[1] as AssetTemplateAssetType];
    const stage = ASSET_TEMPLATE_STAGE_LABELS[parts.at(-1) as AssetTemplateStage];
    return [assetType ?? '资产', stage ?? '模板编辑'].join(' · ');
  }
  return /[\u4e00-\u9fff]/.test(operation) ? operation : '当前编辑环节';
}

export function buildPromptExampleValues(
  operation: string,
  options: { assetType?: TemplateEditorContext['assetType']; generationMode?: Mode } = {},
): PromptValues {
  const values: PromptValues = { ...exampleValues() };
  values.output_requirements =
    PROMPT_DEFINITIONS[operation as PromptKey]?.outputRequirements ??
    (operation.startsWith('continuous:')
      ? outputRequirements(operation as PromptOperation)
      : '输出自由文本，不附加说明。');
  values.project_background = '一座被森林环绕的小镇，木门连接着发光的异世界。';
  values.asset_name =
    options.assetType === 'scene' ? '森林木门' : options.assetType === 'prop' ? '旧钥匙' : '小夏';
  values.asset_type = options.assetType ?? 'character';
  values.asset_scope = '共享素材';
  values.asset_description =
    options.assetType === 'scene'
      ? '森林入口处爬满藤蔓的木门'
      : options.assetType === 'prop'
        ? '一把刻有叶片纹样的黄铜钥匙'
        : '穿黄色雨衣的女孩';
  values.asset_design = '柔和圆润的轮廓，温暖材质，清楚且稳定的辨识特征。';
  values.asset_prompt = '温暖电影光线下的资产展示。';
  values.composition = '同一角色正面、90°侧面和背面水平排列的全身三视图。';
  values.image_size = '3:2 横幅 · 1536 × 1024';
  values.video_aspect_ratio = '16:9';
  values.cover_template = JSON.stringify({
    fixedTexts: ['SLOW ENGLISH', 'for beginners', 'A2 LEVEL'],
    imageStyle: '3D 卡通动画风格，表情夸张',
  });
  values.platform_spec = JSON.stringify({
    platform: 'wechat',
    platformName: '视频号',
    aspectRatio: '3:4',
    titleLimit: { min: 6, max: 16, unit: '字' },
    descriptionLimit: { max: 1000, unit: '字' },
  });
  values.design_preset_prompt =
    '采用动画电影海报构图：上方 1/3 深色虚化留白放小品牌、右上半透明细金边胶囊角标、引题与大号无描边双色主标题，下方 2/3 展现主角与核心道具。';
  values.user_instruction = '突出悬念，右上角标写第10集。';
  values.cover_headline = 'WHAT HAPPENED TO THE CAKE?';
  values.description_languages = 'en（英语）、zh-Hans（简体中文）';
  values.main_language = 'zh-Hans（简体中文）';
  values.main_title = 'Leo 不爱吃蔬菜，他会改变主意吗？| 慢速英语 (A2)';
  values.main_description = 'Leo 不肯吃妈妈做的蔬菜……';
  values.description_guide = '频道名 Grace Daily English，标题以 | Slow English (A2) 结尾。';
  values.episode_characters = JSON.stringify([
    { name: '小夏', type: 'character', brief: '穿黄色雨衣的女孩' },
  ]);
  if (options.assetType && options.assetType !== 'character') values.character_json = 'null';
  if (operation.startsWith('asset:')) {
    values.character_json =
      options.assetType === 'character'
        ? characterInfoJson({
            type: 'character',
            name: String(values.asset_name),
            brief: String(values.asset_description),
            design: String(values.asset_design),
          })
        : 'null';
    values.context_json = JSON.stringify({
      project: {
        name: values.project_name,
        background: values.project_background,
        visualStyle: values.visual_style,
      },
      asset: {
        name: values.asset_name,
        type: values.asset_type,
        description: values.asset_description,
        design: values.asset_design,
      },
    });
  }
  if (operation === 'subtitleTranslation') {
    values.target_language = '简体中文（zh-Hans）';
    values.subtitle_lines = JSON.stringify([{ id: 1, text: 'Do you want to sit here?' }]);
  }
  if (operation === 'translate') {
    values.context_json = JSON.stringify({
      sourcePrompt: values.source_prompt,
      sourceLanguage: values.source_language,
      targetLanguage: values.target_language,
    });
  }
  const mode = options.generationMode;
  if (mode) {
    const first = {
      number: 1,
      inputRole: 'first_frame',
      name: '示例首帧',
      description: '女孩站在木门前',
    };
    const last = {
      number: mode === 'FL2VA' ? 2 : 1,
      inputRole: 'last_frame',
      name: '示例尾帧',
      description: '女孩推开木门',
    };
    const references =
      mode === 'T2VA'
        ? []
        : mode === 'L2VA'
          ? [last]
          : mode === 'FL2VA'
            ? [first, last]
            : [{ ...first, inputRole: mode === 'Reference' ? 'character' : 'first_frame' }];
    const segment = {
      id: 'example-segment',
      order: 0,
      number: 1,
      totalSegments: 1,
      startSeconds: 0,
      endSeconds: 5,
      generationMode: mode,
      title: '推开木门',
      description: values.shot_description,
      seconds: 5,
      references,
    };
    values.generation_mode = mode;
    values.mode_requirements = MODE_REQUIREMENTS[mode];
    values.h3_format = H3_FORMATS[mode];
    values.segment_seconds_fixed = '5.00';
    values.target_seconds = 5;
    values.video_target_seconds = 25;
    values.video_brief = values.brief;
    values.brief = values.shot_description;
    values.reference_assets = JSON.stringify(references);
    values.reference_audios = '[]';
    values.first_frame = JSON.stringify(mode === 'I2VA' || mode === 'FL2VA' ? references[0] : null);
    values.last_frame = JSON.stringify(
      mode === 'L2VA' ? references[0] : mode === 'FL2VA' ? references[1] : null,
    );
    values.segment = JSON.stringify(segment);
    values.context_json = JSON.stringify({
      ...JSON.parse(String(values.context_json)),
      creative: values.shot_description,
      brief: values.shot_description,
      video_brief: values.video_brief,
      scope: 'current_segment_only',
      generation_mode: mode,
      mode_requirements: MODE_REQUIREMENTS[mode],
      input_manifest: {
        imageCount: references.length,
        images: references,
        firstFrame: JSON.parse(String(values.first_frame)),
        lastFrame: JSON.parse(String(values.last_frame)),
      },
      segment,
      neighbors: { previous: null, next: null },
    });
  }
  if (operation.startsWith('adapter:'))
    values.source_description = '女孩缓慢推开木门，门缝透出暖光，镜头随她向前推进。';
  if (operation.startsWith('continuous:')) {
    const references =
      mode === 'I2VA'
        ? [{ assetVersionId: 'example-image-version', role: 'first_frame', slot: 0 }]
        : [];
    const data = {
      generation_plan: [
        { index: 1, title: '推开木门', description: '镜头沿小路靠近木门', seconds: 5 },
      ],
      segment_index: 1,
      workflow_limits: { minSeconds: 1, maxSeconds: 10, durationOptions: [] },
      creative: values.video_brief ?? values.brief,
      motion_intent: '沿森林小路缓慢前进',
      shot_description: '镜头沿小路靠近木门',
      segment_seconds: 5,
      adopted_seconds: 5,
      target_seconds: 25,
      generation_mode: mode ?? '',
      reference_assets: references,
      reference_audios: [],
      first_frame: references[0] ?? null,
      previous_prompt: operation === 'continuous:continue' ? '镜头沿小路持续前行。' : '',
      source_frame:
        operation === 'continuous:continue'
          ? {
              kind: 'frame',
              shotId: 'example-previous-shot',
              segmentId: 'example-previous-segment',
              resultId: 'example-previous-result',
              sourceRevision: 1,
              sourceSignature: 'example-signature',
              point: { index: 120, ptsUs: 5_000_000, endUs: 5_041_667 },
              assetVersionId: 'example-image-version',
            }
          : null,
      visual_style: values.visual_style,
      aspect_ratio: values.aspect_ratio,
    };
    Object.assign(
      values,
      Object.fromEntries(
        Object.entries(data).map(([key, value]) => [
          key,
          typeof value === 'object' ? JSON.stringify(value) : value,
        ]),
      ),
    );
    values.context_json = JSON.stringify(data);
  }
  return values;
}

export function buildTemplateEditorContext(
  operation: string,
  options: Partial<Omit<TemplateEditorContext, 'operation' | 'exampleValues' | 'descriptors'>> & {
    exampleValues?: PromptValues;
  } = {},
): TemplateEditorContext {
  const allowedVariables = options.allowedVariables ?? promptVariables(operation);
  const samples = options.exampleValues ?? buildPromptExampleValues(operation, options);
  const family = operationFamily(operation);
  const labels = new Map<string, string>(getOperation(operation)?.variables);
  const unavailableReason =
    options.unavailableReason ?? '请从具体资产或视频任务入口打开，才能查看真实当前值。';
  const descriptors: PlaceholderDescriptor[] = allowedVariables.map((key) => {
    const details = variableDetail(key, family);
    const current = options.currentValues?.[key];
    const available = current !== undefined && current !== null;
    return {
      key,
      label: details?.label ?? labels.get(key) ?? key,
      description: details?.description ?? `将当前环节的${labels.get(key) ?? key}原样填入模板。`,
      source: details?.source ?? '当前任务上下文',
      format: variableFormatLabel(key),
      availability: available ? 'available' : 'unavailable',
      reason: available ? undefined : unavailableReason,
      exampleValue: previewValue(samples[key]),
      exampleUnavailableReason:
        samples[key] === undefined || samples[key] === null
          ? '当前示例场景未提供此值，请切换到适用的示例场景。'
          : undefined,
      currentValue: available ? previewValue(current) : undefined,
      missingBehavior: '执行时缺少该值会阻止请求；空字符串与 JSON null 按实际上下文原样展开。',
      variants: isContextualVariable(key)
        ? [
            `环节：${promptOperationLabel(operation)}`,
            `资产：${options.assetType ? ASSET_TEMPLATE_TYPE_LABELS[options.assetType] : '不适用'}`,
            `生成类型：${options.generationMode ?? '按当前任务'}`,
          ]
        : undefined,
    };
  });
  return {
    operation,
    ...options,
    allowedVariables,
    exampleValues: samples,
    unavailableReason: options.currentValues ? undefined : unavailableReason,
    descriptors,
  };
}

/** 未登记的变量按名称后缀推断格式，与旧版编辑器保持一致。 */
function variableFormatLabel(key: string): string {
  if (isVariableKey(key)) return VARIABLE_FORMAT_LABELS[VARIABLES[key].format];
  return key.endsWith('_json') ? VARIABLE_FORMAT_LABELS.json : VARIABLE_FORMAT_LABELS.text;
}

function isContextualVariable(key: string): boolean {
  if (!isVariableKey(key)) return false;
  const definition: VariableDefinition = VARIABLES[key];
  return definition.contextual === true;
}
