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
import { PromptPresetService } from '../../src/features/prompts/preset-service';
import { PromptAdapterService } from '../../src/features/prompts/adapter-service';
import { PromptRunService } from '../../src/features/prompts/run-service';
import { builtinAdapters } from '../../src/features/prompts/adapter-catalog';
import { DESCRIPTION_OUTPUT_CONTRACT } from '../../src/features/prompts/operations';
import { BUILTIN_ADAPTER_IDS, MIGRATED_H3_ADAPTER_ID } from '../../src/shared/prompt-adapter';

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

const versionOf = (adapterId: string, version = 1) => `${adapterId}:v${version}`;

test('内置适配器只有视频改写模板，每种生成类型都有', () => {
  const adapters = new PromptAdapterService(db).list();
  expect(adapters.map((adapter) => adapter.id)).toEqual([
    BUILTIN_ADAPTER_IDS.genericVideo,
    BUILTIN_ADAPTER_IDS.h3,
  ]);
  for (const adapter of adapters) {
    expect(adapter.outputType).toBe('video');
    expect(Object.keys(adapter.versions[0].rewrites)).toEqual(adapter.modes);
  }
});

test('内置文字变化时追加新版本，代码中已移除的内置适配器被归档', () => {
  const genericId = BUILTIN_ADAPTER_IDS.genericVideo;
  const outdated = { systemPrompt: '旧版 {{model_guide}}', taskPrompt: '{{source_description}}' };
  db.put('prompt_adapter', genericId, {
    name: '通用视频',
    description: '旧',
    outputType: 'video',
    modes: ['T2VA'],
    builtin: true,
  });
  db.put(
    'prompt_adapter_version',
    versionOf(genericId),
    { adapterId: genericId, version: 1, guides: { T2VA: '旧规范' }, rewrites: { T2VA: outdated } },
    0,
    genericId,
  );
  db.put('prompt_adapter', 'builtin:adapter:generic-image', {
    name: '通用图片',
    description: '',
    outputType: 'image',
    modes: [],
    builtin: true,
  });
  const adapters = new PromptAdapterService(db);
  const generic = adapters.list().find((adapter) => adapter.id === genericId)!;
  const expected = builtinAdapters().find((adapter) => adapter.id === genericId)!;
  expect(generic.versions.map((version) => version.version)).toEqual([1, 2]);
  expect(generic.versions[1].rewrites).toEqual(expected.rewrites);
  expect(generic.modes).toEqual(expected.modes);
  expect(adapters.get({ versionId: versionOf(genericId) }).version.rewrites.T2VA).toEqual(outdated);
  expect(adapters.list().map((adapter) => adapter.id)).not.toContain(
    'builtin:adapter:generic-image',
  );
  // 再次读取不会重复追加版本。
  const again = adapters.list().find((adapter) => adapter.id === genericId)!;
  expect(again.versions.map((version) => version.version)).toEqual([1, 2]);
});

test('旧版全局 H3 自定义模板迁移为用户适配器，变量改为当前段含义，只迁移一次且保留原记录', () => {
  const custom = {
    systemPrompt: 'My H3 guide',
    taskPrompt: 'Duration: {{target_seconds}}\n{{brief}}',
  };
  db.put('preference', 'llm-template:h3:T2VA', custom, 0);
  const adapters = new PromptAdapterService(db);
  const migrated = adapters.list().find((adapter) => adapter.id === MIGRATED_H3_ADAPTER_ID)!;
  expect(migrated.builtin).toBe(false);
  expect(migrated.versions).toHaveLength(1);
  const builtin = adapters.get({ versionId: versionOf(BUILTIN_ADAPTER_IDS.h3) }).version;
  expect(migrated.versions[0].rewrites.T2VA).toEqual({
    systemPrompt: 'My H3 guide',
    taskPrompt: 'Duration: {{segment_seconds}}\n{{source_description}}',
  });
  expect(migrated.versions[0].rewrites.I2VA).toEqual(builtin.rewrites.I2VA);
  db.put('preference', 'llm-template:h3:T2VA', { systemPrompt: 'changed', taskPrompt: '' }, 1);
  expect(
    adapters.list().find((adapter) => adapter.id === MIGRATED_H3_ADAPTER_ID)!.versions,
  ).toHaveLength(1);
  expect(db.get('preference', 'llm-template:h3:T2VA')).toBeTruthy();
});

