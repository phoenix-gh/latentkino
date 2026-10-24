import { test, expect } from 'vitest';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { AssetService } from '../../src/features/assets/service';
import { SettingsService } from '../../src/features/settings/service';
import { GenerationService } from '../../src/features/jobs/service';
import { runMediaTool, resolveToolPath } from '../../src/features/media/process';
import type { Job } from '../../src/shared/domain';
test('partial downloads resume without duplicating outputs, and image output cannot pass as video', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mk-output-')),
    db = openDatabase(join(root, 'db.sqlite')),
    clip = join(root, 'clip.mp4');
  await runMediaTool(resolveToolPath('ffmpeg'), [
    '-y',
    '-f',
    'lavfi',
    '-i',
    'color=c=red:s=320x180:r=24',
    '-t',
    '0.2',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    clip,
  ]);
  let firstDownloads = 0,
    secondDownloads = 0,
    image = false,
    corrupt = false;
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/object_info') {
      res.end(JSON.stringify({ SaveVideo: {}, SaveImage: {} }));
    } else if (req.url === '/prompt') {
      req.resume();
      res.end(JSON.stringify({ prompt_id: randomUUID() }));
    } else if (req.url?.startsWith('/history/')) {
      const id = req.url.slice(9);
      res.end(
        JSON.stringify({
          [id]: {
            status: { completed: true },
            outputs: {
              '1': {
                videos: image
                  ? [{ filename: 'image.png' }]
                  : [{ filename: 'one.mp4' }, { filename: 'two.mp4' }],
              },
            },
          },
        }),
      );
    } else if (req.url?.startsWith('/view?')) {
      const name = new URL(req.url, 'http://test').searchParams.get('filename');
      if (name === 'one.mp4') firstDownloads++;
      if (name === 'two.mp4' && ++secondDownloads === 1) {
        res.statusCode = 503;
        res.end('{}');
        return;
      }
      res.end(
        corrupt
          ? Buffer.from('corrupt media')
          : readFileSync(name === 'image.png' ? resolve('tests/fixtures/visuals/door.png') : clip),
      );
    } else res.end('{}');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    const ps = new ProjectService(db),
      assets = new AssetService(db, join(root, 'media')),
      settings = new SettingsService(db, root, { set: () => {}, get: () => '' }),
      p = ps.create({ name: 'P' }),
      v = ps.createVideo({ projectId: p.id, title: 'V' }),
      s = ps.workspace(v.id).segments[0],
      service = settings.saveComfyService({
        name: 'test',
        baseUrl: `http://127.0.0.1:${(server.address() as any).port}`,
        headers: [],
        enabled: true,
      });
    const workflow = {
      id: 'w',
      revision: 1,
      createdAt: '',
      updatedAt: '',
      name: 'video',
      serviceId: service.id,
      outputType: 'video' as const,
      modes: ['T2VA' as const],
      template: { '1': { class_type: 'SaveVideo', inputs: {} } },
      mappings: [],
      outputNodes: ['1'],
      maxSeconds: 10,
      durationOptions: [],
      maxReferences: 0,
      continuation: false,
      enabled: true,
    };
    const create = () =>
      db.put(
        'job',
        randomUUID(),
        {
          projectId: p.id,
          videoId: v.id,
          segmentId: s.id,
          status: 'queued',
          snapshot: {
            workflow,
            serviceId: service.id,
            videoSpec: { ...v.spec, width: 320, height: 180 },
            prompt: 'test',
            prompts: s.prompts,
            description: 'test',
            references: [],
            plannedSeconds: 1,
            seed: 1,
          },
          correlationId: randomUUID(),
          remotePromptId: randomUUID(),
          sourceRevision: 1,
          resultIds: [],
        },
        0,
        s.id,
      ).data as Job;
    const jobs = new GenerationService(db, ps, assets, settings, () => {}),
      job = create();
    await jobs.tick();
    expect(db.require<Job>('job', job.id).status).toBe('unknown');
    await jobs.tick();
    expect(db.require<Job>('job', job.id)).toMatchObject({
      status: 'succeeded',
      resultIds: expect.any(Array),
    });
    expect(firstDownloads).toBe(1);
    expect(db.list('result', job.id)).toHaveLength(2);
    expect(db.require<Job>('job', job.id).resultIds).toHaveLength(2);
    image = true;
    const bad = create();
    await jobs.tick();
    expect(db.require<Job>('job', bad.id).status).toBe('failed');
    expect(db.list('result', bad.id)).toHaveLength(0);
    const iw = db.put('workflow', randomUUID(), {
      ...workflow,
      outputType: 'image',
      template: { '1': { class_type: 'SaveImage', inputs: {} } },
    }).data;
    db.put('project', p.id, { ...p, imageWorkflowId: iw.id }, p.revision);
    const asset = assets.create({
        projectId: p.id,
        type: 'scene',
        name: '门',
        description: '木门',
        prompt: '一扇木门',
      }),
      assetJob = jobs.generateAsset({ assetId: asset.id });
    await jobs.tick();
    await jobs.tick();
    expect(db.require<Job>('job', assetJob.id).status).toBe('succeeded');
    expect(assets.list(p.id).versions).toHaveLength(1);
    image = false;
    corrupt = true;
    const broken = create();
    await jobs.tick();
    expect(db.require<Job>('job', broken.id).status).toBe('failed');
  } finally {
    db.close();
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
    rmSync(root, { recursive: true, force: true });
  }
});
