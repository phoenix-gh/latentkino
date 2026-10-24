import { test, expect, vi } from 'vitest';
import {
  withContinuousFixture,
  createFrameFixture,
  seedResult,
} from '../helpers/continuous-fixture';
import {
  StoryboardContinuation,
  assertStoryboardSource,
} from '../../src/features/storyboard/continuation';
import { HistoryService } from '../../src/features/history/service';
import { FrameService } from '../../src/features/media/frame-service';
import { GenerationService } from '../../src/features/jobs/service';
import { SettingsService } from '../../src/features/settings/service';
import type { Segment, Video, Job } from '../../src/shared/domain';

type Fixture = Parameters<Parameters<typeof withContinuousFixture>[0]>[0];
function setup(f: Fixture) {
  f.db.put(
    'video',
    f.video.id,
    {
      ...f.video,
      productionMode: 'storyboard',
      stageStates: { review: 'confirmed', export: 'confirmed' },
    },
    f.video.revision,
  );
  const first = f.projects.workspace(f.video.id).segments[0],
    next = f.projects.newSegment(f.video.id, 1, 'part 2', 1, '', first.shotId),
    third = f.projects.newSegment(f.video.id, 2, 'part 3', 1, '', first.shotId);
  const other = f.projects.newSegment(
    f.video.id,
    3,
    'new shot',
    1,
    '',
    f.projects.newShot(f.video.id, 1).id,
  );
  const segments = [first, next, third, other].map(
    (s, i) =>
      f.db.put(
        'segment',
        s.id,
        {
          ...s,
          planSource: {
            stageId: 'plan',
            shotIndex: i === 3 ? 1 : 0,
            partIndex: i === 3 ? 0 : i,
            partCount: i === 3 ? 1 : 3,
            autoContinue: true,
          },
          confirmedRevision: s.revision + 1,
        },
        s.revision,
      ).data as Segment,
  );
  return {
    segments,
    service: new StoryboardContinuation(f.db, f.projects, f.assets),
    history: new HistoryService(f.db, f.projects),
  };
}
const read = (f: Fixture, id: string) => f.db.require<Segment>('segment', id);
async function result(f: Fixture, id: string, path: string) {
  const r = await seedResult(f, id, path),
    j = f.db.require<Job>('job', r.jobId);
  f.db.put('job', j.id, { ...j, snapshot: { ...j.snapshot, firstSource: undefined } }, j.revision);
  return r;
}

