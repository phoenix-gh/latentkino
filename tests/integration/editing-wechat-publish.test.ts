import { randomUUID } from 'node:crypto';
import { unlink } from 'node:fs/promises';
import { test, expect } from 'vitest';
import { EditingService } from '../../src/features/editing/service';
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
