import { resolvePrompt } from '../prompts/prompt-resolver';
import { z } from 'zod';
import { assert, type ApiWorkflow, type Mapping, type ModelRef } from '../../shared/domain';
import type { SettingsService } from '../settings/service';
import type { LlmClient } from '../authoring/llm-client';
export const BINDING_SOURCES = [
  'generationMode',
  'prompt',
  'aspectRatio',
  'width',
  'height',
  'durationSeconds',
  'fps',
  'seed',
  'negativePrompt',
  'firstFrame',
  'lastFrame',
  'referenceImages',
] as const;
const binding = z.object({
  source: z.enum(BINDING_SOURCES),
  nodeId: z.string(),
  input: z.string(),
  required: z.boolean().optional(),
  transform: z.enum(['identity', 'secondsToFrames']).optional(),
  referenceIndex: z.number().int().min(0).max(99).optional(),
  multiplier: z.number().int().positive().max(1024).optional(),
  offset: z.number().int().min(-1024).max(1024).optional(),
  reason: z.string().max(1000).optional(),
});
const responseSchema = z.object({
  bindings: z.array(binding).max(200),
  warnings: z.array(z.string().max(2000)).max(50).default([]),
});
export class WorkflowAutoBinder {
  constructor(
    private settings: SettingsService,
    private llm: LlmClient,
  ) {}
  async analyze(input: {
    template: ApiWorkflow;
    outputType: 'image' | 'video';
    modelRef?: ModelRef;
  }) {
    const { template } = input;
    assert(
      template &&
        typeof template === 'object' &&
        !Array.isArray(template) &&
        !('nodes' in template),
      'INVALID_WORKFLOW',
      '请先导入 API 格式工作流。',
    );
    const nodes = Object.entries(template);
    assert(
      nodes.length > 0 &&
        nodes.length <= 2000 &&
        nodes.every(
          ([, n]) =>
            n &&
            typeof n.class_type === 'string' &&
            n.inputs &&
            typeof n.inputs === 'object' &&
            !Array.isArray(n.inputs),
        ),
      'INVALID_WORKFLOW',
      '工作流节点格式不正确。',
    );
    const serialized = JSON.stringify(template);
    assert(
      serialized.length <= 1_000_000,
      'WORKFLOW_TOO_LARGE',
      '工作流过大，请减少无关节点后再分析。',
    );
    const { provider, model } = this.settings.resolveModel(input.modelRef);
    const safe = JSON.parse(serialized, (key, value) =>
      /api[_-]?key|authorization|access[_-]?token|password|secret/i.test(key) ? '[已隐藏]' : value,
    );
    const values = {
      workflow_json: JSON.stringify(safe),
      output_type: input.outputType,
      binding_sources: BINDING_SOURCES.join(', '),
      context_json: JSON.stringify({ outputType: input.outputType, workflow: safe }),
    };
    // 工作流绑定只使用内置模板，不读取旧版全局设置，因此不需要数据库。
    const request = resolvePrompt(undefined, { operation: 'workflowBinding', values });
    const text = await this.llm.generate(provider, model, request.messages, {
      stage: 'AI 工作流绑定',
      template: request.template,
    });
    let parsed: unknown;
    try {
      parsed = JSON.parse(text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''));
    } catch {
      assert(
        false,
        'AI_BINDING_INVALID',
        'AI 未返回有效绑定结果，当前配置未改变，请重试或手动绑定。',
      );
    }
    const result = responseSchema.safeParse(parsed);
    assert(result.success, 'AI_BINDING_INVALID', 'AI 返回的绑定格式不正确，当前配置未改变。');
    const seen = new Set<string>();
    const mappings: Mapping[] = [],
      notes: string[] = [],
      warnings = [...result.data.warnings];
    for (const item of result.data.bindings) {
      const target = template[item.nodeId]?.inputs;
      if (!target || !Object.hasOwn(target, item.input)) {
        warnings.push(`忽略不存在的输入：${item.nodeId}.${item.input}`);
        continue;
      }
      if (item.referenceIndex !== undefined && item.source !== 'referenceImages') {
        warnings.push(`忽略普通参数上的参考图索引：${item.nodeId}.${item.input}`);
        continue;
      }
      if (/api[_-]?key|authorization|access[_-]?token|password|secret/i.test(item.input)) {
        warnings.push(`保留凭据输入：${item.nodeId}.${item.input}`);
        continue;
      }
      const value = target[item.input],
        key = JSON.stringify([item.nodeId, item.input]);
      if (
        Array.isArray(value) &&
        value.length === 2 &&
        typeof value[0] === 'string' &&
        typeof value[1] === 'number' &&
        Object.hasOwn(template, value[0])
      ) {
        warnings.push(`保留节点连线：${item.nodeId}.${item.input}`);
        continue;
      }
      if (seen.has(key)) {
        warnings.push(`忽略重复目标：${item.nodeId}.${item.input}`);
        continue;
      }
      if (item.source === 'referenceImages' && item.referenceIndex === undefined) {
        warnings.push(`参考图绑定缺少索引：${item.nodeId}.${item.input}`);
        continue;
      }
      if (item.transform === 'secondsToFrames' && item.source !== 'durationSeconds') {
        warnings.push(`忽略不适用的秒帧转换：${item.nodeId}.${item.input}`);
        continue;
      }
      seen.add(key);
      const { reason, ...mapping } = item;
      mappings.push(mapping);
      if (reason) notes.push(`${item.nodeId}.${item.input}：${reason}`);
    }
    return { mappings, warnings, notes, modelName: model.name || model.model };
  }
}
