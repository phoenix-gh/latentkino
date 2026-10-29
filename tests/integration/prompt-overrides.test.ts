import { afterEach, beforeEach, expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openDatabase, type StudioDb } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { AssetService } from '../../src/features/assets/service';
import { AssetTemplateService } from '../../src/features/prompts/asset-template-service';
import {
  PromptOverrideService,
  effectiveTemplate,
  type PromptOverride,
} from '../../src/features/prompts/overrides';
import {
  schemeOptions,
  templateCatalog,
  videoSchemeId,
  videoTemplatePath,
} from '../../src/features/prompts/scheme-templates';
import { resolvePrompt } from '../../src/features/prompts/prompt-resolver';
import { buildPromptExampleValues } from '../../src/features/prompts/placeholder-catalog';
import { GENERAL_SCHEME_ID } from '../../src/features/prompts/scheme-catalog';
import type { Project } from '../../src/shared/domain';
import { requiresStructuredOutput } from '../../src/features/prompts/output-requirements';
import { templateOperation } from '../../src/features/prompts/overrides';

const AD_SCHEME_ID = 'builtin:scheme:ad';

let root: string;
let db: StudioDb;
let projects: ProjectService;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'mk-prompt-overrides-'));
  db = openDatabase(join(root, 'db.sqlite'));
  projects = new ProjectService(db);
});

afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

test('固定结构模板保存时补全输出要求，普通文本模板不自动插入', () => {
  const overrides = new PromptOverrideService(db);
  for (const path of [
    'schemes/general/storyboard.md',
    'schemes/general/continuous-plan.md',
    'tools/workflow-binding.md',
    'adapters/minimax-h3/rewrite.md',
  ]) {
    const saved = overrides.save({
      path,
      systemPrompt: '系统正文',
      taskPrompt: '任务正文',
      expectedRevision: 0,
    });
    expect(saved.outputRequirementsInserted).toBe(true);
    expect(saved.current.taskPrompt).toBe('任务正文\n\n{{output_requirements}}');
    const repeated = overrides.save({ path, ...saved.current, expectedRevision: saved.revision });
    expect(repeated.outputRequirementsInserted).toBe(false);
    expect(repeated.current).toEqual(saved.current);
  }
  const normal = overrides.save({
    path: 'schemes/general/script.md',
    systemPrompt: '编剧规则',
    taskPrompt: '故事',
    expectedRevision: 0,
  });
  expect(normal.outputRequirementsInserted).toBe(false);
  expect(normal.current.taskPrompt).toBe('故事');
});

test('全部内置模板的输出要求占位符与结构需求一致', () => {
  const catalog = templateCatalog();
  const paths = [
    ...catalog.schemes.flatMap((scheme) => [...scheme.operations, ...scheme.assets]),
    ...catalog.adapters.flatMap((adapter) => adapter.templates),
    ...catalog.tools,
  ];
  const overrides = new PromptOverrideService(db);
  for (const { path } of paths) {
    const pair = overrides.describe(path).builtin;
    const hasToken = /\{\{\s*output_requirements\s*\}\}/.test(
      `${pair.systemPrompt}\n${pair.taskPrompt}`,
    );
    expect(hasToken, path).toBe(requiresStructuredOutput(templateOperation(path, db)));
  }
});

test('保存即覆盖内置文件，重置即删除自定义；与内置相同的内容不留记录', () => {
  const overrides = new PromptOverrideService(db);
  const path = 'schemes/general/script.md';
  const builtin = overrides.describe(path);
  expect(builtin).toMatchObject({ customized: false, builtinChanged: false, revision: 0 });
  expect(builtin.current).toEqual(builtin.builtin);

  const saved = overrides.save({
    path,
    systemPrompt: '我的编剧规则 {{output_requirements}}',
    taskPrompt: '{{brief}}',
    expectedRevision: 0,
  });
  expect(saved).toMatchObject({ customized: true, revision: 1 });
  expect(effectiveTemplate(db, path).pair.systemPrompt).toBe(
    '我的编剧规则 {{output_requirements}}',
  );
  expect(overrides.customizedPaths()).toEqual([path]);
  // 版本号只用于并发保存检查。
  expect(() =>
    overrides.save({ path, systemPrompt: 'x', taskPrompt: 'y', expectedRevision: 0 }),
  ).toThrow(expect.objectContaining({ code: 'REVISION_CONFLICT' }));

  const reset = overrides.reset({ path, expectedRevision: saved.revision });
  expect(reset).toMatchObject({ customized: false, revision: 0 });
  expect(overrides.customizedPaths()).toEqual([]);

  overrides.save({ path, ...builtin.builtin, expectedRevision: 0 });
  expect(overrides.customizedPaths()).toEqual([]);
});

