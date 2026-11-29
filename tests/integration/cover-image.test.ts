/**
 * 封面底图：带出场角色参考图、固定 1920×1080 出图；底图只能选本封面的版本。
 */
import { expect, test } from 'vitest';
import { resolve } from 'node:path';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { GenerationService } from '../../src/features/jobs/service';
import { SettingsService } from '../../src/features/settings/service';
import { WorkflowService } from '../../src/features/workflows/service';
import { CoverService } from '../../src/features/cover/service';
import { capturedFrames, keyframeSourceAssets } from '../../src/features/storyboard/board-view';
import type { Job, Video } from '../../src/shared/domain';

type Fixture = Parameters<Parameters<typeof withContinuousFixture>[0]>[0];

/** 图片工作流绑定两张参考图，可以验证参考图的带入。 */
function setup(fixture: Fixture) {
  const settings = new SettingsService(fixture.db, fixture.assets.media.root, {
    get: () => '',
    set: () => {},
  });
  const service = settings.saveComfyService({
    name: 'Images',
    baseUrl: 'http://127.0.0.1:1',
    headers: [],
    enabled: true,
  });
  const workflow = new WorkflowService(fixture.db).save({
    name: 'Images',
    serviceId: service.id,
    outputType: 'image',
    template: {
      '1': { class_type: 'SaveImage', inputs: { text: '' } },
      '2': { class_type: 'LoadImage', inputs: { image: '' } },
      '3': { class_type: 'LoadImage', inputs: { image: '' } },
    },
    mappings: [
      { source: 'prompt', nodeId: '1', input: 'text' },
      { source: 'referenceImages', nodeId: '2', input: 'image', referenceIndex: 0 },
      { source: 'referenceImages', nodeId: '3', input: 'image', referenceIndex: 1 },
    ],
    outputNodes: ['1'],
  });
  fixture.projects.save({ ...fixture.project, imageWorkflowId: workflow.id });
  const jobs = new GenerationService(
    fixture.db,
    fixture.projects,
    fixture.assets,
    settings,
    () => {},
  );
  const covers = new CoverService(
    fixture.db,
    fixture.projects,
    fixture.assets,
    settings,
    {} as never,
    jobs,
  );
  return covers;
}

async function character(fixture: Fixture, name: string) {
  const asset = fixture.assets.create({
    projectId: fixture.project.id,
    videoId: fixture.video.id,
    type: 'character',
    name,
    brief: `${name}的外貌`,
  });
  await fixture.assets.addVersion(asset.id, resolve('tests/fixtures/visuals/forest.png'));
  return asset;
}

function videoRevision(fixture: Fixture) {
  return fixture.db.require<Video>('video', fixture.video.id).revision;
}

function saveCover(fixture: Fixture, covers: CoverService, characterNames: string[]) {
  const cover = covers.get({ videoId: fixture.video.id });
  covers.save({
    videoId: fixture.video.id,
    expectedRevision: videoRevision(fixture),
    cover: { ...cover, scene: '奶奶举着破毛衣惊叫', characterNames },
  });
}

test('生成封面底图', async () =>
  withContinuousFixture(async (fixture) => {
    const covers = setup(fixture);
    await character(fixture, 'Maya');
    await character(fixture, 'Grandma');
    saveCover(fixture, covers, ['Maya', 'Grandma']);
    const job = covers.generateImage({
      videoId: fixture.video.id,
      expectedRevision: videoRevision(fixture),
    });
    expect(job.snapshot.references).toHaveLength(2);
    expect(job.snapshot.prompt).toContain('不要出现任何文字');
    expect(job.snapshot.prompt).toContain('奶奶举着破毛衣惊叫');
    expect(job.snapshot.parameters?.width).toBe(1920);
    expect(job.snapshot.parameters?.height).toBe(1080);
    expect(covers.get({ videoId: fixture.video.id }).assetId).toBe(job.assetId);
  }));

