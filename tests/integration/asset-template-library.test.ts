import { expect, test } from 'vitest';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { AssetTemplateService } from '../../src/features/prompts/asset-template-service';
import { changeAssetType } from '../../src/shared/asset-content';
import type { Asset } from '../../src/shared/domain';

test('asset templates provide every stage and keep builtin versions read only', async () =>
  withContinuousFixture(async (fixture) => {
    const templates = new AssetTemplateService(fixture.db);
    for (const assetType of ['character', 'scene', 'prop'] as const) {
      for (const stage of ['design', 'imagePrompt'] as const) {
        const resolved = templates.resolve({ projectId: fixture.project.id, assetType, stage });
        expect(resolved.source).toBe('builtin');
        expect(resolved.template.assetType).toBe(assetType);
        expect(resolved.template.stage).toBe(stage);
        expect(() =>
          templates.saveVersion({
            templateId: resolved.template.id,
            expectedRevision: resolved.template.revision,
            name: '修改内置',
            description: '',
            systemPrompt: '更改',
            taskPrompt: '{{asset_description}}',
          }),
        ).toThrow(expect.objectContaining({ code: 'BUILTIN_TEMPLATE' }));
      }
    }
    expect(templates.list({ assetType: 'character', stage: 'imagePrompt' }).length).toBeGreaterThan(
      2,
    );
  }));

test('custom saves append immutable versions and archived references still resolve', async () =>
  withContinuousFixture(async (fixture) => {
    const templates = new AssetTemplateService(fixture.db);
    const created = templates.create({
      name: '头像',
      description: '保留辨识点',
      assetType: 'character',
      stage: 'imagePrompt',
      systemPrompt: '只写头像',
      taskPrompt: '{{asset_design}}',
    });
    const firstVersion = created.versions[0];
    const updated = templates.saveVersion({
      templateId: created.id,
      expectedRevision: created.revision,
      name: '头像',
      description: '新版',
      systemPrompt: '近景头像',
      taskPrompt: '{{asset_design}}',
    });
    expect(updated.versions).toHaveLength(2);
    expect(templates.get({ versionId: firstVersion.id }).systemPrompt).toBe('只写头像');
    expect(() =>
      templates.saveVersion({
        templateId: created.id,
        expectedRevision: created.revision,
        name: '过期编辑',
        description: '',
        systemPrompt: '旧窗口',
        taskPrompt: '',
      }),
    ).toThrow(expect.objectContaining({ code: 'REVISION_CONFLICT' }));
    templates.archive({ templateId: updated.id, expectedRevision: updated.revision });
    expect(templates.list({}).some((template) => template.id === created.id)).toBe(false);
    expect(templates.get({ versionId: firstVersion.id }).systemPrompt).toBe('只写头像');
  }));

test('project defaults and asset overrides bind exact compatible versions', async () =>
  withContinuousFixture(async (fixture) => {
    const templates = new AssetTemplateService(fixture.db);
    const custom = templates.create({
      name: '半身像',
      description: '',
      assetType: 'character',
      stage: 'imagePrompt',
      systemPrompt: '半身像',
      taskPrompt: '{{asset_design}}',
    });
    const versionId = custom.versions[0].id;
    const project = templates.setProjectDefault({
      projectId: fixture.project.id,
      expectedRevision: fixture.project.revision,
      assetType: 'character',
      stage: 'imagePrompt',
      versionId,
    });
    const asset = fixture.assets.create({
      projectId: project.id,
      name: '小雨',
      type: 'character',
      brief: '短发女孩',
    });
    expect(
      templates.resolve({ projectId: project.id, assetId: asset.id, stage: 'imagePrompt' }).source,
    ).toBe('project');
    const builtin = templates
      .list({ assetType: 'character', stage: 'imagePrompt' })
      .find((template) => template.builtin)!;
    fixture.assets.save({ ...asset, templateSelections: { imagePrompt: builtin.versions[0].id } });
    expect(
      templates.resolve({ projectId: project.id, assetId: asset.id, stage: 'imagePrompt' }).version
        .id,
    ).toBe(builtin.versions[0].id);
    expect(() =>
      templates.setProjectDefault({
        projectId: project.id,
        expectedRevision: project.revision,
        assetType: 'scene',
        stage: 'imagePrompt',
        versionId,
      }),
    ).toThrow(expect.objectContaining({ code: 'ASSET_TEMPLATE_MISMATCH' }));
    expect(() =>
      fixture.assets.save({
        ...fixture.db.require<typeof asset>('asset', asset.id),
        templateSelections: { design: versionId },
      }),
    ).toThrow(expect.objectContaining({ code: 'ASSET_TEMPLATE_MISMATCH' }));
  }));

