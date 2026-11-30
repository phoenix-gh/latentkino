/**
 * 预发布 agent 服务：发布包摘要、平台封面设计套用并保存、生图任务状态、采用封面、
 * 发布文案合并与平台字数检查、成片导出状态。模型与生图服务均使用测试替身。
 */
import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { AgentPublishService } from '../../src/features/agent/publish-service';
import { AuthoringService } from '../../src/features/authoring/service';
import { CoverService } from '../../src/features/cover/service';
import { editSignature } from '../../src/features/editing/service';
import { upgradeSubtitleTracks } from '../../src/features/editing/subtitles';
import type { EditDocument } from '../../src/features/editing/types';
import { GenerationService } from '../../src/features/jobs/service';
import { SettingsService } from '../../src/features/settings/service';
import { WorkflowService } from '../../src/features/workflows/service';
import type { Video } from '../../src/shared/domain';

type Fixture = Parameters<Parameters<typeof withContinuousFixture>[0]>[0];

const FOREST_PNG = resolve('tests/fixtures/visuals/forest.png');

const DESIGN_REPLY = JSON.stringify({
  imagePrompt: '竖版 3:4 海报，小水獭站在木摊前看着蓝鸟木雕，上方写“请帮我留一会儿”',
  scene: '小水獭站在木摊前看着蓝鸟木雕',
  characters: ['小水獭'],
  layout: 'top',
  style: 'poster',
  visualStyle: '圆润无描边双色大字',
  typography: {
    brandText: '你好，奇遇',
    badgeText: '第10集',
    headline: { text: '请帮我留一会儿', emphasisTexts: ['留一会儿'] },
    headlines: [{ text: '请帮我留一会儿', emphasisTexts: ['留一会儿'] }],
  },
  publish: {
    title: '小水獭想留住蓝鸟木雕',
    description: '周末集市开张啦，小水獭遇到心爱的木雕。#动画 #亲子',
  },
  rationale: '视频号竖版海报',
});

/** 图片走 ComfyUI 工作流（不会真正连接），语言模型返回固定回复并记录请求。 */
function setup(fixture: Fixture, replies: string[]) {
  const settings = new SettingsService(fixture.db, fixture.assets.media.root, {
    get: () => '',
    set: () => {},
  });
  const comfy = settings.saveComfyService({
    name: 'Images',
    baseUrl: 'http://127.0.0.1:1',
    headers: [],
    enabled: true,
  });
  const workflow = new WorkflowService(fixture.db).save({
    name: 'Images',
    serviceId: comfy.id,
    outputType: 'image',
    template: { '1': { class_type: 'SaveImage', inputs: { text: '' } } },
    mappings: [{ source: 'prompt', nodeId: '1', input: 'text' }],
    outputNodes: ['1'],
  });
  fixture.projects.save({ ...fixture.project, imageWorkflowId: workflow.id });
  settings.resolveModel = (() => ({ provider: {}, model: {} })) as never;
  const llm = {
    generate: async () => {
      const reply = replies.shift();
      if (reply === undefined) throw new Error('测试没有准备模型回复');
      return reply;
    },
  } as never;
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
    llm,
    jobs,
  );
  const events: unknown[] = [];
  const service = new AgentPublishService(fixture.db, fixture.projects, covers, (event) =>
    events.push(event),
  );
  return { service, covers, events };
}

function saveScript(fixture: Fixture) {
  const old = fixture.projects.workspace(fixture.video.id).video;
  fixture.db.put('video', old.id, { ...old, productionMode: 'storyboard' }, old.revision);
  new AuthoringService(fixture.db, fixture.projects, {} as never, {} as never).save({
    videoId: fixture.video.id,
    stage: 'script',
    content: '[00-03s] 集市木摊\n画面：小水獭看着蓝鸟木雕。',
  });
}

