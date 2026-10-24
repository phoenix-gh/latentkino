import { test, expect } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { AssetService } from '../../src/features/assets/service';
import { runMediaTool, resolveToolPath, probeMedia } from '../../src/features/media/process';
test('previous adopted video yields its actual last frame as a reusable first-frame asset without changing segment edits', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mk-tail-')),
    db = openDatabase(join(root, 'db.sqlite')),
    projects = new ProjectService(db),
    assets = new AssetService(db, join(root, 'media'));
  try {
    const p = projects.create({ name: 'P' }),
      v = projects.createVideo({ projectId: p.id, title: 'V' }),
      first = projects.workspace(v.id).segments[0],
      second = projects.newSegment(v.id, 1, 'next', 5);
    db.put('segment', second.id, { ...second, generationMode: 'I2VA' }, second.revision);
    const clip = join(root, 'two-colors.mp4');
    await runMediaTool(resolveToolPath('ffmpeg'), [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=red:s=160x90:r=24:d=0.5',
      '-f',
      'lavfi',
      '-i',
      'color=c=blue:s=160x90:r=24:d=0.5',
      '-filter_complex',
      '[0:v][1:v]concat=n=2:v=1:a=0',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      clip,
    ]);
    const file = await assets.media.importFile(clip);
    db.put('job', 'job', { status: 'succeeded' });
    db.put('result', 'result', {
      projectId: p.id,
      videoId: v.id,
      segmentId: first.id,
      jobId: 'job',
      fileId: file.id,
    });
    db.put('segment', first.id, { ...first, adoptedResultId: 'result' }, first.revision);
    const input = { videoId: v.id, segmentId: second.id, sourceResultId: 'result' },
      before = db.require<any>('segment', second.id),
      [a, b] = await Promise.all([
        assets.previousTailFrame(input),
        assets.previousTailFrame(input),
      ]);
    expect(a.version.id).toBe(b.version.id);
    expect(a.version).toMatchObject({ sourceResultId: 'result', sourceFrame: 'last' });
    expect((await probeMedia(assets.media.resolve(a.version.fileId))).width).toBe(160);
    const pixel = execFileSync(
      resolveToolPath('ffmpeg'),
      [
        '-v',
        'error',
        '-i',
        assets.media.resolve(a.version.fileId),
        '-vf',
        'scale=1:1',
        '-frames:v',
        '1',
        '-f',
        'rawvideo',
        '-pix_fmt',
        'rgb24',
        'pipe:1',
      ],
      { windowsHide: true },
    );
    expect(pixel[2]).toBeGreaterThan(pixel[0] + 80);
    expect(db.require<any>('segment', second.id)).toEqual(before);
    expect((await assets.previousTailFrame(input)).version.id).toBe(a.version.id);
    expect(assets.list(p.id).assets).toHaveLength(0);
    expect(assets.list(p.id).versions).toHaveLength(0);
    expect(db.require<any>('asset_version', a.version.id).fileId).toBe(a.version.fileId);
    await expect(assets.previousTailFrame({ ...input, segmentId: first.id })).rejects.toThrow();
    await expect(assets.previousTailFrame({ ...input, sourceResultId: 'wrong' })).rejects.toThrow();
    const current = db.require<any>('segment', first.id);
    db.put('segment', first.id, { ...current, adoptedResultId: undefined }, current.revision);
    await expect(assets.previousTailFrame(input)).rejects.toThrow();
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