test('已有用户适配器中的 brief / target_seconds 一次性改名为当前段变量，之后不再改写', () => {
  const adapterId = 'user-adapter';
  const old = {
    systemPrompt: '时长 {{ target_seconds }}',
    taskPrompt: '{{brief}} / {{video_brief}}',
  };
  db.put('prompt_adapter', adapterId, {
    name: '旧适配器',
    description: '',
    outputType: 'video',
    modes: ['T2VA'],
    builtin: false,
  });
  db.put(
    'prompt_adapter_version',
    versionOf(adapterId),
    { adapterId, version: 1, rewrites: { T2VA: old } },
    0,
    adapterId,
  );
  const adapters = new PromptAdapterService(db);
  const migrated = adapters.list().find((adapter) => adapter.id === adapterId)!;
  expect(migrated.versions.map((version) => version.rewrites.T2VA)).toEqual([
    old,
    {
      systemPrompt: '时长 {{segment_seconds}}',
      taskPrompt: '{{source_description}} / {{video_brief}}',
    },
  ]);
  // 迁移后有意使用全片含义的 brief 不会被再次改写。
  const saved = adapters.saveVersion({
    adapterId,
    expectedRevision: migrated.revision,
    rewrites: { T2VA: { systemPrompt: '全片：{{brief}}', taskPrompt: '{{source_description}}' } },
  });
  adapters.list();
  expect(adapters.get({ versionId: saved.versions.at(-1)!.id }).version.version).toBe(3);
  expect(adapters.list().find((adapter) => adapter.id === adapterId)!.versions).toHaveLength(3);
});

test('没有自定义 H3 模板时不创建迁移适配器', () => {
  const ids = new PromptAdapterService(db).list().map((adapter) => adapter.id);
  expect(ids).not.toContain(MIGRATED_H3_ADAPTER_ID);
});

test('复制、保存新版本、校验与归档', () => {
  const adapters = new PromptAdapterService(db);
  const builtinVersionId = versionOf(BUILTIN_ADAPTER_IDS.genericVideo);
  const copy = adapters.create({ sourceVersionId: builtinVersionId, name: '  Wan 2.5  ' });
  expect(copy.name).toBe('Wan 2.5');
  const source = adapters.get({ versionId: builtinVersionId }).version;
  expect(copy.versions[0].rewrites).toEqual(source.rewrites);

  const rewrites = {
    ...copy.versions[0].rewrites,
    T2VA: { systemPrompt: 'Wan T2V', taskPrompt: '{{source_description}} / {{segment_seconds}}' },
  };
  const saved = adapters.saveVersion({
    adapterId: copy.id,
    expectedRevision: copy.revision,
    rewrites,
  });
  expect(saved.versions.map((version) => version.version)).toEqual([1, 2]);
  expect(saved.versions[0].rewrites.T2VA).toEqual(source.rewrites.T2VA);
  expect(saved.versions[1].rewrites.T2VA).toEqual(rewrites.T2VA);

  expect(() =>
    adapters.saveVersion({
      adapterId: copy.id,
      expectedRevision: saved.revision,
      rewrites: { ...rewrites, T2VA: { systemPrompt: '{{model_guide}}', taskPrompt: '' } },
    }),
  ).toThrow(expect.objectContaining({ code: 'UNKNOWN_PLACEHOLDER' }));
  expect(() =>
    adapters.saveVersion({
      adapterId: copy.id,
      expectedRevision: saved.revision,
      rewrites: { ...rewrites, I2VA: undefined },
    }),
  ).toThrow(expect.objectContaining({ code: 'INVALID_ADAPTER' }));
  expect(() =>
    adapters.saveVersion({
      adapterId: BUILTIN_ADAPTER_IDS.h3,
      expectedRevision: 1,
      rewrites,
    }),
  ).toThrow(expect.objectContaining({ code: 'BUILTIN_READONLY' }));

  const archived = adapters.archive({ adapterId: copy.id, expectedRevision: saved.revision });
  expect(archived.archived).toBe(true);
  expect(adapters.list().map((adapter) => adapter.id)).not.toContain(copy.id);
  expect(adapters.get({ versionId: saved.versions[1].id }).version.version).toBe(2);
});

test('预选：默认用迁移得到的“我的 H3”或内置 H3；记住上次选择，归档后回退', () => {
  const projects = new ProjectService(db);
  const project = projects.create({ name: 'P' });
  const video = projects.createVideo({ projectId: project.id, title: 'V' });
  const runs = new PromptRunService(db);
  const generic = versionOf(BUILTIN_ADAPTER_IDS.genericVideo);
  const choice = (operation = 'promptGeneration') => runs.choice({ videoId: video.id, operation });
  expect(choice()).toEqual({ adapterVersionId: versionOf(BUILTIN_ADAPTER_IDS.h3) });

  const adapters = new PromptAdapterService(db);
  const copy = adapters.create({ sourceVersionId: generic, name: '我的' });
  runs.remember({
    videoId: video.id,
    operation: 'promptGeneration',
    adapterVersionId: copy.versions[0].id,
  });
  expect(choice()).toEqual({ adapterVersionId: copy.versions[0].id });
  expect(choice('continuous:first').adapterVersionId).toBe(versionOf(BUILTIN_ADAPTER_IDS.h3));
  adapters.archive({ adapterId: copy.id, expectedRevision: copy.revision });
  expect(choice()).toEqual({ adapterVersionId: versionOf(BUILTIN_ADAPTER_IDS.h3) });
});

