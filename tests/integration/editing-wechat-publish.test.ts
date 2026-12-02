import { randomUUID } from 'node:crypto';
import { unlink } from 'node:fs/promises';
import { test, expect } from 'vitest';
import { EditingService, editSignature } from '../../src/features/editing/service';
import {
  addVariant,
  applyVariant,
  variantDocumentForRender,
} from '../../src/features/editing/variants';
import { withContinuousFixture } from '../helpers/continuous-fixture';

test('视频号发布优先选当前剪辑的标准导出，忽略预览、旧剪辑和丢失的文件', async () =>
  withContinuousFixture(async (fixture) => {
    const { db, projects, video, assets } = fixture;
    const editor = new EditingService(db, projects, assets.media, () => {});
    expect(editor.wechatPublishInfo(video.id).videoPath).toBe('');
    expect(db.list('edit', video.id)).toHaveLength(0);
    const { signature, document } = editor.get(video.id);
    const standard = await assets.media.writeBuffer(Buffer.from('standard'), '.mp4');
    const clean = await assets.media.writeBuffer(Buffer.from('clean'), '.mp4');
    const addOutput = (
      purpose: 'preview' | 'export',
      editSignature: string,
      fileId: string,
      includeSubtitles?: boolean,
    ) =>
      db.put(
        'edit_output',
        randomUUID(),
        {
          videoId: video.id,
          editId: document.id,
          editRevision: document.revision,
          signature: editSignature,
          purpose,
          status: 'succeeded',
          includeSubtitles,
          fileId,
        },
        0,
        video.id,
      );

    addOutput('preview', signature, standard.id);
    addOutput('export', 'old', standard.id);
    expect(editor.wechatPublishInfo(video.id)).toMatchObject({
      shortTitle: video.title,
      description: '',
      topics: [],
      videoPath: '',
      coverPath: '',
    });
    addOutput('export', signature, standard.id);
    addOutput('export', signature, clean.id, false);
    expect(editor.wechatPublishInfo(video.id).videoPath).toBe(assets.media.resolve(standard.id));
    await unlink(assets.media.resolve(standard.id));
    expect(editor.wechatPublishInfo(video.id).videoPath).toBe(assets.media.resolve(clean.id));
    await unlink(assets.media.resolve(clean.id));
    expect(editor.wechatPublishInfo(video.id).videoPath).toBe('');
  }));

test('视频号发布 JSON 优先读取 platforms.wechat 的短标题、描述话题与专属采用封面', async () =>
  withContinuousFixture(async (fixture) => {
    const { db, projects, video, assets } = fixture;
    const editor = new EditingService(db, projects, assets.media, () => {});
    const ytCover = await assets.media.writeBuffer(Buffer.from('yt-cover'), '.png');
    const wechatCover = await assets.media.writeBuffer(Buffer.from('wx-cover'), '.png');
    const stored = db.require<typeof video>('video', video.id);
    db.put(
      'video',
      video.id,
      {
        ...stored,
        cover: {
          scene: '',
          characterNames: [],
          headlines: [],
          headline: { text: '', emphasis: [] },
          layout: 'bottom',
          adoptedFileId: ytCover.id,
          publishTexts: {
            'zh-Hans': { title: '旧版标题', description: '旧版简介 #旧话题' },
          },
          platforms: {
            wechat: {
              aspectRatio: '3:4',
              style: 'poster',
              scene: '',
              characterNames: [],
              headline: { text: '请帮我留一会儿', emphasis: [3, 4, 5, 6] },
              headlines: [],
              layout: 'top',
              publishTitle: '周末小摊开张啦！',
              publishDescription: '水獭小摊开张！\n#你好奇遇 #英语启蒙',
              adoptedFileId: wechatCover.id,
            },
          },
        },
      },
      stored.revision,
    );

    const info = editor.wechatPublishInfo(video.id);
    expect(info.shortTitle).toBe('周末小摊开张啦！');
    expect(info.description).toBe('水獭小摊开张！\n#你好奇遇 #英语启蒙');
    expect(info.topics).toEqual(['你好奇遇', '英语启蒙']);
    expect(info.coverPath).toBe(assets.media.resolve(wechatCover.id));
  }));

