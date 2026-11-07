import { afterEach, beforeEach, expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase, type StudioDb } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import type { Project } from '../../src/shared/domain';
import { AssetService } from '../../src/features/assets/service';
import { AssetTemplateService } from '../../src/features/prompts/asset-template-service';
import { resolvePrompt } from '../../src/features/prompts/prompt-resolver';
import { buildPromptExampleValues } from '../../src/features/prompts/placeholder-catalog';
import { PromptOverrideService, effectiveTemplate } from '../../src/features/prompts/overrides';
import { CreativeSchemeService } from '../../src/features/prompts/creative-scheme-service';
import {
  schemeOptions,
  schemeTemplatePath,
  schemeAssetTemplates,
  templateCatalog,
  videoSchemeId,
  videoTemplatePath,
} from '../../src/features/prompts/scheme-templates';

let root: string;
let db: StudioDb;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'mk-user-scheme-'));
  db = openDatabase(join(root, 'studio.sqlite'));
});
afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

test('创作方案目录不包含已移除的规划模板', () => {
  new CreativeSchemeService(db).create({
    name: '新方案',
    sourceSchemeId: 'builtin:scheme:general',
  });
  for (const scheme of templateCatalog(db).schemes) {
    expect(scheme.operations.map((item) => item.operation)).not.toContain('plan');
    expect(scheme.operations.map((item) => item.operation)).not.toContain('promptGeneration');
  }
});

test('内置和复制的创作方案显示各自模板保存的名称', () => {
  const custom = new CreativeSchemeService(db).create({
    name: '广告副本',
    sourceSchemeId: 'builtin:scheme:ad',
  });
  const catalog = templateCatalog(db);
  const general = catalog.schemes.find((scheme) => scheme.id === 'builtin:scheme:general')!;
  const advertising = catalog.schemes.find((scheme) => scheme.id === 'builtin:scheme:ad')!;
  const copy = catalog.schemes.find((scheme) => scheme.id === custom.id)!;
  expect(advertising.operations.map((item) => item.label)).toEqual(
    general.operations.map((item) => item.label),
  );
  expect(advertising.assets.map((item) => item.label)).toEqual(
    general.assets.map((item) => item.label),
  );
  expect(copy.assets.map((item) => item.label)).toEqual(general.assets.map((item) => item.label));
  const stored = db.require<any>('creative_scheme', custom.id);
  stored.assets[0].name = '用户方案原有素材名称';
  db.put('creative_scheme', custom.id, stored, stored.revision);
  const own = templateCatalog(db).schemes.find((scheme) => scheme.id === custom.id)!;
  expect(own.assets[0].label).toBe('用户方案原有素材名称');
  expect(new PromptOverrideService(db).describe(own.assets[0].path).name).toBe(
    '用户方案原有素材名称',
  );
});

