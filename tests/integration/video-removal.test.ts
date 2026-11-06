import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect } from 'vitest';
import { withContinuousFixture } from '../helpers/continuous-fixture';

/** 在媒体目录下登记一个文件，返回文件记录和磁盘路径。 */
async function storedFile(f: { root: string; assets: { media: any } }, name: string) {
  const source = join(f.root, name);
  writeFileSync(source, 'media-' + name);
  const file = await f.assets.media.importFile(source);
  return { file, path: join(file.root, file.relativePath) };
}

test('video removal preserves shared assets and other videos, rejects stale and active work', async () =>
  withContinuousFixture(async (f) => {
    const other = f.projects.createVideo({ projectId: f.project.id, title: '保留视频' });
    const asset = f.assets.create({
      projectId: f.project.id,
      type: 'scene',
      name: '共享场景',
      description: '',
    });
    await expect(
      f.projects.removeVideo({ videoId: f.video.id, expectedRevision: 0 }),
    ).rejects.toThrow();
    const job = f.db.put(
      'job',
      'pending-job',
      { videoId: f.video.id, status: 'running' },
      0,
      f.video.id,
    ).data;
    await expect(
      f.projects.removeVideo({ videoId: f.video.id, expectedRevision: f.video.revision }),
    ).rejects.toThrow(/任务/);
    f.db.put('job', job.id, { ...job, status: 'succeeded' }, job.revision);
    const output = f.db.put(
      'edit_output',
      'pending-output',
      { videoId: f.video.id, status: 'running' },
      0,
      f.video.id,
    ).data;
    await expect(
      f.projects.removeVideo({ videoId: f.video.id, expectedRevision: f.video.revision }),
    ).rejects.toThrow(/任务/);
    f.db.put('edit_output', output.id, { ...output, status: 'succeeded' }, output.revision);
    await f.projects.removeVideo({ videoId: f.video.id, expectedRevision: f.video.revision });
    expect(f.projects.listVideos(f.project.id).map((v) => v.id)).toEqual([other.id]);
    expect(f.projects.videoSummaries(f.project.id).map((v) => v.videoId)).toEqual([other.id]);
    expect(() => f.projects.workspace(f.video.id)).toThrow();
    expect(f.db.require('asset', asset.id)).toBeTruthy();
  }));

test('删除视频会直接删掉视频下的记录、派生缓存和只属于它的文件，项目素材在用的文件保留', async () =>
  withContinuousFixture(async (f) => {
    const other = f.projects.createVideo({ projectId: f.project.id, title: '保留视频' });
    const segment = f.projects.workspace(f.video.id).segments[0];
    const asset = f.assets.create({
      projectId: f.project.id,
      type: 'scene',
      name: '场景',
      description: '',
    });
    // 视频专属素材（videoId 指向本视频）随视频删除，它的版本文件也删除。
    const privateAsset = f.db.put(
      'asset',
      'private-asset',
      { projectId: f.project.id, videoId: f.video.id, type: 'character', name: '本集角色' },
      0,
      f.project.id,
    ).data;
    const privateImage = await storedFile(f, 'private.png');
    f.db.put(
      'asset_version',
      'private-version',
      { assetId: privateAsset.id, projectId: f.project.id, fileId: privateImage.file.id },
      0,
      privateAsset.id,
    );
    const generated = await storedFile(f, 'generated.mp4');
    const thumbnail = await storedFile(f, 'thumb.jpg');
    const captured = await storedFile(f, 'captured.mp4');
    const job = f.db.put(
      'job',
      'finished-job',
      { projectId: f.project.id, videoId: f.video.id, status: 'succeeded' },
      0,
      segment.id,
    ).data;
    f.db.put(
      'result',
      'own-result',
      { jobId: job.id, videoId: f.video.id, fileId: generated.file.id },
      0,
      job.id,
    );
    f.db.put(
      'result',
      'captured-result',
      { jobId: job.id, videoId: f.video.id, fileId: captured.file.id },
      0,
      job.id,
    );
    f.db.put('thumbnail', 'thumbnail-' + generated.file.id, { fileId: thumbnail.file.id });
    // 生成结果被采用成项目素材版本后，文件属于素材，删除视频不能删它。
    f.db.put(
      'asset_version',
      'captured-version',
      { assetId: asset.id, projectId: f.project.id, fileId: captured.file.id },
      0,
      asset.id,
    );

    const result = await f.projects.removeVideo({
      videoId: f.video.id,
      expectedRevision: f.video.revision,
    });

    expect(result).toEqual({ videoId: f.video.id, removedFiles: 3, failedFiles: [] });
    expect(f.db.get('asset', privateAsset.id)).toBeUndefined();
    expect(f.db.get('asset_version', 'private-version')).toBeUndefined();
    expect(existsSync(privateImage.path)).toBe(false);
    expect(f.db.get('asset', asset.id)).toBeTruthy();
    expect(f.db.get('video', f.video.id)).toBeUndefined();
    expect(f.db.get('segment', segment.id)).toBeUndefined();
    expect(f.db.get('job', job.id)).toBeUndefined();
    expect(f.db.get('result', 'own-result')).toBeUndefined();
    expect(f.db.get('thumbnail', 'thumbnail-' + generated.file.id)).toBeUndefined();
    expect(f.db.get('file', generated.file.id)).toBeUndefined();
    expect(f.db.get('file', thumbnail.file.id)).toBeUndefined();
    expect(existsSync(generated.path)).toBe(false);
    expect(existsSync(thumbnail.path)).toBe(false);
    expect(f.db.get('file', captured.file.id)).toBeTruthy();
    expect(existsSync(captured.path)).toBe(true);
    expect(f.db.get('asset_version', 'captured-version')).toBeTruthy();
    expect(f.db.get('project', f.project.id)).toBeTruthy();
    expect(f.db.get('video', other.id)).toBeTruthy();
  }));
