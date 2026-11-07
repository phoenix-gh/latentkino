import { expect, test } from 'vitest';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import {
  withContinuousFixture,
  createFrameFixture,
  seedResult,
} from '../helpers/continuous-fixture';
import { EditingService } from '../../src/features/editing/service';
import type { ClipAudio } from '../../src/features/editing/subtitle-api-transcriber';
import { runMediaTool, resolveToolPath } from '../../src/features/media/process';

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

function fakeTranscriber() {
  const calls: ClipAudio[] = [];
  const transcribe = async (input: ClipAudio) => {
    calls.push(input);
    if (input.inUs === 999) throw new Error('boom');
    return [
      { startMs: 0, endMs: 300, text: `from ${input.inUs}` },
      { startMs: 300, endMs: 5000, text: 'tail' },
    ];
  };
  return { calls, transcribe };
}

test('自动字幕：逐个识别 V1 片段的裁剪范围，按时间轴位置放置并缓存识别结果', async () =>
  withContinuousFixture(async (f) => {
    await adoptedClipFixture(f);
    const events: any[] = [];
    const fake = fakeTranscriber();
    const editor = new EditingService(f.db, f.projects, f.assets.media, (e) => events.push(e), {
      recognizer: () => ({ cacheKey: 'local:base.en', transcribe: fake.transcribe }),
    });
    const base = editor.get(f.video.id).document.clips[0];
    const clips = [
      { ...base, inUs: 0, outUs: 500000 },
      { ...base, id: 'second', inUs: 500000, outUs: 1000000 },
    ];

    const first = await editor.transcribe({ videoId: f.video.id, clips });
    expect(fake.calls.map((call) => [call.inUs, call.outUs])).toEqual([
      [0, 500000],
      [500000, 1000000],
    ]);
    // 第二个片段在时间轴上从 0.5 秒开始；超出片段结尾的部分截掉。
    expect(first.failures).toEqual([]);
    expect(first.subtitles.map(({ startUs, endUs, text }) => [startUs, endUs, text])).toEqual([
      [0, 300000, 'from 0'],
      [300000, 500000, 'tail'],
      [500000, 800000, 'from 500000'],
      [800000, 1000000, 'tail'],
    ]);
    expect(new Set(first.subtitles.map((item) => item.id)).size).toBe(4);
    const progress = events.filter((event) => event.type === 'editing.subtitles');
    expect(progress.map((event) => event.payload.done)).toEqual([0, 1, 2]);

    // 同一素材、同一裁剪范围再次生成时直接用缓存。
    await editor.transcribe({ videoId: f.video.id, clips });
    expect(fake.calls).toHaveLength(2);
  }));

test('自动字幕：识别失败的片段跳过并汇总，没有模型时提示先去设置', async () =>
  withContinuousFixture(async (f) => {
    await adoptedClipFixture(f);
    const fake = fakeTranscriber();
    const editor = new EditingService(f.db, f.projects, f.assets.media, () => {}, {
      recognizer: () => ({ cacheKey: 'local:model', transcribe: fake.transcribe }),
    });
    const base = editor.get(f.video.id).document.clips[0];
    const result = await editor.transcribe({
      videoId: f.video.id,
      clips: [
        { ...base, inUs: 999, outUs: 500000 },
        { ...base, id: 'ok', inUs: 500000, outUs: 1000000 },
      ],
    });
    expect(result.failures).toHaveLength(1);
    expect(result.subtitles.map((item) => item.text)).toEqual(['from 500000', 'tail']);

    const withoutModel = new EditingService(f.db, f.projects, f.assets.media, () => {});
    await expect(
      withoutModel.transcribe({ videoId: f.video.id, clips: [base] }),
    ).rejects.toMatchObject({ code: 'SUBTITLE_MODEL_MISSING' });
  }));

