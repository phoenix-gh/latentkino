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
import { noteClip } from '../../src/features/editing/note-clips';
import { createHash } from 'node:crypto';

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

test('导出 SRT 使用成片时间，裁剪片尾且不修改剪辑字幕', async () =>
  withContinuousFixture(async (fixture) => {
    await adoptedClipFixture(fixture);
    const editor = new EditingService(fixture.db, fixture.projects, fixture.assets.media, () => {});
    const document = editor.get(fixture.video.id).document;
    const saved = editor.save({
      ...document,
      subtitles: [
        { id: 'later', startUs: 600000, endUs: 1500000, text: '第二句\nSecond line' },
        { id: 'first', startUs: 100000, endUs: 400000, text: 'Hello!' },
        { id: 'outside', startUs: 2000000, endUs: 2500000, text: 'Outside' },
      ],
    });
    const result = await editor.exportSubtitles({
      videoId: fixture.video.id,
      expectedRevision: saved.revision,
    });
    expect(readFileSync(fixture.assets.media.resolve(result.fileId), 'utf8')).toBe(
      '1\n00:00:00,100 --> 00:00:00,400\nHello!\n\n2\n00:00:00,600 --> 00:00:01,000\n第二句\nSecond line\n',
    );
    expect(editor.get(fixture.video.id).document).toEqual(saved);
    await expect(
      editor.exportSubtitles({ videoId: fixture.video.id, expectedRevision: saved.revision - 1 }),
    ).rejects.toThrow('剪辑已更新');
  }));

test(
  '无字幕导出独立缓存，保留文字图文和原字幕轨',
  async () =>
    withContinuousFixture(async (fixture) => {
      await adoptedClipFixture(fixture);
      const editor = new EditingService(
        fixture.db,
        fixture.projects,
        fixture.assets.media,
        () => {},
      );
      const saved = editor.save({
        ...editor.get(fixture.video.id).document,
        subtitles: [{ id: 'subtitle', startUs: 0, endUs: 400000, text: 'WWWW WWWW' }],
        graphics: [
          {
            id: 'graphic',
            template: 'card',
            color: 'custom',
            background: '#000000',
            startUs: 500000,
            endUs: 1000000,
            lines: [{ id: 'line', text: 'TITLE', atUs: 0 }],
          },
        ],
      });
      const request = {
        videoId: fixture.video.id,
        expectedRevision: saved.revision,
        purpose: 'export' as const,
      };
      const normal = editor.render(request);
      await expect
        .poll(
          () =>
            editor.get(fixture.video.id).outputs.find((output) => output.id === normal.id)?.status,
          { timeout: 30000 },
        )
        .toBe('succeeded');
      const clean = editor.render({ ...request, includeSubtitles: false });
      expect(clean.id).not.toBe(normal.id);
      await expect
        .poll(
          () =>
            editor.get(fixture.video.id).outputs.find((output) => output.id === clean.id)?.status,
          { timeout: 30000 },
        )
        .toBe('succeeded');
      const path = fixture.assets.media.resolve(
        editor.get(fixture.video.id).outputs.find((output) => output.id === clean.id)!.fileId!,
      );
      expect(await darkPixels(path, fixture.root, 0.2)).toBe(0);
      expect(await darkPixels(path, fixture.root, 0.7)).toBeGreaterThan(5);
      expect(editor.render(request).id).toBe(normal.id);
      expect(editor.render({ ...request, includeSubtitles: false }).id).toBe(clean.id);
      expect(editor.get(fixture.video.id).document).toEqual(saved);
    }),
  60000,
);

