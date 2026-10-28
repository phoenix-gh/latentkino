import { afterEach, beforeEach, expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openDatabase, type StudioDb } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { PromptPresetService } from '../../src/features/prompts/preset-service';
import { AssetTemplateService } from '../../src/features/prompts/asset-template-service';
import { AssetService } from '../../src/features/assets/service';
import { GENERAL_SCHEME_ID, builtinSchemes } from '../../src/features/prompts/scheme-catalog';
import { BUILTIN_ASSET_TEMPLATES } from '../../src/features/prompts/asset-template-catalog';
import { OPERATIONS } from '../../src/features/prompts/operations';
import type { Project } from '../../src/shared/domain';

let root: string;
let db: StudioDb;
let projects: ProjectService;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'mk-creative-schemes-'));
  db = openDatabase(join(root, 'db.sqlite'));
  projects = new ProjectService(db);
});

afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

test('内置“通用”方案来自文件，包含两种制作方式的创作环节与翻译', () => {
  const general = builtinSchemes().find((scheme) => scheme.id === GENERAL_SCHEME_ID)!;
  expect(general.directory).toBe('schemes/general');
  for (const key of ['script', 'promptGeneration', 'continuous:first', 'translate'] as const)
    expect(general.bundle.operations[key]).toEqual(OPERATIONS[key].defaults);
  expect(general.bundle.productionMode).toBeUndefined();
  expect(Object.keys(general.bundle.operations).some((key) => key.startsWith('h3:'))).toBe(false);
});

test('列表只显示未归档方案；已有数据库中的旧内置套装归档但仍可读取', () => {
  // 模拟第 3 期之前创建的旧内置套装；新数据库不再创建它们。
  db.put('prompt_preset', 'builtin:storyboard', {
    name: '分镜制作 · 现有模板',
    description: '内置方案',
    builtin: true,
    productionMode: 'storyboard',
  });
  db.put(
    'prompt_preset_version',
    'builtin:storyboard:v1',
    { presetId: 'builtin:storyboard', bundle: { schemaVersion: 1, operations: {} } },
    0,
    'builtin:storyboard',
  );
  const presets = new PromptPresetService(db);
  const listed = presets.list().map((preset) => preset.id);
  expect(listed).toContain(GENERAL_SCHEME_ID);
  expect(listed).not.toContain('builtin:storyboard');
  expect(listed).not.toContain('builtin:continuous');
  expect(presets.list('continuous').map((preset) => preset.id)).toContain(GENERAL_SCHEME_ID);
  expect(presets.getVersion('builtin:storyboard:v1').presetId).toBe('builtin:storyboard');
});

test('内置方案内容与文件不同时追加新版本，旧版本保留', () => {
  const general = builtinSchemes().find((scheme) => scheme.id === GENERAL_SCHEME_ID)!;
  const outdated = {
    ...general.bundle,
    operations: { ...general.bundle.operations, script: { systemPrompt: '旧', taskPrompt: '旧' } },
  };
  db.put('prompt_preset', GENERAL_SCHEME_ID, {
    name: general.name,
    description: general.description,
    builtin: true,
  });
  db.put(
    'prompt_preset_version',
    `${GENERAL_SCHEME_ID}:v1`,
    { presetId: GENERAL_SCHEME_ID, bundle: outdated },
    0,
    GENERAL_SCHEME_ID,
  );
  const presets = new PromptPresetService(db);
  expect(presets.latestVersionId(GENERAL_SCHEME_ID)).toBe(`${GENERAL_SCHEME_ID}:v2`);
  expect(presets.getVersion(`${GENERAL_SCHEME_ID}:v1`).bundle.operations.script?.systemPrompt).toBe(
    '旧',
  );
  expect(presets.getVersion(`${GENERAL_SCHEME_ID}:v2`).bundle).toEqual(general.bundle);
  presets.list();
  expect(presets.latestVersionId(GENERAL_SCHEME_ID)).toBe(`${GENERAL_SCHEME_ID}:v2`);
});

test('新建视频默认使用项目方案；方案不适用时回退到通用；视频创建后固定所选版本', () => {
  const presets = new PromptPresetService(db);
  const project = projects.create({ name: 'P' });
  const first = projects.createVideo({ projectId: project.id, title: 'A' });
  const firstConfig = presets.initializeVideo(first.id);
  expect(firstConfig.sourcePresetVersionId).toBe(presets.latestVersionId(GENERAL_SCHEME_ID));

  const edited = presets.saveOperation({
    videoId: first.id,
    operation: 'script',
    systemPrompt: '都市言情脚本',
    taskPrompt: '{{brief}}',
    expectedRevision: firstConfig.revision,
  });
  const saved = presets.saveAs({
    videoId: first.id,
    name: '都市言情',
    expectedRevision: edited.revision,
  });
  const stored = db.require<Project>('project', project.id);
  projects.save({ ...stored, creativeSchemeId: saved.presetId });

  const second = projects.createVideo({ projectId: project.id, title: 'B' });
  const secondConfig = presets.initializeVideo(second.id);
  expect(secondConfig.sourcePresetVersionId).toBe(saved.id);
  expect(secondConfig.bundle.operations.script?.systemPrompt).toBe('都市言情脚本');

  // 另存自通用方案副本的方案适用于所有制作方式。
  const continuous = projects.createVideo({
    projectId: project.id,
    title: 'C',
    productionMode: 'continuous',
  });
  expect(presets.initializeVideo(continuous.id).sourcePresetVersionId).toBe(saved.id);

  // 修改项目默认只影响之后新建的视频。
  const updated = db.require<Project>('project', project.id);
  projects.save({ ...updated, creativeSchemeId: GENERAL_SCHEME_ID });
  expect(presets.getVideo(second.id).sourcePresetVersionId).toBe(saved.id);
});