async function character(fixture: Fixture, name: string) {
  const asset = fixture.assets.create({
    projectId: fixture.project.id,
    videoId: fixture.video.id,
    type: 'character',
    name,
    brief: `${name}的外貌`,
  });
  return fixture.assets.addVersion(asset.id, FOREST_PNG);
}

function videoRevision(fixture: Fixture) {
  return fixture.db.require<Video>('video', fixture.video.id).revision;
}

test('发布包列出全部平台规范，未准备的平台不报缺项', async () =>
  withContinuousFixture(async (fixture) => {
    const { service } = setup(fixture, []);
    const publishPackage = service.getPackage({ videoId: fixture.video.id });
    expect(publishPackage.platforms.map((item) => item.platform)).toEqual([
      'youtube',
      'bilibili',
      'wechat',
      'xiaohongshu',
      'douyin',
    ]);
    const wechat = publishPackage.platforms.find((item) => item.platform === 'wechat')!;
    expect(wechat.spec.titleLimit).toMatchObject({ min: 6, max: 16 });
    expect(wechat.spec.includeHashtags).toBe(true);
    expect(wechat.planned).toBe(false);
    expect(publishPackage.finalVideo.status).toBe('not_edited');
    expect(publishPackage.designPresets.length).toBeGreaterThan(0);
    expect(publishPackage.warnings.every((warning) => !warning.platform)).toBe(true);
  }));

test('设计平台封面后套用角色引用并保存，生图、采用后发布包反映状态', async () =>
  withContinuousFixture(async (fixture) => {
    saveScript(fixture);
    const otterVersion = await character(fixture, '小水獭');
    const { service, events } = setup(fixture, [DESIGN_REPLY]);

    const designed = await service.designCover({
      videoId: fixture.video.id,
      platform: 'wechat',
      instruction: '温暖一点',
    });
    expect(designed.plan.designed).toBe(true);
    expect(designed.plan.publishTitle).toBe('小水獭想留住蓝鸟木雕');
    expect(designed.warnings).toEqual([]);
    const savedPlan = fixture.db.require<Video>('video', fixture.video.id).cover!.platforms!
      .wechat!;
    expect(savedPlan.referenceAssetVersionIds).toEqual([otterVersion.id]);
    expect(savedPlan.imagePrompt).toContain(`@[小水獭](${otterVersion.id})`);
    expect(savedPlan.posterTexts?.headline).toBe('请帮我留一会儿');
    expect(savedPlan.aspectRatio).toBe('3:4');
    expect(events).toContainEqual({ type: 'video.updated', entityId: fixture.video.id });

    const job = service.generateCoverImage({ videoId: fixture.video.id, platform: 'wechat' });
    expect(job.jobId).toBeTruthy();
    let wechat = service
      .getPackage({ videoId: fixture.video.id })
      .platforms.find((item) => item.platform === 'wechat')!;
    expect(wechat.planned).toBe(true);
    expect(wechat.image.latestJob?.jobId).toBe(job.jobId);
    expect(wechat.image.versions).toEqual([]);

    // 模拟生图完成：封面素材多出一个版本。
    const version = await fixture.assets.addVersion(job.assetId!, FOREST_PNG);
    wechat = service
      .getPackage({ videoId: fixture.video.id })
      .platforms.find((item) => item.platform === 'wechat')!;
    expect(wechat.image.versions.map((item) => item.versionId)).toEqual([version.id]);
    expect(wechat.image.adoptedFileId).toBeUndefined();

    const adopted = service.adoptCover({
      videoId: fixture.video.id,
      platform: 'wechat',
      versionId: version.id,
    });
    expect(adopted.adoptedFileId).toBe(version.fileId);
    const cover = fixture.db.require<Video>('video', fixture.video.id).cover!;
    expect(cover.platforms?.wechat?.adoptedFileId).toBe(version.fileId);
    expect(cover.platforms?.wechat?.backgroundVersionId).toBe(version.id);
    expect(cover.adoptedFileId).toBe(version.fileId);
    const publishPackage = service.getPackage({ videoId: fixture.video.id });
    wechat = publishPackage.platforms.find((item) => item.platform === 'wechat')!;
    expect(wechat.image.versions[0]).toMatchObject({ selected: true, adopted: true });
    expect(publishPackage.warnings.filter((warning) => warning.platform === 'wechat')).toEqual([]);
  }));

