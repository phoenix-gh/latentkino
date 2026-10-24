import { test, expect } from 'vitest';
import {
  withContinuousFixture,
  createFrameFixture,
  seedResult,
} from '../helpers/continuous-fixture';
import { FrameService } from '../../src/features/media/frame-service';
import { ContinuousService } from '../../src/features/continuous/service';
import { assertContinuationSource } from '../../src/features/continuous/dependencies';
test('continuation candidate never truncates committed predecessor until seam confirmation; source changes invalidate downstream', async () =>
  withContinuousFixture(async (f) => {
    const frames = new FrameService(f.db, f.assets),
      service = new ContinuousService(f.db, f.projects, frames),
      path = await createFrameFixture({ directory: f.root, kind: 'cfr', audio: true }),
      first = f.projects.workspace(f.video.id).segments[0],
      r1 = await seedResult(f, first.id, path);
    await service.adoptCandidate({
      videoId: f.video.id,
      segmentId: first.id,
      resultId: r1.id,
      expectedRevision: first.revision,
    });
    const before = f.projects.workspace(f.video.id),
      input = {
        videoId: f.video.id,
        sourceSegmentId: first.id,
        sourceResultId: r1.id,
        frameIndex: 11,
        expectedRevision: before.video.revision,
      };
    const [next, same] = await Promise.all([
      service.prepareContinuation(input),
      service.prepareContinuation(input),
    ]);
    expect(next.id).toBe(same.id);
    expect(f.projects.workspace(f.video.id).segments[0].adoptedSelection?.outUs).toBe(1e6);
    const r2 = await seedResult(f, next.id, path);
    await service.adoptCandidate({
      videoId: f.video.id,
      segmentId: next.id,
      resultId: r2.id,
      expectedRevision: next.revision,
    });
    expect(f.projects.workspace(f.video.id).segments[1].adoptedResultId).toBeUndefined();
    const draft = f.projects.workspace(f.video.id).segments[1];
    service.confirmSeam({
      videoId: f.video.id,
      segmentId: draft.id,
      expectedRevision: draft.revision,
    });
    const w = f.projects.workspace(f.video.id);
    expect(w.segments[0].adoptedSelection!.outUs).toBe(500000);
    expect(w.segments[1].adoptedResultId).toBe(r2.id);
    expect(w.segments[1].shotId).toBe(first.shotId);
    expect(() => assertContinuationSource(f.db, w.segments[1])).not.toThrow();
    await expect(
      service.prepareContinuation({
        videoId: f.video.id,
        sourceSegmentId: first.id,
        sourceResultId: r1.id,
        frameIndex: 5,
        expectedRevision: w.video.revision,
      }),
    ).rejects.toThrow();
    expect(f.projects.workspace(f.video.id).segments[1].continuityState).toBe('confirmed');
    const third = await service.prepareContinuation({
      videoId: f.video.id,
      sourceSegmentId: next.id,
      sourceResultId: r2.id,
      frameIndex: 8,
      expectedRevision: w.video.revision,
    });
    expect(third.shotId).toBe(first.shotId);
    service.discardDraft({
      videoId: f.video.id,
      segmentId: third.id,
      expectedRevision: third.revision,
    });
    expect(f.projects.workspace(f.video.id).segments).toHaveLength(2);
    const r1b = await seedResult(f, first.id, path),
      oldFirst = f.projects.workspace(f.video.id).segments[0];
    await service.adoptCandidate({
      videoId: f.video.id,
      segmentId: first.id,
      resultId: r1b.id,
      expectedRevision: oldFirst.revision,
    });
    expect(f.projects.workspace(f.video.id).segments[1].continuityState).toBe('needs_review');
    expect(() =>
      assertContinuationSource(f.db, f.projects.workspace(f.video.id).segments[1]),
    ).toThrow();
  }));
test('first source is rechecked after asynchronous media indexing', async () =>
  withContinuousFixture(async (f) => {
    const frames = new FrameService(f.db, f.assets),
      service = new ContinuousService(f.db, f.projects, frames),
      clip = await createFrameFixture({ directory: f.root, kind: 'cfr', audio: false }),
      first = f.projects.workspace(f.video.id).segments[0],
      r = await seedResult(f, first.id, clip),
      original = frames.index.bind(frames);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    frames.index = async (...args) => {
      await gate;
      return original(...args);
    };
    const pending = service.adoptCandidate({
      videoId: f.video.id,
      segmentId: first.id,
      resultId: r.id,
      expectedRevision: first.revision,
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    const v = f.projects.workspace(f.video.id).video;
    f.db.put(
      'video',
      v.id,
      { ...v, continuous: { ...v.continuous!, motionIntent: '生成创意期间改变了运动要求' } },
      v.revision,
    );
    release();
    await expect(pending).rejects.toThrow();
  }));
test('first segment rejects a completed result generated from a different start image', async () =>
  withContinuousFixture(async (f) => {
    const frames = new FrameService(f.db, f.assets),
      service = new ContinuousService(f.db, f.projects, frames),
      clip = await createFrameFixture({ directory: f.root, kind: 'cfr', audio: false }),
      first = f.projects.workspace(f.video.id).segments[0],
      base = await seedResult(f, first.id, clip),
      a = await frames.extract({ videoId: f.video.id, resultId: base.id, index: 2 }),
      b = await frames.extract({ videoId: f.video.id, resultId: base.id, index: 15 });
    service.saveBrief({
      videoId: f.video.id,
      expectedRevision: f.projects.workspace(f.video.id).video.revision,
      brief: '向前移动',
      settings: { firstMode: 'I2VA', firstFrameVersionId: a.version.id, motionIntent: '持续前行' },
    });
    expect(f.projects.workspace(f.video.id).shots[0]).toMatchObject({
      description: '向前移动',
      motionIntent: '持续前行',
    });
    const firstA = f.projects.workspace(f.video.id).segments[0],
      old = await seedResult(f, firstA.id, clip);
    service.saveBrief({
      videoId: f.video.id,
      expectedRevision: f.projects.workspace(f.video.id).video.revision,
      brief: '向前移动',
      settings: { firstMode: 'I2VA', firstFrameVersionId: b.version.id, motionIntent: '持续前行' },
    });
    await expect(
      service.adoptCandidate({
        videoId: f.video.id,
        segmentId: first.id,
        resultId: old.id,
        expectedRevision: f.projects.workspace(f.video.id).segments[0].revision,
      }),
    ).rejects.toThrow();
  }));
