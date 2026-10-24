import { test, expect } from 'vitest';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { AssetService } from '../../src/features/assets/service';
import { SettingsService } from '../../src/features/settings/service';
import { GenerationService } from '../../src/features/jobs/service';
test('a lost submit response is reconciled from the server queue without resubmitting', async () => {
  let posts = 0,
    accepted: any;
  const server = createServer((req, res) => {
    if (req.url === '/object_info') {
      res.end(JSON.stringify({ Text: {}, SaveVideo: {} }));
      return;
    }
    if (req.url === '/prompt') {
      posts++;
      let text = '';
      req.on('data', (x) => (text += x));
      req.on('end', () => {
        const body = JSON.parse(text);
        accepted = [1, 'remote-1', body.prompt, { ...body.extra_data, client_id: body.client_id }];
        req.socket.destroy();
      });
      return;
    }
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify(
        req.url === '/queue'
          ? { queue_running: accepted ? [accepted] : [], queue_pending: [] }
          : {},
      ),
    );
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const root = mkdtempSync(join(tmpdir(), 'mk-job-')),
    db = openDatabase(join(root, 'db.sqlite'));
  try {
    const ps = new ProjectService(db),
      a = new AssetService(db, join(root, 'media')),
      ss = new SettingsService(db, root, { get: () => '', set: () => {} }),
      p = ps.create({ name: 'P' }),
      v = ps.createVideo({ projectId: p.id, title: 'V' }),
      service = ss.saveComfyService({
        name: 'test',
        baseUrl: `http://127.0.0.1:${(server.address() as any).port}`,
        headers: [],
        enabled: true,
      });
    const w = db.put('workflow', 'workflow', {
      name: 'test',
      serviceId: service.id,
      outputType: 'video',
      template: {
        '1': { class_type: 'Text', inputs: { text: '' } },
        '2': { class_type: 'SaveVideo', inputs: {} },
      },
      mappings: [{ source: 'prompt', nodeId: '1', input: 'text' }],
      outputNodes: ['2'],
      maxSeconds: 10,
      durationOptions: [],
      maxReferences: 0,
      continuation: false,
      enabled: true,
      modes: ['T2VA'],
    }).data;
    db.put('project', p.id, { ...p, videoWorkflowId: w.id, mode: 'T2VA' }, p.revision);
    db.put('video', v.id, { ...v, stageStates: { plan: 'confirmed' } }, v.revision);
    const s = ps.workspace(v.id).segments[0];
    db.put(
      'segment',
      s.id,
      {
        ...s,
        plannedSeconds: 8,
        description: 'door',
        prompts: { zh: '一扇门', en: 'a door', submitLanguage: 'en', syncState: 'synced' },
        confirmedRevision: s.revision + 1,
      },
      s.revision,
    );
    let jobs = new GenerationService(db, ps, a, ss, () => {});
    const [job] = jobs.enqueue({ videoId: v.id, segmentIds: [s.id], mode: 'T2VA' });
    await jobs.tick();
    expect(db.require<any>('job', job.id).status).toBe('unknown');
    jobs = new GenerationService(db, ps, a, ss, () => {});
    await jobs.tick();
    expect(posts).toBe(1);
    expect(db.require<any>('job', job.id).remotePromptId).toBe('remote-1');
    expect(db.require<any>('job', job.id).status).toBe('running');
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
    await new Promise<void>((r) => server.close(() => r()));
  }
});
