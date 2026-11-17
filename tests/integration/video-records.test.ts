import { afterEach, expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/storage/database';
import { VideoRecordService } from '../../src/features/video-records/service';
import { DEFAULT_H3_INPUT } from '../../src/features/h3-tool/types';
import { emptyBoardDraft, emptyStoryboard } from '../../src/features/h3-tool/storyboard-state';
import { VIDEO_RECORD_KIND } from '../../src/shared/domain';

const cleanup: (() => void)[] = [];
afterEach(() => cleanup.splice(0).forEach((action) => action()));
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'mk-video-records-'));
  const db = openDatabase(join(root, 'studio.sqlite'));
  cleanup.push(() => {
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  const service = new VideoRecordService(db);
  const input = {
    ...structuredClone(DEFAULT_H3_INPUT),
    archiveId: randomUUID(),
    prompt: '原来的制作',
  };
  return { db, service, input, root };
}

test.each(['grid', 'keyframe', 'lastFrame'] as const)(
  'storyboard-only %s drafts remain listed and reopen after discarding an unnamed record',
  (target) => {
    const { service, input } = fixture();
    const storyboard = emptyStoryboard(randomUUID());
    const version = {
      id: randomUUID(),
      fileId: randomUUID(),
      name: '导入图片',
      signature: 'source',
    };
    for (const content of [
      { ...emptyBoardDraft(), prompt: { zh: '仅有分镜提示词', en: '' } },
      { ...emptyBoardDraft(), prompt: { zh: '', en: 'Storyboard only' } },
      { ...emptyBoardDraft(), imports: [version] },
      { ...emptyBoardDraft(), adopted: version },
    ]) {
      if (target === 'keyframe') storyboard.keyframes['shot-1'] = content;
      else storyboard[target] = content;
      const draft = { ...input, prompt: '', storyboard };
      service.leave({ input: draft, discardChanges: true });
      expect(service.list()).toEqual([
        expect.objectContaining({ id: input.archiveId, saved: false }),
      ]);
      expect(service.open({ recordId: input.archiveId }).input.storyboard).toEqual(storyboard);
    }
  },
);

test('empty storyboard sessions and whitespace-only prompts do not create picker entries', () => {
  const { service, input } = fixture();
  const storyboard = emptyStoryboard(randomUUID());
  storyboard.grid.prompt = { zh: '  ', en: '\n' };
  storyboard.keyframes['empty-shot'] = emptyBoardDraft();
  service.checkpoint({ input: { ...input, prompt: '', storyboard } });
  expect(service.list()).toEqual([]);
});

test('whole-record deletion removes tasks, drafts and exclusive media while preserving shared files and other records', async () => {
  const { db, service, input, root } = fixture();
  const createFile = (owner = input.archiveId) => {
    const id = randomUUID();
    const relativePath = `${id}.bin`;
    writeFileSync(join(root, relativePath), 'media');
    return db.put('file', id, {
      root,
      relativePath,
      owner: { tool: 'h3-video', productionId: owner },
    }).data;
  };
  const reference = createFile();
  const output = createFile();
  const importedButRemoved = createFile();
  const shared = createFile();
  const thumbnail = createFile();
  const sharedThumbnail = createFile(randomUUID());
  db.put('thumbnail', `thumbnail:${output.id}`, { sourceFileId: output.id, fileId: thumbnail.id });
  db.put('thumbnail', `thumbnail:${shared.id}`, {
    sourceFileId: shared.id,
    fileId: sharedThumbnail.id,
  });
  db.put('media_folder', `h3-video:${input.archiveId}`, { value: '制作目录' });
  service.checkpoint({
    input: {
      ...input,
      references: [reference, shared].map((file) => ({
        fileId: file.id,
        name: '参考图',
        kind: 'image' as const,
      })),
    },
  });
  const otherId = randomUUID();
  service.save({
    input: {
      ...input,
      archiveId: otherId,
      references: [{ fileId: shared.id, name: '共用图片', kind: 'image' }],
    },
    name: '保留的制作',
  });
  const otherRecord = db.require(VIDEO_RECORD_KIND, otherId);
  const resultIds: string[] = [];
  const jobIds = ['h3-video', 'h3-board', 'h3-image'].map((kind) => {
    const jobId = randomUUID();
    db.put('job', jobId, { status: 'succeeded', snapshot: { tool: { kind, input } } });
    const resultId = randomUUID();
    resultIds.push(resultId);
    db.put('result', resultId, { jobId, fileId: output.id }, 0, jobId);
    return jobId;
  });
  const otherJob = db.put('job', randomUUID(), {
    status: 'running',
    snapshot: { tool: { kind: 'h3-video', input: { ...input, archiveId: otherId } } },
  }).data;
  const revision = service.list().find((record) => record.id === input.archiveId)!.revision;
  const result = await service.remove({ recordId: input.archiveId, expectedRevision: revision });
  expect(result).toMatchObject({ recordId: input.archiveId, removedFiles: 4, failedFiles: [] });
  expect(db.get(VIDEO_RECORD_KIND, input.archiveId)).toBeUndefined();
  expect(db.get('media_folder', `h3-video:${input.archiveId}`)).toBeUndefined();
  for (const jobId of jobIds) expect(db.get('job', jobId)).toBeUndefined();
  for (const resultId of resultIds) expect(db.get('result', resultId)).toBeUndefined();
  for (const file of [reference, output, importedButRemoved, thumbnail]) {
    expect(db.get('file', file.id)).toBeUndefined();
    expect(existsSync(join(root, file.relativePath))).toBe(false);
  }
  for (const file of [shared, sharedThumbnail]) {
    expect(db.get('file', file.id)).toBeDefined();
    expect(existsSync(join(root, file.relativePath))).toBe(true);
  }
  expect(db.require(VIDEO_RECORD_KIND, otherId)).toEqual(otherRecord);
  expect(db.require('job', otherJob.id)).toEqual(otherJob);
  expect(db.get('thumbnail', `thumbnail:${output.id}`)).toBeUndefined();
  expect(db.get('thumbnail', `thumbnail:${shared.id}`)).toBeDefined();
});

test('active tasks and stale revisions reject deletion without removing any records', async () => {
  const { db, service, input } = fixture();
  service.checkpoint({ input });
  const initial = service.list()[0];
  service.checkpoint({ input: { ...input, prompt: '刚刚修改' } });
  await expect(
    service.remove({ recordId: input.archiveId, expectedRevision: initial.revision }),
  ).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
  const job = db.put('job', randomUUID(), {
    status: 'running',
    snapshot: { tool: { kind: 'h3-board', input } },
  }).data;
  const record = service.list()[0];
  await expect(
    service.remove({ recordId: input.archiveId, expectedRevision: record.revision }),
  ).rejects.toMatchObject({ code: 'BUSY' });
  expect(db.require('job', job.id)).toEqual(job);
  expect(service.list()).toEqual([record]);
});
test('record status tracks only its own jobs and result revisions and blocks leaving active jobs', () => {
  const { db, service, input } = fixture();
  const baseline = service.prepare({ recordId: input.archiveId });
  const jobId = randomUUID();
  db.put('job', randomUUID(), {
    snapshot: { tool: { kind: 'h3-video', input: { ...input, archiveId: randomUUID() } } },
    status: 'running',
  });
  expect(service.status({ recordId: input.archiveId })).toEqual(baseline);
  db.put('job', jobId, { snapshot: { tool: { kind: 'h3-video', input } }, status: 'running' });
  const running = service.status({ recordId: input.archiveId });
  expect(running).toMatchObject({ jobCount: 1, active: true });
  expect(running.stamp).not.toBe(baseline.stamp);
  expect(() => service.leave({ input, discardChanges: true })).toThrow();
  db.put('job', jobId, { snapshot: { tool: { kind: 'h3-video', input } }, status: 'succeeded' });
  const completed = service.status({ recordId: input.archiveId });
  expect(completed.active).toBe(false);
  db.put('result', randomUUID(), { jobId, fileId: randomUUID() });
  expect(service.status({ recordId: input.archiveId }).stamp).not.toBe(completed.stamp);
});
test('initializing and listing records leave existing task ownership unchanged', () => {
  const { db, service, input } = fixture();
  const ungroupedJobId = randomUUID();
  db.put('job', ungroupedJobId, {
    snapshot: { tool: { kind: 'h3-video', input: { ...input, archiveId: undefined } } },
    status: 'succeeded',
  });
  const originalJob = db.require('job', ungroupedJobId);
  service.checkpoint({ input });
  const originalRecord = db.require('h3_video_archive', input.archiveId);
  service.prepare({ recordId: input.archiveId });
  expect(service.list()).toHaveLength(1);
  expect(service.open({ recordId: input.archiveId }).input.prompt).toBe(input.prompt);
  expect(db.require('job', ungroupedJobId)).toEqual(originalJob);
  expect(db.require<any>('h3_video_archive', input.archiveId).workingInput.prompt).toBe(
    (originalRecord as any).workingInput.prompt,
  );
  expect(db.list('preference')).toHaveLength(0);
});
test('saved videos reopen from SQLite without cloning IDs or requiring an archive folder', () => {
  const { db, service, input } = fixture();
  service.save({ input, name: '我的视频' });
  expect(service.list()).toEqual([
    expect.objectContaining({ id: input.archiveId, name: '我的视频' }),
  ]);
  expect(service.open({ recordId: input.archiveId }).input).toMatchObject(input);
  expect(service.open({ recordId: input.archiveId }).input.storyboard).toBeDefined();
  expect(service.open({ recordId: input.archiveId }).input.archiveId).toBe(input.archiveId);
  expect(db.list('h3_video_archive')).toHaveLength(1);
});
test('leaving a video discards only unsaved edits and retains jobs, results and media', () => {
  const { db, service, input } = fixture();
  const jobId = randomUUID();
  db.put('job', jobId, { snapshot: { tool: { kind: 'h3-video', input } }, status: 'succeeded' });
  db.put('result', randomUUID(), { jobId, fileId: 'original-file' });
  db.put('file', 'original-file', { relativePath: 'original.mp4' });
  service.save({ input, name: '保留历史' });
  service.checkpoint({ input: { ...input, prompt: '临时修改' } });
  service.leave({ input: { ...input, prompt: '临时修改' }, discardChanges: true });
  expect(service.open({ recordId: input.archiveId }).input.prompt).toBe('原来的制作');
  expect(db.list('job')).toHaveLength(1);
  expect(db.list('result')).toHaveLength(1);
  expect(db.list('file')).toHaveLength(1);
});