test('不能采用其他平台或不存在的封面版本', async () =>
  withContinuousFixture(async (fixture) => {
    const { service, covers } = setup(fixture, []);
    const imported = await covers.importBackground({
      videoId: fixture.video.id,
      expectedRevision: videoRevision(fixture),
      platform: 'wechat',
      path: FOREST_PNG,
    });
    const versionId = imported.cover!.platforms!.wechat!.backgroundVersionId!;
    expect(() =>
      service.adoptCover({ videoId: fixture.video.id, platform: 'douyin', versionId }),
    ).toThrow(expect.objectContaining({ code: 'INVALID_IMAGE_VERSION' }));
    expect(() =>
      service.adoptCover({
        videoId: fixture.video.id,
        platform: 'wechat',
        versionId: randomUUID(),
      }),
    ).toThrow(expect.objectContaining({ code: 'INVALID_IMAGE_VERSION' }));
  }));

test('发布文案按语言合并，平台专属文案超限时返回检查结果', async () =>
  withContinuousFixture(async (fixture) => {
    saveScript(fixture);
    const reply = ['=== zh-Hans ===', '小水獭的周末集市', '', '集市开张啦。'].join('\n');
    const translation = ['=== en ===', "Otter's Weekend Market", '', 'The market opens.'].join(
      '\n',
    );
    const { service, covers } = setup(fixture, [reply, translation]);
    const cover = covers.get({ videoId: fixture.video.id });
    covers.save({
      videoId: fixture.video.id,
      expectedRevision: videoRevision(fixture),
      cover: { ...cover, publishTexts: { ja: { title: 'カワウソ', description: '市場' } } },
    });

    const generated = await service.writeTexts({ videoId: fixture.video.id, mode: 'generate' });
    expect(generated.writtenLanguages).toEqual(['zh-Hans']);
    const translated = await service.writeTexts({
      videoId: fixture.video.id,
      mode: 'translate',
      languages: ['en'],
    });
    expect(translated.publishTexts.en?.title).toBe("Otter's Weekend Market");
    const texts = covers.get({ videoId: fixture.video.id }).publishTexts!;
    expect(Object.keys(texts).sort()).toEqual(['en', 'ja', 'zh-Hans']);
    expect(texts['zh-Hans']).toEqual({ title: '小水獭的周末集市', description: '集市开张啦。' });

    const result = await service.writeTexts({
      videoId: fixture.video.id,
      mode: 'set',
      platforms: [
        {
          platform: 'xiaohongshu',
          title: '这是一个明显超过小红书二十字上限的笔记标题啊啊啊',
          description: '正文没有话题',
        },
      ],
    });
    expect(result.writtenPlatforms).toEqual(['xiaohongshu']);
    const codes = result.warnings.map((warning) => `${warning.platform}:${warning.code}`);
    expect(codes).toContain('xiaohongshu:TITLE_OVER');
    expect(codes).toContain('xiaohongshu:TOPICS_MISSING');
    const plan = covers.get({ videoId: fixture.video.id }).platforms!.xiaohongshu!;
    expect(plan.publishDescription).toBe('正文没有话题');

    const fixedTopics = await service.writeTexts({
      videoId: fixture.video.id,
      mode: 'set',
      platforms: [
        { platform: 'xiaohongshu', title: '小水獭的周末集市', description: '开张啦 #动画' },
      ],
    });
    expect(fixedTopics.warnings).toEqual([]);
    const xiaohongshu = service
      .getPackage({ videoId: fixture.video.id })
      .platforms.find((item) => item.platform === 'xiaohongshu')!;
    expect(xiaohongshu.publishText).toMatchObject({ source: 'platform', topics: ['动画'] });

    await expect(
      service.writeTexts({ videoId: fixture.video.id, mode: 'set' }),
    ).rejects.toMatchObject({ code: 'MISSING_INPUT' });
    await expect(
      service.writeTexts({ videoId: fixture.video.id, mode: 'translate' }),
    ).rejects.toMatchObject({ code: 'INVALID_LANGUAGE' });
  }));

