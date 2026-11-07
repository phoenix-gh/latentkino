import { test, expect, vi } from 'vitest';
import { createServer } from 'node:http';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { SettingsService } from '../../src/features/settings/service';
import { CloudService } from '../../src/features/cloud/service';
import { XiangongClient } from '../../src/features/cloud/xiangong-client';
import { GenerationService } from '../../src/features/jobs/service';
import { randomUUID } from 'node:crypto';
import type { Job } from '../../src/shared/domain';

async function setup(f: any) {
  let running = true,
    pending = true,
    failCancel = false,
    submitRelease: (() => void) | undefined,
    holdSubmit = false,
    posts = 0;
  const events: string[] = [];
  const server = createServer(async (req, res) => {
    if (req.url === '/object_info') return void res.end('{}');
    if (req.url === '/system_stats') return void res.end(JSON.stringify({ system: {} }));
    if (req.url === '/queue' && req.method === 'GET')
      return void res.end(
        JSON.stringify({
          queue_running: running ? [[1, 'external-running']] : [],
          queue_pending: pending ? [[2, 'external-pending']] : [],
        }),
      );
    if (req.url === '/queue') {
      let body = '';
      for await (const chunk of req) body += chunk;
      expect(JSON.parse(body)).toEqual({ clear: true });
      events.push('clear');
      if (failCancel) {
        res.statusCode = 500;
        res.end();
        return;
      }
      pending = false;
      return void res.end();
    }
    if (req.url === '/interrupt') {
      req.resume();
      events.push('interrupt');
      running = false;
      return void res.end();
    }
    if (req.url === '/prompt') {
      posts++;
      req.resume();
      const finish = () => {
        pending = true;
        events.push('submitted');
        res.end(JSON.stringify({ prompt_id: 'accepted' }));
      };
      if (holdSubmit) submitRelease = finish;
      else finish();
      return;
    }
    res.end('{}');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const settings = new SettingsService(f.db, f.root, { get: () => 'token', set: () => {} }),
    client = new XiangongClient('token');
  vi.spyOn(client, 'get').mockResolvedValue({ id: 'instance', name: 'GPU', status: 'running' });
  const stop = vi.spyOn(client, 'shutdown').mockImplementation(async () => {
    events.push('shutdown');
  });
  const cloud = new CloudService(
      f.db,
      settings,
      { get: () => 'token', set: () => {} },
      () => {},
      () => client,
    ),
    account = await cloud.savePlatformSettings({ name: 'Cloud', token: 'token' }),
    service = await cloud.connect({
      accountId: account.id,
      instanceId: 'instance',
      name: 'GPU',
      baseUrl: `http://127.0.0.1:${(server.address() as any).port}`,
      headers: [],
      autoShutdown: false,
    }),
    alias = settings.saveComfyService({
      ...service,
      id: undefined,
      revision: undefined,
      name: 'Alias',
      enabled: false,
    });
  const jobs = new GenerationService(f.db, f.projects, f.assets, settings, () => {}, cloud);
  cloud.setTaskPauser((ids) => jobs.pauseForShutdown(ids));
  const workflow = f.db.put('workflow', randomUUID(), {
    name: 'Image',
    serviceId: service.id,
    outputType: 'image',
    enabled: true,
    modes: [],
    template: { '1': { class_type: 'SaveImage', inputs: {} } },
    mappings: [],
    outputNodes: ['1'],
    maxSeconds: 1,
    durationOptions: [],
    maxReferences: 0,
  }).data;
  const seed = (serviceId: string, status = 'created') =>
    f.db.put(
      'job',
      randomUUID(),
      {
        projectId: f.project.id,
        status,
        snapshot: { serviceId, workflow },
        remotePromptId: status === 'unknown' ? 'known-remote' : undefined,
        resultIds: [],
        correlationId: randomUUID(),
      },
      0,
      f.project.id,
    ).data as Job;
  return {
    settings,
    cloud,
    jobs,
    service,
    alias,
    workflow,
    events,
    stop,
    seed,
    setFail: () => {
      failCancel = true;
    },
    hold: () => {
      holdSubmit = true;
    },
    release: () => submitRelease?.(),
    submitted: () => !!submitRelease,
    posts: () => posts,
    close: async () => {
      cloud.dispose();
      jobs.stop();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}
test('cancel shutdown clears external queues and local tasks across aliases, retaining finished work and other services', async () =>
  withContinuousFixture(async (f) => {
    const x = await setup(f);
    try {
      const a = x.seed(x.service.id),
        b = x.seed(x.alias.id, 'unknown'),
        done = x.seed(x.service.id, 'succeeded'),
        other = x.seed('other');
      await x.cloud.shutdown(x.service.id, true, true);
      expect(x.events).toEqual(['clear', 'interrupt', 'clear', 'interrupt', 'shutdown']);
      expect(x.stop).toHaveBeenCalledOnce();
      for (const id of [a.id, b.id])
        expect(f.db.require<Job>('job', id).status).toBe('interrupted');
      expect(f.db.require<Job>('job', done.id).status).toBe('succeeded');
      expect(f.db.require<Job>('job', other.id).status).toBe('created');
      expect(x.cloud.list().runtimes[0].cancellingTasks).toBe(false);
    } finally {
      await x.close();
    }
  }));
test('ordinary shutdown still protects queued tasks; failed remote cancellation never shuts down', async () =>
  withContinuousFixture(async (f) => {
    const x = await setup(f);
    try {
      const j = x.seed(x.service.id);
      await expect(x.cloud.shutdown(x.service.id)).rejects.toMatchObject({ code: 'CLOUD_BUSY' });
      expect(x.events).toEqual([]);
      x.setFail();
      await expect(x.cloud.shutdown(x.service.id, true, true)).rejects.toMatchObject({
        code: 'COMFY_CANCEL_FAILED',
      });
      expect(x.stop).not.toHaveBeenCalled();
      expect(f.db.require<Job>('job', j.id).status).toBe('interrupted');
      expect(x.cloud.list().runtimes[0].cancellingTasks).toBe(false);
    } finally {
      await x.close();
    }
  }));
test('shutdown drains a submission already in flight before clearing remote queue and blocks new submissions', async () =>
  withContinuousFixture(async (f) => {
    const x = await setup(f);
    try {
      x.hold();
      const job = x.jobs.trial({
        projectId: f.project.id,
        workflowId: x.workflow.id,
        parameters: { prompt: 'image' },
      });
      const tick = x.jobs.tick();
      await vi.waitFor(() => expect(x.submitted()).toBe(true));
      const shutdown = x.cloud.shutdown(x.service.id, true, true);
      expect(() =>
        x.jobs.trial({
          projectId: f.project.id,
          workflowId: x.workflow.id,
          parameters: { prompt: 'new' },
        }),
      ).toThrow();
      await new Promise((r) => setTimeout(r, 10));
      expect(x.events).toEqual([]);
      x.release();
      await Promise.all([tick, shutdown]);
      expect(x.events.indexOf('submitted')).toBeLessThan(x.events.indexOf('clear'));
      expect(x.posts()).toBe(1);
      expect(f.db.require<Job>('job', job.id).status).toBe('interrupted');
      await x.jobs.tick();
      expect(x.posts()).toBe(1);
    } finally {
      await x.close();
    }
  }));

test('unconfirmed submissions block shutdown and are never resubmitted after cancellation or restart', async () =>
  withContinuousFixture(async (f) => {
    const x = await setup(f);
    try {
      const job = x.seed(x.service.id, 'unknown');
      f.db.put('job', job.id, { ...job, remotePromptId: undefined });
      await expect(x.cloud.shutdown(x.service.id, true, true)).rejects.toMatchObject({
        code: 'CLOUD_SUBMISSION_UNKNOWN',
      });
      expect(x.stop).not.toHaveBeenCalled();
      expect(f.db.require<Job>('job', job.id)).toMatchObject({
        status: 'unknown',
        cancelRequested: true,
      });
      x.jobs.start();
      await x.jobs.tick();
      x.jobs.stop();
      expect(x.posts()).toBe(0);
    } finally {
      await x.close();
    }
  }));
test('restart stops jobs marked for cancellation before they can be uploaded again', async () =>
  withContinuousFixture(async (f) => {
    const x = await setup(f);
    try {
      const job = x.seed(x.service.id, 'uploading');
      f.db.put('job', job.id, { ...job, cancelRequested: true });
      x.jobs.start();
      await x.jobs.tick();
      x.jobs.stop();
      expect(f.db.require<Job>('job', job.id).status).toBe('interrupted');
      expect(x.posts()).toBe(0);
    } finally {
      await x.close();
    }
  }));
