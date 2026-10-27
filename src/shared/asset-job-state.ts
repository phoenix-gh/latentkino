import type { Job, JobStatus } from './domain';

export const ACTIVE_ASSET_STATUSES: JobStatus[] = [
  'created',
  'waiting_instance',
  'waiting_service',
  'uploading',
  'submitting',
  'queued',
  'running',
  'downloading',
  'unknown',
];

/** 本地编辑与再次生成是否仍等待此任务；远端/云资源安全判断不能使用此规则。 */
export function isJobFollowUpActive(job: Pick<Job, 'status' | 'followUpStoppedAt'>): boolean {
  return !job.followUpStoppedAt && ACTIVE_ASSET_STATUSES.includes(job.status);
}