test('asset preview uses draft context without saving and refuses another project asset', async () =>
  withContinuousFixture(async (fixture) => {
    const templates = new AssetTemplateService(fixture.db);
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      name: '小雨',
      type: 'character',
      brief: '短发女孩',
    });
    const preview = templates.preview({
      projectId: fixture.project.id,
      assetId: asset.id,
      assetType: 'character',
      stage: 'imagePrompt',
      mode: 'current',
      systemPrompt: '{{project_background}}',
      taskPrompt: '{{asset_design}} / {{asset_description}}',
      assetOverrides: { design: '用户草稿', brief: '黄色雨衣' },
    });
    expect(preview.messages?.[1].content).toBe('用户草稿 / 黄色雨衣');
    expect(fixture.db.require<typeof asset>('asset', asset.id).design).toBeUndefined();
    const otherProject = fixture.projects.create({ name: '另一个项目' });
    expect(() =>
      templates.buildRequest({ projectId: otherProject.id, assetId: asset.id, stage: 'design' }),
    ).toThrow(expect.objectContaining({ code: 'PROJECT_MISMATCH' }));
  }));

test('clearing defaults and rejecting missing revisions cannot bypass optimistic locking', async () =>
  withContinuousFixture(async (fixture) => {
    const templates = new AssetTemplateService(fixture.db);
    const original = templates.create({
      name: '自定义',
      description: '',
      assetType: 'scene',
      stage: 'design',
      systemPrompt: '设定',
      taskPrompt: '{{asset_description}}',
    });
    expect(() =>
      templates.archive({
        templateId: original.id,
        expectedRevision: undefined as unknown as number,
      }),
    ).toThrow(expect.objectContaining({ code: 'INVALID_REVISION' }));
    expect(() =>
      templates.saveVersion({
        templateId: original.id,
        expectedRevision: undefined as unknown as number,
        name: original.name,
        description: '',
        systemPrompt: '覆盖',
        taskPrompt: '',
      }),
    ).toThrow(expect.objectContaining({ code: 'INVALID_REVISION' }));
    expect(() =>
      templates.setProjectDefault({
        projectId: fixture.project.id,
        expectedRevision: undefined as unknown as number,
        assetType: 'scene',
        stage: 'design',
        versionId: original.versions[0].id,
      }),
    ).toThrow(expect.objectContaining({ code: 'INVALID_REVISION' }));
    const cleared = templates.setProjectDefault({
      projectId: fixture.project.id,
      expectedRevision: fixture.project.revision,
      assetType: 'scene',
      stage: 'design',
      versionId: '',
    });
    expect(
      templates.resolve({ projectId: cleared.id, assetType: 'scene', stage: 'design' }).source,
    ).toBe('builtin');
    const example = templates.preview({
      assetType: 'scene',
      stage: 'design',
      mode: 'example',
      systemPrompt: '',
      taskPrompt: '{{asset_description}}',
    });
    expect(example.messages?.[1].content).toBeTruthy();
    expect(
      example.descriptors.every((descriptor) => descriptor.availability === 'unavailable'),
    ).toBe(true);
  }));

