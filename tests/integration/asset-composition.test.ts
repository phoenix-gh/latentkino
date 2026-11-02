/**
 * 素材构图（ADR-0005）：图片提示词模板通过 {{composition}} 引用所选构图，
 * 用户构图全局保存，删除在用构图时引用它的素材改为“无”。
 */
import { expect, test } from 'vitest';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { AuthoringService } from '../../src/features/authoring/service';
import { SettingsService } from '../../src/features/settings/service';
import { AssetCompositionService } from '../../src/features/assets/compositions';
import { AssetTemplateService } from '../../src/features/prompts/asset-template-service';
import { AssetDraftService } from '../../src/features/assets/draft-service';
import { PromptOverrideService } from '../../src/features/prompts/overrides';
import type { LlmClient } from '../../src/features/authoring/llm-client';
import type { Asset, Project } from '../../src/shared/domain';

type Fixture = Parameters<Parameters<typeof withContinuousFixture>[0]>[0];

function setupAuthoring(
  fixture: Fixture,
  generate: LlmClient['generate'] = async () => '改写结果',
) {
  const settings = new SettingsService(fixture.db, fixture.root, { get: () => '', set: () => {} });
  const provider = settings.saveProvider({
    name: '文字模型',
    baseUrl: 'http://127.0.0.1:1/v1',
    headers: [],
    enabled: true,
    models: [{ id: 'text', name: '文字', model: 'text', timeoutMs: 1000 }],
  });
  const project = fixture.projects.save({
    ...fixture.db.require<Project>('project', fixture.project.id),
    defaultModelRef: { providerId: provider.id, modelId: 'text' },
  });
  const authoring = new AuthoringService(fixture.db, fixture.projects, settings, {
    generate,
  } as LlmClient);
  return { authoring, project };
}

function imagePrompt(
  authoring: AuthoringService,
  project: Project,
  templateSelections?: Asset['templateSelections'],
  assetType: Asset['type'] = 'character',
) {
  return authoring.generateImageCreationStage({
    projectId: project.id,
    assetType,
    name: '小雨',
    stage: 'imagePrompt',
    brief: '黄色雨衣的女孩',
    design: '短发，黄色雨衣，红色雨靴',
    templateSelections,
  });
}

test('不选构图时使用方案默认，选择内置或我的构图时填入对应文字', async () =>
  withContinuousFixture(async (fixture) => {
    const { authoring, project } = setupAuthoring(fixture);
    const compositions = new AssetCompositionService(fixture.db);

    const byDefault = await imagePrompt(authoring, project);
    expect(byDefault.text).toContain('同一角色正面、90°侧面和背面水平排列的全身三视图');

    const portrait = await imagePrompt(authoring, project, {
      composition: 'builtin:composition:character:portrait',
    });
    expect(portrait.text).toContain('单张角色头像近景');
    expect(portrait.text).not.toContain('全身三视图');

    const mine = compositions.save({
      assetType: 'character',
      name: '定妆图',
      text: '正面半身定妆照，标准光，展示妆容与服装细节 {{asset_name}}',
    });
    const custom = await imagePrompt(authoring, project, { composition: mine.id });
    // 构图文字原样填入，其中的占位符不展开。
    expect(custom.text).toContain('正面半身定妆照，标准光，展示妆容与服装细节 {{asset_name}}');
  }));

test('选择“无”时不加构图，独占一行的占位符整行删除', async () =>
  withContinuousFixture(async (fixture) => {
    const { authoring, project } = setupAuthoring(fixture);
    new PromptOverrideService(fixture.db).save({
      path: 'schemes/general/asset-character-image-prompt.md',
      systemPrompt: '第一行\n{{composition}}\n第三行',
      taskPrompt: '{{asset_design}}',
      expectedRevision: 0,
    });
    const none = await imagePrompt(authoring, project, { composition: 'none' });
    expect(none.text).toBe('第一行\n第三行\n\n短发，黄色雨衣，红色雨靴');
    const chosen = await imagePrompt(authoring, project, {
      composition: 'builtin:composition:character:full-body',
    });
    expect(chosen.text).toBe(
      '第一行\n单张角色全身图，完整展示头部到脚部，姿态自然。\n第三行\n\n短发，黄色雨衣，红色雨靴',
    );
  }));

test('素材编辑页由文字模型改写时，构图同样进入模板', async () =>
  withContinuousFixture(async (fixture) => {
    const requests: string[] = [];
    const { authoring } = setupAuthoring(fixture, async (_provider, _model, messages) => {
      requests.push(JSON.stringify(messages));
      return '改写后的图片提示词';
    });
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'scene',
      name: '雨夜街道',
      description: '霓虹灯下的街道',
      design: '湿漉漉的柏油路，霓虹招牌',
      templateSelections: { composition: 'builtin:composition:scene:setting-sheet' },
    });
    await authoring.generateAssetStage({ assetId: asset.id, stage: 'imagePrompt' });
    expect(requests[0]).toContain('场景设定图，没有任何角色');
  }));

test('构图必须与素材类型一致，旧的展示方式选择被忽略', async () =>
  withContinuousFixture(async (fixture) => {
    const { authoring, project } = setupAuthoring(fixture);
    await expect(
      imagePrompt(authoring, project, { composition: 'builtin:composition:scene:panorama' }),
    ).rejects.toMatchObject({ code: 'COMPOSITION_MISMATCH' });
    const legacy = await imagePrompt(authoring, project, {
      imagePrompt: 'builtin:asset:character:imagePrompt:portrait',
    });
    expect(legacy.text).toContain('全身三视图');
  }));