test('SRT 跳过占位时字幕同步前移，空字幕不产生文件', async () =>
  withContinuousFixture(async (fixture) => {
    await adoptedClipFixture(fixture);
    const editor = new EditingService(fixture.db, fixture.projects, fixture.assets.media, () => {});
    const document = editor.get(fixture.video.id).document;
    await expect(
      editor.exportSubtitles({ videoId: fixture.video.id, expectedRevision: document.revision }),
    ).rejects.toThrow('没有可导出的字幕');
    const saved = editor.save({
      ...document,
      clips: [
        noteClip({
          id: 'note',
          kind: '开场',
          title: '占位',
          hint: '',
          placement: 'start',
          durationUs: 1000000,
          suggestions: [],
        }),
        ...document.clips,
      ],
      subtitles: [{ id: 'subtitle', startUs: 1100000, endUs: 1500000, text: 'After placeholder' }],
    });
    const result = await editor.exportSubtitles({
      videoId: fixture.video.id,
      expectedRevision: saved.revision,
    });
    expect(readFileSync(fixture.assets.media.resolve(result.fileId), 'utf8')).toContain(
      '00:00:00,100 --> 00:00:00,500',
    );
  }));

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

test('旧版本和空字幕缓存不再阻止重新识别', async () =>
  withContinuousFixture(async (fixture) => {
    await adoptedClipFixture(fixture);
    let calls = 0;
    const editor = new EditingService(
      fixture.db,
      fixture.projects,
      fixture.assets.media,
      () => {},
      {
        recognizer: () => ({
          cacheKey: 'local:test',
          transcribe: async () => {
            calls++;
            return calls === 1 ? [] : [{ startMs: 0, endMs: 500, text: 'Recovered' }];
          },
        }),
      },
    );
    const state = editor.get(fixture.video.id);
    const clip = state.document.clips[0];
    const source = state.sources.find((source) => source.id === clip.sourceId)!;
    const oldKey = createHash('sha256')
      .update(JSON.stringify([source.fileId, clip.inUs, clip.outUs, 'local:test', 7]))
      .digest('hex');
    fixture.db.put('subtitle_transcript', oldKey, {
      cues: [{ startMs: 0, endMs: 9540, text: 'Old inaccurate timing' }],
    });
    expect(
      (await editor.transcribe({ videoId: fixture.video.id, clips: [clip] })).subtitles,
    ).toEqual([]);
    expect(
      (await editor.transcribe({ videoId: fixture.video.id, clips: [clip] })).subtitles[0].text,
    ).toBe('Recovered');
    expect(calls).toBe(2);
    await editor.transcribe({ videoId: fixture.video.id, clips: [clip] });
    expect(calls).toBe(2);
  }));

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

