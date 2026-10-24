import { test, expect } from 'vitest';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import type { Composition } from '../../src/shared/domain';
test('library recognizes an existing successful export despite stale stage flags, and rejects previews or stale outputs', async () =>
  withContinuousFixture(async (f) => {
    const segment = f.projects.workspace(f.video.id).segments[0];
    f.db.put(
      'video',
      f.video.id,
      {
        ...f.video,
        stageStates: { brief: 'confirmed', plan: 'needs_update', export: 'needs_update' },
      },
      f.video.revision,
    );
    const selection = { resultId: 'result-1', inUs: 0, outUs: 5000000 };
    f.db.put(
      'segment',
      segment.id,
      {
        ...segment,
        continuousPlanned: true,
        adoptedResultId: selection.resultId,
        adoptedSelection: selection,
        continuityState: 'confirmed',
      },
      segment.revision,
    );
    const progress = () => f.projects.videoSummaries(f.project.id)[0].progress;
    expect(progress()).toMatchObject({ complete: false, stage: 'export' });
    let composition = f.db.put(
      'composition',
      'output',
      {
        videoId: f.video.id,
        resultIds: [selection.resultId],
        items: [{ shotId: segment.shotId, segmentId: segment.id, ...selection }],
        purpose: 'preview',
        status: 'succeeded',
        confirmed: false,
        fileId: 'output-file',
        specSnapshot: f.video.spec,
      },
      0,
      f.video.id,
    ).data as Composition;
    expect(progress().complete).toBe(false);
    const patch = (value: Partial<Composition>) => {
      composition = f.db.put(
        'composition',
        composition.id,
        { ...composition, ...value },
        composition.revision,
      ).data;
    };
    patch({ purpose: 'export' });
    expect(progress()).toEqual({
      complete: true,
      stage: 'export',
      completedStages: ['brief', 'plan', 'export'],
    });
    for (const status of ['failed', 'running', 'interrupted'] as const) {
      patch({ status });
      expect(progress().complete).toBe(false);
    }
    patch({
      status: 'succeeded',
      items: [{ shotId: segment.shotId, segmentId: segment.id, ...selection, outUs: 4000000 }],
    });
    expect(progress().complete).toBe(false);
    patch({
      items: [{ shotId: segment.shotId, segmentId: segment.id, ...selection }],
      specSnapshot: { ...f.video.spec, fps: 30 },
    });
    expect(progress().complete).toBe(false);
    patch({ specSnapshot: f.video.spec });
    expect(progress().complete).toBe(true);
    f.projects.newSegment(f.video.id, 1, '尚未完成', 5);
    expect(progress()).toMatchObject({ complete: false, stage: 'plan' });
  }));