test.each([
  ['T2VA', undefined],
  ['Reference', undefined],
  ['T2VA', false],
  ['Reference', false],
] as const)(
  'legacy %s split with autoContinue=%s remains unchanged and can enqueue independently',
  (mode, autoContinue) =>
    withContinuousFixture(async (f) => {
      const {
        segments: [first, next],
        service,
        history,
      } = setup(f);
      const settings = new SettingsService(f.db, f.root, { get: () => '', set: () => {} }),
        comfy = settings.saveComfyService({
          name: 'mock',
          baseUrl: 'http://localhost:8188',
          headers: [],
          enabled: true,
        });
      f.db.put('workflow', 'legacy-workflow', {
        name: 'legacy',
        enabled: true,
        outputType: 'video',
        serviceId: comfy.id,
        modes: [mode],
        template: { '1': { class_type: 'SaveVideo', inputs: {} } },
        mappings: [],
        outputNodes: ['1'],
        maxSeconds: 10,
        durationOptions: [],
        maxReferences: 2,
      });
      f.db.put(
        'asset',
        'legacy-asset',
        { projectId: f.project.id, name: 'legacy reference' },
        0,
        f.project.id,
      );
      f.db.put('file', 'legacy-file', { mime: 'image/png' });
      f.db.put(
        'asset_version',
        'legacy-ref',
        { projectId: f.project.id, assetId: 'legacy-asset', fileId: 'legacy-file' },
        0,
        'legacy-asset',
      );
      const legacy = f.db.put(
        'segment',
        next.id,
        {
          ...next,
          planSource: {
            stageId: 'legacy-plan',
            shotIndex: 0,
            partIndex: 1,
            partCount: 3,
            ...(autoContinue === false ? { autoContinue: false } : {}),
          },
          generationMode: mode,
          references:
            mode === 'Reference'
              ? [{ assetVersionId: 'legacy-ref', role: 'reference', slot: 0 }]
              : [],
          prompts: {
            zh: '旧提示词',
            en: 'Legacy prompt',
            submitLanguage: 'en' as const,
            syncState: 'synced' as const,
          },
          confirmedRevision: next.revision + 1,
        },
        next.revision,
      ).data as Segment;
      expect(await service.ensure({ videoId: f.video.id, segmentId: legacy.id })).toEqual(legacy);
      expect(() => assertStoryboardSource(f.db, legacy)).not.toThrow();
      const v = f.db.require<Video>('video', f.video.id);
      f.db.put(
        'video',
        v.id,
        { ...v, stageStates: { ...v.stageStates, plan: 'confirmed' } },
        v.revision,
      );
      const jobs = new GenerationService(f.db, f.projects, f.assets, settings, () => {}),
        queued = jobs.enqueue({
          videoId: f.video.id,
          segmentIds: [legacy.id],
          workflowId: 'legacy-workflow',
        });
      expect(queued[0].snapshot.mode).toBe(mode);
      expect(queued[0].snapshot.references).toEqual(legacy.references);
      expect(queued[0].snapshot.continuationSource).toBeUndefined();
      // Adopting the preceding legacy part must not clear this independent plan.
      f.db.put('job', 'legacy-parent-job', {
        videoId: f.video.id,
        segmentId: first.id,
        status: 'succeeded',
        snapshot: {},
      });
      f.db.put('result', 'legacy-parent-result', {
        videoId: f.video.id,
        segmentId: first.id,
        projectId: f.project.id,
        jobId: 'legacy-parent-job',
        fileId: 'unused',
      });
      history.adopt({ videoId: f.video.id, segmentId: first.id, resultId: 'legacy-parent-result' });
      expect(read(f, legacy.id)).toEqual(legacy);
    }),
);

test('direct enqueue rejects a stale continuation even after plan confirmation', () =>
  withContinuousFixture(async (f) => {
    const {
        segments: [first, next],
        service,
        history,
      } = setup(f),
      path = await createFrameFixture({ directory: f.root, kind: 'cfr', audio: false }),
      r = await result(f, first.id, path);
    history.adopt({ videoId: f.video.id, segmentId: first.id, resultId: r.id });
    await service.ensure({ videoId: f.video.id, segmentId: next.id });
    const replacement = await result(f, first.id, path);
    history.adopt({ videoId: f.video.id, segmentId: first.id, resultId: replacement.id });
    const v = f.db.require<Video>('video', f.video.id);
    f.db.put(
      'video',
      v.id,
      { ...v, stageStates: { ...v.stageStates, plan: 'confirmed' } },
      v.revision,
    );
    const stale = read(f, next.id);
    f.db.put(
      'segment',
      stale.id,
      { ...stale, confirmedRevision: stale.revision + 1 },
      stale.revision,
    );
    const settings = new SettingsService(f.db, f.root, { get: () => '', set: () => {} }),
      jobs = new GenerationService(f.db, f.projects, f.assets, settings, () => {}),
      before = f.db.list<Job>('job').length;
    expect(() => jobs.enqueue({ videoId: f.video.id, segmentIds: [next.id] })).toThrow(
      expect.objectContaining({ code: 'SOURCE_RESULT_CHANGED' }),
    );
    expect(f.db.list<Job>('job')).toHaveLength(before);
  }));

