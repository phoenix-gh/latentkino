import { test, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { resolveToolPath } from '../../src/features/media/process';
import {
  withContinuousFixture,
  createFrameFixture,
  seedResult,
} from '../helpers/continuous-fixture';
import { FrameService } from '../../src/features/media/frame-service';
import { ContinuousService } from '../../src/features/continuous/service';
import { CompositionService } from '../../src/features/media/composition-service';
test('adopted ranges drive single-clip trim, seam preview and actual export consistently', async () =>
  withContinuousFixture(async (f) => {
    const frames = new FrameService(f.db, f.assets),
      continuous = new ContinuousService(f.db, f.projects, frames),
      compose = new CompositionService(f.db, f.projects, f.assets.media, () => {}),
      clip = await createFrameFixture({ directory: f.root, kind: 'cfr', audio: true }),
      first = f.projects.workspace(f.video.id).segments[0],
      r1 = await seedResult(f, first.id, clip);
    await continuous.adoptCandidate({
      videoId: f.video.id,
      segmentId: first.id,
      resultId: r1.id,
      selection: { resultId: r1.id, inUs: 0, outUs: 500000 },
      expectedRevision: first.revision,
    });
    const single = await compose.renderNow(compose.prepare(f.video.id));
    expect(single.fileId).not.toBe(r1.fileId);
    expect(Math.abs(single.info!.durationSeconds - 0.5)).toBeLessThanOrEqual(1 / 24);
    const w = f.projects.workspace(f.video.id),
      next = await continuous.prepareContinuation({
        videoId: f.video.id,
        sourceSegmentId: first.id,
        sourceResultId: r1.id,
        frameIndex: 11,
        expectedRevision: w.video.revision,
      }),
      r2 = await seedResult(f, next.id, clip);
    await continuous.adoptCandidate({
      videoId: f.video.id,
      segmentId: next.id,
      resultId: r2.id,
      selection: { resultId: r2.id, inUs: 500000, outUs: 1e6 },
      expectedRevision: next.revision,
    });
    const before = f.projects.workspace(f.video.id).segments.map((s) => s.adoptedSelection);
    expect(compose.prepare(f.video.id).estimatedSeconds).toBe(0.5);
    const draft = f.projects.workspace(f.video.id).segments[1];
    continuous.confirmSeam({
      videoId: f.video.id,
      segmentId: next.id,
      expectedRevision: draft.revision,
    });
    const plan = compose.prepare(f.video.id);
    expect(plan.estimatedSeconds).toBe(1);
    expect(plan.items).toHaveLength(2);
    const output = await compose.renderNow(plan);
    expect(output.info!.hasAudio).toBe(true);
    expect(Math.abs(output.info!.durationSeconds - 1)).toBeLessThanOrEqual(1 / 24);
    expect(output.items).toEqual(plan.items);
    expect(before[1]).toBeUndefined();
    for (const [time, channel, other] of [
      [0.25, 0, 2],
      [0.75, 2, 0],
    ]) {
      const pixel = execFileSync(
        resolveToolPath('ffmpeg'),
        [
          '-v',
          'error',
          '-ss',
          String(time),
          '-i',
          f.assets.media.resolve(output.fileId!),
          '-vf',
          'scale=1:1',
          '-frames:v',
          '1',
          '-f',
          'rawvideo',
          '-pix_fmt',
          'rgb24',
          'pipe:1',
        ],
        { windowsHide: true },
      );
      expect(pixel[channel]).toBeGreaterThan(pixel[other] + 80);
    }
    const chain = f.projects.workspace(f.video.id),
      third = await continuous.prepareContinuation({
        videoId: f.video.id,
        sourceSegmentId: next.id,
        sourceResultId: r2.id,
        frameIndex: 17,
        expectedRevision: chain.video.revision,
      }),
      r3 = await seedResult(f, third.id, clip);
    const candidate = await continuous.adoptCandidate({
      videoId: f.video.id,
      segmentId: third.id,
      resultId: r3.id,
      expectedRevision: third.revision,
    });
    continuous.confirmSeam({
      videoId: f.video.id,
      segmentId: third.id,
      expectedRevision: candidate.revision,
    });
    expect(compose.prepare(f.video.id).estimatedSeconds).toBe(1.75);
  }));
for (const kind of ['vfr', 'offset'] as const)
  test(`real ${kind} ranges keep frame boundaries and normalized duration`, async () =>
    withContinuousFixture(async (f) => {
      const frames = new FrameService(f.db, f.assets),
        continuous = new ContinuousService(f.db, f.projects, frames),
        compose = new CompositionService(f.db, f.projects, f.assets.media, () => {}),
        clip = await createFrameFixture({ directory: f.root, kind, audio: true }),
        first = f.projects.workspace(f.video.id).segments[0],
        r = await seedResult(f, first.id, clip),
        index = await frames.index(f.video.id, r.id),
        selection = {
          resultId: r.id,
          inUs: index.points[3].ptsUs,
          outUs: index.points.at(-3)!.endUs,
        };
      await continuous.adoptCandidate({
        videoId: f.video.id,
        segmentId: first.id,
        resultId: r.id,
        selection,
        expectedRevision: first.revision,
      });
      const plan = compose.prepare(f.video.id),
        output = await compose.renderNow(plan);
      expect(Math.abs(output.info!.durationSeconds - plan.estimatedSeconds)).toBeLessThanOrEqual(
        1 / 24,
      );
      expect(output.info!.hasAudio).toBe(true);
      expect(output.specSnapshot).toEqual(plan.spec);
      const current = f.projects.workspace(f.video.id).video;
      f.projects.saveVideo({ ...current, spec: { ...current.spec, fps: 30 } });
      expect(
        f.projects.workspace(f.video.id).compositions.find((c) => c.id === output.id)?.outdated,
      ).toBe(true);
    }));
