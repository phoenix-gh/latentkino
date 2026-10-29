/**
 * 视频环节的请求组装：持续镜头各环节与模板编辑器的预览都经由这里。
 * 模板按视频的创作方案取内置文件，有自定义时使用自定义（ADR-0003）；
 * 模型写法由两步方式第二步的适配器负责。
 */
import { outputRequirements } from './output-requirements';
import { createHash } from 'node:crypto';
import type { StudioDb } from '../../storage/database';
import { assert, StudioError, type Workflow, type Mode } from '../../shared/domain';
import { MODE_REQUIREMENTS } from '../../shared/generation-modes';
import type { PromptPairTemplate } from './catalog';
import { getOperation } from './operations';
import { selectTemplate } from './template-source';
import { validateTemplate } from './overrides';
import type { PromptOperation } from './preset-types';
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
  return { values, workflowRevision };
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

export function resolveVideoRequest(db: StudioDb, input: VideoPromptRequestInput) {
  const { values, workflowRevision } = resolveRequestContext(db, input);
  const selected = selectTemplate(db, input.operation, input.videoId, input.templateOverride);
  const pair = selected.pair;
  validateTemplate(selected.path, pair, db);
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
    operationRevision,
    currentValues: values,
    values,
    template: {
      key: input.operation,
      label: getOperation(input.operation)?.label ?? input.operation,
      revision: 0,
      source: selected.source,
      path: selected.path,
      customized: selected.customized,
      operationRevision,
    },
  };
}