test('uses the exact selected tail, preserves confirmation, deduplicates and never crosses shots', () =>
  withContinuousFixture(async (f) => {
    const {
        segments: [first, next, , other],
        service,
        history,
      } = setup(f),
      path = await createFrameFixture({ directory: f.root, kind: 'cfr', audio: false }),
      r = await result(f, first.id, path);
    history.adopt({ videoId: f.video.id, segmentId: first.id, resultId: r.id });
    const parent = read(f, first.id);
    f.db.put(
      'segment',
      parent.id,
      { ...parent, adoptedSelection: { resultId: r.id, inUs: 0, outUs: 500000 } },
      parent.revision,
    );
    const s = read(f, next.id);
    f.db.put('segment', s.id, { ...s, confirmedRevision: s.revision + 1 }, s.revision);
    const input = { videoId: f.video.id, segmentId: next.id },
      [a, b] = await Promise.all([service.ensure(input), service.ensure(input)]);
    expect(a).toEqual(b);
    expect(a.continuationSource?.point).toEqual({ index: 11, ptsUs: 458333, endUs: 500000 });
    expect(a.generationMode).toBe('I2VA');
    expect(a.confirmedRevision).toBe(a.revision);
    expect(a.references).toEqual([
      { assetVersionId: a.continuationSource!.assetVersionId, role: 'first_frame', slot: 0 },
    ]);
    expect(() => assertStoryboardSource(f.db, a)).not.toThrow();
    expect((await service.ensure(input)).revision).toBe(a.revision);
    expect(await service.ensure({ videoId: f.video.id, segmentId: other.id })).toEqual(other);
    const v = f.db.require<Video>('video', f.video.id);
    f.db.put('video', v.id, { ...v, title: 'unrelated edit' }, v.revision);
    expect(() => assertStoryboardSource(f.db, a)).not.toThrow();
  }));

test('falls back to actual last frame without duration and respects manual override without stale provenance', () =>
  withContinuousFixture(async (f) => {
    const {
        segments: [first, next],
        service,
        history,
      } = setup(f),
      path = await createFrameFixture({ directory: f.root, kind: 'vfr', audio: false }),
      r = await result(f, first.id, path);
    f.db.put('result', r.id, { ...r, info: undefined }, r.revision);
    history.adopt({ videoId: f.video.id, segmentId: first.id, resultId: r.id });
    expect(read(f, first.id).adoptedSelection).toBeUndefined();
    const input = { videoId: f.video.id, segmentId: next.id },
      a = await service.ensure(input),
      frames = await new FrameService(f.db, f.assets).index(f.video.id, r.id);
    expect(a.continuationSource?.point).toEqual(frames.points.at(-1));
    f.db.put(
      'segment',
      a.id,
      { ...a, references: [{ assetVersionId: 'manual', role: 'first_frame', slot: 0 }] },
      a.revision,
    );
    const manual = await service.ensure(input);
    expect(manual.continuationSource).toBeUndefined();
    expect(manual.dependsOn).toBeUndefined();
    expect(manual.references[0].assetVersionId).toBe('manual');
    expect(() => assertStoryboardSource(f.db, manual)).not.toThrow();
  }));

test('adoption invalidates only dependent parts, rejects stale jobs and keeps synchronous historical adoption', () =>
  withContinuousFixture(async (f) => {
    const {
        segments: [first, next, third, other],
        service,
        history,
      } = setup(f),
      path = await createFrameFixture({ directory: f.root, kind: 'cfr', audio: false }),
      r = await result(f, first.id, path);
    const adopted = history.adopt({ videoId: f.video.id, segmentId: first.id, resultId: r.id });
    expect(adopted).not.toBeInstanceOf(Promise);
    expect(read(f, first.id).adoptedSelection).toEqual({ resultId: r.id, inUs: 0, outUs: 1000000 });
    const input = { videoId: f.video.id, segmentId: next.id },
      a = await service.ensure(input),
      r2 = await result(f, a.id, path);
    history.adopt({ videoId: f.video.id, segmentId: a.id, resultId: r2.id });
    await service.ensure({ videoId: f.video.id, segmentId: third.id });
    const replacement = await result(f, first.id, path);
    history.adopt({ videoId: f.video.id, segmentId: first.id, resultId: replacement.id });
    expect(read(f, next.id).confirmedRevision).toBeUndefined();
    expect(read(f, third.id).continuityState).toBe('needs_review');
    expect(read(f, other.id)).toEqual(other);
    expect(() => assertStoryboardSource(f.db, read(f, next.id))).toThrow();
    const refreshed = await service.ensure(input);
    expect(refreshed.continuationSource?.resultId).toBe(replacement.id);
    expect(refreshed.confirmedRevision).toBeUndefined();
    await expect(
      service.ensure({ videoId: f.video.id, segmentId: third.id }),
    ).rejects.toMatchObject({ code: 'SOURCE_REQUIRED' });
    expect((await service.ensure(input)).revision).toBe(refreshed.revision);
    expect(() =>
      history.adopt({ videoId: f.video.id, segmentId: next.id, resultId: r2.id }),
    ).toThrow(expect.objectContaining({ code: 'SOURCE_RESULT_CHANGED' }));
    expect(f.db.require<Video>('video', f.video.id).stageStates).toEqual({
      review: 'needs_update',
      export: 'needs_update',
    });
  }));