test('多规格导出时，视频号发布优先 9:16 竖版，其次其他竖版，缺失时回退到其他已导出版式', async () =>
  withContinuousFixture(async (fixture) => {
    const { db, projects, video, assets } = fixture;
    const editor = new EditingService(db, projects, assets.media, () => {});
    const initial = editor.get(video.id).document;
    const withPortrait = addVariant(initial, '9:16', 'variant-9x16');
    const withThreeFour = addVariant(withPortrait, '3:4', 'variant-3x4');
    const landscapeVariantId = withThreeFour.variants![0].id;
    // 当前停留在 3:4 版式，验证存在 9:16 时仍优先选用 9:16。
    const saved = editor.save(applyVariant(withThreeFour, 'variant-3x4'));
    const landscapeSignature = editSignature(variantDocumentForRender(saved, landscapeVariantId));
    const portrait9x16Signature = editSignature(variantDocumentForRender(saved, 'variant-9x16'));
    const portrait3x4Signature = editSignature(variantDocumentForRender(saved, 'variant-3x4'));
    const landscapeFile = await assets.media.writeBuffer(Buffer.from('landscape'), '.mp4');
    const portrait9x16File = await assets.media.writeBuffer(Buffer.from('portrait-9x16'), '.mp4');
    const portrait3x4File = await assets.media.writeBuffer(Buffer.from('portrait-3x4'), '.mp4');

    const recordExport = (variantId: string, signature: string, fileId: string) =>
      db.put(
        'edit_output',
        randomUUID(),
        {
          videoId: video.id,
          editId: saved.id,
          editRevision: saved.revision,
          variantId,
          signature,
          purpose: 'export',
          status: 'succeeded',
          includeSubtitles: true,
          fileId,
        },
        0,
        video.id,
      );

    // 仅导出 16:9 时，应能匹配到 16:9 成片，而不是因为 variants 字段导致签名不匹配。
    recordExport(landscapeVariantId, landscapeSignature, landscapeFile.id);
    expect(editor.wechatPublishInfo(video.id).videoPath).toBe(
      assets.media.resolve(landscapeFile.id),
    );

    // 导出 3:4 后优先选竖版 3:4。
    recordExport('variant-3x4', portrait3x4Signature, portrait3x4File.id);
    expect(editor.wechatPublishInfo(video.id).videoPath).toBe(
      assets.media.resolve(portrait3x4File.id),
    );

    // 再导出 9:16 后，即使当前停留在 3:4，仍优先选用 9:16。
    recordExport('variant-9x16', portrait9x16Signature, portrait9x16File.id);
    expect(editor.wechatPublishInfo(video.id).videoPath).toBe(
      assets.media.resolve(portrait9x16File.id),
    );

    // 9:16 文件丢失时回退到 3:4，3:4 也丢失时回退到 16:9。
    await unlink(assets.media.resolve(portrait9x16File.id));
    expect(editor.wechatPublishInfo(video.id).videoPath).toBe(
      assets.media.resolve(portrait3x4File.id),
    );
    await unlink(assets.media.resolve(portrait3x4File.id));
    expect(editor.wechatPublishInfo(video.id).videoPath).toBe(
      assets.media.resolve(landscapeFile.id),
    );
  }));

