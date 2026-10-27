import type { StudioDb } from '../../storage/database';
import { assert } from '../../shared/domain';
import {
  PROMPT_KEYS,
  PROMPT_DEFINITIONS,
  type PromptKey,
  type PromptPairTemplate,
} from './catalog';
import { buildPromptExampleValues } from './placeholder-catalog';
import { getOperation, operationVariableKeys } from './operations';
import type { PromptOperation } from './preset-types';
import {
  isLegacyTemplateCustomized,
  selectLegacyTemplate,
  type SelectedTemplate,
} from './template-source';
import { renderTemplateTexts, validateTemplateText, type PromptValues } from './template-runtime';
function definition(key: PromptKey) {
  assert(PROMPT_KEYS.includes(key), 'INVALID_TEMPLATE', '未知的 LLM 提示词环节。');
  return PROMPT_DEFINITIONS[key];
}
function validate(key: PromptKey, template: PromptPairTemplate) {
  const variables = definition(key).variables.map(([name]) => name);
  validateTemplateText(template.systemPrompt, variables);
  validateTemplateText(template.taskPrompt, variables);
  assert(
    template.systemPrompt.trim() || template.taskPrompt.trim(),
    'EMPTY_TEMPLATE',
    '系统提示词和任务提示词不能同时为空。',
  );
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
    return this.describe(key, this.select(key));
  }
  private select(key: PromptKey): SelectedTemplate {
    definition(key);
    return selectLegacyTemplate(this.db, key, this.videoId);
  }
  private describe(key: PromptKey, selected: SelectedTemplate) {
    const definitionEntry = definition(key);
    return {
      key,
      label: definitionEntry.label,
      systemPrompt: selected.pair.systemPrompt,
      taskPrompt: selected.pair.taskPrompt,
      revision: selected.revision,
      customized: isLegacyTemplateCustomized(key, selected.pair),
      defaults: { ...definitionEntry.defaults },
      placeholders: definitionEntry.variables.map(([key, label]) => ({ key, label })),
      outputRequirements: definitionEntry.outputRequirements,
    };
  }
  request(key: PromptKey, values: PromptValues) {
    const selected = this.select(key);
    const template = this.describe(key, selected);
    validate(key, template);
    const context = {
      ...values,
      output_requirements: definition(key).outputRequirements,
    };
    const [system, task] = renderTemplateTexts(
      [template.systemPrompt, template.taskPrompt],
      context,
      { allowedVariables: definition(key).variables.map(([name]) => name) },
    );
    const messages = [
      { role: 'system' as const, content: system },
      { role: 'user' as const, content: task },
    ];
    return {
      template: {
        key,
        label: template.label,
        revision: template.revision,
        customized: template.customized,
        source: selected.source,
      },
      messages,
    };
  }
  messages(key: PromptKey, values: PromptValues) {
    return this.request(key, values).messages;
  }
  /** 视频模板编辑器的示例值预览，适用于任一已登记环节（含持续镜头）。 */
  preview(input: PromptPairTemplate & { key: PromptOperation }, visualStyle?: string) {
    assert(getOperation(input.key), 'INVALID_TEMPLATE', '未知的 LLM 提示词环节。');
    const variables = operationVariableKeys(input.key);
    validateTemplateText(input.systemPrompt, variables);
    validateTemplateText(input.taskPrompt, variables);
    assert(
      input.systemPrompt.trim() || input.taskPrompt.trim(),
      'EMPTY_TEMPLATE',
      '系统提示词和任务提示词不能同时为空。',
    );
    const values = buildPromptExampleValues(input.key);
    if (visualStyle !== undefined) {
      values.visual_style = visualStyle;
      values.context_json = JSON.stringify({
        ...JSON.parse(String(values.context_json)),
        style: visualStyle,
      });
    }
    const [system, task] = renderTemplateTexts([input.systemPrompt, input.taskPrompt], values, {
      allowedVariables: variables,
    });
    return { system, task };
  }
}