test('本集角色引用共享素材的图片时也带作参考图', async () =>
  withContinuousFixture(async (fixture) => {
    const covers = setup(fixture);
    const shared = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'character',
      name: 'Lily',
      brief: 'Lily的外貌',
    });
    const sharedVersion = await fixture.assets.addVersion(
      shared.id,
      resolve('tests/fixtures/visuals/forest.png'),
    );
    // 本集里的 Lily 自己没有图片版本，采用的是共享 Lily 的版本。
    fixture.db.put(
      'asset',
      'episode-lily',
      {
        projectId: fixture.project.id,
        videoId: fixture.video.id,
        type: 'character',
        name: 'Lily',
        description: '',
        prompt: '',
        sourceAssetVersionId: sharedVersion.id,
        adoptedVersionId: sharedVersion.id,
      },
      0,
      fixture.project.id,
    );
    saveCover(fixture, covers, ['Lily']);
    const job = covers.generateImage({
      videoId: fixture.video.id,
      expectedRevision: videoRevision(fixture),
    });
    expect(job.snapshot.references.map((reference) => reference.assetVersionId)).toEqual([
      sharedVersion.id,
    ]);
  }));

test('竖版视频封面仍为横版', async () =>
  withContinuousFixture(async (fixture) => {
    const covers = setup(fixture);
    const old = fixture.db.require<Video>('video', fixture.video.id);
    fixture.db.put(
      'video',
      old.id,
      { ...old, spec: { ...old.spec, aspectRatio: '9:16', width: 1080, height: 1920 } },
      old.revision,
    );
    saveCover(fixture, covers, []);
    const job = covers.generateImage({
      videoId: fixture.video.id,
      expectedRevision: videoRevision(fixture),
    });
    expect(job.snapshot.parameters?.width).toBe(1920);
    expect(job.snapshot.parameters?.height).toBe(1080);
  }));

test('角色名对不上时无参考图生成', async () =>
  withContinuousFixture(async (fixture) => {
    const covers = setup(fixture);
    saveCover(fixture, covers, ['不存在']);
    const job = covers.generateImage({
      videoId: fixture.video.id,
      expectedRevision: videoRevision(fixture),
    });
    expect(job.snapshot.references).toEqual([]);
  }));

test('封面素材不出现在参考素材选择里', async () =>
  withContinuousFixture(async (fixture) => {
    const covers = setup(fixture);
    saveCover(fixture, covers, []);
    const job = covers.generateImage({
      videoId: fixture.video.id,
      expectedRevision: videoRevision(fixture),
    });
    const workspace = fixture.projects.workspace(fixture.video.id);
    expect(capturedFrames(workspace).map((asset) => asset.id)).not.toContain(job.assetId);
  }));

test('只能选本封面的版本', async () =>
  withContinuousFixture(async (fixture) => {
    const covers = setup(fixture);
    const other = await character(fixture, 'Leo');
    saveCover(fixture, covers, []);
    covers.generateImage({ videoId: fixture.video.id, expectedRevision: videoRevision(fixture) });
    const otherVersion = fixture.projects
      .workspace(fixture.video.id)
      .assetVersions.find((version) => version.assetId === other.id)!;
    expect(() =>
      covers.pickBackground({
        videoId: fixture.video.id,
        expectedRevision: videoRevision(fixture),
        versionId: otherVersion.id,
      }),
    ).toThrow(expect.objectContaining({ code: 'INVALID_IMAGE_VERSION' }));
  }));

test('选本封面的版本作为底图', async () =>
  withContinuousFixture(async (fixture) => {
    const covers = setup(fixture);
    saveCover(fixture, covers, []);
    const job: Job = covers.generateImage({
      videoId: fixture.video.id,
      expectedRevision: videoRevision(fixture),
    });
    const version = await fixture.assets.addVersion(
      job.assetId!,
      resolve('tests/fixtures/visuals/forest.png'),
    );
    covers.pickBackground({
      videoId: fixture.video.id,
      expectedRevision: videoRevision(fixture),
      versionId: version.id,
    });
    expect(covers.get({ videoId: fixture.video.id }).backgroundVersionId).toBe(version.id);
  }));

test('封面素材不出现在关键帧来源里', async () =>
  withContinuousFixture(async (fixture) => {
    const covers = setup(fixture);
    saveCover(fixture, covers, []);
    const job = covers.generateImage({
      videoId: fixture.video.id,
      expectedRevision: videoRevision(fixture),
    });
    await fixture.assets.addVersion(job.assetId!, resolve('tests/fixtures/visuals/forest.png'));
    const workspace = fixture.projects.workspace(fixture.video.id);
    const shot = { referenceVersionIds: [], shots: [] } as never;
    expect(keyframeSourceAssets(workspace, shot, 'beat').map((asset) => asset.id)).not.toContain(
      job.assetId,
    );
  }));

