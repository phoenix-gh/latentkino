import { describe, expect, it } from 'vitest';
import type { Workflow } from '../../src/shared/domain';
import {
  buildWorkflowExportFileName,
  parsePortableWorkflow,
  PORTABLE_WORKFLOW_SCHEMA,
  serializePortableWorkflow,
} from '../../src/features/workflows/portable-workflow';

const SAMPLE_WORKFLOW: Workflow = {
  id: 'wf-local-1',
  revision: 4,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-02T00:00:00.000Z',
  name: 'Wan2.2 角色一致性 / I2V',
  serviceId: 'srv-local-8188',
  outputType: 'video',
  modes: ['I2VA', 'Reference'],
  template: {
    '1': {
      class_type: 'UNETLoader',
      inputs: { unet_name: 'wan2.2_fp8.safetensors' },
    },
    '2': {
      class_type: 'SaveVideo',
      inputs: { video: ['1', 0] },
    },
  },
  mappings: [{ source: 'prompt', nodeId: '1', input: 'prompt', transform: 'identity' }],
  modelDependencies: [{ name: 'wan2.2_fp8.safetensors', category: 'diffusion_models' }],
  outputNodes: ['2'],
  maxSeconds: 8,
  minSeconds: 2,
  durationOptions: [4, 6, 8],
  maxReferences: 3,
  widthMultiple: 16,
  heightMultiple: 16,
  continuation: true,
  enabled: true,
  promptAdapterId: 'wan22',
};

describe('portable-workflow', () => {
  it('序列化时剔除本机实体字段并可完整还原导入', () => {
    const serialized = serializePortableWorkflow(SAMPLE_WORKFLOW);
    const raw = JSON.parse(serialized) as Record<string, unknown>;

    expect(raw.schemaVersion).toBe(PORTABLE_WORKFLOW_SCHEMA);
    expect(raw.id).toBeUndefined();
    expect(raw.serviceId).toBeUndefined();
    expect(raw.revision).toBeUndefined();

    const imported = parsePortableWorkflow(serialized);
    expect(imported).not.toBeNull();
    expect(imported?.name).toBe(SAMPLE_WORKFLOW.name);
    expect(imported?.serviceId).toBeUndefined();
    expect(imported?.mappings).toEqual(SAMPLE_WORKFLOW.mappings);
    expect(imported?.modelDependencies).toEqual(SAMPLE_WORKFLOW.modelDependencies);
    expect(imported?.outputNodes).toEqual(['2']);
    expect(imported?.durationOptions).toEqual([4, 6, 8]);
    expect(imported?.promptAdapterId).toBe('wan22');
  });

  it('普通 ComfyUI API JSON 不误判为可移植配置包', () => {
    const plainApiJson = JSON.stringify({
      '1': { class_type: 'UNETLoader', inputs: { unet_name: 'wan2.2_fp8.safetensors' } },
    });
    expect(parsePortableWorkflow(plainApiJson)).toBeNull();
  });

  it('清洗导出文件名中的非法路径字符', () => {
    expect(buildWorkflowExportFileName('Wan2.2: 角色/分镜 * 预览')).toBe(
      'Wan2.2-角色-分镜-预览.json',
    );
    expect(buildWorkflowExportFileName('   ')).toBe('mk-workflow.json');
  });
});
