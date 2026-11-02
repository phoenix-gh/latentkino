/**
 * 图片提示词环节的尺寸占位符：{{image_size}} 为本次出图选择的尺寸，
 * {{video_aspect_ratio}} 为素材所属视频的画幅；没有对应数据时为空，独占一行时整行删除。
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
    path: 'schemes/general/asset-scene-image-prompt.md',
    systemPrompt: '尺寸：{{image_size}}\n{{video_aspect_ratio}}\n结尾',
    taskPrompt: '{{asset_design}}',
    expectedRevision: 0,
  });
  return authoring;
}

test('图片提示词填入本次选择的出图尺寸和素材所属视频的画幅', async () =>
  withContinuousFixture(async (fixture) => {
    const authoring = setup(fixture);
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      videoId: fixture.video.id,
      type: 'scene',
      name: '崖顶',
      description: '森林边的悬崖',
      design: '红褐色岩石悬崖',
    });
    const result = await authoring.generateImageCreationStage({
      projectId: fixture.project.id,
      assetId: asset.id,
      assetType: 'scene',
      name: '崖顶',
      stage: 'imagePrompt',
      design: '红褐色岩石悬崖',
      imageSize: '1536x1024',
    });
    expect(result.text).toBe(
      `尺寸：3:2 横幅 · 1536 × 1024\n${fixture.video.spec.aspectRatio}\n结尾\n\n红褐色岩石悬崖`,
    );
  }));

test('没有选择尺寸、素材不属于视频时，两个占位符为空且独占一行的整行删除', async () =>
  withContinuousFixture(async (fixture) => {
    const authoring = setup(fixture);
    const result = await authoring.generateImageCreationStage({
      projectId: fixture.project.id,
      assetType: 'scene',
      name: '崖顶',
      stage: 'imagePrompt',
      design: '红褐色岩石悬崖',
    });
    expect(result.text).toBe('尺寸：\n结尾\n\n红褐色岩石悬崖');
  }));

test('由模型决定尺寸时写明由模型决定，竖幅和方图写明朝向', async () =>
  withContinuousFixture(async (fixture) => {
    const authoring = setup(fixture);
    const texts: string[] = [];
    for (const imageSize of ['auto', '1024x1536', '1024x1024']) {
      const result = await authoring.generateImageCreationStage({
        projectId: fixture.project.id,
        assetType: 'scene',
        name: '崖顶',
        stage: 'imagePrompt',
        design: '红褐色岩石悬崖',
        imageSize,
      });
      texts.push(result.text.split('\n')[0]);
    }
    expect(texts).toEqual([
      '尺寸：由模型决定',
      '尺寸：2:3 竖幅 · 1024 × 1536',
      '尺寸：1:1 方图 · 1024 × 1024',
    ]);
  }));
