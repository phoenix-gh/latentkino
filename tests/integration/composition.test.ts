import { test, expect } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { AssetService } from '../../src/features/assets/service';
import { CompositionService } from '../../src/features/media/composition-service';
import { runMediaTool, resolveToolPath, probeMedia } from '../../src/features/media/process';
test('composition uses adopted result order and retains mixed audio instead of dropping sound', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mk-compose-')),
    db = openDatabase(join(root, 'db.sqlite'));
  try {
    const ps = new ProjectService(db),
      as = new AssetService(db, join(root, 'media')),
      p = ps.create({ name: 'P' }),
      v = ps.createVideo({ projectId: p.id, title: 'V' });
    let s = ps.workspace(v.id).segments[0];
    const second = ps.newSegment(v.id, 1, 'B', 1);
    db.put(
      'video',
      v.id,
      { ...v, spec: { ...v.spec, width: 320, height: 180 }, stageStates: { review: 'confirmed' } },
      v.revision,
    );
    for (const [index, segment] of [s, second].entries()) {
      const path = join(root, `片段 ${index}.mp4`),
        args = ['-y', '-f', 'lavfi', '-i', `color=c=${index ? 'blue' : 'red'}:s=320x180:r=24`];
      if (index) args.push('-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000');
      args.push('-t', '0.5', '-c:v', 'libx264', '-pix_fmt', 'yuv420p');
      if (index) args.push('-c:a', 'aac');
      args.push(path);
      await runMediaTool(resolveToolPath('ffmpeg'), args);
      const f = await as.media.importFile(path),
        r = db.put('result', `result-${index}`, {
          videoId: v.id,
          segmentId: segment.id,
          projectId: p.id,
          fileId: f.id,
          info: await probeMedia(path),
        }).data;
      db.put('segment', segment.id, { ...segment, adoptedResultId: r.id }, segment.revision);
    }
    const service = new CompositionService(db, ps, as.media, () => {}),
      plan = service.prepare(v.id);
    expect(plan.resultIds).toEqual(['result-0', 'result-1']);
    const composition = await service.renderNow(plan);
    expect(composition.status).toBe('succeeded');
    expect(composition.info?.hasAudio).toBe(true);
    expect(Math.abs(composition.info!.durationSeconds - 1)).toBeLessThan(0.25);
    const single = await service.renderNow({
      ...plan,
      resultIds: [plan.resultIds[1]],
      spec: { ...plan.spec, width: 640, height: 360 },
    });
    expect(single.info).toMatchObject({ width: 640, height: 360, hasAudio: true });
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
