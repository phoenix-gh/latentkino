import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openDatabase, type StudioDb } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { SettingsService } from '../../src/features/settings/service';
import { AuthoringService } from '../../src/features/authoring/service';
import { ContinuousAuthoringService } from '../../src/features/continuous/authoring';
import { AssetService } from '../../src/features/assets/service';
import { builtinAdapters } from '../../src/features/prompts/adapter-catalog';
import {
  adapterTemplatePath,
  workflowAdapterId,
} from '../../src/features/prompts/adapter-templates';
import { DESCRIPTION_OUTPUT_CONTRACT } from '../../src/features/prompts/operations';
import { BUILTIN_ADAPTER_IDS } from '../../src/shared/prompt-adapter';

let root: string;
let db: StudioDb;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'mk-prompt-adapters-'));
  db = openDatabase(join(root, 'db.sqlite'));
});

afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

test('内置写法对每种支持的生成方式都有改写模板文件', () => {
  for (const adapter of builtinAdapters())
    for (const mode of adapter.modes) {
      expect(adapter.rewrites[mode]).toBeDefined();
      expect(adapterTemplatePath(adapter.id, mode)).toMatch(/^adapters\/.+\.md$/);
    }
  // H3 的四种首尾帧类型共用一份指南，参考生视频使用单独的模板。
  expect(adapterTemplatePath(BUILTIN_ADAPTER_IDS.h3, 'I2VA')).toBe(
    'adapters/minimax-h3/rewrite.md',
  );
  expect(adapterTemplatePath(BUILTIN_ADAPTER_IDS.h3, 'Reference')).toBe(
    'adapters/minimax-h3/Reference.md',
  );
  expect(adapterTemplatePath(BUILTIN_ADAPTER_IDS.genericVideo, 'I2VA')).toBe(
    'adapters/generic-video/rewrite.md',
  );
});

test('写法跟随工作流：指定优先，其次按 MiniMax H3 节点识别，否则为通用视频', () => {
  const h3Template = { '1': { class_type: 'MiniMaxH3ReferenceToVideo', inputs: {} } };
  const otherTemplate = { '1': { class_type: 'KSampler', inputs: {} } };
  expect(workflowAdapterId()).toBe(BUILTIN_ADAPTER_IDS.genericVideo);
  expect(workflowAdapterId({ template: otherTemplate })).toBe(BUILTIN_ADAPTER_IDS.genericVideo);
  expect(workflowAdapterId({ template: h3Template })).toBe(BUILTIN_ADAPTER_IDS.h3);
  expect(
    workflowAdapterId({
      template: h3Template,
      promptAdapterId: BUILTIN_ADAPTER_IDS.genericVideo,
    }),
  ).toBe(BUILTIN_ADAPTER_IDS.genericVideo);
  // 指定了已不存在的写法时按识别结果处理。
  expect(workflowAdapterId({ template: h3Template, promptAdapterId: 'removed' })).toBe(
    BUILTIN_ADAPTER_IDS.h3,
  );
});

