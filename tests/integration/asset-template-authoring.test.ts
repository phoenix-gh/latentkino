import { expect, test } from 'vitest';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { AuthoringService } from '../../src/features/authoring/service';
import { SettingsService } from '../../src/features/settings/service';
import { AssetTemplateService } from '../../src/features/prompts/asset-template-service';
import type { LlmClient } from '../../src/features/authoring/llm-client';
import type { Asset, Project } from '../../src/shared/domain';

test('two asset stages keep editable multiline text and freeze the version used by each stage', async () =>
  withContinuousFixture(async (fixture) => {
    const project = fixture.projects.save({
      ...fixture.project,
      description: '雨天的童话城市',
      style: '水彩',
    });
    const asset = fixture.assets.create({
      projectId: project.id,
      type: 'character',
      name: '小雨',
      brief: '短发女孩',
      prompt: '用户已有图片提示词',
    });
    const settings = new SettingsService(fixture.db, fixture.root, {
      get: () => '',
      set: () => {},
    });
    settings.saveProvider({
      name: 'Mock',
      baseUrl: 'http://localhost:1/v1',
      headers: [],
      enabled: true,
      models: [{ id: 'mock', name: 'Mock', model: 'mock', timeoutMs: 1000 }],
    });
    const outputs = [
      '短发，黄色雨衣\n袖口有蓝色纽扣。',
      '水彩，单张头像\n保留黄色雨衣领口和短发。',
    ];
    const requests: string[] = [];
    const client = {
      generate: async (_provider: unknown, _model: unknown, messages: unknown) => {
        requests.push(JSON.stringify(messages));
        return outputs.shift()!;
      },
    } as unknown as LlmClient;
    const authoring = new AuthoringService(fixture.db, fixture.projects, settings, client);
    const design = await authoring.generateAssetStage({ assetId: asset.id, stage: 'design' });
    expect(design.design).toBe('短发，黄色雨衣\n袖口有蓝色纽扣。');
    expect(design.prompt).toBe('用户已有图片提示词');
    expect(design.templateSelections?.design).toBe('builtin:asset:character:design:v1');
    const templates = new AssetTemplateService(fixture.db);
    const portrait = templates
      .list({ assetType: 'character', stage: 'imagePrompt' })
      .find((template) => template.name === '角色头像')!;
    const currentProject = fixture.db.require<Project>('project', project.id);
    templates.setProjectDefault({
      projectId: project.id,
      expectedRevision: currentProject.revision,
      assetType: 'character',
      stage: 'imagePrompt',
      versionId: portrait.versions[0].id,
    });
    const image = await authoring.generateAssetStage({ assetId: asset.id, stage: 'imagePrompt' });
    expect(image.prompt).toBe('水彩，单张头像\n保留黄色雨衣领口和短发。');
    expect(image.design).toBe(design.design);
    expect(image.promptFormat).toBe('complete');
    expect(image.templateSelections?.imagePrompt).toBe(portrait.versions[0].id);
    expect(requests[1]).toContain('袖口有蓝色纽扣');
    expect(requests[1]).toContain('雨天的童话城市');
    expect(requests[1]).toContain('水彩');
    expect(requests[1]).not.toContain('zh、en');
    const nextProject = fixture.db.require<Project>('project', project.id);
    templates.setProjectDefault({
      projectId: project.id,
      expectedRevision: nextProject.revision,
      assetType: 'character',
      stage: 'imagePrompt',
      versionId: 'builtin:asset:character:imagePrompt:v1',
    });
    expect(
      templates.resolve({ projectId: project.id, assetId: asset.id, stage: 'imagePrompt' }).version
        .id,
    ).toBe(portrait.versions[0].id);
    expect(fixture.db.list('asset_authoring_record', asset.id)).toHaveLength(2);
  }));

test('asset stage generation rejects empty design, empty output and concurrent edits without overwriting', async () =>
  withContinuousFixture(async (fixture) => {
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'prop',
      name: '信封',
      description: '红封蜡',
      prompt: '保留用户提示词',
    });
    const settings = new SettingsService(fixture.db, fixture.root, {
      get: () => '',
      set: () => {},
    });
    settings.saveProvider({
      name: 'Mock',
      baseUrl: 'http://localhost:1/v1',
      headers: [],
      enabled: true,
      models: [{ id: 'mock', name: 'Mock', model: 'mock', timeoutMs: 1000 }],
    });
    let output = '   ';
    let concurrentEdit = false;
    const client = {
      generate: async () => {
        if (concurrentEdit)
          fixture.assets.save({
            ...fixture.db.require<Asset>('asset', asset.id),
            design: '用户更新的设定',
          });
        return output;
      },
    } as unknown as LlmClient;
    const authoring = new AuthoringService(fixture.db, fixture.projects, settings, client);
    await expect(
      authoring.generateAssetStage({ assetId: asset.id, stage: 'imagePrompt' }),
    ).rejects.toMatchObject({ code: 'ASSET_DESIGN_REQUIRED' });
    await expect(
      authoring.generateAssetStage({ assetId: asset.id, stage: 'design' }),
    ).rejects.toMatchObject({ code: 'EMPTY_GENERATION' });
    expect(fixture.db.require<Asset>('asset', asset.id).prompt).toBe('保留用户提示词');
    output = 'AI 的设定';
    concurrentEdit = true;
    await expect(
      authoring.generateAssetStage({ assetId: asset.id, stage: 'design' }),
    ).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
    expect(fixture.db.require<Asset>('asset', asset.id).design).toBe('用户更新的设定');
  }));