test('字幕随剪辑工程保存：校验时间和文字，清空后不写字段', async () =>
  withContinuousFixture(async (f) => {
    await adoptedClipFixture(f);
    const editor = new EditingService(f.db, f.projects, f.assets.media, () => {});
    const document = editor.get(f.video.id).document;
    const subtitle = { id: 's1', startUs: 0, endUs: 400000, text: 'Hello' };
    const saved = editor.save({ ...document, subtitles: [subtitle] });
    expect(editor.get(f.video.id).document.subtitles).toEqual([subtitle]);
    expect(() =>
      editor.save({ ...saved, subtitles: [{ ...subtitle, endUs: subtitle.startUs }] }),
    ).toThrow(expect.objectContaining({ code: 'INVALID_SUBTITLE' }));
    expect(() =>
      editor.save({ ...saved, subtitles: [subtitle, { ...subtitle, startUs: 500000 }] }),
    ).toThrow(expect.objectContaining({ code: 'INVALID_SUBTITLE' }));
    editor.save({ ...saved, subtitles: [] });
    expect('subtitles' in editor.get(f.video.id).document).toBe(false);
  }));

test(
  '导出成片时把字幕烧进画面，只在字幕时段出现',
  async () =>
    withContinuousFixture(async (f) => {
      await adoptedClipFixture(f);
      const editor = new EditingService(f.db, f.projects, f.assets.media, () => {});
      const document = editor.get(f.video.id).document;
      const saved = editor.save({
        ...document,
        subtitles: [{ id: 's1', startUs: 0, endUs: 400000, text: 'WWWW WWWW' }],
      });
      const rendered = editor.render({
        videoId: f.video.id,
        expectedRevision: saved.revision,
        purpose: 'export',
      });
      await expect
        .poll(() => editor.get(f.video.id).outputs.find((o) => o.id === rendered.id)?.status, {
          timeout: 30000,
        })
        .toBe('succeeded');
      const output = f.assets.media.resolve(
        editor.get(f.video.id).outputs.find((o) => o.id === rendered.id)!.fileId!,
      );
      // 素材是纯红、纯蓝画面；字幕的黑色描边是画面里唯一的深色像素。
      expect(await darkPixels(output, f.root, 0.2)).toBeGreaterThan(5);
      expect(await darkPixels(output, f.root, 0.7)).toBe(0);
    }),
  30000,
);

async function darkPixels(path: string, directory: string, time: number) {
  const frame = join(directory, `frame-${time}.rgb`);
  await runMediaTool(resolveToolPath('ffmpeg'), [
    '-y',
    '-ss',
    String(time),
    '-i',
    path,
    '-frames:v',
    '1',
    '-pix_fmt',
    'rgb24',
    '-f',
    'rawvideo',
    frame,
  ]);
  const rgb = readFileSync(frame);
  let count = 0;
  for (let index = 0; index < rgb.length; index += 3)
    if (Math.max(rgb[index], rgb[index + 1], rgb[index + 2]) < 60) count++;
  return count;
}

test('自动字幕：按设置的毫秒数提前显示、延后消失，改设置不需要重新识别', async () =>
  withContinuousFixture(async (f) => {
    await adoptedClipFixture(f);
    let calls = 0;
    let paddingMs = 0;
    const editor = new EditingService(f.db, f.projects, f.assets.media, () => {}, {
      recognizer: () => ({
        cacheKey: 'local:base.en',
        transcribe: async () => {
          calls++;
          return [
            { startMs: 100, endMs: 300, text: 'One' },
            { startMs: 600, endMs: 800, text: 'Two' },
          ];
        },
      }),
      paddingMs: () => paddingMs,
    });
    const base = editor.get(f.video.id).document.clips[0];
    const clips = [{ ...base, inUs: 0, outUs: 1000000 }];
    const times = async () =>
      (await editor.transcribe({ videoId: f.video.id, clips })).subtitles.map(
        ({ startUs, endUs }) => [startUs, endUs],
      );
    expect(await times()).toEqual([
      [100000, 300000],
      [600000, 800000],
    ]);
    paddingMs = 200;
    // 两句之间只有 0.3 秒，从中点 0.45 秒分开；第一句不早于片段开头。
    expect(await times()).toEqual([
      [0, 450000],
      [450000, 1000000],
    ]);
    expect(calls).toBe(1);
  }));
