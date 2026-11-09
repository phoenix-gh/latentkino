import { test, expect } from 'vitest';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import {
  withContinuousFixture,
  createFrameFixture,
  seedResult,
} from '../helpers/continuous-fixture';
import { EditingService } from '../../src/features/editing/service';
import { MASK_DEFAULTS } from '../../src/features/editing/clip-mask';
import { probeMedia, runMediaTool, resolveToolPath } from '../../src/features/media/process';

type Fixture = Parameters<Parameters<typeof withContinuousFixture>[0]>[0];

// 某个像素的 RGB（取 2×2 区域缩成一个像素，yuv420p 画面不能裁 1×1）。
async function pixel(f: Fixture, path: string, x: number, y: number, time?: number) {
  const out = join(f.root, `px-${x}-${y}-${time ?? 'still'}.rgb`);
  await runMediaTool(resolveToolPath('ffmpeg'), [
    '-y',
    '-i',
    path,
    ...(time === undefined ? [] : ['-ss', String(time)]),
    '-frames:v',
    '1',
    '-vf',
    `crop=2:2:${x}:${y},scale=1:1`,
    '-pix_fmt',
    'rgb24',
    '-f',
    'rawvideo',
    out,
  ]);
  return [...readFileSync(out)];
}

test('mask images are drawn by ffmpeg with a soft edge and reused for the same settings', async () =>
  withContinuousFixture(async (f) => {
    const editor = new EditingService(f.db, f.projects, f.assets.media, () => {});
    const mask = { ...MASK_DEFAULTS.circle, width: 0.5, feather: 0.1 };
    const fileId = await editor.maskImage({ mask, width: 160, height: 90 });
    const path = f.assets.media.resolve(fileId);
    // 圆心 (80,45)，半径 40 像素，羽化 9 像素：中心全亮，角落全黑，边界附近是中间值。
    expect((await pixel(f, path, 79, 44))[0]).toBeGreaterThan(240);
    expect((await pixel(f, path, 0, 0))[0]).toBeLessThan(10);
    const edge = (await pixel(f, path, 119, 44))[0];
    expect(edge).toBeGreaterThan(40);
    expect(edge).toBeLessThan(220);
    expect(await editor.maskImage({ mask, width: 160, height: 90 })).toBe(fileId);
  }));

test('a circle mask on V1 keeps the centre of the picture and blacks out the corners', async () =>
  withContinuousFixture(async (f) => {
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
    const editor = new EditingService(f.db, f.projects, f.assets.media, () => {});
    const doc = editor.get(f.video.id).document;
    const [base] = doc.clips;
    const saved = editor.save({
      ...doc,
      clips: [{ ...base, mask: { ...MASK_DEFAULTS.circle, width: 0.5, feather: 0.05 } }],
    });
    expect(saved.clips[0].mask?.shape).toBe('circle');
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
    const path = f.assets.media.resolve(output.fileId!);
    expect((await probeMedia(path)).durationSeconds).toBeCloseTo(1, 1);
    // 夹具前半秒是红色：圆心仍是红色，角落被遮成黑色。
    const centre = await pixel(f, path, 79, 44, 0.2);
    expect(centre[0]).toBeGreaterThan(150);
    const corner = await pixel(f, path, 0, 0, 0.2);
    expect(Math.max(...corner)).toBeLessThan(30);
  }));

test('a V1 mask with a white background shows white outside the shape in the export', async () =>
  withContinuousFixture(async (f) => {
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
    const editor = new EditingService(f.db, f.projects, f.assets.media, () => {});
    const doc = editor.get(f.video.id).document;
    const [base] = doc.clips;
    const mask = { ...MASK_DEFAULTS.circle, width: 0.5, feather: 0.05, background: '#FFFFFF' };
    const saved = editor.save({ ...doc, clips: [{ ...base, mask }] });
    expect(saved.clips[0].mask?.background).toBe('#FFFFFF');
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
    const path = f.assets.media.resolve(output.fileId!);
    // 圆心仍是红色，角落是白色底。
    const centre = await pixel(f, path, 79, 44, 0.2);
    expect(centre[0]).toBeGreaterThan(150);
    const corner = await pixel(f, path, 0, 0, 0.2);
    expect(Math.min(...corner)).toBeGreaterThan(225);
  }));

test('mask values out of range are rejected on save', () =>
  withContinuousFixture(async (f) => {
    const editor = new EditingService(f.db, f.projects, f.assets.media, () => {});
    const doc = editor.get(f.video.id).document;
    expect(() =>
      editor.save({
        ...doc,
        clips: [
          {
            id: 'x',
            sourceId: '',
            track: 'video',
            inUs: 0,
            outUs: 1_000_000,
            startUs: 0,
            volume: 1,
            note: { kind: '冷开场', title: '', hint: '' },
            mask: { ...MASK_DEFAULTS.circle, width: 5 },
          },
        ],
      }),
    ).toThrow();
  }));

test('a masked clip on V2 exports and keeps the program length', async () =>
  withContinuousFixture(async (f) => {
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
    const editor = new EditingService(f.db, f.projects, f.assets.media, () => {});
    const doc = editor.get(f.video.id).document;
    const [base] = doc.clips;
    const saved = editor.save({
      ...doc,
      videoTrackCount: 2,
      clips: [
        base,
        {
          ...base,
          id: 'pip',
          track: 'video2',
          startUs: 200_000,
          inUs: 500_000,
          outUs: 1_000_000,
          volume: 0,
          mask: { ...MASK_DEFAULTS.circle, centerX: 0.25, width: 0.3 },
        },
      ],
    });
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
    const path = f.assets.media.resolve(output.fileId!);
    expect((await probeMedia(path)).durationSeconds).toBeCloseTo(1, 1);
    // 0.3 秒时 V1 是红色；画中画（蓝色后半段）在左侧圆里，圆外仍是 V1 的红色。
    const inside = await pixel(f, path, 39, 44, 0.3);
    expect(inside[2]).toBeGreaterThan(150);
    const outside = await pixel(f, path, 140, 44, 0.3);
    expect(outside[0]).toBeGreaterThan(150);
  }));