test('copying an existing asset preserves archived versions only with a verified source', async () =>
  withContinuousFixture(async (fixture) => {
    const templates = new AssetTemplateService(fixture.db);
    const custom = templates.create({
      name: '复用设定',
      description: '',
      assetType: 'character',
      stage: 'design',
      systemPrompt: '设定',
      taskPrompt: '{{asset_description}}',
    });
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'character',
      name: '小雨',
      design: '确认设定',
      templateSelections: { design: custom.versions[0].id },
    });
    templates.archive({ templateId: custom.id, expectedRevision: custom.revision });
    expect(() => fixture.assets.create({ ...asset, videoId: fixture.video.id })).toThrow(
      expect.objectContaining({ code: 'ARCHIVED_TEMPLATE' }),
    );
    const copy = fixture.assets.create({
      ...asset,
      videoId: fixture.video.id,
      copyFromAssetId: asset.id,
    });
    expect(copy.templateSelections?.design).toBe(custom.versions[0].id);
    expect(copy.design).toBe('确认设定');
  }));

test('new asset templates use project art direction and cross type examples never borrow the current asset', async () =>
  withContinuousFixture(async (fixture) => {
    fixture.projects.save({ ...fixture.project, style: '项目统一水彩' });
    fixture.projects.saveGenerationSettings({
      videoId: fixture.video.id,
      expectedRevision: fixture.video.revision,
      visualStyle: { mode: 'custom', name: '本集', prompt: '本集油画' },
    });
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      videoId: fixture.video.id,
      type: 'character',
      name: '小雨',
      brief: '女孩',
    });
    const templates = new AssetTemplateService(fixture.db);
    const request = templates.buildRequest({
      projectId: fixture.project.id,
      assetId: asset.id,
      stage: 'design',
      templateOverride: { systemPrompt: '', taskPrompt: '{{visual_style}}' },
    });
    expect(request.messages[1].content).toBe('项目统一水彩');
    const imageRequest = templates.buildRequest({
      projectId: fixture.project.id,
      assetId: asset.id,
      stage: 'imagePrompt',
      purpose: 'image-generation',
      templateOverride: { systemPrompt: '', taskPrompt: '{{visual_style}}' },
    });
    expect(imageRequest.messages[1].content).toBe('本集油画');
    const example = templates.preview({
      projectId: fixture.project.id,
      assetId: asset.id,
      assetType: 'scene',
      stage: 'design',
      mode: 'example',
      systemPrompt: '',
      taskPrompt: '{{asset_description}}',
    });
    expect(example.messages?.[1].content).toBe('林间的小木屋');
    expect(
      example.descriptors.every((descriptor) => descriptor.availability === 'unavailable'),
    ).toBe(true);
  }));

test('new asset type changes clear incompatible templates while existing asset saves reject type changes', async () =>
  withContinuousFixture(async (fixture) => {
    const templates = new AssetTemplateService(fixture.db);
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'character',
      name: '木屋',
      brief: '木制结构',
      design: '保留美术正文',
      templateSelections: { design: 'builtin:asset:character:design:v1' },
    });
    const draft = changeAssetType(asset, 'scene');
    expect(draft.templateSelections).toBeUndefined();
    const preview = templates.preview({
      projectId: fixture.project.id,
      assetId: asset.id,
      assetType: 'scene',
      stage: 'design',
      mode: 'current',
      systemPrompt: '',
      taskPrompt: '{{asset_type}}：{{asset_description}}',
      assetOverrides: draft,
    });
    expect(preview.messages?.[1].content).toBe('scene：木制结构');
    expect(() => fixture.assets.save(draft)).toThrow(
      expect.objectContaining({ code: 'ASSET_TYPE_IMMUTABLE' }),
    );
    expect(fixture.db.require<Asset>('asset', asset.id)).toEqual(asset);
  }));
