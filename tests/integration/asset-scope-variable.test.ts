/**
 * {{asset_scope}} 说明当前素材是共享素材还是本集素材：
 * 连续剧的系列角色在共享库里设计，剧本里临时出现的配角是本集素材，角色设定按这个区分写法。
 */
import { expect, test } from 'vitest';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { AuthoringService } from '../../src/features/authoring/service';
import { SettingsService } from '../../src/features/settings/service';
import { PromptOverrideService } from '../../src/features/prompts/overrides';
import type { LlmClient } from '../../src/features/authoring/llm-client';

type Fixture = Parameters<Parameters<typeof withContinuousFixture>[0]>[0];

function setup(fixture: Fixture) {
  const settings = new SettingsService(fixture.db, fixture.root, { get: () => '', set: () => {} });
  // 图片提示词只按模板组装，不调用文字模型。
  const generate: LlmClient['generate'] = async () => '';
  const authoring = new AuthoringService(fixture.db, fixture.projects, settings, {
    generate,
  } as LlmClient);
  new PromptOverrideService(fixture.db).save({
    path: 'schemes/general/asset-character-image-prompt.md',
    systemPrompt: '范围：{{asset_scope}}',
    taskPrompt: '{{asset_design}}',
    expectedRevision: 0,
  });
  return authoring;
}

function scopeLine(text: string) {
  return text.split('\n')[0];
}

test('属于某一集的素材填“本集素材”，共享库素材填“共享素材”', async () =>
  withContinuousFixture(async (fixture) => {
    const authoring = setup(fixture);
    const episodeAsset = fixture.assets.create({
      projectId: fixture.project.id,
      videoId: fixture.video.id,
      type: 'character',
      name: '路过的狐狸',
      description: '一只橘色狐狸',
      design: '橘色狐狸',
    });
    const sharedAsset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'character',
      name: '主角',
      description: '一只灰色小狼',
      design: '灰色小狼',
    });
    const texts: string[] = [];
    for (const asset of [episodeAsset, sharedAsset]) {
      const result = await authoring.generateImageCreationStage({
        projectId: fixture.project.id,
        assetId: asset.id,
        assetType: 'character',
        name: asset.name,
        stage: 'imagePrompt',
        design: asset.design,
      });
      texts.push(scopeLine(result.text));
    }
    expect(texts).toEqual(['范围：本集素材', '范围：共享素材']);
  }));

test('还没有存成素材的图片创作按共享素材处理', async () =>
  withContinuousFixture(async (fixture) => {
    const authoring = setup(fixture);
    const result = await authoring.generateImageCreationStage({
      projectId: fixture.project.id,
      assetType: 'character',
      name: '主角',
      stage: 'imagePrompt',
      design: '灰色小狼',
    });
    expect(scopeLine(result.text)).toBe('范围：共享素材');
  }));