test('项目默认方案必须存在且未归档', () => {
  const project = projects.create({ name: 'P' });
  const stored = db.require<Project>('project', project.id);
  expect(() => projects.save({ ...stored, creativeSchemeId: 'builtin:storyboard' })).toThrow(
    expect.objectContaining({ code: 'PRESET_NOT_FOUND' }),
  );
  expect(() => projects.save({ ...stored, creativeSchemeId: 'missing' })).toThrow(
    expect.objectContaining({ code: 'PRESET_NOT_FOUND' }),
  );
});

test('视频副本只允许编辑本制作方式的环节与翻译', () => {
  const presets = new PromptPresetService(db);
  const project = projects.create({ name: 'P' });
  const video = projects.createVideo({
    projectId: project.id,
    title: 'C',
    productionMode: 'continuous',
  });
  const config = presets.initializeVideo(video.id);
  const pair = { systemPrompt: '规则', taskPrompt: '{{context_json}}' };
  expect(() =>
    presets.saveOperation({
      videoId: video.id,
      operation: 'script',
      ...pair,
      expectedRevision: config.revision,
    }),
  ).toThrow(expect.objectContaining({ code: 'INVALID_TEMPLATE' }));
  const saved = presets.saveOperation({
    videoId: video.id,
    operation: 'translate',
    systemPrompt: '翻译为{{target_language}}',
    taskPrompt: '{{source_prompt}}',
    expectedRevision: config.revision,
  });
  expect(saved.bundle.operations.translate?.systemPrompt).toBe('翻译为{{target_language}}');
});

test('资产未选择模板时使用所属方案内置模板的最新版本', () => {
  const project = projects.create({ name: 'P' });
  const assets = new AssetService(db, join(root, 'media'));
  const asset = assets.create({ projectId: project.id, type: 'character', name: '小夏' });
  const builtin = BUILTIN_ASSET_TEMPLATES.find(
    (template) => template.id === 'builtin:asset:character:design',
  )!;
  expect(builtin.schemeDirectory).toBe('schemes/general');
  // 模拟早期版本写入的旧内容：内置文件更新后应追加 v2 并被默认使用。
  db.put('asset_template', builtin.id, {
    name: builtin.name,
    description: builtin.description,
    assetType: 'character',
    stage: 'design',
    builtin: true,
  });
  db.put(
    'asset_template_version',
    `${builtin.id}:v1`,
    { templateId: builtin.id, version: 1, systemPrompt: '旧', taskPrompt: '旧' },
    0,
    builtin.id,
  );
  const resolved = new AssetTemplateService(db).resolve({
    projectId: project.id,
    assetId: asset.id,
    stage: 'design',
  });
  expect(resolved.version.id).toBe(`${builtin.id}:v2`);
  expect(resolved.version.systemPrompt).toBe(builtin.systemPrompt);
});

test('内置“产品广告”方案：新建视频与本集、共享资产都使用广告模板', () => {
  const adScheme = builtinSchemes().find((scheme) => scheme.id === 'builtin:scheme:ad')!;
  expect(adScheme.directory).toBe('schemes/ad');
  expect(adScheme.name).toBe('产品广告');
  const presets = new PromptPresetService(db);
  expect(presets.list().map((preset) => preset.id)).toContain(adScheme.id);

  const project = projects.create({ name: '气泡水广告' });
  const stored = db.require<Project>('project', project.id);
  projects.save({ ...stored, creativeSchemeId: adScheme.id });
  const video = projects.createVideo({ projectId: project.id, title: '30 秒竖屏' });
  const config = presets.initializeVideo(video.id);
  expect(config.sourcePresetVersionId).toBe(presets.latestVersionId(adScheme.id));
  expect(config.bundle.operations.script).toEqual(adScheme.bundle.operations.script);
  expect(config.bundle.operations.script?.systemPrompt).toContain('广告');

  const assets = new AssetService(db, join(root, 'media'));
  const templates = new AssetTemplateService(db);
  const product = assets.create({
    projectId: project.id,
    videoId: video.id,
    type: 'prop',
    name: '气泡水',
  });
  expect(
    templates.resolve({ projectId: project.id, assetId: product.id, stage: 'design' }).version
      .templateId,
  ).toBe('builtin-ad:asset:prop:design');
  // 共享资产跟随项目默认方案。
  const shared = assets.create({ projectId: project.id, type: 'character', name: '代言人' });
  expect(
    templates.resolve({ projectId: project.id, assetId: shared.id, stage: 'imagePrompt' }).version
      .templateId,
  ).toBe('builtin-ad:asset:character:imagePrompt');
});
