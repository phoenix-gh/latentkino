import { test, expect } from 'vitest';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import type { Composition } from '../../src/shared/domain';
import { editRenderTargets } from '../../src/features/editing/service';
import type { EditDocument, EditOutput } from '../../src/features/editing/types';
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
      completedStages: ['brief', 'plan', 'export', 'cover'],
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

test('多版式剪辑已按版式渲染签名导出时，视频列表应识别为制作已完成', async () =>
  withContinuousFixture(async (f) => {
    const editId = 'edit-multi-variant';
    const doc = f.db.put(
      'edit',
      editId,
      {
        videoId: f.video.id,
        spec: f.video.spec,
        sourceSignature: 'sig',
        clips: [],
        audioClips: [],
        graphics: [],
        subtitles: [],
        subtitleTracks: [],
        activeVariantId: 'variant-9x16',
        variants: [
          {
            id: 'default',
            name: '16:9 横屏',
            canvas: { ratio: 'source', scale: 1, x: 0, y: 0, fill: 'black' },
            clips: [],
            audioClips: [],
            graphics: [],
            subtitles: [],
            subtitleTracks: [],
          },
          {
            id: 'variant-9x16',
            name: '9:16 竖屏',
            canvas: { ratio: '9:16', scale: 1, x: 0, y: 0, fill: 'black' },
            clips: [],
            audioClips: [],
            graphics: [],
            subtitles: [],
            subtitleTracks: [],
          },
        ],
      } satisfies Omit<EditDocument, 'id' | 'revision' | 'createdAt' | 'updatedAt'>,
      0,
      f.video.id,
    ).data as EditDocument;
    // revision > 1 模拟用户在剪辑器中保存过多版式。
    const savedDoc = f.db.put('edit', editId, doc, doc.revision, f.video.id).data as EditDocument;
    const targets = editRenderTargets(savedDoc);
    const portraitTarget = targets.find((target) => target.variantId === 'variant-9x16')!;
    expect(f.projects.videoSummaries(f.project.id)[0].progress.complete).toBe(false);

    f.db.put(
      'edit_output',
      'output-9x16',
      {
        videoId: f.video.id,
        editId,
        variantId: 'variant-9x16',
        purpose: 'export',
        status: 'succeeded',
        signature: portraitTarget.signature,
        fileId: 'file-9x16',
        includeSubtitles: true,
      } satisfies Omit<EditOutput, 'id' | 'revision' | 'createdAt' | 'updatedAt'>,
      0,
      f.video.id,
    );

    const summary = f.projects.videoSummaries(f.project.id)[0];
    expect(summary.progress.complete).toBe(true);
    expect(summary.progress.stage).toBe('export');
    expect(summary.exportFileId).toBe('file-9x16');
  }));
