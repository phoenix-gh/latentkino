import { expect, test, vi } from 'vitest';
import { createServer } from 'node:http';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { GenerationService } from '../../src/features/jobs/service';
import { SettingsService } from '../../src/features/settings/service';
import type { Job } from '../../src/shared/domain';
import { RunningHubClient } from '../../src/features/cloud/runninghub-client';

test('cancel one running task targets only its remote id and preserves completed tasks', async () =>
  withContinuousFixture(async (fixture) => {
    const requests: { path: string; body: unknown }[] = [];
    const server = createServer(async (request, response) => {
      let body = '';
      for await (const chunk of request) body += chunk;
      if (request.method === 'POST') requests.push({ path: request.url!, body: JSON.parse(body) });
      if (request.method === 'POST') {
        response.end();
        return;
      }
      response.setHeader('Content-Type', 'application/json');
      response.end(
        JSON.stringify(
          request.method === 'GET'
            ? { queue_running: [[0, 'mine']], queue_pending: [[1, 'other']] }
            : {},
        ),
      );
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const settings = new SettingsService(fixture.db, fixture.root, {
      get: () => '',
      set: () => {},
    });
    const service = settings.saveComfyService({
      name: 'test',
      baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
      headers: [],
      enabled: true,
    });
    const jobs = new GenerationService(
      fixture.db,
      fixture.projects,
      fixture.assets,
      settings,
      () => {},
    );
    const seed = (id: string, status: Job['status']) =>
      fixture.db.put('job', id, {
        projectId: fixture.project.id,
        status,
        remotePromptId: id,
        snapshot: { serviceId: service.id, workflow: { template: {}, outputNodes: [] } },
        resultIds: [],
      }).data;
    seed('mine', 'running');
    seed('other', 'queued');
    seed('done', 'succeeded');
    try {
      await jobs.cancel({ jobId: 'mine' });
      expect(requests).toEqual([
        { path: '/queue', body: { delete: ['mine'] } },
        { path: '/interrupt', body: { prompt_id: 'mine' } },
      ]);
      expect(fixture.db.require<Job>('job', 'mine')).toMatchObject({
        status: 'interrupted',
        cancelRequested: true,
      });
      expect(fixture.db.require<Job>('job', 'other').status).toBe('queued');
      await jobs.cancelAll();
      expect(fixture.db.require<Job>('job', 'other').status).toBe('interrupted');
      expect(fixture.db.require<Job>('job', 'done').status).toBe('succeeded');
      expect(requests.filter((item) => item.path === '/interrupt')).toHaveLength(1);
    } finally {
      jobs.stop();
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    }
  }));

test('RunningHub cancellation sends the specific task id and rejects an unconfirmed cancellation', async () => {
  const bodies: unknown[] = [];
  let code = 0;
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    bodies.push(JSON.parse(body));
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ code, msg: 'test', data: null }));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  try {
    const client = new RunningHubClient(
      'test-key',
      {},
      `http://127.0.0.1:${(server.address() as { port: number }).port}`,
    );
    await client.cancelTask('task-123');
    expect(bodies).toEqual([{ apiKey: 'test-key', taskId: 'task-123' }]);
    code = 807;
    await expect(client.cancelTask('missing')).rejects.toThrow(/未确认取消/);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  }
});

test('cancelling an in-flight image request prevents late results and resubmission', async () =>
  withContinuousFixture(async (fixture) => {
    let received = false;
    let closed = false;
    const server = createServer((request, response) => {
      response.on('close', () => {
        closed = true;
      });
      request.resume();
      received = true;
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const settings = new SettingsService(fixture.db, fixture.root, {
      get: () => '',
      set: () => {},
    });
    const provider = settings.saveProvider({
      name: 'test',
      baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
      headers: [],
      enabled: true,
      models: [{ id: 'image', name: 'image', model: 'image', kind: 'image', timeoutMs: 30000 }],
    });
    settings.setImageGenerationDefaults({
      source: 'openai',
      modelRef: { providerId: provider.id, modelId: 'image' },
    });
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'frame',
      name: 'image',
      prompt: 'test',
    });
    const jobs = new GenerationService(
      fixture.db,
      fixture.projects,
      fixture.assets,
      settings,
      () => {},
    );
    try {
      const job = jobs.generateAsset({ assetId: asset.id });
      await jobs.tick();
      await vi.waitFor(() => expect(received).toBe(true));
      await jobs.cancel({ jobId: job.id });
      await vi.waitFor(() => expect(closed).toBe(true));
      await jobs.tick();
      expect(fixture.db.require<Job>('job', job.id).status).toBe('interrupted');
      expect(fixture.db.list('result', job.id)).toHaveLength(0);
      expect(fixture.db.list('asset_version', asset.id)).toHaveLength(0);
    } finally {
      jobs.stop();
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    }
  }));
