import { test, expect } from 'vitest';
import {
  withContinuousFixture,
  createFrameFixture,
  seedResult,
} from '../helpers/continuous-fixture';
import { applyContinuousPlan } from '../../src/features/continuous/planning';
import { ContinuousService } from '../../src/features/continuous/service';
import { FrameService } from '../../src/features/media/frame-service';
test('automatic continuation uses adopted-range tail, confirms on adoption and preserves manual choices', async () =>
  withContinuousFixture(async (f) => {
    applyContinuousPlan(
      f.db,
      f.projects,
      f.projects.workspace(f.video.id),
      [1, 2, 3].map((i) => ({ title: `段 ${i}`, description: '继续前进', seconds: 1 })),
    );
    const frames = new FrameService(f.db, f.assets),
      service = new ContinuousService(f.db, f.projects, frames),
      clip = await createFrameFixture({ directory: f.root, kind: 'cfr', audio: false });
    let w = f.projects.workspace(f.video.id);
    const first = w.segments[0],
      r1 = await seedResult(f, first.id, clip);
    await service.adoptCandidate({
      videoId: f.video.id,
      segmentId: first.id,
      resultId: r1.id,
      selection: { resultId: r1.id, inUs: 0, outUs: 500000 },
      expectedRevision: first.revision,
      autoConfirm: true,
    });
    const prepare = async (id: string) => {
      const s = f.projects.workspace(f.video.id).segments.find((s) => s.id === id)!;
      return service.ensureTailSource({
        videoId: f.video.id,
        segmentId: id,
        expectedRevision: s.revision,
      });
    };
    const second = await prepare(w.segments[1].id);
    expect(second.continuationSource?.point.index).toBe(11);
    expect(second.references[0].role).toBe('first_frame');
    expect((await prepare(second.id)).revision).toBe(second.revision);
    const r2 = await seedResult(f, second.id, clip),
      adopted = await service.adoptCandidate({
        videoId: f.video.id,
        segmentId: second.id,
        resultId: r2.id,
        expectedRevision: second.revision,
        autoConfirm: true,
      });
    expect(adopted.continuityState).toBe('confirmed');
    expect(adopted.candidateSelection).toBeUndefined();
    expect(adopted.adoptedResultId).toBe(r2.id);
    const third = await prepare(w.segments[2].id);
    expect(third.continuationSource?.point.index).toBe(23);
    const manual = await service.prepareContinuation({
      videoId: f.video.id,
      sourceSegmentId: second.id,
      sourceResultId: r2.id,
      frameIndex: 7,
      expectedRevision: f.projects.workspace(f.video.id).video.revision,
    });
    expect((await prepare(third.id)).continuationSource?.point.index).toBe(7);
    expect(manual.id).toBe(third.id);
    expect(f.projects.workspace(f.video.id).segments[0].adoptedSelection?.outUs).toBe(500000);
  }));
