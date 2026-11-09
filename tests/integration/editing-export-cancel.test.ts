import { test, expect } from 'vitest';
import { join } from 'node:path';
import { readdirSync } from 'node:fs';
import {
  withContinuousFixture,
  createFrameFixture,
  seedResult,
} from '../helpers/continuous-fixture';
import { EditingService } from '../../src/features/editing/service';
import { runMediaTool, resolveToolPath } from '../../src/features/media/process';

type Fixture = Parameters<Parameters<typeof withContinuousFixture>[0]>[0];

// 一段 60 秒的素材铺满 V1、成片 1280×720，导出要花一会儿，来得及看到进度并取消。
async function longEdit(f: Fixture) {
  const video = f.db.require<any>('video', f.video.id);
  f.db.put(
    'video',
    video.id,
    { ...video, spec: { ...video.spec, width: 1280, height: 720 } },
    video.revision,
  );
  const [segment] = f.projects.workspace(f.video.id).segments;
  const result = await seedResult(
    f,
    segment.id,
    await createFrameFixture({ directory: f.root, kind: 'cfr', audio: true }),
  );
  f.db.put(
    'segment',
    segment.id,
    {
      ...segment,
      adoptedResultId: result.id,
      adoptedSelection: { resultId: result.id, inUs: 0, outUs: 1000000 },
      continuityState: 'confirmed',
    },
    segment.revision,
  );
  const longPath = join(f.root, 'long.mp4');
  await runMediaTool(resolveToolPath('ffmpeg'), [
    '-y',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=s=640x360:r=24:d=60',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:sample_rate=48000:duration=60',
    '-shortest',
    '-pix_fmt',
    'yuv420p',
    longPath,
  ]);
  const events: { type: string; payload?: any }[] = [];
  const editor = new EditingService(f.db, f.projects, f.assets.media, (event) =>
    events.push(event as { type: string; payload?: any }),
  );
  const state = editor.get(f.video.id);
  const long = await editor.import({ videoId: f.video.id, path: longPath, kind: 'video' });
  const saved = editor.save({
    ...state.document,
    clips: [{ ...state.document.clips[0], sourceId: long.id, inUs: 0, outUs: 60_000_000 }],
  });
  return { editor, saved, events };
}

test(
  '导出时通知合成进度，取消后中止 ffmpeg，记为已取消并可重新导出',
  async () =>
    withContinuousFixture(async (f) => {
      const { editor, saved, events } = await longEdit(f);
      const videoFiles = () =>
        readdirSync(f.assets.media.root).filter((name) => name.endsWith('.mp4'));
      const before = videoFiles().length;
      const rendered = editor.render({
        videoId: f.video.id,
        expectedRevision: saved.revision,
        purpose: 'export',
      });
      // 等到合成开始报进度。
      await expect
        .poll(() => events.filter((event) => event.type === 'editing.renderProgress').length, {
          timeout: 30000,
        })
        .toBeGreaterThan(0);
      const progress = events.find((event) => event.type === 'editing.renderProgress')!.payload;
      expect(progress).toMatchObject({ videoId: f.video.id, outputId: rendered.id });
      expect(progress.progress).toBeGreaterThan(0);
      expect(progress.progress).toBeLessThan(1);
      // 处理中读取时带上进度。
      const running = editor.get(f.video.id).outputs.find((o) => o.id === rendered.id)!;
      expect(running.status).toBe('running');
      expect(running.progress).toBeGreaterThan(0);

      expect(() => editor.cancelRender({ videoId: 'other', outputId: rendered.id })).toThrow(
        expect.objectContaining({ code: 'VIDEO_MISMATCH' }),
      );
      editor.cancelRender({ videoId: f.video.id, outputId: rendered.id });
      await expect
        .poll(() => editor.get(f.video.id).outputs.find((o) => o.id === rendered.id)?.status, {
          timeout: 15000,
        })
        .toBe('cancelled');
      const cancelled = editor.get(f.video.id).outputs.find((o) => o.id === rendered.id)!;
      expect(cancelled.fileId).toBeUndefined();
      expect(cancelled.progress).toBeUndefined();
      // 合成到一半的临时文件已删除，媒体目录里没有多出视频文件。
      expect(videoFiles().length).toBe(before);

      // 取消后可以重新导出（不会被当成缓存复用）；刚开始就取消也记为已取消。
      const again = editor.render({
        videoId: f.video.id,
        expectedRevision: saved.revision,
        purpose: 'export',
      });
      expect(again.id).not.toBe(rendered.id);
      editor.cancelRender({ videoId: f.video.id, outputId: again.id });
      await expect
        .poll(() => editor.get(f.video.id).outputs.find((o) => o.id === again.id)?.status, {
          timeout: 15000,
        })
        .toBe('cancelled');
    }),
  90000,
);
