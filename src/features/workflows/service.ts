import { validateAspectRatioMapping } from './compiler';
import { listBindingTargets, validateListBinding } from './list-bindings';
import { detectOutputNodes } from './template-nodes';
import { randomUUID } from 'node:crypto';
import type { StudioDb } from '../../storage/database';
import { adapterOptions } from '../prompts/adapter-templates';
import {
  assert,
  type Workflow,
  type Project,
  type ImageGenerationTarget,
  type ComfyService,
} from '../../shared/domain';
export class WorkflowService {
  constructor(private db: StudioDb) {}
  save(
    input: Partial<Workflow> & Pick<Workflow, 'name' | 'outputType' | 'template' | 'mappings'>,
  ): Workflow {
    assert(input.name.trim(), 'INVALID_NAME');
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
    for (const mapping of input.mappings) validateAspectRatioMapping(mapping);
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
    assert(['image', 'video'].includes(input.outputType), 'INVALID_OUTPUT');
    assert(
      !input.promptAdapterId || adapterOptions().some((item) => item.id === input.promptAdapterId),
      'ADAPTER_NOT_FOUND',
      '请选择可用的提示词写法。',
    );
    const value = {
      ...input,
      serviceId,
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
    if (input.id) {
      const old = this.db.require<Workflow>('workflow', input.id);
      assert(old.enabled, 'WORKFLOW_DISABLED', '工作流已移除，请先恢复后编辑。');
      assert(
        old.revision === input.revision,
        'REVISION_CONFLICT',
        '工作流已更新，请重新打开后编辑。',
      );
    }
    // Existing jobs retain their own immutable workflow snapshots.
    return this.db.put('workflow', input.id ?? randomUUID(), value, input.id ? input.revision : 0)
      .data as Workflow;
  }
  remove(input: { workflowId: string; revision: number }): Workflow {
    return this.db.transaction(() => {
      const workflow = this.db.require<Workflow>('workflow', input.workflowId);
      assert(
        workflow.revision === input.revision,
        'REVISION_CONFLICT',
        '工作流已更新，请刷新后重试。',
      );
      const removed = this.db.put(
        'workflow',
        workflow.id,
        { ...workflow, enabled: false },
        input.revision,
      ).data as Workflow;
      for (const project of this.db.list<Project>('project')) {
        const usesImageTarget =
          project.imageGeneration?.source === 'workflow' &&
          project.imageGeneration.workflowId === workflow.id;
        if (
          project.imageWorkflowId === workflow.id ||
          project.videoWorkflowId === workflow.id ||
          usesImageTarget
        ) {
          this.db.put(
            'project',
            project.id,
            {
              ...project,
              imageWorkflowId:
                project.imageWorkflowId === workflow.id ? undefined : project.imageWorkflowId,
              videoWorkflowId:
                project.videoWorkflowId === workflow.id ? undefined : project.videoWorkflowId,
              imageGeneration: usesImageTarget ? undefined : project.imageGeneration,
            },
            project.revision,
          );
        }
      }
      const imageDefaults = this.db.get<{ value?: ImageGenerationTarget }>(
        'preference',
        'image-generation-defaults',
      );
      // 清理当前选择即可；已有任务使用自己的快照，恢复工作流也不自动重新绑定项目。
      if (
        imageDefaults?.data.value?.source === 'workflow' &&
        imageDefaults.data.value.workflowId === workflow.id
      ) {
        this.db.put(
          'preference',
          'image-generation-defaults',
          { value: undefined },
          imageDefaults.revision,
        );
      }
      return removed;
    });
  }
  restore(input: { workflowId: string; revision: number }): Workflow {
    const workflow = this.db.require<Workflow>('workflow', input.workflowId);
    return this.db.put('workflow', workflow.id, { ...workflow, enabled: true }, input.revision)
      .data as Workflow;
  }
}
