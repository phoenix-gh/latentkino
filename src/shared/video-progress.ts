import type { Composition, Segment, Video } from './domain';
import { getProductionFlow } from './production-flows';

// Completion is derived from current output records, not historical step flags.
export function videoProgress(video: Video, segments: Segment[], compositions: Composition[]) {
  const flow = getProductionFlow(video),
    active = segments.filter((s) => s.active).sort((a, b) => a.order - b.order),
    continuous = flow.mode === 'continuous';
  const ready =
    active.length > 0 &&
    active.every(
      (s) =>
        s.adoptedResultId &&
        s.continuityState !== 'needs_review' &&
        (!continuous ||
          (s.continuityState === 'confirmed' &&
            s.adoptedSelection?.resultId === s.adoptedResultId &&
            s.adoptedSelection.outUs > s.adoptedSelection.inUs)),
    );
  const complete =
    ready &&
    compositions.some((c) => {
      if (c.purpose === 'preview' || c.status !== 'succeeded' || !c.fileId || c.outdated)
        return false;
      if (JSON.stringify(c.resultIds) !== JSON.stringify(active.map((s) => s.adoptedResultId)))
        return false;
      if (!continuous) return video.stageStates.review === 'confirmed';
      if (
        !c.items ||
        !c.specSnapshot ||
        JSON.stringify(c.specSnapshot) !== JSON.stringify(video.spec)
      )
        return false;
      return (
        JSON.stringify(
          c.items.map((i) => ({
            segmentId: i.segmentId,
            resultId: i.resultId,
            inUs: i.inUs,
            outUs: i.outUs,
          })),
        ) === JSON.stringify(active.map((s) => ({ segmentId: s.id, ...s.adoptedSelection! })))
      );
    });
  const unfinished = flow.stages.find((s) => video.stageStates[s] !== 'confirmed');
  const stage =
    complete || ready
      ? 'export'
      : continuous && active.some((s) => s.continuousPlanned || s.adoptedResultId)
        ? 'plan'
        : (unfinished ?? 'export');
  // 生成阶段以全部段落已采用为完成；分镜制作中由“分镜与生成”承担。
  const generationStage = continuous ? 'plan' : 'storyboard';
  const completedStages = complete
    ? [...flow.stages]
    : flow.stages.filter((s) =>
        s === generationStage ? ready : video.stageStates[s] === 'confirmed',
      );
  return { complete, stage, completedStages };
}
