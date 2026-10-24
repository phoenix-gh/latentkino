import { test, expect } from 'vitest';
import {
  withContinuousFixture,
  createFrameFixture,
  seedResult,
} from '../helpers/continuous-fixture';
import { EditingService } from '../../src/features/editing/service';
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