test('内置文件在自定义之后变化时标记“内置提示词已更新”', () => {
  const overrides = new PromptOverrideService(db);
  const path = 'schemes/general/storyboard.md';
  const saved = overrides.save({
    path,
    systemPrompt: '自定义分镜',
    taskPrompt: '{{script}}',
    expectedRevision: 0,
  });
  expect(saved.builtinChanged).toBe(false);
  // 模拟保存时的内置内容与现在不同。
  const stored = db.get<PromptOverride>('prompt_override', `prompt-override:${path}`)!;
  db.put('prompt_override', stored.id, { ...stored.data, builtinHash: 'older' }, stored.revision);
  expect(overrides.describe(path).builtinChanged).toBe(true);
});

test('保存时校验变量，内置文件以外的路径不能自定义', () => {
  const overrides = new PromptOverrideService(db);
  expect(() =>
    overrides.save({
      path: 'schemes/general/script.md',
      systemPrompt: '{{not_a_variable}}',
      taskPrompt: '',
      expectedRevision: 0,
    }),
  ).toThrow();
  expect(() => overrides.describe('schemes/general/missing.md')).toThrow(
    expect.objectContaining({ code: 'TEMPLATE_NOT_FOUND' }),
  );
  expect(templateCatalog().schemes.map((scheme) => scheme.id)).toEqual(
    schemeOptions().map((scheme) => scheme.id),
  );
});

test('视频方案：视频选择 → 旧副本的内置来源方案 → 项目默认 → 通用', () => {
  const project = projects.create({ name: 'P' });
  const general = projects.createVideo({ projectId: project.id, title: 'G' });
  const ad = projects.createVideo({
    projectId: project.id,
    title: 'A',
    creativeSchemeId: AD_SCHEME_ID,
  });
  expect(videoSchemeId(db, general.id)).toBe(GENERAL_SCHEME_ID);
  expect(videoSchemeId(db, ad.id)).toBe(AD_SCHEME_ID);
  expect(videoTemplatePath(db, ad.id, 'storyboard')).toBe('schemes/ad/storyboard.md');
  expect(videoTemplatePath(db, ad.id, 'translate')).toBe('tools/translate.md');

  // 旧视频副本只用来确定方案，其中的模板文字不再使用。
  db.put('prompt_preset_version', 'builtin:scheme:ad:v1', { presetId: AD_SCHEME_ID, bundle: {} });
  db.put('video_prompt_config', `video-prompt:${general.id}`, {
    videoId: general.id,
    sourcePresetVersionId: 'builtin:scheme:ad:v1',
    bundle: {
      schemaVersion: 1,
      operations: { script: { systemPrompt: '旧副本', taskPrompt: '' } },
    },
  });
  expect(videoSchemeId(db, general.id)).toBe(AD_SCHEME_ID);
  const request = resolvePrompt(db, {
    operation: 'script',
    videoId: general.id,
    values: buildPromptExampleValues('script'),
  });
  expect(request.messages[0].content).not.toContain('旧副本');
  expect(request.template).toMatchObject({ source: 'builtin', path: 'schemes/ad/script.md' });

  const saved = projects.save({
    ...db.require<Project>('project', project.id),
    creativeSchemeId: AD_SCHEME_ID,
  });
  const later = projects.createVideo({ projectId: project.id, title: 'L' });
  expect(videoSchemeId(db, later.id)).toBe(AD_SCHEME_ID);
  expect(() => projects.save({ ...saved, creativeSchemeId: 'removed-scheme' })).toThrow(
    expect.objectContaining({ code: 'SCHEME_NOT_FOUND' }),
  );
  expect(() =>
    projects.createVideo({ projectId: project.id, title: 'X', creativeSchemeId: 'removed' }),
  ).toThrow(expect.objectContaining({ code: 'SCHEME_NOT_FOUND' }));
});

