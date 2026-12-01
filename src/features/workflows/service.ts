import { validateAspectRatioMapping, validateResolutionMapping } from './compiler';
import { listBindingTargets, validateListBinding } from './list-bindings';
import { detectOutputNodes } from './template-nodes';
import {
  applyDependencyEdits,
  dependencyEdits,
  dependencySchema,
  detectModelDependencies,
} from './model-dependencies';
import { randomUUID } from 'node:crypto';
import type { StudioDb } from '../../storage/database';
import { adapterOptions } from '../prompts/adapter-templates';
import { normalizeAudioCapabilities } from './audio-capabilities';
import { assert, type Workflow, type ComfyService } from '../../shared/domain';
import { deleteWorkflowConfiguration } from './deletion';
import { canvasSchema } from './canvas-workflow';
export class WorkflowService {
  constructor(private db: StudioDb) {}
  save(
    input: Partial<Workflow> & Pick<Workflow, 'name' | 'outputType' | 'template' | 'mappings'>,
  ): Workflow {
    assert(input.name.trim(), 'INVALID_NAME');
    if (input.sourceCanvas)
      assert(
        canvasSchema.safeParse(input.sourceCanvas).success,
        'INVALID_WORKFLOW',
        '工作流画布格式无效。',
      );
    const serviceId = input.serviceId || undefined;
    if (serviceId) {
      const service = this.db.require<ComfyService>('comfy_service', serviceId);
      assert(!service.deletedAt, 'SERVICE_REMOVED', '此连接已删除，请重新选择 ComfyUI 服务。');
    }
    assert(
      input.template &&
        typeof input.template === 'object' &&
        !Array.isArray(input.template) &&
        !('nodes' in input.template),
      'INVALID_WORKFLOW',
      '请使用 ComfyUI 的 API 格式工作流。',
    );
    const nodes = Object.entries(input.template);
    assert(
      nodes.length &&
        nodes.every(
          ([, n]) => typeof n.class_type === 'string' && n.inputs && typeof n.inputs === 'object',
        ),
      'INVALID_WORKFLOW',
      '工作流节点格式不正确。',
    );
    for (const m of input.mappings)
      assert(
        input.template[m.nodeId] && Object.hasOwn(input.template[m.nodeId].inputs, m.input),
        'INVALID_MAPPING',
        `节点 ${m.nodeId} 输入 ${m.input} 不存在。`,
      );
    for (const mapping of input.mappings) {
      validateAspectRatioMapping(mapping);
      validateResolutionMapping(mapping, input.template[mapping.nodeId].inputs[mapping.input]);
    }
    const listBindings = input.listBindings ?? [];
    for (const binding of listBindings) validateListBinding(input.template, binding);
    const listTargets = listBindingTargets(input.template, listBindings);
    const conflict = input.mappings.find((mapping) => listTargets.covers(mapping));
    assert(
      !conflict,
      'INVALID_MAPPING',
      `节点 ${conflict?.nodeId} 已由参考素材列表管理，请移除该单项绑定。`,
    );
    // 未勾选任何成品节点时按保存类节点自动识别。
    const outputNodes = input.outputNodes?.length
      ? input.outputNodes
      : detectOutputNodes(input.template);
    assert(
      outputNodes.length && outputNodes.every((id) => input.template[id]),
      'INVALID_OUTPUT',
      '请选择实际成品输出节点。',
    );
    const max = input.maxSeconds ?? 10;
    const min = input.minSeconds ?? 1;
    assert(
      Number.isFinite(max) && Number.isFinite(min) && min > 0 && max >= min,
      'INVALID_DURATION',
      '工作流时长范围不正确。',
    );
    assert(
      (input.durationOptions ?? []).every((n) => Number.isFinite(n) && n >= min && n <= max),
      'INVALID_DURATION',
      '可选时长必须处于工作流时长范围内。',
    );
    assert(
      [input.widthMultiple, input.heightMultiple].every(
        (n) => n === undefined || (Number.isInteger(n) && n > 0),
      ),
      'INVALID_SPEC',
      '尺寸倍数必须为正整数。',
    );
    assert(
      Number.isInteger(input.maxReferences ?? 4) && (input.maxReferences ?? 4) >= 0,
      'REFERENCE_LIMIT',
    );
    assert(['image', 'video', 'audio'].includes(input.outputType), 'INVALID_OUTPUT');
    assert(
      !input.runningHubWorkflowId || /^\d+$/.test(input.runningHubWorkflowId),
      'INVALID_WORKFLOW_ID',
      'RunningHub 工作流 ID 应为一串数字。',
    );
    assert(
      !input.promptAdapterId || adapterOptions().some((item) => item.id === input.promptAdapterId),
      'ADAPTER_NOT_FOUND',
      '请选择可用的提示词写法。',
    );
    const audioCapabilities = normalizeAudioCapabilities(input.outputType, input.audioCapabilities);
    const value = {
      ...input,
      serviceId,
      audioCapabilities,
      modes: input.modes ?? ['I2VA'],
      listBindings,
      maxSeconds: input.maxSeconds ?? 10,
      minSeconds: input.minSeconds ?? 1,
      durationOptions: input.durationOptions ?? [],
      maxReferences: input.maxReferences ?? 4,
      continuation: input.continuation ?? false,
      enabled: true,
      outputNodes,
    };
    const detected = detectModelDependencies(input.template, outputNodes);
    let dependencies = input.modelDependencies ?? detected;
    if (input.id) {
      const old = this.db.require<Workflow>('workflow', input.id);
      assert(old.enabled, 'WORKFLOW_DISABLED', '工作流已删除，请重新创建。');
      assert(
        old.revision === input.revision,
        'REVISION_CONFLICT',
        '工作流已更新，请重新打开后编辑。',
      );
      if (!input.modelDependencies && old.modelDependencies)
        dependencies = applyDependencyEdits(
          detected,
          dependencyEdits(
            detectModelDependencies(old.template, old.outputNodes),
            old.modelDependencies,
          ),
        );
    }
    const parsed = dependencySchema.array().safeParse(dependencies);
    assert(parsed.success, 'INVALID_MODEL_DEPENDENCY', '请检查依赖模型的分类和文件名。');
    value.modelDependencies = applyDependencyEdits(parsed.data, { added: [], removed: [] });
    // 已有任务使用独立快照，编辑当前工作流不会改写历史请求。
    return this.db.put('workflow', input.id ?? randomUUID(), value, input.id ? input.revision : 0)
      .data as Workflow;
  }
  remove(input: { workflowId: string; revision: number }): Workflow {
    return deleteWorkflowConfiguration(this.db, input.workflowId, input.revision);
  }
}