test('复制方案时冻结来源的生效模板，修改互不影响，视频和素材使用所选方案', () => {
  const overrides = new PromptOverrideService(db);
  const projects = new ProjectService(db);
  const schemes = new CreativeSchemeService(db);
  const source = overrides.save({
    path: 'schemes/general/script.md',
    systemPrompt: '复制时的来源 {{output_requirements}}',
    taskPrompt: '{{brief}}',
    expectedRevision: 0,
  });
  const created = schemes.create({ name: '我的方案', sourceSchemeId: 'builtin:scheme:general' });
  expect(schemeOptions(db).map((scheme) => scheme.id)).toContain(created.id);
  const project = projects.create({ name: '项目' });
  projects.save({ ...project, creativeSchemeId: created.id });
  const video = projects.createVideo({ projectId: project.id, title: '视频' });
  expect(videoSchemeId(db, video.id)).toBe(created.id);
  const path = videoTemplatePath(db, video.id, 'script');
  expect(effectiveTemplate(db, path).pair.systemPrompt).toBe(source.current.systemPrompt);
  const request = resolvePrompt(db, {
    operation: 'script',
    videoId: video.id,
    values: buildPromptExampleValues('script'),
  });
  expect(request.messages[0].content).toContain('复制时的来源');
  expect(request.template.source).toBe('custom');
  overrides.save({
    path: 'schemes/general/script.md',
    systemPrompt: '来源后续变化',
    taskPrompt: '{{brief}}',
    expectedRevision: source.revision,
  });
  expect(effectiveTemplate(db, path).pair.systemPrompt).toBe(source.current.systemPrompt);
  const changed = overrides.save({
    path,
    systemPrompt: '我的独立修改',
    taskPrompt: '{{brief}}',
    expectedRevision: 0,
  });
  expect(effectiveTemplate(db, path).pair.systemPrompt).toBe('我的独立修改');
  expect(effectiveTemplate(db, 'schemes/general/script.md').pair.systemPrompt).toBe('来源后续变化');
  overrides.reset({ path, expectedRevision: changed.revision });
  expect(effectiveTemplate(db, path).pair.systemPrompt).toBe(source.current.systemPrompt);
  const asset = new AssetService(db, join(root, 'media')).create({
    projectId: project.id,
    type: 'prop',
    name: '物品',
    description: '杯子',
  });
  const options = new AssetTemplateService(db).options({
    projectId: project.id,
    assetId: asset.id,
    assetType: 'prop',
    stage: 'design',
  });
  expect(options.length).toBeGreaterThan(0);
  expect(options[0].path).toContain(created.id);
  const assetRequest = new AssetTemplateService(db).buildRequest({
    projectId: project.id,
    assetId: asset.id,
    assetType: 'prop',
    stage: 'design',
  });
  expect(assetRequest.template.path).toContain(created.id);
  expect(assetRequest.template.source).toBe('custom');
  expect(() =>
    schemes.remove({ schemeId: created.id, expectedRevision: created.revision }),
  ).toThrow(expect.objectContaining({ code: 'SCHEME_IN_USE' }));
  const copied = schemes.create({ name: '再次复制', sourceSchemeId: created.id });
  const copiedProject = projects.save({
    ...db.require<Project>('project', project.id),
    creativeSchemeId: copied.id,
  });
  const copiedVideo = projects.createVideo({
    projectId: copiedProject.id,
    title: '复制方案的视频',
  });
  expect(
    effectiveTemplate(db, videoTemplatePath(db, copiedVideo.id, 'script')).pair.systemPrompt,
  ).toBe(source.current.systemPrompt);
});

test('用户方案可以更名和删除，内置方案不允许删除', () => {
  const schemes = new CreativeSchemeService(db);
  const created = schemes.create({ name: '自定义', sourceSchemeId: 'builtin:scheme:general' });
  const renamed = schemes.rename({
    schemeId: created.id,
    name: '更名',
    expectedRevision: created.revision,
  });
  expect(renamed.name).toBe('更名');
  schemes.remove({ schemeId: created.id, expectedRevision: renamed.revision });
  expect(schemeOptions(db).some((scheme) => scheme.id === created.id)).toBe(false);
  expect(() =>
    schemes.remove({ schemeId: 'builtin:scheme:general', expectedRevision: 0 }),
  ).toThrow();
});

test('方案创建后新增的环节在自定义方案中回退到通用内置模板', () => {
  const created = new CreativeSchemeService(db).create({
    name: '旧方案',
    sourceSchemeId: 'builtin:scheme:general',
  });
  // 模拟新增宫格环节之前创建的方案：记录里没有这个环节。
  const record = db.require<{ operations: Record<string, string>; revision: number }>(
    'creative_scheme',
    created.id,
  );
  const { storyboardGrid: _removed, ...operations } = record.operations;
  db.put('creative_scheme', created.id, { ...record, operations }, record.revision);
  expect(schemeTemplatePath(created.id, 'storyboardGrid', db)).toBe(
    'schemes/general/storyboard-grid.md',
  );
});

