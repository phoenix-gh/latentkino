import { expect, test } from 'vitest';
import type { Job } from '../../src/shared/domain';
import { canRetryVideoDownload } from '../../src/shared/job-result-recovery';

test('video download recovery requires a known remote result and an active local follow-up', () => {
  const job = {
    status: 'failed',
    snapshot: { videoApi: { model: 'video-model' } },
    remotePromptId: 'remote-video',
    resultRecoveryNeeded: true,
  } as Job;
  expect(canRetryVideoDownload(job)).toBe(true);
  expect(canRetryVideoDownload({ ...job, status: 'unknown' })).toBe(true);
  expect(canRetryVideoDownload({ ...job, remotePromptId: undefined })).toBe(false);
  expect(canRetryVideoDownload({ ...job, followUpStoppedAt: '2026-10-29' })).toBe(false);
  expect(canRetryVideoDownload({ ...job, cancelRequested: true })).toBe(false);
  expect(canRetryVideoDownload({ ...job, status: 'running' })).toBe(false);
  expect(canRetryVideoDownload({ ...job, snapshot: {} } as Job)).toBe(false);
});
