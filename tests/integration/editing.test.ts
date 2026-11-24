import { test, expect } from 'vitest';
import {
  withContinuousFixture,
  createFrameFixture,
  seedResult,
} from '../helpers/continuous-fixture';
import { EditingService } from '../../src/features/editing/service';
import { DEFAULT_CANVAS } from '../../src/features/editing/output-canvas';
import { probeMedia, runMediaTool, resolveToolPath } from '../../src/features/media/process';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
test(
  'editing preserves sources, rejects stale writes, and exports trimmed reordered clips with music',
  async () =>
    withContinuousFixture(async (f) => {
      const segment = f.projects.workspace(f.video.id).segments[0],
        result = await seedResult(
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
      const editor = new EditingService(f.db, f.projects, f.assets.media, () => {}),
        state = editor.get(f.video.id),
        original = f.projects.workspace(f.video.id).segments;
      expect(state.document.clips).toHaveLength(1);
      const music = join(f.root, 'music.wav');
      await runMediaTool(resolveToolPath('ffmpeg'), [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=880:duration=2',
        music,
      ]);
      const audio = await editor.import({ videoId: f.video.id, path: music, kind: 'audio' });
      const clip = state.document.clips[0];
      const saved = editor.save({
        ...state.document,
        clips: [
          { ...clip, inUs: 500000, outUs: 1000000, volume: 0 },
          { ...clip, id: 'split', inUs: 0, outUs: 250000, volume: 0 },
          {
            id: 'music',
            track: 'music',
            sourceId: audio.id,
            inUs: 0,
            outUs: 500000,
            startUs: 250000,
            volume: 0.5,
          },
        ],
      });
      expect(saved.clips[1].startUs).toBe(500000);
      expect(() => editor.save(state.document)).toThrow(
        expect.objectContaining({ code: 'REVISION_CONFLICT' }),
      );
      expect(() =>
        editor.save({ ...saved, clips: [{ ...saved.clips[0], outUs: 3000000 }] }),
      ).toThrow();
      expect(() =>
        editor.save({ ...saved, clips: [{ ...saved.clips[0], sourceId: 'unknown' }] }),
      ).toThrow();
      expect(f.projects.workspace(f.video.id).segments).toEqual(original);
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
      const output = editor.get(f.video.id).outputs.find((o) => o.id === rendered.id)!;
      const info = await probeMedia(f.assets.media.resolve(output.fileId!));
      expect(info.durationSeconds).toBeCloseTo(0.75, 1);
      expect(info.hasAudio).toBe(true);
      for (const [time, color] of [
        [0.1, 2],
        [0.6, 0],
      ] as const) {
        const frame = join(f.root, `frame-${time}.rgb`);
        await runMediaTool(resolveToolPath('ffmpeg'), [
          '-y',
          '-ss',
          String(time),
          '-i',
          f.assets.media.resolve(output.fileId!),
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
        expect(rgb[color]).toBeGreaterThan(150);
      }
      const pcm = join(f.root, 'output.pcm');
      await runMediaTool(resolveToolPath('ffmpeg'), [
        '-y',
        '-i',
        f.assets.media.resolve(output.fileId!),
        '-vn',
        '-ac',
        '1',
        '-ar',
        '48000',
        '-f',
        'f32le',
        pcm,
      ]);
      const samples = readFileSync(pcm),
        rms = (start: number, end: number) => {
          let energy = 0,
            count = 0;
          for (let i = Math.round(start * 48000); i < Math.round(end * 48000); i++) {
            energy += samples.readFloatLE(i * 4) ** 2;
            count++;
          }
          return Math.sqrt(energy / count);
        };
      expect(rms(0.05, 0.15)).toBeLessThan(0.001);
      expect(rms(0.35, 0.45)).toBeGreaterThan(0.02);
      expect((await editor.waveform({ sourceId: audio.id })).fileId).toBeTruthy();
      expect(f.projects.videoSummaries(f.project.id)[0].progress.complete).toBe(true);
      expect(f.projects.workspace(f.video.id).progress?.completedStages).toContain('export');
      const revised = editor.save({
        ...editor.get(f.video.id).document,
        clips: saved.clips.map((c) => ({ ...c, volume: 0.3 })),
      });
      expect(f.projects.workspace(f.video.id).progress?.completedStages).not.toContain('export');
      expect(f.projects.videoSummaries(f.project.id)[0].progress.complete).toBe(false);
      editor.save({ ...revised, clips: saved.clips });
      expect(f.projects.workspace(f.video.id).progress?.completedStages).toContain('export');
      const beforeUpdate = editor.get(f.video.id).document;
      f.projects.newSegment(f.video.id, 1, '后来增加的段落', 1);
      expect(editor.get(f.video.id).sourceChanged).toBe(true);
      expect(editor.get(f.video.id).document).toEqual(beforeUpdate);
      expect(() =>
        editor.save({ ...beforeUpdate, spec: { ...beforeUpdate.spec, width: 1 } }),
      ).toThrow(expect.objectContaining({ code: 'INVALID_SPEC' }));
      editor.save({ ...beforeUpdate, clips: [{ ...beforeUpdate.clips[0], outUs: 750000 }] });
      expect(f.projects.videoSummaries(f.project.id)[0].progress.complete).toBe(false);
      expect(editor.get(f.video.id).document.clips).toHaveLength(1);
    }),
  30000,
);
test(
  'subframe trims use whole output frames and unadopted segments never match imported sources',
  async () =>
    withContinuousFixture(async (f) => {
      const segment = f.projects.workspace(f.video.id).segments[0],
        path = await createFrameFixture({ directory: f.root, kind: 'cfr', audio: false }),
        result = await seedResult(f, segment.id, path);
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
      const editor = new EditingService(f.db, f.projects, f.assets.media, () => {}),
        state = editor.get(f.video.id),
        clip = state.document.clips[0];
      const saved = editor.save({
        ...state.document,
        clips: [
          ...Array.from({ length: 10 }, (_, i) => ({
            ...clip,
            id: `short-${i}`,
            inUs: 0,
            outUs: 110000,
          })),
          { ...clip, id: 'blue', inUs: 500000, outUs: 1000000 },
        ],
      });
      expect(saved.clips[0].outUs).toBe(125000);
      expect(saved.clips[10].startUs).toBe(1250000);
      const output = editor.render({
        videoId: f.video.id,
        expectedRevision: saved.revision,
        purpose: 'export',
      });
      await expect
        .poll(() => editor.get(f.video.id).outputs.find((o) => o.id === output.id)?.status, {
          timeout: 30000,
        })
        .toBe('succeeded');
      const file = editor.get(f.video.id).outputs.find((o) => o.id === output.id)!.fileId!,
        out = f.assets.media.resolve(file);
      expect((await probeMedia(out)).durationSeconds).toBeCloseTo(1.75, 2);
      for (const [time, color] of [
        [1.2, 0],
        [1.3, 2],
      ] as const) {
        const frame = join(f.root, `quantized-${time}.rgb`);
        await runMediaTool(resolveToolPath('ffmpeg'), [
          '-y',
          '-ss',
          String(time),
          '-i',
          out,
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
        expect(readFileSync(frame)[color]).toBeGreaterThan(150);
      }
      const storyboard = f.projects.createVideo({
        projectId: f.project.id,
        title: '未采用的分镜',
        productionMode: 'storyboard',
      });
      await editor.import({ videoId: storyboard.id, path, kind: 'video' });
      expect(editor.get(storyboard.id).initialClips).toEqual([]);
      expect(editor.get(storyboard.id).document.clips).toEqual([]);
    }),
  30000,
);

test('重新规划后被替换的段落，其生成结果不再出现在剪辑素材里', async () =>
  withContinuousFixture(async (f) => {
    const [kept] = f.projects.workspace(f.video.id).segments;
    const {
      id: _id,
      revision: _revision,
      createdAt: _createdAt,
      updatedAt: _updatedAt,
      ...fields
    } = kept as any;
    f.db.put('segment', 'replaced-segment', { ...fields, order: kept.order + 1 }, 0, f.video.id);
    const replaced = f.projects.workspace(f.video.id).segments[1];
    const fixture = await createFrameFixture({ directory: f.root, kind: 'cfr', audio: true });
    const keptResult = await seedResult(f, kept.id, fixture);
    const replacedResult = await seedResult(f, replaced.id, fixture);
    const editor = new EditingService(f.db, f.projects, f.assets.media, () => {});
    // 先打开一次剪辑，旧段落的结果已经登记成剪辑素材。
    expect(editor.get(f.video.id).sources.map((source) => source.resultId)).toContain(
      replacedResult.id,
    );
    const current = f.db.require<typeof replaced>('segment', replaced.id);
    f.db.put('segment', replaced.id, { ...current, active: false }, current.revision);
    const resultIds = editor.get(f.video.id).sources.map((source) => source.resultId);
    expect(resultIds).toContain(keptResult.id);
    expect(resultIds).not.toContain(replacedResult.id);
  }));

test('同一段落多次生成的结果按生成先后编号', async () =>
  withContinuousFixture(async (f) => {
    const [segment] = f.projects.workspace(f.video.id).segments;
    const fixture = await createFrameFixture({ directory: f.root, kind: 'cfr', audio: true });
    const first = await seedResult(f, segment.id, fixture);
    const second = await seedResult(f, segment.id, fixture);
    const editor = new EditingService(f.db, f.projects, f.assets.media, () => {});
    const versions = Object.fromEntries(
      editor.get(f.video.id).sources.map((source) => [source.resultId, source.version]),
    );
    expect(versions[first.id]).toBe(1);
    expect(versions[second.id]).toBe(2);
    // 第三次生成在已经登记过的素材之后编号，不影响前两版。
    const third = await seedResult(f, segment.id, fixture);
    const nextVersions = Object.fromEntries(
      editor.get(f.video.id).sources.map((source) => [source.resultId, source.version]),
    );
    expect(nextVersions).toMatchObject({ [first.id]: 1, [second.id]: 2, [third.id]: 3 });
  }));

test('从版本选择弹窗加入或移出素材栏，标记在重新打开后保留', async () =>
  withContinuousFixture(async (f) => {
    const [segment] = f.projects.workspace(f.video.id).segments;
    const fixture = await createFrameFixture({ directory: f.root, kind: 'cfr', audio: false });
    const result = await seedResult(f, segment.id, fixture);
    const events: unknown[] = [];
    const editor = new EditingService(f.db, f.projects, f.assets.media, (event) =>
      events.push(event),
    );
    const source = editor.get(f.video.id).sources.find((item) => item.resultId === result.id)!;
    expect(source.inLibrary).toBeUndefined();
    editor.setInLibrary({ videoId: f.video.id, sourceIds: [source.id], inLibrary: true });
    const reopened = new EditingService(f.db, f.projects, f.assets.media, () => {});
    expect(reopened.get(f.video.id).sources.find((item) => item.id === source.id)?.inLibrary).toBe(
      true,
    );
    expect(events).toContainEqual({ type: 'editing.updated', payload: { videoId: f.video.id } });
    reopened.setInLibrary({ videoId: f.video.id, sourceIds: [source.id], inLibrary: false });
    expect(reopened.get(f.video.id).sources.find((item) => item.id === source.id)?.inLibrary).toBe(
      false,
    );
    expect(() =>
      reopened.setInLibrary({ videoId: 'other-video', sourceIds: [source.id], inLibrary: true }),
    ).toThrow();
  }));

// 多轨测试：V1 用红蓝双色素材（各 0.5 秒，带 440Hz 原声），上层用绿色素材（带 880Hz 声音）。
async function multitrackFixture(f: Parameters<Parameters<typeof withContinuousFixture>[0]>[0]) {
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
  const greenPath = join(f.root, 'green.mp4');
  await runMediaTool(resolveToolPath('ffmpeg'), [
    '-y',
    '-f',
    'lavfi',
    '-i',
    'color=c=green:s=160x90:r=24:d=1',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=880:sample_rate=48000:duration=1',
    '-shortest',
    '-pix_fmt',
    'yuv420p',
    greenPath,
  ]);
  const editor = new EditingService(f.db, f.projects, f.assets.media, () => {});
  const state = editor.get(f.video.id);
  const base = state.document.clips[0];
  const green = await editor.import({ videoId: f.video.id, path: greenPath, kind: 'video' });
  return { editor, state, base, green };
}

async function exportEdit(
  f: Parameters<Parameters<typeof withContinuousFixture>[0]>[0],
  editor: EditingService,
  revision: number,
) {
  const rendered = editor.render({
    videoId: f.video.id,
    expectedRevision: revision,
    purpose: 'export',
  });
  await expect
    .poll(() => editor.get(f.video.id).outputs.find((o) => o.id === rendered.id)?.status, {
      timeout: 30000,
    })
    .toBe('succeeded');
  return f.assets.media.resolve(
    editor.get(f.video.id).outputs.find((o) => o.id === rendered.id)!.fileId!,
  );
}

async function pixelAt(
  path: string,
  directory: string,
  time: number,
  point?: { x: number; y: number },
) {
  const frame = join(directory, `pixel-${time}-${Math.random()}.rgb`);
  await runMediaTool(resolveToolPath('ffmpeg'), [
    '-y',
    '-ss',
    String(time),
    '-i',
    path,
    '-frames:v',
    '1',
    '-vf',
    point ? `crop=2:2:${point.x}:${point.y},scale=1:1` : 'scale=1:1',
    '-pix_fmt',
    'rgb24',
    '-f',
    'rawvideo',
    frame,
  ]);
  return [...readFileSync(frame)];
}

function dominantChannel(rgb: number[]) {
  return ['red', 'green', 'blue'][rgb.indexOf(Math.max(...rgb))];
}

test('独立竖屏画布保存与复原：上层视频随主线定位，黑边、声音和输出尺寸正确', async () =>
  withContinuousFixture(async (fixture) => {
    const { editor, state, base, green } = await multitrackFixture(fixture);
    const canvas = { ratio: '9:16' as const, scale: 0.8, x: 1, y: 1 };
    const layered = editor.save({
      ...state.document,
      videoTrackCount: 2,
      clips: [base, { ...base, id: 'overlay', track: 'video2', sourceId: green.id, outUs: 500000 }],
    });
    const initial = editor.get(fixture.video.id);
    for (const invalid of [
      { ...canvas, scale: 0 },
      { ...canvas, x: 2 },
      { ...canvas, ratio: 'BAD' as never },
    ])
      expect(() => editor.save({ ...layered, canvas: invalid })).toThrow(
        expect.objectContaining({ code: 'INVALID_CANVAS' }),
      );
    const saved = editor.save({ ...layered, canvas });
    const reopened = editor.get(fixture.video.id);
    expect(reopened.document.canvas).toEqual(canvas);
    expect(reopened.signature).not.toBe(initial.signature);
    expect(fixture.projects.workspace(fixture.video.id).video.spec).toEqual(state.document.spec);
    const path = await exportEdit(fixture, editor, saved.revision);
    expect(await probeMedia(path)).toMatchObject({
      width: 90,
      height: 160,
      fps: 24,
      hasAudio: true,
      durationSeconds: 1,
    });
    // 视频框在右下角 (18,120)，前半秒显示绿色 V2，后半秒显示蓝色 V1。
    expect(dominantChannel(await pixelAt(path, fixture.root, 0.25, { x: 60, y: 140 }))).toBe(
      'green',
    );
    expect(dominantChannel(await pixelAt(path, fixture.root, 0.75, { x: 60, y: 140 }))).toBe(
      'blue',
    );
    expect(Math.max(...(await pixelAt(path, fixture.root, 0.25, { x: 60, y: 100 })))).toBeLessThan(
      15,
    );
    expect(Math.max(...(await pixelAt(path, fixture.root, 0.25, { x: 4, y: 140 })))).toBeLessThan(
      15,
    );
    editor.save({ ...saved, canvas: DEFAULT_CANVAS });
    const restored = editor.get(fixture.video.id);
    expect(restored.document).not.toHaveProperty('canvas');
    expect(restored.signature).toBe(initial.signature);
  }));

async function audioRms(path: string, directory: string, start: number, end: number) {
  const pcm = join(directory, `audio-${Math.random()}.pcm`);
  await runMediaTool(resolveToolPath('ffmpeg'), [
    '-y',
    '-i',
    path,
    '-vn',
    '-ac',
    '1',
    '-ar',
    '48000',
    '-f',
    'f32le',
    pcm,
  ]);
  const samples = readFileSync(pcm);
  let energy = 0;
  let count = 0;
  for (let index = Math.round(start * 48000); index < Math.round(end * 48000); index++) {
    energy += samples.readFloatLE(index * 4) ** 2;
    count++;
  }
  return Math.sqrt(energy / count);
}

test(
  '多轨：V2 插入片段盖住 V1，静音时不混入声音，调高音量后混音',
  async () =>
    withContinuousFixture(async (f) => {
      const { editor, state, base, green } = await multitrackFixture(f);
      const overlay = {
        id: 'overlay',
        sourceId: green.id,
        track: 'video2' as const,
        inUs: 0,
        outUs: 500000,
        startUs: 500000,
        volume: 0,
      };
      const saved = editor.save({
        ...state.document,
        videoTrackCount: 2,
        clips: [base, { ...base, id: 'second' }, overlay],
      });
      const muted = await exportEdit(f, editor, saved.revision);
      expect((await probeMedia(muted)).durationSeconds).toBeCloseTo(2, 1);
      const colors = [];
      for (const time of [0.25, 0.75, 1.25])
        colors.push(dominantChannel(await pixelAt(muted, f.root, time)));
      expect(colors).toEqual(['red', 'green', 'red']);
      const insideMuted = await audioRms(muted, f.root, 0.6, 0.9);
      const outside = await audioRms(muted, f.root, 1.1, 1.4);
      expect(Math.abs(insideMuted - outside)).toBeLessThan(outside * 0.1);
      const louder = editor.save({
        ...saved,
        clips: saved.clips.map((clip) => (clip.id === 'overlay' ? { ...clip, volume: 1 } : clip)),
      });
      const mixed = await exportEdit(f, editor, louder.revision);
      expect(await audioRms(mixed, f.root, 0.6, 0.9)).toBeGreaterThan(insideMuted * 1.2);
    }),
  60000,
);

test(
  '多轨：上层片段超出 V1 结尾时成片延长，V1 之后没有画面的地方是黑屏',
  async () =>
    withContinuousFixture(async (f) => {
      const { editor, state, base, green } = await multitrackFixture(f);
      const saved = editor.save({
        ...state.document,
        videoTrackCount: 2,
        clips: [
          base,
          {
            id: 'late',
            sourceId: green.id,
            track: 'video2',
            inUs: 0,
            outUs: 500000,
            startUs: 2000000,
            volume: 0,
          },
        ],
      });
      const output = await exportEdit(f, editor, saved.revision);
      expect((await probeMedia(output)).durationSeconds).toBeCloseTo(2.5, 1);
      expect(dominantChannel(await pixelAt(output, f.root, 0.25))).toBe('red');
      const gap = await pixelAt(output, f.root, 1.5);
      expect(Math.max(...gap)).toBeLessThan(40);
      expect(dominantChannel(await pixelAt(output, f.root, 2.25))).toBe('green');
    }),
  30000,
);

test('多轨：只有上层片段时导出提示先添加视频', async () =>
  withContinuousFixture(async (f) => {
    const { editor, state, green } = await multitrackFixture(f);
    const saved = editor.save({
      ...state.document,
      videoTrackCount: 2,
      clips: [
        {
          id: 'only',
          sourceId: green.id,
          track: 'video2',
          inUs: 0,
          outUs: 500000,
          startUs: 0,
          volume: 0,
        },
      ],
    });
    expect(() =>
      editor.render({ videoId: f.video.id, expectedRevision: saved.revision, purpose: 'export' }),
    ).toThrow(expect.objectContaining({ code: 'EMPTY_EDIT' }));
  }));

test('多轨：轨道编号超出 videoTrackCount 时拒绝保存，数量保存后保留', async () =>
  withContinuousFixture(async (f) => {
    const { editor, state, base, green } = await multitrackFixture(f);
    const overlay = {
      id: 'overlay',
      sourceId: green.id,
      track: 'video2' as const,
      inUs: 0,
      outUs: 500000,
      startUs: 0,
      volume: 0,
    };
    expect(() => editor.save({ ...state.document, clips: [base, overlay] })).toThrow(
      expect.objectContaining({ code: 'INVALID_TRACK' }),
    );
    expect(() => editor.save({ ...state.document, videoTrackCount: 4, clips: [base] })).toThrow(
      expect.objectContaining({ code: 'INVALID_TRACK_COUNT' }),
    );
    editor.save({ ...state.document, videoTrackCount: 3, clips: [base] });
    expect(editor.get(f.video.id).document.videoTrackCount).toBe(3);
  }));