test(
  '旧双语字幕拆轨后可独立计时和着色，重新打开、SRT 和成片一致',
  async () =>
    withContinuousFixture(async (fixture) => {
      await adoptedClipFixture(fixture);
      const video = fixture.projects.workspace(fixture.video.id).video;
      fixture.db.put(
        'video',
        video.id,
        { ...video, spec: { ...video.spec, width: 640, height: 360 } },
        video.revision,
      );
      const editor = new EditingService(
        fixture.db,
        fixture.projects,
        fixture.assets.media,
        () => {},
      );
      const initial = editor.get(video.id).document;
      fixture.db.put(
        'edit',
        initial.id,
        {
          ...initial,
          subtitleStyle: { background: '#00FF00', backgroundOpacity: 1 },
          subtitles: [
            {
              id: 'first',
              startUs: 0,
              endUs: 600000,
              text: 'UP',
              style: { color: '#FFFF00' },
              translation: { language: 'zh-Hans', text: '下' },
            },
          ],
        },
        initial.revision,
      );
      const migrated = editor.get(video.id).document;
      expect(editor.get(video.id).document).toEqual(migrated);
      const [source, translation] = migrated.subtitles!;
      expect(source).not.toHaveProperty('translation');
      expect(translation).toMatchObject({
        track: 'translation',
        text: '下',
        startUs: 0,
        endUs: 600000,
        style: source.style,
      });
      expect(migrated.translationTrack).toEqual({
        language: 'zh-Hans',
        style: migrated.subtitleStyle,
      });
      const saved = editor.save({
        ...migrated,
        translationTrack: {
          language: 'zh-Hans',
          style: { background: '#FF00FF', backgroundOpacity: 1, positionX: 0.75, positionY: 0.4 },
        },
        subtitles: [source, { ...translation, startUs: 300000, endUs: 900000 }],
      });
      expect(editor.get(video.id).document).toEqual(saved);
      const request = { videoId: video.id, expectedRevision: saved.revision };
      const srt = await editor.exportSubtitles(request);
      expect(readFileSync(fixture.assets.media.resolve(srt.fileId), 'utf8')).toBe(
        '1\n00:00:00,000 --> 00:00:00,300\nUP\n\n2\n00:00:00,300 --> 00:00:00,600\nUP\n下\n\n3\n00:00:00,600 --> 00:00:00,900\n下\n',
      );
      const rendered = editor.render({
        ...request,
        purpose: 'export',
        subtitleLayouts: {
          [source.id]: { rows: ['UP'], width: 100 },
          [translation.id]: { rows: ['下'], width: 100 },
        },
      });
      const output = () => editor.get(video.id).outputs.find((item) => item.id === rendered.id);
      await expect.poll(() => output()?.status, { timeout: 30000 }).toBe('succeeded');
      const file = fixture.assets.media.resolve(output()!.fileId!);
      for (const [seconds, upperVisible, lowerVisible] of [
        [0.15, true, false],
        [0.45, true, true],
        [0.75, false, true],
      ] as const) {
        const rgb = await rgbFrame(file, fixture.root, seconds);
        // 原文仍在自动位置；译文移到画面右上方。取各自背景的左侧内边距避开文字。
        const upper = (290 * 640 + 268) * 3;
        const lower = (132 * 640 + 428) * 3;
        expect(rgb[upper + 1] > 180 && rgb[upper] < 90 && rgb[upper + 2] < 90).toBe(upperVisible);
        expect(rgb[lower] > 180 && rgb[lower + 1] < 90 && rgb[lower + 2] > 180).toBe(lowerVisible);
      }
    }),
  30000,
);

test('字幕样式：本视频默认和单条覆盖随工程保存，无效值拒绝，清空后不写字段', async () =>
  withContinuousFixture(async (f) => {
    await adoptedClipFixture(f);
    const editor = new EditingService(f.db, f.projects, f.assets.media, () => {});
    const document = editor.get(f.video.id).document;
    const subtitle = { id: 's1', startUs: 0, endUs: 400000, text: 'Hello' };
    const saved = editor.save({
      ...document,
      subtitleStyle: { maxWidth: 0.6, background: '#000000', backgroundOpacity: 0.5 },
      subtitles: [{ ...subtitle, style: { background: '#ffe14d', color: '#000000' } }],
    });
    expect(saved.subtitleStyle).toEqual({
      maxWidth: 0.6,
      background: '#000000',
      backgroundOpacity: 0.5,
    });
    // 颜色统一存成大写。
    expect(saved.subtitles![0].style).toEqual({ background: '#FFE14D', color: '#000000' });
    expect(() => editor.save({ ...saved, subtitleStyle: { background: 'blue' } })).toThrow(
      expect.objectContaining({ code: 'INVALID_SUBTITLE_STYLE' }),
    );
    expect(() => editor.save({ ...saved, subtitleStyle: { maxWidth: 0.1 } })).toThrow(
      expect.objectContaining({ code: 'INVALID_SUBTITLE_STYLE' }),
    );
    expect(() =>
      editor.save({ ...saved, subtitles: [{ ...subtitle, style: { color: '#12' } }] }),
    ).toThrow(expect.objectContaining({ code: 'INVALID_SUBTITLE' }));
    const cleared = editor.save({ ...saved, subtitleStyle: undefined, subtitles: [subtitle] });
    expect('subtitleStyle' in cleared).toBe(false);
    expect('style' in cleared.subtitles![0]).toBe(false);
  }));