test('成片只认与当前剪辑一致的成功导出', async () =>
  withContinuousFixture(async (fixture) => {
    const { service } = setup(fixture, []);
    const videoId = fixture.video.id;
    const edit = fixture.db.put(
      'edit',
      randomUUID(),
      { videoId, spec: fixture.video.spec, clips: [], sourceSignature: '' },
      0,
      videoId,
    ).data as EditDocument;
    const file = await fixture.assets.media.importFile(FOREST_PNG);
    const putExport = (signature: string) =>
      fixture.db.put(
        'edit_output',
        randomUUID(),
        {
          videoId,
          editId: edit.id,
          editRevision: edit.revision,
          signature,
          purpose: 'export',
          status: 'succeeded',
          fileId: file.id,
        },
        0,
        videoId,
      );
    expect(service.getPackage({ videoId }).finalVideo.status).toBe('not_exported');
    putExport('old-signature');
    const outdated = service.getPackage({ videoId });
    expect(outdated.finalVideo).toMatchObject({ status: 'outdated', staleFileId: file.id });
    expect(outdated.warnings.map((warning) => warning.code)).toContain('FINAL_VIDEO_OUTDATED');
    putExport(editSignature(upgradeSubtitleTracks(edit)));
    expect(service.getPackage({ videoId }).finalVideo).toMatchObject({
      status: 'ready',
      fileId: file.id,
    });
  }));

test('agent 可直接传入封面生图提示词和文案，不调用应用内置语言模型', async () =>
  withContinuousFixture(async (fixture) => {
    // 传入空的 LLM 回复队列：如果误调了内置语言模型会立刻抛错。
    const { service, covers } = setup(fixture, []);
    const heroVersion = await character(fixture, '小水獭');

    const setResult = await service.designCover({
      videoId: fixture.video.id,
      platform: 'bilibili',
      mode: 'set',
      aspectRatio: '16:9',
      characterNames: ['小水獭'],
      imagePrompt: '小水獭在集市举着热茶微笑，画面右侧醒目大字《周末集市》',
      publishTitle: '小水獭的周末集市开张啦',
      publishDescription: '手绘动画短片 #动画 #原创',
    });
    expect(setResult.warnings).toEqual([]);
    const savedBilibili = covers.get({ videoId: fixture.video.id }).platforms!.bilibili!;
    expect(savedBilibili.referenceAssetVersionIds).toEqual([heroVersion.id]);
    expect(savedBilibili.imagePrompt).toContain(`@[小水獭](${heroVersion.id})`);
    expect(savedBilibili.publishTitle).toBe('小水獭的周末集市开张啦');

    // generateCoverImage 也支持直接传入 imagePrompt，先保存再出图。
    const job = service.generateCoverImage({
      videoId: fixture.video.id,
      platform: 'douyin',
      aspectRatio: '3:4',
      imagePrompt: '竖屏特写，暖色霓虹灯下的小水獭与集市招牌',
    });
    expect(job.status).toBe('created');
    expect(covers.get({ videoId: fixture.video.id }).platforms!.douyin?.imagePrompt).toContain(
      '竖屏特写',
    );

    await expect(
      service.designCover({ videoId: fixture.video.id, platform: 'bilibili', mode: 'set' }),
    ).rejects.toMatchObject({ code: 'MISSING_INPUT' });
  }));
