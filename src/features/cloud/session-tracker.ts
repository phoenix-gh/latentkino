/**
 * 云 GPU 开机到关机运行记录及产出统计：
 * 记录仙宫云与 Google Colab 每次开机/关机时间、单价估算消耗，以及期间完成的视频数量与总秒数。
 */
import { randomUUID } from 'node:crypto';
import type { StudioDb } from '../../storage/database';
import type { ComfyService, GenerationResult, Job } from '../../shared/domain';
import {
  computeSessionCost,
  type CloudPriceUnit,
  type CloudSession,
  type CloudSessionProvider,
  type CloudSessionSummary,
} from '../../shared/cloud-sessions';
import { cloudKey } from './types';

const SESSION_KIND = 'cloud_session';

function parseIsoMs(value?: string): number | undefined {
  if (!value) return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : undefined;
}

/** 判断任务是否为视频生成任务（包括分镜视频、持续镜头、API 视频和 H3 工具箱视频）。 */
function isVideoJob(job: Job, results: GenerationResult[]): boolean {
  if (job.snapshot?.workflow?.outputType === 'video') return true;
  if (job.snapshot?.videoApi) return true;
  if (job.snapshot?.tool?.kind === 'h3-video') return true;
  return results.some((item) => (item.info?.durationSeconds ?? 0) > 0);
}

/** 收集与指定仙宫云实例绑定的全部本地服务 ID。 */
function xiangongServiceIds(db: StudioDb, targetKey: string): Set<string> {
  const ids = new Set<string>();
  for (const service of db.list<ComfyService>('comfy_service')) {
    if (service.cloud && cloudKey(service.cloud) === targetKey) {
      ids.add(service.id);
    }
  }
  return ids;
}

/** 统计单次云 GPU 会话期间完成的视频任务数量和合计秒数。 */
function computeSessionVideoOutput(
  db: StudioDb,
  session: CloudSession,
  startMs: number,
  endMs: number,
): { completedVideos: number; totalVideoSeconds: number } {
  const serviceIds =
    session.provider === 'xiangong' ? xiangongServiceIds(db, session.targetKey) : new Set<string>();
  if (session.serviceId) {
    serviceIds.add(session.serviceId);
  }

  let completedVideos = 0;
  let totalVideoSeconds = 0;

  for (const job of db.list<Job>('job')) {
    if (job.status !== 'succeeded') continue;

    const jobUpdatedMs = parseIsoMs(job.updatedAt);
    const matchesColabRuntime =
      session.provider === 'colab' &&
      !!session.instanceId &&
      !!job.colabRuntimeId &&
      job.colabRuntimeId === session.instanceId;

    let belongsToSession = false;
    if (session.provider === 'colab') {
      if (matchesColabRuntime) {
        belongsToSession = true;
      } else if (
        job.snapshot.execution?.provider === 'colab' &&
        jobUpdatedMs !== undefined &&
        jobUpdatedMs >= startMs &&
        jobUpdatedMs <= endMs
      ) {
        belongsToSession = true;
      }
    } else {
      const matchesInstance =
        (job.snapshot.execution?.provider === 'xiangong' &&
          !!session.instanceId &&
          job.snapshot.execution.instanceId === session.instanceId) ||
        (!!job.snapshot.serviceId && serviceIds.has(job.snapshot.serviceId));
      if (
        matchesInstance &&
        jobUpdatedMs !== undefined &&
        jobUpdatedMs >= startMs &&
        jobUpdatedMs <= endMs
      ) {
        belongsToSession = true;
      }
    }

    if (!belongsToSession) continue;

    const results: GenerationResult[] = [];
    for (const resultId of job.resultIds ?? []) {
      const found = db.get<GenerationResult>('result', resultId)?.data;
      if (found) results.push(found);
    }
    if (!isVideoJob(job, results)) continue;

    const videoResults = results.filter((item) => (item.info?.durationSeconds ?? 0) > 0);
    if (videoResults.length > 0) {
      completedVideos += videoResults.length;
      for (const item of videoResults) {
        totalVideoSeconds += item.info?.durationSeconds ?? 0;
      }
    } else {
      completedVideos += 1;
      totalVideoSeconds += Math.max(0, job.snapshot.plannedSeconds || 0);
    }
  }

  return {
    completedVideos,
    totalVideoSeconds: Math.round(totalVideoSeconds * 100) / 100,
  };
}

