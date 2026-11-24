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
