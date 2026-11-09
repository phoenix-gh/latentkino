import { test, expect } from 'vitest';
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import {
  withContinuousFixture,
  createFrameFixture,
  seedResult,
} from '../helpers/continuous-fixture';
import { HistoryService } from '../../src/features/history/service';
import { EditingService } from '../../src/features/editing/service';
import type { GenerationResult, Job, MediaFile } from '../../src/shared/domain';

type Fixture = Parameters<Parameters<typeof withContinuousFixture>[0]>[0];

// 同一段落三次生成：第一次采用，第二次只在剪辑素材栏里，第三次放在时间轴上。
async function threeVersions(f: Fixture) {
  const segment = f.projects.workspace(f.video.id).segments[0];
  const seed = async () =>
    seedResult(
      f,
      segment.id,
      await createFrameFixture({ directory: f.root, kind: 'cfr', audio: false }),
    );
  const adopted = await seed();
  const unused = await seed();
  const onTimeline = await seed();
  f.db.put(
    'segment',
    segment.id,
    {
      ...segment,
      adoptedResultId: adopted.id,
      adoptedSelection: { resultId: adopted.id, inUs: 0, outUs: 1000000 },
      continuityState: 'confirmed',
    },
    segment.revision,
  );
  const editor = new EditingService(f.db, f.projects, f.assets.media, () => {});
  const state = editor.get(f.video.id);
  const timelineSource = state.sources.find((source) => source.resultId === onTimeline.id)!;
  editor.save({
    ...state.document,
    clips: [
      ...state.document.clips,
      { ...state.document.clips[0], id: 'later', sourceId: timelineSource.id },
    ],
  });
  return { adopted, unused, onTimeline, editor, history: new HistoryService(f.db, f.projects) };
}

const filePath = (f: Fixture, fileId: string) => {
  const file = f.db.require<MediaFile>('file', fileId);
  return resolve(file.root, file.relativePath);
};

test('删除历史版本：采用的、时间轴在用的不能删；未用的版本连同任务、素材栏条目和视频文件一起删除', async () =>
  withContinuousFixture(async (f) => {
    const { adopted, unused, onTimeline, editor, history } = await threeVersions(f);
    await expect(
      history.deleteResult({ videoId: f.video.id, resultId: adopted.id }),
    ).rejects.toMatchObject({ code: 'RESULT_ADOPTED' });
    await expect(
      history.deleteResult({ videoId: f.video.id, resultId: onTimeline.id }),
    ).rejects.toMatchObject({ code: 'RESULT_IN_USE' });
    const otherVideo = f.projects.createVideo({ projectId: f.project.id, title: 'other' });
    await expect(
      history.deleteResult({ videoId: otherVideo.id, resultId: unused.id }),
    ).rejects.toMatchObject({ code: 'VIDEO_MISMATCH' });

    const path = filePath(f, unused.fileId);
    expect(existsSync(path)).toBe(true);
    const removed = await history.deleteResult({ videoId: f.video.id, resultId: unused.id });
    expect(removed).toMatchObject({ resultId: unused.id, jobRemoved: true, failedFiles: [] });
    expect(f.db.get('result', unused.id)).toBeUndefined();
    expect(f.db.get('job', unused.jobId)).toBeUndefined();
    expect(f.db.get('file', unused.fileId)).toBeUndefined();
    expect(existsSync(path)).toBe(false);
    // 历史里不再有这次生成；剪辑素材栏不会把它重新登记回来。
    const listed = history.list({ videoId: f.video.id }).items.map((job) => job.id);
    expect(listed).not.toContain(unused.jobId);
    expect(listed).toHaveLength(2);
    expect(editor.get(f.video.id).sources.some((s) => s.resultId === unused.id)).toBe(false);
    // 采用和在用的版本不受影响。
    expect(f.db.get('result', adopted.id)).toBeDefined();
    expect(existsSync(filePath(f, onTimeline.fileId))).toBe(true);
    await expect(
      history.deleteResult({ videoId: f.video.id, resultId: unused.id }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  }));

test('删除历史版本：同一次生成的其他结果保留；被其他内容引用的版本不能删', async () =>
  withContinuousFixture(async (f) => {
    const { unused, history } = await threeVersions(f);
    // 同一次生成再加一个结果，删掉其中一个时任务和另一个结果保留。
    const sibling = f.db.put(
      'result',
      randomUUID(),
      { ...unused, id: undefined, fileId: unused.fileId },
      0,
      unused.jobId,
    ).data as GenerationResult;
    const job = f.db.require<Job>('job', unused.jobId);
    f.db.put('job', job.id, { ...job, resultIds: [unused.id, sibling.id] }, job.revision);
    const removed = await history.deleteResult({ videoId: f.video.id, resultId: unused.id });
    expect(removed.jobRemoved).toBe(false);
    expect(f.db.require<Job>('job', unused.jobId).resultIds).toEqual([sibling.id]);
    // 两个结果共用的文件仍被另一个结果引用，保留。
    expect(f.db.get('file', unused.fileId)).toBeDefined();

    // 由这个版本生成的素材等其他记录引用它时拒绝删除。
    f.db.put('asset_version', randomUUID(), { sourceResultId: sibling.id });
    await expect(
      history.deleteResult({ videoId: f.video.id, resultId: sibling.id }),
    ).rejects.toMatchObject({ code: 'RESULT_IN_USE' });
  }));
