import { test, expect } from 'vitest';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import {
  withContinuousFixture,
  createFrameFixture,
  seedResult,
} from '../helpers/continuous-fixture';
import { EditingService } from '../../src/features/editing/service';
import type { EditDocument } from '../../src/features/editing/types';
import { probeMedia, runMediaTool, resolveToolPath } from '../../src/features/media/process';

type Fixture = Parameters<Parameters<typeof withContinuousFixture>[0]>[0];

async function adoptedClipFixture(f: Fixture) {
  const segment = f.projects.workspace(f.video.id).segments[0];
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
}

async function exported(editor: EditingService, f: Fixture, saved: EditDocument) {
  const rendered = editor.render({
    videoId: f.video.id,
    expectedRevision: saved.revision,
    purpose: 'export',
  });
  await expect
    .poll(() => editor.get(f.video.id).outputs.find((o) => o.id === rendered.id)?.status, {
      timeout: 60000,
    })
    .toBe('succeeded');
  const output = editor.get(f.video.id).outputs.find((o) => o.id === rendered.id)!;
  return f.assets.media.resolve(output.fileId!);
}

// 某时刻画面缩成 1 像素后的亮度（0–255 的 RGB 平均）。
async function brightnessAt(f: Fixture, path: string, time: number) {
  const frame = join(f.root, `frame-${time}.rgb`);
  await runMediaTool(resolveToolPath('ffmpeg'), [
    '-y',
    '-ss',
    String(time),
    '-i',
    path,
    '-frames:v',
    '1',
    '-vf',
    'scale=1:1',
    '-pix_fmt',
    'rgb24',
    '-f',
    'rawvideo',
    frame,
  ]);
  const rgb = readFileSync(frame);
  return (rgb[0] + rgb[1] + rgb[2]) / 3;
}

test('transition sounds are synthesised once and reused', async () =>
  withContinuousFixture(async (f) => {
    const editor = new EditingService(f.db, f.projects, f.assets.media, () => {});
    const first = await editor.transitionSounds();
    const again = await editor.transitionSounds();
    expect(again).toEqual(first);
    for (const fileId of Object.values(first)) {
      const data = JSON.parse(
        await runMediaTool(resolveToolPath('ffprobe'), [
          '-v',
          'error',
          '-show_streams',
          '-show_format',
          '-of',
          'json',
          f.assets.media.resolve(fileId),
        ]),
      );
      expect(data.streams.some((stream: any) => stream.codec_type === 'audio')).toBe(true);
      expect(Number(data.format.duration)).toBeGreaterThan(0.3);
    }
  }));

test('a flash with a whoosh keeps the length and turns the seam white', async () =>
  withContinuousFixture(async (f) => {
    await adoptedClipFixture(f);
    const editor = new EditingService(f.db, f.projects, f.assets.media, () => {});
    const doc = editor.get(f.video.id).document;
    const [base] = doc.clips;
    const saved = editor.save({
      ...doc,
      clips: [
        {
          ...base,
          transitionOut: { type: 'flash', durationUs: 400_000, sound: 'whoosh' },
        },
        { ...base, id: 'second' },
      ],
    });
    const path = await exported(editor, f, saved);
    const info = await probeMedia(path);
    expect(info.durationSeconds).toBeCloseTo(2, 1);
    expect(info.hasAudio).toBe(true);
    // 接缝在 1 秒：前一段结尾（蓝色）淡到白，接缝处接近白色，离接缝远的地方是原色。
    expect(await brightnessAt(f, path, 0.98)).toBeGreaterThan(200);
    expect(await brightnessAt(f, path, 0.7)).toBeLessThan(120);
  }));

test('a zoom transition exports at the same length', { timeout: 120000 }, async () =>
  withContinuousFixture(async (f) => {
    await adoptedClipFixture(f);
    const editor = new EditingService(f.db, f.projects, f.assets.media, () => {});
    const doc = editor.get(f.video.id).document;
    const [base] = doc.clips;
    const saved = editor.save({
      ...doc,
      clips: [
        { ...base, transitionOut: { type: 'zoom', durationUs: 400_000, sound: 'ding' } },
        { ...base, id: 'second', transitionOut: { type: 'dip', durationUs: 400_000 } },
      ],
    });
    const path = await exported(editor, f, saved);
    expect((await probeMedia(path)).durationSeconds).toBeCloseTo(2, 1);
    // 最后一段的黑场转场作用在结尾：最后一帧接近黑色。
    expect(await brightnessAt(f, path, 1.95)).toBeLessThan(40);
  }),
);

// 某时刻某个像素的亮度。
async function pixelAt(f: Fixture, path: string, time: number, x: number, y: number) {
  const frame = join(f.root, `pixel-${time}-${x}.rgb`);
  await runMediaTool(resolveToolPath('ffmpeg'), [
    '-y',
    '-i',
    path,
    // 在解码后按时间取帧（输入端快速定位在帧边界附近可能取不到画面）。
    '-ss',
    String(time),
    '-frames:v',
    '1',
    '-vf',
    `crop=2:2:${x}:${y},scale=1:1`,
    '-pix_fmt',
    'rgb24',
    '-f',
    'rawvideo',
    frame,
  ]);
  const rgb = readFileSync(frame);
  return (rgb[0] + rgb[1] + rgb[2]) / 3;
}

test(
  'the zoom transition scales around the centre like the preview',
  { timeout: 120000 },
  async () =>
    withContinuousFixture(async (f) => {
      // 左半黑、右半白的画面：以中心放大时黑白分界仍在正中，以左上角放大时分界会右移。
      const halves = join(f.root, 'halves.mp4');
      await runMediaTool(resolveToolPath('ffmpeg'), [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'color=c=white:s=160x90:r=24:d=1,drawbox=x=0:y=0:w=80:h=90:color=black:t=fill',
        '-f',
        'lavfi',
        '-i',
        'anullsrc=r=48000:cl=stereo',
        '-t',
        '1',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        halves,
      ]);
      const segment = f.projects.workspace(f.video.id).segments[0];
      const result = await seedResult(f, segment.id, halves);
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
      const editor = new EditingService(f.db, f.projects, f.assets.media, () => {});
      const doc = editor.get(f.video.id).document;
      const [base] = doc.clips;
      const saved = editor.save({
        ...doc,
        clips: [
          { ...base, transitionOut: { type: 'zoom', durationUs: 1_000_000 } },
          { ...base, id: 'second' },
        ],
      });
      const path = await exported(editor, f, saved);
      // 接缝前最后一帧放大约 1.15 倍：x=88（中线右侧 8 像素）以中心放大仍是白色。
      expect(await pixelAt(f, path, 0.95, 88, 45)).toBeGreaterThan(180);
      // 接缝后第一帧仍放大，左侧 x=72 以中心放大仍是黑色。
      expect(await pixelAt(f, path, 1.0, 72, 45)).toBeLessThan(70);
    }),
);

test('generating transition sounds twice at once shares one run', async () =>
  withContinuousFixture(async (f) => {
    const editor = new EditingService(f.db, f.projects, f.assets.media, () => {});
    const [first, second] = await Promise.all([
      editor.transitionSounds(),
      editor.transitionSounds(),
    ]);
    expect(second).toEqual(first);
    for (const fileId of Object.values(first)) f.assets.media.resolve(fileId);
  }));