test('B 站发布信息优先选用 16:9 横版成片、专属封面，并从其他平台话题回退提取标签', async () =>
  withContinuousFixture(async (fixture) => {
    const { db, projects, video, assets } = fixture;
    const editor = new EditingService(db, projects, assets.media, () => {});
    const initial = editor.get(video.id).document;
    const withPortrait = addVariant(initial, '9:16', 'variant-9x16');
    const landscapeVariantId = withPortrait.variants![0].id;
    // 当前停留在 9:16，验证 B 站仍优先选 16:9 横版成片。
    const saved = editor.save(applyVariant(withPortrait, 'variant-9x16'));
    const landscapeSignature = editSignature(variantDocumentForRender(saved, landscapeVariantId));
    const portraitSignature = editSignature(variantDocumentForRender(saved, 'variant-9x16'));
    const landscapeFile = await assets.media.writeBuffer(Buffer.from('bili-16x9'), '.mp4');
    const portraitFile = await assets.media.writeBuffer(Buffer.from('bili-9x16'), '.mp4');
    const biliCover = await assets.media.writeBuffer(Buffer.from('bili-cover-16x9'), '.png');
    const biliCover4x3 = await assets.media.writeBuffer(Buffer.from('bili-cover-4x3'), '.png');

    const stored = db.require<typeof video>('video', video.id);
    db.put(
      'video',
      video.id,
      {
        ...stored,
        cover: {
          scene: '',
          characterNames: [],
          headlines: [],
          headline: { text: '', emphasis: [] },
          layout: 'bottom',
          platforms: {
            bilibili: {
              aspectRatio: '16:9',
              style: 'poster',
              scene: '',
              characterNames: [],
              headline: { text: '周末小摊', emphasis: [] },
              headlines: [],
              layout: 'bottom',
              publishTitle: '水獭周末摆摊，结果第一单就翻车了？',
              publishDescription: '完整版无删减，欢迎三连支持！',
              adoptedFileId: biliCover.id,
              adoptedFileIdsByRatio: {
                '16:9': biliCover.id,
                '4:3': biliCover4x3.id,
              },
            },
            wechat: {
              aspectRatio: '3:4',
              style: 'poster',
              scene: '',
              characterNames: [],
              headline: { text: '周末小摊', emphasis: [] },
              headlines: [],
              layout: 'top',
              publishTitle: '周末小摊开张啦',
              publishDescription: '水獭摆摊日常 #动画短片 #搞笑日常',
            },
          },
        },
      },
      stored.revision,
    );

    const recordExport = (variantId: string, signature: string, fileId: string) =>
      db.put(
        'edit_output',
        randomUUID(),
        {
          videoId: video.id,
          editId: saved.id,
          editRevision: saved.revision,
          variantId,
          signature,
          purpose: 'export',
          status: 'succeeded',
          includeSubtitles: true,
          fileId,
        },
        0,
        video.id,
      );

    recordExport('variant-9x16', portraitSignature, portraitFile.id);
    recordExport(landscapeVariantId, landscapeSignature, landscapeFile.id);

    const info = editor.bilibiliPublishInfo(video.id);
    expect(info).toEqual({
      source: 'mk-video-studio',
      version: 1,
      platform: 'bilibili',
      title: '水獭周末摆摊，结果第一单就翻车了？',
      description: '完整版无删减，欢迎三连支持！',
      tags: ['动画短片', '搞笑日常'],
      videoPath: assets.media.resolve(landscapeFile.id),
      coverPath: assets.media.resolve(biliCover.id),
      coverPath4x3: assets.media.resolve(biliCover4x3.id),
    });

    // 16:9 文件丢失时自动回退到可用的 9:16 成片。
    await unlink(assets.media.resolve(landscapeFile.id));
    expect(editor.bilibiliPublishInfo(video.id).videoPath).toBe(
      assets.media.resolve(portraitFile.id),
    );
  }));

test('YouTube 发布信息优先选用 16:9 横版成片、专属标题简介与封面', async () =>
  withContinuousFixture(async (fixture) => {
    const { db, projects, video, assets } = fixture;
    const editor = new EditingService(db, projects, assets.media, () => {});
    const initial = editor.get(video.id).document;
    const withPortrait = addVariant(initial, '9:16', 'variant-9x16');
    const landscapeVariantId = withPortrait.variants![0].id;
    const saved = editor.save(applyVariant(withPortrait, 'variant-9x16'));
    const landscapeSignature = editSignature(variantDocumentForRender(saved, landscapeVariantId));
    const landscapeFile = await assets.media.writeBuffer(Buffer.from('yt-16x9'), '.mp4');
    const ytCover = await assets.media.writeBuffer(Buffer.from('yt-cover'), '.png');

    const stored = db.require<typeof video>('video', video.id);
    db.put(
      'video',
      video.id,
      {
        ...stored,
        cover: {
          scene: '',
          characterNames: [],
          headlines: [],
          headline: { text: '', emphasis: [] },
          layout: 'bottom',
          platforms: {
            youtube: {
              aspectRatio: '16:9',
              style: 'impact',
              scene: '',
              characterNames: [],
              headline: { text: 'STARRY ROOM', emphasis: [] },
              headlines: [],
              layout: 'bottom',
              publishTitle: 'Rainy Day Indoor Camping: Starry Room Story',
              publishDescription: 'A cozy slow English story for kids.\nSubscribe for more!',
              adoptedFileId: ytCover.id,
            },
          },
        },
      },
      stored.revision,
    );

    db.put(
      'edit_output',
      randomUUID(),
      {
        videoId: video.id,
        editId: saved.id,
        editRevision: saved.revision,
        variantId: landscapeVariantId,
        signature: landscapeSignature,
        purpose: 'export',
        status: 'succeeded',
        includeSubtitles: true,
        fileId: landscapeFile.id,
      },
      0,
      video.id,
    );

    expect(editor.youtubePublishInfo(video.id)).toEqual({
      source: 'mk-video-studio',
      version: 1,
      platform: 'youtube',
      title: 'Rainy Day Indoor Camping: Starry Room Story',
      description: 'A cozy slow English story for kids.\nSubscribe for more!',
      videoPath: assets.media.resolve(landscapeFile.id),
      coverPath: assets.media.resolve(ytCover.id),
    });
  }));