test('动画单元剧方案的图片提示词是直接可用的画面描述，默认使用角色设定图构图', async () =>
  withContinuousFixture(async (fixture) => {
    const { authoring } = setupAuthoring(fixture);
    const project = fixture.projects.save({
      ...fixture.db.require<Project>('project', fixture.project.id),
      creativeSchemeId: 'builtin:scheme:anime-series',
    });
    const result = await imagePrompt(authoring, project);
    expect(result.text).toContain('角色设定图，同一个角色的全身三视图（正面、侧面、背面）');
    expect(result.text).not.toContain('编写助手');
    expect(result.text).not.toContain('严格按下面的结构输出');
  }));

test('构图下拉框返回该类型构图、方案默认构图与模板是否引用构图', async () =>
  withContinuousFixture(async (fixture) => {
    const templates = new AssetTemplateService(fixture.db);
    const choices = templates.compositionChoices({
      projectId: fixture.project.id,
      assetType: 'prop',
    });
    expect(choices.defaultId).toBe('builtin:composition:prop:single');
    expect(choices.templateUsesComposition).toBe(true);
    expect(choices.options.every((option) => option.assetType === 'prop')).toBe(true);
    new PromptOverrideService(fixture.db).save({
      path: 'schemes/general/asset-prop-image-prompt.md',
      systemPrompt: '没有构图',
      taskPrompt: '{{asset_design}}',
      expectedRevision: 0,
    });
    expect(
      templates.compositionChoices({ projectId: fixture.project.id, assetType: 'prop' })
        .templateUsesComposition,
    ).toBe(false);
  }));

test('构图下拉框说明素材实际使用的方案：视频方案、项目默认方案或回退到通用', async () =>
  withContinuousFixture(async (fixture) => {
    const templates = new AssetTemplateService(fixture.db);
    const shared = () =>
      templates.compositionChoices({ projectId: fixture.project.id, assetType: 'character' })
        .scheme;
    expect(shared()).toEqual({ id: 'builtin:scheme:general', name: '通用', source: 'fallback' });
    fixture.projects.save({
      ...fixture.db.require<Project>('project', fixture.project.id),
      creativeSchemeId: 'builtin:scheme:adventure-serial',
    });
    expect(shared()).toEqual({
      id: 'builtin:scheme:adventure-serial',
      name: '冒险追逐连续剧',
      source: 'project',
    });
    expect(
      templates.compositionChoices({
        projectId: fixture.project.id,
        videoId: fixture.video.id,
        assetType: 'character',
      }).scheme.source,
    ).toBe('video');
  }));

test('我的构图校验名称与文字，内置构图不能修改或删除', async () =>
  withContinuousFixture(async (fixture) => {
    const compositions = new AssetCompositionService(fixture.db);
    expect(() => compositions.save({ assetType: 'character', name: '', text: '文字' })).toThrow(
      '请输入构图名称',
    );
    expect(() => compositions.save({ assetType: 'character', name: '定妆', text: '  ' })).toThrow(
      '请填写构图要求',
    );
    expect(() =>
      compositions.save({ assetType: 'character', name: '三视图', text: '与内置同名' }),
    ).toThrow('同类型中已有同名构图');
    expect(() =>
      compositions.save({
        id: 'builtin:composition:character:turnaround',
        assetType: 'character',
        name: '改内置',
        text: '文字',
      }),
    ).toThrow('内置构图不能修改');
    expect(() =>
      compositions.remove({ id: 'builtin:composition:character:turnaround', expectedRevision: 1 }),
    ).toThrow('内置构图不能删除');
    // 场景中可以有与角色构图同名的构图。
    const scene = compositions.save({ assetType: 'scene', name: '三视图', text: '场景三视图' });
    const edited = compositions.save({
      id: scene.id,
      assetType: 'scene',
      name: '场景多角度',
      text: '场景多角度',
      expectedRevision: scene.revision,
    });
    expect(edited).toMatchObject({ name: '场景多角度', revision: 2, builtin: false });
    expect(compositions.list({ assetType: 'scene' }).map((item) => item.name)).toContain(
      '场景多角度',
    );
  }));

test('删除在用的构图时，引用它的素材和最近编辑改为“无”', async () =>
  withContinuousFixture(async (fixture) => {
    const compositions = new AssetCompositionService(fixture.db);
    const mine = compositions.save({ assetType: 'character', name: '定妆图', text: '定妆照' });
    const used = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'character',
      name: '小雨',
      templateSelections: { composition: mine.id },
    });
    const drafted = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'character',
      name: '小晴',
    });
    const drafts = new AssetDraftService(fixture.db);
    const draft = drafts.get({ assetId: drafted.id });
    drafts.save({
      assetId: drafted.id,
      expectedRevision: draft.revision,
      content: { ...draft.content, templateSelections: { composition: mine.id } },
    });
    expect(compositions.usage({ id: mine.id })).toEqual({ assets: 2 });

    expect(compositions.remove({ id: mine.id, expectedRevision: mine.revision! })).toEqual({
      assets: 2,
    });
    expect(fixture.db.require<Asset>('asset', used.id).templateSelections?.composition).toBe(
      'none',
    );
    expect(drafts.get({ assetId: drafted.id }).content.templateSelections?.composition).toBe(
      'none',
    );
    expect(compositions.list({ assetType: 'character' }).some((item) => item.id === mine.id)).toBe(
      false,
    );
  }));
