import type { Composition, Segment, Video } from './domain';
import { getProductionFlow } from './production-flows';

/**
 * 段落还不能进入剪辑的原因：not_adopted 未采用结果，needs_review 衔接待检查，
 * not_confirmed 持续镜头尚未确认衔接或采用区间。可以剪辑时返回 undefined。
 * 进度判断和外部 agent 的剪辑就绪检查共用这一条规则。
 */
export type SegmentEditIssue = 'not_adopted' | 'needs_review' | 'not_confirmed';
export function segmentEditIssue(
  segment: Segment,
  continuous: boolean,
): SegmentEditIssue | undefined {
  if (!segment.adoptedResultId) return 'not_adopted';
  if (segment.continuityState === 'needs_review') return 'needs_review';
  if (
    continuous &&
    !(
      segment.continuityState === 'confirmed' &&
      segment.adoptedSelection?.resultId === segment.adoptedResultId &&
      segment.adoptedSelection.outUs > segment.adoptedSelection.inUs
    )
  )
    return 'not_confirmed';
  return undefined;
}

// Completion is derived from current output records, not historical step flags.
export function videoProgress(video: Video, segments: Segment[], compositions: Composition[]) {
  const flow = getProductionFlow(video),
    active = segments.filter((s) => s.active).sort((a, b) => a.order - b.order),
    continuous = flow.mode === 'continuous';
  const ready = active.length > 0 && active.every((s) => !segmentEditIssue(s, continuous));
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
  // 生成阶段以全部段落已采用为完成；故事创作中由“视频创作”承担。
  const generationStage = continuous ? 'plan' : 'storyboard';
  const completedStages = complete
    ? [...flow.stages]
    : flow.stages.filter((s) =>
        s === generationStage ? ready : video.stageStates[s] === 'confirmed',
      );
  return { complete, stage, completedStages };
}