test(
  '导出成片时字幕背景按本视频默认画出，单条字幕去掉背景时不画',
  async () =>
    withContinuousFixture(async (f) => {
      await adoptedClipFixture(f);
      const editor = new EditingService(f.db, f.projects, f.assets.media, () => {});
      const saved = editor.save({
        ...editor.get(f.video.id).document,
        subtitleStyle: { background: '#00FF00', backgroundOpacity: 1 },
        subtitles: [
          { id: 's1', startUs: 0, endUs: 400000, text: 'WWWW' },
          { id: 's2', startUs: 500000, endUs: 900000, text: 'WWWW', style: { background: 'none' } },
        ],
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
      // 素材是纯红、纯蓝画面；绿色只可能来自字幕背景框。
      expect(await greenPixels(output, f.root, 0.2)).toBeGreaterThan(20);
      expect(await greenPixels(output, f.root, 0.7)).toBe(0);
      // 第二条没有背景，仍有黑色描边。
      expect(await darkPixels(output, f.root, 0.7)).toBeGreaterThan(5);
    }),
  30000,
);

async function greenPixels(path: string, directory: string, time: number) {
  const frame = join(directory, `green-${time}.rgb`);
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
    if (rgb[index + 1] > 180 && rgb[index] < 90 && rgb[index + 2] < 90) count++;
  return count;
}

test(
  '导出成片时按界面量好的排版画圆角字幕背景：框角透出画面，框边是背景色',
  async () =>
    withContinuousFixture(async (f) => {
      await adoptedClipFixture(f);
      // 画面放大到 640×360：字号 22、内边距 6、底边距 22，框角的圆弧有足够像素可查。
      const video = f.db.require<any>('video', f.video.id);
      f.db.put(
        'video',
        video.id,
        { ...video, spec: { ...video.spec, width: 640, height: 360 } },
        video.revision,
      );
      const editor = new EditingService(f.db, f.projects, f.assets.media, () => {});
      const saved = editor.save({
        ...editor.get(f.video.id).document,
        subtitleStyle: { background: '#00FF00', backgroundOpacity: 1, backgroundRadius: 1 },
        subtitles: [{ id: 's1', startUs: 0, endUs: 900000, text: 'WWWW' }],
      });
      expect(() =>
        editor.render({
          videoId: f.video.id,
          expectedRevision: saved.revision,
          purpose: 'export',
          subtitleLayouts: { s1: { rows: [], width: 10 } },
        }),
      ).toThrow(expect.objectContaining({ code: 'INVALID_SUBTITLE_LAYOUT' }));
      const rendered = editor.render({
        videoId: f.video.id,
        expectedRevision: saved.revision,
        purpose: 'export',
        subtitleLayouts: { s1: { rows: ['WWWW'], width: 100 } },
      });
      await expect
        .poll(() => editor.get(f.video.id).outputs.find((o) => o.id === rendered.id)?.status, {
          timeout: 30000,
        })
        .toBe('succeeded');
      const output = f.assets.media.resolve(
        editor.get(f.video.id).outputs.find((o) => o.id === rendered.id)!.fileId!,
      );
      // 框：宽 100 + 2×6 = 112，高 22 + 2×6 = 34，水平居中（264–376），底边 360 - 22 + 6 = 344。
      const frame = await rgbFrame(output, f.root, 0.2);
      const pixel = (x: number, y: number) => {
        const index = (y * 640 + x) * 3;
        return [frame[index], frame[index + 1], frame[index + 2]];
      };
      const isGreen = ([red, green, blue]: number[]) => green > 180 && red < 90 && blue < 90;
      // 左侧内边距的竖直中线上是背景色；左上角被圆角切掉，透出红色画面。
      expect(isGreen(pixel(267, 327))).toBe(true);
      expect(isGreen(pixel(265, 311))).toBe(false);
      expect(isGreen(pixel(374, 342))).toBe(false);
    }),
  30000,
);

async function rgbFrame(path: string, directory: string, time: number) {
  const frame = join(directory, `rgb-${time}-${Math.random()}.rgb`);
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
  return readFileSync(frame);
}
