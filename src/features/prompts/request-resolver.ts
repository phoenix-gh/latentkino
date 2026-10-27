/**
 * 视频副本（创作方案）中环节的请求组装：持续镜头各环节与创作方案编辑器的预览都经由这里。
 * 模板来自视频副本，缺少时使用内置方案；不再读取模型规范，模型写法由两步方式第二步的适配器负责。
 */
import { outputRequirements } from './output-requirements';
import { createHash } from 'node:crypto';
import type { StudioDb } from '../../storage/database';
import { assert, StudioError, type Workflow, type Mode } from '../../shared/domain';
import { MODE_REQUIREMENTS } from '../../shared/generation-modes';
import type { PromptPairTemplate } from './catalog';
import { getOperation } from './operations';
import type { TemplateSource } from './template-source';
import { PromptPresetService } from './preset-service';
import type { PromptOperation, VideoPromptConfig } from './preset-types';
import { renderTemplateTexts } from './template-runtime';
import { promptVariables } from './placeholder-catalog';
import type { PromptValues } from './editor-types';
export type { PromptValues } from './editor-types';
export interface VideoPromptRequestInput {
  videoId: string;
  operation: PromptOperation;
  workflowId?: string;
  generationMode?: Mode;
  values: PromptValues;
  templateOverride?: PromptPairTemplate;
}

function resolveRequestContext(db: StudioDb, input: VideoPromptRequestInput) {
  const presets = new PromptPresetService(db);
  const config = presets.getVideo(input.videoId);
  let workflowRevision: number | undefined;
  if (input.workflowId) {
    // 只确认工作流仍可用且支持本次生成类型；工作流时长限制等由调用方放入变量。
    const workflow = db.require<Workflow>('workflow', input.workflowId);
    workflowRevision = workflow.revision;
    assert(workflow.enabled, 'WORKFLOW_DISABLED', '工作流已移除。');
    assert(
      workflow.outputType === 'image' ||
        !input.generationMode ||
        workflow.modes.includes(input.generationMode),
      'WORKFLOW_INCOMPATIBLE',
      '工作流不支持本次生成类型。',
    );
  }
  const values = {
    ...input.values,
    generation_mode: input.generationMode ?? '',
    mode_requirements: input.generationMode ? MODE_REQUIREMENTS[input.generationMode] : '',
    output_requirements: outputRequirements(input.operation),
  };
  return { presets, config, values, workflowRevision };
}

/** 读取基础变量，供模板编辑器展示当前值；不受模板草稿影响。 */
export function resolveVideoValues(db: StudioDb, input: VideoPromptRequestInput): PromptValues {
  try {
    return resolveRequestContext(db, input).values;
  } catch (error) {
    if (!(error instanceof StudioError) || error.code !== 'WORKFLOW_INCOMPATIBLE') throw error;
    return { ...input.values };
  }
}

/**
 * 视频副本环节的来源：本次草稿 → 已保存的视频副本 → 内置方案。
 * 未保存过副本的视频，以及早期副本缺少的环节（如 continuous:plan），都使用内置方案内容。
 */
function videoTemplateSource(db: StudioDb, input: VideoPromptRequestInput): TemplateSource {
  if (input.templateOverride) return 'override';
  const stored = db.get<VideoPromptConfig>('video_prompt_config', `video-prompt:${input.videoId}`);
  return stored && Object.hasOwn(stored.data.bundle.operations, input.operation)
    ? 'video'
    : 'builtin';
}

export function resolveVideoRequest(db: StudioDb, input: VideoPromptRequestInput) {
  const { presets, config, values, workflowRevision } = resolveRequestContext(db, input);
  const pair = input.templateOverride ?? config.bundle.operations[input.operation];
  assert(pair, 'INVALID_TEMPLATE');
  presets.validate(input.operation, pair, config.bundle);
  const [system, task] = renderTemplateTexts([pair.systemPrompt, pair.taskPrompt], values, {
    allowedVariables: promptVariables(input.operation),
  });
  // 模板或工作流变化后，生成期间返回的结果不应写回（见持续镜头 generate 的过期检查）。
  const operationRevision = createHash('sha256')
    .update(JSON.stringify({ pair, workflowId: input.workflowId, workflowRevision }))
    .digest('hex');
  return {
    messages: [
      { role: 'system' as const, content: system },
      { role: 'user' as const, content: task },
    ],
    configRevision: config.revision,
    operationRevision,
    currentValues: values,
    values,
    template: {
      key: input.operation,
      label: getOperation(input.operation)?.label ?? input.operation,
      revision: config.revision,
      source: videoTemplateSource(db, input),
      customized:
        JSON.stringify(pair) !==
        JSON.stringify(
          presets.getVersion(config.sourcePresetVersionId).bundle.operations[input.operation],
        ),
      sourcePresetVersionId: config.sourcePresetVersionId,
      operationRevision,
      productionMode: config.bundle.productionMode,
    },
  };
}