test('抖音发布信息优先选用 9:16 竖版成片、专属标题简介话题与竖版封面', async () =>
  withContinuousFixture(async (fixture) => {
    const { db, projects, video, assets } = fixture;
    const editor = new EditingService(db, projects, assets.media, () => {});
    const initial = editor.get(video.id).document;
    const withPortrait = addVariant(initial, '9:16', 'variant-9x16');
    const landscapeVariantId = withPortrait.variants![0].id;
    const saved = editor.save(applyVariant(withPortrait, landscapeVariantId));
    const landscapeSignature = editSignature(variantDocumentForRender(saved, landscapeVariantId));
    const portraitSignature = editSignature(variantDocumentForRender(saved, 'variant-9x16'));
    const landscapeFile = await assets.media.writeBuffer(Buffer.from('dy-16x9'), '.mp4');
    const portraitFile = await assets.media.writeBuffer(Buffer.from('dy-9x16'), '.mp4');
    const dyCover = await assets.media.writeBuffer(Buffer.from('dy-cover-3x4'), '.png');
    const dyCover4x3 = await assets.media.writeBuffer(Buffer.from('dy-cover-4x3'), '.png');

    const stored = db.require<typeof video>('video', video.id);
    db.put(
      'video',
      video.id,
      {
        ...stored,
        cover: {
          scene: '',
          characterNames: [],
          headlines: [],
          headline: { text: '', emphasis: [] },
          layout: 'top',
          platforms: {
            douyin: {
              aspectRatio: '3:4',
              style: 'poster',
              scene: '',
              characterNames: [],
              headline: { text: '客厅造星空', emphasis: [] },
              headlines: [],
              layout: 'top',
              publishTitle: '下雨天客厅露营造星空',
              publishDescription: '手电筒打在帐篷上太梦幻了 #英语启蒙 #动画短片',
              adoptedFileId: dyCover.id,
              adoptedFileIdsByRatio: {
                '3:4': dyCover.id,
                '4:3': dyCover4x3.id,
              },
            },
          },
        },
      },
      stored.revision,
    );

    const recordExport = (variantId: string, signature: string, fileId: string) =>
      db.put(
        'edit_output',
        randomUUID(),
        {
          videoId: video.id,
          editId: saved.id,
          editRevision: saved.revision,
          variantId,
          signature,
          purpose: 'export',
          status: 'succeeded',
          includeSubtitles: true,
          fileId,
        },
        0,
        video.id,
      );

    recordExport(landscapeVariantId, landscapeSignature, landscapeFile.id);
    recordExport('variant-9x16', portraitSignature, portraitFile.id);

    expect(editor.douyinPublishInfo(video.id)).toEqual({
      source: 'mk-video-studio',
      version: 1,
      platform: 'douyin',
      title: '下雨天客厅露营造星空',
      description: '手电筒打在帐篷上太梦幻了 #英语启蒙 #动画短片',
      topics: ['英语启蒙', '动画短片'],
      videoPath: assets.media.resolve(portraitFile.id),
      coverPath: assets.media.resolve(dyCover.id),
      coverPath4x3: assets.media.resolve(dyCover4x3.id),
    });
  }));
