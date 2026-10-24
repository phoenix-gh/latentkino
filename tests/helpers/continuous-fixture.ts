import { firstSourceIdentity } from '../../src/features/continuous/dependencies';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { AssetService } from '../../src/features/assets/service';
import { runMediaTool, resolveToolPath, probeMedia } from '../../src/features/media/process';
export async function withContinuousFixture(run: (f: ReturnType<typeof fixture>) => Promise<void>) {
  const f = fixture();
  try {
    await run(f);
  } finally {
    f.db.close();
    rmSync(f.root, { recursive: true, force: true });
  }
}
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'mk-cont-')),
    db = openDatabase(join(root, 'studio.sqlite')),
    projects = new ProjectService(db),
    assets = new AssetService(db, join(root, 'media')),
    project = projects.create({
      name: 'P',
      defaultSpec: { aspectRatio: '16:9', width: 160, height: 90, fps: 24, targetSeconds: 1 },
    }),
    video = projects.createVideo({
      projectId: project.id,
      title: 'C',
      brief: '向前移动',
      productionMode: 'continuous',
    });
  return { root, db, projects, assets, project, video };
}
export async function createFrameFixture(input: {
  directory: string;
  kind: 'cfr' | 'vfr' | 'offset';
  audio: boolean;
}) {
  const path = join(input.directory, randomUUID() + '.mp4'),
    args = [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=red:s=160x90:r=24:d=0.5',
      '-f',
      'lavfi',
      '-i',
      'color=c=blue:s=160x90:r=24:d=0.5',
    ];
  if (input.audio)
    args.push('-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=1');
  args.push(
    '-filter_complex',
    '[0:v][1:v]concat=n=2:v=1:a=0' +
      (input.kind === 'vfr' ? ",select='if(lt(n,12),1,not(mod(n,2)))'" : '') +
      (input.kind === 'offset' ? ',setpts=PTS+2/TB' : '') +
      '[v]',
    '-map',
    '[v]',
  );
  if (input.audio) {
    args.push('-map', '2:a:0', '-c:a', 'aac');
    if (input.kind === 'offset') args.push('-af', 'asetpts=PTS+2/TB');
  }
  if (input.kind === 'vfr') args.push('-fps_mode', 'vfr');
  args.push('-c:v', 'libx264', '-pix_fmt', 'yuv420p', path);
  await runMediaTool(resolveToolPath('ffmpeg'), args);
  return path;
}
export async function seedResult(f: ReturnType<typeof fixture>, segmentId: string, path: string) {
  const file = await f.assets.media.importFile(path),
    segment = f.projects.workspace(f.video.id).segments.find((s) => s.id === segmentId)!,
    job = f.db.put(
      'job',
      randomUUID(),
      {
        projectId: f.project.id,
        videoId: f.video.id,
        segmentId,
        status: 'succeeded',
        snapshot: {
          videoSpec: f.video.spec,
          continuationSource: segment.continuationSource,
          firstSource: segment.continuationSource
            ? undefined
            : firstSourceIdentity(f.projects.workspace(f.video.id).video, segment),
        },
        resultIds: [],
      },
      0,
      segmentId,
    ).data;
  return f.db.put(
    'result',
    randomUUID(),
    {
      projectId: f.project.id,
      videoId: f.video.id,
      segmentId,
      jobId: job.id,
      fileId: file.id,
      info: await probeMedia(path),
    },
    0,
    job.id,
  ).data;
}