test('分镜段落：写描述只要求中文描述，适配按工作流的写法改写并写回最终提示词', async () => {
  const projects = new ProjectService(db);
  const settings = new SettingsService(db, root, { get: () => '', set: () => {} });
  settings.saveProvider({
    name: 'mock',
    baseUrl: 'http://localhost/v1',
    headers: [],
    enabled: true,
    models: [{ id: 'm', model: 'm', name: 'm', timeoutMs: 1000 }],
  });
  const project = projects.create({ name: 'P' });
  const created = projects.createVideo({ projectId: project.id, title: 'V', brief: '门' });
  db.put(
    'video',
    created.id,
    { ...created, stageStates: { assets: 'confirmed' } },
    created.revision,
  );
  const generate = vi.fn(async (): Promise<string> => '');
  const author = new AuthoringService(db, projects, settings, { generate } as any);
  author.save({ videoId: created.id, stage: 'plan', content: [] });
  let segment = projects.workspace(created.id).segments[0];
  segment = projects.saveSegment({ ...segment, generationMode: 'T2VA', description: '女孩推门' });
  const systemOf = () => (generate.mock.calls.at(-1) as any)[2][0].content as string;
  const taskOf = () => {
    const content = (generate.mock.calls.at(-1) as any)[2][1].content;
    return typeof content === 'string' ? content : content[0].text;
  };

  generate.mockResolvedValueOnce('  女孩缓慢推开木门，门缝透出暖光。  ');
  segment = await author.generatePrompts({
    videoId: created.id,
    segmentId: segment.id,
    step: 'describe',
  });
  expect(segment.prompts.description).toBe('女孩缓慢推开木门，门缝透出暖光。');
  expect(segment.prompts.zh).toBe('');
  expect(systemOf()).toContain(DESCRIPTION_OUTPUT_CONTRACT);

  // 没有视频工作流时使用“通用视频”写法。
  generate.mockResolvedValueOnce(JSON.stringify({ zh: '中文最终', en: 'English final' }));
  segment = await author.generatePrompts({
    videoId: created.id,
    segmentId: segment.id,
    step: 'adapt',
  });
  expect(systemOf()).toContain('你是视频提示词改写助手');
  expect(taskOf()).toContain('女孩缓慢推开木门，门缝透出暖光。');
  expect(segment.prompts).toMatchObject({ zh: '中文最终', en: 'English final' });
  expect(segment.prompts.description).toBe('女孩缓慢推开木门，门缝透出暖光。');

  // 描述为空时适配退回镜头描述，与旧版直接按镜头描述编写 H3 提示词一致。
  segment = projects.saveSegment({ ...segment, prompts: { ...segment.prompts, description: '' } });
  generate.mockResolvedValueOnce(JSON.stringify({ zh: '回退', en: 'Fallback' }));
  await author.generatePrompts({ videoId: created.id, segmentId: segment.id, step: 'adapt' });
  expect(taskOf()).toContain('女孩推门');

  await expect(
    author.generatePrompts({
      videoId: created.id,
      segmentId: segment.id,
      step: 'oneStep' as 'adapt',
    }),
  ).rejects.toMatchObject({ code: 'INVALID_EXECUTION' });
});

test('持续镜头首段：先写描述不带模型规范，再按 MiniMax H3 工作流的写法适配', async () => {
  const projects = new ProjectService(db);
  const project = projects.create({ name: 'P' });
  const video = projects.createVideo({
    projectId: project.id,
    title: 'C',
    brief: '森林小路持续向前',
    productionMode: 'continuous',
  });
  db.put('workflow', 'wf', {
    enabled: true,
    outputType: 'video',
    modes: ['T2VA'],
    template: { '1': { class_type: 'MiniMaxH3TextToVideo', inputs: {} } },
  });
  const generate = vi.fn(async (): Promise<string> => '');
  const author = new ContinuousAuthoringService(
    db,
    projects,
    { resolveModel: () => ({ provider: {}, model: {} }) } as any,
    { generate } as any,
    new AssetService(db, join(root, 'media')),
  );
  const base = {
    videoId: video.id,
    operation: 'continuous:first' as const,
    workflowId: 'wf',
    segmentId: projects.workspace(video.id).segments[0].id,
  };

  generate.mockResolvedValueOnce('沿着林间小路缓慢推进。');
  const described = await author.generate({ ...base, step: 'describe' });
  expect(described.applied).toBe(true);
  const describeSystem = (generate.mock.calls.at(-1) as any)[2][0].content as string;
  expect(describeSystem).toContain(DESCRIPTION_OUTPUT_CONTRACT);
  expect(describeSystem).not.toContain('MiniMax H3 T2VA');
  expect(projects.workspace(video.id).segments[0].prompts.description).toBe(
    '沿着林间小路缓慢推进。',
  );

  generate.mockResolvedValueOnce(JSON.stringify({ zh: '最终', en: 'Final' }));
  const preview = await author.preview({ ...base, step: 'adapt' });
  expect(preview.template).toMatchObject({ path: 'adapters/minimax-h3/rewrite.md' });
  const adapted = await author.generate({ ...base, step: 'adapt' });
  expect(adapted.applied).toBe(true);
  const adaptTask = (generate.mock.calls.at(-1) as any)[2][1].content as string;
  expect(adaptTask).toContain('沿着林间小路缓慢推进。');
  expect(projects.workspace(video.id).segments[0].prompts).toMatchObject({
    zh: '最终',
    en: 'Final',
  });
});