test('预选：存在迁移得到的“我的 H3”时优先使用', () => {
  db.put(
    'preference',
    'llm-template:h3:I2VA',
    { systemPrompt: 'mine', taskPrompt: '{{brief}}' },
    0,
  );
  const projects = new ProjectService(db);
  const project = projects.create({ name: 'P' });
  const video = projects.createVideo({ projectId: project.id, title: 'V' });
  expect(
    new PromptRunService(db).choice({ videoId: video.id, operation: 'promptGeneration' }),
  ).toEqual({
    adapterVersionId: versionOf(MIGRATED_H3_ADAPTER_ID),
  });
});

test('分镜段落：写描述只要求中文描述，适配用改写模板并写回最终提示词', async () => {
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
  const adapterVersionId = versionOf(BUILTIN_ADAPTER_IDS.genericVideo);

  generate.mockResolvedValueOnce('  女孩缓慢推开木门，门缝透出暖光。  ');
  segment = await author.generatePrompts({
    videoId: created.id,
    segmentId: segment.id,
    step: 'describe',
  });
  expect(segment.prompts.description).toBe('女孩缓慢推开木门，门缝透出暖光。');
  expect(segment.prompts.zh).toBe('');
  expect(systemOf()).toContain(DESCRIPTION_OUTPUT_CONTRACT);

  generate.mockResolvedValueOnce(JSON.stringify({ zh: '中文最终', en: 'English final' }));
  segment = await author.generatePrompts({
    videoId: created.id,
    segmentId: segment.id,
    step: 'adapt',
    adapterVersionId,
  });
  expect(systemOf()).toContain('你是视频提示词改写助手');
  expect(taskOf()).toContain('女孩缓慢推开木门，门缝透出暖光。');
  expect(segment.prompts).toMatchObject({ zh: '中文最终', en: 'English final' });
  expect(segment.prompts.description).toBe('女孩缓慢推开木门，门缝透出暖光。');
  expect(
    new PromptRunService(db).choice({ videoId: created.id, operation: 'promptGeneration' }),
  ).toEqual({ adapterVersionId });

  // 描述为空时适配退回镜头描述，与旧版直接按镜头描述编写 H3 提示词一致。
  segment = projects.saveSegment({ ...segment, prompts: { ...segment.prompts, description: '' } });
  generate.mockResolvedValueOnce(JSON.stringify({ zh: '回退', en: 'Fallback' }));
  await author.generatePrompts({
    videoId: created.id,
    segmentId: segment.id,
    step: 'adapt',
    adapterVersionId,
  });
  expect(taskOf()).toContain('女孩推门');

  await expect(
    author.generatePrompts({ videoId: created.id, segmentId: segment.id, step: 'adapt' }),
  ).rejects.toMatchObject({ code: 'ADAPTER_REQUIRED' });
  await expect(
    author.generatePrompts({
      videoId: created.id,
      segmentId: segment.id,
      step: 'oneStep' as 'adapt',
      adapterVersionId,
    }),
  ).rejects.toMatchObject({ code: 'INVALID_EXECUTION' });
});

test('持续镜头首段：先写描述不带模型规范，再适配并记住适配器', async () => {
  const projects = new ProjectService(db);
  const project = projects.create({ name: 'P' });
  const video = projects.createVideo({
    projectId: project.id,
    title: 'C',
    brief: '森林小路持续向前',
    productionMode: 'continuous',
  });
  const presets = new PromptPresetService(db);
  presets.initializeVideo(video.id);
  db.put('workflow', 'wf', {
    enabled: true,
    outputType: 'video',
    modes: ['T2VA'],
  });
  const generate = vi.fn(async (): Promise<string> => '');
  const author = new ContinuousAuthoringService(
    db,
    projects,
    { resolveModel: () => ({ provider: {}, model: {} }) } as any,
    { generate } as any,
    new AssetService(db, join(root, 'media')),
    presets,
  );
  const base = {
    videoId: video.id,
    operation: 'continuous:first' as const,
    workflowId: 'wf',
    segmentId: projects.workspace(video.id).segments[0].id,
  };
  const h3 = versionOf(BUILTIN_ADAPTER_IDS.h3);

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
  const adapted = await author.generate({ ...base, step: 'adapt', adapterVersionId: h3 });
  expect(adapted.applied).toBe(true);
  const adaptTask = (generate.mock.calls.at(-1) as any)[2][1].content as string;
  expect(adaptTask).toContain('沿着林间小路缓慢推进。');
  expect(projects.workspace(video.id).segments[0].prompts).toMatchObject({
    zh: '最终',
    en: 'Final',
  });
  expect(
    new PromptRunService(db).choice({ videoId: video.id, operation: 'continuous:first' }),
  ).toEqual({ adapterVersionId: h3 });
});
