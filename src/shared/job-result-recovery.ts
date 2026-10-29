import type { Job } from './domain';

/** 仅恢复已生成的视频，未知提交没有可重下的远端编号，停止跟进后也不恢复。 */
export function canRetryVideoDownload(job?: Job): job is Job {
  return (
    !!job?.snapshot.videoApi &&
    !!job.remotePromptId &&
    !!job.resultRecoveryNeeded &&
    !job.followUpStoppedAt &&
    !job.cancelRequested &&
    (job.status === 'failed' || job.status === 'unknown')
  );
}