/** 记录或更新当前活跃的开机会话。 */
export function recordCloudSessionStart(
  db: StudioDb,
  input: {
    provider: CloudSessionProvider;
    targetKey: string;
    instanceId?: string;
    serviceId?: string;
    label?: string;
    unitPricePerHour?: number;
    priceUnit?: CloudPriceUnit;
    startedAt?: string;
  },
): CloudSession {
  const nowIso = input.startedAt ?? new Date().toISOString();
  const activeSessions = db
    .list<CloudSession>(SESSION_KIND)
    .filter((item) => item.targetKey === input.targetKey && !item.endedAt)
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));

  const current = activeSessions[0];
  if (current) {
    // 若 Colab 切换了新的 runtimeId，先结束旧会话再开启新会话。
    if (
      input.provider === 'colab' &&
      input.instanceId &&
      current.instanceId &&
      current.instanceId !== input.instanceId
    ) {
      recordCloudSessionEnd(db, input.targetKey, { endedAt: nowIso });
    } else {
      const nextPrice = input.unitPricePerHour ?? current.unitPricePerHour;
      const nextLabel = input.label ?? current.label;
      const nextServiceId = input.serviceId ?? current.serviceId;
      const nextInstanceId = input.instanceId ?? current.instanceId;
      if (
        nextPrice !== current.unitPricePerHour ||
        nextLabel !== current.label ||
        nextServiceId !== current.serviceId ||
        nextInstanceId !== current.instanceId
      ) {
        return db.put(SESSION_KIND, current.id, {
          ...current,
          instanceId: nextInstanceId,
          serviceId: nextServiceId,
          label: nextLabel,
          unitPricePerHour: nextPrice,
          priceUnit: input.priceUnit ?? current.priceUnit,
        }).data;
      }
      return current;
    }
  }

  const id = `cloud-session:${randomUUID()}`;
  return db.put(SESSION_KIND, id, {
    provider: input.provider,
    targetKey: input.targetKey,
    instanceId: input.instanceId,
    serviceId: input.serviceId,
    label: input.label,
    startedAt: nowIso,
    unitPricePerHour: input.unitPricePerHour,
    priceUnit: input.priceUnit,
  }).data;
}

/** 结束指定目标的活跃开机会话，并固化时长、估算消耗和视频产出统计。 */
export function recordCloudSessionEnd(
  db: StudioDb,
  targetKey: string,
  options?: {
    endedAt?: string;
    unitPricePerHour?: number;
    priceUnit?: CloudPriceUnit;
  },
): CloudSession[] {
  const endedAt = options?.endedAt ?? new Date().toISOString();
  const endMs = parseIsoMs(endedAt) ?? Date.now();
  const activeSessions = db
    .list<CloudSession>(SESSION_KIND)
    .filter((item) => item.targetKey === targetKey && !item.endedAt);

  const closed: CloudSession[] = [];
  for (const session of activeSessions) {
    const startMs = parseIsoMs(session.startedAt) ?? endMs;
    const durationMs = Math.max(0, endMs - startMs);
    const unitPricePerHour = options?.unitPricePerHour ?? session.unitPricePerHour;
    const priceUnit = options?.priceUnit ?? session.priceUnit;
    const estimatedCost = computeSessionCost(durationMs, unitPricePerHour);
    const output = computeSessionVideoOutput(db, session, startMs, endMs);

    const saved = db.put(SESSION_KIND, session.id, {
      ...session,
      endedAt,
      unitPricePerHour,
      priceUnit,
      durationMs,
      estimatedCost,
      completedVideos: output.completedVideos,
      totalVideoSeconds: output.totalVideoSeconds,
    }).data;
    closed.push(saved);
  }
  return closed;
}

/** 计算单条云会话的展示摘要（运行中实时汇总，已结束按记录返回并在单价更新时重新估算）。 */
export function summarizeCloudSession(
  db: StudioDb,
  session: CloudSession,
  nowMs = Date.now(),
): CloudSessionSummary {
  const startMs = parseIsoMs(session.startedAt) ?? nowMs;
  const endMs = session.endedAt ? (parseIsoMs(session.endedAt) ?? nowMs) : nowMs;
  const durationMs = session.endedAt
    ? (session.durationMs ?? Math.max(0, endMs - startMs))
    : Math.max(0, nowMs - startMs);
  const estimatedCost = computeSessionCost(durationMs, session.unitPricePerHour);

  const output = session.endedAt
    ? {
        completedVideos: session.completedVideos ?? 0,
        totalVideoSeconds: session.totalVideoSeconds ?? 0,
      }
    : computeSessionVideoOutput(db, session, startMs, nowMs);

  return {
    id: session.id,
    provider: session.provider,
    targetKey: session.targetKey,
    instanceId: session.instanceId,
    label: session.label,
    startedAt: session.startedAt,
    endedAt: session.endedAt,
    active: !session.endedAt,
    durationMs,
    unitPricePerHour: session.unitPricePerHour,
    priceUnit: session.priceUnit,
    estimatedCost,
    completedVideos: output.completedVideos,
    totalVideoSeconds: output.totalVideoSeconds,
  };
}

/** 列出云 GPU 运行与消耗记录，按开机时间倒序排列。 */
export function listCloudSessions(
  db: StudioDb,
  filter?: { provider?: CloudSessionProvider; targetKey?: string; limit?: number },
  nowMs = Date.now(),
): CloudSessionSummary[] {
  const limit = filter?.limit ?? 30;
  return db
    .list<CloudSession>(SESSION_KIND)
    .filter((item) => {
      if (filter?.provider && item.provider !== filter.provider) return false;
      if (filter?.targetKey && item.targetKey !== filter.targetKey) return false;
      return true;
    })
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
    .slice(0, limit)
    .map((item) => summarizeCloudSession(db, item, nowMs));
}