test('range changes invalidate the source but unrelated parent edits do not; manual starts break dependency chains', () =>
  withContinuousFixture(async (f) => {
    const {
        segments: [first, next, third],
        service,
        history,
      } = setup(f),
      path = await createFrameFixture({ directory: f.root, kind: 'cfr', audio: false }),
      r = await result(f, first.id, path);
    history.adopt({ videoId: f.video.id, segmentId: first.id, resultId: r.id });
    const input = { videoId: f.video.id, segmentId: next.id },
      prepared = await service.ensure(input),
      parent = read(f, first.id);
    f.db.put('segment', parent.id, { ...parent, description: 'unrelated edit' }, parent.revision);
    expect(() => assertStoryboardSource(f.db, prepared)).not.toThrow();
    const changed = read(f, first.id);
    f.db.put(
      'segment',
      changed.id,
      { ...changed, adoptedSelection: { resultId: r.id, inUs: 0, outUs: 500000 } },
      changed.revision,
    );
    expect(() => assertStoryboardSource(f.db, prepared)).toThrow(
      expect.objectContaining({ code: 'SOURCE_RESULT_CHANGED' }),
    );
    expect((await service.ensure(input)).continuationSource?.point.index).toBe(11);
    const manual = read(f, next.id);
    f.db.put(
      'segment',
      manual.id,
      { ...manual, references: [{ assetVersionId: 'manual', role: 'first_frame', slot: 0 }] },
      manual.revision,
    );
    await service.ensure(input);
    const beforeNext = read(f, next.id),
      beforeThird = read(f, third.id),
      replacement = await result(f, first.id, path);
    history.adopt({ videoId: f.video.id, segmentId: first.id, resultId: replacement.id });
    expect(read(f, next.id)).toEqual(beforeNext);
    expect(read(f, third.id)).toEqual(beforeThird);
  }));

test('rejects missing or changed parents and rechecks adoption after asynchronous extraction', () =>
  withContinuousFixture(async (f) => {
    const {
        segments: [first, next],
        service,
        history,
      } = setup(f),
      input = { videoId: f.video.id, segmentId: next.id };
    await expect(service.ensure(input)).rejects.toMatchObject({ code: 'SOURCE_REQUIRED' });
    const path = await createFrameFixture({ directory: f.root, kind: 'cfr', audio: false }),
      r = await result(f, first.id, path),
      replacement = await result(f, first.id, path);
    history.adopt({ videoId: f.video.id, segmentId: first.id, resultId: r.id });
    const original = FrameService.prototype.extract;
    const spy = vi.spyOn(FrameService.prototype, 'extract').mockImplementation(async function (
      this: FrameService,
      args,
    ) {
      const extracted = await original.call(this, args);
      history.adopt({ videoId: f.video.id, segmentId: first.id, resultId: replacement.id });
      return extracted;
    });
    try {
      await expect(service.ensure(input)).rejects.toMatchObject({ code: 'SOURCE_RESULT_CHANGED' });
      expect(read(f, next.id).continuationSource).toBeUndefined();
    } finally {
      spy.mockRestore();
    }
    const prepared = await service.ensure(input),
      parent = read(f, first.id);
    f.db.put('segment', parent.id, { ...parent, active: false }, parent.revision);
    expect(() => assertStoryboardSource(f.db, prepared)).toThrow();
  }));
