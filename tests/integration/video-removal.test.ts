import { test, expect } from 'vitest';
import { withContinuousFixture } from '../helpers/continuous-fixture';
test('video removal preserves shared assets and other videos, rejects stale and active work', async () =>
  withContinuousFixture(async (f) => {
    const other = f.projects.createVideo({ projectId: f.project.id, title: '保留视频' });
    const segment = f.projects.workspace(f.video.id).segments[0];
    const asset = f.assets.create({
      projectId: f.project.id,
      type: 'scene',
      name: '共享场景',
      description: '',
    });
    expect(() => f.projects.removeVideo({ videoId: f.video.id, expectedRevision: 0 })).toThrow();
    const job = f.db.put(
      'job',
      'pending-job',
      { videoId: f.video.id, status: 'running' },
      0,
      f.video.id,
    ).data;
    expect(() =>
      f.projects.removeVideo({ videoId: f.video.id, expectedRevision: f.video.revision }),
    ).toThrow(/任务/);
    f.db.put('job', job.id, { ...job, status: 'succeeded' }, job.revision);
    const output = f.db.put(
      'edit_output',
      'pending-output',
      { videoId: f.video.id, status: 'running' },
      0,
      f.video.id,
    ).data;
    expect(() =>
      f.projects.removeVideo({ videoId: f.video.id, expectedRevision: f.video.revision }),
    ).toThrow(/任务/);
    f.db.put('edit_output', output.id, { ...output, status: 'succeeded' }, output.revision);
    f.projects.removeVideo({ videoId: f.video.id, expectedRevision: f.video.revision });
    expect(f.projects.listVideos(f.project.id).map((v) => v.id)).toEqual([other.id]);
    expect(f.projects.videoSummaries(f.project.id).map((v) => v.videoId)).toEqual([other.id]);
    expect(() => f.projects.workspace(f.video.id)).toThrow(/删除/);
    expect(() => f.projects.saveVideo(f.video)).toThrow(/删除/);
    expect(f.db.require('asset', asset.id)).toBeTruthy();
    expect(f.db.require('segment', segment.id)).toBeTruthy();
  }));
