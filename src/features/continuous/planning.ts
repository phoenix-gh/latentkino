import type { StudioDb } from '../../storage/database';
import { assert, type Workspace, type Workflow, type Segment } from '../../shared/domain';
import type { ProjectService } from '../projects/service';
export interface PlannedPart {
  title: string;
  description: string;
  seconds: number;
}
export function planFingerprint(w: Workspace) {
  return JSON.stringify({
    segments: w.segments,
    jobs: w.jobs.filter((j) => j.segmentId),
    workflow: w.project.videoWorkflowId,
  });
}
export function assertPlanEditable(w: Workspace) {
  assert(
    !w.jobs.some(
      (j) =>
        j.segmentId &&
        [
          'created',
          'waiting_instance',
          'waiting_service',
          'uploading',
          'submitting',
          'queued',
          'running',
          'downloading',
          'unknown',
        ].includes(j.status),
    ),
    'PLAN_IN_USE',
    '有视频生成任务尚未结束，请等待任务结束后重新规划。',
  );
}
export function parseContinuousPlan(
  raw: string,
  workflow: Workflow,
  target?: number,
): PlannedPart[] {
  let json: any;
  try {
    json = JSON.parse(
      raw
        .trim()
        .replace(/^```(?:json)?\s*/, '')
        .replace(/\s*```$/, ''),
    );
  } catch {
    assert(false, 'INVALID_PLAN', '拆分结果不是有效 JSON，请在 Log 查看并重试。');
  }
  assert(
    Array.isArray(json?.segments) && json.segments.length > 0 && json.segments.length <= 200,
    'INVALID_PLAN',
    '拆分结果需要包含 1–200 个段落。',
  );
  const parts = json.segments.map((p: any) => {
    assert(
      typeof p?.title === 'string' &&
        p.title.trim() &&
        typeof p.description === 'string' &&
        p.description.trim() &&
        typeof p.seconds === 'number' &&
        Number.isFinite(p.seconds) &&
        p.seconds > 0 &&
        p.seconds >= (workflow.minSeconds ?? 1) &&
        p.seconds <= workflow.maxSeconds &&
        (!workflow.durationOptions.length ||
          workflow.durationOptions.some((n) => Math.abs(n - p.seconds) < 0.001)),
      'INVALID_PLAN',
      '段落内容为空或时长不符合工作流限制，请调整目标时长或重试。',
    );
    return { title: p.title.trim(), description: p.description.trim(), seconds: p.seconds };
  });
  assert(
    target === undefined ||
      Math.abs(parts.reduce((n: number, p: PlannedPart) => n + p.seconds, 0) - target) < 0.1,
    'INVALID_PLAN',
    '拆分段落的总时长与目标时长不符，请重试或调整目标。',
  );
  return parts;
}
export function applyContinuousPlan(
  db: StudioDb,
  projects: ProjectService,
  w: Workspace,
  parts: PlannedPart[],
) {
  return db.transaction(() => {
    const fresh = projects.workspace(w.video.id);
    assert(
      planFingerprint(fresh) === planFingerprint(w) && fresh.video.revision === w.video.revision,
      'REVISION_CONFLICT',
    );
    assertPlanEditable(fresh);
    const previousFirst = fresh.segments[0];
    assert(previousFirst, 'NOT_FOUND');
    const replacing =
      fresh.segments.some(
        (s) =>
          s.continuousPlanned || s.adoptedResultId || s.candidateSelection || s.continuationSource,
      ) || fresh.jobs.some((j) => j.segmentId);
    const first = replacing
      ? projects.newSegment(
          w.video.id,
          0,
          parts[0].title,
          parts[0].seconds,
          parts[0].description,
          previousFirst.shotId,
        )
      : previousFirst;
    for (const old of replacing ? fresh.segments : fresh.segments.slice(1))
      db.put('segment', old.id, { ...old, active: false }, old.revision);
    parts.forEach((p, i) => {
      const s =
        i === 0
          ? first
          : projects.newSegment(w.video.id, i, p.title, p.seconds, p.description, first.shotId);
      db.put(
        'segment',
        s.id,
        {
          ...s,
          title: p.title,
          description: p.description,
          plannedSeconds: p.seconds,
          continuousPlanned: true,
          generationMode: i === 0 ? (w.video.continuous?.firstMode ?? 'T2VA') : 'I2VA',
          prompts: { zh: '', en: '', submitLanguage: 'en', syncState: 'synced' },
          references: i === 0 ? previousFirst.references : [],
          continuityState: 'draft',
          confirmedRevision: undefined,
        },
        s.revision,
      );
    });
    db.put(
      'video',
      fresh.video.id,
      {
        ...fresh.video,
        continuous: {
          firstMode: 'T2VA',
          motionIntent: '',
          ...fresh.video.continuous,
          planSource: fresh.video.continuous?.motionIntent || fresh.video.brief,
        },
        stageStates: { ...fresh.video.stageStates, plan: 'editing', export: 'needs_update' },
      },
      fresh.video.revision,
    );
  });
}
