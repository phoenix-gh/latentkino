/**
 * 分镜段的视频制作状态：分镜段对应的视频段落、生成结果与可否生成。只读，供界面展示。
 *
 * 视频段落由分镜段保存后同步生成（ADR-0002），尚未保存的新分镜段没有段落。
 */
import type { Job, Segment, Workflow, Workspace } from '../../shared/domain';
import { isJobFollowUpActive } from '../../shared/asset-job-state';
import { modeInputError, modeReferences } from '../../shared/generation-modes';

export type ProductionStatus =
  '待保存' | '待写提示词' | '待生成' | '生成中' | '待采用' | '已采用' | '内容已改';

/** 分镜段对应的视频段落；旧版拆分数据可能有多段，按顺序返回。 */
export function boardSegments(workspace: Workspace, shotId: string): Segment[] {
  return workspace.segments.filter((segment) => segment.planSource?.boardShotId === shotId);
}

export function segmentJobs(workspace: Workspace, segment: Segment): Job[] {
  return workspace.jobs.filter((job) => job.segmentId === segment.id);
}

export function activeSegmentJob(workspace: Workspace, segment: Segment) {
  return segmentJobs(workspace, segment).find((job) => isJobFollowUpActive(job));
}

export function segmentResults(workspace: Workspace, segment: Segment) {
  return workspace.results
    .filter((result) => result.segmentId === segment.id)
    .sort((left, right) => left.createdAt.localeCompare(right.createdAt));
}

export function submittedPrompt(segment: Segment) {
  return segment.prompts[segment.prompts.submitLanguage].trim();
}

export function segmentStatus(workspace: Workspace, segment: Segment): ProductionStatus {
  if (activeSegmentJob(workspace, segment)) return '生成中';
  if (segment.adoptedResultId)
    return segment.continuityState === 'needs_review' ? '内容已改' : '已采用';
  if (segmentResults(workspace, segment).length) return '待采用';
  return submittedPrompt(segment) ? '待生成' : '待写提示词';
}

/** 一个分镜段的整体状态；旧版拆分取最需要处理的一段。 */
export function shotProductionStatus(workspace: Workspace, shotId: string): ProductionStatus {
  const statuses = boardSegments(workspace, shotId).map((segment) =>
    segmentStatus(workspace, segment),
  );
  if (!statuses.length) return '待保存';
  const priority: ProductionStatus[] = ['生成中', '内容已改', '待写提示词', '待生成', '待采用'];
  return priority.find((status) => statuses.includes(status)) ?? '已采用';
}

/** 时长不符合工作流限制的原因；一个分镜段对应一次生成，超出时需要用户自行拆分。 */
export function durationIssue(
  seconds: number,
  workflow?: Pick<Workflow, 'minSeconds' | 'maxSeconds' | 'durationOptions'>,
): string | undefined {
  if (!workflow) return;
  if (seconds > workflow.maxSeconds)
    return `超过生成方案单次上限 ${workflow.maxSeconds} 秒，请缩短或拆成两段。`;
  if (workflow.minSeconds && seconds < workflow.minSeconds)
    return `短于生成方案最短 ${workflow.minSeconds} 秒。`;
  if (workflow.durationOptions.length && !workflow.durationOptions.includes(seconds))
    return `生成方案只支持 ${workflow.durationOptions.join('、')} 秒。`;
}

/** 生成前的阻断原因，按用户最先需要处理的顺序返回第一条。 */
export function generationIssue(
  segment: Segment,
  workflow?: Pick<Workflow, 'minSeconds' | 'maxSeconds' | 'durationOptions' | 'maxReferences'>,
): string | undefined {
  const mode = segment.generationMode ?? 'T2VA';
  if (!workflow) return '请在视频设置中选择支持当前生成方式的视频模型或工作流。';
  const inputError = modeInputError(mode, segment.references);
  if (inputError) return inputError;
  if (modeReferences(mode, segment.references).length > workflow.maxReferences)
    return `参考素材超过生成方案上限 ${workflow.maxReferences} 张。`;
  const duration = durationIssue(segment.plannedSeconds, workflow);
  if (duration) return duration;
  if (!submittedPrompt(segment))
    return `请先编写${segment.prompts.submitLanguage === 'zh' ? '中文' : '英文'}最终提示词。`;
}

/**
 * 一键生成的对象：尚未生成过的段落。ready 已有提交语言的提示词，可以直接提交；
 * needsPrompt 还要先写提示词。内容已改的段落和批量生成一样留给用户逐段核对。
 */
export function oneClickSegments(workspace: Workspace) {
  const ready: Segment[] = [];
  const needsPrompt: Segment[] = [];
  for (const segment of workspace.segments) {
    if (!segment.planSource?.boardShotId) continue;
    const status = segmentStatus(workspace, segment);
    if (status === '待生成') ready.push(segment);
    if (status === '待写提示词') needsPrompt.push(segment);
  }
  return { ready, needsPrompt };
}

/** 视频版本按钮显示的最近版本数；更早的版本从“历史”里查看。 */
export const RECENT_VIDEO_VERSIONS = 3;

export type VideoVersion = { id: string; number: number };

/** 分镜段视频版本按钮：只显示最近 3 个和已采用的版本。resultIds 按生成顺序排列，版本号从 1 开始。 */
export function visibleVideoVersions(
  resultIds: string[],
  adoptedId: string | undefined,
): VideoVersion[] {
  const recent = new Set(resultIds.slice(-RECENT_VIDEO_VERSIONS));
  return resultIds
    .map((id, index) => ({ id, number: index + 1 }))
    .filter((version) => recent.has(version.id) || version.id === adoptedId);
}