test('API 生图设了固定竖版尺寸时封面仍取横版', async () =>
  withContinuousFixture(async (fixture) => {
    const requests: Array<{ parameters?: Record<string, unknown> }> = [];
    const settings = {
      resolveImageGeneration: () => ({
        source: 'openai',
        size: '1024x1536',
        model: {
          model: 'gpt-image-1',
          imageOptions: { sizes: ['1024x1536', '1536x1024', '1024x1024'] },
        },
      }),
    } as never;
    const jobs = {
      generateAsset: (input: { parameters?: Record<string, unknown> }) => {
        requests.push(input);
        return { id: 'job' };
      },
    } as never;
    const covers = new CoverService(
      fixture.db,
      fixture.projects,
      fixture.assets,
      settings,
      {} as never,
      jobs,
    );
    saveCover(fixture, covers, []);
    covers.generateImage({ videoId: fixture.video.id, expectedRevision: videoRevision(fixture) });
    expect(requests[0].parameters?.size).toBe('1536x1024');
    covers.generateImage({
      videoId: fixture.video.id,
      expectedRevision: videoRevision(fixture),
      aspectRatio: '3:4',
    });
    expect(requests[1].parameters?.size).toBe('1024x1536');
    expect(requests[1].parameters?.width).toBe(1080);
    expect(requests[1].parameters?.height).toBe(1440);
  }));

test('生成 3:4 竖版独立底图与导入本地 3:4 底图，不覆盖 16:9 底图且不混入分镜参考', async () =>
  withContinuousFixture(async (fixture) => {
    const covers = setup(fixture);
    await character(fixture, 'Maya');
    saveCover(fixture, covers, ['Maya']);
    const wideJob = covers.generateImage({
      videoId: fixture.video.id,
      expectedRevision: videoRevision(fixture),
    });
    const portraitJob = covers.generateImage({
      videoId: fixture.video.id,
      expectedRevision: videoRevision(fixture),
      aspectRatio: '3:4',
    });
    expect(portraitJob.assetId).not.toBe(wideJob.assetId);
    expect(portraitJob.snapshot.parameters?.width).toBe(1080);
    expect(portraitJob.snapshot.parameters?.height).toBe(1440);
    expect(portraitJob.snapshot.prompt).toContain('竖版 3:4 海报构图');
    expect(covers.get({ videoId: fixture.video.id }).portraitAssetId).toBe(portraitJob.assetId);

    const workspace = fixture.projects.workspace(fixture.video.id);
    expect(capturedFrames(workspace).map((asset) => asset.id)).not.toContain(portraitJob.assetId);

    const imported = await covers.importBackground({
      videoId: fixture.video.id,
      expectedRevision: videoRevision(fixture),
      aspectRatio: '3:4',
      path: resolve('tests/fixtures/visuals/forest.png'),
    });
    expect(imported.cover?.portraitBackgroundVersionId).toBeTruthy();
    expect(imported.cover?.backgroundVersionId).toBeUndefined();
  }));