test('冒险追逐连续剧方案使用自己的剧本、分镜与资产模板，宫格和起始帧回退到通用模板', () => {
  const schemeId = 'builtin:scheme:adventure-serial';
  expect(schemeOptions(db).map((scheme) => scheme.id)).toContain(schemeId);
  for (const [operation, file] of [
    ['script', 'script'],
    ['storyboard', 'storyboard'],
    ['assets', 'assets'],
  ])
    expect(schemeTemplatePath(schemeId, operation, db)).toBe(`schemes/adventure-serial/${file}.md`);
  expect(schemeTemplatePath(schemeId, 'storyboardGrid', db)).toBe(
    'schemes/general/storyboard-grid.md',
  );
  expect(schemeTemplatePath(schemeId, 'storyboardImage', db)).toBe(
    'schemes/general/storyboard-image.md',
  );
  const assetTemplates = schemeAssetTemplates(schemeId, db);
  for (const assetType of ['character', 'scene', 'prop'])
    for (const stage of ['design', 'imagePrompt'])
      expect(
        assetTemplates.some(
          (item) =>
            item.assetType === assetType &&
            item.stage === stage &&
            item.base &&
            item.templateId === `builtin-adventure:asset:${assetType}:${stage}`,
        ),
      ).toBe(true);
});

test('英语情景剧方案使用自己的剧本、分镜与资产模板，宫格和起始帧回退到通用模板', () => {
  const schemeId = 'builtin:scheme:english-sitcom';
  expect(schemeOptions(db).map((scheme) => scheme.id)).toContain(schemeId);
  for (const [operation, file] of [
    ['script', 'script'],
    ['storyboard', 'storyboard'],
    ['assets', 'assets'],
  ])
    expect(schemeTemplatePath(schemeId, operation, db)).toBe(`schemes/english-sitcom/${file}.md`);
  expect(schemeTemplatePath(schemeId, 'storyboardGrid', db)).toBe(
    'schemes/general/storyboard-grid.md',
  );
  expect(schemeTemplatePath(schemeId, 'storyboardImage', db)).toBe(
    'schemes/general/storyboard-image.md',
  );
  const assetTemplates = schemeAssetTemplates(schemeId, db);
  for (const assetType of ['character', 'scene', 'prop'])
    for (const stage of ['design', 'imagePrompt'])
      expect(
        assetTemplates.some(
          (item) =>
            item.assetType === assetType &&
            item.stage === stage &&
            item.base &&
            item.templateId === `builtin-english:asset:${assetType}:${stage}`,
        ),
      ).toBe(true);
});

test('动画单元剧方案使用自己的分镜、宫格与资产模板，持续镜头回退到通用模板', () => {
  const schemeId = 'builtin:scheme:anime-series';
  expect(schemeOptions(db).map((scheme) => scheme.id)).toContain(schemeId);
  for (const [operation, file] of [
    ['script', 'script'],
    ['storyboard', 'storyboard'],
    ['assets', 'assets'],
    ['storyboardImage', 'storyboard-image'],
    ['storyboardGrid', 'storyboard-grid'],
  ])
    expect(schemeTemplatePath(schemeId, operation, db)).toBe(`schemes/anime-series/${file}.md`);
  expect(schemeTemplatePath(schemeId, 'continuous:plan', db)).toBe(
    'schemes/general/continuous-plan.md',
  );
  const assetTemplates = schemeAssetTemplates(schemeId, db);
  expect(assetTemplates.map((item) => item.templateId)).toContain(
    'builtin-anime:asset:character:imagePrompt',
  );
  for (const assetType of ['character', 'scene', 'prop'])
    for (const stage of ['design', 'imagePrompt'])
      expect(
        assetTemplates.some(
          (item) => item.assetType === assetType && item.stage === stage && item.base,
        ),
      ).toBe(true);
});
