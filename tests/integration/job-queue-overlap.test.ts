/**
 * 同一服务上任务排队的重叠处理：前一个任务已提交时预传下一个任务的素材，
 * 前一个任务下载结果时下一个任务同时提交，两段等待不再串行。
 */
import { expect, test, vi } from 'vitest';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { setupReferenceSegment, withComfy, type Fixture } from '../helpers/reference-segment';
import { runMediaTool, resolveToolPath } from '../../src/features/media/process';
import type { Job } from '../../src/shared/domain';

/** 模拟前一个任务已在服务端完成，放开同一服务给下一个任务。 */
function finishJob(f: Fixture, jobId: string) {
  const job = f.db.require<Job>('job', jobId);
  f.db.put('job', jobId, { ...job, status: 'succeeded' }, job.revision);
}

/** 同一段落不能重复入队，直接复制快照得到排在后面的第二个任务。 */
function queueCopy(f: Fixture, job: Job) {
  const copy: Partial<Job> = { ...job, segmentId: undefined, correlationId: randomUUID() };
  delete copy.id;
  delete copy.revision;
  delete copy.createdAt;
  delete copy.updatedAt;
  return f.db.put('job', randomUUID(), copy).data as Job;
}

/** 提交第一个任务，并等到第二个任务的素材预传完成。 */
async function submitFirstAndPreUploadSecond(
  f: Fixture,
  setup: Awaited<ReturnType<typeof setupReferenceSegment>>,
) {
  const first = setup.enqueue();
  const second = queueCopy(f, first);
  await setup.jobs.tick();
  await vi.waitFor(() => expect(f.db.require<Job>('job', second.id).preparedMedia).toBeDefined());
  return { first, second };
}

test('前一个任务提交后预传下一个任务的素材，轮到时直接提交', () =>
  withContinuousFixture((f) =>
    withComfy(async (baseUrl, record) => {
      const setup = await setupReferenceSegment(f, baseUrl, true);
      try {
        const { first, second } = await submitFirstAndPreUploadSecond(f, setup);
        // 第一个任务排队期间，第二个任务的图片和音频已经传上去，但仍未提交。
        expect(record.prompts).toHaveLength(1);
        expect(record.uploads).toHaveLength(4);
        expect(f.db.require<Job>('job', second.id).status).toBe('created');

        finishJob(f, first.id);
        await setup.jobs.tick();
        expect(record.uploads).toHaveLength(4);
        expect(record.prompts).toHaveLength(2);
        const submitted = record.prompts[1];
        const audioSlot = submitted['2'].inputs['ref_audios.ref_audio_0'] as [string, number];
        expect(submitted[audioSlot[0]].inputs.audio).toBe(`${setup.firstVoiceVersion.fileId}.wav`);
        expect(f.db.require<Job>('job', second.id).status).toBe('queued');
      } finally {
        setup.jobs.stop();
      }
    }),
  ));

test('预传素材被服务拒绝时重新上传并再提交一次', () =>
  withContinuousFixture((f) =>
    withComfy(async (baseUrl, record) => {
      const setup = await setupReferenceSegment(f, baseUrl, true);
      try {
        const { first, second } = await submitFirstAndPreUploadSecond(f, setup);
        finishJob(f, first.id);
        record.rejectPrompts = 1;
        await setup.jobs.tick();
        expect(f.db.require<Job>('job', second.id).status).toBe('created');
        expect(f.db.require<Job>('job', second.id).preparedMedia).toBeUndefined();

        await setup.jobs.tick();
        expect(record.uploads).toHaveLength(6);
        expect(record.prompts).toHaveLength(2);
        expect(f.db.require<Job>('job', second.id).status).toBe('queued');
      } finally {
        setup.jobs.stop();
      }
    }),
  ));

test('前一个任务下载结果时，同一服务的下一个任务同时提交', () =>
  withContinuousFixture((f) =>
    withComfy(async (baseUrl, record) => {
      const setup = await setupReferenceSegment(f, baseUrl, true);
      const resultPath = join(f.root, 'result.mp4');
      await runMediaTool(resolveToolPath('ffmpeg'), [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc=duration=1:size=64x64:rate=10',
        '-pix_fmt',
        'yuv420p',
        resultPath,
      ]);
      try {
        const { first, second } = await submitFirstAndPreUploadSecond(f, setup);

        // 第一个任务远端完成，下载被挡住；第二个任务应在下载结束前提交。
        let releaseDownload = () => {};
        record.resultPath = resultPath;
        record.downloadGate = new Promise((resolve) => {
          releaseDownload = resolve;
        });
        record.completed.add(record.promptIds[0]);
        const ticking = setup.jobs.tick();
        await vi.waitFor(() => expect(record.prompts).toHaveLength(2));
        await vi.waitFor(() => expect(record.events).toContain('download-start'));
        expect(record.events).not.toContain('download-end');
        expect(f.db.require<Job>('job', first.id).status).toBe('downloading');

        releaseDownload();
        await ticking;
        expect(record.events.at(-1)).toBe('download-end');
        expect(f.db.require<Job>('job', first.id)).toMatchObject({ status: 'succeeded' });
        expect(f.db.require<Job>('job', first.id).resultIds).toHaveLength(1);
        expect(f.db.require<Job>('job', second.id).status).toBe('queued');
      } finally {
        setup.jobs.stop();
      }
    }),
  ));