test('纯 AI 平台封面生图：合并画面文字、附带系列参考封面、转发自定义模型并支持局部微调重绘', async () =>
  withContinuousFixture(async (fixture) => {
    const requests: {
      assetId: string;
      references?: { assetVersionId: string; role: string }[];
      referenceImageIds?: string[];
      imageGeneration?: unknown;
      parameters?: Record<string, unknown>;
    }[] = [];
    const settings = {
      resolveImageGeneration: () => ({
        source: 'openai',
        provider: { id: 'p1', name: 'OpenAI' },
        model: {
          id: 'm1',
          model: 'gpt-image-1',
          imageOptions: {
            supportsReferences: true,
            maxReferences: 4,
            sizes: ['1024x1536', '1536x1024', '1024x1024'],
          },
        },
      }),
    } as never;
    const jobs = {
      generateAsset: (input: (typeof requests)[number]) => {
        requests.push(input);
        return { id: `job-${requests.length}`, assetId: input.assetId };
      },
    } as never;
    const covers = new CoverService(
      fixture.db,
      fixture.projects,
      fixture.assets,
      settings,
      {} as never,
      jobs,
    );
    await character(fixture, 'Maya');
    const mayaAsset = fixture.projects
      .workspace(fixture.video.id)
      .assets.find((item) => item.name === 'Maya')!;
    const mayaVersion = fixture.projects
      .workspace(fixture.video.id)
      .assetVersions.find((item) => item.assetId === mayaAsset.id)!;
    const sample = await covers.importSample({
      projectId: fixture.project.id,
      path: resolve('tests/fixtures/visuals/forest.png'),
    });
    const template = covers.getTemplate({ projectId: fixture.project.id });
    covers.saveTemplate({
      projectId: fixture.project.id,
      expectedRevision: fixture.projects.workspace(fixture.video.id).project.revision,
      template: { ...template, sampleFileIds: [sample.fileId] },
    });
    const cover = covers.get({ videoId: fixture.video.id });
    covers.save({
      videoId: fixture.video.id,
      expectedRevision: videoRevision(fixture),
      cover: {
        ...cover,
        platforms: {
          wechat: {
            aspectRatio: '3:4',
            style: 'poster',
            presetId: 'movie-poster',
            referenceAssetVersionIds: [mayaVersion.id],
            imagePrompt: `3:4 竖版电影海报：参考 @[示例封面](sample-${sample.fileId}) 的排版，上方深绿树荫留白，右上半透明金边胶囊 "第10集"，大号双色主标题 "请帮我留一会儿"，下方 @[Maya](${mayaVersion.id}) 在集市摊位前露出惊喜表情。`,
            scene: '',
            characterNames: ['Maya'],
            headline: { text: '请帮我留一会儿', emphasis: [3, 4, 5, 6] },
            headlines: [],
            layout: 'top',
            publishTitle: '周末集市开张啦！',
            publishDescription: '摊位刚开张 #你好奇遇',
          },
        },
      },
    });

    const customModel = {
      source: 'openai' as const,
      modelRef: { providerId: 'p1', modelId: 'm1' },
    };
    const job = covers.generateImage({
      videoId: fixture.video.id,
      expectedRevision: videoRevision(fixture),
      platform: 'wechat',
      aspectRatio: '3:4',
      imageGeneration: customModel,
    });
    const asset = fixture.db.require<{ prompt: string }>('asset', job.assetId!);
    expect(asset.prompt).toContain('第 1 张参考图：@图1（Maya）；第 2 张参考图：@图2（示例封面）');
    expect(asset.prompt).toContain('参考 @图2（示例封面） 的排版');
    expect(asset.prompt).toContain('@图1（Maya） 在集市摊位前露出惊喜表情');
    expect(asset.prompt).toContain('"请帮我留一会儿"');
    expect(asset.prompt).toContain('"第10集"');
    expect(requests[0].references?.map((item) => item.role)).toEqual(['character']);
    expect(requests[0].referenceImageIds).toHaveLength(1);
    expect(requests[0].imageGeneration).toEqual(customModel);

    // 显式清空 referenceAssetVersionIds 为 [] 时，不应再从旧 characterNames 回退塞入角色图。
    const latestCover = covers.get({ videoId: fixture.video.id });
    covers.save({
      videoId: fixture.video.id,
      expectedRevision: videoRevision(fixture),
      cover: {
        ...latestCover,
        platforms: {
          ...latestCover.platforms,
          wechat: {
            ...latestCover.platforms!.wechat!,
            referenceAssetVersionIds: [],
            useSampleReference: false,
            imagePrompt: '纯风景 3:4 封面，不带角色。',
          },
        },
      },
    });
    covers.generateImage({
      videoId: fixture.video.id,
      expectedRevision: videoRevision(fixture),
      platform: 'wechat',
      aspectRatio: '3:4',
    });
    expect(requests[1].references).toEqual([]);
    expect(requests[1].referenceImageIds).toBeUndefined();

    // 导入一张成品封面作为基准，再发局部微调重绘请求。
    const imported = await covers.importBackground({
      videoId: fixture.video.id,
      expectedRevision: videoRevision(fixture),
      platform: 'wechat',
      aspectRatio: '3:4',
      path: resolve('tests/fixtures/visuals/forest.png'),
    });
    const baseVersionId = imported.cover?.platforms?.wechat?.backgroundVersionId!;
    covers.generateImage({
      videoId: fixture.video.id,
      expectedRevision: videoRevision(fixture),
      platform: 'wechat',
      aspectRatio: '3:4',
      refineInstruction: '把右上角标改成第11集',
      baseVersionId,
    });
    const refinedAsset = fixture.db.require<{ prompt: string }>('asset', job.assetId!);
    expect(refinedAsset.prompt).toContain('基于第一张参考封面图进行局部微调重绘');
    expect(refinedAsset.prompt).toContain('把右上角标改成第11集');
    expect(requests[2].references?.[0]).toMatchObject({
      assetVersionId: baseVersionId,
      role: 'frame',
    });
  }));
