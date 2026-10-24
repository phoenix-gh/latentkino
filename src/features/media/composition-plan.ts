import { createHash } from 'node:crypto';
import { assert, type Workspace, type CompositionItem } from '../../shared/domain';
import { sourceSignature } from '../continuous/dependencies';
import type { CompositionPlan } from './composition-service';
export function planSignature(plan: CompositionPlan) {
  return createHash('sha256')
    .update(JSON.stringify({ items: plan.items ?? plan.resultIds, spec: plan.spec }))
    .digest('hex');
}
export function buildCompositionPlan(w: Workspace): CompositionPlan {
  const committed = w.segments.filter((s) => s.adoptedSelection);
  assert(committed.length, 'RESULT_NOT_ADOPTED', '请先采用首段结果。');
  const items: CompositionItem[] = [];
  for (const s of committed) {
    assert(
      s.continuityState === 'confirmed',
      'SOURCE_RESULT_CHANGED',
      '部分接续来源需要重新核对。',
    );
    const selection = s.adoptedSelection!;
    assert(
      selection.resultId === s.adoptedResultId && selection.outUs > selection.inUs,
      'INVALID_RANGE',
    );
    let seamId: string | undefined, seamRevision: number | undefined;
    if (s.continuationSource) {
      const src = s.continuationSource,
        parent = w.segments.find((p) => p.id === src.segmentId);
      assert(
        parent?.continuityState === 'confirmed' &&
          items.at(-1)?.segmentId === parent.id &&
          sourceSignature(parent, src.point) === src.sourceSignature,
        'SOURCE_RESULT_CHANGED',
        '接缝来源已经改变。',
      );
      const seam = w.seams?.filter((x) => x.nextSegmentId === s.id).at(-1);
      assert(
        seam &&
          seam.next.resultId === selection.resultId &&
          seam.next.inUs === selection.inUs &&
          selection.outUs <= seam.next.outUs &&
          JSON.stringify(seam.previous) === JSON.stringify(parent.adoptedSelection),
        'SEAM_UNCONFIRMED',
        '请重新确认接缝。',
      );
      seamId = seam.id;
      seamRevision = seam.revision;
    } else assert(items.length === 0 && s.order === 0, 'SOURCE_REQUIRED');
    const result = w.results.find((r) => r.id === selection.resultId);
    assert(result?.info, 'INVALID_MEDIA');
    items.push({ shotId: s.shotId, segmentId: s.id, ...selection, seamId, seamRevision });
  }
  return {
    videoId: w.video.id,
    resultIds: items.map((i) => i.resultId),
    items,
    spec: { ...w.video.spec },
    estimatedSeconds: items.reduce((sum, i) => sum + (i.outUs - i.inUs) / 1e6, 0),
  };
}
export function buildSeamPreviewPlan(input: {
  workspace: Workspace;
  segmentId: string;
  windowSeconds?: number;
}): CompositionPlan {
  const w = input.workspace,
    s = w.segments.find((s) => s.id === input.segmentId);
  assert(s?.continuationSource && s.candidateSelection, 'CANDIDATE_REQUIRED');
  const src = s.continuationSource,
    parent = w.segments.find((p) => p.id === src.segmentId);
  assert(
    parent && sourceSignature(parent, src.point) === src.sourceSignature,
    'SOURCE_RESULT_CHANGED',
  );
  const previous = { ...parent.adoptedSelection!, outUs: src.point.endUs },
    next = s.candidateSelection;
  return {
    videoId: w.video.id,
    resultIds: [previous.resultId, next.resultId],
    items: [
      { shotId: parent.shotId, segmentId: parent.id, ...previous },
      { shotId: s.shotId, segmentId: s.id, ...next },
    ],
    spec: { ...w.video.spec },
    estimatedSeconds: (previous.outUs - previous.inUs + next.outUs - next.inUs) / 1e6,
  };
}
