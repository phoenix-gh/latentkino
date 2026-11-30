import { test, expect } from 'vitest';
import { createFrameFixture, withContinuousFixture } from '../helpers/continuous-fixture';
import { EditingService, withoutHiddenTracks } from '../../src/features/editing/service';
import { addVariant, applyVariant } from '../../src/features/editing/variants';
import { probeMedia } from '../../src/features/media/process';

async function waitForOutput(editor: EditingService, videoId: string, outputId: string) {
  for (let i = 0; i < 80; i++) {
    const output = editor.get(videoId).outputs.find((item) => item.id === outputId);
    if (output && output.status !== 'running') return output;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('render timed out');
}

test('EditingService 支持保存多版式配置并按指定 variantId 分别导出不同分辨率成片', async () =>
  withContinuousFixture(async (f) => {
    const videoId = f.video.id;
    const editor = new EditingService(f.db, f.projects, f.assets.media, () => {});
    const source = await editor.import({
      videoId,
      kind: 'video',
      path: await createFrameFixture({ directory: f.root, kind: 'cfr', audio: true }),
    });

    const initial = editor.get(videoId).document;
    const withClip = {
      ...initial,
      clips: [
        {
          id: 'main',
          sourceId: source.id,
          track: 'video' as const,
          inUs: 0,
          outUs: 1_000_000,
          startUs: 0,
          volume: 1,
        },
      ],
    };

    const withPortrait = addVariant(withClip, '9:16', 'portrait');
    const saved = editor.save({
      ...withPortrait,
      canvas: { ratio: '9:16', scale: 1.5, x: 0.5, y: 0.5 },
      subtitleStyle: { maxWidth: 0.72, positionY: 0.76 },
      hiddenTracks: ['subtitle'],
    });

    expect(saved.variants).toHaveLength(2);
    expect(saved.activeVariantId).toBe('portrait');
    expect(saved.hiddenTracks).toEqual(['subtitle']);
    expect(
      withoutHiddenTracks({
        ...saved,
        subtitles: [{ id: 's1', startUs: 0, endUs: 500_000, text: 'Hi' }],
      }).subtitles,
    ).toEqual([]);

    // 导出 16:9 版式（不切当前 activeVariantId 也能按 variantId 渲染）
    const landscapeOut = editor.render({
      videoId,
      expectedRevision: saved.revision,
      purpose: 'export',
      variantId: 'default',
    });
    const landscapeDone = await waitForOutput(editor, videoId, landscapeOut.id);
    expect(landscapeDone.status).toBe('succeeded');
    expect(landscapeDone.variantId).toBe('default');

    // 导出 9:16 版式
    const portraitOut = editor.render({
      videoId,
      expectedRevision: saved.revision,
      purpose: 'export',
      variantId: 'portrait',
    });
    const portraitDone = await waitForOutput(editor, videoId, portraitOut.id);
    expect(portraitDone.status).toBe('succeeded');
    expect(portraitDone.variantId).toBe('portrait');

    const landscapeInfo = await probeMedia(f.assets.media.resolve(landscapeDone.fileId!));
    const portraitInfo = await probeMedia(f.assets.media.resolve(portraitDone.fileId!));
    expect(landscapeInfo.width).toBeGreaterThan(landscapeInfo.height!);
    expect(portraitInfo.height).toBeGreaterThan(portraitInfo.width!);

    // 切换回 default 再保存，两个版式仍互不覆盖
    const switched = editor.save(applyVariant(saved, 'default'));
    expect(switched.activeVariantId).toBe('default');
    expect(switched.canvas).toBeUndefined();
    expect(switched.variants?.find((v) => v.id === 'portrait')?.canvas?.ratio).toBe('9:16');
  }));
