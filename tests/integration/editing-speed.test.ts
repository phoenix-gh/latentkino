import { test, expect } from 'vitest';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import {
  withContinuousFixture,
  createFrameFixture,
  seedResult,
} from '../helpers/continuous-fixture';
import { EditingService } from '../../src/features/editing/service';
import { probeMedia, runMediaTool, resolveToolPath } from '../../src/features/media/process';

type Fixture = Parameters<Parameters<typeof withContinuousFixture>[0]>[0];

// 画面中心在 time 秒时的 RGB。
async function centreColour(f: Fixture, path: string, time: number) {
  const out = join(f.root, `speed-${time}.rgb`);
  await runMediaTool(resolveToolPath('ffmpeg'), [
    '-y',
    '-i',
    path,
    '-ss',
    String(time),
    '-frames:v',
    '1',
    '-vf',
    'crop=2:2:79:44,scale=1:1',
    '-pix_fmt',
    'rgb24',
    '-f',
    'rawvideo',
    out,
  ]);
  const [red, , blue] = [...readFileSync(out)];
  return red > blue ? 'red' : 'blue';
}

// 音轨时长（秒），用 ffprobe 读取。
async function audioSeconds(path: string) {
  const output = await runMediaTool(resolveToolPath('ffprobe'), [
    '-v',
    'error',
    '-select_streams',
    'a:0',
    '-show_entries',
    'stream=duration',
    '-of',
    'csv=p=0',
    path,
  ]);
  return Number(output.trim());
}

// 夹具：1 秒素材，前半秒红色、后半秒蓝色，带 1 秒 440Hz 声音；放在 V1 上按 speed 导出。
async function exportAtSpeed(f: Fixture, speed: number) {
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
  const saved = editor.save({ ...doc, clips: [{ ...base, speed }] });
  expect(saved.clips[0].speed).toBe(speed);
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

test('a 2× clip exports at half the length, with picture and sound both sped up', async () =>
  withContinuousFixture(async (f) => {
    const path = await exportAtSpeed(f, 2);
    expect((await probeMedia(path)).durationSeconds).toBeCloseTo(0.5, 1);
    expect(await audioSeconds(path)).toBeCloseTo(0.5, 1);
    // 成片 0.1 秒 = 素材 0.2 秒（红）；成片 0.35 秒 = 素材 0.7 秒（蓝）。
    expect(await centreColour(f, path, 0.1)).toBe('red');
    expect(await centreColour(f, path, 0.35)).toBe('blue');
  }));

test('a 0.5× clip exports at twice the length in slow motion', async () =>
  withContinuousFixture(async (f) => {
    const path = await exportAtSpeed(f, 0.5);
    expect((await probeMedia(path)).durationSeconds).toBeCloseTo(2, 1);
    expect(await audioSeconds(path)).toBeCloseTo(2, 1);
    // 成片 0.8 秒 = 素材 0.4 秒（红）；成片 1.3 秒 = 素材 0.65 秒（蓝）。
    expect(await centreColour(f, path, 0.8)).toBe('red');
    expect(await centreColour(f, path, 1.3)).toBe('blue');
  }));