test('自定义只影响对应方案的模板', () => {
  const project = projects.create({ name: 'P' });
  const general = projects.createVideo({ projectId: project.id, title: 'G' });
  const ad = projects.createVideo({
    projectId: project.id,
    title: 'A',
    creativeSchemeId: AD_SCHEME_ID,
  });
  new PromptOverrideService(db).save({
    path: 'schemes/ad/script.md',
    systemPrompt: '广告自定义',
    taskPrompt: '{{brief}}',
    expectedRevision: 0,
  });
  const request = (videoId: string) =>
    resolvePrompt(db, { operation: 'script', videoId, values: buildPromptExampleValues('script') });
  expect(request(ad.id).messages[0].content).toBe('广告自定义');
  expect(request(ad.id).template).toMatchObject({ source: 'custom', customized: true });
  expect(request(general.id).messages[0].content).not.toBe('广告自定义');
});

test('资产模板按方案取用，资产只能选择内置展示方式；旧版本选择按模板编号继续使用', () => {
  const project = projects.create({ name: 'P' });
  const ad = projects.createVideo({
    projectId: project.id,
    title: 'A',
    creativeSchemeId: AD_SCHEME_ID,
  });
  const assets = new AssetService(db, join(root, 'media'));
  const templates = new AssetTemplateService(db);
  const shared = assets.create({ projectId: project.id, type: 'prop', name: '瓶子', prompt: '' });
  const episode = assets.create({
    projectId: project.id,
    videoId: ad.id,
    type: 'character',
    name: '模特',
    prompt: '',
  });
  const resolve = (assetId: string, stage: 'design' | 'imagePrompt') =>
    templates.resolve({ projectId: project.id, assetId, stage }).option;

  // 共享资产使用项目默认方案（未设置为通用），本集资产使用视频方案。
  expect(resolve(shared.id, 'design').path).toBe('schemes/general/asset-prop-design.md');
  expect(resolve(episode.id, 'design').path).toBe('schemes/ad/asset-character-design.md');

  const options = templates.options({
    projectId: project.id,
    assetId: episode.id,
    assetType: 'character',
    stage: 'imagePrompt',
  });
  expect(options[0].base).toBe(true);
  const portrait = options.find((option) => option.templateId.endsWith(':portrait'))!;
  expect(portrait.path).toBe('schemes/ad/asset-character-image-prompt-portrait.md');

  // 选择通用方案的变体编号，在广告方案中按同名变体使用；旧记录中的版本编号同样适用。
  for (const selection of [
    'builtin:asset:character:imagePrompt:portrait',
    'builtin:asset:character:imagePrompt:portrait:v3',
  ]) {
    const current = db.require<typeof episode>('asset', episode.id);
    db.put(
      'asset',
      episode.id,
      { ...current, templateSelections: { imagePrompt: selection } },
      current.revision,
    );
    expect(resolve(episode.id, 'imagePrompt').path).toBe(portrait.path);
  }
  // 自定义资产模板等无法识别的旧选择回到默认。
  const current = db.require<typeof episode>('asset', episode.id);
  db.put(
    'asset',
    episode.id,
    { ...current, templateSelections: { imagePrompt: 'f0d4e2c8-custom-version' } },
    current.revision,
  );
  expect(resolve(episode.id, 'imagePrompt').base).toBe(true);

  expect(() =>
    templates.validateSelections('character', { imagePrompt: 'builtin:asset:prop:design' }),
  ).toThrow(expect.objectContaining({ code: 'ASSET_TEMPLATE_MISMATCH' }));
  expect(() =>
    templates.validateSelections('character', { imagePrompt: portrait.templateId }),
  ).not.toThrow();
});
