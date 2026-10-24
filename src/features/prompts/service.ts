import { MODE_REQUIREMENTS } from '../../shared/generation-modes';
import { H3_KEYS, H3_FORMATS } from './h3-catalog';
import type { Mode } from '../../shared/domain';
import type { StudioDb } from '../../storage/database';
import { assert } from '../../shared/domain';
import {
  PROMPT_KEYS,
  PROMPT_DEFINITIONS,
  type PromptKey,
  type PromptPairTemplate,
} from './catalog';
import { exampleValues } from './context';
type Values = Record<string, string | number | boolean | null | undefined>;
function definition(key: PromptKey) {
  assert(PROMPT_KEYS.includes(key), 'INVALID_TEMPLATE', '未知的 LLM 提示词环节。');
  return PROMPT_DEFINITIONS[key];
}
function validate(key: PromptKey, template: PromptPairTemplate) {
  const allowed = new Set(definition(key).variables.map(([name]) => name));
  assert(
    typeof template.systemPrompt === 'string' &&
      typeof template.taskPrompt === 'string' &&
      template.systemPrompt.length <= 64000 &&
      template.taskPrompt.length <= 64000,
    'INVALID_TEMPLATE',
    '提示词模板必须为文字，且每项不超过 64000 个字符。',
  );
  assert(
    template.systemPrompt.trim() || template.taskPrompt.trim(),
    'EMPTY_TEMPLATE',
    '系统提示词和任务提示词不能同时为空。',
  );
  for (const text of [template.systemPrompt, template.taskPrompt]) {
    const rest = text.replace(/\{\{([\s\S]*?)\}\}/g, (_, raw: string) => {
      const name = raw.trim();
      assert(
        allowed.has(name),
        'UNKNOWN_PLACEHOLDER',
        `此环节不支持占位符：${name}。请从预设占位符中选择。`,
      );
      return '';
    });
    assert(!rest.includes('{{'), 'INVALID_PLACEHOLDER', '有未闭合的占位符，请使用 {{名称}} 格式。');
  }
}
function substitute(text: string, values: Values, budget: { remaining: number }) {
  let expandedSize = text.length;
  text.replace(/\{\{([\s\S]*?)\}\}/g, (token, raw: string) => {
    const key = raw.trim();
    assert(
      values[key] !== undefined && values[key] !== null,
      'MISSING_PLACEHOLDER_VALUE',
      `任务缺少占位符内容：${key}。`,
    );
    expandedSize += String(values[key]).length - token.length;
    assert(
      expandedSize <= budget.remaining,
      'PROMPT_TOO_LARGE',
      '占位符展开后的提示词过大，请减少重复的上下文或工作流占位符。',
    );
    return token;
  });
  assert(expandedSize <= budget.remaining, 'PROMPT_TOO_LARGE', '提示词内容过大。');
  budget.remaining -= expandedSize;
  return text.replace(/\{\{([\s\S]*?)\}\}/g, (_, raw: string) => String(values[raw.trim()]));
}
export class PromptTemplateService {
  constructor(
    private db?: StudioDb,
    private videoId?: string,
  ) {}
  forVideo(videoId: string) {
    return new PromptTemplateService(this.db, videoId);
  }
  get(key: PromptKey) {
    const d = definition(key),
      config = this.videoId
        ? this.db?.get<import('./preset-types').VideoPromptConfig>(
            'video_prompt_config',
            `video-prompt:${this.videoId}`,
          )?.data
        : undefined,
      row =
        key === 'workflowBinding'
          ? undefined
          : this.db?.get<PromptPairTemplate>('preference', `llm-template:${key}`),
      pair = config?.bundle.operations[key] ?? row?.data ?? d.defaults;
    return {
      key,
      label: d.label,
      systemPrompt: pair.systemPrompt,
      taskPrompt: pair.taskPrompt,
      revision: config?.revision ?? row?.revision ?? 0,
      customized:
        pair.systemPrompt !== d.defaults.systemPrompt || pair.taskPrompt !== d.defaults.taskPrompt,
      defaults: { ...d.defaults },
      placeholders: d.variables.map(([key, label]) => ({ key, label })),
      outputRequirements: d.outputRequirements,
    };
  }
  list(scope: 'general' | 'h3' = 'general') {
    assert(scope === 'general' || scope === 'h3', 'INVALID_TEMPLATE');
    return (
      scope === 'h3'
        ? H3_KEYS
        : PROMPT_KEYS.filter(
            (key) =>
              key !== 'workflowBinding' &&
              key !== 'promptGeneration' &&
              key !== 'assetImage' &&
              key !== 'storyboardImage' &&
              !key.startsWith('h3:'),
          )
    ).map((key) => this.get(key));
  }
  save(input: PromptPairTemplate & { key: PromptKey; expectedRevision: number }) {
    assert(
      input.key !== 'workflowBinding' && input.key !== 'promptGeneration',
      'TEMPLATE_NOT_EDITABLE',
      '此模板不提供编辑；视频提示词请在 H3 提示词中按类型设置。',
    );
    validate(input.key, input);
    assert(this.db, 'STORAGE_UNAVAILABLE');
    assert(
      Number.isInteger(input.expectedRevision) && input.expectedRevision >= 0,
      'INVALID_REVISION',
    );
    this.db.put(
      'preference',
      `llm-template:${input.key}`,
      { systemPrompt: input.systemPrompt, taskPrompt: input.taskPrompt },
      input.expectedRevision,
    );
    return this.get(input.key);
  }
  request(key: PromptKey, values: Values) {
    const template = this.get(key);
    validate(key, template);
    const context = { ...values, output_requirements: definition(key).outputRequirements },
      budget = { remaining: 2_000_000 };
    const messages = [
      { role: 'system' as const, content: substitute(template.systemPrompt, context, budget) },
      { role: 'user' as const, content: substitute(template.taskPrompt, context, budget) },
    ];
    return {
      template: {
        key,
        label: template.label,
        revision: template.revision,
        customized: template.customized,
      },
      messages,
    };
  }
  messages(key: PromptKey, values: Values) {
    return this.request(key, values).messages;
  }
  preview(input: PromptPairTemplate & { key: PromptKey }, visualStyle?: string) {
    assert(
      input.key !== 'workflowBinding' && input.key !== 'promptGeneration',
      'TEMPLATE_NOT_EDITABLE',
      '此模板不提供编辑；视频提示词请在 H3 提示词中按类型设置。',
    );
    validate(input.key, input);
    const values = exampleValues();
    if (visualStyle !== undefined) {
      values.visual_style = visualStyle;
      values.context_json = JSON.stringify({
        ...JSON.parse(values.context_json),
        style: visualStyle,
      });
    }
    const context: Values = {
      ...values,
      output_requirements: definition(input.key).outputRequirements,
    };
    if (input.key === 'translate')
      context.context_json = JSON.stringify({
        ...JSON.parse(values.context_json),
        sourcePrompt: values.source_prompt,
        sourceLanguage: values.source_language,
        targetLanguage: values.target_language,
      });
    if (input.key.startsWith('h3:')) {
      const mode = input.key.slice(3) as Mode;
      context.generation_mode = mode;
      context.mode_requirements = MODE_REQUIREMENTS[mode];
      context.h3_format = H3_FORMATS[mode];
      context.segment_seconds_fixed = '5.00';
      context.target_seconds = 5;
      context.video_target_seconds = 25;
      context.brief = values.shot_description;
      context.video_brief = values.brief;
      const first = {
          number: 1,
          inputRole: 'first_frame',
          name: '示例首帧',
          description: '女孩站在木门前',
        },
        last = {
          number: mode === 'FL2VA' ? 2 : 1,
          inputRole: 'last_frame',
          name: '示例尾帧',
          description: '女孩推开木门',
        };
      const refs =
        mode === 'T2VA'
          ? []
          : mode === 'L2VA'
            ? [last]
            : mode === 'FL2VA'
              ? [first, last]
              : [{ ...first, inputRole: mode === 'Reference' ? 'character' : 'first_frame' }];
      context.reference_assets = JSON.stringify(refs);
      context.first_frame = JSON.stringify(mode === 'I2VA' || mode === 'FL2VA' ? refs[0] : null);
      context.last_frame = JSON.stringify(
        mode === 'L2VA' ? refs[0] : mode === 'FL2VA' ? refs[1] : null,
      );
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
        references: refs,
      };
      context.segment = JSON.stringify(segment);
      context.context_json = JSON.stringify({
        ...JSON.parse(values.context_json),
        creative: values.shot_description,
        brief: values.shot_description,
        video_brief: values.brief,
        scope: 'current_segment_only',
        generation_mode: mode,
        mode_requirements: MODE_REQUIREMENTS[mode],
        input_manifest: {
          imageCount: refs.length,
          images: refs,
          firstFrame: mode === 'I2VA' || mode === 'FL2VA' ? refs[0] : null,
          lastFrame: mode === 'L2VA' ? refs[0] : mode === 'FL2VA' ? refs[1] : null,
        },
        plan: [{ title: '推开木门', description: values.shot_description, seconds: 5 }],
        segment,
      });
    }
    const budget = { remaining: 2_000_000 };
    return {
      system: substitute(input.systemPrompt, context, budget),
      task: substitute(input.taskPrompt, context, budget),
    };
  }
}
